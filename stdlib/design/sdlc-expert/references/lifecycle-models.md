# Life-Cycle Models

_Read when choosing or refitting the life cycle for a product, or working out which phase a piece of work is actually blocked at._

Most life-cycle arguments are arguments about batch size and evidence obligations, conducted in the vocabulary of methodology. This file replaces the vocabulary. The nine phases are fixed; what varies is how much ceremony each carries, and that is driven by the risk class (L2), never by taste.

## 1. The nine phases are a loop, not a line

```
   +-> 1 Intake --Committed--> 2 Specify --Specified--> 3 Design --Designed--+
   |                                                                        |
   |   +--------------------------------------------------------------------+
   |   |
   |   +-> 4 Build --Merged--> 5 Verify --Releasable--> 6 Release --Deployed-+
   |                                                                        |
   |   +--------------------------------------------------------------------+
   |   |
   |   +-> 7 Operate --Supported--> 8 Learn --Learned--> 9 Retire --Disposed
   |                                   |
   +------------- new demand ----------+

   Any gate may send work back to any earlier phase. That is the gate working.
```

Two properties make this a loop rather than a waterfall drawn in a circle:

- **Phase 8 feeds phase 1.** An outcome measurement that generates no demand is a report nobody acts on (L15). That arrow is what makes delivery a system rather than a conveyor.
- **The loop runs per change, not per project.** A copy fix and a payment-rails migration both traverse all nine phases — in forty minutes and four months. Phases are not calendar segments.

Phases overlap routinely: Design for the next slice runs while Build finishes the current one. What may not happen is a gate passed on an artefact that does not exist. Overlap is scheduling; skipping is a defect.

## 2. What each phase owes the next — as a contract

A phase hands the next a set of guarantees, and the receiving phase may refuse the handover. Stating this as a contract rather than a description is what makes "which phase is this blocked at?" answerable.

| Phase         | Owes the next phase                                                                                                                                    | Entitled to refuse                                                               | Gate           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | -------------- |
| **1 Intake**  | A demand with a named owner, an assigned risk class, a traceable origin — customer, incident, regulation, measured outcome (L1)                        | Anonymous work; "the CEO mentioned it"; anything with no requester to go back to | **Committed**  |
| **2 Specify** | A testable statement of behaviour and quality attributes, acceptance criteria attached, open questions marked rather than guessed                      | A spec naming the technology; criteria that cannot fail                          | **Specified**  |
| **3 Design**  | Decided architecture with rejected alternatives recorded (ADRs), a threat model, declared contracts for every boundary crossed                         | A design with no rejected alternative — that was a default, not a decision       | **Designed**   |
| **4 Build**   | Reviewed change on a green trunk, behind a flag if the release decision is not yet taken (L6, L7)                                                      | A long-lived branch; a red trunk; an unreviewed agent-authored diff (L17)        | **Merged**     |
| **5 Verify**  | Test evidence against the acceptance criteria, scan results, a named acceptance decision                                                               | "It works on my machine"; scans run but not read                                 | **Releasable** |
| **6 Release** | A signed, SBOM-bearing artefact built by the pipeline with attested provenance, a change record, and a rollback executed at least once (L3–L5, L8, L9) | A hand-built artefact; an untested rollback plan                                 | **Deployed**   |
| **7 Operate** | A service with an owner, an SLO, an alert wired to a human, a runbook, a declared support period (L12, L16)                                            | Ownership by "the team that wrote it"; an SLO with no error budget               | **Supported**  |
| **8 Learn**   | The measured outcome against the success criterion; post-incident actions filed with owners and dates (L15)                                            | A post-mortem with no change attached                                            | **Learned**    |
| **9 Retire**  | Deprecation notice served, consumers migrated, data disposed per its retention rule, EOL recorded                                                      | A shutdown with no notice period, no disposal evidence                           | **Disposed**   |

Diagnostic use: when work is stuck, find the first row whose _Owes_ column is unsatisfied. That is the real phase. Teams routinely believe they are blocked at Build when the unsatisfied contract is Design's — no contract was declared, so two services are being written against each other's guesses. A phase that never refuses a handover has no contract, only a label.

## 3. ISO/IEC/IEEE 12207:2017 mapped onto the nine phases

12207 organises software life-cycle processes into four groups (verified September 2026): Agreement (6.1), Organizational Project-Enabling (6.2), Technical Management (6.3), Technical (6.4). Its systems-engineering counterpart is ISO/IEC/IEEE 15288:2023, harmonised but not word-identical — note the edition gap.

