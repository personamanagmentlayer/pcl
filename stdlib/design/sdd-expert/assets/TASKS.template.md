# Task list — <capability name>

> **What this is.** The executable decomposition of `plan.md` into ordered, verifiable units of
> work. It is the bridge between design and code, and the artefact gate **G3** judges.
>
> **The two rules that make it useful.**
>
> 1. **Every task cites the requirement IDs it satisfies, and every requirement is cited by at
>    least one task** (S7). A task citing nothing is unjustified work; a requirement cited by
>    nothing is unbuilt scope. The audit reports both (`TR001`, `TR002`).
> 2. **Every task names how it will be verified** (S8). "Done" is a test that passes, a command
>    that exits zero, or an observation someone records — never a feeling.
>
> **Gate G3** passes when every requirement is traced, every task has a verification, no `[P]`
> conflict exists, and `traceability.csv` regenerates cleanly.
>
> **How to use it.** Copy to `specs/NNN-kebab-slug/tasks.md`. Work waves top to bottom. Delete the
> _italic_ guidance and the rows marked `— example, delete —`.
>
> Verify with `python scripts/audit_spec.py specs/NNN-kebab-slug`.

| Field             | Value                                               |
| ----------------- | --------------------------------------------------- |
| **Spec ID**       | `NNN`                                               |
| **Spec / Plan**   | `./spec.md` · `./plan.md` — both must be `approved` |
| **Owner**         | `<engineer accountable for delivery>`               |
| **Status**        | `draft` \| `in progress` \| `complete`              |
| **Branch**        | `NNN-kebab-slug`                                    |
| **Created**       | `YYYY-MM-DD`                                        |
| **Last reviewed** | `YYYY-MM-DD`                                        |

---

## Format

Each row is one task.

| Column         | Meaning                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| **ID**         | `T-###`. Stable, never reused, never renumbered.                                |
| **[P]**        | Parallel marker — see below. `P` or blank.                                      |
| **Task**       | One imperative sentence. If it needs "and", it is two tasks.                    |
| **Satisfies**  | The `FR-###` / `NFR-###` / `AC-###.#` IDs this task delivers. Never empty (S7). |
| **Files**      | The files this task creates or modifies. Concrete paths, not areas.             |
| **Depends on** | Task IDs that must complete first. Blank means "only the previous wave".        |
| **Verify**     | The command, test ID or observation that proves it is done (S8). Never empty.   |
| **Done**       | `[ ]` → `[x]`. Ticked only when Verify has actually been run.                   |

### The `[P]` rule

`[P]` means **this task touches no file that another `[P]` task in the same wave touches.**

That is the whole rule, and it is mechanically checkable: two `[P]` tasks in one wave listing the
same path is an error (audit check `TK002`). It is not a guess about difficulty, not a priority,
and not a promise that the tasks are independent in any other sense — only that they cannot
collide in the working tree.

A task that modifies a shared file (a router, a module index, a migration sequence, a lockfile)
is never `[P]`. When in doubt, leave it blank: a serialised task is slow, a corrupted merge is
slower.

### Wave ordering convention

Waves run in this order, and a wave does not start until the previous one is verified:

1. **Setup** — scaffolding, dependencies, fixtures, CI wiring. Nothing domain-specific.
2. **Contracts & tests** — contract files, then the _failing_ tests that hold them. Article 3
   means the tests in this wave must fail before wave 3 begins; a test that passes here is
   testing nothing.
3. **Models** — entities and persistence, driven by `data-model.md`.
4. **Services** — domain logic. No transport, no framework types.
5. **Interfaces** — transport, handlers, CLI, UI. Thin: they translate, they do not decide.
6. **Integration** — wiring, real dependencies, end-to-end paths, migration execution.
7. **Polish** — observability, documentation, performance work, cleanup of anything the
   Complexity Tracking table promised.

Deviating from the order is allowed; doing it silently is not. Record the reason in the wave
heading.

---

## Wave 1 — Setup

| ID      | [P] | Task                                                                                                 | Satisfies                     | Files                            | Depends on | Verify                                                  | Done |
| ------- | --- | ---------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------- | ---------- | ------------------------------------------------------- | ---- |
| `T-001` |     | _— example, delete —_ Create the `invoice-export` module skeleton with no transport dependency       | `FR-001`                      | `src/invoice_export/__init__.py` | —          | `python -c "import invoice_export"` exits 0             | [ ]  |
| `T-002` | P   | _— example, delete —_ Add period-boundary test fixtures for empty, single and 10 000-invoice periods | `FR-001`, `FR-002`, `NFR-001` | `tests/fixtures/periods.py`      | —          | `pytest tests/fixtures --collect-only` lists 3 fixtures | [ ]  |
| `T-003` | P   | _— example, delete —_ Wire the audit and test jobs into CI                                           | — _(infrastructure, exempt)_  | `.github/workflows/ci.yml`       | —          | CI run green on a no-op commit                          | [ ]  |
|         |     |                                                                                                      |                               |                                  |            |                                                         | [ ]  |

