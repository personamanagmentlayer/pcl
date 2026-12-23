#!/usr/bin/env python3
"""Compute EU incident-reporting deadlines from the moment you became aware.

Regimes: NIS2 (Art. 23), CRA (Art. 14: actively exploited vulnerability / severe incident),
DORA (Delegated Reg. (EU) 2025/301 Art. 5), GDPR (Art. 33) and AI Act serious incidents
(Art. 73). Stdlib only, no network. NOT LEGAL ADVICE: deadlines depend on national
transposition, sector rules and the facts; verify against the Official Journal.

Examples
  reporting_clock.py --aware 2026-10-08T14:30+02:00 --regime nis2 gdpr
  reporting_clock.py --aware 2026-10-09T23:00+02:00 --regime dora --classified 2026-10-10T09:00+02:00
  reporting_clock.py --aware 2026-10-08T09:00Z --regime cra-vuln --fix-available 2026-10-20T12:00Z --format json
  reporting_clock.py --self-test

Exit codes: 0 success, 1 a computed deadline has already passed (with --now), 2 usage error.
"""
from __future__ import annotations

import argparse
import calendar
import json
import sys
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover - Python < 3.9 is out of scope
    ZoneInfo = None  # type: ignore[assignment]

H = timedelta(hours=1)
D = timedelta(days=1)
CRA_REPORTING_START = datetime(2026, 9, 11, tzinfo=timezone.utc)
DORA_START = datetime(2025, 1, 17, tzinfo=timezone.utc)
AI_ACT_HIGH_RISK_START = datetime(2027, 12, 2, tzinfo=timezone.utc)   # Annex III, per Reg. (EU) 2026/1744

REGIMES = ["nis2", "nis2-trust", "cra-vuln", "cra-incident", "dora", "gdpr", "ai-act"]


@dataclass
class Deadline:
    regime: str
    report: str
    due: str | None            # ISO 8601 in the display timezone, or None when event-driven
    basis: str                 # legal basis and how the clock was computed
    recipient: str
    note: str = ""
    overdue: bool = False


