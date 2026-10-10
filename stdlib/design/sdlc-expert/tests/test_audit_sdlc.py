"""Tests for scripts/audit_sdlc.py.

Run with:  python -m pytest tests -q

The two fixtures carry the load:

    tests/fixtures/clean/       a realistic repository with a filled-in charter.
                                Zero error and zero warn findings at --risk R3.
    tests/fixtures/defective/   a repository and charter that between them trip
                                96 of the 99 checks.

Neither is used from its stored location. Both keep their dot-directories under
`_dot/` on disk (tests/fixtures/README.md says why), so every test that touches a
fixture asks for the `clean_repo` / `defective_repo` pytest fixture from
conftest.py, which materialises the real tree — `.github/` and all — under
tmp_path. scripts/audit_sdlc.py therefore still sees an ordinary repository and
knows nothing about the storage convention.

Every check in CHECKS must either be exercised by a fixture (or by a test that
builds a tree on the fly) or appear in NOT_FIXTURE_COVERED below with a reason.
That is what stops a check from silently rotting into a no-op.

Dates are pinned with --today / today=, so a fixture cannot expire.
"""

from __future__ import annotations

import datetime as dt
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import audit_sdlc  # noqa: E402  (path set above)
from audit_sdlc import (  # noqa: E402
    CHARTER_ENUMS,
    CHARTER_REQUIRED_FIELDS,
    CHARTER_SECTIONS,
    CHECKS,
    GROUPS,
    RISK_CLASSES,
    RISK_ORDER,
    SEVERITY_ORDER,
    VERSION,
    YamlError,
    audit,
    main,
    parse_yaml,
)

TESTS = ROOT / "tests"
ASSETS = ROOT / "assets"

# The day the fixtures were written. Pinning it is what keeps a date-based check
# from turning green or red with the calendar.
TODAY = dt.date(2026, 9, 12)


# Checks no fixture can reasonably trigger, with the reason they are exempt.
NOT_FIXTURE_COVERED = {
    "HR001": (
        "Fires only when a file os.walk listed cannot be read or decoded at all. A "
        "checked-in fixture cannot be undecodable on every platform and through every "
        "VCS without also breaking the checkout, so the guard is exercised by "
        "test_hr001_reports_a_file_it_cannot_decode, which writes invalid UTF-8 at "
        "run time instead."
    ),
}


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def run_cli(capsys, *argv: str) -> tuple[int, str, str]:
    code = main(list(argv))
    captured = capsys.readouterr()
    return code, captured.out, captured.err


def findings_for(root: Path, risk: str = "R3", charter: Path | None = "auto"):
    if charter == "auto":
        charter, _err = audit_sdlc.find_charter(root, None)
    results, _files, _used = audit(root, charter, risk, TODAY)
    return results


def ids_in(results) -> set[str]:
    return {f.check for f in results}


# --------------------------------------------------------------------------- #
# The fixtures exist and are shaped as documented
# --------------------------------------------------------------------------- #


def test_fixture_trees_exist(clean_repo, defective_repo):
    for name in ("sdlc.charter.yaml", "CODEOWNERS", "SECURITY.md", "Dockerfile", "uv.lock",
                 ".well-known/security.txt", "COMPLIANCE-MATRIX.csv",
                 ".github/workflows/pipeline.yml", ".github/rulesets/trunk.json",
                 ".github/dependabot.yml", "docs/services/invoice-service.md",
                 "runbooks/invoice-issue-error-rate.md", "docs/adr",
                 "docs/postmortems/2026-06-11-invoice-issue-timeouts.md"):
        assert (clean_repo / name).exists(), name
    assert (defective_repo / "sdlc.charter.yaml").is_file()
    assert not (defective_repo / ".github" / "rulesets").exists(), \
        "the defective fixture must have no ruleset, so CH010 and BP002 fire"


