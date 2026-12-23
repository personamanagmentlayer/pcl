# Core migration plan — `<Harbour Bank Europe SA: retail deposits from Legacy Core to Vault Core>`

> The highest-stakes artifact in this skill (B17). Copy to `CORE-MIGRATION-PLAN.md` in the programme
> repository. It is a **throughput plan with a reversion trigger and a funded decommissioning
> contract**, not a Gantt chart with a go-live date on it.
>
> **The two things this document exists to prevent.** First, a cutover whose correctness is fine and
> whose _servicing capacity_ is not — the queue outlives the obligation and the supervisor arrives.
> Second, a migration that ends with both platforms running, which is not a migration, it is a
> second platform.
>
> Fill every `<angle bracket>`. A bracket at the go/no-go meeting is a no-go item unless §7 records a
> decision to proceed without it, with a name against it.

| Field                              | Value                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| Programme                          | `<Harbour Core Replacement — Phase 2, retail deposits>`                                    |
| Migrating from → to                | `<Legacy Core (on-prem, vendor-parameterised) → Vault Core (versioned product contracts)>` |
| Population                         | `<2,400,000 accounts / 1,850,000 customers / EUR 14.2bn balances>`                         |
| Programme owner                    | `<D. Ferreira, Programme Director>`                                                        |
| Engineering owner                  | `<R. Okonkwo, Deposits Platform>`                                                          |
| Risk owner (second line)           | `<A. Behnke, Head of Non-Financial Risk>`                                                  |
| Finance owner                      | `<M. Duarte, Head of ALM>`                                                                 |
| Servicing owner (owns the backlog) | `<C. Nakamura, Head of Customer Operations>`                                               |
| Accountable person                 | `<S. Whitfield, CFO>`                                                                      |
| Version / status                   | `<3.1 / pre-cutover>`                                                                      |
| Supervisor informed?               | `<Yes — JST briefed <date to be recorded>; evidence pack per §10>`                         |

## 0. What the record shows

_Read before writing the plan. These are the documented outcomes this template is shaped around;
they are cautionary framing, not a prediction about your programme._

| Case                                     | What is documented                                                                                                                                                                                                                                                                                                           | What it implies for this plan                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Deutsche Bank / Postbank                 | BaFin appointed a **special representative on 29 September 2023** — a rarely used power — after retail customers lost account access and backlogs built. The failure was **servicing capacity and backlog drain at cutover**, not ledger correctness                                                                         | §6 is the centre of this document, not §3. A perfectly correct migration can still fail here                          |
| NS&I "Project Rainbow"                   | NAO (November 2025): **~£1.3–1.4bn over the 2020 business case**, ~£3.0bn total through 2030-31, the core banking engine replacement rated "extremely high level of risk". Cause: **simultaneous de-outsourcing, core replacement and channel rebuild**, with the systems integrator appointed four years into the programme | §2's one-variable-per-stage rule, and the rule that integration capability is procured before the stage that needs it |
| Intesa Sanpaolo                          | Success (July 2026): **800+ applications migrated and a similar number decommissioned** — the estate actually shrank                                                                                                                                                                                                         | §11. Decommissioning is the success metric, not go-live                                                               |
| The "80% of core migrations fail" figure | **Vendor-sourced, with no regulator or research-body support. Do not repeat it**, in this document or to a supervisor                                                                                                                                                                                                        | Argue from your own parity evidence and throughput numbers, not from folklore                                         |

## 1. Scope

_What is moving, in this stage, and what is explicitly not. A bad answer describes scope as "retail
banking" and discovers three months in that the arrears engine, the statement bureau and the tax
reporting extract were assumed by both sides to be someone else's._

| In scope   | Detail                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Products   | `<SAV-EUR-INSTANT-01 (all versions), CUR-EUR-01, TERM-EUR-* (12 versions)>`                                                                                                |
| Accounts   | `<2,400,000 including closed accounts within the retention period — closed accounts are in scope for reconstructability (B1)>`                                             |
| Data       | `<Balances, full posting history 10 years, accrual state, holds, standing instructions, mandates, statement history, dormancy state, bereavement and vulnerability flags>` |
| Interfaces | `<Payments gateway, statement bureau, GL, regulatory reporting extracts, DGS/SCV extract, card processor>`                                                                 |
| Servicing  | `<Contact centre, branch teller, back office, complaints, disputes>`                                                                                                       |

| Explicitly out of scope       | Why, and who owns it                                                                                                              | Where it lands                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `<Lending and arrears>`       | `<Phase 3; different product model and a live regulatory finding>`                                                                | `<Programme phase 3, owner <name>, planned <period>>`                                                 |
| `<Corporate deposits>`        | `<Different entity and reporting population>`                                                                                     | `<Not planned; remains on Legacy Core — see §11 for what that means for decommissioning>`             |
| `<Chart of accounts changes>` | `<Explicitly frozen for the duration (finance-expert M1) — a COA change during a migration makes every reconciliation ambiguous>` | `<Post-decommissioning backlog>`                                                                      |
| `<Product rationalisation>`   | `<Tempting and forbidden: it changes behaviour and platform at once (§2)>`                                                        | `<Post-migration, as a normal product change with notice (see `PRODUCT-DEFINITION.template.md` §10)>` |

