# Test Scope and Suite Strategy

_Read when deciding at which level a behaviour should be tested, or when the suite is slow, brittle
or not catching bugs._

Most "our tests are bad" complaints are scope complaints. The assertions are fine; they are being
made at the wrong altitude — too high, so failures are slow and unreadable; or too low, so every
refactor breaks a hundred tests and no real defect is caught. This file decides altitude.

## 1. Shape follows architecture, not fashion

Three shapes are argued about. All three are correct for the system their author had.

| Shape                   | Claim                                                               | Optimises for                                              | Fails when                                                                              |
| ----------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Pyramid** (Cohn)      | Many unit, fewer integration, very few e2e                          | Fast feedback, cheap failure localisation                  | Logic is thin and the risk lives in wiring — you get a green pyramid over a broken app  |
| **Trophy** (Dodds)      | Static > unit < **integration** > e2e; integration is the fat layer | Confidence per test in apps whose behaviour is composition | Domain logic is rich — combinatorial cases become slow and awkward at integration level |
| **Honeycomb** (Spotify) | Few unit, **many integration**, few e2e, contracts at the seams     | Service meshes where a service is mostly adapters          | A service that does own real computation gets under-tested in the middle                |

**The rule this skill adopts: the shape is an output, not an input.** Ask where the behaviour
actually lives, put the test there, and let the resulting histogram be whatever it is. A team that
chose a shape first will start writing tests at a level that does not match the risk, and then
defend the ratio instead of the behaviour.

### Decision table: system shape → expected suite shape

| System                                                       | Where the risk lives                                        | Expected shape                                                                                                                                                                                                  |
| ------------------------------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rich domain model** (pricing, invoicing, entitlement, tax) | Rules, edge cases, arithmetic, state transitions            | Pyramid. Most tests are fast in-process tests of domain objects with zero doubles. Thin integration layer over the repository and the API edge.                                                                 |
| **CRUD service** (thin logic over a database)                | Mapping, validation, transactions, SQL, migrations          | Honeycomb/trophy. Unit tests of mapping code are near-worthless; test the handler through a real database in a container.                                                                                       |
| **Microservice mesh**                                        | Cross-service compatibility, message shape, deploy ordering | Honeycomb + **contract tests** as the dominant middle layer (§6). Very few cross-service integration tests.                                                                                                     |
| **UI-heavy app**                                             | Composition, state, accessibility, user flows               | Trophy. Component-integration tests against rendered output with a real DOM; a handful of e2e journeys; unit tests only for pure helpers (formatters, reducers).                                                |
| **Data pipeline**                                            | Schema drift, nulls, partitioning, idempotence, late data   | Inverted-ish: heavy on transform-level tests with fixed input fixtures, plus contract/schema tests on inputs. E2e is a small-sample end-to-end run with golden output (see `references/beyond-examples.md` §3). |
| **Library / SDK**                                            | The published API surface and its guarantees                | Pyramid, but tested **through the public API only**. Add property tests for algebraic guarantees; add contract tests if you publish a wire format.                                                              |

## 2. Level definitions: defined by what is real

A level is not a directory. `tests/unit/` full of tests that start Postgres is an integration suite
with a misleading name. Classify by **what is real in the process**:

| Level           | Real                                                                                                                | Doubled / absent                                                          | Typical duration |
| --------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------- |
| **Unit**        | Your code, in-process, including its real collaborators                                                             | Only out-of-process dependencies (network, clock, filesystem, randomness) | < 10 ms          |
| **Integration** | Your code plus **one or more real out-of-process dependencies** you own (DB, broker, cache), usually in a container | Other services, third-party APIs                                          | 50 ms – 2 s      |
| **Contract**    | One side of an inter-service boundary plus a recorded expectation of the other side                                 | The other service entirely                                                | < 200 ms         |
| **End-to-end**  | The deployed system, its real dependencies, and a real client entry point                                           | Almost nothing                                                            | 5 s – minutes    |

