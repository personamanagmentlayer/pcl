"""The runtime's life, against the real engine: cancellation, a crash, a leak, a clean end (ADR-073 D4 amended A, B; P3, P7).

The engine is a child process; these tests are about what the host sees when it is asked
to stop, is stopped, or simply goes away.
"""

from __future__ import annotations

import asyncio
import gc
import os
import signal
import sys
import time
from pathlib import Path
from typing import Any

import pytest

import pcl_sdk
from pcl_sdk import Engine, EngineError, GenerationRequest, GenerationResponse, ProgramText, UsageError
from support import ENGINE_VERSION, PERSONA, ScriptedProvider, stop

pytestmark = pytest.mark.engine


def program(text: str = PERSONA) -> ProgramText:
    return ProgramText(text, "app.pcl")


def alive(pid: int) -> bool:
    from test_lifecycle import pid_alive

    return pid_alive(pid)


async def until(predicate: Any, seconds: float = 30.0) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.05)
    raise AssertionError("condition not reached in time")


async def test_cancelling_a_call_cancels_the_provider_task_and_raises_cancellederror(engine: Engine) -> None:
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def blocked(request: GenerationRequest) -> GenerationResponse:
        started.set()
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        raise AssertionError("unreachable")

    # The first call blocks; the second is answered.
    async with pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider(blocked, stop())}, engine=engine) as rt:
        await rt.activate("Analyst")
        with pytest.raises(TimeoutError):
            # The timeout starts once the provider is running: on a loaded host the engine can
            # take seconds to reach it, and a call cancelled before that never calls the provider.
            async with asyncio.timeout(None) as scope:
                call = asyncio.ensure_future(rt.send("Analyst", "go"))
                await asyncio.wait_for(started.wait(), 120)
                scope.reschedule(asyncio.get_running_loop().time() + 0.3)
                await call
        # runtime/cancel reached the engine, which told the host to stop the callback (P3).
        await asyncio.wait_for(cancelled.wait(), 30)
        assert started.is_set()
        await until(lambda: rt.counters()["cancelled-answer"] == 1)
        # And the session is intact: the next call is answered by its own answer.
        assert (await rt.send("Analyst", "again")).content == "Two incidents."


async def test_engine_crash_with_a_call_in_flight_fails_it_closed_and_there_is_no_restart(engine: Engine) -> None:
    started = asyncio.Event()

    async def blocked(request: GenerationRequest) -> GenerationResponse:
        started.set()
        await asyncio.sleep(3600)
        raise AssertionError("unreachable")

    rt = await pcl_sdk.Runtime.start(program(), providers={"py": ScriptedProvider(blocked)}, engine=engine)
    try:
        await rt.activate("Analyst")
        pid = rt._session.channel.pid
        call = asyncio.ensure_future(rt.send("Analyst", "go"))
        await asyncio.wait_for(started.wait(), 30)
        if sys.platform == "win32":
            os.system(f"taskkill /F /PID {pid} >NUL 2>&1")
        else:
            os.kill(pid, signal.SIGKILL)
        with pytest.raises(EngineError) as failed:
            await asyncio.wait_for(call, 30)
        assert failed.value.code == "ENGINE_EXITED"
        assert rt.closed and rt.counters()["engine-exited"] == 1
        with pytest.raises(EngineError) as later:
            await rt.send("Analyst", "again")
        assert later.value.code == "ENGINE_EXITED"
        assert rt._session.channel.pid == pid, "the same dead process: nothing was restarted"
        assert not alive(pid)
    finally:
        await rt.aclose()


async def test_a_runtime_that_is_dropped_unclosed_warns_and_its_engine_is_killed(engine: Engine) -> None:
    rt = await pcl_sdk.Runtime.start(program(), providers={"py": ScriptedProvider()}, engine=engine)
    pid = rt._session.channel.pid
    assert alive(pid)
    with pytest.warns(ResourceWarning, match="without aclose"):
        del rt
        gc.collect()
    await until(lambda: not alive(pid), 30)


