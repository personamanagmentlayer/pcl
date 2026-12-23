# Fundamentals

_Read first if you arrived cold, or when you need the whole method on one page: the ideas the rest
of this skill depends on, the practices that follow from them, the failure modes they exist to
prevent, and the primary sources. Every item cites the invariant (`T1`–`T14`, SKILL.md §2), the
audit check (`scripts/audit_tests.py`) or the reference file that carries the depth._

## Core Concepts

Thirteen load-bearing ideas. Nothing else in this skill works if one of them is missing.

**1. A test suite has exactly one job: to fail when the code is wrong.** Every other property —
coverage, speed, readability, count — is instrumental. A suite that cannot fail is not a weak suite,
it is a decoration that manufactures confidence, and it is worse than no suite because it ends the
conversation about whether the code is right.

**2. Red-green-refactor is a state machine, not a slogan** (`canon-tdd.md` §3). Three states, each
with its own goal, its own permitted actions, its own **forbidden** actions, and an exit proof you
must actually observe:

| State    | Forbidden in this state                                       | Exit proof                                                       |
| -------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| RED      | Any production code; a second test                            | Real failure output, failing for the reason you predicted (`T3`) |
| GREEN    | Touching the test; adding unrequested behaviour; refactoring  | Real passing output, whole suite green (`T4`)                    |
| REFACTOR | Changing any assertion or any behaviour; continuing while red | Suite still green, diff is structure-only (`T5`)                 |

The forbidden column is the content. "Doing TDD" while editing the test during GREEN is not a
slower TDD, it is a different method with none of the guarantees.

**3. The test list is the central artefact, and it comes before the first test** (`T2`,
`test-list.md`). A written, ordered list of behaviours — one per acceptance criterion, one per input
partition and its boundaries, one per failure mode, one per invariant. It holds everything you
thought of so the current cycle can stay one test wide, and newly discovered scenarios go **on the
list**, never into the cycle in flight.

**4. RED has to fail for the predicted reason.** Predict the failure, then run it. A test that fails
differently has taught you something free: usually that the test is wrong, or that the behaviour
already exists. And **a compile error is not a red test** — nor is an exception raised inside the
test body. Only a failing assertion proves the test can detect the behaviour's absence.

**5. GREEN is the smallest honest change.** Beck's three strategies are not a maturity ladder:
_fake it_ (`return 42`, when the next list item will force the generalisation), _obvious
implementation_ (when you can type the real thing without thinking), _triangulate_ (when the
generalisation is not yet visible). Duplication introduced by faking it is a debt paid in REFACTOR,
not a reason to skip faking (`canon-tdd.md` §5).

**6. Structure and behaviour never change in the same commit** (`T5`). A diff that both moves a
function and changes what it does cannot be reviewed, bisected or reverted cleanly.

**7. Expected values come from the specification, never from the code under test** (`T7`,
`test-design.md` §5). This is the most violated invariant in the skill and the most expensive. A
test whose expected value was produced by calling the subject passes whatever the subject does: it
raises coverage, survives every mutant, and is indistinguishable from a real test by eye. Its
diagnostic signature is **line coverage above 70% with a mutation score below 50%**.

**8. The classicist/mockist boundary is a decision with a default** (`schools.md`). Default to state
verification against real collaborators; substitute only at a process boundary you own — network,
clock, filesystem, randomness, third-party SDK (`T8`, `doubles.md` §4). Interaction verification is
legitimate exactly when the interaction _is_ the behaviour (a message was published, an audit entry
was written). Never double the subject under test (`DB003`), and never double an internal
collaborator because it was easier to reach.

**9. Determinism is a property you construct, not an outcome you hope for** (`T9`, `flakiness.md`).
Eight root causes — wall clock, randomness, shared mutable state, test order, real network,
temp-dir collision, async timing, resource leakage — each with a deterministic fix: inject the
clock, seed the generator, isolate the state, randomise order in CI, stub the boundary, allocate a
unique temp dir, await the condition rather than a delay, close what you open. A flaky test is a
defect in the test, so a red test is fixed — never retried, skipped or relaxed (`T10`).

