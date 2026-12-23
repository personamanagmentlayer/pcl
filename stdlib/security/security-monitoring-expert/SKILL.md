---
name: security-monitoring-expert
version: 1.0.0
description: >-
  Design security logging and detection engineering end to end: what to log and never log,
  OCSF-aligned event schemas, log integrity and retention, Sigma detection-as-code with CI
  tests, MITRE ATT&CK v19 coverage, alert quality metrics, tiered alerting and runbooks, and
  SIEM, XDR or security data lake architecture. Use when the user mentions SIEM, SOC, Sigma,
  pySigma, sigma-cli, detection rules, detection engineering, ATT&CK coverage, OCSF, audit
  logs, CloudTrail, Entra sign-in logs, Kubernetes audit logs, alert fatigue, false positives,
  MTTD, honeytokens, canary tokens, UEBA, XDR, Splunk, KQL, ES|QL, or OWASP A09, or when the
  task involves adding security logging to an application, writing or tuning an alert,
  building a detection pipeline, or proving what the SOC can actually see. Use it even when
  only "we need monitoring" or "add audit logging" is said.
category: security
license: Apache-2.0
tags:
  [
    detection-engineering,
    sigma,
    siem,
    logging,
    ocsf,
    mitre-attack,
    alerting,
    soc,
    honeytokens,
    owasp-a09,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, pip:*, pytest:*, sigma:*, jq:*, aws:*, az:*, gcloud:*, kubectl:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Security Monitoring Expert

Detection is a product with a test suite, not a pile of saved searches. Most monitoring
programmes do not fail for lack of data: they fail because nobody can say which attacker
behaviour a given alert catches, how often it is wrong, or whether it still fires after the
last schema change. Treat every detection as code with an owner, a hypothesis, labelled
test events and a measured precision — and log for the detections you intend to write, not
"everything, just in case".

| Standards baseline (2026-10) | Version aligned to                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OWASP Top 10                 | 2025 — A09 _Security Logging and Alerting Failures_ (CWE-117, CWE-532, CWE-778)                                                                                                         |
| MITRE ATT&CK                 | Enterprise **v19** (data v19.2, Aug 2026): Defense Evasion split into **Stealth (TA0005)** and **Defense Impairment (TA0112)**; Detection Strategies (DET) and Analytics (AN) since v18 |
| Sigma                        | Specification **2.1.0** (2025-08-02) incl. correlation and filter rules; sigma-cli 3.1, pySigma 1.x (2.0 released — check backend compatibility)                                        |
| OCSF                         | Schema **1.9.0** (Aug 2026)                                                                                                                                                             |
| Incident response            | NIST SP 800-61 Rev. 3 (Apr 2025, CSF 2.0 functions)                                                                                                                                     |
| Log management               | NIST SP 800-92 (2006); SP 800-92 Rev. 1 is still an initial public draft (Oct 2023)                                                                                                     |
| Guidance                     | OWASP Logging and Logging Vocabulary Cheat Sheets; ASD/CISA _Best Practices for Event Logging and Threat Detection_ (Aug 2024)                                                          |

## Core Concepts

### The Pipeline, and Where It Breaks

```
emit → collect → normalise → store → detect → triage → respond → learn
 app     agent     OCSF/ECS    hot/cold   rules    tiered    runbook   tune/retire
```

Each arrow is a place where evidence silently disappears: an application that never emits
the denial, an agent that drops events under load, a parser that maps `userIdentity.type`
to nothing, a retention tier that expires before the investigation starts, a rule nobody
noticed stopped matching. Monitoring of the monitoring — **source heartbeat and rule health
alerts** — is not optional.

### Three Distinctions Practitioners Blur

- **Security events are not debug logs.** They have a catalogue, a schema, a separate
  stream, integrity controls and a retention policy. Debug logs have none of these.
- **A log is evidence; an alert is a decision.** OWASP renamed A09 from _Monitoring_ to
  _Alerting_ in 2025 precisely because collected-but-unwatched logs protect nobody.
- **Coverage is not rule count.** Fifty rules on one technique and none on credential
  theft is worse than ten well-placed ones. Measure coverage as _tested_ analytics per
  technique and platform, weighted by your threat model.

## What to Log

Every security event answers **who, did what, to what, from where, when, with what outcome,
and why** (the policy or reason). The catalogue below is the minimum for an application;
the full catalogue with fields, OCSF activity IDs and retention is in
[EVENT_CATALOGUE.md](references/EVENT_CATALOGUE.md).

| Family               | Events (catalogue ID)                                                                                                                     | OCSF class (`class_uid`)                                                                                        | Alert?                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Authentication       | `authn.login.success/failure`, `authn.mfa.challenge/failure`, `authn.lockout`, `authn.password.change/reset`, `authn.token.refresh_reuse` | Authentication (3002), Account Change (3001)                                                                    | Spray, reuse, lockout bursts         |
| Authorisation        | `authz.denied` (with policy and reason), `authz.elevation`                                                                                | API Activity (6003) or Web Resources Activity (6001) with `status_id` 2; Authorize Session (3003) for elevation | Denial bursts, cross-tenant attempts |
| Account & privilege  | `account.create/delete`, `role.assign/revoke`, `mfa.factor.add/remove`                                                                    | Account Change (3001), User Access Management (3005), Group Management (3006)                                   | Admin role grant, MFA removal        |
| Admin actions        | `admin.config.change`, `admin.impersonate`, `admin.feature_flag.change`                                                                   | API Activity (6003), Entity Management (3004)                                                                   | Out-of-change-window                 |
| Data access & export | `data.export`, `data.bulk_read`, `data.share.external`                                                                                    | Web Resources Activity (6001, Export), Datastore Activity (6005), File Hosting Activity (6006, Share)           | Volume anomalies, first-time export  |
| Secrets & keys       | `secret.read`, `key.use`, `key.rotate`, `secret.access.denied`                                                                            | API Activity (6003)                                                                                             | New reader, break-glass use          |
| Security controls    | `input.validation.failure`, `csrf.failure`, `ratelimit.trigger`, `logging.disabled`                                                       | Web Resources Activity (6001), Event Log Activity (1008)                                                        | Logging disabled = always            |

Log the **failure and the success** of every control (OWASP A09 prevention). An
authorisation layer that only logs grants cannot show you a BOLA enumeration.

## What Never to Log

| Never                                                 | Why                                                      | Instead                                                       |
| ----------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| Passwords, OTPs, recovery codes                       | Logs are read by many more people than the auth database | Log the outcome and the factor type                           |
| Session IDs, bearer/refresh tokens, cookies, API keys | A log reader becomes the user (CWE-532)                  | Log a token fingerprint: first 8 hex of `HMAC(pepper, token)` |
| Private keys, connection strings, KMS plaintext       | Long-lived, high blast radius                            | Log key ID and version                                        |
| Full card numbers, CVV                                | PCI DSS 3.3/3.4                                          | Truncated PAN (first 6 / last 4 at most)                      |
| Request/response bodies by default                    | Unbounded PII and secrets                                | Allow-listed fields only                                      |
| Direct identifiers where a stable pseudonym will do   | GDPR data minimisation (Art. 5(1)(c))                    | Internal user ID, or keyed HMAC of e-mail                     |

Source IP addresses and user IDs are normally kept: security monitoring is a recognised
legitimate interest (GDPR Recital 49), _provided_ retention and access are limited. Record the
legitimate-interest assessment, the retention period and the access list in the ROPA (Art. 30).

### A Structured Security Logger (Python)

JSON lines, OCSF-aligned, redacting by key name _and_ by value shape, keyed
pseudonymisation, correlation ID, and immune to log forging because `json.dumps` escapes
CR/LF (CWE-117).

```python
import contextvars, hashlib, hmac, json, logging, os, re, sys
from datetime import datetime, timezone

request_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)

DENY_KEYS = re.compile(r"(pass(word|wd)?|secret|token|api[_-]?key|authori[sz]ation|cookie|session|private[_-]?key|otp|pan|cvv)", re.I)
DENY_VALUES = [
    re.compile(r"eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}"),   # JWT
    re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b"),             # AWS access key ID
    re.compile(r"(?i)\bbearer\s+[\w.~+/-]+=*"),             # Authorization header value
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"),          # GitHub tokens
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
]
PSEUDONYMISE = ("user.email",)                              # path suffixes: user.email, actor.user.email
SEVERITY_ID = {logging.INFO: 1, logging.WARNING: 3, logging.ERROR: 4, logging.CRITICAL: 5}

def _pepper() -> bytes:
    pepper = os.environ.get("SECLOG_PEPPER")                # injected from the secret manager
    if not pepper:
        raise RuntimeError("SECLOG_PEPPER not set: an unkeyed hash of an e-mail is reversible")
    return pepper.encode()

def scrub(obj, path: str = ""):
    if isinstance(obj, dict):
        return {k: "[REDACTED]" if DENY_KEYS.search(k) else scrub(v, f"{path}.{k}".lstrip("."))
                for k, v in obj.items()}
    if isinstance(obj, list):
        return [scrub(v, path) for v in obj]
    if isinstance(obj, str):
        if path.endswith(PSEUDONYMISE):                     # joinable across events, not readable
            return "hmac:" + hmac.new(_pepper(), obj.lower().encode(), hashlib.sha256).hexdigest()[:32]
        for pattern in DENY_VALUES:
            obj = pattern.sub("[REDACTED]", obj)
        return obj[:2048]                                   # bounded: no log flooding
    return obj

class SecurityEventFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        event = getattr(record, "security_event", {"message": record.getMessage()})
        doc = {
            "time": int(record.created * 1000),             # OCSF: epoch milliseconds
            "time_dt": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "severity_id": SEVERITY_ID.get(record.levelno, 0),
            "metadata": {"version": "1.9.0", "correlation_uid": request_id.get(),
                         "product": {"name": os.environ.get("SERVICE_NAME", "app")}},
            **scrub(event),
        }
        return json.dumps(doc, separators=(",", ":"), ensure_ascii=False, default=str)

def security_logger() -> logging.Logger:
    logger = logging.getLogger("security")
    if not any(isinstance(h.formatter, SecurityEventFormatter) for h in logger.handlers):
        _pepper()                                           # fail at startup, not inside a handler
        handler = logging.StreamHandler(sys.stdout)         # shipped off-host by the platform
        handler.setFormatter(SecurityEventFormatter())
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        logger.propagate = False                            # never mixed into the debug stream
    return logger

def security_event(event_id: str, *, class_uid: int, activity_id: int, status_id: int,
                   level: int = logging.INFO, **fields) -> None:
    security_logger().log(level, event_id, extra={"security_event": {
        "event_id": event_id, "class_uid": class_uid, "category_uid": class_uid // 1000,
        "activity_id": activity_id, "type_uid": class_uid * 100 + activity_id,
        "status_id": status_id, **fields}})

# security_event("authn.login.failure", class_uid=3002, activity_id=1, status_id=2,
#                level=logging.WARNING, user={"uid": "u_123", "email": "a@example.com"},
#                src_endpoint={"ip": client_ip}, auth_protocol="password", is_mfa=False,
#                status_detail="bad_password")
```

Redaction by pattern is a safety net, not the control: the control is passing **only
allow-listed fields** to `security_event`. Test the scrubber with known secrets in CI.

## Log Integrity and Retention

Attackers who reach admin edit logs (ATT&CK T1685.002 _Disable or Modify Cloud Log_,
T1685.005/.006 log clearing — all under Defense Impairment since v19).

- **Ship off-host immediately** to a log account or project the workload's identity cannot
  write to except by append. Local-only logs are an A09 finding.
- **Immutable storage**: object lock in compliance mode (WORM) for the archive tier;
  append-only tables for application audit trails.
- **Tamper evidence**: hash-chain or sign batches (CloudTrail log file validation, or
  `sha256(prev_digest || batch)` digests stored separately).
- **Time**: UTC, NTP-synchronised, millisecond precision; record both event and ingest time
  so pipeline lag is measurable.
- **Retention by purpose**: hot (searchable) ≥ 90 days for detection and triage; archive
  ≥ 12 months for investigation (PCI DSS 10.5.1 requires 12 months with 3 immediately
  available). Personal data in logs needs a documented maximum — CNIL's 2021 logging
  recommendation suggests 6 to 12 months for access traces unless a law requires more.

## Detection Engineering Lifecycle

| Stage          | Artefact                                                                                                                            | Exit criterion                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1. Hypothesis  | "An attacker with a phished session will grant consent to a malicious OAuth app" — tied to a threat-model entry or ATT&CK technique | Owner and priority assigned             |
| 2. Data source | Log source + fields required; confirm they are **collected, parsed and retained**                                                   | Sample real events in hand              |
| 3. Rule        | Sigma rule (or native query when Sigma cannot express it)                                                                           | Passes `sigma check`                    |
| 4. Test        | Labelled true-positive and benign events; ideally a replayed emulation (Atomic Red Team, Stratus Red Team for cloud)                | CI green: TPs match, benign do not      |
| 5. Deploy      | Converted query, routed to a tier, linked runbook                                                                                   | Fires in staging on emulation           |
| 6. Tune        | Filters for verified benign patterns; documented in `falsepositives`                                                                | Precision above tier target for 30 days |
| 7. Retire      | Deprecate when the data source, technique or risk disappears                                                                        | `status: deprecated`, kept in repo      |

Skipping stage 2 is the most expensive mistake: a rule written against a field that the
pipeline drops is a permanent, silent false negative.

## Detection-as-Code with Sigma

```yaml
title: AWS Root User Console Sign-In
id: 4f1b7a52-2c0e-4d8a-9f61-6a3f0c2b9e11
status: stable
description: Successful console sign-in by the account root user. Root is for a short list of tasks only.
references:
  - https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-tasks.html
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.initial-access
  - attack.persistence
  - attack.privilege-escalation
  - attack.stealth
  - attack.t1078.004
logsource:
  product: aws
  service: cloudtrail
detection:
  selection:
    eventSource: signin.amazonaws.com
    eventName: ConsoleLogin
    userIdentity.type: Root
    responseElements.ConsoleLogin: Success
  condition: selection
falsepositives:
  - Planned root-only tasks - pair with a change ticket
level: high
```

```bash
python3 -m pip install sigma-cli                     # sigma-cli 3.x
sigma plugin install splunk                          # or elasticsearch, kusto, crowdstrike, sqlite …
sigma list targets && sigma list pipelines
sigma check -i rules/                                # validate; -i fails CI on validator issues
sigma convert -t splunk -p splunk_windows rules/windows/           # shipped pipeline
sigma convert -t splunk -p pipelines/splunk_aws_cloudtrail.yml \
      --filter filters/prod.yml rules/aws/           # own pipeline YAML + env-specific exclusions
sigma analyze attack count coverage.json rules/      # ATT&CK Navigator layer
```

The decisive engineering facts:

- **A processing pipeline is mandatory for most backends** — it maps Sigma's generic field
  names and log sources to your schema. `--without-pipeline` produces queries that silently
  match nothing when field names differ, and shipped pipelines cover fewer sources than you
  expect (`splunk_cim` refuses cloud rules; `ecs_kubernetes` maps `verb` but not `objectRef.*`).
  Maintain your own pipeline YAML for cloud and SaaS sources and read the converted query.
- **Sigma matching is case-insensitive** by default; `|cased` opts out. Backends emulate
  this differently — test against the real backend before trusting a `contains`.
- **Tune with Sigma filters, not forks.** A `filter:` document referencing rule IDs keeps the
  upstream rule pristine and the exclusion reviewable.
- **Correlation rules** (`event_count`, `value_count`, `temporal`, `temporal_ordered`) express
  thresholds and sequences portably; base rules carry `name:` and are referenced from the
  correlation.
- **Tests are labelled events.** The harness in [SIGMA_COOKBOOK.md](references/SIGMA_COOKBOOK.md)
  compiles each rule with pySigma's SQLite backend and asserts it matches its true positives
  and ignores its benign samples, so CI exercises real rule logic.

[`scripts/sigma_lint.py`](scripts/sigma_lint.py) is a dependency-free pre-commit check for
house conventions (UUID `id`, `status`, `level`, dated `YYYY-MM-DD`, `attack.*` tags valid
for ATT&CK v19 — flags the retired `attack.defense-evasion` tactic tag and revoked
`T1562.*` IDs). Run `sigma check` for full spec validation.

## ATT&CK v19 Coverage

Since v18, techniques no longer carry free-text "detection" notes: each links to a
**Detection Strategy** (`DET0289` _Detection Strategy for Disable or Modify Cloud Log_) made
of platform-specific **Analytics** (`AN0801` for IaaS via CloudTrail) that name log sources
and tunable "mutable elements". v19 then split Defense Evasion: concealment techniques
(T1070 Indicator Removal, and T1078 Valid Accounts in its evasion role) sit under **Stealth
(TA0005, same ID as the old tactic)**; blinding defences moved to **Defense Impairment
(TA0112)**, and T1562 _Impair Defenses_ was revoked in favour of new IDs (T1562.008 →
**T1685.002**, T1070.001 → **T1685.005**). Re-tag rules and coverage maps accordingly.

Measure coverage per (technique × platform) with honest states:

| State         | Meaning                                                    |
| ------------- | ---------------------------------------------------------- |
| 0 — No data   | Required log source not collected                          |
| 1 — Data only | Collected and parsed; hunting possible, no alert           |
| 2 — Detected  | Rule deployed, mapped to the ATT&CK Analytic it implements |
| 3 — Validated | Rule fired on an emulation in the last 90 days             |

Report state 3 coverage against the techniques your threat model ranks highest, not the
whole matrix. A green Navigator layer of state-2 rules is marketing.

## Alert Quality

| Metric             | Definition                                                   | Target to start from       |
| ------------------ | ------------------------------------------------------------ | -------------------------- |
| Precision          | true-positive alerts ÷ all closed alerts, per rule           | P1 ≥ 80 %, P2 ≥ 30 %       |
| Time to triage     | alert created → first analyst decision (median, p90)         | P1 < 15 min                |
| MTTD               | earliest malicious event → alert, measured on emulations     | Track trend, per technique |
| Silent rules       | rules with zero hits _and_ zero passing emulation in 90 days | 0 unexplained              |
| Analyst load       | alerts per analyst per shift requiring human action          | Sustainable (≈ 20–40)      |
| Validated coverage | share of priority techniques at state 3                      | Rising quarter on quarter  |

Every closed alert carries a disposition (true positive, benign true positive, false
positive) — without dispositions, precision is unknowable and tuning is guesswork.

## Tiered Alerting and Runbooks

| Tier           | Criterion                        | Route                            | Example                                              |
| -------------- | -------------------------------- | -------------------------------- | ---------------------------------------------------- |
| P1 page        | High precision _and_ high impact | On-call, 24/7                    | Canary key used, CloudTrail stopped, root sign-in    |
| P2 queue       | Needs context to judge           | SOC queue, business hours SLA    | OAuth consent with mail scopes, kubectl exec in prod |
| P3 aggregate   | Weak alone                       | Risk score per entity, no ticket | Single MFA failure, new country                      |
| Building block | Never alerts                     | Feeds correlations               | Okta primary-auth failure                            |

Every P1/P2 rule links a runbook: **what it means, how to confirm (queries), how to contain,
who to escalate to, how to close**. The runbook should also record the awareness timestamp:
regulatory clocks (GDPR 72 h, NIS2 24 h early warning) start at awareness, not at root cause.

## Architecture: SIEM, XDR, Security Data Lake

| Need                                         | SIEM      | XDR                               | Security data lake              |
| -------------------------------------------- | --------- | --------------------------------- | ------------------------------- |
| Correlate many heterogeneous sources         | Strong    | Weak outside the vendor's sensors | Strong, but you build detection |
| Endpoint response actions                    | Via SOAR  | Native                            | None                            |
| Cost at high volume (flow, DNS, data events) | Expensive | Limited scope                     | Cheap storage, query-on-read    |
| Detection-as-code portability                | Via Sigma | Usually proprietary               | Via Sigma + SQL backends        |

The durable pattern: a **telemetry pipeline** (OpenTelemetry Collector, Vector or similar)
that normalises to **OCSF** once, routes high-value events to the SIEM for real-time rules,
and everything to an object-store lake (Parquet/Iceberg) for hunting and retention. Normalising
once decouples detections from vendors; Sigma processing pipelines then target the schema.

## Cloud-Native Log Sources

| Source                                              | Default state                          | Must-have setting                                                                                                        |
| --------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| AWS CloudTrail management events                    | 90-day event history only              | Organisation trail to a separate log account; log file validation; data events for sensitive S3/Lambda/DynamoDB          |
| Entra ID sign-in and audit logs, M365 unified audit | Short portal retention                 | Diagnostic settings export; include non-interactive and service-principal sign-ins                                       |
| GCP Cloud Audit Logs                                | Admin Activity on; **Data Access off** | Enable Data Access for sensitive services; org-level sink                                                                |
| Kubernetes API audit                                | **Off** unless configured              | Audit policy at `Metadata` for all, `RequestResponse` for secrets/RBAC/exec; managed clusters: enable control-plane logs |
| IdP (Okta, Entra, Google)                           | Provider retention                     | Stream System Log / sign-ins to the SIEM                                                                                 |
| CI/CD and SCM                                       | Provider retention                     | Audit log streaming (org settings, token creation, workflow changes)                                                     |

## Canaries and Honeytokens

Decoys give near-perfect precision: no legitimate process touches them. Plant fake AWS keys
(a zero-permission IAM user) in repositories and CI variables, decoy database rows, unused
admin URLs and DNS canaries in documents. Alert P1 on _any_ use; the rule needs no tuning.
OWASP A09:2025 explicitly recommends them. Keep the inventory current and rotate canaries
that have been triggered.

## UEBA and AI-Assisted Triage: Caveats

- **UEBA baselines learn the attacker** if the attacker was present during training; new
  joiners, re-orgs and holidays look anomalous. Use anomaly scores as P3 risk contributions,
  not stand-alone alerts, and demand an explanation of which features drove the score.
- **LLM triage assistants** summarise and enrich well, but alert content is attacker-
  controlled input: a crafted user-agent or filename can carry a prompt injection. Never let
  the assistant close, suppress or tune alerts autonomously; log its recommendations and
  measure its disposition agreement against humans (OWASP LLM01 Prompt Injection,
  [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/)).

## Best Practices

- **Start from the threat model, not the log sources.** Ranked hypotheses decide what to
  collect; collecting first produces cost without coverage.
- **One schema, normalised once** (OCSF), so detections survive vendor changes.
- **Every rule has an owner, a test and a runbook** — or it is deleted.
- **Measure precision per rule** from dispositions and review the worst ten monthly.
- **Alert on the absence of logs**: a source that stops sending is either broken or blinded.
- **Validate with emulation** on a schedule; MTTD is only meaningful when measured.
- **Keep security events on a separate stream** with integrity and access controls.
- **Version-pin the ATT&CK release** in your coverage reports so trends are comparable.

## Anti-Patterns

- **"Log everything"** — unbounded cost, PII exposure, and still missing the authorisation
  denial nobody instrumented.
- **Impossible-travel as a P1** — VPNs, mobile carriers and geo-IP error make it mostly
  noise; see the cookbook for what to detect instead.
- **Vendor rules enabled wholesale** without data-source verification or tuning.
- **Rules without tests** — the first parser change silently kills them.
- **Secrets, tokens or full request bodies in logs** (CWE-532).
- **String-concatenated log lines** — log forging and injection into the SIEM (CWE-117).
- **Counting rules as coverage**, or colouring the ATT&CK matrix green from rule tags alone.
- **Suppressing a noisy rule instead of fixing it** — the suppression outlives the reason.
- **Letting an AI assistant auto-close alerts.**

## Reference Documentation

- [Security Event Catalogue](references/EVENT_CATALOGUE.md) — full event catalogue with
  fields and OCSF mappings, JSON Schema for the event envelope, redaction rules, retention
  matrix, and integrity design
- [Sigma Cookbook](references/SIGMA_COOKBOOK.md) — six tested rules (OAuth consent, AWS root,
  CloudTrail tampering, canary key, Kubernetes exec, Okta spray correlation), why impossible
  travel is a bad rule, filters, pipelines, CI harness and workflow, ATT&CK v19 re-tagging
- [`scripts/sigma_lint.py`](scripts/sigma_lint.py) — stdlib linter for Sigma house conventions
  and ATT&CK v19 tag hygiene (`python3 scripts/sigma_lint.py --help`)

## Resources

- [OWASP Top 10:2025 — A09 Security Logging and Alerting Failures](https://owasp.org/Top10/2025/A09_2025-Security_Logging_and_Alerting_Failures)
- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- [OWASP Logging Vocabulary Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Vocabulary_Cheat_Sheet.html)
- [MITRE ATT&CK — version history and release notes](https://attack.mitre.org/resources/updates/)
- [Sigma specification](https://github.com/SigmaHQ/sigma-specification) and [SigmaHQ rules](https://github.com/SigmaHQ/sigma)
- [sigma-cli](https://github.com/SigmaHQ/sigma-cli) and [pySigma](https://github.com/SigmaHQ/pySigma)
- [OCSF schema browser](https://schema.ocsf.io/)
- [NIST SP 800-61 Rev. 3](https://csrc.nist.gov/pubs/sp/800/61/r3/final)
- [NIST SP 800-92 Rev. 1 (draft)](https://csrc.nist.gov/pubs/sp/800/92/r1/ipd)
- [ASD/CISA — Best Practices for Event Logging and Threat Detection](https://www.cisa.gov/news-events/alerts/2024/08/21/asds-acsc-cisa-fbi-and-nsa-support-international-partners-release-best-practices-event-logging-and)
