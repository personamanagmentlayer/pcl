# Release and Deploy

_Read when turning a merged change into a running one — versioning, packaging, deployment strategy,
rollback and the change record._

Phase 5 ends at **Releasable**, phase 6 at **Deployed**. Between them sits the decision most
organisations never made explicitly and paid for on a Friday. Worked example: the billing platform's
**invoice service**, artefact `ghcr.io/acme/invoice-service`.

## 1. Release is not deploy (L7)

Two different decisions, made by different people, on different evidence:

|                            | **Deploy**                      | **Release**                             |
| -------------------------- | ------------------------------- | --------------------------------------- |
| Question                   | Is this artefact running?       | Can users see this behaviour?           |
| Decided by                 | The pipeline, on merge          | The owner of the change, on readiness   |
| Evidence                   | Green gates, healthy canary     | Docs, support, pricing, legal, the date |
| Reversed by                | Redeploying the previous digest | Flipping a flag                         |
| Typical latency to reverse | Minutes                         | **Seconds**                             |

**Conflating them is the root cause of most release-day drama.** When the only way to expose a
feature is to deploy it, every marketing date becomes a deploy date, deploys batch behind the
slowest item, blast radius grows with the batch, and rollback means un-deploying four unrelated
things to retract one.

Separating them buys: deploy on merge (small, frequent, boring), release on a flag (a business
decision with no engineering risk), rollback by flag in seconds, and dark launch in production
before anyone can reach the path. The cost — owning flag lifecycle (§5) — is far smaller.

## 2. Versioning

**The version is decided by the change's compatibility impact, not by the roadmap.** A release
numbered to match a marketing narrative tells consumers nothing, and the first time a "minor" breaks
them they stop believing the number entirely.

| Scheme           | Shape                                     | Fits                                                                                                                    |
| ---------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **SemVer 2.0.0** | `MAJOR.MINOR.PATCH`, breaking/feature/fix | Anything another team compiles, imports or calls: libraries, SDKs, APIs, container images consumed elsewhere            |
| **CalVer**       | `YYYY.MM[.patch]`, e.g. `2026.09.2`       | Time-boxed products where support windows matter more than compatibility: platforms, distributions, on-premise releases |
| **Digest only**  | `sha256:…`                                | Internal services nobody depends on by version. Do not invent a version for something with no consumer                  |

SemVer's honest limits: it encodes _intent_, not _fact_ — a patch can break someone through
behaviour you never considered part of the contract (timing, ordering, error text, log format);
"breaking" is undefined without a written contract; and `0.x` suspends the promise entirely, which
is where many production dependencies permanently live. Publish what is in the contract, or your
consumers will decide for you.

**API compatibility policy — what counts as breaking, how long a version is supported, how
deprecation is announced and enforced — belongs to `api-design-expert`.** Two lines here: a breaking
change to a published interface is at least **R3**, and it may not ship without a deprecation period
already declared and communicated (L16).

Automate the number from the commit history rather than from memory: Conventional Commits 1.0.0 plus
`semantic-release` (25.0.9 on npm, published August 2026; _verified September 2026_) or
`release-please-action@v5` (v5.0.0, April 2026; _verified September 2026_). A hand-typed version is
a typo waiting for a release night.

## 3. Release artefacts and channels

A release is **an immutable artefact, its metadata and its notes** — not a tag, not an announcement.
Minimum metadata: digest, version, source commit, provenance and signature
(`references/supply-chain.md`), SBOM, supported-until date (L16), change record (§8).

**Release notes are generated from the change record, not written from memory.** Notes assembled by
hand the morning after are wrong in the direction that matters — they omit exactly the change that
broke someone, because the author did not know it was in the batch. Generate from the merged PRs
between the two digests, grouped by commit type, breaking changes hoisted to the top, with a
human-written summary paragraph above the generated list.

Pre-release channels are a promise about stability, so state which: `alpha` (may break, may vanish),
`beta` (API frozen, bugs expected), `rc` (shippable unless a defect is found), `stable`. Publish the
channel in the version (`3.2.0-rc.1`) and the registry tag, and **never promote by rebuilding** —
promote the same digest (L3).

## 4. Deployment strategies

