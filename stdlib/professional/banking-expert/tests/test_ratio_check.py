"""Self-tests for scripts/ratio_check.py -- standard library only.

    python3 -m unittest discover -s tests -v        (from the skill directory)
    python3 -m pytest tests                         (works too)

Run them after any change to the harness. A prudential harness that returns a
plausible wrong number is worse than no harness, so five guarantees are enforced:

1. no dead check -- every check in the registry is exercised by the fixture corpus;
2. the clean corpus stays clean -- no breach, no encroachment, no refusal, exit 0;
3. the breach corpus fires the breaches it was built to fire, at the right severity;
4. the harness fails closed -- an inconsistent input refuses the affected checks with
   a reason and exits 2, and a parameter with no established value is reported as
   unresolved rather than silently defaulted;
5. the CLI contract holds -- exit codes, the non-skippable consistency gate, unknown
   ids, severity thresholds, the JSON shape, and reruns that differ only by the
   run timestamp.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import unittest
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
SCRIPT = SKILL / "scripts" / "ratio_check.py"
FIXTURES = HERE / "fixtures"

CLEAN = FIXTURES / "positions_clean.json"
BREACH = FIXTURES / "positions_breach.json"
INCONSISTENT = FIXTURES / "positions_inconsistent.json"
US_GSIB = FIXTURES / "positions_us_gsib.json"

SEVERITIES = {"info", "warn", "encroachment", "breach"}

spec = importlib.util.spec_from_file_location("ratio_check", SCRIPT)
assert spec and spec.loader
ratio = importlib.util.module_from_spec(spec)
sys.modules["ratio_check"] = ratio
spec.loader.exec_module(ratio)

ALL_IDS = {c.id for c in ratio.CHECKS}


def run_cli(*args: str) -> tuple[int, dict | str]:
    proc = subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if "--json" in args and proc.stdout.strip().startswith("{"):
        return proc.returncode, json.loads(proc.stdout)
    return proc.returncode, proc.stdout + proc.stderr


def report_for(fixture: Path, *args: str) -> tuple[int, dict]:
    code, report = run_cli(str(fixture), "--json", *args)
    assert isinstance(report, dict), report
    return code, report


def statuses(report: dict) -> dict[str, str]:
    return {c["id"]: c["status"] for c in report["checks"]}


def strip_timestamps(node: object) -> object:
    """Drop every run timestamp; the manifest is echoed inside R10's values too."""
    if isinstance(node, dict):
        return {
            k: strip_timestamps(v)
            for k, v in node.items()
            if k != "generated_at_utc"
        }
    if isinstance(node, list):
        return [strip_timestamps(v) for v in node]
    return node


def severities(report: dict, check: str | None = None) -> set[str]:
    return {
        f["severity"]
        for f in report["findings"]
        if check is None or f["check"] == check
    }


class Registry(unittest.TestCase):
    def test_no_dead_check(self) -> None:
        """Every registered check must be exercised by at least one fixture."""
        exercised: set[str] = set()
        for fixture in (CLEAN, BREACH, INCONSISTENT, US_GSIB):
            _, report = report_for(fixture)
            exercised |= {
                cid
                for cid, status in statuses(report).items()
                if status in {"ok", "finding", "refused"}
            }
        missing = ALL_IDS - exercised
        self.assertFalse(missing, f"checks no fixture ever runs: {sorted(missing)}")

    def test_every_check_is_reported_on_every_run(self) -> None:
        _, report = report_for(CLEAN)
        self.assertEqual(set(statuses(report)), ALL_IDS)

    def test_list_checks_documents_every_id(self) -> None:
        code, out = run_cli("--list-checks")
        self.assertEqual(code, 0)
        assert isinstance(out, str)
        for cid in sorted(ALL_IDS):
            self.assertIn(cid, out, f"{cid} is absent from --list-checks")


