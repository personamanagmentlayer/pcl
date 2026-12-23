"""From what a host passes to ``Runtime.open`` to ``engine/initialize`` and its grants.

This module **translates**: names to the protocol's, ``timedelta`` to milliseconds,
a ``Secret`` to the secret field the schema marks, a ``Provider`` to its declared
data. It never **validates**: an option the engine refuses (a bound that is out of
range, a key of the wrong length, a ``root`` that does not exist) is refused by the
engine with its own diagnostic, and that refusal is what the caller sees (ADR-073
D4: values are checked by the engine, never by a second validation in Python).
The only things refused here are what cannot be put in a frame at all (a duration
that is not a whole number of milliseconds, a path that cannot be granted safely)
and an extension point written in the wrong colour.
"""

from __future__ import annotations

import inspect
import os
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Final, Literal, cast

from pcl_sdk._errors import UsageError
from pcl_sdk._extensions import (
    ApproverBase,
    Provider as AsyncProvider,
    AuditLog,
    Bridge,
    BuiltinProvider,
    CharsPerToken,
    DirectoryCheckpoints,
    HoldBack,
    KnowledgeStoreBase,
    MemoryStore,
    ModelsNamed,
    ProviderBase,
    ProviderCapabilities,
    ProviderMetrics,
    ResolverBase,
    TierModel,
    TokenBudget,
    TrustedSigner,
    Unconstrained,
    VerifierBase,
)
from pcl_sdk._extensions_sync import Provider as SyncProvider
from pcl_sdk._generated_protocol import (
    PersonaTier,
    SignatureAlgorithm,
    AuditOptions,
    BridgeOptions,
    BridgeOptionsCallbackTimeoutMs,
    CheckpointOptions,
    ConfidenceOverride,
    DetachedSignature,
    Extensions,
    HostProviderCapabilities,
    HostProviderCapabilitiesConfidence,
    HostProviderCapabilitiesTokenEstimate,
    InitializeParams,
    ModelNamespaceDataPrefixes,
    ModelNamespaceDataUnconstrained,
    ProviderDeclaration,
    ProviderDeclarationHost,
    RegistryBackend,
    ResolverDeclaration,
    RuntimeOptions,
    RuntimeOptionsConfidence,
    RuntimeOptionsMemoryStore,
    RuntimeOptionsProviderMetricsValue,
    RuntimeOptionsTierModelsValue,
    RuntimeOptionsTokenBudget,
    RuntimeOptionsTrustedSignersItem,
    Subscriptions,
    VerifierDeclaration,
    VerifierDeclarationStreaming1,
)
from pcl_sdk._permissions import FsGrants, GrantBuilder
from pcl_sdk._program import JsonValue
from pcl_sdk._secret import Secret
from pcl_sdk._wire import Wire

type Tier = PersonaTier
type EventsMode = Literal["none", "summaries", "content"]
type Color = Literal["async", "sync"]


@dataclass(frozen=True, slots=True, kw_only=True)
class Settings:
    """Every option of ``Runtime.open``, as given (``None`` is "not given")."""

    # What the host registers.
    providers: Mapping[str, ProviderBase | BuiltinProvider] = field(default_factory=dict)
    provider_metrics: Mapping[str, ProviderMetrics] | None = None
    capabilities: Mapping[str, Callable[..., object]] = field(default_factory=dict)
    verifiers: Sequence[VerifierBase] = ()
    resolvers: Sequence[ResolverBase] = ()
    approvals: ApproverBase | None = None
    knowledge_store: KnowledgeStoreBase | None = None
    # RuntimeConfig.
    approval_within: timedelta | None = None
    token_budget: TokenBudget | None = None
    confidence_providers: Mapping[str, ConfidenceOverride] | None = None
    confidence_all: ConfidenceOverride | None = None
    tier_models: Mapping[Tier, TierModel] | None = None
    model_allowlist: Collection[str] | None = None
    require_signatures: bool | None = None
    require_hybrid_signatures: bool | None = None
    require_model_ownership: bool | None = None
    trusted_signers: Sequence[TrustedSigner] | None = None
    signatures: Mapping[str, DetachedSignature] | None = None
    allow_autonomous: bool | None = None
    allow_agent_approval: bool | None = None
    max_personas: int | None = None
    max_teams: int | None = None
    max_workflows: int | None = None
    max_template_instances: int | None = None
    retire_grace: timedelta | None = None
    default_timeout: timedelta | None = None
    audit: AuditLog | None = None
    checkpoints: DirectoryCheckpoints | None = None
    memory_store: MemoryStore | None = None
    # What the SDK adds.
    bridge: Bridge = field(default_factory=Bridge)
    events: EventsMode = "summaries"
    observations: bool = False
    registries: Mapping[str, RegistryBackend] = field(default_factory=dict)
    roots: Sequence[str] = ()
    """Directories the engine reads as project roots (their tree and ancestors' markers)."""


