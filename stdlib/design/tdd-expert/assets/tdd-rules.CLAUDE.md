# TDD rules — paste-ready block for `CLAUDE.md` / `AGENTS.md` / `.cursorrules`

> **What this is.** A rules block to paste into the file your coding agent already reads. It states
> the red-green-refactor contract in the imperative, names what is forbidden in each phase, and
> gives the escalation rule.
>
> **Read this first.** _These rules are suggestions._ A model reads them, agrees with them, and then
> — three hundred lines into a hard problem — deletes an assertion to get to green. Nothing above
> stops it. **What actually enforces the contract is `assets/tdd-hooks.settings.json`**: a
> `PreToolUse` hook that sees a test file being edited outside RED, and a `PostToolUse` hook that
> runs the suite and puts the real result in front of the agent. Install the hooks, then paste the
> rules. Rules without hooks are a style guide; hooks without rules are a tripwire with no map.
>
> **How to use it.** Copy everything below the line into your repository's agent rules file. Replace
> every `<...>`. Delete the phases you do not use. Keep it short — a rules file nobody finishes
> reading enforces nothing either.
>
> Governing invariants: **T1–T14**, SKILL.md § DRIVE and `references/agent-loop.md`.

---

## Test-driven development — non-negotiable

This repository is developed test-first. The loop below is a contract, not a preference.

### The phase contract

You are always in exactly one phase. State it in one line before you act.

**RED — write one failing test.**

- Write exactly **one** test, for exactly one behaviour from the test list.
- Run it. It must **fail**, and the failure message must be the one you predicted. A test that
  fails with `ImportError`, `NameError` or a typo is not yet red — fix the test until it fails for
  the intended reason.
- Paste the real failure output. Do not describe it from memory.
- **Forbidden in RED:** writing or editing any production code; writing a second test; writing an
  implementation "while you are in there".

**GREEN — make it pass, minimally and honestly.**

- Write the smallest change to production code that makes this test and every existing test pass.
- Run the whole suite. Paste the real result.
- **Forbidden in GREEN:** editing any test file; renaming, refactoring or tidying anything;
  adding behaviour no test demands; adding a `TODO` instead of the behaviour.

**REFACTOR — only on green, only structure.**

- The suite must be green before you start and green after you finish.
- Change structure only. **No test file is edited in this phase** — if a test had to change, the
  behaviour changed, and this is not a refactor.
- **Forbidden in REFACTOR:** any behavioural change; any new test; mixing structure and behaviour
  in one commit.

**Commit rule:** behaviour and structure never appear in the same commit. Two commits, always.

### Absolute prohibitions

These have no exceptions and no "unless the user says so" clause — if you believe one applies, stop
and ask (see _Escalation_).

1. **Never write production code without a failing test that demands it.**
2. **Never write tests and implementation in the same response.** One phase per response.
3. **Fix the implementation, not the test.** When a test fails, the default assumption is that the
   production code is wrong.
4. **Never delete, skip, weaken, narrow, re-record or comment out a test to make a run pass.** That
   includes: loosening an assertion, replacing an equality with a truthiness check, widening a
   tolerance, adding `@skip`/`.skip`/`xfail`/`t.Skip`, adding `try/except` around a failing
   assertion, and re-recording a snapshot or cassette because the output "looks fine".
5. **Never add a retry, a rerun flag, or a flaky marker.** A test that fails intermittently is a
   defect in the test or in the code. Fix it or delete it and say you deleted it.
6. **Never take an expected value from the output of the code under test.** Expected values come
   from the specification, from a hand calculation, or from an independent oracle. If you ran the
   code to find out what it returns, you are writing a change detector, not a test.
7. **Never leave a focused test** (`.only`, `fdescribe`, `fit`, a hardcoded `-run` filter) in a
   commit.
8. **Never change more than one behaviour per cycle.** New scenarios discovered mid-cycle go on the
   test list; they do not widen the test you are writing.

### Mocking policy

- Double **only at a process boundary this repository owns**: outbound network, the clock, id and
  random generation, the filesystem where it is incidental, and side effects on the outside world
  (email, payments, push).
- **Never double an internal collaborator** in the same package or module tree as the subject. If a
  collaborator is hard to construct, that is a design finding — report it, do not mock around it.
- **Never mock, spy on, or partially patch the subject under test.**
- Prefer a hand-written fake (`<path to fakes>`) over an inline mock. Asserting only that a mock
  returned what you configured it to return asserts nothing.
- Maximum **3** doubles in one test. More than that means the unit has too many collaborators.

### Determinism

Every test must produce the same result on every machine, in any order, at any time of day.

- **No wall clock.** No `datetime.now()`, `date.today()`, `time.time()`, `Date.now()`, `new Date()`
  with no argument, `LocalDate.now()`, `time.Now()`. Use `<the injected clock / freeze helper>`.
- **No unseeded randomness.** No bare `random.*`, `Math.random()`, `uuid4()`, `rand.Int()`. Use
  `<the seeded generator / injected id source>` and print the seed on failure.
- **No sleeping.** No `time.sleep`, `await new Promise(setTimeout…)`, `Thread.sleep`, `time.Sleep`.
  Advance the fake clock or await a condition.
- **No network.** No real hostname, URL or IP in a test. Use `<the in-process fake>`.
- **No fixed temp paths.** No `/tmp/<name>`; use `<the per-test temp dir fixture>`.
- **No shared mutable state** at module or class level between tests.
- Tests must pass in a randomised order.

### Running the suite

```
<the single command that runs the fast suite, e.g. pytest -x -q>
```

Full suite, including slow levels:

```
<the full command>
```

Audit the suite for mechanical violations of the above:

```
python scripts/audit_tests.py <test dir> --fail-on error
```

Run the suite **yourself** and paste the real output. Never report a test as passing because it
looks like it should.

### Bug fixes

A bug fix starts with a **failing test that reproduces the bug**, written and run _before_ any fix,
at the smallest level where the bug can be expressed. Paste the real failure output. Then fix. Then
record, in the PR, which existing tests should have caught this and why they did not.

### Escalation — stop and ask

Stop and ask the human instead of guessing when:

- The specification is ambiguous about the expected value, and you would otherwise have to run the
  code to find out what it should be.
- A test that you did not write is failing and you cannot see why without changing it.
- Making the test pass appears to require changing a public interface other code depends on.
- You have been red for **three consecutive attempts** on the same test. Revert to the last green,
  state what you learned, and ask.
- The honest minimal implementation seems to require breaking one of the prohibitions above.
- The test list item you are on turns out to be two behaviours.

When you stop, report: the phase, the last green commit, the exact failure output, what you tried,
and the specific question. Do not silently reduce scope.

### Test quality

Tests are production code and are reviewed as such.

- A test name states a **behaviour**, not a method: `rejects_a_discount_larger_than_the_subtotal`,
  not `test_apply_discount_2`. It should read as a sentence about the system.
- One behaviour per test. One act per test.
- No conditionals (`if`, `for`, `while`, `switch`) in a test body — a branch in a test is an
  untested test.
- Arrange / act / assert, visibly separated. Only the setup that matters to _this_ behaviour is
  visible; the rest goes in a builder.
- No test without an assertion. No assertion that cannot fail.
