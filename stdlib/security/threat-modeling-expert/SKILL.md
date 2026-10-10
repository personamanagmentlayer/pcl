---
name: threat-modeling-expert
version: 1.0.0
description: >-
  Run threat modelling as a design activity ending in owned decisions: DFDs with trust
  boundaries, STRIDE per element, LINDDUN, PASTA, attack trees, abuse cases, ATT&CK
  mapping, risk rating, mitigations mapped to ASVS 5.0, and threat-model-as-code gated
  in CI. Use when the user mentions threat model, STRIDE, LINDDUN, PASTA, DREAD, attack
  tree, abuse or misuse case, DFD, data flow diagram, trust boundary, Threat Modeling
  Manifesto, Threat Dragon, pytm, Threagile, OWASP Risk Rating, residual risk, risk
  acceptance, security design review or architecture risk analysis, or when the task
  involves designing a new system, feature, integration or AI agent, reviewing a design
  doc or RFC, scoping a pentest, or deciding which controls a change needs. Use it even
  when nobody says threat model but a new trust boundary is being created.
category: security
license: Apache-2.0
tags:
  [
    threat-modeling,
    stride,
    linddun,
    pasta,
    attack-trees,
    dfd,
    trust-boundaries,
    risk-rating,
    asvs,
    secure-design,
    threat-model-as-code,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, python:*, pip:*, dot:*, docker:*, npx:*, threagile:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Threat Modeling Expert

A threat model is not a document; it is a set of design decisions with owners. The
usual failure is a STRIDE spreadsheet written once, after the build, listing two
hundred threats nobody has decided anything about. A useful model is small, drawn
before the code, answers four questions, and records for every threat either a
mitigation that can be tested or a risk acceptance that someone with authority signed
and that expires.

| Standards baseline (2026-10)  | Version / status                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Threat Modeling Manifesto     | 2020 (four questions, values, principles)                                                                        |
| STRIDE per element            | Microsoft SDL convention                                                                                         |
| LINDDUN                       | Seven categories; GO (cards), PRO (systematic), MAESTRO (advanced)                                               |
| PASTA                         | 7 stages (UcedaVélez & Morana, 2015)                                                                             |
| OWASP ASVS                    | 5.0.0 (May 2025) — IDs cited as `v5.0.0-<ch>.<sec>.<req>`                                                        |
| OWASP Top 10                  | 2025                                                                                                             |
| OWASP Risk Rating Methodology | Current wiki version                                                                                             |
| CVSS                          | v4.0 — for vulnerabilities only, never for design threats                                                        |
| MITRE ATT&CK                  | v19 (Apr 2026; v19.2 Agile update Aug 2026) — verify before quoting                                              |
| Tools                         | Threat Dragon 2.6.2 (May 2026) · pytm 1.4.0 (Jul 2026) · Threagile (no tagged releases, best-effort maintenance) |

## Core Concepts

### The Four Questions

The Threat Modeling Manifesto reduces every method to four questions. Each section of
this skill answers one.

| Question                             | Output                                                       |
| ------------------------------------ | ------------------------------------------------------------ |
| 1. What are we working on?           | Scope, assumptions, DFD with trust boundaries                |
| 2. What can go wrong?                | Threats per element (STRIDE, LINDDUN, trees)                 |
| 3. What are we going to do about it? | A decision per threat: mitigate, eliminate, transfer, accept |
| 4. Did we do a good job?             | Coverage check, tests, review date, retrospective            |

The Manifesto's values explain the posture: finding and fixing design issues over
checkbox compliance; people and collaboration over tools; a journey of understanding
over a snapshot; doing threat modelling over talking about it; continuous refinement
over a single delivery.

### Vocabulary That Prevents Confused Models

| Term           | Meaning                                                          | Not to be confused with              |
| -------------- | ---------------------------------------------------------------- | ------------------------------------ |
| Asset          | Something worth protecting (data, capability, money, reputation) | A server                             |
| Actor          | Someone or something that interacts, with a trust level          | A role in the RBAC table             |
| Entry point    | Where input crosses into the system                              | Every endpoint (group them)          |
| Trust boundary | Where the level of trust changes                                 | A network segment drawn for tidiness |
| Threat         | What could go wrong, stated as attacker + action + impact        | A vulnerability (a concrete flaw)    |
| Risk           | Likelihood × impact of a threat, given current controls          | Severity of a CVE                    |
| Residual risk  | Risk left after the chosen mitigations                           | Zero                                 |

A threat is a hypothesis about the design; a vulnerability is a confirmed flaw in an
implementation. That is why CVSS applies to the second and not the first.

### Choosing a Method

| Method              | Use when                                             | Produces                            | Effort     |
| ------------------- | ---------------------------------------------------- | ----------------------------------- | ---------- |
| STRIDE/element      | Default for any software design                      | Threat list keyed to DFD elements   | Low–medium |
| LINDDUN             | Personal data is processed (always pair with a DPIA) | Privacy threats per flow            | Medium     |
| Attack tree         | One high-value goal needs depth and costing          | AND/OR tree with cheapest path      | Medium     |
| Abuse cases         | Business-logic and fraud threats                     | Testable malicious user stories     | Low        |
| Kill chain / ATT&CK | Realism checks and detection planning                | Technique mapping per threat        | Medium     |
| PASTA               | Risk-centric programme tied to business impact       | 7-stage analysis, attack simulation | High       |

Start with STRIDE per element on a DFD; add the others where they pay for themselves.

## 1. What Are We Working On? Scope and DFDs

Write the scope first: in, out, and assumptions. An assumption ("TLS terminates at the
gateway") is a threat you have chosen not to model here; listing it makes the choice
reviewable.

### DFD Convention (Mermaid)

| DFD element     | Mermaid shape      | Example                             |
| --------------- | ------------------ | ----------------------------------- |
| External entity | rectangle `["…"]`  | `customer["Customer browser"]`      |
| Process         | circle `(("…"))`   | `api(("Invoice API"))`              |
| Data store      | cylinder `[("…")]` | `db[("PostgreSQL")]`                |
| Data flow       | labelled edge      | `-->\|"F1 HTTPS: requests"\|`       |
| Trust boundary  | `subgraph`, dashed | `subgraph B_APP["Application VPC"]` |

```mermaid
flowchart LR
  subgraph B_INTERNET["Trust boundary: Internet"]
    customer["Customer browser"]
  end
  subgraph B_APP["Trust boundary: Application VPC"]
    api(("Invoice API"))
    worker(("Payment worker"))
    subgraph B_DATA["Trust boundary: Data subnet"]
      db[("PostgreSQL")]
      audit[("Audit log")]
    end
  end
  subgraph B_PSP["Trust boundary: PSP"]
    psp["Payment service provider"]
  end
  customer -->|"F1 HTTPS: invoice requests"| api
  api -->|"F2 SQL/TLS"| db
  api -->|"F3 OTLP/TLS: audit events"| audit
  api -->|"F6 AMQP/TLS: settlement job"| worker
  worker -->|"F4 HTTPS: charge"| psp
  psp -->|"F5 HTTPS: signed webhook"| api
  style B_INTERNET stroke-dasharray: 5 5
  style B_APP stroke-dasharray: 5 5
  style B_DATA stroke-dasharray: 5 5
  style B_PSP stroke-dasharray: 5 5
```

Rules that make the diagram useful:

- **Every flow has an ID and a direction.** Threats target `F1`, not "the network".
- **Draw a boundary wherever trust changes** — privilege, network zone, tenant, process
  owner, organisation, or human versus model — not around every host.
- **Each flow that crosses a boundary has at least one threat** (the checker enforces it).
- **One diagram per level of detail**: a context diagram, then one per risky component.

## 2. What Can Go Wrong?

### STRIDE per Element

| Category                   | Property violated | External entity | Process | Data store | Data flow |
| -------------------------- | ----------------- | :-------------: | :-----: | :--------: | :-------: |
| **S**poofing               | Authenticity      |        ✓        |    ✓    |            |           |
| **T**ampering              | Integrity         |                 |    ✓    |     ✓      |     ✓     |
| **R**epudiation            | Non-repudiation   |        ✓        |    ✓    |  ✓ (logs)  |           |
| **I**nformation disclosure | Confidentiality   |                 |    ✓    |     ✓      |     ✓     |
| **D**enial of service      | Availability      |                 |    ✓    |     ✓      |     ✓     |
| **E**levation of privilege | Authorisation     |                 |    ✓    |            |           |

Walk the diagram element by element and ask each applicable question; write a threat
as _actor + action + asset + impact_ ("an authenticated customer changes the invoice
ID in the URL and reads another customer's invoice"). Typical threats and controls per
element type are in [STRIDE_CATALOGUE.md](references/STRIDE_CATALOGUE.md).

### LINDDUN for Privacy

STRIDE finds attacks on the system; LINDDUN finds harm to the people in the data,
including harm caused by the system working as designed.

| Category                            | Question to ask of each flow and store                                  |
| ----------------------------------- | ----------------------------------------------------------------------- |
| **L**inking                         | Can records or actions be linked to the same person or group?           |
| **I**dentifying                     | Can a person be identified from data that was meant to be pseudonymous? |
| **N**on-repudiation                 | Is a person unable to deny an action they should be able to deny?       |
| **D**etecting                       | Can someone infer a person's involvement just by observing?             |
| **D**ata disclosure                 | Is more personal data collected, kept or shared than needed?            |
| **U**nawareness & unintervenability | Are people uninformed, or unable to access, correct or object?          |
| **N**on-compliance                  | Does processing deviate from law, policy or the stated purpose?         |

LINDDUN GO is a card deck for a fast workshop; LINDDUN PRO walks the DFD
systematically; LINDDUN MAESTRO is the most detailed variant. Feed the results into
the GDPR Article 35 DPIA.

### Attack Trees

Use a tree when one goal deserves depth — usually the threat with the highest impact.
Mark nodes AND/OR and annotate leaves with cost or likelihood; the cheapest path is the
one to break.

```text
GOAL: invoice marked paid without payment                       [OR]
├── Forge PSP webhook                                           [AND]
│   ├── Discover webhook URL            (public docs: trivial)
│   └── Produce valid HMAC              (needs secret: hard)   -> M04
├── Replay a genuine webhook for another invoice                [AND]
│   ├── Capture a webhook body          (needs log access: medium)
│   └── Server accepts stale/duplicate  (no timestamp/idempotency) -> M04
└── Call internal "mark paid" API directly                      [AND]
    ├── Reach internal network          (SSRF in PDF renderer: medium)
    └── Endpoint trusts network origin  (no service auth)       -> M12
```

### Kill Chain and ATT&CK Mapping

Mapping each high-rated threat to ATT&CK techniques does two things: it checks realism
(is this how attackers actually operate?) and it hands detection engineering a list of
techniques to cover. Credential stuffing → T1110.004; exploiting the public API →
T1190; reuse of a leaked service credential → T1078 / T1552; audit-log erasure →
T1070. Agent-specific techniques
map to [MITRE ATLAS](https://atlas.mitre.org/) (`AML.T…` IDs).

### Abuse Cases

Business-logic threats are invisible to STRIDE unless you phrase them as stories:

```text
As a customer with one paid invoice,
I want to replay my payment confirmation against a second invoice
so that both are marked paid.
Acceptance test: replaying a webhook with a valid signature but a used event ID
returns 409 and changes nothing.
```

Each abuse case becomes an automated negative test. That test is the evidence for
question 4.

## 3. What Are We Going to Do About It?

Every threat ends in exactly one decision:

| Decision  | Meaning                                  | Required fields                                  |
| --------- | ---------------------------------------- | ------------------------------------------------ |
| Mitigate  | Add or rely on a control                 | Mitigation ID, ASVS reference, test or evidence  |
| Eliminate | Redesign so the threat no longer applies | Design change recorded                           |
| Transfer  | Contract or insurance carries the impact | Counterparty, contract clause                    |
| Accept    | Live with it, knowingly                  | **Owner with authority, rationale, expiry date** |

An acceptance without an expiry is a permanent exception nobody will revisit.

### Risk Rating

For design threats use a simple, consistent scale and record both inherent and
residual risk. The bundled checker uses likelihood (1–5) × impact (1–5):

| Score | Band     | Expected response                                                      |
| ----- | -------- | ---------------------------------------------------------------------- |
| 20–25 | Critical | Block release until mitigated or eliminated                            |
| 12–19 | High     | Mitigate before release, or accept at director level with short expiry |
| 6–11  | Medium   | Mitigate in plan; acceptance by product owner                          |
| 1–5   | Low      | Track; acceptance by team                                              |

Where a defensible, factor-based rating is needed (audit, regulator, contested
acceptance), use the **OWASP Risk Rating Methodology**: eight likelihood factors and four
technical or business impact factors, each scored 0–9, banded low/medium/high and
combined in a severity matrix. The factors, matrix and a worked example are in [METHODS.md](references/METHODS.md).

**CVSS 4.0 is for vulnerabilities**, once a concrete flaw exists (a pentest finding,
a CVE in a dependency). It scores technical severity, not your business risk, and it
has no meaning for a hypothetical design threat. Prioritise vulnerabilities with CVSS
plus EPSS, CISA KEV and reachability.

### Mitigations Mapped to ASVS 5.0

Reference ASVS requirements with the version prefix so they survive renumbering.

| STRIDE | ASVS 5.0 sections                                                  | Example requirements                              |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------- |
| S      | V6 Authentication, V9 Self-contained Tokens, V10 OAuth/OIDC, V12.3 | `v5.0.0-6.3.1`, `v5.0.0-9.1.1`, `v5.0.0-12.3.5`   |
| T      | V1 Encoding & Sanitisation, V2 Validation, V4.1, V16.4             | `v5.0.0-1.2.4`, `v5.0.0-2.2.1`, `v5.0.0-4.1.5`    |
| R      | V16.2–16.4 Security Logging                                        | `v5.0.0-16.2.1`, `v5.0.0-16.3.2`, `v5.0.0-16.4.2` |
| I      | V14 Data Protection, V11 Cryptography, V12 TLS, V13.3–13.4         | `v5.0.0-14.2.1`, `v5.0.0-12.2.1`, `v5.0.0-13.3.1` |
| D      | V2.4 Anti-automation, V15.1–15.2, V16.5                            | `v5.0.0-2.4.1`, `v5.0.0-15.2.2`, `v5.0.0-16.5.2`  |
| E      | V8 Authorisation, V13.2 least privilege, V15.3                     | `v5.0.0-8.2.2`, `v5.0.0-8.4.1`, `v5.0.0-13.2.2`   |

The full per-element mapping is in [STRIDE_CATALOGUE.md](references/STRIDE_CATALOGUE.md).
Verify the implementation against these ASVS 5.0 requirement IDs in code review or audit.

## 4. Did We Do a Good Job?

A model is done when it passes these checks, not when the meeting ends:

- Every threat has a decision; every acceptance has owner, rationale and an unexpired date.
- Every boundary-crossing flow has at least one threat.
- Every applicable STRIDE cell per element is covered or explicitly justified as not applicable.
- High and critical threats have a test (abuse-case test, ASVS verification, pentest case).
- A next-review date exists and is in the future.

[`scripts/threat_model_check.py`](scripts/threat_model_check.py) enforces all of these
on a JSON model and prints a STRIDE coverage matrix, the boundary crossings and a risk
register:

```bash
python3 scripts/threat_model_check.py threatmodel.json            # errors fail (exit 1)
python3 scripts/threat_model_check.py threatmodel.json --strict   # warnings fail too
python3 scripts/threat_model_check.py threatmodel.json --json     # machine-readable
```

Examples: [a complete model](scripts/examples/invoice-portal.threatmodel.json) (passes
`--strict`) and [an incomplete one](scripts/examples/incomplete.threatmodel.json) (expired
acceptance, unmitigated threat, unmodelled boundary crossing).

Then ask the retrospective question: did any incident, pentest finding or bug bounty
report in the last period match a threat we missed? If so, the method, not just the
model, needs fixing.

## Threat Model as Code

| Tool                | What it is                                                                                | Status (2026-10)                                                             | Choose it when                         |
| ------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- |
| OWASP Threat Dragon | Diagramming app (web/desktop); STRIDE, LINDDUN, CIA, CIA-DIE, PLOT4ai; JSON models in Git | Active; v2.6.2 May 2026                                                      | Workshops, mixed audiences             |
| OWASP pytm          | Python DSL; generates DFD, sequence diagram, threat report                                | Active; 1.4.0 Jul 2026                                                       | Engineers who want models in the repo  |
| Threagile           | YAML model + rule engine, risk reports                                                    | No tagged releases; best-effort maintenance — check activity before adopting | Rule-based checks on YAML architecture |
| JSON + checker here | Minimal schema, stdlib validator                                                          | Bundled                                                                      | CI gate with no extra dependency       |

A minimal pytm model (boundaries, actor, server, datastore, flows) and the commands
that render its DFD and threat report are in [METHODS.md](references/METHODS.md#pytm).

Generated threats are a starting list, not a model: rule engines cannot know your
business logic, so the abuse cases and decisions are still yours.

## Integrating into the SDLC

**Design review gate.** A full model (or an update to the existing one) is required
before build when a change: creates a trust boundary or external integration;
introduces a new class of data (personal, payment, health, secrets); changes
authentication, authorisation or tenancy; adds an AI model, agent or tool with side
effects; or exposes a new entry point to the internet.

**Per-PR threat model delta.** Most changes do not need a workshop; they need three
lines in the pull request, reviewed by a security champion:

```markdown
## Threat model delta

- [ ] No new entry point, trust boundary, data class or privilege — no update needed
- New/changed elements or flows: <IDs, e.g. F7 export-to-S3>
- Threats added/changed: <IDs> · Decisions: <mitigation IDs / acceptance owner + expiry>
```

Keep the model in the repository (`threatmodel.json` or `tm.py`), give it a
CODEOWNERS entry, and gate it in CI:

```yaml
# .github/workflows/threat-model.yml
name: threat-model
on:
  pull_request:
    paths: ['threatmodel.json', 'scripts/threat_model_check.py']
permissions: {}
jobs:
  check:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - run: python3 scripts/threat_model_check.py threatmodel.json --strict
```

**Cadence.** Review on the `next_review` date, after every significant incident, and
before every pentest — the model is the best pentest scope there is.

## Output Template

Every model, whatever the tool, carries the same fields: system (owner, review dates,
scope, assumptions), assets, actors, trust boundaries, elements, data flows, entry
points, threats (STRIDE, targets, likelihood, impact, decision, residual risk, owner)
and mitigations (ASVS references, status, owner, evidence). The JSON/YAML template,
field rules and a Markdown report skeleton are in [TEMPLATE.md](references/TEMPLATE.md).

## Best Practices

- **Model before you build, update as you change.** A design flaw found in review costs a
  conversation; found in production it costs a migration.
- **Keep it small enough to read in one meeting.** Depth goes into attack trees on the
  few threats that matter, not into more rows.
- **Name an owner for the model and for every threat.** Unowned threats are never closed.
- **Make every acceptance expire.** Six to twelve months, shorter for high risk; the
  checker fails an expired acceptance so the decision is taken again consciously.
- **Turn high threats into tests.** An abuse-case test is evidence that survives
  refactoring; a checkbox is not.
- **Include the people who know the system.** Developers find the realistic threats;
  security staff bring the catalogue. Neither alone produces a good model.
- **Pair LINDDUN with STRIDE whenever personal data flows.** Privacy harm often comes
  from features working as intended.

## Anti-Patterns

- **The once-a-year PDF.** It is out of date the week after it is written and nobody
  checks it against the code.
- **Tool output as the model.** Rule engines produce generic threats; without business
  context and decisions they are noise that buries the real ones.
- **CVSS on design threats.** CVSS needs a concrete vulnerability and its exploitability
  metrics; applying it to hypotheses produces precise-looking nonsense.
- **"Accepted" with no owner or expiry.** That is not acceptance; it is abandonment.
- **Boundaries around boxes, not trust.** Drawing a boundary per server while missing
  the one between your code and the LLM that reads untrusted email.
- **Threats phrased as controls** ("missing WAF"). State what the attacker does and to
  which asset; the control is the answer, not the question.
- **Security team models alone.** The result describes the system the security team
  imagines, not the one that ships.

## Reference Documentation

- [STRIDE Catalogue](references/STRIDE_CATALOGUE.md) — typical threats and controls per
  element type (external entity, process, data store, data flow, trust boundary) with
  ASVS 5.0 references, plus LINDDUN prompts and AI/agent additions
- [Template](references/TEMPLATE.md) — JSON and YAML model template, field rules,
  Markdown report skeleton, PR delta template and review checklist
- [Methods](references/METHODS.md) — PASTA stage by stage, attack-tree notation and
  costing, OWASP Risk Rating worked example, ATT&CK mapping, facilitation guide
- [`scripts/threat_model_check.py`](scripts/threat_model_check.py) — completeness and
  coverage checker (stdlib only), with [examples](scripts/examples/)

## Resources

- [Threat Modeling Manifesto](https://www.threatmodelingmanifesto.org/)
- [OWASP Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html)
- [OWASP Developer Guide — Threat modelling](https://devguide.owasp.org/en/04-design/01-threat-modeling/)
- [LINDDUN privacy threat modelling](https://linddun.org/)
- [OWASP Risk Rating Methodology](https://owasp.org/www-community/OWASP_Risk_Rating_Methodology)
- [OWASP ASVS 5.0](https://github.com/OWASP/ASVS/tree/master/5.0)
- [OWASP Threat Dragon](https://owasp.org/www-project-threat-dragon/)
- [OWASP pytm](https://github.com/OWASP/pytm)
- [Threagile](https://github.com/Threagile/threagile)
- [MITRE ATT&CK](https://attack.mitre.org/)
- [FIRST CVSS v4.0](https://www.first.org/cvss/v4.0/specification-document)
