# Build Pipeline and Branching

_Read when designing, hardening or auditing the CI pipeline and the branching model behind it._

The pipeline is the only legitimate path from a commit to a production artefact (L3). Everything
here makes that true in practice: fast enough that nobody goes round it, deterministic enough to be
attested (L4), gated in proportion to what the change can break (L2). Worked example: the billing
platform's **invoice service**, artefact `ghcr.io/acme/invoice-service`.

## 1. Trunk-based development is the default (L6)

**The single most predictive variable in a branching model is branch lifetime** — not the number of
branches, their names, or the merge strategy. Every hour a branch lives, trunk moves under it; merge
cost, conflict probability and the chance it was reviewed against a world that no longer exists all
grow together. A branch that lives a week is not a workflow, it is a deferred integration problem
with a ticket attached. So: branches lasting **hours to two days**, a trunk that is always
releasable, incomplete work hidden behind flags (`references/release-deploy.md` §5).

| Model              | Lifetime           | Integration pain                                | Justified when                                                                                        |
| ------------------ | ------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Trunk-based**    | Hours–2 days       | Continuous, tiny                                | Default, for anything deployed from a trunk you control                                               |
| **Release branch** | One support window | Cherry-pick tax, growing with the window        | You must patch versions you no longer ship from trunk (§1.1)                                          |
| **GitFlow**        | Weeks              | High; `develop` and `main` diverge structurally | Almost never for a service — it was built for parallel supported versions, and its author has said so |

**GitFlow on a continuously deployed service is the commonest self-inflicted delivery wound.** It
adds two long-lived branches and a merge-back ritual to solve a problem — parallel supported
versions — that a service deployed from trunk does not have.

### 1.1 When a release branch is genuinely justified

Three cases, only these: **shipped on-premise software** (customers run 4.2.x while trunk is on 4.5,
and 4.2 must stay patchable); **a regulated version under long-term support** (certified or
contractually frozen — the branch is the evidence boundary, `references/compliance.md`); and **a
coordinated multi-service release** with a rehearsed cutover date. The third is rare and usually
means the service boundaries are wrong.

Fix on trunk and cherry-pick _to_ the branch, never the reverse, or the fix dies with the branch.
Declare its end-of-life date up front (L16), run the same pipeline on it, and never merge it back —
that is a defect, not a step.

### 1.2 Migration path off long-lived branches

1. **Measure.** Chart open-branch age and PR size for two weeks. What convinces a team is its own
   p90, not an article.
2. **Cap PR size before shortening branches.** A team told to merge daily while still shipping
   900-line PRs will merge broken work. Target under ~400 changed lines; warn, do not block.
3. **Introduce flags** — with a removal policy (`references/release-deploy.md` §5). The prerequisite,
   not the afterthought: nothing merges half-finished before it exists.
4. **Make trunk green and keep it green.** A red trunk makes daily merging terrifying and is the real
   reason people hide on branches; fix the flaky tests first.
5. **Freeze `develop`**, drain what is open, delete it — one kept "for now" is there next year.
6. **Turn on rulesets and a merge queue** (§2): the platform enforces the model, not exhortation.

**A long-lived branch is a defect (L6) — file it as one**, with an owner and a date.

## 2. Branch protection as code (L2)

**A protection a maintainer can silently bypass is documentation, not a control.** Two questions
decide whether yours is real: who can bypass it, and does the bypass leave a record someone reads?
GitHub **rulesets** are the mechanism — org-level, versioned, exportable as JSON; keys below are
_verified September 2026_ against the REST API reference.