class CleanCorpus(unittest.TestCase):
    def test_no_breach_no_encroachment_and_exit_zero(self) -> None:
        code, report = report_for(CLEAN)
        self.assertEqual(code, 0)
        self.assertEqual(report["summary"]["breach"], 0)
        self.assertEqual(report["summary"]["encroachment"], 0)

    def test_nothing_is_refused_and_no_parameter_is_unresolved(self) -> None:
        _, report = report_for(CLEAN)
        self.assertEqual(report["refused"], {})
        self.assertEqual(report["parameters_unresolved"], {})
        self.assertNotIn("refused", set(statuses(report).values()))


class BreachCorpus(unittest.TestCase):
    def test_exit_code_is_one_and_breaches_are_reported(self) -> None:
        code, report = report_for(BREACH)
        self.assertEqual(code, 1)
        self.assertGreater(report["summary"]["breach"], 0)

    def test_mda_check_reports_both_a_breach_and_an_encroachment(self) -> None:
        """R04 must distinguish a requirement breach from a buffer encroachment."""
        _, report = report_for(BREACH)
        self.assertEqual(severities(report, "R04"), {"breach", "encroachment"})

    def test_the_leverage_and_liquidity_checks_fire(self) -> None:
        _, report = report_for(BREACH)
        fired = statuses(report)
        for cid in ("R05", "R06", "R07"):
            self.assertEqual(fired[cid], "finding", f"{cid} did not fire")
            self.assertIn("breach", severities(report, cid))


class FailsClosed(unittest.TestCase):
    """An input the harness cannot trust must never yield a number."""

    def test_inconsistent_capital_refuses_the_dependent_checks(self) -> None:
        code, report = report_for(INCONSISTENT)
        self.assertEqual(code, 2, "a refusal must not share the exit code of a finding")
        refused = report["refused"]
        self.assertTrue(refused, "the consistency gate did not refuse anything")
        for cid, reason in refused.items():
            self.assertIn(cid, ALL_IDS)
            self.assertTrue(reason.strip(), f"{cid} was refused without a reason")

    def test_a_refused_check_publishes_no_values(self) -> None:
        _, report = report_for(INCONSISTENT)
        for check in report["checks"]:
            if check["status"] == "refused":
                self.assertFalse(
                    check["values"],
                    f"{check['id']} was refused but still published {check['values']}",
                )

    def test_the_consistency_gate_cannot_be_skipped(self) -> None:
        code, out = run_cli(str(CLEAN), "--skip", "R08")
        self.assertEqual(code, 2)
        assert isinstance(out, str)
        self.assertIn("R08", out)

    def test_the_consistency_gate_survives_only(self) -> None:
        _, report = report_for(CLEAN, "--only", "R01")
        self.assertEqual(set(statuses(report)), {"R01", "R08"})

    def test_an_unestablished_parameter_is_reported_not_defaulted(self) -> None:
        code, report = report_for(US_GSIB)
        self.assertEqual(code, 0)
        self.assertIn("output_floor_factor", report["parameters_unresolved"])
        self.assertIn("warn", severities(report, "R02"))

    def test_a_missing_file_exits_two_without_a_traceback(self) -> None:
        code, out = run_cli(str(FIXTURES / "does_not_exist.json"))
        self.assertEqual(code, 2)
        assert isinstance(out, str)
        self.assertNotIn("Traceback", out)

    def test_a_file_missing_required_fields_exits_two(self) -> None:
        bad = HERE / "_tmp_incomplete.json"
        bad.write_text(json.dumps({"entity": "x"}), encoding="utf-8")
        try:
            code, out = run_cli(str(bad))
        finally:
            bad.unlink()
        self.assertEqual(code, 2)
        assert isinstance(out, str)
        self.assertNotIn("Traceback", out)


