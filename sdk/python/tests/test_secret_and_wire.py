"""``Secret`` shows nothing; the wire helpers narrow without coercing (ADR-073 P6, D4)."""

from __future__ import annotations

import copy
import io
import json
import logging
import pickle
from typing import Any

import pytest

from pcl_sdk import Secret
from pcl_sdk._transport import FrameRefused, encode_frame, parse_frame, read_frames
from pcl_sdk._generated_protocol import MAX_FRAME_BYTES
from pcl_sdk._wire import WireError, encode, lit

KEY = "sk-live-0123456789-ABCDEF"


def test_a_secret_shows_nothing_in_repr_str_format_or_logs(caplog: pytest.LogCaptureFixture) -> None:
    secret = Secret(KEY)
    logger = logging.getLogger("test")
    with caplog.at_level(logging.DEBUG):
        logger.info("key=%s %r {%s}", secret, secret, f"{secret:>40}")
    shown = [repr(secret), str(secret), f"{secret}", format(secret, ">30"), caplog.text, repr([secret]), repr({"k": secret})]
    assert all(KEY not in text and "0123456789" not in text for text in shown)


def test_a_secret_cannot_be_pickled_hashed_or_compared_with_a_plain_string() -> None:
    secret = Secret(KEY)
    with pytest.raises(TypeError):
        pickle.dumps(secret)
    with pytest.raises(TypeError):
        hash(secret)
    assert secret != KEY
    assert secret == Secret(KEY)
    assert copy.copy(secret) == secret and copy.deepcopy(secret) == secret
    with pytest.raises(AttributeError):
        secret.anything = 1  # type: ignore[attr-defined]


def test_bytes_are_sent_as_base64_and_text_as_written() -> None:
    assert Secret(b"\x00\x01\x02").wire() == "AAEC"
    assert Secret(KEY).wire() == KEY
    assert encode(Secret(b"\x00\x01\x02")) == "AAEC"


def test_a_secret_wraps_text_or_bytes_only() -> None:
    with pytest.raises(TypeError):
        Secret(123)  # type: ignore[arg-type]


# ── wire ──────────────────────────────────────────────────────────────────────


def test_a_value_that_is_not_json_is_refused_never_converted() -> None:
    for value in ({1, 2}, b"bytes", object(), 1 + 2j):
        with pytest.raises(TypeError):
            encode(value)
    with pytest.raises(TypeError):
        encode({1: "integer keys are not JSON"})
    assert encode((1, 2)) == [1, 2]
    assert encode({"a": [None, True, 1.5, "x"]}) == {"a": [None, True, 1.5, "x"]}


def test_a_literal_is_matched_by_type_and_value() -> None:
    from typing import Literal

    alias = Literal[True, 1, "a"]
    assert lit(True, alias) is True
    assert lit(1, alias) == 1 and lit(1, alias) is not True
    with pytest.raises(WireError):
        lit(2, alias)
    with pytest.raises(WireError):
        lit("b", alias)


# ── framing ───────────────────────────────────────────────────────────────────


def frames(data: bytes) -> tuple[list[Any], list[str], int]:
    got: list[Any] = []
    faults: list[str] = []
    ends = [0]
    read_frames(io.BufferedReader(io.BytesIO(data)), got.append, faults.append, lambda: ends.__setitem__(0, 1))
    return got, faults, ends[0]


def test_frames_are_lines_and_a_clean_end_is_not_a_fault() -> None:
    got, faults, end = frames(b'{"a":1}\n{"b":2}\n')
    assert got == [{"a": 1}, {"b": 2}] and faults == [] and end == 1


@pytest.mark.parametrize(
    ("data", "fault"),
    [
        (b"not json\n", "not-json"),
        (b"\xff\xfe\n", "not-utf8"),
        (b"[1,2]\n", "not-an-object"),
        (b'{"a":NaN}\n', "not-json"),
        (b"\n", "not-json"),
        (b"x" * (MAX_FRAME_BYTES + 5) + b"\n", "oversized"),
    ],
    ids=["not-json", "not-utf8", "not-an-object", "nan", "blank", "oversized"],
)
def test_a_line_that_is_not_a_frame_is_a_fault_and_nothing_after_it_is_read(data: bytes, fault: str) -> None:
    got, faults, end = frames(data + b'{"after":1}\n')
    assert faults == [fault]
    assert got == [] and end == 0


def test_an_unterminated_last_line_is_a_fault() -> None:
    got, faults, end = frames(b'{"a":1}\n{"b":2}')
    assert got == [{"a": 1}] and faults == ["truncated"] and end == 0


def test_the_bound_is_exactly_four_mebibytes_both_ways() -> None:
    body = {"k": "x" * (MAX_FRAME_BYTES - len('{"k":""}'))}
    assert len(json.dumps(body, separators=(",", ":")).encode()) == MAX_FRAME_BYTES
    line = encode_frame(body)
    assert len(line) == MAX_FRAME_BYTES + 1
    got, faults, _ = frames(line)
    assert faults == [] and got == [body]
    with pytest.raises(FrameRefused) as refused:
        encode_frame({"k": "x" * MAX_FRAME_BYTES})
    assert refused.value.reason == "oversized"
    with pytest.raises(FrameRefused):
        parse_frame_bytes_over()


def parse_frame_bytes_over() -> None:
    from pcl_sdk._transport import FrameFaultError

    try:
        parse_frame(b"x" * (MAX_FRAME_BYTES + 1))
    except FrameFaultError as fault:
        raise FrameRefused("oversized", fault.reason) from None


def test_a_frame_with_nan_or_a_set_is_refused_on_the_way_out() -> None:
    with pytest.raises(FrameRefused):
        encode_frame({"x": float("nan")})
    with pytest.raises(FrameRefused):
        encode_frame({"x": {1, 2}})  # type: ignore[dict-item]
    with pytest.raises(FrameRefused):
        encode_frame({"x": "\ud800"})  # a lone surrogate is not UTF-8


class Endless(io.RawIOBase):
    """A source of bytes that never has a newline, and counts what is pulled from it."""

    def __init__(self, total: int) -> None:
        self.remaining = total
        self.pulled = 0

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: Any) -> int:
        count = min(len(buffer), self.remaining)
        buffer[:count] = b"x" * count
        self.remaining -= count
        self.pulled += count
        return count


def test_the_reader_never_pulls_more_than_a_frame_from_a_line_that_never_ends() -> None:
    """The bound is on what is buffered, not only on what is accepted: 64 MiB of "x" is not read to the end."""
    source = Endless(64 * 1024 * 1024)
    got, faults, end = [], [], [0]
    read_frames(io.BufferedReader(source, buffer_size=65536), got.append, faults.append, lambda: end.__setitem__(0, 1))
    assert faults == ["oversized"] and got == [] and end == [0]
    assert source.pulled <= MAX_FRAME_BYTES + 2 + 65536, f"{source.pulled} bytes were pulled from an endless line"
