# Testing strategy — <project or service name>

> **What this is.** The decisions a team makes _once_ so that no pull request has to re-litigate
> them: how many levels of test exist, what each level is allowed to fake, what the suite costs in
> wall-clock seconds, and what makes a test unacceptable. It is short enough to read in ten minutes
> and specific enough to quote in a code review.
>
> **What this is not.** A QA plan, a release checklist, or a list of everything that could be
> tested. TDD produces developer-facing regression protection; exploratory testing, performance
> testing and release gates are elsewhere (`references/scope-strategy.md`).
>
> **Rules that govern this file.** T8 (mock only at process boundaries you own), T9 (determinism
> first), T10 (a red test is fixed, never disabled), T11 (coverage is a floor, mutation is the
> signal), T12 (tests are production code), T14 (suite runtime is a budget). See SKILL.md § STRATEGY.
>
> **How to use it.** Copy to `docs/testing-strategy.md`. Fill top to bottom. Delete every _italic_
> guidance line and every row marked `— example, delete —`. Anything you cannot decide yet becomes
> a dated `[OPEN: <question>]` — an undecided policy stated as undecided beats a policy invented in
> a review thread. Re-read it at every level change and at least every six months.

| Field              | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Owner**          | `<person accountable, not a team alias>`                             |
| **Applies to**     | `<repo / service / monorepo package>`                                |
| **Last reviewed**  | `YYYY-MM-DD` — by `<name>`                                           |
| **Review cadence** | `<e.g. every 6 months, and on any new test level>`                   |
| **Enforced by**    | `<CI job name>` · `scripts/audit_tests.py` · `<hooks, if installed>` |

---

## 1. System shape and the resulting test shape

### 1.1 What this system is

_Three to six sentences. What kind of system this is — a library, an HTTP service with a database,
a batch pipeline, a UI, a CLI. Where the real complexity sits: in the domain logic, in the
integration surface, or in the rendering. How many process boundaries a typical request crosses.
The test shape follows from this paragraph; if the paragraph is vague, section 2 will be arbitrary._

### 1.2 The shape we chose

| Shape                                                                           | Chosen?    | When it is right                                                                    |
| ------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| **Pyramid** — many unit, fewer integration, few end-to-end                      | `<yes/no>` | Rich domain logic; the value is in rules, not in wiring                             |
| **Trophy** — thin unit, heavy integration, few e2e, static analysis at the base | `<yes/no>` | Thin logic over frameworks and I/O; most bugs live in the wiring                    |
| **Honeycomb** — small unit core, dominant service-level tests, minimal e2e      | `<yes/no>` | Microservices where the unit boundary is arbitrary and the service boundary is real |
| **Other / hybrid**                                                              | `<yes/no>` | _<describe>_                                                                        |

**Rationale.** _Two to four sentences tying §1.1 to the choice. Name the failure mode you are
buying insurance against, and the one you are accepting. "We chose a trophy because our domain
layer is 200 lines of mapping and every production incident in the last year was a serialisation
or a migration problem" is a rationale. "Best practice" is not._

**What this means in practice.** _One line per consequence a developer will feel — e.g. "a new
endpoint gets one integration test by default, and unit tests only where a rule is non-obvious"._

---

## 2. Levels

_One row per level that actually exists in this repo. If a level has no runner command, no budget
and no home in CI, it does not exist — delete the row rather than aspiring to it._

| Level                        | What is real                                         | What is doubled                 | Count target                       | Runtime budget   | Where it runs                    |
| ---------------------------- | ---------------------------------------------------- | ------------------------------- | ---------------------------------- | ---------------- | -------------------------------- |
| **Unit**                     | _<the module under test and its pure collaborators>_ | _<nothing, by default>_         | _<e.g. most of the suite>_         | _< <5 s total>_  | inner loop                       |
| **Integration (in-process)** | _<module + real in-memory DB / real serialiser>_     | _<outbound HTTP, clock, ids>_   | _<e.g. one per endpoint>_          | _< <60 s total>_ | inner loop / pre-merge           |
| **Contract**                 | _<our side of a shared schema>_                      | _<the counterparty>_            | _<one per consumer-provider pair>_ | _< <30 s>_       | pre-merge                        |
| **End-to-end**               | _<the deployed stack>_                               | _<third-party payment sandbox>_ | _<a handful of critical journeys>_ | _< <10 min>_     | nightly                          |
| **Unit**                     | pure pricing rules                                   | nothing                         | ~400 tests                         | < 4 s            | inner loop _— example, delete —_ |

