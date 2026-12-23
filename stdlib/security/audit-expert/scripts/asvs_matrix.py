#!/usr/bin/env python3
"""Build and summarise an OWASP ASVS 5.0 verification matrix.

`init` reads the official ASVS CSV export (columns: chapter_id, chapter_name,
section_id, section_name, req_id, req_description, L), keeps the requirements up
to the chosen level (levels are cumulative) and writes a matrix CSV with columns
for the verification method, verdict, evidence and finding ID.

`summary` reads a filled matrix and reports, per chapter, how many requirements
passed, failed, were not applicable or were not verified, plus any blank or
invalid verdicts. ASVS reports must cover every requirement checked, not only
failures, so blanks are errors.

The official CSV ships in the ASVS repository, e.g.
5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv

Exit codes:
  init:     0 written, 2 usage or input error
  summary:  0 complete; 1 blank/invalid verdicts, n/a without rationale, or
            (with --fail-on-fail) any failed requirement; 2 usage or input error

Standard library only; Python 3.11+. No network access.
"""

from __future__ import annotations

import argparse
import csv
import sys
from collections import Counter, defaultdict

VERDICTS = ("pass", "fail", "n/a", "not-verified")
METHODS = ("code", "test", "config", "documentation", "interview", "")
MATRIX_FIELDS = ["req_id", "level", "chapter", "section", "requirement",
                 "method", "verdict", "evidence", "finding_id", "notes"]
SOURCE_FIELDS = {"chapter_id", "chapter_name", "section_id", "section_name", "req_id", "req_description", "L"}


def versioned(req_id: str, version: str) -> str:
    """'V8.2.2' -> 'v5.0.0-8.2.2' (the citation format recommended by ASVS)."""
    return f"v{version}-{req_id.lstrip('Vv')}"


def cmd_init(args: argparse.Namespace) -> int:
    try:
        with open(args.csv, newline="", encoding="utf-8-sig") as fh:
            reader = csv.DictReader(fh)
            missing = SOURCE_FIELDS - set(reader.fieldnames or [])
            if missing:
                print(f"error: not an ASVS CSV export; missing columns {sorted(missing)}", file=sys.stderr)
                return 2
            rows = [r for r in reader if r["L"].strip().isdigit() and int(r["L"]) <= args.level]
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if args.chapters:
        wanted = {c.upper() if c.upper().startswith("V") else f"V{c}" for c in args.chapters}
        rows = [r for r in rows if r["chapter_id"].upper() in wanted]
    if not rows:
        print("error: no requirements selected", file=sys.stderr)
        return 2

    out = open(args.output, "w", newline="", encoding="utf-8") if args.output else sys.stdout
    try:
        writer = csv.DictWriter(out, fieldnames=MATRIX_FIELDS)
        writer.writeheader()
        for r in rows:
            writer.writerow({
                "req_id": versioned(r["req_id"], args.version),
                "level": r["L"],
                "chapter": f"{r['chapter_id']} {r['chapter_name']}",
                "section": f"{r['section_id']} {r['section_name']}",
                "requirement": r["req_description"],
                "method": "", "verdict": "", "evidence": "", "finding_id": "", "notes": "",
            })
    finally:
        if out is not sys.stdout:
            out.close()
    print(f"{len(rows)} requirement(s) at L{args.level} written", file=sys.stderr)
    return 0


def cmd_summary(args: argparse.Namespace) -> int:
    try:
        with open(args.matrix, newline="", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if not rows or "verdict" not in rows[0]:
        print("error: not a matrix produced by `init`", file=sys.stderr)
        return 2

    per_chapter: dict[str, Counter] = defaultdict(Counter)
    problems: list[str] = []
    for r in rows:
        verdict = r["verdict"].strip().lower()
        method = r.get("method", "").strip().lower()
        if verdict not in VERDICTS:
            problems.append(f"{r['req_id']}: verdict {verdict or '(blank)'} not in {VERDICTS}")
            verdict = "invalid"
        if method not in METHODS:
            problems.append(f"{r['req_id']}: method {method!r} not in {METHODS[:-1]}")
        if verdict == "fail" and not r.get("finding_id", "").strip():
            problems.append(f"{r['req_id']}: fail without finding_id")
        if verdict == "n/a" and not r.get("notes", "").strip():
            problems.append(f"{r['req_id']}: n/a without a rationale in notes")
        if verdict in ("pass", "fail") and not r.get("evidence", "").strip():
            problems.append(f"{r['req_id']}: {verdict} without evidence")
        per_chapter[r["chapter"]][verdict] += 1

    cols = ["pass", "fail", "n/a", "not-verified", "invalid"]
    print("| Chapter | " + " | ".join(cols) + " | Total |")
    print("| --- |" + " --- |" * (len(cols) + 1))
    total = Counter()
    for chapter in sorted(per_chapter, key=lambda c: int(c.split()[0].lstrip("Vv") or 0)):
        counts = per_chapter[chapter]
        total.update(counts)
        print(f"| {chapter} | " + " | ".join(str(counts[c]) for c in cols) + f" | {sum(counts.values())} |")
    print("| **Total** | " + " | ".join(str(total[c]) for c in cols) + f" | {sum(total.values())} |")

    applicable = sum(total.values()) - total["n/a"]
    verified = total["pass"] + total["fail"]
    if applicable:
        print(f"\nCoverage: {verified}/{applicable} applicable requirements verified "
              f"({100 * verified / applicable:.0f}%); {total['not-verified']} not verified.")
    for p in problems:
        print(f"PROBLEM {p}", file=sys.stderr)
    failed = args.fail_on_fail and total["fail"] > 0
    return 1 if problems or failed else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build (init) and summarise (summary) an OWASP ASVS 5.0 verification matrix.",
        epilog="Exit codes: 0 ok, 1 incomplete or invalid matrix, 2 usage/input error.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    p_init = sub.add_parser("init", help="create a matrix CSV from the official ASVS CSV export")
    p_init.add_argument("csv", help="official ASVS CSV export (…_5.0.0_en.csv)")
    p_init.add_argument("--level", type=int, choices=(1, 2, 3), required=True, help="target level (cumulative)")
    p_init.add_argument("--version", default="5.0.0", help="ASVS version used in requirement IDs (default 5.0.0)")
    p_init.add_argument("--chapters", nargs="*", help="restrict to chapters, e.g. V1 V8 V16")
    p_init.add_argument("-o", "--output", help="output CSV (default stdout)")
    p_sum = sub.add_parser("summary", help="summarise a filled matrix per chapter")
    p_sum.add_argument("matrix", help="matrix CSV produced by init and filled in")
    p_sum.add_argument("--fail-on-fail", action="store_true", help="exit 1 if any requirement failed")
    args = parser.parse_args(argv)
    return cmd_init(args) if args.command == "init" else cmd_summary(args)


if __name__ == "__main__":
    sys.exit(main())