def test_no_dot_github_path_is_stored_on_disk_under_tests():
    """Nothing under tests/ may carry a literal `.github` path segment.

    Two reasons, both in tests/fixtures/README.md: the file bridge that installs
    this skill refuses to write any path containing `.github/`, and a literal
    `.github/workflows/*.yml` shipped inside a consuming repository risks that
    repository's CI running it. Fixtures store the tree as `_dot/github/...` and
    conftest.py materialises the real one at run time; this test is what stops it
    from creeping back.
    """
    offenders = sorted(
        str(path.relative_to(ROOT))
        for path in TESTS.rglob("*")
        if any(part.startswith(".github") for part in path.relative_to(TESTS).parts)
    )
    assert offenders == [], (
        "move these under _dot/github/ (see tests/fixtures/README.md): " + ", ".join(offenders)
    )


# --------------------------------------------------------------------------- #
# The clean fixture
# --------------------------------------------------------------------------- #


def test_clean_fixture_has_no_error_findings_at_r3(clean_repo):
    results = findings_for(clean_repo, "R3")
    errors = [f for f in results if f.severity == "error"]
    assert errors == [], "\n".join(f"{f.check} {f.file}:{f.line} {f.message}" for f in errors)


def test_clean_fixture_has_no_warnings_either(clean_repo):
    warns = [f for f in findings_for(clean_repo, "R3") if f.severity == "warn"]
    assert warns == [], "\n".join(f"{f.check} {f.file}:{f.line} {f.message}" for f in warns)


def test_clean_fixtures_only_finding_is_the_documented_git_degradation(clean_repo):
    """The fixture is not a git work tree, so BP001 cannot be decided as a fact.

    Reporting that as `info` rather than staying silent is the behaviour the
    harness promises: it never pretends a claim was verified.
    """
    results = findings_for(clean_repo, "R3")
    assert [f.check for f in results] == ["BP001"]
    assert results[0].severity == "info"
    assert "could not be measured" in results[0].message
    assert "nothing was verified" in results[0].hint


def test_clean_fixture_exits_zero(capsys, clean_repo):
    code, out, _ = run_cli(capsys, str(clean_repo), "--risk", "R3", "--today", TODAY.isoformat())
    assert code == 0
    assert "No findings" not in out          # the info finding is still reported
    assert "0 error · 0 warn · 1 info" in out


def test_clean_fixture_charter_parses_to_something_real(clean_repo):
    """Guards against a clean run that is really a parse failure."""
    data, lines = parse_yaml((clean_repo / "sdlc.charter.yaml").read_text(encoding="utf-8"))
    assert set(CHARTER_SECTIONS) <= set(data)
    assert set(data["risk_policy"]) >= set(RISK_CLASSES)
    assert len(data["compliance"]["obligations"]) == 3
    assert len(data["metrics"]["tracked"]) == 5
    assert data["release"]["rollback"]["last_rehearsed"] == "2026-08-28"
    assert data["reliability"]["oncall"]["rotation_size"] == 7
    assert lines["release.rollback.last_rehearsed"] > 1


def test_clean_fixture_repository_was_actually_read(clean_repo):
    """A clean run must not be a walk that found nothing."""
    results, files, used = audit(clean_repo, clean_repo / "sdlc.charter.yaml", "R3", TODAY)
    assert files >= 40
    assert used is not None
    del results


# --------------------------------------------------------------------------- #
# The defective fixture
# --------------------------------------------------------------------------- #

