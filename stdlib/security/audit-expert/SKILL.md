---
name: audit-expert
version: 2.0.0
description: >-
  Run security audits and secure code reviews as an evidence-based method: scoping and rules
  of engagement, evidence standard, risk-based sampling, OWASP ASVS 5.0 verification,
  severity from CVSS 4.0 plus business context, EPSS and CISA KEV, a finding template with
  JSON schema, report structure, remediation tracking and retest. Use when the user mentions
  security audit, code audit, secure code review, security review, ASVS verification,
  findings, audit report, audit evidence, sampling, CVSS 4.0, EPSS, KEV, SSVC, severity
  rating, risk acceptance, remediation tracking, retest, SARIF, Semgrep, scope, or rules of
  engagement, or when the task involves reviewing a codebase or pull request for
  vulnerabilities, writing up or prioritising findings, or preparing technical evidence for
  ISO 27001, SOC 2, PCI DSS or NIS2 assessors. Use it even when the user only says review
  this for security.
category: security
license: Apache-2.0
tags:
  [
    audit,
    secure-code-review,
    asvs,
    cvss,
    epss,
    kev,
    findings,
    evidence,
    sampling,
    remediation,
    sarif,
    reporting,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(git:*, rg:*, semgrep:*, codeql:*, python3:*, jq:*, sha256sum:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Audit Expert

An audit is worth exactly the confidence a reader can place in its statements,
and that confidence is decided before the first finding is written: what was in
scope, what coverage was actually achieved, and what evidence backs each claim.
A report that lists findings but not coverage cannot distinguish "secure" from
"not looked at". A finding without reproducible evidence, a pinned location and
an owner is an opinion, not an audit result.

| Standards baseline (2026-10)                     | Version                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| OWASP Application Security Verification Standard | 5.0.0 (May 2025) — 345 requirements, L1/L2/L3                                   |
| OWASP Top 10                                     | 2025                                                                            |
| Severity                                         | CVSS v4.0 (FIRST, Nov 2023)                                                     |
| Exploitation likelihood                          | EPSS v4 (FIRST, Mar 2025); CISA KEV catalogue; ENISA EUVD (live since May 2025) |
| Tool output interchange                          | SARIF 2.1.0 (OASIS)                                                             |
| Audit principles                                 | ISO 19011:2018                                                                  |
| Compliance targets                               | ISO/IEC 27001:2022, SOC 2 (TSC 2017, rev. 2022 PoF), PCI DSS v4.0.1, NIS2       |

## Core Concepts

### Choose the Engagement Type First

| Type                 | Question it answers                                      | Primary evidence                                               | Performed by                                                                                                               |
| -------------------- | -------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Secure code review   | Does this code contain exploitable flaws?                | Source at a pinned commit, SAST output, reproductions          | this skill                                                                                                                 |
| ASVS verification    | Does the application meet level L*n*?                    | Requirement matrix with a verdict and evidence per requirement | this skill                                                                                                                 |
| Security audit       | Are controls designed and operating as claimed?          | Configurations, logs, tickets, samples over a period           | this skill                                                                                                                 |
| Penetration test     | What can an attacker achieve against the running system? | Exploitation evidence under written authorisation              | A separate engagement under signed rules of engagement (OWASP WSTG, PTES)                                                  |
| Compliance readiness | Would a certification or attestation pass?               | Control mapping and evidence index                             | The framework's assessor (SOC 2 CPA firm, ISO certification body, supervisory authority); this skill supplies the evidence |

Mixing types without saying so is the commonest source of misleading reports:
a two-week code review is not an ASVS L2 verification, and neither is a SOC 2
readiness assessment.

### Assurance = Scope × Coverage × Evidence

- **Scope** is what you were asked to look at.
- **Coverage** is what you actually examined, at what depth. Report the gap
  between the two explicitly ("`services/reports` received SAST only").
- **Evidence** is what lets a third party reach the same conclusion without
  trusting you.

### Independence and Objectivity

ISO 19011 lists seven audit principles: integrity, fair presentation, due
professional care, confidentiality, independence, an evidence-based approach and
a risk-based approach. In practice: the author of the code does not review it,
conflicts are disclosed, and severity is never negotiated down without a
recorded rationale.

## Engagement Lifecycle

| Phase                     | Output                                                                                                       | Exit criterion                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| 1. Scope                  | Scope statement: targets, commit SHAs, environments, ASVS level, time box                                    | Signed by the system owner              |
| 2. Rules of engagement    | Authorisation, permitted actions, data handling, stop conditions, contacts                                   | Signed before any testing               |
| 3. Context                | Architecture walkthrough, data-flow diagram, threat model (STRIDE per DFD element), attack-surface inventory | Inventory of entry points complete      |
| 4. Verification           | Tool output (SARIF), manual review notes, ASVS matrix, evidence store                                        | Coverage plan executed or gaps recorded |
| 5. Triage and rating      | Findings with CVSS 4.0, priority, owner                                                                      | Peer review of every high/critical      |
| 6. Report                 | Draft → factual-accuracy review with the client → final                                                      | Client confirms facts, not severities   |
| 7. Remediation and retest | Tracker states, retest evidence on new commits                                                               | All findings in a terminal state        |

Escalate **critical findings immediately** (agreed channel, within 24 hours) —
do not hold them for the report. If you discover evidence of a prior compromise,
stop, preserve what you have, and hand over to the owner's incident-response
process (NIST SP 800-61r3); do not investigate further or alert the intruder.

## Scoping and Rules of Engagement

```yaml
# engagement.yaml — agreed and signed before work starts
id: ENG-2026-014
type: secure-code-review # see engagement types above
authorisation:
  granted_by: 'Jane Doe, CTO (system owner)'
  date: 2026-09-10
  document: contracts/ENG-2026-014-authorisation.pdf
targets:
  repositories:
    - url: https://github.com/example/billing-api
      commit: 4f9c2e1a7b3d5e6f8091a2b3c4d5e6f708192a3b # never "main"
      paths: [services/api, services/worker]
  environments:
    - name: staging
      url: https://staging.billing.example.com
      testing: active # production: read-only configuration review only
out_of_scope:
  [
    infrastructure-as-code,
    payment provider,
    social engineering,
    denial of service,
  ]
standard: { asvs: '5.0.0', level: 2 }
time_box_days: 10
accounts: [tenant-a-admin, tenant-a-user, tenant-b-user] # two tenants for authorisation tests
data_handling:
  production_data: prohibited
  evidence_store: 'encrypted bucket s3://audit-evidence/ENG-2026-014 (object lock)'
  retention: '12 months after final report, then destroyed'
stop_conditions:
  - 'Signs of prior compromise → stop, notify security lead, preserve evidence'
  - 'Unintended impact on availability → stop, notify on-call'
escalation: { critical_findings: 'security lead within 24h via agreed channel' }
```

**Pin the commit.** A review of "the main branch" is unreproducible the moment
someone merges. Record the SHA in the scope, every finding location and every
retest.

## Evidence Standard

| Property     | Requirement                                     | How                                                               |
| ------------ | ----------------------------------------------- | ----------------------------------------------------------------- |
| Pinned       | Every claim points at an immutable location     | `file:line@sha`, request with timestamp, build ID                 |
| Reproducible | A third party can repeat it                     | Exact steps, inputs, accounts and expected versus observed result |
| Integral     | Artefacts cannot be silently altered            | SHA-256 manifest, write-once storage                              |
| Attributable | Who collected it, when, with which tool version | Evidence log entry                                                |
| Minimal      | No more sensitive data than needed              | Redact secrets and personal data; never copy live credentials     |
| Qualified    | Observed, re-performed, inspected or reported   | Label the evidence type                                           |

Evidence strength, from strongest: **re-performance** by the auditor (you ran
it and saw it) > **system-generated** records (logs, config exports) >
**observation** > **inspection** of documents > **inquiry** (someone told you).
Inquiry alone never supports a conclusion; corroborate it.

```bash
mkdir -p evidence/BILL-001
git -C billing-api rev-parse HEAD > evidence/commit.txt
semgrep --version > evidence/tool-versions.txt
sha256sum evidence/BILL-001/* > evidence/BILL-001/SHA256SUMS
```

## Sampling

You cannot read a large codebase at uniform depth; decide where depth goes and
say so.

1. **Enumerate the attack surface mechanically** — routes, message consumers,
   scheduled jobs, CLI entry points, file and URL handlers:
   `rg -n "\b(app|router)\.(get|post|put|patch|delete)\(" services/` (Express) or
   `rg -n "@(app|router)\.(get|post|put|patch|delete)" app/` (FastAPI).
2. **Classify by risk** — authentication, authorisation, money movement,
   personal data, file and URL handling, deserialisation, cryptography, admin.
3. **Full manual coverage of high-risk entry points.** Sampling is for the
   homogeneous remainder.
4. **Sample the rest reproducibly** — seeded random selection, recorded seed and
   population size.
5. **One failure invalidates the sample.** If one of ten sampled handlers lacks
   the tenant check, the pattern is systemic: review the whole population or
   report the finding as systemic with variant analysis (a CodeQL or Semgrep
   query for the pattern).

```bash
# Reproducible sample of up to 15 low-risk handlers; record seed and population size
python3 - <<'PY'
import random
population = [l for l in open("inventory/low-risk.txt").read().splitlines() if l]
random.seed("ENG-2026-014")
print(len(population), "in population")
print(*sorted(random.sample(population, k=min(15, len(population)))), sep="\n")
PY
```

For control audits over a period (access reviews, change approvals), sample
from the full population of occurrences across the period; sample sizes follow
your methodology by control frequency — state population, size, selection
method and every exception.

## ASVS 5.0 Verification

1. **Choose the level** with the owner: L1 (70 requirements) minimum for any
   application; L2 (253 cumulative) for applications handling sensitive data;
   L3 (all 345) for the highest-value systems.
2. **Generate the matrix** from the official CSV:
   `python3 scripts/asvs_matrix.py init ASVS-5.0.0_en.csv --level 2 -o matrix.csv`.
3. **Assign a method per requirement** — documentation, code, test, configuration
   or interview — and record evidence and the finding ID for every _fail_.
4. **Report every requirement checked, not just failures.** `n/a` needs a
   rationale (for example session requirements for a stateless API);
   `not-verified` is a coverage gap and is never folded into _pass_.
5. **Summarise**: `python3 scripts/asvs_matrix.py summary matrix.csv` prints
   pass/fail/gap per chapter and exits non-zero while any verdict is missing.

Cite requirements with the version prefix (`v5.0.0-8.2.2`). OWASP does not
certify applications or vendors: write "verified against ASVS 5.0.0 L2 within
the stated scope", never "ASVS certified".

## Secure Code Review Method

| Pass          | Purpose                             | Technique                                                                                        |
| ------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| Context       | Know what matters                   | Architecture walkthrough, threat model, data classification                                      |
| Breadth       | Cheap coverage of known bug classes | Semgrep, CodeQL, secret scanning, SCA → SARIF; triage every result                               |
| Depth         | What tools cannot see               | Source-to-sink tracing for injection; per-route authorisation; business logic; error paths (A10) |
| Variants      | Turn one bug into a class           | Query for the same pattern everywhere (CodeQL, Semgrep)                                          |
| Configuration | The code is not the whole system    | Headers, CORS, cookies, framework flags, dependency manifests                                    |

```bash
semgrep scan --config p/owasp-top-ten --config p/secrets --sarif --output evidence/semgrep.sarif
codeql database create db --language=javascript-typescript --source-root billing-api
codeql database analyze db codeql/javascript-queries:codeql-suites/javascript-security-extended.qls \
  --format=sarif-latest --output=evidence/codeql.sarif
```

Triage means each tool result becomes a finding, a documented false positive or
a duplicate — never silently dropped. Per-risk checklists, grep and Semgrep
patterns and language-specific sinks are in
[Security Code Review](references/SECURITY_CODE_REVIEW.md).

## Severity and Prioritisation

**CVSS measures technical severity, not risk.** Score the base vector honestly,
then make business context explicit rather than bending the base metrics.

| CVSS 4.0 nomenclature | Contains                                                  | Use                                                     |
| --------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| CVSS-B                | Base metrics                                              | Default for bespoke-code findings                       |
| CVSS-BT               | Base + Threat (Exploit Maturity)                          | When exploitation evidence exists (KEV, public exploit) |
| CVSS-BE / CVSS-BTE    | + Environmental (security requirements, modified metrics) | When the deployment context changes impact              |

Qualitative bands are unchanged from v3.1: None 0.0, Low 0.1–3.9, Medium
4.0–6.9, High 7.0–8.9, Critical 9.0–10.0. Example: SQL injection reachable
without authentication, `CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N`
= 9.3; adding `E:U` (no known exploit) gives CVSS-BT 8.1.

**Priority** combines severity with exploitation likelihood and context:

| Input                                                  | Applies to          | Reading                                                                   |
| ------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------- |
| CISA KEV listing                                       | Third-party CVEs    | Exploited in the wild: top priority regardless of score                   |
| EPSS (probability of exploitation in the next 30 days) | Third-party CVEs    | Rank within a severity band; use the percentile for thresholds            |
| Reachability                                           | Dependency findings | Unreachable vulnerable code lowers priority, never closes the finding     |
| Exposure and data                                      | All                 | Internet-facing, unauthenticated, personal or payment data raise priority |

EPSS and KEV exist only for published CVEs; a bespoke-code finding has neither,
so rate it on CVSS plus context. CISA's SSVC decision tree (Track, Track\*,
Attend, Act) is a good alternative to numeric thresholds.

| Priority (example policy) | Typical trigger                                 | Remediation target               |
| ------------------------- | ----------------------------------------------- | -------------------------------- |
| P1                        | Critical, or KEV-listed and reachable           | 7 days (mitigate within 24–72 h) |
| P2                        | High, or Medium with high EPSS on exposed asset | 30 days                          |
| P3                        | Medium                                          | 90 days                          |
| P4                        | Low, Info                                       | Next planned release or backlog  |

The targets are an example: use the organisation's documented policy, since
PCI DSS, SOC 2 and NIS2 assessors check that _your_ policy is defined and met.
When severity departs from the CVSS band, record `severity_rationale`.

## Finding Template

```markdown
### BILL-002 — Cross-tenant invoice read through object ID (BOLA)

| Severity             | Critical (CVSS-B 7.1; raised: cross-tenant personal data in a multi-tenant SaaS) |
| -------------------- | -------------------------------------------------------------------------------- |
| CVSS 4.0             | CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N                  |
| Classification       | CWE-639 · A01:2025 · v5.0.0-8.2.2                                                |
| Location             | services/api/src/invoices/get.ts:18 @ 4f9c2e1 · GET /v1/invoices/{id}            |
| Status / owner / due | open · billing-team · 2026-10-09                                                 |

**Description.** What is wrong, in terms of the code.
**Impact.** What an attacker gains, in terms of the business.
**Evidence.** Code excerpt, request/response pair, SHA-256 of artefacts.
**Reproduction.** Numbered steps with accounts and inputs; expected versus observed.
**Recommendation.** The fix for this instance _and_ the class (pattern, test, guard rail).
**References.** OWASP, CWE, ASVS links.
```

The machine-readable form is defined by a JSON Schema embedded in
[`scripts/findings_report.py`](scripts/findings_report.py) (print it with
`python3 scripts/findings_report.py schema`; worked example in
[`scripts/example_findings.json`](scripts/example_findings.json)):

```bash
python3 scripts/findings_report.py validate findings.json          # schema + audit rules
python3 scripts/findings_report.py render findings.json -o report-findings.md
```

Validation enforces unique IDs, at least one location and one evidence
item, an approver and expiry on every risk acceptance, a passing retest before
`verified-fixed`, and warns on overdue items, missing owners on high/critical
findings and severity that departs from the CVSS band without a rationale.

## Report Structure

| Section               | Content                                                                     | Reader                        |
| --------------------- | --------------------------------------------------------------------------- | ----------------------------- |
| Executive summary     | Overall posture in plain language, top three risks, trend versus last audit | Leadership                    |
| Scope and coverage    | Targets, commit SHAs, period, level, **coverage achieved and gaps**         | Everyone                      |
| Methodology           | Standards, tools and versions, manual techniques, sampling                  | Assessors, auditors           |
| Findings summary      | Counts by severity and status; index table                                  | Engineering leads             |
| Detailed findings     | One template per finding, sorted by severity                                | Engineers                     |
| ASVS matrix           | Every requirement with verdict and evidence (verification engagements)      | Assessors                     |
| Positive observations | Controls that worked well                                                   | Everyone; it calibrates trust |
| Appendices            | Evidence index, tool output references, glossary                            | Auditors                      |

Hold a **factual-accuracy review** of the draft with the client: they may
correct facts (a route is not internet-facing) but severity changes require new
evidence, recorded in the rationale.

## Remediation Tracking and Retest

| Status                 | Meaning                        | Exit requires                                                              |
| ---------------------- | ------------------------------ | -------------------------------------------------------------------------- |
| `open`                 | Confirmed, not started         | Owner and due date                                                         |
| `in-progress`          | Fix under way                  | —                                                                          |
| `fixed-pending-retest` | Owner claims fixed             | Commit SHA of the fix                                                      |
| `verified-fixed`       | Auditor retested and it passed | Retest evidence on the new commit                                          |
| `risk-accepted`        | Business accepts residual risk | Approver with authority, rationale, compensating controls, **expiry date** |
| `false-positive`       | Not a vulnerability            | Documented reasoning reviewed by a second auditor                          |

Retest the **instance and its variants** on the fix commit; a fix to one
handler while three siblings stay vulnerable is `fail`. Risk acceptances expire
and return to `open`. Track mean time to remediate per severity, SLA adherence
and reopen rate: they show whether the programme works, not just whether one
audit passed.

## Compliance Mapping

Technical findings feed control frameworks; they do not replace them. Map each
finding to the controls it evidences (for example ISO/IEC 27001:2022 Annex A
8.28 Secure coding, PCI DSS v4.0.1 Requirement 6.2.4, SOC 2 CC7.1) and leave
control design and attestation to the framework's assessor (SOC 2 service
auditor, ISO certification body, competent authority). Mapping tables are in
[Compliance Auditing](references/COMPLIANCE_AUDITING.md).

