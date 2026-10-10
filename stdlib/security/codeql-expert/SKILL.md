---
name: codeql-expert
version: 2.0.0
description: >-
  Author, run and operationalise CodeQL: build databases (including build-mode none),
  write path queries with the modern data-flow API, package queries as packs, wire up
  code scanning in Actions, triage SARIF alerts and run variant analysis. Use when the user
  mentions CodeQL, QL, code scanning, SAST, taint tracking, data flow, a .ql or .qll or
  qlpack.yml file, codeql-action, query suites, models-as-data, MRVA, SARIF, Copilot Autofix,
  or when the task involves finding injection, SSRF or hardcoded-credential flows in source.
category: security
license: Apache-2.0
tags:
  [
    codeql,
    sast,
    static-analysis,
    code-scanning,
    taint-tracking,
    data-flow,
    ql,
    variant-analysis,
    sarif,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(codeql:*, gh:*, git:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# CodeQL Expert

CodeQL treats code as a relational database and a query as a security hypothesis you
can prove across the whole codebase at once. The mistake that wastes the most time is
writing clever queries while running the deprecated `TaintTracking::Configuration`
class API — removed through 2026 — instead of the module-based `ConfigSig` API. Get the
database build mode and the data-flow API right first; everything else is tuning.

## Standards baseline (2026-10)

| Component           | Version aligned to                                                         |
| ------------------- | -------------------------------------------------------------------------- |
| CodeQL Action       | `github/codeql-action@v4` (Node 24); v3 deprecated Dec 2026                |
| Data-flow API       | Module API (`DataFlow::ConfigSig`, `TaintTracking::Global`), CodeQL ≥ 2.13 |
| CodeQL CLI / bundle | 2.27.x (bundle v2.27.2 era); track the stable channel                      |
| Languages (GA)      | C/C++, C#, Go, Java/Kotlin, JS/TS, Python, Ruby, Rust, Swift, Actions      |
| `build-mode: none`  | C/C++, C#, Java, Rust                                                      |
| Deprecated APIs     | `DataFlow::Configuration`, `TaintTracking::Configuration`, `isSanitizer`   |

## Core Concepts

### Code as data

Extraction turns a codebase into a database of relations — AST nodes, the control-flow
graph, the data-flow graph, type information. A query is logic over those relations. You
are not pattern-matching text; you are asking whether a value from a source can reach a
sink along a feasible path.

### Build modes decide everything about setup

| Mode        | What it does                                      | When                                                                                   |
| ----------- | ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `none`      | Extracts without building (C/C++, C#, Java, Rust) | Fastest; default-setup default where supported                                         |
| `autobuild` | CodeQL guesses the build                          | Compiled languages where `none` is unsupported (e.g. Go, Swift, Kotlin alongside Java) |
| `manual`    | You provide exact build commands (advanced setup) | Non-standard builds, monorepos, custom toolchains                                      |

Interpreted languages (JS/TS, Python, Ruby) never need a build. `build-mode: none` for
Java skips any Kotlin and warns; a repo mixing Java + Kotlin under default setup falls back
to `autobuild` because Kotlin requires a real build.

### Default vs advanced setup

**Default setup** is the correct starting point: GitHub picks languages, queries and build
mode, and keeps the Action updated. Choose **advanced setup** only when you need custom
query packs, a manual build, matrix tuning, non-default query suites, or to analyse a
language default setup does not enable. Advanced setup is a workflow file you own and must
maintain — including pinning.

## Installing the CLI

Two supported paths. The `gh` extension is simplest for local work; the bundle is what CI
and reproducible environments pin.

```bash
# Option A: gh CLI extension (manages the CLI + a matched query pack cache)
gh extensions install github/gh-codeql
gh codeql set-version latest
gh codeql version

# Option B: the bundle (CLI + compiled standard libraries + precompiled queries)
#   Pin a release; do not fetch "latest" in CI.
VER=v2.27.2
curl -sSLO "https://github.com/github/codeql-action/releases/download/codeql-bundle-${VER}/codeql-bundle-linux64.tar.gz"
tar -xzf codeql-bundle-linux64.tar.gz           # extracts ./codeql
export PATH="$PWD/codeql:$PATH"
codeql version --format=json
```

Prefer the **bundle** over the standalone `codeql-cli-binaries` download: it ships the
query packs at matching versions, so query compilation is reproducible.

## Building a database

```bash
# Interpreted — no build
codeql database create db-js --language=javascript-typescript --source-root=.
codeql database create db-py --language=python --source-root=.

# Compiled with build-mode none (no toolchain needed) — Java, C#, C/C++, Rust
codeql database create db-java --language=java --build-mode=none --source-root=.
codeql database create db-cs   --language=csharp --build-mode=none --source-root=.

# Compiled with a real build when you need full fidelity (e.g. generated code)
codeql database create db-java --language=java --build-mode=manual \
  --command="mvn -B clean package -DskipTests" --source-root=.

# Go / Swift use autobuild under the hood
codeql database create db-go --language=go --source-root=.

# Multiple languages into one cluster
codeql database create db --db-cluster --language=javascript-typescript,python --source-root=.
```

`build-mode=none` trades a little recall (it cannot see code only produced by the build)
for enormous convenience and is the right default for Java/C# scanning unless you have a
specific gap. Note the language id is `javascript-typescript` (the old `javascript` alias
still resolves but the pair id is canonical).

## The data-flow API (module-based — the only current form)

The legacy class-based `TaintTracking::Configuration` / `DataFlow::Configuration` pattern
and the `isSanitizer` override are deprecated and being removed in 2026. Use a module that
implements `DataFlow::ConfigSig`, instantiate `TaintTracking::Global<_>` (taint) or
`DataFlow::Global<_>` (value flow), import `Flow::PathGraph`, and select over `Flow::flowPath`.

```ql
/**
 * @name Command injection from user input
 * @description User-controlled data reaches a shell execution sink.
 * @kind path-problem
 * @problem.severity error
 * @security-severity 9.8
 * @precision high
 * @id js/command-injection-example
 * @tags security external/cwe/cwe-078
 */

import javascript
import semmle.javascript.security.dataflow.CommandInjectionCustomizations
import semmle.javascript.dataflow.DataFlow

module CmdInjConfig implements DataFlow::ConfigSig {
  predicate isSource(DataFlow::Node source) { source instanceof RemoteFlowSource }

  predicate isSink(DataFlow::Node sink) {
    exists(SystemCommandExecution exec | sink = exec.getACommandArgument())
  }

  // isBarrier replaces the old isSanitizer: nodes that stop taint (validated/escaped).
  predicate isBarrier(DataFlow::Node node) {
    node instanceof TaintTracking::SanitizerGuardNode
  }
}

module CmdFlow = TaintTracking::Global<CmdInjConfig>;
import CmdFlow::PathGraph

from CmdFlow::PathNode source, CmdFlow::PathNode sink
where CmdFlow::flowPath(source, sink)
select sink.getNode(), source, sink,
  "Command argument depends on a $@.", source.getNode(), "user-provided value"
```

The pieces, and why each matters:

- `ConfigSig` is a **signature module**: you implement `isSource`/`isSink`, optionally
  `isBarrier` and `isAdditionalFlowStep`. No `this = "..."` string identity, no inheritance.
- `TaintTracking::Global<Config>` adds the standard taint steps (string concat, formatting);
  `DataFlow::Global<Config>` tracks exact value flow only. Choose taint for injection-style
  questions, value flow when you need the literal value preserved.
- `import Flow::PathGraph` is required for `@kind path-problem` to render the path.
- `isBarrier` is the sanitizer: a node where tainted data is validated or encoded and should
  no longer be considered tainted. Barrier guards use `BarrierGuard` modules per language.

For a non-path alert, use `@kind problem` and a plain `select` (see the cookbook for a
hardcoded-credentials example that uses library predicates rather than name heuristics).

## Query packs

A pack is the unit of distribution and versioning. `qlpack.yml` declares identity and
dependencies; `codeql pack install` resolves them from the registry.

```yaml
# qlpack.yml  — a query pack
name: acme/security-queries
version: 1.0.0
dependencies:
  codeql/javascript-all: '*'
# default suite run by `codeql database analyze acme/security-queries`
defaultSuiteFile: suites/acme-security.qls
```

```bash
codeql pack install                       # resolve dependencies into the pack
codeql pack create                         # compile + bundle
codeql pack publish                        # push to the Container registry (GHCR)
# consume a published pack during analysis
codeql database analyze db-js --download \
  --format=sarif-latest --output=results.sarif \
  acme/security-queries@1.0.0
```

A **model pack** (models-as-data) carries only `.yml` extension rows — no `.ql` files — and
teaches the standard queries about your framework's sources, sinks and flow steps. It is the
highest-leverage customisation: one YAML row makes every injection query aware of a custom
sink. See the cookbook for a working extension.

## Query suites

Suites select which queries run. Prefer the maintained suites over hand-listing queries.

```yaml
# suites/acme-security.qls
- description: ACME security analysis
- import: codeql-suites/javascript-security-extended.qls
  from: codeql/javascript-queries
- queries: . # also run this pack's own queries
```

| Suite                  | Scope                                               |
| ---------------------- | --------------------------------------------------- |
| `code-scanning`        | Default: high precision, low noise                  |
| `security-extended`    | Adds lower-precision/higher-recall security queries |
| `security-and-quality` | Security + maintainability (noisiest)               |

## Code scanning in Actions (advanced setup, SHA-pinned)

```yaml
name: CodeQL
on:
  push: { branches: [main] }
  pull_request: { branches: [main] }
  schedule: [{ cron: '0 3 * * 1' }] # weekly: new queries find old code

permissions: {} # deny by default; grant per job

jobs:
  analyze:
    runs-on: ubuntu-latest
    permissions:
      security-events: write # upload SARIF to the Security tab
      contents: read # checkout
      packages: read # pull private query/model packs
    strategy:
      fail-fast: false
      matrix:
        include:
          - { language: javascript-typescript, build-mode: none }
          - { language: java-kotlin, build-mode: none }
          - { language: python, build-mode: none }
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
      - uses: github/codeql-action/init@cee97f86b972a3ded3c58d04148362b193ddc518 # v4.38.3
        with:
          languages: ${{ matrix.language }}
          build-mode: ${{ matrix.build-mode }}
          queries: security-extended
          packs: acme/security-queries@1.0.0
      - uses: github/codeql-action/analyze@cee97f86b972a3ded3c58d04148362b193ddc518 # v4.38.3
        with:
          category: '/language:${{ matrix.language }}'
```

Pin every action to a **full commit SHA** with the version in a trailing comment: a tag is
mutable and has been abused in real supply-chain attacks. Re-pin with a tool such as
`pinact` or StepSecurity when you bump. `permissions: {}` at the top denies all scopes;
grant the minimum per job. The `category` keeps each matrix leg's results distinct so one
language's alerts never overwrite another's.

## Variant analysis (MRVA)

Multi-Repository Variant Analysis runs one query across up to a thousand repositories from
VS Code (the CodeQL extension). It is the tool for "we just found a bug here — where else
does this pattern exist?" across an org or a curated list, without cloning anything. Results
come back as per-repo alerts you can triage centrally. Keep the query fast and high-precision;
MRVA amplifies both signal and cost.

## SARIF, triage and dismissal

`codeql database analyze ... --format=sarif-latest` emits SARIF 2.1.0. The Action uploads it;
locally you can inspect or upload it yourself.

```bash
codeql database analyze db-js --format=sarif-latest --output=results.sarif \
  codeql/javascript-queries
# count results by rule id
jq -r '.runs[].results[].ruleId' results.sarif | sort | uniq -c | sort -rn
# upload SARIF produced outside the Action
gh codeql github upload-results --sarif=results.sarif \
  --repo=acme/app --ref=refs/heads/main --commit="$(git rev-parse HEAD)"
```

Triage, in order of leverage:

1. **Reachability is already proven** for path-problem alerts — the flow is the evidence.
   Spend review time confirming the source is genuinely attacker-controlled and the barrier
   is genuinely absent, not re-deriving the path.
2. **Dismiss with a reason, never silently.** The three allowed reasons are _false positive_,
   _used in tests_, and _won't fix (risk accepted)_. A dismissal reason is an audit record.
3. **Fix the query, not just the alert, for systematic false positives** — add a barrier or a
   MaD sanitizer row so the pattern is suppressed everywhere, once.
4. **Fail the PR check on new alerts**, not on the backlog, so scanning gates regressions
   without blocking on historical debt.

## Copilot Autofix

For code-scanning alerts (CodeQL and third-party SARIF), **Copilot Autofix** proposes a diff
in the PR. Treat it as a reviewed suggestion: it is generated, so read the fix, confirm it
removes the flow rather than moving it, and keep the human approval gate. It shortens
remediation time; it does not replace verification.

## Performance

- **Narrow the source set** before the sink set — sources are usually fewer and cheaper.
- **Prefer library sink/source classes** over bespoke `exists(...)` blocks; they are indexed.
- **Avoid `+`/`*` transitive closures** over large relations without a bound.
- `codeql database analyze --threads=0 --ram=<MB>` uses all cores and a RAM cap.
- Profile with `codeql query run --evaluator-log=log.jsonl` and inspect predicate tuple counts.

## Best Practices

- **Start from default setup**; move to advanced only for a concrete need you can name.
- **Use the module data-flow API exclusively.** New queries must not reference the
  `Configuration` classes or `isSanitizer`.
- **Model your framework with MaD** before writing custom queries — it fixes recall for the
  standard suite across every query at once.
- **Test every query** with `codeql test run` and committed `.expected` files, so a library
  upgrade that changes results is caught (see cookbook / CI reference).
- **Pin the CLI/bundle and all actions** to exact versions/SHAs.
- **Gate on new alerts**, dismiss with recorded reasons, retain SARIF per commit.

## Anti-Patterns

- **The deprecated class API** (`extends TaintTracking::Configuration`, `isSanitizer`) in new
  queries — removed in 2026; it will stop compiling.
- **Name-heuristic "hardcoded credential" queries** (`matches("%password%")`) with no library
  predicate — high noise, misses real flows. Use `SensitiveDataSource`/credential concepts.
- **`queries: +security-and-quality` on a large repo** as a first run — drowns the team.
- **Tag-pinned actions** (`@v4`) in the scanning workflow — mutable reference.
- **Dismissing alerts without a reason**, losing the audit trail.
- **Fetching the bundle as `latest` in CI** — non-reproducible query results.

## Reference Documentation

- [Query Cookbook](references/QUERY_COOKBOOK.md) — correct, current queries: JS/Python/Java
  taint path queries, a library-predicate hardcoded-credentials query, a custom sanitizer via
  barrier guard, and a models-as-data extension.
- [CI Integration](references/CI_INTEGRATION.md) — default vs advanced setup decision, matrix
  workflows, query-pack publishing, `codeql test run` with `.qlref`/`.expected`, SARIF upload,
  and gating policy.

## Resources

- [CodeQL documentation](https://codeql.github.com/docs/)
- [CodeQL query help & standard library](https://codeql.github.com/codeql-standard-libraries/)
- [codeql-action](https://github.com/github/codeql-action)
- [Code scanning docs](https://docs.github.com/en/code-security/code-scanning)
- [CodeQL packs & models-as-data](https://docs.github.com/en/code-security/codeql-cli/using-the-advanced-functionality-of-the-codeql-cli)