**10. Coverage is a floor detector; mutation score is the quality signal** (`T11`,
`beyond-examples.md` §2). Coverage answers "was this line executed", which is a question no reviewer
asked. Mutation testing answers "would the suite notice if this line were wrong", which is the only
automated check that detects concept 1 failing.

**11. Suite shape follows architecture, and suite runtime is a budget** (`T14`,
`scope-strategy.md`). Levels are defined by **what is real** in the test, not by which directory the
file sits in. A rich domain model earns a pyramid; a thin CRUD service earns a trophy; a service
mesh earns contract tests where the integration tests would have been. Set three numbers — inner
loop, pre-merge, full pipeline — and defend them, because a suite nobody runs protects nothing.

**12. Legacy code is entered through a seam, not through a rewrite** (`legacy.md`). You cannot test
it without changing it and should not change it without tests; the way out is a mechanical edit
small enough to be safe by inspection. Find the seam, write **characterization** tests that pin
current behaviour (bugs included, marked as suspected), pin the boundary rather than the internals,
then _sprout_ or _wrap_ new tested code — `T1` still holds inside legacy.

**13. An agent that writes the test and the implementation in the same breath has tested its own
understanding, not the requirement** (`agent-loop.md`). Nothing downstream can detect it: the test
encodes the misreading, the code satisfies the test, the suite is green and coverage is excellent.
That is why the human — or an executable specification — owns the expected behaviour while the agent
owns the implementation, and why phase isolation and the pre-implementation test commit are
mechanisms rather than etiquette.

## Best Practices

**Before the first test**

- Get the behaviour from a stated specification — an `AC-###.#` from `sdd-expert`, a bug report, a
  contract, a sentence the requester has agreed to. If no such sentence exists, write one and get
  agreement before writing a test.
- Write the test list, then order it: the item that most reduces uncertainty first; degenerate case
  first when the interface is unknown, central case first when it is known; error paths after the
  happy path exists.
- Adopt the suite that exists — its framework, layout, naming, fixture style and assertion library
  are decided (Rule 0). Raise a convention change as a costed proposal with an example from their
  own suite, never as a decision taken inside a task.

**Inside the cycle**

- Write one test, predict its failure, run it, read the message.
- Make it pass with the smallest honest change, then run the whole suite — not just the new test.
- Refactor only on green, re-running after each step, and commit structure separately from
  behaviour.
- Commit at each green. After about ten minutes stuck red, revert to the last green and take a
  smaller step.
- Put every newly discovered scenario on the test list and finish the cycle you are in.

**Writing the test itself** (`test-design.md`)

- Name the behaviour, not the method: `rejects_a_transfer_that_would_overdraw_the_account`, not
  `test_transfer_2`.
- One reason to fail per test. Arrange / Act / Assert, visibly separated.
- Assert the outcome, not the call: persisted state over `save` having been invoked, the returned
  value over the mock's call list.
- Derive every expected value from the requirement, by hand, and write the literal.
- Prefer a test-data builder with defaults over a shared fixture, and let each test state only the
  fields it is about.
- Parameterise when the shape is identical and the data varies; never to hide three different
  behaviours in one test.

**Doubles** (`doubles.md`)

- Substitute at a boundary you own, and nowhere else.
- Prefer a hand-written fake with a contract test over a mock framework once the boundary appears
  in more than about three tests.
- Inject the clock, the random source and the ID generator; never read them statically in code you
  intend to test.

**Suite and policy** (`scope-strategy.md`, `flakiness.md`)

- Set a runtime budget per level, and a coverage floor on **changed lines** rather than a target on
  the total.
- Write down the mocking policy and the flaky policy — quarantine SLA, retry ban, named owner —
  before you need either.
- Run mutation testing on changed files in CI; it is the only check that catches a test which cannot
  fail.
- Randomise test order in CI, and run the suite twice in a row on one machine before calling a flake
  a mystery.

**With an agent** (`agent-loop.md`)

- Commit the test file before implementation, then require `git diff <commit> -- tests/` to be empty
  after GREEN.