| Strategy                 | How                                       | Blast radius                | Rollback                      | Real prerequisites                                                                                                                   |
| ------------------------ | ----------------------------------------- | --------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Recreate**             | Stop all, start new                       | 100%, with downtime         | Redeploy old                  | A tolerated window; single-writer state that cannot run two versions                                                                 |
| **Rolling**              | Replace instances in batches              | Grows with the roll         | One batch at a time (minutes) | N+1 compatibility: old and new run at once, so schema and message formats must span both (§6)                                        |
| **Blue-green**           | Two environments, switch traffic          | 100% at the switch, instant | Switch back (seconds)         | Double capacity, and state shared between the colours — a database both versions can serve                                           |
| **Canary**               | Small traffic share, then widen           | Bounded by the share        | Shift traffic back (seconds)  | Traffic-splitting, per-version metrics, **and a metric that moves within the bake window**                                           |
| **Shadow / dark launch** | Mirror real traffic, discard responses    | Zero to users               | Stop mirroring                | Idempotent or side-effect-free handling. Never shadow writes to a payment provider                                                   |
| **Progressive delivery** | Canary with analysis gates and auto-abort | Bounded and enforced        | Automatic                     | Canary's prerequisites plus agreed thresholds and a controller (Argo Rollouts v1.9.1 stable, v1.10.0-rc1; _verified September 2026_) |

Decide with four questions: _is the workload stateful_ (yes → rolling, or blue-green over shared
state, never naive blue-green); _what does double capacity cost_ (blue-green is the expensive one);
_how much traffic is there_ (a canary at 5% of 200 requests/hour is 10 requests — statistically
nothing); _how fast must reversal be_ (flags and blue-green in seconds, rolling in minutes).

**A canary needs a metric that moves within the bake window; without one, a canary is a slow rolling
deploy with extra steps.** For the invoice service the bake metric is not CPU — it is
`invoice_issue_errors_total` and p99 `invoice_issue_duration`, per version, both of which move
within minutes at production volume. Write metric, threshold and window down before the first
canary, or the decision becomes "it looks fine to me", which is not a gate.

```yaml
# Argo Rollouts canary with an analysis gate — the shape, not a copy-paste
strategy:
  canary:
    analysis:
      { templates: [{ templateName: invoice-error-rate }], startingStep: 2 }
    steps: [
        { setWeight: 5 },
        { pause: { duration: 10m } },
        { setWeight: 25 },
        { pause: { duration: 10m } },
        { setWeight: 50 },
        { pause: {} },
      ] # {} = wait for a human
```

## 5. Feature flags

Four kinds, with wildly different lifetimes. Treating them as one kind is how flag debt starts.

| Kind                         | Purpose                                                 | Lifetime       | Removal                                    |
| ---------------------------- | ------------------------------------------------------- | -------------- | ------------------------------------------ |
| **Release**                  | Hide unfinished work; decouple deploy from release (L7) | Days–weeks     | **Mandatory**, at release + soak           |
| **Experiment**               | A/B or holdback measurement                             | The experiment | Mandatory, at readout                      |
| **Ops / kill-switch**        | Shed load, disable a dependency, degrade gracefully     | Permanent      | Never — but tested and owned               |
| **Permission / entitlement** | Who may use what                                        | Permanent      | Never — this is product config, not a flag |

**Flag debt** compounds: every live release flag doubles the code paths that theoretically run, and
nothing tests the combinations. The removal policy that prevents it:

1. Every release and experiment flag is created **with an expiry date and an owner**, in code.
2. A scheduled job fails the build, or opens a ticket on the owner, when a flag passes expiry.
3. Removing a flag means removing the dead branch too — a flag "removed" by hard-coding `true` and
   leaving the `else` is not removed.
4. Flag count is a charted metric (§10 of `references/metrics.md`), reviewed monthly.

**Evaluation consistency.** A flag evaluated per request can flip mid-session and produce an invoice
half-priced under the old rule and half under the new. Bucket on a stable key (account id, not
request id), evaluate once per unit of work, and pass the decision down rather than re-evaluating
per service. OpenFeature (CNCF incubating; spec v0.9.0 as of mid-2026, _verified September 2026_)
gives a vendor-neutral SDK surface if the provider must stay replaceable.

**A flag controlling a destructive path is itself an R3 change.** Turning on "auto-void unpaid
invoices after 90 days" is not a config tweak because it is behind a flag; the flag flip has the
blast radius, so it gets the ceremony (L2): named approver, rollback trigger, change record (§8).

## 6. Database and data migrations

