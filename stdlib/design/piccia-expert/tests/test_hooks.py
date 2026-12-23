"""Tests des hooks livrés dans `assets/hooks/` — un instrument de Control se contrôle aussi."""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
GUARD = ROOT / "assets" / "hooks" / "piccia_guard_tests.py"
GATE = ROOT / "assets" / "hooks" / "piccia_stop_gate.py"
AUDIT = ROOT / "scripts" / "audit_piccia.py"
FIX = ROOT / "tests" / "fixtures"


def hook(script: Path, payload: dict, env_extra: dict = None) -> subprocess.CompletedProcess:
    import os
    env = dict(os.environ, **(env_extra or {}))
    return subprocess.run([sys.executable, str(script)], input=json.dumps(payload), text=True,
                          capture_output=True, encoding="utf-8", env=env)


def set_phase(root: Path, phase: str) -> None:
    (root / ".piccia").mkdir(exist_ok=True)
    (root / ".piccia" / "phase").write_text(phase + "\n", encoding="utf-8")


@pytest.mark.parametrize("path", ["tests/test_cart.py", "src/cart_test.go", "web/cart.spec.ts",
                                  "features/panier.feature", "tests/fixtures/a.json",
                                  "C:\\repo\\tests\\test_x.py"])
def test_guard_blocks_test_writes_outside_plan(tmp_path, path):
    set_phase(tmp_path, "implement")
    r = hook(GUARD, {"cwd": str(tmp_path), "tool_input": {"file_path": path}})
    assert r.returncode == 2 and "PICCIA" in r.stderr


@pytest.mark.parametrize("phase", ["plan", "dispositif", "PLAN"])
def test_guard_allows_test_writes_in_allowed_phases(tmp_path, phase):
    set_phase(tmp_path, phase)
    r = hook(GUARD, {"cwd": str(tmp_path), "tool_input": {"file_path": "tests/test_cart.py"}})
    assert r.returncode == 0


def test_guard_allows_production_code(tmp_path):
    set_phase(tmp_path, "implement")
    r = hook(GUARD, {"cwd": str(tmp_path), "tool_input": {"file_path": "src/cart.py"}})
    assert r.returncode == 0


def test_guard_is_inert_without_phase_file(tmp_path):
    r = hook(GUARD, {"cwd": str(tmp_path), "tool_input": {"file_path": "tests/test_cart.py"}})
    assert r.returncode == 0


def test_guard_survives_garbage_input(tmp_path):
    r = subprocess.run([sys.executable, str(GUARD)], input="not json", text=True,
                       capture_output=True)
    assert r.returncode == 0


def gate_env():
    return {"PICCIA_AUDIT": str(AUDIT)}


def test_gate_passes_on_clean_dossier(tmp_path):
    shutil.copy(FIX / "clean" / "correctif-api.md", tmp_path / "PICCIA.md")
    assert hook(GATE, {"cwd": str(tmp_path)}, gate_env()).returncode == 0


def test_gate_blocks_on_defective_dossier(tmp_path):
    shutil.copy(FIX / "defective" / "preuves.md", tmp_path / "PICCIA.md")
    r = hook(GATE, {"cwd": str(tmp_path)}, gate_env())
    assert r.returncode == 2 and "EV001" in r.stderr


def test_gate_blocks_on_failing_verification(tmp_path):
    (tmp_path / ".piccia").mkdir()
    (tmp_path / ".piccia" / "verify").write_text(f'"{sys.executable}" -c "raise SystemExit(3)"',
                                                 encoding="utf-8")
    r = hook(GATE, {"cwd": str(tmp_path)}, gate_env())
    assert r.returncode == 2 and "code 3" in r.stderr


def test_gate_passes_on_succeeding_verification(tmp_path):
    (tmp_path / ".piccia").mkdir()
    (tmp_path / ".piccia" / "verify").write_text(f'"{sys.executable}" -c "pass"', encoding="utf-8")
    assert hook(GATE, {"cwd": str(tmp_path)}, gate_env()).returncode == 0


def test_gate_is_inert_when_nothing_is_configured(tmp_path):
    assert hook(GATE, {"cwd": str(tmp_path)}, gate_env()).returncode == 0


def test_settings_json_references_both_hooks():
    data = json.loads((ROOT / "assets" / "piccia-hooks.settings.json").read_text(encoding="utf-8"))
    commands = json.dumps(data)
    assert "piccia_guard_tests.py" in commands and "piccia_stop_gate.py" in commands
    assert set(data["hooks"]) == {"PreToolUse", "Stop"}
