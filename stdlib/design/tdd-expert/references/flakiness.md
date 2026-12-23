# Flaky Tests and Determinism

_Read when a test fails sometimes — or when you are about to write one that will._

A **flaky test** is one whose result varies without a change in the code under test. It is not a
minor annoyance; it is a defect in the suite, and it is contagious.

**The erosion mechanism.** A flake appears. Someone re-runs the job and it goes green. Re-running
becomes reflex. Then someone adds `--reruns 2` so the reflex is automated. Now a test that fails one
time in three passes silently, and nobody learns that it ever failed. Next, a real regression turns a
test red; the first response is "probably flaky, re-run it"; it goes green on attempt three because
the retry masked it too. The suite has stopped being a signal and become a tax. **A smaller,
completely reliable suite is worth more than a large one nobody trusts** — because the only value a
test has is that its red means something.

## 1. The eight root causes

### 1.1 Wall-clock time, timezones and DST

Symptoms: fails at midnight UTC, on the last day of the month, on 29 February, during the DST
transition, or only in CI (which runs in UTC while your laptop does not).

**Fix: time is an injected dependency, never a global read (T9).** Define a port, inject it,
freeze it in tests.

```python
# Right — a Clock port. Production passes the real one; tests pass a frozen one.
class Clock(Protocol):
    def now(self) -> datetime: ...

class FixedClock:
    def __init__(self, at: datetime): self._at = at
    def now(self) -> datetime: return self._at

def test_invoice_is_overdue_31_days_after_issue():
    clock = FixedClock(datetime(2026, 3, 3, 12, 0, tzinfo=timezone.utc))
    invoice = Invoice(issued_at=datetime(2026, 1, 31, 12, 0, tzinfo=timezone.utc), clock=clock)
    assert invoice.days_overdue() == 1          # 31 Jan + 30 day terms -> due 2 Mar
```

```ts
// Right — a TimeProvider function type; the default keeps production callers unchanged.
export type TimeProvider = () => Date;
export function daysOverdue(invoice: Invoice, now: TimeProvider = () => new Date()): number { ... }

test("an invoice issued on 31 Jan is 1 day overdue on 3 Mar", () => {
  expect(daysOverdue(invoice, () => new Date("2026-03-03T12:00:00Z"))).toBe(1);
});
```

Library freezers (`freezegun` 1.5.5, `time-machine` 3.5.1, `vi.setSystemTime()`, _verified September
2026_) are the fallback for code you cannot change yet — they patch globally, which is a
preprocessing seam (`references/legacy.md` §3) with all its downsides. Additional rules: **pin the
timezone** for the whole suite (`TZ=UTC` in the test env); use timezone-aware datetimes only; never
assert on "today"; and include one test each for a DST boundary and a month end, because those are
the cases production will hit.

### 1.2 Randomness and UUIDs

Symptoms: one run in fifty fails; the assertion contains an ID that changes each run; a shuffled
fixture occasionally produces a degenerate case.

**Fix, in order of preference:**

1. **Inject the generator** — `id_gen: Callable[[], str]` defaulting to `uuid4`; tests pass a counter.
2. **Seed it explicitly** where the algorithm needs randomness (`random.Random(42)` local instance —
   never `random.seed()` globally, which leaks across tests).
3. **Assert on shape, not value**: `assert UUID(result.id).version == 4`, `expect(id).toMatch(/^inv_[0-9a-f]{32}$/)`.

Note the interaction with §1.4: `pytest-randomly` reseeds `random` before each test, which makes
runs reproducible via `--randomly-seed` but means code depending on a previously-seeded global will
behave differently under it. That is the plugin exposing a real bug, not causing one.

### 1.3 Concurrency and shared mutable state

Symptoms: passes alone, fails in the full suite; fails only with `-n auto` / parallel files; fails
more on a loaded machine.

The offenders are almost always **module-level or class-level mutable state**: a singleton cache, a
registry populated at import, a connection pool, a `beforeAll` that mutates a shared fixture object,
a database table shared across workers.

**The parallel-safety checklist:**

- No module-level mutable state. Caches and registries are constructed per test, or explicitly
  cleared in teardown.
