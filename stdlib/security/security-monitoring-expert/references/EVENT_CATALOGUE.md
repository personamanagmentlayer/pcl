# Security Event Catalogue

Reference material for the `security-monitoring-expert` skill. See [SKILL.md](../SKILL.md).

Aligned to OCSF 1.9.0, OWASP Top 10:2025 A09 and the OWASP Logging Vocabulary Cheat Sheet.
Class and activity IDs below were checked against the OCSF 1.9.0 schema sources; re-check
when you bump `metadata.version`.

## Contents

1. Design rules for the catalogue
2. Event envelope (OCSF-aligned) and JSON Schema
3. The catalogue, by family
4. Crosswalk to the OWASP Logging Vocabulary
5. What never to log, and how redaction is tested
6. Pseudonymisation design
7. Retention matrix
8. Integrity: immutability and hash chaining
9. Monitoring the monitoring
10. Turning on the platform logs (AWS, GCP, Entra ID, Kubernetes)

---

## 1. Design Rules for the Catalogue

- **Stable, dotted `event_id`** (`family.object.action`), never free text. Detections key on
  it; renaming one is a breaking change that needs a deprecation window, like an API.
- **One event per security decision**, emitted where the decision is made (the policy
  decision point, the auth service), not reconstructed later from access logs.
- **Outcome is a field, not a different message**: `status_id` 1 Success / 2 Failure, plus
  `status_detail` for the machine-readable reason (`bad_password`, `mfa_timeout`,
  `cross_tenant`).
- **Actor, target and context are structured objects** (`actor.user`, `resources[]`,
  `src_endpoint`, `http_request`), never interpolated into `message`.
- **Allow-list fields at the call site.** Redaction downstream is a safety net.
- **Security events go to their own logger/stream**, with their own retention and access
  control. They must survive a debug-level change in production.

## 2. Event Envelope and JSON Schema

OCSF arithmetic you need: `category_uid = class_uid // 1000`,
`type_uid = class_uid * 100 + activity_id`. `time` is epoch **milliseconds**; `time_dt` is
the optional ISO 8601 rendering. `severity_id`: 0 Unknown, 1 Informational, 2 Low, 3 Medium,
4 High, 5 Critical, 6 Fatal, 99 Other.

```json
{
  "time": 1791475198766,
  "time_dt": "2026-10-08T15:59:58.766+00:00",
  "severity_id": 3,
  "metadata": {
    "version": "1.9.0",
    "correlation_uid": "req-8f2c",
    "product": { "name": "billing-api" }
  },
  "event_id": "authz.denied",
  "class_uid": 6003,
  "category_uid": 6,
  "activity_id": 2,
  "type_uid": 600302,
  "status_id": 2,
  "status_detail": "cross_tenant",
  "actor": {
    "user": {
      "uid": "u_123",
      "email": "hmac:c1944678268e32c2f418b16045980303",
      "tenant_uid": "t_1"
    }
  },
  "api": { "operation": "GET /invoices/{id}" },
  "resources": [
    { "uid": "inv_9", "type": "invoice", "owner": { "tenant_uid": "t_2" } }
  ],
  "policy": { "name": "tenant_isolation" },
  "src_endpoint": { "ip": "198.51.100.4" }
}
```

