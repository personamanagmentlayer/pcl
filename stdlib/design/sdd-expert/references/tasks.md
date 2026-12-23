# Task Decomposition

_Read when decomposing an approved plan into executable tasks, or reviewing a task list before handing it to agents._

DECOMPOSE makes **no decisions**. Every design choice was made and reviewed at G2; a task list that
needs a new decision means the plan was incomplete and the decision is about to be made by whoever
picks up the task, unreviewed. Examples continue from `specs/042-invoice-export/`.

## 1. The task contract

Every task carries exactly these fields. A task missing one is not ready to hand to an agent.

| Field          | Rule                                                                            |
| -------------- | ------------------------------------------------------------------------------- |
| `T-###`        | Local to the spec, monotonic, never reused. Qualify across specs as `042/T-009` |
| Title          | One imperative line, verb first, no `and`                                       |
| **Satisfies**  | The requirement and AC IDs this task delivers (S7)                              |
| **Files**      | Every path it will create or modify — declared _before_ execution               |
| **Depends on** | Task IDs, never prose                                                           |
| **Verify**     | The command that proves it, and the expected result                             |
| Size           | S / M / L (§2)                                                                  |
| Wave           | Assigned in §4                                                                  |

```
T-011  Implement batch commit with resume from the last committed batch
  Satisfies:   FR-008, AC-008.1, AC-008.2, AC-008.3
  Files:       src/export_core/batches.py, src/export_core/manifest.py
  Depends on:  T-009, T-010
  Verify:      pytest tests/billing/test_retry.py -k resume  →  3 passed (T-EXP-020..022)
  Size:        M
  Wave:        4
```

Four rules the fields exist to enforce:

1. **Verify is a command a reviewer can paste.** "Tests pass" is not a verification line; it is a
   claim. The expected result is part of it — "3 passed", not "green".
2. **Files are declared in advance.** This is the only thing that makes `[P]` checkable (§4). An
   agent that needs to touch an undeclared file has either found new work (§7) or mis-scoped the
   task; both need a human, and neither is a reason to edit the file.
3. **Two tasks may not declare the same file** unless one depends on the other.
4. **Every requirement is cited by at least one task, and every task cites at least one
   requirement** (S7). The two directions catch different defects: an uncited requirement is work
   nobody will do; an uncitable task is work nobody asked for. `scripts/audit_spec.py` checks both.

## 2. Sizing

**One task is one agent session, one reviewable diff, one green test run.**

| Size | Diff            | Guidance                                            |
| ---- | --------------- | --------------------------------------------------- |
| S    | under ~50 lines | A test file, a schema field, a configuration change |
| M    | ~50–200 lines   | The normal task. Most of the list should be M       |
| L    | ~200–400 lines  | Acceptable once or twice per spec, with a reason    |
| XL   | more            | Not a task. Split it                                |

Symptoms of an oversized task:

- The title contains `and`, `then`, or a comma list.
- It cites more than about four requirement IDs.
- Its files span more than two components from the plan's component map.
- Its Verify line has more than one command.
- You cannot say what a reviewer would look at first.
- It requires a design decision — that decision belonged in `plan.md`, and G2 passed too early.
- It contains a sub-checklist. A checklist inside a task is a wave of tasks in disguise.

Undersized is rarer but real: a task whose diff is one line and whose verification is the type
checker is a step inside another task. Merge it. The cost of a task is the review and the context
switch, not the typing.

## 3. Ordering

```
1. Setup            repo scaffolding, dependencies, CI, test harness, fixtures — only what this spec needs
2. Contracts & tests generate the contract; contract tests; a failing test for every AC
3. Models           entities, invariants, migrations
4. Services/domain  the logic the ACs describe
5. Boundaries       endpoints, adapters, UI — shaped by the contract that already exists
6. Integration      wiring, configuration, cross-component paths
7. Polish           observability, docs, performance work the NFR tests demand, cleanup
```

Two rules carry the weight.

**Test tasks precede implementation tasks, without exception** (S8; Spec Kit's constitution Article
III — no implementation before tests are written, approved and confirmed failing). The mechanism is
in the Verify lines: the test task's Verify asserts the test **fails for the stated reason**; the
implementation task's Verify asserts it passes. A single task that writes both is unreviewable,
because nobody downstream can tell whether the test was written to fit the code.

**Contracts precede everything they constrain** (S13; Article IX, integration-first testing). A
handler written before its contract produces a contract shaped like that handler, and the contract
review then rubber-stamps an implementation detail.

