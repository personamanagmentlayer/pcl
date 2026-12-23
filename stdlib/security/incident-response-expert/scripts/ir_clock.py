#!/usr/bin/env python3
"""Compute regulatory incident-notification deadlines from an awareness timestamp.

Part of the `incident-response-expert` skill (PCL Standard Library). Stdlib only, no network.

Regimes (repeat --regime, or use --regime all):
  gdpr          GDPR Art. 33: supervisory authority within 72 h of awareness.
  nis2          NIS2 Art. 23: early warning 24 h, notification 72 h, final report 1 month
                after the notification (uses --nis2-notified if given, else the 72 h deadline).
  dora          DORA + Delegated Reg. (EU) 2025/301 Art. 5: initial notification within 4 h of
                classification as major and at most 24 h after awareness; intermediate 72 h
                after the initial notification; final 1 month after the latest intermediate
                report. Needs --dora-classified (else assumes classification at awareness).
                --dora-weekend-extension applies Art. 5(4) (noon next working day); bank
                holidays are NOT modelled.
  cra-vuln      CRA Art. 14 (from 11 Sept 2026), actively exploited vulnerability: early
                warning 24 h, notification 72 h, final report 14 days after a corrective
                measure is available (--cra-fix-available).
  cra-incident  CRA Art. 14, severe incident: early warning 24 h, notification 72 h, final
                report 1 month after the notification.
  sec           US SEC Form 8-K Item 1.05: 4 business days after the materiality
                determination (--sec-materiality, else awareness). Weekends skipped; US
                federal holidays are NOT modelled.
  fr-insurance  France, Code des assurances L12-10-1: complaint within 72 h of awareness
                for cyber-insurance cover.

Exit codes: 0 all deadlines in the future (or no --now check), 1 at least one deadline is
already past at --now, 2 usage error.

This is a planning aid, not legal advice: applicability, thresholds and the awareness
moment must be confirmed by legal / the DPO.
"""
from __future__ import annotations

import argparse
import calendar
import json
import sys
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

REGIMES = ("gdpr", "nis2", "dora", "cra-vuln", "cra-incident", "sec", "fr-insurance")
CRA_START = datetime(2026, 9, 11, tzinfo=timezone.utc)


@dataclass
class Deadline:
    regime: str
    step: str
    due_utc: str
    due_local: str
    basis: str
    note: str = ""
    overdue: bool = False
    remaining: str = ""


def parse_ts(value: str) -> datetime:
    """Parse an ISO 8601 timestamp; naive values are rejected to avoid timezone mistakes."""
    try:
        ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not an ISO 8601 timestamp: {value!r}") from exc
    if ts.tzinfo is None:
        raise argparse.ArgumentTypeError(
            f"timestamp {value!r} has no UTC offset; append Z or +02:00"
        )
    return ts.astimezone(timezone.utc)


def add_month(ts: datetime, tz: ZoneInfo) -> datetime:
    """Add one calendar month in local wall-clock time (so DST changes do not shift the
    hour), clamping to the last day of the month (31 Jan -> 28/29 Feb)."""
    local = ts.astimezone(tz)
    year, month = (local.year + 1, 1) if local.month == 12 else (local.year, local.month + 1)
    day = min(local.day, calendar.monthrange(year, month)[1])
    return local.replace(year=year, month=month, day=day).astimezone(timezone.utc)


def add_business_days(ts: datetime, days: int) -> datetime:
    current = ts
    added = 0
    while added < days:
        current += timedelta(days=1)
        if current.weekday() < 5:
            added += 1
    return current


