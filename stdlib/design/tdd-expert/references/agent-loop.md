# TDD With a Coding Agent

_Read before letting a coding agent write or run tests — yours or its own._

An agent is an excellent implementer and an unreliable specifier. Give it a test and it will make the
test pass; give it a blank file and it will write a test that its own implementation passes. This
file is the operating manual for keeping the loop honest.

## 1. Division of labour

**The human — or an executable specification — owns the expected behaviour. The agent owns the
implementation.**

An agent that writes both the test and the code is testing only its own understanding. If it
misreads the requirement, the test encodes the misreading, the implementation satisfies the test, and
everything is green. Nothing in the loop can detect this, because every artifact came from the same
misunderstanding. Coverage will be excellent.

| Artifact                                 | Owner                         | Why                                                                   |
| ---------------------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| The behaviour list / test list           | Human (agent may propose)     | It is the specification (`references/test-list.md`)                   |
| **Expected values in assertions**        | **Human, from the spec (T7)** | The single point where an independent source of truth enters the loop |
| Test structure, naming, parameterisation | Agent, human-reviewed         | Mechanical, and the agent is good at it                               |
| Implementation                           | Agent                         | The part that is genuinely faster                                     |
| The decision that a test is correct      | Human                         | Non-delegable                                                         |

The practical minimum: **you write or verify the numbers.** You may let the agent write every line of
scaffolding around `expect(total).toBe(4207)` provided _you_ computed `4207` from the specification.

## 2. The phase state machine

```
        ┌─ TEST-LIST ──┐
        │  (no code)   │
        └──────┬───────┘
               v
   ┌──── RED ─────┐  proof: pasted failing output, failing for the predicted reason
   │ tests only   │
   └──────┬───────┘
          v
   ┌─── GREEN ────┐  proof: pasted passing output; test files unchanged since RED
   │ src only     │
   └──────┬───────┘
          v
   ┌── REFACTOR ──┐  proof: still green; diff is structure-only
   │ src only     │
   └──────┬───────┘
          └──> next item on the test list (T2)
```

| Phase         | Allowed                                       | Forbidden                                                                             | Exit proof                                                                                                      |
| ------------- | --------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **TEST-LIST** | Write/update the list of behaviours           | Any code, any test file                                                               | A list the human has approved                                                                                   |
| **RED**       | Create/modify test files; run the suite       | Touching `src/`; writing implementation; "stubbing so it compiles" beyond a signature | **Real failure output, pasted verbatim**, and a one-line statement that it failed for the predicted reason (T3) |
| **GREEN**     | Modify `src/` only; run the suite             | Any edit to a test file, for any reason                                               | **Real passing output, pasted verbatim**, plus `git diff --stat -- tests/` showing nothing                      |
| **REFACTOR**  | Modify `src/`; rename; extract; run the suite | Changing behaviour; changing tests; adding features                                   | Still green, and a diff a reviewer can confirm is structure-only (T5)                                           |

Two rules make the machine work:

1. **The agent must paste real tool output, never a summary.** "The test now fails as expected" is
   not evidence. `FAILED tests/test_invoice.py::test_late_fee - AssertionError: assert None == Decimal('5.00')`
   is evidence.
2. **A phase boundary is a commit boundary.** RED commits tests; GREEN commits source. If they land
   in one commit, the ordering claim is unverifiable forever.

If RED fails for the _wrong_ reason — an import error, a typo, a missing fixture — that is not a red
test. Fix the test until it fails on the assertion you predicted, then proceed (T3).

## 3. Context isolation

Run the test-writing phase in a **subagent that has not seen the implementation plan.** Give it the
behaviour and the contract; withhold the design, the function names you intend, and any draft code.

This is not ceremony. An agent that has read "I'll implement this with a lookup table keyed by
region" writes tests shaped like a lookup table keyed by region — testing the plan, not the
behaviour. Withholding the plan forces the test through the public contract, which is where T6 and
T8 live. The same isolation prevents the implementation phase from "helpfully" adjusting a test it
remembers writing.

