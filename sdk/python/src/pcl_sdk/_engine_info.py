"""``pcl_sdk.engine_info()``: which engine this installation carries, verified, not started."""

from __future__ import annotations

from collections.abc import Mapping

from pcl_sdk._counters import PROCESS_COUNTERS, Reason
from pcl_sdk._generated_protocol import PROTOCOL
from pcl_sdk._launch import Engine, resolve
from pcl_sdk._types import EngineInfo


def engine_info(engine: Engine | None = None) -> EngineInfo:
    """The engine that would run: its version, Node, digest and build, after verification.

    Reads the manifest and checks the engine file against it (the check of ADR-073
    P8, with its stated limits); starts nothing. Raises :class:`~pcl_sdk.EngineError`
    when the installation carries no engine for this machine or one that does not
    verify. The embedded Node is a security dependency: it is shown here, and in the
    wheel's SBOM (ADR-073 D7).
    """
    verified = resolve(engine)
    manifest = verified.manifest
    return EngineInfo(
        version=manifest.version,
        protocol=PROTOCOL,
        node=manifest.node_version,
        digest=verified.digest,
        platform=manifest.platform,
        arch=manifest.arch,
        variant=verified.variant,
        release=manifest.release,
        commit=manifest.commit,
        dirty=manifest.dirty,
    )


def counters() -> Mapping[Reason, int]:
    """Counters by closed reason for every runtime and launch of this process (ADR-073 P13)."""
    return PROCESS_COUNTERS.snapshot()
