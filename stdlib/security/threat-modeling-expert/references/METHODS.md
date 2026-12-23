# Threat Modelling Methods

Reference material for the `threat-modeling-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

- [Running a session](#running-a-session)
- [PASTA, stage by stage](#pasta-stage-by-stage)
- [Attack trees](#attack-trees)
- [OWASP Risk Rating Methodology](#owasp-risk-rating-methodology)
- [Why not DREAD](#why-not-dread)
- [Mapping threats to ATT&CK and ATLAS](#mapping-threats-to-attck-and-atlas)
- [pytm](#pytm)
- [Threat Dragon and Threagile](#threat-dragon-and-threagile)

---

## Running a Session

A first model for a service takes one 90-minute session plus an hour of write-up.
Longer sessions produce longer lists, not better decisions.

| Time  | Activity                                                                           | Who leads                       |
| ----- | ---------------------------------------------------------------------------------- | ------------------------------- |
| 0–15  | Scope, assets, assumptions; agree what is out                                      | Product/tech lead               |
| 15–35 | Draw or correct the DFD live; mark trust boundaries                                | Engineer who knows the system   |
| 35–70 | STRIDE per element, boundary crossings first; abuse cases for the money/data paths | Facilitator (security champion) |
| 70–85 | Rate the top threats; propose decisions; name owners                               | Whole group                     |
| 85–90 | Agree follow-ups and next review date                                              | Facilitator                     |

Facilitation rules that matter:

- **Draw, do not present.** A slide of the architecture hides disagreements; drawing it
  together surfaces them ("wait, the worker talks to the PSP directly?").
- **Boundary crossings first.** That is where most real threats are; time runs out.
- **Write the threat, not the control.** "Missing rate limiting" becomes "an anonymous
  client floods the export endpoint and exhausts DB connections for all tenants".
- **Park, do not debate.** Disagreement about likelihood goes on the parking lot with
  an owner to find evidence.
- **Cards help newcomers.** Elevation of Privilege (STRIDE) and LINDDUN GO decks give
  non-specialists a prompt per turn; OWASP Cornucopia does the same for web apps.

---

## PASTA, Stage by Stage

PASTA (Process for Attack Simulation and Threat Analysis, UcedaVélez & Morana, 2015) is
risk-centric: it starts from business objectives and ends in business impact. It is
heavier than STRIDE; use it for a programme-level analysis of a critical system, not
for every feature.

| Stage | Name                              | Key activities                                                                | Output                                  |
| ----- | --------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------- |
| 1     | Define objectives                 | Business objectives, compliance drivers, risk appetite, impact of loss        | Business impact analysis                |
| 2     | Define technical scope            | Components, dependencies, infrastructure, third parties                       | Technical scope and inventory           |
| 3     | Application decomposition         | DFDs, trust boundaries, entry points, assets, actors                          | Decomposed model (same DFD as STRIDE)   |
| 4     | Threat analysis                   | Threat intelligence, attacker profiles, likely scenarios                      | Threat scenarios relevant to the sector |
| 5     | Vulnerability & weakness analysis | Map existing findings (SAST, pentest, CVEs) and weaknesses (CWE) to the model | Weaknesses linked to threats            |
| 6     | Attack modelling                  | Attack trees, attack simulation, ATT&CK-style paths                           | Viable attack paths                     |
| 7     | Risk & impact analysis            | Residual risk against stage 1 objectives; countermeasure plan                 | Prioritised risk treatment plan         |

The distinctive parts are stages 1, 4 and 7: business impact frames which threats
matter, intelligence frames which are realistic, and the result is expressed in the
same terms as stage 1. Stages 3 and 6 can reuse this skill's DFD and attack trees
unchanged.

---

## Attack Trees

### Notation

- The root is the attacker's goal, stated as an outcome ("invoice marked paid without
  payment"), not a technique.
- Children of an **OR** node are alternatives; children of an **AND** node are all
  required.
- Leaves are concrete steps an attacker can attempt.
- Annotate leaves with one attribute at a time — cost, skill, detectability or
  likelihood — and propagate: OR takes the minimum cost (or maximum likelihood), AND
  takes the sum of costs (or product of probabilities).
- Mark leaves already blocked by a control with the mitigation ID; the remaining
  cheapest path is the next thing to fix.

### Mermaid Rendering

The text form in SKILL.md is easiest to review in a PR. When a picture helps:

```mermaid
flowchart TD
  G["GOAL: invoice marked paid without payment"]
  G --> O1{{"OR"}}
  O1 --> A1["Forge PSP webhook"]
  O1 --> A2["Replay a genuine webhook"]
  O1 --> A3["Call internal mark-paid API"]
  A1 --> N1{{"AND"}}
  N1 --> L1["Find webhook URL<br/>cost: 0"]
  N1 --> L2["Produce valid HMAC<br/>cost: very high · M04"]
  A2 --> N2{{"AND"}}
  N2 --> L3["Capture a webhook body<br/>cost: medium"]
  N2 --> L4["Server accepts duplicate event<br/>blocked · M04"]
  A3 --> N3{{"AND"}}
  N3 --> L5["SSRF into VPC<br/>cost: medium"]
  N3 --> L6["Endpoint trusts network origin<br/>blocked · M12"]
