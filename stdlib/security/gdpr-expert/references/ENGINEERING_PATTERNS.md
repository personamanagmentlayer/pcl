# Privacy Engineering Patterns

Reference material for the `gdpr-expert` skill. See [SKILL.md](../SKILL.md).

Every pattern below is working Python 3.11+ code (stdlib only) with the tests used to verify it.
The audit trail everywhere is the `privacy.audit` logger: route it to an append-only,
access-controlled sink (SIEM, WORM bucket) with structured fields — never `print()`.

## Contents

1. [Audit Logging Set-up](#audit-logging-set-up)
2. [Consent Ledger](#consent-ledger)
3. [DSAR Orchestrator](#dsar-orchestrator)
4. [Purpose Binding](#purpose-binding)
5. [Domain-Separated Pseudonymisation](#domain-separated-pseudonymisation)
6. [Retention Enforcement](#retention-enforcement)
7. [Minimisation Gate in CI](#minimisation-gate-in-ci)
8. [Safe Logging of Application Events](#safe-logging-of-application-events)
9. [Tests](#tests)

## Audit Logging Set-up

```python
import json
import logging

class JsonFormatter(logging.Formatter):
    RESERVED = set(vars(logging.makeLogRecord({}))) | {"message", "asctime"}

    def format(self, record: logging.LogRecord) -> str:
        fields = {k: v for k, v in vars(record).items() if k not in self.RESERVED}
        return json.dumps({"ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
                           "event": record.getMessage(), "logger": record.name, **fields},
                          default=str, ensure_ascii=False)

handler = logging.FileHandler("/var/log/privacy/audit.jsonl")   # shipped to WORM storage
handler.setFormatter(JsonFormatter())
audit = logging.getLogger("privacy.audit")
audit.addHandler(handler)
audit.setLevel(logging.INFO)
audit.propagate = False      # keep audit events out of general application logs
```

Audit events carry pseudonymous subject IDs, purposes, versions and outcomes — not the personal
data itself.

## Consent Ledger

Design decisions:

- **Purposes are versioned** by the SHA-256 of the exact wording displayed; a version is flagged
  _material_ when the change requires fresh consent (new purpose, new recipient category). Typo
  fixes are not material.
- **Events are append-only** (database triggers) and **hash-chained**, so tampering that bypasses
  the triggers is detectable with `verify_chain()`.
- **Proof** (Art. 7(1)) stores the channel, the CMP/UI configuration ID, locale and request ID —
  enough to reconstruct what was shown — not IP addresses or full user agents unless justified.
- **No consent recorded means no.** Refusals are recorded too, so the banner is not shown again
  while the choice is retained.

```python
"""Consent ledger: versioned purposes, append-only hash-chained events, provable state.
Stdlib only (sqlite3). Use PostgreSQL in production with the same schema and an
INSERT-only role for the application."""
from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone

audit = logging.getLogger("privacy.audit")   # routed to the audit pipeline, never to stdout

SCHEMA = """
CREATE TABLE IF NOT EXISTS purpose_version (
  purpose     TEXT NOT NULL,
  version     INTEGER NOT NULL,
  text_sha256 TEXT NOT NULL,          -- hash of the exact wording shown to the user
  material    INTEGER NOT NULL,       -- 1 = change requires fresh consent
  published   TEXT NOT NULL,
  PRIMARY KEY (purpose, version)
);
CREATE TABLE IF NOT EXISTS consent_event (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id  TEXT NOT NULL,          -- pseudonymous ID, never an email
  purpose     TEXT NOT NULL,
  version     INTEGER NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('grant', 'refuse', 'withdraw')),
  at          TEXT NOT NULL,
  proof       TEXT NOT NULL,          -- JSON: channel, UI/CMP config ID, locale, request ID
  prev_hash   TEXT NOT NULL,
  hash        TEXT NOT NULL UNIQUE,
  FOREIGN KEY (purpose, version) REFERENCES purpose_version (purpose, version)
);
CREATE INDEX IF NOT EXISTS consent_subject ON consent_event (subject_id, purpose, seq);
CREATE TRIGGER IF NOT EXISTS consent_no_update BEFORE UPDATE ON consent_event
  BEGIN SELECT RAISE(ABORT, 'consent_event is append-only'); END;
CREATE TRIGGER IF NOT EXISTS consent_no_delete BEFORE DELETE ON consent_event
  BEGIN SELECT RAISE(ABORT, 'consent_event is append-only'); END;
"""


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str
    version: int | None = None


class ConsentLedger:
    def __init__(self, db: sqlite3.Connection):
        self.db = db
        self.db.executescript(SCHEMA)

    # -- purposes -----------------------------------------------------------------
    def publish_purpose(self, purpose: str, wording: str, material: bool) -> int:
        row = self.db.execute("SELECT COALESCE(MAX(version), 0) FROM purpose_version WHERE purpose = ?",
                              (purpose,)).fetchone()
        version = row[0] + 1
        with self.db:
            self.db.execute("INSERT INTO purpose_version VALUES (?, ?, ?, ?, ?)",
                            (purpose, version, hashlib.sha256(wording.encode()).hexdigest(),
                             int(material), _now()))
        audit.info("purpose_published", extra={"purpose": purpose, "version": version, "material": material})
        return version

    def _current_version(self, purpose: str) -> int:
        row = self.db.execute("SELECT MAX(version) FROM purpose_version WHERE purpose = ?", (purpose,)).fetchone()
        if row[0] is None:
            raise KeyError(f"unknown purpose {purpose!r}")
        return row[0]

    def _last_material_version(self, purpose: str) -> int:
        row = self.db.execute("SELECT MAX(version) FROM purpose_version WHERE purpose = ? AND (material = 1 OR version = 1)",
                              (purpose,)).fetchone()
        return row[0]

    # -- events -------------------------------------------------------------------
    def record(self, subject_id: str, purpose: str, action: str, proof: dict,
               version: int | None = None) -> str:
        """Record what the user did on the version actually displayed to them."""
        version = version or self._current_version(purpose)
        at = _now()
        with self.db:   # one transaction: read chain head + insert
            prev = self.db.execute("SELECT hash FROM consent_event ORDER BY seq DESC LIMIT 1").fetchone()
            prev_hash = prev[0] if prev else "0" * 64
            body = json.dumps({"subject_id": subject_id, "purpose": purpose, "version": version,
                               "action": action, "at": at, "proof": proof, "prev": prev_hash},
                              sort_keys=True, separators=(",", ":"))
            digest = hashlib.sha256(body.encode()).hexdigest()
            self.db.execute(
                "INSERT INTO consent_event (subject_id, purpose, version, action, at, proof, prev_hash, hash) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (subject_id, purpose, version, action, at, json.dumps(proof, sort_keys=True), prev_hash, digest))
        audit.info("consent_recorded", extra={"subject_id": subject_id, "purpose": purpose,
                                               "version": version, "action": action, "hash": digest})
        return digest

    def may_process(self, subject_id: str, purpose: str) -> Decision:
        """Latest event wins; a grant is valid only if given on or after the last
        material change of the purpose wording. No consent recorded means no."""
        row = self.db.execute(
            "SELECT action, version FROM consent_event WHERE subject_id = ? AND purpose = ? "
            "ORDER BY seq DESC LIMIT 1", (subject_id, purpose)).fetchone()
        if row is None:
            return Decision(False, "no consent recorded")
        action, version = row
        if action != "grant":
            return Decision(False, f"latest action is {action}", version)
        if version < self._last_material_version(purpose):
            return Decision(False, "consent predates a material change: ask again", version)
        return Decision(True, "valid consent", version)

    def proof_for(self, subject_id: str) -> list[dict]:
        """Everything needed to demonstrate consent (Art. 7(1)) or answer an access request."""
        cur = self.db.execute(
            "SELECT e.seq, e.purpose, e.version, p.text_sha256, e.action, e.at, e.proof, e.hash "
            "FROM consent_event e JOIN purpose_version p USING (purpose, version) "
            "WHERE e.subject_id = ? ORDER BY e.seq", (subject_id,))
        cols = [c[0] for c in cur.description]
        return [dict(zip(cols, r)) | {"proof": json.loads(r[6])} for r in cur.fetchall()]

    def verify_chain(self) -> bool:
        prev_hash = "0" * 64
        for subject_id, purpose, version, action, at, proof, prev, digest in self.db.execute(
                "SELECT subject_id, purpose, version, action, at, proof, prev_hash, hash "
                "FROM consent_event ORDER BY seq"):
            body = json.dumps({"subject_id": subject_id, "purpose": purpose, "version": version,
                               "action": action, "at": at, "proof": json.loads(proof), "prev": prev_hash},
                              sort_keys=True, separators=(",", ":"))
            if prev != prev_hash or hashlib.sha256(body.encode()).hexdigest() != digest:
                return False
            prev_hash = digest
        return True


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")
```

In PostgreSQL, keep the same schema, grant the application `INSERT, SELECT` only on
`consent_event`, and serialise chain appends with an advisory lock (or chain per subject).

## DSAR Orchestrator

- **Deadline** computed as the same date in the following month, last day of month if it does
  not exist, rolled forward over weekends and public holidays (Regulation 1182/71 counting);
  extension to three months must be notified within the first month.
- **Verification is proportionate**: an authenticated session resolves the subject; otherwise
  the request waits in `AWAITING_ID` and only the information needed to match the account is
  requested. Record when it was requested and received.
- **Connectors** — one per system listed in the ROPA — query by internal subject ID.
- **Erasure** respects Art. 17(3) holds by _restricting_ rather than deleting, and records the
  reason; recipients are listed for Art. 19 notification.
- **Access package**: one JSON file per system, the Art. 15 information generated from the ROPA,
  and a SHA-256 manifest.

```python
"""DSAR orchestrator: intake, deadline, proportionate identity verification, fan-out to
every system that holds personal data, export package with manifest, erasure with legal
holds, Art. 19 recipient notification, structured audit trail. Stdlib only."""
from __future__ import annotations

import calendar
import hashlib
import io
import json
import logging
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Protocol

audit = logging.getLogger("privacy.audit")


class Kind(str, Enum):
    ACCESS = "access"            # Art. 15
    PORTABILITY = "portability"  # Art. 20 (provided data, consent/contract basis, automated)
    ERASURE = "erasure"          # Art. 17
    RECTIFICATION = "rectification"  # Art. 16
    RESTRICTION = "restriction"  # Art. 18
    OBJECTION = "objection"      # Art. 21


class Status(str, Enum):
    RECEIVED = "received"
    AWAITING_ID = "awaiting_identity"
    IN_PROGRESS = "in_progress"
    EXTENDED = "extended"
    COMPLETED = "completed"
    REFUSED = "refused"


@dataclass
class SystemResult:
    system: str
    records: int
    data: dict | list | None = None
    erased: bool = False
    restricted: bool = False
    hold_reasons: list[str] = field(default_factory=list)
    recipients: list[str] = field(default_factory=list)   # processors / third parties to notify (Art. 19)


class Connector(Protocol):
    """One per system of record listed in the ROPA. Implementations query by the stable
    internal subject ID, never by fuzzy matching on names."""
    name: str
    def export(self, subject_id: str) -> SystemResult: ...
    def erase(self, subject_id: str) -> SystemResult: ...
    def restrict(self, subject_id: str) -> SystemResult: ...
    def holds(self, subject_id: str) -> list[str]: ...


def add_months(d: date, months: int) -> date:
    m = d.month - 1 + months
    y, m = d.year + m // 12, m % 12 + 1
    return date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def due_date(received: date, months: int = 1, holidays: frozenset[date] = frozenset()) -> date:
    """Same date in the following month (last day if it does not exist), rolled to the next
    working day if it falls on a weekend or public holiday (Reg. 1182/71 counting)."""
    d = add_months(received, months)
    while d.weekday() >= 5 or d in holidays:
        d += timedelta(days=1)
    return d


@dataclass
class DSARequest:
    kind: Kind
    subject_id: str | None          # resolved internal ID once identity is verified
    channel: str                    # web-form, email, postal, in-app
    received: date
    id: str = field(default_factory=lambda: f"DSAR-{uuid.uuid4().hex[:10]}")
    status: Status = Status.RECEIVED
    due: date | None = None
    extension_reason: str | None = None
    results: list[SystemResult] = field(default_factory=list)


class DSARService:
    def __init__(self, connectors: list[Connector], holidays: frozenset[date] = frozenset()):
        self.connectors = connectors
        self.holidays = holidays
        self.requests: dict[str, DSARequest] = {}

    def _log(self, req: DSARequest, event: str, **extra) -> None:
        audit.info(event, extra={"dsar_id": req.id, "kind": req.kind.value,
                                 "status": req.status.value, **extra})

    def intake(self, kind: Kind, channel: str, received: date,
               authenticated_subject_id: str | None = None) -> DSARequest:
        req = DSARequest(kind=kind, subject_id=authenticated_subject_id, channel=channel, received=received)
        req.due = due_date(received, 1, self.holidays)
        # Proportionate verification: an authenticated session is usually enough; otherwise
        # ask only for what is needed to match the account (never a blanket ID-card copy).
        req.status = Status.IN_PROGRESS if authenticated_subject_id else Status.AWAITING_ID
        self.requests[req.id] = req
        self._log(req, "dsar_received", channel=channel, due=req.due.isoformat())
        return req

    def identity_confirmed(self, req: DSARequest, subject_id: str, method: str) -> None:
        req.subject_id, req.status = subject_id, Status.IN_PROGRESS
        self._log(req, "dsar_identity_confirmed", method=method)

    def extend(self, req: DSARequest, reason: str, today: date) -> date:
        """Art. 12(3): +2 months for complex/numerous requests; the data subject must be
        told, with reasons, within the first month."""
        if today > req.due:
            raise ValueError("extension must be notified within the initial one-month period")
        req.due = due_date(req.received, 3, self.holidays)
        req.status, req.extension_reason = Status.EXTENDED, reason
        self._log(req, "dsar_extended", reason=reason, due=req.due.isoformat())
        return req.due

    def execute(self, req: DSARequest) -> bytes | None:
        if req.subject_id is None:
            raise PermissionError("identity not verified")
        if req.kind in (Kind.ACCESS, Kind.PORTABILITY):
            req.results = [c.export(req.subject_id) for c in self.connectors]
            package = self._package(req)
        elif req.kind is Kind.ERASURE:
            req.results = []
            for c in self.connectors:
                holds = c.holds(req.subject_id)
                # Art. 17(3): legal obligation (e.g. accounting records), legal claims...
                res = c.restrict(req.subject_id) if holds else c.erase(req.subject_id)
                res.hold_reasons = holds
                req.results.append(res)
            package = None
        elif req.kind is Kind.RESTRICTION:
            req.results = [c.restrict(req.subject_id) for c in self.connectors]
            package = None
        else:
            raise NotImplementedError(f"{req.kind} is handled by the owning product workflow")
        recipients = sorted({r for res in req.results for r in res.recipients})
        if req.kind in (Kind.ERASURE, Kind.RECTIFICATION, Kind.RESTRICTION) and recipients:
            self._log(req, "dsar_recipients_to_notify", recipients=recipients)   # Art. 19
        req.status = Status.COMPLETED
        self._log(req, "dsar_completed",
                  systems=[r.system for r in req.results],
                  held=[r.system for r in req.results if r.hold_reasons])
        return package

    def _package(self, req: DSARequest) -> bytes:
        buf, manifest = io.BytesIO(), {}
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for res in req.results:
                body = json.dumps({"system": res.system, "records": res.records, "data": res.data},
                                  ensure_ascii=False, indent=2, default=str).encode()
                name = f"{res.system}.json"
                z.writestr(name, body)
                manifest[name] = hashlib.sha256(body).hexdigest()
            z.writestr("README.txt", (
                "This archive contains a copy of the personal data we hold about you (GDPR Art. 15).\n"
                "Purposes, recipients, retention periods, sources and your rights are described in\n"
                "information.json. Each file is listed with its SHA-256 in manifest.json.\n"))
            z.writestr("information.json", json.dumps(ART15_INFORMATION, ensure_ascii=False, indent=2))
            z.writestr("manifest.json", json.dumps({"request": req.id,
                       "generated_at": datetime.now(timezone.utc).isoformat(), "files": manifest}, indent=2))
        return buf.getvalue()


# Art. 15(1)(a)-(h) information, generated from the ROPA rather than written by hand.
ART15_INFORMATION = {
    "purposes": "see ROPA export",
    "categories": "see ROPA export",
    "recipients": "see ROPA export",
    "retention": "see ROPA export",
    "rights": ["rectification", "erasure", "restriction", "objection", "complaint to the CNIL"],
    "source": "see ROPA export",
    "automated_decisions": "none / meaningful information about the logic involved",
}
```

## Purpose Binding

See the decorator in [SKILL.md](../SKILL.md#privacy-by-design-patterns-that-work). In larger
systems apply the same rule at the data-access layer: the repository or query builder receives a
`purpose` argument, maps it to the columns allowed for that purpose (generated from the ROPA), and
selects only those columns. Combine with database roles per service so a bug in application code
cannot widen access.

## Domain-Separated Pseudonymisation

Aligned with EDPB Guidelines 01/2025: the secret is the "additional information" and must be
kept separately under technical and organisational measures; using different secrets per
**pseudonymisation domain** prevents linkage across recipients or uses.

```python
"""Domain-separated keyed pseudonymisation (EDPB Guidelines 01/2025 concepts):
- the pseudonymisation secret is the "additional information" and lives in a KMS/HSM,
  never with the pseudonymised dataset;
- each pseudonymisation domain (recipient or use) gets its own derived key, so pseudonyms
  cannot be joined across domains;
- key versions allow rotation; the version is part of the pseudonym."""
from __future__ import annotations

import hashlib
import hmac
import unicodedata


def normalise_email(value: str) -> str:
    return unicodedata.normalize("NFKC", value).strip().lower()


class Pseudonymiser:
    def __init__(self, master_keys: dict[int, bytes], current_version: int):
        # master_keys come from the KMS at start-up (e.g. a secret decrypted with KMS); 32 bytes each
        if any(len(k) < 32 for k in master_keys.values()):
            raise ValueError("pseudonymisation keys must be at least 256 bits")
        self._keys = master_keys
        self.version = current_version

    def _domain_key(self, domain: str, version: int) -> bytes:
        # HKDF-like derivation: one key per domain, from the versioned master secret
        return hmac.new(self._keys[version], b"pseudonymisation-domain:" + domain.encode(), hashlib.sha256).digest()

    def pseudonym(self, value: str, domain: str, version: int | None = None) -> str:
        v = version or self.version
        tag = hmac.new(self._domain_key(domain, v), value.encode(), hashlib.sha256).hexdigest()
        return f"p{v}_{tag[:32]}"   # 128 bits: collision-safe for realistic populations

    def matches(self, value: str, pseudonym: str, domain: str) -> bool:
        version = int(pseudonym.split("_", 1)[0][1:])
        return hmac.compare_digest(self.pseudonym(value, domain, version), pseudonym)
```

- Load master keys from a KMS or secret manager at start-up (never from code or environment files);
  rotate by adding a version and re-pseudonymising on the next pipeline run.
- Normalise inputs (case, Unicode) before pseudonymising, or the same person gets two pseudonyms.
- Truncated HMAC output (128 bits) keeps collisions negligible while shortening identifiers.
- Pseudonymised data remain personal data for you; for a recipient without access to the key
  they may not be (_EDPS v SRB_) — document that assessment per recipient.

## Retention Enforcement

```python
"""Retention enforcement driven by the ROPA: one rule per purpose/table, executed daily,
with an evidence record per run. Legal holds suspend deletion for the subjects concerned."""
from __future__ import annotations

import logging
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

audit = logging.getLogger("privacy.audit")


@dataclass(frozen=True)
class RetentionRule:
    purpose: str
    table: str
    timestamp_column: str           # the event the period runs from (last contact, contract end...)
    keep: timedelta
    action: str = "delete"          # or "anonymise"
    anonymise_sql: str | None = None  # SET clause used when action == "anonymise"


def enforce(db: sqlite3.Connection, rules: list[RetentionRule], now: datetime | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    report = []
    for r in rules:
        cutoff = (now - r.keep).isoformat()
        where = (f"{r.timestamp_column} < ? AND subject_id NOT IN "
                 f"(SELECT subject_id FROM legal_hold WHERE released_at IS NULL)")
        with db:
            if r.action == "delete":
                n = db.execute(f"DELETE FROM {r.table} WHERE {where}", (cutoff,)).rowcount
            else:
                n = db.execute(f"UPDATE {r.table} SET {r.anonymise_sql} WHERE {where}", (cutoff,)).rowcount
        entry = {"purpose": r.purpose, "table": r.table, "action": r.action,
                 "cutoff": cutoff, "rows": n, "run_at": now.isoformat()}
        audit.info("retention_enforced", extra=entry)
        report.append(entry)
    return report
```

Table and column names in `RetentionRule` come from the reviewed ROPA configuration, never from
user input (they are interpolated into SQL). Typical French reference points (verify for your
sector, and see the CNIL's retention _référentiels_):

| Data                                | Retention                                               | Basis                                |
| ----------------------------------- | ------------------------------------------------------- | ------------------------------------ |
| Prospects (B2C) without response    | 3 years from last contact                               | CNIL position on prospecting         |
| Accounting documents and invoices   | 10 years                                                | Code de commerce, art. L123-22       |
| Bank card data for a single payment | Deleted after the transaction (unless consent to store) | CNIL recommendation on payment cards |
| Exempt audience-measurement data    | ≤ 25 months                                             | CNIL cookie recommendation           |

Backups: do not edit backups to erase individuals; let them expire on a documented schedule
and re-apply erasures if a backup is ever restored (keep an erasure journal for that).

## Minimisation Gate in CI

Fail the build when a migration adds a column that is not declared in the data catalogue with a
category and a ROPA purpose — the cheapest moment to ask "why do we need this?".

```python
#!/usr/bin/env python3
"""CI gate: every column added by a SQL migration must be declared in the data catalogue
(data/catalogue.json) with a category and at least one ROPA purpose. Exit 1 lists the gaps."""
import json
import re
import sys
from pathlib import Path

ADD_COL = re.compile(r"ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(\w+)", re.I)
CREATE = re.compile(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)\s*\((.*?)\);", re.I | re.S)
SKIP = {"PRIMARY", "CONSTRAINT", "UNIQUE", "FOREIGN", "CHECK"}


def columns(sql: str):
    for table, col in ADD_COL.findall(sql):
        yield table.lower(), col.lower()
    for table, body in CREATE.findall(sql):
        for line in body.split(","):
            words = line.strip().split()
            if words and words[0].upper() not in SKIP:
                yield table.lower(), words[0].strip('"').lower()


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[0] in ("-h", "--help"):
        print("usage: check_data_catalogue.py catalogue.json migration.sql [...]")
        return 0 if argv and argv[0] in ("-h", "--help") else 2
    catalogue = json.loads(Path(argv[0]).read_text())
    gaps = []
    for path in argv[1:]:
        for table, col in columns(Path(path).read_text()):
            entry = catalogue.get(table, {}).get(col)
            if not entry or not entry.get("category") or not entry.get("purposes"):
                gaps.append(f"{path}: {table}.{col} not declared (category + purposes required)")
    print("\n".join(gaps) or "data catalogue OK")
    return 1 if gaps else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
```

```json
{
  "customer": {
    "id": { "category": "technical", "purposes": ["order_fulfilment"] },
    "email": {
      "category": "contact",
      "purposes": ["order_fulfilment", "service_messages"]
    }
  }
}
```

Run it in the pipeline as `python3 check_data_catalogue.py data/catalogue.json migrations/*.sql`
(exit 1 on undeclared columns, 2 on usage error).

## Safe Logging of Application Events

```python
"""Logging filter that redacts direct identifiers and secrets before records leave the process.
Defence in depth: the primary control is not logging personal data in the first place."""
import logging
import re

PATTERNS = [
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "<email>"),
    (re.compile(r"(?<!\d)(?:\+33|0)[1-9](?:[ .-]?\d{2}){4}(?!\d)"), "<phone-fr>"),
    (re.compile(r"\b[12]\s?\d{2}\s?(?:0[1-9]|1[0-2]|[2-9]\d)\s?(?:\d{2}|2[AB])\s?\d{3}\s?\d{3}\s?\d{2}\b"), "<nir>"),
    (re.compile(r"\bFR\d{2}(?:\s?[0-9A-Z]{4}){5}\s?[0-9A-Z]{3}\b"), "<iban>"),
    (re.compile(r"(?i)\b(bearer|token|api[_-]?key|password)\b\s*[:=]\s*\S+"), r"\1=<redacted>"),
]


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        for pattern, repl in PATTERNS:
            msg = pattern.sub(repl, msg)
        record.msg, record.args = msg, None
        return True
```

Redaction is a safety net: patterns miss things (names, free text). Design log events with
pseudonymous IDs and never log request bodies of endpoints that carry personal data.

## Tests

```python
# test_consent.py
import sqlite3, pytest, logging
from consent_ledger import ConsentLedger

def test_flow(caplog):
    caplog.set_level(logging.INFO, logger="privacy.audit")
    db = sqlite3.connect(":memory:")
    L = ConsentLedger(db)
    L.publish_purpose("newsletter", "We send a monthly newsletter.", material=True)
    proof = {"channel": "web", "cmp_config": "cmp-2026-10-01", "locale": "fr-FR", "request_id": "r1"}
    assert not L.may_process("u1", "newsletter").allowed
    L.record("u1", "newsletter", "grant", proof)
    assert L.may_process("u1", "newsletter").allowed
    L.publish_purpose("newsletter", "We send a monthly newsletter. (typo fixed)", material=False)
    assert L.may_process("u1", "newsletter").allowed
    L.publish_purpose("newsletter", "Newsletter + partner offers.", material=True)
    d = L.may_process("u1", "newsletter"); assert not d.allowed and "material" in d.reason
    L.record("u1", "newsletter", "grant", proof)
    assert L.may_process("u1", "newsletter").allowed
    L.record("u1", "newsletter", "withdraw", {"channel": "email-link", "request_id": "r9"})
    assert not L.may_process("u1", "newsletter").allowed
    assert len(L.proof_for("u1")) == 3 and L.verify_chain()
    with pytest.raises(sqlite3.DatabaseError):
        db.execute("UPDATE consent_event SET action='grant' WHERE seq=3")
    with pytest.raises(sqlite3.DatabaseError):
        db.execute("DELETE FROM consent_event")
    # tampering bypassing triggers is detected
    db.execute("DROP TRIGGER consent_no_update"); db.execute("UPDATE consent_event SET action='grant' WHERE seq=3")
    assert not L.verify_chain()
    assert any(r.message == "consent_recorded" for r in caplog.records)
    with pytest.raises(KeyError):
        L.record("u1", "unknown", "grant", proof)
```

```python
# test_dsar.py
import io, json, zipfile, logging
from datetime import date
import pytest
from dsar import DSARService, Kind, SystemResult, Status, due_date

class Crm:
    name = "crm"
    def export(self, sid): return SystemResult("crm", 1, {"email": "a@example.fr", "name": "Élodie"})
    def erase(self, sid): return SystemResult("crm", 1, erased=True, recipients=["mailer-processor"])
    def restrict(self, sid): return SystemResult("crm", 1, restricted=True)
    def holds(self, sid): return []

class Billing:
    name = "billing"
    def export(self, sid): return SystemResult("billing", 3, [{"invoice": "F-1"}])
    def erase(self, sid): raise AssertionError("must not erase under hold")
    def restrict(self, sid): return SystemResult("billing", 3, restricted=True)
    def holds(self, sid): return ["Code de commerce L123-22: 10-year retention of accounting records"]

def test_due_dates():
    assert due_date(date(2026, 1, 31)) == date(2026, 3, 2)      # 28 Feb is Saturday -> Monday 2 Mar
    assert due_date(date(2026, 10, 8)) == date(2026, 11, 9)     # 8 Nov Sunday -> Monday
    assert due_date(date(2026, 10, 8), holidays=frozenset({date(2026, 11, 9)})) == date(2026, 11, 10)
    assert due_date(date(2026, 10, 8), 3) == date(2027, 1, 8)

def test_access_and_erasure(caplog):
    caplog.set_level(logging.INFO, logger="privacy.audit")
    s = DSARService([Crm(), Billing()])
    r = s.intake(Kind.ACCESS, "web-form", date(2026, 10, 8))
    assert r.status is Status.AWAITING_ID
    with pytest.raises(PermissionError):
        s.execute(r)
    s.identity_confirmed(r, "sub_123", "email-otp-to-account-address")
    pkg = s.execute(r)
    z = zipfile.ZipFile(io.BytesIO(pkg))
    assert set(z.namelist()) == {"crm.json", "billing.json", "README.txt", "information.json", "manifest.json"}
    assert "Élodie" in z.read("crm.json").decode()
    e = s.intake(Kind.ERASURE, "in-app", date(2026, 10, 8), authenticated_subject_id="sub_123")
    s.execute(e)
    by = {x.system: x for x in e.results}
    assert by["crm"].erased and by["billing"].restricted and by["billing"].hold_reasons
    assert any(rec.message == "dsar_recipients_to_notify" for rec in caplog.records)
    with pytest.raises(ValueError):
        s.extend(r, "complex", date(2026, 12, 1))
```

```python
# test_more.py — pseudonymisation, redaction, retention
import logging, sqlite3
from datetime import datetime, timedelta, timezone
import pytest
from pseudo import Pseudonymiser, normalise_email
from safe_logging import RedactingFilter
from retention import RetentionRule, enforce

def test_pseudo():
    p = Pseudonymiser({1: b"k" * 32, 2: b"j" * 32}, current_version=1)
    e = normalise_email(" Élodie.Martin@Example.FR ")
    a = p.pseudonym(e, "analytics"); r = p.pseudonym(e, "research")
    assert a != r and a.startswith("p1_") and len(a) == 35
    assert p.matches(e, a, "analytics") and not p.matches(e, a, "research")
    p.version = 2
    assert p.pseudonym(e, "analytics") != a and p.matches(e, a, "analytics")
    with pytest.raises(ValueError):
        Pseudonymiser({1: b"short"}, 1)

def test_redaction(caplog):
    log = logging.getLogger("app"); log.addFilter(RedactingFilter())
    with caplog.at_level(logging.INFO, logger="app"):
        log.info("login failed for %s from 06 12 34 56 78, token=abc123 nir 1 85 05 78 006 084 36", "a.b@x.fr")
    m = caplog.records[-1].getMessage()
    assert "a.b@x.fr" not in m and "<email>" in m and "<phone-fr>" in m and "token=<redacted>" in m and "<nir>" in m, m

def test_retention():
    db = sqlite3.connect(":memory:")
    db.executescript("""
      CREATE TABLE prospect (subject_id TEXT, email TEXT, last_contact_at TEXT);
      CREATE TABLE legal_hold (subject_id TEXT, reason TEXT, released_at TEXT);
    """)
    now = datetime(2026, 10, 8, tzinfo=timezone.utc)
    old = (now - timedelta(days=4 * 365)).isoformat(); new = (now - timedelta(days=30)).isoformat()
    db.executemany("INSERT INTO prospect VALUES (?,?,?)", [("s1", "a@x", old), ("s2", "b@x", new), ("s3", "c@x", old)])
    db.execute("INSERT INTO legal_hold VALUES ('s3', 'litigation', NULL)")
    rep = enforce(db, [RetentionRule("prospecting", "prospect", "last_contact_at", timedelta(days=3 * 365))], now)
    assert rep[0]["rows"] == 1
    assert {r[0] for r in db.execute("SELECT subject_id FROM prospect")} == {"s2", "s3"}
```
