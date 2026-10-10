# Obligations Matrix

Reference material for the `eu-cyber-regulation-expert` skill. See [SKILL.md](../SKILL.md).

> **Not legal advice.** Article references are to the texts as published in the Official
> Journal and as amended up to 2026-10-08. Verify each against the consolidated text on
> EUR-Lex and, for NIS2, against the national transposition in force.

## Contents

1. Scoping worksheet (entity × product × data)
2. NIS2 — sectors, entity classes, obligations, significant-incident criteria
3. CRA — roles, product classes, obligations, timeline
4. DORA — pillars, level-2 acts, obligations
5. AI Act — timeline after Regulation (EU) 2026/1744
6. GDPR interplay
7. The unified control spine and evidence register
8. Roadmap template

---

## 1. Scoping Worksheet

Keep one record per **legal entity** and one per **product SKU**, dated and signed off.
Scope decisions are the first thing a supervisor asks for, and they drift silently when a
subsidiary grows past 50 staff or a product gains a network feature.

```yaml
# scope/acme-sas.yaml
entity:
  legal_name: ACME SAS
  country: FR
  group: ACME Holding # size is assessed with partner/linked enterprises
  staff_fte_group: 340
  turnover_eur_group: 61_000_000
  balance_sheet_eur_group: 48_000_000
  services:
    - name: Managed backup for SMEs
      nis2_annex: I # ICT service management (B2B): managed service provider
      nis2_class: essential # Annex I + large
    - name: Online marketplace
      nis2_annex: II # digital providers
  financial_entity_under_dora: false
  ict_provider_to_financial_entities: true # DORA Art. 28-30 clauses flow down
  personal_data_controller: true
products:
  - sku: ACME-AGENT-5
    type: software, installed on customer endpoints
    cra_in_scope: true
    cra_class: important-class-I # e.g. network management system (Impl. Reg. 2025/2392)
    support_period_end: 2031-12-31
    conformity_route: module-A-if-harmonised-standard-else-B+C
  - sku: ACME-CLOUD-CONSOLE
    type: SaaS
    cra_in_scope: false # unless it is remote data processing essential to a product
    rationale: pure SaaS; NIS2 covers it as part of the entity's services
decided_on: 2026-10-08
decided_by: CISO + General Counsel
next_review: 2027-04-01
```

## 2. NIS2

### 2.1 Sectors

| Annex I — sectors of high criticality                                                                         | Annex II — other critical sectors                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Energy (electricity, district heating/cooling, oil, gas, hydrogen)                                            | Postal and courier services                                                                                                                        |
| Transport (air, rail, water, road)                                                                            | Waste management                                                                                                                                   |
| Banking                                                                                                       | Manufacture, production and distribution of chemicals                                                                                              |
| Financial market infrastructures                                                                              | Production, processing and distribution of food                                                                                                    |
| Health (incl. EU reference labs, pharma, critical medical devices)                                            | Manufacturing (medical devices and IVD, computers/electronics/optical, electrical equipment, machinery, motor vehicles, other transport equipment) |
| Drinking water; waste water                                                                                   | Digital providers (online marketplaces, search engines, social networking platforms)                                                               |
| Digital infrastructure (IXPs, DNS, TLD registries, cloud, data centres, CDNs, trust services, public e-comms) | Research organisations                                                                                                                             |
| ICT service management B2B (managed service providers, managed security service providers)                    |                                                                                                                                                    |
| Public administration; Space                                                                                  |                                                                                                                                                    |

Banking and financial market infrastructures are in Annex I, but DORA applies to them as
_lex specialis_ for ICT risk management and reporting.

### 2.2 Entity Classes

| Class     | Who                                                                                                                                                                                           | Supervision                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Essential | Large Annex I entities; QTSPs, TLD registries, DNS providers (any size); medium+ public e-comms providers; central government; entities designated by the Member State; CER critical entities | Ex-ante: audits, inspections, on-site checks  |
| Important | Other medium+ Annex I and Annex II entities                                                                                                                                                   | Ex-post: action on evidence of non-compliance |

Thresholds (SME Recommendation 2003/361, group-aggregated): **medium or larger** = ≥ 50
staff, or turnover > €10M **and** balance sheet > €10M. **Large** = ≥ 250 staff, or
turnover > €50M **and** balance sheet > €43M.

### 2.3 Obligations

