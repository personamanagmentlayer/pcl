# The Spec-Driven Loop

_Read when running the spec-driven loop end to end, or deciding which gate a piece of work is currently blocked at._

The loop is a state machine, not a checklist. Work sits in exactly one mode, and it moves forward
only by passing the gate in front of it (S6). "We're kind of in PLAN but still clarifying the spec"
is not a state — it is G1 failing, and the correct action is to go back to SPECIFY.

## 1. The state machine

```
            ┌───────────── GOVERN ─── constitution · review · policy ──────────┐
            │                                                                  │
            v                                                                  │ amendment
      [G0] constitution exists                                                 │
            │                                                                  │
            v                                                                  │
intent ─> SPECIFY ─[G1]─> PLAN ─[G2]─> DECOMPOSE ─[G3]─> EXECUTE ─[G4]─> AUDIT ─[G5]─> merge
            ^  ^  ^         ^                                │           │  ^
            │  │  │         └──── contract change (S13) ─────┤           │  │
            │  │  └────────────── scope delta (S14) ─────────┘           │  │
            │  └───────────────── drift: spec or code is wrong (S10) ────┘  │
            └──────────────────── existing codebase, no spec ───────────────┘
```

AUDIT is the only mode with two entry points: at the end of EXECUTE as the convergence check (G5),
and cold, against an existing codebase or a stale spec folder, producing findings that re-enter at
SPECIFY. GOVERN is orthogonal — it runs on a different cadence (per repo, per quarter) and its
output constrains every other mode.

## 2. Gate reference

Each gate blocks the mode after it. Nothing passes a gate implicitly; a gate is passed when its
proof artefact exists and its sign-off is recorded.

| Gate   | Blocks     | Entry condition   | Exit criteria (all must hold)                                                                                                                                                                                                                                              | Proof artefact                                           | Signed off by                                                                    |
| ------ | ---------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **G0** | everything | A repo and a team | Constitution exists, articles numbered, version and ratification date present, gates derived from it are in the plan template                                                                                                                                              | `.specify/memory/constitution.md`                        | Tech lead + product owner, once per repo                                         |
| **G1** | PLAN       | `spec.md` drafted | Zero `[NEEDS CLARIFICATION]` (S4); every FR singular, verifiable, ID'd (S3); no technology named (S2); SC measurable and technology-agnostic (S5); Review & Acceptance checklist complete                                                                                  | `spec.md` + the completed checklist                      | Product owner (content) **and** tech lead (testability)                          |
| **G2** | DECOMPOSE  | G1 passed         | Constitution Check table all PASS, or each violation justified with a named owner and an expiry (S9); every Key Entity appears in `data-model.md`; contracts generated and lint-clean (S13); every FR mapped to a named component; every unknown resolved in `research.md` | `plan.md`, `research.md`, `data-model.md`, `contracts/`  | Tech lead; plus one reviewer outside the team for any public or partner contract |
| **G3** | EXECUTE    | G2 passed         | Every task cites the requirement IDs it satisfies and every requirement is cited by at least one task (S7); dependency graph acyclic; every `[P]` set is file-disjoint; every task has a verification command                                                              | `tasks.md` + `traceability.md`                           | Tech lead                                                                        |
| **G4** | merge      | All tasks done    | Every AC has an automated test that failed before its task and passes now (S8); contract tests green against `contracts/`; no task left in progress; no undeclared file changes                                                                                            | CI run + the traceability matrix with test IDs filled in | PR reviewer                                                                      |
| **G5** | close      | G4 passed         | No behaviour in code that no requirement describes; no requirement with no implementation; no contract element without a consumer or a producer; every deviation recorded as a delta (S14) or as a defect decision (S10)                                                   | `scripts/audit_spec.py` report attached to the PR        | Tech lead                                                                        |

**The gate is the artefact, not the meeting.** If a gate has been "verbally passed", it has not been
passed. If the artefact exists but nobody named in the table looked at it, it has not been passed
either — record the name.

## 3. The six modes

