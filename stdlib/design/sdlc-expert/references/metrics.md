# Delivery Metrics

_Read when deciding what to measure about delivery — and before quoting a number at anyone._

Two failure modes bracket this subject. One is measuring nothing and arguing from anecdote; the
other is measuring enthusiastically and then managing the measurement. This file exists to get a
team from the first to a defensible middle without landing in the second. Worked example: the
billing platform's **invoice service**.

## 1. The DORA metrics — and whether four is now five

**It is five** (_verified September 2026_ against dora.dev's own guide and its metrics-history
page). Quote the current set, not the 2018 set:

| Metric                              | Definition                                                                                  | Boundary that people get wrong                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Deployment frequency**            | Number of deployments over a period, or the time between them                               | Count **deployments to production of one service**, not pipeline runs, not staging deploys, not an org-wide total that hides which team ships                           |
| **Change lead time**                | Time for a change to go from **committed to version control** to **deployed in production** | Starts at the **first commit on the branch**, not at ticket creation and not at PR open. Ends when it is serving production traffic, not when it is merged or published |
| **Failed deployment recovery time** | Time to recover from a deployment that fails and requires immediate intervention            | Scoped to **deployment-caused** failure. A data-centre outage is not in this number (this is why it replaced MTTR)                                                      |
| **Change fail rate**                | Ratio of deployments requiring immediate intervention afterwards — a rollback or a hotfix   | Denominator is **deployments**, not changes and not incidents. A defect found in QA is not a change failure                                                             |
| **Deployment rework rate**          | Ratio of deployments that are unplanned and result from an incident in production           | The newest and least implemented. Unplanned deploys ÷ total deploys: 3 of 10 is 30%                                                                                     |

Two honest notes. **The grouping is counterintuitive**: DORA's current guide places change lead
time, deployment frequency _and_ failed deployment recovery time under **throughput**, with change
fail rate and deployment rework rate under **instability** — not the older throughput/stability
split where recovery time sat with stability. And **the fifth metric's date is reported
inconsistently**: DORA's history page attributes deployment rework rate to 2024, while the CD
Foundation's write-up (October 2025) introduces it as new in the 2025 report. Say "current DORA
guidance defines five" and cite the page, not the year.

**Data source for each**, and the join that makes them cheap: the change record (`L9`,
`references/release-deploy.md` §8) already carries the commit range, the digest, both timestamps, the
environment and the rollback outcome. Derive deployment frequency, lead time and rework from it;
take change fail rate and recovery time from it joined to the incident tracker. If you find yourself
building a separate metrics pipeline, you are rebuilding the change record badly.

## 2. The balance rule

**Throughput metrics and stability metrics are always read as a pair. An intervention that improves
one while silently degrading the other has not improved anything.**

This is the rule that makes DORA usable and its absence that makes it dangerous. Deployment
frequency alone is trivially gameable and genuinely improvable by shipping recklessly; change fail
rate alone is trivially improvable by shipping nothing. Every reported figure carries its pair, on
the same chart, over the same window:

| Report                                         | Never report                         |
| ---------------------------------------------- | ------------------------------------ |
| Deployment frequency **with** change fail rate | Deployment frequency alone           |
| Change lead time **with** rework rate          | "We halved lead time"                |
| Recovery time **with** deployment frequency    | Recovery time as a standalone target |

The DORA research position is that the pairs move together in high-performing organisations —
throughput and stability are not a trade-off to be dialled. Where you do see a trade-off, you are
looking at an intervention that shifted work rather than removed it.

## 3. SPACE — the corrective to single-metric thinking

Delivery metrics describe the pipe. SPACE (Forsgren et al.) describes the system that feeds it, in
five dimensions, and its normative claim is that **any useful picture draws from at least three**:

| Dimension                           | Example measure for the invoice team                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| **S**atisfaction and well-being     | Survey: "I can get a change to production without unnecessary friction" (1–5)           |
| **P**erformance                     | Change fail rate; escaped defects; SLO attainment                                       |
| **A**ctivity                        | Deployments, PRs merged — **the weakest dimension, and the one dashboards over-weight** |
| **C**ommunication and collaboration | Review wait time; how many teams a change must cross to ship                            |
| **E**fficiency and flow             | Flow efficiency (§4); interruption frequency                                            |