| Article      | Obligation                                                                                                            | Engineering / organisational evidence                                                         | Owner       |
| ------------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------- |
| 3(4), 27     | Register with the national authority (digital infrastructure and digital providers in the ENISA-coordinated registry) | Registration receipt; changes notified promptly (Art. 3(4): two weeks; Art. 27: three months) | Compliance  |
| 20(1)        | Management body approves cybersecurity risk-management measures and oversees implementation; can be held liable       | Board minutes, approved policy set                                                            | Board       |
| 20(2)        | Management body members follow training; employees encouraged                                                         | Training records with content and dates                                                       | HR / CISO   |
| 21(1)        | Appropriate and proportionate technical, operational and organisational measures, all-hazards approach                | Risk register, statement of applicability                                                     | CISO        |
| 21(2)(a)–(j) | The ten minimum measures (see SKILL.md mapping to ISO 27001:2022)                                                     | Per-measure control evidence                                                                  | CISO        |
| 21(3)        | Account for supplier-specific vulnerabilities and secure development practices of suppliers                           | Supplier risk assessments, contract clauses                                                   | Procurement |
| 21(4)        | Corrective measures without undue delay when non-compliant                                                            | Remediation tracker                                                                           | CISO        |
| 23           | Significant incident reporting: 24 h / 72 h / 1 month; inform service recipients                                      | Runbook, timestamps, portal receipts                                                          | IR lead     |
| 24           | Use certified ICT products/services where the Member State requires                                                   | Certificates (EUCC etc.)                                                                      | Procurement |
| 32–33        | Cooperate with supervision (audits, information requests, scans)                                                      | Evidence repository                                                                           | Compliance  |

**Implementing Regulation (EU) 2024/2690** (DNS, TLD, cloud, data centres, CDNs, MSPs,
MSSPs, online marketplaces, search engines, social networks, trust services) turns
Art. 21(2) into a detailed annex of requirements and defines significant incidents. Its
Art. 3(1) general criteria: direct financial loss > €500,000 or 5 % of annual turnover
(whichever is lower); exfiltration of trade secrets; death; considerable damage to health;
successful, suspectedly malicious unauthorised access capable of causing severe
operational disruption; or recurring incidents meeting the criteria together (Art. 4).
Articles 5–14 add service-specific thresholds (availability, integrity, confidentiality)
for each provider type — read the one for your service.

For entities outside 2024/2690, Art. 23(3) applies: an incident is significant if it has
caused or can cause severe operational disruption or financial loss, or considerable
material or non-material damage to others. National law or authority guidance usually
adds thresholds.

### 2.4 Reporting Content (Art. 23(4))

| Report                       | Content                                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Early warning (24 h)         | Whether the incident is suspected to be caused by unlawful or malicious acts, and whether it could have cross-border impact       |
| Incident notification (72 h) | Update of the above; initial assessment: severity, impact, indicators of compromise where available                               |
| Intermediate report          | On request: status updates                                                                                                        |
| Final report (1 month)       | Detailed description incl. severity and impact; type of threat or root cause; mitigation applied and ongoing; cross-border impact |
| Progress report              | If the incident is ongoing at the 1-month mark; final report within 1 month of handling                                           |

## 3. CRA

### 3.1 Roles

| Role                         | Trigger                                                                                                                             | Core duties                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Manufacturer                 | Develops or has developed and markets under own name, incl. commercial OSS                                                          | Everything in 3.3                                                                                                                           |
| Importer                     | Places a third-country manufacturer's product on the EU market                                                                      | Verify conformity assessment, CE marking, documentation; report vulnerabilities to manufacturer                                             |
| Distributor                  | Makes available without changing it                                                                                                 | Verify CE marking and documentation; act on non-conformity                                                                                  |
| Substantial modifier         | Modifies a product in a way affecting compliance                                                                                    | Becomes the manufacturer for that modification                                                                                              |
| Open-source software steward | Legal person (often a foundation) systematically supporting FOSS intended for commercial activities, without being its manufacturer | Cybersecurity policy, cooperation with authorities, vulnerability/incident reporting to the extent involved (Art. 24); not subject to fines |

Non-commercial FOSS (developed and supplied outside a commercial activity) is out of scope.
Monetising support for your own project, or using it in your own commercial product,
generally makes you a manufacturer for that product — check the Commission's 2026 guidance.

### 3.2 Product Classes (Annexes III–IV; technical descriptions in Impl. Reg. (EU) 2025/2392)

| Class               | Examples                                                                                                                                                                                                                                                                                                                                                                 | Conformity assessment                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Default             | Most software and connected products                                                                                                                                                                                                                                                                                                                                     | Module A (internal control)                                                                                              |
| Important Class I   | IAM/PAM and access-control readers, browsers, password managers, anti-malware, VPNs, network management, SIEM, boot managers, PKI software, network interfaces, operating systems, routers/modems/switches, security-function microprocessors/microcontrollers/ASICs/FPGAs, smart-home assistants and security devices, connected toys, wearables for health or children | Module A only with harmonised standards / common specifications / EUCC ≥ substantial fully applied; otherwise B + C or H |
| Important Class II  | Hypervisors and container runtimes, firewalls, IDS/IPS, tamper-resistant microprocessors/microcontrollers                                                                                                                                                                                                                                                                | B + C, H, or EU certification ≥ substantial                                                                              |
| Critical (Annex IV) | Hardware devices with security boxes, smart meter gateways, smartcards and secure elements                                                                                                                                                                                                                                                                               | EU certification where required by delegated act; otherwise as Class II                                                  |

