# Product definition — `<SAV-EUR-INSTANT-01>` v`<1.0>`

> Copy to `PRODUCT-<code>-v<n>.md`. This is **the** definition of the product (B9): one versioned,
> testable place, from which behaviour can be reproduced against a historical balance. If a rule in
> here disagrees with the core's parameter table, the core is wrong and that is a defect ticket, not
> a documentation update.
>
> **The test of this document.** Hand it, a starting balance and a date range to someone who has
> never seen the system. They must produce the same accrual, to the minor unit, as production did.
> If they cannot, the missing rule is undocumented behaviour — the largest work package in any
> migration.
>
> Money mechanics are `finance-expert`'s: minor units and ISO 4217 (M4), declared rounding and
> total-preserving allocation (M5), double entry (M2), immutability (M3). Cite them; do not restate
> them. Every rate, band, fee and threshold below is **date-versioned reference data with a named
> owner (B2)**; a number written into code instead of the parameter store is a defect regardless of
> test coverage.

## 1. Identity and versioning

_The product's code, its version, the window this version governs, and what it replaced. A bad
answer omits `effective_to` on a superseded version, which makes it impossible to say which rules
applied to a balance on a past date — the exact thing this artifact exists to answer._

| Field                                      | Value                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| Product code                               | `<SAV-EUR-INSTANT-01>`                                                         |
| Product name (customer-facing)             | `<Harbour Instant Saver>`                                                      |
| Version                                    | `<1.0>`                                                                        |
| `effective_from`                           | `<2026-10-01T00:00:00 Europe/Luxembourg>`                                      |
| `effective_to`                             | `<open — set on supersession, never left open on an inactive version>`         |
| Supersedes                                 | `<none. If a prior version: SAV-EUR-INSTANT-01 v0.9, effective_to 2026-09-30>` |
| Legal entity                               | `<Harbour Bank Europe SA (LU)>`                                                |
| Currency                                   | `<EUR>` (ISO 4217; minor unit 2 — `finance-expert` M4)                         |
| Implementing artifact                      | `<products/sav_eur_instant/v1_0.py`, commit `<sha>`>`                          |
| Spec this derives from                     | `<BANK-SERVICE-SPEC.md v1.2 §1.6>`                                             |
| Product owner                              | `<T. Halloran, Deposits Product>`                                              |
| Approved by                                | `<Product Governance Committee, PGC-2026-19, 2026-09-05>`                      |
| Reference-data owner (rates, fees, limits) | `<Treasury Ops, four-eyes change control (B2)>`                                |
| Status                                     | `<draft \| approved \| live \| closed to new business \| withdrawn>`           |

**Versioning rule.** _A change to any rule in §3, §4, §5 or §7 is a new version with a new
`effective_from`, not an edit. A historical balance is evaluated against the version whose window
contains the value date. Editing a live version in place destroys reproducibility (B9, B18)._

## 2. Eligibility and limits

_Who may hold it, in what quantity, and what is enforced where. A bad answer states eligibility in
marketing terms ("for UK and EU residents") without naming the hard rule that refuses an application
— and without saying whether the check is at opening only or continuous._

| Rule                    | Value                                                        | Enforced where              | Checked at opening / continuously             | Consequence on breach                                             |
| ----------------------- | ------------------------------------------------------------ | --------------------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| Customer type           | `<Natural person, sole or joint (max 2)>`                    | `<Onboarding>`              | `<Opening>`                                   | `<Application refused>`                                           |
| Residency               | `<DE, NL, IE, LU. ES excluded — not passported (spec §1.1)>` | `<Onboarding rule engine>`  | `<Both — a residency change triggers review>` | `<Refuse; existing account → closure path §6>`                    |
| Minimum age             | `<18>`                                                       | `<Onboarding>`              | `<Opening>`                                   | `<Refused>`                                                       |
| Minimum opening balance | `<EUR 1.00>`                                                 | `<Core>`                    | `<Opening>`                                   | `<Account not activated>`                                         |
| Maximum balance         | `<EUR 500,000.00>`                                           | `<Core, at posting time>`   | `<Continuous>`                                | `<Credit refused and returned; not clamped (finance-expert M12)>` |
| Accounts per customer   | `<1>`                                                        | `<Onboarding>`              | `<Opening>`                                   | `<Refused>`                                                       |
| CDD completion          | `<Full CDD before first credit>`                             | `<Onboarding + core block>` | `<Opening>`                                   | `<Account opened in restricted state; no credit accepted>`        |

## 3. Interest specification

_The single most-copied and most-mis-implemented section in banking. Every field below has caused a
production incident somewhere. A bad answer gives an annual rate and a frequency and stops._

### 3.1 Accrual mechanics

| Field                                | Value                                                                                                                                | Note                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Accrual basis                        | `<Daily, on the end-of-day cleared balance>`                                                                                         | `<State cleared vs available vs ledger balance explicitly — they differ (§5)>`                                       |
| Day count convention                 | `<Actual/365 (fixed)>`                                                                                                               | `<Not "365" — name the convention. Actual/365F, Actual/360 and Actual/Actual give different answers in a leap year>` |
| Leap-year treatment                  | `<366 accrual days in 2028; denominator stays 365 under Actual/365F>`                                                                | `<Write the answer, not the convention name alone>`                                                                  |
| Accrual frequency                    | `<Daily posting (B10)>`                                                                                                              | `<Not "calculated daily, posted monthly" — that is a month-end calculation wearing a daily label>`                   |
| Accrual account                      | `<Interest payable (liability), per `finance-expert` M2 — see §8>`                                                                   | `<Accrued interest is a liability from day 1, not at capitalisation>`                                                |
| Capitalisation frequency             | `<Monthly, on the last calendar day, value-dated that day>`                                                                          | `<State the value date, not just "monthly">`                                                                         |
| Capitalisation on a non-business day | `<Value date is the calendar day; the posting may run on the next business day with the original value date (`finance-expert` M10)>` | `<Booking date ≠ value date ≠ accounting period>`                                                                    |
| Balance used                         | `<End-of-day cleared balance after all value-dated postings for that date>`                                                          | `<Back-dated postings re-accrue — see §3.6>`                                                                         |
| First day / last day                 | `<Accrues on the credit value date; does not accrue on the debit value date>`                                                        | `<The classic off-by-one. State it and test it>`                                                                     |
| Interest on closure                  | `<Accrued interest to and including the day before closure, capitalised at closure>`                                                 | `<§6>`                                                                                                               |

### 3.2 Rate structure — bands

_Fill the table, then answer the question below it. **Whether bands are marginal or whole-balance is
the single most common interest bug in retail banking** and the two produce different numbers on
every balance above the first band. A bad answer leaves it implied by the table layout._

| Band | From (inclusive)         | To (inclusive)            | Gross annual rate | Parameter id                |
| ---- | ------------------------ | ------------------------- | ----------------- | --------------------------- |
| 1    | `<EUR 0.01>`             | `<EUR 10,000.00>`         | `<2.750%>`        | `<rate.sav_eur_instant.b1>` |
| 2    | `<EUR 10,000.01>`        | `<EUR 50,000.00>`         | `<2.250%>`        | `<rate.sav_eur_instant.b2>` |
| 3    | `<EUR 50,000.01>`        | `<EUR 500,000.00>`        | `<1.000%>`        | `<rate.sav_eur_instant.b3>` |
| 4    | `<above EUR 500,000.00>` | `<n/a — balance cap, §2>` | `<n/a>`           | `<n/a>`                     |

**Banding method — answer explicitly, do not infer:**

`<MARGINAL (tiered). Each portion of the balance earns its own band's rate. A balance of
EUR 60,000.00 earns 2.750% on the first 10,000.00, 2.250% on the next 40,000.00 and 1.000% on the
last 10,000.00.>`

_The alternative, which must be written out if it is what you mean:_ `<WHOLE-BALANCE (cliff). The
entire balance earns the rate of the band it falls in. A balance of EUR 60,000.00 earns 1.000% on
all of it, and crossing EUR 50,000.00 by one cent reduces the interest paid. If this is the design,
state whether the cliff is disclosed in §9 and whether a "best rate" protection applies.>`

**Rate reference and repricing:**

| Field                           | Value                                                                                                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rate type                       | `<Administered (bank-set), not index-linked. If index-linked: name the index, its source, the fixing time, the spread, the reset frequency and the fallback if the index is unpublished>` |
| Rate change authority           | `<Treasury Ops proposal → ALCO approval → reference-data change under four-eyes (B2)>`                                                                                                    |
| Rate change notice to customers | `<`<period from the applicable rule and the T&Cs — record the citation; do not assume a number>`. Release gate: an effective date inside the notice window fails the deploy (B11)>`       |
| Effective-date semantics        | `<A rate change takes effect on the stated value date and applies to accrual for that date onward. It is never applied retroactively without a restatement (B18)>`                        |

### 3.3 Promotional and bonus rates

_Every promotional rate needs an end. A bad answer sets the bonus with no expiry mechanism, and the
bank pays it for years to a population nobody can enumerate._

| Field                  | Value                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Bonus rate             | `<+0.500% on the whole balance>`                                                                                                   |
| Eligibility            | `<New customers only, first account, opened between `<2026-10-01>`and`<2026-12-31>`>`                                              |
| Duration               | `<12 months from the account's activation date>`                                                                                   |
| Expiry mechanism       | `<Per-account `bonus_expiry_date` set at activation; accrual reads it. NOT a global campaign flag>`                                |
| What happens at expiry | `<Rate drops to the §3.2 schedule on the expiry date. Customer notified `<n>` days before, evidence per B11>`                      |
| Reversal / clawback    | `<None. If any: state the trigger, the calculation and the posting (finance-expert M3 — a clawback is a reversal, never an edit)>` |
| Enumeration test       | `<`test_bonus_population_is_enumerable` — the set of accounts still receiving a bonus must be queryable at any date>`              |

