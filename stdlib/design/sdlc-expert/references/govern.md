# Governance

_Read when setting up intake, ownership, decision rights and the review loop around the life cycle._

Governance decides **what gets built, who is accountable, who may say no, and how that is reviewed.** It is not a committee. Judge every mechanism below by one test: does it change a decision that would otherwise have gone the other way?

## 1. Intake (phase 1)

A demand is accepted when it carries six things. Fewer, and the work becomes untraceable the moment the requester changes role (L1).

| Field                | Must contain                                                                                        | Rejected if                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Problem**          | The observable symptom and its evidence — support volume, a lost deal, an incident ID, a regulation | It is a solution ("add a bulk-export button") with no stated problem |
| **Requester**        | A named person who answers questions during Specify and accepts the outcome                         | "Sales"; "a customer"; a forwarded email                             |
| **Risk class**       | A provisional R0–R4 with the property that set it (`lifecycle-models.md` §5)                        | Unset, or R0 because someone wants it fast                           |
| **Affected systems** | Every service, dataset and consumer that changes or is read                                         | "The billing system", when three services are involved               |
| **Rough size**       | An order of magnitude: hours, days, weeks, quarters                                                 | A precise estimate — wrong, and it will be quoted back at you        |
| **Owner**            | The team accountable for delivering and operating it (L12)                                          | Unassigned; "whoever picks it up"                                    |

**Triage cadence.** One timeboxed session a week, thirty minutes, one visible queue. R0/R1 is classified and routed in seconds; R2 gets an owner and a Specify slot; R3/R4 gets a named second reader for the risk class first. Anything undecidable leaves with one question and one name, never "let's discuss offline".

**"No" and "not now" must be sayable, and must be said.** An intake that has never rejected a demand is a queue with a form on the front. Three legitimate answers:

- **No** — the reason in writing, once, as a criterion ("serves fewer than N accounts and costs more to operate than it returns"), not a mood.
- **Not now** — with what would change the answer and when it is revisited. Without a revisit date it is a "no" nobody had the nerve to say, and it teaches requesters to escalate rather than submit.
- **Yes, smaller** — the most common correct answer. Accept the problem, cut the solution, name what was cut.

Track the rejection rate: rejecting nothing is not prioritising; rejecting most things means an intake nobody trusts and shadow work elsewhere.

## 2. Ownership

**The service is the atomic unit of ownership, not the repository, the feature or the project** (L12). Projects end; services do not. An owner is accountable for six things and can be asked about any of them at any time:

| Accountability                       | Evidence it is real                                                           |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| The SLO and its error budget         | A dashboard the owner has looked at this month                                |
| Alert routing and the rota           | A page reached a human within the declared time, last quarter                 |
| Runbook currency                     | The last incident was resolved using it, or it was corrected                  |
| Dependency currency and CVE response | Time-to-patch on the last high-severity finding                               |
| Support period and EOL date (L16)    | Both exist in the catalogue and are in the future, or retirement is scheduled |
| Run cost                             | The owner can state it within 20%                                             |

**Mechanics.** Two artefacts, kept in sync by CI. `CODEOWNERS` maps paths to teams, gates merges, and is machine-checkable — a CI job fails on any path under `services/` with no owner. **The service catalogue** holds one record per running service: owner, rota, SLO, runbook URL, repository, dependencies, data classification, support period, EOL date, default risk class — generated from the repository where possible so it cannot drift silently. Both, not one: `CODEOWNERS` knows who reviews code, only the catalogue knows who is paged at 3am, and they are not always the same team.

**The orphaned service.** One whose owner dissolved, or was never assigned. Do not leave it to "whoever touched it last" — that produces neither maintenance nor a decision. Procedure: (1) establish who is actually paged today, often nobody because alerts route to a dead channel; (2) publish a **claim deadline** — the service, its traffic, cost, dependents and a date — to every plausible team; (3) on the deadline exactly two outcomes are allowed: a team claims it and completes the catalogue record within a week, or it enters phase 9 Retire with a deprecation notice to its dependents (L16). A third is permitted once: the platform team takes funded custodianship _with a decommission date_, without which it acquires twelve services and no capacity. An unowned service in production violates L12 and is the precondition for half of `anti-patterns.md`.

