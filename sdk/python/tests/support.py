"""Programs and extension points the end-to-end tests share."""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from pathlib import Path

from pcl_sdk import (
    CharsPerToken,
    GenerationChunkFinal,
    GenerationRequest,
    GenerationResponse,
    JsonValue,
    Provider,
    ProviderCapabilities,
    TokenUsage,
    ToolCall,
    Unconstrained,
)

# The engine's version is the root package.json's: an oracle independent of the
# SDK's own version mapping (a `.postN` or `+dev.<commit>` SDK embeds engine X.Y.Z).
ENGINE_VERSION: str = json.loads(
    (Path(__file__).resolve().parents[3] / "package.json").read_text(encoding="utf8")
)["version"]

PERSONA = 'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n'

CAPABILITY = (
    'capability Search {\n  description: "Search the corpus"\n  input  { query: String }\n  output { total: Int }\n}\n'
    'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n  capabilities: [Search]\n}\n'
)

GATE = (
    'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n'
    'workflow Review {\n  gates { g: "host.check" }\n  steps: Analyst -> gate(g)\n}\n'
)

APPROVAL = (
    'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n'
    'workflow Release {\n  steps: Analyst -> approval("release", 30m, role("release-manager"))\n}\n'
)

SHARE = 'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n  share { publish: [notes] }\n}\n'

WORKFLOW = (
    'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n'
    "workflow Greet {\n  input: String\n  steps: Analyst\n}\n"
)

HOST_SHA = hashlib.sha256(b"the-approver").hexdigest()


def usage(total: int = 34) -> TokenUsage:
    return TokenUsage(prompt_tokens=total - 4, completion_tokens=4, total_tokens=total)


def stop(content: str = "Two incidents.", total: int = 34) -> GenerationResponse:
    return GenerationResponse(content=content, finish_reason="stop", usage=usage(total))


def tool_call(name: str = "Search", arguments: Mapping[str, JsonValue] | None = None) -> GenerationResponse:
    return GenerationResponse(
        content="",
        finish_reason="tool_use",
        usage=usage(132),
        tool_calls=[ToolCall(id="call-1", name=name, arguments=dict(arguments or {"query": "outage"}))],
    )


CAPABILITIES = ProviderCapabilities(
    streaming=False,
    tool_calling=True,
    vision=False,
    max_tokens=1024,
    max_context_window=8192,
    models=["m1"],
    token_estimate=CharsPerToken(4),
    model_namespace=Unconstrained("test double"),
)

Reply = GenerationResponse | Callable[[GenerationRequest], Awaitable[GenerationResponse]]


class ScriptedProvider(Provider):
    """Answers each request with the next of ``replies`` (the last one repeats)."""

    name = "python-host"
    capabilities = CAPABILITIES

    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies) or [stop()]
        self.requests: list[GenerationRequest] = []

    async def generate(self, request: GenerationRequest) -> GenerationResponse:
        self.requests.append(request)
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, GenerationResponse):
            return reply
        return await reply(request)


class StreamingProvider(Provider):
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

    def __init__(self, pieces: list[str]) -> None:
        self.pieces = pieces

    async def generate(self, request: GenerationRequest) -> GenerationResponse:
        return stop("".join(self.pieces))

    async def stream(self, request: GenerationRequest) -> AsyncIterator[str | GenerationChunkFinal]:
        for piece in self.pieces:
            yield piece
            await asyncio.sleep(0)
        yield GenerationChunkFinal(content="", finish_reason="stop", usage=usage(10))


async def never(_request: GenerationRequest) -> GenerationResponse:
    """A provider that does not answer until it is cancelled."""
    await asyncio.sleep(3600)
    raise AssertionError("unreachable")