### 3.4 Negative and zero rates

_Not hypothetical: a euro-denominated product whose accrual engine cannot represent a negative rate
has a latent defect, and the near-zero-rate methodology used in prudential shock calculations was
recalibrated with effect from 1 Jan 2026. A bad answer says "rates can't go negative"._

| Field                                          | Value                                                                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can the configured rate be negative?           | `<Yes — the parameter type is a signed decimal; the accrual engine handles sign>`                                                                                                   |
| Behaviour at a negative rate                   | `<Accrual is a debit to the customer: interest receivable from the customer, posted daily, capitalised monthly. Cannot take the balance below zero — see §5 overdraft interaction>` |
| Floor applied to the customer rate             | `<0.000% for retail under `<policy ref>`; the floor is reference data, not a code constant (B2)>`                                                                                   |
| Zero-rate behaviour                            | `<No posting generated for a zero accrual; the accrual record still exists with amount 0 so completeness checks pass (B10)>`                                                        |
| Disclosure if a negative rate could be applied | `<`<per §9 and the conduct rule — record the citation>`>`                                                                                                                           |

### 3.5 Rounding and residue

_Cite `finance-expert` M5. A bad answer says "we round to 2 decimals" without saying **where** in the
chain, and rounds twice._

| Field                         | Value                                                                                                                                                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accrual computation precision | `<Decimal, 10 decimal places, no intermediate rounding>`                                                                                                                                                                                        |
| Rounding point                | `<Once, at the daily accrual posting: half-up to 2 decimal places (EUR minor unit)>`                                                                                                                                                            |
| Direction                     | `<Half-up. State it; banker's rounding gives different totals>`                                                                                                                                                                                 |
| Residue treatment             | `<The rounding difference between the unrounded daily accrual and the posted amount is carried forward in an unrounded accrual carry field, so a month of accruals sums to the mathematically correct total ± one minor unit. Never discarded>` |
| Capitalisation                | `<Sum of posted daily accruals. No second rounding at capitalisation (M5 — rounding twice manufactures money)>`                                                                                                                                 |
| Allocation across bands       | `<Per-band accrual computed unrounded, summed, then rounded once. The parts sum exactly to the whole (M5)>`                                                                                                                                     |