def parse_ts(value: str) -> datetime:
    """ISO 8601 with an explicit offset (Z or +hh:mm). Naive timestamps are refused."""
    text = value.strip().replace("Z", "+00:00").replace("z", "+00:00")
    try:
        ts = datetime.fromisoformat(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not an ISO 8601 timestamp: {value!r}") from exc
    if ts.tzinfo is None:
        raise argparse.ArgumentTypeError(f"timestamp needs a UTC offset (e.g. Z or +02:00): {value!r}")
    return ts


def add_months(ts: datetime, months: int = 1) -> datetime:
    """Calendar-month arithmetic, clamping to month end (31 Jan + 1 month = 28/29 Feb)."""
    month_index = ts.month - 1 + months
    year, month = ts.year + month_index // 12, month_index % 12 + 1
    day = min(ts.day, calendar.monthrange(year, month)[1])
    return ts.replace(year=year, month=month, day=day)


def hours_after(ts: datetime, n: int) -> datetime:
    """Elapsed-time deadline: n real hours, correct across DST changes."""
    return (ts.astimezone(timezone.utc) + n * H).astimezone(ts.tzinfo)


def next_working_day_noon(ts: datetime) -> datetime:
    day: date = ts.date() + timedelta(days=1)
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return datetime(day.year, day.month, day.day, 12, 0, tzinfo=ts.tzinfo)


def compute(regime: str, aware: datetime, *, classified: datetime | None = None,
            notified: datetime | None = None, fix_available: datetime | None = None,
            ai_severity: str = "other", dora_weekend_relief: bool = False,
            tz=timezone.utc) -> list[Deadline]:
    """Hour-based clocks run in elapsed time; day- and month-based clocks in local calendar time."""
    out: list[Deadline] = []
    aware = aware.astimezone(tz)
    classified, notified, fix_available = (
        t.astimezone(tz) if t else None for t in (classified, notified, fix_available))

    def add(report: str, due: datetime | None, basis: str, recipient: str, note: str = "") -> None:
        out.append(Deadline(regime, report, due.isoformat() if due else None, basis, recipient, note))

    if regime in ("nis2", "nis2-trust"):
        csirt = "national CSIRT or competent authority (France: ANSSI / CERT-FR once transposed)"
        add("early warning", hours_after(aware, 24), "NIS2 Art. 23(4)(a): 24 h from awareness", csirt,
            "say whether malicious act is suspected and whether cross-border impact is possible")
        n_due = hours_after(aware, 24) if regime == "nis2-trust" else hours_after(aware, 72)
        add("incident notification", n_due,
            "NIS2 Art. 23(4)(b): 72 h (24 h for trust service providers)", csirt,
            "update the early warning: severity, impact, indicators of compromise")
        add("intermediate report", None, "NIS2 Art. 23(4)(c): on request of the CSIRT/authority", csirt)
        base = notified or n_due
        add("final report", add_months(base, 1),
            "NIS2 Art. 23(4)(d): one month after the incident notification"
            + ("" if notified else " (computed from its deadline; pass --notified for the real date)"),
            csirt, "if still ongoing: progress report then, final report within one month of handling")
    elif regime in ("cra-vuln", "cra-incident"):
        srp = "ENISA Single Reporting Platform (to the coordinating CSIRT and ENISA)"
        if aware < CRA_REPORTING_START:
            add("not applicable", None, "CRA Art. 14 reporting applies from 11 Sept 2026 (Art. 71)", srp)
            return out
        what = "actively exploited vulnerability" if regime == "cra-vuln" else "severe incident"
        add("early warning", hours_after(aware, 24), f"CRA Art. 14: {what}, 24 h from awareness", srp)
        add("notification", hours_after(aware, 72), f"CRA Art. 14: {what}, 72 h from awareness", srp)
        if regime == "cra-vuln":
            if fix_available:
                add("final report", fix_available + 14 * D,
                    "CRA Art. 14(2)(c): 14 days after a corrective or mitigating measure is available", srp)
            else:
                add("final report", None,
                    "CRA Art. 14(2)(c): 14 days after a corrective or mitigating measure is available",
                    srp, "pass --fix-available to compute")
        else:
            base = notified or hours_after(aware, 72)
            add("final report", add_months(base, 1),
                "CRA Art. 14(4)(c): one month after the incident notification", srp)
        add("inform users", None, "CRA Art. 14(8): without undue delay after becoming aware",
            "impacted users (machine-readable format where possible)")
    elif regime == "dora":
        nca = "financial competent authority (France: ACPR or AMF)"
        if aware < DORA_START:
            add("not applicable", None, "DORA applies from 17 Jan 2025", nca)
            return out
        latest = hours_after(aware, 24)
        if classified is None:
            initial = latest
            note = "due 4 h after classification as major, and never later than this; pass --classified"
        elif classified <= latest:
            initial = min(hours_after(classified, 4), latest)
            note = "4 h from classification, capped at 24 h from awareness"
        else:
            initial = hours_after(classified, 4)
            note = "classified after the 24 h mark: 4 h from classification (Art. 5(2))"
        add("initial notification", initial, "Delegated Reg. (EU) 2025/301 Art. 5(1)(a)", nca, note)
        intermediate = hours_after(notified or initial, 72)
        add("intermediate report", intermediate,
            "Art. 5(1)(b): 72 h from the initial notification", nca,
            "update without undue delay when regular activities are recovered")
        final = add_months(intermediate, 1)
        final_note = "computed from the intermediate deadline; recompute from the latest updated intermediate report"
        if dora_weekend_relief and final.weekday() >= 5:
            final = next_working_day_noon(final)
            final_note += "; moved to noon next working day (Art. 5(4)) - check your entity is eligible"
        add("final report", final, "Art. 5(1)(c): one month after the latest intermediate report", nca, final_note)
    elif regime == "gdpr":
        add("supervisory authority notification", hours_after(aware, 72),
            "GDPR Art. 33(1): 72 h unless unlikely to result in a risk", "lead supervisory authority (France: CNIL)",
            "a late notification must state the reasons for the delay")
        add("data subject communication", None, "GDPR Art. 34: without undue delay if high risk", "data subjects")
    elif regime == "ai-act":
        days = {"other": 15, "widespread": 2, "death": 10}[ai_severity]
        note = "" if aware >= AI_ACT_HIGH_RISK_START else (
            "high-risk obligations apply from 2 Dec 2027 (Annex III) / 2 Aug 2028 (Annex I) under Reg. (EU) 2026/1744")
        add("serious incident report", aware + days * D,
            f"AI Act Art. 73: {days} days ({ai_severity})", "market surveillance authority of the Member State",
            note or "an initial incomplete report is allowed (Art. 73(5))")
    else:
        raise ValueError(regime)
    return out


def display(deadlines: list[Deadline], tz) -> list[Deadline]:
    for d in deadlines:
        if d.due:
            d.due = datetime.fromisoformat(d.due).astimezone(tz).isoformat(timespec="minutes")
    return deadlines


def self_test() -> int:
    paris = ZoneInfo("Europe/Paris")

    def c(*args, **kwargs):
        return compute(*args, tz=paris, **kwargs)

    a = parse_ts("2026-10-08T14:30+02:00")
    nis2 = {d.report: d for d in c("nis2", a)}
    assert nis2["early warning"].due == "2026-10-09T14:30:00+02:00"
    assert nis2["incident notification"].due == "2026-10-11T14:30:00+02:00"
    assert nis2["final report"].due == "2026-11-11T14:30:00+01:00"   # calendar month, local time
    trust = {d.report: d for d in c("nis2-trust", a)}
    assert trust["incident notification"].due == "2026-10-09T14:30:00+02:00"
    dora = {d.report: d for d in c("dora", a, classified=parse_ts("2026-10-08T16:00+02:00"))}
    assert dora["initial notification"].due == "2026-10-08T20:00:00+02:00"
    late = {d.report: d for d in c("dora", a, classified=parse_ts("2026-10-10T09:00+02:00"))}
    assert late["initial notification"].due == "2026-10-10T13:00:00+02:00"
    capped = {d.report: d for d in c("dora", a, classified=parse_ts("2026-10-09T12:00+02:00"))}
    assert capped["initial notification"].due == "2026-10-09T14:30:00+02:00"
    cra = {d.report: d for d in c("cra-vuln", a, fix_available=parse_ts("2026-10-20T12:00Z"))}
    assert cra["final report"].due == "2026-11-03T14:00:00+01:00"
    assert c("cra-vuln", parse_ts("2026-09-10T23:59Z"))[0].report == "not applicable"
    assert add_months(parse_ts("2026-01-31T10:00Z")).day == 28
    assert add_months(parse_ts("2026-12-15T10:00Z")).year == 2027
    dst = c("gdpr", parse_ts("2026-10-24T12:00+02:00"))[0]     # 72 real hours across the DST change
    assert dst.due == "2026-10-27T11:00:00+01:00", dst.due
    gdpr = c("gdpr", a)[0]
    assert gdpr.due == "2026-10-11T14:30:00+02:00"
    ai = c("ai-act", a, ai_severity="widespread")[0]
    assert ai.due == "2026-10-10T14:30:00+02:00"
    sun = parse_ts("2026-10-04T10:00+02:00")   # final report lands on Sat 2026-11-07 -> Mon noon
    relief = {d.report: d for d in c("dora", sun, classified=sun, dora_weekend_relief=True)}
    assert relief["final report"].due == "2026-11-09T12:00:00+01:00", relief["final report"].due
    print("self-test passed")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="EU incident-reporting deadlines from the moment of awareness (not legal advice).",
        epilog="Exit codes: 0 ok, 1 a deadline has passed relative to --now, 2 usage error.")
    p.add_argument("--aware", type=parse_ts, help="when you became aware, ISO 8601 with offset")
    p.add_argument("--regime", nargs="+", choices=REGIMES, help="one or more regimes")
    p.add_argument("--classified", type=parse_ts, help="DORA: when the incident was classified as major")
    p.add_argument("--notified", type=parse_ts,
                   help="when the 72 h notification (NIS2/CRA) or DORA initial notification was actually submitted")
    p.add_argument("--fix-available", type=parse_ts, help="CRA vulnerability: when a fix or mitigation became available")
    p.add_argument("--ai-severity", choices=["other", "widespread", "death"], default="other",
                   help="AI Act Art. 73 case (default: other = 15 days)")
    p.add_argument("--dora-weekend-relief", action="store_true",
                   help="apply DORA Art. 5(4) noon-next-working-day relief to the final report")
    p.add_argument("--tz", default="Europe/Paris", help="display timezone (IANA name, default Europe/Paris)")
    p.add_argument("--now", type=parse_ts, help="flag deadlines already passed at this instant")
    p.add_argument("--format", choices=["text", "json"], default="text")
    p.add_argument("--self-test", action="store_true", help="run built-in checks and exit")
    args = p.parse_args(argv)

    if args.self_test:
        return self_test()
    if not args.aware or not args.regime:
        p.error("--aware and --regime are required")
    try:
        tz = ZoneInfo(args.tz) if ZoneInfo else timezone.utc
    except (ZoneInfoNotFoundError, ValueError):
        print(f"reporting_clock: unknown timezone {args.tz!r}; using UTC", file=sys.stderr)
        tz = timezone.utc

    deadlines: list[Deadline] = []
    for regime in args.regime:
        deadlines += compute(regime, args.aware, classified=args.classified, notified=args.notified,
                             fix_available=args.fix_available, ai_severity=args.ai_severity,
                             dora_weekend_relief=args.dora_weekend_relief, tz=tz)
    if args.now:
        for d in deadlines:
            d.overdue = bool(d.due) and datetime.fromisoformat(d.due) < args.now
    display(deadlines, tz)

    if args.format == "json":
        print(json.dumps({"aware": args.aware.isoformat(), "timezone": str(tz),
                          "disclaimer": "Not legal advice; verify against the Official Journal and national law.",
                          "deadlines": [asdict(d) for d in deadlines]}, indent=2, ensure_ascii=False))
    else:
        print(f"Aware: {args.aware.astimezone(tz).isoformat(timespec='minutes')}  (display tz: {tz})")
        for d in deadlines:
            flag = "  OVERDUE" if d.overdue else ""
            print(f"[{d.regime}] {d.report:<36} {d.due or 'event-driven':<26}{flag}")
            print(f"      {d.basis} -> {d.recipient}")
            if d.note:
                print(f"      note: {d.note}")
        print("Not legal advice; verify against the Official Journal and national law.", file=sys.stderr)
    return 1 if any(d.overdue for d in deadlines) else 0


if __name__ == "__main__":
    sys.exit(main())