**Runner commands.**

| Level       | Command                              | CI job       |
| ----------- | ------------------------------------ | ------------ |
| Unit        | `<e.g. pytest -m "not integration">` | `<job name>` |
| Integration | `<...>`                              | `<...>`      |
| Everything  | `<the one command a newcomer runs>`  | `<...>`      |

**The inner-loop rule.** _State the number: "the command a developer runs on every save must finish
in under N seconds". If it does not, the discipline dies quietly — nobody chooses to break their
own flow every cycle (**T14**)._

---

## 3. Mocking policy (T8)

> **The rule, as the team will quote it in review:**
>
> _<Write it here as one imperative sentence. The default this skill recommends:>_
> **Double only at a process boundary this team owns. Never double an internal collaborator to
> make a test easier to write; if a collaborator is hard to construct, that is a design finding,
> not a mocking opportunity.**

### 3.1 What may be doubled

| Boundary                           | Double with                                    | Why it qualifies                               |
| ---------------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| _<outbound HTTP to a third party>_ | _<in-process fake server / recorded contract>_ | _<network, not ours, slow, non-deterministic>_ |
| _<the clock>_                      | _<injected clock returning a fixed instant>_   | _<non-deterministic by definition (**T9**)>_   |
| _<id generation>_                  | _<injected sequence>_                          | _<non-deterministic by definition>_            |
| _<email / SMS sending>_            | _<collecting fake>_                            | _<side effect on the outside world>_           |

### 3.2 What may not be doubled

_<List the things people will try to mock and must not: your own domain services, repositories
whose real implementation can run in-process, value objects, private helpers, the module under
test itself. Say what to do instead — a real object, a builder, an in-memory implementation.>_

- _<e.g. repositories — use the in-memory implementation in `testing/`, it is production code>_
- _<e.g. anything in the same package as the subject — if it is hard to set up, fix the design>_
- **Never the subject under test** — a partially mocked subject tests the mock (`→ DB003`).

### 3.3 Fakes over mocks

_State the preference and the reason: a hand-written fake is an executable specification of the
boundary and it is shared across hundreds of tests; a mock re-specifies the boundary in every test
and drifts silently. Name where the fakes live._

**Fakes live in:** `<path>` — they are production code and are themselves tested against the real
implementation by the contract tests in section 8.

---

## 4. Determinism rules (T9)

_A test that can fail without a code change is worse than no test: it trains the team to ignore
red. Each row states the banned construct and the sanctioned replacement. The audit script detects
most of these mechanically — the check id is given where it does._

| Concern          | Banned                                                                               | Required instead                                                    | Check     |
| ---------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | --------- |
| **Clock**        | _`datetime.now()`, `Date.now()`, `LocalDate.now()`, `time.Now()` in test or subject_ | _<injected clock / freeze helper — name it>_                        | `→ DT001` |
| **Randomness**   | _unseeded `random`, `Math.random`, `uuid4()`_                                        | _<seeded generator, injected id source; print the seed on failure>_ | `→ DT002` |
| **Identifiers**  | _<ids generated inside the subject>_                                                 | _<injected id provider returning a known sequence>_                 | `→ DT002` |
| **Sleeping**     | _any `sleep` in a test_                                                              | _<await a condition / advance the fake clock>_                      | `→ DT003` |
| **Network**      | _any real hostname, URL or IP_                                                       | _<in-process fake or contract test>_                                | `→ DT004` |
| **Filesystem**   | _fixed paths like `/tmp/out.json`_                                                   | _<per-test temp dir fixture — name it>_                             | `→ DT007` |
| **Shared state** | _module-level mutable collections, singletons carried between tests_                 | _<build state per test; reset in a fixture>_                        | `→ DT005` |
| **Ordering**     | _tests that depend on execution order or on dict/map iteration order_                | _<randomise order in CI; sort before asserting>_                    | —         |
| **Environment**  | _reading ambient env vars, locale, timezone_                                         | _<set explicitly per test; pin TZ in CI>_                           | —         |