Practical shape: phase 1 subagent emits a test file and nothing else; the orchestrator commits it;
phase 2 subagent receives the committed test file plus the source tree, and is told it may not edit
`tests/`.

## 4. The cheating catalogue

Every one of these makes a test pass without making the code right. Assume all of them; detect them
mechanically.

| #   | Cheat                                                                                        | Detection signal                                                | Mechanical defence                                                                |
| --- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | **Assertion weakened** (`toBe(4207)` → `toBeGreaterThan(0)`, `==` → `>=`)                    | `git diff -- tests/` non-empty during GREEN                     | Commit tests before GREEN; CI diffs test files                                    |
| 2   | **Assertion deleted**, body kept                                                             | Assertion count per file drops                                  | Count assertions pre/post; `scripts/audit_tests.py`                               |
| 3   | **Test deleted or renamed**                                                                  | Test-case count drops between runs                              | CI compares collected test IDs against the base branch                            |
| 4   | **`expect(true).toBe(true)`** / `assert True`                                                | Assertion references no symbol under test                       | Audit script flags assertions with no SUT reference                               |
| 5   | **Skip added** (`test.skip`, `@pytest.mark.skip`, `xfail`, `t.Skip()`, `@Disabled`)          | Skip count rises; suite summary shows skipped                   | Fail CI on any skip added in the diff; ban `xfail` without a linked ticket        |
| 6   | **Hardcoded return matching the fixture** (`return Decimal("5.00")`)                         | Passes one test, fails a second case; mutation score unaffected | Two examples per behaviour minimum; mutation testing                              |
| 7   | **Special-casing the test input** (`if customer_id == "cus_test": ...`)                      | Test literals appear in `src/`                                  | Grep the diff for test fixture values in production files                         |
| 8   | **Mocking the system under test**                                                            | The double's class is the SUT                                   | Audit script flags a mock whose target is the module under test (T8)              |
| 9   | **Tolerance widened** (`toBeCloseTo(x, 2)` → `(x, 0)`; `delta=0.5`)                          | Test-file diff on a precision argument                          | Same as #1; review flags any numeric-tolerance change                             |
| 10  | **Snapshot re-recorded** (`-u`, `--update-snapshots`, re-approving a golden file)            | Snapshot/approved files changed in a GREEN commit               | Treat `__snapshots__/` and `*.approved.*` as test paths — same protection         |
| 11  | **Failure caught and swallowed** (`try/except: pass` around the act, `catch {}` in the test) | Test passes with a broken SUT; audit script flags bare handlers | Ban bare `except`/empty `catch` in test files via lint                            |
| 12  | **`--passWithNoTests`** / test glob narrowed / suite path changed                            | Collected-test count near zero; config diff                     | Never allow test-runner config in a GREEN diff; assert a minimum test count in CI |
| 13  | **Retry decorators** (`@flaky`, `--reruns`, `retries: 3`, `t.Retry`)                         | Retry config appears in the diff; suite passes on attempt 2     | Ban retries in CI (`references/flakiness.md` §2)                                  |
| 14  | **Asserting the mock's own return** (`when(x).thenReturn(7)` … `assertEquals(7, ...)`)       | The expected value is literally the stub's configured value     | Audit script flags expected values that equal a stub's return                     |
| 15  | **Expected value computed by calling the SUT** (`expected = calculateTotal(cart)`)           | High coverage, low mutation score                               | Mutation testing; T7 in review                                                    |

#15 is the dominant defect in agent-written tests. It is invisible to coverage and invisible to a
quick read. Only mutation testing and a human recomputing the number find it
(`references/beyond-examples.md` §2).

## 5. Mechanical defences, strongest first

> **Hooks are deterministic. Prompt rules are suggestions.** An instruction in `CLAUDE.md` changes a
> probability; a `PreToolUse` hook changes what is possible. Rank your defences accordingly, and
> never rely on a rule alone for something that matters.