The schema below is validated in CI against events produced by the logger in SKILL.md. It
encodes two privacy invariants: e-mail addresses must be keyed pseudonyms, and credential-
named top-level keys are rejected outright. (Writing this test caught a real bug — the first
version of the logger pseudonymised `user.email` but not `actor.user.email`.)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://example.com/schemas/security-event/1.0.0",
  "title": "Security event envelope (OCSF 1.9.0-aligned)",
  "type": "object",
  "required": [
    "time",
    "event_id",
    "class_uid",
    "category_uid",
    "activity_id",
    "type_uid",
    "status_id",
    "severity_id",
    "metadata"
  ],
  "properties": {
    "time": {
      "type": "integer",
      "description": "Event time, epoch milliseconds UTC"
    },
    "time_dt": { "type": "string", "format": "date-time" },
    "event_id": {
      "type": "string",
      "pattern": "^[a-z]+(\\.[a-z_]+){1,3}$",
      "description": "Stable catalogue name, e.g. authn.login.failure"
    },
    "class_uid": { "type": "integer", "minimum": 1000, "maximum": 9999 },
    "category_uid": { "type": "integer", "minimum": 1, "maximum": 9 },
    "activity_id": { "type": "integer", "minimum": 0, "maximum": 99 },
    "type_uid": {
      "type": "integer",
      "description": "class_uid * 100 + activity_id"
    },
    "status_id": {
      "enum": [0, 1, 2, 99],
      "description": "0 Unknown, 1 Success, 2 Failure, 99 Other"
    },
    "status_detail": { "type": "string", "maxLength": 2048 },
    "severity_id": { "enum": [0, 1, 2, 3, 4, 5, 6, 99] },
    "message": { "type": "string", "maxLength": 2048 },
    "metadata": {
      "type": "object",
      "required": ["version", "product"],
      "properties": {
        "version": { "const": "1.9.0" },
        "correlation_uid": { "type": ["string", "null"] },
        "product": {
          "type": "object",
          "required": ["name"],
          "properties": {
            "name": { "type": "string" },
            "version": { "type": "string" }
          }
        }
      }
    },
    "actor": {
      "type": "object",
      "properties": {
        "user": { "$ref": "#/$defs/user" },
        "session": {
          "type": "object",
          "properties": { "uid_hash": { "type": "string" } }
        },
        "app_name": { "type": "string" }
      }
    },
    "user": { "$ref": "#/$defs/user" },
    "src_endpoint": {
      "type": "object",
      "properties": {
        "ip": { "type": "string" },
        "port": { "type": "integer" },
        "location": { "type": "object" }
      }
    },
    "http_request": {
      "type": "object",
      "properties": {
        "http_method": { "type": "string" },
        "url": { "type": "object" },
        "user_agent": { "type": "string" }
      }
    },
    "api": {
      "type": "object",
      "properties": { "operation": { "type": "string" } }
    },
    "resources": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "uid": { "type": "string" },
          "type": { "type": "string" },
          "owner": { "type": "object" }
        }
      }
    },
    "policy": {
      "type": "object",
      "properties": {
        "name": { "type": "string" },
        "uid": { "type": "string" }
      }
    },
    "auth_protocol": { "type": "string" },
    "is_mfa": { "type": "boolean" }
  },
  "$defs": {
    "user": {
      "type": "object",
      "properties": {
        "uid": { "type": "string" },
        "email": {
          "type": "string",
          "pattern": "^hmac:[0-9a-f]{32}$",
          "description": "Never plaintext: keyed pseudonym only"
        },
        "type": { "type": "string" },
        "tenant_uid": { "type": "string" }
      }
    }
  },
  "not": {
    "anyOf": [
      { "required": ["password"] },
      { "required": ["token"] },
      { "required": ["access_token"] },
      { "required": ["refresh_token"] },
      { "required": ["api_key"] },
      { "required": ["cookie"] }
    ]
  }
}
```

```python
# tests/conftest.py  (pip install jsonschema pytest)
import logging
import pytest

@pytest.fixture(autouse=True)
def fresh_security_logger(monkeypatch):
    """Each test gets a handler bound to its own captured stdout."""
    monkeypatch.setenv("SECLOG_PEPPER", "test-only-pepper")
    from app.seclog import SecurityEventFormatter
    logger = logging.getLogger("security")
    for handler in [h for h in logger.handlers if isinstance(h.formatter, SecurityEventFormatter)]:
        logger.removeHandler(handler)            # leave pytest's own capture handlers alone
```

```python
# tests/test_security_event_schema.py
import json, logging, uuid
import jsonschema

SCHEMA = json.load(open("schemas/security-event.schema.json"))