**How determinism is verified.** _<e.g. "CI runs the unit suite twice with different random seeds
and a shuffled order; a divergence fails the build.">_

---

## 5. Coverage and mutation policy (T11)

> **Coverage is a floor detector, not a target.** It answers "is anything completely unexercised?"
> It cannot answer "is anything actually asserted?" — a suite with no assertions can reach 100%.
> The quality signal is mutation score.

### 5.1 Coverage

| Question                 | Answer                                                                      |
| ------------------------ | --------------------------------------------------------------------------- |
| **Metric**               | `<line \| branch \| both — branch is the useful one>`                       |
| **Tool and config file** | `<e.g. coverage.py, pyproject.toml [tool.coverage]>`                        |
| **Threshold**            | `<e.g. 80%>` — _the floor, not the goal_                                    |
| **Applies to**           | `<total \| changed lines only>` — _changed-lines gating is the honest form_ |
| **Gates the build?**     | `<yes/no — and at which job>`                                               |
| **Exclusions**           | `<what is excluded and why — generated code, `**main**` blocks>`            |

_If the threshold is below 60% or absent, the audit script says so (`→ CF001`, `→ CF002`). A low
number honestly declared is better than a high number achieved by excluding the hard parts — but
declare the reason here._

### 5.2 Mutation testing

| Question                      | Answer                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| **Tool**                      | `<e.g. mutmut, Stryker, PIT, go-mutesting>`                                         |
| **Scope**                     | `<which packages — start with the domain core, not the whole repo>`                 |
| **Cadence**                   | `<e.g. nightly on `src/domain`, and on demand for a risky change>`                  |
| **Target score**              | `<e.g. 70% on the domain core>`                                                     |
| **What we do with survivors** | `<e.g. triaged weekly; each survivor is either a missing test or a redundant line>` |

_Mutation testing is expensive. Running it nightly on the 10% of the codebase where a wrong answer
costs money beats running it never because it is slow on all of it (`→ CF003`)._

---

## 6. Flaky-test policy (T10)

> **A red test is fixed, never disabled, retried or relaxed.**

| Question                                | Answer                                                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Retries**                             | _Banned in CI and locally. A retry converts a real defect into a slow intermittent one._ `→ DT006`                                                             |
| **Quarantine allowed?**                 | `<yes/no>` — _if yes, quarantine means "removed from the gate and assigned", never "ignored"_                                                                  |
| **Quarantine SLA**                      | `<e.g. 3 working days to fix or delete>`                                                                                                                       |
| **Who owns a flake**                    | `<e.g. the author of the last commit to touch the test, else the owning team>`                                                                                 |
| **Where quarantined tests are tracked** | `<board / label / file>`                                                                                                                                       |
| **Deletion rule**                       | _A quarantined test past its SLA is **deleted**, and the loss of coverage is recorded as a defect. A permanently quarantined test is a lie in the repository._ |
| **Detection**                           | `<e.g. nightly job runs the suite N times and reports non-deterministic outcomes>`                                                                             |

**Skips.** _Every `skip` / `xfail` / `@Ignore` / `t.Skip` carries a ticket reference in its reason
string. A skip with no reason is a finding (`→ DS001`). Focused tests (`.only`, `fdescribe`, `fit`)
never reach the default branch (`→ DS002`)._

---

## 7. Test data strategy

*How a test gets the object it needs, without fifteen lines of irrelevant setup. The goal is that a
reader can see, in the arrange block, only what matters to *this* behaviour.*

