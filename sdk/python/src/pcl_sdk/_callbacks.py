"""The callbacks the engine makes (``host/*``): one handler per extension point, by table.

The table is built at open from what the host registered. The method name that
arrives is the engine's: it is looked up in the table and nowhere else (never by
``getattr``), so a name the host did not register has no handler and is refused
(``METHOD_NOT_FOUND``) without any code of the host being reached.

The colour of the facade decides where user code runs (ADR-073 D4 amended A):
``async`` code is awaited on the loop; ``sync`` code runs in a bounded thread pool
with the callback's context (so a ``rt.send`` made inside it is a re-entrant call,
P4), never on the loop.

Nothing here validates what a callback returns beyond what Python itself needs to
encode it: the engine judges the shape (P1). An exception propagates to the
channel, which replies ``{code, type}`` and keeps the exception for ``__cause__``.
"""

from __future__ import annotations

import asyncio
import contextvars
import inspect
from collections.abc import AsyncIterator, Callable, Iterator, Mapping
from concurrent.futures import ThreadPoolExecutor
from typing import Final, cast

from pcl_sdk._channel import CallbackCall, CallbackHandler, EngineShapeError
from pcl_sdk._extensions import (
    ApproverBase,
    KnowledgeStoreBase,
    ProviderBase,
    ResolverBase,
    VerifierBase,
)
from pcl_sdk._generated_protocol import (
    ApprovalDecideParams,
    ApprovalDecision,
    GenerationChunkFinal,
    GenerationRequest,
    GenerationResponse,
    KnowledgeGetResult,
    KnowledgeIdParams,
    KnowledgeListParams,
    KnowledgeListResult,
    KnowledgePutParams,
    KnowledgeRemoveResult,
    ProviderCallParams,
    ResolverResolveParams,
    ResolverVerdict,
    SharedKnowledge,
    VerifierCheckParams,
    VerifierResult,
    CapabilityInvokeParams,
    CapabilityInvokeResult,
    EmptyResult,
)
from pcl_sdk._options import Color, Settings, method
from pcl_sdk._program import CapabilityContext, JsonValue
from pcl_sdk._wire import WireError, encode

_END: Final = object()


class Invoker:
    """Runs a user function in the colour of the facade."""

    def __init__(self, color: Color, loop: asyncio.AbstractEventLoop, workers: int) -> None:
        self.color = color
        self._loop = loop
        self._pool = (
            ThreadPoolExecutor(max_workers=workers, thread_name_prefix="pcl-callback") if color == "sync" else None
        )

    async def call(self, fn: object, *args: object) -> object:
        """Calls ``fn(*args)`` and returns its result, awaited when the colour is async."""
        function = fn
        assert callable(function)
        if self._pool is None:
            result = function(*args)
            if inspect.isawaitable(result):
                return await result
            return result
        context = contextvars.copy_context()
        return await self._loop.run_in_executor(self._pool, context.run, function, *args)

    def shutdown(self) -> None:
        """Stops accepting work; a callback still running finishes in its thread."""
        if self._pool is not None:
            self._pool.shutdown(wait=False, cancel_futures=True)


def _params[T](decoder: Callable[[Mapping[str, JsonValue]], T], params: Mapping[str, JsonValue]) -> T:
    """Decodes the engine's params; a shape the schema refuses is the engine's fault, not the host's."""
    try:
        return decoder(params)
    except WireError:
        raise EngineShapeError from None


def _expect[T](value: object, kind: type[T], what: str) -> T:
    """The value an extension point returned must be the SDK's own type: Python's typing, not PCL's rules."""
    if isinstance(value, kind):
        return value
    raise TypeError(f"{what} must return a {kind.__name__}")