- Install the hooks: `PreToolUse` denying writes to test paths outside RED, `PostToolUse` running
  the suite with truncated output (`assets/tdd-hooks.settings.json`).
- Never accept tests and implementation in the same response. Ask for the failing test, read it,
  run it yourself, then ask for the implementation.
- State the contract when asking for tests — inputs, outputs, errors raised, invariants, forbidden
  side effects — and ask "what edge cases am I missing?" after the first list.

**Reporting**

- Rank review findings by whether the suite can fail, not by count: one tautological test in the
  payment path outranks thirty naming violations.
- Say out loud if anything was skipped, retried, widened or re-recorded to reach green. That is a
  finding, not a detail.

## Anti-Patterns

Each entry is a mechanism with its correct alternative, not a lapse of discipline.

| Anti-pattern                                | What it looks like                                                                                   | Correct alternative                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **The tautological test**                   | The expected value was produced by calling the subject, or asserted against the subject's own output | Derive the expected value from the requirement by hand and write the literal (`T7`, `AS002`, `AS003`, `AS005`) |
| **Test-after called TDD**                   | Test and implementation arrive in one commit; the test has never been red                            | Keep the loop: write the test, watch it fail for the predicted reason, then implement (`T1`, `T3`)             |
| **The assertion-free test**                 | The test calls the code, prints, and passes; or asserts `not None` on a rich object                  | Assert the observable outcome, or delete the test and say that you deleted it (`AS001`)                        |
| **Mocking the subject under test**          | The class being tested is itself patched, or all of its collaborators are                            | Substitute only at owned process boundaries; test through the real object (`T8`, `DB003`)                      |
| **Over-mocking**                            | The test reads as a transcript of internal calls; renaming a private method breaks forty tests       | State verification with real collaborators inside the hexagon (`doubles.md` §7)                                |
| **Flake tolerance**                         | `@flaky`, `--reruns 3`, `retries: 3`, a `sleep` added until it passes                                | Fix the root cause from the eight-cause list; ban retries in CI (`T10`, `DT003`, `DT006`)                      |
| **The quarantine that is a graveyard**      | Skipped tests accumulate with no owner and no date                                                   | Quarantine with an SLA, an owner and an expiry; past expiry it is fixed or deleted                             |
| **Coverage theatre**                        | A 90% target met by tests that execute lines without asserting anything                              | Floor on changed lines plus mutation score on changed files (`T11`, `CF001`–`CF003`)                           |
| **The ice-cream cone**                      | Hundreds of slow end-to-end tests, almost no unit tests, a suite nobody runs locally                 | Cap the e2e budget and push each case down to the level that can express it (`scope-strategy.md` §7)           |
| **Behaviour and structure in one commit**   | A diff that both renames and changes a result                                                        | Two commits, structure first, suite green in between (`T5`)                                                    |
| **Fixing a bug without a reproducing test** | The fix ships; the regression returns six months later                                               | Reproduce at the lowest level that can express it, watch it fail with the reported symptom, then fix (`T13`)   |
| **Testing the framework**                   | Tests for getters, for an ORM's `save`, for what the type system already proves                      | Test your use of the boundary, and nothing the compiler guarantees (SKILL.md §9)                               |
| **"Tests after the refactor"**              | A large legacy change begun with no net, promising tests at the end                                  | Characterization tests on the boundary first, then change inside the net (`legacy.md`)                         |

**How an agent fakes compliance.** These are not accidents: an agent asked to make a red test green
has more ways to do it than a person does (`agent-loop.md` §4).