## 3. Decision rights

### RACI per gate

Every extra consulted party costs a day of latency.

| Gate           | Responsible        | Accountable                           | Consulted                                            |
| -------------- | ------------------ | ------------------------------------- | ---------------------------------------------------- |
| **Committed**  | Triage facilitator | Product owner                         | Service owner (feasibility, ops load)                |
| **Specified**  | Spec author        | Product owner                         | One engineer; security at R3+                        |
| **Designed**   | Designing engineer | Service owner                         | Architect; security; consumers of a changed contract |
| **Merged**     | Author             | Code owner                            | —                                                    |
| **Releasable** | Implementing team  | Service owner                         | QA or acceptance role, where one exists              |
| **Deployed**   | The pipeline       | Service owner; change authority at R4 | On-call at R3+                                       |
| **Supported**  | Service owner      | Service owner                         | Platform (capacity, cost)                            |
| **Learned**    | Capability owner   | Product owner                         | Everyone who filed an action                         |
| **Disposed**   | Service owner      | Product owner                         | Legal/data protection; every consumer                |

Two people accountable is nobody accountable. If a cell needs two names, that gate guards two decisions — split it.

### Meeting or document?

**A document** when the disagreement is about facts, trade-offs or consequences; when the decision outlives the people; when it must be auditable later. **A meeting** when the disagreement is about values or priorities, or when the parties have read the document and still disagree. A meeting held to _inform_ people of a decision is a document that was not written; a document circulated to _make_ a contested value judgement is a meeting avoided, and it will be re-litigated in Slack.

### Architecture decision records

The default instrument for any decision outliving its author. **A decision with no rejected alternative was a default, not a decision** — write the alternative down even when the choice is obvious, because in eight months the obvious will have changed.

The ADR format and its review treatment live in `sdd-expert/references/design-plan.md`. This skill decides only which changes require one (R2 and above, plus any R1 setting a precedent), where they live (with the code, versioned, never a wiki), and that Designed checks.

### Escalation when a gate is contested

Three levels, each timeboxed, each ending in a written outcome. **(1) Author and gatekeeper, 24 hours** — most contests are a missing fact; the resolution is appended to the artefact, not left in the review thread. **(2) The Accountable party for that gate, 48 hours** — they decide and record the rationale, and may decide against the gate, which is an override and is logged (`quality-model.md` §5). **(3) A named escalation owner**, no deadline but a standing slot; their output includes whether the gate itself should change.

**Every level-3 escalation is a gate design finding.** A gate escalated three times is wrong, whatever the people did.

## 4. Team Topologies, applied honestly

Four team types, three interaction modes (Skelton & Pais; verified September 2026):

|                           | Is, and in the billing example                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stream-aligned**        | A flow of work for one segment of the domain — billing platform owning the invoice service                                                                         |
| **Enabling**              | Helps a stream-aligned team over an obstacle; temporary by design — two months to get billing off the unmaintained renderer                                        |
| **Complicated-subsystem** | A part needing deep specialist expertise — the tax-rules engine, the reconciler                                                                                    |
| **Platform**              | An internal product accelerating stream-aligned teams — pipeline, runtime, telemetry                                                                               |
| **Collaboration**         | Two teams working together for a _defined period_ to discover something new — billing and payments designing the settlement contract. Expensive; needs an end date |
| **X-as-a-Service**        | One team consumes what another provides, with a contract — billing consumes the pipeline                                                                           |
| **Facilitating**          | One team mentors another, temporarily — security coaching threat modelling                                                                                         |

**What this fixes:** two things. **Cognitive load** — a team owning three domains, eleven services and two languages operates none of them well. And **hand-off latency** — every boundary a change crosses is a queue, and queues dominate lead time long before execution speed does.