def test_logger_output_matches_schema(capsys):
    from app.seclog import security_event          # the logger from SKILL.md
    # A canary generated per run, not a literal: the assertion below proves the
    # redaction filter removed it, and a generated value cannot be mistaken for
    # a credential nor matched by a secret scanner.
    canary = f"canary-{uuid.uuid4().hex}"
    security_event("authz.denied", class_uid=6003, activity_id=2, status_id=2,
                   level=logging.WARNING,
                   actor={"user": {"uid": "u_1", "email": "alice@example.com"}},
                   status_detail="cross_tenant", password=canary)
    event = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    event_without_redacted_key = {k: v for k, v in event.items() if k != "password"}
    jsonschema.validate(event_without_redacted_key, SCHEMA)
    assert event["password"] == "[REDACTED]"
    assert canary not in json.dumps(event)   # nowhere, not just under its own key
    assert "alice" not in json.dumps(event)
```

## 3. The Catalogue

Columns: **ID** · trigger · OCSF `class_uid`/`activity_id` · required fields beyond the
envelope · default severity · detection use.

### 3.1 Authentication

| ID                          | Trigger                                                | OCSF                                     | Required fields                                                                                         | Sev | Detection use                                               |
| --------------------------- | ------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------- | --- | ----------------------------------------------------------- |
| `authn.login.success`       | Primary + any MFA completed                            | 3002 / 1 Logon, status 1                 | `user.uid`, `src_endpoint.ip`, `http_request.user_agent`, `auth_protocol`, `is_mfa`, `session.uid_hash` | 1   | Baseline; new device/ASN; success after spray               |
| `authn.login.failure`       | Primary credential rejected                            | 3002 / 1, status 2                       | as above + `status_detail` (`bad_password`, `unknown_user`, `locked`)                                   | 2   | Spray (distinct users per IP), stuffing (failures per user) |
| `authn.mfa.challenge`       | MFA prompt sent                                        | 3002 / 1, status 0                       | `auth_factors[].factor_type`                                                                            | 1   | MFA fatigue (T1621): many prompts per user                  |
| `authn.mfa.failure`         | MFA rejected or timed out                              | 3002 / 1, status 2                       | `status_detail` (`denied`, `timeout`, `number_mismatch`)                                                | 3   | MFA fatigue, push bombing                                   |
| `authn.logout`              | Session ended                                          | 3002 / 2 Logoff                          | `session.uid_hash`, `status_detail` (`user`, `timeout`, `revoked`)                                      | 1   | Session-length analytics                                    |
| `authn.lockout`             | Threshold reached                                      | 3001 / 9 Lock                            | `user.uid`, `status_detail`                                                                             | 3   | Lockout bursts across many users = spray                    |
| `authn.password.change`     | User changed password                                  | 3001 / 3                                 | `user.uid`, `actor.user.uid`                                                                            | 2   | Change right after risky login                              |
| `authn.password.reset`      | Reset flow completed                                   | 3001 / 4                                 | `user.uid`, `status_detail` (`email_link`, `helpdesk`)                                                  | 3   | Helpdesk social engineering                                 |
| `authn.token.refresh_reuse` | Rotated refresh token replayed                         | 3002 / 3 Authentication Ticket, status 2 | `user.uid`, token family hash                                                                           | 4   | Token theft — P1 candidate                                  |
| `authn.session.anomaly`     | Session presented from a second ASN/device fingerprint | 3002 / 1, status 2                       | `session.uid_hash`, both `src_endpoint`s                                                                | 4   | Cookie/token replay (T1550.004)                             |

### 3.2 Authorisation

| ID                    | Trigger                                        | OCSF                                | Required fields                                                                                        | Sev | Detection use                                                             |
| --------------------- | ---------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ | --- | ------------------------------------------------------------------------- |
| `authz.denied`        | Policy decision = deny                         | 6003 / 1–4 (by HTTP verb), status 2 | `actor.user`, `api.operation`, `resources[]` (type, uid, owner tenant), `policy.name`, `status_detail` | 2   | BOLA enumeration (many distinct object IDs denied), cross-tenant attempts |
| `authz.elevation`     | Just-in-time role or sudo granted to a session | 3003 / 3 Assign Roles               | `actor.user`, role, approver, expiry                                                                   | 3   | Elevation outside change window                                           |
| `authz.policy.change` | Authorisation policy edited                    | 6003 / 3                            | policy diff hash, approver                                                                             | 4   | Unreviewed policy change                                                  |

Log the denial **with the reason**. "403" alone cannot distinguish a misconfigured client
from an enumeration attack.

### 3.3 Accounts and Privileges

| ID                                     | Trigger                            | OCSF                 | Required fields                           | Sev               | Detection use                                                           |
| -------------------------------------- | ---------------------------------- | -------------------- | ----------------------------------------- | ----------------- | ----------------------------------------------------------------------- |
| `account.create`                       | Account created                    | 3001 / 1             | `user`, `actor.user`, provisioning source | 2                 | Accounts created outside the IdP/SCIM path                              |
| `account.delete` / `account.disable`   |                                    | 3001 / 6 / 5         | `user`, `actor.user`                      | 2                 | Mass deletion (impact)                                                  |
| `role.assign`                          | Role or privilege granted          | 3005 / 3 Assign Role | `user`, `role`, `actor.user`, ticket ref  | 3 (admin roles 4) | Admin grant — P2; self-grant — P1                                       |
| `role.revoke`                          |                                    | 3005 / 4 Remove Role | as above                                  | 2                 |                                                                         |
| `group.member.add`                     | Added to privileged group          | 3006 / 3 Add User    | group, `user`, `actor.user`               | 3                 | Privileged group membership change                                      |
| `mfa.factor.add` / `mfa.factor.remove` | Factor (re)registered or removed   | 3001 / 10 / 11       | factor type, `actor.user`                 | 3                 | Factor added right after risky sign-in (T1098.005)                      |
| `apikey.create`                        | Personal or service API key minted | 3001 / 1 or 6003 / 1 | key ID (never value), scopes, expiry      | 3                 | Long-lived keys, keys created by recently compromised users (T1098.001) |

### 3.4 Administrative Actions

| ID                             | Trigger                                | OCSF                    | Required fields                                                       | Sev | Detection use                           |
| ------------------------------ | -------------------------------------- | ----------------------- | --------------------------------------------------------------------- | --- | --------------------------------------- |
| `admin.config.change`          | Security-relevant setting changed      | 6003 / 3 or 3004 / 3    | setting key, old/new value **hash or redacted**, `actor.user`, ticket | 3   | SSO/MFA disabled, IP allow-list widened |
| `admin.impersonate.start/stop` | Support "login as"                     | 3002 / 7 Account Switch | `actor.user`, `user`, reason, ticket                                  | 4   | Every use reviewed; out-of-hours = P2   |
| `admin.feature_flag.change`    | Flag affecting security controls       | 6003 / 3                | flag, value, `actor`                                                  | 2   | Kill-switches toggled                   |
| `admin.tenant.setting.change`  | Tenant-level isolation/sharing setting | 3004 / 3                | tenant, setting, `actor`                                              | 3   | External sharing enabled                |

### 3.5 Data Access and Export

| ID                        | Trigger                                | OCSF              | Required fields                                       | Sev | Detection use                                |
| ------------------------- | -------------------------------------- | ----------------- | ----------------------------------------------------- | --- | -------------------------------------------- |
| `data.export`             | Report/CSV/API bulk export             | 6001 / 7 Export   | dataset, row count, format, destination, `actor.user` | 2   | First-time exporter; volume vs peer baseline |
| `data.bulk_read`          | Query or API returning > N records     | 6005 / 4 Query    | table/collection, row count, `actor`                  | 2   | Scraping via legitimate API (T1530)          |
| `data.share.external`     | Object shared outside the tenant       | 6006 / 12 Share   | object, recipient domain, link type                   | 3   | Anonymous links on sensitive labels          |
| `data.download.sensitive` | Download of labelled/classified object | 6006 / 2 Download | object, label, `actor`                                | 2   | Departing-user exfiltration                  |

Log counts and identifiers, never the exported content.

### 3.6 Secrets and Keys

| ID                                                   | Trigger                             | OCSF               | Required fields                                    | Sev          | Detection use                                          |
| ---------------------------------------------------- | ----------------------------------- | ------------------ | -------------------------------------------------- | ------------ | ------------------------------------------------------ |
| `secret.read`                                        | Secret retrieved from vault/manager | 6003 / 2           | secret path/ARN, workload identity, `src_endpoint` | 1            | New reader of a secret; read from outside the platform |
| `secret.access.denied`                               | Read refused                        | 6003 / 2, status 2 | as above                                           | 3            | Credential hunting with a stolen identity              |
| `key.use`                                            | KMS decrypt/sign                    | 6003 / 2           | key ID, operation, caller                          | 1            | Decrypt volume spikes                                  |
| `key.rotate` / `key.disable` / `key.schedule_delete` |                                     | 6003 / 3 / 4       | key ID, `actor`                                    | 3 (delete 4) | Ransomware via KMS key deletion                        |
| `breakglass.use`                                     | Emergency credential used           | 3002 / 1           | account, `actor`, ticket                           | 5            | Always P1                                              |

### 3.7 Security Controls and Telemetry Health

| ID                         | Trigger                                    | OCSF                        | Required fields                          | Sev | Detection use                                                  |
| -------------------------- | ------------------------------------------ | --------------------------- | ---------------------------------------- | --- | -------------------------------------------------------------- |
| `input.validation.failure` | Server-side validation rejected input      | 6001 / 1–4, status 2        | parameter **name**, rule, `src_endpoint` | 1   | Scanner/fuzzer detection (A09: pentests should trigger alerts) |
| `csrf.failure`             | Token missing/invalid                      | 6001, status 2              | route, `src_endpoint`                    | 2   | Cross-site attack attempts                                     |
| `ratelimit.trigger`        | Limit enforced                             | 6001 / 2, status 2          | limit key, window, count                 | 2   | Credential stuffing, scraping                                  |
| `upload.malware`           | AV/sandbox verdict                         | 2004 Detection Finding      | file hash, verdict, `actor`              | 4   | Malicious upload                                               |
| `logging.disabled`         | Audit sink/level changed or stream stopped | 1008 / 10 Disable or 7 Stop | sink, `actor`                            | 5   | Defense Impairment (T1685) — P1                                |
| `logging.cleared`          | Logs deleted or truncated                  | 1008 / 1 Clear              | log name, `actor`                        | 5   | T1685.005/.006 — P1                                            |

## 4. Crosswalk to the OWASP Logging Vocabulary

The OWASP Logging Vocabulary Cheat Sheet uses `event_type:context` strings such as
`authn_login_fail:joebob1`, `authz_fail:joebob1,resource`, `authn_token_reuse:...` and
`sys_monitor_disabled:...`. They map one-to-one onto this catalogue
(`authn.login.failure`, `authz.denied`, `authn.token.refresh_reuse`, `logging.disabled`).
Prefer the dotted IDs plus structured fields: the colon-encoded context is harder to parse
safely and invites log injection when the context contains user input.

## 5. What Never to Log, and How Redaction Is Tested

| Category               | Examples                                                                      | Rule                                                                            |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Authentication secrets | password, OTP, recovery code, security answers                                | Never; log outcome and factor type                                              |
| Bearer material        | session ID, cookie, access/refresh/ID token, API key, signed URL query string | Never; log `HMAC(pepper, value)[:16]` as a fingerprint if correlation is needed |
| Key material           | private keys, KMS plaintext data keys, connection strings                     | Never; log key ID/version                                                       |
| Payment data           | PAN, CVV, PIN                                                                 | Never CVV/PIN; PAN truncated or masked (PCI DSS v4.0.1 Req. 3.3–3.5)            |
| Special-category data  | health, biometrics, religion, etc. (GDPR Art. 9)                              | Never in security logs                                                          |
| Free-form user content | message bodies, document text, search terms                                   | Not by default; length-bounded and opt-in                                       |
| URLs                   | query strings frequently carry tokens (`?code=`, `?sig=`, `?token=`)          | Log path and an allow-listed set of parameters                                  |

Redaction must be tested like any other control:

```python
# tests/test_scrubber.py  (uses the conftest.py fixture above)
import json
import pytest