def ms(value: timedelta, what: str) -> int:
    """A duration in whole milliseconds: a number alone would be a silent unit error."""
    if not isinstance(value, timedelta):
        raise UsageError(f"{what} is a datetime.timedelta, not a bare number: seconds and milliseconds are an easy mistake")
    milliseconds = value / timedelta(milliseconds=1)
    if milliseconds != int(milliseconds):
        raise UsageError(f"{what} must be a whole number of milliseconds")
    return int(milliseconds)


def _absolute(path: str | os.PathLike[str]) -> str:
    return os.path.abspath(os.fspath(path))


def _is_async(fn: object) -> bool:
    if inspect.iscoroutinefunction(fn) or inspect.isasyncgenfunction(fn):
        return True
    # A callable instance: its `__call__`.
    call = type(fn).__call__
    return inspect.iscoroutinefunction(call) or inspect.isasyncgenfunction(call)


def require_color(point: str, fn: object, color: Color) -> None:
    """Refuses an extension point written in the other colour, naming the fix (D4 amended A)."""
    asynchronous = _is_async(fn)
    if color == "async" and not asynchronous:
        raise UsageError(
            f"{point} is a plain function but pcl_sdk.Runtime runs it on the event loop, where it "
            "would block every other callback. Write it as `async def`, wrap blocking work in "
            "`asyncio.to_thread`, or use pcl_sdk.sync.Runtime"
        )
    if color == "sync" and asynchronous:
        raise UsageError(
            f"{point} is an `async def` but pcl_sdk.sync.Runtime calls it from a worker thread. "
            "Write it as a plain `def`, or use pcl_sdk.Runtime"
        )


_KNOWLEDGE_METHODS: Final[tuple[Literal["put", "get", "list", "remove"], ...]] = ("put", "get", "list", "remove")


def method(owner: object, name: Literal["generate", "stream", "run", "resolve", "decide", "put", "get", "list", "remove"]) -> object:
    """A method of an extension point by one of the **fixed** names of its interface.

    (The names the *engine* sends are never looked up this way: they are table keys.)
    """
    return getattr(owner, name)


def check_colors(settings: Settings, color: Color) -> None:
    """Every extension point of ``settings`` has the colour of its facade."""
    for key, provider in settings.providers.items():
        if isinstance(provider, ProviderBase):
            require_color(f"provider {key!r} (generate)", method(provider, "generate"), color)
            caps = provider.capabilities
            if isinstance(caps, ProviderCapabilities) and caps.streaming:
                if _stream_not_overridden(provider):
                    raise UsageError(
                        f"provider {key!r} declares streaming=True but does not implement `stream`"
                    )
                require_color(f"provider {key!r} (stream)", method(provider, "stream"), color)
        elif not isinstance(provider, BuiltinProvider):
            raise UsageError(
                f"provider {key!r} is neither a pcl_sdk.Provider nor pcl_sdk.providers.builtin(...)"
            )
    if not isinstance(settings.capabilities, Mapping):
        raise UsageError(
            "capabilities is a mapping from the capability's name to its function, "
            "never a decorator-fed registry"
        )
    for name, handler in settings.capabilities.items():
        if not callable(handler):
            raise UsageError(f"capability {name!r} is not callable")
        require_color(f"capability {name!r}", handler, color)
    for verifier in settings.verifiers:
        require_color(f"verifier {verifier.id!r} (run)", method(verifier, "run"), color)
    for resolver in settings.resolvers:
        require_color(f"resolver {resolver.id!r} (resolve)", method(resolver, "resolve"), color)
    if settings.approvals is not None:
        require_color("the approver (decide)", method(settings.approvals, "decide"), color)
    if settings.knowledge_store is not None:
        for name in _KNOWLEDGE_METHODS:
            require_color(f"the knowledge store ({name})", method(settings.knowledge_store, name), color)


