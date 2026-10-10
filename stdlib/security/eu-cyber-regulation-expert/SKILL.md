---
name: eu-cyber-regulation-expert
version: 1.0.0
description: >-
  Turn EU and French cyber regulation into engineering work: applicability decision trees,
  obligations matrices, incident reporting clocks and control mappings for NIS2, the Cyber
  Resilience Act, DORA and the AI Act as amended in 2026, with GDPR interplay and ISO 27001
  mapping. Use when the user mentions NIS2, NIS 2, loi Résilience, ANSSI, ReCyF,
  MesServicesCyber, CERT-FR, CRA, Cyber Resilience Act, CE marking, SBOM obligation,
  vulnerability disclosure, ENISA reporting platform, DORA, TLPT, TIBER-EU, register of
  information, CTPP, AI Act, AI Omnibus, essential or important entity, management body
  liability, or 24h/72h reporting, or when the task involves deciding whether a company or
  product is in scope, building a compliance roadmap, writing a CVD policy or security.txt,
  or computing notification deadlines after an incident. Use it even when only "are we
  concerned by NIS2" is asked.
category: security
license: Apache-2.0
tags:
  [
    nis2,
    cra,
    dora,
    ai-act,
    compliance,
    anssi,
    incident-reporting,
    sbom,
    cvd,
    iso27001,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, jq:*, curl:*, syft:*, cyclonedx-py:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# EU Cyber Regulation Expert

NIS2, the CRA, DORA and the AI Act are usually run as four separate projects, and that is
the expensive mistake. They share one spine — risk management owned by the management body,
an incident clock that starts at _awareness_, and accountability for suppliers — so one
evidence-producing control set covers most of all four. The engineering questions are
precise: **which regime applies to which legal entity and which product, who reports what to
whom within how many hours, and can you prove it?**

> **Not legal advice.** This skill structures analysis; it does not replace counsel. Every
> article number, threshold and date must be verified against the Official Journal (EUR-Lex)
> and, for directives, the national transposition in force on the day you rely on it.

| Standards baseline (2026-10)                                                          | Status                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NIS2 — Directive (EU) 2022/2555                                                       | Transposition deadline 17 Oct 2024; Implementing Reg. (EU) 2024/2690 (digital providers) applies                                                                                             |
| France — _projet de loi Résilience_ (NIS2, CER, DORA directive)                       | **Not promulgated.** Senate 12 Mar 2025; AN sittings of 7 and 9 Oct 2026 **withdrawn** on 6 Oct 2026, no new date. ANSSI ReCyF working version (v2.5) 17 Mar 2026                            |
| CRA — Regulation (EU) 2024/2847                                                       | Notified-body rules from 11 Jun 2026; **reporting from 11 Sep 2026**; all obligations 11 Dec 2027. Product categories: Impl. Reg. (EU) 2025/2392. No harmonised standard cited in the OJ yet |
| DORA — Regulation (EU) 2022/2554                                                      | Applies since 17 Jan 2025. Reporting RTS (EU) 2025/301, classification RTS (EU) 2024/1772, register ITS (EU) 2024/2956, TLPT RTS (EU) 2025/1190. 19 CTPPs designated 18 Nov 2025             |
| AI Act — Regulation (EU) 2024/1689 as amended by **Reg. (EU) 2026/1744** (AI Omnibus) | Prohibitions 2 Feb 2025; GPAI 2 Aug 2025; Art. 50 marking 2 Dec 2026; Annex III high-risk 2 Dec 2027; Annex I high-risk 2 Aug 2028                                                           |
| GDPR — Regulation (EU) 2016/679                                                       | Unchanged; Digital Omnibus (data) is a proposal, **not adopted** — 72 h breach notification still applies                                                                                    |
| ISO/IEC 27001:2022                                                                    | Reference control set for mappings (2013 certificates expired 31 Oct 2025)                                                                                                                   |

## Core Concepts

### Three Axes: Entity, Product, Data

| Axis        | Regime      | Question it asks                                                                                                |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------------- |
| **Entity**  | NIS2, DORA  | Is _this legal entity_ in a covered sector and size? Then its whole ICT estate is in scope                      |
| **Product** | CRA, AI Act | Is _this product_ placed on the EU market? Then the manufacturer/provider carries obligations for its lifecycle |
| **Data**    | GDPR        | Are personal data processed? Then breach notification and security of processing apply                          |

One company is often on all three axes at once: a French SaaS vendor (NIS2 cloud provider)
shipping an on-premise agent (CRA product) to banks (DORA ICT third-party, contractually)
and processing customer data (GDPR). Map each axis separately, then merge the controls.

### Precedence Rules Practitioners Get Wrong

- **DORA is _lex specialis_ to NIS2** for financial entities (NIS2 Art. 4): DORA's risk
  management and reporting replace NIS2's for those entities.
- **CRA and NIS2 stack**: an essential entity that _manufactures_ a product does both — NIS2
  for its operations, CRA for the product.
- **AI Act ↔ CRA**: a high-risk AI system that is a product with digital elements and meets
  the CRA essential requirements is presumed to meet the AI Act cybersecurity requirement
  (CRA Art. 12, AI Act Art. 15).
- **One incident, several clocks**: a ransomware attack on a hospital SaaS can trigger NIS2,
  GDPR and (if a product vulnerability is actively exploited) CRA reporting simultaneously.

## Applicability Decision Trees

### NIS2 (Art. 2–3)

```
Does the entity provide an Annex I or Annex II service in the EU?
├─ No ─────────────────────────────────────────────► out of scope (check national add-ons)
└─ Yes
   ├─ In the "regardless of size" list?  (public e-comms providers, trust service providers,
   │   TLD registries, DNS providers, sole providers of an essential service, central
   │   public administration, entities designated by the Member State)
   │      └─► in scope; essential for QTSPs, TLD/DNS, central government; check others
   └─ Size cap: medium or larger? (≥ 50 staff, OR turnover > €10M AND balance sheet > €10M;
      │          SME Recommendation 2003/361 incl. partner/linked enterprises)
      ├─ No (micro/small) ─────────────────────────► out of scope (unless designated)
      └─ Yes
         ├─ Annex I sector AND large (≥ 250 staff, OR turnover > €50M AND balance > €43M)
         │      └─► ESSENTIAL entity  (ex-ante supervision)
         └─ otherwise ─────────────────────────────► IMPORTANT entity (ex-post supervision)
Financial entity under DORA? ─► DORA applies instead for risk management and reporting.
```

The size test is applied at **group level** under the SME Recommendation unless the Member
State uses the independence carve-out (Recital 16): a 30-person subsidiary of a large group
is usually _in_.

### CRA (Art. 2–3, Annexes III–IV)

```
Product with digital elements (hardware or software, incl. remote data processing essential
to its function) made available on the EU market in the course of a commercial activity?
├─ No (pure SaaS, non-commercial open source, internal tools) ──► out (NIS2 may cover SaaS)
├─ Sector-excluded? (medical devices, IVD, vehicles, aviation, marine equipment,
│   national security/defence-only) ───────────────────────────────► out (sector rules)
└─ Yes ─► What is your role?
   ├─ Manufacturer (incl. own-brander, commercial OSS vendor) ─► full obligations
   ├─ Importer / distributor ─► verification and cooperation duties
   └─ Open-source software steward (non-profit foundation sustaining FOSS meant for
      commercial use) ─► light regime (Art. 24): security policy, cooperate, report;
      no administrative fines (Art. 64(10))
   Classification (Impl. Reg. (EU) 2025/2392 gives the technical descriptions):
   ├─ Critical (Annex IV): hardware security boxes, smart meter gateways, smartcards/secure elements
   ├─ Important Class II (Annex III): hypervisors and container runtimes, firewalls, IDS/IPS,
   │   tamper-resistant microprocessors/microcontrollers
   ├─ Important Class I (Annex III): IAM/PAM, browsers, password managers, anti-malware, VPN,
   │   network management, SIEM, boot managers, PKI, OSs, routers/modems/switches,
   │   smart-home security devices, connected toys, wearables …
   └─ Default: everything else (~90 % of products)
```

### DORA (Art. 2, 31)

```
Financial entity in Art. 2(1)? (credit, payment, e-money institutions, investment firms,
CASPs, CSDs/CCPs, trading venues, insurers/reinsurers, IORPs, fund managers, crowdfunding,
credit rating agencies, …)
├─ Yes ─► DORA in full (proportionate; simplified framework for microenterprises and Art. 16 entities)
└─ No ─► ICT third-party service provider to financial entities?
          ├─ Yes ─► contractual obligations flow down (Art. 28–30): audit, exit, incident support,
          │          subcontracting; you appear in clients' registers of information
          └─ Designated CTPP (19 since 18 Nov 2025) ─► direct Lead Overseer oversight
```

### AI Act (as amended by Reg. (EU) 2026/1744)

```
Prohibited practice (Art. 5)? ─► stop (since 2 Feb 2025)
General-purpose AI model provider? ─► GPAI obligations (since 2 Aug 2025)
High-risk? Annex III use case ─► from 2 Dec 2027 · Annex I product safety component ─► from 2 Aug 2028
Transparency (Art. 50: chatbots, synthetic content, deepfakes) ─► machine-readable marking from 2 Dec 2026
Otherwise ─► minimal risk; AI literacy duty (Art. 4, softened by 2026/1744 — verify text)
```

This skill covers scope, dates and reporting. For the security engineering behind Art. 15
(accuracy, robustness, cybersecurity), use the OWASP Top 10 for LLM Applications 2025, the OWASP
Top 10 for Agentic Applications 2026 and NIST AI 600-1.

## Reporting Clocks

The clock starts when you **become aware** of a reportable event — not when the
investigation concludes. Pre-agree who may declare awareness and log the timestamp.

| Regime                                      | Trigger                                    | First report                                                           | Second                                          | Final                                           | Recipient                                            |
| ------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------- |
| NIS2 Art. 23                                | Significant incident                       | Early warning **24 h**                                                 | Notification **72 h** (24 h for trust services) | **1 month** after notification                  | CSIRT / competent authority                          |
| CRA Art. 14 (from 11 Sep 2026)              | Actively exploited vulnerability           | Early warning **24 h**                                                 | Notification **72 h**                           | **14 days** after a fix/mitigation is available | ENISA Single Reporting Platform → coordinating CSIRT |
| CRA Art. 14                                 | Severe incident affecting product security | **24 h**                                                               | **72 h**                                        | **1 month** after notification                  | Same, plus inform users                              |
| DORA (RTS 2025/301 Art. 5)                  | Major ICT-related incident                 | **4 h** after classification as major, max **24 h** after awareness    | Intermediate **72 h** after initial             | **1 month** after latest intermediate           | Financial competent authority                        |
| GDPR Art. 33–34                             | Personal data breach                       | **72 h** to supervisory authority                                      | —                                               | —                                               | DPA; data subjects without undue delay if high risk  |
| AI Act Art. 73 (high-risk, once applicable) | Serious incident                           | **15 days** (2 days widespread/critical infrastructure; 10 days death) | —                                               | —                                               | Market surveillance authority                        |

```bash
python3 scripts/reporting_clock.py --aware 2026-10-08T14:30+02:00 --regime nis2 gdpr cra-incident
python3 scripts/reporting_clock.py --aware 2026-10-09T23:00+02:00 --regime dora \
        --classified 2026-10-10T09:00+02:00 --now 2026-10-10T12:00+02:00   # exit 1 if overdue
python3 scripts/reporting_clock.py --self-test
```

[`scripts/reporting_clock.py`](scripts/reporting_clock.py) runs hour-based clocks in elapsed
time (correct across daylight-saving changes) and month/day clocks in local calendar time,
and refuses timestamps without a UTC offset — an ambiguous awareness time is the most common
way to miss a 24 h deadline.

## Obligations at a Glance

Full matrix with article references, evidence and owners:
[OBLIGATIONS_MATRIX.md](references/OBLIGATIONS_MATRIX.md).

| Obligation                     | NIS2                                       | CRA                                        | DORA                                     | AI Act (high-risk)          |
| ------------------------------ | ------------------------------------------ | ------------------------------------------ | ---------------------------------------- | --------------------------- |
| Risk management framework      | Art. 21 (10 measures)                      | Annex I Part I, risk assessment Art. 13(2) | Art. 5–16, RTS 2024/1774                 | Art. 9                      |
| Management body accountability | Art. 20: approve, oversee, liable, trained | — (manufacturer)                           | Art. 5: ultimate responsibility, trained | Art. 4 literacy (deployers) |
| Incident reporting             | Art. 23                                    | Art. 14                                    | Art. 19                                  | Art. 73                     |
| Supplier security              | Art. 21(2)(d)                              | Due diligence on components, Art. 13(5)    | Art. 28–30, register of information      | Art. 25 value chain         |
| Vulnerability handling         | Art. 21(2)(e)                              | Annex I Part II (SBOM, CVD, free updates)  | Art. 9–10                                | Art. 15                     |
| Testing                        | Art. 21(2)(f)                              | Conformity assessment Art. 32              | Art. 24–27, TLPT every 3 years           | Art. 17 QMS, testing        |
| Registration / marking         | Member-State registry (Art. 3, 27)         | CE marking + EU declaration of conformity  | Register of information to the NCA       | EU database (Art. 49)       |

## CRA: From Essential Requirements to Engineering Controls

| Annex I requirement                                                                                                               | Engineering control                                                                                  | Evidence                           |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------- |
| No known exploitable vulnerabilities at release                                                                                   | SCA gate on KEV/EPSS + reachability; release blocked on exploitable criticals                        | CI logs, VEX statements            |
| Secure by default, with reset                                                                                                     | Hardened defaults, no default passwords, factory reset                                               | Config baseline, test cases        |
| Security updates, automatic by default with opt-out                                                                               | Signed update channel, staged rollout, rollback                                                      | Update architecture doc            |
| Protection from unauthorised access                                                                                               | Phishing-resistant MFA for admin, least-privilege authorisation, no hidden accounts                  | Pen test report                    |
| Confidentiality and integrity                                                                                                     | TLS 1.3, encryption at rest, signed artefacts                                                        | Crypto inventory (CBOM)            |
| Data minimisation                                                                                                                 | Telemetry allow-list                                                                                 | Data-flow diagram                  |
| Logging and monitoring of security events, with opt-out                                                                           | Security event catalogue (auth, privilege, config, update events) in a structured schema (e.g. OCSF) | Log schema                         |
| Limit attack surface, mitigate exploitation                                                                                       | Disabled-by-default services, memory-safe components, sandboxing                                     | Threat model                       |
| **Part II**: SBOM (at least top-level dependencies)                                                                               | CycloneDX 1.7 or SPDX 3.0 generated in CI, kept per release                                          | SBOM archive                       |
| **Part II**: CVD policy and contact                                                                                               | `security.txt` (RFC 9116) + published policy                                                         | Public URL                         |
| **Part II**: free security patches for the support period (≥ 5 years unless shorter expected use; each update available 10 years) | Support-period declaration, LTS branches                                                             | End-of-support date on the product |

Templates (CVD policy, `security.txt`, support-period and update policy, SBOM pipeline):
[CRA_ENGINEERING.md](references/CRA_ENGINEERING.md).

**Conformity assessment and CE marking.** Default products: internal control (module A).
Important Class I: module A **only if** harmonised standards (or common specifications /
an EU certification at level "substantial") are fully applied — otherwise EU-type
examination (B + C) or full quality assurance (H). Class II: B + C, H, or EU certification.
Critical: EU certification scheme where required by delegated act, otherwise as Class II.
Commercially supplied FOSS in Annex III may use module A if its technical documentation is
public (Art. 32(5)). **Harmonised standards status (2026-10):** under standardisation
request M/606 (CEN-CENELEC JTC 13 and ETSI), none is yet cited in the OJ; trackers report
the first horizontal standards due by 31 Oct 2026 and vertical ones by 31 Dec 2026 after a
2026 amendment of the request — verify before planning a module A route for a Class I
product.

## NIS2 Article 21 Mapped to ISO/IEC 27001:2022

ISO 27001 certification is strong evidence but **not** a presumption of NIS2 conformity.
ENISA's technical implementation guidance (June 2025) for Impl. Reg. 2024/2690 gives a
requirement-level mapping; the summary:

| Art. 21(2) measure                                                                      | ISO/IEC 27001:2022 (clauses / Annex A)  | Typical gap                                               |
| --------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------- |
| (a) Risk analysis and IS policies                                                       | 6.1.2, 6.1.3, 8.2, 8.3; A.5.1           | Board approval and oversight evidence (Art. 20)           |
| (b) Incident handling                                                                   | A.5.24–A.5.28, A.6.8, A.8.15, A.8.16    | 24 h / 72 h / 1 month reporting workflow                  |
| (c) Business continuity, backup, DR, crisis management                                  | A.5.29, A.5.30, A.8.13, A.8.14          | Crisis management and restore testing cadence             |
| (d) Supply chain security                                                               | A.5.19–A.5.23                           | Supplier vulnerability and coordinated-disclosure clauses |
| (e) Secure acquisition, development, maintenance; vulnerability handling and disclosure | A.8.8, A.8.9, A.8.25–A.8.29, A.8.32     | Public CVD policy                                         |
| (f) Assessing effectiveness                                                             | 9.1, 9.2, 9.3, 10.2; A.5.35, A.5.36     | Measured KPIs per measure                                 |
| (g) Cyber hygiene and training                                                          | 7.2, 7.3; A.6.3, A.8.7, A.8.1           | Management-body training records                          |
| (h) Cryptography                                                                        | A.8.24                                  | Crypto policy covering algorithms and key lifecycle       |
| (i) HR security, access control, asset management                                       | A.5.9–A.5.18, A.6.1–A.6.6, A.8.2, A.8.3 | Privileged access reviews evidence                        |
| (j) MFA / continuous authentication, secured communications, emergency comms            | A.8.5, A.5.14, A.8.20, A.8.21           | MFA everywhere (ISO does not mandate it)                  |

In France, ANSSI's **ReCyF** is the expected reference once the law is in force: following
it is meant to give comfort during inspection. See [FRANCE.md](references/FRANCE.md).

## DORA Engineering Specifics

- **Register of information** (ITS 2024/2956): every ICT third-party arrangement, down the
  subcontracting chain for critical or important functions, in the prescribed templates;
  submitted to the competent authority on request and annually. Keep it as data (a database
  with an export), not a spreadsheet emailed around — providers are identified by LEI
  (or another accepted code), so collect it at contracting time.
- **Major incident classification** (RTS 2024/1772): criteria include clients affected,
  duration, geographical spread, data losses, critical services affected, economic impact.
  Encode the thresholds in the incident tool so "major" is computed, not debated.
- **TLPT** (RTS 2025/1190): threat-led penetration testing at least every three years for
  entities identified by authorities, aligned with **TIBER-EU** (updated in 2025 to match
  the RTS); external testers for at least every third test, purple-teaming closure.
- **CTPP oversight**: designated providers (19, incl. the major hyperscalers) face Lead
  Overseer inspections and periodic penalty payments up to 1 % of average daily worldwide
  turnover. Financial entities still own their concentration and exit risk.

## Management Body Liability and Training

| Regime           | Duty                                                                                                                                | Consequence                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| NIS2 Art. 20, 32 | Approve risk measures, oversee implementation, follow training                                                                      | Personal liability under national law; for essential entities, temporary ban from management functions |
| DORA Art. 5      | Ultimate responsibility for ICT risk; approve strategy, budget, third-party policy; keep knowledge current through regular training | Supervisory measures and sanctions under national law                                                  |
| AI Act Art. 4    | AI literacy measures for staff (deployers and providers)                                                                            | Softened by 2026/1744 — verify current wording                                                         |

Evidence that works: board minutes approving the policy set, a yearly training attendance
record with content, and a quarterly risk dashboard the board demonstrably reviewed.

## Penalties

| Regime                                         | Ceiling (whichever is higher)                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| NIS2 essential entity                          | At least €10M or 2 % of worldwide annual turnover                                                       |
| NIS2 important entity                          | At least €7M or 1.4 %                                                                                   |
| CRA essential requirements, Art. 13–14         | €15M or 2.5 %                                                                                           |
| CRA other obligations / misleading information | €10M or 2 % / €5M or 1 % (no fines on OSS stewards; micro/small spared for the 24 h deadline)           |
| DORA                                           | Set by Member States (Art. 50); CTPPs: periodic penalties up to 1 % of average daily worldwide turnover |
| AI Act                                         | €35M or 7 % (prohibitions) · €15M or 3 % · €7.5M or 1 % (SMEs: the lower amount)                        |
| GDPR                                           | €20M or 4 % · €10M or 2 %                                                                               |

## France: Status Box (2026-10-08)

- The **loi Résilience** (NIS2 + CER + DORA directive transposition) is **not law**. Its
  scheduled Assemblée nationale debate (7 and 9 Oct 2026) was **withdrawn on 6 Oct 2026**;
  no new date is set (next conférence des présidents: 13 Oct 2026). The Commission referred
  France to the CJEU for non-transposition on 8 Jul 2026 (per press reports).
- **Tell the user to check the current status** on the Assemblée nationale dossier and
  Légifrance before stating any French NIS2 obligation as binding.
- Meanwhile: NIS1 (OSE/FSN) and the LPM **OIV** regime still apply; DORA, CRA, GDPR and the
  AI Act apply directly as EU regulations.
- Prepare now: ReCyF v2.5 gap analysis, MesServicesCyber pre-registration (companies), the
  ANSSI eligibility simulator, CERT-FR contact in the incident runbook.

## Best Practices

- **Scope per legal entity and per product SKU**, recorded with the reasoning and date —
  scope decisions are audited, and they change with acquisitions and new features.
- **One control framework, many mappings**: ISO 27001:2022 Annex A as the spine, ReCyF /
  2024/2690 / DORA RTS as overlays. Never maintain four parallel control lists.
- **Rehearse the 24 h report** with a tabletop: who decides awareness, who drafts, who signs,
  which portal, which credentials. Portals (ENISA SRP, ANSSI, ACPR) need accounts in advance.
- **Treat the SBOM, VEX and advisories as release artefacts**, generated in CI, versioned
  with the product — CRA evidence falls out of a good supply-chain pipeline.
- **Declare the support period on the box** and engineer for it (LTS branches, signing keys
  that outlive the support period).
- **Contract down the chain**: incident notification within hours, audit rights, SBOM
  delivery and CVD obligations in supplier contracts.
- **Date-stamp every regulatory statement** you write; this field moves monthly.

## Anti-Patterns

- **"We're ISO 27001 certified, so NIS2 is done."** Reporting clocks, board training and
  Member-State registration are outside ISO's scope.
- **Assuming a subsidiary is small** without aggregating the group (SME Recommendation).
- **Waiting for the French law** to start NIS2 work — the measures take longer to implement
  than the transposition will take to land.
- **Treating SaaS as CRA-exempt when an on-premise agent, SDK or mobile app ships with it.**
- **Starting the clock at confirmation** rather than awareness.
- **Quoting a proposal as law** (Digital Omnibus on GDPR, French bill) — check adoption.
- **An SBOM generated once for the auditor** instead of per release.

## Reference Documentation

- [Obligations Matrix](references/OBLIGATIONS_MATRIX.md) — article-level obligations per
  regime with evidence and owners, entity/product scoping worksheet, NIS2 annex sectors,
  CRA product classes, DORA RTS/ITS map, AI Act timeline, GDPR interplay
- [CRA Engineering](references/CRA_ENGINEERING.md) — Annex I/II control catalogue,
  SBOM pipeline, VEX and advisories, CVD policy template, `security.txt` (RFC 9116),
  support-period and update policy, technical documentation and EU declaration of conformity
- [France](references/FRANCE.md) — loi Résilience status and how to check it, ANSSI ReCyF,
  MesServicesCyber, CERT-FR, OIV/OSE legacy regimes, French authorities per regime
- [`scripts/reporting_clock.py`](scripts/reporting_clock.py) — deadlines per regime from the
  awareness timestamp (`python3 scripts/reporting_clock.py --help`)

## Resources

- [NIS2 Directive (EU) 2022/2555](https://eur-lex.europa.eu/eli/dir/2022/2555/oj) and [Implementing Regulation (EU) 2024/2690](https://eur-lex.europa.eu/eli/reg_impl/2024/2690/oj)
- [ENISA NIS2 Technical Implementation Guidance (June 2025)](https://www.enisa.europa.eu/publications/nis2-technical-implementation-guidance)
- [Cyber Resilience Act (EU) 2024/2847](https://eur-lex.europa.eu/eli/reg/2024/2847/oj) and [Implementing Regulation (EU) 2025/2392](https://eur-lex.europa.eu/eli/reg_impl/2025/2392/oj)
- [DORA (EU) 2022/2554](https://eur-lex.europa.eu/eli/reg/2022/2554/oj) and [RTS (EU) 2025/301](https://eur-lex.europa.eu/eli/reg_del/2025/301/oj)
- [ESAs — designated CTPPs (18 Nov 2025)](https://www.esma.europa.eu/press-news/esma-news/european-supervisory-authorities-designate-critical-ict-third-party-providers)
- [AI Act (EU) 2024/1689](https://eur-lex.europa.eu/eli/reg/2024/1689/oj) (check the consolidated version including Reg. (EU) 2026/1744)
- [Assemblée nationale — projet de loi Résilience](https://www.assemblee-nationale.fr/dyn/17/dossiers/DLR5L17N50731)
- [ANSSI — directive NIS 2 and ReCyF](https://cyber.gouv.fr/la-directive-nis-2)
- [RFC 9116 — security.txt](https://www.rfc-editor.org/rfc/rfc9116)
