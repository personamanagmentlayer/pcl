"""Tests for scripts/audit_spec.py.

Run with:  python -m pytest tests -q

The two fixtures carry the load:

    tests/fixtures/clean/       a complete, passing spec set — zero error findings
    tests/fixtures/defective/   a spec set that trips 41 of the 43 checks

Every check in CHECKS must either be exercised by a fixture or appear in
NOT_FIXTURE_COVERED below with a reason. That is what stops a check from
silently rotting into a no-op.
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import audit_spec  # noqa: E402  (path set above)
from audit_spec import CHECKS, GROUPS, SEVERITY_ORDER, VERSION, audit, main  # noqa: E402

CLEAN = ROOT / "tests" / "fixtures" / "clean"
DEFECTIVE = ROOT / "tests" / "fixtures" / "defective"
DEFECTIVE_TESTS = DEFECTIVE / "testsuite"


# Checks no fixture can reasonably trigger, with the reason they are exempt.
NOT_FIXTURE_COVERED = {
    "IO001": (
        "Fires only when a file that os.walk listed cannot be read or parsed at all. "
        "A checked-in fixture cannot be unreadable on every platform and in every VCS, "
        "so the guard is exercised by test_io001_guard_catches_a_parser_crash instead."
    ),
}


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def run_cli(capsys, *argv: str) -> tuple[int, str, str]:
    code = main(list(argv))
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def findings_for(root: Path, tests: Path | None = None, ears: bool = True):
    findings, _files, _folders = audit(root, tests, ears)
    return findings


def ids_in(findings) -> set[str]:
    return {f.check for f in findings}


# --------------------------------------------------------------------------- #
# Fixtures must exist and be shaped as documented
# --------------------------------------------------------------------------- #


def test_fixture_trees_exist():
    assert (CLEAN / ".specify" / "memory" / "constitution.md").is_file()
    spec_dir = CLEAN / "specs" / "001-invoice-export"
    for name in ("spec.md", "plan.md", "data-model.md", "tasks.md"):
        assert (spec_dir / name).is_file(), name
    assert any((spec_dir / "contracts").iterdir())
    assert (DEFECTIVE / "specs" / "42-Invoice_Export" / "spec.md").is_file()


# --------------------------------------------------------------------------- #
# The clean fixture
# --------------------------------------------------------------------------- #


def test_clean_fixture_has_no_error_findings():
    findings = findings_for(CLEAN)
    errors = [f for f in findings if f.severity == "error"]
    assert errors == [], "\n".join(f"{f.check} {f.file}:{f.line} {f.message}" for f in errors)


def test_clean_fixture_is_entirely_clean():
    """The worked example should be exemplary, not merely error-free."""
    assert findings_for(CLEAN) == []


def test_clean_fixture_exits_zero(capsys):
    code, out, _ = run_cli(capsys, str(CLEAN))
    assert code == 0
    assert "No findings" in out


def test_clean_fixture_stays_clean_at_the_strictest_threshold(capsys):
    code, _, _ = run_cli(capsys, str(CLEAN), "--fail-on", "info", "--ears")
    assert code == 0


def test_clean_fixture_requirements_were_actually_parsed():
    """Guards against a clean run that is really a parse failure."""
    doc = audit_spec.parse_spec(CLEAN / "specs" / "001-invoice-export" / "spec.md")
    assert len(doc.requirements) == 9
    assert {r.id for r in doc.requirements} == {
        "FR-001", "FR-002", "FR-003", "FR-004", "FR-005", "FR-006",
        "NFR-001", "NFR-002", "NFR-003",
    }
    assert len(doc.criteria) == 6
    assert len(doc.success) == 3
    assert doc.entity_rows == 3
    assert doc.metadata_missing == []

    tasks, has_waves = audit_spec.parse_tasks(
        CLEAN / "specs" / "001-invoice-export" / "tasks.md")
    assert has_waves
    assert len(tasks) == 17
    assert all(t.verify for t in tasks)


def test_clean_fixture_plan_violation_is_properly_justified():
    plan = audit_spec.parse_plan(CLEAN / "specs" / "001-invoice-export" / "plan.md")
    assert plan.has_constitution_check
    assert len(plan.violations) == 1, "the clean plan should exercise the justified-violation path"
    assert len(plan.complexity_rows) == 1


# --------------------------------------------------------------------------- #
# The defective fixture
# --------------------------------------------------------------------------- #

EXPECTED_DEFECTIVE = {
    # structure
    "ST001", "ST002", "ST003", "ST004", "ST005", "ST006",
    # requirements
    "RQ001", "RQ002", "RQ003", "RQ004", "RQ005", "RQ006", "RQ007", "RQ008", "RQ009", "RQ010",
    # acceptance
    "AC001", "AC002", "AC003", "AC004", "AC005",
    # clarification
    "CL001", "CL002", "CL003",
    # traceability
    "TR001", "TR002", "TR003", "TR004", "TR005", "TR006",
    # plan
    "PL001", "PL002", "PL003", "PL004", "PL005",
    # tasks
    "TK001", "TK002", "TK003", "TK004",
    # governance
    "GV002", "GV003",
}


def test_defective_fixture_triggers_every_expected_check():
    found = ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS))
    assert EXPECTED_DEFECTIVE <= found, f"never fired: {sorted(EXPECTED_DEFECTIVE - found)}"


def test_defective_fixture_fires_nothing_unexpected():
    found = ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS))
    assert found - EXPECTED_DEFECTIVE == set()


def test_defective_fixture_covers_at_least_twenty_checks():
    assert len(ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS))) >= 20


def test_defective_fixture_exits_one(capsys):
    code, _, _ = run_cli(capsys, str(DEFECTIVE))
    assert code == 1


def test_tr005_needs_the_tests_flag():
    without = ids_in(findings_for(DEFECTIVE, None))
    with_tests = ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS))
    assert "TR005" not in without
    assert "TR005" in with_tests


def test_rq010_needs_the_ears_flag():
    without = ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS, ears=False))
    assert "RQ010" not in without
    assert "RQ010" in ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS, ears=True))


def test_gv001_fires_when_no_constitution_exists(tmp_path):
    target = tmp_path / "repo"
    shutil.copytree(DEFECTIVE, target)
    shutil.rmtree(target / ".specify")
    found = ids_in(findings_for(target, None))
    assert "GV001" in found
    # GV001 short-circuits the other governance checks, by design.
    assert "GV002" not in found and "GV003" not in found


# --------------------------------------------------------------------------- #
# Every check is accounted for
# --------------------------------------------------------------------------- #


def test_every_check_is_exercised_or_documented_as_exempt(tmp_path):
    exercised = ids_in(findings_for(CLEAN)) | ids_in(findings_for(DEFECTIVE, DEFECTIVE_TESTS))
    no_constitution = tmp_path / "repo"
    shutil.copytree(DEFECTIVE, no_constitution)
    shutil.rmtree(no_constitution / ".specify")
    exercised |= ids_in(findings_for(no_constitution, None))

    unaccounted = set(CHECKS) - exercised - set(NOT_FIXTURE_COVERED)
    assert unaccounted == set(), f"checks with no fixture and no exemption: {sorted(unaccounted)}"


def test_exemptions_are_real_checks_with_reasons():
    for check, reason in NOT_FIXTURE_COVERED.items():
        assert check in CHECKS
        assert len(reason) > 40, f"{check} needs a real reason, not a shrug"


def test_check_catalogue_is_well_formed():
    for check, meta in CHECKS.items():
        assert set(meta) == {"group", "inv", "sev", "title"}, check
        assert meta["group"] in GROUPS, check
        assert meta["sev"] in SEVERITY_ORDER, check
        assert meta["inv"].startswith("S") and meta["inv"][1:].isdigit(), check
        assert 1 <= int(meta["inv"][1:]) <= 14, check
        assert len(meta["title"]) > 15 and not meta["title"].endswith("."), check


# --------------------------------------------------------------------------- #
# CLI surface
# --------------------------------------------------------------------------- #


def test_list_checks_lists_every_id(capsys):
    code, out, _ = run_cli(capsys, "--list-checks")
    assert code == 0
    for check in CHECKS:
        assert check in out, check
    assert f"{len(CHECKS)} checks" in out


def test_version_flag(capsys):
    code, out, _ = run_cli(capsys, "--version")
    assert code == 0
    assert VERSION in out


def test_json_output_matches_the_documented_schema(capsys):
    code, out, _ = run_cli(capsys, str(DEFECTIVE), "--json", "--tests", str(DEFECTIVE_TESTS))
    assert code == 1
    payload = json.loads(out)

    assert set(payload) == {"version", "root", "summary", "findings"}
    assert payload["version"] == VERSION
    assert payload["root"] == str(DEFECTIVE)
    assert set(payload["summary"]) == {"error", "warn", "info", "files"}
    assert all(isinstance(v, int) for v in payload["summary"].values())
    assert payload["summary"]["files"] > 0

    assert payload["findings"]
    for finding in payload["findings"]:
        assert set(finding) == {
            "check", "severity", "group", "invariant", "file", "line", "message", "hint"}
        assert finding["check"] in CHECKS
        assert finding["severity"] in SEVERITY_ORDER
        assert finding["group"] in GROUPS
        assert isinstance(finding["line"], int) and finding["line"] >= 0
        assert finding["message"]
        assert finding["hint"], f"{finding['check']} has no hint"

    counts = {sev: sum(1 for f in payload["findings"] if f["severity"] == sev)
              for sev in ("error", "warn", "info")}
    assert counts == {k: payload["summary"][k] for k in counts}


def test_text_output_uses_path_line_sev_id_message(capsys):
    _, out, _ = run_cli(capsys, str(DEFECTIVE))
    assert "specs/42-Invoice_Export/spec.md:" in out
    assert "ERROR" in out and "WARN" in out
    assert "→ " in out, "every finding should carry a hint line"


def test_only_filter_keeps_one_group(capsys):
    code, out, _ = run_cli(capsys, str(DEFECTIVE), "--json", "--only", "governance")
    payload = json.loads(out)
    assert payload["findings"]
    assert {f["group"] for f in payload["findings"]} == {"governance"}
    assert code == 0, "governance findings are warn/info, so the default threshold passes"


def test_only_accepts_several_groups(capsys):
    _, out, _ = run_cli(capsys, str(DEFECTIVE), "--json", "--only", "requirements,traceability")
    payload = json.loads(out)
    assert {f["group"] for f in payload["findings"]} == {"requirements", "traceability"}


def test_skip_drops_check_ids(capsys):
    _, out, _ = run_cli(capsys, str(DEFECTIVE), "--json", "--skip", "RQ006,CL001")
    payload = json.loads(out)
    assert not {f["check"] for f in payload["findings"]} & {"RQ006", "CL001"}


def test_unknown_selector_is_a_usage_error(capsys):
    code, _, err = run_cli(capsys, str(DEFECTIVE), "--only", "nonsense")
    assert code == 2
    assert "unknown selector" in err


# --------------------------------------------------------------------------- #
# Exit codes
# --------------------------------------------------------------------------- #


def test_exit_zero_when_nothing_reaches_the_threshold(capsys):
    assert run_cli(capsys, str(CLEAN))[0] == 0


def test_exit_one_on_error(capsys):
    assert run_cli(capsys, str(DEFECTIVE))[0] == 1


def test_fail_on_warn_escalates(capsys):
    code, _, _ = run_cli(capsys, str(DEFECTIVE), "--only", "governance", "--fail-on", "warn")
    assert code == 1


def test_fail_on_never_always_passes(capsys):
    code, _, _ = run_cli(capsys, str(DEFECTIVE), "--fail-on", "never")
    assert code == 0


def test_exit_two_when_the_path_does_not_exist(capsys, tmp_path):
    code, _, err = run_cli(capsys, str(tmp_path / "nope"))
    assert code == 2
    assert "does not exist" in err


def test_exit_two_when_the_path_is_a_file(capsys):
    code, _, err = run_cli(capsys, str(CLEAN / "specs" / "001-invoice-export" / "spec.md"))
    assert code == 2
    assert "not a directory" in err


def test_exit_two_when_no_spec_files_are_found(capsys, tmp_path):
    (tmp_path / "readme.md").write_text("nothing to audit here", encoding="utf-8")
    code, _, err = run_cli(capsys, str(tmp_path))
    assert code == 2
    assert "no spec.md" in err


def test_exit_two_when_tests_path_is_not_a_directory(capsys, tmp_path):
    code, _, err = run_cli(capsys, str(CLEAN), "--tests", str(tmp_path / "missing"))
    assert code == 2
    assert "not a directory" in err


def test_exit_two_on_a_bad_flag(capsys):
    assert run_cli(capsys, str(CLEAN), "--nonsense")[0] == 2


def test_no_path_is_a_usage_error(capsys):
    code, _, err = run_cli(capsys)
    assert code == 2
    assert "path is required" in err


# --------------------------------------------------------------------------- #
# Robustness and determinism
# --------------------------------------------------------------------------- #


def test_output_order_is_deterministic():
    first = [(f.file, f.line, f.check) for f in findings_for(DEFECTIVE, DEFECTIVE_TESTS)]
    second = [(f.file, f.line, f.check) for f in findings_for(DEFECTIVE, DEFECTIVE_TESTS)]
    assert first == second
    assert first == sorted(first)


def test_messages_quote_the_offending_fragment_and_stay_short():
    for finding in findings_for(DEFECTIVE, DEFECTIVE_TESTS):
        assert "\n" not in finding.message
        assert "\n" not in finding.hint
        assert len(finding.message) < 240, finding.message


def test_io001_guard_catches_a_parser_crash(monkeypatch, tmp_path):
    """A malformed artefact must produce an info finding, never a traceback."""
    target = tmp_path / "repo"
    shutil.copytree(CLEAN, target)

    def explode(_path):
        raise ValueError("synthetic parser failure")

    monkeypatch.setattr(audit_spec, "parse_spec", explode)
    findings, _files, folders = audit(target, None, False)
    assert folders == 1
    assert "IO001" in {f.check for f in findings}


def test_malformed_markdown_does_not_crash(tmp_path):
    folder = tmp_path / "specs" / "099-broken"
    folder.mkdir(parents=True)
    (folder / "spec.md").write_text(
        "# Broken\n\n| ID | Requirement\n|---|\n| FR-001 |\n\n```\nunclosed fence\n",
        encoding="utf-8")
    (folder / "plan.md").write_text("| a |\n|---|\n", encoding="utf-8")
    (folder / "tasks.md").write_text("|\n|---|\n| T-001 |", encoding="utf-8")
    findings, _files, folders_found = audit(tmp_path, None, True)
    assert folders_found == 1
    assert isinstance(findings, list)


def test_empty_artefacts_do_not_crash(tmp_path):
    folder = tmp_path / "specs" / "100-empty"
    folder.mkdir(parents=True)
    for name in ("spec.md", "plan.md", "tasks.md"):
        (folder / name).write_text("", encoding="utf-8")
    findings, _files, folders_found = audit(tmp_path, None, True)
    assert folders_found == 1
    assert "ST001" in {f.check for f in findings}


def test_findings_are_capped_per_check(tmp_path):
    folder = tmp_path / "specs" / "101-noisy"
    folder.mkdir(parents=True)
    rows = "\n".join(
        f"| FR-{i:03d} | The system shall do thing number {i} appropriately. | P1 | US-1 | |"
        for i in range(1, 40))
    (folder / "spec.md").write_text(
        "# Noisy\n\n## 1. Problem\n\nx\n\n## 2. Scope\n\nx\n\n## 3. User stories\n\nx\n\n"
        "## 4. Functional requirements\n\n| ID | Requirement | Priority | Source | ACs |\n"
        "|---|---|---|---|---|\n" + rows + "\n\n## 5. Success criteria\n\nx\n\n"
        "## 6. Review checklist\n\nx\n",
        encoding="utf-8")
    findings, _files, _folders = audit(tmp_path, None, False)
    vague = [f for f in findings if f.check == "RQ005"]
    assert len(vague) == audit_spec.MAX_FINDINGS_PER_CHECK + 1
    assert "suppressed" in vague[-1].message


# --------------------------------------------------------------------------- #
# Heuristics — the parts most likely to produce false positives
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("text,flagged", [
    ("When a period closes, the system shall produce a file and notify the requester.", True),
    ("If the request fails, then the system shall record the reason or discard it.", True),
    ("The system shall archive each export and shall delete each expired export.", True),
    ("The system shall produce a file holding every invoice and every credit note.", False),
    ("The system shall restrict each file to its requester and to the finance role.", False),
    ("The system shall state the currency of every exported amount.", False),
])
def test_singularity_heuristic(text, flagged):
    assert bool(audit_spec._non_singular_reason(text)) is flagged


@pytest.mark.parametrize("text,shape", [
    ("The system shall state the currency of every amount.", "ubiquitous"),
    ("While a request is prepared, the system shall tell the requester.", "state-driven"),
    ("When an analyst asks, the system shall produce a file.", "event-driven"),
    ("If a period is open, then the system shall refuse the request.", "unwanted"),
    ("Where two currencies are present, the system shall state each one.", "optional-feature"),
    ("Invoices shall be exported by the system.", None),
])
def test_ears_shapes(text, shape):
    assert audit_spec.ears_shape(text) == shape


def test_vague_terms_do_not_fire_on_measured_prose():
    assert audit_spec._vague_hits(
        "When an export is requested, the system shall make the file available "
        "within 30 s for a period of at most 10 000 invoices.") == []


def test_bullet_style_artefacts_are_parsed(tmp_path):
    """Requirements and tasks may be bullets rather than table rows."""
    folder = tmp_path / "specs" / "007-bullets"
    folder.mkdir(parents=True)
    (folder / "spec.md").write_text(
        "# Bullets\n\n| Owner | Ana |\n|---|---|\n| Status | draft |\n| Created | 2026-01-01 |\n\n"
        "## 1. Problem\n\nSomething is missing.\n\n## 2. Scope\n\nIn scope: one thing.\n\n"
        "## 3. User stories and acceptance scenarios\n\n"
        "- AC-1.1 Given a closed period, when an analyst asks, then a file is produced.\n\n"
        "## 4. Functional requirements\n\n"
        "- FR-001 When an analyst asks, the system shall produce a file. AC-1.1\n"
        "- The system shall do a second thing that carries no identifier at all.\n\n"
        "## 5. Success criteria\n\n"
        "- SC-001 Requests to finance fall from 34 per month to 5 per month, "
        "measured by support ticket tags against today's baseline.\n\n"
        "## 6. Review checklist\n\n- [ ] reviewed\n",
        encoding="utf-8")
    (folder / "plan.md").write_text(
        "# Plan\n\n## Constitution Check\n\n| Article | Verdict | Evidence |\n|---|---|---|\n"
        "| 1 | pass | module only |\n", encoding="utf-8")
    (folder / "tasks.md").write_text(
        "# Tasks\n\n## Wave 1\n\n- T-001 [P] Build the thing, satisfies FR-001. "
        "Files `src/thing.py`. Verify: pytest tests/unit\n", encoding="utf-8")

    doc = audit_spec.parse_spec(folder / "spec.md")
    assert {r.id for r in doc.requirements} == {"FR-001", ""}
    assert [c.id for c in doc.criteria] == ["AC-1.1"]
    assert [s.id for s in doc.success] == ["SC-001"]

    tasks, has_waves = audit_spec.parse_tasks(folder / "tasks.md")
    assert has_waves
    assert len(tasks) == 1 and tasks[0].id == "T-001"
    assert tasks[0].parallel and tasks[0].satisfies == ["FR-001"] and tasks[0].verify

    found = ids_in(findings_for(tmp_path, None))
    assert "RQ001" in found          # the identifier-less bullet
    assert "TR002" not in found      # the bullet task does cite a requirement
    assert "AC003" not in found      # the bullet success criterion carries numbers


@pytest.mark.parametrize("relative", [True, False])
def test_a_spec_folder_can_be_audited_directly(capsys, relative, monkeypatch):
    target = CLEAN / "specs" / "001-invoice-export"
    if relative:
        monkeypatch.chdir(ROOT)
        target = target.relative_to(ROOT)
    code, _, _ = run_cli(capsys, str(target))
    assert code == 0