### 3.6 Back-dated postings and re-accrual

_What happens when a transaction arrives with a past value date. A bad answer ignores it, which
silently makes the historical balance and the accrual disagree._

**Rule:** `<A posting with a value date in a prior period triggers re-accrual from that value date to
the current date. The correction is posted as a separate adjustment accrual on the current booking
date with the original value date recorded; prior daily postings are never edited (finance-expert
M3, M10). If the affected period is closed, the adjustment posts to the open period. Adjustments
above `<EUR 50.00>` generate a customer notification.>`

## 4. Fee schedule

_Every fee, its trigger, the amount or formula, and whether it can be waived or refunded. A bad
answer lists fee names and amounts with no trigger, so nobody can say when the fee actually fires.
Fees are first-class postings, never netted into principal (`finance-expert` M16)._

| Fee                                   | Trigger (exact event)                                            | Amount or formula                                                                                                                     | Waiver conditions                                                                       | Refundable?                                  | Parameter id            |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------- |
| `<Account maintenance>`               | `<None — no maintenance fee on this product>`                    | `<EUR 0.00>`                                                                                                                          | `<n/a>`                                                                                 | `<n/a>`                                      | `<n/a>`                 |
| `<Outbound instant transfer>`         | `<Instruction accepted for an outbound instant credit transfer>` | `<EUR 0.00 — charge parity with the equivalent non-instant transfer is a legal constraint where the instant-payments regime applies>` | `<n/a>`                                                                                 | `<n/a>`                                      | `<fee.sav.instant_out>` |
| `<Duplicate statement (paper)>`       | `<Customer requests a statement for a period already delivered>` | `<EUR 5.00 per statement>`                                                                                                            | `<Waived where the request follows a bank error, or for a customer flagged vulnerable>` | `<Yes, within 60 days, on complaint upheld>` | `<fee.sav.dup_stmt>`    |
| `<Non-EUR inbound credit conversion>` | `<Credit arrives in a currency other than EUR>`                  | `<`<spread>` applied at conversion, booked as its own posting (finance-expert M6, M16)>`                                              | `<None>`                                                                                | `<No>`                                       | `<fee.sav.fx_spread>`   |

