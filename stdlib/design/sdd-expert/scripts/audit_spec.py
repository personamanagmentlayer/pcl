#!/usr/bin/env python3
"""
audit_spec.py — executable audit harness for the sdd-expert skill.

Checks spec artefacts against the mechanically decidable invariants (S1-S14) from SKILL.md.
Standard library only. No network. No dependencies.

    python audit_spec.py specs/
    python audit_spec.py specs/042-invoice-export --json --fail-on error
    python audit_spec.py specs/ --only requirements,traceability
    python audit_spec.py --list-checks

Exit codes:
    0  no finding at or above --fail-on (default: error)
    1  at least one finding at or above --fail-on
    2  usage error, unreadable input, or no spec files found

The harness decides only what a machine can decide. A clean run means nothing is
mechanically wrong; it does not mean the spec is right, the scope is sane, or that
anybody wants the thing. Use assets/SPEC-REVIEW.checklist.md for the rest.

JSON output schema (stable):

    {
      "version": "1.0.0",
      "root": "<path audited>",
      "summary": {"error": n, "warn": n, "info": n, "files": n},
      "findings": [
        {"check": "RQ005", "severity": "error", "group": "requirements",
         "invariant": "S3", "file": "spec.md", "line": 41,
         "message": "...", "hint": "..."}
      ]
    }

"files" counts the artefact files inspected, not the files carrying findings.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, Iterator, List, Optional, Sequence, Set, Tuple

VERSION = "1.0.0"

SEVERITY_ORDER: Dict[str, int] = {"info": 1, "warn": 2, "error": 3}

# Cap per check per spec folder, so one systemic mistake cannot bury the rest.
MAX_FINDINGS_PER_CHECK = 20

# --------------------------------------------------------------------------- #
# Check catalogue — the documentation of what this harness decides
# --------------------------------------------------------------------------- #

CHECKS: Dict[str, Dict[str, str]] = {
    # -- structure ---------------------------------------------------------- #
    "ST001": {"group": "structure", "inv": "S1", "sev": "error",
              "title": "spec.md is missing a required section"},
    "ST002": {"group": "structure", "inv": "S1", "sev": "warn",
              "title": "Spec folder is not named NNN-kebab-slug"},
    "ST003": {"group": "structure", "inv": "S6", "sev": "error",
              "title": "plan.md exists without a spec.md"},
    "ST004": {"group": "structure", "inv": "S6", "sev": "error",
              "title": "tasks.md exists without a plan.md"},
    "ST005": {"group": "structure", "inv": "S12", "sev": "warn",
              "title": "Spec metadata block is missing Owner, Status or a date"},
    "ST006": {"group": "structure", "inv": "S13", "sev": "warn",
              "title": "plan.md references contracts/ but the folder is absent or empty"},
    "IO001": {"group": "structure", "inv": "S12", "sev": "info",
              "title": "An artefact file could not be read or parsed"},

    # -- requirements ------------------------------------------------------- #
    "RQ001": {"group": "requirements", "inv": "S3", "sev": "error",
              "title": "Requirement carries no FR-### / NFR-### identifier"},
    "RQ002": {"group": "requirements", "inv": "S3", "sev": "error",
              "title": "Requirement identifier is defined more than once"},
    "RQ003": {"group": "requirements", "inv": "S3", "sev": "warn",
              "title": "Requirement contains no binding modal (shall / MUST)"},
    "RQ004": {"group": "requirements", "inv": "S3", "sev": "warn",
              "title": "Requirement is not singular — it states two behaviours"},
    "RQ005": {"group": "requirements", "inv": "S3", "sev": "error",
              "title": "Requirement uses vague, unverifiable wording"},
    "RQ006": {"group": "requirements", "inv": "S2", "sev": "error",
              "title": "spec.md leaks implementation detail (HOW, not WHAT)"},
    "RQ007": {"group": "requirements", "inv": "S3", "sev": "warn",
              "title": "Requirement is longer than 40 words"},
    "RQ008": {"group": "requirements", "inv": "S3", "sev": "warn",
              "title": "Requirement uses should / will / may as its main modal"},
    "RQ009": {"group": "requirements", "inv": "S4", "sev": "error",
              "title": "spec.md contains TBD / TODO / ??? / FIXME"},
    "RQ010": {"group": "requirements", "inv": "S3", "sev": "info",
              "title": "Requirement matches none of the five EARS shapes (--ears)"},

    # -- acceptance --------------------------------------------------------- #
    "AC001": {"group": "acceptance", "inv": "S8", "sev": "error",
              "title": "Requirement has no acceptance criterion referencing it"},
    "AC002": {"group": "acceptance", "inv": "S8", "sev": "warn",
              "title": "Acceptance criterion is neither Given/When/Then nor EARS"},
    "AC003": {"group": "acceptance", "inv": "S5", "sev": "error",
              "title": "Success criterion carries no number and unit"},
    "AC004": {"group": "acceptance", "inv": "S5", "sev": "warn",
              "title": "Success criterion names a technology"},
    "AC005": {"group": "acceptance", "inv": "S5", "sev": "warn",
              "title": "Success criterion has no baseline or no instrument"},

    # -- clarification ------------------------------------------------------ #
    "CL001": {"group": "clarification", "inv": "S6", "sev": "error",
              "title": "Unresolved [NEEDS CLARIFICATION] while plan.md exists"},
    "CL002": {"group": "clarification", "inv": "S4", "sev": "warn",
              "title": "[NEEDS CLARIFICATION] carries no question text"},
    "CL003": {"group": "clarification", "inv": "S4", "sev": "info",
              "title": "More than five open clarifications in one spec"},

    # -- traceability ------------------------------------------------------- #
    "TR001": {"group": "traceability", "inv": "S7", "sev": "error",
              "title": "Requirement is referenced by no task"},
    "TR002": {"group": "traceability", "inv": "S7", "sev": "error",
              "title": "Task references no requirement"},
    "TR003": {"group": "traceability", "inv": "S7", "sev": "error",
              "title": "Task references a requirement identifier the spec does not define"},
    "TR004": {"group": "traceability", "inv": "S7", "sev": "error",
              "title": "Task identifier is defined more than once"},
    "TR005": {"group": "traceability", "inv": "S8", "sev": "warn",
              "title": "Requirement is referenced by no test (--tests)"},
    "TR006": {"group": "traceability", "inv": "S3", "sev": "warn",
              "title": "Withdrawn requirement is still referenced by a live task"},

    # -- plan --------------------------------------------------------------- #
    "PL001": {"group": "plan", "inv": "S9", "sev": "error",
              "title": "plan.md has no Constitution Check section"},
    "PL002": {"group": "plan", "inv": "S9", "sev": "error",
              "title": "Constitution violation with no Complexity Tracking entry"},
    "PL003": {"group": "plan", "inv": "S9", "sev": "warn",
              "title": "Complexity Tracking entry has no owner or no expiry"},
    "PL004": {"group": "plan", "inv": "S7", "sev": "error",
              "title": "plan.md references a requirement the spec does not define"},
    "PL005": {"group": "plan", "inv": "S13", "sev": "warn",
              "title": "spec.md lists key entities but no data-model.md exists"},

    # -- tasks -------------------------------------------------------------- #
    "TK001": {"group": "tasks", "inv": "S8", "sev": "warn",
              "title": "Task states no verification"},
    "TK002": {"group": "tasks", "inv": "S7", "sev": "error",
              "title": "Two [P] tasks in one wave touch the same file"},
    "TK003": {"group": "tasks", "inv": "S7", "sev": "info",
              "title": "Task lists no file path"},
    "TK004": {"group": "tasks", "inv": "S7", "sev": "info",
              "title": "tasks.md has no waves or ordering markers"},

    # -- governance --------------------------------------------------------- #
    "GV001": {"group": "governance", "inv": "S9", "sev": "warn",
              "title": "No constitution file found"},
    "GV002": {"group": "governance", "inv": "S12", "sev": "warn",
              "title": "Constitution has no Version / Ratified / Last amended metadata"},
    "GV003": {"group": "governance", "inv": "S9", "sev": "info",
              "title": "Constitution article has no Verification clause"},
}

GROUPS: Tuple[str, ...] = (
    "structure", "requirements", "acceptance", "clarification",
    "traceability", "plan", "tasks", "governance",
)

# --------------------------------------------------------------------------- #
# Vocabularies
# --------------------------------------------------------------------------- #

VAGUE_TERMS: Tuple[str, ...] = (
    "fast", "faster", "quick", "quickly", "rapid", "rapidly", "speedy",
    "user-friendly", "user friendly", "friendly", "intuitive", "easy to use",
    "simple to use", "straightforward", "seamless", "seamlessly", "smooth",
    "robust", "efficient", "efficiently", "performant", "scalable", "lightweight",
    "flexible", "modern", "state-of-the-art", "best practice", "best practices",
    "high quality", "high-quality", "appropriate", "appropriately",
    "as appropriate", "as needed", "as required", "as necessary",
    "if possible", "where possible", "if necessary", "when possible",
    "reasonable", "reasonably", "sufficient", "sufficiently", "adequate",
    "adequately", "acceptable", "optimal", "optimally", "minimal", "maximal",
    "timely", "promptly", "etc", "and so on", "and/or", "various", "several",
    "some", "many", "significant", "significantly", "roughly", "approximately",
    "better", "improved", "enhanced", "comprehensive", "as much as possible",
    "to the extent possible", "nice", "good enough",
)

# Technology and implementation tokens that must not appear in spec.md (S2).
TECH_TOKENS: Tuple[str, ...] = (
    # frameworks & runtimes
    "react", "vue", "angular", "svelte", "next.js", "nuxt", "node.js", "nodejs",
    "django", "flask", "fastapi", "rails", "spring", "express", "laravel",
    "dotnet", ".net", "jquery", "bootstrap", "tailwind",
    # languages
    "python", "javascript", "typescript", "golang", "kotlin", "scala", "rust",
    # datastores & infrastructure
    "postgres", "postgresql", "mysql", "mariadb", "mongodb", "sqlite", "oracle db",
    "redis", "memcached", "kafka", "rabbitmq", "sqs", "sns", "elasticsearch",
    "opensearch", "dynamodb", "cassandra", "clickhouse", "snowflake", "bigquery",
    "s3 bucket", "blob storage", "docker", "kubernetes", "k8s", "terraform",
    "helm", "nginx", "apache", "lambda", "serverless", "microservice",
    "microservices", "message queue", "cron job", "crontab",
    # protocols & interface shapes
    "rest", "restful", "graphql", "grpc", "soap", "openapi", "swagger",
    "websocket", "webhook", "endpoint", "endpoints", "api call", "http", "https",
    "url", "uri", "json", "xml", "yaml", "csv parser", "protobuf", "oauth",
    "jwt", "saml", "ldap",
    # storage & code shapes
    "database table", "db table", "foreign key", "primary key", "schema migration",
    "stored procedure", "index", "indices", "cache", "caching", "orm",
    "repository pattern", "singleton", "middleware", "controller", "servlet",
    "npm", "pip install", "maven", "gradle",
)

# Tokens that are only leakage when they stand alone in upper case.
HTTP_VERB_RE = re.compile(r"\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b")
SQL_RE = re.compile(
    r"\b(?:SELECT\s+[\w*]|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|"
    r"CREATE\s+TABLE\b|ALTER\s+TABLE\b|INNER\s+JOIN\b|LEFT\s+JOIN\b)",
    re.I,
)
# Function / method call shapes: doThing(), do_thing(x), Thing.method
CODE_SHAPE_RES: Tuple[re.Pattern, ...] = (
    re.compile(r"\b[a-zA-Z_][a-zA-Z0-9_]*\(\s*\)"),
    re.compile(r"\b[a-z][a-z0-9]*_[a-z0-9_]+\("),
    re.compile(r"\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\("),
    re.compile(r"\b[A-Z][A-Za-z0-9]+\.[a-z][A-Za-z0-9]*\b"),
)
# Backticked identifiers that look like code rather than a domain term or an ID.
BACKTICK_RE = re.compile(r"`([^`]{1,80})`")
CODEY_IDENT_RE = re.compile(
    r"^(?:[a-z][a-z0-9]*_[a-z0-9_]+|[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*|"
    r"[\w/]+\.[a-z]{1,5}|[A-Za-z_][\w]*\.[A-Za-z_][\w.]*)$"
)

VAGUE_RES: Tuple[Tuple[str, re.Pattern], ...] = tuple(
    (term, re.compile(r"(?<![\w-])" + re.escape(term) + r"(?![\w-])", re.I))
    for term in VAGUE_TERMS
)
TECH_RES: Tuple[Tuple[str, re.Pattern], ...] = tuple(
    (term, re.compile(r"(?<![\w.-])" + re.escape(term) + r"(?![\w-])", re.I))
    for term in TECH_TOKENS
)

# Verbs that, after a conjunction, betray a second behaviour in one requirement.
CONJOINED_VERBS: Set[str] = {
    "produce", "produces", "create", "creates", "send", "sends", "store", "stores",
    "notify", "notifies", "display", "displays", "record", "records", "reject",
    "rejects", "return", "returns", "log", "logs", "emit", "emits", "update",
    "updates", "delete", "deletes", "include", "includes", "provide", "provides",
    "allow", "allows", "generate", "generates", "validate", "validates", "persist",
    "persists", "report", "reports", "expose", "exposes", "mark", "marks",
    "calculate", "calculates", "apply", "applies", "retry", "retries", "archive",
    "archives", "export", "exports", "import", "imports", "publish", "publishes",
    "write", "writes", "present", "presents", "prevent", "prevents", "raise",
    "raises", "assign", "assigns", "remove", "removes", "add", "adds", "enable",
    "enables", "disable", "disables", "warn", "warns", "alert", "alerts",
    "archive", "discard", "discards", "retain", "retains", "show", "shows",
}

EARS_SHAPES: Tuple[Tuple[str, re.Pattern], ...] = (
    ("state-driven", re.compile(r"^while\s+.+?,\s*the\s+.+?\s+(?:shall|must)\s+\S", re.I | re.S)),
    ("event-driven", re.compile(r"^when\s+.+?,\s*the\s+.+?\s+(?:shall|must)\s+\S", re.I | re.S)),
    ("unwanted", re.compile(r"^if\s+.+?,\s*then\s+the\s+.+?\s+(?:shall|must)\s+\S", re.I | re.S)),
    ("optional-feature", re.compile(r"^where\s+.+?,\s*the\s+.+?\s+(?:shall|must)\s+\S", re.I | re.S)),
    ("ubiquitous", re.compile(r"^the\s+.+?\s+(?:shall|must)\s+\S", re.I | re.S)),
)

FR_ID_RE = re.compile(r"\b((?:FR|NFR)-\d{2,})\b")
AC_ID_RE = re.compile(r"\b(AC-\d+\.\d+)\b")
SC_ID_RE = re.compile(r"\b(SC-\d{2,})\b")
TASK_ID_RE = re.compile(r"\b(T-\d{2,})\b")
CLARIFY_RE = re.compile(r"\[NEEDS\s+CLARIFICATION\s*(:?)\s*([^\]]*)\]", re.I)
PLACEHOLDER_RE = re.compile(r"\b(TBD|TODO|FIXME)\b|\?\?\?")
DATE_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
NUM_UNIT_RE = re.compile(
    r"(?:[€$£]\s*\d)|(?:\d+(?:[.,]\d+)?\s*(?:%|‰|[A-Za-z][\w/%-]*))"
)
BINDING_RE = re.compile(r"\b(?:shall|must)\b", re.I)
WEAK_MODAL_RE = re.compile(r"\b(?:should|will|may|can|might|could)\b", re.I)
WITHDRAWN_RE = re.compile(r"\b(?:withdrawn|superseded|obsolete|retired)\b", re.I)
PATHISH_RE = re.compile(r"[\w.\-/]+/[\w.\-/]+|\b[\w\-.]+\.[A-Za-z0-9]{1,6}\b")
EMPTY_CELL_VALUES = {"", "-", "--", "—", "–", "n/a", "na", "none", "?", "…", "...", "_"}

SKIP_DIRS = {
    ".git", ".hg", ".svn", "node_modules", ".venv", "venv", "env", "__pycache__",
    ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", "dist", "build",
    "site-packages", ".idea", ".vscode", ".next", "target", "vendor", ".cache",
}
BINARY_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".gif", ".pdf", ".zip", ".gz", ".tar", ".ico",
    ".woff", ".woff2", ".ttf", ".eot", ".mp4", ".mp3", ".so", ".dylib", ".dll",
    ".pyc", ".class", ".jar", ".wasm", ".bin", ".db", ".sqlite",
}

CONSTITUTION_LOCATIONS = (
    Path(".specify") / "memory" / "constitution.md",
    Path("docs") / "constitution.md",
    Path("CONSTITUTION.md"),
    Path("constitution.md"),
    Path(".specify") / "constitution.md",
)

REQUIRED_SPEC_SECTIONS: Tuple[Tuple[str, re.Pattern], ...] = (
    ("Problem / why now", re.compile(r"problem|why\s+now|背景|context\b", re.I)),
    ("Scope", re.compile(r"\bscope\b|non-goal", re.I)),
    ("User stories / acceptance scenarios", re.compile(r"user\s+stor|acceptance\s+scenario", re.I)),
    ("Functional requirements", re.compile(r"functional\s+requirement|^\s*requirements?\s*$", re.I)),
    ("Success criteria", re.compile(r"success\s+criteri|outcome\s+measure", re.I)),
    ("Review & acceptance checklist", re.compile(r"checklist|review\s*&|review\s+and\s+acceptance", re.I)),
)

# --------------------------------------------------------------------------- #
# Findings
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Finding:
    check: str
    severity: str
    group: str
    invariant: str
    file: str
    line: int
    message: str
    hint: str = ""

    def as_dict(self) -> Dict[str, object]:
        return {
            "check": self.check,
            "severity": self.severity,
            "group": self.group,
            "invariant": self.invariant,
            "file": self.file,
            "line": self.line,
            "message": self.message,
            "hint": self.hint,
        }

    def sort_key(self) -> Tuple[str, int, str]:
        return (self.file, self.line, self.check)


class Report:
    """Collects findings and enforces the per-check cap."""

    def __init__(self) -> None:
        self.findings: List[Finding] = []
        self._counts: Dict[str, int] = {}

    def add(self, check: str, file: str, line: int, message: str, hint: str = "") -> None:
        meta = CHECKS[check]
        seen = self._counts.get(check, 0)
        self._counts[check] = seen + 1
        if seen > MAX_FINDINGS_PER_CHECK:
            return
        if seen == MAX_FINDINGS_PER_CHECK:
            message = (f"{MAX_FINDINGS_PER_CHECK}+ occurrences of {check}; "
                       f"further findings suppressed")
            hint = "Fix the pattern, not the instances, then re-run."
        self.findings.append(Finding(
            check=check, severity=meta["sev"], group=meta["group"],
            invariant=meta["inv"], file=file, line=line,
            message=message, hint=hint,
        ))

    def reset_caps(self) -> None:
        """Caps are per spec folder, so a monorepo audit stays informative."""
        self._counts.clear()


# --------------------------------------------------------------------------- #
# Small text helpers
# --------------------------------------------------------------------------- #


def snip(text: str, limit: int = 80) -> str:
    """Collapse whitespace and truncate, so a message stays on one line."""
    flat = re.sub(r"\s+", " ", str(text)).strip()
    if len(flat) <= limit:
        return flat
    return flat[: limit - 1].rstrip() + "…"


def clean_cell(text: str) -> str:
    """Strip markdown noise and template example markers from a table cell."""
    out = text.strip()
    out = re.sub(r"^\*[^*]*example[^*]*\*\s*", "", out, flags=re.I)
    out = re.sub(r"^\*\*(.+?)\*\*$", r"\1", out)
    out = out.replace("`", "")
    out = re.sub(r"^\*(.+)\*$", r"\1", out)
    return out.strip()


def is_empty_cell(text: str) -> bool:
    return clean_cell(text).strip().lower() in EMPTY_CELL_VALUES


def word_count(text: str) -> int:
    return len([w for w in re.split(r"\s+", text.strip()) if w])


def ears_shape(text: str) -> Optional[str]:
    candidate = clean_cell(text).lstrip("*_ ").strip()
    for name, pattern in EARS_SHAPES:
        if pattern.match(candidate):
            return name
    return None


def strip_inline_code(text: str) -> str:
    return BACKTICK_RE.sub(" ", text)


# --------------------------------------------------------------------------- #
# Markdown structure
# --------------------------------------------------------------------------- #

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
TABLE_ROW_RE = re.compile(r"^\s*\|(.*)\|\s*$")
TABLE_SEP_RE = re.compile(r"^\s*\|[\s:|\-]+\|\s*$")
BULLET_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+(.*)$")
BLOCKQUOTE_RE = re.compile(r"^\s*>")


@dataclass
class Section:
    title: str
    level: int
    start: int  # 0-based index of the heading line
    end: int    # exclusive

    def matches(self, pattern: re.Pattern) -> bool:
        return bool(pattern.search(self.title))


@dataclass
class Table:
    header: List[str]
    header_line: int          # 1-based
    rows: List[Tuple[int, List[str]]] = field(default_factory=list)

    def column(self, *names: str) -> Optional[int]:
        """Index of the first header cell matching any of the given names."""
        lowered = [clean_cell(h).lower().strip() for h in self.header]
        for wanted in names:
            for idx, head in enumerate(lowered):
                if head == wanted:
                    return idx
        for wanted in names:
            for idx, head in enumerate(lowered):
                if wanted in head:
                    return idx
        return None

    def cell(self, cells: Sequence[str], idx: Optional[int]) -> str:
        if idx is None or idx >= len(cells):
            return ""
        return cells[idx]


def split_row(line: str) -> List[str]:
    match = TABLE_ROW_RE.match(line)
    if not match:
        return []
    return [c.strip() for c in match.group(1).split("|")]


def split_sections(lines: Sequence[str]) -> List[Section]:
    heads: List[Tuple[int, int, str]] = []
    in_fence = False
    for idx, raw in enumerate(lines):
        if raw.lstrip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = HEADING_RE.match(raw)
        if match:
            heads.append((idx, len(match.group(1)), match.group(2)))
    sections: List[Section] = []
    for pos, (idx, level, title) in enumerate(heads):
        end = len(lines)
        for later_idx, later_level, _ in heads[pos + 1:]:
            if later_level <= level:
                end = later_idx
                break
        sections.append(Section(title=title, level=level, start=idx, end=end))
    return sections


def iter_tables(lines: Sequence[str], start: int = 0, end: Optional[int] = None) -> Iterator[Table]:
    stop = len(lines) if end is None else end
    idx = start
    while idx < stop - 1:
        if TABLE_ROW_RE.match(lines[idx]) and TABLE_SEP_RE.match(lines[idx + 1]):
            table = Table(header=split_row(lines[idx]), header_line=idx + 1)
            cursor = idx + 2
            while cursor < stop and TABLE_ROW_RE.match(lines[cursor]):
                if not TABLE_SEP_RE.match(lines[cursor]):
                    table.rows.append((cursor + 1, split_row(lines[cursor])))
                cursor += 1
            yield table
            idx = cursor
        else:
            idx += 1


def body_lines(lines: Sequence[str]) -> Iterator[Tuple[int, str]]:
    """Yield (1-based line number, text) for lines that are real content.

    Blockquotes are template instructions and HTML comments are notes; neither
    is part of the artefact being audited.
    """
    in_comment = False
    for idx, raw in enumerate(lines):
        text = raw
        if "<!--" in text:
            in_comment = True
        if in_comment:
            if "-->" in text:
                in_comment = False
            continue
        if BLOCKQUOTE_RE.match(text):
            continue
        yield idx + 1, text


# --------------------------------------------------------------------------- #
# Parsed artefacts
# --------------------------------------------------------------------------- #


@dataclass
class Requirement:
    id: str
    text: str
    line: int
    kind: str                      # "FR" or "NFR"
    acs: List[str] = field(default_factory=list)
    withdrawn: bool = False
    row_text: str = ""
    has_target: bool = False


@dataclass
class Criterion:
    id: str
    text: str
    line: int
    gwt_complete: bool = False     # table had Given/When/Then columns, all filled


@dataclass
class SuccessCriterion:
    id: str
    line: int
    row_text: str
    statement: str = ""
    target: str = ""
    baseline: str = ""
    instrument: str = ""
    had_columns: bool = False


@dataclass
class SpecDoc:
    path: Path
    lines: List[str]
    requirements: List[Requirement] = field(default_factory=list)
    criteria: List[Criterion] = field(default_factory=list)
    success: List[SuccessCriterion] = field(default_factory=list)
    sections: List[Section] = field(default_factory=list)
    entity_rows: int = 0
    metadata_missing: List[str] = field(default_factory=list)

    @property
    def requirement_ids(self) -> Set[str]:
        return {r.id for r in self.requirements}

    @property
    def ac_ids(self) -> Set[str]:
        ids = {c.id for c in self.criteria}
        for req in self.requirements:
            ids.update(req.acs)
        return ids


@dataclass
class Task:
    id: str
    line: int
    text: str
    satisfies: List[str] = field(default_factory=list)
    files: List[str] = field(default_factory=list)
    verify: str = ""
    parallel: bool = False
    wave: str = ""
    exempt: bool = False
    has_files_column: bool = True


@dataclass
class PlanDoc:
    path: Path
    lines: List[str]
    sections: List[Section] = field(default_factory=list)
    has_constitution_check: bool = False
    violations: List[Tuple[int, str, str]] = field(default_factory=list)  # line, article, row
    complexity_rows: List[Tuple[int, List[str], Table]] = field(default_factory=list)
    complexity_section_found: bool = False
    referenced_reqs: Dict[str, int] = field(default_factory=dict)
    mentions_contracts: bool = False


@dataclass
class SpecFolder:
    path: Path
    spec: Optional[Path] = None
    plan: Optional[Path] = None
    tasks: Optional[Path] = None
    data_model: Optional[Path] = None
    contracts: Optional[Path] = None
    traceability: Optional[Path] = None


# --------------------------------------------------------------------------- #
# Reading
# --------------------------------------------------------------------------- #


def read_lines(path: Path) -> List[str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    return text.splitlines()


def find_in_dir(directory: Path, *names: str) -> Optional[Path]:
    try:
        entries = {e.name.lower(): e for e in directory.iterdir()}
    except OSError:
        return None
    for name in names:
        entry = entries.get(name.lower())
        if entry is not None and entry.is_file():
            return entry
    return None


def discover_spec_folders(root: Path) -> List[SpecFolder]:
    found: List[SpecFolder] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        lowered = {f.lower(): f for f in filenames}
        if not ({"spec.md", "plan.md", "tasks.md"} & set(lowered)):
            continue
        here = Path(dirpath)
        contracts = here / "contracts"
        folder = SpecFolder(
            path=here,
            spec=here / lowered["spec.md"] if "spec.md" in lowered else None,
            plan=here / lowered["plan.md"] if "plan.md" in lowered else None,
            tasks=here / lowered["tasks.md"] if "tasks.md" in lowered else None,
            data_model=here / lowered["data-model.md"] if "data-model.md" in lowered else None,
            contracts=contracts if contracts.is_dir() else None,
            traceability=find_in_dir(here, "traceability.csv", "traceability.md"),
        )
        found.append(folder)
    return sorted(found, key=lambda f: str(f.path))


def find_constitution(root: Path) -> Optional[Path]:
    bases: List[Path] = [root.resolve()]
    bases.extend(list(root.resolve().parents)[:5])
    for base in bases:
        for rel in CONSTITUTION_LOCATIONS:
            candidate = base / rel
            if candidate.is_file():
                return candidate
    # Last resort: anything named constitution.md inside the audited tree.
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if name.lower() == "constitution.md":
                return Path(dirpath) / name
    return None


# --------------------------------------------------------------------------- #
# Parsing — spec.md
# --------------------------------------------------------------------------- #

REQ_SECTION_RE = re.compile(r"functional\s+requirement|^\s*requirements?\s*$|\bNFR\b", re.I)
AC_SECTION_RE = re.compile(r"user\s+stor|acceptance", re.I)
SC_SECTION_RE = re.compile(r"success\s+criteri|outcome\s+measure", re.I)
ENTITY_SECTION_RE = re.compile(r"key\s+entit|entities", re.I)
GWT_HEADER_RE = re.compile(r"given|when|then", re.I)


def _requirement_from_cells(line_no: int, cells: List[str], table: Optional[Table]) -> Optional[Requirement]:
    joined = " | ".join(cells)
    ids = FR_ID_RE.findall(cells[0]) if cells else []
    if not ids:
        return None
    req_id = ids[0]
    text_idx = None
    if table is not None:
        text_idx = table.column("requirement (ears)", "requirement", "statement", "description")
    if text_idx is None or text_idx >= len(cells) or not clean_cell(cells[text_idx]):
        # Fall back to the cell with the most prose.
        best, best_len = "", 0
        for idx, cell in enumerate(cells):
            if idx == 0:
                continue
            length = len(re.findall(r"[A-Za-z]", cell))
            if length > best_len:
                best, best_len = cell, length
        text = clean_cell(best)
    else:
        text = clean_cell(cells[text_idx])
    acs = AC_ID_RE.findall(joined)
    withdrawn = bool(WITHDRAWN_RE.search(joined))
    has_target = False
    if table is not None:
        target_idx = table.column("target")
        if target_idx is not None and not is_empty_cell(table.cell(cells, target_idx)):
            has_target = bool(NUM_UNIT_RE.search(clean_cell(table.cell(cells, target_idx))))
    return Requirement(
        id=req_id, text=text, line=line_no,
        kind="NFR" if req_id.startswith("NFR") else "FR",
        acs=sorted(set(acs)), withdrawn=withdrawn, row_text=joined,
        has_target=has_target,
    )


def parse_spec(path: Path) -> SpecDoc:
    lines = read_lines(path)
    doc = SpecDoc(path=path, lines=lines)
    doc.sections = split_sections(lines)

    req_sections = [s for s in doc.sections if s.matches(REQ_SECTION_RE)]
    seen_rows: Set[int] = set()

    for section in req_sections:
        for table in iter_tables(lines, section.start, section.end):
            id_col = table.column("id", "ref")
            for line_no, cells in table.rows:
                if not cells or line_no in seen_rows:
                    continue
                seen_rows.add(line_no)
                ordered = cells if id_col in (None, 0) else [cells[id_col]] + [
                    c for i, c in enumerate(cells) if i != id_col
                ]
                req = _requirement_from_cells(line_no, ordered, table)
                if req is not None:
                    doc.requirements.append(req)
                    continue
                prose = max((clean_cell(c) for c in cells), key=lambda c: len(c), default="")
                if len(re.findall(r"[A-Za-z]", prose)) >= 20 and not FR_ID_RE.search(" ".join(cells)):
                    doc.requirements.append(Requirement(
                        id="", text=prose, line=line_no, kind="FR", row_text=" | ".join(cells)))
        # Bullet-style requirements
        for idx in range(section.start, section.end):
            line_no = idx + 1
            if line_no in seen_rows or BLOCKQUOTE_RE.match(lines[idx]):
                continue
            bullet = BULLET_RE.match(lines[idx])
            if not bullet:
                continue
            body = clean_cell(bullet.group(1))
            if len(re.findall(r"[A-Za-z]", body)) < 20:
                continue
            seen_rows.add(line_no)
            ids = FR_ID_RE.findall(body[:40])
            if ids:
                doc.requirements.append(Requirement(
                    id=ids[0], text=FR_ID_RE.sub("", body, count=1).lstrip(" :—-*"),
                    line=line_no, kind="NFR" if ids[0].startswith("NFR") else "FR",
                    acs=sorted(set(AC_ID_RE.findall(body))),
                    withdrawn=bool(WITHDRAWN_RE.search(body)), row_text=body))
            elif BINDING_RE.search(body) or WEAK_MODAL_RE.search(body):
                doc.requirements.append(Requirement(
                    id="", text=body, line=line_no, kind="FR", row_text=body))

    # Acceptance criteria. Sections nest (§ 4 contains "Acceptance scenarios"),
    # so the same row can be visited twice — keep the first sighting only.
    seen_ac: Set[int] = set()
    for section in doc.sections:
        if not section.matches(AC_SECTION_RE):
            continue
        for table in iter_tables(lines, section.start, section.end):
            header_text = " ".join(table.header).lower()
            gwt = all(word in header_text for word in ("given", "when", "then"))
            g_idx, w_idx, t_idx = (table.column("given"), table.column("when"), table.column("then"))
            for line_no, cells in table.rows:
                joined = " | ".join(cells)
                ids = AC_ID_RE.findall(joined)
                if not ids or line_no in seen_ac:
                    continue
                seen_ac.add(line_no)
                complete = False
                if gwt:
                    complete = all(
                        not is_empty_cell(table.cell(cells, idx))
                        for idx in (g_idx, w_idx, t_idx)
                    )
                doc.criteria.append(Criterion(
                    id=ids[0], text=clean_cell(joined), line=line_no, gwt_complete=complete))
        for idx in range(section.start, section.end):
            if BLOCKQUOTE_RE.match(lines[idx]) or TABLE_ROW_RE.match(lines[idx]):
                continue
            if idx + 1 in seen_ac:
                continue
            ids = AC_ID_RE.findall(lines[idx])
            if ids and not HEADING_RE.match(lines[idx]):
                seen_ac.add(idx + 1)
                doc.criteria.append(Criterion(
                    id=ids[0], text=clean_cell(lines[idx]), line=idx + 1))

    # Success criteria
    seen_sc: Set[int] = set()
    for section in doc.sections:
        if not section.matches(SC_SECTION_RE):
            continue
        for table in iter_tables(lines, section.start, section.end):
            s_idx = table.column("statement", "criterion", "success criterion")
            t_idx = table.column("target")
            b_idx = table.column("baseline", "current", "today")
            i_idx = table.column("instrument", "measured by", "measurement", "method", "source")
            had_columns = b_idx is not None and i_idx is not None
            for line_no, cells in table.rows:
                joined = " | ".join(cells)
                ids = SC_ID_RE.findall(joined)
                if not ids or line_no in seen_sc:
                    continue
                seen_sc.add(line_no)
                doc.success.append(SuccessCriterion(
                    id=ids[0], line=line_no, row_text=clean_cell(joined),
                    statement=clean_cell(table.cell(cells, s_idx)),
                    target=clean_cell(table.cell(cells, t_idx)),
                    baseline=clean_cell(table.cell(cells, b_idx)),
                    instrument=clean_cell(table.cell(cells, i_idx)),
                    had_columns=had_columns))
        for idx in range(section.start, section.end):
            if BLOCKQUOTE_RE.match(lines[idx]) or TABLE_ROW_RE.match(lines[idx]):
                continue
            if idx + 1 in seen_sc:
                continue
            ids = SC_ID_RE.findall(lines[idx])
            if ids and not HEADING_RE.match(lines[idx]):
                seen_sc.add(idx + 1)
                doc.success.append(SuccessCriterion(
                    id=ids[0], line=idx + 1, row_text=clean_cell(lines[idx])))

    # Key entities
    for section in doc.sections:
        if section.matches(ENTITY_SECTION_RE):
            for table in iter_tables(lines, section.start, section.end):
                for _, cells in table.rows:
                    if any(not is_empty_cell(c) for c in cells):
                        doc.entity_rows += 1

    # Metadata block: look at the head of the document only.
    head = "\n".join(lines[:60]).lower()
    missing = []
    if "owner" not in head:
        missing.append("Owner")
    if "status" not in head:
        missing.append("Status")
    if not (DATE_RE.search("\n".join(lines[:60])) or "created" in head or "last reviewed" in head):
        missing.append("Date")
    doc.metadata_missing = missing
    return doc


# --------------------------------------------------------------------------- #
# Parsing — tasks.md
# --------------------------------------------------------------------------- #

WAVE_HEADING_RE = re.compile(r"\b(wave|phase|stage|step|milestone|iteration)\b", re.I)


def _files_from_text(text: str) -> List[str]:
    cleaned = clean_cell(text)
    if is_empty_cell(cleaned):
        return []
    parts = re.split(r"[,;]|\s{2,}", cleaned)
    out: List[str] = []
    for part in parts:
        candidate = part.strip().strip("`*")
        if not candidate:
            continue
        if PATHISH_RE.search(candidate):
            out.append(candidate)
    return out


def parse_tasks(path: Path) -> Tuple[List[Task], bool]:
    lines = read_lines(path)
    sections = split_sections(lines)
    has_waves = any(WAVE_HEADING_RE.search(s.title) for s in sections)

    wave_at: Dict[int, str] = {}
    current = ""
    for idx, raw in enumerate(lines):
        match = HEADING_RE.match(raw)
        if match and WAVE_HEADING_RE.search(match.group(2)):
            current = match.group(2).strip()
        elif match and match.group(1) == "##":
            current = match.group(2).strip()
        wave_at[idx + 1] = current

    tasks: List[Task] = []
    consumed: Set[int] = set()

    for table in iter_tables(lines):
        id_idx = table.column("id")
        p_idx = table.column("[p]", "p", "par", "parallel")
        task_idx = table.column("task", "description", "work")
        sat_idx = table.column("satisfies", "requirement", "requirements", "traces")
        files_idx = table.column("files", "file", "paths", "touches")
        ver_idx = table.column("verify", "verification", "evidence", "proof")
        for line_no, cells in table.rows:
            joined = " | ".join(cells)
            ids = TASK_ID_RE.findall(table.cell(cells, id_idx) if id_idx is not None else joined)
            if not ids:
                continue
            consumed.add(line_no)
            sat_cell = table.cell(cells, sat_idx)
            satisfies = sorted(set(FR_ID_RE.findall(sat_cell) + AC_ID_RE.findall(sat_cell))) \
                if sat_idx is not None else sorted(set(FR_ID_RE.findall(joined) + AC_ID_RE.findall(joined)))
            exempt = bool(re.search(r"exempt|n/?a|infrastructure|verification", sat_cell, re.I)) \
                if sat_idx is not None else False
            parallel = bool(re.search(r"\bp\b|\[p\]|✓|x", table.cell(cells, p_idx), re.I)) \
                if p_idx is not None else bool(re.search(r"\[P\]", joined))
            tasks.append(Task(
                id=ids[0], line=line_no,
                text=clean_cell(table.cell(cells, task_idx)) or clean_cell(joined),
                satisfies=satisfies,
                files=_files_from_text(table.cell(cells, files_idx)) if files_idx is not None else [],
                verify=clean_cell(table.cell(cells, ver_idx)) if ver_idx is not None else "",
                parallel=parallel, wave=wave_at.get(line_no, ""), exempt=exempt,
                has_files_column=files_idx is not None,
            ))

    # Bullet / checkbox style task lists
    for idx, raw in enumerate(lines):
        line_no = idx + 1
        if line_no in consumed or BLOCKQUOTE_RE.match(raw) or TABLE_ROW_RE.match(raw):
            continue
        bullet = BULLET_RE.match(raw)
        if not bullet:
            continue
        body = bullet.group(1)
        ids = TASK_ID_RE.findall(body)
        if not ids:
            continue
        verify_match = re.search(r"(?:verify|verification|evidence)\s*[:\-—]\s*(.+)$", body, re.I)
        tasks.append(Task(
            id=ids[0], line=line_no, text=clean_cell(body),
            satisfies=sorted(set(FR_ID_RE.findall(body) + AC_ID_RE.findall(body))),
            files=[m for m in re.findall(r"`([^`]+)`", body) if PATHISH_RE.search(m)],
            verify=clean_cell(verify_match.group(1)) if verify_match else "",
            parallel="[P]" in body, wave=wave_at.get(line_no, ""),
            exempt=bool(re.search(r"\bexempt\b", body, re.I)),
            has_files_column=False,
        ))

    return tasks, has_waves


# --------------------------------------------------------------------------- #
# Parsing — plan.md
# --------------------------------------------------------------------------- #

CONSTITUTION_CHECK_RE = re.compile(r"constitution\s*check|constitution\s*gate", re.I)
COMPLEXITY_RE = re.compile(r"complexity\s*tracking|complexity\s*budget|article\s*\d*\s*exception", re.I)


def parse_plan(path: Path) -> PlanDoc:
    lines = read_lines(path)
    doc = PlanDoc(path=path, lines=lines)
    doc.sections = split_sections(lines)
    doc.has_constitution_check = any(s.matches(CONSTITUTION_CHECK_RE) for s in doc.sections)

    for section in doc.sections:
        if section.matches(CONSTITUTION_CHECK_RE):
            for table in iter_tables(lines, section.start, section.end):
                art_idx = table.column("article", "principle", "rule")
                verdict_idx = table.column("verdict", "status", "result")
                for line_no, cells in table.rows:
                    verdict = clean_cell(table.cell(cells, verdict_idx)) if verdict_idx is not None \
                        else " ".join(clean_cell(c) for c in cells)
                    if not re.search(r"violat|breach|fail", verdict, re.I):
                        continue
                    article = clean_cell(table.cell(cells, art_idx)) if art_idx is not None else \
                        clean_cell(cells[0] if cells else "")
                    doc.violations.append((line_no, article, " | ".join(cells)))
        if section.matches(COMPLEXITY_RE):
            doc.complexity_section_found = True
            for table in iter_tables(lines, section.start, section.end):
                for line_no, cells in table.rows:
                    if any(not is_empty_cell(c) for c in cells):
                        doc.complexity_rows.append((line_no, cells, table))

    for line_no, text in body_lines(lines):
        for req_id in FR_ID_RE.findall(text):
            doc.referenced_reqs.setdefault(req_id, line_no)
        if re.search(r"contracts?/", text):
            doc.mentions_contracts = True
    return doc


# --------------------------------------------------------------------------- #
# Checks
# --------------------------------------------------------------------------- #


def check_structure(folder: SpecFolder, spec: Optional[SpecDoc], plan: Optional[PlanDoc],
                    rel, rep: Report) -> None:
    name = folder.path.name
    if not re.match(r"^\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*$", name):
        target = folder.spec or folder.plan or folder.tasks or folder.path
        rep.add("ST002", rel(target), 1,
                f'Spec folder "{snip(name, 60)}" is not named NNN-kebab-slug',
                "Rename to a zero-padded number, a hyphen, then a lowercase kebab slug — "
                "e.g. 042-invoice-export — so folder, number and branch agree (S1).")

    if folder.plan and not folder.spec:
        rep.add("ST003", rel(folder.plan), 1,
                "plan.md exists in this folder but there is no spec.md",
                "Gates are sequential (S6): write and approve the spec before the plan, "
                "or move this plan next to the spec it belongs to.")
    if folder.tasks and not folder.plan:
        rep.add("ST004", rel(folder.tasks), 1,
                "tasks.md exists in this folder but there is no plan.md",
                "Gates are sequential (S6): G2 (plan conforms) precedes G3 (tasks traced).")

    if spec is not None:
        titles = [s.title for s in spec.sections]
        for label, pattern in REQUIRED_SPEC_SECTIONS:
            if not any(pattern.search(t) for t in titles):
                rep.add("ST001", rel(spec.path), 1,
                        f'spec.md has no "{label}" section',
                        "Copy the missing heading from assets/SPEC.template.md; an absent "
                        "section is an unanswered question, not a shorter document.")
        if spec.metadata_missing:
            rep.add("ST005", rel(spec.path), 1,
                    "Spec metadata block is missing: " + ", ".join(spec.metadata_missing),
                    "Add the metadata table at the top of spec.md — an artefact with no owner "
                    "and no date cannot be reviewed like code (S12).")

    if plan is not None and plan.mentions_contracts:
        contracts = folder.path / "contracts"
        empty = not contracts.is_dir() or not any(contracts.iterdir())
        if empty:
            rep.add("ST006", rel(plan.path), 1,
                    "plan.md references contracts/ but the folder is absent or empty",
                    "Contracts are generated artefacts of the plan (S13). Write them into "
                    "contracts/ before the code that implements them.")


def _vague_hits(text: str) -> List[str]:
    stripped = strip_inline_code(text)
    return [term for term, pattern in VAGUE_RES if pattern.search(stripped)]


def _non_singular_reason(text: str) -> Optional[str]:
    modals = BINDING_RE.findall(text)
    if len(modals) >= 2:
        return f"{len(modals)} binding modals in one requirement"
    match = BINDING_RE.search(text)
    if not match:
        return None
    tail = text[match.end():]
    for conj in re.finditer(r"\b(and|or)\b\s+(?:then\s+)?(?:also\s+)?(\w+)", tail, re.I):
        verb = conj.group(2).lower()
        if verb in CONJOINED_VERBS:
            return f'conjunction joins a second behaviour: "…{conj.group(1)} {conj.group(2)}…"'
    return None


def check_requirements(spec: SpecDoc, rel, rep: Report, ears: bool) -> None:
    path = rel(spec.path)
    seen: Dict[str, int] = {}

    for req in spec.requirements:
        if not req.id:
            rep.add("RQ001", path, req.line,
                    f'Requirement has no FR-### / NFR-### identifier: "{snip(req.text)}"',
                    "Give every requirement a stable, never-reused identifier (S3) — tasks, "
                    "tests and the traceability file all address it by that ID.")
            continue
        if req.id in seen:
            rep.add("RQ002", path, req.line,
                    f"Requirement {req.id} is defined again (first at line {seen[req.id]}): "
                    f'"{snip(req.text)}"',
                    "IDs are stable and unique for the life of the spec (S3). Renumber the "
                    "duplicate; never reuse an ID, even a withdrawn one.")
        else:
            seen[req.id] = req.line

        text = req.text or req.row_text
        has_binding = bool(BINDING_RE.search(text))
        if not has_binding:
            weak = WEAK_MODAL_RE.search(text)
            if weak:
                rep.add("RQ008", path, req.line,
                        f'{req.id} uses "{weak.group(0)}" as its main modal: "{snip(text)}"',
                        'Replace with "shall" (or MUST). "Should" and "may" are not '
                        "requirements — a tester cannot fail the build on them (S3).")
            else:
                rep.add("RQ003", path, req.line,
                        f'{req.id} contains no binding modal: "{snip(text)}"',
                        'State the obligation with "shall" or MUST. (When a weak modal is '
                        "present instead, RQ008 reports it rather than this check.)")

        reason = _non_singular_reason(text)
        if reason:
            rep.add("RQ004", path, req.line,
                    f'{req.id} is not singular — {reason}: "{snip(text)}"',
                    "Split into one requirement per behaviour (S3). A requirement you cannot "
                    "fail on exactly one condition cannot be traced to exactly one test.")

        hits = _vague_hits(text)
        if hits:
            rep.add("RQ005", path, req.line,
                    f'{req.id} uses vague wording {", ".join(sorted(set(hits))[:4])!r} '
                    f'in: "{snip(text)}"',
                    "Replace each word with a number, a unit and a condition. If you cannot "
                    "measure it, it is not a requirement (S3).")

        words = word_count(text)
        if words > 40:
            rep.add("RQ007", path, req.line,
                    f'{req.id} is {words} words long: "{snip(text)}"',
                    "Shorten, or split. A requirement longer than one thought hides more than "
                    "one behaviour (S3).")

        if ears and has_binding and ears_shape(text) is None:
            rep.add("RQ010", path, req.line,
                    f'{req.id} matches none of the five EARS shapes: "{snip(text)}"',
                    "Use ubiquitous / While / When / If-then / Where. The shape is what makes "
                    "the trigger and the response separable by a reader and by a test.")

    # Whole-file checks
    for line_no, text in body_lines(spec.lines):
        placeholder = PLACEHOLDER_RE.search(text)
        if placeholder:
            rep.add("RQ009", path, line_no,
                    f'spec.md contains "{placeholder.group(0)}": "{snip(text)}"',
                    "Unknowns are marked [NEEDS CLARIFICATION: <question>] and routed to a "
                    "named human, never left as a placeholder nobody owns (S4).")

        for term, pattern in TECH_RES:
            match = pattern.search(text)
            if match:
                rep.add("RQ006", path, line_no,
                        f'spec.md names an implementation detail "{match.group(0)}": '
                        f'"{snip(text)}"',
                        "The spec states WHAT and WHY; technology belongs in plan.md (S2). "
                        "Rewrite in the language of the business problem.")
                break
        else:
            sql = SQL_RE.search(text)
            verb = HTTP_VERB_RE.search(text)
            code = next((m for r in CODE_SHAPE_RES for m in [r.search(text)] if m), None)
            codey = None
            for tick in BACKTICK_RE.finditer(text):
                inner = tick.group(1).strip()
                if CODEY_IDENT_RE.match(inner) and not re.match(r"^(?:FR|NFR|AC|SC|T|US|ASM|OQ|RISK|ADR)-", inner):
                    codey = tick
                    break
            hit = sql or verb or code or codey
            if hit:
                rep.add("RQ006", path, line_no,
                        f'spec.md leaks an implementation shape "{snip(hit.group(0), 40)}": '
                        f'"{snip(text)}"',
                        "No query, HTTP verb, endpoint, class or function name in the spec "
                        "(S2). Describe the behaviour, not the call that implements it.")


def check_acceptance(spec: SpecDoc, rel, rep: Report) -> None:
    path = rel(spec.path)
    ac_by_req: Dict[str, List[str]] = {}
    for crit in spec.criteria:
        for req_id in FR_ID_RE.findall(crit.text):
            ac_by_req.setdefault(req_id, []).append(crit.id)

    for req in spec.requirements:
        if not req.id or req.withdrawn:
            continue
        covered = bool(req.acs) or bool(ac_by_req.get(req.id))
        if not covered and req.kind == "NFR" and req.has_target:
            continue  # a measurable target is the NFR's acceptance criterion
        if not covered:
            rep.add("AC001", path, req.line,
                    f'{req.id} has no acceptance criterion: "{snip(req.text)}"',
                    "Add an AC-#.# in Given/When/Then form and cite it from the requirement "
                    "row. Every acceptance criterion later needs an automated test (S8).")

    for crit in spec.criteria:
        if crit.gwt_complete:
            continue
        lowered = crit.text.lower()
        gwt = all(word in lowered for word in ("given", "when", "then"))
        if gwt or ears_shape(crit.text) is not None:
            continue
        rep.add("AC002", path, crit.line,
                f'{crit.id} is neither Given/When/Then nor EARS: "{snip(crit.text)}"',
                "Write the precondition, the trigger and the observable outcome separately — "
                "an assertion with no stated precondition cannot be automated (S8).")

    for sc in spec.success:
        haystack = " ".join(x for x in (sc.statement, sc.target, sc.row_text) if x)
        if not NUM_UNIT_RE.search(haystack):
            rep.add("AC003", path, sc.line,
                    f'{sc.id} carries no number and unit: "{snip(sc.row_text)}"',
                    "A success criterion without a quantity cannot be judged after launch. "
                    "Give it a target with a unit and a window (S5).")
        for term, pattern in TECH_RES:
            if pattern.search(haystack):
                rep.add("AC004", path, sc.line,
                        f'{sc.id} names a technology "{term}": "{snip(sc.row_text)}"',
                        "Success criteria must survive a rewrite of the implementation. "
                        "Measure the outcome, not the mechanism (S5).")
                break
        missing = []
        if sc.had_columns:
            if is_empty_cell(sc.baseline):
                missing.append("baseline")
            if is_empty_cell(sc.instrument):
                missing.append("instrument")
        else:
            if not re.search(r"baseline|today|current", sc.row_text, re.I):
                missing.append("baseline")
            if not re.search(r"instrument|measur|counter|survey|ticket|log|dashboard|report",
                             sc.row_text, re.I):
                missing.append("instrument")
        if missing:
            rep.add("AC005", path, sc.line,
                    f'{sc.id} has no {" and no ".join(missing)}: "{snip(sc.row_text)}"',
                    "Name the number you have today and the instrument that will produce the "
                    "number later. Without both, the target is unfalsifiable (S5).")


def check_clarification(spec: SpecDoc, plan: Optional[PlanDoc], rel, rep: Report) -> None:
    path = rel(spec.path)
    open_count = 0
    for line_no, text in body_lines(spec.lines):
        for match in CLARIFY_RE.finditer(text):
            open_count += 1
            question = match.group(2).strip()
            if not match.group(1) or not question:
                rep.add("CL002", path, line_no,
                        f'[NEEDS CLARIFICATION] carries no question: "{snip(text)}"',
                        "Write the exact question and the person who can answer it. A marker "
                        "with no question is a guess waiting to happen (S4).")
            if plan is not None:
                rep.add("CL001", path, line_no,
                        f'Unresolved clarification while plan.md exists: '
                        f'"{snip(question or text)}"',
                        "Gates are sequential (S6). Resolve every clarification at G1, then "
                        "plan. A plan built on an open question answers it by accident.")
    if open_count > 5:
        rep.add("CL003", path, 1,
                f"{open_count} open [NEEDS CLARIFICATION] markers in this spec",
                "More than a handful of open questions means the spec is not yet reviewable. "
                "Hold a clarification session rather than circulating it (S4).")


def check_plan(folder: SpecFolder, spec: Optional[SpecDoc], plan: PlanDoc, rel, rep: Report) -> None:
    path = rel(plan.path)

    if not plan.has_constitution_check:
        rep.add("PL001", path, 1,
                "plan.md has no Constitution Check section",
                "Add the table from assets/PLAN.template.md § 2 with a verdict and evidence "
                "for every article. The constitution outranks the plan (S9).")

    owner_hints: List[Tuple[int, str]] = []
    for line_no, cells, table in plan.complexity_rows:
        owner_idx = table.column("owner", "accountable", "who")
        expiry_idx = table.column("expiry", "expires", "until", "review by", "expiry date")
        joined = " | ".join(cells)
        owner = clean_cell(table.cell(cells, owner_idx)) if owner_idx is not None else ""
        expiry = clean_cell(table.cell(cells, expiry_idx)) if expiry_idx is not None else ""
        missing = []
        if owner_idx is None:
            if not re.search(r"owner", joined, re.I):
                missing.append("owner")
        elif is_empty_cell(owner) or re.fullmatch(r"<[^>]*>", owner or ""):
            missing.append("owner")
        if expiry_idx is None:
            if not DATE_RE.search(joined):
                missing.append("expiry")
        elif is_empty_cell(expiry) or not DATE_RE.search(expiry):
            missing.append("expiry")
        if missing:
            rep.add("PL003", path, line_no,
                    f'Complexity Tracking entry has no {" and no ".join(missing)}: '
                    f'"{snip(joined)}"',
                    "An exception with no named human and no date is a permanent exception. "
                    "Name both, and treat an expired entry as a build break (S9).")
        owner_hints.append((line_no, joined))

    for line_no, article, row in plan.violations:
        number = re.match(r"\s*(\d+)", clean_cell(article))
        keywords = [w.lower() for w in re.findall(r"[A-Za-z]{5,}", clean_cell(article))]
        matched = False
        for _, joined in owner_hints:
            lowered = joined.lower()
            if number and re.search(rf"\b{number.group(1)}\b", joined):
                matched = True
                break
            if any(word in lowered for word in keywords):
                matched = True
                break
        if not matched:
            detail = "no Complexity Tracking section exists" if not plan.complexity_section_found \
                else "no Complexity Tracking entry names it"
            rep.add("PL002", path, line_no,
                    f'Constitution check marks "{snip(clean_cell(article) or row, 50)}" as '
                    f"violated but {detail}",
                    "Either remove the violation from the design, or justify it in § 10 with "
                    "a simpler alternative, a named owner and an expiry date (S9).")

    if spec is not None:
        known = spec.requirement_ids
        for req_id, line_no in sorted(plan.referenced_reqs.items(), key=lambda kv: kv[1]):
            if req_id not in known:
                rep.add("PL004", path, line_no,
                        f"plan.md references {req_id}, which spec.md does not define",
                        "Either the ID is a typo, or the plan is building something the spec "
                        "never asked for. Both are S7 failures — decide in writing (S10).")
        if spec.entity_rows > 0 and folder.data_model is None:
            rep.add("PL005", rel(spec.path), 1,
                    f"spec.md lists {spec.entity_rows} key entities but no data-model.md exists",
                    "The data model is a generated artefact of the plan (S13). Write "
                    "data-model.md next to plan.md before the first model task.")


def check_tasks(tasks: Sequence[Task], has_waves: bool, tasks_path: Path, rel, rep: Report) -> None:
    path = rel(tasks_path)
    if not has_waves and tasks:
        rep.add("TK004", path, 1,
                "tasks.md defines tasks but has no wave or phase headings",
                "Group tasks into ordered waves (setup → contracts & tests → models → "
                "services → interfaces → integration → polish) so ordering is reviewable.")

    for task in tasks:
        if not task.verify or is_empty_cell(task.verify):
            rep.add("TK001", path, task.line,
                    f'{task.id} states no verification: "{snip(task.text)}"',
                    'Name the command, test ID or observation that proves it is done. '
                    '"Done" without evidence is an opinion (S8).')
        if task.has_files_column and not task.files:
            rep.add("TK003", path, task.line,
                    f'{task.id} lists no file path: "{snip(task.text)}"',
                    "List the files the task creates or modifies — it is what makes the [P] "
                    "marker decidable and merge collisions predictable.")

    by_wave: Dict[str, List[Task]] = {}
    for task in tasks:
        if task.parallel:
            by_wave.setdefault(task.wave, []).append(task)
    for wave, group in by_wave.items():
        owners: Dict[str, Task] = {}
        for task in sorted(group, key=lambda t: t.line):
            for raw in task.files:
                key = raw.strip().lower().lstrip("./")
                if key in owners:
                    first = owners[key]
                    rep.add("TK002", path, task.line,
                            f'{task.id} and {first.id} are both [P] in "{snip(wave or "(no wave)", 40)}" '
                            f'and both touch "{snip(raw, 50)}"',
                            "[P] means the task touches no file another [P] task in the same "
                            "wave touches. Drop the marker on one, or split the shared file.")
                else:
                    owners[key] = task


def check_traceability(spec: Optional[SpecDoc], tasks: Sequence[Task], tasks_path: Optional[Path],
                       tested_ids: Optional[Set[str]], rel, rep: Report) -> None:
    if tasks_path is None:
        return
    path = rel(tasks_path)

    seen: Dict[str, int] = {}
    for task in tasks:
        if task.id in seen:
            rep.add("TR004", path, task.line,
                    f"Task {task.id} is defined again (first at line {seen[task.id]}): "
                    f'"{snip(task.text)}"',
                    "Task IDs are stable and unique. A duplicate silently hides one of the two "
                    "tasks from the traceability file (S7).")
        else:
            seen[task.id] = task.line

        if not task.satisfies and not task.exempt:
            rep.add("TR002", path, task.line,
                    f'{task.id} references no requirement: "{snip(task.text)}"',
                    "Every task cites the requirement IDs it satisfies (S7). Work that traces "
                    'to nothing is unjustified; mark genuine infrastructure "exempt".')

    if spec is None:
        return

    known_reqs = spec.requirement_ids
    known_acs = spec.ac_ids
    ac_owner: Dict[str, Set[str]] = {}
    for req in spec.requirements:
        for ac in req.acs:
            ac_owner.setdefault(ac, set()).add(req.id)

    withdrawn = {r.id for r in spec.requirements if r.withdrawn and r.id}

    covered: Set[str] = set()
    for task in tasks:
        for ref in task.satisfies:
            if ref.startswith("AC-"):
                if ref not in known_acs:
                    rep.add("TR003", path, task.line,
                            f"{task.id} cites {ref}, which spec.md does not define",
                            "Fix the citation or add the criterion. A task pointing at a "
                            "non-existent ID is untraceable work (S7).")
                covered.update(ac_owner.get(ref, set()))
            else:
                if ref not in known_reqs:
                    rep.add("TR003", path, task.line,
                            f"{task.id} cites {ref}, which spec.md does not define",
                            "Fix the citation or add the requirement. A task pointing at a "
                            "non-existent ID is untraceable work (S7).")
                covered.add(ref)
                if ref in withdrawn:
                    rep.add("TR006", path, task.line,
                            f"{task.id} still references withdrawn requirement {ref}",
                            "A withdrawn requirement keeps its ID but gains no new work. "
                            "Retire the task, or un-withdraw the requirement in the spec (S3).")

    spec_path = rel(spec.path)
    for req in spec.requirements:
        if not req.id or req.withdrawn:
            continue
        if req.id not in covered:
            rep.add("TR001", spec_path, req.line,
                    f'{req.id} is referenced by no task: "{snip(req.text)}"',
                    "Every requirement is cited by at least one task (S7). An uncited "
                    "requirement is scope nobody has agreed to build.")
        if tested_ids is not None and req.id not in tested_ids:
            if not (set(req.acs) & tested_ids):
                rep.add("TR005", spec_path, req.line,
                        f'{req.id} is referenced by no test: "{snip(req.text)}"',
                        "Name the requirement or its acceptance criterion in the test, so the "
                        "trace survives a refactor (S8). Run again with --tests <dir>.")


def check_governance(constitution: Optional[Path], root: Path, rel, rep: Report) -> None:
    if constitution is None:
        rep.add("GV001", rel(root), 1,
                "No constitution found at .specify/memory/constitution.md, "
                "docs/constitution.md or CONSTITUTION.md",
                "Gate G0 needs one. Copy assets/CONSTITUTION.template.md — without it, "
                "a plan has nothing to conform to and S9 is unenforceable.")
        return

    path = rel(constitution)
    try:
        lines = read_lines(constitution)
    except OSError as exc:
        rep.add("IO001", path, 1, f"Constitution could not be read: {exc}",
                "Check permissions and encoding.")
        return

    head = "\n".join(lines).lower()
    missing = [label for label, token in
               (("Version", "version"), ("Ratified", "ratif"), ("Last amended", "last amended"))
               if token not in head]
    if missing:
        rep.add("GV002", path, 1,
                "Constitution has no " + ", no ".join(missing) + " metadata",
                "Version the constitution semantically and record ratification and amendment "
                "dates, so a plan can state which version it was checked against (S12).")

    for section in split_sections(lines):
        if not re.match(r"^\s*article\s+\d+", section.title, re.I):
            continue
        body = "\n".join(lines[section.start:section.end]).lower()
        if "verification" not in body and "verified" not in body:
            rep.add("GV003", path, section.start + 1,
                    f'Article "{snip(section.title, 50)}" has no Verification clause',
                    "State how a gate decides compliance. An article no gate can check is "
                    "advice, and advice does not outrank a plan (S9).")


# --------------------------------------------------------------------------- #
# Test-tree scanning
# --------------------------------------------------------------------------- #


def collect_tested_ids(tests_dir: Path, folder: SpecFolder) -> Set[str]:
    ids: Set[str] = set()
    for dirpath, dirnames, filenames in os.walk(tests_dir):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            candidate = Path(dirpath) / name
            if candidate.suffix.lower() in BINARY_SUFFIXES:
                continue
            try:
                if candidate.stat().st_size > 2_000_000:
                    continue
                text = candidate.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            ids.update(FR_ID_RE.findall(text))
            ids.update(AC_ID_RE.findall(text))
    # A traceability file that names real test files counts as evidence too.
    if folder.traceability and folder.traceability.suffix.lower() == ".csv":
        try:
            with folder.traceability.open(encoding="utf-8", errors="replace", newline="") as handle:
                for row in csv.DictReader(handle):
                    req = (row.get("requirement_id") or "").strip()
                    tests = " ".join(filter(None, (row.get("test_ids"), row.get("test_files"))))
                    if req and tests.strip() and not is_empty_cell(tests):
                        ids.add(req)
        except (OSError, csv.Error, UnicodeDecodeError):
            pass
    return ids


# --------------------------------------------------------------------------- #
# Driver
# --------------------------------------------------------------------------- #


def audit(root: Path, tests_dir: Optional[Path], ears: bool) -> Tuple[List[Finding], int, int]:
    """Return (findings, files inspected, spec folders found)."""
    rep = Report()
    root = root.resolve()

    def rel(target) -> str:
        try:
            return os.path.relpath(Path(target).resolve(), root) if Path(target) != root else "."
        except ValueError:
            return str(target)

    folders = discover_spec_folders(root)
    files_seen = 0

    constitution = find_constitution(root)
    if constitution is not None:
        files_seen += 1
    check_governance(constitution, root, rel, rep)

    for folder in folders:
        rep.reset_caps()
        spec: Optional[SpecDoc] = None
        plan: Optional[PlanDoc] = None
        tasks: List[Task] = []
        has_waves = False

        if folder.spec:
            files_seen += 1
            try:
                spec = parse_spec(folder.spec)
            except Exception as exc:  # noqa: BLE001 — never crash on malformed input
                rep.add("IO001", rel(folder.spec), 1,
                        f"spec.md could not be parsed: {type(exc).__name__}: {snip(exc, 60)}",
                        "The file was skipped. Check for unbalanced tables or invalid encoding.")
        if folder.plan:
            files_seen += 1
            try:
                plan = parse_plan(folder.plan)
            except Exception as exc:  # noqa: BLE001
                rep.add("IO001", rel(folder.plan), 1,
                        f"plan.md could not be parsed: {type(exc).__name__}: {snip(exc, 60)}",
                        "The file was skipped. Check for unbalanced tables or invalid encoding.")
        if folder.tasks:
            files_seen += 1
            try:
                tasks, has_waves = parse_tasks(folder.tasks)
            except Exception as exc:  # noqa: BLE001
                rep.add("IO001", rel(folder.tasks), 1,
                        f"tasks.md could not be parsed: {type(exc).__name__}: {snip(exc, 60)}",
                        "The file was skipped. Check for unbalanced tables or invalid encoding.")

        check_structure(folder, spec, plan, rel, rep)
        if spec is not None:
            check_requirements(spec, rel, rep, ears)
            check_acceptance(spec, rel, rep)
            check_clarification(spec, plan, rel, rep)
        if plan is not None:
            check_plan(folder, spec, plan, rel, rep)
        if folder.tasks is not None:
            check_tasks(tasks, has_waves, folder.tasks, rel, rep)
            tested = collect_tested_ids(tests_dir, folder) if tests_dir else None
            check_traceability(spec, tasks, folder.tasks, tested, rel, rep)

    return sorted(rep.findings, key=Finding.sort_key), files_seen, len(folders)


# --------------------------------------------------------------------------- #
# Filtering and rendering
# --------------------------------------------------------------------------- #


def parse_selector(spec: Optional[str]) -> Set[str]:
    if not spec:
        return set()
    return {part.strip().lower() for part in spec.split(",") if part.strip()}


def filter_findings(findings: Sequence[Finding], only: Set[str], skip: Set[str]) -> List[Finding]:
    out: List[Finding] = []
    for finding in findings:
        keys = {finding.group.lower(), finding.check.lower(), finding.invariant.lower()}
        if only and not (keys & only):
            continue
        if skip and (keys & skip):
            continue
        out.append(finding)
    return out


def render_text(findings: Sequence[Finding], root: Path, files_seen: int,
                folders: int, fail_on: str) -> str:
    counts = {"error": 0, "warn": 0, "info": 0}
    for finding in findings:
        counts[finding.severity] += 1

    out: List[str] = []
    out.append(f"Spec audit — {root}")
    out.append(f"audit_spec.py {VERSION} · {folders} spec folder(s) · {files_seen} file(s) inspected")
    out.append("")

    if not findings:
        out.append("No findings. Every mechanically decidable invariant holds.")
        out.append("")
        out.append("That is a floor, not a ceiling. The harness cannot tell you whether the")
        out.append("requirements are the right ones, whether the scope is sane, or whether")
        out.append("anybody wants the thing. Review by hand from assets/SPEC-REVIEW.checklist.md.")
        return "\n".join(out)

    by_file: Dict[str, List[Finding]] = {}
    for finding in findings:
        by_file.setdefault(finding.file, []).append(finding)

    for file in sorted(by_file):
        out.append(file)
        for finding in sorted(by_file[file], key=Finding.sort_key):
            out.append(f"  {finding.file}:{finding.line}  {finding.severity.upper():<5}  "
                       f"{finding.check}  {finding.message}")
            if finding.hint:
                out.append(f"      → {finding.hint}")
        out.append("")

    out.append("-" * 72)
    out.append(f"{counts['error']} error · {counts['warn']} warn · {counts['info']} info")
    out.append(f"Failing at: {fail_on}")
    return "\n".join(out)


def render_list_checks() -> str:
    out = [f"audit_spec.py {VERSION} — {len(CHECKS)} checks", ""]
    for group in GROUPS:
        members = [(cid, meta) for cid, meta in sorted(CHECKS.items()) if meta["group"] == group]
        if not members:
            continue
        out.append(f"{group}")
        for cid, meta in members:
            out.append(f"  {cid}  {meta['sev']:<5}  {meta['inv']:<4}  {meta['title']}")
        out.append("")
    out.append("Severities: error (blocks a gate) · warn (justify or fix) · info (worth a look)")
    out.append("Invariants S1-S14 are defined in SKILL.md.")
    out.append("--only and --skip accept a group name, a check ID, or an invariant (e.g. S7).")
    out.append("RQ010 needs --ears; TR005 needs --tests <dir>.")
    return "\n".join(out)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="audit_spec.py",
        description="Audit spec-driven-development artefacts against the S1-S14 invariants.",
    )
    parser.add_argument("root", nargs="?", help="A spec folder, a specs/ directory, or a repo root")
    parser.add_argument("--json", action="store_true", dest="as_json",
                        help="Emit findings as JSON for CI consumption")
    parser.add_argument("--fail-on", choices=("error", "warn", "info", "never"), default="error",
                        help="Lowest severity that fails the run (default: error)")
    parser.add_argument("--only", help="Comma-separated groups, check IDs or invariants to keep "
                                       f"(groups: {', '.join(GROUPS)})")
    parser.add_argument("--skip", help="Comma-separated check IDs, groups or invariants to drop")
    parser.add_argument("--tests", help="Path to the test tree; enables the requirement↔test checks")
    parser.add_argument("--ears", action="store_true",
                        help="Also report requirements matching no EARS shape (RQ010)")
    parser.add_argument("--list-checks", action="store_true", help="Print the check catalogue and exit")
    parser.add_argument("--version", action="store_true", help="Print the harness version and exit")

    try:
        args = parser.parse_args(argv)
    except SystemExit:
        return 2

    if args.version:
        print(f"audit_spec.py {VERSION}")
        return 0
    if args.list_checks:
        print(render_list_checks())
        return 0
    if not args.root:
        print("audit_spec: a path is required (try --list-checks)", file=sys.stderr)
        return 2

    root = Path(args.root)
    if not root.exists():
        print(f"audit_spec: {root} does not exist", file=sys.stderr)
        return 2
    if not root.is_dir():
        print(f"audit_spec: {root} is not a directory", file=sys.stderr)
        return 2

    tests_dir: Optional[Path] = None
    if args.tests:
        tests_dir = Path(args.tests)
        if not tests_dir.is_dir():
            print(f"audit_spec: --tests {tests_dir} is not a directory", file=sys.stderr)
            return 2

    unknown = parse_selector(args.only) | parse_selector(args.skip)
    valid = {g.lower() for g in GROUPS} | {c.lower() for c in CHECKS} | \
            {m["inv"].lower() for m in CHECKS.values()}
    bad = sorted(unknown - valid)
    if bad:
        print(f"audit_spec: unknown selector(s): {', '.join(bad)}", file=sys.stderr)
        return 2

    try:
        findings, files_seen, folders = audit(root, tests_dir, args.ears)
    except OSError as exc:
        print(f"audit_spec: could not read {root}: {exc}", file=sys.stderr)
        return 2

    if folders == 0:
        print(f"audit_spec: no spec.md, plan.md or tasks.md found under {root}", file=sys.stderr)
        return 2

    findings = filter_findings(findings, parse_selector(args.only), parse_selector(args.skip))

    if args.as_json:
        payload = {
            "version": VERSION,
            "root": str(root),
            "summary": {
                "error": sum(1 for f in findings if f.severity == "error"),
                "warn": sum(1 for f in findings if f.severity == "warn"),
                "info": sum(1 for f in findings if f.severity == "info"),
                "files": files_seen,
            },
            "findings": [f.as_dict() for f in findings],
        }
        print(json.dumps(payload, indent=2, sort_keys=False))
    else:
        print(render_text(findings, root.resolve(), files_seen, folders, args.fail_on))

    if args.fail_on == "never":
        return 0
    threshold = SEVERITY_ORDER[args.fail_on]
    failing = sum(1 for f in findings if SEVERITY_ORDER[f.severity] >= threshold)
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
