"""Self-tests for scripts/iso20022_lint.py -- standard library only.

    python3 -m unittest discover -s tests -v        (from the skill directory)
    python3 -m pytest tests                         (works too)

Run them after any change to the linter. Four guarantees are enforced:

1. the defective corpus fires every check in the catalogue (a check nobody can
   trigger is dead code claiming coverage it does not have);
2. the clean corpus reports nothing at any severity, under every profile (a check
   that fires on a correct message is worse than no check);
3. a message the linter cannot parse fails closed -- exit 2, distinct from the
   exit 1 of a real finding, and never a traceback;
4. the CLI contract holds -- exit codes, severity thresholds, selection flags,
   the profile overlays, the JSON shape and reproducible reruns.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
SCRIPT = SKILL / "scripts" / "iso20022_lint.py"
FIXTURES = HERE / "fixtures"

PACS008_CLEAN = FIXTURES / "pacs008_clean.xml"
CAMT053_CLEAN = FIXTURES / "camt053_clean.xml"
PACS008_DEFECTIVE = FIXTURES / "pacs008_defective.xml"
PAIN001_DEFECTIVE = FIXTURES / "pain001_defective.xml"

CLEAN_CORPUS = (PACS008_CLEAN, CAMT053_CLEAN)
SEVERITIES = {"info", "warn", "error"}

spec = importlib.util.spec_from_file_location("iso20022_lint", SCRIPT)
assert spec and spec.loader
lint = importlib.util.module_from_spec(spec)
sys.modules["iso20022_lint"] = lint
spec.loader.exec_module(lint)

ALL_IDS = set(lint.ALL_CHECK_IDS)
PROFILES = tuple(lint.PROFILES)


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


def report_for(target: Path, *args: str) -> tuple[int, dict]:
    code, report = run_cli(str(target), "--json", *args)
    assert isinstance(report, dict), report
    return code, report


def fired(report: dict) -> set[str]:
    return {f["check"] for f in report["findings"]}


class DefectiveCorpus(unittest.TestCase):
    def test_every_check_fires(self) -> None:
        """No dead check: the defective pacs.008 must trigger the whole catalogue."""
        code, report = report_for(PACS008_DEFECTIVE, "--fail-on", "warn")
        self.assertEqual(code, 1)
        missing = ALL_IDS - fired(report)
        self.assertFalse(missing, f"checks the corpus never triggers: {sorted(missing)}")

    def test_the_defective_initiation_message_is_caught_too(self) -> None:
        """A second family, so the checks are not all pacs.008-shaped."""
        code, report = report_for(PAIN001_DEFECTIVE)
        self.assertEqual(code, 1)
        self.assertTrue(fired(report))
        self.assertIn("error", {f["severity"] for f in report["findings"]})

    def test_every_finding_names_its_check_severity_and_location(self) -> None:
        _, report = report_for(PACS008_DEFECTIVE, "--fail-on", "warn")
        for finding in report["findings"]:
            self.assertIn(finding["check"], ALL_IDS)
            self.assertIn(finding["severity"], SEVERITIES)
            self.assertTrue(finding.get("file"), f"{finding['check']} has no file")


class CleanCorpus(unittest.TestCase):
    def test_nothing_is_reported_at_any_severity(self) -> None:
        for fixture in CLEAN_CORPUS:
            with self.subTest(fixture=fixture.name):
                code, report = report_for(fixture, "--fail-on", "warn")
                self.assertEqual(code, 0)
                self.assertEqual(report["findings"], [])
                self.assertEqual(report["summary"]["findings"], 0)

    def test_every_profile_leaves_the_clean_corpus_clean(self) -> None:
        """An overlay may add requirements; it must never invent a defect."""
        for profile in PROFILES:
            for fixture in CLEAN_CORPUS:
                with self.subTest(profile=profile, fixture=fixture.name):
                    code, report = report_for(
                        fixture, "--profile", profile, "--fail-on", "warn"
                    )
                    self.assertEqual(code, 0)
                    self.assertEqual(report["findings"], [])


class FailsClosed(unittest.TestCase):
    def test_malformed_xml_exits_two_without_a_traceback(self) -> None:
        bad = HERE / "_tmp_malformed.xml"
        bad.write_text("<Document><FIToFICstmrCdtTrf>", encoding="utf-8")
        try:
            code, out = run_cli(str(bad))
        finally:
            bad.unlink()
        self.assertEqual(code, 2, "an unparseable message must not look like a pass")
        assert isinstance(out, str)
        self.assertNotIn("Traceback", out)

    def test_a_missing_path_exits_two_without_a_traceback(self) -> None:
        code, out = run_cli(str(FIXTURES / "does_not_exist.xml"))
        self.assertEqual(code, 2)
        assert isinstance(out, str)
        self.assertNotIn("Traceback", out)

    def test_unknown_check_ids_are_rejected(self) -> None:
        for flag in ("--only", "--skip"):
            with self.subTest(flag=flag):
                code, out = run_cli(str(PACS008_CLEAN), flag, "ZZZ")
                self.assertEqual(code, 2)
                assert isinstance(out, str)
                self.assertNotIn("Traceback", out)


class CliContract(unittest.TestCase):
    def test_a_directory_is_scanned_recursively(self) -> None:
        code, report = report_for(FIXTURES, "--fail-on", "warn")
        self.assertEqual(code, 1)
        self.assertGreaterEqual(report["summary"]["files"], 4)
        self.assertEqual(ALL_IDS - fired(report), set())

    def test_only_and_skip_narrow_the_run(self) -> None:
        _, only = report_for(PACS008_DEFECTIVE, "--only", "I01", "--fail-on", "warn")
        self.assertEqual(fired(only), {"I01"})
        _, skipped = report_for(PACS008_DEFECTIVE, "--skip", "I01", "--fail-on", "warn")
        self.assertNotIn("I01", fired(skipped))
        self.assertEqual(ALL_IDS - {"I01"}, fired(skipped))

    def test_fail_on_moves_the_exit_code_not_the_findings(self) -> None:
        """Left with warnings only, the run exits 0 by default and 1 under --fail-on warn."""
        _, full = report_for(PACS008_DEFECTIVE, "--fail-on", "warn")
        raising = sorted(
            {f["check"] for f in full["findings"] if f["severity"] == "error"}
        )
        self.assertTrue(raising, "the corpus produced no error-severity finding")
        default_code, default = report_for(PACS008_DEFECTIVE, "--skip", ",".join(raising))
        strict_code, strict = report_for(
            PACS008_DEFECTIVE, "--skip", ",".join(raising), "--fail-on", "warn"
        )
        self.assertEqual(default_code, 0)
        self.assertEqual(strict_code, 1)
        self.assertEqual(default["findings"], strict["findings"])

    def test_max_examples_caps_the_human_report_only(self) -> None:
        code, capped = run_cli(str(PACS008_DEFECTIVE), "--max-examples", "1")
        self.assertEqual(code, 1)
        _, full = run_cli(str(PACS008_DEFECTIVE), "--max-examples", "0")
        assert isinstance(capped, str) and isinstance(full, str)
        self.assertLess(len(capped.splitlines()), len(full.splitlines()))
        _, report = report_for(PACS008_DEFECTIVE, "--max-examples", "1")
        self.assertEqual(report["summary"]["findings"], len(report["findings"]))

    def test_list_checks_documents_every_id_with_its_caveats(self) -> None:
        code, out = run_cli("--list-checks")
        self.assertEqual(code, 0)
        assert isinstance(out, str)
        for cid in sorted(ALL_IDS):
            self.assertIn(cid, out, f"{cid} is absent from --list-checks")
        for check in lint.CHECKS.values():
            self.assertTrue(
                check.confidence.strip(),
                f"{check.id} states no confidence or caveat",
            )

    def test_the_json_report_keeps_its_shape(self) -> None:
        _, report = report_for(PACS008_DEFECTIVE, "--fail-on", "warn")
        for key in (
            "tool",
            "version",
            "profile",
            "profile_description",
            "fail_on",
            "scope_note",
            "files",
            "summary",
            "findings",
        ):
            self.assertIn(key, report)
        summary = report["summary"]
        self.assertEqual(summary["findings"], len(report["findings"]))
        self.assertEqual(
            summary["error"] + summary["warn"] + summary["info"],
            summary["findings"],
        )
        self.assertEqual(set(summary["checks_fired"]), fired(report))

    def test_the_report_states_what_the_tool_does_not_do(self) -> None:
        """The linter is not an XSD validator; the report has to say so."""
        _, report = report_for(PACS008_CLEAN)
        self.assertTrue(report["scope_note"].strip())

    def test_two_runs_are_byte_identical(self) -> None:
        first = run_cli(str(PACS008_DEFECTIVE), "--json", "--fail-on", "warn")
        second = run_cli(str(PACS008_DEFECTIVE), "--json", "--fail-on", "warn")
        self.assertEqual(first, second)

    def test_version_is_reported(self) -> None:
        code, out = run_cli("--version")
        self.assertEqual(code, 0)
        assert isinstance(out, str)
        self.assertIn(lint.VERSION, out)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