**Fee posting rule.** _A fee is charged only if the resulting balance stays ≥ 0 unless §5 permits
otherwise; a fee that would take the balance negative is deferred and retried per `<policy>`, and
the deferral is visible to servicing. Never charge a fee by creating an unauthorised overdraft
silently._

## 5. Balance and availability rules

_Which balance the customer sees, which one accrues, which one a debit is authorised against — and
the holds that separate them. A bad answer uses one word, "balance", for all three._

| Balance           | Definition                                                | Used for                                                                                 |
| ----------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Ledger balance    | `<Sum of all postings with value date ≤ today>`           | `<Accrual (§3.1), statements, regulatory reporting>`                                     |
| Available balance | `<Ledger balance − active holds − unavailable funds>`     | `<Authorising a debit>`                                                                  |
| Cleared balance   | `<Ledger balance − funds within the availability window>` | `<Accrual basis where the product accrues on cleared funds — state which one §3.1 uses>` |

| Rule                                                                 | Value                                                                                                                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Funds availability — inbound instant credit                          | `<Immediate; accrues from the value date>`                                                                                                                                                                    |
| Funds availability — inbound standard credit                         | `<Immediate on settlement; accrues from the value date>`                                                                                                                                                      |
| Funds availability — inbound direct-debit-style or reversible credit | `<Hold for `<n>` business days; accrues from value date but is not available (finance-expert M13 — the hold is a posting, not a flag)>`                                                                       |
| Hold expiry                                                          | `<Automatic release at `<time>` on expiry; explicit release on reversal>`                                                                                                                                     |
| Overdraft                                                            | `<Not permitted. A debit exceeding the available balance is refused, never clamped (finance-expert M12)>`                                                                                                     |
| Negative balance possible?                                           | `<Only by exception: a reversal of a settled credit after withdrawal. Handled by `<process>`; no interest charged; treated as a debt, not an overdraft facility>`                                             |
| Dormancy                                                             | `<No activity for `<period>`→ dormant state: accrual continues, statement obligation continues, outbound instruction requires re-verification. Escheatment per`<jurisdiction rule>`, owner `<L. Marchetti>`>` |

