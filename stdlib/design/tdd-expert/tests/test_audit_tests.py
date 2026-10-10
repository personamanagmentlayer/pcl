"""Tests for `scripts/audit_tests.py`.

The harness is production code (T12), so it is tested like production code: the
clean fixture pins the false-positive rate at zero, the defective fixture pins the
exact set of checks that fire, and `NOT_FIXTURE_COVERED` makes any gap explicit
rather than silent.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "audit_tests.py"
CLEAN = ROOT / "tests" / "fixtures" / "clean"
DEFECTIVE = ROOT / "tests" / "fixtures" / "defective"

sys.path.insert(0, str(ROOT / "scripts"))
import audit_tests  # noqa: E402

# Every check that no fixture exercises, with the reason it cannot be fixtured.
# The suite fails if this map and the fixtures together do not cover CHECKS.
NOT_FIXTURE_COVERED: dict = {}

# The checks the defective fixture is built to provoke. Asserted exactly: a new
# check that fires here by accident is a false positive somewhere.
EXPECTED_DEFECTIVE_IDS = {
    "AS001", "AS002", "AS003", "AS004", "AS005", "AS006",
    "DB001", "DB002", "DB003", "DB004",
    "DT001", "DT002", "DT003", "DT004", "DT005", "DT006", "DT007",
    "DS001", "DS002", "DS003", "DS004", "DS005", "DS006",
    "ST001", "ST002", "ST003", "ST004", "ST005",
    "CF001", "CF002", "CF003", "CF004", "CF005",
    "HR001",
}


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True, text=True, cwd=str(ROOT),
    )


def findings_for(*args: str) -> list:
    result = run(*args, "--json")
    assert result.returncode in (0, 1), result.stderr
    return json.loads(result.stdout)["findings"]


@pytest.fixture(scope="module")
def clean_report() -> dict:
    result = run(str(CLEAN), "--json")
    return json.loads(result.stdout)


@pytest.fixture(scope="module")
def defective_report() -> dict:
    result = run(str(DEFECTIVE), "--json")
    return json.loads(result.stdout)


class TestCleanFixture:
    def test_a_well_behaved_suite_produces_no_error(self, clean_report):
        errors = [f for f in clean_report["findings"] if f["severity"] == "error"]

        assert errors == []

    def test_a_well_behaved_suite_produces_no_finding_at_all(self, clean_report):
        assert clean_report["findings"] == []

    def test_the_clean_fixture_is_actually_scanned(self, clean_report):
        assert clean_report["summary"]["files"] == 3
        assert clean_report["summary"]["tests"] >= 20

    def test_a_clean_suite_exits_zero(self):
        assert run(str(CLEAN)).returncode == 0

    def test_a_clean_suite_exits_zero_even_at_the_strictest_threshold(self):
        assert run(str(CLEAN), "--fail-on", "info").returncode == 0


class TestDefectiveFixture:
    def test_the_defective_suite_triggers_exactly_the_expected_checks(self, defective_report):
        found = {f["check"] for f in defective_report["findings"]}

        assert found == EXPECTED_DEFECTIVE_IDS

    def test_the_defective_suite_triggers_at_least_twenty_five_checks(self, defective_report):
        found = {f["check"] for f in defective_report["findings"]}

        assert len(found) >= 25

    def test_every_group_is_represented(self, defective_report):
        groups = {f["group"] for f in defective_report["findings"]}

        assert groups == set(audit_tests.GROUPS)

    def test_every_language_is_represented(self, defective_report):
        suffixes = {Path(f["file"]).suffix for f in defective_report["findings"]}

        assert {".py", ".ts", ".java", ".go"} <= suffixes

    def test_a_defective_suite_exits_one(self):
        assert run(str(DEFECTIVE)).returncode == 1

    def test_a_defective_suite_exits_zero_when_nothing_gates(self):
        assert run(str(DEFECTIVE), "--fail-on", "never").returncode == 0

    def test_an_unparseable_file_is_reported_rather_than_crashing(self, defective_report):
        parse_failures = [f for f in defective_report["findings"] if f["check"] == "HR001"]

        assert [Path(f["file"]).name for f in parse_failures] == ["test_broken_syntax.py"]

    def test_every_finding_carries_a_hint(self, defective_report):
        without = [f["check"] for f in defective_report["findings"] if not f["hint"]]

        assert without == []

    def test_every_finding_quotes_a_line(self, defective_report):
        assert all(f["line"] >= 1 for f in defective_report["findings"])


class TestCheckCatalogue:
    def test_list_checks_prints_every_id(self):
        result = run("--list-checks")

        assert result.returncode == 0
        missing = [cid for cid in audit_tests.CHECKS if cid not in result.stdout]
        assert missing == []

    def test_every_check_declares_the_four_required_fields(self):
        incomplete = {
            cid: sorted(spec)
            for cid, spec in audit_tests.CHECKS.items()
            if sorted(spec) != ["group", "inv", "sev", "title"]
        }

        assert incomplete == {}

    def test_every_check_uses_a_known_group_and_severity(self):
        strange = {
            cid: spec for cid, spec in audit_tests.CHECKS.items()
            if spec["group"] not in audit_tests.GROUPS
            or spec["sev"] not in audit_tests.SEVERITY_ORDER
        }

        assert strange == {}

    def test_every_check_cites_an_invariant_between_t1_and_t14(self):
        bad = {
            cid: spec["inv"] for cid, spec in audit_tests.CHECKS.items()
            if not (spec["inv"].startswith("T") and spec["inv"][1:].isdigit()
                    and 1 <= int(spec["inv"][1:]) <= 14)
        }

        assert bad == {}

    def test_every_check_is_fixtured_or_documented_as_uncovered(self, defective_report):
        exercised = {f["check"] for f in defective_report["findings"]}
        exercised |= {f["check"] for f in findings_for(str(CLEAN))}

        uncovered = set(audit_tests.CHECKS) - exercised - set(NOT_FIXTURE_COVERED)

        assert uncovered == set(), (
            "add a fixture for these checks, or an entry in NOT_FIXTURE_COVERED "
            "saying why they cannot be fixtured"
        )

    def test_the_uncovered_list_names_only_real_checks(self):
        assert set(NOT_FIXTURE_COVERED) <= set(audit_tests.CHECKS)

    def test_every_uncovered_check_states_a_reason(self):
        empty = [cid for cid, reason in NOT_FIXTURE_COVERED.items() if not str(reason).strip()]

        assert empty == []


class TestJsonOutput:
    def test_the_payload_carries_the_documented_top_level_keys(self, defective_report):
        assert sorted(defective_report) == ["findings", "root", "summary", "version"]

    def test_the_summary_carries_the_documented_counters(self, defective_report):
        assert sorted(defective_report["summary"]) == [
            "error", "files", "info", "tests", "warn",
        ]

    def test_every_finding_carries_the_documented_fields(self, defective_report):
        shapes = {tuple(sorted(f)) for f in defective_report["findings"]}

        assert shapes == {
            ("check", "file", "group", "hint", "invariant", "line", "message", "severity"),
        }

    @pytest.mark.parametrize("severity", ["error", "warn", "info"])
    def test_the_summary_count_matches_the_findings(self, defective_report, severity):
        findings = defective_report["findings"]

        assert defective_report["summary"][severity] == sum(
            1 for f in findings if f["severity"] == severity
        )

    def test_the_reported_version_matches_the_module(self, defective_report):
        assert defective_report["version"] == audit_tests.VERSION


class TestFilters:
    def test_only_keeps_the_named_groups(self):
        findings = findings_for(str(DEFECTIVE), "--only", "assertions,determinism")

        assert {f["group"] for f in findings} == {"assertions", "determinism"}

    def test_skip_drops_the_named_ids(self):
        findings = findings_for(str(DEFECTIVE), "--skip", "ST004,DS004,AS001")

        assert {"ST004", "DS004", "AS001"}.isdisjoint({f["check"] for f in findings})

    def test_lang_restricts_the_files_scanned(self):
        findings = findings_for(str(DEFECTIVE), "--lang", "go")
        scanned = {Path(f["file"]).suffix for f in findings}

        assert ".py" not in scanned
        assert ".go" in scanned

    def test_max_mocks_moves_the_doubles_threshold(self):
        relaxed = findings_for(str(DEFECTIVE), "--max-mocks", "9")

        assert "DB001" not in {f["check"] for f in relaxed}

    def test_max_test_lines_moves_the_length_threshold(self):
        strict = findings_for(str(CLEAN), "--max-test-lines", "2")

        assert "ST002" in {f["check"] for f in strict}

    def test_the_coverage_floor_is_configurable(self):
        strict = findings_for(str(CLEAN), "--coverage-floor", "99")
        reported = [f for f in strict if f["check"] == "CF002"]

        assert len(reported) == 1
        assert "85" in reported[0]["message"]

    def test_output_ordering_is_deterministic(self):
        repeats = [run(str(DEFECTIVE)).stdout for _ in range(3)]

        assert len(set(repeats)) == 1


class TestExitCodes:
    def test_a_missing_path_is_a_usage_error(self):
        result = run(str(ROOT / "no-such-directory"))

        assert result.returncode == 2

    def test_a_tree_with_no_tests_is_a_usage_error(self, tmp_path):
        (tmp_path / "main.py").write_text("def main():\n    return 0\n", encoding="utf-8")

        result = run(str(tmp_path))

        assert result.returncode == 2
        assert "no test files found" in result.stderr

    def test_no_path_at_all_is_a_usage_error(self):
        assert run().returncode == 2

    def test_an_unknown_group_is_a_usage_error(self):
        result = run(str(CLEAN), "--only", "nonsense")

        assert result.returncode == 2
        assert "unknown group" in result.stderr

    def test_an_unknown_language_is_a_usage_error(self):
        result = run(str(CLEAN), "--lang", "cobol")

        assert result.returncode == 2

    def test_list_checks_needs_no_path(self):
        assert run("--list-checks").returncode == 0

    def test_version_is_printed_on_its_own(self):
        result = run("--version")

        assert result.returncode == 0
        assert result.stdout.strip() == audit_tests.VERSION


class TestTextOutput:
    def test_a_finding_line_is_path_colon_line_severity_id_message(self):
        stdout = run(str(DEFECTIVE), "--only", "assertions").stdout
        shape = re.compile(r"^(?P<path>\S+):(?P<line>\d+)\s+"
                           r"(?P<sev>ERROR|WARN|INFO)\s+(?P<id>[A-Z]{2}\d{3})\s+(?P<msg>\S.*)$")
        lines = [line for line in stdout.splitlines() if line.startswith("tests/")]

        assert lines, stdout
        parsed = [shape.match(line) for line in lines]
        assert all(parsed), [line for line, m in zip(lines, parsed) if not m]
        assert {m.group("id") for m in parsed} <= set(audit_tests.CHECKS)

    def test_a_clean_run_says_so_without_pretending_to_be_complete(self):
        stdout = run(str(CLEAN)).stdout

        assert "No findings" in stdout
        assert "floor, not a ceiling" in stdout

    def test_the_summary_reports_files_and_tests(self):
        stdout = run(str(CLEAN)).stdout

        assert "3 test file(s)" in stdout
        assert "failing threshold: error" in stdout


class TestSingleFile:
    def test_one_file_can_be_audited_on_its_own(self):
        target = DEFECTIVE / "tests" / "test_cart.py"

        findings = findings_for(str(target))

        assert {"AS001", "AS002", "AS003"} <= {f["check"] for f in findings}