```jsonc
// ruleset "billing-trunk" — target: branch, include: ["~DEFAULT_BRANCH"]
{ "type": "deletion" }, { "type": "non_fast_forward" }, { "type": "required_linear_history" },
{ "type": "code_scanning" },
{ "type": "required_signatures" },   // L1 — attributable authorship, agents included (L17)
{ "type": "pull_request", "parameters": {
    "required_approving_review_count": 1,          // scale by risk class — table below
    "require_code_owner_review": true, "dismiss_stale_reviews_on_push": true,
    "require_last_push_approval": true,            // closes the self-approve-after-push hole
    "required_review_thread_resolution": true, "allowed_merge_methods": ["squash"] } },
{ "type": "required_status_checks", "parameters": {
    "strict_required_status_checks_policy": true,  // green against *current* trunk
    "required_status_checks": [ {"context":"fast"}, {"context":"verify"} ] } },
{ "type": "merge_queue", "parameters": { "merge_method": "SQUASH", "max_entries_to_merge": 5 } }
```

`bypass_actors` entries carry `actor_type` (`Integration`, `OrganizationAdmin`, `RepositoryRole`,
`Team`, `DeployKey`, `User`) and `bypass_mode` (`always` | `pull_request` | `exempt`). **Keep the
list to named automation, reviewed quarterly.** A human in it is a standing exception with no expiry
— the shape of every control that quietly stopped working.

**Merge-queue caveat** (_verified September 2026_): once a queue is enabled, every required workflow
must also trigger on `merge_group`, or queued entries have no checks and the queue stalls — the
commonest rollout failure.

| Class  | Approvals                                                               | Reviewer constraint               | Extra                                                           |
| ------ | ----------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------- |
| **R0** | 1, or 0 under an automated-change policy                                | Any maintainer                    | Checks still block (L3)                                         |
| **R1** | 1                                                                       | `CODEOWNERS` of the touched path  | —                                                               |
| **R2** | 1                                                                       | Code owner, not the author's pair | Design note linked from the PR                                  |
| **R3** | 2                                                                       | One outside the authoring team    | Named approver for migration + rollback                         |
| **R4** | 2 + a named change authority accountable for the risk, not the schedule | One independent of delivery       | Recorded decision, evidence bundle (`references/compliance.md`) |

`CODEOWNERS` is how L1 becomes mechanical: every path has an owner, so every change has one. An
unowned path is a finding, and a catch-all last line is a fallback, not ownership.

## 3. The pipeline contract

Every pipeline has the same six stages in the same order, whatever the tool. Naming them is how you
argue about where time goes.

| #   | Stage                          | Does                                                                             | Budget (p90) |
| --- | ------------------------------ | -------------------------------------------------------------------------------- | ------------ |
| 1   | **Fast feedback**              | Lint, format, types, unit tests, secret scan — one job                           | **< 3 min**  |
| 2   | **Build**                      | Produce the artefact once (L3); parallel per target                              | < 5 min      |
| 3   | **Verify**                     | Integration, contract, SAST, SCA, licence; fan out by level                      | **< 10 min** |
| 4–6 | **Package · Attest · Publish** | Image + digest; SBOM, provenance, signature (`references/supply-chain.md`); push | < 7 min      |

Budget: **PR to mergeable under 15 minutes at p90**, stage 1 failing fast so the common failure is
known in three.

**The patience rule: a pipeline slower than the developer's patience will be worked around.** The
workarounds are predictable and each is worse than the slow pipeline — batching changes into one PR
(destroying bisection), `[skip ci]`, a bypass actor, merging with checks pending. Treat p90 wall
time as a service level; `tdd-expert/references/scope-strategy.md` §8 owns the remedy and its order.

## 4. Hermetic and reproducible builds (L4)

A build is **reproducible** when the same source produces a byte-identical artefact on another
machine at another time. Not aesthetics: an unreproducible build makes provenance unfalsifiable, and
L4 and L5 decay into a signature over something nobody can re-derive.

1. **Pinned toolchain** — compiler, runtime and base image by digest
   (`FROM python:3.14-slim@sha256:…`). A tag is a mutable pointer.
2. **Pinned dependencies with a committed lockfile**, installed `--frozen`/`--locked`.
3. **No network in the build step** — fetch in a separate cached stage. A build that reaches the
   internet can produce a different artefact tomorrow, and you will not know which one ran.
4. **`SOURCE_DATE_EPOCH`** — a Unix timestamp (seconds since 1970-01-01 UTC), conventionally the
   commit time, consumed for embedded dates and archive metadata and falling back to the current
   time when unset (_verified September 2026_): `export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)`.