| 12207 process                                                                                                                                                                                             | Where it lives here                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agreement (6.1)** — Acquisition, Supply                                                                                                                                                                 | Phase 1 Intake; `govern.md` §8 for supplier work                                                                                                                                                                 |
| **Organizational Project-Enabling (6.2)** — Life Cycle Model Management, Infrastructure Management, Portfolio Management, Human Resource Management, Quality Management, Knowledge Management             | The life-cycle charter itself (§7), the platform, `govern.md` §1 (portfolio and intake), `govern.md` §7 (durable documentation)                                                                                  |
| **Technical Management (6.3)** — Project Planning, Project Assessment and Control, Decision Management, Risk Management, Configuration Management, Information Management, Measurement, Quality Assurance | Decision Management → ADRs (`govern.md` §3) · Risk Management → the risk class (§5) · Configuration Management → the pipeline and `supply-chain.md` · Measurement → `metrics.md` · Quality Assurance → the gates |
| **Technical (6.4)** — Business or Mission Analysis; Stakeholder Needs and Requirements Definition; System/Software Requirements Definition                                                                | Phases 1–2 (delegated to `sdd-expert`)                                                                                                                                                                           |
| Architecture Definition; Design Definition; System Analysis                                                                                                                                               | Phase 3 Design                                                                                                                                                                                                   |
| Implementation; Integration                                                                                                                                                                               | Phase 4 Build                                                                                                                                                                                                    |
| Verification; Validation                                                                                                                                                                                  | Phase 5 Verify (`tdd-expert`)                                                                                                                                                                                    |
| Transition                                                                                                                                                                                                | Phase 6 Release                                                                                                                                                                                                  |
| Operation; Maintenance                                                                                                                                                                                    | Phase 7 Operate, then round the loop                                                                                                                                                                             |
| Disposal                                                                                                                                                                                                  | Phase 9 Retire — the process most organisations never perform                                                                                                                                                    |

**Good for** two things. A **vocabulary** auditors, prime contractors and safety assessors already accept — when a contract says "the supplier shall implement a defined life cycle", this is the noun list expected. And a **completeness check**: read the 30 processes and find the ones you perform by accident. Knowledge Management, Portfolio Management and Disposal are the usual holes.

**Not** a method, an order, or a maturity target. It says a Decision Management process exists; it does not say to write ADRs, review them, or delete the expired ones. Conformance is compatible with shipping badly. Use it as a coverage checklist and a contract translation layer, never as the design of your delivery system.

## 4. The life-cycle model decision

Four shapes are genuinely different. Choose on the drivers, not the ideology.

| Model                       | Batch                       | Release cadence               | Evidence produced                                         |
| --------------------------- | --------------------------- | ----------------------------- | --------------------------------------------------------- |
| **Continuous flow**         | One change                  | On merge, or on flag flip     | Per change, from the pipeline (L13)                       |
| **Iterative / incremental** | One iteration               | Per iteration, or on demand   | Per increment                                             |
| **Staged release trains**   | Many teams, fixed departure | Fixed calendar; board or wait | Per train, plus per change                                |
| **Regulated V-model**       | One verified configuration  | Per approved configuration    | Signed requirement ↔ verification traceability, per level |

| Driver                              | Continuous flow            | Iterative                        | Release train               | V-model                                        |
| ----------------------------------- | -------------------------- | -------------------------------- | --------------------------- | ---------------------------------------------- |
| **Deployment cost**                 | Near zero                  | Low                              | High (coordination)         | Very high (re-qualification)                   |
| **Reversibility**                   | Full, minutes              | Full, hours                      | Partial                     | None, or contractually forbidden               |
| **Regulatory audit need**           | Pipeline evidence suffices | Same, per increment              | Same, per train             | Signed per-level traceability, named approvers |
| **Hardware / third-party coupling** | None                       | Weak                             | Firmware or partner windows | Hardware qualification, certified toolchain    |
| **Cross-team coordination**         | None needed                | Rare                             | The point of the train      | Configuration-level                            |
| **Typical home**                    | SaaS behind feature flags  | Product with a UX review cadence | Mobile + backend + partner  | Medical device, avionics, rail signalling      |

**The wrong question.** "Are we agile or waterfall?" is about identity. The answerable questions are: _how large is the batch we are forced to release together, how expensive is it to reverse, and what evidence must exist before someone else accepts the risk?_ Those three answers pick the model. A team adopting continuous flow while its batch is forced into four-month firmware windows will accumulate undeployed merged work and call it a backlog.

