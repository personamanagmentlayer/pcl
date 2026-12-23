"""``pcl_sdk.sync``: the synchronous facade (ADR-073 D4 amended A).

::

    import pcl_sdk.sync as pcl

    with pcl.Runtime.open("app.pcl", root=".", providers={"py": MyProvider()}) as rt:
        rt.activate("Analyst")
        answer = rt.send("Analyst", "Summarize the incident")

A ``sync.Runtime`` drives the same client on **a private event loop in a dedicated
thread** that lives as long as the runtime: the engine process and its reader live
between calls, never one ``asyncio.run`` per call. Calling it from a thread that has
a running event loop raises :class:`~pcl_sdk.UsageError` at once (it would wait on a
loop that cannot run), never deadlocks.

The colours are not mixed. Extension points here are plain ``def`` (the
``pcl_sdk.sync.Provider`` family), run in a **bounded thread pool**, never on the
loop; an ``async def`` is refused at open, naming the point and the fix. A
``rt.send`` made inside such a callback is a re-entrant call, bounded by the engine
(P4). ``KeyboardInterrupt`` while a call waits cancels it in the engine.
"""

from __future__ import annotations

import asyncio
import os
import threading
from collections.abc import Callable, Collection, Coroutine, Iterator, Mapping, Sequence
from concurrent.futures import Future
from contextlib import AbstractContextManager
from datetime import timedelta
from types import TracebackType
from typing import Any, Final, Self, cast, overload

from pcl_sdk import _ephemeral
from pcl_sdk._channel import CALLBACK_CONTEXT
from pcl_sdk._counters import Reason
from pcl_sdk._errors import UsageError
from pcl_sdk._events import EventStream, Subscription
from pcl_sdk._extensions import (
    AuditLog,
    Bridge,
    BuiltinProvider,
    DirectoryCheckpoints,
    MemoryStore,
    ProviderMetrics,
    TierModel,
    TokenBudget,
    TrustedSigner,
)
from pcl_sdk._extensions_sync import (
    Approver as SyncApprover,
)
from pcl_sdk._extensions_sync import (
    KnowledgeStore as SyncKnowledgeStore,
)
from pcl_sdk._extensions_sync import (
    Provider as SyncProvider,
)
from pcl_sdk._extensions_sync import (
    Resolver as SyncResolver,
)
from pcl_sdk._extensions_sync import (
    Verifier as SyncVerifier,
)
from pcl_sdk._generated_protocol import (
    AgentHandle,
    ArtifactType,
    CheckResult,
    CostReport,
    DetachedSignature,
    EvalReport,
    GeneratorTarget,
    MessageMetadata,
    Observation,
    RegistryBackend,
    RegistryInfoResult,
    RegistryInstallParamsEnv,
    RegistryInstallResult,
    RegistrySearchParamsFieldsItem,
    RegistrySearchResult,
    RequestMetadata,
    Response,
    RoutingDecision,
    SharedKnowledge,
    StateMachineRun,
)
from pcl_sdk._launch import Engine
from pcl_sdk._options import EventsMode, Settings, Tier
from pcl_sdk._program import A, C, I, JsonValue, O, Persona, Program, S, Team, Template, Workflow
from pcl_sdk._runtime import Runtime as _AsyncRuntime
from pcl_sdk._runtime import program_source, program_surface
from pcl_sdk._types import ConfidenceConfig, EngineInfo, Image, ProgramText, StreamPiece

_DONE: Final = object()