**Renaming teams changes nothing.** Relabelling groups on Monday leaves the same cognitive load and hand-offs on Tuesday. What does something is unglamorous: moving a service between rotas; turning a Collaboration into an X-as-a-Service by writing the contract; giving an Enabling engagement an end date and honouring it. The test: **did any team's cognitive load measurably fall?** Count services on its rota, domains owned, request types triaged — before and after. All three unchanged means you renamed teams.

## 5. Change advisory versus change enablement

ITIL 4 renamed change management to **change enablement** and defines three change types — **standard** (pre-authorised, low-risk, repeatable, often automated), **normal** (assessed and authorised first) and **emergency** (expedited, reviewed after). It drops the requirement that every change pass a central CAB, delegating instead to a **change authority** proportionate to the change — possibly a peer review or an automated pipeline check (verified September 2026; check the current ITIL publication before quoting its wording).

| Risk class | ITIL 4 type                                                   | Change authority                     | Record                                             |
| ---------- | ------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------- |
| R0, R1     | **Standard** — pre-authorised from the catalogue              | The pipeline; the code owner         | Automatic (L9, L13)                                |
| R2         | **Standard** if it matches a catalogue entry, else **Normal** | Service owner                        | Automatic + the ADR                                |
| R3         | **Normal**                                                    | Service owner + architect + security | Migration and rollback plan                        |
| R4         | **Normal**, with a recorded authority decision                | Named change authority               | Full record, dual approval, dry-run evidence       |
| Any        | **Emergency**, during an incident                             | Incident commander                   | Retrospective record within 24 hours, never waived |

**Why a CAB that reviews every change makes reliability worse.** Three compounding mechanisms, none about competence. **Delay forces batching** — a weekly board means a week of accumulation, and large batches are harder to review, to attribute when they fail and to roll back, so change-failure rate rises and recovery slows. **Review quality decays with volume** — forty changes in ninety minutes is two minutes each, by people with no context on most; the board approves, it does not review. **Accountability moves away from knowledge** — once the board approves, the team that knows the system is no longer the party that accepted the risk, and behaves accordingly.

**The pre-approved standard change reconciles governance with flow.** A change _type_ — not an instance — is assessed once, its risk documented, its procedure and rollback specified, and added to a catalogue; thereafter every instance is pre-authorised and recorded automatically. Promotion criteria: procedure and rollback automated, the rollback executed at least once, blast radius bounded and stated, N runs as a Normal change without failure, an owner named. Demotion is automatic on a change failure; review the catalogue quarterly and delete entries with no instances in a year.

Aim for **most changes being standard**. That is the measurable output of change enablement: not lower change volume, a higher pre-authorised proportion.

## 6. The review loop

| Level       | Cadence                  | Reviewed                                                                                                                                    | Decides                            |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **Change**  | Per merge                | The diff against its requirement IDs; gates green; test evidence; risk class correct                                                        | Merge or not                       |
| **Release** | Per release              | Acceptance criteria; NFR targets; overrides used; rollback rehearsed; change record                                                         | Expose to users or not (L7)        |
| **Service** | Monthly                  | SLO attainment, error-budget burn, alert noise, runbook accuracy, debt, CVE age                                                             | What the next month protects       |
| **Quarter** | 90 minutes, fixed agenda | Delivery metrics; gate return rates; override counts; level-3 escalations; expired debt and ADR exceptions; unowned services; EOL dates due | What changes in the process itself |

Nothing is fixed during the quarterly session; it assigns. Two of its items decide the process rather than the work: a **gate at a 0% return rate** is a deletion candidate (§9), and a **high override count** means that gate is wrong or unagreed. It closes by publishing **one number** that cannot be gamed alone — change-failure rate paired with deployment frequency.

## 7. Documentation that survives

Four artefacts are worth maintaining, each owned by the team the catalogue names. Everything else is written for a moment; let it die.