| Mode          | Input                                                      | Output                                                  | Done when                          |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------- |
| **SPECIFY**   | Intent: a request, a ticket, an incident, an audit finding | `spec.md`                                               | G1                                 |
| **PLAN**      | An approved `spec.md`                                      | `plan.md`, `research.md`, `data-model.md`, `contracts/` | G2                                 |
| **DECOMPOSE** | An approved plan                                           | `tasks.md`, `traceability.md`                           | G3                                 |
| **EXECUTE**   | An approved task list                                      | Code, tests, updated traceability                       | G4                                 |
| **AUDIT**     | Artefacts and/or a codebase                                | A findings list: drift, gaps, orphans                   | G5, or findings filed              |
| **GOVERN**    | Repo, team, portfolio                                      | Constitution, review process, spec index                | Constitution ratified and enforced |

SPECIFY writes only WHAT and WHY (S2). PLAN is the **only** place a technology is named. DECOMPOSE
introduces no new decisions — a task list that needs a design choice means G2 was passed too early.
EXECUTE writes no requirement — a requirement discovered during EXECUTE is a delta (§7).

## 4. Greenfield path

1. GOVERN once: ratify the constitution (G0). Do not skip it; the plan template's Constitution Check
   has nothing to check against, and every simplicity argument later becomes a matter of taste.
2. SPECIFY the first capability only. Not the product — the first capability that a user can
   observe working.
3. PLAN. Expect `research.md` to be long on a greenfield repo: every foundational choice is an
   unknown, and each one needs a rejected alternative (see `references/design-plan.md` §4).
4. DECOMPOSE with a setup wave first (repo scaffolding, CI, test harness) — but only the setup the
   first capability needs.
5. EXECUTE, AUDIT, merge. Then the second capability reuses the constitution and most of
   `research.md`, and its plan is a third the size.

Greenfield's characteristic failure is specifying six capabilities before implementing one. The
second spec is written far better after the first has shipped.

## 5. Brownfield path — adopt SDD without retro-speccing the system

**Retro-spec only what you are about to change.** A full as-built specification of an existing system
is a multi-month artefact that is stale before it is finished, and nobody reads it.

1. **Draw the seam.** Name the capability you are about to change and the boundary you will touch:
   an endpoint group, a module, a job, a table. Write it down in one sentence. Everything outside the
   seam is context, not scope.
2. **Characterize inside the seam.** Write as-built FRs describing what the code does _today_, each
   tagged `[AS-BUILT]` and each citing the evidence that proves it — a file and symbol, a test, or a
   production log query. An as-built requirement with no evidence is not a requirement; it is a guess.
3. **File the unknowns.** Behaviour you cannot pin down becomes `OQ-###`, never a plausible sentence
   (S4). Behaviour with no caller and no test is a candidate for deletion — file it as `OQ` too.
4. **Write the delta.** New and changed FRs sit alongside the `[AS-BUILT]` set with an explicit
   before/after. The spec's scope is the delta; the as-built block exists only to make the delta
   reviewable.
5. **PLAN against the architecture you have.** The Constitution Check will fail on pre-existing
   violations. Record them as grandfathered in Complexity Tracking with an owner and an expiry — do
   not pretend the codebase complies, and do not block the change on fixing the whole estate (S9).
6. **DECOMPOSE with characterization tests first.** The first wave pins current behaviour so the
   change is provable; see `references/tasks.md` §4.

Adoption sequencing for a team new to SDD: constitution first (it is cheap and it settles arguments),
then one medium capability end to end, then the bug path, then AUDIT on the highest-churn module.
Adopting all six modes at once produces ceremony and a backlash.

## 6. Bug-fix path

Four steps — assess, reproduce, fix, validate. In Spec Kit these are the bundled `bug` extension's
`/speckit.assess`, `/speckit.fix`, `/speckit.validate`, tracked under `.specify/bugs/`.