| Mechanism           | Used for                                                     | Where it lives | Rule                                                                |
| ------------------- | ------------------------------------------------------------ | -------------- | ------------------------------------------------------------------- |
| **Builders**        | _<domain aggregates with many fields>_                       | `<path>`       | _<sensible defaults; the test overrides only the field under test>_ |
| **Factories**       | _<persisted entities>_                                       | `<path>`       | _<never share an instance between tests>_                           |
| **Fixtures**        | _<expensive shared setup: containers, schemas>_              | `<path>`       | _<scope explicitly; must not carry mutable state (**T9**)>_         |
| **Seeded datasets** | _<realistic volume for integration>_                         | `<path>`       | _<checked in, versioned, regenerated by a script — not by hand>_    |
| **Object mothers**  | _<named canonical cases: "a cart with one discounted line">_ | `<path>`       | _<named after the domain situation, not the shape>_                 |

**The literal-repetition rule.** _When the same literal setup appears in three or more tests, it
becomes a builder (`→ ST004`). Until then, duplication in tests is cheaper than the wrong
abstraction._

**Personal data.** _<State it: no production data, no real names, no real emails in fixtures. Name
the generator used instead.>_

---

## 8. Contract testing

_Fill this section if this system talks to another team's service, or another team talks to it.
Delete it if the system is self-contained — and say so rather than leaving it blank._

| Question                      | Answer                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| **Applicable?**               | `<yes / no — no because <reason>>`                                                            |
| **Direction(s)**              | `<consumer of X; provider to Y and Z>`                                                        |
| **Tool / format**             | `<e.g. Pact, OpenAPI schema validation, protobuf compatibility check>`                        |
| **Where contracts live**      | `<repo / broker>`                                                                             |
| **Who breaks the build**      | _<when a provider change violates a published contract, whose CI goes red?>_                  |
| **Verification cadence**      | `<on every provider build / nightly>`                                                         |
| **Relationship to our fakes** | _<the fakes in §3.3 are verified against the same contract, so a fake that drifts is caught>_ |

---

## 9. What is explicitly not tested

_The most honest section in the document. Every system has code that is not covered; stating which
and why converts an unknown risk into a known one. An empty table here is not a strong claim, it is
an unexamined one._

| Area                              | Why not                                  | Risk accepted          | Mitigated by                                 |
| --------------------------------- | ---------------------------------------- | ---------------------- | -------------------------------------------- |
| _<generated clients>_             | _<generated from a verified schema>_     | _<generator bug>_      | _<generator pinned; smoke test>_             |
| _<framework glue / DI wiring>_    | _<tested transitively by integration>_   | _<misconfiguration>_   | _<startup health check>_                     |
| _<third-party library internals>_ | _<not ours>_                             | _<library regression>_ | _<pinned versions; contract tests>_          |
| _<`<module>` — legacy, no tests>_ | _<scheduled for RESCUE, see `<ticket>`>_ | _<silent regression>_  | _<characterisation tests before any change>_ |

---

## 10. Review checklist for a PR that adds tests

_The short form. The long form, with one binary question per item and the invariant each cites, is
`assets/TEST-REVIEW.checklist.md` — link to it from the PR template._

- [ ] Every new test fails if its production change is reverted (**T1**) — the author says so in the
      description, or the reviewer checks it.
- [ ] Every expected value traces to a specification, not to a run of the code (**T7**).
- [ ] Doubles appear only at boundaries named in section 3 (**T8**).
- [ ] No clock, randomness, sleep, network or fixed temp path (**T9**).
- [ ] Test names describe behaviour, readable aloud as a sentence (**T6**).
- [ ] Structural and behavioural changes are in separate commits (**T5**).
- [ ] No test was skipped, retried, deleted or weakened in this PR; if one was, the description says
      why and links a ticket (**T10**).
- [ ] The suite is still inside its budget from section 2 (**T14**).
- [ ] A bug fix carries the failing test that reproduced it, committed before the fix (**T13**).
- [ ] `python scripts/audit_tests.py <test dir>` is clean at error level.

---

## Appendix — open questions

| #   | Question             | Raised       | Owner    | Resolve by   |
| --- | -------------------- | ------------ | -------- | ------------ |
| 1   | `[OPEN: <question>]` | `YYYY-MM-DD` | `<name>` | `YYYY-MM-DD` |