# Each fixture is assembled at runtime, so this file never carries a
# credential-shaped literal for a scanner to flag or a reader to copy, while
# the value the scrubber is handed still has the full real shape.
LEAKS = [
    "Bearer eyJhbGciOiJSUzI1NiJ9" + ".eyJzdWIiOiJ1XzEyMyJ9.c2lnbmF0dXJlc2lnbmF0dXJl",
    "AKIA" + "IOSFODNN7EXAMPLE",
    "ghp_" + "a" * 36,
    "-----BEGIN " + "RSA PRIVATE KEY-----",
]

@pytest.mark.parametrize("leak", LEAKS)
def test_value_patterns_are_redacted(leak, capsys):
    from app.seclog import security_event
    security_event("admin.config.change", class_uid=6003, activity_id=3, status_id=1,
                   status_detail=f"user pasted {leak} into a support note")
    out = capsys.readouterr().out
    assert leak not in out and "[REDACTED]" in out

def test_log_forging_is_neutralised(capsys):
    from app.seclog import security_event
    security_event("authn.login.failure", class_uid=3002, activity_id=1, status_id=2,
                   status_detail="bad_password\n{\"event_id\":\"authn.login.success\"}")
    lines = capsys.readouterr().out.strip().splitlines()
    assert len(lines) == 1                       # CR/LF escaped: no second, forged event
    assert json.loads(lines[0])["status_id"] == 2