**Expand/contract** is the only pattern that gives you a backward-compatible deploy, and it is what
makes rolling and canary deploys legal against a live schema. Worked sequence — the invoice service
replacing `invoices.amount_cents` (integer, implicitly USD) with `total_minor` + `currency`:

1. **Expand the schema, alone.** Add `total_minor bigint NULL`, `currency char(3) NULL`. A migration
   with no application change, deployed on its own, reversible by dropping two unused columns.
2. **Dual-write.** New code writes both old and new columns; all reads still use `amount_cents`.
   Deploy. Old and new instances now coexist safely (N+1 compatibility).
3. **Backfill, as a separate operable job** (below), not inside the migration.
4. **Reconcile.** A query proving `total_minor = amount_cents AND currency = 'USD'` for 100% of rows,
   run to completion and recorded. **No step 5 until this is clean** — the commonest expand/contract
   failure is switching reads over a backfill that silently skipped rows.
5. **Switch reads**, behind a flag so the read source flips back in seconds. Keep dual-writing.
6. **Contract**, in two deploys and never in one: stop writing `amount_cents`, soak for a declared
   period (long enough that any rollback target no longer needs it), then drop the column in its own
   migration.

**Backfills are jobs, not migrations.** A backfill inside a migration blocks the deploy, times out
on a table that grew since staging, and leaves no way to resume. A backfill job is batched (bounded
by primary-key range, not `OFFSET`), rate-limited against replication lag, **idempotent**,
**resumable from a persisted cursor**, and emits progress — rows done, remaining, ETA — so an
operator can answer "how far along is it?" without writing a query.

**Zero-downtime constraints** worth naming: adding a `NOT NULL` column with a default rewrites the
table on some engines and versions — add nullable, backfill, then constrain; create indexes
concurrently; never rename in place; and put a short `lock_timeout` in front of every migration so a
blocked one fails fast instead of queueing every query behind it.

**The irreversible-migration rule: a migration that destroys information is at least R3 — R4 if it
destroys history a regulator or a customer can ask for — and its recovery plan is a rehearsed
restore, not a rollback.** Dropping a column, truncating, collapsing
two rows into one — redeploying the old code does not bring the data back. Such a change requires a
verified backup taken immediately before, a restore rehearsed on a copy with a measured duration,
and a named person who decides to invoke it.

## 7. Rollback (L8)

**Every deployment has a tested rollback, or it is not a deployment.** A rollback plan states five
things, and a plan missing any one of them is prose:

| Field                          | The invoice service, concretely                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trigger**                    | `invoice_issue_errors_total` error ratio > 2% over 5 min, or p99 issue latency > 3 s, or any failed payment reconciliation                                                                                 |
| **Who decides**                | The on-call engineer, alone, without escalation — authority stated in advance                                                                                                                              |
| **The command**                | `kubectl rollout undo deploy/invoice-service --to-revision=<n>` then `kubectl rollout status deploy/invoice-service --timeout=5m` (flags _verified September 2026_), or the flag flip for a flagged change |
| **Expected time to safe**      | 90 seconds for the flag; 4 minutes for the rollout                                                                                                                                                         |
| **What cannot be rolled back** | Rows written by the new code into `total_minor`; emails already sent; webhooks already delivered to customers                                                                                              |

That last row is the one people skip and the one that matters. Writing it is how you discover, in
advance, that the change is actually forward-fix-only.

**Forward-fix is sometimes the only option**, and you can know which in advance. It is forward-fix
when the change destroyed information, when the new version wrote data the old version cannot read
(an expand/contract still at step 5), when an external party has already consumed the output, or
when the old artefact no longer passes a security gate. Everything else is rollbackable — say which,
in the change record, before deploying.

**Execute the rollback at least once outside production** before the deploy that might need it. An
untested rollback path is a hypothesis, and production rollbacks fail because of a step nobody had
run: a missing image, an unwritten revision history, a migration that had already contracted, a flag
that defaulted the wrong way.

## 8. The change record (L9)

**Every production change leaves a record with a before/after state** — and it is generated by the
pipeline, not typed by a human. A record someone fills in afterwards records what they remember,
which is not the same as what happened, and it is precisely the discrepancy an auditor looks for.

Minimum fields, all machine-derivable: change id · digest before and after · commit range ·
environment · risk class · actor, including whether authorship was human, agent-assisted or
agent-authored (L1, L17) · approver identities · start and end timestamps · strategy and final
traffic weight · verification result (the gate output, not "looks ok") · rollback outcome if
invoked · linked incident or ticket.

