"""``pcl_sdk.sync``: a private loop on its own thread, and two colours that are never mixed (ADR-073 D4 amended A).

Colour mismatches are refused **before any engine exists**, so those tests need no engine.
"""

from __future__ import annotations

import asyncio
import threading
import time
import warnings
from collections.abc import Mapping
from typing import Any

import pytest

import pcl_sdk
import pcl_sdk.sync as psync
from pcl_sdk import (
    CapabilityContext,
    CharsPerToken,
    Engine,
    EngineError,
    GenerationRequest,
    GenerationResponse,
    JsonValue,
    ProgramText,
    ProviderCapabilities,
    UsageError,
    Unconstrained,
)
from support import CAPABILITY, PERSONA, ScriptedProvider, stop, tool_call, usage
from test_e2e_policy import RECURSION

NOTHING = Engine(directory="/this/directory/does/not/exist")  # a refusal must come before any engine is looked for


def program(text: str) -> ProgramText:
    return ProgramText(text, "app.pcl")


class SyncEcho(psync.Provider):
    name = "python-host"
    capabilities = ProviderCapabilities(
        streaming=False,
        tool_calling=True,
        vision=False,
        max_tokens=1024,
        max_context_window=8192,
        models=["m1"],
        token_estimate=CharsPerToken(4),
        model_namespace=Unconstrained("test double"),
    )

    def __init__(self) -> None:
        self.threads: list[str] = []

    def generate(self, request: GenerationRequest) -> GenerationResponse:
        self.threads.append(threading.current_thread().name)
        return stop(f"sync: {request.prompt}")


# ── the colours ───────────────────────────────────────────────────────────────


