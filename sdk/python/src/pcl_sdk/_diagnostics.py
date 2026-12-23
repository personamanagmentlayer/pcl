"""A program the engine refused: ``ProgramError`` carries its diagnostics.

``program/load`` answers ``ok: false`` with the diagnostics of the whole closure
(``CheckResult``); that is data, not a failure of the call. A ``Runtime`` cannot
be opened on it, so opening raises this error, whose message lists what is wrong
the way ``pcl check`` does (code, place, message) and whose ``diagnostics`` holds
the engine's own objects.
"""

from __future__ import annotations

from typing import ClassVar

from pcl_sdk._errors import PclError
from pcl_sdk._generated_protocol import CheckResult, Diagnostic

_SHOWN = 5


def describe(file: str, diagnostic: Diagnostic) -> str:
    """``E_SEMANTIC_007 app.pcl:4:9: message`` — the place when there is one."""
    span = diagnostic.span
    where = f"{file}:{span.start.line}:{span.start.column}" if span is not None else file
    return f"{diagnostic.code} {where}: {diagnostic.message}"


class ProgramError(PclError):
    """The program has errors: it cannot be loaded. ``diagnostics`` is the engine's report."""

    CODE: ClassVar[str] = "PROGRAM_INVALID"

    diagnostics: CheckResult

    def __init__(self, diagnostics: CheckResult) -> None:
        errors = [(f.file, d) for f in diagnostics.files for d in f.errors]
        lines = [describe(file, d) for file, d in errors[:_SHOWN]]
        more = len(errors) - len(lines)
        suffix = f" (and {more} more)" if more > 0 else ""
        super().__init__(
            f"the program has {len(errors)} error{'s' if len(errors) != 1 else ''}{suffix}: "
            + "; ".join(lines)
            if errors
            else "the program was refused with no diagnostic"
        )
        self.diagnostics = diagnostics

    def __reduce__(self) -> tuple[object, tuple[object, ...]]:
        return (ProgramError, (self.diagnostics,))
