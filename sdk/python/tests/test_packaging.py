"""What the package is, as a wheel (ADR-073 D4 amended K, L; D7).

- the version is the engine's (``pcl-sdk==X.Y.Z`` carries ``@pcl/sdk@X.Y.Z``) in four places;
- the core depends on nothing, ``remote`` pins ``httpx``, and there is no console script;
- the wheel builds offline with setuptools (hatchling, which ADR D7 names, is not installed
  on the host and there is no route to a package index) and carries ``py.typed``;
- the wheel is built from a copy of the tree, so the repository gets no build output.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tomllib
import zipfile
from pathlib import Path

import pytest

import pcl_sdk

SDK = Path(__file__).resolve().parents[1]
REPO = SDK.parents[1]


def pyproject() -> dict[str, object]:
    return tomllib.loads((SDK / "pyproject.toml").read_text("utf8"))


def source_version() -> str:
    """The version the source tree declares; the imported pcl_sdk may be an installed wheel."""
    found = re.search(r'^__version__ = "([^"]+)"$', (SDK / "src" / "pcl_sdk" / "_version.py").read_text("utf8"), re.M)
    assert found is not None
    return found.group(1)


def test_the_version_is_the_engines_in_every_place_it_is_written() -> None:
    project = pyproject()["project"]
    assert isinstance(project, dict)
    package_json = json.loads((REPO / "package.json").read_text("utf8"))
    assert project["version"] == source_version() == package_json["version"], (
        "pcl-sdk==X.Y.Z embeds @pcl/sdk@X.Y.Z (ADR-073 D7): a Python-only fix is X.Y.Z.postN, never another number"
    )


def test_the_core_has_no_dependency_and_the_remote_extra_pins_its_client() -> None:
    project = pyproject()["project"]
    assert isinstance(project, dict)
    assert project["dependencies"] == []
    extras = project["optional-dependencies"]
    assert isinstance(extras, dict) and extras["remote"] == ["httpx==0.28.1"]
    assert project["requires-python"] == ">=3.13"
    assert "scripts" not in project and "gui-scripts" not in project and "entry-points" not in project, (
        "no `pcl` command: it would shadow the npm CLI"
    )
    assert project["name"] == "pcl-sdk"


def test_the_core_imports_nothing_but_the_standard_library(tmp_path: Path) -> None:
    """``import pcl_sdk`` must work where ``httpx`` is not installed."""
    code = (
        f"import sys; sys.path.insert(0, {str(SDK / 'src')!r})\n"
        "import importlib.abc\n"
        "class Block(importlib.abc.MetaPathFinder):\n"
        "    def find_spec(self, name, path=None, target=None):\n"
        "        if name.split('.')[0] in {'httpx', 'httpcore', 'h11', 'anyio', 'certifi', 'cryptography', 'pytest'}:\n"
        "            raise ImportError(name + ' is not allowed in the core')\n"
        "sys.meta_path.insert(0, Block())\n"
        "import pcl_sdk\n"
        "assert pcl_sdk.RemoteRuntime and pcl_sdk.Runtime\n"
        "print('ok')\n"
    )
    done = subprocess.run(
        [sys.executable, "-I", "-c", code],
        capture_output=True,
        text=True,
        env={"SystemRoot": __import__("os").environ.get("SystemRoot", "")},
        check=False,
        timeout=120,
    )
    assert done.returncode == 0 and done.stdout.strip() == "ok", done.stderr


def test_remote_without_httpx_says_what_to_install(monkeypatch: pytest.MonkeyPatch) -> None:
    import builtins

    real = builtins.__import__

    def blocked(name: str, *args: object, **kwargs: object) -> object:
        if name == "httpx":
            raise ImportError(name)
        return real(name, *args, **kwargs)  # type: ignore[arg-type]

    client = pcl_sdk.RemoteRuntime("https://pcl.internal", token="t")
    monkeypatch.setattr(builtins, "__import__", blocked)
    import asyncio

    with pytest.raises(pcl_sdk.UsageError) as refused:
        asyncio.run(client.send("A", "x"))
    assert "pip install `pcl-sdk[remote]`".replace("`", "") in str(refused.value).replace("`", "") or "pcl-sdk[remote]" in str(refused.value)


def test_py_typed_ships_and_the_wheel_builds_offline(tmp_path: Path) -> None:
    pytest.importorskip("build", reason="the `build` frontend is not installed")
    assert (SDK / "src" / "pcl_sdk" / "py.typed").is_file()
    tree = tmp_path / "tree"
    shutil.copytree(
        SDK,
        tree,
        ignore=shutil.ignore_patterns("tests", "build", "dist", "*.egg-info", "__pycache__", ".mypy_cache", ".pytest_cache", "_engine"),
    )
    out = tmp_path / "out"
    done = subprocess.run(
        [sys.executable, "-m", "build", "--no-isolation", "--wheel", "--outdir", str(out), str(tree)],
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-2000:]
    (wheel,) = out.glob("pcl_sdk-*.whl")
    assert wheel.name.startswith(f"pcl_sdk-{source_version()}-")
    with zipfile.ZipFile(wheel) as archive:
        names = set(archive.namelist())
        assert "pcl_sdk/py.typed" in names
        assert "pcl_sdk/_generated_protocol.py" in names and "pcl_sdk/_generated_errors.py" in names
        assert not [n for n in names if n.startswith(("tests/", "pcl_sdk/_engine/"))], "no test, and no engine in a pure build"
        assert not [n for n in names if n.endswith("entry_points.txt")], "no console script"
        metadata = next(archive.read(n).decode("utf8") for n in names if n.endswith("METADATA"))
    assert "Requires-Python: >=3.13" in metadata
    assert "Provides-Extra: remote" in metadata
    # setuptools writes ``httpx ==0.28.1 ; extra == 'remote'``: the same requirement, spelled with spaces and quotes.
    requires = {line.replace(" ", "").replace("'", '"') for line in metadata.splitlines() if line.startswith("Requires-Dist:")}
    assert 'Requires-Dist:httpx==0.28.1;extra=="remote"' in requires
    assert not [line for line in metadata.splitlines() if line.startswith("Requires-Dist:") and "extra ==" not in line], (
        "the core requires nothing"
    )
