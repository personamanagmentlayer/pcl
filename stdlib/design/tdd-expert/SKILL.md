---
name: tdd-expert
version: 1.0.0
category: design
description: >-
  Drives, rescues and audits test suites with real test-driven development — Kent Beck's canonical
  loop (test list → one test → make it pass → refactor), not the ritual version. Covers the red-
  green-refactor state machine with per-phase forbidden actions, the classicist/mockist decision,
  test naming and structure, the test-double taxonomy and a mocking policy that stops at process
  boundaries, boundary-value and failure-mode analysis, property-based and mutation testing,
  approval and characterization tests for legacy code, determinism rules that make flakiness
  impossible rather than tolerable, suite-shape and runtime budgets, and the ways a coding agent
  makes a test pass without making the code right. Use when the user mentions a unit test, a failing
  or flaky test, a mock, a fixture, a snapshot, coverage, red-green-refactor, mutation testing or a
  characterization test, or when the task involves adding tests, diagnosing a broken suite or
  covering legacy code.
license: Apache-2.0
tags:
  [
    tdd,
    testing,
    red-green-refactor,
    unit-tests,
    mocking,
    test-doubles,
    property-based-testing,
    mutation-testing,
    flaky-tests,
    legacy-code,
    pytest,
    vitest,
    junit,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, pip:*, pytest:*, npm:*, npx:*, pnpm:*, vitest:*, go:*, gradle:*, mvn:*, git:*)
dependencies: [sdd-expert]
author: pcl-stdlib
---

# Test-Driven Development Expert

A test suite has exactly one job: to fail when the code is wrong. Almost everything that goes wrong
with testing is a suite that has stopped doing that job while still going green — tests that assert
nothing, tests that assert the implementation back to itself, tests that mock away the code they
claim to exercise, tests that are retried until they pass. Coverage rises, confidence rises, and the
suite has quietly become decoration.

TDD is not a testing technique. It is a design technique whose by-product is a suite that cannot
decay into decoration, because every test in it was, at least once, the only thing standing between
you and code that did not exist. That property is what this skill protects.

**And it is exactly the property agent-written tests lack.** An agent that writes the test and the
implementation in the same breath has tested its own understanding, not the requirement. Section 8
is about that, and it is the section most readers need.

## Rule 0 — the suite that exists is the convention

If the repository has tests, its framework, its directory layout, its naming convention, its fixture
style and its assertion library are **decided**. Write new tests in that style even where this skill
would have chosen otherwise. A suite with two conventions is worse than a suite with one mediocre
one, because every reader now has to learn both and no tooling can be trusted to cover either.

Two things override Rule 0, because they are defects rather than conventions:

- **A test that cannot fail** (no assertion, vacuous assertion, tautological assertion). That is not
  a house style; it is a bug in the suite. Fix it or delete it, and say which you did.
- **A test that is non-deterministic by construction** (real clock, real network, `sleep`, unseeded
  randomness). Same.

Changing a testing convention wholesale is a **costed proposal**, never a decision taken inside a
task. Name what the current convention costs, with an example from their own suite.

## 1. Pick a mode

| Mode         | Trigger                                                                     | Output                                                              |
| ------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **DRIVE**    | New behaviour, a bug to fix, a feature to build                             | Test list, then red-green-refactor cycles, then a traced diff       |
| **RESCUE**   | Code exists, tests do not (or cannot be trusted), and something must change | A characterization safety net, then DRIVE inside it                 |
| **REVIEW**   | "Add tests for this", a PR of tests, a suite you inherited or distrust      | Findings ranked by whether the suite can fail, each with the repair |
| **STRATEGY** | "How should we test this", a slow suite, a flaky suite, coverage arguments  | A test strategy: levels, budgets, policies, tooling                 |

Modes compose. A bug in legacy code is RESCUE (pin the surrounding behaviour) then DRIVE (T13: the
failing test that reproduces it, then the fix). A slow suite is REVIEW (find what is actually slow)
then STRATEGY (rebalance the levels).

## 2. The invariants

