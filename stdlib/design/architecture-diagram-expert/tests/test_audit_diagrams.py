"""Tests for scripts/audit_diagrams.py.

The clean fixture pins the false-positive rate at zero; the defective fixture pins the exact set of
checks that fire. A new check that fires on the clean fixture is a false positive; a check that no
fixture provokes must be listed in NOT_FIXTURE_COVERED with the reason.
"""

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "audit_diagrams.py"
CLEAN = ROOT / "tests" / "fixtures" / "clean"
DEFECTIVE = ROOT / "tests" / "fixtures" / "defective"
sys.path.insert(0, str(ROOT / "scripts"))
import audit_diagrams  # noqa: E402

NOT_FIXTURE_COVERED: dict = {}


def run(*args, cwd=None):
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True,
                          cwd=str(cwd or ROOT))


def findings(path, *extra):
    r = run(str(path), "--json", "--fail-on", "never", *extra)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)["findings"]


@pytest.fixture()
def defective(tmp_path):
    """Copy the fixture and set mtimes explicitly: git does not preserve them (DOC002)."""
    dst = tmp_path / "defective"
    shutil.copytree(DEFECTIVE, dst)
    now = time.time()
    os.utime(dst / "network-topology.svg", (now - 86400, now - 86400))
    os.utime(dst / "network-topology.d2", (now, now))
    return dst


def test_clean_fixture_has_no_findings_at_all():
    assert findings(CLEAN) == []


def test_defective_fixture_fires_every_check(defective):
    got = {f["check"] for f in findings(defective)}
    expected = set(audit_diagrams.CHECKS) - set(NOT_FIXTURE_COVERED)
    assert got == expected, {"missing": sorted(expected - got), "unexpected": sorted(got - expected)}


def test_every_check_is_documented():
    for cid, (sev, inv, summary) in audit_diagrams.CHECKS.items():
        assert sev in audit_diagrams.SEVERITY and inv.startswith("D") and summary


def test_generated_examples_are_clean(tmp_path):
    """Everything the generator writes must pass its own audit at --fail-on warn."""
    gen = ROOT / "scripts" / "archdiagram.py"
    for ex in (ROOT / "assets" / "examples").glob("*.json"):
        out = tmp_path / ex.stem
        r = subprocess.run([sys.executable, str(gen), "render", str(ex), "--to",
                            "drawio,excalidraw,tldraw,mermaid,mermaid-c4,d2,plantuml,describe", "-o", str(out),
                            "--no-icons", "--offline"], capture_output=True, text=True)
        assert r.returncode in (0, 1), r.stderr
    fs = [f for f in findings(tmp_path) if f["severity"] in ("error", "warn")]
    # SEM005 is legitimate on the 23-element network example; everything else must be clean
    assert [f for f in fs if f["check"] != "SEM005"] == []


@pytest.mark.parametrize("fail_on,expected", [("error", 1), ("warn", 1), ("info", 1), ("never", 0)])
def test_exit_codes_on_defects(defective, fail_on, expected):
    assert run(str(defective), "--fail-on", fail_on).returncode == expected


@pytest.mark.parametrize("fail_on", ["error", "warn", "info", "never"])
def test_exit_codes_on_clean(fail_on):
    assert run(str(CLEAN), "--fail-on", fail_on).returncode == 0


def test_usage_errors(tmp_path):
    assert run().returncode == 2
    assert run(str(tmp_path / "nope")).returncode == 2
    assert run(str(CLEAN), "--only", "XYZ999").returncode == 2
    assert run("--list-checks").returncode == 0


def test_missing_path_mixed_with_valid_still_audits(defective, tmp_path):
    r = run(str(defective), str(tmp_path / "nope"), "--fail-on", "never", "--json")
    assert r.returncode == 2 and "no such file" in r.stderr  # a typo in CI must not pass silently
    assert json.loads(r.stdout)["findings"]                    # …but the valid path was still audited


def test_only_and_skip(defective):
    only = {f["check"] for f in findings(defective, "--only", "DIO001,TLD006")}
    assert only == {"DIO001", "TLD006"}
    skipped = {f["check"] for f in findings(defective, "--skip", "SEM004")}
    assert "SEM004" not in skipped and "DIO001" in skipped


def test_contrast_math():
    assert round(audit_diagrams.contrast("#FFFFFF", "#000000"), 1) == 21.0
    assert audit_diagrams.contrast("#2D6DB5", "#FFFFFF") > 4.5  # generator container colour


def test_unreadable_file_is_a_finding_not_a_crash(tmp_path):
    (tmp_path / "x.excalidraw").write_text("{broken")
    fs = findings(tmp_path)
    assert fs and fs[0]["check"] == "FILE001"


def test_invalid_model_is_an_error_not_a_warning(tmp_path):
    (tmp_path / "m.json").write_text(json.dumps({"title": "t", "elements": [{"id": "a", "kind": "x", "name": "A"}],
                                                 "relations": [{"to": "a", "label": "x"}]}))
    fs = findings(tmp_path)
    assert {f["check"] for f in fs} == {"MODEL001"} and all(f["severity"] == "error" for f in fs)
    assert run(str(tmp_path), "--fail-on", "error").returncode == 1


def test_legend_detection_is_not_fooled_by_key_vault(tmp_path):
    (tmp_path / "kv.mmd").write_text("---\nconfig:\n  look: classic\n---\nflowchart LR\n  accTitle: t\n"
                                     '  a["Key Vault [Service]"] -->|"Reads secrets [HTTPS]"| b["API key store [Database]"]\n')
    assert "SEM002" in {f["check"] for f in findings(tmp_path)}


def test_end_in_brackets_is_fine_end_as_id_is_not(tmp_path):
    (tmp_path / "ok.mmd").write_text("flowchart LR\n  accTitle: t\n  a --> b[end]\n  c --> d[\"end\"]\n")
    (tmp_path / "ko.mmd").write_text("flowchart LR\n  accTitle: t\n  a --> end\n")
    by_file = {}
    for f in findings(tmp_path):
        by_file.setdefault(Path(f["file"]).name, set()).add(f["check"])
    assert "MMD002" not in by_file.get("ok.mmd", set()) and "MMD002" in by_file["ko.mmd"]


def test_icon_assets_are_not_orphan_images(tmp_path):
    (tmp_path / "icons").mkdir()
    (tmp_path / "icons" / "k8s-deploy.svg").write_text("<svg/>")
    (tmp_path / "net.d2").write_text('title: |||md\n  # t\n||| {near: top-center}\na: "A" {icon: "icons/k8s-deploy.svg"}\n')
    assert "DOC001" not in {f["check"] for f in findings(tmp_path)}


def test_list_checks_survives_closed_pipe():
    p = subprocess.Popen(f'"{sys.executable}" "{SCRIPT}" --list-checks | head -1', shell=True,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out, err = p.communicate(timeout=60)
    assert b"Traceback" not in err