**At least one dimension must be a perception measure from a survey, because the others cannot see
friction.** No system of record contains "the staging environment is broken twice a week so I batch
my changes", "I do not understand this service so I over-test it", or "I stopped proposing
improvements". Those facts are invisible to telemetry and they are usually the constraint. Ask four
or five questions, quarterly, with the same wording each time so the trend is readable.

## 4. Flow metrics

DORA measures the delivery half. Flow measures the whole path from demand to outcome, and it is
usually where the time actually goes.

| Metric                       | Is                                                      | Typical finding                                                                                                     |
| ---------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Work in progress**         | Items started and not finished, per person and per team | Too high. Little's law: cycle time = WIP ÷ throughput, so cutting WIP cuts cycle time without anyone working faster |
| **Flow time**                | Calendar time from work start to delivered              | Dominated by waiting, not by working                                                                                |
| **Flow efficiency**          | Touch time ÷ total elapsed time                         | **5–15% is the common range.** Teams expect 60%                                                                     |
| **Queue time vs touch time** | Where each item sat, by state                           | The diagnostic (below)                                                                                              |
| **Flow load / distribution** | Mix of feature, defect, debt and risk work              | Debt and risk are 0% until something burns                                                                          |

**The single most useful diagnostic in most organisations: measure how long work waits versus how
long it is worked on.** Instrument state transitions — ready, in progress, in review, waiting for
QA, waiting for release — and produce two totals per item. A change that took eleven days and was
touched for nine hours does not have a coding problem; it has four queues, and naming them tells you
exactly where to intervene. Every team that runs this measurement for the first time is surprised by
the same thing: the biggest queue is code review, and the second is waiting for a release window.

## 5. Quality and reliability metrics

- **Error budget burn rate** — the operational one that drives a decision the same week
  (`references/operate-learn.md` §3). Report burn _rate_, not remaining budget: burn rate says
  whether you will make it, remaining budget says only where you are.
- **Escaped defect rate** — defects found by users ÷ defects found in total. This is the honest
  measure of a test suite's value, and it belongs here rather than in coverage
  (`tdd-expert/references/scope-strategy.md` §9 owns coverage and mutation policy).
- **Change failure rate by risk class** — the cross-tabulation nobody produces and everybody needs.
  If R1 changes fail as often as R3 changes, the risk classification is decorative and the ceremony
  it drives (L2) is misallocated. If R0 never fails, some R0 changes could be automated further.
- **Recovery time as a distribution, never a mean.** MTTR's weakness is not that it is the wrong
  concept but that it is a **mean of a heavily right-skewed distribution**: a "2-hour MTTR" is
  routinely a 20-minute median with a 14-hour tail, and it is the tail that customers, regulators
  and post-incident reviews care about. Report p50 and p90, with n. A mean over four incidents is
  not a statistic, it is four anecdotes with arithmetic applied.

## 6. AI-era measurement

The 2025 DORA report's central finding is that **AI is an amplifier of existing capability, not a
fix for its absence**: around 90% of technology professionals now use AI at work; adoption correlates
positively with delivery throughput **and** with higher instability — more change failures, more
rework, longer cycle times. Over 80% report productivity gains while about 30% report little or no
trust in AI-generated code. The report also replaces the older performance clusters with **seven
team archetypes** (Foundational Challenges 10%, Legacy Bottleneck 11%, Constrained by Process 17%,
High Impact Low Cadence 7%, Stable and Methodical 15%, Pragmatic Performers 20%, Harmonious
High-Achievers 20%), so "we are elite performers" is no longer a claim the research supports.

The practical consequence: **an organisation adopting AI assistance must watch its instability pair
(§2) more closely, not less**, because the throughput gain is real and arrives first, and the
instability arrives second and quietly.

What to measure specifically about AI-authored change — all of it derivable from the change record's
actor field (L17):

1. **Share of changes by authorship class** — human, agent-assisted, agent-authored. A denominator,
   not a target.
2. **Review time for each class.** If agent-authored changes are reviewed faster than human ones,
   review has become a formality exactly where scrutiny should be highest.
3. **Change failure rate by class**, paired as always with throughput by class.
4. **Rework rate by class** — the clearest early signal that velocity is being borrowed rather than
   earned.