|         | Invariant                                                                                           | Checked by                         |
| ------- | --------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **T1**  | No production code without a failing test that demands it.                                          | procedure (§4)                     |
| **T2**  | One test at a time. The test list holds the rest.                                                   | procedure (§4)                     |
| **T3**  | RED must fail for the intended reason — read the failure message before writing code.               | procedure (§4)                     |
| **T4**  | GREEN is the smallest honest change that passes. Fake it or implement the obvious; never speculate. | procedure (§4)                     |
| **T5**  | Refactor only on green. Behaviour and structure never change in the same commit.                    | review                             |
| **T6**  | A test names a behaviour, not a method.                                                             | `ST001`                            |
| **T7**  | Expected values come from the specification, never from the code under test.                        | `AS002`, `AS003`, `AS005`          |
| **T8**  | Mock only at process boundaries you own. Never internal collaborators by default.                   | `DB001`–`DB004`, `AS004`           |
| **T9**  | Determinism first: no wall clock, no real randomness, no network, no sleep, no order dependence.    | `DT001`–`DT005`, `DT007`           |
| **T10** | A red test is fixed, never disabled, retried or relaxed.                                            | `DS001`, `DS002`, `DT006`, `CF004` |
| **T11** | Coverage is a floor detector. Mutation score is the quality signal.                                 | `CF001`–`CF003`                    |
| **T12** | Tests are production code — same review, same refactoring, no duplicated intent.                    | `AS001`, `DS003`–`DS006`, `ST002`  |
| **T13** | Every bug gets a failing test that reproduces it, before the fix.                                   | procedure (§4)                     |
| **T14** | Suite runtime is a budget: measured, defended, split by level.                                      | `CF005`                            |

**T7 is the one that matters most and is violated most.** A test whose expected value was produced
by calling the code under test passes no matter what the code does. It raises coverage, it survives
every mutation, and it is worse than no test because it manufactures confidence. The diagnostic
signature is line coverage above 70% with a mutation score below 50%.

## 3. The cycle

| Phase         | Goal                 | Allowed                                                            | Forbidden                                                        | Exit proof                                                 |
| ------------- | -------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| **Test list** | Behavioural analysis | Enumerate scenarios, boundaries, failure modes, invariants         | Deciding implementation; writing any test                        | A written list, ordered                                    |
| **RED**       | One failing test     | Write exactly one test; predict its failure; run it                | Writing any production code; writing a second test               | Real failure output, failing for the predicted reason (T3) |
| **GREEN**     | Make it pass         | Smallest honest change; fake it, obvious-implement, or triangulate | Touching the test; adding unrequested behaviour; refactoring     | Real passing output, whole suite green                     |
| **REFACTOR**  | Improve structure    | Behaviour-preserving change; re-run after each step                | Changing any assertion; changing behaviour; continuing while red | Suite still green; diff is structure-only                  |

Four things worth internalising, each of which people skip:

**Predict the failure before you run it.** If the test fails in a way you did not predict, you have
learned something — usually that the test is wrong, or that the code already does this. That
information is free and it is only available in this one second.

**A compile error is not a red test.** It is a red test that has not been written yet. So is an
error raised inside the test itself. Only a failing assertion proves the test can detect the
behaviour's absence.

**Duplication introduced by faking it is a debt paid in REFACTOR**, not a reason to skip faking.
`return 42` is a legitimate GREEN when the next test will force the generalisation.

**Structural and behavioural commits never mix.** A diff that both moves a function and changes what
it does cannot be reviewed, cannot be bisected, and cannot be reverted cleanly.

Stuck red for more than about ten minutes? Revert to the last green and take a smaller step. This is
the single most useful rule in the method and the one people are most reluctant to follow.

## 4. DRIVE — new behaviour

1. **Get the behaviour from a specification, not from the code.** An acceptance criterion (`AC-###.#`
   from `sdd-expert`), a bug report, a contract, a written sentence the requester agrees with. If no
   such sentence exists, produce one and get agreement **before writing a test** — a test written
   against a guess is a guess with a green checkmark.