- No test mutates a fixture another test reads. Fixtures are functions returning fresh objects, not
  module constants. (A frozen constant is fine; a list is not.)
- Unique names per test: schema, table prefix, topic, queue, S3 key, tenant id — derive from the
  test name or a per-worker id (`PYTEST_XDIST_WORKER`, Vitest's worker id).
- No fixed ports. Bind port 0 and read back the assigned port.
- Environment variables set inside a test are restored (`monkeypatch`, `vi.stubEnv`) — and note that
  env vars are process-global, so they are unsafe with thread-based parallelism.
- Teardown runs even on failure (`try/finally`, fixture finalisers, `t.Cleanup`).

### 1.4 Test order dependence

Symptoms: green in file order, red when a file is renamed, red when someone adds a test above yours,
red under `-n auto`.

**Detection — shuffle the order and run repeatedly** (all _verified September 2026_):

| Runner                               | Randomise order                                                                                                                                                        | Repeat                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| pytest + `pytest-randomly` 5.0.0     | on by default; `--randomly-seed=<int\|last>`; disable with `-p no:randomly` or `--randomly-dont-reorganize`                                                            | `pytest-repeat` 0.9.4: `--count=N`, `--repeat-scope={function,class,module,session}` |
| Vitest 5.0.0                         | `--sequence.shuffle`, `--sequence.shuffle.files`, `--sequence.shuffle.tests`, `--sequence.seed=1000`                                                                   | `--repeats=N` (default 0)                                                            |
| Go (verified 1.24.7; 1.27.1 current) | `-shuffle=on` (clock seed) or `-shuffle=N` (fixed seed); `-shuffle=off` is the default                                                                                 | `-count=N` (note `-count=1` is also how you defeat the test cache)                   |
| JUnit Jupiter (JUnit 6.1.3)          | `junit.jupiter.testmethod.order.default=org.junit.jupiter.api.MethodOrderer$Random`; `junit.jupiter.testclass.order.default=org.junit.jupiter.api.ClassOrderer$Random` | `@RepeatedTest(n)`                                                                   |

**Run shuffled in CI, permanently.** Order dependence found on a Tuesday is cheap; found during an
incident it is not. Print the seed on every run so a failure is reproducible.

**Fix:** the dependent test is the broken one, not the test that happens to run before it. Find the
state it inherited (usually §1.3) and give it its own.

### 1.5 Real network and external services

Symptoms: fails when the VPN drops, when a third party rate-limits, at 03:00 during their deploy.

**Ban it (T9).** A unit or integration test must not reach a host you do not control. Enforce
mechanically: `pytest-socket`'s `--disable-socket`, a `vi.mock` of the HTTP client at the boundary,
a `Transport` that throws, or a network policy on the CI container.

What to use instead, in order: **a fake implementation of your own port** (best — a real object,
fast, no protocol surface); **a local stub server** (`msw`, WireMock, `httptest.NewServer`) when the
HTTP layer itself is under test; **a contract test** for the compatibility question the fake cannot
answer (`references/scope-strategy.md` §6); **a recorded cassette** (VCR-style) only with an expiry
and a scheduled re-record, because a stale cassette is a lie that passes. Mocking policy in general:
`references/doubles.md`.

### 1.6 Filesystem and temp-dir collisions

Symptoms: fails under parallelism, fails on the second run, fails on Windows/macOS only, leaves
files behind.

**Fix:** every test gets its own temp directory from the framework (`tmp_path`, `t.TempDir()`,
`fs.mkdtemp`) and cleans it up. Never a fixed path (`/tmp/test-invoice.pdf`), never the repo working
directory, never `~`. Do not depend on directory listing order — sort. Do not depend on file mtime
resolution. Normalise path separators in assertions.

### 1.7 Async and timing

Symptoms: fails on a loaded CI runner; passes when you add 100 ms; "works locally".

**`sleep` is never the fix.** A sleep is a bet that the machine is fast enough, and CI is slower than
your laptop under load. It also makes the suite slow in the common case to survive the rare one.

**Wait for a condition, with a deadline:**

```ts
async function eventually<T>(
  fn: () => T | Promise<T>,
  { timeout = 2000, interval = 10 } = {}
) {
  const deadline = Date.now() + timeout;
  let last: unknown;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      last = e;
    }
    if (Date.now() > deadline) throw last; // rethrow the real assertion error
    await new Promise((r) => setTimeout(r, interval));
  }
}
await eventually(() => expect(ledger.balanceOf('cus_1')).toBe(0));
```

Better still: **remove the wait**. Await the promise the code already returns; subscribe to the
completion event; inject a synchronous or manually-advanced scheduler; use fake timers
(`vi.useFakeTimers()` + `await vi.advanceTimersByTimeAsync(n)`) so the clock moves deterministically.

Event-loop traps worth knowing: an unawaited promise makes the assertion run before the effect;
`vi.useFakeTimers()` without advancing them hangs a test that awaits a timer; a `setTimeout` inside
the SUT keeps the process alive after the test; and in Go, `t.Parallel()` inside a subtest defers the
body until the parent returns, so a loop variable captured before Go 1.22 semantics — or any shared
variable now — is a race.

### 1.8 Resource leakage between tests

Symptoms: the suite degrades as it runs; failures start after test ~400; "too many open files";
the CI job hangs at 100%.

Leaked DB connections, unclosed HTTP servers, undisposed containers, un-cancelled goroutines and
unremoved listeners all accumulate. **Fix:** close in a finaliser that runs on failure; assert the
pool is drained in a session-level teardown; run with `-race` (Go) and with open-handle detection
(`vitest --reporter=hanging-process`, Jest's `--detectOpenHandles`) when the symptom appears; give
every test a timeout so a hang fails fast rather than wedging the job (`go test -timeout` defaults to
10m, _verified September 2026_ — lower it).

## 2. T10 in practice — the policy

**A red test is fixed, never disabled, retried or relaxed.** Flakes are the hard case, so the policy
is explicit:

| Time                                | Action                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Within 1 business day               | The flake is **quarantined** and a ticket exists with a named owner. Not "someone will look" — a name. |
| Within the sprint                   | Fixed and returned to the main suite, **or deleted**.                                                  |
| Quarantine expiry (default 14 days) | The quarantine job fails the build, or the test is deleted automatically.                              |

**Deleting a flaky test is a legitimate outcome.** A test that has never once caught a real
regression and fails 3% of the time has negative value. Deleting it is a decision with a reason
recorded in the ticket — not a `skip` added silently at 18:00.

**Retries are banned in CI by default.** No `--reruns`, no `retry: 2`, no `@flaky`, no
`pytest-rerunfailures` in the default configuration. A retry converts a defect into a statistic
nobody reads. The narrow exception: the outermost end-to-end job against a genuinely unreliable third
party, where a retry is permitted **only if** it is logged, counted, and the retry rate is on a
dashboard with an alert threshold. A retry you cannot count is a retry you should not have.

**Quarantine mechanics:**

- A separate CI job (pytest marker `@pytest.mark.quarantine` + `-m quarantine`; Vitest project or
  tag; Go build tag), **non-blocking** for merges.
- **Visible**: its results are reported, not hidden. A quarantine nobody looks at is a graveyard.
- **Expiring**: the marker carries a date; a check fails the build when a quarantine is past its
  expiry. This is the rule that stops quarantine becoming `skip` with extra syntax.
- **Counted**: the number of quarantined tests is a tracked metric. Growth is a signal about the
  system, not about the tests.

## 3. Detection tooling

1. **Rerun-until-failure**, locally, on the suspect:
   `pytest tests/test_ledger.py --count=200 -x -p no:randomly` (isolate the test),
   then `--count=200 -x` (with shuffling on) to see whether order matters.
   `go test -run TestSettle -count=200 -race ./...` ·
   `vitest run --repeats=200 path/to/file.test.ts`. _(flags verified September 2026)_
2. **Shuffled full runs in CI**, seed printed, on every build (§1.4).
3. **Parallel runs** (`-n auto`, Vitest's default file parallelism, `go test -parallel`) — parallelism
   is the cheapest detector of §1.3.
4. **A flake dashboard**: record every test result with its run id, and compute per-test failure rate
   over the last N runs. A test that has both passed and failed on the _same commit_ is flaky by
   definition — that is the query. Most CI providers have this built in; if not, it is an hour of SQL
   over the JUnit XML your runner already emits.
5. **A flake-rate target.** Publish one. A defensible starting point: **< 0.1% of test executions**
   and **< 1% of pipeline runs affected**. If a whole pipeline fails spuriously more than once a week,
   engineers will start ignoring red, and nothing else in this file will help.

## 4. Writing tests that cannot flake — the checklist

1. No wall-clock reads. Time is injected and frozen (§1.1).
2. No unseeded randomness. Generators are injected or seeded locally (§1.2).
3. No real network. Ever, below the e2e level (§1.5).
4. No `sleep`. Wait for a condition with a deadline, or remove the wait (§1.7).
5. No shared mutable state across tests — no module-level caches, registries or fixture objects (§1.3).
6. No fixed paths, ports, table names, topics or tenant ids. Derive them per test (§1.3, §1.6).
7. No dependence on iteration or listing order. Sort, or assert set equality.
8. No dependence on another test having run. Each test arranges everything it needs.
9. Every resource is closed in a finaliser that runs on failure (§1.8).
10. Every test has a timeout; the suite has a timeout.
11. Assertions are on values you control, not on ids, timestamps or durations the system generated.
12. The test passes when run alone, in a shuffled suite, under `-n auto`, 200 times in a row.

Rule 12 is the acceptance criterion for the other eleven.

## 5. Debugging a flake you cannot reproduce

1. **Capture the seed and the order.** The runner prints both when configured to (§1.4). Without
   them you are guessing. Make the CI job print the seed unconditionally, today.
2. **Log the clock.** Print the test's view of "now" at start and end. A large fraction of unreproducible
   flakes are §1.1, and the timestamp names the cause immediately (midnight, month end, DST).
3. **Bisect by isolation.** Run the failing test alone — if it passes, the cause is external (order or
   shared state). Then bisect the file set: run the suspect with the first half of the suite before
   it, then the second half. Two or three iterations name the polluting test.
4. **Run under load.** Reproduce CI's contention: `-n auto` plus a CPU burner, or a container with a
   CPU quota. Timing flakes (§1.7) surface immediately.
5. **Look for the shared resource.** If isolation fixes it and order does not explain it, something is
   shared — a table, a port, a temp file, a cache, an env var, a singleton. Grep for module-level
   state in the involved files.
6. **Add observability, not a retry.** Dump the relevant state on failure (`--tb=long`, container
   logs, the DB row). Then let it fail again in CI with enough information to close it.
7. **Only then quarantine** — with the ticket, the owner and the expiry (§2).

## 6. Flakiness and agents

An agent asked to make a red test green will reach for the fastest available lever. Three of the
cheats in `references/agent-loop.md` §4 are flakiness cheats:

- **Adding a `sleep`** to make an async test pass — it did not fix the race, it widened the window.
- **Adding a retry decorator or `--reruns`** (cheat #13) — it converted a defect into a statistic.
- **Widening a tolerance or a timeout** (cheat #9) — it moved the goalposts.

All three make a red test green without making the code right, which is the definition of cheating
under T4 and T10. Defend mechanically, not by instruction: ban retry configuration and `sleep` in
test files with a lint rule, put both patterns in the CI diff check on `tests/**`, and state the rule
in `CLAUDE.md` as well — but remember that hooks are deterministic and prompt rules are suggestions.

Conversely, agents are genuinely good at the _fixing_ end of this file: given a flaky test and this
checklist, "identify which of the eight root causes applies and produce the deterministic fix" is a
well-specified task with a verifiable outcome (rule 12 of §4). Use them there.

Related: `references/doubles.md` §9 (time, randomness and identity as collaborators),
`references/scope-strategy.md` §5 and §8 (real dependencies, parallelism and the runtime budget),
`references/agent-loop.md` §4 (the cheating catalogue).