## Best Practices

- **Write the scope and coverage first.** The reader's confidence depends on them more than on any finding.
- **Pin every location to a commit SHA.** It makes findings reproducible and retests meaningful.
- **Re-perform rather than inquire.** Evidence you generated beats a screenshot someone sent.
- **Report systemic issues as systemic.** One finding with twenty locations and a root cause beats twenty findings.
- **Score CVSS honestly, then add context in writing.** Inflated base metrics destroy trust in every other score.
- **Escalate criticals immediately.** A report delivered three weeks after finding an unauthenticated SQL injection is negligence.
- **Recommend the class fix.** A paved-road library, a lint rule or a regression test prevents recurrence; a one-line patch does not.
- **Peer-review every high and critical** before it leaves the team.

## Anti-Patterns

- **Reporting by exception only** — a findings list without coverage reads as "everything else is fine".
- **Scanner output as the report** — unfiltered SAST results are noise; ASVS itself states that running a tool is insufficient.
- **"ASVS certified"** — OWASP certifies nothing; state level, version and scope.
- **Reviewing a moving branch** — findings cannot be reproduced or retested.
- **Risk acceptance without expiry or approver authority** — permanent, unowned risk.
- **Negotiating severity in the readout** — change severities only on new evidence.
- **Auditing your own code** — independence is a principle, not a courtesy.
- **Closing a finding on the developer's word** — only a retest closes it.
- **Live secrets or personal data in evidence** — the evidence store becomes the breach.

