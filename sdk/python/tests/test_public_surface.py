"""The public surface is the one ADR-073 D4 (amended) lists, and nothing inert is on it.

``Runtime.open`` is explicit and closed (never ``**options``); the options it exposes are
exactly D4 amended F's list, and the ones D4 refuses to expose are not there, each for the
defect the ADR names. Every exported name resolves, is documented, and the errors the
engine's taxonomy defines are all importable from the package.
"""

from __future__ import annotations

import inspect
from typing import Any

import pytest

import pcl_sdk
import pcl_sdk.sync as psync
from pcl_sdk._generated_errors import ERROR_CLASSES

EXPOSED = {
    "providers",
    "provider_metrics",
    "capabilities",
    "verifiers",
    "resolvers",
    "approvals",
    "approval_within",
    "knowledge_store",
    "token_budget",
    "confidence",
    "tier_models",
    "model_allowlist",
    "require_signatures",
    "require_hybrid_signatures",
    "require_model_ownership",
    "trusted_signers",
    "signatures",
    "allow_autonomous",
    "allow_agent_approval",
    "max_personas",
    "max_teams",
    "max_workflows",
    "max_template_instances",
    "retire_grace",
    "default_timeout",
    "audit",
    "checkpoints",
    "memory_store",
}

#: What D4 amended F refuses to expose, and the reason it gives.
NOT_EXPOSED = {
    "workflow_timing": "a clock or randomness the host supplies would lift a guarantee outside `pcl eval`",
    "builtin_resolvers": "turning the shipped security resolvers off would lift a guarantee outside `pcl eval`",
    "project_resolvers": "the engine loads them from the project itself, as the CLI does",
    "registry": "it only serves the REPL's execute(statement); the registry is pcl_sdk.registry / RegistryClient",
    "shared_budgets": "'atomic within one process': two Runtimes are two engines, a shared ceiling would be a lie",
    "cost_registry": "an in-memory object of the engine; replaced by costs()",
    "enable_tracing": "no consumer named in the engine's subprocess",
    "enable_metrics": "no consumer named in the engine's subprocess",
    "project_capabilities": "the engine never loads code from the disk in SDK mode (P11)",
    "caller": "caller is a per-call assertion, never an option of the runtime",
}


def parameters(function: Any) -> dict[str, inspect.Parameter]:
    return dict(inspect.signature(function).parameters)


@pytest.mark.parametrize("facade", [pcl_sdk.Runtime, psync.Runtime], ids=["async", "sync"])
@pytest.mark.parametrize("method", ["open", "start"])
def test_open_and_start_are_explicit_closed_and_expose_exactly_the_documented_options(facade: Any, method: str) -> None:
    signature = parameters(getattr(facade, method))
    assert not [p for p in signature.values() if p.kind in (p.VAR_KEYWORD, p.VAR_POSITIONAL)], "never **options"
    assert EXPOSED <= set(signature), f"missing: {sorted(EXPOSED - set(signature))}"
    leaked = set(NOT_EXPOSED) & set(signature)
    assert not leaked, f"{sorted(leaked)} must not be options: {[NOT_EXPOSED[n] for n in sorted(leaked)]}"
    assert all(p.kind in (p.POSITIONAL_OR_KEYWORD, p.KEYWORD_ONLY) for p in signature.values())
    keyword_only = [name for name, p in signature.items() if p.kind is p.KEYWORD_ONLY]
    assert "program" not in keyword_only and EXPOSED <= set(keyword_only)


def test_every_exported_name_exists_is_unique_and_documented() -> None:
    names = pcl_sdk.__all__
    assert len(names) == len(set(names)), "a name exported twice"
    for name in names:
        value = getattr(pcl_sdk, name)  # resolves, or the export is a lie
        if inspect.isclass(value) or inspect.isfunction(value):
            assert (inspect.getdoc(value) or "").strip(), f"{name} has no docstring"


def test_the_whole_taxonomy_is_importable_from_the_package() -> None:
    for code, cls in ERROR_CLASSES.items():
        assert getattr(pcl_sdk, cls.__name__) is cls, f"{cls.__name__} ({code}) is not exported"
    for own in ("PclError", "EngineError", "UsageError", "RemoteError", "ProgramError", "EventsOverflowError"):
        assert issubclass(getattr(pcl_sdk, own), pcl_sdk.PclError)


def test_there_is_no_decorator_and_no_module_level_registry_of_capabilities() -> None:
    """A decorator would feed a registry shared by every Runtime of the process (D4 amended G)."""
    for name in ("capability", "register", "register_capability", "provider", "extension"):
        assert not hasattr(pcl_sdk, name) and not hasattr(psync, name)


def test_the_sync_twins_exist_for_every_asynchronous_operation_and_extension_point() -> None:
    for name in ("check", "generate", "evaluate", "registry", "Runtime", "Provider", "Verifier", "Approver", "KnowledgeStore", "Resolver"):
        assert hasattr(psync, name), name
    assert not inspect.iscoroutinefunction(psync.check)
    assert inspect.iscoroutinefunction(pcl_sdk.check) and inspect.iscoroutinefunction(pcl_sdk.generate)
    for name in ("search", "info", "install"):
        assert inspect.iscoroutinefunction(getattr(pcl_sdk.registry, name))
        assert not inspect.iscoroutinefunction(getattr(psync.registry, name))


def test_the_methods_of_the_runtime_are_the_engines_names_in_snake_case() -> None:
    expected = {
        "send",
        "send_via",
        "send_to_team",
        "route",
        "run_workflow",
        "resume_workflow",
        "run_state_machine",
        "instantiate",
        "retire",
        "share",
        "forget",
        "stream",
        "events",
        "observations",
        "costs",
        "activate",
        "deactivate",
        "activate_team",
        "aclose",
    }
    assert expected <= set(dir(pcl_sdk.Runtime))
    assert "ask_team" not in dir(pcl_sdk.Runtime) and "cancel" not in dir(pcl_sdk.Runtime), "retired by the ADR"
    for name in ("send", "send_to_team", "run_workflow"):
        assert "caller" in parameters(getattr(pcl_sdk.Runtime, name))
        assert "caller" not in parameters(getattr(pcl_sdk.RemoteRuntime, name))
