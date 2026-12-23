"""The shared conformance corpus, replayed against the real engine through the SDK's own transport (ADR-073 D8).

``tests/engine-protocol/conformance/*.json`` is language independent: the host's frames,
the engine's expected frames, in order. The TypeScript suite replays it in process; this
replays it against the packaged engine process, writing frames with the SDK's encoder and
reading them with the SDK's bounded reader. A frame the engine writes must equal the
fixture's, except the members its ``ignore`` pointers name, which must exist.

This is also the pattern Go, Rust, Java and C# must pass.
"""

from __future__ import annotations

import copy
import json
import queue
import time
from pathlib import Path
from typing import Any

import pytest

from pcl_sdk import Engine
from pcl_sdk._launch import engine_environment, resolve
from pcl_sdk._permissions import GrantBuilder
from pcl_sdk._process import spawn
from pcl_sdk._transport import encode_frame, read_frames

import threading

pytestmark = pytest.mark.engine

CORPUS = Path(__file__).resolve().parents[3] / "tests" / "engine-protocol" / "conformance"
FIXTURES = sorted(CORPUS.glob("*.json"))


def drop(value: Any, pointer: str) -> bool:
    keys = [part.replace("~1", "/").replace("~0", "~") for part in pointer.split("/")[1:]]
    current = value
    for key in keys[:-1]:
        if isinstance(current, list):
            current = current[int(key)]
        elif isinstance(current, dict) and key in current:
            current = current[key]
        else:
            return False
    last = keys[-1]
    if isinstance(current, list):
        if int(last) < len(current):
            current[int(last)] = None
            return True
        return False
    if isinstance(current, dict) and last in current:
        del current[last]
        return True
    return False


def test_the_corpus_is_there() -> None:
    assert len(FIXTURES) >= 14


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda p: p.name)
def test_the_corpus_replays_against_the_real_engine(engine: Engine, fixture: Path) -> None:
    document = json.loads(fixture.read_text("utf8"))
    verified = resolve(engine)
    process = spawn(verified.command(GrantBuilder().build()), engine_environment(), verified.cwd)
    frames: queue.Queue[Any] = queue.Queue()
    ended = threading.Event()
    threading.Thread(
        target=read_frames,
        args=(process.stdout, frames.put, lambda fault: frames.put(("fault", fault)), ended.set),
        daemon=True,
    ).start()
    threading.Thread(target=lambda: process.stderr.read(), daemon=True).start()
    seen: list[str] = []
    try:
        for index, step in enumerate(document["exchange"]):
            if "silentMs" in step:
                time.sleep(step["silentMs"] / 1000)
                continue
            if step["from"] == "host":
                line = encode_frame(step["frame"])
                assert process.stdin is not None
                process.stdin.write(line)
                process.stdin.flush()
                continue
            actual = copy.deepcopy(frames.get(timeout=120))
            assert not (isinstance(actual, tuple) and actual and actual[0] == "fault"), f"step {index}: {actual}"
            seen.append(json.dumps(actual))
            expected = copy.deepcopy(step["frame"])
            for pointer in step.get("ignore", []):
                assert drop(actual, pointer), f"{fixture.name} step {index}: {pointer} is present"
                drop(expected, pointer)
            assert actual == expected, f"{fixture.name} step {index}"
        time.sleep(0.2)
        assert frames.empty(), f"{fixture.name}: frames after the last step: {list(frames.queue)}"
        for forbidden in document.get("forbidden", []):
            assert not any(forbidden in text for text in seen), f"{fixture.name}: {forbidden!r} crossed the protocol"
    finally:
        process.close_stdin()
        process.wait(30)
        process.kill()
        process.release()