async def test_closing_is_idempotent_and_an_exception_of_the_block_is_never_swallowed(engine: Engine) -> None:
    class Mine(Exception):
        pass

    with pytest.raises(Mine):
        async with pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider()}, engine=engine) as rt:
            pid = rt._session.channel.pid
            raise Mine
    assert not alive(pid) and rt.closed
    await rt.aclose()
    await rt.aclose()
    with pytest.raises(UsageError):
        await rt.send("Analyst", "after close")
    assert rt.counters()["engine-exited"] == 0, "a requested end is not an alarm"


async def test_closing_while_a_call_is_in_flight_cancels_it_and_ends_the_engine(engine: Engine) -> None:
    started = asyncio.Event()

    async def blocked(request: GenerationRequest) -> GenerationResponse:
        started.set()
        await asyncio.sleep(3600)
        raise AssertionError("unreachable")

    rt = await pcl_sdk.Runtime.start(
        program(), providers={"py": ScriptedProvider(blocked)}, shutdown_grace=__import__("datetime").timedelta(seconds=3), engine=engine
    )
    await rt.activate("Analyst")
    pid = rt._session.channel.pid
    call = asyncio.ensure_future(rt.send("Analyst", "go"))
    await asyncio.wait_for(started.wait(), 30)
    begun = time.monotonic()
    await rt.aclose()
    assert time.monotonic() - begun < 60
    with pytest.raises(EngineError) as ended:
        await call
    assert ended.value.code == "ENGINE_EXITED" and "closed while this call was in flight" in ended.value.message
    assert not alive(pid)


async def test_the_runtime_reports_the_engine_it_runs_on(engine: Engine, engine_dir: Path) -> None:
    async with pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        info = rt.engine
        assert info == pcl_sdk.engine_info(engine) or info.digest == pcl_sdk.engine_info(engine).digest
        assert info.protocol == "pcl.engine.v1" and info.version == ENGINE_VERSION
        assert "pid" not in repr(rt) and "Analyst" not in repr(rt)


async def test_two_runtimes_are_two_engines_and_share_nothing(engine: Engine) -> None:
    async with (
        pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider(stop("one"))}, engine=engine) as a,
        pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider(stop("two"))}, engine=engine) as b,
    ):
        assert a._session.channel.pid != b._session.channel.pid
        await a.activate("Analyst")
        with pytest.raises(pcl_sdk.WorkflowConfigurationError):
            await b.send("Analyst", "b has not activated it")
        await b.activate("Analyst")
        assert (await a.send("Analyst", "x")).content == "one" and (await b.send("Analyst", "x")).content == "two"


async def test_the_node_variant_runs_the_embedded_bundle_under_the_same_permissions(
    engine_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``Engine(node=...)`` / ``PCL_ENGINE=node``: the bundle, hashed, under ``--permission`` (ADR-073 P9, P15)."""
    import shutil

    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed on this host: the Node variant cannot be run here")
    from pcl_sdk._options import Settings
    from pcl_sdk._session import open_session

    variant = Engine(directory=engine_dir, node=os.path.abspath(node))
    async with pcl_sdk.Runtime.open(program(), providers={"py": ScriptedProvider()}, engine=variant) as rt:
        assert rt.engine.variant == "node"
        await rt.activate("Analyst")
        assert (await rt.send("Analyst", "go")).content == "Two incidents."
    # The same selection through the environment, with the Node named by absolute path.
    monkeypatch.setenv("PCL_ENGINE", "node")
    monkeypatch.setenv("PCL_NODE", os.path.abspath(node))
    assert pcl_sdk.engine_info(Engine(directory=engine_dir)).variant == "node"
    # And it is confined: a root nobody named is Node's refusal, not the loader's.
    a, b = tmp_path / "a", tmp_path / "b"
    for directory in (a, b):
        directory.mkdir()
        (directory / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
        (directory / "p.pcl").write_text(PERSONA, encoding="utf8")
    session = await open_session(Settings(roots=(str(a),)), color="async", engine=variant)
    try:
        with pytest.raises(pcl_sdk.WorkflowConfigurationError) as refused:
            await session.channel.request("program/check", {"source": {"root": str(b), "path": "p.pcl"}})
        assert "restricted" in refused.value.message.lower()
    finally:
        await session.aclose(5.0)
