"""Providers the **engine** ships: named by the host, called by the engine (ADR-073 D6).

``pcl_sdk.providers.builtin("openai", api_key=Secret(...), model="gpt-4o")`` is a
**data marker**: the engine resolves it to its own ``OpenAIProvider`` and makes the
call, from its own process. No Python class makes a model call here. The key
travels in a secret field of ``engine/initialize`` (never in the engine's
environment, never in a frame after it), and the engine's library requires it
explicitly, as in TypeScript.

``options`` are the vendor's own configuration, under the engine's own names
(``baseURL``, ``organization``, ``maxRetries``, ``region``…); the engine refuses a
name it does not know, with its own message, so there is no second list to keep
in step. A value that is a secret (``accessKeyId``, ``secretAccessKey``) is a
:class:`~pcl_sdk.Secret`.
"""

from __future__ import annotations

from collections.abc import Mapping

from pcl_sdk._extensions import BuiltinProvider
from pcl_sdk._generated_protocol import BuiltinVendor
from pcl_sdk._secret import Secret


def builtin(
    vendor: BuiltinVendor,
    *,
    api_key: Secret | None = None,
    model: str | None = None,
    options: Mapping[str, str | int | float | bool | Secret] | None = None,
) -> BuiltinProvider:
    """A provider the engine ships, as a marker for ``Runtime.open(providers={"key": ...})``."""
    return BuiltinProvider(vendor=vendor, api_key=api_key, model=model, options=dict(options or {}))