**A "unit" is a behaviour, not a class (T6).** The unit under test is whatever cluster of objects
implements one rule. `InvoiceTotalsTest` may exercise `Invoice`, `LineItem`, `Money` and
`TaxRate` together, with no doubles. That is a unit test. A test that doubles `LineItem` so it can
test `Invoice` "in isolation" is testing your wiring, not your rule, and it will break on every
refactor while catching nothing (T8, and `references/doubles.md`).

## 3. The cost curve

|                           | Unit                         | Integration                           | Contract                                   | E2E                                           |
| ------------------------- | ---------------------------- | ------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| Speed                     | 1–10 ms                      | 50 ms – 2 s                           | ~100 ms                                    | 5 s – minutes                                 |
| Failure diagnosability    | Names the rule               | Names the component                   | Names the field and side                   | Names "checkout broke"                        |
| Confidence per test       | Low (one rule)               | Medium                                | High for compatibility, zero for behaviour | Highest, and shallowest                       |
| Maintenance cost per test | Low, if coupled to behaviour | Medium (fixtures, schema, containers) | Low once the broker exists                 | **Very high** — selectors, timing, data setup |
| Flake propensity          | Near zero                    | Low                                   | Near zero                                  | High (see `references/flakiness.md`)          |
| Right count               | Hundreds–thousands           | Tens–low hundreds                     | One per consumer/provider interaction      | **Single digits to low tens, capped**         |

The curve is superlinear: an e2e test is roughly 100× the runtime and 10× the maintenance of a unit
test, for maybe 3× the risk coverage. That ratio is the entire argument for pushing tests down.

## 4. What to test at each level — and what not to

### Unit

**Test:** business rules, calculations, state machines, validation, parsing, edge cases, error
paths, invariants, boundary values. Anything combinatorial belongs here — proration boundaries,
rounding, tax bracket edges, discount stacking order.

**Do not test here:** SQL correctness, framework wiring, serialisation of real HTTP bodies, DI
container configuration, migrations, whether a mock was called (that is asserting your own test
setup — see `references/doubles.md`).

### Integration

**Test:** repository queries against real SQL (including the ones with `LEFT JOIN` and
`GROUP BY`), transaction and rollback semantics, unique-constraint violations, migration
up/down, serialisation at the HTTP edge (real status codes, real JSON), message publish/consume
round-trip, connection-pool exhaustion behaviour.

**Do not test here:** business rules with many cases — write one integration test proving the path
is wired and push the 40 cases down to unit level. Do not re-test validation messages. Do not use
integration tests to reach coverage on the domain.

### Contract

**Test:** the request the consumer actually sends and the shape of the response it actually needs.

**Do not test here:** business outcomes ("a $0 invoice is rejected"), specific data values, the
provider's internal behaviour. A contract test that asserts `total == 4200` is a brittle integration
test wearing a contract test's badge (§6).

### E2E

**Test:** whole revenue-critical journeys through the real deployment — sign up, add to cart,
check out, receive invoice — and cross-cutting infrastructure that no lower level exercises (auth
handshake, CDN/routing, real payment sandbox, SSO redirect).

**Do not test here:** validation errors, empty states, permission matrices, field-level rules, every
error page. Every one of these at e2e level is a test you will disable within a quarter.

## 5. Testcontainers and real dependencies

A real Postgres in a container beats a fake when **the dependency's own semantics are part of the
behaviour under test**: SQL dialect and query plans, constraints, isolation levels, `ON CONFLICT`,
JSONB operators, sequences, triggers, migrations, timezone handling in the database. An in-memory
H2 or SQLite substitute will pass tests that production fails — different dialect, different
constraint enforcement, different null ordering. That is a fake that lies, which is worse than no
test.

A real dependency does **not** beat a fake when the dependency is incidental: you need "something
that stores and returns an invoice" to test a pricing rule. Use an in-memory implementation of your
own repository **port** — a real object implementing your interface, not a mock (T8).

**Startup cost mitigations** (Testcontainers Java `withReuse(true)`, plus either
`TESTCONTAINERS_REUSE_ENABLE=true` or `testcontainers.reuse.enable=true` in
`~/.testcontainers.properties` — the classpath properties file does _not_ work for reuse, and the
feature is still marked experimental; _verified September 2026_):

