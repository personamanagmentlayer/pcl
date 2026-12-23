# The Design Plan

_Read when converting an approved spec into the technical plan, contracts and data model._

`plan.md` answers HOW. It is the **only** artefact in the spec folder where a technology may be
named, and it exists to be checked at G2 — not to be admired. Everything below refers to
`specs/042-invoice-export/`.

## 1. What belongs in the plan, and what does not

| Belongs in `plan.md`                       | Lives elsewhere                                               |
| ------------------------------------------ | ------------------------------------------------------------- |
| Architecture decisions and their verdicts  | The reasoning behind each → `research.md` (§4)                |
| The Constitution Check table (§3)          | Durable cross-spec decisions → `ADR-###`                      |
| The component and boundary map             | Entities, invariants, state machines → `data-model.md` (§5)   |
| Cross-cutting mechanisms                   | Wire shapes, operations, payloads, errors → `contracts/` (§6) |
| The testing strategy per level             | Task ordering, files, parallelism → `tasks.md`                |
| Risks, Complexity Tracking, open questions | Requirements and acceptance criteria → `spec.md`              |

Three exclusions, each routinely violated:

- **No requirements.** Behaviour in the plan that no `FR-###` describes is unspecified behaviour:
  file a scope delta and re-enter at SPECIFY (S11, S14). The plan must never become the quiet source
  of truth for what the system does.
- **No task list.** It makes G3 unreviewable — nobody can then tell which ordering decisions came
  from the plan's constraints and which were improvised.
- **No code.** Ten lines to disambiguate a decision is fine; a module skeleton is an implementation
  that skipped G3.

`plan.md` is an index plus a set of verdicts. The depth lives in the sibling artefacts.

## 2. Mandatory sections

| #   | Section                        | Contains                                                                               | The G2 check on it                              |
| --- | ------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 1   | **Context & constraints**      | Spec number, constitution version, externally imposed constraints, inherited non-goals | Every constraint names its source               |
| 2   | **Constitution Check**         | The article-by-article table (§3), run twice                                           | Every article has a row and a verdict           |
| 3   | **Architecture decisions**     | One line each, linking to an `ADR-###` or a `research.md` entry                        | No decision without a link                      |
| 4   | **Component / boundary map**   | Components, responsibilities, dependency direction, the FR IDs each carries            | Every FR owned by exactly one component         |
| 5   | **Data model reference**       | The entity list, pointing at `data-model.md`                                           | Every Key Entity from `spec.md` appears         |
| 6   | **Contracts reference**        | The files in `contracts/`, their owning spec, their consumers                          | Every boundary-crossing FR has an element (§6)  |
| 7   | **Cross-cutting concerns**     | Authn/authz, errors, observability, configuration, migration, **rollback**             | Rollback is written down, not implied           |
| 8   | **Testing strategy per level** | Unit, contract, integration, e2e, performance — what each proves                       | Every AC class has a level that owns it         |
| 9   | **Risks**                      | `RISK-###`: likelihood, impact, mitigation, and the **trigger**                        | Every risk has a trigger, not just a mitigation |
| 10  | **Complexity Tracking**        | Justified violations (§3)                                                              | Each has an owner and an expiry                 |
| 11  | **Open technical questions**   | `OQ-###` that are technical rather than product                                        | None blocks a planned task                      |

A risk with a mitigation but no trigger is a risk nobody notices materialising. The trigger is the
observable: "the nightly export exceeds 6 minutes", not "performance degrades".

## 3. The Constitution Check (S9)

The constitution is a numbered set of articles ratified once per repo (G0). The plan template turns
each article into a gate. The output is a table:

| Article                       | Verdict       | Evidence                                                                                   |
| ----------------------------- | ------------- | ------------------------------------------------------------------------------------------ |
| I. Library-first              | PASS          | Export logic ships as an internal library with a CLI entry point; the API is a thin caller |
| II. Platform standards        | PASS          | Uses the platform's standard job runner and telemetry conventions                          |
| III. Test-first (strict TDD)  | PASS          | `tasks.md` wave 2 is entirely test tasks; no implementation task precedes its test (S8)    |
| VII. Simplicity (≤3 projects) | **VIOLATION** | 4 projects — see Complexity Tracking `CT-001`                                              |
| VIII. Anti-abstraction        | PASS          | Handlers use the framework's own request and response types; no wrapper layer              |
| IX. Integration-first testing | PASS          | Contract tests run against `contracts/openapi.yaml` before any handler exists              |

Six rules:

1. **Every article gets a row.** An article with no row is an article nobody checked, invisibly.
2. **Verdicts are `PASS`, `VIOLATION`, or `N/A` with a reason.** "Partially" is not a verdict; it is
   a violation that is embarrassed about itself.
3. **Evidence is a pointer a reviewer can open** — a file, a wave in `tasks.md`, an ADR ID. "We
   discussed it" is not evidence.
4. **A violation has exactly two legal outcomes** (S9): remove it, or record it in Complexity
   Tracking with a justification, a named owner and an expiry. "Accepted" is not a third outcome.
5. **The check runs twice**: on the initial design, and again once the data model and contracts
   exist — complexity shows up in the contract, not in the architecture diagram. Record both, and
   mark the second as post-design.
6. **The constitution outranks the plan.** If they disagree, the plan changes or the constitution is
   amended through GOVERN. It is never overridden in place by a single spec.

Complexity Tracking entry:

```
CT-001  Fourth project: a separate export worker
  Article violated:  VII (simplicity — project-count budget of 3)
  Why needed:        an export runs for minutes and must survive a deploy; in the API process, a
                     rolling restart is coupled to NFR-006's 10-minute p95 budget.
  Simpler alternative rejected:  in-process background task — a rolling deploy cancels in-flight
                     exports, so FR-008's resume path would be masking a self-inflicted failure.
  Owner:             <name>
  Expiry:            <date> — revisit when the platform job runner (research.md R-004) ships.
```

**An expiry with no date is a permanent exception pretending to be temporary.** At expiry the entry
is removed, or re-justified with a new date and the owner's name again. Re-justification is a
decision someone makes, not a default the calendar grants.

## 4. `research.md`

One entry per resolved unknown. Nothing else goes in this file.

```
R-003  Export delivery for large batches                                     closes OQ-002
  Decision:    The export is produced asynchronously; the requester receives a tracking reference
               and polls it.
  Rationale:   NFR-006 permits 10 minutes at p95. No practical client tolerates a synchronous call
               of that length, and FR-008's resume-after-failure behaviour needs a durable job
               record in any case.
  Alternatives rejected:
    - Synchronous response with a streamed body — rejected: FR-008 requires a durable record that a
      streamed response does not create, and client-side timeouts are outside our control.
    - Nightly scheduled batch only — rejected: FR-001 allows an on-demand request, and SC-001's
      30-minute target cannot be met by a job that runs once a day.
  Consequence: a job store and a tracking reference enter the data model (data-model.md, ExportJob);
               the contract gains a status operation (contracts/openapi.yaml).
  Evidence:    spike T-901, 1 day, timeboxed (references/workflow.md §12).
```

Five rules:

1. **A technology choice with no rejected alternative was not a decision — it was a default.** Record
   at least one alternative and why it lost. If you evaluated nothing, write that: "no alternative
   evaluated; chosen because it is the platform standard (Article II)". That is honest and
   reviewable. Silence is neither.
2. Every entry names the `OQ-###` it closes, or states "no OQ — recorded for the next reader".
3. **The Consequence line is what makes the file useful later**: it names what else changed, which is
   how a future reader finds the blast radius of a reversal.
4. **Entries are append-only.** A reversal adds an entry superseding the old one by ID; the old entry
   stays, marked superseded. Delete it and the team relitigates the same choice in a year.
5. **Promote durable decisions to `ADR-###`.** If a future spec in this repo would have to
   re-litigate it, it is an architecture decision record, not a research entry.

## 5. `data-model.md`

Per entity: identity, ownership, the fields that carry meaning (not every column), invariants,
lifecycle, retention, and the FR IDs it serves.

Six rules:

1. **Every Key Entity named in `spec.md` appears here** — a mechanical G2 check that
   `scripts/audit_spec.py` performs.
2. **Identity**: what makes two records the same record, and who assigns the identifier.
3. **Ownership**: exactly one component may write the entity. Multiple writers is the single most
   common reason an invariant cannot be enforced anywhere.
4. **Invariants are always-true statements, each naming how it is enforced.** An invariant with no
   enforcement mechanism is a hope.
5. **Every transition is labelled with its trigger and the FR that mandates it.** Unlabelled
   transitions are how "how did it get into that state?" defects are born.
6. **Deletion and retention are stated** for every entity carrying personal or financial data, with
   the NFR they satisfy.