class _LoopThread:
    """A private event loop on its own thread, for the life of one runtime."""

    def __init__(self) -> None:
        self._loop = asyncio.new_event_loop()
        ready = threading.Event()

        def main() -> None:
            asyncio.set_event_loop(self._loop)
            self._loop.call_soon(ready.set)
            self._loop.run_forever()

        self._thread = threading.Thread(target=main, name="pcl-sdk-loop", daemon=True)
        self._closed = False
        self._thread.start()
        ready.wait()

    @property
    def loop(self) -> asyncio.AbstractEventLoop:
        return self._loop

    @property
    def closed(self) -> bool:
        return self._closed

    def run[T](self, work: Coroutine[Any, Any, T]) -> T:
        """Runs ``work`` on the private loop and waits. Refused from a thread with a running loop."""
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            pass
        else:
            work.close()
            raise UsageError(
                "pcl_sdk.sync was called from a thread that has a running event loop: it would wait "
                "on a loop that cannot run. Use pcl_sdk.Runtime (async) there, or call this from a "
                "worker thread (asyncio.to_thread)"
            )
        if threading.current_thread() is self._thread:
            work.close()
            raise UsageError("pcl_sdk.sync cannot be called from its own loop thread")
        if self._closed or not self._thread.is_alive():
            # A call on a loop that has stopped would wait for ever: refuse it.
            work.close()
            raise UsageError("the runtime is closed")
        # A call made inside a callback (a pool thread) is a re-entrant call: the
        # callback it is within crosses to the loop thread explicitly.
        within = CALLBACK_CONTEXT.get()

        async def carried() -> T:
            token = CALLBACK_CONTEXT.set(within)
            try:
                return await work
            finally:
                CALLBACK_CONTEXT.reset(token)

        future: Future[T] = asyncio.run_coroutine_threadsafe(carried(), self._loop)
        try:
            return future.result()
        except BaseException:
            # KeyboardInterrupt or any other interruption: the call is cancelled in the engine.
            future.cancel()
            raise

    def close(self) -> None:
        self._closed = True
        if self._loop.is_closed():
            return
        self._loop.call_soon_threadsafe(self._loop.stop)
        self._thread.join(5.0)
        if not self._thread.is_alive():
            self._loop.close()


class _Opening:
    def __init__(self, start: Callable[[], Runtime]) -> None:
        self._start = start
        self._runtime: Runtime | None = None

    def __enter__(self) -> Runtime:
        self._runtime = self._start()
        return self._runtime

    def __exit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        if self._runtime is not None:
            self._runtime.close()