async def test_an_async_extension_point_in_the_sync_facade_is_refused_naming_the_fix() -> None:
    async def capability(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        return {}

    with pytest.raises(UsageError) as refused:
        await asyncio.to_thread(
            lambda: psync.Runtime.start(program(CAPABILITY), capabilities={"Search": capability}, engine=NOTHING)  # type: ignore[arg-type]
        )
    text = str(refused.value)
    assert "capability 'Search'" in text and "plain `def`" in text and "pcl_sdk.Runtime" in text

    with pytest.raises(UsageError) as provider_refused:
        await asyncio.to_thread(
            lambda: psync.Runtime.start(program(PERSONA), providers={"py": ScriptedProvider()}, engine=NOTHING)  # type: ignore[dict-item]
        )
    assert "provider 'py' (generate)" in str(provider_refused.value)


async def test_a_sync_extension_point_in_the_async_runtime_is_refused_naming_the_fix() -> None:
    def capability(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        return {}

    with pytest.raises(UsageError) as refused:
        await pcl_sdk.Runtime.start(program(CAPABILITY), capabilities={"Search": capability}, engine=NOTHING)  # type: ignore[arg-type]
    text = str(refused.value)
    assert "capability 'Search'" in text and "async def" in text and "asyncio.to_thread" in text and "pcl_sdk.sync.Runtime" in text

    with pytest.raises(UsageError) as provider_refused:
        await pcl_sdk.Runtime.start(program(PERSONA), providers={"py": SyncEcho()}, engine=NOTHING)  # type: ignore[dict-item]
    assert "provider 'py' (generate)" in str(provider_refused.value)


async def test_a_provider_that_declares_streaming_must_implement_stream() -> None:
    class Lazy(ScriptedProvider):
        capabilities = ProviderCapabilities(
            streaming=True,
            tool_calling=False,
            vision=False,
            max_tokens=10,
            max_context_window=10,
            models=["m"],
            token_estimate=CharsPerToken(4),
        )

    with pytest.raises(UsageError) as refused:
        await pcl_sdk.Runtime.start(program(PERSONA), providers={"py": Lazy()}, engine=NOTHING)
    assert "declares streaming=True but does not implement `stream`" in str(refused.value)


async def test_an_unknown_option_is_a_typeerror_of_python_not_an_option_ignored() -> None:
    with pytest.raises(TypeError, match="unexpected keyword argument 'sharedBudgets'"):
        pcl_sdk.Runtime.open(program(PERSONA), sharedBudgets=1)  # type: ignore[call-overload]
    with pytest.raises(TypeError, match="unexpected keyword argument 'shared_budgets'"):
        pcl_sdk.Runtime.open(program(PERSONA), shared_budgets={})  # type: ignore[call-overload]
    with pytest.raises(TypeError):
        psync.Runtime.open(program(PERSONA), workflow_timing=1)  # type: ignore[call-overload]


async def test_a_bare_number_is_not_a_duration() -> None:
    with pytest.raises(UsageError) as refused:
        await pcl_sdk.Runtime.start(program(PERSONA), default_timeout=30, engine=NOTHING)  # type: ignore[arg-type]
    assert "datetime.timedelta" in str(refused.value)


@pytest.mark.engine
async def test_the_sync_facade_called_from_a_running_loop_raises_at_once_and_does_not_deadlock(engine: Engine) -> None:
    def open_in_thread() -> psync.Runtime:
        return psync.Runtime.start(program(PERSONA), providers={"py": SyncEcho()}, engine=engine)

    rt = await asyncio.to_thread(open_in_thread)
    try:
        started = time.monotonic()
        with warnings.catch_warnings():
            warnings.simplefilter("error")  # no "coroutine was never awaited"
            with pytest.raises(UsageError) as refused:
                rt.activate("Analyst")  # we are inside a running loop here
            with pytest.raises(UsageError):
                psync.Runtime.start(program(PERSONA), providers={"py": SyncEcho()}, engine=engine)
            with pytest.raises(UsageError):
                psync.check(program(PERSONA), engine=engine)
        assert time.monotonic() - started < 5, "it raised, it did not wait"
        assert "running event loop" in str(refused.value) and "asyncio.to_thread" in str(refused.value)
    finally:
        await asyncio.to_thread(rt.close)


# ── it works, on a thread of its own ──────────────────────────────────────────


@pytest.mark.engine
def test_sync_runtime_sends_and_its_callbacks_run_in_a_pool_never_on_the_loop(engine: Engine) -> None:
    provider = SyncEcho()
    with psync.Runtime.open(program(PERSONA), providers={"py": provider}, engine=engine) as rt:
        rt.activate("Analyst")
        events = rt.events()  # subscribed here, before the send whose events it must carry
        response = rt.send("Analyst", "hello")
        assert response.content == "sync: hello"
        pieces = _first(events, 1)
        assert pieces
    assert provider.threads and all(name.startswith("pcl-callback") for name in provider.threads)
    assert not any(name == "pcl-sdk-loop" for name in provider.threads)
    assert rt.closed
    assert not [t for t in threading.enumerate() if t.name == "pcl-sdk-loop"], "the private loop ends with the runtime"


def _first(iterator: Any, count: int) -> list[Any]:
    out = []
    for item in iterator:
        out.append(item)
        if len(out) >= count:
            break
    return out


@pytest.mark.engine
def test_sync_stream_and_check_generate_twins(engine: Engine) -> None:
    class Streaming(psync.Provider):
        name = "python-host"
        capabilities = ProviderCapabilities(
            streaming=True,
            tool_calling=False,
            vision=False,
            max_tokens=1024,
            max_context_window=8192,
            models=["m1"],
            token_estimate=CharsPerToken(4),
            model_namespace=Unconstrained("test double"),
        )

        def generate(self, request: GenerationRequest) -> GenerationResponse:
            return stop("ab")

        def stream(self, request: GenerationRequest) -> Any:
            yield "a"
            yield "b"
            yield pcl_sdk.GenerationChunkFinal(content="", finish_reason="stop", usage=usage(10))

    with psync.Runtime.open(program(PERSONA), providers={"py": Streaming()}, engine=engine) as rt:
        rt.activate("Analyst")
        pieces = list(rt.stream("Analyst", "go"))
    assert [p.text for p in pieces if not p.done] == ["a", "b"] and pieces[-1].response is not None
    assert psync.check(program(PERSONA), engine=engine).ok is True
    assert "Summarize incidents" in psync.generate(program(PERSONA), "prompt", engine=engine)


@pytest.mark.engine
def test_a_sync_callback_that_sends_is_a_reentrant_call_bounded_by_the_engine(engine: Engine) -> None:
    attempts: list[int] = []
    refused: list[str] = []
    holder: list[psync.Runtime] = []

    def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        level = len(attempts)
        attempts.append(level)
        try:
            holder[0].send(f"P{level + 1}", "go deeper")
        except EngineError as error:
            refused.append(error.code)
        return {"total": level}

    class Asker(psync.Provider):
        name = "python-host"
        capabilities = SyncEcho.capabilities

        def generate(self, request: GenerationRequest) -> GenerationResponse:
            answered = any("capability_result" in (m.content or "") for m in request.history or [])
            return stop("answered") if answered else tool_call()

    with psync.Runtime.open(
        program(RECURSION),
        providers={"py": Asker()},
        capabilities={"Search": search},
        bridge=pcl_sdk.Bridge(max_reentrancy_depth=2),
        engine=engine,
    ) as rt:
        holder.append(rt)
        for i in range(6):
            rt.activate(f"P{i}")
        assert rt.send("P0", "start").content == "answered"
    assert attempts == [0, 1, 2] and refused == ["REENTRANCE_DEPTH"]


@pytest.mark.engine
def test_the_callback_pool_is_bounded_by_the_declared_bulkhead(engine: Engine) -> None:
    running = 0
    peak = 0
    lock = threading.Lock()

    class Slow(psync.Provider):
        name = "python-host"
        capabilities = SyncEcho.capabilities

        def generate(self, request: GenerationRequest) -> GenerationResponse:
            nonlocal running, peak
            with lock:
                running += 1
                peak = max(peak, running)
            time.sleep(0.4)
            with lock:
                running -= 1
            return stop()

    text = "".join(f'persona P{i} {{\n  intent: "p{i}"\n  provider: py\n}}\n' for i in range(4))
    with psync.Runtime.open(
        program(text), providers={"py": Slow()}, bridge=pcl_sdk.Bridge(max_callbacks_in_flight=2), engine=engine
    ) as rt:
        for i in range(4):
            rt.activate(f"P{i}")
        outcomes: list[str] = []

        def send(i: int) -> None:
            try:
                rt.send(f"P{i}", "go")
                outcomes.append("answered")
            except EngineError as error:
                outcomes.append(error.code)
            except pcl_sdk.PclError as error:
                outcomes.append(error.code)

        threads = [threading.Thread(target=send, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(120)
    assert 1 <= peak <= 2, f"{peak} callbacks ran at once under a bulkhead of 2"
    # Beyond the bulkhead the engine refuses at once, without a queue: some of the four failed closed.
    assert len(outcomes) == 4 and "answered" in outcomes


_ = (CAPABILITY, usage)