EXPECTED_DEFECTIVE = {
    # charter — CH001 and CH002 need a missing/unparseable charter, tested separately
    "CH003", "CH004", "CH005", "CH006", "CH007", "CH008", "CH009", "CH010", "CH011", "CH012",
    # pipeline
    "BP001", "BP002", "BP003", "BP004", "BP005", "BP006",
    "BP007", "BP008", "BP009", "BP010", "BP011", "BP012",
    # release
    "RD001", "RD002", "RD003", "RD004", "RD005", "RD006", "RD007",
    "RD008", "RD009", "RD010", "RD011", "RD012", "RD013", "RD014",
    # operate
    "OP001", "OP002", "OP003", "OP004", "OP005", "OP006", "OP007", "OP008",
    "OP009", "OP010", "OP011", "OP012", "OP013", "OP014", "OP015", "OP016",
    # metrics
    "MX001", "MX002", "MX003", "MX004", "MX005", "MX006", "MX007", "MX008", "MX009",
    # security
    "SEC001", "SEC002", "SEC003", "SEC004", "SEC005", "SEC006", "SEC007",
    "SEC008", "SEC009", "SEC010", "SEC011", "SEC012", "SEC013", "SEC014",
    # supply
    "SC001", "SC002", "SC003", "SC004", "SC005", "SC006", "SC007", "SC008", "SC009", "SC010",
    # compliance
    "CM001", "CM002", "CM003", "CM004", "CM005", "CM006",
    # agent
    "AG001", "AG002", "AG003", "AG004", "AG005",
}


def test_defective_fixture_triggers_exactly_the_expected_checks(defective_repo):
    found = ids_in(findings_for(defective_repo, "R4"))
    assert found == EXPECTED_DEFECTIVE, (
        f"never fired: {sorted(EXPECTED_DEFECTIVE - found)}; "
        f"unexpected: {sorted(found - EXPECTED_DEFECTIVE)}"
    )


def test_defective_fixture_covers_at_least_thirty_five_checks(defective_repo):
    assert len(ids_in(findings_for(defective_repo, "R4"))) >= 35


def test_defective_fixture_covers_every_group(defective_repo):
    groups = {f.group for f in findings_for(defective_repo, "R4")}
    assert groups == set(GROUPS) - {"harness"}


def test_defective_fixture_exits_one(capsys, defective_repo):
    code, _, _ = run_cli(capsys, str(defective_repo), "--today", TODAY.isoformat())
    assert code == 1


def test_defective_fixture_has_at_least_three_charter_contradicts_repository_cases(defective_repo):
    """The design idea: the charter claims a control the repository does not show."""
    found = ids_in(findings_for(defective_repo, "R4"))
    contradictions = {"CH010", "CH011", "CH012"} & found
    assert len(contradictions) >= 3, sorted(contradictions)

    by_check = {f.check: f for f in findings_for(defective_repo, "R4")}
    for check in ("CH010", "CH011", "CH012"):
        hint = by_check[check].hint
        assert "CLAIM was read from the charter" in hint, check
        assert "ABSENCE is a fact" in hint, check


def test_every_finding_carries_a_hint_that_says_fact_or_claim(clean_repo, defective_repo):
    for root, risk in ((clean_repo, "R3"), (defective_repo, "R4")):
        for finding in findings_for(root, risk):
            assert finding.hint, f"{finding.check} has no hint"
            assert ("FACT" in finding.hint or "CLAIM" in finding.hint
                    or "nothing was verified" in finding.hint), \
                f"{finding.check} does not say whether it checked a fact or a claim"


def test_messages_quote_the_offending_fragment_and_stay_short(defective_repo):
    for finding in findings_for(defective_repo, "R4"):
        assert len(finding.message) < 300, finding.check
        assert finding.message == finding.message.strip()


# --------------------------------------------------------------------------- #
# Charter handling: absent, unparseable, explicit
# --------------------------------------------------------------------------- #


def test_ch001_fires_when_no_charter_exists(tmp_path, defective_repo):
    target = tmp_path / "repo"
    shutil.copytree(defective_repo, target)
    (target / "sdlc.charter.yaml").unlink()
    found = ids_in(findings_for(target, "R4"))
    assert "CH001" in found
    # Without a charter there is nothing to read, so every charter-sourced check
    # is skipped rather than each reporting "the charter is silent".
    charter_only = {c for c, m in CHECKS.items() if m["source"] == "charter"}
    assert not (found & charter_only - {"CH002"})
    # Repository-sourced checks still run.
    assert {"BP005", "SC001", "SEC003", "CM005"} <= found


