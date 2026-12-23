#!/usr/bin/env python3
"""
audit_tests.py — executable audit harness for the tdd-expert skill.

Checks a test suite against the mechanically decidable invariants (T1-T14) from SKILL.md.
Standard library only. No network. No dependencies.

    python audit_tests.py tests/
    python audit_tests.py . --json --fail-on error
    python audit_tests.py tests/ --only assertions,determinism
    python audit_tests.py --list-checks

Exit codes:
    0  no finding at or above --fail-on (default: error)
    1  at least one finding at or above --fail-on
    2  usage error, unreadable input, or no test files found
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import sys
from bisect import bisect_right
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

VERSION = "1.0.0"

# --------------------------------------------------------------------------- #
# Check catalogue — the documentation of what this harness decides
# --------------------------------------------------------------------------- #

CHECKS: Dict[str, Dict[str, str]] = {
    # --- assertions: does the test actually check anything? (T7, T12) --------
    "AS001": {"group": "assertions", "inv": "T12", "sev": "error",
              "title": "Test function contains no assertion at all"},
    "AS002": {"group": "assertions", "inv": "T7", "sev": "error",
              "title": "Vacuous assertion that cannot fail"},
    "AS003": {"group": "assertions", "inv": "T7", "sev": "error",
              "title": "Tautological assertion: expected value comes from the code under test"},
    "AS004": {"group": "assertions", "inv": "T8", "sev": "warn",
              "title": "Assertion made against a mock's own configured return value"},
    "AS005": {"group": "assertions", "inv": "T7", "sev": "warn",
              "title": "Sole assertion is a nullity or truthiness check"},
    "AS006": {"group": "assertions", "inv": "T7", "sev": "info",
              "title": "Snapshot or approval assertion is the only assertion"},

    # --- doubles: is anything faked that should be real? (T8) ----------------
    "DB001": {"group": "doubles", "inv": "T8", "sev": "warn",
              "title": "More doubles created in one test than the configured maximum"},
    "DB002": {"group": "doubles", "inv": "T8", "sev": "warn",
              "title": "Internal collaborator doubled (same package tree as the subject)"},
    "DB003": {"group": "doubles", "inv": "T8", "sev": "error",
              "title": "The subject under test is itself mocked or spied"},
    "DB004": {"group": "doubles", "inv": "T8", "sev": "info",
              "title": "Mock configured but never asserted on and never used"},

    # --- determinism: can this fail without a code change? (T9, T10) ---------
    "DT001": {"group": "determinism", "inv": "T9", "sev": "error",
              "title": "Real clock read inside a test"},
    "DT002": {"group": "determinism", "inv": "T9", "sev": "warn",
              "title": "Unseeded randomness inside a test"},
    "DT003": {"group": "determinism", "inv": "T9", "sev": "error",
              "title": "Sleep inside a test"},
    "DT004": {"group": "determinism", "inv": "T9", "sev": "error",
              "title": "Literal URL, hostname or IP suggesting a real network call"},
    "DT005": {"group": "determinism", "inv": "T9", "sev": "warn",
              "title": "Module or class level mutable state shared across tests"},
    "DT006": {"group": "determinism", "inv": "T10", "sev": "error",
              "title": "Retry or flaky marker on a test"},
    "DT007": {"group": "determinism", "inv": "T9", "sev": "warn",
              "title": "Fixed temporary path instead of a per-test temp directory"},

    # --- discipline: was this driven, or retro-fitted? (T10, T12) ------------
    "DS001": {"group": "discipline", "inv": "T10", "sev": "error",
              "title": "Skipped or xfailed test with no reason and no ticket reference"},
    "DS002": {"group": "discipline", "inv": "T10", "sev": "error",
              "title": "Focused test left in the suite"},
    "DS003": {"group": "discipline", "inv": "T12", "sev": "warn",
              "title": "Large block of commented-out test code"},
    "DS004": {"group": "discipline", "inv": "T12", "sev": "warn",
              "title": "Conditional logic in a test body"},
    "DS005": {"group": "discipline", "inv": "T12", "sev": "error",
              "title": "try/except swallows a failure without re-raising or asserting"},
    "DS006": {"group": "discipline", "inv": "T12", "sev": "info",
              "title": "Assertion inside a loop with no index or message in the failure"},

    # --- structure: will this read in six months? (T6, T12) ------------------
    "ST001": {"group": "structure", "inv": "T6", "sev": "warn",
              "title": "Test name names a method or class rather than a behaviour"},
    "ST002": {"group": "structure", "inv": "T12", "sev": "warn",
              "title": "Test body longer than the configured maximum"},
    "ST003": {"group": "structure", "inv": "T12", "sev": "info",
              "title": "Multiple acts: the subject is called again after an assertion"},
    "ST004": {"group": "structure", "inv": "T12", "sev": "info",
              "title": "Literal setup repeated across three or more tests with no builder"},
    "ST005": {"group": "structure", "inv": "T12", "sev": "info",
              "title": "Test file contains no tests"},

    # --- config: project-level policy (T10, T11, T14) ------------------------
    "CF001": {"group": "config", "inv": "T11", "sev": "warn",
              "title": "No coverage configuration found in the project"},
    "CF002": {"group": "config", "inv": "T11", "sev": "warn",
              "title": "Coverage threshold absent or below the floor"},
    "CF003": {"group": "config", "inv": "T11", "sev": "info",
              "title": "No mutation-testing configuration found"},
    "CF004": {"group": "config", "inv": "T10", "sev": "warn",
              "title": "Test runner invoked with a failure-masking flag"},
    "CF005": {"group": "config", "inv": "T14", "sev": "info",
              "title": "No separation between fast and slow test suites"},

    # --- harness: the audit's own limits ------------------------------------
    "HR001": {"group": "harness", "inv": "T12", "sev": "info",
              "title": "File could not be parsed; its checks were skipped"},
}

GROUPS: Tuple[str, ...] = (
    "assertions", "doubles", "determinism", "discipline", "structure", "config", "harness",
)

SEVERITY_ORDER = {"info": 1, "warn": 2, "error": 3}
SEVERITY_LABEL = {"info": "INFO ", "warn": "WARN ", "error": "ERROR"}

DEFAULT_MAX_MOCKS = 3
DEFAULT_MAX_TEST_LINES = 40
DEFAULT_COVERAGE_FLOOR = 60
MAX_FINDINGS_PER_CHECK_PER_FILE = 8
FRAGMENT_LIMIT = 80

SKIP_DIRS = {
    ".git", ".hg", ".svn", "node_modules", "venv", ".venv", "env", ".env",
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".nox",
    "dist", "build", "target", "vendor", "out", "bin", "obj", ".gradle", ".idea",
    ".next", ".nuxt", ".cache", "coverage", "htmlcov", ".coverage", "site-packages",
    ".terraform", ".dart_tool", "Pods",
}

EXT_LANG = {
    ".py": "py",
    ".ts": "ts", ".tsx": "ts", ".mts": "ts", ".cts": "ts",
    ".js": "js", ".jsx": "js", ".mjs": "js", ".cjs": "js",
    ".java": "java", ".kt": "java",
    ".go": "go",
}
ALL_LANGS = ("py", "ts", "js", "java", "go")

PROJECT_MARKERS = (
    "pyproject.toml", "setup.cfg", "setup.py", "tox.ini", "package.json",
    "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "Makefile", ".git",
)

TICKET_RE = re.compile(r"(?:[A-Z][A-Z0-9]{1,9}-\d+|#\d+|https?://\S+)")


# --------------------------------------------------------------------------- #
# Model
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Finding:
    check: str
    severity: str
    group: str
    inv: str
    path: str
    line: int
    message: str
    hint: str

    def as_dict(self) -> Dict[str, Any]:
        return {
            "check": self.check,
            "severity": self.severity,
            "group": self.group,
            "invariant": self.inv,
            "file": self.path,
            "line": self.line,
            "message": self.message,
            "hint": self.hint,
        }


@dataclass
class Report:
    findings: List[Finding] = field(default_factory=list)
    files: int = 0
    tests: int = 0
    _counts: Dict[Tuple[str, str], int] = field(default_factory=dict)

    def add(self, check: str, path: str, line: int, message: str, hint: str) -> None:
        spec = CHECKS[check]
        key = (check, path)
        seen = self._counts.get(key, 0)
        self._counts[key] = seen + 1
        if seen > MAX_FINDINGS_PER_CHECK_PER_FILE:
            return
        if seen == MAX_FINDINGS_PER_CHECK_PER_FILE:
            self.findings.append(Finding(
                check, spec["sev"], spec["group"], spec["inv"], path, line,
                f"further {check} findings in this file suppressed",
                "fix the reported occurrences and re-run to see the rest",
            ))
            return
        self.findings.append(Finding(
            check, spec["sev"], spec["group"], spec["inv"], path, max(line, 1), message, hint,
        ))


def fragment(text: str, limit: int = FRAGMENT_LIMIT) -> str:
    """One-line, length-capped quotation of an offending source fragment."""
    flat = " ".join(str(text).split())
    if len(flat) > limit:
        flat = flat[: limit - 1].rstrip() + "…"
    return flat


# --------------------------------------------------------------------------- #
# Source normalisation
# --------------------------------------------------------------------------- #


class Source:
    """A source file plus a comment- and string-blanked twin of equal length.

    ``raw`` keeps every byte. ``norm`` replaces the *contents* of comments and
    string literals with spaces, preserving offsets and newlines, so that a
    structural regex cannot match inside a docstring and a brace inside a string
    cannot break brace matching. Index i means the same thing in both.
    """

    def __init__(self, path: Path, rel: str, lang: str, raw: str) -> None:
        self.path = path
        self.rel = rel
        self.lang = lang
        self.raw = raw
        self.norm = _blank(raw, lang)
        self._line_starts = [0]
        for idx, ch in enumerate(raw):
            if ch == "\n":
                self._line_starts.append(idx + 1)
        self.lines = raw.splitlines()

    def line_of(self, index: int) -> int:
        return bisect_right(self._line_starts, max(index, 0))

    def line_text(self, line: int) -> str:
        if 1 <= line <= len(self.lines):
            return self.lines[line - 1]
        return ""

    def finditer(self, pattern: "re.Pattern[str]", on_raw: bool = False):
        return pattern.finditer(self.raw if on_raw else self.norm)


def _blank(src: str, lang: str) -> str:
    """Blank comment and string-literal content, preserving length and newlines."""
    out = list(src)
    n = len(src)
    i = 0
    line_comment = "#" if lang == "py" else "//"
    block = lang in ("ts", "js", "java", "go")
    backtick = lang in ("ts", "js", "go")

    def blank(a: int, b: int) -> None:
        for k in range(a, min(b, n)):
            if out[k] != "\n":
                out[k] = " "

    while i < n:
        ch = src[i]
        # line comment
        if src.startswith(line_comment, i):
            j = src.find("\n", i)
            j = n if j == -1 else j
            blank(i, j)
            i = j
            continue
        if block and src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j == -1 else j + 2
            blank(i, j)
            i = j
            continue
        # python triple-quoted strings
        if lang == "py" and (src.startswith('"""', i) or src.startswith("'''", i)):
            quote = src[i: i + 3]
            j = src.find(quote, i + 3)
            j = n if j == -1 else j + 3
            blank(i + 3, j - 3 if j > i + 3 else j)
            i = j
            continue
        if ch in ("'", '"') or (backtick and ch == "`"):
            quote = ch
            j = i + 1
            while j < n:
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == quote:
                    j += 1
                    break
                if src[j] == "\n" and quote != "`":
                    break
                j += 1
            blank(i + 1, j - 1 if j > i + 1 else j)
            i = j
            continue
        i += 1
    return "".join(out)


