#!/usr/bin/env python3
"""Validate a threat model (JSON) for completeness and print a coverage report.

The model format is described in references/TEMPLATE.md. JSON is used rather than
YAML so the checker stays standard-library only; convert YAML with any tool you
trust (for example `yq -o=json`) before running it.

Checks (errors fail the run; warnings fail it only with --strict):

  E001  required top-level section missing or of the wrong type
  E002  duplicate identifier
  E003  reference to an unknown identifier
  E004  threat has neither a mitigation nor a valid risk acceptance
  E005  risk acceptance without owner, rationale or expiry
  E006  risk acceptance expired
  E007  data flow crossing a trust boundary has no threat targeting it
  E008  invalid enum value or malformed date / score
  W101  element has applicable STRIDE categories with no threat and no justification
  W102  threat marked "mitigated" but one of its mitigations is not implemented
  W103  mitigation without an ASVS 5.0 reference or with a malformed one
  W104  model review overdue
  W105  asset not carried by any data flow
  W106  entry point or actor not connected to any flow
  W107  threat without owner

Exit codes: 0 = no errors (and no warnings with --strict), 1 = findings,
2 = usage or parse error.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

STRIDE = ("S", "T", "R", "I", "D", "E")

# STRIDE-per-element (Microsoft SDL convention). Data stores holding audit logs are
# also exposed to Repudiation; flag them with "holds_logs": true.
APPLICABLE: dict[str, tuple[str, ...]] = {
    "external_entity": ("S", "R"),
    "process": STRIDE,
    "data_store": ("T", "I", "D"),
    "data_flow": ("T", "I", "D"),
}

ELEMENT_TYPES = ("external_entity", "process", "data_store")
THREAT_STATUSES = ("open", "mitigating", "mitigated", "accepted", "transferred", "avoided")
MITIGATION_STATUSES = ("planned", "in_progress", "implemented", "verified")
TRUST_LEVELS = ("untrusted", "partially_trusted", "trusted")
ASVS_RE = re.compile(r"^v5\.0\.0-\d{1,2}\.\d{1,2}\.\d{1,2}$|^V\d{1,2}(\.\d{1,2})?$")

REQUIRED_SECTIONS: dict[str, type] = {
    "system": dict,
    "assets": list,
    "actors": list,
    "trust_boundaries": list,
    "elements": list,
    "data_flows": list,
    "entry_points": list,
    "threats": list,
    "mitigations": list,
}


@dataclass
class Finding:
    code: str
    where: str
    message: str

    @property
    def is_error(self) -> bool:
        return self.code.startswith("E")


@dataclass
class Report:
    findings: list[Finding] = field(default_factory=list)
    coverage: list[dict[str, Any]] = field(default_factory=list)
    risk_table: list[dict[str, Any]] = field(default_factory=list)
    crossings: list[dict[str, Any]] = field(default_factory=list)

    def add(self, code: str, where: str, message: str) -> None:
        self.findings.append(Finding(code, where, message))

    @property
    def errors(self) -> list[Finding]:
        return [f for f in self.findings if f.is_error]

    @property
    def warnings(self) -> list[Finding]:
        return [f for f in self.findings if not f.is_error]


def parse_date(value: Any) -> dt.date | None:
    if not isinstance(value, str):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


def risk_band(score: int) -> str:
    """Likelihood (1-5) x impact (1-5) banding used throughout the skill."""
    if score >= 20:
        return "critical"
    if score >= 12:
        return "high"
    if score >= 6:
        return "medium"
    return "low"


def index_by_id(items: list[Any], section: str, report: Report) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for pos, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            report.add("E001", f"{section}[{pos}]", "entry must be an object with a string 'id'")
            continue
        if item["id"] in out:
            report.add("E002", f"{section}:{item['id']}", "duplicate id within section")
        out[item["id"]] = item
    return out


def check(model: dict[str, Any], today: dt.date) -> Report:
    report = Report()

    for name, expected in REQUIRED_SECTIONS.items():
        if not isinstance(model.get(name), expected):
            report.add("E001", name, f"section missing or not a {expected.__name__}")
    if report.errors:
        return report

    assets = index_by_id(model["assets"], "assets", report)
    actors = index_by_id(model["actors"], "actors", report)
    boundaries = index_by_id(model["trust_boundaries"], "trust_boundaries", report)
    elements = index_by_id(model["elements"], "elements", report)
    flows = index_by_id(model["data_flows"], "data_flows", report)
    entries = index_by_id(model["entry_points"], "entry_points", report)
    threats = index_by_id(model["threats"], "threats", report)
    mitigations = index_by_id(model["mitigations"], "mitigations", report)

    # Identifiers must be unique across the whole model, since threats target
    # elements and flows through a single namespace.
    seen: dict[str, str] = {}
    for section, table in (
        ("assets", assets), ("actors", actors), ("trust_boundaries", boundaries),
        ("elements", elements), ("data_flows", flows), ("entry_points", entries),
        ("threats", threats), ("mitigations", mitigations),
    ):
        for ident in table:
            if ident in seen and seen[ident] != section:
                report.add("E002", ident, f"id used in both {seen[ident]} and {section}")
            seen.setdefault(ident, section)

    # --- system / review cadence -------------------------------------------
    system = model["system"]
    for key in ("name", "owner", "last_reviewed", "next_review"):
        if not system.get(key):
            report.add("E001", f"system.{key}", "required field missing")
    next_review = parse_date(system.get("next_review"))
    if system.get("next_review") and next_review is None:
        report.add("E008", "system.next_review", "not an ISO date (YYYY-MM-DD)")
    elif next_review and next_review < today:
        report.add("W104", "system.next_review", f"review overdue since {next_review}")

    # --- actors / boundaries / elements ------------------------------------
    for ident, actor in actors.items():
        if actor.get("trust") not in TRUST_LEVELS:
            report.add("E008", f"actors:{ident}", f"trust must be one of {TRUST_LEVELS}")

    for ident, boundary in boundaries.items():
        parent = boundary.get("parent")
        if parent is not None and parent not in boundaries:
            report.add("E003", f"trust_boundaries:{ident}", f"unknown parent '{parent}'")

    for ident, element in elements.items():
        if element.get("type") not in ELEMENT_TYPES:
            report.add("E008", f"elements:{ident}", f"type must be one of {ELEMENT_TYPES}")
        boundary = element.get("boundary")
        if boundary is not None and boundary not in boundaries:
            report.add("E003", f"elements:{ident}", f"unknown boundary '{boundary}'")
        actor = element.get("actor")
        if actor is not None and actor not in actors:
            report.add("E003", f"elements:{ident}", f"unknown actor '{actor}'")

    # --- data flows and boundary crossings ---------------------------------
    carried_assets: set[str] = set()
    connected: set[str] = set()
    for ident, flow in flows.items():
        src, dst = flow.get("from"), flow.get("to")
        for end in (src, dst):
            if end not in elements:
                report.add("E003", f"data_flows:{ident}", f"unknown endpoint '{end}'")
        for asset in flow.get("assets", []):
            if asset not in assets:
                report.add("E003", f"data_flows:{ident}", f"unknown asset '{asset}'")
            carried_assets.add(asset)
        if src in elements and dst in elements:
            connected.update((src, dst))
            b_src = elements[src].get("boundary")
            b_dst = elements[dst].get("boundary")
            if b_src != b_dst:
                report.crossings.append(
                    {"flow": ident, "from_boundary": b_src or "(none)", "to_boundary": b_dst or "(none)"}
                )

    for ident in assets:
        if ident not in carried_assets and not assets[ident].get("at_rest_only"):
            report.add("W105", f"assets:{ident}", "not carried by any data flow (set at_rest_only if intended)")

    for ident, entry in entries.items():
        target = entry.get("element")
        if target not in elements and target not in flows:
            report.add("E003", f"entry_points:{ident}", f"unknown element or flow '{target}'")
        elif target in elements and target not in connected:
            report.add("W106", f"entry_points:{ident}", f"element '{target}' has no data flow")

    actor_elements = {e.get("actor") for e in elements.values() if e.get("actor")}
    for ident in actors:
        if ident not in actor_elements:
            report.add("W106", f"actors:{ident}", "not represented by any external entity element")

    # --- mitigations -------------------------------------------------------
    for ident, mit in mitigations.items():
        if mit.get("status") not in MITIGATION_STATUSES:
            report.add("E008", f"mitigations:{ident}", f"status must be one of {MITIGATION_STATUSES}")
        refs = mit.get("asvs", [])
        if not refs:
            report.add("W103", f"mitigations:{ident}", "no ASVS 5.0 requirement referenced")
        for ref in refs:
            if not isinstance(ref, str) or not ASVS_RE.match(ref):
                report.add("W103", f"mitigations:{ident}",
                           f"'{ref}' is not 'v5.0.0-<ch>.<sec>.<req>' or a 'V<ch>[.<sec>]' chapter ref")

    # --- threats -----------------------------------------------------------
    targeted: dict[str, set[str]] = {}
    for ident, threat in threats.items():
        where = f"threats:{ident}"
        status = threat.get("status")
        if status not in THREAT_STATUSES:
            report.add("E008", where, f"status must be one of {THREAT_STATUSES}")
        categories = threat.get("stride", [])
        if not categories or any(c not in STRIDE for c in categories):
            report.add("E008", where, "stride must be a non-empty list drawn from S,T,R,I,D,E")
        targets = threat.get("targets", [])
        if not targets:
            report.add("E003", where, "no targets")
        for target in targets:
            if target not in elements and target not in flows:
                report.add("E003", where, f"unknown target '{target}'")
            targeted.setdefault(target, set()).update(c for c in categories if c in STRIDE)
        if not threat.get("owner"):
            report.add("W107", where, "no owner")

        likelihood, impact = threat.get("likelihood"), threat.get("impact")
        score: int | None = None
        if isinstance(likelihood, int) and isinstance(impact, int) and 1 <= likelihood <= 5 and 1 <= impact <= 5:
            score = likelihood * impact
        else:
            report.add("E008", where, "likelihood and impact must be integers 1-5")

        mits = threat.get("mitigations", [])
        for mid in mits:
            if mid not in mitigations:
                report.add("E003", where, f"unknown mitigation '{mid}'")
        valid_mits = [m for m in mits if m in mitigations]

        acceptance = threat.get("acceptance")
        accepted_ok = False
        if status == "accepted" or acceptance:
            if not isinstance(acceptance, dict):
                report.add("E005", where, "status 'accepted' requires an 'acceptance' object")
            else:
                missing = [k for k in ("owner", "rationale", "expires") if not acceptance.get(k)]
                expires = parse_date(acceptance.get("expires"))
                if missing:
                    report.add("E005", where, f"acceptance missing {', '.join(missing)}")
                elif expires is None:
                    report.add("E008", where, "acceptance.expires is not an ISO date")
                elif expires < today:
                    report.add("E006", where, f"risk acceptance expired on {expires}; re-decide or mitigate")
                else:
                    accepted_ok = True

        acceptance_attempted = isinstance(acceptance, dict)
        if (not valid_mits and not accepted_ok and not acceptance_attempted
                and status not in ("transferred", "avoided")):
            report.add("E004", where, "no mitigation and no valid risk acceptance (owner + rationale + expiry)")
        if status == "transferred" and not threat.get("transferred_to"):
            report.add("E004", where, "status 'transferred' requires 'transferred_to'")

        if status == "mitigated":
            weak = [m for m in valid_mits if mitigations[m].get("status") not in ("implemented", "verified")]
            if weak:
                report.add("W102", where, f"marked mitigated but {', '.join(weak)} not implemented")

        report.risk_table.append({
            "threat": ident,
            "title": threat.get("title", ""),
            "score": score,
            "inherent": risk_band(score) if score else "?",
            "residual": threat.get("residual_risk", "?"),
            "status": status,
        })

    # --- boundary crossings must be threat-modelled -------------------------
    for crossing in report.crossings:
        if crossing["flow"] not in targeted:
            report.add("E007", f"data_flows:{crossing['flow']}",
                       f"crosses {crossing['from_boundary']} -> {crossing['to_boundary']} but no threat targets it")

    # --- STRIDE coverage per element ---------------------------------------
    nodes = [(i, e.get("type"), e) for i, e in elements.items()] + [(i, "data_flow", f) for i, f in flows.items()]
    for ident, etype, obj in nodes:
        applicable = list(APPLICABLE.get(etype, ()))
        if etype == "data_store" and obj.get("holds_logs"):
            applicable.insert(1, "R")
        not_applicable = obj.get("not_applicable", {}) or {}
        covered = targeted.get(ident, set())
        row = {"id": ident, "type": etype}
        gaps = []
        for cat in STRIDE:
            if cat not in applicable:
                row[cat] = "."
            elif cat in covered:
                row[cat] = "x"
            elif cat in not_applicable:
                row[cat] = "n/a"
            else:
                row[cat] = "-"
                gaps.append(cat)
        report.coverage.append(row)
        if gaps:
            report.add("W101", f"{etype}:{ident}",
                       f"no threat for {', '.join(gaps)} (add one or justify in not_applicable)")

    return report


def render_text(report: Report, model: dict[str, Any]) -> str:
    lines = [f"Threat model: {model.get('system', {}).get('name', '?')}", ""]
    lines.append("STRIDE coverage  (x covered, - gap, n/a justified, . not applicable)")
    header = f"  {'element':<28} {'type':<16} " + " ".join(f"{c:>3}" for c in STRIDE)
    lines += [header, "  " + "-" * (len(header) - 2)]
    for row in report.coverage:
        lines.append(f"  {row['id']:<28} {row['type']:<16} " + " ".join(f"{row[c]:>3}" for c in STRIDE))
    applicable_cells = sum(1 for r in report.coverage for c in STRIDE if r[c] != ".")
    done_cells = sum(1 for r in report.coverage for c in STRIDE if r[c] in ("x", "n/a"))
    pct = 100 * done_cells / applicable_cells if applicable_cells else 100.0
    lines += ["", f"  coverage: {done_cells}/{applicable_cells} applicable cells ({pct:.0f}%)", ""]

    lines.append("Trust-boundary crossings")
    for c in report.crossings or [{"flow": "(none)", "from_boundary": "", "to_boundary": ""}]:
        lines.append(f"  {c['flow']:<12} {c['from_boundary']} -> {c['to_boundary']}")
    lines.append("")

    lines.append("Risk register (likelihood x impact)")
    for r in sorted(report.risk_table, key=lambda r: -(r["score"] or 0)):
        lines.append(f"  {r['threat']:<10} {str(r['score']):>3} {r['inherent']:<9} residual={r['residual']:<9} "
                     f"{r['status']:<12} {r['title']}")
    lines.append("")

    for label, items in (("Errors", report.errors), ("Warnings", report.warnings)):
        lines.append(f"{label} ({len(items)})")
        for f in items:
            lines.append(f"  {f.code}  {f.where}: {f.message}")
        lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate a JSON threat model for completeness and print a STRIDE coverage report.",
        epilog="Exit codes: 0 ok, 1 findings (errors, or warnings with --strict), 2 usage/parse error.",
    )
    parser.add_argument("model", type=Path, help="path to the threat model JSON file")
    parser.add_argument("--strict", action="store_true", help="treat warnings as failures")
    parser.add_argument("--json", action="store_true", help="emit a machine-readable report")
    parser.add_argument("--today", type=dt.date.fromisoformat, default=dt.date.today(),
                        help="evaluation date YYYY-MM-DD (default: today); useful for reproducible CI")
    args = parser.parse_args(argv)

    try:
        model = json.loads(args.model.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"error: cannot read {args.model}: {exc}", file=sys.stderr)
        return 2
    if not isinstance(model, dict):
        print("error: top level must be a JSON object", file=sys.stderr)
        return 2

    report = check(model, args.today)

    if args.json:
        print(json.dumps({
            "errors": [f.__dict__ for f in report.errors],
            "warnings": [f.__dict__ for f in report.warnings],
            "coverage": report.coverage,
            "crossings": report.crossings,
            "risks": report.risk_table,
        }, indent=2))
    else:
        print(render_text(report, model))

    if report.errors or (args.strict and report.warnings):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