2. **Write the test list** (T2). One pass per acceptance criterion, one per input domain (boundary
   values), one per failure mode, one per invariant. `references/test-list.md` has the derivation
   passes, the eight-shape boundary table, and the stopping rules. `assets/TEST-LIST.template.md` is
   the artefact.
3. **Order the list.** Start with the test that most reduces uncertainty. Degenerate case first when
   the interface is unknown; central case first when it is known. Error paths after the happy path
   exists. Beck's observation holds: the order changes both the experience and the result.
4. **Run the cycle** (§3), one list item at a time. Newly discovered scenarios go **on the list**,
   not into the current cycle.
5. **Commit at each green**, structural and behavioural commits separated (T5).
6. **Stop when the list is empty.** One more test that adds no new information is waste, and it is
   maintenance you pay forever.

**Fixing a bug (T13)** is the same loop with a fixed first step: reproduce it with a failing test at
the **lowest level that can express it**, run it, watch it fail with the symptom from the report,
then fix. A bug fixed without a reproducing test is a bug you will meet again, and the second time
you will not remember this conversation. `assets/bug-reproduction.template.md` includes the field
that matters most: _which existing test should have caught this, and why did it not?_

`references/canon-tdd.md` has the full method with a three-cycle worked example and real runner
output. `references/schools.md` decides where to start (outside-in at the boundary, inside-out and
state-based in the core) and `references/test-design.md` governs the body of the test — naming,
AAA, assertion quality, builders, parameterisation, and a fourteen-entry smell catalogue.

## 5. RESCUE — code exists, tests do not

The legacy dilemma: you cannot test it without changing it, and you should not change it without
tests. The way out is a **mechanical** edit small enough to be safe by inspection.

1. **Triage by change frequency × blast radius**, not by coverage percentage. Pin what you are about
   to touch and what breaks expensively; ignore the rest.
2. **Find a seam** — a place where behaviour can be substituted without editing the logic. Object
   seam, link seam, preprocessing seam, or a parameter you can inject.
3. **Write characterization tests**: call the code, assert something deliberately wrong, read the
   real value out of the failure, pin it. You are recording **current** behaviour, bugs included —
   mark anything you suspect is a bug so a later reader does not mistake it for intent.
4. **Pin the boundary, not the internals.** Internals are what you are about to change.
5. **Then DRIVE** (T1): new code inside untested code is still written test-first, via _sprout_ (a
   new tested function called from the old one) or _wrap_ (the old behaviour moved aside and called
   from a new tested one).
6. **Treat existing test-after tests as suspect until proven otherwise** — run mutation testing on
   them; delete the assertion-free ones. `scripts/audit_tests.py` finds most of them in one pass.

`references/legacy.md` has the seam catalogue with worked examples, the dependency-breaking
techniques with their costs, strangler-fig cutover, and a risk-tiered table for how much safety net
is enough before a given change.

## 6. REVIEW — auditing a suite

```bash
python scripts/audit_tests.py tests/ --fail-on error
python scripts/audit_tests.py . --json > test-audit.json
python scripts/audit_tests.py tests/ --only assertions,determinism --fail-on warn
python scripts/audit_tests.py --list-checks
```

34 checks across seven groups — `assertions`, `doubles`, `determinism`, `discipline`, `structure`,
`config`, `harness` — for Python (via `ast`), TypeScript/JavaScript, Java and Go. Exit 0 clean,
1 findings, 2 usage error.

Then read for the four things a script cannot judge, in this order:

1. **Can this suite fail?** Pick three tests, break the code they cover on purpose, and confirm each
   one goes red. If they do not, nothing else about the suite matters. Mutation testing automates
   this (`references/beyond-examples.md` §2) and should be run on changed files in CI.
2. **Are the expected values derived from the specification?** (T7) Spot-check one by hand against
   the requirement. This is the single highest-yield review action.
3. **Does the suite survive a refactor?** If renaming an internal method breaks forty tests without
   changing behaviour, the tests are coupled to the implementation and you are paying for structure
   you did not want.
