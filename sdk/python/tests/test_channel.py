"""The channel's faults, over a stand-in engine (ADR-073 P2, P3, P4, P5, P7, P13).

The faults are the ones the real engine cannot be made to commit: a line that is not a
frame, a frame over 4 MiB, a crash, an answer to nothing, a callback id that goes
backwards. Each ends the session closed: the engine is stopped, every call in flight
fails with an ``EngineError`` carrying a closed code, a counter moves, a log line names
the reason and nothing else.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any

import pytest

from pcl_sdk import EngineError, UsageError
from pcl_sdk._channel import CALLBACK_CONTEXT, CallbackCall, Channel, CallbackHandler
from pcl_sdk._launch import engine_environment
from pcl_sdk._generated_errors import ProviderInvocationError
from pcl_sdk._process import spawn
from pcl_sdk._program import JsonValue

Command = Callable[..., list[str]]

INIT: dict[str, JsonValue] = {"protocol": "pcl.engine.v1"}


async def open_channel(
    command: list[str],
    tmp: Path,
    handlers: Mapping[str, CallbackHandler] | None = None,
    *,
    max_callbacks: int = 8,
) -> Channel:
    process = spawn(command, engine_environment(), str(tmp))
    channel = Channel(
        process, loop=asyncio.get_running_loop(), handlers=handlers or {}, max_callbacks=max_callbacks
    )
    assert await channel.request("engine/initialize", INIT) is not None
    return channel


async def settle(predicate: Callable[[], bool], seconds: float = 10.0) -> None:
    for _ in range(int(seconds / 0.02)):
        if predicate():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("condition not reached in time")


def engine_exited(channel: Channel) -> bool:
    return channel._process.poll() is not None


# ── P5: a line that is not a frame ends the session ───────────────────────────


@pytest.mark.parametrize(
    "script",
    [
        pytest.param([{"raw": "this is not a protocol frame"}], id="text"),
        pytest.param([{"raw": "[1, 2, 3]"}], id="not-an-object"),
        pytest.param([{"raw": '{"jsonrpc":"2.0","id":99,"result":{"x":NaN}}'}], id="nan"),
        pytest.param([{"frame": {"jsonrpc": "1.0", "id": 1, "result": {}}}], id="wrong-version"),
        pytest.param([{"frame": {"jsonrpc": "2.0", "id": 77, "result": {}}}], id="answer-to-nothing"),
        pytest.param(
            [{"frame": {"jsonrpc": "2.0", "method": "unknown/notification", "params": {}}}], id="unknown-notification"
        ),
        pytest.param([{"frame": {"jsonrpc": "2.0", "id": "$trigger", "result": {}, "error": {"code": "X", "message": "m"}}}], id="result-and-error"),
    ],
)
async def test_non_protocol_line_stops_engine(
    fake_engine_command: Command, tmp_path: Path, script: list[dict[str, Any]], caplog: pytest.LogCaptureFixture
) -> None:
    channel = await open_channel(fake_engine_command("script", script=script), tmp_path)
    with caplog.at_level(logging.ERROR, logger="pcl_sdk"):
        with pytest.raises(EngineError) as pending:
            await asyncio.wait_for(channel.request("program/check", {"source": {"text": "x"}}), 10)
        assert pending.value.code == "PROTOCOL_VIOLATION"
        await settle(lambda: engine_exited(channel))
    assert channel.counters.snapshot()["frame-refused"] == 1
    with pytest.raises(EngineError) as later:
        await channel.request("program/check", {"source": {"text": "x"}})
    assert later.value.code == "PROTOCOL_VIOLATION", "no call is served by an engine that broke the protocol"
    assert any("protocol violation" in r.getMessage() for r in caplog.records)
    await channel.aclose(2.0)


async def test_oversized_engine_frame_fails_closed(fake_engine_command: Command, tmp_path: Path) -> None:
    channel = await open_channel(fake_engine_command("script", script=[{"big": 4 * 1024 * 1024 + 1024}]), tmp_path)
    started = asyncio.get_running_loop().time()
    with pytest.raises(EngineError) as pending:
        await asyncio.wait_for(channel.request("program/check", {"source": {"text": "x"}}), 15)
    assert pending.value.code == "PROTOCOL_VIOLATION"
    assert asyncio.get_running_loop().time() - started < 15
    await settle(lambda: engine_exited(channel))
    assert channel.counters.snapshot()["frame-refused"] == 1
    await channel.aclose(2.0)


async def test_oversized_request_is_refused_before_it_is_written(fake_engine_command: Command, tmp_path: Path) -> None:
    """The bound holds outward too: the host never writes a frame over 4 MiB."""
    log = tmp_path / "received.log"
    channel = await open_channel(fake_engine_command("echo", log=log), tmp_path)
    with pytest.raises(UsageError) as refused:
        await channel.request("program/check", {"source": {"text": "x" * (4 * 1024 * 1024 + 10)}})
    assert refused.value.code == "FRAME_REFUSED" and "4194304" in refused.value.message
    assert channel.dead is None, "the engine is not at fault and keeps serving"
    assert await channel.request("program/check", {"source": {"text": "ok"}}) == {}
    assert max(len(line) for line in log.read_text("utf8").splitlines()) < 1000, "nothing large reached the engine"
    await channel.aclose(2.0)


async def test_a_request_that_is_not_json_is_refused_before_it_is_written(fake_engine_command: Command, tmp_path: Path) -> None:
    channel = await open_channel(fake_engine_command("echo"), tmp_path)
    with pytest.raises(UsageError) as refused:
        await channel.request("runtime/runWorkflow", {"workflow": "W", "input": {1, 2}})  # type: ignore[dict-item]
    assert refused.value.code == "FRAME_REFUSED" and "not JSON" in refused.value.message
    await channel.aclose(2.0)


# ── P7: an engine that dies fails every call closed ───────────────────────────


async def test_engine_crash_fails_pending_calls_closed(fake_engine_command: Command, tmp_path: Path) -> None:
    channel = await open_channel(fake_engine_command("script", script=[{"exit": 3}]), tmp_path)
    pid = channel.pid
    first = asyncio.ensure_future(channel.request("program/check", {"source": {"text": "a"}}))
    second = asyncio.ensure_future(channel.request("program/check", {"source": {"text": "b"}}))
    results = await asyncio.wait_for(asyncio.gather(first, second, return_exceptions=True), 15)
    for result in results:
        assert isinstance(result, EngineError) and result.code == "ENGINE_EXITED"
    with pytest.raises(EngineError) as later:
        await channel.request("program/check", {"source": {"text": "c"}})
    assert later.value.code == "ENGINE_EXITED"
    assert channel.pid == pid, "no silent restart: a restart would lose the session's state"
    await channel.aclose(2.0)


async def test_engine_exit_increments_counter_and_logs_error(
    fake_engine_command: Command, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    channel = await open_channel(fake_engine_command("script", script=[{"exit": 3}]), tmp_path)
    with caplog.at_level(logging.ERROR, logger="pcl_sdk"):
        with pytest.raises(EngineError):
            await asyncio.wait_for(channel.request("program/check", {"source": {"text": "SECRET-PROMPT-TEXT"}}), 15)
    assert channel.counters.snapshot()["engine-exited"] == 1
    errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert errors and all("engine exited unexpectedly" in r.getMessage() for r in errors)
    assert "SECRET-PROMPT-TEXT" not in caplog.text, "a log line names the reason, never the content"
    await channel.aclose(2.0)


async def test_a_clean_close_is_not_an_exit_the_counters_alarm_on(fake_engine_command: Command, tmp_path: Path) -> None:
    channel = await open_channel(fake_engine_command("echo"), tmp_path)
    await channel.aclose(5.0)
    assert channel.counters.snapshot()["engine-exited"] == 0
    assert engine_exited(channel)
    with pytest.raises((EngineError, UsageError)):
        await channel.request("program/check", {"source": {"text": "x"}})


async def test_a_silent_engine_is_stopped_after_the_grace_not_waited_for_forever(fake_engine_command: Command, tmp_path: Path) -> None:
    channel = await open_channel(fake_engine_command("hold"), tmp_path)
    call = asyncio.ensure_future(channel.request("program/check", {"source": {"text": "x"}}))
    await asyncio.sleep(0.2)
    started = asyncio.get_running_loop().time()
    await channel.aclose(1.0)
    assert engine_exited(channel)
    assert asyncio.get_running_loop().time() - started < 20
    with pytest.raises(EngineError) as pending:
        await call
    assert pending.value.code == "ENGINE_EXITED" and "closed while this call was in flight" in pending.value.message


# ── P3: ids, late answers, cancellation ───────────────────────────────────────


async def test_request_ids_are_monotonic_and_never_reused(fake_engine_command: Command, tmp_path: Path) -> None:
    log = tmp_path / "received.log"
    channel = await open_channel(fake_engine_command("echo", log=log), tmp_path)
    for _ in range(5):
        await channel.request("program/check", {"source": {"text": "x"}})
    task = asyncio.ensure_future(channel.request("program/check", {"source": {"text": "x"}}))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    for _ in range(5):
        await channel.request("program/check", {"source": {"text": "x"}})
    await channel.aclose(3.0)
    ids = [json.loads(line)["id"] for line in log.read_text("utf8").splitlines() if line.strip()]
    assert ids == sorted(ids) and len(ids) == len(set(ids)) and ids[0] == 1


async def test_a_cancelled_call_tells_the_engine_and_its_late_answer_is_discarded_and_counted(
    fake_engine_command: Command, tmp_path: Path
) -> None:
    log = tmp_path / "received.log"
    channel = await open_channel(
        fake_engine_command("script", script=[{"sleep": 0.6}, {"reply": {"late": True}}], log=log), tmp_path
    )
    task = asyncio.ensure_future(channel.request("program/check", {"source": {"text": "x"}}))
    await asyncio.sleep(0.15)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await settle(lambda: channel.counters.snapshot()["cancelled-answer"] >= 1, 15)
    received = [json.loads(line) for line in log.read_text("utf8").splitlines() if line.strip()]
    assert any(f.get("method") == "runtime/cancel" and f["params"] == {"request": 2} for f in received)
    # The next call is answered by its own answer, never by the late one.
    assert await channel.request("program/check", {"source": {"text": "y"}}) == {}
    await channel.aclose(3.0)


# ── P2, P3, P4: callbacks ─────────────────────────────────────────────────────


def callback(callback_id: int, method: str, params: dict[str, Any], origin: object = "$trigger") -> dict[str, Any]:
    return {"frame": {"jsonrpc": "2.0", "id": callback_id, "method": method, "origin": origin, "params": params}}


CAPABILITY_PARAMS = {
    "capability": "Search",
    "arguments": {"query": "outage"},
    "context": {"persona": "Analyst", "agent": None, "caller": "alice@example.com"},
}


def replies(log: Path) -> list[dict[str, Any]]:
    frames = [json.loads(line) for line in log.read_text("utf8").splitlines() if line.strip()]
    return [f for f in frames if "method" not in f]


async def test_callback_exception_text_never_leaves_python_at_the_channel(
    fake_engine_command: Command, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    marker = "PCL-SECRET-MARKER-7f3a"
    log = tmp_path / "received.log"

    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        raise RuntimeError(marker)

    script = [
        callback(1, "host/capability.invoke", CAPABILITY_PARAMS),
        {"sleep": 0.5},
        {"error": {"code": "PROVIDER_INVOCATION", "message": "Provider \"py\" failed for persona \"Analyst\""}},
    ]
    channel = await open_channel(
        fake_engine_command("script", script=script, log=log), tmp_path, {"host/capability.invoke": capability}
    )
    with caplog.at_level(logging.DEBUG, logger="pcl_sdk"):
        with pytest.raises(ProviderInvocationError) as failed:
            await channel.request("runtime/send", {"target": "Analyst", "text": "go"})
    # The reply is exactly {code, type}.
    (reply,) = replies(log)
    assert reply == {"jsonrpc": "2.0", "id": 1, "error": {"code": "CALLBACK_FAILED", "type": "RuntimeError"}}
    assert marker not in log.read_text("utf8") and marker not in caplog.text
    assert marker not in str(failed.value) and marker not in repr(failed.value)
    # The exception that caused the failure is the cause, correlated by the call that made the callback.
    assert isinstance(failed.value.__cause__, RuntimeError) and failed.value.__cause__.args == (marker,)
    assert channel.counters.snapshot()["callback-failed"] == 1
    await channel.aclose(2.0)


async def test_a_callback_the_host_did_not_register_has_no_handler_and_is_refused(
    fake_engine_command: Command, tmp_path: Path
) -> None:
    log = tmp_path / "received.log"
    called: list[str] = []

    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        called.append("capability")
        return {"value": 1}

    script = [
        callback(1, "host/verifier.check", {"verifier": "x"}),
        {"sleep": 0.4},
        {"reply": {}},
    ]
    channel = await open_channel(
        fake_engine_command("script", script=script, log=log), tmp_path, {"host/capability.invoke": capability}
    )
    await channel.request("runtime/send", {"target": "A", "text": "t"})
    (reply,) = replies(log)
    assert reply["error"] == {"code": "METHOD_NOT_FOUND", "type": "UnknownCallback"}
    assert called == []
    await channel.aclose(2.0)


async def test_a_callback_id_that_goes_backwards_is_a_violation(fake_engine_command: Command, tmp_path: Path) -> None:
    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        return {"value": 1}

    script = [
        callback(5, "host/capability.invoke", CAPABILITY_PARAMS),
        callback(5, "host/capability.invoke", CAPABILITY_PARAMS),
        {"sleep": 2},
    ]
    channel = await open_channel(
        fake_engine_command("script", script=script), tmp_path, {"host/capability.invoke": capability}
    )
    with pytest.raises(EngineError) as pending:
        await asyncio.wait_for(channel.request("runtime/send", {"target": "A", "text": "t"}), 15)
    assert pending.value.code == "PROTOCOL_VIOLATION"
    await channel.aclose(2.0)


async def test_the_engine_cancelling_a_callback_cancels_the_python_task_and_nothing_is_replied(
    fake_engine_command: Command, tmp_path: Path
) -> None:
    log = tmp_path / "received.log"
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        started.set()
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return {"value": 1}

    script = [
        callback(1, "host/capability.invoke", CAPABILITY_PARAMS),
        {"sleep": 0.5},
        {"frame": {"jsonrpc": "2.0", "method": "callback/cancel", "params": {"id": 1}}},
        {"sleep": 0.3},
        {"reply": {}},
    ]
    channel = await open_channel(
        fake_engine_command("script", script=script, log=log), tmp_path, {"host/capability.invoke": capability}
    )
    await channel.request("runtime/send", {"target": "A", "text": "t"})
    assert started.is_set() and cancelled.is_set(), "cancellation reached the task"
    assert replies(log) == [], "a cancelled callback is not answered: its id is abandoned"
    await channel.aclose(2.0)


async def test_callbacks_beyond_the_declared_bulkhead_are_refused_without_a_queue(
    fake_engine_command: Command, tmp_path: Path
) -> None:
    log = tmp_path / "received.log"
    release = asyncio.Event()

    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        await release.wait()
        return {"value": 1}

    script = [
        callback(1, "host/capability.invoke", CAPABILITY_PARAMS),
        callback(2, "host/capability.invoke", CAPABILITY_PARAMS),
        {"sleep": 0.6},
        {"reply": {}},
    ]
    channel = await open_channel(
        fake_engine_command("script", script=script, log=log),
        tmp_path,
        {"host/capability.invoke": capability},
        max_callbacks=1,
    )
    call = asyncio.ensure_future(channel.request("runtime/send", {"target": "A", "text": "t"}))
    await asyncio.sleep(0.3)
    release.set()
    await call
    answered = {r["id"]: r for r in replies(log)}
    assert answered[2]["error"] == {"code": "BULKHEAD_FULL", "type": "Bulkhead"}
    assert answered[1]["result"] == {"value": 1}
    assert channel.counters.snapshot()["bulkhead-full"] == 1
    await channel.aclose(2.0)


async def test_a_request_made_inside_a_callback_names_the_callback_it_is_within(
    fake_engine_command: Command, tmp_path: Path
) -> None:
    log = tmp_path / "received.log"
    seen: list[tuple[int, int] | None] = []
    holder: list[Channel] = []

    async def capability(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
        context = CALLBACK_CONTEXT.get()
        seen.append(context)
        assert context is not None and context[0] == holder[0].id
        await holder[0].request("program/check", {"source": {"text": "x"}}, within=context[1])
        return {"value": 1}

    script = [callback(7, "host/capability.invoke", CAPABILITY_PARAMS), {"sleep": 0.6}, {"reply": {}}]
    channel = await open_channel(
        fake_engine_command("script", script=script, log=log), tmp_path, {"host/capability.invoke": capability}
    )
    holder.append(channel)
    await channel.request("runtime/send", {"target": "A", "text": "t"})
    assert seen == [(channel.id, 7)]
    inner = [json.loads(line) for line in log.read_text("utf8").splitlines() if '"program/check"' in line]
    assert inner and inner[0]["within"] == 7
    assert CALLBACK_CONTEXT.get() is None, "the context does not leak out of the task that served the callback"
    await channel.aclose(2.0)


_ = (Awaitable, os)


# ── P5: stderr is drained, bounded, and never shown ───────────────────────────


async def test_stderr_is_drained_continuously_and_its_content_never_surfaces(
    fake_engine_command: Command, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Ten times the size of an OS pipe buffer: an engine whose stderr is not read would block on it.
    script = [{"stderr": 2_000_000}, {"stderr": 2_000_000}, {"reply": {"ok": True}}]
    channel = await open_channel(fake_engine_command("script", script=script), tmp_path)
    with caplog.at_level(logging.INFO, logger="pcl_sdk"):
        assert await asyncio.wait_for(channel.request("program/check", {"source": {"text": "x"}}), 30) == {"ok": True}
    await settle(lambda: channel._state.stderr_bytes >= 4_000_000)
    assert "eeee" not in caplog.text, "stderr is logged at DEBUG only, truncated; it is in no exception and no INFO line"
    await channel.aclose(2.0)


# ── P8: what the engine announces is checked against its manifest ─────────────


@pytest.mark.parametrize(
    ("announced_differs", "what"),
    [("digest", "its digest"), ("version", "its version"), ("node", "its Node version")],
)
async def test_an_engine_that_announces_other_than_its_manifest_says_is_refused_and_counted(
    fake_engine_command: Command, tmp_path: Path, announced_differs: str, what: str
) -> None:
    from pcl_sdk._launch import EngineManifest, VerifiedEngine
    from pcl_sdk._options import Settings, build

    # What the stand-in announces: digest sha256:00..0, version 26.2.2, node v26.8.1.
    expected = {"digest": "sha256:" + "0" * 64, "version": "26.2.2", "node": "v26.8.1"}
    expected[announced_differs] = {"digest": "sha256:" + "1" * 64, "version": "9.9.9", "node": "v22.0.0"}[announced_differs]
    manifest = EngineManifest(
        version=expected["version"],
        protocol="pcl.engine.v1",
        release=False,
        platform="win32",
        arch="x64",
        libc=None,
        binary_file="pcl-engine.bin",
        binary_sha256="0" * 64,
        bundle_file=None,
        bundle_sha256=None,
        node_version=expected["node"],
        commit=None,
        dirty=None,
    )
    verified = VerifiedEngine(
        argv=("/engine",), cwd=str(tmp_path), variant="sea", manifest=manifest,
        digest=expected["digest"], node=(26, 8, 1), allow_net_flag=True,
    )
    process = spawn(fake_engine_command("echo"), engine_environment(), str(tmp_path))
    channel = Channel(process, loop=asyncio.get_running_loop(), handlers={}, max_callbacks=8)
    params, _ = build(Settings())
    with pytest.raises(EngineError) as refused:
        await channel.initialize(params, verified)
    assert refused.value.code == "ENGINE_DIGEST_MISMATCH" and what in refused.value.message
    assert channel.counters.snapshot()["digest-refused"] == 1
    await settle(lambda: engine_exited(channel))
    await channel.aclose(2.0)
