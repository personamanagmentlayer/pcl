#!/usr/bin/env python3
"""Lint Sigma rules for house conventions and MITRE ATT&CK v19 tag hygiene.

Stdlib only, no YAML library: a line-oriented parser reads top-level keys and their
indented blocks, which is enough for the conventions checked here. It complements, and
does not replace, full validation with `sigma check` (pySigma).

Checks (code: meaning)
  E001 missing required key            E002 id is not a UUID
  E003 invalid status                  E004 invalid level
  E005 date not YYYY-MM-DD             E006 logsource lacks category/product/service
  E007 detection lacks condition       E008 condition references undefined identifier
  E009 duplicate id across files       E010 malformed tag
  E011 retired ATT&CK tactic tag       E012 revoked ATT&CK technique (replacement given)
  E013 invalid correlation block       E014 unparseable document
  W101 id is not a version-4 UUID      W102 no attack.* technique tag
  W103 no falsepositives               W104 detection identifier never used in condition
  W105 tactic tag uses underscores     W106 missing description/author/references
  W107 correlation without group-by

Exit codes: 0 clean (warnings allowed unless --strict), 1 findings, 2 usage or I/O error.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

ATTACK_VERSION = "19"
TACTICS_V19 = {
    "reconnaissance", "resource-development", "initial-access", "execution", "persistence",
    "privilege-escalation", "stealth", "defense-impairment", "credential-access", "discovery",
    "lateral-movement", "collection", "command-and-control", "exfiltration", "impact",
}
RETIRED_TACTICS = {
    "defense-evasion": "split in ATT&CK v19: use attack.stealth (TA0005) or attack.defense-impairment (TA0112)",
}
# Revoked in ATT&CK v19 (Defense Evasion split); value = replacement technique.
REVOKED_TECHNIQUES = {
    "t1562": "t1685", "t1562.001": "t1685", "t1562.002": "t1685.001", "t1562.003": "t1690",
    "t1562.004": "t1686", "t1562.006": "t1685", "t1562.007": "t1686.001",
    "t1562.008": "t1685.002", "t1562.009": "t1688", "t1562.010": "t1689",
    "t1562.011": "t1685.003", "t1562.012": "t1685.004", "t1562.013": "t1686.002",
    "t1070.001": "t1685.005", "t1070.002": "t1685.006",
}
STATUSES = {"stable", "test", "experimental", "deprecated", "unsupported"}
LEVELS = {"informational", "low", "medium", "high", "critical"}
CORRELATION_TYPES = {"event_count", "value_count", "temporal", "temporal_ordered",
                     "value_sum", "value_avg", "value_percentile"}
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{12}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TAG_RE = re.compile(r"^[a-z0-9_-]+(\.[a-z0-9_.-]+)+$")
TECHNIQUE_RE = re.compile(r"^t\d{4}(\.\d{3})?$")
OTHER_ATTACK_RE = re.compile(r"^[gsc]\d{4}$")          # groups, software, campaigns
TOP_KEY_RE = re.compile(r"^([A-Za-z_][\w-]*):\s*(.*)$")
CONDITION_KEYWORDS = {"and", "or", "not", "of", "all", "them", "1", "any"}


@dataclass
class Finding:
    path: str
    line: int
    severity: str          # "error" | "warning"
    code: str
    message: str


@dataclass
class Document:
    path: Path
    start_line: int
    keys: dict[str, tuple[int, str, list[tuple[int, str]]]]   # key -> (line, inline, block)


def strip_quotes(value: str) -> str:
    value = value.split(" #", 1)[0].strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1]
    return value


def split_documents(path: Path, text: str) -> list[Document]:
    docs: list[Document] = []
    current: dict = {}
    start, last_key = 1, None
    for number, raw in enumerate(text.splitlines(), start=1):
        line = raw.rstrip("\n")
        if line.strip() == "---":
            if current:
                docs.append(Document(path, start, current))
            current, start, last_key = {}, number + 1, None
            continue
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = TOP_KEY_RE.match(line)
        if match and not line[0].isspace():
            last_key = match.group(1)
            current[last_key] = (number, match.group(2).strip(), [])
        elif last_key is not None:
            current[last_key][2].append((number, line))
    if current:
        docs.append(Document(path, start, current))
    return docs


def list_items(block: list[tuple[int, str]]) -> list[tuple[int, str]]:
    return [(n, strip_quotes(l.strip()[1:].strip())) for n, l in block if l.strip().startswith("- ")]


def children(block: list[tuple[int, str]]) -> dict[str, tuple[int, str]]:
    """First-level children of an indented mapping block: name -> (line, inline value)."""
    indents = [len(l) - len(l.lstrip()) for _, l in block if TOP_KEY_RE.match(l.strip())]
    if not indents:
        return {}
    level = min(indents)
    out = {}
    for n, l in block:
        if len(l) - len(l.lstrip()) == level:
            m = TOP_KEY_RE.match(l.strip())
            if m:
                out[m.group(1).split("|")[0]] = (n, m.group(2).strip())
    return out


class Linter:
    def __init__(self) -> None:
        self.findings: list[Finding] = []
        self.ids: dict[str, str] = {}

    def add(self, doc: Document, line: int, severity: str, code: str, message: str) -> None:
        self.findings.append(Finding(str(doc.path), line, severity, code, message))

    def lint_file(self, path: Path) -> None:
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            self.findings.append(Finding(str(path), 0, "error", "E014", f"cannot read: {exc}"))
            return
        docs = split_documents(path, text)
        if not docs:
            self.findings.append(Finding(str(path), 1, "error", "E014", "no YAML mapping found"))
        for doc in docs:
            self.lint_document(doc)

    def lint_document(self, doc: Document) -> None:
        k = doc.keys
        kind = "correlation" if "correlation" in k else "filter" if "filter" in k and "detection" not in k else "rule"
        required = {"rule": ["title", "id", "status", "logsource", "detection", "level", "date"],
                    "correlation": ["title", "id", "correlation"],
                    "filter": ["title", "logsource", "filter"]}[kind]
        for key in required:
            if key not in k:
                self.add(doc, doc.start_line, "error", "E001", f"{kind} is missing required key '{key}'")
        self.check_common(doc, kind)
        if kind == "rule":
            self.check_logsource(doc)
            self.check_detection(doc)
        elif kind == "correlation":
            self.check_correlation(doc)
        elif kind == "filter":
            self.check_logsource(doc)

    def check_common(self, doc: Document, kind: str) -> None:
        k = doc.keys
        if "id" in k:
            line, value, _ = k["id"]
            rid = strip_quotes(value).lower()
            m = UUID_RE.match(rid)
            if not m:
                self.add(doc, line, "error", "E002", f"id '{rid}' is not a UUID")
            else:
                if m.group(1) != "4" or m.group(2) not in "89ab":
                    self.add(doc, line, "warning", "W101", "id should be a random RFC 9562 version-4 UUID")
                if rid in self.ids and self.ids[rid] != f"{doc.path}:{line}":
                    self.add(doc, line, "error", "E009", f"duplicate id, first seen at {self.ids[rid]}")
                self.ids.setdefault(rid, f"{doc.path}:{line}")
        if "status" in k:
            line, value, _ = k["status"]
            if strip_quotes(value) not in STATUSES:
                self.add(doc, line, "error", "E003", f"status '{value}' not in {sorted(STATUSES)}")
        if "level" in k:
            line, value, _ = k["level"]
            if strip_quotes(value) not in LEVELS:
                self.add(doc, line, "error", "E004", f"level '{value}' not in {sorted(LEVELS)}")
        for key in ("date", "modified"):
            if key in k:
                line, value, _ = k[key]
                if not DATE_RE.match(strip_quotes(value)):
                    self.add(doc, line, "error", "E005", f"{key} '{value}' must be YYYY-MM-DD (Sigma 2.x)")
        if kind == "rule":
            missing = [x for x in ("description", "author", "references") if x not in k]
            if missing:
                self.add(doc, doc.start_line, "warning", "W106", f"missing {', '.join(missing)}")
            if "falsepositives" not in k:
                self.add(doc, doc.start_line, "warning", "W103", "no falsepositives: say what benign activity looks like")
        self.check_tags(doc, kind)

    def check_tags(self, doc: Document, kind: str) -> None:
        if "tags" not in doc.keys:
            if kind == "rule":
                self.add(doc, doc.start_line, "warning", "W102", "no tags: map the rule to an ATT&CK technique")
            return
        has_technique = False
        for line, tag in list_items(doc.keys["tags"][2]):
            if not TAG_RE.match(tag):
                self.add(doc, line, "error", "E010", f"tag '{tag}' must be lowercase namespace.value")
                continue
            namespace, _, value = tag.partition(".")
            if namespace != "attack":
                continue
            if value in RETIRED_TACTICS:
                self.add(doc, line, "error", "E011", f"attack.{value}: {RETIRED_TACTICS[value]}")
            elif value.replace("_", "-") in TACTICS_V19 and "_" in value:
                self.add(doc, line, "warning", "W105", f"use attack.{value.replace('_', '-')} (hyphens)")
            elif value in REVOKED_TECHNIQUES:
                self.add(doc, line, "error", "E012",
                         f"attack.{value} revoked in ATT&CK v{ATTACK_VERSION}: use attack.{REVOKED_TECHNIQUES[value]}")
                has_technique = True
            elif TECHNIQUE_RE.match(value):
                has_technique = True
            elif value not in TACTICS_V19 and not OTHER_ATTACK_RE.match(value):
                self.add(doc, line, "error", "E010", f"attack.{value} is not an ATT&CK v{ATTACK_VERSION} tactic, technique, group or software ID")
        if kind == "rule" and not has_technique:
            self.add(doc, doc.keys["tags"][0], "warning", "W102", "no attack.tNNNN technique tag")

    def check_logsource(self, doc: Document) -> None:
        if "logsource" not in doc.keys:
            return
        line, _, block = doc.keys["logsource"]
        if not set(children(block)) & {"category", "product", "service"}:
            self.add(doc, line, "error", "E006", "logsource needs at least one of category, product, service")

    def check_detection(self, doc: Document) -> None:
        if "detection" not in doc.keys:
            return
        line, _, block = doc.keys["detection"]
        items = children(block)
        if "condition" not in items:
            self.add(doc, line, "error", "E007", "detection has no condition")
            return
        cond_line, condition = items["condition"]
        if not condition:   # list form: "condition:" followed by "- expr" lines
            condition = " or ".join(v for _, v in list_items([b for b in block if b[0] > cond_line]))
        identifiers = [i for i in items if i != "condition"]
        used: set[str] = set()
        for token in re.findall(r"[A-Za-z0-9_*]+", strip_quotes(condition)):
            if token.lower() in CONDITION_KEYWORDS or token.isdigit():
                continue
            matched = [i for i in identifiers if fnmatch.fnmatchcase(i, token)]
            if not matched:
                self.add(doc, cond_line, "error", "E008", f"condition references undefined '{token}'")
            used.update(matched)
        if re.search(r"\bthem\b", condition):
            used.update(i for i in identifiers if not i.startswith("_"))
        for ident in identifiers:
            if ident not in used:
                self.add(doc, items[ident][0], "warning", "W104", f"'{ident}' is never used in the condition")

    def check_correlation(self, doc: Document) -> None:
        line, _, block = doc.keys["correlation"]
        items = children(block)
        ctype = strip_quotes(items.get("type", (line, ""))[1])
        if ctype not in CORRELATION_TYPES:
            self.add(doc, line, "error", "E013", f"correlation type '{ctype}' not in {sorted(CORRELATION_TYPES)}")
        if "rules" not in items:
            self.add(doc, line, "error", "E013", "correlation needs 'rules'")
        timespan = strip_quotes(items.get("timespan", (line, ""))[1])
        if not re.fullmatch(r"\d+[smhd]", timespan):
            self.add(doc, line, "error", "E013", f"timespan '{timespan}' must be <number><s|m|h|d>")
        if ctype not in {"temporal", "temporal_ordered"} and "condition" not in items:
            self.add(doc, line, "error", "E013", f"{ctype} correlation needs a condition")
        if "group-by" not in items:
            self.add(doc, line, "warning", "W107", "correlation without group-by aggregates across everything")


def collect(paths: list[str]) -> list[Path]:
    files: list[Path] = []
    for p in map(Path, paths):
        if p.is_dir():
            files.extend(sorted(x for x in p.rglob("*") if x.suffix in {".yml", ".yaml"}))
        elif p.exists():
            files.append(p)
        else:
            raise FileNotFoundError(p)
    return files


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=f"Lint Sigma rules for house conventions and ATT&CK v{ATTACK_VERSION} tags (stdlib only).",
        epilog="Exit codes: 0 clean, 1 findings (errors, or warnings with --strict), 2 usage/I-O error.")
    parser.add_argument("paths", nargs="+", help="rule files or directories (searched for *.yml, *.yaml)")
    parser.add_argument("--format", choices=["text", "json"], default="text", help="output format")
    parser.add_argument("--strict", action="store_true", help="treat warnings as failures")
    args = parser.parse_args(argv)
    try:
        files = collect(args.paths)
    except FileNotFoundError as exc:
        print(f"sigma_lint: no such file or directory: {exc}", file=sys.stderr)
        return 2
    linter = Linter()
    for f in files:
        linter.lint_file(f)
    errors = sum(1 for f in linter.findings if f.severity == "error")
    warnings = len(linter.findings) - errors
    if args.format == "json":
        print(json.dumps({"files": len(files), "errors": errors, "warnings": warnings,
                          "findings": [asdict(f) for f in linter.findings]}, indent=2))
    else:
        for f in linter.findings:
            print(f"{f.path}:{f.line}: {f.severity} {f.code} {f.message}")
        print(f"{len(files)} file(s), {errors} error(s), {warnings} warning(s)", file=sys.stderr)
    return 1 if errors or (args.strict and warnings) else 0


if __name__ == "__main__":
    sys.exit(main())