**Do not measure "AI acceptance rate" — or "percentage of code written by AI" — as a success
metric.** It counts suggestions taken, which is an input, not an outcome; it is maximised by accepting
more and scrutinising less; and it rewards exactly the behaviour L17 exists to bound. Measure the
change's failure rate and rework rate, which are outcomes the system already produces.
`references/ai-in-sdlc.md` owns autonomy envelopes, attribution and review policy for agent work.

## 7. Gaming and Goodhart

Every metric under pressure becomes a target and stops measuring. The defence is not trust — it is
to know, per metric, exactly how it bends, and to pair it with something that bends the other way.

| Metric                  | How it gets gamed                                              | Counter-metric that detects it                                |
| ----------------------- | -------------------------------------------------------------- | ------------------------------------------------------------- |
| Deployment frequency    | One change split into five deploys; deploying no-ops           | Changes per deploy (batch size) and change fail rate          |
| Change lead time        | Starting the clock at PR open; keeping work local for days     | Commit-to-deploy from **first** commit; PR size distribution  |
| Change fail rate        | Reclassifying a hotfix as a feature; not recording incidents   | Deployment rework rate; customer-reported defect count        |
| Recovery time           | Closing the incident before customers recover, reopening later | Reopened-incident rate; time to customer-confirmed resolution |
| Escaped defects         | Not filing bugs; calling them "expected behaviour"             | Support contact volume on the same feature                    |
| Incident count          | Downgrading severity                                           | Error-budget burn, which does not care who classified it      |
| Test coverage           | Assertion-free tests written to touch lines                    | Mutation score (`tdd-expert/references/toolchain.md` §5)      |
| Velocity / story points | Estimate inflation                                             | Throughput in items delivered; cycle-time distribution        |
| Flag count              | Hard-coding `true` and leaving the dead branch                 | Dead-code detection on removed flags                          |

The general rule behind the table: **pair every rate with its denominator and every speed with its
quality.** A metric that can be improved by doing less of the work it describes is already broken.

## 8. What not to measure

| Do not use                            | Because                                                                                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lines of code**                     | Measures typing. Rewards verbosity and punishes deletion, which is the most valuable change a codebase receives                               |
| **Commit count**                      | Measures commit habits. Trivially inflated, and squash-merge makes it meaningless anyway                                                      |
| **Story points as productivity**      | Points are a planning aid calibrated per team; comparing them across teams compares calibrations, and targeting them destroys the calibration |
| **Individual developer metrics**      | See below                                                                                                                                     |
| **Ratios with unstated denominators** | "Change failure rate is 5%" means nothing without deploys per week                                                                            |

**Individual developer metrics deserve the explicit reason.** Delivery output is a property of the
system — its queues, its review capacity, its environments, its architecture, its interruption rate.
An individual's measured output is dominated by system factors they do not control, so the number
mostly measures the system while appearing to measure the person. Publishing it does two things:
it attributes system output to individuals, which is inaccurate, and it makes the measurement
useless, because people optimise what they are judged on and the instrument stops describing
reality. The team is the smallest honest unit of delivery measurement. (Individual _feedback_ is a
management conversation with evidence in it — not a leaderboard.)

## 9. Measurement as code

**A metric nobody can reproduce from raw data is a rumour.** Every number a team quotes must have a
query, in version control, that anyone can run against the source system and get the same answer.
Not a dashboard someone configured once, and not a spreadsheet.

| Metric                            | Derived from                                                       |
| --------------------------------- | ------------------------------------------------------------------ |
| Deployment frequency, rework rate | Change records / deployment API, filtered to production            |
| Change lead time                  | Change record digest → commit range → first commit timestamp (VCS) |
| Change fail rate, recovery time   | Change records joined to the incident tracker on change id         |
| Flow time, flow efficiency        | Work-tracker state transition history                              |
| Escaped defects, SLO attainment   | Support/incident system; the SLO backend                           |

```sql
-- change lead time, p50/p90 per week: first commit in the range → deployed to production
WITH d AS (
  SELECT change_id, deployed_at, first_commit_at          -- both already on the change record
  FROM   change_records
  WHERE  environment = 'production' AND service = 'invoice-service' AND outcome = 'succeeded'
)
SELECT date_trunc('week', deployed_at)                           AS week,
       count(*)                                                  AS deploys,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY deployed_at - first_commit_at) AS p50,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY deployed_at - first_commit_at) AS p90
FROM d GROUP BY 1 ORDER BY 1;
```