**Out-of-scope discipline:** _anything in the right-hand table that gets pulled in during the
programme requires a re-baselined §2 sequencing table and a re-run of §3 parity. There is no such
thing as a small addition to a cutover._

## 2. Sequencing rule

**At every stage, exactly one of {platform, supplier, operating model} changes. Never two.**

_This is the rule the NS&I case is about. A bad plan changes the platform and the operating model in
the same stage "to avoid doing the migration twice" — and then cannot attribute any defect to a
cause, cannot compare parity against a stable baseline, and cannot revert one without reverting the
other._

| Stage  | Platform                              | Supplier               | Operating model                                        | The one variable       | Exit criterion                                                                   |
| ------ | ------------------------------------- | ---------------------- | ------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------- |
| `<S1>` | `<Legacy>`                            | `<Incumbent → new SI>` | `<Unchanged>`                                          | **Supplier**           | `<SI team delivering against the parity harness for 8 weeks with no escalation>` |
| `<S2>` | `<Legacy → Vault, read-only shadow>`  | `<New SI>`             | `<Unchanged>`                                          | **Platform**           | `<§3 parity met for a full accrual, fee and statement cycle>`                    |
| `<S3>` | `<Vault, live for new accounts only>` | `<New SI>`             | `<Unchanged>`                                          | **Platform**           | `<90 days live, defect rate below <threshold>, no B-invariant regression>`       |
| `<S4>` | `<Vault, migrated population>`        | `<New SI>`             | `<Unchanged>`                                          | **Platform**           | `<§7 cutover criteria met, §6 throughput held>`                                  |
| `<S5>` | `<Vault>`                             | `<New SI>`             | `<Servicing model reorganised around the new tooling>` | **Operating model**    | `<Handle time and first-contact resolution back to pre-migration baseline>`      |
| `<S6>` | `<Vault>`                             | `<New SI>`             | `<Unchanged>`                                          | **Platform (removal)** | `<§11 decommissioning complete>`                                                 |

**Integration capability is procured before the stage that needs it, not during it.** `<SI contract
signed <date>, team embedded <n> weeks before S2 begins. If the SI arrives after the stage has
started, the stage does not start.>`

## 3. Behavioural parity

_The evidence that the new platform does the same thing as the old one on the same inputs. A bad
answer shadow-runs for two weeks on a sample of clean accounts and declares parity. The defects live
in the accounts nobody chose: the dormant one with a legacy bonus rate, the one with a back-dated
correction, the one in the closure state with a residual balance._

### 3.1 Shadow-run design

| Field                   | Value                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duration                | `<A full accrual, fee and statement cycle end to end — minimum one complete calendar month including a month-end capitalisation, a statement run and a quarter-end where one falls. Two weeks is not a cycle>`                                                                                                                   |
| Input                   | `<The same production events, replayed into both platforms from the event log, with identical value dates>`                                                                                                                                                                                                                      |
| What is compared        | `<Daily accrual per account, capitalisation, every fee, every posting, closing balance, statement content, and the GL journal in aggregate>`                                                                                                                                                                                     |
| Comparison granularity  | `<Per account, per day, per posting — not per portfolio total. Offsetting errors net to zero at portfolio level>`                                                                                                                                                                                                                |
| Diff tolerance          | **`<Zero. Equality to the minor unit (finance-expert M4, M5).>`** `<Any non-zero diff is a defect with a root cause, not a variance to be explained by rounding. If a diff is genuinely correct — the legacy platform was wrong — it becomes a §3.4 accepted divergence with a named approver and a customer-impact assessment>` |
| Frequency of comparison | `<Daily, automated, results published to the programme dashboard>`                                                                                                                                                                                                                                                               |
| Who runs it             | `<Engineering, with results independently re-derived by <second line / internal audit> on a monthly sample>`                                                                                                                                                                                                                     |

### 3.2 Sample selection

_Do not select randomly and stop. Select for the shapes that break, then add a random sample on top
so you can state a population-level figure._