def _stream_not_overridden(provider: ProviderBase) -> bool:
    own = type(provider).stream  # type: ignore[attr-defined]
    return own is AsyncProvider.stream or own is SyncProvider.stream


def _namespace(
    value: ModelsNamed | Unconstrained | None,
) -> ModelNamespaceDataPrefixes | ModelNamespaceDataUnconstrained | None:
    if value is None:
        return None
    if isinstance(value, ModelsNamed):
        return ModelNamespaceDataPrefixes(describe=value.describe, prefixes=list(value.prefixes))
    return ModelNamespaceDataUnconstrained(why=value.why)


def _host_provider(key: str, provider: ProviderBase) -> ProviderDeclarationHost:
    caps: ProviderCapabilities = provider.capabilities
    if not isinstance(caps, ProviderCapabilities) or not isinstance(provider.name, str):
        raise UsageError(
            f"provider {key!r} needs a `name: str` and `capabilities: pcl_sdk.ProviderCapabilities` "
            "(data: the engine reads them, it calls no Python for them)"
        )
    estimate = caps.token_estimate
    if not isinstance(estimate, CharsPerToken):
        raise UsageError(f"provider {key!r}: token_estimate is a pcl_sdk.CharsPerToken")
    return ProviderDeclarationHost(
        key=key,
        name=provider.name,
        capabilities=HostProviderCapabilities(
            streaming=caps.streaming,
            tool_calling=caps.tool_calling,
            vision=caps.vision,
            max_tokens=caps.max_tokens,
            max_context_window=caps.max_context_window,
            models=list(caps.models),
            model_namespace=_namespace(caps.model_namespace),
            confidence=None
            if caps.confidence is None
            else HostProviderCapabilitiesConfidence(
                measured=caps.confidence.measured, estimate=caps.confidence.estimate
            ),
            token_estimate=HostProviderCapabilitiesTokenEstimate(chars_per_token=estimate.chars),
        ),
    )


class _BuiltinDeclaration(Wire):
    """A shipped provider's declaration, carried as the engine will judge it.

    The options of a shipped provider are the vendor's own, under the engine's own names;
    the engine refuses a name it does not know with its own message. They are therefore
    written as given, and **not** decoded into the generated per-vendor classes, which
    would be a second validation in Python (ADR-073 D4).
    """

    __slots__ = ("_wire",)

    def __init__(self, wire: dict[str, JsonValue]) -> None:
        self._wire = wire

    def to_wire(self) -> dict[str, JsonValue]:
        return self._wire

    def __repr__(self) -> str:
        return "BuiltinDeclaration(<hidden>)"


def _builtin_provider(key: str, provider: BuiltinProvider) -> ProviderDeclaration:
    """A shipped provider: its configuration verbatim, the key as a secret (P6)."""
    config: dict[str, str | int | float | bool] = {}
    if provider.api_key is not None:
        config["apiKey"] = _reveal(provider.api_key)
    if provider.model is not None:
        config["defaultModel"] = provider.model
    for name, value in provider.options.items():
        config[name] = _reveal(value) if isinstance(value, Secret) else value
    declaration = _BuiltinDeclaration(
        {"kind": "builtin", "key": key, "vendor": provider.vendor, "config": dict(config)}
    )
    return cast("ProviderDeclaration", declaration)