**Mixing is normal.** The invoice service runs continuous flow; the payment-rails connector it calls sits behind a partner certification window and runs a train. Same repository, same pipeline, two cadences, because the _reversibility_ driver differs. Do not force one cadence onto both; force one _pipeline_ onto both (L3, L10).

## 5. Risk-proportionate ceremony (L2)

The single dial. Read down the Definition column until one matches; when two match, take the higher.

|        | Definition                                                                                                   | Examples (billing platform)                                                                                      | Gates                                                                   | Evidence                                                                                                                                     | Approver                                                          | Lead time           |
| ------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------- |
| **R0** | No production behaviour change, or fully reversible in one action with no data effect                        | Copy fix, dashboard tweak, patch bump with green tests, a doc                                                    | Merged, Deployed. Specify/Design/Learn skipped                          | Pipeline run + change record (L9)                                                                                                            | Pipeline only                                                     | Minutes             |
| **R1** | Behaviour change inside one service, reversible by redeploy, no schema or contract change                    | Fix invoice rounding on a tax edge; add an optional internal field; raise queue concurrency                      | + Releasable. Specify is one paragraph; Design folded into review       | Tests for the changed behaviour, scan results, rollback proven by prior redeploy                                                             | Reviewer + service owner (L12)                                    | Hours               |
| **R2** | New user-visible capability, additive contract change, new runtime dependency, or any change on a money path | Add invoice export; add a webhook event; cache the ledger read                                                   | All nine, Specify and Design proportionate; threat model may be a delta | Spec with acceptance criteria; ADR; contract diff; test evidence; SBOM + signature (L5)                                                      | Code owner + service owner                                        | Days                |
| **R3** | Breaking contract change, schema migration, authn/authz or PII-flow change, or cross-team coordination       | Split `invoices` into `invoices` + `invoice_lines`; deprecate `GET /v1/invoices`; change cross-tenant read rules | All nine, none folded                                                   | R2 evidence + migration plan with a forward-compatible window + rehearsed rollback (L8) + security review                                    | + architect + security owner                                      | 1–2 weeks           |
| **R4** | Irreversible, regulated, safety-relevant, or moves money outside the system                                  | Destructive migration dropping ledger history; switching payment processor; changing data residency              | All nine + a recorded change-authority decision                         | R3 evidence + regulator-mapped controls (`compliance.md`) + dual approval + a production-like dry run + declared support and EOL dates (L16) | Named change authority, accountable for the risk not the schedule | Declared in advance |

Three rules keep the dial honest:

1. **Assigned at Intake; revisable upward by evidence, never downward by deadline.** Discovering late that a change touches PII promotes it to R3. A Friday afternoon does not demote it.
2. **Nobody classifies their own R3 or R4 alone.** Self-classification with no second reader is how every organisation's R4 population mysteriously reaches zero.
3. **Rewrite the examples column.** Adopt the definitions; replace the examples with twenty real changes from your own last quarter, classified retrospectively. A class with no real examples is a class nobody uses.

The same R0–R4 scale sets agent autonomy envelopes — `fusion-flow`'s subject (L17). Classify once; let both consumers read the same number.

## 6. Gates are informational, not bureaucratic

A gate is a named point where an artefact is good enough to proceed from, or is not. Its purpose is to surface what is missing while it is still cheap. It is not an approval ritual and it is not a meeting.

| A real gate                                      | A bureaucratic gate                                |
| ------------------------------------------------ | -------------------------------------------------- |
| Has a checklist a reviewer runs in a timebox     | Has an attendee list                               |
| Sometimes sends work back                        | Has never sent anything back                       |
| Names what it guards and what evidence proves it | Names who signs                                    |
| Is passed by evidence the pipeline produced      | Is passed by a document written for the gate (L13) |
| Costs minutes at R1, days at R4                  | Costs the same at every risk class (L2)            |

**The test of a real gate: it has sent something back.** Record, per gate, the proportion of passes that were not first-time passes. A 0% return rate over a quarter means the gate measures nothing or runs after the fact. Delete it or repair it; do not keep it as reassurance. Instrumentation in `references/metrics.md`; the failure mode in `anti-patterns.md` § _Process by decree_.

## 7. Brownfield adoption: one gate at a time

