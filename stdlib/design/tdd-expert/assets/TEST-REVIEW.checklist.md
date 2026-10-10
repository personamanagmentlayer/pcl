# Test review checklist — PR `<number>` / `<branch>`

> **What this is.** The reviewer's pass over a pull request that adds or changes tests. Every item
> is a **binary question**: yes or no, no "mostly". Each cites the invariant it enforces, and where
> the audit harness can decide it mechanically, the check id is named — run the harness first and
> spend your attention on the items it cannot see.
>
> **Run this first:**
>
> ```
> python scripts/audit_tests.py <test dir> --fail-on error
> git diff -- tests/          # expected to be empty on a GREEN-only or REFACTOR-only commit
> ```
>
> **Rules that govern this file.** T1, T5, T6, T7, T8, T9, T10, T11, T12, T14. See SKILL.md § REVIEW
> and `assets/TEST-STRATEGY.template.md` §10.
>
> **How to use it.** Copy into the PR as a comment, or link it from the PR template. Answer every
> question. A `no` is not automatically a block — the block list is at the end. Delete every
> _italic_ guidance line.

| Field                                        | Value                                    |
| -------------------------------------------- | ---------------------------------------- |
| **PR**                                       | `<link>`                                 |
| **Reviewer**                                 | `<name>`                                 |
| **Mode**                                     | `DRIVE` \| `RESCUE` \| bug fix (**T13**) |
| **Audit result**                             | `<n error, n warn, n info>`              |
| **`git diff -- tests/` on the green commit** | `empty` \| `<n lines — investigate>`     |

---

## 1. Assertions — does each test actually check something? (T7, T12)

- [ ] **Does every test function contain at least one assertion?** (**T12**) `→ AS001`
- [ ] **Can every assertion fail?** _No `assert True`, `expect(true).toBe(true)`, `assertTrue(true)`,
      or a Go `if err != nil` block with no `t.Error`/`t.Fatal` inside it._ (**T7**) `→ AS002`
- [ ] **Is every expected value independent of the code under test?** _The expected side must not be
      produced by calling the subject — that asserts the code equals itself._ (**T7**) `→ AS003`
- [ ] **Does every expected literal trace to a specification, a hand calculation or an oracle?**
      _If the author ran the code to find out what it returns, this is a change detector, not a
      test. Ask; the answer is usually honest._ (**T7**)
- [ ] **Is any assertion made against a value the test itself configured on a mock?** _Asserting
      that a stub returns its own configured value proves nothing about the subject._ (**T8**)
      `→ AS004`
- [ ] **Where the sole assertion is a nullity or truthiness check, is that genuinely the behaviour?**
      _`assertIsNotNone`, `toBeDefined`, `toBeTruthy`, `assertNotNull` as the only check usually
      means the real expectation was hard to write._ (**T7**) `→ AS005`
- [ ] **Where a snapshot is the only assertion, is a snapshot the right instrument here?** _A
      snapshot pins everything and specifies nothing; it is appropriate for rendered output, not for
      a business rule. And it must never be re-recorded to reach green._ (**T7**) `→ AS006`
- [ ] **Is the assertion on the observable outcome rather than on internal state?** _Reaching into a
      private field or a call log to assert is a sign the behaviour has no visible effect yet._
      (**T12**)
- [ ] **Do failure messages identify which case failed?** _Especially where several similar cases
      run in one test._ (**T12**) `→ DS006`

---

## 2. Doubles — is anything faked that should be real? (T8)

- [ ] **Is every double at a process boundary this team owns?** _Network, clock, id generation,
      filesystem, outbound side effects. Everything else is a real object._ (**T8**)
- [ ] **Is any internal collaborator doubled?** _A patch of a symbol in the same package or module
      tree as the subject is the signature._ (**T8**) `→ DB002`
- [ ] **Is the subject under test itself mocked, spied on or partially patched?** _This one is never
      acceptable — the test then measures the mock._ (**T8**) `→ DB003`
- [ ] **Are there three or fewer doubles per test?** _More than three usually means the unit has too
      many collaborators. The test is reporting a design problem; read it that way._ (**T8**)
      `→ DB001`