| Selection                                                    | Count             | Why this shape breaks things                                                  |
| ------------------------------------------------------------ | ----------------- | ----------------------------------------------------------------------------- |
| `<Random stratified by product and balance band>`            | `<50,000>`        | `<Gives a defensible population-level statement>`                             |
| `<Every account on a superseded product version>`            | `<all — 41,000>`  | `<Grandfathered rules are the largest source of undocumented behaviour (B9)>` |
| `<Accounts with a back-dated posting in the last 24 months>` | `<all — 8,900>`   | `<Re-accrual logic differs between platforms>`                                |
| `<Accounts that crossed a rate band in the period>`          | `<all>`           | `<Marginal vs whole-balance banding — the classic bug>`                       |
| `<Dormant, blocked, deceased-notified, closing>`             | `<all>`           | `<Lifecycle states that suppress or continue accrual>`                        |
| `<Accounts with a promotional rate still running>`           | `<all — 112,000>` | `<Per-account expiry dates rarely survive a migration intact>`                |
| `<Joint and fiduciary accounts>`                             | `<all>`           | `<Ownership and SCV aggregation (B1)>`                                        |
| `<Accounts with a negative or zero balance>`                 | `<all>`           | `<Edge cases in sign handling>`                                               |
| `<Accounts with an open complaint, dispute or error case>`   | `<all>`           | `<A migration must not reset a running obligation clock (B11)>`               |
| `<Highest 1,000 balances>`                                   | `<1,000>`         | `<Largest euro impact per defect>`                                            |

### 3.3 Parity result

| Metric                          | Target                                                         | Actual | Evidence                                             |
| ------------------------------- | -------------------------------------------------------------- | ------ | ---------------------------------------------------- |
| Accounts compared               | `<100% of the §3.2 selection>`                                 | `<>`   | `<Run id, date range>`                               |
| Account-days with a zero diff   | `<100%>`                                                       | `<>`   | `<Diff report>`                                      |
| Postings with a zero diff       | `<100%>`                                                       | `<>`   | `<Diff report>`                                      |
| Statement content differences   | `<0 material; formatting differences enumerated and approved>` | `<>`   | `<Statement diff sample, `<n>` reviewed by Conduct>` |
| GL journal aggregate difference | `<0>`                                                          | `<>`   | `<Journal comparison, per account class>`            |
| Open diffs at sign-off          | `<0, or listed in §3.4>`                                       | `<>`   | `<Defect register>`                                  |

### 3.4 Accepted divergences

_Where the new platform is deliberately different — usually because the old one was wrong. Each is a
decision with a customer-impact assessment, not a tolerance._

| #     | Divergence                                                               | Which platform is right | Customer impact                                               | Remediation                                                                                    | Approver                        |
| ----- | ------------------------------------------------------------------------ | ----------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------- |
| `<1>` | `<Legacy accrues on the closure date; the product T&Cs say it does not>` | `<Vault>`               | `<`<n>`customers, average`<EUR x>` less interest at closure>` | `<Apply Vault behaviour prospectively; assess whether historical overpayment requires action>` | `<L. Marchetti + S. Whitfield>` |
| `<2>` | `<Legacy rounds twice on multi-band accrual>`                            | `<Vault>`               | `<Median EUR 0.01/month, `<n>` accounts>`                     | `<Corrective posting or de-minimis decision, recorded either way>`                             | `<M. Duarte>`                   |

**Parity sign-off (a gate, not a milestone):** `<Signed by R. Okonkwo (engineering), M. Duarte
(finance), A. Behnke (second line) and <internal audit observer>. Parity is signed against a named
run id and a date range, never "as at the latest run".>`

## 4. Data migration and its reconciliation

_The reconciliation that must hold at cutover, stated before the first extract is written. A bad
answer reconciles total balance only, which passes while 40,000 accounts have the wrong product
version attached._

### 4.1 Control totals

_Each total is struck on both platforms at the same instant and must match exactly. "Match" means
equal, per currency, in minor units (`finance-expert` M4)._

| Control total                              | Dimension                                                                 | Must match | Tolerance | Owner            |
| ------------------------------------------ | ------------------------------------------------------------------------- | ---------- | --------- | ---------------- |
| Sum of balances                            | Per account class × per currency × per product code × per version         | Exactly    | `<0>`     | `<M. Duarte>`    |
| Account count                              | Per state (active, dormant, blocked, closing, closed-in-retention)        | Exactly    | `<0>`     | `<R. Okonkwo>`   |
| Accrued-but-uncapitalised interest         | Per product, per currency                                                 | Exactly    | `<0>`     | `<M. Duarte>`    |
| Open holds                                 | Count and value                                                           | Exactly    | `<0>`     | `<R. Okonkwo>`   |
| Posting history record count               | Per year, per account class                                               | Exactly    | `<0>`     | `<R. Okonkwo>`   |
| Covered-deposit total (DGS)                | Per scheme, per aggregation key                                           | Exactly    | `<0>`     | `<J. Farrow>`    |
| Open obligation cases with a running clock | Per case type, with remaining clock preserved                             | Exactly    | `<0>`     | `<L. Marchetti>` |
| Standing instructions and mandates         | Count, next due date, amount                                              | Exactly    | `<0>`     | `<R. Okonkwo>`   |
| Identifier continuity                      | Every account and customer identifier maps 1:1 and is not re-issued (B13) | Exactly    | `<0>`     | `<R. Okonkwo>`   |

### 4.2 The cutover reconciliation

_The single statement that must be true before the new platform is opened to customers._