## 6. Lifecycle and permitted transitions

_Every state and every legal transition. A bad answer draws a happy path and omits the states that
generate obligations — deceased, blocked, dormant, closed-with-residual-balance._

| From                  | To                    | Trigger                                                      | Side effects                                                                                                                                                |
| --------------------- | --------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<application>`       | `<restricted>`        | `<Application accepted, CDD incomplete>`                     | `<No credits accepted>`                                                                                                                                     |
| `<restricted>`        | `<active>`            | `<CDD complete>`                                             | `<Credits accepted; accrual starts on first credit value date>`                                                                                             |
| `<active>`            | `<dormant>`           | `<No customer-initiated activity for `<period>`>`            | `<Flag set; accrual and statements continue (§5)>`                                                                                                          |
| `<active \| dormant>` | `<blocked>`           | `<Sanctions hit confirmed, court order, fraud hold>`         | `<All debits refused; accrual continues; case record created; notification rules per `<legal>`>`                                                            |
| `<active \| dormant>` | `<deceased-notified>` | `<Death notification received>`                              | `<Debits refused except permitted payments; accrual continues; joint-account rules apply; statement suppression per policy; obligation clock starts (B11)>` |
| `<active>`            | `<closing>`           | `<Customer or bank closure request>`                         | `<Accrual to day before closure; final capitalisation; residual balance paid to the nominated account>`                                                     |
| `<closing>`           | `<closed>`            | `<Zero balance, all holds released, final statement issued>` | `<Account retained for the retention period; reopening is a new account, never a state change back>`                                                        |
| `<any>`               | `<migrated>`          | `<Core migration cutover>`                                   | `<See `assets/CORE-MIGRATION-PLAN.template.md`; identifier continuity is mandatory (B13, B17)>`                                                             |

## 7. Regulatory classification

_The block reporting and treasury read. A bad answer leaves the classification to be derived
downstream by someone guessing from the product name._

| Classification                  | Value                                                                                                                                                             | Owner         | Why it matters                                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| Liquidity treatment             | `<Retail deposit; stability sub-class assigned per account at COB, per the spec §2.2 — not a single product-level rate>`                                          | `<M. Duarte>` | `<Drives LCR outflow and NSFR ASF (B7)>`                                                                          |
| Contractual maturity            | `<On demand / overnight>`                                                                                                                                         | `<M. Duarte>` | `<Contractual view for reporting; behavioural view is a governed model (B5)>`                                     |
| Deposit-insurance category      | `<Eligible, covered to the scheme limit; SCV aggregation key = customer id>`                                                                                      | `<J. Farrow>` | `<Covered-deposit base and SCV production (B1)>`                                                                  |
| Statistical instrument category | `<Overnight deposit, household sector>`                                                                                                                           | `<J. Farrow>` | `<Balance-sheet statistical return; sector and residency tagged at account level>`                                |
| Reporting population flags      | `<`finrep_deposit_household`, `corep_lcr_retail`, `dgs_covered`, `stat_overnight`>`                                                                               | `<J. Farrow>` | `<A missing flag is a silently excluded population (B3)>`                                                         |
| Capital treatment               | `<Liability; no RWA. Revenue attributed to the business-indicator services component for operational risk>`                                                       | `<M. Duarte>` | `<Operational-risk BI component>`                                                                                 |
| Operational-risk loss data      | `<Losses on this product are in scope of the loss dataset where the institution meets the collection threshold; capture at the applicable de-minimis thresholds>` | `<A. Behnke>` | `<A 10-year loss dataset obligation persists in the EU even where the internal loss multiplier is set to 1 (B2)>` |

## 8. Posting rules

_Each product event mapped to its journal entry. Debits equal credits per entry and per currency
(`finance-expert` M2). This table is the product-specific extract; the institution-wide rules,
account codes and the reversal policy live in
`finance-expert/assets/POSTING-RULES.template.md` — cross-reference it, do not fork it._

| Event                                      | Debit                                 | Credit                          | Amount                                               | Value date                 | Idempotency key basis                        |
| ------------------------------------------ | ------------------------------------- | ------------------------------- | ---------------------------------------------------- | -------------------------- | -------------------------------------------- |
| `<Customer credit received>`               | `<Nostro / settlement account>`       | `<Customer deposit liability>`  | `<Credit amount>`                                    | `<Rail value date>`        | `<end_to_end_id (B13)>`                      |
| `<Customer debit / withdrawal>`            | `<Customer deposit liability>`        | `<Nostro / settlement account>` | `<Debit amount>`                                     | `<Instruction value date>` | `<end_to_end_id>`                            |
| `<Daily interest accrual (positive rate)>` | `<Interest expense>`                  | `<Interest payable>`            | `<§3.5 rounded daily accrual>`                       | `<Accrual date>`           | `<account_id + accrual_date>`                |
| `<Daily interest accrual (negative rate)>` | `<Interest receivable>`               | `<Interest income>`             | `<§3.5>`                                             | `<Accrual date>`           | `<account_id + accrual_date>`                |
| `<Capitalisation>`                         | `<Interest payable>`                  | `<Customer deposit liability>`  | `<Sum of posted accruals since last capitalisation>` | `<Capitalisation date>`    | `<account_id + capitalisation_date>`         |
| `<Withholding tax on interest>`            | `<Customer deposit liability>`        | `<Tax payable>`                 | `<Per residency rate>`                               | `<Capitalisation date>`    | `<account_id + capitalisation_date + 'wht'>` |
| `<Fee charged>`                            | `<Customer deposit liability>`        | `<Fee income>`                  | `<§4>`                                               | `<Fee event date>`         | `<fee_event_id>`                             |
| `<Fee refunded>`                           | `<Fee income (or fee refund contra)>` | `<Customer deposit liability>`  | `<§4>`                                               | `<Refund date>`            | `<refund_case_id>`                           |
| `<Closure settlement>`                     | `<Customer deposit liability>`        | `<Nostro / settlement account>` | `<Residual balance>`                                 | `<Closure date>`           | `<closure_case_id>`                          |

## 9. Statement and disclosure content

_What the customer must be shown, where the content comes from, and the clock (B11). A bad answer
says "standard statement" — a statement that cannot show which rate applied on which day cannot
support a complaint or a rate-change dispute._

| Item                          | Content                                                                                                                                       | Source                                                                    | Obligation / clock                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Statement frequency           | `<Monthly, electronic; paper on request>`                                                                                                     | `<Product config>`                                                        | `<`<deadline from the rule and T&Cs — record the citation>`, monitored per B11>` |
| Opening and closing balance   | `<Ledger balance at period start and end>`                                                                                                    | `<Ledger (finance-expert M19 — from postings, not an operational table)>` | `<n/a>`                                                                          |
| Transaction lines             | `<Value date, booking date, description, amount, running balance, `end_to_end_id` where the counterparty reference matters (B13)>`            | `<Ledger>`                                                                | `<n/a>`                                                                          |
| Interest detail               | `<Interest capitalised in the period; the rate(s) applied and the dates each applied from; gross and net of withholding>`                     | `<Accrual records + rate reference data>`                                 | `<n/a>`                                                                          |
| Rate-change notice            | `<Old rate, new rate, effective date, and the customer's right to close>`                                                                     | `<Rate change event>`                                                     | `<Notice period per §3.2, gated in the release pipeline>`                        |
| Pre-contractual disclosure    | `<Rate structure including whether bands are marginal or whole-balance (§3.2), fees (§4), access terms, deposit-guarantee information sheet>` | `<This document>`                                                         | `<Before contract conclusion>`                                                   |
| Deposit guarantee information | `<Scheme name, coverage limit, aggregation basis, acknowledgement captured>`                                                                  | `<Scheme template>`                                                       | `<At opening and annually>`                                                      |
| Delivery evidence             | `<Statement id, generation timestamp, delivery channel, delivery status, retrieval log>`                                                      | `<Statement service>`                                                     | `<System-produced, not assembled before an exam (B11)>`                          |

