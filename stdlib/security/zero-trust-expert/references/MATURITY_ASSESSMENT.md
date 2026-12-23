# Zero Trust Maturity Assessment

Reference material for the `zero-trust-expert` skill. See [SKILL.md](../SKILL.md).

A questionnaire for scoring an organisation (or one protect surface) against the **CISA Zero
Trust Maturity Model 2.0** (April 2023): five pillars, three cross-cutting capabilities, four
stages. Stage criteria below are condensed paraphrases written for interviewing and evidence
collection; when a score is disputed, the CISA text is authoritative.

## Contents

1. [Method](#1-method)
2. [Scoring rules](#2-scoring-rules)
3. [Identity](#3-identity)
4. [Devices](#4-devices)
5. [Networks](#5-networks)
6. [Applications and Workloads](#6-applications-and-workloads)
7. [Data](#7-data)
8. [Cross-cutting capabilities](#8-cross-cutting-capabilities)
9. [Score sheet template](#9-score-sheet-template)
10. [From scores to roadmap](#10-from-scores-to-roadmap)
11. [Mapping to DoD pillars](#11-mapping-to-dod-pillars)

---

## 1. Method

1. **Scope.** Assess per protect surface (e.g. "payments platform", "workforce SaaS") before
   assessing the enterprise. An enterprise average hides the crown jewel that is still
   Traditional.
2. **Interview, then verify.** Ask each question of the owner, then request the evidence
   listed. No evidence, no credit. Screenshots of a configuration are weaker than an export,
   a query result or a test you watch run.
3. **Score functions.** Each pillar has 4–5 functions; score each one.
4. **Set targets.** Agree a target stage per function from risk and cost, with the business
   owner, before presenting gaps — otherwise every gap looks equally urgent.
5. **Re-assess** every 6–12 months with the same questions, so trends are comparable.

## 2. Scoring rules

| Stage       | Score | General test                                                                                         |
| ----------- | ----- | ---------------------------------------------------------------------------------------------------- |
| Traditional | 0     | Manual, static, perimeter-based; siloed; little or no visibility                                     |
| Initial     | 1     | Some automation and attributes in decisions; first integrations; partial coverage                    |
| Advanced    | 2     | Centralised, automated lifecycle; cross-pillar signals used in decisions; most of the estate covered |
| Optimal     | 3     | Fully automated, just-in-time and dynamic; continuous evaluation; whole estate covered               |

- A function reaches a stage only when **every** criterion for that stage is met **and**
  all lower-stage criteria are met. Partial attainment scores the lower stage; note it as
  "Initial+" in comments if useful, never as a fraction.
- **Coverage counts.** A control applied to 40% of the estate is not Advanced, however good it
  is. State coverage as a percentage next to each score.
- **Pillar score** = the **minimum** of its function scores (weakest link). Also report the
  median, so improvement in strong functions is visible.
- **Cross-cutting capabilities** are scored inside each pillar (e.g. Identity — Visibility &
  Analytics) and also once at enterprise level.
- Exceptions (legacy systems excluded from a control) must be listed with owner and expiry;
  undocumented exceptions reduce coverage.

## 3. Identity

### 3.1 Authentication

| Stage    | Criteria                                                                                                                       | Ask                                                                    | Evidence                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Initial  | MFA required for users, possibly with weaker factors (SMS, OTP)                                                                | Which apps and users are exempt from MFA?                              | IdP policy export; MFA registration report                              |
| Advanced | Phishing-resistant MFA (FIDO2/passkeys, PKI) for all users and privileged access; legacy authentication blocked                | What share of sign-ins used phishing-resistant methods last month?     | Sign-in logs by method; legacy-protocol block policy                    |
| Optimal  | Continuous validation of identity across the session, not only at sign-in (re-evaluation on risk, device or credential change) | What happens to an active session when a device becomes non-compliant? | CAEP/SSF stream config; test showing session termination within seconds |

### 3.2 Identity stores

| Stage    | Criteria                                                                                           | Ask                                                          | Evidence                                          |
| -------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------- |
| Initial  | Some consolidation; on-premises and cloud stores synchronised                                      | How many identity stores exist and which are authoritative?  | Directory inventory                               |
| Advanced | Consolidated, securely integrated stores; lifecycle (joiner/mover/leaver) automated from HR source | How long from HR termination to account disabled everywhere? | JML automation logs; sample of 10 leavers         |
| Optimal  | Identities managed across all partners and environments with automated, policy-driven lifecycle    | How are partner and workload identities governed?            | Federation inventory; workload identity inventory |

### 3.3 Risk assessments

| Stage    | Criteria                                                                 | Ask                                                                    | Evidence                                              |
| -------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------- |
| Initial  | Manual or static rules flag risky identities                             | How is a compromised account detected?                                 | Detection rules; incident examples                    |
| Advanced | Automated risk scoring from multiple signals feeds access decisions      | Does a high-risk score change access automatically?                    | Conditional-access policy using risk; logs of step-up |
| Optimal  | Real-time, continuous risk analysis across pillars drives dynamic policy | Which non-identity signals (device, network, data) feed identity risk? | PDP input schema; decision logs                       |

### 3.4 Access management

| Stage    | Criteria                                                                        | Ask                                                        | Evidence                                          |
| -------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| Initial  | Access reviewed periodically; some privileged access time-limited               | How many permanent privileged role holders exist?          | Role assignment export                            |
| Advanced | Need-based, session-scoped access; privileged access just-in-time with approval | What is the median duration of an elevated session?        | PIM/JIT logs                                      |
| Optimal  | Automated just-in-time and just-enough access for all users, adjusted to risk   | Are any standing admin rights left, including break-glass? | Zero standing privilege report; break-glass audit |

## 4. Devices

### 4.1 Policy enforcement and compliance monitoring

| Stage    | Criteria                                                                                   | Ask                                                         | Evidence                                                    |
| -------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Initial  | Compliance verified for some devices; manual remediation                                   | What share of devices report compliance?                    | MDM compliance report                                       |
| Advanced | Compliance enforced for most devices; non-compliance blocks or limits access automatically | What happens when a laptop's disk encryption is turned off? | Conditional-access rule; live test                          |
| Optimal  | Continuous compliance monitoring with automated remediation across all devices             | How fast does a compliance change reach access decisions?   | Event latency measurement (CAEP `device-compliance-change`) |

### 4.2 Asset and supply chain risk management

| Stage    | Criteria                                                                                                      | Ask                                                        | Evidence                                       |
| -------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| Initial  | Inventory of enterprise devices, partly manual                                                                | Is there one authoritative device inventory?               | CMDB/MDM export with reconciliation            |
| Advanced | Automated inventory across enterprise devices, including virtual; supply-chain risk considered at procurement | How are unknown devices on the network detected?           | Discovery tooling output; procurement criteria |
| Optimal  | Real-time inventory across all assets and vendors; supply-chain risk integrated in access decisions           | Can policy deny a device model with a known firmware risk? | Policy rule; vendor risk feed                  |

### 4.3 Resource access

| Stage    | Criteria                                                                 | Ask                                                                     | Evidence                                          |
| -------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------- |
| Initial  | Some resources require a managed or known device                         | Which apps accept unmanaged devices?                                    | App inventory with device requirements            |
| Advanced | Device attributes (posture, ownership) are part of most access decisions | Is device identity cryptographically bound (certificate, attested key)? | mTLS/device-certificate config; IdP device claims |
| Optimal  | Device posture evaluated continuously for every access, everywhere       | Is posture age bounded in policy?                                       | Policy code showing maximum posture age           |

### 4.4 Device threat protection

| Stage    | Criteria                                                                             | Ask                                           | Evidence                       |
| -------- | ------------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------ |
| Initial  | EDR/anti-malware deployed on some devices, managed separately                        | What is EDR coverage by platform?             | EDR coverage report            |
| Advanced | Centrally managed threat protection on most devices; detections feed access policy   | Does an active EDR detection restrict access? | Integration config; test       |
| Optimal  | Unified, automated threat protection across all devices including servers and mobile | Coverage of servers, containers, mobile?      | Coverage report by asset class |

## 5. Networks

### 5.1 Network segmentation

| Stage    | Criteria                                                                               | Ask                                                             | Evidence                                       |
| -------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------- |
| Initial  | Large perimeters with some isolation of critical workloads                             | How many hosts can reach the payments database?                 | Reachability analysis                          |
| Advanced | Ingress/egress micro-perimeters around most applications; east-west traffic restricted | What share of production namespaces/VPCs are default-deny?      | NetworkPolicy/SG export; default-deny coverage |
| Optimal  | Micro-perimeters dynamically defined by application profiles and workload identity     | Are rules expressed on identities (SPIFFE IDs) rather than IPs? | Mesh AuthorizationPolicy export; SPIRE entries |

### 5.2 Network traffic management

| Stage    | Criteria                                                            | Ask                                                                                  | Evidence                              |
| -------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------- |
| Initial  | Static rules, manual changes                                        | How long does a firewall change take, and who reviews it?                            | Change records                        |
| Advanced | Rules managed as code, reviewed and deployed automatically          | Is network policy in version control with tests?                                     | Repo; pipeline                        |
| Optimal  | Traffic policy adapts automatically to application and risk changes | What happens to a workload's network access when it is flagged by runtime detection? | Automated quarantine runbook and test |

### 5.3 Traffic encryption

| Stage    | Criteria                                                                             | Ask                                                     | Evidence                               |
| -------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------- |
| Initial  | External traffic encrypted; internal traffic partly                                  | Which internal protocols are plaintext?                 | Traffic sampling                       |
| Advanced | All traffic encrypted including internal, with managed key/cert lifecycle            | How are internal certificates issued and rotated?       | Mesh/PKI config; certificate lifetimes |
| Optimal  | Encryption with identity (mTLS) everywhere, crypto-agile, least-privilege key access | Are certificates short-lived and automatically rotated? | SVID TTLs; rotation metrics            |

### 5.4 Network resilience

| Stage    | Criteria                                                                            | Ask                                             | Evidence                             |
| -------- | ----------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| Initial  | Resilience planned for critical paths only                                          | What happens if the ZTNA broker or PDP is down? | Architecture; DR tests               |
| Advanced | PEP/PDP availability engineered (redundancy, local evaluation) without failing open | Is any PEP configured to fail open?             | Config export (`failure_mode_allow`) |
| Optimal  | Holistic resilience across environments, tested regularly                           | Last game-day result for PDP loss?              | Game-day report                      |

## 6. Applications and Workloads

### 6.1 Application access

| Stage    | Criteria                                                                                   | Ask                                                                      | Evidence                          |
| -------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------- |
| Initial  | Access decisions use identity; network location still grants access to some apps           | Which private apps are reachable over VPN without per-app authorisation? | App inventory; VPN ACLs           |
| Advanced | Access to most apps through an IAP/ZTNA with contextual decisions (identity, device, risk) | What share of private apps sit behind a PEP only?                        | PEP inventory vs app inventory    |
| Optimal  | Continuous, per-request authorisation for all apps, including service-to-service           | Do internal services authorise each call on workload identity?           | Mesh policies; service authz code |

### 6.2 Application threat protections

| Stage    | Criteria                                                             | Ask                                                 | Evidence           |
| -------- | -------------------------------------------------------------------- | --------------------------------------------------- | ------------------ |
| Initial  | Threat protection on some public apps (WAF)                          | Which apps have runtime protection?                 | WAF/RASP coverage  |
| Advanced | Threat protection integrated in application workflows for most apps  | Do protection signals reach access decisions?       | Integration config |
| Optimal  | Real-time, application-aware protection for all apps, feeding policy | Coverage including internal and service-to-service? | Coverage report    |

### 6.3 Accessible applications

| Stage    | Criteria                                                                                      | Ask                                       | Evidence                                |
| -------- | --------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------- |
| Initial  | Some mission-critical apps reachable by authorised users over the internet without VPN        | Which apps still require VPN, and why?    | Exception list                          |
| Advanced | Most apps available to authorised users over open networks through PEPs                       | VPN user count trend?                     | VPN telemetry                           |
| Optimal  | All applications available over open networks to authorised users and devices, as appropriate | Are any applications still network-gated? | Exception register (empty or justified) |

### 6.4 Secure application development and deployment workflow

| Stage    | Criteria                                                                                    | Ask                                                  | Evidence                                  |
| -------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| Initial  | Separate dev/test/prod; some automation of deployment                                       | Can a developer deploy to prod from a laptop?        | Pipeline permissions                      |
| Advanced | Immutable, automated deployments; production changes only via pipelines with review         | How are pipeline identities authenticated to clouds? | OIDC federation config; branch protection |
| Optimal  | Fully automated, signed and provenance-verified artefacts; no standing human access to prod | Is provenance verified at admission?                 | Admission policy; SLSA provenance         |

### 6.5 Application security testing

| Stage    | Criteria                                                             | Ask                                         | Evidence          |
| -------- | -------------------------------------------------------------------- | ------------------------------------------- | ----------------- |
| Initial  | Testing before major releases, partly manual                         | When did each critical app last get tested? | Test reports      |
| Advanced | SAST/DAST/SCA integrated into the SDLC for most apps                 | Do findings block release by policy?        | Pipeline gates    |
| Optimal  | Continuous testing throughout the lifecycle, including in production | Coverage and mean time to remediate?        | Metrics dashboard |

## 7. Data

### 7.1 Data inventory management

| Stage    | Criteria                                                              | Ask                                     | Evidence              |
| -------- | --------------------------------------------------------------------- | --------------------------------------- | --------------------- |
| Initial  | Manual inventory of some data                                         | Where is customer personal data stored? | Data inventory        |
| Advanced | Automated discovery across most stores; data loss detection           | How is a new data store discovered?     | Discovery tool output |
| Optimal  | Continuous, automated inventory across all data, with loss prevention | Shadow data detected in last quarter?   | Findings              |

### 7.2 Data categorisation

| Stage    | Criteria                                                           | Ask                                           | Evidence                          |
| -------- | ------------------------------------------------------------------ | --------------------------------------------- | --------------------------------- |
| Initial  | Classification scheme exists, applied manually and partially       | What share of sensitive stores are labelled?  | Label coverage                    |
| Advanced | Automated, consistent labelling                                    | Are labels machine-readable by the PDP?       | Label schema; policy using labels |
| Optimal  | Categorisation automated end to end and used dynamically in policy | Does a label change alter access immediately? | Test                              |

### 7.3 Data availability

| Stage    | Criteria                                                                      | Ask                                                   | Evidence       |
| -------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- | -------------- |
| Initial  | Backups for critical data, tested occasionally                                | Last restore test of a crown-jewel store?             | Restore report |
| Advanced | Availability engineered with redundancy and tested recovery; backups isolated | Are backups immutable and in a separate trust domain? | Backup config  |
| Optimal  | Dynamic availability optimised to need, recovery automated                    | RTO/RPO met in last test?                             | Test evidence  |

### 7.4 Data access

| Stage    | Criteria                                                                                        | Ask                                            | Evidence      |
| -------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------- |
| Initial  | Static access controls on data stores                                                           | Who can read the production database directly? | Grants export |
| Advanced | Access to data based on identity, device and data attributes; privileged data access time-bound | Is bulk export a separately authorised action? | Policy; logs  |
| Optimal  | Just-in-time, just-enough data access with continuous evaluation and full audit                 | Are data-access decisions logged with reasons? | Decision logs |

### 7.5 Data encryption

| Stage    | Criteria                                                                                       | Ask                                              | Evidence          |
| -------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------- |
| Initial  | Encryption at rest and in transit for some data, default keys                                  | Who can use the keys that protect payments data? | KMS key policies  |
| Advanced | Encryption everywhere with managed, scoped keys and rotation                                   | Are key administrators separate from data users? | Key policy review |
| Optimal  | Encryption in use where needed; crypto-agile; least-privilege key access enforced continuously | Inventory of algorithms (CBOM) and PQC plan?     | CBOM; roadmap     |

## 8. Cross-cutting capabilities

Score each capability per pillar, then once overall.

| Capability                     | Initial                                             | Advanced                                                                                | Optimal                                                                | Evidence                                                      |
| ------------------------------ | --------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Visibility & Analytics**     | Logs collected for some components; manual analysis | Centralised logs from PEPs, PDPs, IdP, devices, network; correlation and alerting       | Continuous analytics across pillars drives automated policy change     | SIEM sources list; decision-log retention; detection coverage |
| **Automation & Orchestration** | Some scripted responses                             | Automated policy deployment and common responses (disable account, quarantine workload) | Policy and response fully automated with human oversight of exceptions | SOAR playbooks; policy pipeline                               |
| **Governance**                 | Policies documented, enforced manually              | Policy as code, reviewed, tested, versioned; exceptions tracked with expiry             | Automated policy lifecycle with continuous compliance verification     | Repo; test coverage; exception register                       |

## 9. Score sheet template

Keep the assessment as data so it can be diffed between assessments.

```yaml
assessment:
  scope: payments-platform
  date: 2026-10-08
  model: CISA ZTMM 2.0
  assessors: [security-architecture, platform-team]
pillars:
  identity:
    functions:
      authentication:
        { score: 2, target: 3, coverage: 0.96, evidence: [EV-001, EV-002] }
      identity_stores:
        { score: 2, target: 2, coverage: 1.00, evidence: [EV-003] }
      risk_assessments:
        { score: 1, target: 2, coverage: 0.80, evidence: [EV-004] }
      access_management:
        {
          score: 1,
          target: 3,
          coverage: 0.70,
          evidence: [EV-005],
          note: '14 standing admins',
        }
    cross_cutting:
      visibility_analytics: { score: 2, target: 2 }
      automation_orchestration: { score: 1, target: 2 }
      governance: { score: 1, target: 2 }
  networks:
    functions:
      network_segmentation:
        { score: 1, target: 2, coverage: 0.35, evidence: [EV-010] }
      network_traffic_management:
        { score: 1, target: 2, coverage: 0.60, evidence: [EV-011] }
      traffic_encryption:
        { score: 2, target: 3, coverage: 0.90, evidence: [EV-012] }
      network_resilience:
        { score: 1, target: 2, coverage: 1.00, evidence: [EV-013] }
exceptions:
  - id: EXC-07
    control: phishing-resistant MFA
    scope: legacy-ERP service desk accounts
    owner: erp-owner
    expires: 2027-03-31
```

Roll-up for reporting:

| Pillar   | Min (reported score) | Median | Target | Gap                                 |
| -------- | -------------------- | ------ | ------ | ----------------------------------- |
| Identity | 1 (Initial)          | 1.5    | 3      | Access management, risk assessments |
| Networks | 1 (Initial)          | 1      | 2      | Segmentation coverage 35%           |

## 10. From scores to roadmap

1. List every function where score < target.
2. For each gap, write the **next-stage criterion** as the work item, with the evidence that
   will prove it (the evidence column above becomes the acceptance criterion).
3. Order by: crown-jewel protect surfaces first; then gaps that produce signals other pillars
   need (identity → devices → apps/workloads → data); then cost.
4. Attach a coverage metric to each item (e.g. "default-deny namespaces 35% → 90%") and
   track it monthly between assessments.

Typical first-year sequence for an organisation scoring mostly Initial: phishing-resistant
MFA for admins → standing privilege to JIT → device compliance in conditional access →
crown-jewel apps behind a PEP → default-deny segmentation in production → decision logging
and CAEP-driven revocation.

## 11. Mapping to DoD pillars

| DoD ZT pillar              | CISA ZTMM 2.0                                            |
| -------------------------- | -------------------------------------------------------- |
| User                       | Identity                                                 |
| Device                     | Devices                                                  |
| Application & Workload     | Applications and Workloads                               |
| Data                       | Data                                                     |
| Network & Environment      | Networks                                                 |
| Automation & Orchestration | Cross-cutting: Automation & Orchestration                |
| Visibility & Analytics     | Cross-cutting: Visibility & Analytics                    |
| —                          | Cross-cutting: Governance (spread across DoD activities) |

DoD measures progress as completion of defined **activities** toward a "target level" (due
by end of FY2027) and an "advanced level"; the NSA Zero Trust Implementation Guidelines
(Primer, Discovery, Phase One and Phase Two published January 2026) sequence those
activities. Organisations outside the DoD can borrow the phase ordering without adopting the
activity catalogue wholesale.