`<At the cutover instant T, for every account class and every currency: Σ(balances on Legacy at T)
= Σ(balances on Vault at T), and the count of accounts, the accrued interest, the open holds and the
posting-history record counts match exactly; and the GL on both sides ties to the same statutory
balance. Any difference, of any size, halts the cutover — this is not a materiality judgement
(finance-expert M9, B3).>`

| Check                                                                | When       | Who runs it               | Who independently verifies             | Halts cutover on failure? |
| -------------------------------------------------------------------- | ---------- | ------------------------- | -------------------------------------- | ------------------------- |
| `<Full control-total set>`                                           | `<T+0h15>` | `<Migration engineering>` | `<Finance>`                            | `<Yes>`                   |
| `<Identifier continuity sample>`                                     | `<T+0h30>` | `<Migration engineering>` | `<Second line>`                        | `<Yes>`                   |
| `<GL tie-out both sides>`                                            | `<T+1h>`   | `<Finance>`               | `<External audit observer if present>` | `<Yes>`                   |
| `<Obligation-clock preservation sample>`                             | `<T+1h>`   | `<Conduct>`               | `<Second line>`                        | `<Yes>`                   |
| `<Reporting extract regeneration for the last reference date (B18)>` | `<T+2h>`   | `<Reporting>`             | `<Finance>`                            | `<Yes>`                   |

**Data quality found in extract is a scope item, not a cutover item.** `<Every defect the extract
reveals is fixed on the source before cutover or explicitly carried with an owner. Fixing data
during cutover destroys the reconciliation.>`

## 5. Dual run

_What runs in parallel, for how long, what it costs, and what has to be reconciled while it does. A
bad answer treats dual run as free insurance; it is a second reconciliation surface and a second
place a customer can be wrong._

| Field                                | Value                                                                                                                                                                                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What runs in parallel                | `<Legacy continues to hold the un-migrated population (corporate, lending) and remains the GL feed for those; Vault holds the migrated retail population>`                                                                                                 |
| Duration                             | `<`<n>` months, ending at S6>`                                                                                                                                                                                                                             |
| Cost                                 | `<Licence `<EUR x>`/month + infrastructure `<EUR y>`/month + `<n>`FTE keeping both current +`<EUR z>`of change delivered twice. Total`<EUR>` — this figure goes to the steering committee monthly, because a dual run with an unmeasured cost never ends>` |
| Reconciliation surface it creates    | `<Two GL feeds; two reporting extracts to consolidate; two screening populations; two statement runs; two incident-classification paths; two sets of reference data that must not diverge (B2)>`                                                           |
| Daily reconciliation during dual run | `<Combined balance across both platforms vs GL; combined customer count vs customer master; combined covered deposits vs DGS base. Any change to reference data applied to both, verified daily>`                                                          |
| Change freeze                        | `<No product change, no rate change with a customer-notice implication and no COA change during the cutover window <T-14d to T+14d>. Exceptions require the §13 approver>`                                                                                 |
| Exit from dual run                   | `<Not a date. It is §11's decommissioning criteria being met>`                                                                                                                                                                                             |

## 6. Cutover as a throughput event

**A cutover is a queueing problem.** _State the arrival rate, the drain rate, the queue depth over
time, the point at which the queue cannot be drained inside the binding servicing obligation, and
the trigger that fires before you reach it (B17). A bad answer gives a cutover runbook with times
against tasks and says nothing about what happens to the contact volume on the Monday._

### 6.1 Assumptions

| Assumption                                | Value                                                                                                                                                                        | Basis                                                                             | Owner                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------- |
| Baseline inbound contacts, normal weekday | `<12,000>`                                                                                                                                                                   | `<12-month actual>`                                                               | `<C. Nakamura>`             |
| Post-cutover multiplier, day 1            | `<3.2×>`                                                                                                                                                                     | `<Prior phase-1 migration actual (2.9×) plus 10% for the larger population>`      | `<C. Nakamura>`             |
| Decay profile                             | `<3.2× → 2.5× → 2.0× → 1.6× → 1.25× → baseline by day 8>`                                                                                                                    | `<Phase-1 actual>`                                                                | `<C. Nakamura>`             |
| Handled contacts per agent-hour           | `<14>`                                                                                                                                                                       | `<Actual, adjusted −15% for new-tooling unfamiliarity>`                           | `<C. Nakamura>`             |
| Surge agents available                    | `<220 across `<n>`sites and`<n>` outsourced seats>`                                                                                                                          | `<Contracted, confirmed <date>>`                                                  | `<C. Nakamura>`             |
| Surge drain capacity, weekday             | `<24,600 contacts/day>`                                                                                                                                                      | `<220 × 14 × 8>`                                                                  | `<C. Nakamura>`             |
| Surge drain capacity, weekend             | `<4,500 contacts/day>`                                                                                                                                                       | `<Reduced rota>`                                                                  | `<C. Nakamura>`             |
| Binding servicing obligation              | `<The shortest customer clock in `REGULATORY-OBLIGATION-MATRIX.md` — error resolution and complaint acknowledgement. Take the number from the rule text; do not assume one>` | `<Legal>`                                                                         | `<L. Marchetti>`            |
| Reversion trigger threshold               | `<Queue depth > 3.0 days of work at the observed drain rate, measured at end of day>`                                                                                        | `<Chosen so the queue can still be cleared inside the binding clock with margin>` | `<C. Nakamura + A. Behnke>` |

