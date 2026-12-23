# Compliance

_Read when a regulation, a standard or a customer audit has to be satisfied by the way you build, not by a document written afterwards._

> **This is engineering guidance, not legal advice.** Nothing here establishes whether an obligation applies to your product, organisation or market. Every date, clause and deadline was checked against a primary source on the date marked and is cited so you can re-check it — regulations are amended, application dates move, implementing acts change scope. **Confirm every obligation with qualified counsel before relying on it**, and re-verify anything going into a contract, a conformity declaration or a board paper. Where a fact could not be verified from a primary source, it says so.

## 1. The governing principle (L13)

**Compliance evidence is a by-product of the pipeline, never written afterwards.** The three-column model, and the only one that survives a second audit:

```
obligation  →  control  →  automatically-produced evidence
```

An **obligation** comes from outside — a regulation, a standard, a contract. A **control** is something your system does every time, without anyone remembering to. **Evidence** is what that control emits as a side effect of running.

**Any control whose evidence is a human writing a document will fail its second audit.** It passes the first because someone wrote the document in the fortnight before the auditor arrived; it fails the second because that person left, or was busy, or described a process that had since changed. A screenshot of a settings page proves what the page looked like on the day someone took a screenshot.

The test for any proposed control: **who produces the evidence, and would it exist if nobody were watching?** If the honest answer is "an engineer, on request", the control is not implemented — it is scheduled.

| Weak (evidence written)                               | Strong (evidence emitted)                                                                |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| "We review all changes" + a policy                    | Branch protection config in the repo + merge records naming both approvers (L9)          |
| "We know our components" + an SBOM made for the audit | SBOM at build, signed, attached to the digest, retrievable for any running artefact (L5) |
| "Only CI deploys to production" + a policy            | Admission control refusing unverified artefacts + the deployment ledger (L3, L9)         |

## 2. The EU Cyber Resilience Act

**Regulation (EU) 2024/2847.** Entered into force **10 December 2024** (_verified September 2026_, European Commission). Applies to **products with digital elements** placed on the EU market — hardware and software, consumer devices through business applications. Shipping software a customer installs can bring you into scope; a service you operate yourself may not. **That determination is counsel's, not yours.**

### 2.1 The timeline, and what is in force today

| Date                  | What applies                                                                           |
| --------------------- | -------------------------------------------------------------------------------------- |
| 10 December 2024      | Entry into force                                                                       |
| **11 September 2026** | **Reporting obligations apply to manufacturers** — _in force as of today_              |
| 11 December 2027      | Main obligations apply; open-source stewards' reporting obligations apply (Art. 24(3)) |

(_Verified September 2026_ against `digital-strategy.ec.europa.eu/en/policies/cra-reporting` and `/cyber-resilience-act`; the Commission cites Art. 71(2) for applicability.)

**Read the middle row again.** If you are a manufacturer in scope, reporting is live _now_. The main obligations — secure-by-design, vulnerability handling, conformity assessment, CE marking — are not, and you have until 11 December 2027.

### 2.2 The reporting obligations in full

Manufacturers must report **actively exploited vulnerabilities** and **severe incidents** affecting the security of the product, to the **CSIRT designated as coordinator in the Member State of the manufacturer's main establishment**, with **ENISA** informed simultaneously unless exceptional circumstances apply. Submission is via the **CRA Single Reporting Platform (SRP)**, established by ENISA under Art. 16 and operational from 11 September 2026.

| Report                                              | Deadline                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Early warning**                                   | Within **24 hours** of becoming aware                                           |
| **Full notification**                               | Within **72 hours**                                                             |
| **Final report — actively exploited vulnerability** | No later than **14 days after a corrective or mitigating measure is available** |
| **Final report — severe incident**                  | Within **one month** of the 72-hour notification                                |

(_Verified September 2026_, Commission CRA reporting page, citing Art. 14 and Art. 16.)

