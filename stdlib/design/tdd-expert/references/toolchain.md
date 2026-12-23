# Toolchain

_Read when choosing a test runner, wiring coverage or mutation testing into CI, or making
`scripts/audit_tests.py`'s `config` group go quiet._

**A version named anywhere in this skill is a starting point to confirm, never a fact to quote** —
and this file is where the confirming happens: §9 records what was checked, how, and when. Sibling
references name a version only where a flag's behaviour depends on it; the repository's own lockfile
outranks every number in all of them.

## 1. Choosing a runner

Rule 0 from `SKILL.md` governs first: **the suite that exists is the convention.** A runner stops
being a technical decision once a thousand tests are written in it.

| Ecosystem    | New project                          | What already exists                                 |
| ------------ | ------------------------------------ | --------------------------------------------------- |
| **TS/JS**    | **Vitest** 5.0.0                     | Jest (30.5.1) stays; so does `node:test`            |
| **Python**   | **pytest** 9.1.1                     | `unittest` → run it _under_ pytest, keep the idioms |
| **Java/JVM** | **JUnit 6.1.3** + **AssertJ 3.27.7** | JUnit 4 → vintage engine, migrate per file          |
| **Go**       | `testing` + table-driven subtests    | leave `testify` alone if it is everywhere           |

**TS/JS.** Vitest wins on ESM/TypeScript with no transform config, on watch latency and on Vite
reuse, and its Jest-shaped API ports test code nearly unchanged. **What settles it is everything
around the tests** — `jest.mock` semantics, transformers, serialisers, CI-parsed reporters — so
migrate while already changing the build.

**Python.** **Give a `unittest` codebase pytest as a runner before pytest idioms:** `pytest tests/`
collects `TestCase` classes unchanged, buying markers, `--durations`, xdist and §2's config surface
for a zero-line diff. Rewriting `setUp` into fixtures earns nothing on its own.

**Java/JVM.** The pairing is not arbitrary: JUnit says "expected: <4207> but was: <4200>"; AssertJ
names the field and the object — failing versus failing _usefully_. The `junit-bom` keeps API, engine
and launcher versions together.

**Go.** `t.Run` names written as sentences are already behaviour names (T6). `testify`'s assertions
remove boilerplate; its `suite` reintroduces shared setup and order dependence — take the first, not
the second.

## 2. Per-ecosystem setup

Each block is paste-ready and the lines that matter carry the comment: split (T14, `CF005`), shuffle
(T9), threshold (T11, `CF001`/`CF002`), no masking (T10, `CF004`).