### 6.2 Planned case

_Cutover Friday 18:00, customer channels reopen Monday 06:00. Numbers are worked so the reader sees
the grain; recompute for your own population._

| Day                 | Arrivals   | Drain capacity | Queue at end of day | Days of work in queue | Oldest item age | Trigger state           |
| ------------------- | ---------- | -------------- | ------------------- | --------------------- | --------------- | ----------------------- |
| `<Sat/Sun (T+0)>`   | `<6,000>`  | `<4,000>`      | `<2,000>`           | `<0.4>`               | `<<1 day>`      | `<Clear>`               |
| `<Mon (T+1)>`       | `<38,000>` | `<24,600>`     | `<15,400>`          | `<0.6>`               | `<<1 day>`      | `<Clear>`               |
| `<Tue (T+2)>`       | `<30,000>` | `<24,600>`     | `<20,800>`          | `<0.8>`               | `<1 day>`       | `<Clear>`               |
| `<Wed (T+3)>`       | `<24,000>` | `<24,600>`     | `<20,200>`          | `<0.8>`               | `<1 day>`       | `<Clear — peak passed>` |
| `<Thu (T+4)>`       | `<19,000>` | `<24,600>`     | `<14,600>`          | `<0.6>`               | `<1 day>`       | `<Clear>`               |
| `<Fri (T+5)>`       | `<15,000>` | `<24,600>`     | `<5,000>`           | `<0.2>`               | `<<1 day>`      | `<Clear>`               |
| `<Sat/Sun (T+6/7)>` | `<6,000>`  | `<9,000>`      | `<2,000>`           | `<0.1>`               | `<<1 day>`      | `<Clear>`               |
| `<Mon (T+8)>`       | `<13,000>` | `<24,600>`     | `<0>`               | `<0>`                 | `<n/a>`         | `<Steady state>`        |

**Reading:** _the queue peaks at T+2 and turns at T+3. Peak depth is under one day of work, so no
customer clock is threatened. The plan holds because drain capacity exceeds day-1 arrivals by a
margin — that margin is the plan._

### 6.3 Adverse case — drain 40% below plan

_Run this before the go/no-go. The documented failure mode is not a wrong balance; it is a queue
that grows faster than it drains and does not turn._

| Day                 | Arrivals   | Drain capacity | Queue at end of day | Days of work in queue | Trigger state                          |
| ------------------- | ---------- | -------------- | ------------------- | --------------------- | -------------------------------------- |
| `<Sat/Sun (T+0)>`   | `<6,000>`  | `<3,000>`      | `<3,000>`           | `<0.2>`               | `<Clear>`                              |
| `<Mon (T+1)>`       | `<38,000>` | `<14,800>`     | `<26,200>`          | `<1.8>`               | `<Clear>`                              |
| `<Tue (T+2)>`       | `<30,000>` | `<14,800>`     | `<41,400>`          | `<2.8>`               | `<Warning>`                            |
| `<Wed (T+3)>`       | `<24,000>` | `<14,800>`     | `<50,600>`          | `<3.4>`               | **`<TRIGGER — §8 decision required>`** |
| `<Thu (T+4)>`       | `<19,000>` | `<14,800>`     | `<54,800>`          | `<3.7>`               | `<Breached>`                           |
| `<Fri (T+5)>`       | `<15,000>` | `<14,800>`     | `<55,000>`          | `<3.7>`               | `<Breached — queue still growing>`     |
| `<Sat/Sun (T+6/7)>` | `<6,000>`  | `<5,400>`      | `<55,600>`          | `<3.8>`               | `<Breached>`                           |
| `<Mon (T+8)>`       | `<13,000>` | `<14,800>`     | `<53,800>`          | `<3.6>`               | `<Net drain only ~2,800/day>`          |

**The unrecoverable point.** _`<From T+8 the net drain is arrivals minus capacity, ~2,800/day against
a 53,800 queue: roughly 20 working days to clear, before any weekend regrowth, and that assumes no
further deterioration. The queue is therefore unrecoverable inside the binding servicing obligation
from approximately T+3, which is why the trigger is set at 3.0 days of work and evaluated at the end
of every day — not at the end of the week. Adding agents after T+3 does not help fast enough:
recruitment and training lead time is `<n>` weeks, and new agents reduce the handled-per-hour rate
before they raise it.>`_

