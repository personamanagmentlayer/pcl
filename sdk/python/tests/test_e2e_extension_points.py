"""Every extension point, end to end, against the real engine (ADR-073 D8).

One test per point: a provider, a capability, a verifier, an approver, a knowledge store,
a resolver, and the shipped provider the engine itself calls. Each is Python the engine
calls over the protocol; every rule that governs the call (arguments validated before a
capability, its result after, the gate's verdict, budgets) is the engine's, and the
refusals below are the engine's answers, raised as the taxonomy's classes.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from collections.abc import Mapping, Sequence
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, ClassVar

import pytest

import pcl_sdk
from pcl_sdk import (
    ApprovalDecision,
    ApprovalRequest,
    Approver,
    CapabilityContext,
    Engine,
    GateFailedError,
    GenerationRequest,
    JsonValue,
    KnowledgeStore,
    PersonaArgumentError,
    ProgramText,
    ProviderInvocationError,
    Resolver,
    ResolverResolveParams,
    ResolverVerdict,
    Secret,
    SharedKnowledge,
    Verifier,
    VerifierCheckParams,
    VerifierResult,
)

from support import (
    APPROVAL,
    CAPABILITY,
    GATE,
    HOST_SHA,
    PERSONA,
    SHARE,
    ScriptedProvider,
    WORKFLOW,
    stop,
    tool_call,
)

pytestmark = pytest.mark.engine


def program(text: str) -> ProgramText:
    return ProgramText(text, "app.pcl")


# ── provider ──────────────────────────────────────────────────────────────────


async def test_a_python_provider_answers_and_the_engine_judges_what_it_returns(engine: Engine) -> None:
    provider = ScriptedProvider(stop("Two incidents."))
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": provider}, engine=engine) as rt:
        await rt.activate("Analyst")
        response = await rt.send("Analyst", "Summarize the incident")
        assert response.content == "Two incidents."
        assert response.persona_id == "Analyst"
        assert response.metadata.usage is not None and response.metadata.usage.total_tokens == 34
        assert response.confidence is None, "no confidence is invented when the provider declared none"
        (request,) = provider.requests
        assert request.prompt == "Summarize the incident"
        assert request.system_prompt is not None and "Summarize incidents" in request.system_prompt


async def test_a_provider_reply_the_schema_refuses_fails_the_call_and_nothing_repairs_it(engine: Engine) -> None:
    from pcl_sdk import GenerationResponse, TokenUsage

    bad = GenerationResponse(
        content="x", finish_reason="stop", usage=TokenUsage(prompt_tokens=1, completion_tokens=1, total_tokens=-1)
    )
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider(bad)}, engine=engine) as rt:
        await rt.activate("Analyst")
        with pytest.raises(ProviderInvocationError):
            await rt.send("Analyst", "go")
        assert rt.counters()["shape-refused"] >= 1, "the engine counted a reply it refused"


async def test_a_provider_that_streams_yields_pieces_then_the_response(engine: Engine) -> None:
    from support import StreamingProvider

    provider = StreamingProvider(["Two ", "inci", "dents."])
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": provider}, engine=engine) as rt:
        await rt.activate("Analyst")
        pieces = [piece async for piece in rt.stream("Analyst", "go")]
    assert [p.text for p in pieces if not p.done] == ["Two ", "inci", "dents."]
    assert pieces[-1].done and pieces[-1].response is not None
    assert pieces[-1].response.content == "Two incidents."


# ── capability ────────────────────────────────────────────────────────────────


async def test_a_python_capability_is_called_with_validated_arguments_and_its_result_is_validated(engine: Engine) -> None:
    calls: list[tuple[dict[str, JsonValue], CapabilityContext]] = []

    async def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        calls.append((dict(args), ctx))
        return {"total": 2}

    provider = ScriptedProvider(tool_call(), stop("Found two."))
    async with pcl_sdk.Runtime.open(
        program(CAPABILITY), providers={"py": provider}, capabilities={"Search": search}, engine=engine
    ) as rt:
        await rt.activate("Analyst")
        response = await rt.send("Analyst", "go", caller="alice@example.com")
    assert response.content == "Found two."
    ((args, ctx),) = calls
    assert args == {"query": "outage"}
    assert ctx.persona == "Analyst" and ctx.agent is None and ctx.caller == "alice@example.com"
    assert "alice" not in repr(ctx), "the caller is personal data: in no repr"
    # The second request carried the capability's result to the model, inside its data fence.
    assert any("capability_result" in (m.content or "") for m in provider.requests[1].history or [])


async def test_a_capability_result_of_the_wrong_shape_is_refused_by_the_engine_not_by_python(engine: Engine) -> None:
    async def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        return {"total": "two"}  # the program declares output { total: Int }

    provider = ScriptedProvider(tool_call(), stop("Could not search."))
    async with pcl_sdk.Runtime.open(
        program(CAPABILITY), providers={"py": provider}, capabilities={"Search": search}, engine=engine
    ) as rt:
        await rt.activate("Analyst")
        response = await rt.send("Analyst", "go")
    assert response.content == "Could not search."
    relayed = [m.content for m in provider.requests[1].history or [] if "capability_result" in (m.content or "")]
    assert relayed and "REFUSED" in relayed[0], "the engine refused the result and told the model"


async def test_a_capability_that_returns_what_is_not_json_is_a_callback_failure_not_a_converted_value(engine: Engine) -> None:
    async def search(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        return {"total": {1, 2}}  # type: ignore[dict-item]

    provider = ScriptedProvider(tool_call(), stop("done"))
    async with pcl_sdk.Runtime.open(
        program(CAPABILITY), providers={"py": provider}, capabilities={"Search": search}, engine=engine
    ) as rt:
        await rt.activate("Analyst")
        await rt.send("Analyst", "go")
        assert rt.counters()["callback-failed"] == 1


# ── verifier ──────────────────────────────────────────────────────────────────


class Checker(Verifier):
    id = "host.check"

    def __init__(self, status: str) -> None:
        self.status = status
        self.seen: list[VerifierCheckParams] = []

    async def run(self, check: VerifierCheckParams) -> VerifierResult:
        self.seen.append(check)
        return VerifierResult(status=self.status, summary="looked at it")  # type: ignore[arg-type]


async def test_a_python_verifier_passes_the_gate(engine: Engine) -> None:
    checker = Checker("pass")
    async with pcl_sdk.Runtime.open(
        program(GATE), providers={"py": ScriptedProvider(stop("The answer."))}, verifiers=[checker], engine=engine
    ) as rt:
        await rt.activate("Analyst")
        output = await rt.run_workflow("Review", "the incident")
    assert output == "The answer."
    (seen,) = checker.seen
    assert seen.verifier == "host.check" and seen.workflow == "Review" and seen.subject == "The answer."


async def test_a_python_verifier_that_fails_the_gate_raises_the_taxonomys_class(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(
        program(GATE), providers={"py": ScriptedProvider(stop())}, verifiers=[Checker("fail")], engine=engine
    ) as rt:
        await rt.activate("Analyst")
        with pytest.raises(GateFailedError) as refused:
            await rt.run_workflow("Review", "the incident")
        assert refused.value.code == "GATE_FAILED"


# ── approver ──────────────────────────────────────────────────────────────────


class Releaser(Approver):
    def __init__(self, verdict: str) -> None:
        self.verdict = verdict
        self.asked: list[ApprovalRequest] = []

    async def decide(self, request: ApprovalRequest) -> ApprovalDecision:
        self.asked.append(request)
        return ApprovalDecision(
            verdict=self.verdict,  # type: ignore[arg-type]
            decider="human",
            role=request.role,
            approver=HOST_SHA,
            attestation="host",
        )


async def test_a_python_approver_decides_and_the_workflow_goes_on_or_is_refused(engine: Engine) -> None:
    approver = Releaser("approved")
    async with pcl_sdk.Runtime.open(
        program(APPROVAL),
        providers={"py": ScriptedProvider(stop("Ready to ship."))},
        approvals=approver,
        engine=engine,
    ) as rt:
        await rt.activate("Analyst")
        output = await rt.run_workflow("Release", "v1.2")
    assert output == "Ready to ship."
    (asked,) = approver.asked
    assert asked.kind == "step" and asked.role == "release-manager" and asked.target == "release"

    refusing = Releaser("refused")
    async with pcl_sdk.Runtime.open(
        program(APPROVAL),
        providers={"py": ScriptedProvider(stop("Ready to ship."))},
        approvals=refusing,
        engine=engine,
    ) as rt:
        await rt.activate("Analyst")
        with pytest.raises(pcl_sdk.ApprovalRefusedError):
            await rt.run_workflow("Release", "v1.2")


# ── knowledge store ───────────────────────────────────────────────────────────


class MemoryKnowledge(KnowledgeStore):
    def __init__(self) -> None:
        self.entries: dict[str, SharedKnowledge] = {}
        self.calls: list[str] = []

    async def put(self, entry: SharedKnowledge) -> None:
        self.calls.append("put")
        self.entries[entry.id] = entry

    async def get(self, id: str) -> SharedKnowledge | None:  # noqa: A002
        self.calls.append("get")
        return self.entries.get(id)

    async def list(self, topic: str) -> Sequence[SharedKnowledge]:
        self.calls.append("list")
        return [e for e in self.entries.values() if e.topic == topic]

    async def remove(self, id: str) -> bool:  # noqa: A002
        self.calls.append("remove")
        return self.entries.pop(id, None) is not None


async def test_a_python_knowledge_store_keeps_what_is_shared_and_forgets_it(engine: Engine) -> None:
    store = MemoryKnowledge()
    async with pcl_sdk.Runtime.open(
        program(SHARE), providers={"py": ScriptedProvider(stop())}, knowledge_store=store, engine=engine
    ) as rt:
        shared = await rt.share("Analyst", "notes", "a note")
        assert (shared.topic, shared.content, shared.persona, shared.source) == ("notes", "a note", "Analyst", "host")
        assert list(store.entries) == [shared.id]
        await rt.forget(persona="Analyst")
        assert store.entries == {}
    assert "put" in store.calls and "remove" in store.calls


# ── resolver ──────────────────────────────────────────────────────────────────

ACCESS = (
    'capability ReadFile {\n  description: "Read a file"\n  input { path: Path<read> }\n  output { ok: Bool }\n}\n'
    'persona Analyst {\n  intent: "Read files"\n  provider: py\n  capabilities: [ReadFile]\n'
    '  access {\n    path {\n      platform: posix\n      allow under "/srv/data" resolve_with "host.sandbox" as data\n    }\n  }\n}\n'
)


class Sandbox(Resolver):
    id = "host.sandbox"

    def __init__(self, verdict: str) -> None:
        self.verdict = verdict
        self.asked: list[ResolverResolveParams] = []

    async def resolve(self, request: ResolverResolveParams) -> ResolverVerdict:
        self.asked.append(request)
        return ResolverVerdict(verdict=self.verdict)  # type: ignore[arg-type]


@pytest.mark.parametrize("verdict", ["allow", "deny"])
async def test_a_python_resolver_decides_what_syntax_could_not(engine: Engine, verdict: str) -> None:
    reached: list[Mapping[str, JsonValue]] = []

    async def read_file(args: Mapping[str, JsonValue], ctx: CapabilityContext) -> JsonValue:
        reached.append(dict(args))
        return {"ok": True}

    sandbox = Sandbox(verdict)
    provider = ScriptedProvider(tool_call("ReadFile", {"path": "/srv/data/report.txt"}), stop("done"))
    async with pcl_sdk.Runtime.open(
        program(ACCESS),
        providers={"py": provider},
        capabilities={"ReadFile": read_file},
        resolvers=[sandbox],
        engine=engine,
    ) as rt:
        await rt.activate("Analyst")
        await rt.send("Analyst", "read it")
    (asked,) = sandbox.asked
    assert asked.resolver == "host.sandbox" and asked.persona == "Analyst"
    assert asked.kind == "path" and asked.value == "/srv/data/report.txt" and asked.rule.name == "data"
    assert (len(reached) == 1) is (verdict == "allow"), "a denied access never reaches the handler"


# ── the provider the engine itself calls ──────────────────────────────────────


class FakeOpenAI(BaseHTTPRequestHandler):
    """Answers one chat completion, and remembers the key it was called with."""

    seen: ClassVar[list[dict[str, str]]] = []

    def do_POST(self) -> None:  # noqa: N802 - http.server's name
        length = int(self.headers.get("content-length", "0"))
        self.rfile.read(length)
        FakeOpenAI.seen.append({"authorization": self.headers.get("authorization", ""), "path": self.path})
        body = json.dumps(
            {
                "id": "chatcmpl-1",
                "object": "chat.completion",
                "created": 1,
                "model": "gpt-4o",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "From the shipped provider."}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 4, "total_tokens": 9},
            }
        ).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


async def test_a_shipped_provider_is_a_marker_the_engine_calls_with_the_key_given_explicitly(
    engine: Engine, tap: Any, caplog: pytest.LogCaptureFixture
) -> None:
    key = "sk-test-0123456789-MARKER"
    FakeOpenAI.seen.clear()
    server = HTTPServer(("127.0.0.1", 0), FakeOpenAI)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        provider = pcl_sdk.providers.builtin(
            "openai",
            api_key=Secret(key),
            model="gpt-4o",
            options={"baseURL": f"http://127.0.0.1:{server.server_port}/v1", "maxRetries": 0},
        )
        assert key not in repr(provider) and key not in str(provider)
        with caplog.at_level(logging.DEBUG, logger="pcl_sdk"):
            async with pcl_sdk.Runtime.open(
                program(PERSONA), providers={"py": provider}, events="content", engine=engine
            ) as rt:
                await rt.activate("Analyst")
                response = await rt.send("Analyst", "go")
                events = rt.events(content=True)
    finally:
        server.shutdown()
    assert response.content == "From the shipped provider."
    assert FakeOpenAI.seen and FakeOpenAI.seen[0]["authorization"] == f"Bearer {key}", "the engine used the explicit key"
    # The key left Python once, in the initialize frame, and nowhere else: not in a frame the engine wrote,
    # not in an event, not in a log line.
    sent_with_key = [frame for frame in tap.sent if key.encode() in frame]
    assert len(sent_with_key) == 1 and b"engine/initialize" in sent_with_key[0]
    assert key not in caplog.text and key not in str(tap.received)
    del events


# ── an invalid program, a refused argument ────────────────────────────────────


async def test_a_program_with_errors_raises_with_the_engines_diagnostics(engine: Engine) -> None:
    text = 'persona A {\n  intent: "x"\n  tone: sparkly\n}\n'
    with pytest.raises(pcl_sdk.ProgramError) as refused:
        await pcl_sdk.Runtime.start(program(text), engine=engine)
    codes = [d.code for f in refused.value.diagnostics.files for d in f.errors]
    assert codes == ["E_SEMANTIC_007"]
    assert "E_SEMANTIC_007 app.pcl:3:9" in str(refused.value)


async def test_an_argument_the_persona_refuses_is_the_engines_refusal(engine: Engine) -> None:
    text = (
        'persona Welcome {\n  intent: "w"\n  provider: py\n  param tone: enum { Warm, Cold }\n}\n'
    )
    # Whatever the program declares, a name that is not one of its parameters is the engine's to refuse.
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        await rt.activate("Analyst")
        with pytest.raises(PersonaArgumentError) as refused:
            await rt.send("Analyst", "go", args={"nope": "x"})
        assert refused.value.code == "ARGUMENT_REFUSED"
    del text


async def test_a_workflow_input_of_the_wrong_type_is_refused_by_the_engine(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(program(WORKFLOW), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        await rt.activate("Analyst")
        with pytest.raises(pcl_sdk.WorkflowInputRefusedError):
            await rt.run_workflow("Greet", {"not": "a string"})
        assert await rt.run_workflow("Greet", "hello") == "Two incidents."


async def test_costs_count_every_provider_call_of_the_session(engine: Engine) -> None:
    async with pcl_sdk.Runtime.open(program(PERSONA), providers={"py": ScriptedProvider()}, engine=engine) as rt:
        before = await rt.costs()
        assert before.global_.request_count == 0
        await rt.activate("Analyst")
        await rt.send("Analyst", "one", caller="alice")
        await rt.send("Analyst", "two", caller="alice")
        after = await rt.costs()
    assert after.global_.request_count == 2
    # The scripted provider declares 34 tokens per answer (support.stop).
    assert after.global_.total_tokens == 68
    assert set(after.by_provider) == {"python-host"}
    assert "alice" not in repr(after)


_ = (asyncio, GenerationRequest)
