"""The registry through the engine: ``pcl_sdk.registry.search`` / ``info`` / ``install`` (ADR-073 D4).

The same code as ``pcl registry`` (ADR-056), run by the engine, against a backend
**the host names** (``RegistryBackend``): no configuration is discovered from the
home directory or the working directory (P11). For the registry's HTTP API, see
``pcl_sdk.RegistryClient``.
"""

from __future__ import annotations

from pcl_sdk._ephemeral import registry_info as info
from pcl_sdk._ephemeral import registry_install as install
from pcl_sdk._ephemeral import registry_search as search

__all__ = ["info", "install", "search"]
