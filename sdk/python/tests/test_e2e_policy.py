"""What the SDK keeps in, end to end: callback text, content in events, re-entrance (ADR-073 P2, P4, P13).

Each test drives the real engine and then looks at everything that left the Python
side or came back: the frames, the events, the log, the exceptions.
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from collections.abc import Mapping, Sequence
from typing import Any

import pytest

import pcl_sdk
from pcl_sdk import (
    ApprovalDecision,
    ApprovalRequest,
    Approver,
    Bridge,
    CapabilityContext,
    Engine,
    EngineError,
    EventsOverflowError,
    GenerationRequest,
    GenerationResponse,
    JsonValue,
    KnowledgeStore,
    PclError,
    ProgramText,
    Resolver,
    ResolverResolveParams,
    ResolverVerdict,
    SharedKnowledge,
    UsageError,
    Verifier,
    VerifierCheckParams,
    VerifierResult,
)
from support import (
    APPROVAL,
    CAPABILITY,
    CAPABILITIES,
    GATE,
    PERSONA,
    SHARE,
    ScriptedProvider,
    stop,
    tool_call,
)
from test_e2e_extension_points import ACCESS

pytestmark = pytest.mark.engine

MARKER = "PCL-SECRET-MARKER-7f3a"


def program(text: str) -> ProgramText:
    return ProgramText(text, "app.pcl")


class Boom(Exception):
    """An exception whose text is the marker."""


# ── P2: the text of an exception raised in Python never crosses ───────────────


class RaisingProvider(ScriptedProvider):
    async def generate(self, request: GenerationRequest) -> GenerationResponse:
        raise Boom(MARKER)


class RaisingVerifier(Verifier):
    id = "host.check"

    async def run(self, check: VerifierCheckParams) -> VerifierResult:
        raise Boom(MARKER)


class RaisingApprover(Approver):
    async def decide(self, request: ApprovalRequest) -> ApprovalDecision:
        raise Boom(MARKER)


class RaisingStore(KnowledgeStore):
    async def put(self, entry: SharedKnowledge) -> None:
        raise Boom(MARKER)

    async def get(self, id: str) -> SharedKnowledge | None:  # noqa: A002
        raise Boom(MARKER)

    async def list(self, topic: str) -> Sequence[SharedKnowledge]:
        raise Boom(MARKER)

    async def remove(self, id: str) -> bool:  # noqa: A002
        raise Boom(MARKER)


class RaisingResolver(Resolver):
    id = "host.sandbox"

    async def resolve(self, request: ResolverResolveParams) -> ResolverVerdict:
        raise Boom(MARKER)


async def raising_capability(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
    raise Boom(MARKER)


async def drive(point: str, engine: Engine, events: list[Any]) -> list[BaseException]:
    """Opens a runtime whose ``point`` raises the marker, uses it, and returns what came out."""
    raised: list[BaseException] = []
    config: dict[str, Any] = {"engine": engine, "events": "content", "observations": True}
    if point == "provider":
        text, config["providers"] = PERSONA, {"py": RaisingProvider()}
    elif point == "capability":
        text = CAPABILITY
        config["providers"] = {"py": ScriptedProvider(tool_call(), stop("relayed"))}
        config["capabilities"] = {"Search": raising_capability}
    elif point == "verifier":
        text = GATE
        config["providers"] = {"py": ScriptedProvider(stop())}
        config["verifiers"] = [RaisingVerifier()]
    elif point == "approver":
        text = APPROVAL
        config["providers"] = {"py": ScriptedProvider(stop())}
        config["approvals"] = RaisingApprover()
    elif point == "knowledge":
        text = SHARE
        config["providers"] = {"py": ScriptedProvider(stop())}
        config["knowledge_store"] = RaisingStore()
    else:
        text = ACCESS
        config["providers"] = {
            "py": ScriptedProvider(tool_call("ReadFile", {"path": "/srv/data/report.txt"}), stop("relayed"))
        }
        config["capabilities"] = {"ReadFile": _never_reached}
        config["resolvers"] = [RaisingResolver()]
    async with pcl_sdk.Runtime.open(program(text), **config) as rt:
        stream = rt.events(content=True)

        async def collect() -> None:
            async for event in stream:
                events.append(event)

        collector = asyncio.ensure_future(collect())
        try:
            await rt.activate("Analyst")
            if point == "verifier":
                await rt.run_workflow("Review", "the incident")
            elif point == "approver":
                await rt.run_workflow("Release", "v1")
            elif point == "knowledge":
                await rt.share("Analyst", "notes", "a note")
            else:
                await rt.send("Analyst", "go")
        except PclError as error:
            raised.append(error)
        await asyncio.sleep(0.2)
        await stream.aclose()
        await collector
        assert rt.counters()["callback-failed"] >= 1, f"{point}: the callback was reached and failed"
    return raised


async def _never_reached(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
    return {"ok": True}


@pytest.mark.parametrize("point", ["provider", "capability", "verifier", "approver", "knowledge", "resolver"])
async def test_callback_exception_text_never_leaves_python(
    engine: Engine, tap: Any, caplog: pytest.LogCaptureFixture, point: str
) -> None:
    events: list[Any] = []
    with caplog.at_level(logging.DEBUG):
        raised = await drive(point, engine, events)
    # Not in a single frame the host wrote or the engine wrote, nor in an event, nor a log line.
    assert MARKER not in tap.text(), f"{point}: the marker crossed the protocol"
    assert all(MARKER not in repr(event) and MARKER not in str(event.data) for event in events)
    assert all(MARKER not in str(event.content) for event in events), "not even in the raw events"
    assert MARKER not in caplog.text
    assert events, "the runtime did emit events: the check above looked at something"
    # The error the failed call raised says what the engine classified, never the text, and
    # carries the Python exception as its cause, so a developer can still see it.
    for error in raised:
        assert isinstance(error, PclError)
        assert MARKER not in str(error) and MARKER not in repr(error) and MARKER not in error.message
        assert isinstance(error.__cause__, Boom) and error.__cause__.args == (MARKER,)
    if point in ("provider", "verifier", "approver", "knowledge"):
        assert raised, f"{point}: the failure reached the caller as a PclError"


# ── P13: events are content free by default ───────────────────────────────────

PROMPT = "PROMPT-MARKER-91c2"
ANSWER = "ANSWER-MARKER-5d7e"


async def collect_events(rt: pcl_sdk.Runtime, content: bool) -> tuple[list[Any], asyncio.Task[None]]:
    stream = rt.events(content=content)
    seen: list[Any] = []

    async def run() -> None:
        async for event in stream:
            seen.append(event)

    return seen, asyncio.ensure_future(run())


async def test_events_are_content_free_by_default(engine: Engine, tap: Any) -> None:
    async with pcl_sdk.Runtime.open(
        program(PERSONA), providers={"py": ScriptedProvider(stop(ANSWER))}, engine=engine
    ) as rt:
        seen, task = await collect_events(rt, content=False)
        await rt.activate("Analyst")
        await rt.send("Analyst", PROMPT)
        await asyncio.sleep(0.3)
    await task
    assert seen, "there were events"
    for event in seen:
        assert event.content is None
        shown = repr(event) + str(event.data) + event.message
        assert PROMPT not in shown and ANSWER not in shown
    # The engine did not even send the raw events: no frame carries a `content` member.
    notifications = [f for f in tap.received if f.get("method") == "event"]
    assert notifications and all("content" not in f["params"] for f in notifications)
    # The opt-in needs a runtime opened for it: the subscription is fixed at initialize (P12).
    with pytest.raises(UsageError) as refused:
        async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider()}, engine=engine) as rt2:
            rt2.events(content=True)
    assert "events='content'" in str(refused.value)


async def test_each_event_carries_the_summary_its_type_declares(engine: Engine) -> None:
    """``data`` is typed by the variant's closed shape (schema EventParams), not a bare mapping."""
    from pcl_sdk._generated_protocol import PersonaActivatedEvent, PersonaActivatedEventData

    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        seen, task = await collect_events(rt, content=False)
        await rt.activate("Analyst")
        await asyncio.sleep(0.3)
    await task
    activated = [event for event in seen if isinstance(event, PersonaActivatedEvent)]
    assert len(activated) == 1
    assert isinstance(activated[0].data, PersonaActivatedEventData)
    assert activated[0].data.persona == "Analyst"
    assert activated[0].to_wire()["data"] == {"personaId": activated[0].data.persona_id, "persona": "Analyst"}