1. **One container per suite, not per test.** Start in a session-scoped fixture.
2. **Container reuse across runs locally**, off in CI. Local loop drops from ~8 s to ~0.3 s.
3. **Schema-per-test or transaction-per-test for isolation.** Preferred order: wrap each test in a
   transaction and roll back (fastest, but hides commit-time behaviour); else truncate the touched
   tables; else a fresh schema per test class. Never "delete everything" between tests — it serialises
   the suite and forbids parallelism (`references/flakiness.md` §1.3).
4. **Migrate once**, snapshot the migrated database (template database in Postgres:
   `CREATE DATABASE x TEMPLATE migrated`), clone per test class.
5. Pin image digests so a base-image push cannot change your test results.

Library versions (_verified September 2026_): `testcontainers` on PyPI 4.15.0, `testcontainers` on
npm 12.1.0. For JVM and Go, check the build file / lockfile.

## 6. Contract testing as the seam between services

Consumer-driven contracts (Pact) invert the usual integration test: the **consumer** writes the
expectation, generates a pact file, publishes it to a **broker**; the **provider** replays every
published pact against its real implementation in its own pipeline. Neither team runs the other's
code, and the compatibility question is answered before deploy rather than during.

The deploy gate (_verified September 2026_):

```bash
# provider pipeline, after verification publishes results
pact-broker can-i-deploy \
  --pacticipant BillingService --version "$GIT_SHA" \
  --to-environment production
# flags: -a/--pacticipant, -e/--version, --to-environment, -l/--latest[=TAG],
#        --retry-while-unknown (default 0), --retry-interval (default 10)

pact-broker record-deployment \
  --pacticipant BillingService --version "$GIT_SHA" --environment production
```

**Contract tests replace most cross-service integration tests — not all of them.** They prove shape
compatibility, not system behaviour. Keep a small number of real cross-service tests for:
distributed transactions and compensations, ordering/idempotence of retried messages, and auth token
propagation. Everything else that used to be a "spin up both services" test becomes a contract.

Failure mode to police in review: a pact that pins **data** (`"total": 4200`) instead of **shape**
(`Matchers.integer()`, `Matchers.term(...)`). Pinned data makes the provider's test fixtures part of
the contract; the provider then cannot change seed data without breaking a consumer it has never
met. Assert types, required-ness and formats; assert a literal value only where the value _is_ the
contract (an enum member, a status string, an error code).

## 7. The end-to-end budget

**Hard rule: the e2e count is capped, the cap is written down, and adding one requires removing one
or raising the cap deliberately.** Without a cap, e2e suites grow monotonically because each is
individually justifiable and collectively ruinous.

Capping procedure:

1. **List the journeys**, not the assertions. "Guest checkout with a card", "returning customer with
   a saved card and a coupon", "subscription renewal invoice emitted". Aim for 5–15.
2. For each, ask: **what risk does this cover that no lower level can?** Write the answer in a
   comment at the top of the test. If the answer is "the pricing rule", the test is misplaced — move
   it down and delete the e2e.
3. **Set the cap** at the surviving count, rounded up slightly. Encode it: a CI step that counts e2e
   test cases and fails above the cap is crude and effective.
4. **Each e2e asserts the journey's outcome only** — order created, invoice total correct, email
   queued. No field-level assertions along the way; those belong lower.
5. **Review quarterly.** An e2e that has never failed for a real reason in a year, and whose risk is
   now covered by a contract test, gets deleted.

## 8. T14 — suite runtime is a budget

Budgets you can defend (adjust to your repo, but pick numbers and publish them):

| Loop                    | Scope                                   | Budget       | Consequence of breach                      |
| ----------------------- | --------------------------------------- | ------------ | ------------------------------------------ |
| Inner loop (save/watch) | Unit tests for the touched area         | **< 2 s**    | Developers stop running tests              |
| Pre-commit / pre-push   | Full unit suite + fast integration      | **< 60 s**   | Hooks get bypassed with `--no-verify`      |
| Pre-merge CI            | Everything except e2e                   | **< 10 min** | PRs queue; batching begins; bisection dies |
| Full pipeline           | Including e2e and contract verification | **< 30 min** | Deploys become weekly events               |

