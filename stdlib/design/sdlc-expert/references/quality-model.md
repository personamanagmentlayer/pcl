# Quality Model

_Read when turning "it should be good" into attributes that are specified, gated and measured._

"Quality" is not a value; it is a vector of nine characteristics that trade against each other. A team that has not named which components it optimises has chosen implicitly, usually in favour of whichever one its last incident was about. This file makes the choice explicit, then enforceable.

## 1. ISO/IEC 25010:2023 — the nine product quality characteristics

The 2023 revision added **Safety**, renamed Usability to **Interaction Capability** and Portability to **Flexibility**, and reorganised several sub-characteristics (verified September 2026). Quality in use moved into ISO/IEC 25019:2023 (§9). Use the standard as a **checklist for what you forgot to specify**, never as a document to conform to.

| Characteristic             | Sub-characteristics                                                                                                                                    | The question to ask at design time                                                         | The instrument that measures it in production                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **Functional Suitability** | functional completeness, functional correctness, functional appropriateness                                                                            | Which acceptance criteria define "correct", and which stated need does each feature serve? | Acceptance-test pass rate; defect escape rate by severity; feature-usage telemetry                              |
| **Performance Efficiency** | time behaviour, resource utilisation, capacity                                                                                                         | At what load, for what percentile, with what budget — and what happens at 10×?             | Latency histograms by endpoint; CPU/memory per request; queue depth; saturation against declared capacity       |
| **Compatibility**          | co-existence, interoperability                                                                                                                         | What else runs beside this, and which consumer versions must keep working?                 | Contract verification per registered consumer; schema-registry checks; version adoption                         |
| **Interaction Capability** | appropriateness recognisability, learnability, operability, user error protection, user engagement, inclusivity, user assistance, self-descriptiveness | Who is the least advantaged user of this, and what mistake will they make?                 | Task completion and abandonment; error rate per form field; support-ticket taxonomy; accessibility scan results |
| **Reliability**            | faultlessness, availability, fault tolerance, recoverability                                                                                           | What failure do we refuse to have, and how does this behave when its dependency is gone?   | SLO attainment and error-budget burn; MTTR; failed-request ratio; restore time from a real drill                |
| **Security**               | confidentiality, integrity, non-repudiation, accountability, authenticity, resistance                                                                  | Who is the adversary, what are they after, and what proves afterwards who did what?        | Vulnerability age and count by severity; authz-denial rates; audit-log completeness; time to patch              |
| **Maintainability**        | modularity, reusability, analysability, modifiability, testability                                                                                     | How long does the next change take, and who can make it without asking you?                | Lead time for change; change-failure rate; dependency-cycle count; mutation score                               |
| **Flexibility**            | adaptability, installability, replaceability, scalability                                                                                              | What must change when the customer, region, tenant or load profile changes?                | Time to stand up a new environment or region; scale-out latency; config-only deployment ratio (L10)             |
| **Safety**                 | operational constraint, risk identification, fail-safe, hazard warning, safe integration                                                               | What physical, financial or legal harm can this cause, and what does it do when uncertain? | Fail-safe activation rate; near-miss reports; hazard-log closure; kill-switch drill results                     |

The last column is the part teams skip. **A characteristic you cannot observe in production is one you are asserting, not delivering.**

## 2. L14 — a characteristic without a metric, a target and an owner is a preference

Three fields, all mandatory, or the attribute does not exist:

| Field      | Bad                   | Good                                                     |
| ---------- | --------------------- | -------------------------------------------------------- |
| **Metric** | "fast"                | p95 of `invoice_export.duration_seconds` at the API edge |
| **Target** | "as fast as possible" | ≤ 8 s under 50k line items; ≤ 120 s above                |
| **Owner**  | "the team"            | `billing-platform`, accountable at the quarterly review  |

A fourth field earns its place at R2 and above: **what happens when it is missed.** An NFR with no consequence is a preference with a number attached.