- [ ] **Is every configured mock either asserted on or genuinely required for the path under test?**
      _A stub configured and never used is dead weight that will outlive the reason for it._
      (**T8**) `→ DB004`
- [ ] **Could a hand-written fake replace this mock?** _If the same boundary is mocked inline in
      more than a handful of tests, the boundary deserves a fake that is specified once._ (**T8**)
- [ ] **Would this test still fail if the real collaborator's contract changed?** _If not, something
      else must be verifying that contract — name it._ (**T8**)

---

## 3. Determinism — can this fail without a code change? (T9, T10)

- [ ] **Is the wall clock absent?** _No `datetime.now`, `date.today`, `time.time`, `Date.now()`,
      `new Date()` with no argument, `LocalDate.now`, `time.Now`._ (**T9**) `→ DT001`
- [ ] **Is all randomness seeded, and is the seed printed on failure?** (**T9**) `→ DT002`
- [ ] **Is there no `sleep` anywhere?** _Sleeping is how a race is converted into a slow race._
      (**T9**) `→ DT003`
- [ ] **Is there no real hostname, URL or IP?** (**T9**) `→ DT004`
- [ ] **Is there no module- or class-level mutable state shared across tests?** (**T9**) `→ DT005`
- [ ] **Is there no retry, rerun or flaky marker anywhere in the diff?** _`pytest.mark.flaky`,
      `jest.retryTimes`, `test.retry`, `@Retry`, `--retries` in CI._ (**T10**) `→ DT006`
- [ ] **Do temp files go to a per-test temp directory rather than a fixed path?** (**T9**) `→ DT007`
- [ ] **Would the suite pass in a randomised order?** _Ask whether it has been tried, not whether it
      would._ (**T9**)
- [ ] **Is the test independent of locale, timezone and environment variables?** (**T9**)

---

## 4. Naming and structure — will this read in six months? (T6, T12)

- [ ] **Does each test name a behaviour rather than a method?** _`rejects_a_discount_larger_than_the
  _subtotal`, not `test_apply_discount_2`. Read it aloud; if it is not a sentence about the
      system, rename it._ (**T6**) `→ ST001`
- [ ] **Does the name survive a rename of the method under test?** _If renaming `applyDiscount`
      would make the test name wrong, the name is about the code, not the behaviour._ (**T6**)
- [ ] **Is the test body under 40 lines?** _Longer usually means the setup is the real subject._
      (**T12**) `→ ST002`
- [ ] **Is there exactly one act?** _Two calls to the subject with assertions between them are two
      tests wearing one name._ (**T12**) `→ ST003`
- [ ] **Is there no conditional logic in the test body?** _An `if` in a test means one of the
      branches is never checked, and nobody knows which._ (**T12**) `→ DS004`
- [ ] **Is arrange / act / assert visibly separated?** (**T12**)
- [ ] **Does the arrange block show only what matters to this behaviour?** _Irrelevant setup belongs
      in a builder; when the same literal setup appears in three or more tests, extract one._
      (**T12**) `→ ST004`
- [ ] **Is the test code held to the same standard as production code?** _Naming, duplication, dead
      code, commented-out blocks._ (**T12**) `→ DS003`
- [ ] **Does every test file contain at least one test?** (`→ ST005`)

---

## 5. Discipline — was this driven, or retro-fitted? (T1, T5, T10, T13)

- [ ] **Would each new test fail if the production change in this PR were reverted?** _This is the
      operational form of **T1** and the single most informative question in the review. If the
      author cannot say, ask them to try it._ (**T1**)
- [ ] **Are behavioural and structural changes in separate commits?** _A commit that renames things
      and changes behaviour cannot be reviewed and cannot be reverted cleanly._ (**T5**)
- [ ] **Is `git diff -- tests/` empty on the commits that were GREEN or REFACTOR?** _A test edited
      in the same commit that made it pass is the tampering signature._ (**T5**, **T10**)
- [ ] **Does every skip, `xfail` or `@Ignore` carry a reason and a ticket reference?** (**T10**)
      `→ DS001`