```
ExportJob — state machine

                 ┌──────────────┐   worker claims   ┌───────────┐
   request ─────>│  Requested   │──────────────────>│  Running  │
   (FR-001)      └──────┬───────┘                   └─────┬─────┘
                        │ cancel                          │
                        v                 all batches ────┴──── a batch fails
                 ┌──────────────┐         committed  │          │
                 │  Cancelled   │         (FR-007)   v          v
                 └──────────────┘              ┌───────────┐  ┌──────────┐
                                               │ Completed │  │  Failed  │
                                               └───────────┘  └────┬─────┘
                                                                   │ retry (FR-008)
                                                                   └──> Running

   Terminal:  Completed, Cancelled.
   Rejected:  retry from Completed or Running (FR-022); second concurrent retry (FR-024).

INV-1  An ExportJob's invoice set is fixed at creation (FR-023).
       Enforced by: the set is materialised as job-item records inside the transaction that creates
       the job; no other code path inserts into that collection.
INV-2  A manifest entry exists at most once per (export, invoice) pair (FR-008, AC-008.1).
       Enforced by: a uniqueness constraint on the pair, plus single-writer ownership by the worker.
INV-3  At most one non-terminal ExportJob exists per (tenant, billing period) (FR-004).
       Enforced by: a partial uniqueness constraint restricted to non-terminal states.
```

An invariant expressed only in application logic is one a future migration script will violate.
Prefer the storage-level constraint, and say so in the Enforced-by line.

## 6. `contracts/` (S13)

**A contract is a generated artefact of the plan, never improvised during implementation.**

1. Written **before any handler exists**, reviewed like code, committed in the spec folder:
   `contracts/openapi.yaml`, `schema.graphql`, `*.proto`, `events/*.json`.
2. The implementation is verified **against** it by contract tests in CI (Article IX). Reading the
   contract and hoping is not verification.
3. The header carries its owning spec: `x-owning-spec: 042-invoice-export`. One owner at a time
   (`references/workflow.md` §9).
4. **Every operation, field, message and error traces to an FR.** An element tracing to nothing is
   scope nobody specified — remove it, or file a delta (S14).
5. **Every boundary-crossing FR appears in a contract.** One that does not is how integrations break
   at the last moment.
6. Improvising a field mid-implementation is a G5 drift finding. Stop, amend the contract, re-run the
   contract tests, record the delta, continue.

How a contract change re-enters the loop:

| Change                                                                                              | Re-enters at | Re-gates                                                                           |
| --------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------- |
| Additive and optional (optional field, new operation, new event type)                               | PLAN         | G2 (contract review), G3 (traceability)                                            |
| Breaking (removed or renamed element, narrowed type, tightened validation, changed error semantics) | **SPECIFY**  | G1, then G2, G3 — it alters what consumers were promised, a requirement-level fact |
| Non-semantic (description, example, tag, ordering)                                                  | PLAN         | Contract lint only                                                                 |

Contract _design_ — resource modelling, error format, pagination, compatibility, versioning — is
`api-design-expert`'s territory. This file governs only _when_ the contract is produced, _who owns
it_, and _what re-opens the loop_.

## 7. The simplicity and anti-abstraction gates

Two articles do most of the work in a real Constitution Check, because they are the two an
enthusiastic plan always trips over.

**Simplicity — the project-count budget.** Default: three projects (say, one service, one library,
one test harness); a fourth requires a Complexity Tracking entry. The number is arbitrary; its
_function_ is not — it forces the fourth project to be argued rather than assumed. Choose your own
number in the constitution, but choose one.

**Use the framework directly.** No wrapper around the web framework, the ORM, the HTTP client or the
test runner "for flexibility". A wrapper costs a translation layer, hides the framework's own
documentation from everyone who joins later, and is almost never exercised for the swap it was built
to permit. If one is proposed, the plan names the concrete second implementation that will use it.

**The three-strikes rule.** No abstraction until three concrete call sites exist and the third
actually differs from the first two. Two call sites is a coincidence; an abstraction built at the
first encodes a guess about the second.

Checks to run while filling the table:

| Question                                                                                                                     | If yes                           |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Does a new project or module exist only to hold one class?                                                                   | Fold it into its caller          |
| Does an interface have one implementation and no test-double need?                                                           | Delete it; use the concrete type |
| Does a layer translate a type into a near-identical type?                                                                    | Delete the layer                 |
| Is a pattern (repository, factory, mediator, bus) present with no second implementation and no testing need that demands it? | Remove it                        |
| Does a config flag or extension point have exactly one value or extension anywhere, tests included?                          | Inline it                        |