def build_handlers(settings: Settings, invoker: Invoker) -> dict[str, CallbackHandler]:
    """The callback table of ``settings`` (only what the host registered)."""
    table: dict[str, CallbackHandler] = {}

    hosts: dict[str, ProviderBase] = {
        key: provider for key, provider in settings.providers.items() if isinstance(provider, ProviderBase)
    }
    if hosts:

        async def provider_generate(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(ProviderCallParams.from_wire, params)
            provider = hosts.get(decoded.provider)
            if provider is None:
                raise LookupError("no such provider")
            answer = await invoker.call(method(provider, "generate"), decoded.request)
            return _expect(answer, GenerationResponse, "Provider.generate").to_wire()

        async def provider_stream(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(ProviderCallParams.from_wire, params)
            provider = hosts.get(decoded.provider)
            if provider is None:
                raise LookupError("no such provider")
            final: GenerationChunkFinal | None = None
            stream_fn = method(provider, "stream")
            if invoker.color == "async":
                pieces = cast("Callable[[GenerationRequest], AsyncIterator[object]]", stream_fn)(decoded.request)
                async for item in pieces:
                    final = _stream_item(item, final, call)
            else:
                iterator = cast("Iterator[object]", await invoker.call(stream_fn, decoded.request))
                while True:
                    item = await invoker.call(next, iterator, _END)
                    if item is _END:
                        break
                    final = _stream_item(item, final, call)
            if final is None:
                raise RuntimeError("Provider.stream ended without its GenerationChunkFinal")
            return final.to_wire()

        table["host/provider.generate"] = provider_generate
        table["host/provider.stream"] = provider_stream

    capabilities: Mapping[str, Callable[..., object]] = dict(settings.capabilities)
    if capabilities:

        async def capability_invoke(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(CapabilityInvokeParams.from_wire, params)
            handler = capabilities.get(decoded.capability)
            if handler is None:
                raise LookupError("no such capability")
            context = CapabilityContext(
                persona=decoded.context.persona,
                agent=decoded.context.agent,
                caller=decoded.context.caller,
            )
            value = await invoker.call(handler, dict(decoded.arguments), context)
            return CapabilityInvokeResult(value=encode(value)).to_wire()

        table["host/capability.invoke"] = capability_invoke

    verifiers: dict[str, VerifierBase] = {v.id: v for v in settings.verifiers}
    if verifiers:

        async def verifier_check(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(VerifierCheckParams.from_wire, params)
            verifier = verifiers.get(decoded.verifier)
            if verifier is None:
                raise LookupError("no such verifier")
            answer = await invoker.call(method(verifier, "run"), decoded)
            return _expect(answer, VerifierResult, "Verifier.run").to_wire()

        table["host/verifier.check"] = verifier_check

    resolvers: dict[str, ResolverBase] = {r.id: r for r in settings.resolvers}
    if resolvers:

        async def resolver_resolve(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(ResolverResolveParams.from_wire, params)
            resolver = resolvers.get(decoded.resolver)
            if resolver is None:
                raise LookupError("no such resolver")
            answer = await invoker.call(method(resolver, "resolve"), decoded)
            return _expect(answer, ResolverVerdict, "Resolver.resolve").to_wire()

        table["host/resolver.resolve"] = resolver_resolve

    approver: ApproverBase | None = settings.approvals
    if approver is not None:

        async def approval_decide(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(ApprovalDecideParams.from_wire, params)
            answer = await invoker.call(method(approver, "decide"), decoded.request)
            return _expect(answer, ApprovalDecision, "Approver.decide").to_wire()

        table["host/approval.decide"] = approval_decide

    store: KnowledgeStoreBase | None = settings.knowledge_store
    if store is not None:

        async def knowledge_put(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(KnowledgePutParams.from_wire, params)
            await invoker.call(method(store, "put"), decoded.entry)
            return EmptyResult().to_wire()

        async def knowledge_get(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(KnowledgeIdParams.from_wire, params)
            found = await invoker.call(method(store, "get"), decoded.id)
            entry = None if found is None else _expect(found, SharedKnowledge, "KnowledgeStore.get")
            return KnowledgeGetResult(entry=entry).to_wire()

        async def knowledge_list(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(KnowledgeListParams.from_wire, params)
            entries = await invoker.call(method(store, "list"), decoded.topic)
            if not isinstance(entries, (list, tuple)):
                raise TypeError("KnowledgeStore.list must return a sequence")
            return KnowledgeListResult(
                entries=[_expect(e, SharedKnowledge, "KnowledgeStore.list") for e in entries]
            ).to_wire()

        async def knowledge_remove(params: Mapping[str, JsonValue], call: CallbackCall) -> JsonValue:
            decoded = _params(KnowledgeIdParams.from_wire, params)
            removed = await invoker.call(method(store, "remove"), decoded.id)
            return KnowledgeRemoveResult(removed=_expect(removed, bool, "KnowledgeStore.remove")).to_wire()

        table["host/knowledge.put"] = knowledge_put
        table["host/knowledge.get"] = knowledge_get
        table["host/knowledge.list"] = knowledge_list
        table["host/knowledge.remove"] = knowledge_remove

    return table


def _stream_item(item: object, final: GenerationChunkFinal | None, call: CallbackCall) -> GenerationChunkFinal | None:
    if final is not None:
        raise RuntimeError("Provider.stream yielded after its GenerationChunkFinal")
    if isinstance(item, str):
        call.chunk(item)
        return None
    return _expect(item, GenerationChunkFinal, "Provider.stream")


__all__ = ["Invoker", "build_handlers"]
