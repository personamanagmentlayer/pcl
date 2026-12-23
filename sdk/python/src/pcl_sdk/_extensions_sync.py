"""The synchronous colour of the extension points (``pcl_sdk.sync.Provider`` and its siblings).

Same data, same names, plain ``def`` (ADR-073 D4 amended A). ``pcl_sdk.sync.Runtime``
runs them in a bounded thread pool, never on the event loop, so a blocking call in
one does not stop the other callbacks the engine is waiting for.
"""

from __future__ import annotations

from abc import abstractmethod
from collections.abc import Iterator, Sequence

from pcl_sdk._extensions import (
    ApproverBase,
    KnowledgeStoreBase,
    ProviderBase,
    ResolverBase,
    VerifierBase,
)
from pcl_sdk._generated_protocol import (
    ApprovalDecision,
    ApprovalRequest,
    GenerationChunkFinal,
    GenerationRequest,
    GenerationResponse,
    ResolverResolveParams,
    ResolverVerdict,
    SharedKnowledge,
    VerifierCheckParams,
    VerifierResult,
)


class Provider(ProviderBase):
    """A synchronous provider: ``generate`` and, when it streams, ``stream``."""

    @abstractmethod
    def generate(self, request: GenerationRequest) -> GenerationResponse:
        """Answers one request. The engine judges the answer: nothing is trusted."""

    def stream(self, request: GenerationRequest) -> Iterator[str | GenerationChunkFinal]:
        """Yields the pieces of the answer as ``str``, then one ``GenerationChunkFinal``."""
        raise NotImplementedError


class Verifier(VerifierBase):
    """A synchronous verifier."""

    @abstractmethod
    def run(self, check: VerifierCheckParams) -> VerifierResult:
        """Judges ``check.subject``: ``pass``, ``fail`` or ``error``."""


class Approver(ApproverBase):
    """A synchronous approver."""

    @abstractmethod
    def decide(self, request: ApprovalRequest) -> ApprovalDecision:
        """Approves or refuses ``request``."""


class KnowledgeStore(KnowledgeStoreBase):
    """A synchronous knowledge store."""

    @abstractmethod
    def put(self, entry: SharedKnowledge) -> None: ...

    @abstractmethod
    def get(self, id: str) -> SharedKnowledge | None: ...  # noqa: A002 - the engine's name

    @abstractmethod
    def list(self, topic: str) -> Sequence[SharedKnowledge]: ...

    @abstractmethod
    def remove(self, id: str) -> bool: ...  # noqa: A002


class Resolver(ResolverBase):
    """A synchronous resource resolver."""

    @abstractmethod
    def resolve(self, request: ResolverResolveParams) -> ResolverVerdict: ...
