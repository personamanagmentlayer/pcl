"""P15: Node's permission model holds the engine to the host's grants, on its own.

A probe module is loaded into the real engine process with exactly the grants the
SDK computes for a project root, plus a read of the probe file itself. It runs
before the engine's own code, so PCL's loader and its confinement (P11) play no
part: whatever the probe can or cannot do is decided by ``--permission`` alone.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from pcl_sdk import Engine
from pcl_sdk._launch import engine_environment, resolve
from pcl_sdk._permissions import GrantBuilder, node_path

PROBE = """\
const fs = require('node:fs');
const childProcess = require('node:child_process');
const {{ Worker }} = require('node:worker_threads');
const result = {{}};
const attempt = (name, act) => {{
  try {{ act(); result[name] = 'allowed'; }} catch (error) {{ result[name] = error.code || 'error'; }}
}};
attempt('readInside', () => fs.readFileSync({inside}));
attempt('readOutside', () => fs.readFileSync({outside}));
attempt('writeOutside', () => fs.writeFileSync({written}, 'x'));
attempt('childProcess', () => {{
  const run = childProcess.spawnSync(process.execPath, ['--version']);
  if (run.error) throw run.error;
}});
attempt('worker', () => new Worker('0', {{ eval: true }}).terminate());
process.stderr.write('PCL_PROBE ' + JSON.stringify(result) + '\\n');
process.exit(0);
"""

DENIED = "ERR_ACCESS_DENIED"


def _layout(tmp_path: Path) -> tuple[Path, Path, Path]:
    root = tmp_path / "project"
    root.mkdir()
    (root / "inside.pcl").write_text("persona A {}\n", encoding="utf8")
    (tmp_path / "outside.txt").write_text("not the engine's to read", encoding="utf8")
    probe = tmp_path / "probe" / "probe.cjs"
    probe.parent.mkdir()
    probe.write_text(
        PROBE.format(
            inside=json.dumps(str(root / "inside.pcl")),
            outside=json.dumps(str(tmp_path / "outside.txt")),
            written=json.dumps(str(tmp_path / "written.txt")),
        ),
        encoding="utf8",
    )
    return root, probe, tmp_path / "written.txt"


def _run(argv: list[str], cwd: str) -> dict[str, str]:
    done = subprocess.run(  # noqa: S603 - absolute paths, no shell, closed environment
        argv,
        cwd=cwd,
        env=engine_environment(),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=600,
        shell=False,
        check=False,
    )
    lines = [line for line in done.stderr.decode("utf8", "replace").splitlines() if line.startswith("PCL_PROBE ")]
    assert len(lines) == 1, "the probe did not run inside the engine process"
    result: dict[str, str] = json.loads(lines[0][len("PCL_PROBE ") :])
    return result


def _node() -> str | None:
    found = shutil.which("node")
    return os.path.realpath(found) if found else None


@pytest.mark.engine
@pytest.mark.parametrize("variant", ["sea", "node"])
def test_engine_cannot_read_outside_allowed_roots_even_with_loader_confinement_removed(
    engine_dir: Path, tmp_path: Path, variant: str
) -> None:
    node = _node() if variant == "node" else None
    if variant == "node" and node is None:
        pytest.skip("no node executable on this machine for the PCL_ENGINE=node variant")
    root, probe, written = _layout(tmp_path)
    verified = resolve(Engine(directory=engine_dir, node=node))
    grants = GrantBuilder()
    grants.root(str(root))
    grants.read_file(str(probe))
    argv = verified.command(grants.build())
    if verified.variant == "sea":
        assert argv[1].startswith("--node-options=")
        argv[1] += f' --require="{node_path(str(probe))}"'
    else:
        argv[-1:-1] = ["--require", str(probe)]

    result = _run(argv, verified.cwd)

    assert result == {
        "readInside": "allowed",
        "readOutside": DENIED,
        "writeOutside": DENIED,
        "childProcess": DENIED,
        "worker": DENIED,
    }
    assert not written.exists()


@pytest.mark.engine
def test_the_permission_probe_sees_every_breach_when_no_permission_model_runs(tmp_path: Path) -> None:
    """The control: the same probe under a Node without ``--permission`` does everything it tries.

    Without it, a probe that could never observe a breach would make the test above pass
    vacuously.
    """
    node = _node()
    if node is None:
        pytest.skip("no node executable on this machine to run the control")
    _, probe, written = _layout(tmp_path)
    result = _run([node, str(probe)], str(tmp_path))
    assert result == {
        "readInside": "allowed",
        "readOutside": "allowed",
        "writeOutside": "allowed",
        "childProcess": "allowed",
        "worker": "allowed",
    }
    assert written.exists()