The counter-rule, so this does not harden into dogma: **an abstraction demanded by a requirement is
not speculative.** `FR-006` ("Where multi-currency billing is enabled…") specifies variation, so a
currency-conversion seam has a requirement ID behind it and passes Article VIII. Speculative
generality is generality with no requirement ID behind it. That is the whole test.

## 8. Worked excerpt — `specs/042-invoice-export/plan.md`

```markdown
# Plan — 042 Invoice Export

Spec: specs/042-invoice-export/spec.md (G1 passed) Constitution: v<n> (see .specify/memory)

## 1. Context & constraints

C-1 Manifests are retained for seven years (NFR-007). Source: Finance Compliance.
C-2 The accounting package accepts one file per period in its published import format.
Source: vendor integration guide — an external constraint, not a choice (§7 of
references/requirements.md).
Non-goals (from spec): scheduled exports; export of draft invoices; credit-note netting.

## 2. Constitution Check (run 1 of 2; post-design run in §12) [table as in §3 above]

## 3. Architecture decisions

D-1 Asynchronous export with a tracking reference. → research.md R-003 (OQ-002)
D-2 The manifest is the system of record for what was sent. → ADR-017
D-3 Export runs in a dedicated worker process. → research.md R-005, CT-001
D-4 Resume granularity is the batch, not the invoice. → research.md R-006

## 4. Component map (dependencies: api → core; worker → core. No cycle.)

billing-api accepts and reports on export requests FR-001, FR-003, FR-009, FR-022
export-core (lib) selects, batches, writes the manifest FR-002, FR-005, FR-008, FR-023
export-worker runs jobs, commits batches, emits events FR-004, FR-007, FR-024
notifications delivers the completion notice FR-007

## 5. Data model → data-model.md

BillingPeriod, Invoice, ExportJob, ExportJobItem, ExportManifest, ManifestEntry — every Key
Entity in spec.md is present.

## 6. Contracts → contracts/ x-owning-spec: 042-invoice-export

openapi.yaml request, status, manifest retrieval FR-001, FR-009, FR-005
events/export.completed.json completion event → notifications FR-007

## 7. Cross-cutting

Authorization: the finance-administrator role gates every operation (FR-015).
Errors: one error model; the open-period (FR-003) and not-retryable (FR-022)
rejections are distinct, named conditions.
Observability: per-job duration and batch counters feed the NFR-006 p95 measurement; SC-002's
intervention rate derives from the Failed→Completed transition count.
Migration: additive only, no backfill.
Rollback: disable the worker by configuration; in-flight jobs land in Failed and are
retryable under FR-008 once re-enabled. No data is discarded.

## 8. Testing strategy

unit · contract · integration · e2e · performance — one line each, naming what the level proves
and which ACs it owns (performance owns AC-006.1).

## 9-11. Risks · Complexity Tracking · Open technical questions

RISK-001 A period reopened after close invalidates ASM-002. Trigger: any reopen event in the
period ledger. Mitigation: FR-003 rejects open periods, making the failure visible
rather than silent. Owner: <name>.
CT-001 See §3. OQ-005 Batch size for resume — blocks no task before T-009.
```

## 9. Reviewer's checklist for a plan

Answer each with yes or a blocking comment. A "no" anywhere means G2 has not passed.

1. Does every section in §2 exist, with content rather than a heading?
2. Does the Constitution Check have a row per article, every verdict PASS / VIOLATION / N/A-with-a-
   reason, and was it run a second time after the data model and contracts existed?
3. Does every VIOLATION have a Complexity Tracking entry with a rejected simpler alternative, a named
   owner and a dated expiry (S9)?
4. Does every architecture decision link to an `ADR-###` or a `research.md` entry, and does every
   research entry name a rejected alternative — or state explicitly that none was evaluated, and why?
5. Is every FR owned by exactly one component in the map, and does every component carry at least one?
6. Does every Key Entity from `spec.md` appear in `data-model.md` with an owner and its invariants,
   does every invariant name how it is enforced, and is every state transition labelled with an FR?
7. Do the contracts exist, lint clean, carry `x-owning-spec`, and trace every element to an FR — and
   does every boundary-crossing FR have a contract element (S13)?
8. Does the plan introduce behaviour that no requirement describes? (If yes: delta, S14.)
9. Did an implementation leak survive G1 and get ratified here (`references/requirements.md` §7)?
10. Is rollback written down, including what happens to work in flight?
11. Does every risk have an observable trigger, not only a mitigation?
12. Does every NFR have a testing level that owns proving it, and does the load profile exist?
13. Could DECOMPOSE proceed without making a single design decision? If not, the plan is incomplete
    and G3 will absorb decisions nobody reviewed.
