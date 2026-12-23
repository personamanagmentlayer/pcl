---
name: soc2-expert
version: 2.0.0
description: >-
  Plans, scopes, designs and evidences a SOC 2 programme: AICPA Trust Services Criteria (2017,
  revised points of focus 2022), Type I versus Type II, system description, CUECs and
  subservice carve-outs, control design for CC1 to CC9, real evidence automation with boto3
  and the GitHub API, sampling, exceptions and mapping to ISO 27001:2022. Use when the user
  mentions SOC 2, SOC 1, SOC 3, SSAE 18, AT-C 205, AICPA, Trust Services Criteria, TSC,
  common criteria, CC6, CC7, CC8, Type 1, Type 2, observation window, readiness assessment,
  system description, DC 200, CUEC, CSOC, carve-out, bridge letter, gap letter, audit
  evidence, control owner, control matrix, exceptions, qualified opinion, Vanta or Drata
  style automation, or customer security questionnaires asking for a SOC 2 report, or when
  the task involves preparing for, scoping, running or remediating a SOC 2 examination.
category: security
license: Apache-2.0
tags:
  [
    soc2,
    aicpa,
    trust-services-criteria,
    attestation,
    controls,
    audit-evidence,
    compliance-automation,
    iso27001,
    grc,
    vendor-risk,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, pip:*, aws:*, gh:*, jq:*, git:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# SOC 2 Expert

A SOC 2 report is not a certificate and not a checklist: it is a CPA's opinion on **controls
you chose and described yourself**, measured against the AICPA Trust Services Criteria. Most
failed or painful audits come from describing controls the organisation does not actually
operate the same way every time — and from evidence that has to be reconstructed by hand at
year end. Design each control so its evidence is a by-product of the system, describe only
what you do, and scope only what customers rely on.

| Standards baseline (2026-10) | Version used here                                                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Criteria                     | AICPA **TSP section 100, 2017 Trust Services Criteria (with revised points of focus — 2022)**                                                            |
| Description criteria         | **DC section 200** (2018 description criteria, revised implementation guidance 2022)                                                                     |
| Engagement standards         | SSAE 18 / **AT-C 105 and AT-C 205** (examination); AICPA Guide _SOC 2® Reporting on an Examination of Controls at a Service Organization_ (2022 edition) |
| AI-specific criteria         | **None issued by the AICPA as of 2026-10** — AI is covered through the existing criteria                                                                 |
| Audit-quality context        | AICPA peer-review focus on templated "fast" SOC 2 engagements (reviewer alert May 2026, monitoring from 1 June 2026)                                     |
| ISMS mapping target          | ISO/IEC 27001:2022 (2013 transition ended 31 Oct 2025); ISO/IEC 42001:2023 for AI management                                                             |

## Core Concepts

### What the Report Contains

| Section                                   | Author                      | Content                                                                                                                                                                                                       |
| ----------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Independent service auditor's report   | CPA firm                    | Opinion: unmodified, or qualified/adverse/disclaimer                                                                                                                                                          |
| II. Management's assertion                | You                         | That the description is fairly presented and controls were suitably designed (and operated effectively — Type II)                                                                                             |
| III. System description                   | You                         | Per DC 200: services, principal service commitments and system requirements, components (infrastructure, software, people, procedures, data), boundaries, incidents, CUECs, subservice organisations, changes |
| IV. Criteria, controls, tests and results | Auditor (controls from you) | Each criterion → your controls → auditor's test → result / exceptions                                                                                                                                         |
| V. Other information (optional)           | You                         | Not covered by the opinion: management responses to exceptions, roadmap                                                                                                                                       |

### Type I vs Type II

|                   | Type I                                                                 | Type II                                                                                                       |
| ----------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Question answered | Are controls **suitably designed and implemented** at a point in time? | Did controls **operate effectively** throughout a period?                                                     |
| Evidence          | Walkthroughs, one instance of each control                             | Samples across the whole observation window                                                                   |
| Typical use       | First report, to unblock sales while the window runs                   | What most enterprise customers' vendor-risk teams require                                                     |
| Period            | A date                                                                 | A window — no AICPA-mandated minimum; 3–6 months for a first Type II, 12 months thereafter is common practice |

A control that did not operate during the window (e.g. a quarterly access review that never
happened in Q2) cannot be fixed retroactively. Start the Type II window only when every control
has run at least once.

### The Five Categories

| Category                 | Criteria                     | Include when                                                                                                                                      |
| ------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Security** (mandatory) | CC1–CC9 (33 common criteria) | Always                                                                                                                                            |
| **Availability**         | A1.1–A1.3                    | You sell uptime (SLA) or customers depend on you operationally                                                                                    |
| **Confidentiality**      | C1.1–C1.2                    | You hold customer confidential data (IP, financials, designs) under NDA/contract                                                                  |
| **Processing Integrity** | PI1.1–PI1.5                  | Customers rely on the correctness of your processing (payments, payroll, calculations, AI outputs used in decisions)                              |
| **Privacy**              | P1.1–P8.1 (18 criteria)      | You collect personal information **directly from data subjects** as a controller; processors usually rely on Confidentiality + a GDPR DPA instead |

Each added category adds criteria, controls and testing. Add one because customers ask for it,
not because it looks thorough.

## The Common Criteria with Concrete Controls

The first five series are COSO 2013 principles; CC6–CC9 are the IT-specific criteria.

| Series                                          | What the auditor looks for                                                                    | Example controls that test cleanly                                                                                                                                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CC1** Control environment (CC1.1–1.5)         | Integrity, oversight, structure, competence, accountability                                   | Code of conduct acknowledged at hire and annually; background checks before access; org chart and security roles approved; board/exec security review at least annually; performance reviews include security duties                                                   |
| **CC2** Communication & information (CC2.1–2.3) | Information to operate controls; internal and external communication                          | Security policies published and acknowledged; system description/commitments in customer contracts; status page and security contact; incident reporting channel for staff                                                                                             |
| **CC3** Risk assessment (CC3.1–3.4)             | Objectives, risks incl. fraud, change-driven risk                                             | Annual risk assessment with register, owners and treatment; fraud risk considered; risk re-assessed on significant change (new region, new AI feature, acquisition)                                                                                                    |
| **CC4** Monitoring (CC4.1–4.2)                  | Ongoing/separate evaluations; deficiency communication                                        | Continuous control monitoring dashboard; annual internal audit or readiness review; deficiencies tracked to closure with management review                                                                                                                             |
| **CC5** Control activities (CC5.1–5.3)          | Controls selected, technology general controls, policies deployed                             | Control matrix mapped to risks; policies reviewed annually by owners; segregation of duties defined for production changes                                                                                                                                             |
| **CC6** Logical & physical access (CC6.1–6.8)   | Access provisioning, authentication, removal, reviews, boundaries, encryption, malware        | SSO + phishing-resistant MFA for workforce; access request with manager approval; deprovisioning within 1 business day of termination (HRIS-driven); quarterly privileged access review; encryption at rest/in transit; EDR on endpoints; MDM-enforced disk encryption |
| **CC7** System operations (CC7.1–7.5)           | Vulnerability and configuration monitoring, anomaly detection, incident response and recovery | Vulnerability scanning with remediation SLAs by severity; centralised logging and alerting; IR plan tested annually; incidents tracked with post-incident review                                                                                                       |
| **CC8** Change management (CC8.1)               | Changes authorised, tested, approved, implemented                                             | Branch protection: PR with ≥ 1 independent approval, required CI checks, no direct pushes to `main`; infrastructure changes via IaC pipelines; emergency change procedure with retrospective approval                                                                  |
| **CC9** Risk mitigation (CC9.1–9.2)             | Business disruption, vendors                                                                  | BCP/DR plan with annual test; backups with restore test; vendor inventory with risk tiering and annual review of critical vendors' SOC 2 reports                                                                                                                       |

A full library with owners, frequencies, evidence and automation — and the ISO 27001:2022
mapping per control — is in [CONTROL_LIBRARY.md](references/CONTROL_LIBRARY.md).

### Writing a Control That Tests Cleanly

A testable control states **who** does **what**, **when**, **how**, and what **evidence** it leaves.

| Weak (generates exceptions or "not testable") | Strong                                                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Access is reviewed regularly."               | "Each quarter, system owners review all user and privileged accounts for in-scope systems in the access-review tool; removals are completed within 5 business days and the review is signed off by the Head of Security." |
| "Changes are tested before deployment."       | "Changes to production repositories are merged only via pull request with one approval from someone other than the author and passing required CI checks, enforced by GitHub rulesets; administrators cannot bypass."     |
| "We use encryption."                          | "Customer data stores (RDS, S3) are encrypted at rest with KMS keys; AWS Config rules detect unencrypted resources and alert the platform on-call."                                                                       |

Avoid frequency words you cannot meet ("immediately", "real-time"), "all" when you mean
"in-scope", and naming a tool you might replace mid-window without updating the description.

## Scoping: Where Most of the Cost Is Decided

1. **Define the system**, not the company: the services customers buy, and the infrastructure,
   software, people, procedures and data that deliver them. Corporate IT is in scope only where
   it supports that system (laptops of engineers with production access are; the marketing
   website usually is not).
2. **State principal service commitments and system requirements** (from contracts, SLAs,
   security pages): the controls must achieve these.
3. **Subservice organisations** (AWS, GCP, Azure, Snowflake, a model provider): choose
   - **Carve-out** (almost always): their controls are excluded; your description names them and
     lists the **complementary subservice organisation controls (CSOCs)** you assume they
     operate; you monitor them (CC9.2) by reviewing their SOC 2 reports and bridge letters.
   - **Inclusive**: their controls are in your report and tested — rare, needs their consent.
4. **Complementary user entity controls (CUECs)**: what your customers must do for the criteria to
   be met (manage their own users in your app, protect their API keys, configure SSO). Keep them
   few and real; every CUEC becomes a customer's homework.
5. **Bridge (gap) letter**: when a customer's fiscal year-end falls after your report period ends,
   management issues a letter stating no material changes since the period end. It is a
   management representation, not auditor assurance, and typically covers up to three months.

## From Readiness to Report

```text
Month 0   Scope & system description draft · choose categories · select CPA firm
          (check peer-review history and that the engagement is tailored, not templated)
Month 1-2 Readiness assessment: gap analysis vs TSC → control matrix → remediation backlog
Month 2-3 Implement controls; automate evidence; run every periodic control once
Month 3   Type I (optional) — design and implementation at a date
Month 3-9 Type II observation window (controls operate; evidence accrues automatically)
Month 9-10 Fieldwork: populations provided, auditor selects samples, walkthroughs, inquiries
Month 10-11 Draft report → management responses to exceptions → final report
Then      Continuous: next window starts the day after the last one ends (no gaps)
```

Choose the auditor on audit quality and judgement, not speed. The AICPA's 2026 peer-review
guidance flags engagements with identical risk assessments, sample sizes and test procedures
across clients and heavy reliance on compliance platforms without auditor judgement as possibly
nonconforming — a report your customers' vendor-risk teams may discount.

## Evidence Automation Done Right

Auditors do not want a "pass/fail" from your tool; they want **complete populations** from which
_they_ select samples, plus evidence that the population is complete and accurate
(information produced by the entity, IPE). Automation should therefore (1) extract full
populations from systems of record, (2) flag likely exceptions for you to fix early, (3) store
results immutably with timestamps and hashes.

```python
#!/usr/bin/env python3
"""CC8.1 population: merged PRs to the default branch in a period, with approval evidence.
Uses the GitHub GraphQL API through the authenticated `gh` CLI and pages through all merged
PRs (the search API caps at 1,000 results, which would make the population incomplete)."""
import json, subprocess, sys
from datetime import datetime

QUERY = """
query($owner:String!, $name:String!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    defaultBranchRef { name }
    pullRequests(states:MERGED, first:50, after:$cursor,
                 orderBy:{field:UPDATED_AT, direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url baseRefName mergedAt updatedAt
        author { login } mergedBy { login }
        commits(last:1) { nodes { commit { oid committedDate } } }
        reviews(states:APPROVED, first:20) { nodes { author { login } submittedAt } }
      }
    }
  }
}"""

def ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))

def gh_graphql(owner: str, name: str, cursor: str | None) -> dict:
    cmd = ["gh", "api", "graphql", "-f", f"query={QUERY}", "-f", f"owner={owner}", "-f", f"name={name}"]
    if cursor:
        cmd += ["-f", f"cursor={cursor}"]
    return json.loads(subprocess.run(cmd, check=True, capture_output=True, text=True).stdout)

def population(owner: str, name: str, start: datetime, end: datetime, fetch=gh_graphql) -> list[dict]:
    rows, cursor = [], None
    while True:
        repo = fetch(owner, name, cursor)["data"]["repository"]
        nodes = repo["pullRequests"]["nodes"]
        for pr in nodes:
            if pr["baseRefName"] != repo["defaultBranchRef"]["name"]:
                continue
            if not start <= ts(pr["mergedAt"]) < end:
                continue
            author = (pr["author"] or {}).get("login", "ghost")
            last_commit = ts(pr["commits"]["nodes"][0]["commit"]["committedDate"])
            approvals = [r for r in pr["reviews"]["nodes"]
                         if r["author"] and r["author"]["login"] != author]
            fresh = [r for r in approvals if ts(r["submittedAt"]) >= last_commit]
            rows.append({
                "pr": pr["number"], "url": pr["url"], "title": pr["title"],
                "author": author, "merged_at": pr["mergedAt"],
                "merged_by": (pr["mergedBy"] or {}).get("login"),
                "independent_approvers": sorted({r["author"]["login"] for r in approvals}),
                "flag": None if fresh else ("no independent approval" if not approvals
                                            else "approval predates last commit"),
            })
        # updatedAt >= mergedAt and results are sorted by updatedAt desc: once a page ends
        # before the window start, no later page can contain a PR merged inside the window.
        if not repo["pullRequests"]["pageInfo"]["hasNextPage"] or (nodes and ts(nodes[-1]["updatedAt"]) < start):
            return rows
        cursor = repo["pullRequests"]["pageInfo"]["endCursor"]

if __name__ == "__main__":
    owner, name, start, end = sys.argv[1:5]   # acme api 2026-01-01T00:00:00Z 2026-07-01T00:00:00Z
    rows = population(owner, name, ts(start), ts(end))
    json.dump({"control": "CC8.1-01", "repo": f"{owner}/{name}", "period": [start, end],
               "extracted_at": datetime.now().astimezone().isoformat(),
               "count": len(rows), "flagged": sum(1 for r in rows if r["flag"]), "rows": rows},
              sys.stdout, indent=2)
```

Flagged rows are not automatically exceptions — an emergency change with retrospective approval
may be within your described procedure — but each needs an explanation before the auditor finds
it. AWS evidence (IAM credential report, CloudTrail, encryption, Config), immutable storage with
S3 Object Lock and a hash manifest, and scheduling via GitHub Actions OIDC are in
[EVIDENCE_AUTOMATION.md](references/EVIDENCE_AUTOMATION.md).

## Sampling Expectations

Sample sizes are the auditor's judgement and vary by firm and risk; the ranges below are typical
for a 12-month Type II and help you size evidence retention.

| Control frequency                                             | Population (12 months) | Typical sample                                                    |
| ------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------- |
| Annual                                                        | 1                      | 1                                                                 |
| Quarterly                                                     | 4                      | 2                                                                 |
| Monthly                                                       | 12                     | 2–5                                                               |
| Weekly                                                        | 52                     | 5–15                                                              |
| Daily                                                         | ~250–365               | 20–40                                                             |
| Many times per day / per event (PRs, onboarding, offboarding) | Hundreds+              | 25–60                                                             |
| Automated (configured control)                                | —                      | Test of one + testing of change management over the configuration |

For event-driven controls the auditor samples from **your** population: a missing or incomplete
population (e.g. terminations list not reconciled to HRIS) is itself a finding.

## Exceptions: Handle Them Before the Auditor Does

- An **exception (deviation)** is a sampled instance where the control did not operate as
  described. One exception in a sample of 25 is usually reported as "exception noted" without
  modifying the opinion; systemic failure, or a criterion with no operating control, leads to a
  **qualified** opinion for that criterion.
- When you find one during the window: record it, assess impact (did unauthorised access/change
  actually occur?), remediate, and check whether **compensating controls** covered the risk
  (e.g. an offboarding delay compensated by SSO deactivation that cut all app access).
- Write the **management response** (Section V) factually: cause, impact assessment, remediation,
  date. No minimising language.
- Never alter or back-date evidence. Auditors test timestamps, and integrity failures end
  engagements.

## SOC 2 and ISO/IEC 27001:2022

Both can share one control set. ISO 27001 certifies a **management system** (clauses 4–10 +
risk-based selection of Annex A's 93 controls); SOC 2 attests to **controls meeting criteria**
over a period. Run one control library with both mappings and test once.

| TSC                           | ISO/IEC 27001:2022 (clauses / Annex A)                                            |
| ----------------------------- | --------------------------------------------------------------------------------- |
| CC1 Control environment       | Cl. 5 Leadership, 7.2 Competence · A.5.1, 5.2, 5.4, 6.1–6.4                       |
| CC2 Communication             | Cl. 7.4 · A.5.1, 5.14, 6.3, 6.8                                                   |
| CC3 Risk assessment           | Cl. 6.1.2, 8.2 · A.5.7                                                            |
| CC4 Monitoring                | Cl. 9.1, 9.2, 9.3 · A.5.35, 5.36                                                  |
| CC5 Control activities        | Cl. 6.1.3 (SoA) · A.5.3, 5.37                                                     |
| CC6 Logical & physical access | A.5.15–5.18, 7.1–7.4, 7.10, 7.14, 8.1–8.3, 8.5, 8.7, 8.20–8.22, 8.24              |
| CC7 System operations         | A.5.24–5.28, 8.8, 8.9, 8.15, 8.16                                                 |
| CC8 Change management         | A.8.25–8.29, 8.31, 8.32                                                           |
| CC9 Risk mitigation           | A.5.19–5.23, 5.29, 5.30, 8.13                                                     |
| A1 Availability               | A.5.30, 8.6, 8.13, 8.14                                                           |
| C1 Confidentiality            | A.5.12, 5.13, 5.34, 8.10, 8.11                                                    |
| PI1 Processing integrity      | Weak ISO coverage — dedicated controls needed (input validation, reconciliations) |
| P Privacy                     | A.5.34 + ISO/IEC 27701                                                            |

The AICPA's official TSC-to-ISO 27001 mapping spreadsheet dates from 2018 and therefore
predates the 2022 Annex A renumbering: treat the table above as indicative and agree the final
mapping with your auditor and certification body.

## AI Systems in a SOC 2

The AICPA has issued no AI-specific criteria or points of focus (as of 2026-10), so auditors
assess AI through the existing criteria. Make it explicit rather than leaving it to improvisation:

| Concern                                                                | Where it lands               | Example control                                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| AI-specific risks (prompt injection, data leakage, hallucination harm) | CC3.2, CC3.4                 | Risk assessment updated for each AI feature; threat model per agent/tool integration                                  |
| Model, prompt and system-prompt changes                                | CC8.1                        | Prompts and model versions under version control; evaluation suite as a required check before release                 |
| Customer data used in training or retrieval                            | C1.1, P-series, CC6.1        | Tenant isolation in vector stores; contractual and technical opt-out of training; retention limits on prompts/outputs |
| Third-party model providers                                            | CC9.2, carve-out with CSOCs  | Provider SOC 2 reviewed; zero-data-retention terms; description names the provider as a subservice organisation       |
| Output correctness relied on by customers                              | PI1.3–PI1.4 (if PI in scope) | Evaluation thresholds, human review for high-impact outputs, monitoring of drift                                      |
| Agent actions in production                                            | CC6.1–6.3, CC7.2             | Agent identities with least privilege, approval gates for destructive tools, action logs                              |

For AI governance assurance beyond SOC 2, ISO/IEC 42001 certification is the management-system
complement; AI-agent security controls: [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/)
and NIST AI 600-1; EU AI Act obligations (as amended by Regulation (EU) 2026/1744) sit outside
the TSC and need their own mapping.

## Best Practices

- **Describe what you do, not what the template says.** Every sentence in Section III is a
  testable claim; aspirational text creates exceptions.
- **Make evidence a by-product.** Enforce controls in systems (rulesets, SSO, IaC, MDM) so the
  system of record _is_ the evidence, and the population is complete by construction.
- **Run periodic controls on a calendar with owners and reminders**, and record completion in a
  ticket with the artefact attached — quarterly reviews are the most common source of gaps.
- **Keep windows contiguous.** A gap between report periods is a question in every customer
  review.
- **Monitor subservice organisations properly**: read their SOC 2 reports, check their CUECs
  apply to you, map their exceptions to your risk, collect bridge letters.
- **Minimise CUECs and carve-outs to what is true**, and tell customers about CUECs in onboarding.
- **One control library, many frameworks** (SOC 2, ISO 27001, GDPR Art. 32, NIS2): test once,
  map many.

## Anti-Patterns

- **"SOC 2 certified"** — SOC 2 is an attestation report, not a certification; the wording
  misleads customers and irritates their reviewers.
- **Over-scoping on day one** (all five categories, all corporate systems) — multiplies controls
  and exceptions for no customer benefit.
- **Evidence screenshots assembled at year end** — incomplete populations, no timestamps,
  unverifiable; automate extraction from systems of record.
- **Tool output as the control** — "the platform shows green" is not evidence of operation; the
  auditor tests the underlying population.
- **Templated policies nobody follows** — the auditor tests the policy as written.
- **Choosing the fastest, cheapest auditor** — templated reports are now under AICPA peer-review
  scrutiny and are discounted by sophisticated customers.
- **Fixing exceptions by editing evidence** — fatal to the engagement and possibly fraud.
- **Effectiveness "scores"** computed by counting evidence files — operating effectiveness is
  the auditor's judgement on samples, not a ratio.

## Reference Documentation

- [Control Library](references/CONTROL_LIBRARY.md) — ~65 controls (incl. AI additions) with ID, statement, TSC
  criteria, ISO 27001:2022 mapping, owner, frequency, evidence and automation approach
- [Evidence Automation](references/EVIDENCE_AUTOMATION.md) — architecture, working boto3 and
  GitHub API collectors, immutable evidence store with hash manifest, scheduling via GitHub
  Actions OIDC, population completeness checks

## Resources

- [2017 Trust Services Criteria (with revised points of focus — 2022)](https://www.aicpa-cima.com/resources/download/2017-trust-services-criteria-with-revised-points-of-focus-2022)
- [Description Criteria DC 200 (with revised implementation guidance — 2022)](https://www.aicpa-cima.com/resources/article/get-description-criteria-for-your-organizations-soc-2-r-report)
- [AICPA mappings for the SOC suite (TSC to ISO 27001, NIST CSF, NIST 800-53, CSA CCM, GDPR)](https://www.aicpa-cima.com/resources/article/get-mappings-relevant-to-the-soc-suite-of-services)
- [AICPA guidance to peer reviewers on SOC 2 risks (Journal of Accountancy, May 2026)](https://www.journalofaccountancy.com/issues/2026/may/aicpa-guides-peer-reviewers-to-address-soc-2-risks.html)
- [ISO/IEC 27001:2022](https://www.iso.org/standard/27001) · [ISO/IEC 42001:2023](https://www.iso.org/standard/81230.html)
- [GitHub GraphQL API](https://docs.github.com/en/graphql) · [Boto3 documentation](https://boto3.amazonaws.com/v1/documentation/api/latest/index.html)