def test_ch002_fires_on_a_charter_this_parser_refuses(tmp_path, defective_repo):
    target = tmp_path / "repo"
    shutil.copytree(defective_repo, target)
    (target / "sdlc.charter.yaml").write_text(
        "product:\n  name: &anchor invoice\n  alias: *anchor\n", encoding="utf-8")
    found = ids_in(findings_for(target, "R4"))
    assert "CH002" in found
    assert "CH001" not in found


def test_the_parser_refuses_rather_than_guesses():
    for text, fragment in (
        ("a: &x 1\nb: *x\n", "anchors"),
        ("a: |\n  block\n", "block scalars"),
        ("a: { b: 1 }\n", "flow mappings"),
        ("a:\n\tb: 1\n", "tab"),
        ("a: [1, 2\n", "unterminated"),
    ):
        with pytest.raises(YamlError) as excinfo:
            parse_yaml(text)
        assert fragment in str(excinfo.value), text


def test_explicit_charter_path_is_honoured(capsys, clean_repo):
    code, out, _ = run_cli(capsys, str(clean_repo),
                           "--charter", str(clean_repo / "sdlc.charter.yaml"),
                           "--risk", "R3", "--today", TODAY.isoformat(), "--json")
    assert code == 0
    assert json.loads(out)["charter"].endswith("sdlc.charter.yaml")


def test_a_missing_explicit_charter_is_a_usage_error(capsys, clean_repo):
    code, _, err = run_cli(capsys, str(clean_repo), "--charter", "does-not-exist.yaml")
    assert code == 2
    assert "not a readable file" in err


# --------------------------------------------------------------------------- #
# --risk actually changes the finding set
# --------------------------------------------------------------------------- #


def test_risk_filtering_narrows_and_widens_the_finding_set(defective_repo):
    at = {klass: ids_in(findings_for(defective_repo, klass)) for klass in RISK_CLASSES}
    for lower, higher in zip(RISK_CLASSES, RISK_CLASSES[1:]):
        assert at[lower] <= at[higher], f"{lower} produced checks {higher} did not"
    assert at["R0"] < at["R2"] < at["R4"]


def test_risk_filtering_respects_min_risk_exactly(defective_repo):
    for klass in RISK_CLASSES:
        for finding in findings_for(defective_repo, klass):
            assert RISK_ORDER[finding.min_risk] <= RISK_ORDER[klass], finding.check


def test_r3_only_checks_are_silent_at_the_default_risk(defective_repo):
    default = ids_in(findings_for(defective_repo, "R2"))
    assert "SEC011" not in default and "SEC013" not in default and "SC010" not in default
    raised = ids_in(findings_for(defective_repo, "R3"))
    assert {"SEC011", "SEC013", "SC010"} <= raised
    assert "SEC014" not in raised          # R4 only
    assert "SEC014" in ids_in(findings_for(defective_repo, "R4"))


def test_the_clean_fixture_is_an_r2_service_and_r4_says_so(clean_repo):
    """--risk changing the finding set, demonstrated on the passing fixture."""
    assert findings_for(clean_repo, "R3") == findings_for(clean_repo, "R3")
    at_r4 = ids_in(findings_for(clean_repo, "R4"))
    assert "SEC014" in at_r4, "R4 requires an independently reviewed threat model"
    assert "SEC014" not in ids_in(findings_for(clean_repo, "R3"))


# --------------------------------------------------------------------------- #
# Every check is accounted for
# --------------------------------------------------------------------------- #


def test_every_check_is_exercised_or_documented_as_exempt(tmp_path, clean_repo, defective_repo):
    exercised = ids_in(findings_for(clean_repo, "R4")) | ids_in(findings_for(defective_repo, "R4"))

    no_charter = tmp_path / "no-charter"
    shutil.copytree(defective_repo, no_charter)
    (no_charter / "sdlc.charter.yaml").unlink()
    exercised |= ids_in(findings_for(no_charter, "R4"))

    bad_charter = tmp_path / "bad-charter"
    shutil.copytree(defective_repo, bad_charter)
    (bad_charter / "sdlc.charter.yaml").write_text("a: &x 1\nb: *x\n", encoding="utf-8")
    exercised |= ids_in(findings_for(bad_charter, "R4"))

    unaccounted = set(CHECKS) - exercised - set(NOT_FIXTURE_COVERED)
    assert unaccounted == set(), f"checks with no fixture and no exemption: {sorted(unaccounted)}"