| Step          | Output                                                                                               | Rule                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Assess**    | Symptom, expected, actual, blast radius, severity, **the requirement ID that is violated**           | If no existing requirement is violated, the bug is a _missing requirement_ — that is a spec defect, and it re-enters at SPECIFY (S10) |
| **Reproduce** | One failing automated test, named and committed                                                      | No failing test, no bug. A bug you cannot reproduce is an `OQ`, not a fix                                                             |
| **Fix**       | The smallest change that turns that test green                                                       | Refactoring discovered on the way is a separate task, not part of the fix                                                             |
| **Validate**  | The new test plus the regression suite, and the spec updated if the assessment changed a requirement | Closing a bug without deciding whether the spec or the code was wrong is how drift starts                                             |

A bug spec is deliberately small — five fields and a test ID, not a `spec.md` — but it is **not
optional**, because it is the only place the S10 decision gets made in writing: was the code wrong,
or was the spec wrong? Skipping it means the next reader cannot tell whether the current behaviour
is intended.

## 7. Change path — a scope delta

New work discovered mid-flight does not get absorbed (S14). The sequence:

1. **Stop the task.** Do not widen it; see `references/tasks.md` §7.
2. **Record the delta** in `spec.md`'s Change Log: date, trigger, the FR/NFR IDs added, changed or
   removed, and the tasks added or removed. A delta with no requirement IDs is a rumour.
3. **Re-enter at SPECIFY** (S11) for the changed requirements only.
4. **Re-gate only what changed.** New or changed FRs re-pass G1. Re-pass G2 only if the plan, the
   data model or a contract changes — a purely additive AC on an existing FR does not reopen the
   plan. Re-pass G3 always, because traceability changed.

The three deltas that always reopen G2: a contract change (S13), a new external dependency, and any
change to an NFR target. The three that usually do not: a new AC on an existing FR, a clarified
wording with identical semantics, a changed SC instrument.

## 8. What a capability is, and how big a spec should be

A **capability** is an outcome a user or an operator can observe, name, and care about, delivered
across whatever layers it needs. "Invoice export" is a capability. "Add an index to `invoices`" is a
task. "Billing" is a portfolio.

Sizing heuristic: **one spec is the work a team can land in days to two weeks.** Concretely, the
healthy range is 1–3 user stories, 5–20 FRs, 1 contract surface, 10–40 tasks.

| Symptom                                                 | Diagnosis  | Repair                                                                                            |
| ------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| More than three P1 user stories                         | Too big    | Each P1 story is already an independently shippable slice — promote the extras to their own specs |
| More than ~25 FRs, or `tasks.md` past ~60 tasks         | Too big    | Split along the entity or the user-journey seam, not along layers                                 |
| Two incompatible edits to the same contract in one spec | Too big    | The spec spans two contract versions; sequence them as two specs                                  |
| The branch has been open more than two weeks            | Too big    | Cut a shippable slice, merge it, respec the rest                                                  |
| Reviewers cannot hold the spec in their head            | Too big    | Same                                                                                              |
| The title contains "and" or "plus"                      | Too big    | Split on the conjunction                                                                          |
| One FR that restates the spec title                     | Too small  | It is a task on an existing spec                                                                  |
| No user-observable outcome                              | Too small  | It is a task, or a refactor governed by the constitution                                          |
| The plan section would be empty                         | Too small  | Fold into the parent capability                                                                   |
| It is a defect in existing behaviour                    | Wrong path | Use §6                                                                                            |

## 9. Parallel specs and contract ownership

Multiple specs in flight are normal. Two specs owning the same contract is not.

- **One owner per contract file, at a time.** Record it in the file header
  (`x-owning-spec: 042-invoice-export`). The owner is a spec number, not a person.
- If a second spec needs a change to an owned contract, choose one: **sequence** the two specs;
  **split** the contract along its natural boundary and give each half an owner; or make the second
  spec **depend** on the first, consuming the contract as published and stubbing nothing.
- Two open branches must never edit intersecting paths, messages, or event names in the same
  contract. This is the one merge conflict that silently produces a shipped incompatibility, because
  both sides lint clean in isolation.
- Two specs may touch the same **data model** entity, but only one may change its invariants. The
  other declares a read-only dependency in its plan.
- Cross-spec references are qualified: `042/FR-003`, `042/T-011`. Bare `FR-003` always means "in this
  spec".

## 10. One branch, one spec, one number (S1)