## 10. Change and grandfathering policy

_What happens to existing arrangements when this version is superseded. A bad answer migrates
everyone silently, which changes the interest a customer earns without notice and produces a
reported figure nobody can reproduce._

| Question                                      | Answer                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do existing accounts move to the new version? | `<No by default. Existing accounts stay on the version live at their activation date unless the change is beneficial or the T&Cs permit migration with notice>`                                     |
| Beneficial change                             | `<Applied immediately to all accounts; notice given but no waiting period>`                                                                                                                         |
| Detrimental change                            | `<Notice period per §3.2; customer may close without penalty during the window; migration on the effective date>`                                                                                   |
| How many versions can be live at once?        | `<Unbounded by design; each version's `effective_from`/`effective_to` and its account population must be queryable. Report the count monthly — a growing count is a real cost, not a neutral fact>` |
| Closed-to-new-business versions               | `<Remain executable indefinitely. A version whose code has been deleted cannot reproduce a historical balance and breaks B9 and B18>`                                                               |
| Evidence of the change                        | `<PGC approval, notice records per account, and a before/after accrual comparison for a sample>`                                                                                                    |
| Migration to a different product code         | `<Treated as closure plus opening, with identifier continuity preserved (B13), or as an explicit product-change event with its own posting rules — state which>`                                    |