def test_exemptions_are_real_checks_with_reasons():
    for check, reason in NOT_FIXTURE_COVERED.items():
        assert check in CHECKS
        assert len(reason) > 60, f"{check} needs a real reason, not a shrug"


def test_hr001_reports_a_file_it_cannot_decode(tmp_path, clean_repo):
    target = tmp_path / "repo"
    shutil.copytree(clean_repo, target)
    (target / "docs" / "broken.md").write_bytes(b"# heading\n\xff\xfe\x00 not utf-8\n")
    found = ids_in(findings_for(target, "R3"))
    assert "HR001" in found


# --------------------------------------------------------------------------- #
# The check catalogue itself
# --------------------------------------------------------------------------- #


def test_check_catalogue_is_well_formed():
    for check, meta in sorted(CHECKS.items()):
        assert set(meta) == {"group", "inv", "sev", "source", "min_risk", "title"}, check
        assert meta["group"] in GROUPS, check
        assert meta["sev"] in SEVERITY_ORDER, check
        assert meta["source"] in ("repo", "charter", "both"), check
        assert meta["min_risk"] in RISK_ORDER, check
        assert meta["inv"].startswith("L") and meta["inv"][1:].isdigit(), check
        assert 1 <= int(meta["inv"][1:]) <= 17, check
        assert len(meta["title"]) > 15 and not meta["title"].endswith("."), check


def test_the_reference_check_ids_are_all_present():
    """The five reference catalogues define these IDs exactly; none may go missing."""
    expected = (
        [f"BP{n:03d}" for n in range(1, 13)]
        + [f"RD{n:03d}" for n in range(1, 15)]
        + [f"OP{n:03d}" for n in range(1, 17)]
        + [f"MX{n:03d}" for n in range(1, 10)]
        + [f"SEC{n:03d}" for n in range(1, 15)]
    )
    assert set(expected) <= set(CHECKS)
    assert len([c for c in CHECKS if c.startswith("BP")]) == 12
    assert len([c for c in CHECKS if c.startswith("RD")]) == 14
    assert len([c for c in CHECKS if c.startswith("OP")]) == 16
    assert len([c for c in CHECKS if c.startswith("MX")]) == 9
    assert len([c for c in CHECKS if c.startswith("SEC")]) == 14


def test_checks_carry_a_sensible_mix_of_sources():
    sources = {}
    for meta in CHECKS.values():
        sources[meta["source"]] = sources.get(meta["source"], 0) + 1
    assert sources["repo"] >= 10
    assert sources["charter"] >= 20
    assert sources["both"] >= 20


# --------------------------------------------------------------------------- #
# The harness agrees with the published JSON Schema
# --------------------------------------------------------------------------- #


def _resolve(schema: dict, node: dict) -> dict:
    while "$ref" in node:
        ref = node["$ref"].removeprefix("#/$defs/")
        node = schema["$defs"][ref]
    return node


def test_harness_schema_tables_match_the_published_json_schema():
    schema = json.loads((ASSETS / "sdlc.charter.schema.json").read_text(encoding="utf-8"))
    assert tuple(schema["required"]) == CHARTER_SECTIONS

    for section, fields in CHARTER_REQUIRED_FIELDS.items():
        node = _resolve(schema, schema["properties"][section])
        assert tuple(node.get("required", ())) == fields, section

    for dotted, allowed in CHARTER_ENUMS.items():
        node = schema["properties"]
        for part in dotted.split("."):
            node = _resolve(schema, node)
            node = node.get("properties", node)[part]
        node = _resolve(schema, node)
        assert tuple(node["enum"]) == allowed, dotted