```

### Costing Example

| Path         | Leaves                                          | Cost (sum) | Status                                         |
| ------------ | ----------------------------------------------- | ---------- | ---------------------------------------------- |
| Forge        | URL (0) + HMAC (very high)                      | very high  | Blocked by M04                                 |
| Replay       | capture (medium) + duplicate accepted (blocked) | —          | Blocked by M04                                 |
| Internal API | SSRF (medium) + origin trust (blocked)          | —          | Blocked by M12; SSRF remains a separate threat |

The tree shows that M04 (signature + idempotency) and M12 (service authentication)
carry the whole goal; both deserve tests and monitoring.

---

## OWASP Risk Rating Methodology

Use it when the rating must be defensible to an auditor or a sceptical risk owner.

### Factors (each scored 0–9)

| Likelihood: threat agent | Likelihood: vulnerability | Impact: technical       | Impact: business  |
| ------------------------ | ------------------------- | ----------------------- | ----------------- |
| Skill level              | Ease of discovery         | Loss of confidentiality | Financial damage  |
| Motive                   | Ease of exploit           | Loss of integrity       | Reputation damage |
| Opportunity              | Awareness                 | Loss of availability    | Non-compliance    |
| Size                     | Intrusion detection       | Loss of accountability  | Privacy violation |

Likelihood = mean of the eight likelihood factors. Impact = mean of the technical
factors, or of the business factors when they are known (business impact is
preferred). Levels: 0 to < 3 **low**, 3 to < 6 **medium**, 6 to 9 **high**.

| Impact \ Likelihood | Low    | Medium | High     |
| ------------------- | ------ | ------ | -------- |
| **High**            | Medium | High   | Critical |
| **Medium**          | Low    | Medium | High     |
| **Low**             | Note   | Low    | Medium   |

### Worked Example — BOLA on `/invoices/{id}`

| Factor                | Score           | Reason                                                  |
| --------------------- | --------------- | ------------------------------------------------------- |
| Skill level           | 6               | Any user who can edit a URL                             |
| Motive                | 6               | Competitor or curious customer; invoices reveal pricing |
| Opportunity           | 7               | Any authenticated customer                              |
| Size                  | 9               | All customers                                           |
| Ease of discovery     | 7               | Sequential IDs visible in URLs                          |
| Ease of exploit       | 9               | Change one number                                       |
| Awareness             | 9               | BOLA is the top OWASP API risk                          |
| Intrusion detection   | 8               | Normal GETs, not alerted                                |
| **Likelihood**        | **7.6 → high**  |                                                         |
| Financial damage      | 5               | Contract penalties                                      |
| Reputation damage     | 7               | Customer-visible breach                                 |
| Non-compliance        | 7               | Personal data breach notification                       |
| Privacy violation     | 6               | Names, addresses, amounts                               |
| **Impact (business)** | **6.25 → high** |                                                         |
| **Severity**          | **Critical**    | Block release                                           |

Translated to the 5×5 scale used by the checker: likelihood 4, impact 5, score 20.

---

## Why Not DREAD

DREAD (Damage, Reproducibility, Exploitability, Affected users, Discoverability) was
widely used in the 2000s and then largely abandoned, including inside Microsoft where
it originated, because the scores varied wildly between raters and could not be
calibrated. If an organisation insists on it, treat the result as a discussion aid,
never as a ranking.

---

## Mapping Threats to ATT&CK and ATLAS

Map only high and critical threats; the goal is realism and detection coverage, not
exhaustive tagging. ATT&CK v19 is current as of 2026-10 (verify the technique still
exists and has not been renamed or split before quoting).

| Threat pattern                       | ATT&CK technique                                   | Detection idea (hand to detection engineering)           |
| ------------------------------------ | -------------------------------------------------- | -------------------------------------------------------- |
| Credential stuffing                  | T1110.004 Credential Stuffing                      | Failed-login rate per source ASN, impossible travel      |
| Exploiting the public API or web app | T1190 Exploit Public-Facing Application            | WAF anomalies, 5xx bursts, new error signatures          |
| Reuse of leaked service credentials  | T1078 Valid Accounts · T1552 Unsecured Credentials | Credential used from unexpected workload or network      |
| Audit log erasure                    | T1070 Indicator Removal                            | Gaps in log sequence, delete calls on log stores         |
| Data manipulation                    | T1565 Data Manipulation                            | Integrity checks on critical tables, reconciliation jobs |
| Resource exhaustion                  | T1499 Endpoint Denial of Service                   | Latency and saturation SLO burn                          |

For models, agents and RAG pipelines use **MITRE ATLAS** technique IDs (`AML.T…`); its
2026 updates added agent-specific techniques such as AI Agent Tool Credential Harvesting
(AML.T0098) and AI Agent Tool Data Poisoning (AML.T0099). Check IDs against the current
matrix at https://atlas.mitre.org/ before quoting.

---

## pytm

OWASP pytm 1.4.0 (July 2026) describes the system in Python; the model is reviewed in
the same PR as the code it describes. It needs Graphviz (`dot`) for diagrams and, for
sequence diagrams, PlantUML.

```python
#!/usr/bin/env python3
# tm.py: the model lives next to the code and is reviewed like code
from pytm import TM, Actor, Boundary, Dataflow, Datastore, Server