def next_working_day_noon(ts: datetime, tz: ZoneInfo) -> datetime:
    """DORA Art. 5(4): weekend deadline may move to noon of the next working day (local).
    Bank holidays are not modelled."""
    local = ts.astimezone(tz)
    if local.weekday() < 5:
        return ts
    nxt = local
    while nxt.weekday() >= 5:
        nxt += timedelta(days=1)
    return nxt.replace(hour=12, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


def humanise(delta: timedelta) -> str:
    sign = "-" if delta.total_seconds() < 0 else ""
    secs = abs(int(delta.total_seconds()))
    d, rem = divmod(secs, 86400)
    h, rem = divmod(rem, 3600)
    m = rem // 60
    return f"{sign}{d}d {h:02d}h {m:02d}m"


def compute(args: argparse.Namespace, tz: ZoneInfo) -> list[Deadline]:
    aware: datetime = args.aware
    rows: list[tuple[str, str, datetime, str, str]] = []
    regimes = REGIMES if "all" in args.regime else tuple(dict.fromkeys(args.regime))

    for regime in regimes:
        if regime == "gdpr":
            rows.append((regime, "Notify supervisory authority (Art. 33)",
                         aware + timedelta(hours=72), "awareness + 72 h",
                         "Late filing allowed only with reasons for the delay; "
                         "data subjects without undue delay if high risk (Art. 34)."))
        elif regime == "nis2":
            notif_deadline = aware + timedelta(hours=72)
            notified = args.nis2_notified or notif_deadline
            rows += [
                (regime, "Early warning", aware + timedelta(hours=24), "awareness + 24 h", ""),
                (regime, "Incident notification", notif_deadline, "awareness + 72 h", ""),
                (regime, "Final report", add_month(notified, tz),
                 "notification + 1 month",
                 "" if args.nis2_notified else "assumes notification at the 72 h deadline"),
            ]
        elif regime == "dora":
            classified = args.dora_classified or aware
            if classified < aware:
                raise SystemExit("error: --dora-classified is before --aware")
            initial = min(classified + timedelta(hours=4), aware + timedelta(hours=24))
            initial_basis = ("classification + 4 h"
                             if initial == classified + timedelta(hours=4)
                             else "awareness + 24 h (cap)")
            exempt = args.dora_no_extension
            ext = args.dora_weekend_extension
            ext_early = ext and not exempt   # Art. 5(5): no extension for initial/intermediate

            def shift(ts: datetime, allowed: bool) -> datetime:
                return next_working_day_noon(ts, tz) if allowed else ts

            initial_due = shift(initial, ext_early)
            initial_sent = args.dora_initial_sent or initial_due
            intermediate_due = shift(initial_sent + timedelta(hours=72), ext_early)
            inter_sent = args.dora_intermediate_sent or intermediate_due
            final_due = shift(add_month(inter_sent, tz), ext)
            note_ext = "weekend rule applied if deadline fell on Sat/Sun"
            rows += [
                (regime, "Initial notification", initial_due, initial_basis,
                 ("" if args.dora_classified else "classification assumed at awareness; ")
                 + (note_ext if ext_early else "")),
                (regime, "Intermediate report", intermediate_due,
                 "initial notification + 72 h",
                 ("" if args.dora_initial_sent else "assumes initial sent at its deadline; ")
                 + (note_ext if ext_early else "")),
                (regime, "Final report", final_due,
                 "latest intermediate report + 1 month",
                 ("" if args.dora_intermediate_sent
                  else "assumes intermediate sent at its deadline; ")
                 + (note_ext if ext else "")),
            ]
        elif regime in ("cra-vuln", "cra-incident"):
            note = "" if aware >= CRA_START else "CRA reporting applies only from 11 Sept 2026"
            notif = aware + timedelta(hours=72)
            rows += [
                (regime, "Early warning (ENISA SRP)", aware + timedelta(hours=24),
                 "awareness + 24 h", note),
                (regime, "Notification", notif, "awareness + 72 h", note),
            ]
            if regime == "cra-vuln":
                if args.cra_fix_available:
                    rows.append((regime, "Final report",
                                 args.cra_fix_available + timedelta(days=14),
                                 "corrective measure available + 14 days", note))
                else:
                    rows.append((regime, "Final report", datetime.max.replace(tzinfo=timezone.utc),
                                 "corrective measure available + 14 days",
                                 "pending: pass --cra-fix-available"))
            else:
                notified = args.cra_notified or notif
                rows.append((regime, "Final report", add_month(notified, tz),
                             "notification + 1 month",
                             note or ("" if args.cra_notified
                                      else "assumes notification at the 72 h deadline")))
        elif regime == "sec":
            basis_ts = args.sec_materiality or aware
            rows.append((regime, "Form 8-K Item 1.05", add_business_days(basis_ts, 4),
                         "materiality determination + 4 business days",
                         "US federal holidays not modelled"
                         + ("" if args.sec_materiality else "; materiality assumed at awareness")))
        elif regime == "fr-insurance":
            rows.append((regime, "File police/gendarmerie complaint (L12-10-1)",
                         aware + timedelta(hours=72), "awareness + 72 h",
                         "condition for cyber-insurance indemnity"))

    out: list[Deadline] = []
    for regime, step, due, basis, note in sorted(rows, key=lambda r: r[2]):
        pending = due.year == datetime.max.year
        d = Deadline(
            regime=regime,
            step=step,
            due_utc="pending" if pending else due.strftime("%Y-%m-%dT%H:%MZ"),
            due_local="pending" if pending else due.astimezone(tz).strftime("%Y-%m-%d %H:%M %Z"),
            basis=basis,
            note=note.strip("; "),
        )
        if args.now and not pending:
            delta = due - args.now
            d.overdue = delta.total_seconds() < 0
            d.remaining = humanise(delta)
        out.append(d)
    return out


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="ir_clock.py",
        description=__doc__.split("\n\n")[0],
        epilog="Example: ir_clock.py --aware 2026-10-08T07:40:00Z --regime gdpr --regime nis2 "
               "--regime dora --dora-classified 2026-10-08T10:15:00Z --tz Europe/Paris",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--aware", type=parse_ts, required=True,
                   help="moment the organisation became aware (ISO 8601 with offset)")
    p.add_argument("--regime", action="append", required=True,
                   choices=(*REGIMES, "all"), help="regime to compute (repeatable)")
    p.add_argument("--tz", default="UTC", help="IANA timezone for local display (default UTC)")
    p.add_argument("--now", type=parse_ts, help="reference time for remaining/overdue "
                   "(default: current time)", default=None)
    p.add_argument("--no-now", action="store_true", help="do not compute remaining time")
    p.add_argument("--json", action="store_true", help="emit JSON")
    g = p.add_argument_group("regime-specific inputs")
    g.add_argument("--nis2-notified", type=parse_ts, help="actual NIS2 notification time")
    g.add_argument("--dora-classified", type=parse_ts, help="time incident classified as major")
    g.add_argument("--dora-initial-sent", type=parse_ts, help="actual DORA initial notification time")
    g.add_argument("--dora-intermediate-sent", type=parse_ts,
                   help="latest DORA intermediate report time")
    g.add_argument("--dora-weekend-extension", action="store_true",
                   help="apply Art. 5(4) noon-next-working-day rule for weekend deadlines")
    g.add_argument("--dora-no-extension", action="store_true",
                   help="entity excluded from the extension for initial/intermediate reports "
                        "(credit institution, CCP, trading venue, NIS2 entity)")
    g.add_argument("--cra-fix-available", type=parse_ts,
                   help="time a corrective measure became available (cra-vuln)")
    g.add_argument("--cra-notified", type=parse_ts, help="actual CRA notification time")
    g.add_argument("--sec-materiality", type=parse_ts, help="materiality determination time")
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    try:
        tz = ZoneInfo(args.tz)
    except ZoneInfoNotFoundError:
        print(f"error: unknown timezone {args.tz!r}", file=sys.stderr)
        return 2
    if args.no_now:
        args.now = None
    elif args.now is None:
        args.now = datetime.now(timezone.utc)

    deadlines = compute(args, tz)

    if args.json:
        print(json.dumps({"aware_utc": args.aware.strftime("%Y-%m-%dT%H:%MZ"),
                          "deadlines": [asdict(d) for d in deadlines]}, indent=2))
    else:
        print(f"Awareness: {args.aware.strftime('%Y-%m-%dT%H:%MZ')}  "
              f"({args.aware.astimezone(tz).strftime('%Y-%m-%d %H:%M %Z')})")
        header = f"{'REGIME':<13} {'STEP':<45} {'DUE (' + args.tz + ')':<24} {'REMAINING':<13} BASIS"
        print(header)
        print("-" * len(header))
        for d in deadlines:
            flag = "OVERDUE " if d.overdue else ""
            print(f"{d.regime:<13} {d.step:<45} {d.due_local:<24} "
                  f"{flag + d.remaining:<13} {d.basis}" + (f"  [{d.note}]" if d.note else ""))
        print("\nPlanning aid only - confirm applicability and the awareness moment with legal/DPO.")
    return 1 if any(d.overdue for d in deadlines) else 0


if __name__ == "__main__":
    sys.exit(main())