## 11. Golden test cases

_These must pass before the version is approved, and must keep passing for every future version so
that a historical balance still reproduces (B9, B18). Compute the expected values by hand or in a
spreadsheet, from this document alone. If the engine disagrees, the engine is wrong until someone
proves the table is. Values below are illustrative of the shape; recompute for your own parameters._

| #   | Scenario                  | Balance                                   | Rate basis                    | Period         | Expected accrual (minor units)                                                  | Asserts                                                                       |
| --- | ------------------------- | ----------------------------------------- | ----------------------------- | -------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | Single band, one day      | `<EUR 5,000.00>`                          | `<2.750%, Act/365F>`          | `<1 day>`      | `<37 (EUR 0.37)>`                                                               | `<Day-count and single rounding (M5)>`                                        |
| 2   | Marginal banding, one day | `<EUR 60,000.00>`                         | `<§3.2 marginal>`             | `<1 day>`      | `<`<compute: 10,000@2.75% + 40,000@2.25% + 10,000@1.00%, /365, rounded once>`>` | `<Bands are marginal, not whole-balance>`                                     |
| 3   | Whole-balance control     | `<EUR 60,000.00>`                         | `<§3.2 as whole-balance>`     | `<1 day>`      | `<`<compute: 60,000@1.00%/365>`>`                                               | `<Fails if the engine implements the wrong method — keep as a negative test>` |
| 5   | Full month, daily posting | `<EUR 5,000.00, static>`                  | `<2.750%>`                    | `<31 days>`    | `<Sum of 31 daily postings; equals unrounded month total ± 1 minor unit>`       | `<B10 and residue carry (§3.5)>`                                              |
| 6   | Balance change mid-period | `<5,000 → 20,000 on day 10>`              | `<§3.2>`                      | `<30 days>`    | `<`<compute per day>`>`                                                         | `<Accrual follows the daily balance, not the average>`                        |
| 7   | Back-dated credit         | `<Credit value-dated 8 days ago>`         | `<§3.2>`                      | `<8 days>`     | `<Adjustment accrual equal to the difference>`                                  | `<§3.6; no edit to prior postings (M3)>`                                      |
| 8   | Leap day                  | `<EUR 5,000.00>`                          | `<2.750%, Act/365F>`          | `<2028-02-29>` | `<Same daily amount as any other day>`                                          | `<Denominator does not change under Act/365F>`                                |
| 9   | Rate change mid-month     | `<EUR 20,000.00>`                         | `<2.250% → 2.000% on day 15>` | `<30 days>`    | `<14 days at the old rate, 16 at the new>`                                      | `<Effective-date semantics, no retroactivity>`                                |
| 10  | Bonus expiry              | `<EUR 5,000.00, bonus expires on day 20>` | `<+0.500% then base>`         | `<30 days>`    | `<19 days with bonus, 11 without>`                                              | `<Per-account expiry, §3.3>`                                                  |
| 11  | Negative rate             | `<EUR 100,000.00>`                        | `<-0.250%>`                   | `<1 day>`      | `<Debit accrual; sign handled>`                                                 | `<§3.4>`                                                                      |
| 13  | Closure                   | `<EUR 5,000.00, closed on day 12>`        | `<§3.2>`                      | `<12 days>`    | `<11 days accrued; capitalised at closure>`                                     | `<§3.1 first/last day rule>`                                                  |
| 14  | Historical reproduction   | `<Balance as at `<past date>`>`           | `<Version live on that date>` | `<That month>` | `<Equals the amount originally posted>`                                         | `<B9 + B18 — the point of this document>`                                     |