**Exception paths are load-tested, not just the happy path.** `<The failure modes that produce
contacts are: failed payment retries, statement gaps, lost standing instructions, card
authorisations declined against a stale balance, and the migrated-account login journey. Each is
load-tested at `<n>`× expected volume before cutover; results at `<ref>`.>`

## 7. Cutover criteria

_Each criterion is measurable and has a number. A bad answer includes "business is comfortable"._

| #   | Criterion                                | Measurement                                                                       | Go threshold                               | Actual | Go / No-go | Owner            |
| --- | ---------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------ | ------ | ---------- | ---------------- |
| 1   | Parity signed                            | §3.3 all targets met against a named run id                                       | `<Yes>`                                    | `<>`   | `<>`       | `<R. Okonkwo>`   |
| 2   | Control totals reconcile in rehearsal    | §4.1 full set, on a full-volume dress rehearsal                                   | `<All exact>`                              | `<>`   | `<>`       | `<M. Duarte>`    |
| 3   | Dress rehearsal completed at full volume | End-to-end, production-sized data, timed                                          | `<≥2 rehearsals, last one clean>`          | `<>`   | `<>`       | `<D. Ferreira>`  |
| 4   | Migration window fits                    | Rehearsal elapsed time vs available window                                        | `<≤60% of the window>`                     | `<>`   | `<>`       | `<R. Okonkwo>`   |
| 5   | Servicing capacity confirmed             | Agents rostered and confirmed, not planned                                        | `<≥220 confirmed>`                         | `<>`   | `<>`       | `<C. Nakamura>`  |
| 6   | Exception paths load-tested              | §6.3 list, each at `<n>`× expected                                                | `<All pass>`                               | `<>`   | `<>`       | `<R. Okonkwo>`   |
| 7   | Reversion rehearsed                      | §8 executed end-to-end at full volume, timed                                      | `<Completed within its time budget>`       | `<>`   | `<>`       | `<R. Okonkwo>`   |
| 8   | Obligation clocks preserved              | §4.1 sample, remaining clock preserved                                            | `<100%>`                                   | `<>`   | `<>`       | `<L. Marchetti>` |
| 9   | Reporting reproducible post-migration    | Re-run the last reference date on the new platform (B18)                          | `<Reproduces exactly>`                     | `<>`   | `<>`       | `<J. Farrow>`    |
| 10  | Open defects                             | Severity 1 and 2 open against the migrated scope                                  | `<0 sev-1, ≤`<n>` sev-2 with workarounds>` | `<>`   | `<>`       | `<R. Okonkwo>`   |
| 11  | Screening continuity                     | Migrated population screened on the new platform before channels open (B12)       | `<100% of book>`                           | `<>`   | `<>`       | `<P. Adeyemi>`   |
| 12  | Intraday liquidity visibility            | Per-entity, per-currency, per-system positions available on the new platform (B7) | `<Live and reconciled>`                    | `<>`   | `<>`       | `<M. Duarte>`    |
| 13  | Supervisor informed                      | §10 pack shared, questions answered                                               | `<Yes>`                                    | `<>`   | `<>`       | `<S. Whitfield>` |
| 14  | No competing change                      | §5 freeze in effect, exceptions listed and approved                               | `<Yes>`                                    | `<>`   | `<>`       | `<D. Ferreira>`  |

## 8. Reversion decision table

_What reverts, who decides, how long they have, and — the part usually missing — **what cannot
revert**. A reversion plan that has never been executed is a document (B15's lesson applied to
cutover)._