You do not roll out a life cycle. Installing nine gates at once produces three weeks of enthusiasm, a wiki page, and a delivery system exactly as it was plus some new meetings. **Install one gate at a time, cheapest and most-violated first.**

| Step                                            | Do                                                                                                                                                                                       | Duration       | Exit criterion                                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------- |
| **1. Measure, do not propose**                  | Last 30 production changes. Per change: owner, risk class, traceable origin (L1)? Built by the pipeline (L3)? Rollback ever executed (L8)? SLO and runbook (L12)?                        | An afternoon   | A table of violation rates per invariant — the only evidence that wins the argument |
| **2. Install the cheapest, most-violated gate** | Usually **Deployed** (L3): block the deploy path on anything the pipeline did not produce. Sometimes **Committed** (L1): a required risk-class field at intake. Pick by the step-1 table | 1–2 weeks      | The gate exists in a tool, not a wiki                                               |
| **3. Informational, then blocking**             | Report-only for two to four weeks so everyone sees their own numbers; then blocking, with a logged, reviewed override path                                                               | 3–6 weeks      | It blocked something real and was not disabled                                      |
| **4. Add the gate the first one exposed**       | L3 almost always exposes L10 (environments differing in build) or L11 (secrets in the image). Follow the evidence out                                                                    | 2–4 weeks each | As step 3                                                                           |
| **5. Only then, the dial**                      | Write R0–R4 with real examples from step 1 and make gates conditional on the class. Not before — a dial with no gates behind it is a taxonomy                                            | 1 sprint       | An R0 change ships in minutes; an R3 does not                                       |

Do not reorder. The dial first produces a classification scheme that changes nothing; blocking-first (skipping step 3) produces a disabled CI job and a story about how process does not work here.

## 8. Hybrid reality: one portfolio, five risk classes

The realistic organisation runs an R4 payment-rails connector and an R0 marketing site in the same quarter, the invoice service in between. Two failure modes bracket it:

| Failure mode                    | Symptom                                                          | Mechanism                                                                                                                 | Repair                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **One ceremony for everything** | A typo fix takes three weeks and four approvals                  | Ceremony was set by the portfolio's highest-risk system and applied uniformly, because uniformity is easier to administer | Classify per change (§5). Publish the R0 path and make it genuinely fast, or nobody believes anything else |
| **No ceremony anywhere**        | A destructive migration ships on a Friday because "we move fast" | The org optimised for the median change and has nothing that notices the tail                                             | Classify per change. The R3/R4 definitions are the mechanism; the second reader makes them bite            |

**Ceremony is a property of the change, not of the team, the system, or the quarter.** A system may carry a _default_ class — the ledger R2, the marketing site R0 — but a default is a starting point any change's own properties override upward. Record it in the life-cycle charter beside each system's owner, support period and EOL date (L16).

Cross-system changes take the maximum class of any system touched. An "R0 config change" flipping a flag in the ledger is not R0.

## 9. Where the other skills plug in

Self-sufficient at the decision level — each phase carries its gate, invariant, artefact and risk-proportionate minimum — and delegating at the depth level. Duplicate the decision, never the method.

| Phase               | Decision this skill makes                                                             | Depth lives in                                                |
| ------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 2 Specify           | A spec exists, is testable, its acceptance criteria can fail                          | `sdd-expert`                                                  |
| 3 Design            | Decisions recorded with rejected alternatives; every boundary has a declared contract | `sdd-expert/references/design-plan.md` · `api-design-expert`  |
| 3, 5 Threat model   | It exists, and its findings are gated rather than filed                               | `references/security.md`                                      |
| 4, 5 Test strategy  | Test evidence proves the acceptance criteria, at the right level                      | `tdd-expert`                                                  |
| 4, 6 Pipeline       | Nothing reaches production unbuilt by it; artefacts signed and attested               | `build-pipeline.md` · `release-deploy.md` · `supply-chain.md` |
| 7, 8 Operate, learn | Owner, SLO, alert, runbook per service; every review changes something                | `operate-learn.md` · `metrics.md`                             |
| Any                 | Agent autonomy is bounded by the change's risk class                                  | `fusion-flow` (same R0–R4 scale) · `ai-in-sdlc.md`            |
| Any                 | Regulation maps onto gates; evidence is a pipeline by-product                         | `compliance.md`                                               |

Related: `quality-model.md` (turning "good" into gated attributes), `govern.md` (intake, ownership, decision rights), `anti-patterns.md` (when the process produces worse outcomes than none).