### 3.3 Manufacturer Obligations

| Article / Annex       | Obligation                                                                                                                                                                                                     | Evidence                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 13(1), Annex I Part I | Design, develop and produce in line with essential requirements                                                                                                                                                | Requirements traceability                  |
| 13(2)–(4)             | Cybersecurity risk assessment, documented and updated during the support period                                                                                                                                | Risk assessment in technical documentation |
| 13(5)                 | Due diligence when integrating third-party components, including FOSS                                                                                                                                          | Component policy, SCA results              |
| 13(6)                 | Report vulnerabilities found in integrated components to their maintainers                                                                                                                                     | Upstream reports                           |
| 13(8)                 | Support period ≥ 5 years unless expected use is shorter; vulnerability handling throughout                                                                                                                     | Published end-of-support date              |
| 13(9)                 | Each security update remains available ≥ 10 years or the rest of the support period, whichever is longer                                                                                                       | Update archive                             |
| 13(12)–(13)           | Technical documentation (Annex VII) and EU declaration of conformity (Annex V); keep ≥ 10 years or the support period, whichever is longer                                                                     | Document repository                        |
| 13(18)–(19), Annex II | User information: contact point, support period, secure use and decommissioning, SBOM location if provided to users                                                                                            | Product documentation                      |
| 14                    | Report actively exploited vulnerabilities and severe incidents (24 h / 72 h / 14 days or 1 month); inform users                                                                                                | SRP receipts                               |
| 28–30                 | EU declaration of conformity; CE marking                                                                                                                                                                       | DoC, marking                               |
| 32                    | Conformity assessment per class                                                                                                                                                                                | Notified-body certificate where applicable |
| Annex I Part II       | Vulnerability handling: SBOM, remediation without delay, testing, public disclosure of fixed vulnerabilities, CVD policy, contact address, secure update distribution, free and timely patches with advisories | See CRA_ENGINEERING.md                     |

### 3.4 Timeline

| Date            | Milestone                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| 10 Dec 2024     | Entry into force                                                                                                  |
| 11 Jun 2026     | Rules on notification of conformity assessment bodies apply                                                       |
| **11 Sep 2026** | **Art. 14 reporting applies** — to all in-scope products on the market, including those placed before 11 Dec 2027 |
| 11 Dec 2027     | All other obligations apply                                                                                       |

## 4. DORA

### 4.1 Pillars and Level-2 Acts

| Pillar                                          | DORA articles | Level-2 act                                                                                                               |
| ----------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| ICT risk management                             | 5–16          | RTS (EU) 2024/1774 (incl. simplified framework)                                                                           |
| Incident management, classification, reporting  | 17–23         | RTS (EU) 2024/1772 (classification); RTS (EU) 2025/301 (content and time limits); ITS (EU) 2025/302 (templates)           |
| Digital operational resilience testing          | 24–27         | RTS (EU) 2025/1190 (TLPT)                                                                                                 |
| ICT third-party risk                            | 28–30         | RTS (EU) 2024/1773 (contractual policy); ITS (EU) 2024/2956 (register of information); RTS (EU) 2025/532 (subcontracting) |
| Oversight of critical ICT third-party providers | 31–44         | Delegated acts on criticality criteria and oversight fees; 19 CTPPs designated 18 Nov 2025                                |
| Information sharing                             | 45            | Voluntary arrangements                                                                                                    |

### 4.2 Key Obligations

| Article | Obligation                                                                                                                   | Evidence                                                          |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 5       | Management body defines, approves, oversees, and is responsible for the ICT risk framework; members trained                  | Board minutes, training records                                   |
| 6       | Documented ICT risk management framework, reviewed at least yearly and after major incidents                                 | Framework, review records                                         |
| 8–9     | Identify and classify assets and dependencies; protection and prevention                                                     | Asset inventory, CMDB                                             |
| 10      | Detection of anomalous activity with multiple layers of control and alert thresholds                                         | Detection catalogue mapped to MITRE ATT&CK, with alert thresholds |
| 11–12   | Response and recovery, backup policies, restoration testing                                                                  | BCP/DRP tests                                                     |
| 17–19   | Incident management process, classification, major incident reporting; inform clients                                        | Runbooks, reports                                                 |
| 24–26   | Testing programme; TLPT at least every 3 years for identified entities                                                       | Test reports, attestation                                         |
| 28      | Third-party risk strategy; register of information; pre-contract assessment; exit strategies                                 | Register, exit plans                                              |
| 30      | Mandatory contract provisions (service descriptions, locations, availability, audit, termination, exit, incident assistance) | Contracts                                                         |