### TypeScript — `vitest.config.ts` (_run against Vitest 5.0.0_)

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      // CF005 — split; select with `--project unit`
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 30_000,
        },
      },
    ],
    passWithNoTests: false, // CF004 — a suite collecting nothing must not go green
    retry: 0, // T10 — never non-zero in a committed config
    restoreMocks: true, // also clearMocks / mockReset / unstubEnvs if you use them
    sequence: { shuffle: { files: true, tests: true }, seed: 1000 }, // T9; seed is echoed
    coverage: {
      // root-only: NOT settable per project
      provider: 'v8',
      reporter: ['text-summary', 'lcov'], // lcov.info is what diff-cover reads (§4)
      include: ['src/**/*.ts'],
      thresholds: { lines: 80, branches: 75, functions: 80, statements: 80 },
    },
  },
});
```

### Python — `pyproject.toml` (_run against pytest 9.1.1 / coverage 7.16.0_)

```toml
[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-ra --strict-markers --strict-config --durations=15 --durations-min=0.25"
markers = [                  # CF005 — split; select with `-m "not integration and not e2e"`
  "integration: needs a real out-of-process dependency",
  "e2e: runs against a deployed system",
  "quarantine: known-flaky, non-blocking, carries an expiry date",
]
xfail_strict = true          # T10 — an xfail that passes is a finding, not a pass
filterwarnings = ["error"]

[tool.coverage.run]
branch = true                # T11 — line coverage counts a one-line `if` as covered
source = ["billing"]

[tool.coverage.report]
fail_under = 80              # CF002 — a ratchet, never lowered (§4)
exclude_also = ["if TYPE_CHECKING:", "raise NotImplementedError", "@overload"]
```

`--strict-markers` turns a typo'd `@pytest.mark.integraton` into an error rather than a test that
silently joins the fast suite. `pytest-randomly` 5.0.0 supplies the shuffle — disable it per run with
`-p no:randomly`, never in `addopts`.

### Java — `build.gradle.kts` (_configured under Gradle 8.14.3_)

```kotlin
plugins { `java-library`; jacoco }

testing {
  suites {
    val test by getting(JvmTestSuite::class) {
      useJUnitJupiter("6.1.3")
      targets.all { testTask.configure {
        useJUnitPlatform { excludeTags("integration", "e2e") }   // CF005 — the fast suite
        systemProperty("junit.jupiter.testmethod.order.default",  // T9
          "org.junit.jupiter.api.MethodOrderer\$Random")
      } }
    }
    register<JvmTestSuite>("integrationTest") {                  // src/integrationTest/java
      useJUnitJupiter("6.1.3")
      targets.all { testTask.configure { shouldRunAfter(test) } }
    }
  }
}
tasks.check { dependsOn(testing.suites.named("integrationTest")) }
tasks.test { finalizedBy(tasks.jacocoTestReport) }
tasks.jacocoTestReport { reports { xml.required = true } }   // XML feeds diff-cover (§4)
tasks.jacocoTestCoverageVerification {
  violationRules { rule { limit { counter = "BRANCH"; minimum = "0.80".toBigDecimal() } } }
}
```

Maven: Surefire 3.6.0 on `*Test.java` with `<excludedGroups>integration</excludedGroups>`; Failsafe
3.6.0 on `*IT.java`; JaCoCo 0.8.15 `check`.

### Go — invocation plus `Makefile`

```make
UNIT = go test ./... -shuffle=on -race -count=1 -timeout=90s
SLOW = go test ./... -tags=integration -shuffle=on -race -count=1 -timeout=10m

test:                       ## inner loop and the fast half of pre-merge
	$(UNIT)
test-integration:
	$(SLOW)
cover:
	$(UNIT) -covermode=atomic -coverprofile=coverage.out
	go tool cover -func=coverage.out | tail -1
```

`-count=1` defeats the test cache, which otherwise reports a stale pass; `-covermode=atomic` is
required under `-race`; the split is `//go:build integration` on line one, which hides a file from
`go test ./...`. _(Executed on Go 1.24.7; 1.27.1 is current.)_

## 3. The three commands every project needs

| Loop          | Budget (T14)               | TS                          | Python                              | Java                       | Go                              |
| ------------- | -------------------------- | --------------------------- | ----------------------------------- | -------------------------- | ------------------------------- |
| **Inner**     | **< 2 s** to first failure | `vitest --project unit`     | `pytest -m "not integration" -x -q` | `gradle test --continuous` | `go test ./... -short -count=1` |
| **Pre-merge** | **< 10 min**, no e2e       | `vitest run --coverage`     | `pytest --cov`                      | `gradle check`             | `make test test-integration`    |
| **Full**      | **< 30 min**, with e2e     | `vitest run && stryker run` | `pytest && mutmut run`              | `gradle check pitest`      | `make cover` + fuzz             |

1. **The inner-loop command is the only one a hook may run automatically** — a `PostToolUse` hook on
   the pre-merge command turns every edit into a coffee break and the agent routes around it (§8).
2. **All three are named in the repo**, and **the inner loop never includes coverage**: 20–40%
   instrumentation cost for nothing you learn inside one cycle.

## 4. Coverage

Measure branch coverage, gate on **changed lines**, treat the number as a floor detector and never a
target (T11, argued in `references/scope-strategy.md` §9).

| Ecosystem | Tool                                   | Threshold key                            | Report that gates the diff  |
| --------- | -------------------------------------- | ---------------------------------------- | --------------------------- |
| TS/JS     | `@vitest/coverage-v8` 5.0.0            | `coverage.thresholds.{lines,branches,…}` | `reporter: ["lcov"]`        |
| Python    | `coverage` 7.16.0 + `pytest-cov` 7.1.0 | `fail_under` / `--cov-fail-under`        | `--cov-report=xml`          |
| Java      | JaCoCo 0.8.15                          | `violationRules { … minimum }`           | `xml.required = true`       |
| Go        | built in                               | none — enforce in the Makefile           | `-coverprofile` → Cobertura |

**Changed-lines coverage.** `diff-cover` 10.5.1 reads **Cobertura, Clover _and_ JaCoCo XML, plus
LCOV** (_verified against the installed package_) — one tool for Python, Java and Vitest. It needs a
git repo and `--compare-branch` (default `origin/main`):

```bash
diff-cover coverage.xml --compare-branch=origin/main --fail-under=85 --show-uncovered
diff-cover coverage/lcov.info --compare-branch=origin/main --fail-under=85   # Vitest
```

Go is the honest gap: convert `coverage.out` to Cobertura (check that module's repo first), or hold a
total floor in the Makefile. Vitest self-scopes with `--changed [ref]`.

**The ratchet rule: a threshold only ever goes up.** Lowering it to pass a build is deleting an
assertion (T10); coming down needs a named owner and a line in `TEST-STRATEGY.md`. **Exclusions:**
generated code, migrations, DTOs and vendored code are legitimate — left in, they make the number
describe your code generator. Excluding a module for being _hard to test_ is a confession that turns
a design finding invisible.

## 5. Mutation testing in CI

Operators and thresholds are `references/beyond-examples.md` §2; this is the wiring for `CF003`.

| Ecosystem | Tool                                                       | Changed-files invocation                                       |
| --------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| TS/JS     | Stryker 10.0.0 (`core` + `vitest-runner`)                  | `stryker run --incremental --allowEmpty --mutate "<git,list>"` |
| Python    | mutmut 3.7.0                                               | `mutmut run 'billing.fees.*'` — **mutant names, not paths**    |
| Java      | PIT 1.25.7 (`pitest-maven` + `pitest-junit5-plugin` 1.2.3) | SCM goal, or `withHistory`                                     |
| Go        | `gremlins`, `go-mutesting` forks                           | check repo activity first                                      |

**Stryker 10 has no `--since` flag** (_verified against `stryker run --help`_): build the list with
`git diff --name-only`, pass it to `--mutate`, add `--allowEmpty` so a docs-only PR still passes, and
cache `--incrementalFile` (default `reports/stryker-incremental.json`). **mutmut 3 targets mutants,
not paths** — globs shaped `<package>.<module>.x_<function>__mutmut_<n>`. Its `[mutmut]` block takes
`source_paths` (`paths_to_mutate`, `tests_dir` deprecated), which must not be a directory named `src`
— mutmut raises _"Module name starts with `src.`, which is invalid"_. `mutmut export-cicd-stats`
writes `mutants/mutmut-cicd-stats.json` with `{killed, survived, …}`.

**The adoption ladder — do not skip a rung.** (1) **Nightly run on the domain core**, charted, gating
nothing; one week gives a baseline, usually a surprise. (2) **Changed-files run on PRs** as a comment,
still gating nothing. (3) **Gate on the diff**: break below 60%, warn below 75%. A repo-wide gate on
day one is gone in a month, and takes the tool with it.

## 6. CI wiring

```yaml
name: tests
on: [pull_request]
jobs:
  discipline: # cheap, runs first, fails fast
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7 # v7 verified September 2026
        with: { fetch-depth: 0 } # required: the checks below diff the base
      - uses: actions/setup-python@v7
        with: { python-version-file: .python-version }
      - name: No commit mixes tests and implementation (T5 — the tamper check)
        run: | # bash; run against a mixed and a split branch
          T='(^|/)(tests?|spec|__tests__)/|(_test|_spec|\.test|\.spec)\.[A-Za-z]+$|test_.*\.py$|_test\.go$|__snapshots__/|\.approved\.'
          rc=0
          for sha in $(git rev-list origin/${{ github.base_ref }}..HEAD); do
            f=$(git diff-tree --no-commit-id --name-only -r $sha)
            grep -Eq "$T" <<<"$f" && grep -Evq "$T|\.(md|ya?ml|toml|json|lock)$|^\.github/" <<<"$f" \
              && { echo "::error::$sha mixes tests and implementation (T5)"; rc=1; }
          done
          exit $rc
      - run: pip install -e ".[test]" mutmut && python scripts/audit_tests.py tests/ --fail-on error
      - name: Mutate changed modules only, then gate at 60% (CF003, §5)
        run: |
          m=$(git diff --name-only origin/${{ github.base_ref }}...HEAD -- 'billing/**/*.py' | sed 's#/#.#g; s#\.py$#.*#')
          [ -z "$m" ] && exit 0
          mutmut run $m && mutmut export-cicd-stats
          python -c "import json,sys;d=json.load(open('mutants/mutmut-cicd-stats.json'));k,s=d['killed'],d['survived'];sys.exit(100*k/(k+s)<60 if k+s else 0)"

  suite:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix: # CF005 — the split is the matrix axis
        include:
          - { level: unit, m: 'not integration and not e2e' }
          - { level: integration, m: 'integration' }
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 }
      - uses: actions/setup-python@v7
        with: { python-version-file: .python-version }
      - run: pip install -e ".[test]"
      - run: pytest -m "${{ matrix.m }}" --cov --cov-branch --cov-report=xml
      - name: Coverage on changed lines (T11)
        if: matrix.level == 'unit'
        run: diff-cover coverage.xml --compare-branch=origin/${{ github.base_ref }} --fail-under=85
      - uses: actions/upload-artifact@v7 # v7 verified September 2026
        if: always()
        with: { name: 'cov-${{ matrix.level }}', path: coverage.xml }
```

Swap in `setup-node@v7`, `setup-go@v6` or `setup-java@v5` (`distribution` mandatory) and §3's runner
row — majors verified September 2026; prefer `go-version-file: go.mod` and friends over literals.

**GitLab CI:**

```yaml
variables: { GIT_DEPTH: '0' } # GitLab clones shallow; the diff steps need a base to compare to
.tests: { image: python:3.13, before_script: ["pip install -e '.[test]'"] }
unit:
  {
    extends: .tests,
    script:
      [
        "pytest -m 'not integration' --cov --cov-branch --cov-report=xml",
        'diff-cover coverage.xml --compare-branch=origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME --fail-under=85',
      ],
  }
integration:
  {
    extends: .tests,
    script: ['pytest -m integration'],
    services: ['postgres:17'],
  }
audit:
  {
    extends: .tests,
    script: ['python scripts/audit_tests.py tests/ --fail-on error'],
  }
```

> **`continue-on-error: true` on a test step is the single most common way a suite stops gating.**
> The job goes green, the tests still run, and the failures are visible only to whoever expands the
> log — which, within a month, nobody does. `CF004` flags it alongside `|| true`, `--passWithNoTests`,
> `set +e` and a committed `-k`/`-run` filter: all of them leave a build that cannot go red (T10). A
> step that genuinely may fail is not a test step — give it its own non-blocking job.

## 7. Real dependencies in tests

_When_ to use one is `references/scope-strategy.md` §5; this is what to type.

| Ecosystem | Package                                       | Latest (_verified Sep 2026_) | Reuse              |
| --------- | --------------------------------------------- | ---------------------------- | ------------------ |
| Python    | `testcontainers` (PyPI)                       | 4.15.0                       | `.with_reuse()`    |
| TS/JS     | `testcontainers` (npm)                        | 12.1.0                       | `.withReuse()`     |
| Java      | `org.testcontainers:testcontainers`           | 2.0.5                        | `.withReuse(true)` |
| Go        | `github.com/testcontainers/testcontainers-go` | v0.44.0                      | `Reuse: true`      |

Reuse needs a machine-level opt-in too: `TESTCONTAINERS_REUSE_ENABLE=true`, or
`testcontainers.reuse.enable=true` in `~/.testcontainers.properties`. On locally, off in CI. **One
instance per suite, never per test** — a session-scoped fixture (`scope="session"`, `globalSetup`, a
`static` container, `TestMain`) — isolated by rollback or truncation. Pin image digests.

Lighter alternatives: **an embedded engine** (H2, SQLite, embedded Redis) only where the dependency
is incidental — where dialect, constraints or isolation semantics are part of the behaviour it is a
fake that lies; **a vendor emulator** (LocalStack, Azurite) where shipped, but not for IAM or quota
semantics; **a `docker-compose` service** where tests share a stack, not where each class needs its
own state.

## 8. Hooks and agent integration

The hooks themselves — matchers, exit codes, the phase marker, `TDD_GUARD_MODE` — are in
`assets/tdd-hooks.README.md` and `assets/tdd-hooks.settings.json`; this is the command inside:

| Ecosystem | `$TDD_TEST_CMD`                                                          |
| --------- | ------------------------------------------------------------------------ |
| Python    | `pytest -m "not integration" -x -q --tb=short 2>&1 \| tail -20`          |
| TS/JS     | `npx vitest run --project unit --bail 1 --reporter dot 2>&1 \| tail -20` |
| Java      | `gradle test --offline -q 2>&1 \| tail -30`                              |
| Go        | `go test ./... -short -count=1 -failfast 2>&1 \| tail -20`               |

Every piece earns its place: **fast suite only** (§2's split), **first failure stops it**, **terse
reporter**, **`2>&1`** because runners write failures to stderr, **`tail`** because an untruncated
log eats the agent's context.

**The failure mode to design against is a hook slower than the agent's patience.** A 40-second
command on every edit gets batched around, then argued with, then disabled — and a hook worked around
is worse than none, because you believed you had enforcement. Budget **under 10 seconds**, narrowing
to the touched area if the fast suite cannot.

## 9. Verify, don't remember

| Tool                                                                           | Stated here                                      | Verified (all September 2026)                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------- |
| Vitest + `@vitest/coverage-v8`                                                 | 5.0.0                                            | installed; §2 config run, thresholds seen to fail |
| Jest · `node:test`                                                             | 30.5.1 · `--test-coverage-lines`, `--test-shard` | npm registry · `node --help`                      |
| pytest · pytest-cov · coverage                                                 | 9.1.1 · 7.1.0 · 7.16.0                           | installed; §2 config run                          |
| pytest-randomly · pytest-xdist                                                 | 5.0.0 · 3.8.0                                    | PyPI JSON API                                     |
| diff-cover · mutmut · Stryker                                                  | 10.5.1 · 3.7.0 · 10.0.0                          | installed and run; `--help`                       |
| JUnit BOM · AssertJ · JaCoCo · Surefire · Failsafe                             | 6.1.3 · 3.27.7 · 0.8.15 · 3.6.0 · 3.6.0          | §2 build configured; mvnrepository                |
| PIT · `pitest-junit5-plugin`                                                   | 1.25.7 · 1.2.3                                   | mvnrepository                                     |
| Go                                                                             | flags run on 1.24.7; **1.27.1 current**          | `go help testflag`; go.dev                        |
| Testcontainers py·npm·Java·Go                                                  | 4.15.0 · 12.1.0 · 2.0.5 · v0.44.0                | PyPI, npm, mvnrepo, pkg.go.dev                    |
| checkout · setup-python · setup-node · upload-artifact · setup-go · setup-java | v7·v7·v7·v7·v6·v5                                | each action's Releases page                       |
| Gradle pitest plugin; Go→Cobertura converters                                  | **not verified**                                 | plugin portal / that repo                         |

**Before quoting any of these, re-check the release and prefer the repository's own lockfile.** A
version stated without checking is one the reader will paste: a wrong flag costs an hour, the honest
gap costs thirty seconds.

Related: `references/scope-strategy.md` §5/§8/§9, `references/beyond-examples.md` §2,
`references/flakiness.md` §1.4, `references/agent-loop.md` §5, `references/doubles.md` §8 (the Vitest
mock-reset options set in §2), `scripts/audit_tests.py --only config`.