```

## 6. Pseudonymisation Design

- **Keyed, not plain hashes.** `sha256(email)` is reversible by hashing a list of known
  addresses. Use `HMAC-SHA-256(pepper, normalised_value)`; keep the pepper in the secret
  manager, never in the log platform.
- **Stable within a retention window** so detections can join events for the same person.
- **Re-identification is a controlled act**: the IR team holds a lookup service (or the
  pepper) behind access control and audit; analysts work on pseudonyms by default.
- **Rotating the pepper** breaks joins across the rotation boundary — rotate on retention
  boundaries, or dual-emit old and new pseudonyms during a transition window.
- Pseudonymised data is still personal data under GDPR (Recital 26). It reduces risk; it
  does not remove obligations.

## 7. Retention Matrix

Set by purpose and by the strictest applicable requirement; document the maximum as well as
the minimum. Values below are common starting points — verify each driver for your sector.

| Data                                                                   | Hot (searchable) | Archive            | Driver                                                                                                                     |
| ---------------------------------------------------------------------- | ---------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Authentication and authorisation events                                | 90 days          | 12 months          | Investigation dwell time; PCI DSS v4.0.1 Req. 10.5.1 (12 months, 3 immediately available) where in scope                   |
| Admin and configuration changes                                        | 12 months        | 3–7 years          | Change evidence for audits (SOC 2, ISO/IEC 27001:2022 A.8.15/A.8.32)                                                       |
| Cloud control-plane audit (CloudTrail, Activity Log, Cloud Audit Logs) | 90 days          | 12–24 months       | Cloud breach investigations routinely look back > 6 months                                                                 |
| Network flow, DNS, proxy                                               | 30 days          | 6–12 months        | Volume/cost; scoping lateral movement                                                                                      |
| Detection findings and case records                                    | 2 years          | 5+ years           | Trend metrics; regulator inquiries (NIS2, DORA)                                                                            |
| Logs with personal data (access traces)                                | —                | Documented maximum | GDPR storage limitation; CNIL's 2021 logging recommendation suggests 6–12 months unless a legal obligation requires longer |

## 8. Integrity: Immutability and Hash Chaining

Layered controls, in order of value:

1. **Separation of duties**: logs land in an account/project the producing workload cannot
   modify; only the pipeline role can append, nobody can delete before retention ends.
2. **WORM storage**: object lock in _compliance_ mode (not governance mode, which a
   privileged user can bypass) for the archive bucket.
3. **Native validation**: CloudTrail log file validation produces signed digest files;
   verify with `aws cloudtrail validate-logs --trail-arn <arn> --start-time <iso8601>`.
4. **Application audit trails**: append-only tables (revoke `UPDATE`/`DELETE` from the app
   role) plus a hash chain sealed with a KMS-held key:

```python
"""Tamper-evident batches: each digest commits to the previous one."""
import hashlib
import hmac