5. **Deterministic ordering, normalised environment** — sort archive members; strip build paths,
   usernames and hostnames; fix `LC_ALL=C` and `TZ=UTC`.

**Verify, do not assert.** Build twice on different runners and compare digests; `diffoscope` names
the offending bytes. Nightly, not per-PR. **Partial credit, since full reproducibility is
expensive:** rung 1 is pinned toolchain digests;
rung 2 the frozen lockfile; **rung 3 a hermetic build step and one build per commit (§5) — where
provenance starts to mean something, and where most teams should stop and say so honestly**; rung 4
`SOURCE_DATE_EPOCH` and normalisation; rung 5 the verified rebuild, the only rung that is L4 in
full. Claiming rung 5 from rung 2 is the failure mode.

## 5. Build once, promote the artefact (L3, L10)

**One commit produces one artefact, identified by its digest, and that digest travels through every
environment unchanged.** Environments differ only in configuration and data (L10).

Wrong — two builds, two dependency resolutions, two provenances:

```yaml
deploy-staging: { script: ['docker build -t app:staging .', 'deploy staging'] }
deploy-production:
  { script: ['docker build -t app:prod .', 'deploy production'] }
```

What you tested in staging is not what runs in production, and no coverage recovers that. It also
makes "just rebuild prod" the reflex under pressure. Right:

```yaml
build: { script: ['make image'], artifacts: { reports: { dotenv: image.env } } } # IMAGE_DIGEST=sha256:…
staging:
  {
    needs: [build],
    script: ['deploy staging $IMAGE_DIGEST'],
    environment: { name: staging },
  }
prod:
  {
    needs: [staging],
    when: manual,
    resource_group: production,
    script: ['deploy production $IMAGE_DIGEST'],
    environment: { name: production },
  }
```

`resource_group` serialises deploys so two pipelines cannot touch one environment at once — process
modes `unordered` (default), `oldest_first`, `newest_first`, `newest_ready_first` (_verified
September 2026_).

Configuration is **injected at deploy time**, never baked: env vars, a config map or a config
service, secrets from a secret manager and never from the image or the log (L11). The test: _can you
promote the digest now in staging to production with no build step?_ If not, you have
build-per-environment with extra YAML.

## 6. Caching

**The rule: a cache must never change the output**, only make the same output arrive sooner. If
warm and cold caches can produce different artefacts, the cache is a build input and your provenance
is wrong. Safe: dependency downloads keyed by lockfile hash, compiler caches keyed by toolchain plus
source hash, a layer cache scoped to the repository. Unsafe: anything keyed by branch name or
`latest`, cached test results, any cache an untrusted run can write.

```yaml
- uses: actions/cache@v6 # v6.1.0, verified September 2026
  with: {
      path: ~/.cache/uv,
      restore-keys: 'uv-${{ runner.os }}-',
      key: "uv-${{ runner.os }}-${{ hashFiles('uv.lock') }}",
    } # lockfile, never a branch
```

**Cache poisoning** is the concrete risk: caches written on a branch are readable by workflows on
branches descended from it, so a cache an untrusted run populated can be consumed by a trusted one.
Countermeasures: no secrets or write permissions in `pull_request_target` workflows; scope keys so
untrusted runs cannot write a key a trusted run reads; keep the build hermetic (§4.3).

## 7. Quality gates in CI

A check either blocks a merge or it is advisory. **One that neither blocks nor is read is cost with
no control** — promote it or delete it.

| Check                                                    | R0–R1     | R2                | R3–R4         | Depth owned by                               |
| -------------------------------------------------------- | --------- | ----------------- | ------------- | -------------------------------------------- |
| Build · unit + integration/contract tests · lint · types | Block     | Block             | Block         | `tdd-expert`                                 |
| Changed-lines coverage                                   | Warn      | **≥ 80%**         | **≥ 85%**     | `tdd-expert/references/scope-strategy.md` §9 |
| Mutation score on the diff                               | —         | Warn              | **≥ 60%**     | `tdd-expert/references/toolchain.md` §5      |
| Secret scan                                              | **Block** | **Block**         | **Block**     | `references/security.md`                     |
| SAST                                                     | Warn      | Block on high     | Block on high | `references/security.md`                     |
| SCA (vulnerable deps)                                    | Warn      | Block on critical | Block on high | `references/supply-chain.md`                 |
| Licence · SBOM · provenance · signature                  | Block     | Block             | Block         | `references/supply-chain.md`                 |