def string_literals(src: Source) -> Iterable[Tuple[int, str]]:
    """Yield (index, content) for every single-line string literal in the file."""
    pattern = re.compile(r"""(['"`])((?:\\.|(?!\1)[^\\\n])*)\1""")
    for m in pattern.finditer(src.raw):
        yield m.start(), m.group(2)


# --------------------------------------------------------------------------- #
# Cross-language patterns
# --------------------------------------------------------------------------- #

CLOCK_RE = re.compile(
    r"\b(?:datetime\.datetime\.now|datetime\.now|datetime\.utcnow|date\.today"
    r"|time\.time|Date\.now|LocalDate\.now|LocalDateTime\.now|LocalTime\.now"
    r"|ZonedDateTime\.now|OffsetDateTime\.now|Instant\.now|System\.currentTimeMillis"
    r"|System\.nanoTime|time\.Now|Timestamp\.now|moment)\s*\(\s*\)"
    r"|\bnew\s+Date\s*\(\s*\)"
)
RANDOM_RE = re.compile(
    r"\brandom\.(?!seed\b)(?:random|randint|randrange|choice|choices|sample|shuffle|uniform|getrandbits)\s*\("
    r"|\bMath\.random\s*\(\s*\)"
    r"|\b(?:uuid\.)?uuid4\s*\(\s*\)"
    r"|\bcrypto\.randomUUID\s*\("
    r"|\brandomUUID\s*\(\s*\)"
    r"|\brand\.(?:Int|Intn|Int31|Int63|Float32|Float64|Perm)\s*\("
    r"|\bnew\s+Random\s*\(\s*\)"
    r"|\bsecrets\.token_\w+\s*\("
)
SEEDED_RE = re.compile(
    r"\brandom\.seed\s*\(|\brand\.(?:Seed|New)\s*\(|\bseed\s*=|\bnew\s+Random\s*\(\s*\d"
    r"|\bsetSeed\s*\(|\bseed\s*\(\s*\d|Math\.seedrandom"
)
SLEEP_RE = re.compile(
    r"\btime\.sleep\s*\(|\basyncio\.sleep\s*\(|\bThread\.sleep\s*\(|\btime\.Sleep\s*\("
    r"|\bTimeUnit\.\w+\.sleep\s*\(|\bsetTimeout\s*\(|(?<![.\w])sleep\s*\("
)
RETRY_RE = re.compile(
    r"pytest\.mark\.flaky|@flaky\b|\breruns\s*=|jest\.retryTimes|\bthis\.retries\s*\("
    r"|\b(?:test|it|describe)\.retry\s*\(|@Retry\b|retryAnalyzer|@RetryingTest"
    r"|--retries\b|\bretry\s*:\s*\d|\bretries\s*:\s*\d"
)
FOCUS_RE = re.compile(
    r"\b(?:fdescribe|fit|ddescribe|iit)\s*\(|\b(?:describe|it|test|suite|bench|context)\.only\s*\("
)
TEMP_PATH_RE = re.compile(
    r"""['"](?:/tmp/|/var/tmp/|\./tmp/|[A-Za-z]:\\{1,2}[Tt]e?mp\\{1,2})[^'"\n]*['"]"""
)
IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
URL_RE = re.compile(r"\bhttps?://([^\s'\"`)<>\\]+)")

LOCAL_HOSTS = ("localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]", "host.docker.internal")
RESERVED_HOSTS = (
    "example.com", "example.org", "example.net", "example.edu",
    ".invalid", ".test", ".localhost", ".example",
)
NON_NETWORK_URL_HOSTS = (
    "www.w3.org", "w3.org", "json-schema.org", "schemastore.org", "spdx.org",
    "opensource.org", "www.apache.org", "apache.org", "xmlns", "purl.org",
    "schema.org", "docs.oasis-open.org", "tools.ietf.org", "www.rfc-editor.org",
)

BUILTIN_CALLS = {
    "len", "str", "int", "float", "bool", "list", "dict", "set", "tuple", "sorted",
    "round", "abs", "sum", "min", "max", "repr", "range", "enumerate", "zip", "type",
    "print", "open", "format", "json.dumps", "json.loads", "Decimal", "map", "filter",
    "next", "iter", "getattr", "hasattr", "isinstance", "id", "hash", "frozenset",
}

DOUBLE_FACTORIES_PY = (
    "Mock", "MagicMock", "AsyncMock", "NonCallableMock", "create_autospec",
    "patch", "patch.object", "patch.dict", "mock.patch", "mock.patch.object",
    "mocker.patch", "mocker.patch.object", "mocker.Mock", "mocker.MagicMock",
    "mocker.stub", "monkeypatch.setattr", "Stub", "Spy", "Double", "Fake",
)

NULLITY_ASSERTS = {
    "assertisnotnone", "assertisnone", "assertnotnull", "assertnull",
    "asserttrue", "assertfalse", "assertnotempty", "assertthatisnotnull",
}
SNAPSHOT_ASSERTS = ("snapshot", "approval", "approve", "verifyall", "matchsnapshot")

STDLIB_EXTRA = {
    "pytest", "unittest", "mock", "hypothesis", "freezegun", "faker", "factory",
    "responses", "respx", "requests", "httpx", "urllib3", "numpy", "np", "pandas",
    "pd", "django", "flask", "fastapi", "starlette", "sqlalchemy", "alembic",
    "pydantic", "click", "typer", "boto3", "botocore", "moto", "redis", "celery",
    "attr", "attrs", "dateutil", "yaml", "toml", "jinja2", "werkzeug", "aiohttp",
    "anyio", "trio", "structlog", "loguru", "rich", "tenacity", "httpretty",
    "freezegun", "time_machine", "syrupy", "polyfactory", "testcontainers",
}


def offset_of_line(src: Source, line: int) -> int:
    starts = src._line_starts  # noqa: SLF001 - deliberate, same module
    if line <= 1:
        return 0
    if line - 1 < len(starts):
        return starts[line - 1]
    return len(src.raw)


def span_of_lines(src: Source, first: int, last: int) -> Tuple[int, int]:
    return offset_of_line(src, first), offset_of_line(src, last + 1)


# --------------------------------------------------------------------------- #
# Checks that apply to any language, over a test's source span
# --------------------------------------------------------------------------- #


def scan_determinism(src: Source, rep: Report, start: int, end: int, label: str) -> None:
    """DT001-DT004, DT006, DT007, DS002 over one test's span."""
    region = src.norm[start:end]
    raw_region = src.raw[start:end]
    file_seeded = bool(SEEDED_RE.search(src.norm))

    for m in CLOCK_RE.finditer(region):
        line = src.line_of(start + m.start())
        rep.add("DT001", src.rel, line,
                f"{label} reads the real clock: `{fragment(m.group(0))}`",
                "inject a clock (or freeze it) and pass a fixed instant; a test that "
                "depends on today's date fails on one day of the year")

    if not file_seeded:
        for m in RANDOM_RE.finditer(region):
            line = src.line_of(start + m.start())
            rep.add("DT002", src.rel, line,
                    f"{label} uses unseeded randomness: `{fragment(m.group(0))}`",
                    "seed the generator and print the seed on failure, or inject the "
                    "value; a test that cannot reproduce its own failure is a rumour")

    for m in SLEEP_RE.finditer(region):
        line = src.line_of(start + m.start())
        rep.add("DT003", src.rel, line,
                f"{label} sleeps: `{fragment(m.group(0))}`",
                "advance a fake clock or await an explicit condition; sleeping turns a "
                "race into a slow race")

    for m in RETRY_RE.finditer(region):
        line = src.line_of(start + m.start())
        rep.add("DT006", src.rel, line,
                f"{label} carries a retry or flaky marker: `{fragment(m.group(0))}`",
                "T10: fix the test or delete it and say so; a retry converts a real "
                "defect into an intermittent one nobody investigates")

    for m in FOCUS_RE.finditer(region):
        line = src.line_of(start + m.start())
        rep.add("DS002", src.rel, line,
                f"focused test left in: `{fragment(m.group(0))}`",
                "remove the focus marker; it silently disables every other test in the file")

    for m in TEMP_PATH_RE.finditer(raw_region):
        line = src.line_of(start + m.start())
        rep.add("DT007", src.rel, line,
                f"{label} uses a fixed temporary path: `{fragment(m.group(0))}`",
                "use a per-test temp directory (pytest `tmp_path`, `t.TempDir()`, "
                "`fs.mkdtemp`); a fixed path collides under parallel runs")

    _scan_network(src, rep, start, end, label)


def _scan_network(src: Source, rep: Report, start: int, end: int, label: str) -> None:
    for idx, content in string_literals(src):
        if not (start <= idx < end):
            continue
        for m in URL_RE.finditer(content):
            host = m.group(1).split("/")[0].split(":")[0].lower()
            if host.startswith(LOCAL_HOSTS) or any(host == h or host.endswith(h) for h in LOCAL_HOSTS):
                continue
            if any(host == h or host.endswith(h) for h in RESERVED_HOSTS):
                continue
            if any(host == h or host.endswith(h) for h in NON_NETWORK_URL_HOSTS):
                continue
            rep.add("DT004", src.rel, src.line_of(idx),
                    f"{label} names a real host: `{fragment(m.group(0))}`",
                    "point at an in-process fake or a contract test; a test that can "
                    "fail because someone else's service is down is not a test of your code")
            break
        else:
            for m in IPV4_RE.finditer(content):
                octets = m.group(0).split(".")
                if any(not o.isdigit() or int(o) > 255 for o in octets):
                    continue
                if m.group(0).startswith(("127.", "0.0.0.0")):
                    continue
                if m.group(0) in ("1.0.0.0", "0.0.0.1"):
                    continue
                rep.add("DT004", src.rel, src.line_of(idx),
                        f"{label} names a real address: `{fragment(m.group(0))}`",
                        "point at an in-process fake; a literal IP in a test is a "
                        "dependency on someone else's uptime")
                break


COMMENTED_CODE_RE = re.compile(
    r"^\s*(?://|#)\s*(?:"
    r"(?:def|class|it|test|describe|func|public|private|const|let|var|import|from|return"
    r"|assert|expect|self\.assert|await|if|for|when|verify|@)\b"
    r"|.*[=;{}]\s*$|.*\w\s*\([^)]*\)\s*[;{]?\s*$)"
)


def scan_commented_out_code(src: Source, rep: Report) -> None:
    """DS003 - three or more consecutive comment lines that look like code."""
    run_start = 0
    run_len = 0
    for number, text in enumerate(src.lines, start=1):
        if COMMENTED_CODE_RE.match(text):
            if run_len == 0:
                run_start = number
            run_len += 1
            continue
        if run_len >= 3:
            rep.add("DS003", src.rel, run_start,
                    f"{run_len} consecutive lines of commented-out code starting "
                    f"`{fragment(src.line_text(run_start), 60)}`",
                    "delete it; version control already remembers. A commented-out test "
                    "is a disabled test that no runner will ever report")
        run_len = 0
    if run_len >= 3:
        rep.add("DS003", src.rel, run_start,
                f"{run_len} consecutive lines of commented-out code starting "
                f"`{fragment(src.line_text(run_start), 60)}`",
                "delete it; version control already remembers")


# --------------------------------------------------------------------------- #
# Python analysis (ast)
# --------------------------------------------------------------------------- #


def dotted_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted_name(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    if isinstance(node, ast.Call):
        return dotted_name(node.func)
    return ""


def callee_names(node: Optional[ast.AST]) -> Set[str]:
    names: Set[str] = set()
    if node is None:
        return names
    for child in ast.walk(node):
        if isinstance(child, ast.Call):
            name = dotted_name(child.func)
            if name:
                names.add(name)
    return names


def is_assertion_name(name: str) -> bool:
    last = name.split(".")[-1].lower()
    if last.startswith("assert"):
        return True
    return last in {
        "fail", "raises", "warns", "expect", "should", "assert_that",
        "verify", "approve", "check_equal", "xfail",
    }


def assertion_nodes(body: Sequence[ast.stmt]) -> List[ast.AST]:
    found: List[ast.AST] = []
    for stmt in body:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Assert):
                found.append(node)
            elif isinstance(node, ast.Call) and is_assertion_name(dotted_name(node.func)):
                found.append(node)
    return found