tm = TM("Invoice portal")
tm.description = "Customers view and pay invoices"

internet = Boundary("Internet")
vpc = Boundary("Application VPC")

customer = Actor("Customer")
customer.inBoundary = internet

api = Server("Invoice API")
api.inBoundary = vpc

db = Datastore("PostgreSQL")
db.inBoundary = vpc

f1 = Dataflow(customer, api, "F1 invoice requests")
f1.protocol = "HTTPS"
f1.dstPort = 443

f2 = Dataflow(api, db, "F2 invoice queries")
f2.protocol = "PostgreSQL"

tm.process()
```

```bash
pip install pytm
python3 tm.py --dfd | dot -Tpng -o dfd.png     # data-flow diagram
python3 tm.py --list                           # built-in threat library
python3 tm.py --json tm.json                   # model + findings as JSON
python3 tm.py --report template.md             # report from a template
                                               # (sample: docs/template.md in the pytm repo)
```

A report template uses pytm's format language, for example:

```text
# {tm.name}

{findings:repeat:- {{item.id}} {{item.description}} on {{item.target}}
}
```

Expect noise: the five-element model above yields around sixty generic findings
(SSI injection, buffer overflows and so on). Declare the controls you actually have
on each element's `controls` object (in 1.4, for example
`api.controls.sanitizesInput = True`, `f1.controls.isEncrypted = True`) and use
`--exclude <threat IDs>` for what does not apply, then curate the rest into real
decisions; the findings are prompts, not the model.

---

## Threat Dragon and Threagile

**OWASP Threat Dragon** (2.6.2, May 2026) is the better choice for workshops: a web or
desktop app that draws DFDs, attaches threats per element using STRIDE, LINDDUN, CIA,
CIA-DIE or PLOT4ai, and stores models as JSON files that can live in GitHub, GitLab,
Bitbucket or Google Drive. Version the JSON in the repository and review diffs like
code. Threat Dragon's JSON is its own format; if you also gate with this skill's
checker, export threats into the template schema or keep one source of truth.

**Threagile** describes the architecture in YAML (technical assets, communication
links, trust boundaries, data assets) and runs a rule engine producing a risk report.
As of 2026-10 the repository shows no tagged releases and describes its own support as
best-effort; it is useful for rule-based checks on infrastructure-heavy designs, but
check recent activity before making it a CI dependency, and pin the container image
by digest if you do.