class CliContract(unittest.TestCase):
    def test_unknown_ids_are_rejected(self) -> None:
        for flag in ("--only", "--skip", "--explain"):
            with self.subTest(flag=flag):
                code, out = run_cli(str(CLEAN), flag, "ZZZ")
                self.assertEqual(code, 2, f"{flag} ZZZ should exit 2")
                assert isinstance(out, str)
                self.assertNotIn("Traceback", out)

    def test_explain_accepts_a_known_id_in_either_case(self) -> None:
        for cid in ("R04", "r04"):
            with self.subTest(cid=cid):
                code, out = run_cli(str(CLEAN), "--explain", cid)
                self.assertEqual(code, 0)
                assert isinstance(out, str)
                self.assertIn("R04", out)

    def test_fail_on_moves_the_exit_code_not_the_findings(self) -> None:
        strict_code, strict = report_for(CLEAN, "--fail-on", "warn")
        default_code, default = report_for(CLEAN)
        self.assertEqual(default_code, 0)
        self.assertEqual(strict_code, 1)
        self.assertEqual(strict["summary"], default["summary"])

    def test_the_json_report_carries_the_process_exit_code(self) -> None:
        for fixture in (CLEAN, BREACH, INCONSISTENT, US_GSIB):
            with self.subTest(fixture=fixture.name):
                code, report = report_for(fixture)
                self.assertEqual(report["exit_code"], code)

    def test_the_json_report_keeps_its_shape(self) -> None:
        _, report = report_for(BREACH)
        for key in (
            "tool",
            "tool_version",
            "entity",
            "reporting_date",
            "currency",
            "jurisdiction",
            "as_of",
            "parameter_set",
            "parameters_applied",
            "parameters_unresolved",
            "checks",
            "findings",
            "summary",
            "fail_on",
            "refused",
            "exit_code",
        ):
            self.assertIn(key, report)
        self.assertEqual(set(report["summary"]), SEVERITIES)
        for finding in report["findings"]:
            self.assertIn(finding["severity"], SEVERITIES)
            self.assertIn(finding["check"], ALL_IDS)

    def test_every_applied_parameter_is_dated_and_sourced(self) -> None:
        """A regulatory parameter is dated reference data, never a constant."""
        _, report = report_for(CLEAN)
        applied = report["parameters_applied"]
        self.assertTrue(applied)
        for row in applied:
            self.assertTrue(row["effective_from"], f"{row['key']} has no start date")
            self.assertTrue(row["legal_basis"], f"{row['key']} has no legal basis")
            self.assertTrue(row["source"], f"{row['key']} has no source")

    def test_the_as_of_date_selects_the_parameter_set(self) -> None:
        _, at_report_date = report_for(CLEAN)
        _, later = report_for(CLEAN, "--as-of", "2030-01-01")
        self.assertEqual(at_report_date["as_of"], at_report_date["reporting_date"])
        self.assertEqual(later["as_of"], "2030-01-01")
        self.assertNotEqual(at_report_date["parameter_set"], later["parameter_set"])

    def test_a_bad_as_of_is_rejected(self) -> None:
        code, out = run_cli(str(CLEAN), "--as-of", "30/01/2030")
        self.assertEqual(code, 2)
        assert isinstance(out, str)
        self.assertNotIn("Traceback", out)

    def test_two_runs_agree_on_everything_but_the_run_timestamp(self) -> None:
        runs = []
        for _ in range(2):
            code, report = report_for(BREACH)
            runs.append((code, strip_timestamps(report)))
        self.assertEqual(runs[0], runs[1])

    def test_the_manifest_timestamp_is_utc(self) -> None:
        """The manifest is evidence: a field named _utc must carry UTC."""
        _, report = report_for(CLEAN)
        stamps = [report["manifest"]["generated_at_utc"]] + [
            c["values"]["manifest"]["generated_at_utc"]
            for c in report["checks"]
            if isinstance(c["values"].get("manifest"), dict)
        ]
        self.assertTrue(stamps)
        for stamp in stamps:
            self.assertTrue(stamp.endswith("+00:00"), stamp)

    def test_the_manifest_binds_the_report_to_the_input(self) -> None:
        _, report = report_for(CLEAN)
        digest = report["manifest"]["input_sha256"]
        self.assertEqual(len(digest), 64)
        self.assertEqual(digest, sha256(CLEAN.read_bytes()).hexdigest())

    def test_version_is_reported(self) -> None:
        code, out = run_cli("--version")
        self.assertEqual(code, 0)
        assert isinstance(out, str)
        self.assertIn(ratio.__version__, out)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