**The secret scan blocks at every risk class** — a committed credential is compromised the instant
it is pushed, and a false positive costs a minute. **The gate number lives here, the method lives
elsewhere**: cite the threshold, never restate coverage or flaky-test policy; a second copy is a
second copy to forget. A retry in a committed CI config is a silenced gate — quarantine with an
expiry date instead (`tdd-expert/references/flakiness.md`), keeping quarantined tests running,
non-blocking, and failing the build when a quarantine expires.

## 8. Monorepo vs polyrepo — pipeline consequences only

|               | Monorepo                                                                                                                                                                                                                                                                 | Polyrepo                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| **Selection** | Mandatory, or every PR runs everything: `nx affected -t test --base=origin/main --head=$SHA` (_verified September 2026_; `NX_BASE`/`NX_HEAD` equivalents), `bazel query 'rdeps(…)'`, or a path-filter matrix. Check Turborepo's `--filter` git-range syntax in its docs. | Free — the repo _is_ the target |
| **Cache**     | Dominant cost lever; remote cache shared by CI and developers                                                                                                                                                                                                            | Per-repo, simple                |
| **Ownership** | `CODEOWNERS` per path (L1)                                                                                                                                                                                                                                               | Repo permissions                |
| **Release**   | Independent versioning needs tooling; atomic cross-service change possible                                                                                                                                                                                               | Needs coordination              |

**The selection trap.** Selection is only as good as its dependency graph, and graphs miss
reflection, dynamic imports, generated code, config and data files. **Selection runs on PRs; the
full build runs on the merge commit and nightly.**

## 9. Reference workflow

Action majors _verified September 2026_ against each action's releases page.

```yaml
name: pipeline
on: { pull_request, merge_group, push: { branches: [main] } } # merge_group required by §2
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
permissions: { contents: read } # least privilege at the top; widen per job

jobs:
  fast: # stage 1 — budget < 3 min
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - { uses: actions/checkout@v7, with: { fetch-depth: 0 } } # v7; diff steps need a base
      - {
          uses: actions/setup-python@v7,
          with: { python-version-file: .python-version },
        } # v7
      - uses: actions/cache@v6 # v6 — key from the lockfile, never a branch (§6)
        with: { path: ~/.cache/uv, key: "uv-${{ hashFiles('uv.lock') }}" }
      - run: uv sync --frozen # the lockfile is authoritative (§4.2)
      - run: ruff check . && ruff format --check . && mypy billing/
      - run: pytest -m "not integration" -q # thresholds: tdd-expert
      - uses: gitleaks/gitleaks-action@v3 # v3 — always blocks (L11, §7)

  # verify: stage 3, needs: fast, budget < 10 min. The test matrix is
  # tdd-expert/references/toolchain.md §6 — do not restate it here. This job adds: the integration
  # suite against a real Postgres service; `diff-cover --fail-under=85` (§7); CodeQL init/analyze@v4
  # under `permissions: { security-events: write }`; and the SCA/licence/SBOM steps supply-chain.md
  # owns. It is the only job that needs `fetch-depth: 0` besides `fast`.

  package: # stages 2, 4, 5, 6 — trunk only (L3). Deploy is a
    needs: verify # separate decision (release-deploy.md §1).
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    permissions:
      {
        contents: read,
        packages: write,
        id-token: write,
        attestations: write,
        artifact-metadata: write,
      }
    outputs: { digest: '${{ steps.build.outputs.digest }}' }
    steps:
      - uses: actions/checkout@v7
      - run: echo "SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)" >> "$GITHUB_ENV"
      - uses: docker/setup-buildx-action@v4 # v4.2.0
      - uses: docker/login-action@v4 # v4.2.0 — `docker/metadata-action` for tags if wanted
        with:
          {
            registry: ghcr.io,
            username: '${{ github.actor }}',
            password: '${{ github.token }}',
          }
      - id: build
        uses: docker/build-push-action@v7 # v7.3.0
        with: {
            push: true,
            sbom: true,
            provenance: mode=max, # BuildKit attestations
            cache-from: type=gha,
            cache-to: 'type=gha,mode=max',
            tags: 'ghcr.io/acme/invoice-service:${{ github.sha }}',
          }
      - uses: actions/attest-build-provenance@v4 # v4.1.1; wraps actions/attest@v4 since v4
        with:
          {
            subject-name: ghcr.io/acme/invoice-service,
            push-to-registry: true,
            subject-digest: '${{ steps.build.outputs.digest }}',
          }
```