- The number is a zero-padded three-digit integer, allocated when the spec folder is created,
  **monotonic, never reused, never renumbered** — it is the join key across the branch name, the
  folder, the commit trailers and the traceability matrix.
- Folder `specs/042-invoice-export/`, branch `042-invoice-export`. Same slug, no divergence.
- Task and requirement IDs are **local to the spec**. `T-001` in 042 has nothing to do with `T-001`
  in 043; qualify across specs (§9).
- A branch that contains commits for two spec numbers is a review defect. Split it.
- Renaming a capability changes the slug, never the number; leave a one-line redirect in the old
  folder if the rename happens after review.

## 11. When SDD is not worth it

The cost of the loop is real: roughly half a day of specification and planning for a two-week
capability, less once templates are in place. **Apply the loop when the cost of being wrong exceeds
the cost of writing it down.** That threshold is not a matter of taste; it is mostly a matter of
reversibility and blast radius.

| Work                                                                                    | Loop depth                                                                                 | Rationale                                                               |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| One-line fix with no behaviour change (log level, typo, dependency patch)               | None. PR description only                                                                  | Nothing to trace; the diff is the spec                                  |
| Throwaway spike, timeboxed, to be deleted                                               | None while it runs; one `research.md` entry when it ends (§12)                             | The artefact is the decision, not the code                              |
| Exploratory prototype shown to a stakeholder                                            | None — **but it may not ship.** If it ships, retro-spec first (S11)                        | Prototypes that ship unspecified are the main source of permanent drift |
| Bug with a known cause, one file                                                        | Bug path (§6). No plan, no tasks                                                           | The failing test is the gate                                            |
| Feature in one module, no contract change, under a day                                  | Lightweight spec: user story, 3–6 FRs with ACs, SC; tasks inline in the spec; no `plan.md` | Traceability still earns its keep; architecture does not                |
| Feature spanning modules, or changing any contract                                      | Full loop                                                                                  | S13                                                                     |
| Anything touching money, PII, authentication, a data migration, or an external consumer | Full loop, no exceptions, no "lightweight" variant                                         | The blast radius is irreversible                                        |
| Work three or more agents will execute in parallel                                      | Full loop                                                                                  | The task list _is_ the coordination mechanism                           |

Two failure modes, symmetric and equally common: ceremony (a full spec for a config change) burns
credibility and gets the practice abandoned; and shortcut (a payments change in a prototype branch)
produces exactly the untraceable behaviour the practice exists to prevent. Name which one your team
is currently doing.

## 12. Spikes, `research.md`, and closing an open question

A spike is not an exception to the loop; it is a task whose deliverable is a decision.

```
T-901 [SPIKE] Determine the export delivery mechanism for large batches   (OQ-002)
  Timebox:     1 day
  Question:    can a synchronous response carry a 50,000-invoice manifest within NFR-006?
  Deliverable: a research.md entry, not merged code
  Exit:        OQ-002 closed as a decision, or as ASM-003 with a named owner
```

Rules:

1. A spike has a **timebox** and a **question ID**. Without both it is unbounded exploration.
   Number spikes in a reserved block (`T-90x`): they are allocated during PLAN, before DECOMPOSE
   exists, and must not collide with the implementation list it will generate.
2. Its output is a `research.md` entry with Decision / Rationale / Alternatives rejected /
   Consequence. A decision with no rejected alternative was not a decision (see
   `references/design-plan.md` §4).
3. Spike code is **deleted by default**. Promoting it requires it to re-enter the loop as ordinary
   tasks under the plan. "The spike worked so we kept it" is how unspecified behaviour ships.
4. Closing an `OQ-###` is an edit to `spec.md`: replace the `[NEEDS CLARIFICATION]` marker with the
   decision, or with an `ASM-###` naming who is wrong if it is wrong (see
   `references/requirements.md` §8), add the OQ ID to the research entry, and note it in the Change
   Log. An OQ closed only in a chat thread is still open.
5. If the timebox expires with no answer, that is a result: record what was ruled out, re-timebox
   once, and if it fails again escalate the decision instead of extending the spike.
