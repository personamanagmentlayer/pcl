# GDPR Templates

Reference material for the `gdpr-expert` skill. See [SKILL.md](../SKILL.md).

Templates are structured so they can live as data (YAML/JSON in a repository) and generate
notices, DSAR connector lists and retention jobs. Bracketed fields are to be completed; every
template must be adapted to the actual processing — a copied ROPA is worse than none because it
documents processing you do not do.

## Contents

1. [ROPA Entry](#ropa-entry)
2. [Processor ROPA Entry (Art. 30(2))](#processor-ropa-entry-art-302)
3. [Legitimate-Interest Assessment](#legitimate-interest-assessment)
4. [DPIA Outline](#dpia-outline)
5. [Breach Register](#breach-register)
6. [DSAR Responses](#dsar-responses)
7. [Transfer Impact Assessment Checklist](#transfer-impact-assessment-checklist)

## ROPA Entry

Controller record, Art. 30(1). One entry per purpose.

```yaml
id: PT-014
purpose: Fraud prevention on card payments
controller:
  { name: Acme SAS, contact: privacy@acme.example, dpo: dpo@acme.example }
joint_controllers: []
lawful_basis:
  article_6: '6(1)(f) legitimate interest'
  lia_ref: LIA-2026-03 # required when 6(1)(f)
  article_9: null # condition if special categories
data_subjects: [customers, prospective customers at checkout]
data_categories:
  identity: [name]
  contact: [email]
  payment_metadata: [card BIN, last4, 3DS outcome, amount]
  device: [IP address (truncated after 30 days), device fingerprint hash]
special_categories: none
sources: [data subject, payment service provider]
recipients:
  internal: [risk team]
  processors:
    [
      PSP — Example Payments SA (DPA-2025-07),
      cloud host — Example Cloud (DPA-2024-02),
    ]
  third_parties: [card schemes, law enforcement on lawful request]
transfers:
  - importer: Example Cloud Inc. (US)
    mechanism: 'EU-US DPF (certified) + SCC 2021/914 module 3 as fallback'
    tia_ref: TIA-2026-01
retention:
  rule: '13 months after transaction, then aggregated statistics only'
  enforcement: retention job RJ-07
security_measures_ref: SEC-POL-01 (Art. 32 summary)
dpia: { required: true, ref: DPIA-2026-02, last_review: 2026-05-12 }
automated_decision_art22: 'No — transactions above threshold reviewed by an analyst'
systems: [checkout-api, risk-engine, warehouse.fraud_events] # feeds DSAR connectors
owner: Head of Risk
last_reviewed: 2026-09-30
```

## Processor ROPA Entry (Art. 30(2))

```yaml
id: PR-003
controller_customer: '[customer legal name]' # one entry per customer or per service
processor: { name: Acme SAS, dpo: dpo@acme.example }
categories_of_processing: [hosting, support access, backups]
sub_processors: [Example Cloud (EU region), Example Support Tool]
transfers:
  [
    {
      importer: Example Support Tool Inc. (US),
      mechanism: 'SCC 2021/914 module 3',
    },
  ]
security_measures_ref: SOC 2 Type II report 2026 + SEC-POL-01
```

## Legitimate-Interest Assessment

| Step            | Question                                                                                                     | Answer                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 1. Purpose      | What is the interest? Is it lawful, real and present, clearly articulated?                                   | [e.g. preventing card fraud that harms customers and the company] |
| 2. Necessity    | Is processing necessary for it? Is there a less intrusive way (less data, shorter retention, pseudonymised)? | [why each data item is needed; alternatives rejected and why]     |
| 3. Balancing    | Reasonable expectations of data subjects? Nature of data? Impact (positive/negative)? Vulnerable people?     | [assessment]                                                      |
| Safeguards      | Minimisation, retention limits, transparency, opt-out, access restrictions                                   | [list]                                                            |
| Right to object | How is it offered and honoured?                                                                              | [mechanism]                                                       |
| Conclusion      | Interest overrides / does not override                                                                       | [decision, signatory, date, review date]                          |

EDPB Guidelines 1/2024 on legitimate interest structure this same three-step test.

## DPIA Outline

Art. 35(7) minimum content, expanded into the CNIL PIA method structure.

1. **Context**
   - Processing description, purposes, stakeholders, controller/processors, data flows diagram
   - Data categories, data subjects, volumes, retention, systems and supporting assets
   - Why a DPIA: EDPB criteria met (list), CNIL mandatory list entry (if any)
2. **Fundamental principles**
   - Lawful basis per purpose (and Art. 9 condition); necessity and proportionality; minimisation;
     accuracy; retention
   - Information to data subjects; rights exercise (how, by whom, deadlines); processors (Art. 28);
     transfers (mechanism, TIA)
3. **Risks to the rights and freedoms of individuals** — for each feared event:
   - Illegitimate access to data · Unwanted modification · Disappearance of data
   - Also, for AI/profiling: discrimination, opacity, inability to exercise rights, chilling effects
   - Sources of risk, threats, impacts on individuals, existing/planned measures
   - Severity (negligible / limited / significant / maximum) and likelihood (same scale) before
     and after measures
4. **Measures**: technical (encryption, pseudonymisation, access control, logging), organisational
   (training, procedures), by-design (minimisation, defaults)
5. **Residual risk and decision**
   - Opinion of the DPO (Art. 35(2)); views of data subjects or representatives where appropriate
     (Art. 35(9))
   - Decision: accept / adjust / prior consultation of the CNIL if high residual risk (Art. 36)
6. **Action plan and review**: owners, dates, review triggers (new data source, new model, new
   recipient, incident)

For AI systems also record: training data sources and lawful basis, model anonymity assessment
(EDPB Opinion 28/2024), measures against memorisation/regurgitation, and links to the AI Act FRIA
where applicable.

## Breach Register

Art. 33(5): every personal data breach, notified or not.

| Field                           | Content                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| Breach ID                       | BR-2026-011 (link to incident IR-2026-0042)                                         |
| Detected / aware (UTC)          | 2026-10-08 07:40 — reasoning for the awareness moment                               |
| Nature                          | Confidentiality / integrity / availability                                          |
| Description                     | What happened, cause (as known), systems                                            |
| Data categories & data subjects | Categories; approximate numbers of people and records                               |
| Likely consequences             | e.g. phishing, fraud, identity theft, discrimination, loss of control               |
| Risk level                      | None / risk / high risk — with the assessment method (e.g. ENISA severity approach) |
| Measures taken                  | Containment, mitigation for individuals                                             |
| SA notification                 | Yes/No — date/time, reference (CNIL), reasons if late or not notified               |
| Data subject communication      | Yes/No — date, channel, reasons if not (Art. 34(3) exemptions)                      |
| Processor/controller involved   | Who notified whom, when                                                             |
| Other notifications             | NIS2 / DORA / CRA / police / insurer                                                |
| Lessons and actions             | Links to post-incident review actions                                               |
| Closed                          | Date, by                                                                            |

## DSAR Responses

### Acknowledgement (EN)

```text
Subject: Your request regarding your personal data — reference [DSAR-ID]

We received your request on [date] to [access / erase / ...] your personal data. We will respond
by [due date], which is one month from receipt. [To make sure we only disclose your data to you,
please confirm the request from the e-mail address linked to your account / sign in and confirm
in your account settings.] We will not ask you for more information than necessary.
```

### Accusé de réception (FR)

```text
Objet : Votre demande relative à vos données personnelles — référence [DSAR-ID]

Nous avons bien reçu le [date] votre demande de [accès / effacement / ...] à vos données
personnelles. Nous y répondrons au plus tard le [date d'échéance], soit dans un délai d'un mois.
[Afin de nous assurer que nous ne communiquons vos données qu'à vous-même, merci de confirmer la
demande depuis l'adresse électronique associée à votre compte.]
```

### Access response (EN)

```text
Please find attached a copy of the personal data we hold about you (archive [name], files listed
with their SHA-256 in manifest.json). In addition, as required by Article 15 GDPR:
- Purposes and lawful bases: [...]
- Categories of data: [...]
- Recipients or categories of recipients, including outside the EU and safeguards: [...]
- Retention periods or criteria: [...]
- Source of data not collected from you: [...]
- Automated decision-making: [none / meaningful information about the logic, significance and
  envisaged consequences]
- Your rights: rectification, erasure, restriction, objection, portability, and to lodge a
  complaint with the CNIL (www.cnil.fr).
```

### Extension notice (within the first month)

```text
Because of [the number of systems involved / the complexity of your request], we need more time
and will respond by [new date, at most two further months]. [Reason in one or two sentences.]
```

### Partial refusal of erasure

```text
We have erased your personal data from [systems]. We must keep [invoices] until [date] because
[French commercial law requires accounting records to be kept for ten years (Code de commerce,
art. L123-22)]. These records are restricted: they are used only for that legal purpose and will
be deleted at the end of the period. You may lodge a complaint with the CNIL (www.cnil.fr) or
seek a judicial remedy.
```

## Transfer Impact Assessment Checklist

Follows the steps of the CNIL AITD guide (final version, January 2025) and EDPB Recommendations
01/2020.

- [ ] **Know the transfer**: data, purpose, importer, onward transfers, format (clear text /
      pseudonymised / encrypted with keys held where), remote access counts
- [ ] **Identify the tool**: adequacy (incl. DPF certification verified on the official list
      with the right scope, e.g. HR data), SCC module, BCRs
- [ ] **Assess the destination law and practice** for this importer and data: public authority
      access powers, necessity and proportionality, redress; importer's history of requests
- [ ] **Identify supplementary measures** if gaps: end-to-end encryption with keys only in the
      EEA, pseudonymisation with additional information kept in the EEA, split processing;
      contractual (transparency, challenge requests) and organisational measures
- [ ] **Procedural steps** to adopt the measures (e.g. SCC clauses, configuration)
- [ ] **Re-evaluate** periodically and on legal change (DPF litigation, new laws); keep an exit
      plan
- [ ] **Sign-off**: DPO opinion, date, review date
