# Acceptance and Success Criteria

_Read when turning a requirement into acceptance criteria, success criteria, or the tests that will prove it._

Two artefacts, two audiences, two clocks. An acceptance criterion gates the merge; a success
criterion gates the judgement of whether the capability was worth building. Examples continue from
`specs/042-invoice-export/`.

## 1. `AC-###.#` versus `SC-###`

|           | Acceptance criterion `AC-###.#`                                                                       | Success criterion `SC-###`                                                           |
| --------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Scope     | One requirement (it is a child of `FR-###`/`NFR-###`)                                                 | The whole capability                                                                 |
| Verdict   | Binary — passes or fails on a given run                                                               | Measured — a number against a target                                                 |
| Proved by | An automated test (S8)                                                                                | An instrument: query, dashboard, analytics event, survey                             |
| Clock     | Before merge, on every run                                                                            | After release, over a stated window                                                  |
| Owner     | Engineering — it blocks G4                                                                            | Product — it decides whether to build more                                           |
| Language  | Business language, no UI, URL, verb, status code, table (S2)                                          | Technology-agnostic (S5)                                                             |
| Example   | `AC-003.1` An export requested for an open period is rejected and the reason names the period as open | `SC-002` 95% of exports complete without manual intervention over two release cycles |

**Confusing the two is the most common spec defect**, and it fails in both directions.

An SC written as an AC ("the export shall be ten times faster") cannot run in CI, so G4 either blocks
forever or gets waived — and waiving one AC teaches the team that G4 is negotiable, which is the end
of S8. An AC written as an SC ("users find the export easy") is unmeasurable, so the binary behaviour
it was standing in for never gets specified and the implementation decides it silently.

**The diagnostic question: could this fail in CI on a pull request, with no production users and no
elapsed time?** Yes → acceptance criterion. No → success criterion.