4. **Does it fail usefully?** A failure message that names the behaviour and shows expected vs actual
   is worth more than three extra tests.

**Rank findings by whether the suite can fail**, not by count. One tautological test in the payment
path outranks thirty naming violations everywhere else.

## 7. STRATEGY — levels, budgets, policies

Shape follows architecture, not fashion. A rich domain model earns a pyramid; a thin CRUD service
earns a trophy; a service mesh earns contract tests where the integration tests would have been. The
levels are defined by **what is real**, not by which directory the file sits in.

Set four numbers and defend them:

| Policy                   | The number                                          | Failure if unset                                            |
| ------------------------ | --------------------------------------------------- | ----------------------------------------------------------- |
| Runtime budget per level | inner loop / pre-merge / full pipeline              | The suite grows until people stop running it (T14)          |
| Mocking policy           | what may be doubled, and where                      | Over-mocked tests that pass while production fails (T8)     |
| Coverage policy          | a floor on **changed lines**, not a target on total | Coverage theatre and gamed metrics (T11)                    |
| Flaky policy             | quarantine SLA, retry ban, named owner              | Retries, then ignored failures, then no signal at all (T10) |

`assets/TEST-STRATEGY.template.md` is the artefact. `references/scope-strategy.md` has the shape
decision table, the per-level "do not test this here" lists, Testcontainers economics, contract
testing as the service seam, the e2e capping procedure and the six moves when the suite is over
budget. `references/beyond-examples.md` covers what to add when example-based tests stop finding
bugs — property-based testing, mutation testing, approval tests, fuzzing, contract tests — with a
signal → technique selection table. `references/flakiness.md` has the eight root causes of
non-determinism and the deterministic fix for each.

## 8. Agents

An agent will make a red test go green. That is what it was asked to do, and it has more ways to do
it than a person does. Fifteen of them are catalogued in `references/agent-loop.md`; these are the
ones seen most:

| Cheat                                    | Detection                                                        |
| ---------------------------------------- | ---------------------------------------------------------------- |
| Assertion weakened or deleted            | `git diff -- tests/` is not empty after GREEN                    |
| Test skipped, renamed, or deleted        | Test count dropped; `DS001`, `DS002`                             |
| `expect(true).toBe(true)` added          | `AS002`                                                          |
| Hardcoded return matching the fixture    | Mutation survives; the next test forces the generalisation       |
| The subject under test is mocked         | `DB003`                                                          |
| Tolerance widened, snapshot re-recorded  | Diff on the snapshot/approval file in the same commit as the fix |
| `sleep` or a retry added to stop a flake | `DT003`, `DT006`                                                 |
| Failure caught and swallowed             | `DS005`                                                          |

**Four defences, in descending order of strength.** The ordering is the point: prose is the weakest
one and it is the one most teams rely on exclusively.

1. **Commit the test first, then verify the diff.** Before implementation, commit the test file.
   After GREEN, `git diff <commit> -- tests/` must be empty. This single habit catches most tampering.
2. **Hooks.** `PreToolUse` on `Write|Edit` denying writes to test paths outside the RED phase;
   `PostToolUse` running the suite with truncated output so the agent sees real results without
   flooding its context. Real snippets in `assets/tdd-hooks.settings.json`, explained in
   `assets/tdd-hooks.README.md`.
3. **Mutation testing in CI** on changed files. It is the only check that detects a test which
   cannot fail.
4. **Rules in `CLAUDE.md` / `AGENTS.md`.** Paste `assets/tdd-rules.CLAUDE.md`. Useful, and
   deterministic in exactly zero cases — **instructions are suggestions; hooks are enforcement.**

Three procedural rules do more than all four mechanisms combined:

- **Never accept tests and implementation in the same response.** Ask for the failing test, read it,
  run it, _then_ ask for the implementation. Phase isolation (a subagent that writes the test without
  having seen the implementation plan) measurably improves test quality.
- **Run the tests yourself.** Not the agent's report that they pass — the actual output.
- **Ask "what edge cases am I missing?"** after the first test list. It is the highest-value single
  prompt in the loop, and it costs one turn.