Two rules that keep this honest: **percentiles, not averages**, for every duration — delivery
durations are right-skewed and a mean hides the tail that hurts. And **store the query's output with
its inputs**, so a number quoted in a review three months ago can be re-derived rather than
defended.

## 10. The review ritual

A metric with no decision attached is removed. That is the whole ritual, but it needs a shape:

| Cadence   | Metrics                                                                 | Read by                       | Decision it may drive                                               |
| --------- | ----------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| Weekly    | Error-budget burn; incidents open; overdue incident actions             | The team                      | Stop feature work (`operate-learn.md` §3); escalate overdue actions |
| Monthly   | The five DORA metrics, in pairs; flow efficiency; queue vs touch        | Team + accountable owner      | Where to attack the pipeline or the queues                          |
| Quarterly | SPACE survey; change failure by risk class; AI-authorship measures (§6) | Team + engineering leadership | Risk-class calibration; staffing; process change                    |
| Annually  | The metric set itself                                                   | Leadership                    | Delete what drove nothing                                           |

Three rules. **Metrics are read by the team that owns them, first** — a metric a team first sees in
a leadership deck becomes a defence, not a diagnosis. **Every metric names in advance the decision
it is allowed to drive**; a metric that may drive anything drives blame. And **at the annual review,
any metric that has not changed a decision in a year is deleted**, because carrying it costs
attention and implies a threat.

## 11. The starter set

A team with no metrics should add these six, in this order, one every couple of weeks. Each is
cheap, each reveals something immediately, and each makes the next one interpretable.

| #   | Metric                                                   | What it reveals within a fortnight                                                                                                   |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Deployment frequency**, per service                    | Whether deploying is routine or an event. Weekly-or-worse means batch size is the problem, and everything downstream follows from it |
| 2   | **Change lead time**, first commit → production, p50/p90 | The gap between p50 and p90 is the real finding: a 2-day p50 with a 3-week p90 means a queue nobody manages                          |
| 3   | **Change fail rate**                                     | Makes 1 and 2 safe to act on (§2). Also usually the first time anyone counts hotfixes                                                |
| 4   | **Failed deployment recovery time**, p50/p90             | Whether rollback actually works (L8). A long tail here means untested rollbacks                                                      |
| 5   | **Queue time vs touch time** on one work type            | Where the weeks go. Nearly always review and release windows, and nearly always a surprise                                           |
| 6   | **One SPACE perception question**, quarterly             | The friction none of the above can see — and the reason the others stopped improving                                                 |

Stop at six until each has changed a decision. A team that adds a seventh metric before the first
six have driven anything is building a dashboard, not a feedback loop.

| ID      | Audit question (`scripts/audit_sdlc.py --group metrics`)                          | Invariant |
| ------- | --------------------------------------------------------------------------------- | --------- |
| `MX001` | Is every throughput metric reported beside its instability pair?                  | L14       |
| `MX002` | Does lead time start at first commit and end at serving production traffic?       | L14       |
| `MX003` | Is every metric reproducible from raw data by a query in version control?         | L13, L14  |
| `MX004` | Are durations reported as percentiles with n, never as means?                     | L14       |
| `MX005` | Does at least one measure come from a perception survey?                          | L14       |
| `MX006` | Is change failure rate cross-tabulated by risk class?                             | L2        |
| `MX007` | Are AI-authorship share, review time, failure and rework tracked by class?        | L17       |
| `MX008` | Are any individual-level productivity metrics published? (A "yes" is the finding) | L14       |
| `MX009` | Does every live metric name the decision it is allowed to drive?                  | L14       |

Related: `references/operate-learn.md` (SLOs, error budgets, incident actions),
`references/release-deploy.md` (the change record these metrics derive from),
`references/ai-in-sdlc.md` (autonomy, attribution, agent review policy),
`references/quality-model.md` (quality attributes and their targets),
`tdd-expert/references/scope-strategy.md` (coverage, mutation and suite-runtime measurement).
