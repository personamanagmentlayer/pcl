"""The extension points a host registers, and the data that configures the engine (ADR-073 D4 amended G).

A callback of the protocol is asynchronous. An interface of the engine that is
**synchronous** cannot be written in Python without changing it for every
TypeScript host, so it is carried as **data** the engine applies:

- a provider's token estimate (``CharsPerToken``) and its model namespace
  (``ModelsNamed`` / ``Unconstrained``): ``AIProvider.countTokens`` and
  ``ModelNamespace.owns`` are synchronous in the engine;
- the audit log and the checkpoint store (``AuditLog``, ``DirectoryCheckpoints``):
  the engine's shipped directory implementations, configured, not reimplemented.

The abstract classes here are the **async** colour (``pcl_sdk.Runtime``); the
synchronous twins live in ``pcl_sdk.sync`` and share these data classes. An
extension point has the colour of its facade, and the other colour is refused at
open, naming the point and the fix (D4 amended A).
"""

from __future__ import annotations

import os
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import timedelta
from typing import ClassVar, Literal

from pcl_sdk._generated_protocol import (
    ApprovalDecision,
    ApprovalRequest,
    AuditLevel,
    GenerationChunkFinal,
    GenerationRequest,
    GenerationResponse,
    ResolverResolveParams,
    ResolverVerdict,
    SharedKnowledge,
    VerifierCheckParams,
    VerifierResult,
)
from pcl_sdk._secret import Secret

# ── provider capabilities, as data ────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class CharsPerToken:
    """``count_tokens`` of the engine for this provider: ``ceil(len(text) / chars)``."""

    chars: int


@dataclass(frozen=True, slots=True)
class ModelsNamed:
    """The models this provider owns are the ones whose name starts with a prefix.

    ``describe`` is the sentence the engine uses in its refusals.
    """

    describe: str
    prefixes: Sequence[str]


@dataclass(frozen=True, slots=True)
class Unconstrained:
    """This provider owns any model name; ``why`` is the reason the engine records."""

    why: str


@dataclass(frozen=True, slots=True)
class ConfidenceHint:
    """What the engine may know of this provider's confidence (measured name, estimate)."""

    measured: str | None
    estimate: float | None


@dataclass(frozen=True, slots=True, kw_only=True)
class ProviderCapabilities:
    """What a provider can do, in data (the engine reads it; it calls no Python for it)."""

    streaming: bool
    tool_calling: bool
    vision: bool
    max_tokens: int
    max_context_window: int
    models: Sequence[str]
    token_estimate: CharsPerToken
    model_namespace: ModelsNamed | Unconstrained | None = None
    confidence: ConfidenceHint | None = None


@dataclass(frozen=True, slots=True)
class HoldBack:
    """A verifier that sees a stream through a window: it holds back ``chars`` characters."""

    chars: int


# ── the bases: data every colour shares ───────────────────────────────────────


class ProviderBase(ABC):
    """A provider the host implements. Subclass :class:`Provider` or ``pcl_sdk.sync.Provider``."""

    name: str
    """``AIProvider.name`` (distinct from the key a program writes)."""

    capabilities: ProviderCapabilities


class VerifierBase(ABC):
    """A verifier (gate) the host implements."""

    id: ClassVar[str]
    """Lowercase, dot- or dash-separated (the engine's ``VERIFIER_ID_PATTERN``)."""

    timeout: ClassVar[timedelta | None] = None
    streaming: ClassVar[Literal["whole"] | HoldBack | None] = None


class ApproverBase(ABC):  # noqa: B024 - the abstract method lives in each colour's subclass
    """Decides the approvals a program asks for."""


class KnowledgeStoreBase(ABC):  # noqa: B024 - the abstract methods live in each colour's subclass
    """Where shared knowledge (``share``) is kept."""


class ResolverBase(ABC):
    """Decides a resource access rule the engine could not (a project resolver)."""

    id: ClassVar[str]
    timeout: ClassVar[timedelta | None] = None


# ── the async colour ──────────────────────────────────────────────────────────


class Provider(ProviderBase):
    """An asynchronous provider: ``generate`` and, when it streams, ``stream``."""

    @abstractmethod
    async def generate(self, request: GenerationRequest) -> GenerationResponse:
        """Answers one request. The engine judges the answer: nothing is trusted."""

    def stream(self, request: GenerationRequest) -> AsyncIterator[str | GenerationChunkFinal]:
        """Yields the pieces of the answer as ``str``, then one ``GenerationChunkFinal``.

        Override it (as an ``async def`` generator) when ``capabilities.streaming``.
        """
        raise NotImplementedError