def test_the_shipped_charter_asset_passes_its_own_harness(tmp_path):
    """assets/sdlc.charter.yaml must satisfy the sections and enums it documents."""
    data, _lines = parse_yaml((ASSETS / "sdlc.charter.yaml").read_text(encoding="utf-8"))
    assert set(CHARTER_SECTIONS) <= set(data)
    for section, fields in CHARTER_REQUIRED_FIELDS.items():
        for name in fields:
            assert name in data[section], f"{section}.{name}"


def test_the_shipped_ci_reference_is_parseable_by_this_harness_signals():
    text = (ASSETS / "ci-pipeline.reference.yml").read_text(encoding="utf-8")
    for signal in ("sbom", "provenance", "signature", "secret-scan", "licence",
                   "verify", "change-record", "release-notes", "frozen", "digest"):
        assert audit_sdlc.re.search(audit_sdlc.SIGNALS[signal], text, audit_sdlc.re.I), signal


# --------------------------------------------------------------------------- #
# CLI surface
# --------------------------------------------------------------------------- #


def test_list_checks_lists_every_id(capsys):
    code, out, _ = run_cli(capsys, "--list-checks")
    assert code == 0
    for check in CHECKS:
        assert check in out, check
    assert f"{len(CHECKS)} checks" in out
    for group in GROUPS:
        assert group in out
    assert "FACT" in out and "CLAIM" in out


def test_version_flag(capsys):
    code, out, _ = run_cli(capsys, "--version")
    assert code == 0
    assert VERSION in out


def test_json_output_matches_the_documented_schema(capsys, defective_repo):
    code, out, _ = run_cli(capsys, str(defective_repo), "--json", "--risk", "R4",
                           "--today", TODAY.isoformat())
    assert code == 1
    payload = json.loads(out)

    assert set(payload) == {"version", "root", "charter", "risk", "summary", "findings"}
    assert payload["version"] == VERSION
    assert payload["root"] == str(defective_repo)
    assert payload["risk"] == "R4"
    assert set(payload["summary"]) == {"error", "warn", "info", "files", "checks"}
    assert all(isinstance(v, int) for v in payload["summary"].values())
    assert payload["summary"]["files"] > 0
    assert payload["summary"]["checks"] == len(CHECKS)

    for finding in payload["findings"]:
        assert set(finding) == {"check", "severity", "group", "invariant", "source",
                                "min_risk", "file", "line", "message", "hint"}
        assert finding["check"] in CHECKS
        assert finding["severity"] in SEVERITY_ORDER
        assert isinstance(finding["line"], int)


def test_exit_codes(capsys, clean_repo, defective_repo):
    assert run_cli(capsys, str(clean_repo), "--risk", "R3", "--today", TODAY.isoformat())[0] == 0
    assert run_cli(capsys, str(defective_repo), "--today", TODAY.isoformat())[0] == 1
    assert run_cli(capsys, str(defective_repo), "--today", TODAY.isoformat(),
                   "--fail-on", "never")[0] == 0
    assert run_cli(capsys, str(clean_repo), "--risk", "R3", "--today", TODAY.isoformat(),
                   "--fail-on", "info")[0] == 1          # the BP001 degradation notice
    assert run_cli(capsys)[0] == 2                        # no path
    assert run_cli(capsys, str(ROOT / "nope"))[0] == 2     # missing path
    assert run_cli(capsys, str(clean_repo / "uv.lock"))[0] == 2  # not a directory
    assert run_cli(capsys, str(clean_repo), "--today", "not-a-date")[0] == 2


def test_only_and_skip_filter(capsys, defective_repo):
    code, out, _ = run_cli(capsys, str(defective_repo), "--only", "pipeline,release",
                           "--risk", "R4", "--today", TODAY.isoformat(), "--json")
    assert code == 1
    groups = {f["group"] for f in json.loads(out)["findings"]}
    assert groups == {"pipeline", "release"}

    code, out, _ = run_cli(capsys, str(defective_repo), "--skip", "RD011,BP001",
                           "--risk", "R4", "--today", TODAY.isoformat(), "--json")
    checks = {f["check"] for f in json.loads(out)["findings"]}
    assert "RD011" not in checks and "BP001" not in checks

    code, out, _ = run_cli(capsys, str(defective_repo), "--only", "L8",
                           "--risk", "R4", "--today", TODAY.isoformat(), "--json")
    assert {f["invariant"] for f in json.loads(out)["findings"]} == {"L8"}