## Reference Documentation

- [Security Code Review](references/SECURITY_CODE_REVIEW.md) — review checklist per risk (OWASP Top 10:2025) with ripgrep and Semgrep patterns, language-specific dangerous sinks (TypeScript/Node, Python, Java, Go, PHP), and triage guidance
- [Compliance Auditing](references/COMPLIANCE_AUDITING.md) — how technical audit evidence maps to ISO/IEC 27001:2022, SOC 2, PCI DSS v4.0.1 and NIS2, with hand-offs to the specialist compliance skills
- [`scripts/findings_report.py`](scripts/findings_report.py) — validates a findings JSON file (embedded JSON Schema plus audit rules) and renders a Markdown report sorted by severity
- [`scripts/asvs_matrix.py`](scripts/asvs_matrix.py) — builds an ASVS 5.0 verification matrix for a level from the official CSV and summarises coverage per chapter

## Resources

- [OWASP ASVS 5.0](https://owasp.org/www-project-application-security-verification-standard/) and [ASVS source and exports](https://github.com/OWASP/ASVS/tree/v5.0.0/5.0)
- [OWASP Code Review Guide](https://owasp.org/www-project-code-review-guide/)
- [OWASP Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/)
- [FIRST CVSS v4.0 specification](https://www.first.org/cvss/v4.0/specification-document)
- [FIRST EPSS](https://www.first.org/epss/)
- [CISA Known Exploited Vulnerabilities catalogue](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) and [CISA SSVC](https://www.cisa.gov/stakeholder-specific-vulnerability-categorization-ssvc)
- [ENISA EU Vulnerability Database](https://euvd.enisa.europa.eu/)
- [OASIS SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html)
- [ISO 19011:2018 Guidelines for auditing management systems](https://www.iso.org/standard/70017.html)
- [NIST SP 800-115 Technical Guide to Information Security Testing and Assessment](https://csrc.nist.gov/pubs/sp/800/115/final)
