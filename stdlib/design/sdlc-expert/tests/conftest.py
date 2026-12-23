"""Keep pytest out of the fixture trees, and rebuild their dot-directories.

tests/fixtures/clean/tests/security/test_object_authz.py *looks* like a test suite
because the OP/SEC checks need a repository that has one. It is input data for the
harness, not a test of the harness.

The fixture repositories are stored with their dot-directories parked under
`_dot/` — `_dot/github/workflows/pipeline.yml` on disk is `.github/workflows/
pipeline.yml` to the harness. See tests/fixtures/README.md for why. The
`materialise_fixture` fixture below copies a stored tree into tmp_path and
renames every `_dot/<name>` entry back to `.<name>`, so the harness walks a real
`.github/` tree at run time and scripts/audit_sdlc.py needs to know nothing about
any of this.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

collect_ignore = ["fixtures"]

FIXTURES = Path(__file__).resolve().parent / "fixtures"

#: Directory inside a stored fixture whose children are dot-prefixed on the way out.
DOT_DIR = "_dot"


def _restore_dot_entry(source: Path, target: Path) -> None:
    """Move `source` onto `target`, merging rather than clobbering directories."""
    if source.is_dir() and target.is_dir():
        for child in sorted(source.iterdir()):
            _restore_dot_entry(child, target / child.name)
        source.rmdir()
        return
    if target.exists():
        raise AssertionError(
            f"{source} would overwrite {target}; a fixture may not store the same "
            f"path both under {DOT_DIR}/ and literally"
        )
    source.rename(target)


def materialise(source: Path, target: Path) -> Path:
    """Copy the stored fixture at `source` to `target`, expanding `_dot/*`.

    Generic over every entry under `_dot/`: `_dot/github` becomes `.github`,
    `_dot/circleci` would become `.circleci`, and so on. Nothing else moves.
    """
    shutil.copytree(source, target)
    dot = target / DOT_DIR
    if dot.is_dir():
        for entry in sorted(dot.iterdir()):
            _restore_dot_entry(entry, target / f".{entry.name}")
        dot.rmdir()
    return target


@pytest.fixture
def materialise_fixture(tmp_path):
    """Return `name -> Path`, a materialised copy of tests/fixtures/<name>.

    Each name is materialised once per test, so a test may ask for both the clean
    and the defective tree and may freely mutate either: it is a private copy
    under tmp_path, not the stored fixture.
    """
    built: dict[str, Path] = {}

    def _get(name: str) -> Path:
        if name not in built:
            built[name] = materialise(FIXTURES / name, tmp_path / name)
        return built[name]

    return _get


@pytest.fixture
def clean_repo(materialise_fixture) -> Path:
    """The clean fixture, with its `.github/` tree rebuilt."""
    return materialise_fixture("clean")


@pytest.fixture
def defective_repo(materialise_fixture) -> Path:
    """The defective fixture, with its `.github/` tree rebuilt."""
    return materialise_fixture("defective")
