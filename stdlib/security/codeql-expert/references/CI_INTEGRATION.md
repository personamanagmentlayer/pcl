# CodeQL CI Integration

Reference material for the `codeql-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

- [Default vs advanced setup — decision](#default-vs-advanced-setup--decision)
- [Advanced setup: matrix workflow (SHA-pinned)](#advanced-setup-matrix-workflow-sha-pinned)
- [Publishing and consuming query packs](#publishing-and-consuming-query-packs)
- [Running analysis in CI without the Action](#running-analysis-in-ci-without-the-action)
- [Gating policy: fail on new alerts](#gating-policy-fail-on-new-alerts)
- [SARIF upload from any pipeline](#sarif-upload-from-any-pipeline)

## Default vs advanced setup — decision

| You need…                                               | Setup                         |
| ------------------------------------------------------- | ----------------------------- |
| Scanning on, maintained for you, sensible queries       | Default                       |
| Custom query packs or models-as-data in the run         | Advanced                      |
| A manual/non-standard build                             | Advanced                      |
| A language default setup does not enable                | Advanced                      |
| Per-language matrix tuning, custom categories/schedules | Advanced                      |
| Third-party SARIF uploaded alongside CodeQL             | Advanced (or separate upload) |

Default setup is a repository/org setting, not a file. Advanced setup is the workflow you
own — and must pin and maintain. Do not run both for the same language.

## Advanced setup: matrix workflow (SHA-pinned)

```yaml
name: CodeQL
on:
  push: { branches: [main] }
  pull_request: { branches: [main] }
  schedule: [{ cron: '0 3 * * 1' }]

permissions: {}

jobs:
  analyze:
    name: Analyze ${{ matrix.language }}
    runs-on: ${{ matrix.language == 'swift' && 'macos-latest' || 'ubuntu-latest' }}
    permissions:
      security-events: write
      contents: read
      packages: read
    strategy:
      fail-fast: false
      matrix:
        include:
          - { language: javascript-typescript, build-mode: none }
          - { language: python, build-mode: none }
          - { language: java-kotlin, build-mode: none }
          - { language: go, build-mode: autobuild }
          - { language: rust, build-mode: none }
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
      - uses: github/codeql-action/init@cee97f86b972a3ded3c58d04148362b193ddc518 # v4.38.3
        with:
          languages: ${{ matrix.language }}
          build-mode: ${{ matrix.build-mode }}
          queries: security-extended
          packs: ${{ matrix.language == 'java-kotlin' && 'acme/java-models@1.0.0' || '' }}
      # Only when build-mode is manual would you add your own build step here.
      - uses: github/codeql-action/analyze@cee97f86b972a3ded3c58d04148362b193ddc518 # v4.38.3
        with:
          category: '/language:${{ matrix.language }}'
```

Notes:

- Pin to a **full commit SHA**; the trailing `# vX.Y.Z` is for humans. Re-pin with `pinact`
  or StepSecurity on bumps. `@v4` as a bare tag is a mutable reference and is an
  anti-pattern in a security workflow.
- `permissions: {}` denies everything at the top; the job grants only `security-events:
write` (SARIF upload), `contents: read` (checkout) and `packages: read` (private packs).
- `category` must be distinct per matrix leg or results overwrite each other in the Security
  tab.
- Swift requires a macOS runner and autobuild; Rust and Java scan with `build-mode: none`.

## Publishing and consuming query packs

```bash
# In the pack directory (qlpack.yml present)
codeql pack install            # resolve dependencies
codeql pack create             # compile and bundle
codeql pack publish            # push to GHCR (needs a token with packages:write)

# Consume during a local analysis
codeql database analyze db-js --download \
  --format=sarif-latest --output=results.sarif \
  acme/security-queries@1.0.0

# In the Action: list under init `packs:` (shown above)
```

Version packs semantically. A query that becomes stricter (more results) is a minor/major
bump downstream consumers opt into, not a surprise on their next run.

## Running analysis in CI without the Action

For GitLab, Jenkins or any non-GitHub pipeline, use the CLI directly and upload SARIF to
whatever consumes it.

```bash
set -euo pipefail
VER=v2.27.2
curl -sSLO "https://github.com/github/codeql-action/releases/download/codeql-bundle-${VER}/codeql-bundle-linux64.tar.gz"
tar -xzf codeql-bundle-linux64.tar.gz
export PATH="$PWD/codeql:$PATH"

codeql database create db --language=javascript-typescript --source-root=. --overwrite
codeql database analyze db \
  --format=sarif-latest --output=results.sarif \
  --sarif-category=javascript \
  codeql/javascript-queries:codeql-suites/javascript-security-extended.qls

# Fail the job if any error-severity result is present
test "$(jq '[.runs[].results[] | select(.level=="error")] | length' results.sarif)" -eq 0
```

Pin the bundle version; never `latest`, or query results are not reproducible.

## Gating policy: fail on new alerts

Gate pull requests on _new_ alerts, not on the historical backlog, so scanning catches
regressions without blocking unrelated work:

- In code scanning, enable the **pull request check** and set the merge protection to fail on
  new alerts of the chosen severity.
- For CLI-only pipelines, diff this run's SARIF against a committed baseline and fail only on
  results absent from the baseline. Keep the baseline under review so it cannot silently grow.

```bash
# new-alerts gate: results present now but not in baseline.sarif
comm -13 \
  <(jq -r '.runs[].results[] | [.ruleId, (.locations[0].physicalLocation.artifactLocation.uri)] | @tsv' baseline.sarif | sort) \
  <(jq -r '.runs[].results[] | [.ruleId, (.locations[0].physicalLocation.artifactLocation.uri)] | @tsv' results.sarif | sort) \
  | tee new-alerts.tsv
test ! -s new-alerts.tsv
```

## SARIF upload from any pipeline

```bash
gh codeql github upload-results \
  --sarif=results.sarif \
  --repo=acme/app \
  --ref=refs/heads/main \
  --commit="$(git rev-parse HEAD)"
```

Requires a token with `security-events: write`. Uploaded third-party SARIF appears in the
same Security tab as CodeQL and is eligible for Copilot Autofix suggestions.