An NFR sits between them and belongs on the AC side: it is a binding constraint on the built system,
verified pre-merge in a load test against a synthetic profile. `NFR-006` ("50,000 invoices within 10
minutes at p95") is AC-shaped. `SC-001` ("reconciliation time falls") is not — it depends on humans
doing their jobs in the world.

## 2. Given/When/Then, declaratively

```gherkin
# ✗ Imperative — tests the UI, breaks when a button is renamed
Given I am on the page /billing/periods/march
When I click "Export", choose "CSV" from the format dropdown and click "Confirm"
Then a row appears in the #exports table with the text "Running"

# ✓ Declarative — tests the behaviour, survives any interface
Given the March billing period is closed and contains 1,200 finalized invoices
When the finance administrator requests an export of that period
Then the export is accepted and reported as in progress
And the administrator is given a reference with which to track it
```

Six rules:

1. **Given is state, not navigation.** It names data and system state. A `Given` that names a page or
   a screen is setting up a test of the page.
2. **One `When`, one business action, one named actor.** A second `When` is a second scenario — or
   the first belongs in `Given` as established state.
3. **Each `Then` is one observable fact about the world**, not about a widget. `And` chains facts; it
   does not chain assertions about the same widget's attributes.
4. **No UI control, URL, CSS selector, HTTP method, status code, table or column name** (S2). If the
   scenario would break when the team renames a button, it is testing the button.
5. **Concrete in the `Given`, abstract in the `Then`** — unless the number _is_ the outcome. "1,200
   invoices" in the setup; "every finalized invoice appears exactly once" in the assertion.
6. Present tense, third person, actor named by role. "The finance administrator", not "I".

The mechanism lives in the step-definition layer, which is what makes a declarative scenario
reusable: the same text drives a fast in-process test today and an end-to-end test tomorrow, with no
edit to the spec.

## 3. Example Mapping

Example Mapping (Matt Wynne) is a 25-minute, timeboxed conversation that produces acceptance
criteria as a by-product of finding out what the team does not agree on. Four card colours:

| Colour     | Card                                     | Count              |
| ---------- | ---------------------------------------- | ------------------ |
| **Yellow** | The user story under discussion          | Exactly one        |
| **Blue**   | A business rule                          | A handful          |
| **Green**  | A concrete example illustrating one rule | Several per rule   |
| **Red**    | A question nobody in the room can answer | As few as possible |

**How to run it.** Three roles minimum — product, engineering, test. Put the yellow card down; write
the rules you already believe as blue cards beneath it; under each rule write green examples until
the rule feels pinned. The moment an example raises something nobody can answer, write a red card and
**move on without discussing it** — the discussion is the trap. Stop at 25 minutes.

**Read the finished table:**

| Signal                  | Meaning                                                    | Action                                                          |
| ----------------------- | ---------------------------------------------------------- | --------------------------------------------------------------- |
| Few blue, many green    | The rules are implicit; examples are doing the rules' work | Extract the rules from the examples before writing FRs          |
| More than ~6–8 blue     | The story is too big                                       | Split it; see `references/workflow.md` §8                       |
| Many red                | **The story is not ready.** Stop                           | Each red becomes a `[NEEDS CLARIFICATION]` and then an `OQ-###` |
| A rule with no examples | Nobody can say what the rule means in practice             | It is not yet a rule; get an example or an owner                |
| Finished early, no reds | Ready                                                      | Convert immediately, while the conversation is fresh            |

**Conversion is one-to-one**, which is why the technique earns its meeting:

```
yellow → US-#          blue → FR-### (rewritten in EARS, references/requirements.md §2)
green  → AC-###.#      red  → [NEEDS CLARIFICATION: …] → ASM-### or OQ-###
```

## 4. How many examples per rule

**The happy path, each boundary, each named error — and nothing else.**

- One example for the nominal case.
- One per boundary of every quantity the rule mentions: at the limit, and just past it. Add the
  just-below case only when the behaviour there differs.
- One per _distinct_ error response. Two inputs rejected for the same reason with the same message
  are one example.
- None for combinations of independent conditions. If two conditions do not interact, test them
  separately; a combinatorial grid is a signal the rule is really two rules.

Too many: examples that differ only in data the rule never reads. Too few: a rule with only a happy
path, which means nobody has asked what happens when it fails.

## 5. EARS-style acceptance criteria

GWT is not the only form. An AC can be written in EARS, which is tighter when the AC is a conditional
response with concrete values rather than a scenario with meaningful setup.

```
FR-001  When a finance administrator requests an export of a closed billing period, the billing
        service shall accept the request and provide a tracking reference.

  AC-001.1  When the requested period is closed and contains at least one finalized invoice, the
            billing service shall accept the request and return a tracking reference.
  AC-001.2  If the requested period contains no finalized invoices, then the billing service shall
            accept the request and produce an empty manifest.
```

| Prefer GWT when                                  | Prefer an EARS AC when                                       |
| ------------------------------------------------ | ------------------------------------------------------------ |
| The behaviour needs meaningful state setup       | The behaviour is a single conditional response               |
| Non-engineers will read and approve the criteria | The AC pins concrete values onto an already-EARS requirement |
| The example data itself carries the meaning      | You want the AC inline under the FR with no scenario block   |
| You will generate step definitions from the text | The test will be a plain unit test                           |

**Pick one style per spec, not per requirement.** Mixed styles make the review checklist ambiguous
and produce an inconsistent generated test list.

## 6. Success criteria that survive contact with reality

Six parts. Drop any one and the criterion becomes unfalsifiable.

| Part           | Question                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------ |
| **Baseline**   | What is the number today, measured how?                                                    |
| **Target**     | What number, in which direction, with what tolerance?                                      |
| **Instrument** | Which named query, dashboard, event or survey produces the number?                         |
| **Window**     | Over what period, starting from what event?                                                |
| **Population** | Which users, tenants or records are counted?                                               |
| **Agnostic**   | No technology named (S5) — an SC phrased around a chosen tool cannot survive a re-platform |

```
SC-001  Median elapsed time for a finance administrator to reconcile one closed billing period
        falls from 6h 10m — baseline taken from the finance team's own time log over the last
        three closed periods — to 30 minutes or less, measured from the first export request to
        the reconciliation sign-off event, for tenants with more than 500 invoices per period,
        evaluated over the two release cycles following general availability.
```

**If the instrument does not exist, building it is a task in `tasks.md`.** An SC whose measurement
plan is "we will look at it later" is decoration; it will never be evaluated, and the capability will
be declared a success by whoever shipped it. Where the baseline itself is unknown, "unknown" is
acceptable _only_ if measuring it is task T-001 and the target is stated as a relative improvement
against whatever that measurement returns.

## 7. Success-criterion anti-patterns

| Anti-pattern                                   | Why it fails                                                | Repair                                                             |
| ---------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| No baseline                                    | "Reduce reconciliation time" — from what?                   | Measure first; make the measurement a task                         |
| No instrument                                  | Nobody can produce the number, ever                         | Name the query or dashboard; add the task                          |
| Vanity metric                                  | "Exports created" rises whether or not anyone is better off | Pick a metric that gets worse when the user suffers                |
| Measurable only after the project is cancelled | "Churn falls" over 18 months                                | Add a leading indicator readable inside the window                 |
| Restates an FR                                 | "Exports complete successfully"                             | That is an AC. Delete it, or re-aim at the outcome                 |
| Names a technology                             | "p95 under 200ms on the new queue"                          | S5 — state the user-visible outcome; the latency belongs in an NFR |
| Target with no owner                           | Anyone can declare it met or missed                         | Name who reads the instrument and reports the number               |
| Unattributable                                 | Ten things shipped in the same release                      | Add a segment, a holdout, or an event boundary                     |

## 8. The `AC → test` link (S8)

The matrix itself — its columns, encodings, metrics and CI enforcement — is
`references/traceability.md`. Four rules belong here, because they are properties of the acceptance
criterion rather than of the matrix:

1. **One primary test per AC**, carrying a stable test ID in its name or as a marker, so the row can
   be regenerated mechanically rather than hand-maintained. Supporting tests are welcome and
   untracked.
2. **An AC with no test fails G4** — including NFR criteria. An NFR with no measurement test is an
   opinion with a number in it.
3. **An acceptance-level test with no AC** is a behaviour nobody specified. That is a G5 drift
   finding and it resolves by S10: either a requirement is missing or the code is doing something it
   should not.
4. **The AC is the unit of the row.** Do not trace at requirement granularity — an FR with three
   criteria and one test looks covered and is not.

## 9. From acceptance criteria to the TDD loop

The output of this file is a **test list**: one line per AC, ordered as the tasks will execute them.
That list is the input to red-green-refactor. How a single item is executed — writing the failing
test, observing the failure, the smallest change to green, then refactoring under green — belongs to
`tdd-expert`; see `tdd-expert/references/canon-tdd.md`.

The handshake between the two skills:

- DECOMPOSE emits a test task **before** its implementation task for every AC (S8; Spec Kit's
  constitution Article III). See `references/tasks.md` §3.
- Each test must be **observed failing for the right reason** before implementation starts. A test
  that passes the moment it is written means the AC was already satisfied — that is a scope delta to
  record (S14), not a test to delete.
- An AC is done when the test is green **and** its traceability row is filled. Green alone is not
  done.
- Refactoring happens under green and changes no AC. If an AC changes while refactoring, that is a
  specification change and it re-enters at SPECIFY (S11).

## 10. Finding the edge cases

Run this list against every FR. Each hit becomes a green example, then an AC.

| Class                  | Applied to invoice export                                                    |
| ---------------------- | ---------------------------------------------------------------------------- |
| Empty                  | A closed period with zero finalized invoices                                 |
| One                    | Exactly one invoice                                                          |
| Many                   | A normal period                                                              |
| Max                    | Exactly the capacity ceiling stated in the NFRs                              |
| **Over max**           | One above the ceiling — what is the observable behaviour?                    |
| Wrong type / malformed | A period reference that is not a period                                      |
| Wrong state            | An open period; a period already exported; a voided invoice; a draft invoice |
| Concurrent             | Two administrators request the same period at the same instant (FR-004)      |
| Duplicate / idempotent | The same request retried after a client timeout — one export or two?         |
| **Partial failure**    | The export fails after 800 of 1,200 invoices (FR-008)                        |
| Timezone / locale      | A period boundary at month end across tenant timezones; currency rounding    |
| Permission denied      | A user without the finance-administrator role                                |
| Ordering               | An invoice finalized _during_ the export                                     |
| Expiry / retention     | A manifest requested after its retention window                              |

Two rules. **Over-max and partial-failure always get an explicit AC**, because they are the two the
implementation will otherwise decide silently and inconsistently. And a class that genuinely does not
apply is recorded as `N/A — <reason>`, never omitted, so a reviewer can distinguish "considered" from
"forgotten".

## 11. Worked example: one story, end to end

**US-2 (P2)** — As a finance administrator, I retry a failed export without producing duplicates, so
that a transient failure does not force a manual reconciliation.

**Example Mapping output (25 minutes):**

```
[US-2 retry a failed export]
 ├── R1  A retry resumes; it never re-emits an invoice already in the manifest.
 │    ├── E1  Failed after 800 of 1,200 → retry → manifest holds 1,200 distinct ids; the first
 │    │       800 rows are unchanged.
 │    ├── E2  Failed at 0 of 1,200 → retry → behaves as a fresh export.
 │    └── E5  Retry itself fails at 950 → manifest holds 950 distinct ids; state is Failed.
 ├── R2  Only a Failed export can be retried.
 │    ├── E3  Export is Completed → retry rejected, current state reported.
 │    └── E4  Export is Running → retry rejected, current state reported.
 ├── R3  The set of invoices in an export is fixed when the export is first requested.
 │    └── E6  An invoice finalized between the two attempts is not included.
 └── R4  Retries do not overlap.
      └── E7  Two retries issued concurrently → exactly one runs.
 [?] How many automatic retries before an export stays Failed?   → red card
```

**Requirements and acceptance criteria:**

```
FR-008  While an export is in the Failed state, when the requester retries it, the billing service
        shall resume from the last committed batch and shall not re-emit invoices already present
        in the manifest.
  AC-008.1  Given an export that failed after 800 of 1,200 invoices
            When the requester retries it
            Then the manifest contains 1,200 distinct invoice identifiers
            And the first 800 manifest entries are unchanged.                         (E1)
  AC-008.2  Given an export that failed before committing any batch
            When the requester retries it
            Then the manifest contains every finalized invoice in the period exactly once.  (E2)
  AC-008.3  Given a retry that itself fails after 950 of 1,200 invoices
            When the export's state is inspected
            Then the manifest contains 950 distinct identifiers and the export is Failed.   (E5)

FR-022  If a retry is requested for an export that is not in the Failed state, then the billing
        service shall reject the retry and report the export's current state.
  AC-022.1  A Completed export is not retryable; the rejection names the state.          (E3)
  AC-022.2  A Running export is not retryable; the rejection names the state.            (E4)

FR-023  The billing service shall fix the set of invoices included in an export at the moment the
        export is first requested.
  AC-023.1  An invoice finalized after the first request and before a retry is absent from the
            manifest.                                                                    (E6)

FR-024  While a retry is in progress, the billing service shall reject further retries of the same
        export.
  AC-024.1  Of two retries issued concurrently for one export, exactly one runs; the other is
            rejected.                                                                    (E7)
```

**Test list handed to EXECUTE:**

| AC       | Test ID     | Test name                                                      |
| -------- | ----------- | -------------------------------------------------------------- |
| AC-008.1 | `T-EXP-020` | `test_retry_resumes_from_last_committed_batch`                 |
| AC-008.2 | `T-EXP-021` | `test_retry_after_zero_progress_exports_whole_period`          |
| AC-008.3 | `T-EXP-022` | `test_failed_retry_leaves_partial_manifest_without_duplicates` |
| AC-022.1 | `T-EXP-023` | `test_completed_export_is_not_retryable`                       |
| AC-022.2 | `T-EXP-024` | `test_running_export_is_not_retryable`                         |
| AC-023.1 | `T-EXP-025` | `test_export_scope_is_fixed_at_first_request`                  |
| AC-024.1 | `T-EXP-026` | `test_concurrent_retries_run_once`                             |

Seven examples produced four requirements, seven acceptance criteria and seven tests — a clean
one-to-one chain that `scripts/audit_spec.py` can verify without human reading.

The red card became `[NEEDS CLARIFICATION: how many automatic retries before an export remains
Failed? Owner: Finance Ops lead]`. No acceptance criterion above depends on it, because every example
is a _manual_ retry — so it converts to `ASM-004` ("this capability provides manual retry only;
automatic retry is out of scope"), owned, dated in the Change Log, and G1 is not blocked. Had one of
the seven ACs depended on the answer, G1 would have blocked and the correct action would have been to
get the answer, not to pick a number (S4; `references/requirements.md` §8).
