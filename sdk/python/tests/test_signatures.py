"""Each options ``TypedDict`` a generated signature stub unpacks is the method it stands for.

A generated handle types a call through a stub (``**options: Unpack[SendOptions]``);
the SDK method keeps its explicit signature, which is what runs. These tests hold
the two to the same names, the same required keys and the same types, so a new
option on a method cannot be missing from what a generated module checks.
"""

from __future__ import annotations

import inspect
import typing
from collections.abc import Callable
from typing import Any

import pytest

import pcl_sdk
from pcl_sdk import _signatures, sync


HANDLES = (pcl_sdk.Program, pcl_sdk.Persona, pcl_sdk.Workflow, pcl_sdk.Template)


def _keyword_hints(method: Callable[..., Any], skip: set[str]) -> tuple[dict[str, Any], set[str]]:
    method = getattr(method, "__func__", method)  # overloads of a classmethod are registered as classmethod objects
    signature = inspect.signature(method)
    hints = typing.get_type_hints(method)
    names = {p.name for p in signature.parameters.values() if p.kind is p.KEYWORD_ONLY and p.name not in skip}
    required = {
        p.name
        for p in signature.parameters.values()
        if p.kind is p.KEYWORD_ONLY and p.name not in skip and p.default is p.empty
    }
    return {name: hints[name] for name in names}, required


def _overload_hints(method: Callable[..., Any], skip: set[str]) -> tuple[dict[str, Any], set[str]]:
    overloads = typing.get_overloads(method)
    if not overloads:
        return _keyword_hints(method, skip)
    for registered in overloads:
        candidate = getattr(registered, "__func__", registered)
        params = [p for p in inspect.signature(candidate).parameters.values() if p.name not in ("self", "cls")]
        first = typing.get_type_hints(candidate).get(params[0].name)
        if typing.get_origin(first) not in HANDLES and first not in HANDLES:
            return _keyword_hints(candidate, skip)
    raise AssertionError(f"{method.__qualname__} has no overload taking a plain name")


CASES: list[tuple[str, type[Any], Callable[..., Any], set[str], set[str]]] = [
    # (label, options, method whose plain-name overload is the reference, skipped, keys required here)
    ("Runtime.open", _signatures.OpenOptions, pcl_sdk.Runtime.open, {"capabilities"}, {"root"}),
    ("Runtime.start", _signatures.OpenOptions, pcl_sdk.Runtime.start, {"capabilities"}, {"root"}),
    ("sync.Runtime.open", _signatures.SyncOpenOptions, sync.Runtime.open, {"capabilities"}, {"root"}),
    ("sync.Runtime.start", _signatures.SyncOpenOptions, sync.Runtime.start, {"capabilities"}, {"root"}),
    ("Runtime.send", _signatures.SendOptions, pcl_sdk.Runtime.send, {"args"}, set()),
    ("Runtime.stream", _signatures.SendOptions, pcl_sdk.Runtime.stream, {"args"}, set()),
    ("sync.Runtime.send", _signatures.SendOptions, sync.Runtime.send, {"args"}, set()),
    ("sync.Runtime.stream", _signatures.SendOptions, sync.Runtime.stream, {"args"}, set()),
    ("Runtime.run_workflow", _signatures.RunWorkflowOptions, pcl_sdk.Runtime.run_workflow, set(), set()),
    ("sync.Runtime.run_workflow", _signatures.RunWorkflowOptions, sync.Runtime.run_workflow, set(), set()),
    ("Runtime.instantiate", _signatures.InstantiateOptions, pcl_sdk.Runtime.instantiate, set(), set()),
    ("sync.Runtime.instantiate", _signatures.InstantiateOptions, sync.Runtime.instantiate, set(), set()),
    (
        "RemoteRuntime.run_workflow",
        _signatures.RemoteRunWorkflowOptions,
        pcl_sdk.RemoteRuntime.run_workflow,
        set(),
        set(),
    ),
]


@pytest.mark.parametrize(("label", "options", "method", "skip", "required"), CASES, ids=[c[0] for c in CASES])
def test_options_are_the_method_s_keyword_parameters(
    label: str, options: type[Any], method: Callable[..., Any], skip: set[str], required: set[str]
) -> None:
    expected, expected_required = _overload_hints(method, skip)
    declared = typing.get_type_hints(options)
    assert set(declared) == set(expected), f"{label}: names differ"
    assert set(options.__required_keys__) == expected_required | required, f"{label}: required keys differ"
    for name, hint in declared.items():
        if name in required:
            # Required here, optional by name: the same type without the None.
            assert hint | None == expected[name] or hint == expected[name], f"{label}.{name}"
        else:
            assert hint == expected[name], f"{label}.{name}: {hint} != {expected[name]}"