`Wrong` — _NFR-006: The export should be performant and scale well._
`Right` — _NFR-006: p95 `invoice_export.duration_seconds` ≤ 8 s for accounts under 50 000 line items, at the API edge, over a rolling 7 days. Two consecutive days in breach pages `billing-platform` and blocks feature work on the export path until resolved._

## 3. The chain: characteristic → NFR → fitness function → instrument

```
ISO 25010 characteristic     what kind of good this is
        |
        v
NFR-###  in the spec         the metric, target, condition and owner   (sdd-expert)
        |
        v
fitness function             an automated check in the pipeline that fails
        |                    the build or the release when the target is missed
        v
production instrument        the metric that proves it is still true after release
```

Every link is load-bearing. An NFR with no fitness function is aspiration; a fitness function with no production instrument proves the property held in CI, on synthetic data, once.

**Writing the NFR is `sdd-expert`'s subject** — `sdd-expert/references/requirements.md` has the syntax and the repair table. This skill decides only that the NFR exists, carries all four fields, and is wired to a gate.

## 4. Fitness functions

A fitness function is an executable assertion about a quality attribute, run by the pipeline (`references/build-pipeline.md` for wiring). One or more per characteristic:

| Characteristic         | Fitness function                                                                                                                                                                                                 | Fails when                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Functional Suitability | Acceptance tests generated from each `AC-###`; consumer contract verification                                                                                                                                    | An acceptance criterion has no passing test                                                 |
| Performance Efficiency | Performance-budget assertion against a recorded load profile in CI; front-end bundle-size ceiling in bytes                                                                                                       | p95 exceeds the NFR target, or the bundle passes the ceiling                                |
| Compatibility          | Contract verification against every registered consumer version; schema-registry backward-compatibility check on each event schema                                                                               | A change breaks a consumer still in its support window (L16)                                |
| Interaction Capability | Accessibility scan on the key journeys at your declared WCAG conformance level (check the current W3C Recommendation before naming a version); keyboard-only traversal test                                      | A new violation appears at the declared level                                               |
| Reliability            | Error-budget check consulted before release; fault-injection test killing the ledger dependency and asserting graceful degradation                                                                               | Budget exhausted, or degradation is not graceful                                            |
| Security               | SAST and dependency scan with a severity/age threshold; secret scanning on every commit (L11); an authorisation matrix test per role × resource                                                                  | A high-severity finding, an exposed secret, or an unasserted authz cell                     |
| Maintainability        | **Architecture test failing the build on a forbidden dependency** (ArchUnit, import-linter, dependency-cruiser or your language's equivalent — check the current release); mutation-score floor on changed files | `billing.domain` imports `billing.http`, or the diff's mutation score drops below the floor |
| Flexibility            | Dependency-freshness check (nothing more than N releases or M months behind); clean-machine install test; environment diff asserting identical builds, config-only difference (L10)                              | A dependency ages past the threshold, or staging's image digest differs from production's   |
| Safety                 | Assertions that the system enters its declared safe state on each named hazard; a scheduled kill-switch drill whose result is recorded                                                                           | The safe state is not reached, or the drill has not run this quarter                        |

Two rules keep the set honest:

1. **A fitness function asserts a target from an NFR, not a number someone liked.** If you cannot name the `NFR-###` it enforces, you have added a preference to the build and someone will delete it within six months.
2. **Cheap first.** An architecture test costs milliseconds and catches the decay that produces the expensive problems. A full load test costs twenty minutes and belongs on a nightly, not on every push.

## 5. Quality gates: merge, release, warn

Not every check deserves the same power. Three tiers, assigned deliberately.

| Tier                 | May block               | Belongs here                                                  | Examples                                                                                                                                                              |
| -------------------- | ----------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Merge-blocking**   | A merge to trunk (L6)   | Fast, deterministic, about the diff                           | Unit and contract tests, secret scan, architecture test, lint, changed-lines coverage, high-severity SAST on changed code                                             |
| **Release-blocking** | A release to users (L7) | Slower, environment-dependent, about the candidate as a whole | Full integration suite, performance budget, accessibility scan, dependency-vulnerability threshold, SBOM and signature (L5), error-budget check, proven rollback (L8) |
| **Warn-only**        | Nothing; it annotates   | Noisy, trend-shaped, or newly introduced                      | Total coverage, dependency freshness, complexity trend, any rule in its first month                                                                                   |

A check is **merge-blocking only if it is fast and its failures are always real**; a flaky merge-blocking check trains people to re-run rather than read. A check earns promotion from warn-only to blocking after a month clean — never on the day it is written.

**Every blocking gate needs a documented override path.** A gate nobody may override is a gate that will be disabled: someone will need to ship during an incident, find no legitimate route, and remove the gate rather than wait. The override is available to a named role rather than anyone with commit access; logged with actor, gate, reason and change (L9); and reviewed — override counts per gate are read at the quarterly review (`govern.md` §6). A gate overridden more than a handful of times a quarter is either wrong or guarding something nobody agrees with; fix it or delete it. An unlogged override is indistinguishable from the gate not existing.

## 6. Definition of Done at three levels

A single Definition of Done is always wrong, because "done" means three different things to three different audiences. Split it.

| Level                                    | Done means                            | Checklist                                                                                                                                                              | Gate                          |
| ---------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| **Change** (one merged diff)             | The diff is safe on trunk             | Reviewed; merge-blocking gates green; behaviour covered by a test that failed first; flagged if not releasable; change record (L9)                                     | **Merged**                    |
| **Release** (a candidate reaching users) | The candidate is safe to expose       | Acceptance criteria pass; release-blocking gates green; SBOM + signature + provenance (L4, L5); rollback executed at least once (L8); runbook and alerts updated (L12) | **Releasable** → **Deployed** |
| **Capability** (what the user asked for) | The claimed outcome has been observed | Success criterion measured against its baseline; NFR targets holding for a declared window; support period and EOL declared (L16); docs and runbook reflect reality    | **Learned**                   |

The gap most teams have is the third: work is called done at the Change level, shipped, never measured — so the organisation cannot distinguish a capability that worked from one that was merely delivered. Closing that gap is what phase 8 is for (`references/operate-learn.md`).

## 7. Technical debt as a quality-model phenomenon

Debt is not "messy code". It is **a known deviation from a quality attribute, accepted deliberately, charging interest until repaid.** If nobody knows about it, it is a defect. If it charges no interest, it is a style opinion.

Record a debt item as a risk with an interest rate:

```
RISK-014  Invoice PDF renderer pinned to an unmaintained library
  Attribute   Maintainability (modifiability), Security (resistance)
  Principal   ~5 developer-days to replace and re-verify 12 templates
  Interest    ~0.5 day per release (manual template regression) + exposure
              to any CVE in an unpatched dependency
  Trigger     A CVE with no workaround, or the Q1 multi-currency template work
  Owner       billing-platform
  Expiry      2027-03-31 — re-argued or paid; silence is not renewal
```

**When to pay:**

| Condition                                                     | Decision                                              |
| ------------------------------------------------------------- | ----------------------------------------------------- |
| Interest exceeds principal within the planning horizon        | Pay now                                               |
| The trigger has fired                                         | Pay now — that is what the trigger was for            |
| You are about to change the same code anyway                  | Pay opportunistically; the principal is at its lowest |
| Interest is low and the component is scheduled for retirement | Do not pay. Record the choice and when it expires     |
| No owner and no expiry                                        | Not a debt item. Give it both, or close it            |

**"We will fix it later" without a ticket, an owner and an expiry is a decision never to fix it.** Say so out loud when it happens, and either accept the deviation permanently — a legitimate choice, recorded in the ADR — or file the risk. The invariant here is only that debt is _recorded as a deviation from a named attribute_, so the quarterly review can watch it accumulate.

## 8. Quality attribute trade-offs

Some pairs genuinely conflict. Decided implicitly, the attribute with the loudest recent incident wins.

| Pair                                         | The conflict                                                                                                            | Decide it by                                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Security ↔ Interaction Capability**        | Step-up authentication, short sessions and strict validation each add friction and abandonment                          | Segment by risk of the action, not by user. Reading an invoice is not re-authenticated; changing a payout account is. Write the segmentation into the NFR                 |
| **Performance Efficiency ↔ Flexibility**     | Caches, denormalisation and pinned schemas buy latency and cost adaptability; abstraction layers do the reverse         | Budget both: a latency target _and_ a stated change scenario ("adding a currency must not require a migration"). Whichever you cannot state, you are not protecting       |
| **Reliability ↔ deployment frequency**       | Every deployment is a change event and the dominant cause of incidents; fewer deployments means larger, riskier batches | Error budgets. Deploy freely while budget remains; when it is exhausted, feature work stops. This converts a permanent argument into arithmetic (`references/metrics.md`) |
| **Maintainability ↔ Performance Efficiency** | The fast path is often the ugly, specialised, duplicated one                                                            | Localise it. One documented hot path with a benchmark guarding it, not a codebase-wide style                                                                              |
| **Functional Suitability ↔ time to market**  | Every criterion is another week                                                                                         | Cut scope, never criteria. Three solid criteria beat eight aspirational ones                                                                                              |

**The mechanism: an explicit trade is an ADR that loosens the losing attribute's NFR in writing.** If a cache bought for latency means the multi-currency scenario now costs a migration, edit that NFR and say so. A trade made by silently missing a target is not a decision — it is a defect nobody has noticed yet.

## 9. Quality in use

ISO/IEC 25019:2023 carries the quality-in-use model — quality as experienced by a user achieving a goal in a real context, as distinct from properties of the product itself (verified September 2026; check the current edition for its characteristic list before quoting it). It matters when the product's measured properties are all green and users are still failing: a p95 of 300 ms on an endpoint nobody can find; an export that completes in 4 s in the wrong format. Reach for it when success criteria are about outcomes rather than behaviour, and when one product serves populations with very different contexts. For everyday delivery, the nine product characteristics plus a measured success criterion are enough.

## 10. Worked example — invoice export

One capability on the billing platform, five attributes that matter, fully wired.

| #   | Characteristic         | NFR                                                                                                                      | Fitness function (pipeline)                                                                               | Production instrument                                               | Owner                       |
| --- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------- |
| 1   | Performance Efficiency | `NFR-006` p95 `invoice_export.duration_seconds` ≤ 8 s below 50k line items, ≤ 120 s above                                | 50k-row load profile replayed nightly; fails above 8 s                                                    | Latency histogram; alert on a 2-day breach                          | billing-platform            |
| 2   | Reliability            | `NFR-007` ≥ 99.5% of started exports reach `Completed` with no manual intervention, 28-day window                        | Fault injection kills the ledger mid-export; asserts resumable state, not a stuck job                     | `export.state` transition counters; error-budget burn gates release | billing-platform            |
| 3   | Security               | `NFR-008` No export contains a line item the requester cannot read; every export attributable to a principal for 7 years | Authz matrix test over role × account; audit-log assertion in the integration suite                       | Authz-denial rate; audit-log completeness; quarterly access review  | billing-platform + security |
| 4   | Compatibility          | `NFR-009` The CSV column set is additive-only within a major version, for the declared support period (L16)              | Golden-file test: no column removed or reordered; contract verification against both registered consumers | Consumer version adoption; deprecation-header hit rate              | billing-platform            |
| 5   | Maintainability        | `NFR-010` The export path takes no inbound dependency from the HTTP layer; mutation score on changed files ≥ 60%         | Architecture test: `billing.export` may not import `billing.http`; mutation floor on the diff             | Lead time for change on the export path; change-failure rate        | billing-platform            |

What the table buys: every "is it good?" question has one answer and one owner; every target has a check that can fail before a user sees it; and when the trade arrives — a cache that halves row 1 at the cost of row 4's additive-only guarantee — there is something specific to renegotiate rather than a preference to argue about.

Related: `lifecycle-models.md` (which gate each blocks, at which risk class), `govern.md` (who owns the attribute and reviews the misses), `references/metrics.md` (error budgets), `references/security.md`, `sdd-expert` (writing the NFR), `tdd-expert` (the test evidence).