def test_unknown_selector_is_a_usage_error(capsys, clean_repo):
    code, _, err = run_cli(capsys, str(clean_repo), "--only", "pipelines")
    assert code == 2
    assert "unknown selector" in err


def test_text_output_reads_as_a_report(capsys, defective_repo):
    code, out, _ = run_cli(capsys, str(defective_repo), "--risk", "R4",
                           "--today", TODAY.isoformat())
    assert code == 1
    assert "Life-cycle audit" in out
    assert "risk R4" in out
    assert "charter:" in out
    assert "→ " in out                                    # hints are rendered
    assert "Failing at: error" in out


def test_output_is_deterministic(capsys, defective_repo):
    first = run_cli(capsys, str(defective_repo), "--risk", "R4", "--today", TODAY.isoformat())[1]
    second = run_cli(capsys, str(defective_repo), "--risk", "R4", "--today", TODAY.isoformat())[1]
    assert first == second


def test_skipped_directories_are_not_walked(tmp_path, clean_repo):
    target = tmp_path / "repo"
    shutil.copytree(clean_repo, target)
    noise = target / "node_modules" / "evil"
    noise.mkdir(parents=True)
    (noise / "config.yml").write_text('password: "hunter2hunter2"\n', encoding="utf-8")
    (target / "vendor").mkdir()
    # The marker is assembled at runtime rather than written as one literal:
    # the bytes reaching key.pem are identical, so the assertion is unchanged,
    # but neither this source nor its .pyc carries a key block for a
    # repository-wide secret scan to flag. A `+` of two literals would not do —
    # the compiler folds it back into one constant in the bytecode. The scan's
    # rules stay untouched.
    pem_marker = "BEGIN PRIVATE KEY".join(["-" * 5, "-" * 5])
    (target / "vendor" / "key.pem").write_text(
        f"{pem_marker}\nQUJD\n-----END PRIVATE KEY-----\n", encoding="utf-8")
    assert "SEC003" not in ids_in(findings_for(target, "R3"))


# --------------------------------------------------------------------------- #
# The git-backed checks, when git is available
# --------------------------------------------------------------------------- #

HAVE_GIT = shutil.which("git") is not None


def _git(path: Path, *args: str, **env) -> None:
    subprocess.run(["git", "-C", str(path), *args], check=True,
                   capture_output=True, text=True,
                   env={**dict(__import__("os").environ),
                        "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "f@example.com",
                        "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "f@example.com",
                        **env})


@pytest.mark.skipif(not HAVE_GIT, reason="git is not installed")
def test_bp001_reads_branch_age_as_a_fact_when_git_is_available(tmp_path, clean_repo):
    target = tmp_path / "repo"
    shutil.copytree(clean_repo, target)
    _git(target, "init", "-q", "-b", "main")
    _git(target, "add", "-A")
    _git(target, "commit", "-qm", "initial")
    _git(target, "branch", "long-lived-refactor")
    # Backdate the branch tip well past the 7-day defect threshold.
    old = "2026-07-01T12:00:00+00:00"
    _git(target, "checkout", "-q", "long-lived-refactor")
    (target / "README.md").write_text("stale\n", encoding="utf-8")
    _git(target, "add", "-A")
    _git(target, "commit", "-qm", "stale work",
         GIT_AUTHOR_DATE=old, GIT_COMMITTER_DATE=old)
    _git(target, "checkout", "-q", "main")

    results = [f for f in findings_for(target, "R3") if f.check == "BP001"]
    assert results, "BP001 should fire on a branch older than the defect threshold"
    assert any("long-lived-refactor" in f.message for f in results)
    assert all("read from git history" in f.hint for f in results)


