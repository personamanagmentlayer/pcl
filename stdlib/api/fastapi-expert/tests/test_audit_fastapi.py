"""Self-tests for scripts/audit_fastapi.py -- standard library only.

    python3 -m unittest discover -s tests -v        (from the skill directory)
    python3 -m pytest tests                         (works too)

Run them after any change to the harness. Three guarantees are enforced:

1. the defective corpus fires every static, config and OpenAPI check (a check nobody can trigger is dead);
2. the clean corpus and the service starter report nothing at all, at any severity (a check that fires
   on correct code is worse than no check);
3. exit codes, suppressions and the JSON report keep their contract.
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
SCRIPT = SKILL / "scripts" / "audit_fastapi.py"
FIXTURES = HERE / "fixtures"
STARTER = SKILL / "assets" / "service-starter"

spec = importlib.util.spec_from_file_location("audit_fastapi", SCRIPT)
assert spec and spec.loader
audit = importlib.util.module_from_spec(spec)
sys.modules["audit_fastapi"] = audit
spec.loader.exec_module(audit)


def run_cli(*args: str) -> tuple[int, dict | str]:
    proc = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, check=False)
    if "--json" in args and proc.stdout.strip().startswith("{"):
        return proc.returncode, json.loads(proc.stdout)
    return proc.returncode, proc.stdout + proc.stderr


def fired(report: dict) -> set[str]:
    return {f["check"] for f in report["findings"]}


class DefectiveCorpus(unittest.TestCase):
    def test_every_static_and_config_check_fires(self) -> None:
        code, report = run_cli(str(FIXTURES / "defective"), "--json", "--fail-on", "info")
        self.assertEqual(code, 1)
        expected = {c.id for c in audit._CATALOGUE if c.kind in {"static", "config"}}
        missing = expected - fired(report)
        self.assertFalse(missing, f"checks never triggered by the defective corpus: {sorted(missing)}")

    def test_every_openapi_check_fires(self) -> None:
        code, report = run_cli("--openapi", str(FIXTURES / "openapi_defective.json"), "--json", "--fail-on", "info")
        self.assertEqual(code, 1)
        expected = {c.id for c in audit._CATALOGUE if c.kind == "openapi"}
        self.assertFalse(expected - fired(report), sorted(expected - fired(report)))

    def test_every_runtime_check_fires(self) -> None:
        class RequestValidationErrorLike(Exception):
            pass

        class CORSMiddleware:  # name is what the check matches
            pass

        class Mw:
            def __init__(self, cls: type, **kwargs: object) -> None:
                self.cls, self.args, self.kwargs = cls, (), kwargs

        class BadApp:
            user_middleware = [Mw(CORSMiddleware, allow_origins=["*"], allow_credentials=True)]
            openapi_url, docs_url, redoc_url = "/openapi.json", "/docs", None
            exception_handlers: dict = {}

        found: list[str] = []
        audit.audit_runtime(BadApp(), "fake", lambda s, c, ln, m: found.append(c))
        self.assertEqual(set(found), {"FA-X05", "FA-X06", "FA-X07"})

        RequestValidationErrorLike.__name__ = "RequestValidationError"

        class GoodApp:
            user_middleware = [Mw(CORSMiddleware, allow_origins=["https://app.example.com"], allow_credentials=True)]
            openapi_url, docs_url, redoc_url = None, None, None
            exception_handlers = {RequestValidationErrorLike: object()}

        found.clear()
        audit.audit_runtime(GoodApp(), "fake", lambda s, c, ln, m: found.append(c))
        self.assertEqual(found, [])

    def test_catalogue_is_consistent(self) -> None:
        ids = [c.id for c in audit._CATALOGUE]
        self.assertEqual(len(ids), len(set(ids)), "duplicate check ids")
        for c in audit._CATALOGUE:
            self.assertIn(c.severity, audit.SEVERITIES, c.id)
            self.assertRegex(c.invariant, r"^F(1[0-6]|[1-9])$", c.id)
            self.assertIn(c.kind, {"static", "config", "openapi", "runtime"}, c.id)
            self.assertTrue(c.fix.strip(), c.id)


class CleanCorpus(unittest.TestCase):
    def assert_silent(self, *args: str) -> None:
        code, report = run_cli(*args, "--json", "--fail-on", "info")
        self.assertIsInstance(report, dict, report)
        self.assertEqual(report["findings"], [], json.dumps(report["findings"], indent=2))
        self.assertEqual(code, 0)

    def test_clean_fixture_is_silent(self) -> None:
        self.assert_silent(str(FIXTURES / "clean"))

    def test_clean_openapi_is_silent(self) -> None:
        self.assert_silent("--openapi", str(FIXTURES / "openapi_clean.json"))

    @unittest.skipUnless(STARTER.exists(), "assets/service-starter not present")
    def test_service_starter_is_silent(self) -> None:
        self.assert_silent(str(STARTER))


class Contract(unittest.TestCase):
    def test_exit_codes(self) -> None:
        self.assertEqual(run_cli(str(FIXTURES / "clean"))[0], 0)
        self.assertEqual(run_cli(str(FIXTURES / "defective"))[0], 1)
        self.assertEqual(run_cli(str(FIXTURES / "no-such-dir"))[0], 2)
        self.assertEqual(run_cli()[0], 2)

    def test_fail_on_threshold(self) -> None:
        # the defective Procfile only carries warn-level findings
        procfile = str(FIXTURES / "defective" / "Procfile")
        self.assertEqual(run_cli(procfile, "--fail-on", "error")[0], 0)
        self.assertEqual(run_cli(procfile, "--fail-on", "warn")[0], 1)

    def test_only_and_skip(self) -> None:
        _, report = run_cli(str(FIXTURES / "defective"), "--json", "--only", "FA-U,FA-V")
        self.assertTrue(fired(report))
        self.assertTrue(all(c.startswith(("FA-U", "FA-V")) for c in fired(report)))
        _, report = run_cli(str(FIXTURES / "defective"), "--json", "--skip", "FA-A")
        self.assertFalse(any(c.startswith("FA-A") for c in fired(report)))

    def test_line_and_file_suppression(self) -> None:
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "svc.py"
            src.write_text(
                "import time\n"
                "async def handler():\n"
                "    time.sleep(1)  # audit-fastapi: ignore[FA-A01] startup-only path, measured\n"
                "    time.sleep(2)\n",
                encoding="utf-8")
            _, report = run_cli(str(src), "--json")
            lines = [f["line"] for f in report["findings"] if f["check"] == "FA-A01"]
            self.assertEqual(lines, [4])
            src.write_text("# audit-fastapi: ignore-file[FA-A01] legacy module, tracked in OPS-12\n"
                           + src.read_text(encoding="utf-8"), encoding="utf-8")
            _, report = run_cli(str(src), "--json")
            self.assertNotIn("FA-A01", fired(report))

    def test_json_report_shape(self) -> None:
        _, report = run_cli(str(FIXTURES / "defective"), "--json")
        self.assertEqual(report["tool"], "audit_fastapi")
        self.assertEqual(set(report["summary"]), set(audit.SEVERITIES))
        for f in report["findings"]:
            self.assertEqual(set(f), {"check", "path", "line", "message", "severity", "invariant", "fix"})

    def test_list_checks(self) -> None:
        code, out = run_cli("--list-checks")
        self.assertEqual(code, 0)
        for c in audit._CATALOGUE:
            self.assertIn(c.id, out)


class Units(unittest.TestCase):
    def test_fastapi_minor_bound(self) -> None:
        bounded = [">=0.141.0,<0.142.0", "==0.141.1", "~=0.141.0", "^0.141.0", "~0.141", "<0.142"]
        unbounded = [">=0.100", "", "<1.0", "~=0.141", ">=0.141,!=0.141.2"]
        for s in bounded:
            self.assertTrue(audit.fastapi_minor_bounded(s), s)
        for s in unbounded:
            self.assertFalse(audit.fastapi_minor_bounded(s), s)

    def test_secret_heuristics(self) -> None:
        self.assertTrue(audit._is_secret_name("SECRET_KEY"))
        self.assertTrue(audit._is_secret_name("jwt_secret"))
        self.assertTrue(audit._is_secret_name("stripe_api_key"))
        self.assertFalse(audit._is_secret_name("token_url"))
        self.assertFalse(audit._is_secret_name("api_key_header"))
        self.assertTrue(audit._looks_like_secret_value("s3cr3t-signing-key"))
        self.assertFalse(audit._looks_like_secret_value("APP_JWT_SECRET"))
        self.assertFalse(audit._looks_like_secret_value("/auth/token"))
        self.assertFalse(audit._looks_like_secret_value("short"))


if __name__ == "__main__":
    unittest.main()