## Wave 2 — Contracts & tests _(must fail before Wave 3 — Article 3)_

| ID      | [P] | Task                                                                                   | Satisfies          | Files                                                    | Depends on | Verify                                                                                           | Done |
| ------- | --- | -------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------ | ---- |
| `T-004` | P   | _— example, delete —_ Write the export request/response contract                       | `FR-001`, `FR-003` | `specs/042-invoice-export/contracts/export.openapi.yaml` | `T-001`    | Contract lints clean; reviewed by the consuming team                                             | [ ]  |
| `T-005` | P   | _— example, delete —_ Write the failing contract test for a period containing invoices | `AC-1.1`           | `tests/contract/test_export_contract.py`                 | `T-004`    | `pytest tests/contract -k period_with_invoices` **fails** with an assertion, not an import error | [ ]  |
| `T-006` | P   | _— example, delete —_ Write the failing integration test for an empty period           | `AC-1.2`, `FR-002` | `tests/integration/test_empty_period.py`                 | `T-002`    | `pytest tests/integration -k empty_period` **fails**                                             | [ ]  |
|         |     |                                                                                        |                    |                                                          |            |                                                                                                  | [ ]  |

## Wave 3 — Models

| ID      | [P] | Task                                                                              | Satisfies           | Files                          | Depends on | Verify                                         | Done |
| ------- | --- | --------------------------------------------------------------------------------- | ------------------- | ------------------------------ | ---------- | ---------------------------------------------- | ---- |
| `T-007` |     | _— example, delete —_ Implement the `Export` entity and its lifecycle transitions | `FR-001`, `NFR-002` | `src/invoice_export/models.py` | `T-005`    | `pytest tests/unit/test_export_model.py` green | [ ]  |
|         |     |                                                                                   |                     |                                |            |                                                | [ ]  |

## Wave 4 — Services

| ID      | [P] | Task                                                                                                     | Satisfies          | Files                             | Depends on | Verify                                                         | Done |
| ------- | --- | -------------------------------------------------------------------------------------------------------- | ------------------ | --------------------------------- | ---------- | -------------------------------------------------------------- | ---- |
| `T-008` |     | _— example, delete —_ Implement period selection so that only invoices issued in the period are included | `FR-001`, `AC-1.1` | `src/invoice_export/selection.py` | `T-007`    | `pytest tests/contract -k period_with_invoices` now **passes** | [ ]  |
| `T-009` |     | _— example, delete —_ Implement the empty-period outcome with no file produced                           | `FR-002`, `AC-1.2` | `src/invoice_export/selection.py` | `T-008`    | `pytest tests/integration -k empty_period` now **passes**      | [ ]  |
|         |     |                                                                                                          |                    |                                   |            |                                                                | [ ]  |

## Wave 5 — Interfaces

| ID      | [P] | Task                                                                                  | Satisfies | Files                        | Depends on | Verify                                | Done |
| ------- | --- | ------------------------------------------------------------------------------------- | --------- | ---------------------------- | ---------- | ------------------------------------- | ---- |
| `T-010` |     | _— example, delete —_ Expose the export request and fetch operations per the contract | `FR-001`  | `src/invoice_export/http.py` | `T-009`    | `pytest tests/contract` green in full | [ ]  |
|         |     |                                                                                       |           |                              |            |                                       | [ ]  |

## Wave 6 — Integration

| ID      | [P] | Task                                                                                    | Satisfies          | Files                                  | Depends on | Verify                                                           | Done |
| ------- | --- | --------------------------------------------------------------------------------------- | ------------------ | -------------------------------------- | ---------- | ---------------------------------------------------------------- | ---- |
| `T-011` |     | _— example, delete —_ Run the full request → file → fetch path against a real datastore | `AC-1.1`, `AC-1.2` | `tests/integration/test_end_to_end.py` | `T-010`    | `pytest tests/integration` green; run twice to prove idempotence | [ ]  |
|         |     |                                                                                         |                    |                                        |            |                                                                  | [ ]  |