@dataclass
class PyTest:
    node: ast.AST
    name: str
    first_line: int
    last_line: int
    class_name: str = ""


def collect_py_tests(tree: ast.Module) -> List[PyTest]:
    tests: List[PyTest] = []

    def add(node: ast.AST, class_name: str) -> None:
        first = node.lineno  # type: ignore[attr-defined]
        for dec in getattr(node, "decorator_list", []):
            first = min(first, dec.lineno)
        last = getattr(node, "end_lineno", None) or node.lineno  # type: ignore[attr-defined]
        tests.append(PyTest(node, node.name, first, last, class_name))  # type: ignore[attr-defined]

    for stmt in tree.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if stmt.name.startswith("test"):
                add(stmt, "")
        elif isinstance(stmt, ast.ClassDef):
            for inner in stmt.body:
                if isinstance(inner, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    if inner.name.startswith("test"):
                        add(inner, stmt.name)
    return tests


def py_first_party(tree: ast.Module) -> Tuple[Set[str], Dict[str, str]]:
    """Return (top-level first-party packages, imported symbol -> module)."""
    packages: Set[str] = set()
    symbols: Dict[str, str] = {}
    stdlib = set(getattr(sys, "stdlib_module_names", set())) | STDLIB_EXTRA
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if node.level and node.level > 0:
                module = node.module or ""
                packages.add(module.split(".")[0] if module else ".")
                for alias in node.names:
                    symbols[alias.asname or alias.name] = module or "."
                continue
            module = node.module or ""
            top = module.split(".")[0]
            if not top or top in stdlib:
                continue
            packages.add(top)
            for alias in node.names:
                symbols[alias.asname or alias.name] = module
        elif isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top and top not in stdlib:
                    packages.add(top)
                    symbols[alias.asname or alias.name] = alias.name
    return packages, symbols


def py_patch_targets(node: ast.AST) -> List[Tuple[str, int, str]]:
    """Every patch/mock target in a node: (target, line, raw fragment)."""
    out: List[Tuple[str, int, str]] = []
    for child in ast.walk(node):
        if not isinstance(child, ast.Call):
            continue
        name = dotted_name(child.func)
        last_two = ".".join(name.split(".")[-2:])
        if not (name.endswith("patch") or last_two.endswith("patch.object")
                or name.endswith("setattr") or name.endswith("patch.dict")):
            continue
        if not child.args:
            continue
        first = child.args[0]
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            out.append((first.value, child.lineno, name))
        elif last_two.endswith("patch.object") or name.endswith("setattr"):
            target = dotted_name(first)
            attr = ""
            if len(child.args) > 1 and isinstance(child.args[1], ast.Constant):
                attr = str(child.args[1].value)
            if target:
                out.append((f"{target}.{attr}" if attr else target, child.lineno, name))
    seen: Set[Tuple[str, int]] = set()
    unique: List[Tuple[str, int, str]] = []
    for target, line, factory in out:
        if (target, line) in seen:
            continue
        seen.add((target, line))
        unique.append((target, line, factory))
    return unique


def py_double_count(node: ast.AST) -> List[Tuple[str, int]]:
    doubles: Dict[Tuple[str, int, int], str] = {}
    for child in ast.walk(node):
        if isinstance(child, ast.Call):
            name = dotted_name(child.func)
            short = name.split(".")[-1]
            if name in DOUBLE_FACTORIES_PY or short in (
                "Mock", "MagicMock", "AsyncMock", "create_autospec",
            ) or name.endswith(".patch") or name.endswith("patch.object") or (
                name.endswith("monkeypatch.setattr")
            ):
                doubles[(name, child.lineno, child.col_offset)] = name
    return [(name, line) for (name, line, _), _ in sorted(doubles.items())]


@dataclass
class Config:
    max_mocks: int = DEFAULT_MAX_MOCKS
    max_test_lines: int = DEFAULT_MAX_TEST_LINES
    coverage_floor: int = DEFAULT_COVERAGE_FLOOR


def normalise_symbol(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def behavioural_name(name: str) -> str:
    """Strip the test prefix/suffix so the remainder can be matched against symbols."""
    stripped = re.sub(r"^(?:test|it|should|spec)[_\s]*", "", name, flags=re.I)
    stripped = re.sub(r"[_\s]*(?:test|tests|spec|should)$", "", stripped, flags=re.I)
    return stripped


NUMBERED_TEST_RE = re.compile(r"^(?:test|Test)_?\d+$")


def check_test_name(src: Source, rep: Report, name: str, line: int, symbols: Set[str]) -> None:
    """ST001 - the name points at a symbol instead of a behaviour."""
    if NUMBERED_TEST_RE.match(name):
        rep.add("ST001", src.rel, line,
                f"test name `{fragment(name)}` is a number, not a behaviour",
                "T6: name the behaviour the test pins, so the runner output reads as a "
                "sentence about the system")
        return
    core = behavioural_name(name)
    if len(core) < 3:
        return
    if normalise_symbol(core) in symbols:
        rep.add("ST001", src.rel, line,
                f"test name `{fragment(name)}` names the symbol `{fragment(core, 40)}` "
                f"rather than a behaviour",
                "T6: rename to the outcome under a condition — the name should survive a "
                "rename of the method under test")


# --------------------------------------------------------------------------- #
# Python analyser
# --------------------------------------------------------------------------- #

PY_SKIP_RE = re.compile(
    r"@(?:pytest\.)?mark\.(?:skip|skipif|xfail)\b|@unittest\.skip\w*\b|@skip\w*\b"
    r"|pytest\.skip\s*\(|self\.skipTest\s*\("
)
REASON_RE = re.compile(r"\breason\s*[=:]")


def check_skips(src: Source, rep: Report, start_line: int, end_line: int,
                pattern: "re.Pattern[str]") -> None:
    """DS001 over a line range: a skip needs a ticket reference or a reason."""
    for number in range(start_line, end_line + 1):
        text = src.line_text(number)
        if not text or not pattern.search(text):
            continue
        window = "\n".join(src.line_text(n) for n in range(max(1, number - 2), number + 1))
        if TICKET_RE.search(window) or REASON_RE.search(text):
            continue
        rep.add("DS001", src.rel, number,
                f"test disabled with no reason and no ticket: `{fragment(text.strip())}`",
                "T10: a skip with no ticket is a permanent hole nobody owns — record why "
                "and by when, or delete the test and say what is now unprotected")


def analyse_python(src: Source, rep: Report, cfg: Config, symbols: Set[str]) -> None:
    try:
        tree = ast.parse(src.raw, filename=str(src.path))
    except (SyntaxError, ValueError, RecursionError) as exc:
        rep.add("HR001", src.rel, getattr(exc, "lineno", 1) or 1,
                f"could not parse this file: {fragment(str(exc))}",
                "the audit skipped it — fix the syntax error, or exclude the file if it "
                "is deliberately invalid")
        return

    tests = collect_py_tests(tree)
    rep.tests += len(tests)
    if not tests:
        rep.add("ST005", src.rel, 1,
                "this file is named like a test file but defines no test",
                "delete it, or move its helpers next to the tests that use them")
        return

    packages, imported = py_first_party(tree)
    stdlib = set(getattr(sys, "stdlib_module_names", set())) | STDLIB_EXTRA
    first_party_symbols = {
        name for name, module in imported.items()
        if module == "." or (module.split(".")[0] not in stdlib)
    }

    helper_asserters = {
        stmt.name for stmt in tree.body
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
        and not stmt.name.startswith("test")
        and assertion_nodes(stmt.body)
    }

    check_py_module_state(src, rep, tree, tests)
    check_skips(src, rep, 1, len(src.lines), PY_SKIP_RE)

    setup_lines: Dict[str, Set[str]] = {}
    for test in tests:
        analyse_py_test(src, rep, cfg, test, first_party_symbols, helper_asserters,
                        symbols, setup_lines)
    report_repeated_setup(src, rep, setup_lines)


def check_py_module_state(src: Source, rep: Report, tree: ast.Module,
                          tests: Sequence[PyTest]) -> None:
    """DT005 - module or class level mutable state that tests can carry between them."""
    mutable = (ast.List, ast.Dict, ast.Set, ast.ListComp, ast.DictComp, ast.SetComp)
    factories = {"list", "dict", "set", "defaultdict", "Counter", "OrderedDict", "deque"}
    candidates: List[Tuple[str, int, str]] = []

    def consider(stmt: ast.stmt, scope: str) -> None:
        if not isinstance(stmt, (ast.Assign, ast.AnnAssign)):
            return
        targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
        value = stmt.value
        if value is None:
            return
        is_mutable = isinstance(value, mutable) or (
            isinstance(value, ast.Call) and dotted_name(value.func).split(".")[-1] in factories
        )
        if not is_mutable:
            return
        for target in targets:
            if isinstance(target, ast.Name) and not target.id.isupper():
                candidates.append((target.id, stmt.lineno, scope))

    for stmt in tree.body:
        consider(stmt, "module")
        if isinstance(stmt, ast.ClassDef) and stmt.name.lower().startswith("test"):
            for inner in stmt.body:
                consider(inner, f"class {stmt.name}")

    for name, line, scope in candidates:
        mutation = re.compile(
            rf"\b{re.escape(name)}\s*(?:\[[^\]]*\]\s*=|\+=|\.(?:append|extend|add|update|"
            rf"insert|pop|clear|remove|setdefault|popitem)\s*\()"
        )
        if not mutation.search(src.norm):
            continue
        used_in_test = any(
            re.search(rf"\b{re.escape(name)}\b",
                      "\n".join(src.line_text(n) for n in range(t.first_line, t.last_line + 1)))
            for t in tests
        )
        if not used_in_test:
            continue
        rep.add("DT005", src.rel, line,
                f"{scope}-level mutable state `{fragment(name)}` is mutated and read by tests",
                "T9: build the state inside each test, or reset it in a fixture — shared "
                "state makes the suite order-dependent and the first failure misleading")


def analyse_py_test(src: Source, rep: Report, cfg: Config, test: PyTest,
                    subject_symbols: Set[str], helper_asserters: Set[str],
                    symbols: Set[str], setup_lines: Dict[str, Set[str]]) -> None:
    node = test.node
    body: Sequence[ast.stmt] = node.body  # type: ignore[attr-defined]
    label = f"test `{test.name}`"
    start, end = span_of_lines(src, test.first_line, test.last_line)

    scan_determinism(src, rep, start, end, label)
    check_test_name(src, rep, test.name, test.first_line, symbols)

    length = test.last_line - test.first_line
    if length > cfg.max_test_lines:
        rep.add("ST002", src.rel, test.first_line,
                f"{label} is {length} lines long (limit {cfg.max_test_lines})",
                "T12: extract the setup into a builder; a test long enough to scroll is a "
                "test whose subject is its own setup")

    asserts = assertion_nodes(body)
    calls_helper = any(
        name in helper_asserters
        for stmt in body for name in callee_names(stmt)
    )
    if not asserts and not calls_helper:
        rep.add("AS001", src.rel, test.first_line,
                f"{label} contains no assertion",
                "T12: a test with no assertion only proves the code does not raise — "
                "state the expected outcome, or delete the test")
    else:
        check_py_assertions(src, rep, test, asserts, label)

    check_py_doubles(src, rep, cfg, test, asserts, label)
    check_py_control_flow(src, rep, test, label)
    check_py_acts(src, rep, test, subject_symbols, label)

    for stmt in body:
        if isinstance(stmt, (ast.Assert, ast.Return, ast.Pass)):
            continue
        text = src.line_text(stmt.lineno).strip()
        if len(text) < 20 or is_assertion_line_py(text):
            continue
        setup_lines.setdefault(text, set()).add(test.name)


def is_assertion_line_py(text: str) -> bool:
    return bool(re.match(r"(?:assert\b|self\.assert|expect\(|pytest\.raises)", text))


def local_assignments(node: ast.AST) -> Dict[str, Set[str]]:
    """name -> the functions whose result it holds, so AS003 can see through a variable."""
    bound: Dict[str, Set[str]] = {}
    for child in ast.walk(node):
        if not isinstance(child, ast.Assign):
            continue
        callees = callee_names(child.value) - BUILTIN_CALLS
        if not callees:
            continue
        for target in child.targets:
            if isinstance(target, ast.Name):
                bound.setdefault(target.id, set()).update(callees)
    return bound


def resolved_callees(node: Optional[ast.AST], bound: Dict[str, Set[str]]) -> Set[str]:
    names = callee_names(node)
    if node is None:
        return names
    for child in ast.walk(node):
        if isinstance(child, ast.Name) and child.id in bound:
            names |= bound[child.id]
    return names


def check_py_assertions(src: Source, rep: Report, test: PyTest,
                        asserts: Sequence[ast.AST], label: str) -> None:
    nullity = 0
    snapshot = 0
    bound = local_assignments(test.node)
    for node in asserts:
        line = getattr(node, "lineno", test.first_line)
        text = fragment(ast.get_source_segment(src.raw, node) or src.line_text(line).strip())

        if _is_vacuous(node):
            rep.add("AS002", src.rel, line,
                    f"assertion cannot fail: `{text}`",
                    "T7: assert the specified outcome; an assertion that is true for every "
                    "implementation documents nothing and protects nothing")
        tautology = _tautological_callee(node, bound)
        if tautology:
            rep.add("AS003", src.rel, line,
                    f"expected value comes from the code under test — `{tautology}` appears "
                    f"on both sides of: `{text}`",
                    "T7: take the expected value from the specification, a hand calculation "
                    "or an independent oracle; this asserts the code equals itself")
        if _is_nullity(node):
            nullity += 1
        if _is_snapshot(node):
            snapshot += 1

    if asserts and nullity == len(asserts):
        line = getattr(asserts[0], "lineno", test.first_line)
        rep.add("AS005", src.rel, line,
                f"{label} asserts only that a value exists, never what it is",
                "T7: assert the specified value; `is not None` passes for every wrong "
                "answer that is not None")
    if asserts and snapshot == len(asserts):
        line = getattr(asserts[0], "lineno", test.first_line)
        rep.add("AS006", src.rel, line,
                f"{label} relies solely on a snapshot or approval comparison",
                "T7: a snapshot pins everything and specifies nothing; add an explicit "
                "assertion on the part of the output the behaviour is about")


def _constant_pairs(node: ast.AST) -> List[Tuple[ast.AST, ast.AST]]:
    if isinstance(node, ast.Assert) and isinstance(node.test, ast.Compare):
        cmp_node = node.test
        return [(cmp_node.left, c) for c in cmp_node.comparators]
    if isinstance(node, ast.Call):
        name = dotted_name(node.func).split(".")[-1].lower()
        if name in ("assertequal", "assertequals", "assertnotequal", "assertis",
                    "assertisnot", "assertalmostequal") and len(node.args) >= 2:
            return [(node.args[0], node.args[1])]
    return []


def _is_vacuous(node: ast.AST) -> bool:
    if isinstance(node, ast.Assert):
        test = node.test
        if isinstance(test, ast.Constant) and bool(test.value):
            return True
        if isinstance(test, ast.Compare) and len(test.comparators) == 1:
            left, right = test.left, test.comparators[0]
            if (isinstance(left, ast.Constant) and isinstance(right, ast.Constant)
                    and left.value == right.value
                    and isinstance(test.ops[0], (ast.Eq, ast.Is))):
                return True
    if isinstance(node, ast.Call):
        name = dotted_name(node.func).split(".")[-1].lower()
        if name in ("asserttrue", "assertfalse") and len(node.args) == 1:
            arg = node.args[0]
            if isinstance(arg, ast.Constant):
                return True
        for left, right in _constant_pairs(node):
            if (isinstance(left, ast.Constant) and isinstance(right, ast.Constant)
                    and left.value == right.value):
                return True
    return False


def _tautological_callee(node: ast.AST, bound: Optional[Dict[str, Set[str]]] = None) -> str:
    bound = bound or {}
    for left, right in _constant_pairs(node):
        shared = (resolved_callees(left, bound) & resolved_callees(right, bound)) - BUILTIN_CALLS
        shared = {n for n in shared if not is_assertion_name(n)}
        if shared:
            return fragment(sorted(shared)[0], 40)
    return ""


def _is_nullity(node: ast.AST) -> bool:
    if isinstance(node, ast.Assert):
        test = node.test
        if isinstance(test, (ast.Name, ast.Attribute)):
            return True
        if isinstance(test, ast.UnaryOp) and isinstance(test.op, ast.Not):
            return isinstance(test.operand, (ast.Name, ast.Attribute))
        if isinstance(test, ast.Compare) and len(test.comparators) == 1:
            right = test.comparators[0]
            if isinstance(right, ast.Constant) and right.value is None:
                return True
        return False
    if isinstance(node, ast.Call):
        name = dotted_name(node.func).split(".")[-1].lower()
        if name in NULLITY_ASSERTS:
            if name in ("asserttrue", "assertfalse") and node.args:
                return not isinstance(node.args[0], (ast.Compare, ast.Constant))
            return True
    return False


def _is_snapshot(node: ast.AST) -> bool:
    if isinstance(node, ast.Call):
        name = dotted_name(node.func).lower()
        return any(token in name for token in SNAPSHOT_ASSERTS)
    if isinstance(node, ast.Assert):
        return "snapshot" in (ast.dump(node.test).lower() if node.test else "")
    return False


def check_py_doubles(src: Source, rep: Report, cfg: Config, test: PyTest,
                     asserts: Sequence[ast.AST], label: str) -> None:
    node = test.node
    doubles = py_double_count(node)
    if len(doubles) > cfg.max_mocks:
        names = ", ".join(sorted({d[0] for d in doubles}))
        rep.add("DB001", src.rel, test.first_line,
                f"{label} creates {len(doubles)} doubles (limit {cfg.max_mocks}): "
                f"`{fragment(names)}`",
                "T8: a unit that needs this many doubles has too many collaborators — the "
                "test is reporting a design problem, read it that way")

    subject_names = _py_subject_names(src, test)
    for target, line, factory in py_patch_targets(node):
        parts = target.split(".")
        last = parts[-1] if parts else target
        head = parts[0] if parts else target
        if last in subject_names or head in subject_names:
            rep.add("DB003", src.rel, line,
                    f"the subject under test is doubled: `{fragment(factory)}("
                    f"{fragment(target, 40)})`",
                    "T8: a partially mocked subject measures the mock; construct the real "
                    "object and double only what it talks to")
        elif len(parts) > 1 and head not in ("os", "sys", "time", "socket", "random"):
            top = head
            if _looks_first_party(src, top):
                rep.add("DB002", src.rel, line,
                        f"internal collaborator doubled: `{fragment(target)}`",
                        "T8: double only at a process boundary you own; if this "
                        "collaborator is hard to construct, that is a design finding")

    _check_mock_return_assertions(src, rep, test, asserts, label)


def _py_subject_names(src: Source, test: PyTest) -> Set[str]:
    module_name = Path(src.rel).stem
    base = re.sub(r"^test_?|_?test$", "", module_name)
    names = {base, base.title().replace("_", ""), "".join(p.title() for p in base.split("_"))}
    if test.class_name:
        names.add(re.sub(r"^Test|Test$", "", test.class_name))
    return {n for n in names if n}


def _looks_first_party(src: Source, top: str) -> bool:
    stdlib = set(getattr(sys, "stdlib_module_names", set())) | STDLIB_EXTRA
    if top in stdlib:
        return False
    return bool(re.search(rf"^\s*(?:from|import)\s+\.?{re.escape(top)}\b", src.norm, re.M))


def _check_mock_return_assertions(src: Source, rep: Report, test: PyTest,
                                  asserts: Sequence[ast.AST], label: str) -> None:
    """AS004 and DB004."""
    node = test.node
    body: Sequence[ast.stmt] = node.body  # type: ignore[attr-defined]
    configured: Dict[str, Tuple[Any, int]] = {}
    created: Dict[str, int] = {}

    for stmt in ast.walk(node):
        if isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                if isinstance(target, ast.Attribute) and target.attr in (
                    "return_value", "side_effect",
                ):
                    base = dotted_name(target.value).split(".")[0]
                    if isinstance(stmt.value, ast.Constant):
                        configured[base] = (stmt.value.value, stmt.lineno)
                elif isinstance(target, ast.Name) and isinstance(stmt.value, ast.Call):
                    factory = dotted_name(stmt.value.func).split(".")[-1]
                    if factory in ("Mock", "MagicMock", "AsyncMock", "create_autospec"):
                        created[target.id] = stmt.lineno
                        for kw in stmt.value.keywords:
                            if kw.arg == "return_value" and isinstance(kw.value, ast.Constant):
                                configured[target.id] = (kw.value.value, stmt.lineno)

    trivial = {0, 1, True, False, None, "", "x"}
    for assertion in asserts:
        line = getattr(assertion, "lineno", test.first_line)
        text = ast.get_source_segment(src.raw, assertion) or src.line_text(line).strip()
        if ".return_value" in text:
            rep.add("AS004", src.rel, line,
                    f"assertion compares against a mock's configured return value: "
                    f"`{fragment(text)}`",
                    "T8: this asserts the stub returned what you told it to — assert the "
                    "subject's own output instead")
            continue
        for mock_name, (value, _) in configured.items():
            if value in trivial:
                continue
            for child in ast.walk(assertion):
                if isinstance(child, ast.Constant) and child.value == value:
                    rep.add("AS004", src.rel, line,
                            f"assertion expects `{fragment(repr(value), 30)}`, the value "
                            f"configured on `{fragment(mock_name, 20)}`: `{fragment(text)}`",
                            "T8: the expectation is the stub's own configuration, so the "
                            "assertion passes whatever the subject does with it")
                    break
            else:
                continue
            break

    for name, line in created.items():
        if name not in configured:
            continue
        used = False
        for stmt in body:
            if isinstance(stmt, ast.Assign) and any(
                dotted_name(t).split(".")[0] == name for t in stmt.targets
            ):
                continue
            if re.search(rf"\b{re.escape(name)}\b",
                         src.line_text(stmt.lineno) + " "
                         + " ".join(src.line_text(n) for n in range(
                             stmt.lineno + 1, (getattr(stmt, "end_lineno", stmt.lineno) or
                                               stmt.lineno) + 1))):
                used = True
                break
        if not used:
            rep.add("DB004", src.rel, line,
                    f"mock `{fragment(name)}` is created and configured but never used or "
                    f"asserted on",
                    "T8: delete it — an unused double is dead weight that will outlive the "
                    "reason it was added")


def check_py_control_flow(src: Source, rep: Report, test: PyTest, label: str) -> None:
    """DS004, DS005, DS006."""
    node = test.node
    for child in ast.walk(node):
        if isinstance(child, (ast.If, ast.For, ast.While, ast.AsyncFor)) or (
            hasattr(ast, "Match") and isinstance(child, getattr(ast, "Match"))
        ):
            kind = type(child).__name__.replace("Async", "").lower()
            rep.add("DS004", src.rel, child.lineno,
                    f"{label} branches on `{kind}`: `{fragment(src.line_text(child.lineno).strip())}`",
                    "T12: a branch in a test means one path is never exercised and nobody "
                    "knows which — split it into two tests or use parametrisation")
        if isinstance(child, ast.Try):
            for handler in child.handlers:
                swallows = not any(
                    isinstance(n, ast.Raise) or (
                        isinstance(n, ast.Call) and is_assertion_name(dotted_name(n.func))
                    )
                    for n in ast.walk(handler)
                )
                if swallows and assertion_nodes(child.body):
                    rep.add("DS005", src.rel, handler.lineno,
                            f"{label} catches and discards a failure: "
                            f"`{fragment(src.line_text(handler.lineno).strip())}`",
                            "T12: a caught assertion error is a test that always passes — "
                            "re-raise, or assert on the exception with `pytest.raises`")
        if isinstance(child, (ast.For, ast.AsyncFor)):
            for inner in ast.walk(child):
                if isinstance(inner, ast.Assert) and inner.msg is None:
                    rep.add("DS006", src.rel, inner.lineno,
                            f"assertion inside a loop carries no message: "
                            f"`{fragment(src.line_text(inner.lineno).strip())}`",
                            "T12: on failure you will know the assertion failed but not for "
                            "which case — add the loop variable to the message, or parametrise")
                    break
                if (isinstance(inner, ast.Call)
                        and dotted_name(inner.func).split(".")[-1].lower().startswith("assertequal")
                        and len(inner.args) == 2 and not inner.keywords):
                    rep.add("DS006", src.rel, inner.lineno,
                            f"assertion inside a loop carries no message: "
                            f"`{fragment(src.line_text(inner.lineno).strip())}`",
                            "T12: add the loop variable to the failure message, or parametrise")
                    break


def check_py_acts(src: Source, rep: Report, test: PyTest, subject_symbols: Set[str],
                  label: str) -> None:
    """ST003 - the subject is called again after an assertion."""
    if not subject_symbols:
        return
    body: Sequence[ast.stmt] = test.node.body  # type: ignore[attr-defined]
    seen_act = False
    seen_assert_after_act = False
    for stmt in body:
        names = {n.split(".")[0] for n in callee_names(stmt)}
        is_act = bool(names & subject_symbols)
        is_assert = bool(assertion_nodes([stmt]))
        if is_assert and seen_act:
            seen_assert_after_act = True
            continue
        if is_act:
            if seen_assert_after_act:
                rep.add("ST003", src.rel, stmt.lineno,
                        f"{label} acts again after asserting: "
                        f"`{fragment(src.line_text(stmt.lineno).strip())}`",
                        "T12: two acts are two tests wearing one name — on failure you "
                        "cannot tell which call was wrong")
                return
            seen_act = True


def report_repeated_setup(src: Source, rep: Report, setup_lines: Dict[str, Set[str]]) -> None:
    """ST004 - identical literal setup in three or more tests."""
    for text, owners in sorted(setup_lines.items()):
        if len(owners) < 3:
            continue
        line = 1
        for number, content in enumerate(src.lines, start=1):
            if content.strip() == text:
                line = number
                break
        rep.add("ST004", src.rel, line,
                f"identical setup repeated in {len(owners)} tests: `{fragment(text)}`",
                "T12: extract a builder or fixture with sensible defaults so each test "
                "shows only the field its behaviour is about")


# --------------------------------------------------------------------------- #
# Regex-language analysers (TypeScript / JavaScript / Java / Go)
# --------------------------------------------------------------------------- #

ASSERT_RE = {
    "js": re.compile(r"\bexpect\s*\(|\bassert\s*\.\s*\w+\s*\(|\bassert\s*\(|\.should\b"
                     r"|\bt\.(?:is|not|deepEqual|truthy|throws)\s*\(|\bchai\b"),
    "java": re.compile(r"\bassert\w*\s*\(|\bAssertions\s*\.\s*\w+\s*\(|\bverify\s*\("
                       r"|\bfail\s*\(|\bthen\s*\(\s*\w+\s*\)\s*\.\s*should"),
    "go": re.compile(r"\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\("
                     r"|\b(?:assert|require)\s*\.\s*\w+\s*\("),
}
ASSERT_RE["ts"] = ASSERT_RE["js"]

NULLITY_RE = {
    "js": re.compile(r"\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeNull|toBeUndefined)\s*\(\s*\)"
                     r"|\.not\s*\.\s*(?:toBeNull|toBeUndefined)\s*\(\s*\)"
                     r"|\bassert\s*\.\s*(?:ok|isNotNull|isDefined)\s*\("),
    "java": re.compile(r"\bassert(?:NotNull|Null|True|False)\s*\("),
    "go": re.compile(r"\b(?!err\b)\w+\s*[!=]=\s*nil\b|\brequire\s*\.\s*Not?Nil\s*\("),
}
NULLITY_RE["ts"] = NULLITY_RE["js"]

SNAPSHOT_RE = re.compile(
    r"\.toMatchSnapshot\s*\(|\.toMatchInlineSnapshot\s*\(|\.toMatchFileSnapshot\s*\("
    r"|\bApprovals\s*\.\s*verify|\bapprovals?\s*\.\s*verify|\btoMatchImageSnapshot\s*\("
    r"|\bcupaloy\s*\.\s*SnapshotT\s*\("
)

VACUOUS_RE = re.compile(
    r"\bexpect\s*\(\s*(?:true|1|!!1)\s*\)\s*\.\s*(?:to\s*\.\s*)?"
    r"(?:toBe|toEqual|toStrictEqual|toBeTruthy|toBeTrue|be\s*\.\s*true)\s*\([^)]*\)"
    r"|\bassert\s*\.\s*(?:ok|isTrue)\s*\(\s*true\s*\)"
    r"|\bassert\s*\(\s*true\s*[,)]"
    r"|\bassertTrue\s*\(\s*true\s*[,)]"
    r"|\bassertFalse\s*\(\s*false\s*[,)]"
    r"|\bassertEquals?\s*\(\s*(?:true\s*,\s*true|false\s*,\s*false|1\s*,\s*1|0\s*,\s*0)\s*\)"
    r"|\bexpect\s*\(\s*(\d+)\s*\)\s*\.\s*toBe\s*\(\s*\1\s*\)"
)

MATCHER_NAMES = {
    "expect", "assert", "assertequals", "assertequal", "assertthat", "asserttrue",
    "assertfalse", "assertnotnull", "assertnull", "assertsame", "require", "verify",
    "tobe", "toequal", "tostrictequal", "tocontain", "tohavebeencalledwith", "tothrow",
    "error", "errorf", "fatal", "fatalf", "log", "logf", "is", "deepequal", "truthy",
    "describe", "it", "test", "beforeeach", "aftereach", "string", "number", "array",
    "object", "json", "stringify", "parse", "parseint", "parsefloat", "len", "make",
    "new", "await", "if", "for", "while", "switch", "return", "sprintf", "printf",
    "fmt", "console", "log", "map", "filter", "foreach", "push", "tohavelength",
}


def brace_match(norm: str, open_index: int) -> int:
    """Index just past the brace that closes the one at open_index."""
    depth = 0
    for i in range(open_index, len(norm)):
        ch = norm[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
    return len(norm)


@dataclass
class Block:
    name: str
    first_line: int
    last_line: int
    start: int
    end: int


JS_TEST_RE = re.compile(
    r"\b(?:it|test|fit|xit|xtest|bench)(?:\s*\.\s*(?:only|skip|todo|each|concurrent|"
    r"failing|runIf|skipIf|fails|sequential|extend))*\s*\("
)
JAVA_TEST_RE = re.compile(
    r"@(?:Test|ParameterizedTest|RepeatedTest|TestTemplate)\b[^\n]*\n"
    r"(?:[^\n]*@[\w.]+[^\n]*\n)*?"
    r"[^\n]*?\b(\w+)\s*\([^;{]*\)[^;{]*\{"
)
GO_TEST_RE = re.compile(
    r"func\s+((?:Test|Benchmark|Fuzz|Example)\w*)\s*\([^)]*\)\s*\{"
)


JS_BODY_RE = re.compile(r"(?:=>|\bfunction\b[^\n{]{0,120})\s*\{")


def paren_match(norm: str, open_index: int) -> int:
    """Index just past the parenthesis that closes the one at open_index."""
    depth = 0
    for i in range(open_index, len(norm)):
        if norm[i] == "(":
            depth += 1
        elif norm[i] == ")":
            depth -= 1
            if depth == 0:
                return i + 1
    return len(norm)


def read_string(src: Source, index: int) -> Tuple[Optional[str], int]:
    """The string literal starting at index (after optional whitespace), and what follows."""
    head = re.match(r"\s*(['\"`])", src.raw[index:index + 60])
    if not head:
        return None, index
    quote = head.group(1)
    start_q = index + head.end() - 1
    end_q = src.raw.find(quote, start_q + 1)
    if end_q == -1:
        return None, index
    return src.raw[start_q + 1:end_q], end_q + 1


def js_blocks(src: Source) -> List[Block]:
    """Locate `it(...)` / `test(...)` bodies, stepping over an options-object argument."""
    blocks: List[Block] = []
    for m in JS_TEST_RE.finditer(src.norm):
        open_paren = m.end() - 1
        name, cursor = read_string(src, m.end())
        if name is None:
            # `it.each([...])('name', fn)` — the title follows the second call.
            close = paren_match(src.norm, open_paren)
            following = src.norm.find("(", close - 1)
            if following != -1 and following - close <= 2:
                name, cursor = read_string(src, following + 1)
            if name is None:
                cursor = close
        body = JS_BODY_RE.search(src.norm, cursor)
        if body is None or body.start() - cursor > 240:
            continue
        brace = body.end() - 1
        end = brace_match(src.norm, brace)
        blocks.append(Block(name or "<anonymous>", src.line_of(m.start()),
                            src.line_of(end - 1), m.start(), end))
    return blocks


def java_blocks(src: Source) -> List[Block]:
    blocks: List[Block] = []
    for m in JAVA_TEST_RE.finditer(src.norm):
        brace = src.norm.find("{", m.end() - 1)
        if brace == -1:
            continue
        end = brace_match(src.norm, brace)
        blocks.append(Block(m.group(1), src.line_of(m.start()), src.line_of(end - 1),
                            m.start(), end))
    return blocks


def go_blocks(src: Source) -> List[Block]:
    blocks: List[Block] = []
    for m in GO_TEST_RE.finditer(src.norm):
        brace = src.norm.find("{", m.end() - 1)
        if brace == -1:
            continue
        end = brace_match(src.norm, brace)
        blocks.append(Block(m.group(1), src.line_of(m.start()), src.line_of(end - 1),
                            m.start(), end))
    return blocks


SKIP_RE = {
    "js": re.compile(r"\b(?:it|test|describe|context|suite)\s*\.\s*(?:skip|todo)\s*\("
                     r"|\b(?:xit|xdescribe|xtest|xcontext)\s*\("),
    "java": re.compile(r"@Disabled\b|@Ignore\b"),
    "go": re.compile(r"\bt\s*\.\s*Skip(?:Now|f)?\s*\("),
}
SKIP_RE["ts"] = SKIP_RE["js"]

DOUBLE_RE = {
    "js": re.compile(r"\bjest\s*\.\s*(?:fn|mock|spyOn|doMock|createMockFromModule)\s*\("
                     r"|\bvi\s*\.\s*(?:fn|mock|spyOn|doMock)\s*\("
                     r"|\bsinon\s*\.\s*(?:stub|spy|mock|fake|createStubInstance)\s*\("
                     r"|\btd\s*\.\s*(?:object|function|replace)\s*\("
                     r"|\bcreateMock\w*\s*\(|\bmockDeep\s*\(|\bmock\s*<"),
    "java": re.compile(r"\bMockito\s*\.\s*(?:mock|spy)\s*\(|(?<![.\w])mock\s*\("
                       r"|(?<![.\w])spy\s*\(|@Mock\b|@Spy\b|@MockBean\b"),
    "go": re.compile(r"\bNewMock\w*\s*\(|&Mock\w*\{|\bgomock\s*\.\s*NewController\s*\("
                     r"|\bmockery\b"),
}
DOUBLE_RE["ts"] = DOUBLE_RE["js"]

JS_MODULE_MOCK_RE = re.compile(r"\b(?:jest|vi)\s*\.\s*(?:mock|doMock)\s*\(\s*['\"]([^'\"]+)['\"]")
JS_SPYON_RE = re.compile(r"\b(?:jest|vi)\s*\.\s*spyOn\s*\(\s*([A-Za-z_$][\w$]*)")
JS_IMPORT_RE = re.compile(
    r"import\s+(?:type\s+)?(?:([\w$]+)\s*,\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+)|([\w$]+))?"
    r"\s*from\s*['\"]([^'\"]+)['\"]"
)
JS_REQUIRE_RE = re.compile(r"require\s*\(\s*['\"]([^'\"]+)['\"]\s*\)")
JAVA_PACKAGE_RE = re.compile(r"^\s*package\s+([\w.]+)\s*;", re.M)
JAVA_IMPORT_RE = re.compile(r"^\s*import\s+(?:static\s+)?([\w.]+)\s*;", re.M)
JAVA_MOCK_TARGET_RE = re.compile(r"\b(?:Mockito\s*\.\s*)?(mock|spy)\s*\(\s*([\w.]+)\s*\.\s*class")


def analyse_regex_lang(src: Source, rep: Report, cfg: Config, symbols: Set[str]) -> None:
    lang = src.lang
    blocks = {"js": js_blocks, "ts": js_blocks, "java": java_blocks, "go": go_blocks}[lang](src)
    rep.tests += len(blocks)
    if not blocks:
        rep.add("ST005", src.rel, 1,
                "this file is named like a test file but defines no test",
                "delete it, or move its helpers next to the tests that use them")
        return

    check_skips(src, rep, 1, len(src.lines), SKIP_RE[lang])
    subject_specs, subject_names = _regex_subjects(src)
    _check_module_doubles(src, rep, lang, subject_specs, subject_names)

    setup_lines: Dict[str, Set[str]] = {}
    for block in blocks:
        _analyse_regex_block(src, rep, cfg, block, symbols, subject_names, setup_lines)
    report_repeated_setup(src, rep, setup_lines)


def _regex_subjects(src: Source) -> Tuple[Set[str], Set[str]]:
    """(module specifiers the subject comes from, identifier names of the subject)."""
    specs: Set[str] = set()
    names: Set[str] = set()
    if src.lang in ("js", "ts"):
        for m in JS_IMPORT_RE.finditer(src.raw):
            spec = m.group(5)
            if not spec.startswith((".", "/", "@/", "~/", "src/")):
                continue
            specs.add(spec)
            for group in (m.group(1), m.group(3), m.group(4)):
                if group:
                    names.add(group)
            if m.group(2):
                for part in m.group(2).split(","):
                    ident = part.split(" as ")[-1].strip()
                    if ident:
                        names.add(ident)
        for m in JS_REQUIRE_RE.finditer(src.raw):
            if m.group(1).startswith((".", "/")):
                specs.add(m.group(1))
    elif src.lang == "java":
        stem = Path(src.rel).stem
        base = re.sub(r"(?:Test|Tests|TestCase|IT)$", "", stem)
        if base:
            names.add(base)
    elif src.lang == "go":
        stem = Path(src.rel).stem
        base = re.sub(r"_test$", "", stem)
        if base:
            names.add("".join(p.title() for p in base.split("_")))
    return specs, names


def _check_module_doubles(src: Source, rep: Report, lang: str, subject_specs: Set[str],
                          subject_names: Set[str]) -> None:
    """DB002 / DB003 at file scope."""
    if lang in ("js", "ts"):
        normalised = {_spec_key(s) for s in subject_specs}
        for m in JS_MODULE_MOCK_RE.finditer(src.raw):
            spec = m.group(1)
            line = src.line_of(m.start())
            if not spec.startswith((".", "/", "@/", "~/", "src/")):
                continue
            if _spec_key(spec) in normalised:
                rep.add("DB003", src.rel, line,
                        f"the module under test is mocked: `{fragment(m.group(0))}`",
                        "T8: mocking the module you are testing replaces the subject with "
                        "the test's own expectations")
            else:
                rep.add("DB002", src.rel, line,
                        f"internal module doubled: `{fragment(m.group(0))}`",
                        "T8: double only at a process boundary you own; an internal module "
                        "should be real, or the design should change")
        for m in JS_SPYON_RE.finditer(src.raw):
            if m.group(1) in subject_names:
                rep.add("DB003", src.rel, src.line_of(m.start()),
                        f"the subject under test is spied on: `{fragment(m.group(0))}`",
                        "T8: a spied subject measures the spy; construct the real object")
    elif lang == "java":
        package = JAVA_PACKAGE_RE.search(src.raw)
        own_root = package.group(1).split(".")[0] if package else ""
        imports = {i.rsplit(".", 1)[-1]: i for i in JAVA_IMPORT_RE.findall(src.raw)}
        for m in JAVA_MOCK_TARGET_RE.finditer(src.norm if False else src.raw):
            target = m.group(2).split(".")[-1]
            line = src.line_of(m.start())
            if target in subject_names:
                rep.add("DB003", src.rel, line,
                        f"the subject under test is doubled: `{fragment(m.group(0))}`",
                        "T8: a mocked subject measures the mock; construct the real object "
                        "and double only what it talks to")
                continue
            origin = imports.get(target)
            same_tree = origin is None or (own_root and origin.startswith(own_root + "."))
            if same_tree:
                rep.add("DB002", src.rel, line,
                        f"internal collaborator doubled: `{fragment(m.group(0))}`",
                        "T8: `" + fragment(target, 30) + "` lives in this package tree — "
                        "use the real object or an in-memory fake")


def _spec_key(spec: str) -> str:
    return re.sub(r"\.(?:ts|tsx|js|jsx|mjs|cjs)$", "", spec.split("/")[-1])


def _analyse_regex_block(src: Source, rep: Report, cfg: Config, block: Block,
                         symbols: Set[str], subject_names: Set[str],
                         setup_lines: Dict[str, Set[str]]) -> None:
    lang = src.lang
    label = f"test `{block.name}`"
    region = src.norm[block.start:block.end]
    raw_region = src.raw[block.start:block.end]

    scan_determinism(src, rep, block.start, block.end, label)
    check_test_name(src, rep, block.name, block.first_line, symbols)

    length = block.last_line - block.first_line
    if length > cfg.max_test_lines:
        rep.add("ST002", src.rel, block.first_line,
                f"{label} is {length} lines long (limit {cfg.max_test_lines})",
                "T12: extract the setup into a builder; a test long enough to scroll is a "
                "test whose subject is its own setup")

    assertions = list(ASSERT_RE[lang].finditer(region))
    go_error_checks = _go_error_assertions(src, rep, block, label) if lang == "go" else 0
    total_assertions = len(assertions) + go_error_checks
    skipped = bool(SKIP_RE[lang].search(src.raw[block.start:block.end])) or \
        bool(SKIP_RE[lang].search(src.line_text(block.first_line)))

    if total_assertions == 0 and not skipped:
        rep.add("AS001", src.rel, block.first_line,
                f"{label} contains no assertion",
                "T12: a test with no assertion only proves the code does not throw — state "
                "the expected outcome, or delete the test")
    else:
        for m in VACUOUS_RE.finditer(raw_region):
            rep.add("AS002", src.rel, src.line_of(block.start + m.start()),
                    f"assertion cannot fail: `{fragment(m.group(0))}`",
                    "T7: assert the specified outcome; an assertion that holds for every "
                    "implementation documents nothing")
        nullity = len(list(NULLITY_RE[lang].finditer(region)))
        snapshots = len(list(SNAPSHOT_RE.finditer(region)))
        if total_assertions and nullity >= total_assertions:
            rep.add("AS005", src.rel, block.first_line,
                    f"{label} asserts only that a value exists, never what it is",
                    "T7: assert the specified value; a truthiness check passes for every "
                    "wrong answer that is not null")
        if total_assertions and snapshots >= total_assertions:
            rep.add("AS006", src.rel, block.first_line,
                    f"{label} relies solely on a snapshot comparison",
                    "T7: a snapshot pins everything and specifies nothing; assert "
                    "explicitly on the part of the output the behaviour is about")
        _check_regex_tautology(src, rep, block, lang, label)

    _check_regex_doubles(src, rep, cfg, block, label)
    _check_regex_control_flow(src, rep, block, lang, label)
    _check_regex_acts(src, rep, block, lang, subject_names, label)

    for offset, text in _block_lines(src, block):
        stripped = text.strip()
        if len(stripped) < 20 or ASSERT_RE[lang].search(stripped):
            continue
        if stripped.startswith(("//", "/*", "*", "}", "{", "import", "package")):
            continue
        setup_lines.setdefault(stripped, set()).add(block.name)


def _block_lines(src: Source, block: Block) -> List[Tuple[int, str]]:
    return [(n, src.line_text(n)) for n in range(block.first_line, block.last_line + 1)]


def _go_error_assertions(src: Source, rep: Report, block: Block, label: str) -> int:
    """Count Go `if ... { t.Error }` checks, and flag the ones with an empty body (AS002)."""
    count = 0
    region = src.norm[block.start:block.end]
    for m in re.finditer(r"\bif\s+[^\n{]*\{", region):
        open_index = block.start + m.end() - 1
        close = brace_match(src.norm, open_index)
        body = src.norm[open_index:close]
        if re.search(r"\bt\s*\.\s*(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow|Skip)\s*\(", body):
            count += 1
            continue
        if re.search(r"\berr\s*!=\s*nil\b", m.group(0)) and not re.search(
            r"\breturn\b|\bpanic\s*\(|\bt\s*\.", body
        ):
            rep.add("AS002", src.rel, src.line_of(block.start + m.start()),
                    f"error checked but never reported: `{fragment(m.group(0))}`",
                    "T7: an `if err != nil` block with no `t.Error`/`t.Fatal` swallows the "
                    "failure — the test passes whatever happens")
    return count


def _check_regex_tautology(src: Source, rep: Report, block: Block, lang: str,
                           label: str) -> None:
    """AS003 for regex languages."""
    call_re = re.compile(r"\b([A-Za-z_$][\w$]*)\s*\(")
    assigned: Dict[str, List[Tuple[str, int]]] = {}
    assert_lines: List[Tuple[int, str]] = []

    for number, text in _block_lines(src, block):
        for m in re.finditer(r"\b(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*:?=\s*"
                             r"(?:await\s+)?(?:[\w$]+\s*\.\s*)?([A-Za-z_$][\w$]*)\s*\(", text):
            callee = m.group(2)
            if callee.lower() in MATCHER_NAMES or callee in BUILTIN_CALLS:
                continue
            assigned.setdefault(callee, []).append((m.group(1), number))
        if not ASSERT_RE[lang].search(text):
            continue
        assert_lines.append((number, text))
        counts: Dict[str, int] = {}
        for m in call_re.finditer(text):
            name = m.group(1)
            if name.lower() in MATCHER_NAMES or name in BUILTIN_CALLS:
                continue
            counts[name] = counts.get(name, 0) + 1
        for name, hits in sorted(counts.items()):
            if hits >= 2:
                rep.add("AS003", src.rel, number,
                        f"expected value comes from the code under test — `{fragment(name, 30)}` "
                        f"appears on both sides of: `{fragment(text.strip())}`",
                        "T7: take the expected value from the specification or a hand "
                        "calculation; this asserts the code equals itself")
                return

    for callee, uses in sorted(assigned.items()):
        if len(uses) < 2:
            continue
        variables = {v for v, _ in uses}
        if len(variables) < 2:
            continue
        for number, text in assert_lines:
            if sum(1 for v in variables if re.search(rf"\b{re.escape(v)}\b", text)) >= 2:
                rep.add("AS003", src.rel, number,
                        f"expected and actual are both produced by `{fragment(callee, 30)}`: "
                        f"`{fragment(text.strip())}`",
                        "T7: the expected value must come from the specification, not from "
                        "a second call to the subject")
                return


def _check_regex_doubles(src: Source, rep: Report, cfg: Config, block: Block,
                         label: str) -> None:
    doubles = list(DOUBLE_RE[src.lang].finditer(src.norm[block.start:block.end]))
    if len(doubles) > cfg.max_mocks:
        rep.add("DB001", src.rel, block.first_line,
                f"{label} creates {len(doubles)} doubles (limit {cfg.max_mocks})",
                "T8: a unit that needs this many doubles has too many collaborators — the "
                "test is reporting a design problem")


CATCH_RE = re.compile(r"\bcatch\s*(?:\([^)]*\))?\s*\{")
RECOVER_RE = re.compile(r"\bfmt\s*\.\s*Print|\_\s*=\s*err\b")


def _check_regex_control_flow(src: Source, rep: Report, block: Block, lang: str,
                              label: str) -> None:
    """DS004 and DS005 for regex languages."""
    region = src.norm[block.start:block.end]
    for m in re.finditer(r"\b(if|for|while|switch)\s*[\(\s]", region):
        keyword = m.group(1)
        line = src.line_of(block.start + m.start())
        text = src.line_text(line)
        if lang == "go" and keyword == "if":
            tail = "\n".join(src.line_text(n) for n in range(line, min(line + 4, block.last_line + 1)))
            if "err" in text or re.search(r"\bt\s*\.\s*(?:Error|Fatal)", tail):
                continue
        rep.add("DS004", src.rel, line,
                f"{label} branches on `{keyword}`: `{fragment(text.strip())}`",
                "T12: a branch in a test means one path is never exercised and nobody knows "
                "which — split it into two tests or parametrise")

    for m in CATCH_RE.finditer(region):
        open_index = block.start + m.end() - 1
        close = brace_match(src.norm, open_index)
        body = src.norm[open_index:close]
        if re.search(r"\bthrow\b|\bexpect\s*\(|\bassert\w*\s*\(|\bfail\s*\(|\bt\s*\.\s*(?:Error|Fatal)",
                     body):
            continue
        rep.add("DS005", src.rel, src.line_of(block.start + m.start()),
                f"{label} catches and discards a failure: `{fragment(m.group(0))}`",
                "T12: a swallowed assertion error is a test that always passes — rethrow, "
                "or assert on the thrown error explicitly")


def _check_regex_acts(src: Source, rep: Report, block: Block, lang: str,
                      subject_names: Set[str], label: str) -> None:
    """ST003 for regex languages."""
    if not subject_names:
        return
    subject_call = re.compile(
        r"\b(?:" + "|".join(re.escape(n) for n in sorted(subject_names)) + r")\s*[\(.]"
    )
    seen_act = False
    seen_assert = False
    for number, text in _block_lines(src, block):
        is_assert = bool(ASSERT_RE[lang].search(text))
        is_act = bool(subject_call.search(text)) and not is_assert
        if is_assert and seen_act:
            seen_assert = True
            continue
        if is_act:
            if seen_assert:
                rep.add("ST003", src.rel, number,
                        f"{label} acts again after asserting: `{fragment(text.strip())}`",
                        "T12: two acts are two tests wearing one name — on failure you "
                        "cannot tell which call was wrong")
                return
            seen_act = True


# --------------------------------------------------------------------------- #
# Discovery
# --------------------------------------------------------------------------- #

TEST_NAME_RE = re.compile(
    r"(?:^|/)(?:test_[^/]+\.py|[^/]+_test\.py)$"
    r"|(?:^|/)[^/]+[._](?:test|spec)\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$"
    r"|(?:^|/)[^/]+(?:Test|Tests|TestCase|IT)\.(?:java|kt)$"
    r"|(?:^|/)[^/]+_test\.go$"
)
TEST_DIR_RE = re.compile(r"(?:^|/)(?:tests?|spec|specs|__tests__|testing)(?:/|$)")
TEST_BODY_RE = re.compile(
    r"^\s*(?:async\s+)?def\s+test\w*\s*\(|\b(?:it|test|describe)\s*\(|@Test\b"
    r"|func\s+Test\w*\s*\(", re.M,
)


def is_test_file(rel: str, lang: str, text: Optional[str]) -> bool:
    posix = rel.replace(os.sep, "/")
    if TEST_NAME_RE.search(posix):
        return True
    if TEST_DIR_RE.search(posix) and text is not None:
        return bool(TEST_BODY_RE.search(text))
    return False


def read_text(path: Path) -> Optional[str]:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in data[:4096]:
        return None
    for encoding in ("utf-8", "utf-8-sig", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return None


def walk_files(root: Path, limit: int = 20000) -> List[Path]:
    if root.is_file():
        return [root]
    found: List[Path] = []
    for current, dirs, files in os.walk(root):
        dirs[:] = sorted(
            d for d in dirs
            if d in (".github", ".circleci")
            or (d not in SKIP_DIRS and not d.startswith("."))
        )
        for name in sorted(files):
            path = Path(current) / name
            if path.suffix in EXT_LANG:
                found.append(path)
                if len(found) >= limit:
                    return found
    return found


def project_root(root: Path) -> Path:
    start = root if root.is_dir() else root.parent
    current = start.resolve()
    for _ in range(5):
        if any((current / marker).exists() for marker in PROJECT_MARKERS):
            return current
        if current.parent == current:
            break
        current = current.parent
    return start.resolve()


SYMBOL_RES = {
    "py": re.compile(r"^\s*(?:async\s+)?def\s+(\w+)|^\s*class\s+(\w+)", re.M),
    "ts": re.compile(r"\bfunction\s+(\w+)|\bclass\s+(\w+)"
                     r"|\b(?:const|let|var)\s+(\w+)\s*[:=]\s*(?:async\s*)?(?:\(|function)", re.M),
    "java": re.compile(r"\bclass\s+(\w+)|\b(?:public|protected|private)\s+"
                       r"(?:static\s+)?(?:final\s+)?[\w<>\[\], ]+?\s+(\w+)\s*\(", re.M),
    "go": re.compile(r"^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\(|^type\s+(\w+)\s", re.M),
}
SYMBOL_RES["js"] = SYMBOL_RES["ts"]


def build_symbol_index(paths: Sequence[Path], root: Path, langs: Sequence[str]) -> Set[str]:
    symbols: Set[str] = set()
    for path in paths:
        lang = EXT_LANG.get(path.suffix)
        if lang is None or lang not in langs:
            continue
        try:
            rel = str(path.relative_to(root))
        except ValueError:
            rel = str(path)
        text = read_text(path)
        if text is None:
            continue
        if is_test_file(rel, lang, text):
            continue
        for match in SYMBOL_RES[lang].finditer(text):
            for group in match.groups():
                if group and len(group) >= 3:
                    symbols.add(normalise_symbol(group))
    symbols.discard("")
    return symbols


# --------------------------------------------------------------------------- #
# Project configuration checks (CF001-CF005)
# --------------------------------------------------------------------------- #

CONFIG_FILENAMES = (
    "pyproject.toml", "setup.cfg", "setup.py", "tox.ini", "pytest.ini", ".coveragerc",
    "package.json", "jest.config.js", "jest.config.ts", "jest.config.mjs",
    "jest.config.cjs", "jest.config.json", "vitest.config.ts", "vitest.config.js",
    "vite.config.ts", "vite.config.js", ".nycrc", ".nycrc.json", "nyc.config.js",
    "codecov.yml", ".codecov.yml", "pom.xml", "build.gradle", "build.gradle.kts",
    "Makefile", "makefile", "justfile", "Taskfile.yml", "go.mod", "sonar-project.properties",
    "stryker.conf.json", "stryker.conf.js", "stryker.conf.mjs", "stryker.config.json",
    "mutmut_config.py", ".mutmut-config", "karma.conf.js", "Jenkinsfile",
    ".gitlab-ci.yml", "azure-pipelines.yml", ".mocharc.json", ".mocharc.yml",
)
CI_GLOBS = (".github/workflows/*.yml", ".github/workflows/*.yaml", ".circleci/config.yml")

COVERAGE_RE = re.compile(
    r"\[tool\.coverage|\[coverage:|--cov\b|\bcoverage\b|\bnyc\b|\bc8\b|jacoco|JaCoCo"
    r"|-coverprofile|collectCoverage|coverageThreshold|coverageDirectory|karma-coverage"
    r"|codecov|coveralls|cobertura", re.I,
)
THRESHOLD_RES = (
    re.compile(r"fail[_-]under\s*[=:]\s*(\d+(?:\.\d+)?)", re.I),
    re.compile(r"--cov-fail-under[=\s]+(\d+)", re.I),
    re.compile(r"[\"']?(?:branches|statements|lines|functions)[\"']?\s*:\s*(\d+(?:\.\d+)?)"),
    re.compile(r"minimum\s*=\s*[\"']?(0?\.\d+|\d+)", re.I),
    re.compile(r"<minimum>\s*(0?\.\d+|\d+)\s*</minimum>", re.I),
)
MUTATION_RE = re.compile(
    r"\bmutmut\b|\bstryker\b|\bpitest\b|org\.pitest|cosmic[-_]ray|go-mutesting|gremlins"
    r"|mutation[-_ ]?test|\bmull\b|\bmutant\b|@stryker-mutator", re.I,
)
MASKING_RES = (
    (re.compile(r"--passWithNoTests"), "--passWithNoTests"),
    (re.compile(r"\|\|\s*true"), "|| true"),
    (re.compile(r"continue-on-error\s*:\s*true"), "continue-on-error: true"),
    (re.compile(r"\bpytest\b[^\n]*\s-k\s+[\"'][^\"']+[\"']"), "committed -k filter"),
    (re.compile(r"\bgo\s+test\b[^\n]*\s-run\s+\S+"), "committed -run filter"),
    (re.compile(r"--exitcode[=\s]+0|\bset\s+\+e\b"), "exit code discarded"),
)
SPLIT_RE = re.compile(
    r"\bmarkers\s*=|\bmarkers\s*:|-m\s+[\"']?not\s|\bpytest\.mark\.(?:integration|slow|e2e)"
    r"|test:unit|test:integration|test:e2e|unit-tests|integration-tests|integrationTest"
    r"|//go:build\s+(?:integration|e2e)|\+build\s+integration|testPathIgnorePatterns"
    r"|\bprojects\s*:|--testPathPattern|\btags\s*=\s*[\"']integration", re.I,
)


def collect_config_text(proot: Path) -> List[Tuple[str, str]]:
    blobs: List[Tuple[str, str]] = []
    for name in CONFIG_FILENAMES:
        path = proot / name
        if path.is_file():
            text = read_text(path)
            if text is not None:
                blobs.append((name, text))
    for pattern in CI_GLOBS:
        for path in sorted(proot.glob(pattern)):
            text = read_text(path)
            if text is not None:
                blobs.append((str(path.relative_to(proot)), text))
    return blobs


def check_project_config(rep: Report, proot: Path, root: Path, cfg: Config,
                         test_files: Sequence[Path]) -> None:
    blobs = collect_config_text(proot)
    joined = "\n".join(text for _, text in blobs)
    try:
        relative = os.path.relpath(proot, root if root.is_dir() else root.parent)
    except (ValueError, OSError):
        relative = str(proot)
    if relative in (".", ""):
        marker = "<project>"
    elif relative.startswith(".."):
        marker = f"<project:{proot.name}>"
    else:
        marker = f"<project:{relative}>"

    has_coveragerc = (proot / ".coveragerc").is_file()
    if not (has_coveragerc or COVERAGE_RE.search(joined)):
        rep.add("CF001", marker, 1,
                f"no coverage configuration found under `{fragment(str(proot))}`",
                "T11: coverage is a floor detector — without it you cannot tell code that "
                "is deliberately untested from code nobody remembered")

    best: Optional[float] = None
    for name, text in blobs:
        if "stryker" in name.lower():
            continue
        if not COVERAGE_RE.search(text) and name != ".coveragerc":
            continue
        for pattern in THRESHOLD_RES:
            for match in pattern.finditer(text):
                try:
                    value = float(match.group(1))
                except ValueError:
                    continue
                if 0 < value <= 1:
                    value *= 100
                best = value if best is None else max(best, value)
    if best is None:
        rep.add("CF002", marker, 1,
                "no coverage threshold is configured anywhere in the project",
                f"T11: set a floor you actually defend (this harness expects at least "
                f"{cfg.coverage_floor}%) and gate it on changed lines, not on the total")
    elif best < cfg.coverage_floor:
        rep.add("CF002", marker, 1,
                f"coverage threshold is {best:g}%, below the floor of {cfg.coverage_floor}%",
                "T11: either raise it or write down in TEST-STRATEGY.md §5 why this number "
                "is the honest one for this codebase")

    if not MUTATION_RE.search(joined):
        rep.add("CF003", marker, 1,
                "no mutation-testing configuration found in the project",
                "T11: coverage says a line ran; mutation score says an assertion noticed. "
                "Start with the domain core on a nightly cadence, not the whole repo")

    for name, text in blobs:
        lowered = name.lower()
        is_ci = ("workflow" in lowered or lowered.endswith((".yml", ".yaml"))
                 or "jenkinsfile" in lowered or "makefile" in lowered
                 or lowered == "package.json" or "taskfile" in lowered
                 or lowered == "justfile")
        if not is_ci:
            continue
        lines = text.splitlines()
        for pattern, label in MASKING_RES:
            for match in pattern.finditer(text):
                line_no = text.count("\n", 0, match.start()) + 1
                window = "\n".join(lines[max(0, line_no - 6):line_no + 5]).lower()
                if "test" not in window:
                    continue
                rep.add("CF004", name, line_no,
                        f"test step masks failure with `{label}`: "
                        f"`{fragment(lines[line_no - 1].strip() if line_no <= len(lines) else label)}`",
                        "T10: a green build that cannot go red is not a gate — remove the "
                        "flag and fix what it was hiding")
                break

    split_dirs = _has_level_directories(test_files, root)
    if not (split_dirs or SPLIT_RE.search(joined)):
        rep.add("CF005", marker, 1,
                "no separation between fast and slow tests (no markers, no unit/integration "
                "split, no build tags)",
                "T14: the inner loop needs a suite that finishes in seconds; without a split "
                "the whole suite becomes the inner loop and the discipline quietly dies")


def _has_level_directories(test_files: Sequence[Path], root: Path) -> bool:
    names: Set[str] = set()
    for path in test_files:
        for part in path.parts:
            names.add(part.lower())
    fast = {"unit", "unittests", "unit_tests"}
    slow = {"integration", "e2e", "acceptance", "system", "functional", "contract"}
    return bool(names & fast) and bool(names & slow)


# --------------------------------------------------------------------------- #
# Driver
# --------------------------------------------------------------------------- #


def audit(root: Path, cfg: Config, langs: Sequence[str]) -> Tuple[Report, Optional[str]]:
    rep = Report()
    all_paths = walk_files(root)
    base = root if root.is_dir() else root.parent
    proot = project_root(root)

    sources: List[Source] = []
    for path in sorted(all_paths):
        lang = EXT_LANG.get(path.suffix)
        if lang is None or lang not in langs:
            continue
        try:
            rel = str(path.relative_to(base))
        except ValueError:
            rel = str(path)
        text = read_text(path)
        if text is None:
            if TEST_NAME_RE.search(rel.replace(os.sep, "/")):
                rep.add("HR001", rel, 1, "file is not readable as text; skipped",
                        "exclude binary fixtures from the test tree, or point the audit at "
                        "the directory that holds the tests")
            continue
        if not is_test_file(rel, lang, text):
            continue
        sources.append(Source(path, rel.replace(os.sep, "/"), lang, text))

    if not sources:
        return rep, "no test files found"

    rep.files = len(sources)
    symbol_paths = walk_files(proot) if proot != root or root.is_dir() else all_paths
    symbols = build_symbol_index(symbol_paths, proot, langs)

    for src in sources:
        scan_commented_out_code(src, rep)
        if src.lang == "py":
            analyse_python(src, rep, cfg, symbols)
        else:
            analyse_regex_lang(src, rep, cfg, symbols)

    check_project_config(rep, proot, base, cfg, [s.path for s in sources])
    return rep, None


def filter_findings(findings: Sequence[Finding], only: Optional[str],
                    skip: Optional[str]) -> List[Finding]:
    keep_groups = {g.strip().lower() for g in only.split(",") if g.strip()} if only else set()
    drop_ids = {i.strip().upper() for i in skip.split(",") if i.strip()} if skip else set()
    out: List[Finding] = []
    for finding in findings:
        if keep_groups and finding.group not in keep_groups:
            continue
        if drop_ids and (finding.check in drop_ids or finding.group.upper() in drop_ids):
            continue
        out.append(finding)
    return sorted(out, key=lambda f: (f.path, f.line, f.check, f.message))


def render_text(findings: Sequence[Finding], rep: Report, root: str, threshold: int) -> str:
    lines: List[str] = [f"audit_tests.py {VERSION} — {root}", ""]
    counts = {"error": 0, "warn": 0, "info": 0}
    for finding in findings:
        counts[finding.severity] += 1

    if not findings:
        lines.append("No findings. Every mechanical check passed.")
        lines.append("")
        lines.append("This is a floor, not a ceiling. The harness cannot tell you whether the")
        lines.append("expected values came from the specification, whether each test would fail")
        lines.append("if the production change were reverted, or whether the suite tests the")
        lines.append("behaviour anyone asked for. Read TEST-REVIEW.checklist.md from here.")
    else:
        current = None
        for finding in findings:
            if finding.path != current:
                if current is not None:
                    lines.append("")
                current = finding.path
            lines.append(
                f"{finding.path}:{finding.line}  {SEVERITY_LABEL[finding.severity]}  "
                f"{finding.check}  {finding.message}"
            )
            if finding.hint:
                lines.append(f"    → {finding.hint}")
        lines.append("")

    lines.append("-" * 72)
    lines.append(f"{rep.files} test file(s), {rep.tests} test(s) scanned")
    lines.append(
        f"{counts['error']} error, {counts['warn']} warn, {counts['info']} info"
    )
    gate = [s for s, v in SEVERITY_ORDER.items() if v >= threshold]
    gate_text = ", ".join(sorted(gate, key=lambda s: -SEVERITY_ORDER[s])) or "nothing"
    lines.append(f"failing threshold: {gate_text}")
    return "\n".join(lines)


def render_check_list() -> str:
    lines = [f"audit_tests.py {VERSION} — checks", ""]
    for group in GROUPS:
        members = [(cid, spec) for cid, spec in CHECKS.items() if spec["group"] == group]
        if not members:
            continue
        lines.append(f"{group}")
        for cid, spec in sorted(members):
            lines.append(f"  {cid:<7} {spec['sev']:<6} {spec['inv']:<4} {spec['title']}")
        lines.append("")
    lines.append(f"{len(CHECKS)} checks in {len(GROUPS)} groups.")
    lines.append("Filter with --only <group,...> and --skip <ID,...>.")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="audit_tests.py",
        description="Audit a test suite against the tdd-expert invariants (T1-T14).",
    )
    parser.add_argument("root", nargs="?", help="test directory, repository root, or one file")
    parser.add_argument("--json", action="store_true", dest="as_json",
                        help="emit findings as JSON for CI consumption")
    parser.add_argument("--only", help=f"comma-separated groups to keep: {', '.join(GROUPS)}")
    parser.add_argument("--skip", help="comma-separated check ids to drop, e.g. ST004,DS004")
    parser.add_argument("--fail-on", choices=("error", "warn", "info", "never"),
                        default="error", help="lowest severity that fails the run")
    parser.add_argument("--list-checks", action="store_true",
                        help="print the check catalogue and exit")
    parser.add_argument("--version", action="store_true", help="print the version and exit")
    parser.add_argument("--lang", help=f"comma-separated languages to scan "
                                       f"({', '.join(ALL_LANGS)}); default: autodetect")
    parser.add_argument("--max-mocks", type=int, default=DEFAULT_MAX_MOCKS,
                        help=f"doubles allowed in one test (default {DEFAULT_MAX_MOCKS})")
    parser.add_argument("--max-test-lines", type=int, default=DEFAULT_MAX_TEST_LINES,
                        help=f"lines allowed in one test (default {DEFAULT_MAX_TEST_LINES})")
    parser.add_argument("--coverage-floor", type=int, default=DEFAULT_COVERAGE_FLOOR,
                        help=f"minimum acceptable coverage threshold "
                             f"(default {DEFAULT_COVERAGE_FLOOR})")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    if args.version:
        print(VERSION)
        return 0
    if args.list_checks:
        print(render_check_list())
        return 0
    if not args.root:
        print("audit_tests.py: a path is required (or --list-checks)", file=sys.stderr)
        return 2

    if args.only:
        unknown = {g.strip().lower() for g in args.only.split(",") if g.strip()} - set(GROUPS)
        if unknown:
            print(f"audit_tests.py: unknown group(s): {', '.join(sorted(unknown))}",
                  file=sys.stderr)
            return 2
    if args.lang:
        langs = [l.strip().lower() for l in args.lang.split(",") if l.strip()]
        unknown_langs = set(langs) - set(ALL_LANGS)
        if unknown_langs:
            print(f"audit_tests.py: unknown language(s): {', '.join(sorted(unknown_langs))}",
                  file=sys.stderr)
            return 2
    else:
        langs = list(ALL_LANGS)

    root = Path(args.root)
    if not root.exists():
        print(f"audit_tests.py: no such file or directory: {root}", file=sys.stderr)
        return 2

    cfg = Config(max_mocks=args.max_mocks, max_test_lines=args.max_test_lines,
                 coverage_floor=args.coverage_floor)
    try:
        rep, failure = audit(root, cfg, langs)
    except OSError as exc:
        print(f"audit_tests.py: {exc}", file=sys.stderr)
        return 2

    if failure:
        print(f"audit_tests.py: {failure} under {root}", file=sys.stderr)
        return 2

    findings = filter_findings(rep.findings, args.only, args.skip)
    threshold = SEVERITY_ORDER.get(args.fail_on, 99) if args.fail_on != "never" else 99

    if args.as_json:
        payload = {
            "version": VERSION,
            "root": str(root),
            "summary": {
                "error": sum(1 for f in findings if f.severity == "error"),
                "warn": sum(1 for f in findings if f.severity == "warn"),
                "info": sum(1 for f in findings if f.severity == "info"),
                "files": rep.files,
                "tests": rep.tests,
            },
            "findings": [f.as_dict() for f in findings],
        }
        print(json.dumps(payload, indent=2, sort_keys=False))
    else:
        print(render_text(findings, rep, str(root), threshold))

    failing = sum(1 for f in findings if SEVERITY_ORDER[f.severity] >= threshold)
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
