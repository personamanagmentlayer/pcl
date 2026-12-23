---
name: gdpr-expert
version: 2.0.0
description: >-
  Applies the GDPR (RGPD) and French CNIL practice to real systems: lawful bases, ROPA, DPIA,
  data subject requests, breach notification, processors, transfers, retention, cookies, and
  privacy-by-design engineering (purpose binding, pseudonymisation, consent ledger, DSAR
  automation), including AI and personal data. Use when the user mentions GDPR, RGPD, CNIL,
  EDPB, DPO, personal data, consent, cookie banner, trackers, legitimate interest, ROPA, DPIA,
  AIPD, DSAR, right to erasure, data breach 72 hours, DPA, Art. 28, sub-processor, SCC, Data
  Privacy Framework, TIA, retention, pseudonymisation, anonymisation, AI training data,
  Digital Omnibus, Data Act or DSA overlap, or when the task involves designing, reviewing
  or documenting processing of personal data. Use it even when privacy is not named but
  user data is collected, shared, profiled or kept.
category: security
license: Apache-2.0
tags:
  [
    gdpr,
    rgpd,
    cnil,
    edpb,
    privacy,
    data-protection,
    consent,
    cookies,
    dpia,
    dsar,
    international-transfers,
    privacy-by-design,
    ai-privacy,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, pip:*, sqlite3:*, psql:*, jq:*, curl:*, git:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# GDPR Expert

GDPR compliance is usually lost in the code, not in the policy: a purpose nobody can trace to
a column, a deletion that never reaches the analytics copy, a consent banner whose "refuse"
costs three clicks, a vendor SDK that ships identifiers abroad. Documents such as the ROPA and
the DPIA only protect anyone when they are **derived from, and enforced by, the system** —
purposes bound to data in code, retention executed by jobs, rights served by automation.

| Standards baseline (2026-10) | Version used here                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regulation                   | GDPR (EU) 2016/679 — **unchanged**; France: loi Informatique et Libertés (as amended)                                                                                                                                                                                                                                                                                                           |
| Trackers                     | ePrivacy Directive Art. 5(3) / art. 82 loi I&L; **CNIL guidelines and recommendation on cookies (2020, amended by deliberation 2025-131 — optional multi-device consent; consolidated Jan 2026)**                                                                                                                                                                                               |
| EDPB texts                   | Guidelines 05/2020 consent · 07/2020 controller/processor · 01/2022 right of access (v2) · 9/2022 breach notification · **01/2025 pseudonymisation** (adopted Jan 2025 for consultation) · **02/2026 anonymisation (draft, consultation to 30 Oct 2026)** · 3/2025 DSA–GDPR interplay · **03/2026 web scraping for generative AI (July 2026, consultation)** · **Opinion 28/2024 on AI models** |
| Case law to know             | CJEU C-252/21 _Meta v Bundeskartellamt_ (2023) · C-203/22 _Dun & Bradstreet Austria_ (2025) · C-413/23 P _EDPS v SRB_ (Sept 2025, relative notion of personal data)                                                                                                                                                                                                                             |
| Transfers                    | SCCs Decision (EU) 2021/914 · EU-US DPF adequacy (2023) upheld by General Court in _Latombe_ (T-553/23, Sept 2025) — **appeal C-703/25 P pending**                                                                                                                                                                                                                                              |
| Enforcement procedure        | Regulation (EU) 2025/2518 on cross-border GDPR enforcement — applies from **2 April 2027**                                                                                                                                                                                                                                                                                                      |
| Reform                       | **Digital Omnibus** (proposal 19 Nov 2025: personal-data definition, cookies into GDPR, 96 h breach deadline) — **not adopted as of 2026-10**                                                                                                                                                                                                                                                   |
| Adjacent                     | AI Act (as amended by Reg. (EU) 2026/1744) · DSA · Data Act (applicable since 12 Sept 2025)                                                                                                                                                                                                                                                                                                     |

## Core Concepts

### Roles Decide Obligations

| Role                            | Test                                                                                              | Consequence                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Controller**                  | Determines purposes and essential means                                                           | All principles, lawful basis, ROPA, DPIA, rights, breach notification to SA                           |
| **Joint controllers** (Art. 26) | Jointly determine purposes/means (e.g. a site embedding a social plug-in for the collection step) | Arrangement allocating responsibilities; data subjects can act against either                         |
| **Processor** (Art. 28)         | Processes on documented instructions only                                                         | Art. 28(3) contract, security, sub-processor approval, assist controller, breach notice to controller |

A SaaS vendor is usually a processor for customer data and a controller for its own billing,
product analytics and marketing. Map both; they have different lawful bases and retention.

### Personal Data Is Relative — but Not for You

_EDPS v SRB_ (Sept 2025) confirmed that pseudonymised data may not be personal data **for a
recipient** with no means reasonably likely to re-identify, while remaining personal data for the
controller holding the key; and the controller's transparency duties are assessed from its own
perspective at collection. The EDPB's draft anonymisation guidelines (02/2026) adopt the same
relative approach. Practical rule: pseudonymisation reduces risk and can change a recipient's
position, but it never takes **your** processing out of the GDPR.

### Principles as Engineering Requirements (Art. 5)

| Principle                          | Engineering requirement                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Lawfulness, fairness, transparency | Every data flow traces to a ROPA entry with a lawful basis; notices generated from the ROPA           |
| Purpose limitation                 | Purpose tag on data and on every access path; access denied when the caller's purpose is not declared |
| Data minimisation                  | Schema review gates; optional fields really optional; no "collect now, decide later"                  |
| Accuracy                           | Self-service rectification; propagation to copies                                                     |
| Storage limitation                 | TTL per purpose executed by jobs, including backups' expiry, logs and analytics copies                |
| Integrity & confidentiality        | Art. 32 controls proportionate to risk (encryption, access control, logging, pseudonymisation)        |
| Accountability                     | Evidence: ROPA, DPIAs, LIAs, consent proofs, DSAR log, breach register, processor contracts           |

## Lawful Bases: Choose Once, Per Purpose

The basis is fixed per purpose **before** processing starts and cannot be swapped later when one
fails (e.g. falling back to legitimate interest after consent is withdrawn).

| Basis                            | Use when                                                                                                                              | Not when                                                                                  | Consequence in the system                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Consent** 6(1)(a)              | Genuinely optional processing: marketing e-mail, non-essential trackers, optional profiling                                           | Imbalance of power (employees, public authorities), or the service cannot work without it | Granular, unbundled, provable, withdrawable as easily as given; processing stops on withdrawal     |
| **Contract** 6(1)(b)             | Objectively **necessary** to deliver what the data subject asked for (delivery address, payment)                                      | Personalised ads, analytics, "service improvement" (_Meta_, C-252/21)                     | Scope limited to what the contract needs                                                           |
| **Legal obligation** 6(1)(c)     | EU/Member-State law requires it (invoices, AML/KYC, payroll declarations)                                                             | A contractual or foreign-law "obligation"                                                 | Retention dictated by the law                                                                      |
| **Vital interests** 6(1)(d)      | Life-or-death, no other basis available                                                                                               | Routine health processing                                                                 | Rare                                                                                               |
| **Public task** 6(1)(e)          | Public authorities and bodies with a legal mission                                                                                    | Private companies' commercial choices                                                     | Right to object applies                                                                            |
| **Legitimate interests** 6(1)(f) | Fraud prevention, network security, B2B prospecting, some analytics — after a documented 3-step test (interest, necessity, balancing) | Overrides reasonable expectations; intrusive tracking; children                           | Legitimate-interest assessment (LIA) on file; easy right to object (absolute for direct marketing) |

Special categories (Art. 9: health, biometric for identification, etc.) need an Art. 9(2)
condition **in addition**; criminal-offence data (Art. 10) needs a legal basis in Union or
Member-State law.

## Records of Processing (Art. 30)

Maintain the ROPA **as data** (YAML/JSON in a repository or a GRC tool with an API), one entry per
purpose, and generate the privacy notice, Art. 15 information and DSAR connector list from it.
The "fewer than 250 employees" exemption rarely applies: it lapses for non-occasional processing,
risky processing or special categories. Template: [TEMPLATES.md](references/TEMPLATES.md#ropa-entry).

## DPIA: When It Is Mandatory (Art. 35)

Run the DPIA **before** processing, and repeat on significant change.

| EDPB criterion (WP248 rev.01)                                    | Example                                                              |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1. Evaluation or scoring, incl. profiling and prediction         | Credit scoring, churn prediction on users                            |
| 2. Automated decision with legal or similarly significant effect | Automatic loan refusal, automated hiring filter                      |
| 3. Systematic monitoring                                         | Employee monitoring, CCTV of public areas, tracking across sites     |
| 4. Sensitive or highly personal data                             | Health, biometrics, location, communications content, financial data |
| 5. Large scale                                                   | Millions of users, a whole region, long durations                    |
| 6. Matching or combining datasets                                | Enriching CRM with third-party data, cross-service profiles          |
| 7. Vulnerable data subjects                                      | Children, employees, patients, asylum seekers                        |
| 8. Innovative use or new technology                              | AI systems, biometrics, connected devices                            |
| 9. Prevents exercising a right or using a service                | Blocklists, eligibility checks                                       |

Two or more criteria → a DPIA is presumed necessary. The **CNIL list** (deliberation 2018-327)
makes it mandatory for, among others, constant monitoring of employee activity, HR profiling,
whistle-blowing schemes, health data processed by care establishments, and large-scale location
data; the CNIL also publishes a list of processing types exempted. If high residual risk remains
after mitigation, **prior consultation** of the CNIL (Art. 36) is required. Outline:
[TEMPLATES.md](references/TEMPLATES.md#dpia-outline).

## Data Subject Requests

| Item                  | Rule                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deadline              | **One month** from receipt (same date next month, rolled to next working day); **+2 months** if complex or numerous, telling the person why **within the first month** (Art. 12(3)) |
| Cost                  | Free; a reasonable fee or refusal only for manifestly unfounded or excessive requests — the controller bears the burden of proof                                                    |
| Identity              | Proportionate: an authenticated session is usually enough; ask only for what is necessary to match the account; a blanket ID-card copy is disproportionate (CNIL)                   |
| Access (Art. 15)      | Copy of the data **plus** purposes, categories, recipients, retention, source, rights, and meaningful information on automated decision logic (_Dun & Bradstreet_, C-203/22)        |
| Erasure (Art. 17)     | Erase unless an Art. 17(3) exception applies (legal obligation, legal claims…); restrict what is held; notify recipients (Art. 19)                                                  |
| Portability (Art. 20) | Data provided by the person, processed by consent or contract and by automated means, in a structured machine-readable format                                                       |
| Objection (Art. 21)   | Direct marketing: absolute, immediate. Otherwise stop unless compelling legitimate grounds                                                                                          |

Automate the fan-out across every system in the ROPA and keep a request log as evidence. A
tested orchestrator (deadline computation, proportionate verification, export package with
manifest, erasure with legal holds, Art. 19 notification, structured audit events) is in
[ENGINEERING_PATTERNS.md](references/ENGINEERING_PATTERNS.md#dsar-orchestrator); response
letters in [TEMPLATES.md](references/TEMPLATES.md#dsar-responses).

## Personal Data Breaches (Art. 33/34)

- **72 hours** from awareness to notify the supervisory authority (CNIL online service), unless
  the breach is unlikely to result in a risk; notify in phases if facts are incomplete; explain any
  delay. The Digital Omnibus proposal for 96 h is **not law**.
- **Data subjects** without undue delay when the risk is **high** (Art. 34) — the CNIL fined Free
  Mobile €27M and Free €15M (Jan 2026) after a 2024 intrusion, partly for insufficient
  communication to affected subscribers.
- **Processors** notify the controller without undue delay — put an hour figure in the DPA.
- **Internal breach register** (Art. 33(5)) for every breach, notified or not, with the reasoning.
- Availability breaches count: ransomware without usable backups is a personal data breach.

Run the technical response under your incident-response plan (NIST SP 800-61r3): contain, preserve
evidence, and log the awareness timestamp — the 72 h clock starts there, not at root cause.
Register template: [TEMPLATES.md](references/TEMPLATES.md#breach-register).

## Processors and Sub-Processors (Art. 28)

The Art. 28(3) contract must cover: instructions only; confidentiality of personnel; Art. 32
security; sub-processor authorisation (specific or general with notice and right to object) and
flow-down; assistance with rights and DPIAs; deletion or return at end; information and audits.
Vet before signing (security evidence such as a SOC 2 Type II report or ISO/IEC 27001:2022
certificate — read the scope, exceptions and complementary user entity controls, not just the
opinion), keep the sub-processor list current, and remember the CNIL now sanctions processors directly for
security failures and processing beyond instructions.

## International Transfers

```text
Is it a transfer? (data made available to an importer in a third country, incl. remote access)
 └─ no  → GDPR still applies; check foreign-law access risk anyway (CLOUD Act exposure)
 └─ yes → Adequacy decision covering the importer?  (UK, Switzerland, Japan, Korea…;
          US only for DPF-certified organisations — check the DPF list)
           └─ yes → document it; keep contractual fallback (see DPF risk below)
           └─ no  → Art. 46 tool: SCCs 2021/914 (module 1 C2C, 2 C2P, 3 P2P, 4 P2C) or BCRs
                    + Transfer Impact Assessment (CNIL AITD guide, final Jan 2025;
                      EDPB Recommendations 01/2020) + supplementary measures
                    → still not adequate? → do not transfer, or Art. 49 derogation (occasional only)
```

**DPF risk (2026-10)**: the adequacy decision remains in force; the General Court upheld it
(_Latombe_, Sept 2025), the appeal (C-703/25 P) is pending, and after the US Supreme Court's
_Trump v. Slaughter_ ruling on FTC independence the EDPB asked the Commission (31 July 2026) to
assess its impact while noyb announced a new challenge. Rely on DPF where certified, but sign
SCCs as a fallback and keep an exit plan for critical US processors.

## Cookies and Trackers: French Practice

The CNIL is the EU's most active enforcer here (2025: 21 organisations sanctioned on trackers,
including **€325M** against Google and **€150M** against Shein; 83 sanctions totalling about
**€487M** overall).

| Rule (CNIL guidelines and recommendation, consolidated Jan 2026) | Implementation                                                                                                                                                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent **before** any non-exempt tracker is read or written     | Tags blocked until consent; test with an empty profile and a network log                                                                                                                 |
| **Refusing is as easy as accepting**                             | "Tout refuser" at the same level, size and prominence as "Tout accepter" on the first layer; closing the banner = refusal                                                                |
| Continuing to browse is not consent                              | No implicit consent, no pre-ticked purposes                                                                                                                                              |
| Granular, informed                                               | Purposes and the list of controllers/vendors accessible from the first layer                                                                                                             |
| Withdrawal as easy as consent                                    | Persistent link or icon to reopen the CMP on every page                                                                                                                                  |
| Remember the choice                                              | Keeping the choice (consent **and** refusal) for 6 months is CNIL good practice; renew consent at reasonable intervals                                                                   |
| Exempt audience-measurement lifetime                             | Tracker lifetime limited (13 months given as the reference), not extended on revisit; data kept ≤ 25 months                                                                              |
| Multi-device consent (optional, since Dec 2025)                  | Choices bound to the user account apply on every logged-in device; refusal and withdrawal have the same scope; tell users the scope first; send the CMP a technical ID, never the e-mail |
| Exempt trackers                                                  | Strictly necessary (session, cart, load balancing, security, consent storage) and audience measurement meeting CNIL conditions                                                           |

## Privacy by Design: Patterns That Work

Article 25 is an engineering requirement. Three patterns carry most of the weight; full, tested
code is in [ENGINEERING_PATTERNS.md](references/ENGINEERING_PATTERNS.md).

**Purpose binding in code** — every read of personal data declares a purpose that must exist in
the ROPA for that data category; anything else is denied and logged:

```python
import logging
from functools import wraps

audit = logging.getLogger("privacy.audit")      # structured audit pipeline, not print()

ROPA = {  # generated from the ROPA repository at build time
    "order_fulfilment": {"categories": {"identity", "contact", "address"}},
    "fraud_prevention": {"categories": {"identity", "payment_metadata", "device"}},
}

class PurposeViolation(PermissionError):
    """Raised when code reads personal data for an undeclared purpose."""

def requires_purpose(*categories: str):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, purpose: str, **kwargs):
            allowed = ROPA.get(purpose, {}).get("categories", set())
            missing = set(categories) - allowed
            if missing:
                audit.warning("purpose_denied", extra={"fn": fn.__qualname__, "purpose": purpose,
                                                       "missing": sorted(missing)})
                raise PurposeViolation(f"{purpose!r} not declared for {sorted(missing)}")
            audit.info("purpose_access", extra={"fn": fn.__qualname__, "purpose": purpose})
            return fn(*args, **kwargs)
        return wrapper
    return decorator

CUSTOMERS = {"c_42": {"name": "Élodie Martin", "address": "12 rue Mercière, 69002 Lyon",
                    "email": "e.martin@example.fr", "birth_date": "1990-04-02"}}

@requires_purpose("identity", "address")
def shipping_label(customer_id: str) -> dict:
    c = CUSTOMERS[customer_id]
    return {"name": c["name"], "address": c["address"]}   # only what this purpose needs

shipping_label("c_42", purpose="order_fulfilment")      # allowed, audited
# shipping_label("c_42", purpose="marketing")           # PurposeViolation, audited
```

**Consent ledger** — purposes are versioned (hash of the exact wording shown), events are
append-only and hash-chained, and a grant is valid only if it post-dates the last _material_
change of wording; the ledger returns the proof required by Art. 7(1). Withdrawal is one event,
effective immediately for every downstream consumer reading `may_process()`.

**Pseudonymisation with domains** (EDPB Guidelines 01/2025) — keyed HMAC with a secret held in
a KMS, a separate key per **pseudonymisation domain** (analytics, research, a given recipient) so
datasets cannot be joined across domains, and the re-identification table stored apart under
stricter access. Hashing an e-mail without a secret key is not pseudonymisation: it is reversible
by dictionary.

Also in the reference: retention enforcement jobs (including derived copies), minimisation
checks in CI, and logging personal data safely.

## AI and Personal Data

| Question                                 | Position (EDPB Opinion 28/2024; CNIL recommendations finalised July 2025)                                                                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is a trained model personal data?        | Not automatically anonymous: it is anonymous only if the likelihood of extracting training data (directly or through queries) is insignificant — assess and document case by case                                                       |
| Lawful basis for training and deployment | Legitimate interest is possible with a rigorous 3-step test and mitigations (exclusion of sensitive sources, opt-out, output filters); consent rarely workable at scale                                                                 |
| Web scraping                             | Define collection criteria up front, exclude sites that object (robots.txt, CAPTCHA) — absence of robots.txt is not consent — filter special categories, publish source and crawler information (EDPB Guidelines 03/2026, consultation) |
| Unlawfully developed model               | Can taint deployment unless the model was effectively anonymised; deployers must check provenance                                                                                                                                       |
| Data subject rights                      | Must be workable at dataset and, where feasible, model level (filters, retraining cycles); document limits                                                                                                                              |
| DPIA                                     | Almost always (innovative technology + scale + often profiling)                                                                                                                                                                         |

Interplay with the AI Act: a high-risk deployer's **FRIA** (Art. 27) complements, not replaces,
the DPIA — run them together. Annex III high-risk obligations apply from 2 Dec 2027 under the AI
Omnibus; Art. 50 transparency (marking of AI-generated content) applies from 2 Dec 2026
(Regulation (EU) 2026/1744).
The Digital Omnibus would add an explicit legitimate-interest provision for AI training: still a
**proposal**. Securing the AI system itself (prompt injection, training-data and output
leakage): [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/).

## Interplay With Other EU Laws

| Law                                      | Overlap with GDPR                                                                | Practical note                                                                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI Act**                               | Training data, bias detection with special categories (Art. 10(5)), FRIA vs DPIA | GDPR applies in full alongside                                                                                                                                   |
| **DSA**                                  | Ads based on profiling, minors, dark patterns, recommender transparency          | EDPB Guidelines 3/2025 on DSA–GDPR interplay                                                                                                                     |
| **Data Act** (since 12 Sept 2025)        | Access/sharing of IoT product data incl. personal data                           | GDPR prevails on conflict; access-by-design for products placed on market from 12 Sept 2026                                                                      |
| **NIS2 / DORA / CRA**                    | One incident, several notifications                                              | Coordinate clocks: one awareness timestamp, one fact base; GDPR 72 h, NIS2 24 h/72 h/1 month, DORA 4 h after classification (≤ 24 h)/72 h/1 month, CRA 24 h/72 h |
| **ePrivacy**                             | Trackers and electronic marketing                                                | Consent rules above; Digital Omnibus would move cookies into GDPR (proposal)                                                                                     |
| **GDPR Procedural Regulation 2025/2518** | Cross-border complaints, right to be heard                                       | Applies from 2 April 2027                                                                                                                                        |

## Best Practices

- **Keep the ROPA as code and generate from it** — notices, DSAR connectors, retention jobs and
  purpose allow-lists; a hand-written ROPA drifts within months.
- **Decide the lawful basis per purpose before building**, and record the LIA or consent design in
  the design review; retrofitting a basis is how sanctions start.
- **Make refusal and withdrawal as easy as consent**, then prove it with automated UI tests.
- **Erase everywhere or restrict explicitly** — replicas, warehouses, search indices, caches,
  logs, processors; backups expire on schedule rather than being edited.
- **Pseudonymise early in pipelines** with domain-separated keys; give analysts pseudonymised data
  by default.
- **Treat processors as part of your attack surface** — security due diligence, breach clauses
  with hours, sub-processor change monitoring.
- **Rehearse the 72-hour clock** with the incident-response team twice a year.

## Anti-Patterns

- **"Legitimate interest" as a default** without a written balancing test — the CNIL routinely
  rejects it for tracking and profiling.
- **Contract as the basis for ads or analytics** — rejected by the CJEU in _Meta_.
- **Cookie walls and asymmetric banners** — the most sanctioned pattern in France.
- **Consent records without the wording version** — you cannot prove what was consented to.
- **Audit trails via `print()` or plain log lines** — no integrity, no retention control; use a
  structured, access-controlled audit pipeline.
- **Unsalted hashes called "anonymised"** — e-mails and phone numbers are trivially re-identified.
- **Copy of an ID card for every DSAR** — disproportionate and itself a data-protection risk.
- **Treating the Digital Omnibus as law** — current GDPR (72 h, cookies under ePrivacy) applies
  until a text is adopted and in force.
- **Assuming DPF is permanent** — keep SCCs and an exit plan.

## Reference Documentation

- [Templates](references/TEMPLATES.md) — ROPA entry (YAML), DPIA outline, legitimate-interest
  assessment, breach register, DSAR acknowledgement/response/refusal letters (EN/FR), transfer
  impact assessment checklist
- [Engineering Patterns](references/ENGINEERING_PATTERNS.md) — tested consent ledger, DSAR
  orchestrator, purpose binding, domain-separated pseudonymisation, retention enforcement,
  minimisation gates in CI, safe logging of personal data

## Resources

- [GDPR — Regulation (EU) 2016/679 (EUR-Lex)](https://eur-lex.europa.eu/eli/reg/2016/679/oj)
- [EDPB guidelines](https://www.edpb.europa.eu/our-work-tools/our-documents/publication-type/guidelines_en)
- [EDPB Opinion 28/2024 on AI models (PDF)](https://www.edpb.europa.eu/system/files/2024-12/edpb_opinion_202428_ai-models_en.pdf)
- [EDPB Guidelines 03/2026 on web scraping for generative AI (PDF, consultation)](https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_2020603_webscraping_v1_en_0.pdf)
- [CNIL — Recommandation cookies et autres traceurs, version consolidée (Jan 2026)](https://www.cnil.fr/sites/default/files/2026-01/recommandation_cookies_consolidee.pdf)
- [CNIL — Liste des traitements pour lesquels une AIPD est requise (PDF)](https://www.cnil.fr/sites/default/files/atoms/files/liste-traitements-aipd-requise.pdf)
- [CNIL — Analyse d'impact relative à la protection des données (AIPD)](https://www.cnil.fr/fr/RGPD-analyse-impact-protection-des-donnees-aipd)
- [CNIL — Guide AITD (transfer impact assessment), final version](https://www.cnil.fr/fr/analyse-dimpact-des-transferts-des-donnees-la-cnil-publie-la-version-finale-de-son-guide-aitd)
- [CNIL — Recommandations IA (développement des systèmes d'IA)](https://www.cnil.fr/fr/ia-finalisation-recommandations-developpement-des-systemes-ia)
- [CNIL — Bilan des sanctions 2025](https://www.cnil.fr/fr/bilan-sanctions-2025)
- [Standard Contractual Clauses (Decision 2021/914)](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj)
- [EU-US Data Privacy Framework list](https://www.dataprivacyframework.gov/list)