def _reveal(secret: Secret) -> str:
    return secret.wire()


def _verifier(verifier: VerifierBase) -> VerifierDeclaration:
    streaming = verifier.streaming
    return VerifierDeclaration(
        id=verifier.id,
        timeout_ms=None if verifier.timeout is None else ms(verifier.timeout, f"verifier {verifier.id!r} timeout"),
        streaming=None
        if streaming is None
        else "whole"
        if streaming == "whole"
        else VerifierDeclarationStreaming1(hold_back_chars=streaming.chars)
        if isinstance(streaming, HoldBack)
        else _bad_streaming(verifier.id),
    )


def _bad_streaming(verifier_id: str) -> VerifierDeclarationStreaming1:
    raise UsageError(f"verifier {verifier_id!r}: streaming is 'whole', a pcl_sdk.HoldBack, or None")


def _audit(audit: AuditLog, builder: GrantBuilder) -> AuditOptions:
    directory = _absolute(audit.directory)
    builder.read_write_tree(directory)
    retention_days: int | None = None
    if audit.retention is not None:
        days = audit.retention / timedelta(days=1)
        if days != int(days):
            raise UsageError("the audit retention is a whole number of days")
        retention_days = int(days)
    return AuditOptions(
        directory=directory,
        level=audit.level,
        retention_days=retention_days,
        subject_salt=audit.subject_salt,
        segment_entries=audit.segment_entries,
    )


def _checkpoints(store: DirectoryCheckpoints, builder: GrantBuilder) -> CheckpointOptions:
    directory, root = _absolute(store.directory), _absolute(store.root)
    builder.read_write_tree(directory)
    builder.root(root)
    return CheckpointOptions(
        directory=directory,
        root=root,
        key=store.key,
        plaintext=store.plaintext,
        retain_ms=ms(store.retain, "the checkpoint retention"),
    )


def _memory(store: MemoryStore, builder: GrantBuilder) -> RuntimeOptionsMemoryStore:
    directory, root = _absolute(store.directory), _absolute(store.root)
    builder.read_write_tree(directory)
    builder.root(root)
    return RuntimeOptionsMemoryStore(directory=directory, root=root, key=store.key)


def _registry_grants(registries: Mapping[str, RegistryBackend], builder: GrantBuilder) -> None:
    for backend in registries.values():
        if backend.file_path is not None:
            builder.read_write_prefix(backend.file_path)
        if backend.path is not None:
            builder.read_write_prefix(backend.path)


def _signer_keys(signer: TrustedSigner) -> dict[SignatureAlgorithm, str]:
    """A signer's public keys by algorithm; an algorithm it has no key for is absent, never null."""
    keys: dict[SignatureAlgorithm, str] = {}
    if signer.ed25519 is not None:
        keys["ed25519"] = signer.ed25519
    if signer.ml_dsa_65 is not None:
        keys["ml-dsa-65"] = signer.ml_dsa_65
    return keys