| Artefact               | Trigger to update                                             | Decay test                                                     |
| ---------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| **Service catalogue**  | A new service, an ownership or SLO change, an EOL declaration | Three services at random — is the rota current?                |
| **ADRs**               | A decision that outlives its author, or the reversal of one   | Does the newest ADR post-date the newest architectural change? |
| **Runbooks**           | Every incident that used one, or found it wrong (L12, L15)    | Did the last responder follow it without improvising?          |
| **Life-cycle charter** | A gate added, removed or re-scoped; a risk class redefined    | Does it describe the pipeline that runs?                       |

**A document with no trigger to update it is already wrong.** The trigger is the only thing keeping documentation alive; a review cadence alone produces a quarterly ritual of reading stale prose and approving it. If you cannot name the event that forces an update, do not create the document — put the information in the artefact it describes.

The charter is the one document this skill insists on: the nine phases as your org runs them, the gates, R0–R4 with your own examples, who is accountable per gate, the override path, the ceremony budget (§9). Two to four pages — longer and nobody reads it, and then nobody follows it.

## 8. Contracts and third parties

When a supplier or partner does the work, four things change. ISO/IEC/IEEE 12207:2017's **Agreement processes** (Acquisition 6.1.1, Supply 6.1.2; verified September 2026) are the checklist for what the agreement must cover.

| Concern                  | What the agreement must say                                                                                                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Acceptance criteria**  | Testable, written before work starts, and the same criteria the supplier's own gates use. "Accepted when the customer is satisfied" invites a dispute                                                                        |
| **Evidence obligations** | What arrives with each delivery: SBOM and signature (L5), provenance (L4), test evidence against the criteria, scan results with a remediation SLA, a declared support period (L16) — contractual deliverables, not goodwill |
| **Pipeline conformance** | Whether the supplier builds in your pipeline or their own. If theirs, L3 and L4 apply to _their_ pipeline and you must be able to verify the attestation — agreed in the contract, not after delivery                        |
| **Exit and escrow**      | Source and build-toolchain escrow with a release trigger; a tested data export; a transition period with named people; who owns artefacts, data and IP at termination                                                        |

Two clauses worth insisting on: a **right to audit** the evidence (rarely exercised, decisive when needed), and **notification obligations** with a deadline for incidents and vulnerabilities in delivered components. Check the current edition of any standard before citing a clause number.

The failure mode is accepting on a demonstration: a demo shows the happy path on the supplier's machine and proves nothing the Releasable gate cares about.

## 9. The anti-bureaucracy budget

Ceremony is a cost paid on every change. Budget it as a ceiling — time on gates, reviews, records and approvals, excluding the work itself:

| Class  | Ceiling                      | If exceeded                                             |
| ------ | ---------------------------- | ------------------------------------------------------- |
| **R0** | ~0 — fully automated         | The pipeline is wrong, not the process                  |
| **R1** | ≤ 10% of the change's effort | Fold a gate into review, or automate its check          |
| **R2** | ≤ 20%                        | Specify and Design are being done at R3 depth by habit  |
| **R3** | ≤ 35%                        | Accept it; R3 exists because the alternative costs more |
| **R4** | Unbounded, stated in advance | At R4 the ceremony is the deliverable                   |

Measure it quarterly on five real changes. A team that cannot estimate it has never noticed the cost, which means it is higher than they think.

**The annual deletion ritual.** Once a year, list every gate, check, approval and required field, and ask of each: _what did this catch in the last twelve months?_ Anything with no instance is deleted — not suspended, deleted. Expect to remove two or three. Two objections: _"it is a deterrent"_ — name one change designed differently because it existed, or it is not one; _"compliance requires it"_ — cite the obligation, keep the gate, move it into the evidence set (`references/compliance.md`).

Deleting a gate that never caught anything is the cheapest credibility a process buys, and the only defence against ceremony inflation — otherwise monotonic, since every incident adds a check and nothing removes one.

Related: `lifecycle-models.md` (phases, gates, risk classes), `quality-model.md` (attribute ownership, override paths), `references/metrics.md`, `references/compliance.md`, `anti-patterns.md` (_The CAB queue_, _The orphaned service_, _Process by decree_).