Swap in `setup-node@v7`, `setup-go@v6` or `setup-java@v5` (`distribution` mandatory). GitLab CI:

```yaml
stages: [fast, verify, package]
default:
  {
    image: 'python:3.14',
    interruptible: true,
    before_script: ['uv sync --frozen'],
  }
variables: { GIT_DEPTH: '0' }
fast:
  {
    stage: fast,
    script: ['ruff check .', 'mypy billing/', "pytest -m 'not integration' -q"],
  }
secrets: { stage: fast, script: ['gitleaks detect --redact --no-banner'] }
verify:
  {
    stage: verify,
    needs: [fast],
    services: ['postgres:18'],
    script:
      [
        'pytest -m integration --cov --cov-report=xml',
        'diff-cover coverage.xml --compare-branch=origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME --fail-under=85',
      ],
  }
package:
  {
    stage: package,
    needs: [verify],
    rules: [{ if: '$CI_COMMIT_BRANCH == "main"' }],
    id_tokens: { SIGSTORE_ID_TOKEN: { aud: sigstore } },
    script: ['make image attest'],
  }
```

`interruptible: true` cancels a superseded pipeline; `resource_group` is §5's.

## 10. Pipeline audit checklist

Each maps to a check in `scripts/audit_sdlc.py --group pipeline`; a "no" is a finding.

| ID      | Question                                                                           | Invariant |
| ------- | ---------------------------------------------------------------------------------- | --------- |
| `BP001` | p90 branch age under 2 days, and any branch over 7 days filed as a defect?         | L6        |
| `BP002` | Ruleset on trunk: linear history, no force-push, signed commits?                   | L1, L6    |
| `BP003` | Every `bypass_actors` entry named automation, reviewed this quarter?               | L2        |
| `BP004` | Approvals and checks scaled by risk class (§2), and written down?                  | L2        |
| `BP005` | Every path owned in `CODEOWNERS` by something other than the catch-all?            | L1        |
| `BP006` | p90 PR-to-mergeable under 15 minutes, charted, a breach treated as one?            | L6        |
| `BP007` | Built once per commit, promoted by digest, no per-environment build?               | L3, L10   |
| `BP008` | Toolchain, base image and dependencies pinned, no network in the build?            | L4        |
| `BP009` | A scheduled rebuild-and-compare, or the §4 rung stated honestly?                   | L4        |
| `BP010` | Secret scan, licence, SBOM, provenance and signature all blocking?                 | L5, L11   |
| `BP011` | Every cache key from a lockfile or source hash, unwritable by untrusted runs?      | L3, L4    |
| `BP012` | Can production run an artefact this pipeline did not build — break-glass included? | L3        |

Answer `BP012` last and most carefully. Most organisations find exactly one such path, it is called
"the emergency procedure", and nobody has tested it since it was written.

Related: `references/supply-chain.md` (SBOM, provenance, signing, dependencies),
`references/security.md` (scanning depth, CI threat model), `references/release-deploy.md` (what
happens next), `tdd-expert/references/scope-strategy.md` (levels, budgets, coverage),
`references/lifecycle-models.md` (risk classes R0–R4).