These deadlines cannot be met by a process invented during the incident. **The reporting runbook is a release artefact** (L12, L16): it names the CSIRT and the SRP account, and it is exercised — the first time you use the platform must not be during a real event.

### 2.3 Product classes and conformity assessment

Four categories, technical descriptions set out in **Commission Implementing Regulation (EU) 2025/2392** (_verified September 2026_, Commission CRA summary): **default** — self-assessment (internal control), third-party assessment, or a European cybersecurity certification scheme where available; **important class I** (Annex III) — self-assessment **only if** harmonised standards, common specifications or a certification scheme are applied, otherwise third-party; **important class II** (Annex III) and **critical** (Annex IV) — third-party assessment by a notified body, or a certification scheme. Free and open-source manufacturers may self-assess important-class products where the technical documentation is public.

### 2.4 Manufacturer obligations that change how you build

- **Secure by design** — Annex I Part I sets essential requirements for the product's properties; it must be designed, developed and produced in accordance with them. **Security updates** free of charge, and a secure-by-default configuration.
- **Vulnerability handling throughout the support period** — Annex I Part II, covering the product _and its components_.
- **SBOM** — Annex I Part II requires manufacturers to identify and document components, including by drawing up a software bill of materials in a commonly used machine-readable format covering at least the top-level dependencies. **The verbatim Annex text could not be retrieved from a primary source in this session — read Annex I Part II before writing policy to it.**
- **Support period** — **no less than five years** unless the product's lifetime is shorter, and longer where longer use is reasonably expected (industrial control systems, routers, operating systems). The end date, month and year, must be clear at the time of purchase (_verified September 2026_, Art. 13(8) and recitals). Plus **technical documentation** (Annex VII).

**Open-source stewards** get a distinct, lighter approach, and their reporting obligations begin **11 December 2027**, not 2026. If you maintain a project used commercially, that is the date to hold.

### 2.5 CRA obligation → pipeline artefact

The most useful table in this file. Each row is either an obligation you already satisfy mechanically, or a gap you can now see.

| CRA obligation                                     | Control                                                                      | Evidence the pipeline emits                                                  |
| -------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Document components (Annex I Pt II)                | SBOM at build, signed, attached to the digest (L5)                           | SBOM attestation, retrievable per running digest (`supply-chain.md` §4.3)    |
| Product not tampered with between build and market | Reproducible build with attested provenance; admission verification (L3, L4) | SLSA provenance attestation + admission-check logs                           |
| Handle vulnerabilities effectively                 | Reachability triage with severity→SLA; VEX per decision                      | Triage record, SLA attainment, VEX documents (`supply-chain.md` §6)          |
| Provide security updates                           | Release cadence and patch SLA per risk class                                 | The deployment ledger (L9): digest, environment, time                        |
| Report actively exploited vulnerabilities          | Reporting runbook wired into the security-incident path (`security.md` §9)   | Incident record timestamped against the 24h/72h/14-day clocks                |
| Declare and honour a support period                | Support and EOL dates declared before first release (**L16**)                | The declaration in the release record and the product page                   |
| Secure by design (Annex I Pt I)                    | Threat model at Design; ASVS level from data classification                  | Threat model with owned accepted risks; ASVS record (`security.md` §3–4)     |
| Technical documentation (Annex VII)                | Assembled per release from the artefacts above                               | Release bundle: spec, design record, SBOM, provenance, test and scan results |

A team already satisfying L3, L4, L5, L9, L13 and L16 covers most of the CRA's evidence burden as a side effect. That is this skill's entire argument, in one table.

## 3. The EU AI Act

Verify this timetable before quoting it — it has already moved once, and recently.