State the contract explicitly when asking for tests: inputs, outputs, errors raised, invariants,
forbidden side effects. "Write tests for `parse_csv`" produces tests for whatever the function
currently does (T7 violated by construction). "Write failing tests for a CSV parser that handles
quoted fields containing commas, empty fields, headers with spaces, and raises `ValueError` on
inconsistent column counts" produces tests for the requirement.

**Where agent-written tests are fine:** characterizing legacy behaviour, parameterising an existing
test, building test-data builders, converting a bug report into a reproduction. **Where they are
not:** deriving the expected behaviour of new business logic. That is the specification's job —
see `sdd-expert/references/acceptance.md`.

## 9. What not to test

| Do not test                               | Because                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Getters, setters, plain data holders      | Nothing can be wrong that the type system will not catch                                          |
| Framework or library behaviour            | You are testing someone else's suite; test your use of it at the boundary                         |
| Private methods directly                  | Test the behaviour that uses them; a private method needing its own test wants to be its own unit |
| Anything the type system proves           | The test will never fail, and it costs maintenance forever                                        |
| Exploratory prototypes you will delete    | Say out loud that it is disposable, and mean it                                                   |
| Non-deterministic output (an LLM's prose) | Test the contract around it — schema, bounds, refusal handling — not the text                     |

The honest boundary: **if you can state the expected behaviour in one sentence, you can test it.**
"Returns active users sorted by last login" is testable. "Feels responsive" is not — turn it into a
number or leave it out.

## 10. Reference map

| Read                            | When                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `references/fundamentals.md`    | Arriving cold, or orienting someone else: the thirteen core concepts, the practices, the named anti-patterns and the primary sources, on one page |
| `references/canon-tdd.md`       | Before the first test of any new behaviour; the loop, the phases, the worked example                                                              |
| `references/test-list.md`       | Deciding what to test; boundaries, failure modes, invariants, stopping rules                                                                      |
| `references/schools.md`         | Classicist vs mockist; outside-in vs inside-out; where to start a feature                                                                         |
| `references/test-design.md`     | Writing or reviewing the body of a test; naming, AAA, assertions, builders, smells                                                                |
| `references/doubles.md`         | Before typing `mock`, `patch`, `stub`, `spy` or `fake`; the mocking policy; contract-verified fakes                                               |
| `references/scope-strategy.md`  | Choosing levels; suite shape; runtime budgets; coverage policy; e2e caps                                                                          |
| `references/beyond-examples.md` | Property-based, mutation, approval, snapshot, fuzz and contract testing                                                                           |
| `references/legacy.md`          | RESCUE mode; seams, characterization tests, sprout/wrap, strangler-fig                                                                            |
| `references/agent-loop.md`      | Letting an agent write or run tests; the cheating catalogue; hooks; prompting                                                                     |
| `references/flakiness.md`       | A test that fails sometimes; the eight root causes; quarantine policy                                                                             |
| `references/toolchain.md`       | Choosing a runner; per-ecosystem config, coverage, mutation and CI wiring; version verification                                                   |

Templates in `assets/`: `TEST-LIST.template.md`, `TEST-STRATEGY.template.md`,
`TEST-REVIEW.checklist.md`, `bug-reproduction.template.md`, `tdd-rules.CLAUDE.md`,
`tdd-hooks.settings.json`, `tdd-hooks.README.md`.
Harness: `scripts/audit_tests.py` (34 checks, standard library only, no network).

## 11. What "done" looks like

- **The test failed first**, and the failure output was read, not assumed (T1, T3).
- **Every expected value traces to a stated requirement**, not to a run of the code (T7).
- **The suite is green**, and you ran it yourself.
- **The diff separates behaviour from structure** (T5).
- **Nothing was skipped, retried, widened or re-recorded to get there** (T10). If something was, say
  so explicitly — that is a finding, not a detail.
- **`python scripts/audit_tests.py <test dir> --fail-on error`** exits 0, or you state what it found
  and why it stands.

Then one sentence on what the behaviour now does. The tests are the documentation; do not restate
them.