| Trigger                                                                                | Detected by                          | Decision owner              | Decision time budget | Execution time budget                                                        | What reverts                                                                          | What cannot revert                                                                                                                                         |
| -------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------- | -------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<Control totals do not reconcile at T+1h>`                                            | `<§4.2 checks>`                      | `<M. Duarte + R. Okonkwo>`  | `<30 minutes>`       | `<2 hours — channels have not reopened>`                                     | `<Everything; Legacy resumes as record>`                                              | `<Nothing — pre-channel-open reversion is clean>`                                                                                                          |
| `<Queue > 3.0 days of work at end of day (§6.1)>`                                      | `<Servicing dashboard, end of day>`  | `<C. Nakamura + A. Behnke>` | `<2 hours>`          | `<n/a — this triggers surge and channel throttling, not platform reversion>` | `<Nothing platform-side>`                                                             | `<n/a>`                                                                                                                                                    |
| `<Sev-1 correctness defect affecting >`<n>` accounts, discovered after channels open>` | `<Monitoring + servicing>`           | `<S. Whitfield>`            | `<4 hours>`          | `<`<n>` hours>`                                                              | `<Balances and postings restored from the T snapshot plus a replay of post-T events>` | `<Customer-visible transactions already executed on the new platform; payments already settled; statements already delivered; notifications already sent>` |
| `<Payment path failure, outbound unavailable >`<n>` minutes>`                          | `<`payments_availability` monitor>`  | `<R. Okonkwo>`              | `<30 minutes>`       | `<Per the payments runbook>`                                                 | `<Payment routing reverts independently of the ledger>`                               | `<In-flight instructions — must be reconciled item by item (B13)>`                                                                                         |
| `<Reporting extract cannot be produced for the next reference date>`                   | `<Reporting rehearsal post-cutover>` | `<J. Farrow>`               | `<1 business day>`   | `<n/a — remediate forward>`                                                  | `<Nothing>`                                                                           | `<n/a; but a missed submission is its own reportable event>`                                                                                               |

**The point of no return.** `<T + `<n>` hours, defined as the moment the first customer-initiated
transaction settles externally on the new platform. Before it, reversion is a restore. After it,
reversion is a reconciliation exercise across two platforms and an external rail, and its cost and
customer impact must be assessed against continuing forward. State which side of the line you are on
in every incident update.>`

**Reversion rehearsal:** `<Executed <date> at full volume; measured elapsed time <n>h<m>m against a
budget of <n>h. What did not work: <finding>, remediated <ref>. An unrehearsed reversion is not a
control and criterion 7 does not pass on a desk-check.>`

## 9. Customer impact and communications

_What customers experience, when they are told, and what the bank does for those it gets wrong. A
bad answer is a single "we're upgrading our systems" email two days before._

| Item                                       | Plan                                                                                                                                                                                                                               |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service interruption                       | `<Channels unavailable Fri 18:00 – Mon 06:00. Card authorisations continue on stand-in with a `<EUR x>` limit. Instant credits received during the window are queued and value-dated correctly on reopening>`                      |
| Notification schedule                      | `<T−28d general; T−7d specific with dates and what to do; T−1d reminder; T+0 status page live; T+1 confirmation>`                                                                                                                  |
| Accessibility and vulnerability            | `<Alternative channel for customers flagged as vulnerable; branch staffing increased; no digital-only path for a service that had a non-digital path before>`                                                                      |
| What changes for the customer              | `<Enumerate: statement format, app login, reference numbers (must not change — B13), direct debit references, IBAN (must not change)>`                                                                                             |
| Complaints and redress                     | `<Dedicated queue with the shortest clock; presumption in favour of the customer for migration-caused detriment up to `<EUR x>`without investigation; root-cause tagging`MIG-2026` on every case so the population is enumerable>` |
| Detriment identification                   | `<Proactive: run the §3.2 selection against actual post-cutover behaviour and identify affected customers rather than waiting for complaints>`                                                                                     |
| Regulatory notification of customer impact | `<Threshold agreed with the supervisor in advance: `<criteria>`. The decision is pre-made so the clock is not spent deciding (B4)>`                                                                                                |

## 10. Supervisory evidence pack

_What a supervisor will ask for, prepared in advance. Assembling it after the question arrives is the
signal that generates more questions._

| Item                                                                                                           | Where it lives | Owner           | Prepared by |
| -------------------------------------------------------------------------------------------------------------- | -------------- | --------------- | ----------- |
| Parity evidence: methodology, sample rationale, results, accepted divergences (§3)                             | `<`<path>`>`   | `<R. Okonkwo>`  | `<T−30d>`   |
| Cutover reconciliation design and rehearsal results (§4)                                                       | `<`<path>`>`   | `<M. Duarte>`   | `<T−30d>`   |
| Throughput model with assumptions, sources and the adverse case (§6)                                           | `<`<path>`>`   | `<C. Nakamura>` | `<T−30d>`   |
| Reversion plan and the timed rehearsal record (§8)                                                             | `<`<path>`>`   | `<R. Okonkwo>`  | `<T−21d>`   |
| Impact tolerance assessment for the affected important business services (B16)                                 | `<`<path>`>`   | `<A. Behnke>`   | `<T−30d>`   |
| Third-party arrangements: register-of-information entries for the new platform and SI, and the exit test (B15) | `<`<path>`>`   | `<A. Behnke>`   | `<T−45d>`   |
| Reconstructability evidence: SCV/resolution-format extract from the new platform, with elapsed time (B1)       | `<`<path>`>`   | `<R. Okonkwo>`  | `<T−14d>`   |
| Reporting continuity: reproduction of a past reference date on the new platform (B18)                          | `<`<path>`>`   | `<J. Farrow>`   | `<T−14d>`   |
| Decommissioning plan with funding and dates (§11)                                                              | `<`<path>`>`   | `<D. Ferreira>` | `<T−60d>`   |

**Standing question to rehearse:** _"Show me how you know a customer's balance on the new platform is
the same as it was on the old one, for a customer you did not choose."_ `<Answer: §3.2 selection
methodology plus a live demonstration on an examiner-nominated account.>`

## 11. Decommissioning — the success metric

**The migration is not finished when the new platform is live. It is finished when the old one is
gone.** _Decommissioning has its own funding, its own dates and its own governance in this document
because a decommissioning that lives in the "benefits realisation" section never happens, and the
institution ends up paying for two platforms and reconciling between them indefinitely. The
documented success case is measured in applications **decommissioned**, not applications migrated._

| Field                             | Value                                                                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Funding                           | `<EUR `<x>` ring-fenced in the programme budget, released only for decommissioning work and not reallocatable to delivery scope without steering-committee approval>`                                                                       |
| Owner                             | `<D. Ferreira until S6; then <named permanent owner> — decommissioning must not be orphaned when the programme closes>`                                                                                                                     |
| Governance                        | `<Monthly to the steering committee with a single number: applications and interfaces decommissioned vs plan. Reported alongside dual-run cost (§5)>`                                                                                       |
| Definition of decommissioned      | `<Powered off, contract terminated or scoped down, data extracted to the archive, access revoked, register-of-information entry closed, and the licence or support cost removed from the run-rate. "No longer used" is not decommissioned>` |
| Archive obligation                | `<Retention-period data extracted to `<archive>` in a format readable without the vendor's software, with a tested restore. If you cannot read the archive without the platform, you have not decommissioned it (B1)>`                      |
| Reporting continuity from archive | `<A past reference date must remain reproducible after decommissioning (B18) — either from the archive or from the new platform's migrated history. Test this before shutdown, not after>`                                                  |