Performance tests are the one ordering nuance worth naming: they are authored in wave 2 with
everything else and are expected to fail on _capacity_, not on absence, until the implementation
exists. Say so in the task, so a red performance run in wave 2 is not read as a defect.

Within a layer, order by the dependency graph, never by the file tree.

## 4. Parallelism: `[P]` and waves

`[P]` means exactly one thing: **this task touches no file that any other `[P]` task in the same wave
touches.** It does not mean independent-ish, small, safe, or low-risk.

Building the graph:

1. One node per task; an edge from each declared dependency.
2. Reject cycles. A cycle is either two tasks that should be one, or a missing intermediate task.
3. Wave 1 is every task with no unmet dependency. Remove them and repeat (Kahn's algorithm).
   `scripts/audit_spec.py` computes this and prints the waves.
4. Inside a wave, partition by declared file sets. Disjoint sets get `[P]`; tasks sharing a file are
   serialised within the wave or pushed to the next one.

**The failure mode of two parallel agents on one file is not a merge conflict.** A conflict would be
a gift — it stops. What happens instead is silent: agent A rewrites a function while agent B adds a
branch to it; both diffs apply cleanly; each agent's tests passed in isolation; the merged behaviour
is wrong and no test covers the combination. This is why `[P]` is defined on _declared files_ rather
than on judgement, and why an agent touching an undeclared file must stop rather than proceed.

**The second failure mode is the junk-drawer file** — a module registry, a DI container, a package
`__init__`, a route table, a migration index. One shared file serialises an entire wave. Two
mitigations: make registration file-local (auto-discovery, decorators), or designate one task per
wave as the sole registrar and have the others depend on it.

Waves also give the only honest schedule number: the **depth of the graph**, not the number of tasks.
Adding agents widens waves; it never shortens the critical path.

## 5. Story slices beat layer slices

|                      | Layer-sliced (all models, then all services…) | Story-sliced (all of US-1, then US-2…)       |
| -------------------- | --------------------------------------------- | -------------------------------------------- |
| First useful merge   | After the last layer                          | After the first story                        |
| If scope is cut      | Everything is half-built                      | The lowest-priority story is dropped, intact |
| Feedback arrives     | After integration                             | After the first story                        |
| A blocked task       | Stalls the whole spec                         | Stalls one story                             |
| What a reviewer sees | Fragments                                     | A behaviour                                  |

**Story slices win**, and the reason is structural: the spec template already prioritises user stories
P1/P2/P3 and declares each one a standalone slice of functionality, independently testable and
independently deliverable as an MVP. A layer-sliced task list discards that property, and the P1/P2/P3
labels become decoration on a list that must be finished in full or not at all.

The exception is genuine: setup and shared foundations are layer-shaped. Keep them minimal and put
into wave 1 only what **P1** needs; foundations that only P3 requires arrive inside P3's slice.

The check: **delete every task belonging to US-3. Can you still merge a working, valuable
capability?** If not, the list is layer-sliced regardless of its headings.

## 6. Definition of Done

**Per task:**

1. The Verify command passes locally and in CI.
2. Only the declared files changed.
3. The traceability row for every cited AC carries its test ID (`references/acceptance.md` §8).
4. No new `[NEEDS CLARIFICATION]`, `TODO`, skipped test or commented-out assertion.
5. The diff is reviewable by someone who has read the plan and nothing else.

**Per story (a P-level group):**

1. Every task in the group is done.
2. Every AC of every FR in the story has a green, traced test (S8).
3. The story is demonstrable end to end **against the contract**, not through a test double at the
   boundary.
4. The instruments for the story's NFRs and SCs exist — you can produce the number today.
5. It could ship alone. If it could not, it was never a story (§5).

**Per spec** — this is G4, then G5 (`references/workflow.md` §2):

1. All stories done, contract tests green, traceability complete.
2. The audit finds no drift; every finding resolved as a delta (S14) or a written defect decision (S10).
3. Every `ASM-###` confirmed, or carried forward with its owner named.

## 7. A task that discovers new work

**A task does not expand.** It files a delta (S14).

1. **Stop at the point of discovery.** Nothing is implemented "while we're here".
2. **Record the finding**: what was discovered, which requirement it touches, what breaks if it is
   ignored.
3. **Classify it:**

| Finding                                    | Where it goes                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| A defect in existing behaviour             | Bug path (`references/workflow.md` §6)                                         |
| A requirement this spec is missing         | Delta → SPECIFY; re-gate the changed FRs only                                  |
| Work belonging to a different capability   | A new spec. Do not annex it                                                    |
| A plan decision that turns out to be wrong | Back to PLAN; Constitution Check re-run on the changed part                    |
| A refactoring opportunity                  | A new task in the polish phase, or its own spec. Never inside the current task |

4. If the task can still complete against its cited ACs, complete it. If it cannot, mark it blocked
   with the delta reference and stop — do **not** partially implement.

This is a hard rule rather than a preference because an expanded task defeats every other mechanism
simultaneously: its diff no longer matches its declared files (breaking `[P]` for everyone in the
wave), its Verify line no longer proves what it claims, its requirement citations become false, and
the traceability matrix starts lying without anybody editing it.

## 8. Tasks that must remain human

Mark them `[HUMAN]`. An agent may prepare the artefact; a person executes and signs.

| Class                   | Examples                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Credentials and secrets | Issuing keys, rotating secrets, granting roles, configuring an identity provider                                    |
| Production data         | Applying a migration to production, backfills, deletions, any export of personal data                               |
| Irreversible operations | Dropping a column or table, deleting a bucket, revoking a published contract element                                |
| External commitments    | Publishing a public contract, sending a deprecation notice, anything a customer sees first                          |
| Money                   | Anything that moves funds, changes prices or issues credits — in this domain, anything that writes an invoice total |
| Legal and compliance    | Retention decisions, data-residency changes, conformance statements                                                 |
| Gate sign-off           | G1–G5 are signed by named people (`references/workflow.md` §2)                                                      |

The pattern is two tasks and one dependency: the agent's task produces the migration script **and its
dry-run output**; the human's task reviews the dry run and applies it. One signature, one audit trail.

## 9. Estimating, honestly

Task counts are a planning artefact, not a promise. Put three statements in `tasks.md` and mean them:

- The count is accurate to roughly ±20% at G3 and is **expected to grow** by the deltas discovery
  produces (§7). A task list that never grows is a list where discoveries are being absorbed silently
  — which is the failure S14 exists to prevent.
- Sizes are for sequencing and reviewability, not for a schedule. Converting S/M/L into hours
  reintroduces the estimate as a commitment, and the first legitimate delta then reads as a slip.
- The useful number is the **wave depth** (§4): the parallel critical path. Report that, not the
  node count.

## 10. Worked excerpt — `specs/042-invoice-export/tasks.md`

Stories: **US-1 (P1)** request and receive an export of a closed period · **US-2 (P2)** retry a failed
export without duplicates · **US-3 (P3)** retrieve a past manifest for audit.

| W   | ID              | Title                                                                          | Satisfies                                            | Files (abridged)                                                     | Depends      |
| --- | --------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------- | ------------ |
| 1   | T-001 `[P]`     | Add the export test harness and the reference load fixture                     | NFR-006 (setup)                                      | `tests/conftest.py`, `tests/fixtures/periods.py`                     | —            |
| 1   | T-002 `[P]`     | Generate the export contracts from the plan                                    | FR-001, FR-005, FR-007, FR-009                       | `contracts/openapi.yaml`, `contracts/events/export.completed.json`   | —            |
| 2   | T-003 `[P]`     | Write failing contract tests from `openapi.yaml`                               | FR-001, FR-003, FR-009                               | `tests/contract/test_export_api.py`                                  | T-002        |
| 2   | T-004 `[P]`     | Write failing tests for export request acceptance and rejection                | AC-001.1, AC-001.2, AC-003.1                         | `tests/billing/test_export_request.py`                               | T-001        |
| 2   | T-005 `[P]`     | Write failing tests for manifest content and storage invariants                | AC-005.1, AC-005.2, INV-1..3                         | `tests/billing/test_manifest.py`, `tests/billing/test_invariants.py` | T-001        |
| 2   | T-006 `[P]`     | Write failing tests for retry, fixed scope and concurrency                     | AC-008.1..3, AC-022.1, AC-022.2, AC-023.1, AC-024.1  | `tests/billing/test_retry.py`                                        | T-001        |
| 2   | T-007 `[P]`     | Write the NFR-006 performance profile (fails on capacity until wave 6)         | NFR-006, AC-006.1                                    | `tests/perf/test_export_throughput.py`                               | T-001        |
| 3   | T-008           | Add ExportJob, ExportJobItem and ManifestEntry with their invariants           | FR-004, FR-023, INV-1..3                             | `src/export_core/models.py`, `migrations/*_export_job.sql`           | T-005, T-006 |
| 4   | T-009 `[P]`     | Implement invoice selection and batching for a closed period                   | FR-002, FR-023, AC-023.1                             | `src/export_core/selection.py`                                       | T-008        |
| 4   | T-010 `[P]`     | Implement manifest assembly with per-invoice uniqueness                        | FR-005, AC-005.1, AC-005.2                           | `src/export_core/manifest.py`                                        | T-008        |
| 4   | T-011           | Implement batch commit with resume from the last committed batch               | FR-008, AC-008.1..3                                  | `src/export_core/batches.py`                                         | T-009, T-010 |
| 5   | T-012 `[P]`     | Implement export request acceptance and open-period rejection                  | FR-001, FR-003, FR-009, AC-001.1, AC-001.2, AC-003.1 | `src/billing_api/exports.py`                                         | T-003, T-009 |
| 5   | T-013 `[P]`     | Implement retry with state and single-retry rules                              | FR-022, FR-024, AC-022.1, AC-022.2, AC-024.1         | `src/billing_api/retries.py`, `src/export_core/locking.py`           | T-011        |
| 6   | T-014           | Wire the worker to claim, run and complete jobs, and emit the completion event | FR-004, FR-007, AC-004.1                             | `src/export_worker/runner.py`, `src/notifications/export.py`         | T-011, T-013 |
| 7   | T-015           | Add job duration and batch counters feeding the NFR-006 and SC-002 instruments | NFR-006, SC-002                                      | `src/export_core/telemetry.py`                                       | T-014        |
| 7   | T-016 `[HUMAN]` | Configure manifest retention and approve the deletion job's dry run            | NFR-007                                              | `config/retention.yaml` (+ dry-run output)                           | T-014        |

**Waves:**

| Wave | Tasks                          | Max useful agents | Note                                                                                  |
| ---- | ------------------------------ | ----------------- | ------------------------------------------------------------------------------------- |
| 1    | T-001, T-002                   | 2                 | No shared files                                                                       |
| 2    | T-003 … T-007                  | 5                 | **Every one must be observed failing for the right reason before wave 3 begins** (S8) |
| 3    | T-008                          | 1                 | Sole writer to the models module and the migration                                    |
| 4    | T-009, T-010 `[P]`; then T-011 | 2, then 1         | T-011 depends on both                                                                 |
| 5    | T-012, T-013                   | 2                 | Disjoint modules                                                                      |
| 6    | T-014                          | 1                 | The only task that writes the worker                                                  |
| 7    | T-015; T-016                   | 1 + a human       | T-016 blocks the G4 sign-off                                                          |

Depth is 7 waves; the widest wave is 5. Seven is the schedule number — a tenth agent changes nothing.

**Story grouping.** US-1 = T-001…T-005, T-008…T-010, T-012, T-014. US-2 = T-006, T-011, T-013.
US-3 = T-015, T-016 plus the manifest-retrieval slice of T-012. Deleting every US-3 task still leaves
a capability that requests, produces, delivers and retries an export — the §5 check passes.

**Coverage (the G3 check, S7).** Every FR in `spec.md` appears in the Satisfies column at least once —
FR-001 (T-002, T-003, T-012), FR-002 (T-009), FR-003 (T-003, T-004, T-012), FR-004 (T-008, T-014),
FR-005 (T-002, T-005, T-010), FR-007 (T-002, T-014), FR-008 (T-006, T-011), FR-009 (T-002, T-003,
T-012), FR-022 (T-006, T-013), FR-023 (T-005, T-008, T-009), FR-024 (T-006, T-013), NFR-006 (T-001,
T-007, T-015), NFR-007 (T-016). FR-006 (multi-currency) appears nowhere — it is scoped out of this
spec by `ASM-005` and must be either restored to the task list or removed from `spec.md`. **A gap
like this is exactly what G3 exists to catch, and it is caught by reading one column.**

## 11. Pre-flight checklist before handing the list to agents

1. Does every task have all eight fields from §1?
2. Is every Verify line a runnable command with an expected result?
3. Does every task cite at least one requirement or AC ID, and is every requirement cited (S7)?
4. Is the dependency graph acyclic, and does every dependency exist?
5. Is every `[P]` set within a wave file-disjoint, checked against the declared Files column?
6. Does any wave depend on a junk-drawer file that will serialise it (§4)?
7. Does every AC have a test task in wave 2 that precedes its implementation task (S8)?
8. Do the contracts get generated before any handler task (S13)?
9. Is the list sliced by story, and does deleting the lowest-priority story still leave something
   shippable (§5)?
10. Is every irreversible, credential-bearing, money-moving or production-data task marked `[HUMAN]`
    (§8)?
11. Does any task require a decision the plan did not make? If so, it goes back to PLAN, not to an
    agent.
12. Is `traceability.md` seeded with a row per AC, ready for the test IDs
    (`references/acceptance.md` §8)?