## Wave 7 — Polish

| ID      | [P] | Task                                                                                                    | Satisfies          | Files                                       | Depends on | Verify                                                                        | Done |
| ------- | --- | ------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------- | ---------- | ----------------------------------------------------------------------------- | ---- |
| `T-012` | P   | _— example, delete —_ Emit export-duration and outcome signals with the thresholds from `plan.md` § 7.3 | `NFR-001`          | `src/invoice_export/telemetry.py`           | `T-011`    | p95 duration visible on the dashboard; alert fires in a drill                 | [ ]  |
| `T-013` | P   | _— example, delete —_ Regenerate `traceability.csv` and confirm every requirement has a task and a test | — _(verification)_ | `specs/042-invoice-export/traceability.csv` | `T-011`    | `python scripts/audit_spec.py specs/042-invoice-export --tests tests` exits 0 | [ ]  |
| `T-014` |     | _— example, delete —_ Measure `NFR-001` at 10 000 invoices and 20 concurrent exports                    | `NFR-001`          | `tests/load/test_export_load.py`            | `T-011`    | p95 ≤ 30 s over 3 runs; numbers recorded in the PR                            | [ ]  |
|         |     |                                                                                                         |                    |                                             |            |                                                                               | [ ]  |

---

## Definition of Done

> A task is done when **every** line below is true of it. A wave is done when every task in it is
> done. The feature is done when every wave is done _and_ gate **G4** passes.

- [ ] The Verify column has actually been run, by the person ticking the box, on the current code
- [ ] Every requirement in Satisfies is demonstrably met — not "the code is there", but "the check
      that proves it passes"
- [ ] An automated test exists for every acceptance criterion the task claims (S8)
- [ ] No new `[NEEDS CLARIFICATION]`, `TODO` or `FIXME` was introduced in a spec artefact (S4)
- [ ] The constitution check in `plan.md` § 2 is still accurate after this change (S9)
- [ ] Any scope discovered during the task is in the delta log below, not silently absorbed (S14)
- [ ] Artefacts changed by this task are committed with the code, in the same change (S12)
- [ ] Code and spec still agree; where they do not, the disagreement is written down and decided
      (S10)

---

## Delta log — scope discovered during execution (S14)

> Work always finds things the spec did not know. Absorbing them silently is how a spec stops being
> true, and how gate **G5** starts failing. Every delta lands here on the day it is found, with a
> decision — even if the decision is "not now".
>
> **Spec-first (S11):** a delta accepted into scope is written into `spec.md` _before_ the code
> that implements it. The row below is the record of that, not a substitute for it.

| Date                             | Found in | What was discovered                                         | Kind            | Decision                                            | Spec change                                    | New/changed IDs             | Decided by         |
| -------------------------------- | -------- | ----------------------------------------------------------- | --------------- | --------------------------------------------------- | ---------------------------------------------- | --------------------------- | ------------------ |
| _— example, delete —_ 2026-02-11 | `T-008`  | Invoices can be back-dated into a closed period after close | Requirement gap | Accept into scope — it would produce a wrong export | `spec.md` § 5 + § 9 updated, `OQ-001` answered | `FR-005`, `AC-1.3`, `T-015` | Finance controller |
| _— example, delete —_ 2026-02-13 | `T-010`  | Consumers want the export filtered by customer              | New capability  | Reject — separate capability, separate spec (S1)    | None; recorded as non-goal in § 2.2            | —                           | Product owner      |
|                                  |          |                                                             |                 |                                                     |                                                |                             |                    |

**Kinds.** `Requirement gap` (spec is silent) · `Requirement wrong` (spec contradicts reality —
see S10) · `New capability` (belongs to another spec) · `Constraint discovered` (plan must change)
· `Estimate wrong` (no spec change, but say so).

---

## Traceability snapshot

_Regenerate rather than maintain by hand. `traceability.csv` in this folder is the machine-readable
form; this is the human summary a reviewer reads at gate **G3**._

| Metric                                     | Value                                                 |
| ------------------------------------------ | ----------------------------------------------------- |
| Requirements in `spec.md`                  |                                                       |
| Requirements with ≥ 1 task                 | _must equal the line above (S7)_                      |
| Requirements with ≥ 1 automated test       | _must equal the line above (S8)_                      |
| Tasks citing no requirement                | _must be 0, infrastructure tasks excepted and marked_ |
| Acceptance criteria with an automated test | _must equal the total (S8)_                           |
| Open deltas with no decision               | _must be 0 (S14)_                                     |