| Milestone                                | Target date | Actual | Applications / interfaces removed | Run-rate removed | Status |
| ---------------------------------------- | ----------- | ------ | --------------------------------- | ---------------- | ------ |
| `<Interfaces cut over>`                  | `<T+60d>`   | `<>`   | `<12>`                            | `<EUR `<x>`/mo>` | `<>`   |
| `<Batch jobs retired>`                   | `<T+90d>`   | `<>`   | `<41>`                            | `<EUR `<x>`/mo>` | `<>`   |
| `<Archive extracted and restore-tested>` | `<T+120d>`  | `<>`   | `<n/a>`                           | `<n/a>`          | `<>`   |
| `<Legacy powered off>`                   | `<T+150d>`  | `<>`   | `<1 platform>`                    | `<EUR `<x>`/mo>` | `<>`   |
| `<Contract terminated / scoped down>`    | `<T+180d>`  | `<>`   | `<n/a>`                           | `<EUR `<x>`/yr>` | `<>`   |

**Escalation rule:** `<If any milestone slips by more than 30 days, it goes to the board risk
committee with the dual-run cost to date. A slipping decommissioning plan is the leading indicator
of a migration that will not finish.>`

## 12. Stabilisation and lessons

| Item                                 | Plan                                                                                                                                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hypercare                            | `<T+0 to T+`<n>` days: daily status pack, dedicated incident bridge, servicing dashboard reviewed at 09:00 and 17:00 against §6 thresholds>`                                                                                              |
| Exit from hypercare                  | `<Criteria, not a date: contact volume at baseline for 5 consecutive days, sev-1 count zero for 10 days, queue at steady state, reconciliations clean for 10 consecutive days>`                                                           |
| Post-implementation review           | `<At T+`<n>` days, covering: parity defects that reached production and why the §3.2 selection missed them; throughput actual vs §6 plan; reversion readiness as assessed at the time vs as rehearsed; and the decommissioning position>` |
| What goes into the next stage's plan | `<The measured multiplier, the measured drain rate and the measured reversion time replace the estimates in the next phase's §6.1 — a second migration that reuses the first one's estimates has learned nothing>`                        |

## 13. Sign-off

| Role                     | Name             | Signed | Date  | What this signature means                                                                                             |
| ------------------------ | ---------------- | ------ | ----- | --------------------------------------------------------------------------------------------------------------------- |
| Programme owner          | `<D. Ferreira>`  | `< >`  | `< >` | `<The plan is executable as written and the §7 criteria are measured, not asserted>`                                  |
| Engineering owner        | `<R. Okonkwo>`   | `< >`  | `< >` | `<Parity (§3), reconciliation (§4) and reversion (§8) are built, rehearsed and timed>`                                |
| Servicing owner          | `<C. Nakamura>`  | `< >`  | `< >` | `<The §6 drain capacity is rostered and confirmed, and the adverse case has been walked through with the site leads>` |
| Finance owner            | `<M. Duarte>`    | `< >`  | `< >` | `<The control totals and the GL tie-out are correct and sufficient>`                                                  |
| Risk owner (second line) | `<A. Behnke>`    | `< >`  | `< >` | `<The reversion trigger and the impact-tolerance assessment are accepted; residual risks are recorded>`               |
| Accountable person       | `<S. Whitfield>` | `< >`  | `< >` | `<Authorises the cutover and holds the §8 decision on a post-channel-open reversion>`                                 |

**An unfilled field in this plan is an unmodelled failure mode. In §6 in particular, a blank is a
number nobody has estimated — which means the queue depth on the Monday is unknown, and an unknown
queue depth is the documented way this goes wrong.**