**Where these live:** `<tests/products/test_sav_eur_instant_v1_0.py`, one test per row, run in CI.>`

## 12. Sign-off

_Roles, then the person holding the role on the date signed._

| Role                     | Name             | Signed | Date  | What this signature means                                                                                         |
| ------------------------ | ---------------- | ------ | ----- | ----------------------------------------------------------------------------------------------------------------- |
| Product owner            | `<T. Halloran>`  | `< >`  | `< >` | `<The commercial and customer-facing rules are as described and match what has been disclosed>`                   |
| Engineering owner        | `<R. Okonkwo>`   | `< >`  | `< >` | `<The implementing artifact matches this document and the §11 tests pass against it>`                             |
| Finance / treasury owner | `<M. Duarte>`    | `< >`  | `< >` | `<§7 classification and §8 postings are correct and the balance-sheet consequence is accepted>`                   |
| Reporting owner          | `<J. Farrow>`    | `< >`  | `< >` | `<§7 reporting flags are complete and the product is in the reporting population from the stated reference date>` |
| Conduct / second line    | `<L. Marchetti>` | `< >`  | `< >` | `<§9 disclosure and §10 grandfathering meet the applicable conduct obligations>`                                  |

**An unfilled field in this document means the product's behaviour in that respect is undefined — it
does not mean the behaviour does not exist. Production will do something, nobody will have decided
what, and the first person to discover it will be a customer or an examiner. If a rule genuinely
does not apply, write "none" and say why.**