Emit it from the deploy job as structured JSON to an append-only store, and register it with the
platform's deployment API (GitHub Deployments, GitLab environments) so an environment's current
state is queryable rather than remembered. **This is the same artefact as compliance evidence
(L13)** — generated once, read by two audiences. `references/compliance.md` owns retention, control
mapping and the evidence bundle; never build a second, parallel record for auditors.

## 9. Environments (L10)

**Environments differ only in configuration and data, never in build.** The same digest runs in
staging and production (`references/build-pipeline.md` §5).

| May differ                                    | Must not differ                                          |
| --------------------------------------------- | -------------------------------------------------------- |
| Endpoints, credentials, connection strings    | The artefact digest                                      |
| Scale: replica counts, instance sizes, quotas | Runtime version, base image, dependency set              |
| Data volume and content                       | Feature-flag _mechanism_ (values may differ)             |
| Third-party sandbox vs live endpoints         | Configuration _schema_, and the code path selected by it |

A code path that only exists in production (`if env == "prod"`) is untested by definition, and it is
where the interesting outages live. Make the difference a value, not a branch.

**Ephemeral preview environments** — one per PR, created on open, destroyed on merge or at a TTL —
keep parity honest, because an environment rebuilt daily from scratch cannot drift. Give every one a
hard TTL; the failure mode is a preview estate that outgrows production's cost.

**Production data in lower environments: no.** Copying a production database into staging copies
real customers' personal and financial data into an environment with weaker access control, wider
access, no audit trail and frequent resets — the commonest route to an avoidable disclosure (L11,
`references/security.md`). Use synthetic data generated to production's _shape_ (cardinality,
distribution, edge cases), or an irreversibly anonymised extract signed off by whoever owns the
data. "We masked the names" is not anonymisation.

**Parity checklist**, run when staging stops predicting production: same digest · same runtime and
OS base · same config schema with environment-specific values · same migration state · same flag
mechanism · same egress and auth topology · same observability pipeline · data of the same _shape_,
with a deliberate, documented difference in scale.

## 10. Release readiness gate

Phase 5 → **Releasable**, phase 6 → **Deployed**. Long form with sign-off boxes:
`assets/RELEASE-READINESS.checklist.md`; each item maps to a check in
`scripts/audit_sdlc.py --group release`.

| ID      | Gate item                                                                           | Invariant |
| ------- | ----------------------------------------------------------------------------------- | --------- |
| `RD001` | One artefact, built by the pipeline, promoted by digest from a tested environment   | L3, L10   |
| `RD002` | SBOM, provenance and signature present and verified for that digest                 | L4, L5    |
| `RD003` | Version reflects compatibility impact; breaking changes carry a declared window     | L16       |
| `RD004` | Release notes generated from the change record, breaking changes first              | L9        |
| `RD005` | Strategy chosen against §4, with canary metric, threshold and bake window named     | L8        |
| `RD006` | Every new flag has an owner, an expiry and a default safe if the provider is down   | L1        |
| `RD007` | Migrations expand-only for this deploy; the contract step is a separate, later one  | L8        |
| `RD008` | Backfills are separate jobs: batched, idempotent, resumable, emitting progress      | L8        |
| `RD009` | Irreversible steps identified, each with a verified backup and a timed restore      | L8        |
| `RD010` | Rollback plan states trigger, decider, command, time-to-safe, what cannot be undone | L8        |
| `RD011` | The rollback has been executed at least once outside production                     | L8        |
| `RD012` | Change record emitted by the pipeline, with before/after digests and the actor      | L9, L17   |
| `RD013` | SLO, alert, runbook and owner exist for what is being deployed                      | L12       |
| `RD014` | Support and end-of-life dates declared before the first release                     | L16       |

`RD011` is the one that gets waived under time pressure and the one whose absence you discover at
02:00. If you waive it, record the waiver with a name against it — that is what L2 means.

Related: `references/build-pipeline.md` (how the artefact was produced), `references/supply-chain.md`
(SBOM, provenance, signing), `references/operate-learn.md` (once it is running),
`references/compliance.md` (change records as evidence), `api-design-expert` (compatibility and
deprecation policy), `references/lifecycle-models.md` (risk classes R0–R4).
