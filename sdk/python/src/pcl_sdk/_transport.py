"""Framing of ``pcl.engine.v1``: one JSON object per line, 4 MiB, both ways.

The bound is symmetric (ADR-073 P5). The reader never buffers more than
``MAX_FRAME_BYTES + 2`` bytes of a line; a line that is over it, not UTF-8, not
JSON, not an object, or not newline-terminated is a **fault**, reported to the
channel, which stops the engine. A line is never skipped: a peer that wrote one
cannot be trusted with the next.

``NaN`` and ``Infinity`` are not JSON; a frame carrying them is a fault.
"""

from __future__ import annotations

import io
import json
from collections.abc import Callable, Mapping
from typing import Final, Literal, NoReturn

from pcl_sdk._generated_protocol import MAX_FRAME_BYTES
from pcl_sdk._program import JsonValue

type FrameFault = Literal["oversized", "not-utf8", "not-json", "not-an-object", "truncated"]


class FrameRefused(Exception):
    """A frame the host was about to write cannot be written; ``reason`` says why."""

    def __init__(self, reason: Literal["oversized", "not-json"], detail: str) -> None:
        super().__init__(detail)
        self.reason = reason


class FrameFaultError(Exception):
    """A line that is not a frame; ``reason`` is the closed fault."""

    def __init__(self, reason: FrameFault) -> None:
        super().__init__(reason)
        self.reason = reason


def _refuse_constant(name: str) -> NoReturn:
    raise ValueError(f"{name} is not JSON")


def parse_frame(body: bytes) -> Mapping[str, JsonValue]:
    """Parses one line (newline removed); raises :class:`FrameFaultError`."""
    if len(body) > MAX_FRAME_BYTES:
        raise FrameFaultError("oversized")
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        raise FrameFaultError("not-utf8") from None
    try:
        value = json.loads(text, parse_constant=_refuse_constant)
    except (ValueError, RecursionError):
        raise FrameFaultError("not-json") from None
    if not isinstance(value, dict):
        raise FrameFaultError("not-an-object")
    return value


def encode_frame(frame: Mapping[str, JsonValue]) -> bytes:
    """One frame as a line, newline included, at most ``MAX_FRAME_BYTES`` before it."""
    try:
        text = json.dumps(frame, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        data = text.encode("utf-8")
    except (TypeError, ValueError, UnicodeEncodeError, RecursionError) as error:
        # The message names the kind of failure ("Object of type set is not JSON
        # serializable"), never the value.
        raise FrameRefused("not-json", f"the request is not JSON: {type(error).__name__}") from None
    if len(data) > MAX_FRAME_BYTES:
        raise FrameRefused(
            "oversized",
            f"the frame is {len(data)} bytes; the protocol carries at most {MAX_FRAME_BYTES}",
        )
    return data + b"\n"


_LIMIT: Final = MAX_FRAME_BYTES + 2


def read_frames(
    stream: io.BufferedReader,
    on_frame: Callable[[Mapping[str, JsonValue]], None],
    on_fault: Callable[[FrameFault], None],
    on_end: Callable[[], None],
) -> None:
    """Reads ``stream`` until it ends or a fault. Runs in the reader thread.

    Exactly one of ``on_fault`` / ``on_end`` is called, once, last.
    """
    while True:
        try:
            line = stream.readline(_LIMIT)
        except (OSError, ValueError):
            on_end()
            return
        if not line:
            on_end()
            return
        if not line.endswith(b"\n"):
            on_fault("oversized" if len(line) >= _LIMIT else "truncated")
            return
        try:
            frame = parse_frame(line[:-1])
        except FrameFaultError as fault:
            on_fault(fault.reason)
            return
        on_frame(frame)