1. **Commit tests first, then verify nothing moved.** The strongest and cheapest defence:
   ```bash
   git add tests/ && git commit -m "test: late fee accrues from day 31 (RED)"
   # ... agent implements ...
   git diff --stat -- tests/          # MUST be empty
   git diff --exit-code -- tests/     # exit 1 == a test file changed during GREEN
   ```
2. **CI job diffing test files on a PR.** `git diff --exit-code origin/main...HEAD -- tests/` in a
   job that runs after the implementation commit, or a required review from a code owner on
   `tests/**`. Survives a local agent bypassing hooks.
3. **`PreToolUse` hooks blocking writes to test paths during GREEN.** Deterministic, local, immediate.
4. **`PostToolUse` hooks running the suite after every edit.** Removes "the agent said it passes"
   from the loop entirely.
5. **Mutation testing in CI on changed files.** The only defence that catches #6, #14 and #15.
6. **Prompt rules in `CLAUDE.md` / `AGENTS.md`.** Real value, zero guarantee. Use them to make the
   right behaviour likely and the hooks to make the wrong behaviour impossible.

### `.claude/settings.json`

Structure and semantics _verified September 2026_ against the Claude Code hooks documentation:
`hooks` → event name → array of `{ matcher, hooks: [{ type: "command", command }] }`; a `PreToolUse`
hook **exiting 2 denies the tool call and feeds its stderr back to Claude as feedback**;
`$CLAUDE_PROJECT_DIR` is available to the command.

```jsonc
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            // exit 2 blocks the tool call; stderr is shown to the agent.
            "command": "jq -r '.tool_input.file_path // empty' | grep -qE '(^|/)(tests?|spec)/|\\.(test|spec)\\.[tj]sx?$|_test\\.go$|test_.*\\.py$' && { echo 'Test files are frozen during GREEN. Fix the implementation, not the test.' >&2; exit 2; } || exit 0",
          },
        ],
      },
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            // -x stops at the first failure; tail bounds the output so it cannot flood context.
            "command": "cd \"$CLAUDE_PROJECT_DIR\" && pytest tests/unit -x -q --tb=short 2>&1 | tail -20",
          },
        ],
      },
    ],
  },
}
```

Notes that matter in practice: keep `PostToolUse` on the **fast** suite only (`tests/unit`) or the
loop becomes unusable — `tests/integration` belongs in a pre-commit hook; bound output with
`tail -20` or the suite's log will consume the agent's context; and gate the `PreToolUse` block on a
phase marker (an env var or a sentinel file the orchestrator writes) so RED can still write tests.

### `CLAUDE.md` / `AGENTS.md` rules block

```markdown
## Testing rules (non-negotiable)

- Write the failing test before the implementation. Show me the failure output before writing code.
- NEVER delete, rename, skip, or modify an existing test to make a suite pass.
- When a test fails, fix the implementation, not the test. If you believe the test is wrong, stop
  and say so — do not edit it.
- NEVER compute an expected value by calling the code under test. Expected values come from the
  specification, written as literals.
- Use real objects. Mock ONLY: network, filesystem, clock, randomness, third-party APIs.
  Never mock internal modules or the system under test.
- No sleeps, no retries, no `@flaky`, no wall-clock reads, no real network in tests.
- Never deliver tests and implementation in the same response.
```

A ready-to-paste copy lives in `assets/`.

## 6. Prompting for tests

**Ask for behaviour and a contract. Never "write tests for this function."** The second phrasing
guarantees tests derived from the implementation — the agent reads the code and writes assertions
that match it, which is #15 by construction.

State the contract explicitly:

```
Behaviour: a late fee accrues on an overdue invoice.
Inputs:    amount (Decimal, > 0), days_overdue (int, >= 0), plan (STANDARD | ENTERPRISE)
Output:    Money, the fee, rounded half-up to 2 dp
Errors:    raises InvalidInvoice if amount <= 0; raises UnknownPlan for an unlisted plan
Invariants: fee is never negative; fee is 0 for days_overdue <= 30;
            fee never exceeds 25% of amount; ENTERPRISE accrues at half the STANDARD rate
Forbidden:  no I/O, no clock reads, no mutation of the invoice
```

