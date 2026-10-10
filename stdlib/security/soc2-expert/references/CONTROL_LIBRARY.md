# SOC 2 Control Library

Reference material for the `soc2-expert` skill. See [SKILL.md](../SKILL.md).

A starting library for a cloud-native SaaS company scoping **Security** (+ optional
Availability and Confidentiality). It is a template to tailor, not a set to copy: the AICPA's
2026 peer-review guidance specifically targets identical control sets and risk assessments
across clients, and every control here must be rewritten to describe what _your_ organisation
actually does, with _your_ tools, owners and frequencies.

## Contents

1. [How to Use This Library](#how-to-use-this-library)
2. [CC1 Control Environment](#cc1-control-environment)
3. [CC2 Communication and Information](#cc2-communication-and-information)
4. [CC3 Risk Assessment](#cc3-risk-assessment)
5. [CC4 Monitoring Activities](#cc4-monitoring-activities)
6. [CC5 Control Activities](#cc5-control-activities)
7. [CC6 Logical and Physical Access](#cc6-logical-and-physical-access)
8. [CC7 System Operations](#cc7-system-operations)
9. [CC8 Change Management](#cc8-change-management)
10. [CC9 Risk Mitigation](#cc9-risk-mitigation)
11. [A1 Availability](#a1-availability)
12. [C1 Confidentiality](#c1-confidentiality)
13. [AI-Specific Additions](#ai-specific-additions)
14. [Criteria Coverage Check](#criteria-coverage-check)

## How to Use This Library

- **ID** — stable identifier used in the control matrix, tickets and evidence paths
  (`evidence/<period>/<control-id>/`). Never renumber mid-period.
- **TSC** — primary criteria the control addresses (one control can serve several).
- **ISO** — ISO/IEC 27001:2022 clause or Annex A reference, for a shared library.
- **Frequency** — _continuous_ (system-enforced), _event_ (per occurrence: hire, change,
  incident), or periodic (daily … annual). Event-driven controls need a complete population.
- **Automation** — `Enforced` (system prevents non-compliance), `Collected` (evidence extracted
  automatically), `Manual` (human artefact, ticketed).

Owners below are roles; name a person per control in your matrix, plus a backup.

## CC1 Control Environment

| ID     | Control                                                                                                         | TSC          | ISO            | Owner                 | Frequency      | Evidence                                                                     | Automation                  |
| ------ | --------------------------------------------------------------------------------------------------------------- | ------------ | -------------- | --------------------- | -------------- | ---------------------------------------------------------------------------- | --------------------------- |
| CC1-01 | Employees and contractors acknowledge the code of conduct and acceptable use policy at onboarding and annually  | CC1.1, CC2.2 | A.5.1, 6.2     | People Ops            | Event + annual | HRIS acknowledgement report (population of active staff vs acknowledgements) | Collected (HRIS API)        |
| CC1-02 | Background checks are completed before system access is granted, where legally permitted                        | CC1.1, CC1.4 | A.6.1          | People Ops            | Event          | Check completion date vs first-login date per new hire                       | Collected (HRIS + IdP join) |
| CC1-03 | The board or executive committee reviews the security programme, risks and incidents at least annually          | CC1.2        | Cl. 5.1, 9.3   | CISO                  | Annual         | Minutes and deck                                                             | Manual                      |
| CC1-04 | Security roles and responsibilities are defined in an approved RACI and org chart                               | CC1.3        | Cl. 5.3, A.5.2 | CISO                  | Annual review  | Approved document with version history                                       | Manual                      |
| CC1-05 | Job descriptions for security-relevant roles define competence requirements; staff complete role-based training | CC1.4        | Cl. 7.2        | People Ops            | Annual         | Training completion report                                                   | Collected (LMS)             |
| CC1-06 | Security responsibilities are included in performance objectives for engineering and IT leads                   | CC1.5        | A.5.4          | Engineering Directors | Annual         | Review template + sample of completed reviews                                | Manual                      |
| CC1-07 | A disciplinary process for policy violations is documented and applied                                          | CC1.5        | A.6.4          | People Ops            | Event          | Policy; HR cases (confidential sample)                                       | Manual                      |

## CC2 Communication and Information

| ID     | Control                                                                                                          | TSC          | ISO    | Owner            | Frequency            | Evidence                                      | Automation          |
| ------ | ---------------------------------------------------------------------------------------------------------------- | ------------ | ------ | ---------------- | -------------------- | --------------------------------------------- | ------------------- |
| CC2-01 | Information security policies are approved, published on the intranet and reviewed annually                      | CC2.2, CC5.3 | A.5.1  | CISO             | Annual               | Policy repo history (approvals as PRs)        | Collected (git)     |
| CC2-02 | Security awareness training (incl. phishing) at onboarding and annually                                          | CC2.2, CC1.4 | A.6.3  | Security         | Event + annual       | LMS completion vs active staff population     | Collected (LMS API) |
| CC2-03 | Staff can report security events through a documented channel; reports are triaged                               | CC2.2, CC7.3 | A.6.8  | Security         | Continuous           | Channel/runbook; ticket sample                | Manual              |
| CC2-04 | Customer commitments (security, availability, confidentiality) are communicated via contract, DPA and trust page | CC2.3        | A.5.14 | Legal            | Event (per contract) | MSA/DPA templates; trust page version history | Manual              |
| CC2-05 | Customers are notified of security incidents affecting them per contractual timelines                            | CC2.3, CC7.4 | A.5.26 | Security + Legal | Event                | Incident tickets with notification records    | Manual              |
| CC2-06 | System changes affecting customers are communicated (release notes, status page)                                 | CC2.3        | A.5.14 | Product          | Event                | Status page history; release notes            | Collected           |

## CC3 Risk Assessment

| ID     | Control                                                                                                                         | TSC   | ISO            | Owner          | Frequency          | Evidence                              | Automation |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- | ----- | -------------- | -------------- | ------------------ | ------------------------------------- | ---------- |
| CC3-01 | Security objectives aligned with service commitments are documented                                                             | CC3.1 | Cl. 6.2        | CISO           | Annual             | Objectives document                   | Manual     |
| CC3-02 | A risk assessment identifies threats, vulnerabilities, likelihood, impact and treatment; results in a risk register with owners | CC3.2 | Cl. 6.1.2, 8.2 | CISO           | Annual + on change | Risk register export with review date | Manual     |
| CC3-03 | Fraud risk (incl. insider misuse, financial fraud, credential abuse) is considered in the risk assessment                       | CC3.3 | Cl. 6.1.2      | CISO + Finance | Annual             | Risk register entries tagged fraud    | Manual     |
| CC3-04 | Significant changes (new region, acquisition, new AI feature, major vendor) trigger a risk review                               | CC3.4 | Cl. 8.2, A.5.7 | CISO           | Event              | Change-triggered risk tickets         | Manual     |
| CC3-05 | Threat intelligence relevant to the stack is collected and reviewed                                                             | CC3.2 | A.5.7          | Security       | Monthly            | Review notes / tickets                | Manual     |

## CC4 Monitoring Activities

| ID     | Control                                                                                    | TSC          | ISO             | Owner    | Frequency  | Evidence                                             | Automation            |
| ------ | ------------------------------------------------------------------------------------------ | ------------ | --------------- | -------- | ---------- | ---------------------------------------------------- | --------------------- |
| CC4-01 | Continuous control monitoring tracks automated checks; failures create tickets             | CC4.1        | Cl. 9.1         | GRC      | Continuous | Monitoring config + failure tickets                  | Collected             |
| CC4-02 | An independent readiness/internal audit of controls is performed annually                  | CC4.1        | Cl. 9.2, A.5.35 | GRC      | Annual     | Internal audit report                                | Manual                |
| CC4-03 | Control deficiencies are tracked, assigned and reported to management until closure        | CC4.2        | Cl. 10.2        | GRC      | Monthly    | Deficiency log with dates; management review minutes | Collected (ticketing) |
| CC4-04 | Annual external penetration test of in-scope applications; findings tracked to remediation | CC4.1, CC7.1 | A.8.8           | Security | Annual     | Pentest report; remediation tickets                  | Manual                |

## CC5 Control Activities

| ID     | Control                                                                              | TSC          | ISO             | Owner       | Frequency     | Evidence                               | Automation      |
| ------ | ------------------------------------------------------------------------------------ | ------------ | --------------- | ----------- | ------------- | -------------------------------------- | --------------- |
| CC5-01 | A control matrix maps risks to controls and owners; reviewed annually                | CC5.1        | Cl. 6.1.3 (SoA) | GRC         | Annual        | Control matrix version history         | Collected (git) |
| CC5-02 | Segregation of duties: authors cannot approve or deploy their own production changes | CC5.1, CC8.1 | A.5.3           | Engineering | Continuous    | Ruleset configuration + CC8 population | Enforced        |
| CC5-03 | Operating procedures (runbooks) for in-scope systems are documented and maintained   | CC5.3        | A.5.37          | Platform    | Annual review | Runbook repo history                   | Collected       |

## CC6 Logical and Physical Access

| ID     | Control                                                                                                                              | TSC          | ISO          | Owner            | Frequency  | Evidence                                                         | Automation                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------ | ---------------- | ---------- | ---------------------------------------------------------------- | --------------------------- |
| CC6-01 | Workforce access to in-scope systems is via SSO with phishing-resistant MFA (passkeys/FIDO2)                                         | CC6.1        | A.5.17, 8.5  | IT               | Continuous | IdP policy export; list of apps not behind SSO (should be empty) | Enforced + Collected        |
| CC6-02 | Access is granted on approved request based on role; approvals recorded                                                              | CC6.2, CC6.3 | A.5.15, 5.18 | IT               | Event      | Access-request tickets vs IdP group-membership changes           | Collected (IdP + ticketing) |
| CC6-03 | Access is revoked within 1 business day of termination, driven by HRIS                                                               | CC6.2, CC6.3 | A.5.18, 6.5  | IT               | Event      | Termination list (HRIS) joined to IdP deactivation time          | Collected                   |
| CC6-04 | Quarterly user access review of in-scope systems; removals within 5 business days                                                    | CC6.2, CC6.3 | A.5.18       | System owners    | Quarterly  | Review records with reviewer sign-off and resulting tickets      | Collected + Manual sign-off |
| CC6-05 | Privileged access (cloud admin, production DB) is just-in-time, time-bound and logged                                                | CC6.1, CC6.3 | A.8.2        | Platform         | Continuous | JIT tool logs; standing-admin list (should be break-glass only)  | Enforced                    |
| CC6-06 | Cloud IAM: no long-lived access keys for humans; workload identity for services; root/break-glass with hardware MFA and alerting     | CC6.1        | A.8.2, 8.5   | Platform         | Continuous | IAM credential report; root-usage alerts                         | Collected (boto3)           |
| CC6-07 | Production data access by employees requires approval and is logged                                                                  | CC6.1, C1.1  | A.8.3        | Platform         | Event      | Access logs; approval tickets                                    | Collected                   |
| CC6-08 | Network boundaries: production is isolated; inbound restricted to load balancers/WAF; admin access only via identity-aware proxy/VPN | CC6.6        | A.8.20–8.22  | Platform         | Continuous | IaC + Config rules (no 0.0.0.0/0 on admin ports)                 | Enforced + Collected        |
| CC6-09 | Data encrypted in transit (TLS 1.2+) and at rest (KMS-managed keys)                                                                  | CC6.1, CC6.7 | A.8.24       | Platform         | Continuous | Config rules / scanner output                                    | Collected                   |
| CC6-10 | Endpoints: MDM-enforced disk encryption, screen lock, OS updates and EDR                                                             | CC6.8, CC6.7 | A.8.1, 8.7   | IT               | Continuous | MDM compliance report vs device inventory                        | Collected (MDM API)         |
| CC6-11 | Media and devices are wiped or destroyed on disposal                                                                                 | CC6.5        | A.7.10, 7.14 | IT               | Event      | Disposal certificates                                            | Manual                      |
| CC6-12 | Physical security of offices; data centres via subservice organisations (carve-out, CSOC)                                            | CC6.4        | A.7.1–7.4    | Facilities       | Continuous | Badge system config; cloud provider SOC 2 review (CC9-03)        | Manual                      |
| CC6-13 | Customer-facing authentication supports MFA/SSO; secrets for customer integrations are scoped and rotatable                          | CC6.1        | A.8.5        | Product Security | Continuous | Product configuration; design docs                               | Manual                      |

## CC7 System Operations

| ID     | Control                                                                                                                        | TSC          | ISO          | Owner    | Frequency                  | Evidence                                                               | Automation            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------ | -------- | -------------------------- | ---------------------------------------------------------------------- | --------------------- |
| CC7-01 | Infrastructure configuration baselines are defined as code; drift is detected                                                  | CC7.1        | A.8.9        | Platform | Continuous                 | IaC repo; drift alerts                                                 | Enforced + Collected  |
| CC7-02 | Vulnerability scanning of hosts, containers and dependencies; remediation SLAs (e.g. critical 7d / high 30d) tracked           | CC7.1        | A.8.8        | Security | Continuous / weekly report | Scanner exports; SLA breach report                                     | Collected             |
| CC7-03 | Audit logging enabled for cloud control plane, IdP and production apps; logs centralised and retained ≥ 1 year, tamper-evident | CC7.2        | A.8.15       | Platform | Continuous                 | CloudTrail status (multi-region, validation on); SIEM retention config | Collected (boto3)     |
| CC7-04 | Security monitoring alerts on defined use cases; alerts triaged by on-call                                                     | CC7.2, CC7.3 | A.8.16       | Security | Continuous                 | Detection catalogue; alert tickets sample                              | Collected             |
| CC7-05 | Incident response plan defines roles, severity, communications and regulatory notification; tested annually (tabletop)         | CC7.3, CC7.4 | A.5.24–5.26  | Security | Annual + event             | Plan; tabletop report                                                  | Manual                |
| CC7-06 | Incidents are logged, classified, resolved and reviewed (post-incident review with actions)                                    | CC7.4, CC7.5 | A.5.26, 5.27 | Security | Event                      | Incident register; PIR documents                                       | Collected (ticketing) |
| CC7-07 | Cloud threat detection (e.g. GuardDuty) enabled in all accounts/regions in scope                                               | CC7.2        | A.8.16       | Platform | Continuous                 | Detector status per account/region                                     | Collected (boto3)     |

## CC8 Change Management

| ID     | Control                                                                                                              | TSC          | ISO          | Owner            | Frequency        | Evidence                                             | Automation                        |
| ------ | -------------------------------------------------------------------------------------------------------------------- | ------------ | ------------ | ---------------- | ---------------- | ---------------------------------------------------- | --------------------------------- |
| CC8-01 | Production code changes merge only via PR with ≥ 1 independent approval and passing required checks; no bypass       | CC8.1        | A.8.32, 8.25 | Engineering      | Event (enforced) | Ruleset config + merged-PR population with approvals | Enforced + Collected (GitHub API) |
| CC8-02 | Infrastructure changes are applied only through the IaC pipeline; console changes alert                              | CC8.1        | A.8.32, 8.9  | Platform         | Event            | Pipeline runs; CloudTrail console-change alerts      | Enforced + Collected              |
| CC8-03 | Emergency changes follow a documented procedure with retrospective review within 2 business days                     | CC8.1        | A.8.32       | Engineering      | Event            | Emergency change tickets with review                 | Manual                            |
| CC8-04 | Development, staging and production are separated; production data is not used in lower environments without masking | CC8.1, C1.1  | A.8.31, 8.33 | Platform         | Continuous       | Account structure; data-masking job config           | Enforced                          |
| CC8-05 | Security testing in CI (SAST, dependency scanning, secret scanning) runs on every PR                                 | CC8.1, CC7.1 | A.8.28, 8.29 | Product Security | Event            | Required check configuration                         | Enforced                          |
| CC8-06 | Third-party dependencies and CI actions are pinned and updated through reviewed PRs                                  | CC8.1        | A.8.30       | Engineering      | Continuous       | Lockfiles; Renovate/Dependabot PR population         | Collected                         |

## CC9 Risk Mitigation

| ID     | Control                                                                                                                    | TSC         | ISO          | Owner                  | Frequency | Evidence                            | Automation |
| ------ | -------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------ | ---------------------- | --------- | ----------------------------------- | ---------- |
| CC9-01 | Business continuity and disaster recovery plan with RTO/RPO; tested annually                                               | CC9.1, A1.3 | A.5.29, 5.30 | Platform               | Annual    | Plan; DR test report                | Manual     |
| CC9-02 | Vendor inventory with risk tiering; due diligence before onboarding critical vendors                                       | CC9.2       | A.5.19, 5.20 | Procurement + Security | Event     | Vendor register; assessment records | Manual     |
| CC9-03 | SOC 2 reports (and bridge letters) of subservice organisations are reviewed annually, including their CUECs and exceptions | CC9.2       | A.5.22, 5.23 | GRC                    | Annual    | Review memo per vendor              | Manual     |
| CC9-04 | Cyber insurance coverage reviewed annually                                                                                 | CC9.1       | —            | Finance                | Annual    | Policy summary                      | Manual     |

## A1 Availability

| ID    | Control                                                                                      | TSC        | ISO    | Owner    | Frequency              | Evidence                             | Automation         |
| ----- | -------------------------------------------------------------------------------------------- | ---------- | ------ | -------- | ---------------------- | ------------------------------------ | ------------------ |
| A1-01 | Capacity and performance are monitored with alerting thresholds; capacity reviewed quarterly | A1.1       | A.8.6  | SRE      | Continuous / quarterly | Dashboards; review notes             | Collected          |
| A1-02 | Automated backups of production data stores; encrypted, cross-region, immutable retention    | A1.2       | A.8.13 | Platform | Daily                  | Backup job status; vault lock config | Collected (boto3)  |
| A1-03 | Backup restores are tested at least quarterly and results recorded                           | A1.2, A1.3 | A.8.13 | Platform | Quarterly              | Restore test records with timings    | Manual + Collected |
| A1-04 | Multi-AZ redundancy for in-scope services                                                    | A1.2       | A.8.14 | Platform | Continuous             | IaC; architecture diagram            | Enforced           |

## C1 Confidentiality

| ID    | Control                                                                                      | TSC  | ISO          | Owner    | Frequency           | Evidence                                  | Automation |
| ----- | -------------------------------------------------------------------------------------------- | ---- | ------------ | -------- | ------------------- | ----------------------------------------- | ---------- |
| C1-01 | Data classification policy; customer data classified Confidential; data stores tagged        | C1.1 | A.5.12, 5.13 | Security | Annual + continuous | Policy; tag compliance report             | Collected  |
| C1-02 | Customer data is deleted within the contractual period after termination; deletion is logged | C1.2 | A.8.10       | Platform | Event               | Deletion job logs per terminated customer | Collected  |
| C1-03 | NDAs/confidentiality clauses for staff and vendors with access to confidential data          | C1.1 | A.6.6        | Legal    | Event               | Signed agreements sample                  | Manual     |

## AI-Specific Additions

Add these when AI features are in the system boundary (no AICPA AI criteria exist as of 2026-10;
these map to existing criteria).

| ID    | Control                                                                                                                        | TSC               | ISO                         | Owner            | Frequency  | Evidence                                | Automation           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------- | --------------------------- | ---------------- | ---------- | --------------------------------------- | -------------------- |
| AI-01 | AI risk assessment (prompt injection, data leakage, harmful output, model provider failure) per AI feature                     | CC3.2, CC3.4      | Cl. 6.1.2 (+ ISO 42001 6.1) | Product Security | Event      | Assessment per feature                  | Manual               |
| AI-02 | Model version, system prompt and tool definitions are version-controlled; changes pass an evaluation suite as a required check | CC8.1, PI1.3      | A.8.32                      | ML Engineering   | Event      | Eval results attached to PRs            | Enforced + Collected |
| AI-03 | Customer data is not used for model training without contractual basis; enforced by configuration with providers               | C1.1, CC9.2       | A.5.34                      | Legal + ML       | Continuous | Provider settings; contract terms       | Manual               |
| AI-04 | Prompts/outputs containing customer data are retained per policy and tenant-isolated (incl. vector stores)                     | C1.1, C1.2, CC6.1 | A.8.10, 8.3                 | Platform         | Continuous | Retention config; isolation tests       | Collected            |
| AI-05 | AI agents with production tool access use dedicated least-privilege identities and human approval for destructive actions      | CC6.1, CC6.3      | A.8.2                       | Platform         | Continuous | Agent identity inventory; approval logs | Enforced + Collected |

## Criteria Coverage Check

Before the readiness review, confirm each of the 33 common criteria (CC1.1–CC9.2) and each
criterion of any added category maps to at least one control that is _key_ (tested by the
auditor). A quick sanity grid for this library:

| Criterion | Controls                                                                     |
| --------- | ---------------------------------------------------------------------------- |
| CC1.1–1.5 | CC1-01…07                                                                    |
| CC2.1     | CC4-01, CC5-01 (information used to operate controls — document IPE sources) |
| CC2.2–2.3 | CC2-01…06                                                                    |
| CC3.1–3.4 | CC3-01…05, AI-01                                                             |
| CC4.1–4.2 | CC4-01…04                                                                    |
| CC5.1–5.3 | CC5-01…03, CC2-01                                                            |
| CC6.1–6.8 | CC6-01…13, CC8-04                                                            |
| CC7.1–7.5 | CC7-01…07, CC4-04                                                            |
| CC8.1     | CC8-01…06, AI-02                                                             |
| CC9.1–9.2 | CC9-01…04                                                                    |
| A1.1–A1.3 | A1-01…04, CC9-01                                                             |
| C1.1–C1.2 | C1-01…03, AI-03, AI-04                                                       |

CC2.1 (relevant, quality information) is the criterion most often left implicit: document which
system reports feed your controls and how you know they are complete and accurate.