**Regulation (EU) 2024/1689**, in force 1 August 2024. The **AI Omnibus**, proposed within the digital omnibus package on **19 November 2025**, reached political agreement on **7 May 2026** and **entered into force on 27 July 2026**, postponing the high-risk deadlines (_verified September 2026_, `digital-strategy.ec.europa.eu/en/news/ai-omnibus-enters-force` and the Commission's AI Act Service Desk timeline).

| Date                | Applies                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 2 February 2025     | Prohibited practices (Art. 5); AI literacy                                                                       |
| 2 August 2025       | General-purpose AI model obligations; governance structures                                                      |
| **2 August 2026**   | The majority of the Act; **transparency obligations (Art. 50)** — _in force as of today_                         |
| 2 December 2026     | New prohibitions (non-consensual deepfakes, CSAM); transitional deadline for certain synthetic-content providers |
| 2 August 2027       | Member States' AI regulatory sandboxes operational                                                               |
| **2 December 2027** | **High-risk systems in Annex III** (postponed from 2 August 2026)                                                |
| **2 August 2028**   | **High-risk AI embedded in Annex I regulated products** (postponed from 2 August 2027)                           |

**Risk tiers**: unacceptable (prohibited), high-risk (Annex III standalone; Annex I embedded in regulated products), limited-risk (transparency obligations), minimal. A billing platform is unlikely to be high-risk unless it decides access to essential private services — creditworthiness assessment is the example to put to counsel.

**If your product is high-risk**, engineering owes four artefacts the life cycle can already produce: **technical documentation** (design, data, evaluation, known limitations — a release bundle, not a Word file); **logging** — automatic event recording across the system's lifetime, a retention and observability decision taken at the Design gate; **human oversight** — designed so a person can intervene, which is a requirement (`sdd-expert`) and a tested behaviour (`tdd-expert`), not a policy statement; and **post-market monitoring** — Phase 7 → Phase 8 with an obligation attached.

**Do not conflate this with using AI to build software.** Shipping a product that _contains_ AI is this section; using coding agents to _build_ ordinary software is `ai-in-sdlc.md`, and the AI Act has nothing to say about it.

## 4. ISO/IEC 27001 and SOC 2

Both are management-system assurance, not product assurance. Neither says your software is secure; both say you run a process.

**ISO/IEC 27001:2022** — _Information security, cybersecurity and privacy protection — Information security management systems — Requirements_, third edition, **25 October 2022**, with **Amd 1:2024** on climate action (_verified September 2026_, ISO). Controls are elaborated in **ISO/IEC 27002:2022** (15 February 2022), whose secure-development controls include **8.25 Secure development life cycle** and **8.28 Secure coding** (identifiers corroborated by multiple secondary sources; **the ISO text is paywalled and was not read directly — confirm against the standard**).

**SOC 2** — AICPA's **2017 Trust Services Criteria (With Revised Points of Focus — 2022)**, across Security, Availability, Processing Integrity, Confidentiality and Privacy; the report description follows the **2018 SOC 2 Description Criteria (With Revised Implementation Guidance — 2022)** (_verified September 2026_, AICPA & CIMA).

**What both demand of engineering**, satisfied from the pipeline:

| Demand                                           | Pipeline evidence                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Change management — authorised, tested, approved | Merge records with approvers, CI run IDs, the deployment ledger (L9). Never a change-advisory-board minute. |
| Access control — least privilege, reviewed       | IaC-defined access; the review is a diff against the previous state                                         |
| Secure development                               | Threat model, scan results, ASVS record per release (`security.md`)                                         |
| Supplier management                              | The SBOM and the dependency policy (`supply-chain.md` §4–5)                                                 |
| Logging, monitoring, environment separation      | Alert definitions in code; the L12 service record; L10 — the config diff _is_ the evidence                  |

**Where they honestly differ.** ISO 27001 certifies a **management system** against a fixed standard, with a defined scope, a Statement of Applicability and surveillance audits. SOC 2 is an **attestation report** by a CPA firm on controls _you_ defined against the Trust Services Criteria: Type I is a point in time, Type II covers a period, usually 3–12 months. The engineering consequence: **Type II samples across the whole period**, so a control enabled the week before the window closed will fail. ISO's cycle is more forgiving of a late start and less forgiving of a scope you cannot defend.

## 5. Regulated sectors

One paragraph each. These are **not skills you improvise**: each restructures the life cycle, each imposes independence requirements, and each has a tool-qualification regime that turns "we use a scanner" into a claim you must substantiate. If a product falls under one, bring in someone who has certified under it. Verify each designation — several are mid-revision.

**IEC 62304 — medical device software.** Currently **IEC 62304:2006/AMD1:2015**, consolidated edition 1.1, 26 June 2015 (_verified September 2026_, IEC webstore; a second edition is in development — check its status). Software gets a safety class A, B or C by the severity of harm a failure could cause, and the class sets which activities are mandatory. What changes: a documented development plan, requirement-to-test traceability to unit level at higher classes, formal problem resolution, and **SOUP** handling that makes your SBOM a regulatory artefact.

**DO-178C — airborne systems.** _Software Considerations in Airborne Systems and Equipment Certification_, RTCA 2011; EUROCAE equivalent ED-12C; supplements **DO-330** (tool qualification), **DO-331** (model-based), **DO-332** (object-oriented), **DO-333** (formal methods) (_verified September 2026_, RTCA). Design Assurance Levels run A to E by failure-condition severity (**DAL levels are widely documented but were not confirmed from the standard text here — verify**). What changes: objectives scale with DAL, verification independence is mandatory at higher levels, structural coverage runs to MC/DC at DAL A, and **any tool that could mask an error must itself be qualified**.

**ISO 26262 — road vehicles, functional safety.** Second edition, 2018; **Part 6** is software-level product development, **Part 9** ASIL-oriented analyses (_verified September 2026_, ISO). Hazards get an ASIL (QM, A–D) from severity, exposure and controllability, and the ASIL sets method requirements. What changes: a safety case as a first-class deliverable, effectively mandatory per-ASIL method tables, freedom-from-interference arguments for mixed criticality, and confidence in the use of software tools.

**EN 50716 — railway applications.** **EN 50716:2023**, the CENELEC railway software standard, consolidating requirements previously split across EN 50128 and EN 50657 (**the supersession relationship was not confirmable from a primary standards-body page here — verify with CENELEC or your assessor**). SILs run 0 to 4. What changes: role independence (designer, verifier, validator, assessor are distinct competent people), configuration management extended to every artefact including tools, and a per-SIL justification for each technique selected or omitted.

**The common shape**: traceability deepens, verification independence becomes mandatory, tools must be qualified, configuration management covers the toolchain. L1, L4 and L9 are the _floor_ these regimes build on.

## 6. The audit

Preparing in a week rather than a quarter is a design property, not a heroics property.

**The evidence index** makes it possible: one file in the repository, one row per obligation — reference, control, **where the evidence lives as a query or a link, not an attachment**, and owner. Auditors do not want documents; they want to pick a sample and see it. An index pointing at a live query beats a folder of 400 PDFs: the folder is a snapshot, the query is the system.

**Sampling is what to design for.** An auditor picks 25 production changes and asks of each: who approved it, what tested it, when was it deployed, could it be rolled back. If a human must reconstruct that, you will spend a month; if it is a join across the merge record, the CI run and the deployment ledger (L9), an afternoon. **Design the ledger for the sample.**

**What auditors actually ask for**, roughly in order: production changes in the period with approvals · the production access list and its review · evidence that only the pipeline deploys · the vulnerability queue with ages against your stated SLA · onboarding and offboarding records · incident records with timelines · subprocessors and suppliers · backup _restore_ evidence · documented exceptions with who accepted each.

**Two failure modes.** A **control you claimed but never ran** is worse than one never claimed — it becomes a finding about your control environment, not a gap. And **evidence that contradicts itself**: the policy says two approvers, the repository config says one. Audit yourself against the index quarterly, on a sample.

## 7. Data protection in the life cycle

**Regulation (EU) 2016/679 (GDPR)**, with the article titles and the deadline verified against the EUR-Lex consolidated text (_verified September 2026_):

| Life-cycle point | Obligation                                                                                                                                                                                                            | What engineering produces                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Intake           | **Art. 30** Records of processing activities                                                                                                                                                                          | Service record naming data categories, purposes, retention, recipients — generated from the service catalogue, not maintained separately |
| Specify / Design | **Art. 25** Data protection by design and by default; **Art. 35** DPIA where processing is high risk                                                                                                                  | Data minimisation as a requirement with a test; the DPIA triggered by the Intake classification, not by memory                           |
| Design / Build   | **Art. 32** Security of processing                                                                                                                                                                                    | The controls in `security.md`, evidenced as in §1                                                                                        |
| Operate          | **Art. 33** — notify the supervisory authority "without undue delay and, where feasible, **not later than 72 hours** after having become aware"; **Art. 34** — communicate to the data subject where the risk is high | Security-incident path with a _personal-data_ determination step and its own clock (`security.md` §9)                                    |
| **Retire (L16)** | Retention limits; erasure                                                                                                                                                                                             | Disposal record: data deleted per policy, backups aged out, credentials revoked — deletion _verified_, not assumed                       |

**Two clocks, one incident.** A personal-data breach in a CRA-regulated product can run the GDPR 72-hour clock and the CRA 24-hour clock at once, to different authorities, on different thresholds. The runbook says which clocks an incident starts and who decides. Deciding during the incident is how one gets missed.

**Retire is where compliance is actually lost.** Everyone builds the create path; almost nobody tests the delete path. An erasure request you cannot honour because the data sits in a backup nobody can selectively purge is a finding you designed in at the Design gate, years earlier.

## 8. The compliance matrix

Maintain it as `assets/COMPLIANCE-MATRIX.template.csv`, in the repository, versioned and reviewed like code. Columns: `obligation_id, source, obligation, control, control_owner, evidence_query, evidence_type, risk_class, last_verified`. Worked rows for the invoice service (`last_verified` 2026-09-12 throughout):

| obligation_id | source                           | obligation                                                               | control                                                              | evidence_query                                        |
| ------------- | -------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------- |
| CRA-14-EW     | Reg (EU) 2024/2847 Art. 14       | Early warning to CSIRT within 24h of an actively exploited vulnerability | Security-incident path triggers the CRA runbook; timestamps recorded | `incidents.query(type=security, cra_reportable=true)` |
| CRA-AI2-SBOM  | Reg (EU) 2024/2847 Annex I Pt II | Document components, including an SBOM                                   | SBOM at build, signed, attached to digest (L5)                       | `registry.referrers(digest).sbom`                     |
| CRA-13-8      | Reg (EU) 2024/2847 Art. 13(8)    | Declare a support period ≥5 years unless lifetime is shorter             | Support and EOL dates declared before first release (L16)            | `service_catalog.invoice_svc.eol`                     |
| SOC2-CC8.1    | AICPA TSC 2017 (rev. 2022)       | Changes authorised, designed, tested, approved                           | Branch protection + two approvers; CI the only deploy path (L3)      | `deploy_ledger.join(merge_records).period(Q3)`        |
| GDPR-33       | Reg (EU) 2016/679 Art. 33        | Notify the supervisory authority within 72h                              | Personal-data determination step in the security-incident path       | `incidents.query(personal_data=true).notification_ts` |

**Two rules.** An `evidence_query` that is a person's name is not an evidence query — rewrite the control. And `last_verified` older than two quarters means the row is a claim, not a control: re-run the query and see whether it still returns anything.

Related: `supply-chain.md` (SBOM, provenance, vulnerability SLA — most of the CRA evidence), `security.md` (the controls this file evidences, and the security-incident path), `govern.md` (who owns an obligation and who accepts a risk), `operate-learn.md` (incident records and post-incident change), `ai-in-sdlc.md` (building _with_ AI — a different question from shipping AI), `metrics.md` (SLA attainment as a measured number).
