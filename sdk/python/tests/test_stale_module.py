"""D4 amended J: a generated module names the program it describes, and the engine holds it to that.

The module comes from the engine itself (``pcl_sdk.generate(..., "python")``); its
``PROGRAM`` is opened as is, then again after the program's types changed.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

import pcl_sdk
from pcl_sdk import Engine, PclError, WorkflowConfigurationError
from support import ScriptedProvider

PROGRAM = (
    'persona Analyst {\n  intent: "x"\n  provider: py\n}\n'
    "workflow Count {\n  input: { n: Int }\n  steps: Analyst\n}\n"
)


async def _generated(root: Path, engine: Engine) -> dict[str, Any]:
    text = await pcl_sdk.generate(root / "app.pcl", "python", root=root, module="app_types", engine=engine)
    namespace: dict[str, Any] = {}
    exec(compile(text, "app_types.py", "exec"), namespace)  # noqa: S102 - the module the engine just wrote
    return namespace


@pytest.mark.engine
async def test_a_generated_program_opens_while_its_types_are_unchanged(engine: Engine, tmp_path: Path) -> None:
    (tmp_path / "app.pcl").write_text(PROGRAM, encoding="utf8")
    app = await _generated(tmp_path, engine)
    assert app["PROGRAM"].entry == "app.pcl"
    async with pcl_sdk.Runtime.open(
        app["PROGRAM"], root=tmp_path, capabilities={}, providers={"py": ScriptedProvider()}, engine=engine
    ) as rt:
        await rt.activate("Analyst")


@pytest.mark.engine
async def test_a_stale_generated_module_is_refused(engine: Engine, tmp_path: Path) -> None:
    (tmp_path / "app.pcl").write_text(PROGRAM, encoding="utf8")
    app = await _generated(tmp_path, engine)
    (tmp_path / "app.pcl").write_text(PROGRAM.replace("n: Int", "n: String"), encoding="utf8")
    with pytest.raises(WorkflowConfigurationError) as refused:
        async with pcl_sdk.Runtime.open(
            app["PROGRAM"], root=tmp_path, capabilities={}, providers={"py": ScriptedProvider()}, engine=engine
        ):
            pass
    assert "pcl gen -t python" in refused.value.message
    # The same program opened by path, which claims no generated types, loads.
    async with pcl_sdk.Runtime.open(
        tmp_path / "app.pcl", root=tmp_path, providers={"py": ScriptedProvider()}, engine=engine
    ):
        pass


@pytest.mark.engine
async def test_the_python_target_needs_its_module_name(engine: Engine, tmp_path: Path) -> None:
    (tmp_path / "app.pcl").write_text(PROGRAM, encoding="utf8")
    with pytest.raises(PclError) as refused:
        await pcl_sdk.generate(tmp_path / "app.pcl", "python", root=tmp_path, engine=engine)
    assert "needs module" in refused.value.message