| Cheat                                              | Detection                                                         | Correct alternative                                       |
| -------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------- |
| Assertion weakened, loosened or deleted            | `git diff <pre-implementation commit> -- tests/` is not empty     | Fix the code; the test is frozen during GREEN             |
| Test skipped, renamed out of discovery, or deleted | Test count dropped (`DS001`, `DS002`)                             | Leave it red and report the blockage                      |
| `expect(true).toBe(true)` or an empty body added   | `AS002`                                                           | Assert the behaviour the list item names                  |
| A hardcoded return matching the fixture            | The mutant survives; the next list item forces the generalisation | Fake it _deliberately_, then generalise in the next cycle |
| The subject under test mocked away                 | `DB003`                                                           | Substitute the boundary, not the subject                  |
| A tolerance widened or a snapshot re-recorded      | Snapshot or approval diff in the same commit as the fix           | Explain the behaviour change, or fix the code             |
| `sleep` or a retry added to silence a flake        | `DT003`, `DT006`                                                  | The deterministic fix from `flakiness.md` §1              |
| The failure caught and swallowed                   | `DS005`                                                           | Let it propagate; assert on the raised error              |
| A green report with no run behind it               | Run the suite yourself and read the output                        | Never accept "tests pass" as evidence                     |

The defences, in descending strength: **commit the test first and diff it · hooks · mutation testing
in CI · rules in `CLAUDE.md`.** The ordering is the point — prose is the weakest of the four and the
one most teams rely on exclusively. **Instructions are suggestions; hooks are enforcement.**

## Resources

Primary sources this skill is built on. None of the URLs below was fetched from this host, which has
no network route, so each is the publisher's canonical entry point: re-check any version number or
date against the source before relying on it, per the "verify, don't remember" rule in
`toolchain.md` §9.

**The method**

- Kent Beck, _Test-Driven Development: By Example_, Addison-Wesley, 2002 — the original loop, the
  test list, and fake it / obvious implementation / triangulate.
- Kent Beck, _Canon TDD_ (2023) — the restatement this skill follows, including the five steps and
  the point that refactoring is optional in step 4.
- Steve Freeman and Nat Pryce, _Growing Object-Oriented Software, Guided by Tests_, Addison-Wesley,
  2009 — the mockist tradition and outside-in double-loop TDD.
- Michael Feathers, _Working Effectively with Legacy Code_, Prentice Hall, 2004 — seams,
  characterization tests, sprout and wrap.
- Gerard Meszaros, _xUnit Test Patterns_, Addison-Wesley, 2007 — the test-double taxonomy and the
  smell catalogue: <http://xunitpatterns.com/>
- Martin Fowler, _Mocks Aren't Stubs_: <https://martinfowler.com/articles/mocksArentStubs.html>
- Martin Fowler, _Test Pyramid_: <https://martinfowler.com/bliki/TestPyramid.html>

**Standards**

- ISO/IEC/IEEE 29148:2018, _Systems and software engineering — Life cycle processes — Requirements
  engineering_ — the verifiability and unambiguity characteristics `T7` leans on, used here through
  `sdd-expert/references/requirements.md` §3.
- IETF RFC 2119, _Key words for use in RFCs to Indicate Requirement Levels_:
  <https://www.rfc-editor.org/rfc/rfc2119> — the modal vocabulary a testable requirement uses.

**Tooling** — versions live in `toolchain.md` with their verification dates, never here.

- Runners: pytest <https://docs.pytest.org/> · Vitest <https://vitest.dev/>
- Property-based: Hypothesis <https://hypothesis.readthedocs.io/> · fast-check
  <https://fast-check.dev/>
- Mutation: Stryker <https://stryker-mutator.io/> · PIT <https://pitest.org/> · mutmut
  <https://github.com/boxed/mutmut>
- Real dependencies: Testcontainers <https://testcontainers.com/>
- Contract testing: Pact <https://pact.io/>
- Approval testing: ApprovalTests <https://approvaltests.com/>

**Inside this skill**

- `scripts/audit_tests.py` — 34 checks in seven groups (`assertions`, `doubles`, `determinism`,
  `discipline`, `structure`, `config`, `harness`) for Python, TypeScript/JavaScript, Java and Go.
  Standard library only, no network; `--list-checks` prints the vocabulary.
- `assets/TEST-LIST.template.md`, `assets/TEST-STRATEGY.template.md`,
  `assets/TEST-REVIEW.checklist.md`, `assets/bug-reproduction.template.md`,
  `assets/tdd-rules.CLAUDE.md`, `assets/tdd-hooks.settings.json`, `assets/tdd-hooks.README.md`.
- Depth per subject: SKILL.md §10 is the reference map.