## 5. AI Act Timeline (Regulation (EU) 2024/1689 as amended by Regulation (EU) 2026/1744)

| Date       | What applies                                                                        |
| ---------- | ----------------------------------------------------------------------------------- |
| 2 Feb 2025 | Prohibited practices; AI literacy (Art. 4 — wording softened by 2026/1744; verify)  |
| 2 Aug 2025 | General-purpose AI model obligations; governance; penalties framework               |
| July 2026  | Reg. (EU) 2026/1744 (AI Omnibus) in force                                           |
| 2 Aug 2026 | Commission enforcement powers over GPAI providers; most Art. 50 transparency duties |
| 2 Dec 2026 | Art. 50 machine-readable marking of synthetic content (per Omnibus)                 |
| 2 Dec 2027 | High-risk obligations for Annex III systems                                         |
| 2 Aug 2028 | High-risk obligations for Annex I (product-safety-embedded) systems                 |

Serious-incident reporting for high-risk systems (Art. 73: 15 days; 2 days for widespread
infringement or critical-infrastructure disruption; 10 days for death) applies with the
high-risk obligations.

## 6. GDPR Interplay

- A cyber incident touching personal data runs **two clocks**: NIS2/DORA/CRA to the cyber
  authority, GDPR Art. 33 (72 h) to the data protection authority. The reports differ in
  content and audience — draft both from one incident record.
- NIS2 Art. 35: where a NIS2 authority finds an infringement that may entail a personal data
  breach, it informs the data protection authority.
- Security of processing (GDPR Art. 32) is satisfied in practice by the same control set;
  document the mapping once.
- The **Digital Omnibus (data)** proposal of 19 Nov 2025 (single entry point, 96 h breach
  deadline) is **not adopted** as of 2026-10. Do not design around it: GDPR Art. 33 (72 h to the
  supervisory authority) and Art. 34 (data subjects, if high risk) apply unchanged.

## 7. The Unified Control Spine

One control set, mapped to every regime, with evidence produced by systems rather than
written for auditors:

| Control area                                                  | Satisfies                                         | Evidence produced by                           |
| ------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- |
| Governance: policy set approved by the board, yearly training | NIS2 20; DORA 5; AI Act 4; ISO 5.1, 7.2           | Board portal, LMS                              |
| Asset and supplier inventory with criticality                 | NIS2 21(2)(d)(i); DORA 8, 28 register; CRA 13(5)  | CMDB, register-of-information database, SBOMs  |
| Secure development lifecycle and vulnerability management     | NIS2 21(2)(e); CRA Annex I; DORA 9; AI Act 15     | CI pipeline: SAST, SCA, SBOM, signing          |
| Identity and access with MFA                                  | NIS2 21(2)(i)(j); DORA 9                          | IdP configuration export, access reviews       |
| Logging, detection, response                                  | NIS2 21(2)(b); DORA 10, 17; CRA Annex I (logging) | SIEM rule catalogue, case metrics              |
| Incident reporting workflow with clocks                       | NIS2 23; CRA 14; DORA 19; GDPR 33; AI Act 73      | Case tool timestamps, portal receipts          |
| Continuity and restore testing                                | NIS2 21(2)(c); DORA 11–12                         | Restore test logs                              |
| Testing and assurance                                         | NIS2 21(2)(f); DORA 24–27; CRA 32                 | Pen test / TLPT reports, conformity assessment |
| Cryptography and key management                               | NIS2 21(2)(h); CRA Annex I                        | CBOM, KMS policies                             |

## 8. Roadmap Template

| Horizon           | NIS2                                                                                 | CRA                                                                                           | DORA                                                                | AI Act                                                                        |
| ----------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Now (Q4 2026)** | Scope per entity; ReCyF or 2024/2690 gap analysis; board training; reporting runbook | **Reporting live since 11 Sep 2026**: SRP account, PSIRT on-call, CVD policy, `security.txt`  | Register of information quality; incident classification automation | Inventory AI systems; check Art. 5 and Art. 50 duties (marking by 2 Dec 2026) |
| **Next (2027)**   | Implement gaps; registration as soon as national law allows                          | SBOM per release; support periods; technical documentation; choose conformity route per class | TLPT readiness; exit plans for critical providers                   | High-risk classification; QMS; logging and human oversight before 2 Dec 2027  |
| **Later**         | Inspection readiness; KPIs per measure                                               | **11 Dec 2027**: CE marking for new placements                                                | Continuous testing                                                  | Annex I systems by 2 Aug 2028                                                 |