async def test_the_raw_events_are_an_explicit_opt_in_and_are_stripped_otherwise(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(
        program(PERSONA), providers={"py": ScriptedProvider(stop(ANSWER))}, events="content", engine=engine
    ) as rt:
        plain, plain_task = await collect_events(rt, content=False)
        raw, raw_task = await collect_events(rt, content=True)
        await rt.activate("Analyst")
        await rt.send("Analyst", PROMPT)
        await asyncio.sleep(0.3)
    await asyncio.gather(plain_task, raw_task)
    assert all(e.content is None and PROMPT not in repr(e) for e in plain), "content=False strips what the engine sent"
    texts = " ".join(str(e.content) for e in raw)
    assert PROMPT in texts and ANSWER in texts, "content=True is the raw stream, prompts and answers included"
    assert all(PROMPT not in repr(e) and ANSWER not in repr(e) for e in raw), "and even then a repr shows none of it"


async def test_a_subscriber_that_falls_behind_gets_an_overflow_error_not_a_silent_loss(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(
        program(PERSONA), providers={"py": ScriptedProvider(stop())}, events_queue=2, engine=engine
    ) as rt:
        slow = rt.events()
        await rt.activate("Analyst")
        for _ in range(3):
            await rt.send("Analyst", "go")
        await asyncio.sleep(0.2)
        with pytest.raises(EventsOverflowError):
            await slow.__anext__()
        with pytest.raises(StopAsyncIteration):
            await slow.__anext__()
        assert rt.counters()["events-overflow"] == 1
        assert (await rt.send("Analyst", "still works")).content == "Two incidents."
        fresh = rt.events()
        await rt.deactivate("Analyst")  # a small step: its few events fit the queue
        assert (await asyncio.wait_for(fresh.__anext__(), 60)).type == "persona:deactivated"  # a new subscription is served
        await fresh.aclose()


async def test_observations_need_the_subscription_and_a_failing_sink_does_not_stop_the_reader(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        with pytest.raises(UsageError):
            rt.observations(lambda line: None)
    lines: list[Any] = []

    def sink(line: Any) -> None:
        lines.append(line)
        raise RuntimeError("a sink bug")

    async with pcl_sdk.Runtime.open(
        program(PERSONA), providers={"py": ScriptedProvider()}, observations=True, engine=engine
    ) as rt:
        subscription = rt.observations(sink)
        await rt.activate("Analyst")
        assert (await rt.send("Analyst", "go")).content == "Two incidents."
        subscription.close()


# ── P4: re-entrance is bounded ────────────────────────────────────────────────

RECURSION = (
    'capability Search {\n  description: "Search"\n  input  { query: String }\n  output { total: Int }\n}\n'
    + "".join(
        f'persona P{i} {{\n  intent: "level {i}"\n  provider: py\n  capabilities: [Search]\n}}\n' for i in range(6)
    )
)


async def test_reentrant_send_depth_is_bounded(engine: Engine) -> None:
    attempts: list[int] = []
    refused: list[EngineError] = []
    holder: list[pcl_sdk.Runtime] = []

    async def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        level = len(attempts)
        attempts.append(level)
        try:
            await holder[0].send(f"P{level + 1}", "go deeper")
        except EngineError as error:
            refused.append(error)
        return {"total": level}

    async def ask_then_answer(request: GenerationRequest) -> GenerationResponse:
        # Asks for the capability until it has been answered, then stops.
        answered = any("capability_result" in (m.content or "") for m in request.history or [])
        return stop("answered") if answered else tool_call()

    provider = ScriptedProvider(ask_then_answer)
    bridge = Bridge(max_reentrancy_depth=2)
    async with pcl_sdk.Runtime.open(
        program(RECURSION), providers={"py": provider}, capabilities={"Search": search}, bridge=bridge, engine=engine
    ) as rt:
        holder.append(rt)
        for i in range(6):
            await rt.activate(f"P{i}")
        outer = await rt.send("P0", "start")
        assert outer.content == "answered", "the outermost call finished normally"
        assert len(refused) == 1 and refused[0].code == "REENTRANCE_DEPTH", [e.code for e in refused]
        # Depth 0 (the host's own call), then 1 and 2 are served; the call within depth 2 is the third level down.
        assert attempts == [0, 1, 2], attempts
        await asyncio.sleep(0.2)
        assert rt.counters()["reentrance-depth"] == 1
        assert not rt.closed, "a refused re-entrance does not end the session"


_ = (CAPABILITIES, APPROVAL, dataclasses)


# ── P3, P4: the bridge's deadlines and bulkheads are the host's, declared at initialize ───────────


async def test_a_capability_that_never_answers_fails_closed_at_the_bridge_deadline(engine: Engine) -> None:
    from datetime import timedelta

    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def stuck(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        started.set()
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return {"total": 1}

    provider = ScriptedProvider(tool_call(), stop("went on without it"))
    bridge = Bridge(timeouts=pcl_sdk.CallbackTimeouts(capability=timedelta(milliseconds=800)))
    async with pcl_sdk.Runtime.open(
        program(CAPABILITY), providers={"py": provider}, capabilities={"Search": stuck}, bridge=bridge, engine=engine
    ) as rt:
        await rt.activate("Analyst")
        response = await rt.send("Analyst", "go")
        # The runtime itself would have waited for ever (it calls a capability with no timeout):
        # it was the bridge's deadline that ended it, told the host (callback/cancel), and the call went on.
        assert response.content == "went on without it"
        await asyncio.wait_for(cancelled.wait(), 30)
        assert started.is_set()
        await asyncio.sleep(0.3)
        assert rt.counters()["callback-timeout"] >= 1


async def test_requests_beyond_the_declared_bulkhead_are_refused_at_once_without_a_queue(engine: Engine) -> None:
    release = asyncio.Event()
    started = asyncio.Event()

    async def held(request: GenerationRequest) -> GenerationResponse:
        started.set()
        await release.wait()
        return stop()

    async with pcl_sdk.Runtime.open(
        program(PERSONA), providers={"py": ScriptedProvider(held)}, bridge=Bridge(max_requests_in_flight=1), engine=engine
    ) as rt:
        await rt.activate("Analyst")
        first = asyncio.ensure_future(rt.send("Analyst", "one"))
        await asyncio.wait_for(started.wait(), 30)
        with pytest.raises(EngineError) as refused:
            await rt.send("Analyst", "two")
        assert refused.value.code == "BULKHEAD_FULL"
        release.set()
        assert (await first).content == "Two incidents."
        await asyncio.sleep(0.2)
        assert rt.counters()["bulkhead-full"] >= 1


# ── the caller ────────────────────────────────────────────────────────────────


async def test_the_caller_is_in_no_repr_log_event_or_exception(engine: Engine, caplog: pytest.LogCaptureFixture) -> None:
    caller = "alice.person@example.com"
    events: list[Any] = []
    seen: list[CapabilityContext] = []

    async def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        seen.append(ctx)
        raise Boom("handler failed")

    provider = ScriptedProvider(tool_call(), stop("done"))
    with caplog.at_level(logging.DEBUG):
        async with pcl_sdk.Runtime.open(
            program(CAPABILITY), providers={"py": provider}, capabilities={"Search": search}, events="content", engine=engine
        ) as rt:
            stream = rt.events(content=True)

            async def collect() -> None:
                async for event in stream:
                    events.append(event)

            collector = asyncio.ensure_future(collect())
            await rt.activate("Analyst")
            await rt.send("Analyst", "go", caller=caller)
            with pytest.raises(PclError) as refused:
                await rt.send("Analyst", "x", args={"bad": "arg"}, caller=caller)
            await asyncio.sleep(0.2)
            shown = [repr(rt), str(refused.value), repr(refused.value), repr(rt.engine), repr(rt.diagnostics)]
            await stream.aclose()
            await collector
    assert seen and seen[0].caller == caller, "the handler is told, as in TypeScript"
    assert all(caller not in text for text in shown)
    assert caller not in repr(seen[0]) and caller not in str(seen[0])
    assert caller not in caplog.text
    assert events and all(caller not in repr(e) and caller not in str(e.data) for e in events)
    assert all(caller not in str(e.content) for e in events), "the engine puts it in no event, not even a raw one"