class Runtime:
    """The synchronous ``Runtime``. See :class:`pcl_sdk.Runtime` for every method's meaning."""

    def __init__(self, loop: _LoopThread, runtime: _AsyncRuntime) -> None:
        self._thread = loop
        self._rt = runtime

    @overload
    @classmethod
    def open(
        cls,
        program: Program[C],
        *,
        root: str | os.PathLike[str],
        capabilities: C,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> AbstractContextManager[Runtime]: ...

    @overload
    @classmethod
    def open(
        cls,
        program: str | os.PathLike[str] | ProgramText,
        *,
        root: str | os.PathLike[str] | None = None,
        capabilities: Mapping[str, Callable[..., JsonValue]] | None = None,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> AbstractContextManager[Runtime]: ...

    @classmethod
    def open(
        cls,
        program: Program[Any] | str | os.PathLike[str] | ProgramText,
        *,
        root: str | os.PathLike[str] | None = None,
        capabilities: Any = None,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> AbstractContextManager[Runtime]:
        """Opens a runtime for the span of a ``with`` block."""
        starter = cast("Callable[..., Runtime]", cls.start)
        return _Opening(
            lambda: starter(
                program,
                root=root,
                capabilities=capabilities,
                providers=providers,
                provider_metrics=provider_metrics,
                verifiers=verifiers,
                resolvers=resolvers,
                approvals=approvals,
                approval_within=approval_within,
                knowledge_store=knowledge_store,
                token_budget=token_budget,
                confidence=confidence,
                tier_models=tier_models,
                model_allowlist=model_allowlist,
                require_signatures=require_signatures,
                require_hybrid_signatures=require_hybrid_signatures,
                require_model_ownership=require_model_ownership,
                trusted_signers=trusted_signers,
                signatures=signatures,
                allow_autonomous=allow_autonomous,
                allow_agent_approval=allow_agent_approval,
                max_personas=max_personas,
                max_teams=max_teams,
                max_workflows=max_workflows,
                max_template_instances=max_template_instances,
                retire_grace=retire_grace,
                default_timeout=default_timeout,
                audit=audit,
                checkpoints=checkpoints,
                memory_store=memory_store,
                bridge=bridge,
                events=events,
                observations=observations,
                events_queue=events_queue,
                engine=engine,
                shutdown_grace=shutdown_grace,
            )
        )

    @overload
    @classmethod
    def start(
        cls,
        program: Program[C],
        *,
        root: str | os.PathLike[str],
        capabilities: C,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> Runtime: ...

    @overload
    @classmethod
    def start(
        cls,
        program: str | os.PathLike[str] | ProgramText,
        *,
        root: str | os.PathLike[str] | None = None,
        capabilities: Mapping[str, Callable[..., JsonValue]] | None = None,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> Runtime: ...

    @classmethod
    def start(
        cls,
        program: Program[Any] | str | os.PathLike[str] | ProgramText,
        *,
        root: str | os.PathLike[str] | None = None,
        capabilities: Any = None,
        providers: Mapping[str, SyncProvider | BuiltinProvider] | None = None,
        provider_metrics: Mapping[str, ProviderMetrics] | None = None,
        verifiers: Sequence[SyncVerifier] = (),
        resolvers: Sequence[SyncResolver] = (),
        approvals: SyncApprover | None = None,
        approval_within: timedelta | None = None,
        knowledge_store: SyncKnowledgeStore | None = None,
        token_budget: TokenBudget | None = None,
        confidence: ConfidenceConfig | None = None,
        tier_models: Mapping[Tier, TierModel] | None = None,
        model_allowlist: Collection[str] | None = None,
        require_signatures: bool | None = None,
        require_hybrid_signatures: bool | None = None,
        require_model_ownership: bool | None = None,
        trusted_signers: Sequence[TrustedSigner] | None = None,
        signatures: Mapping[str, DetachedSignature] | None = None,
        allow_autonomous: bool | None = None,
        allow_agent_approval: bool | None = None,
        max_personas: int | None = None,
        max_teams: int | None = None,
        max_workflows: int | None = None,
        max_template_instances: int | None = None,
        retire_grace: timedelta | None = None,
        default_timeout: timedelta | None = None,
        audit: AuditLog | None = None,
        checkpoints: DirectoryCheckpoints | None = None,
        memory_store: MemoryStore | None = None,
        bridge: Bridge | None = None,
        events: EventsMode = "summaries",
        observations: bool = False,
        events_queue: int = 1024,
        engine: Engine | None = None,
        shutdown_grace: timedelta = timedelta(seconds=5),
    ) -> Runtime:
        """Starts a runtime that lives until :meth:`close`."""
        source, roots = program_source(program, root)
        settings = Settings(
            capabilities=capabilities or {},
            providers=providers or {},
            provider_metrics=provider_metrics,
            verifiers=tuple(verifiers),
            resolvers=tuple(resolvers),
            approvals=approvals,
            approval_within=approval_within,
            knowledge_store=knowledge_store,
            token_budget=token_budget,
            tier_models=tier_models,
            model_allowlist=model_allowlist,
            require_signatures=require_signatures,
            require_hybrid_signatures=require_hybrid_signatures,
            require_model_ownership=require_model_ownership,
            trusted_signers=trusted_signers,
            signatures=signatures,
            allow_autonomous=allow_autonomous,
            allow_agent_approval=allow_agent_approval,
            max_personas=max_personas,
            max_teams=max_teams,
            max_workflows=max_workflows,
            max_template_instances=max_template_instances,
            retire_grace=retire_grace,
            default_timeout=default_timeout,
            audit=audit,
            checkpoints=checkpoints,
            memory_store=memory_store,
            bridge=Bridge() if bridge is None else bridge,
            events=events,
            observations=observations,
            confidence_providers=None if confidence is None else confidence.providers,
            confidence_all=None if confidence is None else confidence.all,
            registries={},
            roots=roots,
        )
        loop = _LoopThread()
        try:
            runtime = loop.run(
                _AsyncRuntime._launch(
                    settings,
                    source,
                    surface=program_surface(program),
                    color="sync",
                    engine=engine,
                    events_queue=events_queue,
                    grace=shutdown_grace,
                )
            )
        except BaseException:
            loop.close()
            raise
        return cls(loop, runtime)

    # ── lifecycle ────────────────────────────────────────────────────────────

    @property
    def closed(self) -> bool:
        return self._rt.closed

    @property
    def engine(self) -> EngineInfo:
        return self._rt.engine

    @property
    def diagnostics(self) -> CheckResult | None:
        return self._rt.diagnostics

    def counters(self) -> Mapping[Reason, int]:
        return self._rt.counters()

    def close(self) -> None:
        """Cancels what is in flight, ends the engine and the private loop. Idempotent."""
        if self._thread.closed:
            return
        try:
            self._thread.run(self._rt.aclose())
        finally:
            self._thread.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        self.close()

    def __repr__(self) -> str:
        return f"sync.{self._rt!r}"

    def __del__(self) -> None:
        runtime = getattr(self, "_rt", None)
        if runtime is not None and not runtime._closed:
            # The async runtime warns and kills its engine as it is collected; the private
            # loop thread must not outlive it.
            self._thread.close()

    # ── operations ───────────────────────────────────────────────────────────

    def activate(self, persona: str | Persona[Any]) -> None:
        self._thread.run(self._rt.activate(persona))

    def deactivate(self, persona: str | Persona[Any]) -> None:
        self._thread.run(self._rt.deactivate(persona))

    def activate_team(self, team: str | Team) -> None:
        self._thread.run(self._rt.activate_team(team))

    @overload
    def send(
        self,
        target: Persona[A],
        text: str,
        *,
        args: A | None = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Response: ...

    @overload
    def send(
        self,
        target: str,
        text: str,
        *,
        args: Mapping[str, str] | None = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Response: ...

    def send(
        self,
        target: str | Persona[Any],
        text: str,
        *,
        args: object = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Response:
        return self._thread.run(
            self._rt.send(
                target,
                text,
                args=cast("Mapping[str, str] | None", args),
                metadata=metadata,
                images=images,
                caller=caller,
            )
        )

    def send_via(
        self,
        router: str,
        text: str,
        *,
        args: Mapping[str, str] | None = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Response:
        return self._thread.run(
            self._rt.send_via(router, text, args=args, metadata=metadata, images=images, caller=caller)
        )

    def send_to_team(
        self,
        team: str | Team,
        text: str,
        *,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Response:
        return self._thread.run(
            self._rt.send_to_team(team, text, metadata=metadata, images=images, caller=caller)
        )

    def route(self, router: str, *, metadata: MessageMetadata | None = None) -> RoutingDecision:
        return self._thread.run(self._rt.route(router, metadata=metadata))

    @overload
    def stream(
        self,
        target: Persona[A],
        text: str,
        *,
        args: A | None = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Iterator[StreamPiece]: ...

    @overload
    def stream(
        self,
        target: str,
        text: str,
        *,
        args: Mapping[str, str] | None = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Iterator[StreamPiece]: ...

    def stream(
        self,
        target: str | Persona[Any],
        text: str,
        *,
        args: object = None,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
    ) -> Iterator[StreamPiece]:
        """Streams a persona's answer: ``for piece in rt.stream(...)``. Leaving the loop cancels the call."""
        pieces = self._rt.stream(
            target,
            text,
            args=cast("Mapping[str, str] | None", args),
            metadata=metadata,
            images=images,
            caller=caller,
        )

        async def next_piece() -> object:
            try:
                return await pieces.__anext__()
            except StopAsyncIteration:
                return _DONE

        async def close_pieces() -> None:
            await cast("Any", pieces).aclose()

        try:
            while True:
                piece = self._thread.run(next_piece())
                if piece is _DONE:
                    return
                assert isinstance(piece, StreamPiece)
                yield piece
        finally:
            try:
                self._thread.run(close_pieces())
            except UsageError:
                pass  # the runtime was closed first: its close ended the call

    @overload
    def run_workflow(
        self,
        workflow: Workflow[I, O],
        input: I,
        *,
        args: Mapping[str, str] | None = None,
        request: RequestMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
        await_background: bool = False,
    ) -> O: ...

    @overload
    def run_workflow(
        self,
        workflow: str,
        input: JsonValue,
        *,
        args: Mapping[str, str] | None = None,
        request: RequestMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
        await_background: bool = False,
    ) -> JsonValue: ...

    def run_workflow(
        self,
        workflow: str | Workflow[Any, Any],
        input: object,
        *,
        args: Mapping[str, str] | None = None,
        request: RequestMetadata | None = None,
        images: Sequence[Image] = (),
        caller: str | None = None,
        await_background: bool = False,
    ) -> object:
        return self._thread.run(
            self._rt.run_workflow(
                workflow,
                cast(JsonValue, input),
                args=args,
                request=request,
                images=images,
                caller=caller,
                await_background=await_background,
            )
        )

    def resume_workflow(
        self,
        run_id: str,
        *,
        images: Sequence[Image] = (),
        caller: str | None = None,
        await_background: bool = False,
    ) -> JsonValue:
        return self._thread.run(
            self._rt.resume_workflow(run_id, images=images, caller=caller, await_background=await_background)
        )

    def run_state_machine(self, machine: str, input: str) -> StateMachineRun:
        return self._thread.run(self._rt.run_state_machine(machine, input))

    @overload
    def instantiate(self, template: Template[S], agent: str, slots: S, *, owner: str | None = None) -> AgentHandle: ...

    @overload
    def instantiate(
        self, template: str, agent: str, slots: JsonValue, *, owner: str | None = None
    ) -> AgentHandle: ...

    def instantiate(
        self, template: str | Template[Any], agent: str, slots: object, *, owner: str | None = None
    ) -> AgentHandle:
        return self._thread.run(self._rt.instantiate(template, agent, cast(JsonValue, slots), owner=owner))

    def retire(self, agent: str, *, owner: str | None = None) -> None:
        self._thread.run(self._rt.retire(agent, owner=owner))

    def share(self, persona: str | Persona[Any], topic: str, content: str) -> SharedKnowledge:
        return self._thread.run(self._rt.share(persona, topic, content))

    def forget(self, *, persona: str | Persona[Any] | None = None, session: bool = False) -> None:
        self._thread.run(self._rt.forget(persona=persona, session=session))

    def events(self, content: bool = False) -> Iterator[Any]:
        """The runtime's events, ``for event in rt.events()``; see :meth:`pcl_sdk.Runtime.events`."""
        # Subscribed now, not at the first ``next()``: a generator body would start listening only once
        # iterated, after the events the caller meant to see (``it = rt.events(); rt.send(...)``).
        stream: EventStream = self._rt.events(content)
        return self._iterate(stream)

    def _iterate(self, stream: EventStream) -> Iterator[Any]:
        async def next_event() -> object:
            try:
                return await stream.__anext__()
            except StopAsyncIteration:
                return _DONE

        try:
            while True:
                event = self._thread.run(next_event())
                if event is _DONE:
                    return
                yield event
        finally:
            try:
                self._thread.run(stream.aclose())
            except UsageError:
                pass  # the runtime was closed first: its close ended the subscription

    def observations(self, sink: Callable[[Observation], None]) -> Subscription:
        return self._rt.observations(sink)

    def costs(self) -> CostReport:
        """:meth:`pcl_sdk.Runtime.costs`, synchronously."""
        return self._thread.run(self._rt.costs())


# ── one-shot operations ───────────────────────────────────────────────────────


def _once[T](work: Coroutine[Any, Any, T]) -> T:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(work)
    work.close()
    raise UsageError(
        "pcl_sdk.sync was called from a thread that has a running event loop. Use the async "
        "function there, or call this from a worker thread (asyncio.to_thread)"
    )


def check(
    program: str | os.PathLike[str] | ProgramText,
    *,
    root: str | os.PathLike[str] | None = None,
    engine: Engine | None = None,
) -> CheckResult:
    """:func:`pcl_sdk.check`, synchronously."""
    return _once(_ephemeral.check(program, root=root, engine=engine))


def generate(
    program: str | os.PathLike[str] | ProgramText,
    target: GeneratorTarget,
    *,
    root: str | os.PathLike[str] | None = None,
    module: str | None = None,
    engine: Engine | None = None,
) -> str:
    """:func:`pcl_sdk.generate`, synchronously."""
    return _once(_ephemeral.generate(program, target, root=root, module=module, engine=engine))


def evaluate(
    suite: str | os.PathLike[str],
    *,
    root: str | os.PathLike[str] | None = None,
    observations: Callable[[Observation], None] | None = None,
    engine: Engine | None = None,
) -> EvalReport:
    """:func:`pcl_sdk.evaluate`, synchronously."""
    return _once(_ephemeral.evaluate(suite, root=root, observations=observations, engine=engine))


class _Registry:
    """``pcl_sdk.sync.registry``: the registry operations, synchronously."""

    def search(
        self,
        backend: RegistryBackend,
        query: str,
        *,
        type: ArtifactType | None = None,  # noqa: A002
        tags: Sequence[str] | None = None,
        author: str | None = None,
        published: bool | None = None,
        limit: int | None = None,
        offset: int | None = None,
        fields: Sequence[RegistrySearchParamsFieldsItem] | None = None,
        include_yanked: bool | None = None,
        engine: Engine | None = None,
    ) -> RegistrySearchResult:
        return _once(
            _ephemeral.registry_search(
                backend,
                query,
                type=type,
                tags=tags,
                author=author,
                published=published,
                limit=limit,
                offset=offset,
                fields=fields,
                include_yanked=include_yanked,
                engine=engine,
            )
        )

    def info(
        self, backend: RegistryBackend, artifact: str, *, version: str | None = None, engine: Engine | None = None
    ) -> RegistryInfoResult:
        return _once(_ephemeral.registry_info(backend, artifact, version=version, engine=engine))

    def install(
        self,
        backend: RegistryBackend,
        root: str | os.PathLike[str],
        packages: Sequence[str],
        *,
        save: bool | None = None,
        save_dev: bool | None = None,
        production: bool | None = None,
        update: bool | None = None,
        allow_unpublished: bool | None = None,
        env: RegistryInstallParamsEnv | None = None,
        engine: Engine | None = None,
    ) -> RegistryInstallResult:
        return _once(
            _ephemeral.registry_install(
                backend,
                root,
                packages,
                save=save,
                save_dev=save_dev,
                production=production,
                update=update,
                allow_unpublished=allow_unpublished,
                env=env,
                engine=engine,
            )
        )


registry: Final = _Registry()

__all__ = [
    "Approver",
    "KnowledgeStore",
    "Provider",
    "Resolver",
    "Runtime",
    "Verifier",
    "check",
    "evaluate",
    "generate",
    "registry",
]

Approver = SyncApprover
KnowledgeStore = SyncKnowledgeStore
Provider = SyncProvider
Resolver = SyncResolver
Verifier = SyncVerifier