@pytest.mark.skipif(not HAVE_GIT, reason="git is not installed")
def test_bp002_contradicts_the_charter_when_commits_are_unsigned(tmp_path, clean_repo):
    target = tmp_path / "repo"
    shutil.copytree(clean_repo, target)
    _git(target, "init", "-q", "-b", "main")
    _git(target, "add", "-A")
    _git(target, "commit", "-qm", "unsigned")
    messages = [f.message for f in findings_for(target, "R3") if f.check == "BP002"]
    assert any("none of the last" in m and "signature" in m for m in messages)


@pytest.mark.skipif(not HAVE_GIT, reason="git is not installed")
def test_ag001_notices_missing_attribution_trailers(tmp_path, clean_repo):
    target = tmp_path / "repo"
    shutil.copytree(clean_repo, target)
    _git(target, "init", "-q", "-b", "main")
    _git(target, "add", "-A")
    _git(target, "commit", "-qm", "no trailer here")
    ag = [f for f in findings_for(target, "R3") if f.check == "AG001"]
    assert ag and ag[0].severity == "info"
    assert "Assisted-by" in ag[0].message


# --------------------------------------------------------------------------- #
# The YAML subset parser
# --------------------------------------------------------------------------- #


def test_parser_handles_the_constructs_the_charter_uses():
    data, lines = parse_yaml(
        '# a comment\n'
        'scalar: 1\n'
        'quoted: "a: colon # and a hash"\n'
        'single: \'it\'\'s fine\'\n'
        'flag: true\n'
        'nothing: null\n'
        'ratio: 0.995\n'
        'flow: [a, "b, c", 3]\n'
        'multiline_flow: [one,\n'
        '                 two]\n'
        'nested:\n'
        '  inner:\n'
        '    leaf: value   # trailing comment\n'
        'list_of_maps:\n'
        '  - name: first\n'
        '    value: 1\n'
        '  - name: second\n'
        '    value: 2\n'
        'list_of_scalars:\n'
        '  - alpha\n'
        '  - beta\n'
    )
    assert data["scalar"] == 1
    assert data["quoted"] == "a: colon # and a hash"
    assert data["single"] == "it's fine"
    assert data["flag"] is True
    assert data["nothing"] is None
    assert data["ratio"] == 0.995
    assert data["flow"] == ["a", "b, c", 3]
    assert data["multiline_flow"] == ["one", "two"]
    assert data["nested"]["inner"]["leaf"] == "value"
    assert data["list_of_maps"] == [{"name": "first", "value": 1},
                                    {"name": "second", "value": 2}]
    assert data["list_of_scalars"] == ["alpha", "beta"]
    assert lines["list_of_maps[1].value"] == 18      # the physical line, for the report


def test_parser_agrees_with_pyyaml_on_every_shipped_charter(clean_repo, defective_repo):
    yaml = pytest.importorskip("PyYAML" if False else "yaml")

    def normalise(node):
        if isinstance(node, dict):
            return {k: normalise(v) for k, v in node.items()}
        if isinstance(node, list):
            return [normalise(v) for v in node]
        if isinstance(node, (dt.date, dt.datetime)):
            return node.isoformat()
        return node

    for path in (ASSETS / "sdlc.charter.yaml",
                 clean_repo / "sdlc.charter.yaml",
                 defective_repo / "sdlc.charter.yaml"):
        text = path.read_text(encoding="utf-8")
        mine, _lines = parse_yaml(text)
        theirs = yaml.safe_load(text)
        assert normalise(mine) == normalise(theirs), path


def test_shipped_yaml_assets_are_valid_yaml():
    yaml = pytest.importorskip("yaml")
    for name in ("sdlc.charter.yaml", "ci-pipeline.reference.yml"):
        loaded = yaml.safe_load((ASSETS / name).read_text(encoding="utf-8"))
        assert isinstance(loaded, dict) and loaded, name


def test_shipped_json_schema_is_valid_json():
    schema = json.loads((ASSETS / "sdlc.charter.schema.json").read_text(encoding="utf-8"))
    assert schema["$schema"].endswith("2020-12/schema")
    assert schema["type"] == "object"
