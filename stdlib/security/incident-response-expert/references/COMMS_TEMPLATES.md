# Incident Communications Templates

Reference material for the `incident-response-expert` skill. See [SKILL.md](../SKILL.md).

Communications fail in two ways: saying too much too early (speculation that later proves
wrong, admissions that harm the legal position) and saying too little too late (customers learn
from the press). The templates below separate **facts**, **unknowns** and **actions**, and are
meant to be pre-approved by legal and communications during preparation so that only the
bracketed fields change during an incident.

## Contents

1. [Rules for Every Message](#rules-for-every-message)
2. [Internal Situation Report (SITREP)](#internal-situation-report-sitrep)
3. [Executive / Board Brief](#executive--board-brief)
4. [External Holding Statement](#external-holding-statement)
5. [Customer Notification (B2B)](#customer-notification-b2b)
6. [Data Subject Notice — GDPR Art. 34](#data-subject-notice--gdpr-art-34)
7. [Regulator Notification Checklists](#regulator-notification-checklists)
8. [Post-Incident Review Template](#post-incident-review-template)

## Rules for Every Message

- **Facts, unknowns, next update time.** Every message states all three. A promised update time
  that is kept builds more trust than detail.
- **No attribution, no speculation** on actor, motive or root cause until confirmed.
- **No blame** of individuals or suppliers in any external message.
- **Classification**: mark internal messages (e.g. TLP:AMBER / "Confidential — prepared at the
  request of counsel" where privilege applies — legal decides the wording).
- **One voice**: only the communications lead (or delegate) sends external messages; everyone
  else refers enquiries.
- **Channel hygiene**: if mail/IdP may be compromised, send internal updates out of band.
- **Keep a copy** of every message sent, with timestamp and recipients, in the incident record.

## Internal Situation Report (SITREP)

```text
[IR-2026-0042] SITREP #3 — SEV1 — 2026-10-08 14:00 UTC   (TLP:AMBER)
Incident Commander: [name]    Next update: 2026-10-08 18:00 UTC

SUMMARY (2 lines)
[What is happening, in business terms.]

CURRENT STATUS: Investigating | Contained | Eradicating | Recovering | Monitoring

FACTS (confirmed)
- [time UTC] [fact + source]
UNKNOWNS (being worked)
- [question] — owner [name], ETA [time]
ACTIONS SINCE LAST UPDATE
- [action] — [result]
NEXT ACTIONS
- [action] — owner — ETA
IMPACT
- Services: [list + status]     Customers: [estimate]     Data: [none known | suspected | confirmed]
DECISIONS NEEDED
- [decision] — from [role] — by [time]
REGULATORY CLOCKS (from ir_clock.py)
- GDPR SA notification due [time]; NIS2 early warning due [time]; ...
```

## Executive / Board Brief

```text
Subject: [Company] security incident — executive brief #[n] — [date time UTC]

1. What happened (3 sentences max, no jargon).
2. Business impact now: [revenue-affecting services, customers, operations].
3. Worst plausible case we have not yet excluded: [e.g. exfiltration of customer data].
4. What we are doing: [containment / investigation / recovery], with external support from
   [DFIR firm, counsel].
5. Decisions needed from you: [e.g. approve shutdown of X for 6 h; approve public statement].
6. Obligations and deadlines: [regulators, customers, insurer] — due [times].
7. Next brief: [time].
```

## External Holding Statement

Use when the incident is visible externally (outage, press enquiry, leak-site post) before facts
are established.

```text
On [date], [Company] identified [a cybersecurity incident affecting some of our systems /
unusual activity on part of our network]. We immediately activated our incident response
procedures, took steps to contain the incident and engaged independent cybersecurity experts.
[Service X is currently unavailable / Our services remain available.]

Our investigation is ongoing. If we determine that customer information has been affected, we
will contact the people concerned directly and provide guidance. [We have informed the relevant
authorities.]

We will provide an update by [date/time]. Customers with questions can contact [channel].
```

French variant (communiqué d'attente):

```text
Le [date], [Société] a détecté [un incident de cybersécurité affectant une partie de ses
systèmes]. Nous avons immédiatement activé nos procédures de réponse à incident, pris des mesures
pour contenir l'incident et mobilisé des experts indépendants. [Le service X est
temporairement indisponible.]

Les investigations sont en cours. Si des données de nos clients sont concernées, nous
contacterons directement les personnes concernées. [Les autorités compétentes ont été informées.]

Prochain point d'information : [date/heure]. Contact : [canal].
```

## Customer Notification (B2B)

Driven by contracts (DPAs typically require processors to notify controllers "without undue
delay", often with a fixed hour count) — check each contract's clause before sending.

```text
Subject: Security incident notification — [Company] — reference IR-2026-0042

Dear [customer],

We are writing to inform you, in line with [section X of our Data Processing Agreement], of a
security incident that [affects / may affect] data we process on your behalf.

What happened: On [date] at [time UTC] we became aware of [description]. [Unauthorised access
to / encryption of] [system] occurred between [start] and [end, or "ongoing investigation"].

Data concerned: [categories of data and of data subjects; approximate numbers if known, or
"being determined"].

What we have done: [containment, credentials reset, external forensic support, authorities
informed].

What we need from you / recommend: [e.g. rotate API keys issued to us; watch for phishing
referencing our brand]. As controller, you may have notification obligations under GDPR
Art. 33/34; we will provide the information you need for that assessment.

Next update: [date/time]. Contact: [named security contact, phone, email].
```

## Data Subject Notice — GDPR Art. 34

Art. 34(2) requires, in **clear and plain language**: the nature of the breach; the DPO or
contact point; the likely consequences; the measures taken or proposed, including measures to
mitigate adverse effects. Direct communication (email, letter, in-app) is the default; public
communication only where individual contact would involve disproportionate effort.

```text
Subject: Important information about your personal data

What happened
On [date], we discovered that [plain-language description, e.g. "an unauthorised person
accessed a database containing customer contact details"].

What information was involved
[Name, email address, postal address, ...]. [Your password / bank details were not involved —
only state if confirmed.]

What this could mean for you
[Likely consequences, e.g. phishing emails or calls pretending to be from us using these
details.]

What we have done
[Containment, security measures, authorities notified (CNIL).]

What you can do
- Be cautious with messages asking for personal or payment information; we will never ask for
  your password.
- [Change your password if reused elsewhere / watch bank statements / contact your bank.]

Contact
Our Data Protection Officer: [name or function], [email], [address].
You also have the right to lodge a complaint with the CNIL (www.cnil.fr).
```

## Regulator Notification Checklists

### GDPR Art. 33(3) — supervisory authority (CNIL: online notification service)

- [ ] Nature of the breach: confidentiality / integrity / availability; categories and
      approximate number of data subjects and of records
- [ ] DPO name and contact details
- [ ] Likely consequences
- [ ] Measures taken or proposed, including mitigation
- [ ] Awareness time, and reasons for delay if beyond 72 h
- [ ] Indication that information will follow in phases (Art. 33(4)) if incomplete
- [ ] Entry in the internal breach register (Art. 33(5)) — required even when not notified

### NIS2 Art. 23 — CSIRT / competent authority

- [ ] **Early warning (24 h)**: whether the incident is suspected to be caused by unlawful or
      malicious acts; whether it could have cross-border impact
- [ ] **Notification (72 h)**: update of the early warning; initial assessment (severity,
      impact); indicators of compromise where available
- [ ] **Intermediate report** on request
- [ ] **Final report (1 month after notification)**: detailed description, severity and
      impact; type of threat or root cause; mitigation applied and ongoing; cross-border impact
- [ ] Progress report instead of final if still ongoing, final within 1 month of handling end

### DORA — competent authority (templates per Implementing Regulation on reporting)

- [ ] Classification as major recorded with criteria met (clients, data losses, reputational
      impact, duration, geographical spread, economic impact, critical services)
- [ ] Initial notification: within 4 h of classification, at most 24 h of awareness
- [ ] Intermediate report: within 72 h of the initial notification; update when regular
      activities are restored
- [ ] Final report: within 1 month of the latest intermediate report — root cause, lessons, costs

### CRA Art. 14 — ENISA Single Reporting Platform (from 11 Sept 2026)

- [ ] Early warning (24 h): actively exploited vulnerability or severe incident; Member States
      where the product is made available
- [ ] Notification (72 h): general information on the product, the exploit/incident, corrective
      or mitigating measures taken and that users can take, sensitivity of the information
- [ ] Final report: 14 days after a corrective measure is available (vulnerability) / 1 month
      after the notification (incident)
- [ ] Inform impacted users (and, if needed, the public) of the vulnerability/incident and
      corrective measures

## Post-Incident Review Template

```markdown
# Post-Incident Review — IR-2026-0042 — [title]

| Field                     | Value                                    |
| ------------------------- | ---------------------------------------- |
| Severity                  | SEV1                                     |
| Incident Commander        | [name]                                   |
| Review date / facilitator | [date] / [name — not the IC]             |
| Status of notifications   | GDPR: filed [time]; NIS2: [n/a or filed] |

## Summary

[Five sentences: what happened, impact, how detected, how resolved, what changes.]

## Impact

Customers, services, duration, data, financial estimate, regulatory exposure.

## Timeline (UTC)

| Time             | Event                                                  | Source   | Decision / owner |
| ---------------- | ------------------------------------------------------ | -------- | ---------------- |
| 2026-09-29 03:12 | Initial access via [vector] (established by forensics) | VPN logs | —                |
| 2026-10-08 07:40 | Alert escalated, incident declared (awareness)         | EDR      | IC: [name]       |

## Detection

How was it detected? How could it have been detected earlier (MTTD)? Which detections fired,
which should have?

## Response

What helped? What slowed us (access, tooling, approvals, knowledge)? MTTC, MTTR.

## Contributing Factors

- Technical: [...]
- Process: [...]
- Decision-making under uncertainty: [...]

## What Went Well

- [...]

## Action Items

| ID  | Action | Type (prevent/detect/respond) | Owner | Due | Tracking |
| --- | ------ | ----------------------------- | ----- | --- | -------- |
| A1  |        |                               |       |     |          |

## Follow-up

Closure review at 30 / 60 / 90 days: [dates].
```