- [ ] **Is there no focused test left in?** _`.only`, `fdescribe`, `fit`, a hardcoded `-run` filter
      — one of these silently disables the rest of the file._ (**T10**) `→ DS002`
- [ ] **Was any test deleted in this PR?** _If yes: which behaviour is now unprotected, and where is
      it protected instead? The answer goes in the PR description._ (**T10**)
- [ ] **Does any `try`/`except` or `try`/`catch` swallow a failure without re-raising or asserting?**
      _A caught assertion error is a test that always passes._ (**T12**) `→ DS005`
- [ ] **For a bug fix: is there a test that reproduces the bug, and was it committed before the
      fix?** (**T13**)
- [ ] **For a bug fix: does the PR say which existing tests should have caught this and why they did
      not?** _The most valuable field in `assets/bug-reproduction.template.md`, and the only one
      that improves the suite rather than the code._ (**T13**)

---

## 6. Scope and budget — what does this cost every day? (T14)

- [ ] **Is each new test at the lowest level that can express the behaviour?** _An integration test
      for a rule that is a pure function is a permanent tax._ (**T14**)
- [ ] **Is the suite still inside the runtime budget in `TEST-STRATEGY.md` §2?** _Quote the number;
      "it feels fine" is not a measurement._ (**T14**)
- [ ] **Do slow tests carry the marker that keeps them out of the inner loop?** (**T14**) `→ CF005`
- [ ] **Do the new tests overlap tests that already exist?** _Two tests failing for one defect is
      noise the team pays for at every future change._ (**T14**)
- [ ] **Is any test doing setup expensive enough to belong in a shared fixture — or a fixture doing
      setup cheap enough to belong in the test?** (**T14**)

---

## 7. Coverage signal — what does the number mean here? (T11)

- [ ] **Is coverage configured at all, and does the config appear in the repo?** (**T11**)
      `→ CF001`, `→ CF002`
- [ ] **If coverage moved, is the movement explained by the change?** _A large jump alongside a
      small change usually means a test imported a module rather than exercising it._ (**T11**)
- [ ] **Are the changed lines covered, rather than the total number being satisfied?** (**T11**)
- [ ] **Is coverage being read as a floor detector, not as a target?** _Nobody should be adding a
      test to move a percentage. If they are, say so in the review._ (**T11**)
- [ ] **For the domain core: has mutation testing run, and were the survivors triaged?** _This is
      the only mechanical answer to "do these assertions mean anything"._ (**T11**) `→ CF003`
- [ ] **Is the CI test step free of failure-masking flags?** _`--passWithNoTests`, `|| true`,
      `continue-on-error: true`, a committed `-k`/`-run` filter._ (**T10**) `→ CF004`

---

## Block the PR if

_Hard stops. These are not judgement calls and they are not traded against a deadline. Everything
else on this list is a conversation; this list is a `Request changes`._

1. **A test was deleted, skipped, weakened, retried or re-recorded in order to reach green.**
   (**T10**) — includes loosening an equality to a truthiness check and regenerating a snapshot.
2. **Production code in this PR is not demanded by any test in this PR.** (**T1**)
3. **An expected value was taken from the output of the code under test.** (**T7**) `→ AS003`
4. **A test has no assertion, or only an assertion that cannot fail.** (**T7**, **T12**)
   `→ AS001`, `→ AS002`
5. **The subject under test is mocked or spied on.** (**T8**) `→ DB003`
6. **A test depends on the real clock, real randomness, a real network call, or a sleep.** (**T9**)
   `→ DT001`, `→ DT003`, `→ DT004`
7. **A focused test (`.only`, `fdescribe`, `fit`) or a skip with no ticket is committed.** (**T10**)
   `→ DS001`, `→ DS002`
8. **A `try`/`catch` swallows an assertion failure.** (**T12**) `→ DS005`
9. **A bug fix arrives with no test that reproduces the bug.** (**T13**)
10. **Behaviour and structure are mixed in one commit and the author declines to split them.**
    (**T5**)
11. **`python scripts/audit_tests.py` reports an error-level finding that is neither fixed nor
    explicitly waived with a written reason in the PR.**