Measure it or the budget is decoration. `pytest --durations=25` and `--durations-min=0.5`
(_verified September 2026_, pytest 9.1.1) prints the slow ones; Vitest reports per-file duration;
`go test -v` timings per test. Track the p95 of total CI wall time as a chart, not a feeling.

**Parallelisation** — `pytest -n auto` (pytest-xdist 3.8.0), Vitest parallel by default with
`--no-file-parallelism` to disable, `go test -parallel n` combined with `t.Parallel()`
(_verified September 2026_). Parallelism exposes every shared-state bug you have; that is a feature,
and `references/flakiness.md` §1.3 is the checklist.

**Sharding** splits the suite across CI machines (`vitest --shard=1/4`, `pytest --splits`/`--group`
via a splitting plugin, `go test` by package). Sharding buys wall time, not compute — costs rise
linearly. Balance shards by measured duration, not file count, or one shard becomes the critical
path.

**Test selection / impact analysis** runs only tests affected by the diff (Stryker-style dependency
graphs, Bazel/Nx/Turborepo task graphs, coverage-based selection). It is the largest single win on a
big repo and the most dangerous: selection is only as good as its dependency graph, and graphs miss
reflection, dynamic imports, config files, fixtures, generated code and data files. **Rule: selection
runs on PRs; the full suite runs on the merge commit and nightly.** Never let selection be the only
thing that ever runs.

### When the suite exceeds budget — in this order

1. **Measure and cut the top 20 slowest tests.** The distribution is always long-tailed; a handful of
   tests usually own a third of the time.
2. **Reclassify.** Find tests at integration level that assert domain rules and push them down
   (§4). This is usually the biggest structural win and it improves diagnosability too.
3. **Fix per-test setup.** Container-per-test → container-per-suite; migrations per test → template
   clone; fixture builders that write 40 rows to exercise one.
4. **Parallelise**, after fixing the shared state that parallelism exposes.
5. **Split by level** and move the slow levels out of the inner loop: `tests/unit/` in the watch
   loop, `tests/integration/` pre-commit, e2e pre-merge only.
6. **Shard across machines.** Last, because it costs money and hides the underlying problem.

Deleting tests is not on this list as a first move — but it belongs at step 2.5 for genuinely
redundant tests: three tests asserting the same rule through three layers keep one (the lowest) and
delete two. Redundancy is a real cost, and "we might need it" is not a reason (T12).

## 9. The coverage question (T11)

**Line/branch coverage tells you what was executed. It says nothing about what was asserted.** A
suite can execute 95% of your lines and assert nothing meaningful — the dominant failure mode of
generated tests (`references/agent-loop.md` §4). Coverage is a **floor detector**: it reliably finds
code nobody tests. It cannot distinguish a good test from a tautological one.

Rules:

1. **Coverage is a ratchet, not a goal.** The number may not go down; chasing a higher number
   produces tests written to touch lines. A team told "get to 90%" will write
   `assert service.calculate(x) == service.calculate(x)` before it will write a hard test.
2. **Gate on changed-lines coverage, not total.** Total coverage on a large repo moves too slowly to
   signal anything and punishes people for others' history. Patch coverage on the diff is
   actionable: "the 40 lines you added are 62% covered; here are the 15 uncovered ones." Use
   `diff-cover` (10.5.1 on PyPI, _verified September 2026_) against an XML/LCOV report, or the patch
   status check in your coverage service.
3. **Branch coverage, not line coverage.** Line coverage counts a one-line `if` as covered when only
   one side ran.
4. **Uncovered is a question, not a defect.** Read the uncovered lines. Some deserve a test, some
   deserve deletion, and defensive branches that cannot be reached deserve neither.
5. **The quality signal is mutation score**, not coverage. High coverage + low mutation score is the
   specific fingerprint of tests that assert nothing. See `references/beyond-examples.md` §2 for the
   mechanism, the thresholds and how to run it without burning CI.

Related: `references/test-design.md` (what a good assertion looks like at any level),
`references/doubles.md` (when a real collaborator beats a double), `references/flakiness.md`
(what parallelism and real dependencies will expose).