class Verifier(VerifierBase):
    """An asynchronous verifier."""

    @abstractmethod
    async def run(self, check: VerifierCheckParams) -> VerifierResult:
        """Judges ``check.subject``: ``pass``, ``fail`` or ``error``."""


class Approver(ApproverBase):
    """An asynchronous approver."""

    @abstractmethod
    async def decide(self, request: ApprovalRequest) -> ApprovalDecision:
        """Approves or refuses ``request``."""


class KnowledgeStore(KnowledgeStoreBase):
    """An asynchronous knowledge store."""

    @abstractmethod
    async def put(self, entry: SharedKnowledge) -> None: ...

    @abstractmethod
    async def get(self, id: str) -> SharedKnowledge | None: ...  # noqa: A002 - the engine's name

    @abstractmethod
    async def list(self, topic: str) -> Sequence[SharedKnowledge]: ...

    @abstractmethod
    async def remove(self, id: str) -> bool: ...  # noqa: A002


class Resolver(ResolverBase):
    """An asynchronous resource resolver."""

    @abstractmethod
    async def resolve(self, request: ResolverResolveParams) -> ResolverVerdict: ...



# ── configured stores, as data ────────────────────────────────────────────────


@dataclass(frozen=True, slots=True, kw_only=True)
class AuditLog:
    """The engine's directory audit log (ADR-029), configured.

    ``directory`` is resolved against **this** process's working directory, once.
    ``subject_salt`` pseudonymises callers: ``Secret`` of at least 16 bytes.
    ``retention`` is a whole number of days.
    """

    directory: str | os.PathLike[str]
    level: AuditLevel | None = None
    retention: timedelta | None = None
    subject_salt: Secret | None = None
    segment_entries: int | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class DirectoryCheckpoints:
    """The engine's encrypted workflow checkpoints, configured.

    ``key`` is a 32-byte AES-256-GCM key (``Secret(bytes)``), or ``None`` with
    ``plaintext=True``. ``retain`` is a whole number of milliseconds.
    """

    directory: str | os.PathLike[str]
    root: str | os.PathLike[str]
    retain: timedelta
    key: Secret | None
    plaintext: bool | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class MemoryStore:
    """The engine's persona memory directory, configured (``key``: 32 bytes, or ``None``)."""

    directory: str | os.PathLike[str]
    root: str | os.PathLike[str]
    key: Secret | None


# ── RuntimeConfig data ────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True, kw_only=True)
class TokenBudget:
    """Token ceilings the runtime reserves before any provider call (ADR-031)."""

    per_invocation: float | None = None
    per_persona: float | None = None
    total: float | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ProviderMetrics:
    """What the router knows of a provider declared in ``providers``."""

    cost_per_1m: float | None = None
    quality_rank: float | None = None
    latency: timedelta | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class TierModel:
    """The model a tier (``fast``, ``balanced``, ``deep``) maps to, and optionally its provider key."""

    model: str
    provider: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class TrustedSigner:
    """A signer whose signatures the runtime accepts: its SPKI public keys, PEM."""

    signer: str
    ed25519: str | None = None
    ml_dsa_65: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class CallbackTimeouts:
    """The bridge deadline of each extension point (P3): finite, independent of the runtime.

    The defaults are finite and named; a capability the runtime itself calls with no
    timeout (``timeoutMs: null``) is bounded here.
    """

    provider: timedelta = timedelta(seconds=30)
    capability: timedelta = timedelta(seconds=30)
    verifier: timedelta = timedelta(seconds=120)
    approval: timedelta = timedelta(minutes=15)
    knowledge: timedelta = timedelta(seconds=5)
    resolver: timedelta = timedelta(seconds=5)
    budget: timedelta = timedelta(seconds=5)


@dataclass(frozen=True, slots=True, kw_only=True)
class Bridge:
    """The bounds of the host/engine boundary (P3, P4): deadlines and bulkheads, no queue."""

    timeouts: CallbackTimeouts = field(default_factory=CallbackTimeouts)
    max_callbacks_in_flight: int = 8
    max_requests_in_flight: int = 8
    max_reentrancy_depth: int = 2
    start_timeout: timedelta = timedelta(seconds=60)
    """How long the engine may take to answer ``engine/initialize`` before it is declared not started."""


@dataclass(frozen=True, slots=True)
class BuiltinProvider:
    """A provider the **engine** ships and calls (a data marker, never a Python class).

    Build one with :func:`pcl_sdk.providers.builtin`.
    """

    vendor: str
    api_key: Secret | None
    model: str | None
    options: Mapping[str, str | int | float | bool | Secret] = field(default_factory=dict)

    def __repr__(self) -> str:
        return f"BuiltinProvider(vendor={self.vendor!r}, model={self.model!r})"