def build(settings: Settings) -> tuple[InitializeParams, FsGrants]:
    """The ``engine/initialize`` params and the permission grants of ``settings``."""
    builder = GrantBuilder()
    for root in settings.roots:
        builder.root(root)

    providers: list[ProviderDeclaration] = []
    for key, provider in settings.providers.items():
        if isinstance(provider, ProviderBase):
            providers.append(_host_provider(key, provider))
        else:
            providers.append(_builtin_provider(key, provider))
            builder.net = True

    capabilities = list(dict.fromkeys(settings.capabilities))
    extensions = Extensions(
        providers=providers,
        capabilities=capabilities,
        verifiers=[_verifier(v) for v in settings.verifiers],
        resolvers=[
            ResolverDeclaration(
                id=r.id,
                timeout_ms=None if r.timeout is None else ms(r.timeout, f"resolver {r.id!r} timeout"),
            )
            for r in settings.resolvers
        ],
        approvals=settings.approvals is not None,
        knowledge_store=settings.knowledge_store is not None,
        shared_budget=False,
    )

    tiers: dict[PersonaTier, RuntimeOptionsTierModelsValue] | None = None
    if settings.tier_models is not None:
        tiers = {
            name: RuntimeOptionsTierModelsValue(model=binding.model, provider=binding.provider)
            for name, binding in settings.tier_models.items()
        }

    options = RuntimeOptions(
        max_personas=settings.max_personas,
        max_teams=settings.max_teams,
        max_workflows=settings.max_workflows,
        max_template_instances=settings.max_template_instances,
        retire_grace_ms=None if settings.retire_grace is None else ms(settings.retire_grace, "retire_grace"),
        default_timeout=None if settings.default_timeout is None else ms(settings.default_timeout, "default_timeout"),
        tier_models=tiers,
        audit=None if settings.audit is None else _audit(settings.audit, builder),
        provider_metrics=None
        if settings.provider_metrics is None
        else {
            key: RuntimeOptionsProviderMetricsValue(
                cost_per1_m=m.cost_per_1m,
                quality_rank=m.quality_rank,
                latency_ms=None if m.latency is None else m.latency / timedelta(milliseconds=1),
            )
            for key, m in settings.provider_metrics.items()
        },
        require_signatures=settings.require_signatures,
        allow_autonomous=settings.allow_autonomous,
        allow_agent_approval=settings.allow_agent_approval,
        signatures=settings.signatures,
        trusted_signers=None
        if settings.trusted_signers is None
        else [
            RuntimeOptionsTrustedSignersItem(
                signer=s.signer,
                keys=_signer_keys(s),
            )
            for s in settings.trusted_signers
        ],
        require_hybrid_signatures=settings.require_hybrid_signatures,
        require_model_ownership=settings.require_model_ownership,
        model_allowlist=None if settings.model_allowlist is None else sorted(settings.model_allowlist),
        confidence=None
        if settings.confidence_providers is None and settings.confidence_all is None
        else RuntimeOptionsConfidence(providers=settings.confidence_providers, all=settings.confidence_all),
        token_budget=None
        if settings.token_budget is None
        else RuntimeOptionsTokenBudget(
            per_invocation=settings.token_budget.per_invocation,
            per_persona=settings.token_budget.per_persona,
            total=settings.token_budget.total,
        ),
        memory_store=None if settings.memory_store is None else _memory(settings.memory_store, builder),
        approval_within_ms=None if settings.approval_within is None else ms(settings.approval_within, "approval_within"),
        checkpoints=None if settings.checkpoints is None else _checkpoints(settings.checkpoints, builder),
    )
    _registry_grants(settings.registries, builder)

    timeouts = settings.bridge.timeouts
    params = InitializeParams(
        extensions=extensions,
        options=options,
        registries=dict(settings.registries),
        bridge=BridgeOptions(
            callback_timeout_ms=BridgeOptionsCallbackTimeoutMs(
                provider=ms(timeouts.provider, "the provider callback timeout"),
                capability=ms(timeouts.capability, "the capability callback timeout"),
                verifier=ms(timeouts.verifier, "the verifier callback timeout"),
                approval=ms(timeouts.approval, "the approval callback timeout"),
                knowledge=ms(timeouts.knowledge, "the knowledge callback timeout"),
                resolver=ms(timeouts.resolver, "the resolver callback timeout"),
                budget=ms(timeouts.budget, "the budget callback timeout"),
            ),
            max_callbacks_in_flight=settings.bridge.max_callbacks_in_flight,
            max_requests_in_flight=settings.bridge.max_requests_in_flight,
            max_reentrancy_depth=settings.bridge.max_reentrancy_depth,
        ),
        subscriptions=Subscriptions(events=settings.events, observations=settings.observations),
    )
    return params, builder.build()


__all__ = ["Color", "EventsMode", "Settings", "Tier", "build", "check_colors", "ms"]