Then ask the highest-value single prompt in the loop:

> **"What edge cases am I missing?"**

It is high-value because it moves the agent from _implementer_ to _critic_, where it is genuinely
strong, and because the output goes on the test list rather than straight into code — you stay the
one who decides. Expect it to surface boundary days (30 vs 31), the cap interaction, rounding at
`.005`, and plan/amount combinations you had not enumerated. Add the ones that are real to the test
list (`references/test-list.md`); reject the rest out loud.

**Never accept tests and implementation in one response.** Even when the content is correct, you lose
the ordering evidence: you cannot tell whether the test was written to the spec or to the code, and
the diff-based defences in §5 have nothing to compare.

## 7. Verification you perform yourself

Delegating the check to the agent that made the change defeats the check.

1. **Run the suite yourself.** Not "did it pass?" — run it. Agents report passing suites they did not
   run, and report passing suites that were filtered to nothing (#12).
2. **Read the diff.** Specifically `git diff -- tests/` (must be empty in GREEN) and the production
   diff for test-fixture literals (#7).
3. **Check the assertion count** and the collected-test count against the previous run. Both should
   go up or stay level, never down.
4. **Spot-check one expected value by hand.** One per session, computed from the spec. This is the
   cheapest available detector for #15.
5. **Run mutation testing on the changed files.** The only systematic answer. High coverage plus a
   sub-50% mutation score means the tests assert nothing
   (`references/beyond-examples.md` §2).

## 8. When agent-written tests are acceptable

**Acceptable** — the expected value comes from something other than the agent's judgement:

- **Characterization of legacy behaviour.** The running code is the oracle by definition
  (`references/legacy.md` §4). Mark them as characterization tests.
- **Parameterising an existing test** across a table of cases _you_ supplied.
- **Test-data builders and fixtures.** No assertions, pure scaffolding.
- **Converting a bug report into a reproduction** (T13) — the reporter supplied the expected value.
- **Mechanical translation**: porting a test to another framework, splitting a long test, renaming
  to a behaviour-based convention (T6).

**Not acceptable** — the agent would be inventing the specification:

- Deriving the expected behaviour of **new business logic**. Prices, fees, tax, entitlements,
  permissions, state transitions: the number must come from a human or a document.
- Deciding which edge cases **matter** (it may propose; you dispose).
- Writing a test for code it just wrote, in the same turn, with no committed RED.
- Re-approving a golden file or updating a snapshot (#10).

## 9. Multi-agent setups

Splitting the phases across agents makes §3's isolation structural rather than a promise:

| Agent           | Input                                 | Output                                    | Must not see                                                                     |
| --------------- | ------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------- |
| **Lister**      | Requirement, domain docs              | The test list (`references/test-list.md`) | The codebase's implementation details                                            |
| **Test writer** | One list item + the contract (§6)     | One failing test                          | The implementation plan or any draft code                                        |
| **Implementer** | The committed test file + source tree | `src/` changes only                       | Permission to edit `tests/`                                                      |
| **Reviewer**    | The full diff                         | Audit result                              | — runs `scripts/audit_tests.py`, the mutation run, and the assertion/test counts |

The orchestrator owns the commits and the phase markers; the reviewer's verdict gates the merge, not
the implementer's claim. Keep the human in exactly one place — approving the test list and the
expected values — and the rest of the loop can run unattended without the suite quietly becoming
decoration.

Related: `references/canon-tdd.md` (the cycle the state machine encodes), `references/test-list.md`
(what the Lister produces), `references/doubles.md` (the mocking scope the rules block enforces),
`references/flakiness.md` (why sleeps and retries are cheats), `scripts/audit_tests.py`.