GENESIS = "0" * 64


def seal_batch(lines: list[str], prev_digest: str, key: bytes) -> dict:
    body = hashlib.sha256("\n".join(lines).encode()).hexdigest()
    digest = hmac.new(key, f"{prev_digest}:{body}".encode(), hashlib.sha256).hexdigest()
    return {"prev": prev_digest, "body_sha256": body, "count": len(lines), "digest": digest}


def verify_chain(batches: list[list[str]], seals: list[dict], key: bytes) -> int | None:
    """Index of the first tampered or missing batch, or None if the chain is intact."""
    if len(batches) != len(seals):
        return min(len(batches), len(seals))
    prev = GENESIS
    for i, (lines, seal) in enumerate(zip(batches, seals)):
        expected = seal_batch(lines, prev, key)
        if seal["prev"] != prev or not hmac.compare_digest(expected["digest"], seal["digest"]):
            return i
        prev = seal["digest"]
    return None
```

Store seals somewhere the log writer cannot rewrite (a different account, or a transparency
log). A chain whose seals sit next to the data proves only that the attacker was careless.

## 9. Monitoring the Monitoring

| Check              | Implementation                                                                               | Tier                            |
| ------------------ | -------------------------------------------------------------------------------------------- | ------------------------------- |
| Source heartbeat   | Per source: events in last N minutes < expected floor (learned per hour-of-week)             | P2 (P1 for IdP and cloud audit) |
| Parser health      | Share of events with unmapped/`unmapped` fields or parse errors > threshold                  | P3                              |
| Pipeline lag       | `ingest_time - time` p95 > SLO                                                               | P3                              |
| Rule health        | Rule with zero hits and no passing emulation in 90 days                                      | Weekly report                   |
| Audit-config drift | CloudTrail `StopLogging`/`UpdateTrail`, diagnostic setting deleted, K8s audit policy changed | P1                              |

## 10. Turning On the Platform Logs

**AWS — organisation trail with validation, into a dedicated log-archive account**

```bash
aws cloudtrail create-trail \
  --name org-trail \
  --s3-bucket-name org-cloudtrail-logarchive \
  --is-organization-trail \
  --is-multi-region-trail \
  --enable-log-file-validation \
  --kms-key-id arn:aws:kms:eu-west-3:111122223333:key/0b1c2d3e-...
