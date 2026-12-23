#!/usr/bin/env python3
"""Validate a security findings file and render a Markdown report sorted by severity.

The findings format is defined by FINDINGS_SCHEMA below (JSON Schema draft 2020-12
subset). Print it with `findings_report.py schema`. Validation covers the schema
plus audit rules a schema cannot express: unique IDs, risk acceptance with an
approver and expiry, a passing retest before `verified-fixed`, overdue items,
CVSS-band versus severity consistency, and KEV-listed issues rated below high.

Subcommands:
  validate FILE        check the file; print errors and warnings
  render FILE          validate, then write a Markdown report (stdout or -o)
  schema               print the JSON Schema

Exit codes:
  0  valid (warnings allowed unless --strict)
  1  validation errors (or warnings with --strict)
  2  usage, I/O or JSON parse error

Standard library only; Python 3.11+. No network access.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from typing import Any

SEVERITIES = ["critical", "high", "medium", "low", "info"]
OPEN_STATUSES = {"open", "in-progress", "fixed-pending-retest"}
STATUSES = sorted(OPEN_STATUSES | {"verified-fixed", "risk-accepted", "false-positive"})
CVSS4_BASE = (
    r"CVSS:4\.0/AV:[NALP]/AC:[LH]/AT:[NP]/PR:[NLH]/UI:[NPA]"
    r"/VC:[HLN]/VI:[HLN]/VA:[HLN]/SC:[HLN]/SI:[HLN]/SA:[HLN]"
    r"(/[A-Z]{1,3}:[A-Z])*"
)
DATE = {"type": "string", "format": "date"}
TEXT = {"type": "string", "minLength": 1}

FINDINGS_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://pcl.dev/schemas/security-findings/1.0.json",
    "title": "Security findings report",
    "type": "object",
    "required": ["engagement", "findings"],
    "additionalProperties": False,
    "properties": {
        "engagement": {
            "type": "object",
            "required": ["id", "title", "client", "assessors", "type", "start", "end", "scope"],
            "additionalProperties": False,
            "properties": {
                "id": TEXT,
                "title": TEXT,
                "client": TEXT,
                "assessors": {"type": "array", "minItems": 1, "items": TEXT},
                "type": {
                    "type": "string",
                    "enum": ["secure-code-review", "security-audit", "asvs-verification",
                             "penetration-test", "compliance-readiness"],
                },
                "start": DATE,
                "end": DATE,
                "asvs_level": {"type": "integer", "minimum": 1, "maximum": 3},
                "scope": {
                    "type": "object",
                    "required": ["in_scope"],
                    "additionalProperties": False,
                    "properties": {
                        "in_scope": {"type": "array", "minItems": 1, "items": TEXT},
                        "out_of_scope": {"type": "array", "items": TEXT},
                        "commit": {"type": "string", "pattern": r"^[0-9a-f]{7,64}$"},
                        "limitations": {"type": "array", "items": TEXT},
                    },
                },
                "methodology": TEXT,
            },
        },
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["id", "title", "severity", "status", "discovered", "locations",
                             "description", "impact", "evidence", "reproduction", "recommendation"],
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string", "pattern": r"^[A-Z][A-Z0-9]*-[0-9]{3,}$"},
                    "title": TEXT,
                    "severity": {"type": "string", "enum": SEVERITIES},
                    "severity_rationale": TEXT,
                    "status": {"type": "string", "enum": STATUSES},
                    "discovered": DATE,
                    "cvss": {
                        "type": "object",
                        "required": ["vector", "score"],
                        "additionalProperties": False,
                        "properties": {
                            "vector": {"type": "string", "pattern": f"^{CVSS4_BASE}$"},
                            "score": {"type": "number", "minimum": 0, "maximum": 10},
                        },
                    },
                    "epss": {"type": "number", "minimum": 0, "maximum": 1},
                    "kev": {"type": "boolean"},
                    "cwe": {"type": "array", "items": {"type": "string", "pattern": r"^CWE-[0-9]+$"}},
                    "owasp": {"type": "array", "items": {"type": "string", "pattern": r"^A(0[1-9]|10):2025$"}},
                    "asvs": {"type": "array", "items": {"type": "string", "pattern": r"^v5\.0\.[0-9]+-[0-9]+\.[0-9]+\.[0-9]+$"}},
                    "locations": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "minProperties": 1,
                            "additionalProperties": False,
                            "properties": {
                                "file": TEXT,
                                "line": {"type": "integer", "minimum": 1},
                                "commit": {"type": "string", "pattern": r"^[0-9a-f]{7,64}$"},
                                "endpoint": TEXT,
                                "component": TEXT,
                            },
                        },
                    },
                    "description": TEXT,
                    "impact": TEXT,
                    "evidence": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["type", "ref"],
                            "additionalProperties": False,
                            "properties": {
                                "type": {"type": "string", "enum": ["code", "request", "response", "screenshot",
                                                                    "log", "tool-output", "config", "interview",
                                                                    "document"]},
                                "ref": TEXT,
                                "sha256": {"type": "string", "pattern": r"^[0-9a-f]{64}$"},
                                "note": TEXT,
                            },
                        },
                    },
                    "reproduction": TEXT,
                    "recommendation": TEXT,
                    "references": {"type": "array", "items": TEXT},
                    "owner": TEXT,
                    "due": DATE,
                    "risk_acceptance": {
                        "type": "object",
                        "required": ["approver", "rationale", "expires"],
                        "additionalProperties": False,
                        "properties": {"approver": TEXT, "rationale": TEXT, "expires": DATE},
                    },
                    "retest": {
                        "type": "object",
                        "required": ["date", "result", "evidence"],
                        "additionalProperties": False,
                        "properties": {
                            "date": DATE,
                            "result": {"type": "string", "enum": ["pass", "fail", "partial"]},
                            "evidence": TEXT,
                            "commit": {"type": "string", "pattern": r"^[0-9a-f]{7,64}$"},
                        },
                    },
                },
            },
        },
    },
}

TYPES = {
    "object": dict, "array": list, "string": str, "boolean": bool,
    "integer": int, "number": (int, float),
}


def schema_errors(value: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    """Validate the JSON Schema subset used by FINDINGS_SCHEMA."""
    errors: list[str] = []
    expected = schema.get("type")
    if expected:
        py_type = TYPES[expected]
        is_bool = isinstance(value, bool)
        if not isinstance(value, py_type) or (is_bool and expected in ("integer", "number")):
            return [f"{path}: expected {expected}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: {value!r} not one of {schema['enum']}")
    if isinstance(value, str):
        if len(value.strip()) < schema.get("minLength", 0):
            errors.append(f"{path}: must not be empty")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"{path}: {value!r} does not match {schema['pattern']}")
        if schema.get("format") == "date":
            try:
                dt.date.fromisoformat(value)
            except ValueError:
                errors.append(f"{path}: {value!r} is not an ISO date (YYYY-MM-DD)")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: {value} < {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: {value} > {schema['maximum']}")
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errors.append(f"{path}: needs at least {schema['minItems']} item(s)")
        for i, item in enumerate(value):
            errors += schema_errors(item, schema.get("items", {}), f"{path}[{i}]")
    if isinstance(value, dict):
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}: missing required '{key}'")
        if len(value) < schema.get("minProperties", 0):
            errors.append(f"{path}: needs at least {schema['minProperties']} propert(ies)")
        for key, item in value.items():
            if key in props:
                errors += schema_errors(item, props[key], f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                errors.append(f"{path}: unexpected property '{key}'")
    return errors


def cvss_band(score: float) -> str:
    """FIRST CVSS qualitative severity scale (unchanged in v4.0)."""
    if score == 0:
        return "info"
    if score < 4.0:
        return "low"
    if score < 7.0:
        return "medium"
    if score < 9.0:
        return "high"
    return "critical"


def audit_rules(doc: dict[str, Any], as_of: dt.date) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    eng = doc["engagement"]
    if eng["end"] < eng["start"]:
        errors.append("$.engagement: end date precedes start date")
    seen: set[str] = set()
    for f in doc["findings"]:
        fid = f["id"]
        where = f"finding {fid}"
        if fid in seen:
            errors.append(f"{where}: duplicate id")
        seen.add(fid)
        status = f["status"]
        if status == "risk-accepted":
            ra = f.get("risk_acceptance")
            if not ra:
                errors.append(f"{where}: risk-accepted requires risk_acceptance (approver, rationale, expires)")
            elif dt.date.fromisoformat(ra["expires"]) < as_of:
                warnings.append(f"{where}: risk acceptance expired on {ra['expires']}; re-approve or remediate")
        if status == "verified-fixed":
            rt = f.get("retest")
            if not rt or rt["result"] != "pass":
                errors.append(f"{where}: verified-fixed requires a retest with result 'pass'")
        if status in OPEN_STATUSES and "due" in f and dt.date.fromisoformat(f["due"]) < as_of:
            warnings.append(f"{where}: overdue since {f['due']}")
        if status in OPEN_STATUSES and f["severity"] in ("critical", "high") and "owner" not in f:
            warnings.append(f"{where}: {f['severity']} finding has no owner")
        if "cvss" in f:
            band = cvss_band(f["cvss"]["score"])
            if band != f["severity"] and "severity_rationale" not in f:
                warnings.append(
                    f"{where}: severity '{f['severity']}' differs from CVSS band '{band}' "
                    "without severity_rationale"
                )
        if f.get("kev") and SEVERITIES.index(f["severity"]) > SEVERITIES.index("high"):
            warnings.append(f"{where}: listed in CISA KEV but rated {f['severity']}")
        if not any(e["type"] != "interview" for e in f["evidence"]):
            warnings.append(f"{where}: only interview evidence; corroborate with an artefact")
    return errors, warnings


def validate(doc: Any, as_of: dt.date) -> tuple[list[str], list[str]]:
    errors = schema_errors(doc, FINDINGS_SCHEMA)
    if errors:
        return errors, []
    return audit_rules(doc, as_of)


def sort_key(f: dict[str, Any]) -> tuple:
    return (
        SEVERITIES.index(f["severity"]),
        0 if f["status"] in OPEN_STATUSES else 1,
        0 if f.get("kev") else 1,
        -f.get("epss", 0.0),
        -f.get("cvss", {}).get("score", 0.0),
        f["id"],
    )


def cell(text: Any) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def render(doc: dict[str, Any], include_closed: bool) -> str:
    eng = doc["engagement"]
    findings = sorted(doc["findings"], key=sort_key)
    shown = [f for f in findings if include_closed or f["status"] in OPEN_STATUSES or f["status"] == "risk-accepted"]
    out: list[str] = [f"# {eng['title']}", ""]
    out += [
        "| Engagement | Value |", "| --- | --- |",
        f"| ID | {cell(eng['id'])} |",
        f"| Client | {cell(eng['client'])} |",
        f"| Type | {eng['type']} |",
        f"| Period | {eng['start']} to {eng['end']} |",
        f"| Assessors | {cell(', '.join(eng['assessors']))} |",
    ]
    if "asvs_level" in eng:
        out.append(f"| ASVS 5.0 level | L{eng['asvs_level']} |")
    if "commit" in eng["scope"]:
        out.append(f"| Commit reviewed | `{eng['scope']['commit']}` |")
    out += ["", "## Scope", "", "In scope:", ""] + [f"- {s}" for s in eng["scope"]["in_scope"]]
    if eng["scope"].get("out_of_scope"):
        out += ["", "Out of scope:", ""] + [f"- {s}" for s in eng["scope"]["out_of_scope"]]
    if eng["scope"].get("limitations"):
        out += ["", "Limitations (coverage not achieved):", ""] + [f"- {s}" for s in eng["scope"]["limitations"]]

    out += ["", "## Summary", "", "| Severity | Open | Risk-accepted | Closed | Total |", "| --- | --- | --- | --- | --- |"]
    for sev in SEVERITIES:
        group = [f for f in findings if f["severity"] == sev]
        opened = sum(f["status"] in OPEN_STATUSES for f in group)
        accepted = sum(f["status"] == "risk-accepted" for f in group)
        out.append(f"| {sev.title()} | {opened} | {accepted} | {len(group) - opened - accepted} | {len(group)} |")

    out += ["", "## Findings Index", ""]
    if not shown:
        out.append("No open findings." if not include_closed else "No findings.")
    else:
        out += ["| ID | Title | Severity | CVSS 4.0 | KEV | EPSS | Status | Owner | Due |",
                "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
        for f in shown:
            cvss = f"{f['cvss']['score']:.1f}" if "cvss" in f else "—"
            epss = f"{f['epss']:.2f}" if "epss" in f else "—"
            out.append(
                f"| [{f['id']}](#{f['id'].lower()}) | {cell(f['title'])} | {f['severity'].title()} | {cvss} | "
                f"{'yes' if f.get('kev') else '—'} | {epss} | {f['status']} | {cell(f.get('owner', '—'))} | "
                f"{f.get('due', '—')} |"
            )

    out += ["", "## Detailed Findings"]
    for f in shown:
        out += ["", f"### {f['id']}", "", f"**{f['title']}**", ""]
        meta = [f"Severity: **{f['severity'].title()}**", f"Status: {f['status']}"]
        if "cvss" in f:
            meta.append(f"CVSS: {f['cvss']['score']:.1f} (`{f['cvss']['vector']}`)")
        if f.get("cwe"):
            meta.append("CWE: " + ", ".join(f["cwe"]))
        if f.get("owasp"):
            meta.append("OWASP: " + ", ".join(f["owasp"]))
        if f.get("asvs"):
            meta.append("ASVS: " + ", ".join(f["asvs"]))
        out += [f"- {m}" for m in meta]
        if "severity_rationale" in f:
            out += ["", f"Severity rationale: {f['severity_rationale']}"]
        locs = []
        for loc in f["locations"]:
            if "file" in loc:
                ref = loc["file"] + (f":{loc['line']}" if "line" in loc else "")
                ref += f" @ {loc['commit'][:12]}" if "commit" in loc else ""
                locs.append(f"`{ref}`")
            else:
                locs.append(f"`{loc.get('endpoint') or loc.get('component')}`")
        out += ["", "**Location:** " + ", ".join(locs)]
        for heading, key in (("Description", "description"), ("Impact", "impact"),
                             ("Reproduction", "reproduction"), ("Recommendation", "recommendation")):
            out += ["", f"**{heading}.**", "", f[key]]
        out += ["", "**Evidence.**", ""]
        for e in f["evidence"]:
            digest = f" (sha256 `{e['sha256'][:16]}…`)" if "sha256" in e else ""
            note = f" — {e['note']}" if "note" in e else ""
            out.append(f"- {e['type']}: `{e['ref']}`{digest}{note}")
        if "risk_acceptance" in f:
            ra = f["risk_acceptance"]
            out += ["", f"**Risk accepted** by {ra['approver']} until {ra['expires']}: {ra['rationale']}"]
        if "retest" in f:
            rt = f["retest"]
            out += ["", f"**Retest** {rt['date']}: {rt['result']} — {rt['evidence']}"]
        if f.get("references"):
            out += ["", "**References.**", ""] + [f"- {r}" for r in f["references"]]
    return "\n".join(out) + "\n"


def load(path: str) -> Any:
    text = sys.stdin.read() if path == "-" else open(path, encoding="utf-8").read()
    return json.loads(text)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate a security findings JSON file and render a Markdown report sorted by severity.",
        epilog="Exit codes: 0 valid, 1 validation errors (or warnings with --strict), 2 usage/IO/parse error.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    for name, help_text in (("validate", "validate a findings file"), ("render", "validate and render Markdown")):
        p = sub.add_parser(name, help=help_text)
        p.add_argument("file", help="findings JSON file, or - for stdin")
        p.add_argument("--as-of", type=dt.date.fromisoformat, default=dt.date.today(),
                       help="date used for overdue and expiry checks (YYYY-MM-DD; default today)")
        p.add_argument("--strict", action="store_true", help="treat warnings as errors")
        if name == "render":
            p.add_argument("-o", "--output", help="write the report here instead of stdout")
            p.add_argument("--include-closed", action="store_true",
                           help="also detail verified-fixed and false-positive findings")
    sub.add_parser("schema", help="print the JSON Schema for the findings format")
    args = parser.parse_args(argv)

    if args.command == "schema":
        print(json.dumps(FINDINGS_SCHEMA, indent=2))
        return 0

    try:
        doc = load(args.file)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    errors, warnings = validate(doc, args.as_of)
    for e in errors:
        print(f"ERROR   {e}", file=sys.stderr)
    for w in warnings:
        print(f"WARNING {w}", file=sys.stderr)
    if errors or (args.strict and warnings):
        return 1

    if args.command == "validate":
        print(f"ok: {len(doc['findings'])} finding(s), {len(warnings)} warning(s)", file=sys.stderr)
        return 0

    report = render(doc, args.include_closed)
    if args.output:
        try:
            with open(args.output, "w", encoding="utf-8") as fh:
                fh.write(report)
        except OSError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
    else:
        sys.stdout.write(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