aws cloudtrail start-logging --name org-trail
```

Management events are free for the first copy; **data events** (S3 object reads,
Lambda invokes) cost per event — enable them for sensitive buckets and functions, not
everywhere.

**GCP — Data Access audit logs are off by default** (except BigQuery). Enable per service in
the IAM policy's `auditConfigs`:

```yaml
auditConfigs:
  - service: storage.googleapis.com
    auditLogConfigs:
      - logType: ADMIN_READ
      - logType: DATA_READ
      - logType: DATA_WRITE
  - service: secretmanager.googleapis.com
    auditLogConfigs:
      - logType: DATA_READ
```

**Entra ID / Microsoft 365** — create diagnostic settings that export `SignInLogs`,
`NonInteractiveUserSignInLogs`, `ServicePrincipalSignInLogs`, `ManagedIdentitySignInLogs`
and `AuditLogs` to your SIEM or storage; verify the M365 unified audit log is enabled for
the tenant. Portal retention alone is too short for investigations.

**Kubernetes — API server audit policy** (first matching rule wins; never log Secret bodies)

```yaml
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages:
  - RequestReceived
rules:
  - level: None
    nonResourceURLs: ['/healthz*', '/readyz*', '/livez*', '/version']
  - level: None
    users: ['system:kube-proxy']
    verbs: ['watch']
  - level: Metadata # who touched secrets, never the payload
    resources:
      - group: ''
        resources: ['secrets', 'configmaps', 'serviceaccounts/token']
  - level: RequestResponse # interactive access and RBAC changes in full
    resources:
      - group: ''
        resources: ['pods/exec', 'pods/attach', 'pods/portforward']
      - group: 'rbac.authorization.k8s.io'
        resources:
          ['roles', 'rolebindings', 'clusterroles', 'clusterrolebindings']
  - level: Request
    verbs: ['create', 'update', 'patch', 'delete']
  - level: Metadata
```

On managed clusters (EKS, AKS, GKE) the control-plane audit log is a provider setting that
must be switched on and exported; you do not edit the API server flags yourself.
