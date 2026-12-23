# Deposit products and servicing the customer

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

A deposit product is a promise to repay, priced and conditioned. Everything built around it —
accrual, statements, holds, fees, switching, probate — is machinery for keeping that promise
provable. The bank is the system of record for the liability (B1): if the core is unavailable, the
partner has gone dark, or the resolution authority arrives on a Friday night, the bank must still be
able to say what it owes each depositor as at last close of business. The money-correctness layer is
assumed, not restated — minor units and ISO 4217, declared rounding, total-preserving allocation,
append-only double entry, idempotency, closed periods and reports-from-the-ledger are `finance-expert`
M1–M20, and the arithmetic of day counts and rounding lives in that skill's
`finance-expert`'s `money-arithmetic.md`. What follows is what a _bank_ adds.

## 1. The deposit product family and what actually differs

Products marketing treats as ten things are, mechanically, one arrangement type with eight
independent dimensions: **withdrawal right** (on demand / on notice / at maturity / conditional),
**interest basis** (fixed / variable / tiered / reference-linked / structured payoff),
**capitalisation frequency**, **break treatment**, **beneficial ownership** (own money / client money
/ fiduciary / escrow), **counterparty class** (retail, small business, corporate, financial
institution, sovereign), **currency and settlement location**, and **encumbrance** (pledged, blocked,
court-ordered). Model the dimensions; do not model ten products (B9). If your product factory cannot
express a new product as a point in that space you are about to write bespoke code and will be
maintaining a second accrual engine within eighteen months — see `core-banking.md` on parameterised
factories versus smart-contract-style product definitions.

| Product                                   | Withdrawal mechanics                                                                                                                                   | Interest treatment                                                                                                 | Break / early closure                                                                    | Liquidity classification (Basel LCR)                                                                                                                                                   | Deposit insurance                                                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Current / checking**                    | On demand, any channel, no notice; supports direct debit, standing order, card, overdraft                                                              | Often nil or nominal; where paid, daily accrual on cleared or ledger balance per the terms                         | N/A — closure is a servicing event, not a break                                          | Retail stable 5% (3% where the jurisdiction qualifies) or less stable 10%+; **operational** 25% only for the wholesale variety                                                         | Insured to the per-depositor limit; the account most likely to hit it                                                                                                                                                      |
| **Instant-access savings**                | On demand, usually restricted to a nominated account                                                                                                   | Variable, tiered, frequently promotional; daily accrual, monthly or annual capitalisation                          | N/A                                                                                      | Same retail categories; "less stable" if rate-driven, internet-only, or above the insured limit                                                                                        | Insured, aggregated with the customer's other deposits at the same institution                                                                                                                                             |
| **Notice account**                        | Withdrawal only after a contractual notice period (30/60/90/120 days), or immediately with an interest penalty                                         | Variable, usually above instant-access                                                                             | Penalty = notice period's interest, deducted at withdrawal, capable of eroding principal | Retail; the notice period does **not** by itself take it out of the 30-day window unless withdrawal is genuinely impossible within 30 days                                             | Insured                                                                                                                                                                                                                    |
| **Term / fixed deposit (CD, bond)**       | No withdrawal before maturity, or only on hardship/death; maturity handling is itself a product feature (roll, mature-to-nominated, mature-to-holding) | Fixed for the term; capitalised at maturity or paid periodically; accrued-but-unpaid is a real liability every day | Break cost or outright prohibition; where permitted, a stated formula, not discretion    | Term deposits with residual maturity **> 30 days** attract 0% outflow _only_ where there is no early-withdrawal right or the penalty is materially punitive; otherwise treat as demand | Insured; the insured status does not change on the day it becomes breakable                                                                                                                                                |
| **Structured deposit**                    | Term, principal-protected, return linked to an index, basket or rate                                                                                   | No conventional accrual — a payoff at maturity; accounting and hedging are trading-book-adjacent                   | Break value is a mark, not a formula; disclosure obligations bite hardest here           | Treat as term; the embedded derivative is an ALM item (`balance-sheet-alm.md`)                                                                                                         | Principal generally insured as a deposit; the _return_ is not — check the local scheme text                                                                                                                                |
| **Packaged account**                      | Current account plus bundled non-banking benefits (travel/mobile/breakdown insurance) for a monthly fee                                                | As current account                                                                                                 | N/A; but eligibility for each benefit must be assessable at sale and continuously        | As current account                                                                                                                                                                     | As current account; the insurance element is not a deposit                                                                                                                                                                 |
| **Client money / safeguarding account**   | The bank's customer is the firm; the beneficial owners are that firm's customers                                                                       | Interest terms are the firm's; who owns the interest is a contractual question you must answer explicitly          | N/A                                                                                      | Counterparty class is the _firm_, not the beneficiaries — usually financial institution, 100% outflow, unless the jurisdiction gives look-through                                      | **Pass-through only if the record conditions are met** — the fiduciary relationship disclosed in the bank's records, beneficial owners ascertainable (US: 12 CFR 330.5). Otherwise a single corporate deposit at the limit |
| **Escrow**                                | Release conditional on an external event evidenced to the bank (completion, milestone, court order)                                                    | Usually accrues to a named party; frequently nil                                                                   | N/A; release is the event                                                                | Non-operational corporate 40%, or FI 100% by counterparty                                                                                                                              | Depends on titling and on whether beneficiaries are ascertainable                                                                                                                                                          |
| **Nostro (your account at another bank)** | An _asset_, not a deposit liability — included here because it is misfiled constantly                                                                  | Interest and charges per the correspondent agreement                                                               | N/A                                                                                      | An inflow, capped at 75% of outflows in the LCR; intraday it is a hard constraint (B7)                                                                                                 | Not a customer deposit; see `payments-and-messaging.md`                                                                                                                                                                    |

**Three consequences engineers routinely miss.**

_Deposit insurance is a computed, reportable attribute of a balance, not a marketing footnote._ The
UK PRA raised the FSCS limit from £85,000 to **£120,000 with effect from 1 December 2025**, and the
temporary-high-balance limit from £1m to **£1.4m**, requiring firms to update information sheets and
branch displays by **31 May 2026**. The EU limit remains **€100,000**; the CMDI package — Directive
(EU) **2026/804** amending the DGSD, of 30 March 2026, in force 10 May 2026, alongside Directive (EU)
2026/806 and Regulation (EU) 2026/808 — leaves the headline level alone while changing DGS fund use,
the public-interest assessment and scope at the edges (transposition deadline not confirmed against
the primary text). The US SMDIA is unchanged at **$250,000**. All three are date-versioned reference
data with a named owner (B2), read by the single-customer-view extract, the depositor-protection
disclosure and the LCR stable-deposit split. A hard-coded 85000 in a UK bank on 1 December 2025 was a
reportable failure, not a bug.

_The counterparty class drives the liquidity number, and it is set at onboarding._ A "business
savings account" opened by a payments firm is a financial-institution deposit at 100% outflow and
will be the first money out in a stress. If your KYC record does not carry an entity class that maps
deterministically to the LCR category, your liquidity report is an estimate (B3).

_Client-money and safeguarding accounts are the bank's problem, not only the firm's._ The FCA's
**PS25/12** regime for payments and e-money firms came into force **7 May 2026** — an interim
supplementary regime (records, reconciliation, reporting) ahead of an end-state CASS-style
statutory-trust regime — and the bank holding the account is asked for acknowledgement letters,
correct titling and proof the balance was never commingled. In the US the FDIC's custodial-account
recordkeeping proposal (RIN 3064-AG07) remains **stalled — neither finalised nor withdrawn** since the
2 October 2024 NPRM: do not build to it as a rule, but do build to its _shape_, because a resolution
weekend needs beneficial-owner records regardless. See `bank-partnership-baas.md`.

## 2. Interest accrual done properly

**Accrual is a daily posting, not a month-end calculation (B10).** Not a nightly recalculation of a
month-to-date figure; a posting, per arrangement, per day, that survives in the ledger and can be
replayed. If your accrual is a job that computes "interest for August" on 31 August from the closing
balance, you cannot answer the only questions that matter: what did we owe this customer on
14 August, what rate applied that day, and why.

### 2.1 Accrual versus capitalisation

Two distinct events, two distinct postings, two distinct dates. The accrued-but-unpaid balance
between them is a real, reportable liability and the number that proves a closure was paid correctly;
systems that treat accrual as a memo field discover this at their first audit of a mid-month closure.

|                                  | Accrual                                           | Capitalisation (crediting)                                              |
| -------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------- |
| Frequency                        | Daily, every arrangement, every day it is open    | Per the product terms — monthly, quarterly, annually, at maturity       |
| Ledger effect                    | Dr interest expense / Cr accrued interest payable | Dr accrued interest payable / Cr customer balance                       |
| Customer-visible                 | Usually not; must still be disclosable            | Yes — appears on the statement, becomes withdrawable, becomes principal |
| Tax point                        | No                                                | Usually yes (withholding, reporting)                                    |
| Effect on the next day's accrual | None                                              | Yes, if the product compounds                                           |
| On closure mid-period            | Accrued-but-unpaid must be settled                | The final capitalisation                                                |

### 2.2 The broken design

```python
# BROKEN — four defects, all common, all found in production
def monthly_interest(balance_at_month_end, rate, days_in_month):
    band = 0.03 if balance_at_month_end > 1_000_000 else 0.01   # (1) cliff, (2) strict >
    return round(balance_at_month_end * band * days_in_month / 365, 2)  # (3) float, (4) end balance
```

1. **The banded-rate cliff.** The terms say "1.00% on the first £10,000, 3.00% above"; the code
   applies one rate to the whole balance, so at £10,000.01 annual interest jumps £100 → £300, a 3×
   step from one penny. Whether the product is _marginal_ (each slice at its own rate) or
   _whole-balance_ (the reached band's rate on everything) is a product-definition fact that must be
   a field, tested at the boundary, not an accident of the loop.
2. **The boundary operator.** `>` versus `>=` decides whether exactly £10,000.00 earns 1% or 3%.
   Nobody notices until a customer with a round number complains — and then you owe redress on every
   account that sat exactly on the boundary for any day in the last six years.
3. **Float.** `finance-expert` M4. Non-negotiable.
4. **The month-end balance.** Interest is a function of the balance _on each day_. Under a
   whole-balance schedule a single day below the threshold changes the month's interest by 200% if
   you use the shortcut.

### 2.3 The fix

```python
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_EVEN, getcontext

getcontext().prec = 40
ACCRUAL_Q = Decimal("1E-12")   # residue carried to 1e-12 of a minor unit
MINOR_Q = Decimal("1")         # a penny / a cent

@dataclass(frozen=True)
class Band:
    floor_minor: int           # INCLUSIVE lower bound of the band, in minor units
    rate: Decimal              # nominal annual rate

@dataclass(frozen=True)
class TierSchedule:
    bands: tuple[Band, ...]    # ascending, first floor must be 0 — validate on construction
    marginal: bool             # True: slice by slice. False: reached band's rate on the whole balance.

def band_for(sched: TierSchedule, balance_minor: int) -> Band:
    chosen = sched.bands[0]
    for b in sched.bands:
        if balance_minor >= b.floor_minor:      # >= is the contract. `>` is the bug.
            chosen = b
        else:
            break
    return chosen

def daily_accrual(sched: TierSchedule, balance_minor: int, denom: int) -> Decimal:
    """Interest for ONE day, in minor units, UNROUNDED. denom = day-count denominator."""
    if balance_minor <= 0:
        return Decimal(0)
    if not sched.marginal:
        return Decimal(balance_minor) * band_for(sched, balance_minor).rate / denom
    total = Decimal(0)
    for i, b in enumerate(sched.bands):
        if balance_minor <= b.floor_minor:
            break
        top = sched.bands[i + 1].floor_minor if i + 1 < len(sched.bands) else balance_minor
        total += Decimal(min(balance_minor, top) - b.floor_minor) * b.rate / denom
    return total

@dataclass
class Accrual:
    """The residue is the point: round once, at capitalisation, never per day."""
    residue: Decimal = Decimal(0)
    posted_minor: int = 0

    def accrue(self, amount: Decimal) -> None:
        self.residue = (self.residue + amount).quantize(ACCRUAL_Q)

    def capitalise(self) -> int:
        whole = int(self.residue.quantize(MINOR_Q, rounding=ROUND_HALF_EVEN))
        self.residue -= Decimal(whole)   # the sub-minor-unit remainder is CARRIED, not dropped
        self.posted_minor += whole
        return whole
```

Executed against 365 days at a constant balance, this is what the design choices are worth:

| Scenario                                                                      | Result (minor units) | What it proves                                                                     |
| ----------------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| £10,000 at 3.00%, ACT/365F, rounding each day to the penny                    | **29,930**           | The naive engine understates by **70p per account per year**                       |
| Same, residue carried, rounded once at capitalisation                         | **30,000**           | The exact annual figure, £300.00 (residue left over: 7.0E-11 minor units, carried) |
| Balance exactly £10,000.00, **marginal** vs **whole-balance** schedule        | 10,000 vs **30,000** | 3× difference from one word in the terms. £9,999.99 gives 10,000 on both           |
| 364 days at £10,000.00 and one day at £9,999.99, whole-balance, daily accrual | 29,945 (£299.45)     | The right answer                                                                   |
| Same balances via the month-end-balance shortcut                              | 10,000 (£100.00)     | A 200% error from a single day's dip                                               |
| £10,000 at 3.00% for 365 days on **ACT/360**                                  | 30,417 (£304.17)     | The same "3%" pays 1.39% more interest                                             |

70p per account per year is not a rounding curiosity. On five million savings accounts it is £3.5m of
systematically understated liability and — because it is systematic and in the bank's favour — a
redress exercise with a six-year lookback, not a defect ticket.

### 2.4 The rest of the accrual contract

**Day count.** The denominator is a product parameter, not a constant: ACT/365F for sterling deposits,
ACT/360 for USD and EUR money-market conventions, ACT/ACT and 30/360 where the term sheet says so.
The arithmetic, rounding modes and leap-year handling belong to `finance-expert`'s
`money-arithmetic.md` — do not reimplement them here. The deposit-specific trap is
regulatory: US Reg DD (12 CFR 1030.7) requires a daily rate of **at least 1/365 of the interest
rate**, permitting 1/366 in a leap year, so a bank that keeps paying 1/365 through a leap year
legitimately pays 366/365 of the nominal rate — and the disclosed APY must match what the engine does.

**Which balance, and when accrual starts.** Reg DD 1030.7(a)(1) permits the _daily balance_ or
_average daily balance_ method, requires interest on **the full amount of principal for each day**
("investable balance" methods that accrue on less than full principal are prohibited for US consumer
accounts), and requires the accrual method to be the one used to test the minimum balance. Reg CC
(12 CFR 229.14) requires accrual to begin **no later than the business day the depositary bank
receives credit for the funds** — _not_ the day the funds become available for withdrawal:
availability and accrual are two clocks, and conflating them is a violation in one direction and a
giveaway in the other. Elsewhere the choice is contractual, but the architectural rule holds — the
accrual balance is a named, documented balance type (§5), the one the statement describes.

**Promotional and bonus rates.** A promotional rate is a _dated overlay on the schedule_, not a
different product and not a flag on the account. Model it as `(arrangement, rate_schedule_id,
effective_from, effective_to, reason)` and let the engine pick the schedule in force on the accrual
date. Its expiry is a diarised event with a customer-communication obligation attached (§3), and must
be evaluated from the dated record, never by a batch job that flips a boolean — a boolean cannot be
replayed as at a past date (B9).

**Negative rates.** The engine must be sign-agnostic end to end: a negative accrual is a customer
_debit_, hits a different expense/income account, may be contractually floored at zero, interacts
with tiering (a threshold above which the negative rate applies), and changes the tax and disclosure
treatment. Build and test it while rates are positive — the euro, Swiss franc, Danish krone, Swedish
krona and yen all spent years below zero in the 2014–2022 window, and banks without the path ran on
manual adjustments for months. Assert on the floor: a floored product posts zero, not a negative
accrual netted later.

**Accrued-but-unpaid, and the residue.** Accrued interest not yet capitalised is a liability line,
part of the interest-expense accrual, part of the customer's claim in a resolution, and settled on
closure, death, transfer or break. Reconcile it daily — per-arrangement accrued balances against the
accrued-interest-payable control account, with owned breaks (`finance-expert` M9). The sub-minor-unit
residue underneath is carried on the arrangement indefinitely and disclosed nowhere; it is not a
suspense account and not the bank's income until capitalisation rounds it in. Two failure modes to
test for: dropping it (systematic understatement, as above) and sweeping it to a house account daily
(a "salami" defect that turns a rounding artefact into misappropriation).

## 3. Rate changes

A rate change is the highest-volume regulated act a retail bank performs. It touches every
arrangement on a product, it has a notice obligation attached, and it is the thing you will be asked
to reconstruct years later (B9, B18).

### 3.1 The notice obligations

| Regime                                                | Instrument                                                                            | Obligation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Verified                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| UK, payment accounts (current accounts, most e-money) | Payment Services Regulations 2017, **reg. 50**                                        | Changes to the framework contract require **no later than two months'** notice; the customer may be deemed to accept if they do not object, and must be told of their right to terminate without charge. **Exception:** changes to interest or exchange rates may apply **immediately and without notice** where contractually agreed and based on a previously disclosed reference rate, or where the change is **more favourable** to the user. Rate changes must be applied neutrally and notified promptly                          | Yes                                                    |
| UK, savings                                           | **BCOBS 4.1.2**                                                                       | **"Reasonable notice"** on paper or in a durable medium before a _material_ reduction — the Handbook does **not** state a fixed two months; the period should reflect the notice the customer needs to terminate. A change is material **except** where the balance is **under £100** when notice would be given. Notice of a promotional rate's **expiry** within a reasonable period before it ends, same £100 carve-out. Where notice is given more than **14 days** ahead, a **reminder** between 14 days before and the day before | Yes                                                    |
| UK, conduct overlay                                   | FCA Consumer Duty (PRIN 2A) and the **14-point cash-savings action plan** (July 2023) | Fair-value assessment of savings rates; the FCA found nine major providers passed through only **28%** of base-rate rises to easy-access accounts against **51%** for notice and fixed-term, Jan 2022–May 2023, and now reviews the _timing_ of rate changes at each base-rate move                                                                                                                                                                                                                                                     | Yes                                                    |
| US                                                    | Reg DD, 12 CFR 1030.5                                                                 | Advance notice of changes that adversely affect the consumer, with carve-outs including variable rates not tied to a change in terms                                                                                                                                                                                                                                                                                                                                                                                                    | Rule cited; exact carve-out list not re-verified today |
| EU                                                    | Payment Accounts Directive / PSD2 national transpositions                             | Equivalent two-month framework-contract rule; the deposit rate itself follows national contract law                                                                                                                                                                                                                                                                                                                                                                                                                                     | Not re-verified today                                  |

The UK split is frequently got wrong: **you cannot use one notice period for both books.** A current
account's rate change is governed by reg. 50's two months (unless the reference-rate or
more-favourable exception applies); a savings rate change is governed by BCOBS's "reasonable notice"
calibrated to the account's own withdrawal terms — for a 90-day notice account "reasonable" is at
least the notice period, or the customer cannot act on the information. Encode the notice period as a
**product parameter derived from the withdrawal terms**, with the £100 materiality carve-out as a
dated rule (B2), and generate the notice population from the arrangement book, not a marketing list.

### 3.2 Effective-dating across millions of arrangements

The change is a single dated reference-data object; the arrangements are not updated.

```
rate_schedule_version(schedule_id, version_no, effective_from, effective_to,
                      bands[], marginal, day_count, approved_by, approval_ref)
arrangement(arrangement_id, product_id, schedule_id, promo_overlay_id, ...)
```

The accrual engine resolves `(schedule_id, accrual_date) -> version` on every accrual. Nothing is
back-filled; nothing is mutated. Consequences:

- **Replay is free.** Re-running 14 August 2024 yields the version in force on 14 August 2024 (B9).
- **A rate change is O(1) writes**, not O(accounts). The systems that fall over on rate-change night
  are the ones that update a `current_rate` column on every account, take a four-hour lock, and then
  cannot say what the rate was before.
- **The notice population is a query**, not a file: every arrangement on the schedule, with a balance
  ≥ the materiality threshold on the notice-decision date, minus those already notified for this
  version. Store the notice decision — arrangement, version, channel, generated-at, sent-at,
  delivered-at — because that record _is_ the evidence (B11).
- **Effective-dating is by value date, not posting date.** A version effective 1 October applies to
  the accrual for 1 October wherever the batch actually runs. `finance-expert` M10.

### 3.3 Back-dated corrections and compensation

A back-dated rate correction — the rate was wrong, the change was applied a day early, a band
boundary was mis-coded — is not an update. It is a new version with an earlier `effective_from`, an
explicit restatement act (B18), and a compensation run, in this order:

1. **Re-accrue** the affected arrangements over the affected window using the corrected schedule and
   the historical daily balances. This needs the daily balance series to exist — another reason
   accrual is a daily posting (B10).
2. **Difference** the re-accrued interest against what was actually capitalised, per arrangement, per
   capitalisation event. Never net across customers; never net a customer's gains against their
   losses across different products unless the terms permit it.
3. **Add time value.** UK practice for redress is 8% simple per annum from the date of loss to the
   date of payment unless a different basis is directed. Verify the rate applicable to your case
   first — it comes from the Ombudsman's approach and FCA guidance, and it moves.
4. **Post it as a distinct, labelled posting type**, not an interest adjustment: redress has its own
   accounting, tax treatment, reporting line and audit trail (`finance-expert` M16, M14).
5. **Do not claw back overpayments** as a matter of course — that is a conduct decision with its own
   approval path, not an engineering default.
6. **Evidence the population**: how the affected set was determined, what was excluded and why, and
   the reconciliation between population size, payment count and total paid (B3).

### 3.4 Proving which rate applied on which day

The test a supervisor actually runs: _pick an account and a date; show me the rate, the balance, the
day-count, the accrual, and the approval that put that rate in force._ You pass if one query returns
it from stored records; you fail if anyone opens a spreadsheet. Minimum stored artefacts: the daily
accrual posting (amount, balance used, schedule version, day-count, band applied); the schedule
version with its approval reference; the notice record; and the promotional overlay's dated window.
All immutable, all queryable as at a past date.

## 4. Fees and charges

### 4.1 The fee catalogue is a versioned artifact, not a config file

```
fee_catalogue_version(version_id, effective_from, effective_to, approved_by, approval_ref)
fee_rule(version_id, fee_code, trigger, basis, amount_minor|rate, currency,
         caps, frequency, tax_treatment, gl_account, disclosure_ref)
```

Every fee posted to a customer must be traceable to exactly one `fee_rule` in the catalogue version
in force on the fee's value date (B2, B9). `disclosure_ref` points at the published tariff or Fee
Information Document the customer was given — if a fee exists in the catalogue but not in the
published tariff, that is a finding waiting to happen.

### 4.2 Event-driven versus periodic

|               | Event-driven                                                                                                                  | Periodic                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Examples      | Unpaid item, CHAPS transfer, non-sterling transaction, duplicate statement, stop payment                                      | Packaged-account monthly fee, safe-deposit annual fee, dormancy fee where lawful                |
| Trigger       | A posting or a business event, evaluated once, idempotently                                                                   | A schedule on the arrangement                                                                   |
| Idempotency   | Critical — a retried payment instruction must not fee twice; key on the business event, not the attempt (`finance-expert` M7) | Critical — a re-run of the monthly cycle must not double-charge; key on `(arrangement, period)` |
| Common defect | Fee posted on a failed event; fee posted per retry                                                                            | Fee charged after closure; fee charged for a period the account did not exist through           |
| Reversal      | Follows the underlying event's reversal automatically, or it does not — decide and encode                                     | Pro-rata on mid-period closure, or not — decide and encode                                      |

Both need a **cap and frequency evaluator** that lives in the rule, not the caller: "maximum three
unpaid-item fees per day", "no more than one per instruction per day", "not chargeable where the
account was in credit at start of day". UK banks that lost the 2007–2012 overdraft-charges argument
lost it partly on the arithmetic of cascading fees.

### 4.3 Waivers, entitlements, refunds and goodwill — four objects, not one "adjustment"

| Object                                                                                                       | Decided by                                                        | Must be evidenced                                     | Accounting                                                                                                           |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Entitlement** (packaged account includes free overseas transactions; premium tier waives the transfer fee) | The product definition, deterministically, at fee-evaluation time | The rule and the arrangement's tier on that date      | The fee is never charged; nothing to reverse                                                                         |
| **Waiver** (a campaign or a segment-level suppression)                                                       | A dated, approved rule                                            | The waiver rule, its window, its population           | The fee is not charged; the foregone income may need to be disclosed in fair-value analysis                          |
| **Refund** (the fee should not have been charged)                                                            | A control failure or a complaint                                  | The original posting, the reason code, the authoriser | Reverse against the original fee-income account and period (respecting closed periods — `finance-expert` M10)        |
| **Goodwill** (the fee was correctly charged; we are paying anyway)                                           | A person, within a delegated limit                                | Authoriser, limit, reason, complaint linkage          | A **separate expense line**, never a fee reversal. Goodwill netted against fee income destroys the root-cause signal |

Entitlements must be evaluated at the moment of the fee, from the arrangement's state on that date —
not from a cached entitlement set. A customer who downgraded on the 3rd must not get the 15th's fee
waived, and a customer who upgraded on the 3rd must.

**Accounting.** Fees are first-class postings, not adjustments to the transaction amount
(`finance-expert` **M16**): a £25 CHAPS fee is a £25 fee posting plus a £50,000 payment posting, not
a £50,025 payment. That is what makes fee income reportable, fair-value-assessable, refundable to the
right period and correctly taxed. Same rule for non-sterling transaction charges (the FX spread is
its own posting) and for break costs on term deposits.

### 4.4 The control that catches a fee with no rule behind it

Run daily, both directions, with owned breaks (`finance-expert` M9):

```sql
-- Direction 1: fee postings that no rule explains.
SELECT p.posting_id, p.arrangement_id, p.value_date, p.amount_minor, p.fee_code
FROM       ledger_posting p
LEFT JOIN  fee_decision d          ON d.decision_id = p.source_decision_id
LEFT JOIN  fee_catalogue_version v ON v.version_id  = d.catalogue_version_id
                                  AND p.value_date >= v.effective_from
                                  AND (v.effective_to IS NULL OR p.value_date < v.effective_to)
LEFT JOIN  fee_rule r              ON r.version_id  = v.version_id
                                  AND r.fee_code    = d.fee_code
WHERE  p.posting_type = 'FEE'
  AND  p.value_date BETWEEN :from AND :to
  AND ( d.decision_id IS NULL                       -- no decision record at all
     OR v.version_id  IS NULL                       -- decision cites a version not in force that day
     OR r.fee_code    IS NULL                       -- rule not present in that version
     OR d.computed_amount_minor <> p.amount_minor   -- posted amount differs from decided amount
     OR r.disclosure_ref IS NULL );                 -- chargeable but never published to customers

-- Direction 2: the mirror — CHARGEABLE fee_decision rows in the window with no ledger_posting
-- keyed to them. Silent revenue loss, or a waiver that is firing when it should not.
```

A non-zero direction-1 result is a customer-detriment event with a remediation obligation, not a
data-quality ticket. The usual real cause is a fee charged by a channel or downstream system that
bypassed the fee engine entirely — which is exactly what the control is for.

## 5. Balance semantics the customer sees

One arrangement has several balances — different numbers, computed differently, shown in different
places. The gap between them is the largest source of retail complaints that are not fraud.

| Balance              | Definition                                                                                                   | Who quotes it                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| **Ledger / book**    | Sum of all postings with value date ≤ today. The accounting truth (`finance-expert` M1)                      | Statements, regulatory reporting, the ledger                                     |
| **Cleared**          | Ledger balance excluding items still within their clearing/return window                                     | Interest accrual on some products; funds-availability decisions                  |
| **Available**        | Cleared (or ledger, per the terms) minus active holds and reservations, plus any arranged overdraft headroom | ATMs, apps, authorisation decisions                                              |
| **Pending**          | Authorisations, inbound items and instructions not yet posted. **Not a balance** — a set of items            | App "recent activity"; never an accrual input                                    |
| **Accrued interest** | Interest earned, not yet capitalised                                                                         | Statements ("interest earned so far"), closure settlements, the liability report |

Rules that keep this honest:

- **One computation, many readers.** Available balance is computed in one place and served to every
  channel. The moment the app derives it from a cached ledger balance and a local hold list, you have
  two answers.
- **Holds are reservations with a lifecycle, an owner and an expiry** — `finance-expert` M13. Created
  atomically against available balance, released on settlement, **expired** if neither happens. The
  expiry is a business rule (scheme presentment windows differ by MCC and region; a fuel or hotel
  pre-auth is not a retail purchase) stored on the hold, not a global constant.
- **Overdraft headroom is not money.** Whether the app's headline number includes the arranged
  overdraft is a conduct decision the FCA has views about; whatever you choose, be consistent across
  channels and label it (`finance-expert` M20).
- **Funds availability is a published policy enforced by code**, with dated thresholds (B2). US Reg
  CC, effective **1 July 2025**: **$275** available next business day from a qualifying deposit;
  **$6,725** for the new-account, large-deposit and repeatedly-overdrawn exceptions; **$550** cash
  withdrawal. They adjust for inflation on a five-year cycle — a hard-coded 225 was non-compliant from
  1 July 2025.

### 5.1 The two-channel divergence

**Symptom.** The app says £412.30, the ATM says £387.30, the call-centre screen says £412.30, and the
customer is at a till.

**Real causes, in order of frequency.** (i) One channel reads ledger, another reads available, and
nobody labelled either. (ii) A card authorisation reduced available in the authorisation switch but
the hold was not mirrored into the core, so core-fed channels are stale. (iii) A channel caches and
the invalidation is event-driven, at-least-once (`finance-expert` M8) and not idempotent (M7). (iv)
The core is in its cut-off window and two channels sit on different sides of the value-date boundary
(`core-banking.md`).

**The fix is architectural.** Available balance is served by one authority; every channel displays a
labelled balance with the _as-at timestamp_ it was computed for; the hold store and the ledger are
reconciled on a schedule with owned breaks; and a test asserts that all channels return the same
triple `(ledger, available, as_at)` for a fixture account under a concurrent authorisation. The cache
is allowed to be stale; it is not allowed to be unlabelled.

## 6. Overdrafts and unarranged borrowing

|                 | Arranged                                              | Unarranged                                                                                                          |
| --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| What it is      | A pre-agreed limit on the account                     | The bank paying an item that takes the account beyond zero, or beyond the arranged limit, without a prior agreement |
| Credit decision | At limit grant, and on review                         | At the moment of the item, in milliseconds, on incomplete information                                               |
| Disclosure      | Limit, rate, representative APR                       | The bank's policy for accepting or refusing                                                                         |
| Data model      | A credit facility attached to the deposit arrangement | A state of the deposit arrangement                                                                                  |

**UK pricing rules, confirmed in FCA PS19/16.** Overdrafts must be priced by a **simple annual
interest rate**; **fixed fees are banned** — no daily fees, no monthly fees, no fee for having the
facility; firms **may not charge more for unarranged than for arranged** borrowing; refused-payment
fees must **reasonably correspond to the cost of refusing** the payment. Repeat-use rules took effect
**18 December 2019**; the pricing rules **6 April 2020**. The repeat-use obligation is the one with
engineering teeth: the firm must _identify_ customers showing signs of financial strain from
sustained overdraft use and _act_ on it — which means an instrumented definition of repeat use, a
population it produces on a schedule, an intervention path, and evidence of outcomes (B11).

**Interest on debit balances.** Same daily-accrual engine, opposite sign, different ledger accounts
(interest income, not expense), different rounding disclosure, different tax treatment. Two traps:
the arrangement crosses zero intraday and the accrual must take the correct sign for the _end-of-day_
balance on the basis the terms state, applied consistently; and tiering on a debit balance is a
different schedule from tiering on a credit balance, which must not share a band table by accident.

**Where a deposit product becomes a credit product.** The line is not "the balance went negative" —
it is where a **credit facility** exists. Once there is a limit, a term, an affordability assessment
and an APR you are inside the consumer-credit regime: pre-contract information, creditworthiness
assessment, forbearance and persistent-debt obligations, arrears and default notices, credit-reference
reporting, and provisioning under IFRS 9 or CECL. That is `lending-credit.md` and
`credit-impairment-and-problem-exposures.md`, and the handoff must be
explicit in the data model — a deposit arrangement with a _linked facility_, not a deposit arrangement
with a negative balance and some special cases. The ECL treatment of the undrawn commitment in
particular gets missed because the product is filed under "current account".

## 7. Statements and customer communications

**The statement is produced from postings** — `finance-expert` **M19**: derived from the ledger, never
from a parallel store or an events feed the ledger does not agree with. Opening balance plus every
posting in the period must equal the closing balance, asserted at generation time, not hoped for.

| Property              | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Period and cutoff** | Statement periods are closed periods (`finance-expert` M10). A posting with a value date inside a closed statement period does not silently appear in the old statement; it appears in the current one with its value date shown, or it triggers a reissue                                                                                                                                                                                                                                                 |
| **Immutability**      | Once issued, a statement is an immutable artifact: content, generation timestamp, the ledger version it was produced from, a content hash, and the delivery record. It is never regenerated in place                                                                                                                                                                                                                                                                                                       |
| **Regeneration**      | Producing a byte-identical copy of an issued statement (a duplicate for the customer, a copy for a subject access request). Must reproduce exactly — which is why the ledger version is stored                                                                                                                                                                                                                                                                                                             |
| **Reissue**           | Producing a _corrected_ statement, with a new document id, a reference to the one it supersedes, and a stated reason. An explicit, evidenced act (B18). Both remain retrievable                                                                                                                                                                                                                                                                                                                            |
| **Required content**  | Jurisdiction- and product-specific: opening/closing balance, every transaction with dates and running balance, interest paid and rate applied, fees and charges itemised, the deposit-guarantee statement, and — for savings — the current rate as a numerical figure (BCOBS 4.1.2). US consumer accounts additionally require the **APY Earned** and the fees imposed for the period under Reg DD, computed per Appendix A: `APY Earned = 100 × [(1 + Interest earned/Balance)^(365/Days in period) − 1]` |
| **Delivery**          | The obligation is to communicate, not to publish. Paperless is a customer choice with its own consent record; the "we put it in the portal" defence fails unless you can show the customer was notified and could access it                                                                                                                                                                                                                                                                                |
| **Proof of delivery** | Store: generated-at, channel, address/endpoint used and its version, dispatch confirmation, bounce/return, and portal-view events. A returned-mail event is a servicing trigger (§8), not a log line                                                                                                                                                                                                                                                                                                       |
| **Accessibility**     | Large print, Braille, audio, screen-reader-compatible PDFs (tagged, correct reading order, real text not images), and plain-language alternatives. This is a recorded customer requirement that must survive re-platforming, channel changes and vendor swaps — see §11                                                                                                                                                                                                                                    |

Two consequences. **Statement generation must be replayable**: given the statement id, the system
reproduces the document from the stored ledger version — a generator that reads "current" data cannot
do this the moment anything is back-valued. And **the statement is the customer-facing projection of
the accrual record**, so its interest line must tie to the sum of the daily accrual postings
capitalised in that period. Assert both, per statement, at generation.

## 8. Servicing events as first-class domain events

Systems get this wrong the same way every time: the servicing event is a flag on the customer record.
`deceased = true`, `poa = true`, `frozen = true`. Flags cannot express _when_, _by whose authority_,
_on what evidence_, _what it stopped_ and _what it did not stop_ — every one of which is what a
supervisor, an executor's solicitor or a court will ask for. Model each as an event:

```
servicing_event(
  event_id, customer_id|arrangement_id, event_type,
  notified_at,        -- when the bank was TOLD (starts most clocks)
  effective_from,     -- when the legal state began (may precede notification: date of death)
  evidence_ref[],     -- death certificate, grant, LPA registration, court order, SAR reference
  authority,          -- customer, attorney, executor, court, sanctions authority
  actions_applied[],  -- the concrete restrictions/permissions, each individually recorded
  reviewed_at, closed_at, closure_reason)
```

`notified_at` and `effective_from` are different dates and both matter: interest treatment on a
deceased customer's account keys off the date of death, the freeze off notification.

| Event                                                                                                              | Must **stop**                                                                                                                     | Must **continue**                                                                                                                                                           | Must be **evidenced**                                                                                                                                        | The clock (B11)                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Address change**                                                                                                 | Nothing financial                                                                                                                 | Everything                                                                                                                                                                  | Source of the change, channel, authentication strength, prior address retained                                                                               | Update before the next statement run; propagate to every downstream (cards, tax reporting, marketing suppression) in one act                       |
| **Name change**                                                                                                    | Nothing                                                                                                                           | Everything; card reissue is a separate consented act                                                                                                                        | Marriage/deed poll/gender recognition evidence per policy; prior name retained for screening and audit                                                       | Rescreen against sanctions/PEP lists on the new name (B12) before the change is customer-visible                                                   |
| **Marriage / divorce / separation**                                                                                | Nothing automatically. **Do not unilaterally alter a joint account**                                                              | Joint account operates per its mandate until the mandate changes                                                                                                            | The instruction, from whom, and whether the mandate requires both parties                                                                                    | Where one party disputes, move the account to "both to sign" and notify both parties — a same-day action                                           |
| **Power of attorney / third-party mandate**                                                                        | Nothing; it **adds** an authorised party                                                                                          | Everything the donor could do, within the instrument's scope                                                                                                                | The registered instrument (UK: LPA/EPA registered with the OPG, or a Court of Protection deputyship order), its scope, any restrictions, its start condition | Register within your published service standard; the attorney's authority is object-level authorisation (`finance-expert` M11), not a shared login |
| **Loss of capacity**                                                                                               | The customer's own instructions where capacity is absent; new product sales; unsupported channels                                 | Standing orders, direct debits, essential payments, interest, statements to the correct recipient                                                                           | The capacity assessment or the court/attorney authority relied on. Never a call-centre judgement recorded as a note                                          | Immediate protective action; formal authority established before any _new_ instruction is acted on                                                 |
| **Deceased customer**                                                                                              | Debit card and cheque authorisation; direct debits; overdraft drawdown; marketing; new products; the customer's own online access | Credit interest (at the contract rate unless terms say otherwise); credits in; statements to the personal representative; **standing orders only where the estate directs** | Death certificate or coroner's interim certificate; grant of probate/letters of administration; small-payments declaration where used                        | See the sequence below                                                                                                                             |
| **Bankruptcy / insolvency of the customer**                                                                        | Payments out on the customer's instruction once you have notice; set-off decisions must be taken deliberately, not by default     | Credits in, pending direction from the trustee/official receiver                                                                                                            | The bankruptcy order or insolvency notice, and the date the bank had notice                                                                                  | Act on the day of notice; the bank's right of set-off and the trustee's title both key off dates that must be recorded precisely                   |
| **Court order / garnishment / attachment** (UK: third-party debt order; US: levy, garnishment, IRS notice of levy) | The exact sum attached, on the exact accounts named, from the moment of service                                                   | Everything else — over-freezing an account beyond the order is a detriment and frequently unlawful                                                                          | The order, service date and time, the sum attached, exempt funds analysis (benefits, wages, protected amounts vary by jurisdiction)                          | Same-day, often same-hour. Order of priority between multiple orders is a legal rule, not a queue                                                  |
| **Sanctions freeze**                                                                                               | All debits, all credits, the whole relationship — per the designation's terms, not your interpretation                            | Nothing without a licence. Accrual usually continues into a frozen balance                                                                                                  | The match evidence, the list version, the designation reference, the escalation and the report to the competent authority                                    | Immediate. Reporting deadlines are short and jurisdictional. See `financial-crime-programme.md` (B12)                                              |
| **Minor reaching majority**                                                                                        | Guardian/trustee operating authority; child-specific product terms and rate                                                       | The balance, its history, the interest                                                                                                                                      | Date of birth as held, the notification sent ahead of the birthday, and the product-migration decision                                                       | Diarised from the DOB, actioned **on** the birthday. A rate that silently drops from a children's rate to an adult rate is a Consumer Duty problem |
| **Returned mail / gone-away**                                                                                      | Marketing; paper statements to the failed address                                                                                 | The account, the interest, the obligations                                                                                                                                  | The bounce event and the trace attempts                                                                                                                      | Feeds the dormancy assessment (§9) — it is not itself dormancy                                                                                     |

### 8.1 The deceased-customer sequence in full

The single most-litigated servicing path, and the one where flags fail hardest.

| #   | Step                                  | What happens                                                                                                                                                                                                                                                                                                                                         | Evidence and clock                                                                                                                                                                  |
| --- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Notification**                      | Anyone may notify: family, a solicitor, a registrar's Tell Us Once service, a returned pension. Record `notified_at`, the notifier, and their claimed capacity — which is **not** yet authority                                                                                                                                                      | Notification alone justifies protective action, not disclosure. Disclosing balances to a caller who is not yet the personal representative is a data-protection breach              |
| 2   | **Verification and freeze**           | Sight the death certificate or interim certificate. Apply the restriction set — and record each restriction as a discrete action, not as one flag                                                                                                                                                                                                    | Same day as verification. The restriction set differs per product and per titling: a **joint account** normally passes to the survivor by survivorship and must **not** be frozen   |
| 3   | **Interest treatment**                | Credit interest continues to accrue unless the terms say otherwise; the **rate** may change under the terms; debit interest and fees are conventionally suspended from the date of death. Whatever your policy is, it must be a product parameter (B2) and disclosed                                                                                 | Keys off `effective_from` = **date of death**, which may be weeks before notification. Back-dated adjustment is normal here and must be a supported operation, not a manual journal |
| 4   | **Term deposits**                     | The product's death provision applies: many permit break without penalty on death. If the deposit matures during the estate's administration, the maturity instruction must have a defined fallback that does not roll the estate into a new fixed term                                                                                              | Diarised maturity, with the estate contact, not the deceased's stored preference                                                                                                    |
| 5   | **Direct debits and standing orders** | Direct debits are cancelled. Standing orders are stopped unless the personal representative directs otherwise. Recurring **card** mandates must be stopped at the issuer as well as the account — they are not direct debits                                                                                                                         | Notify the originators; retain the cancellation evidence                                                                                                                            |
| 6   | **Small estates route**               | Where the balance is within the statutory threshold, payment without a grant may be possible. In England and Wales the **Administration of Estates (Small Payments) Act 1965** permits disposal without probate up to **£5,000** (raised from £500 by S.I. 1975/1137 and S.I. 1984/539); banks commonly set their own higher discretionary threshold | The indemnity/declaration is the evidence. The bank's own threshold is a policy parameter, dated and owned                                                                          |
| 7   | **Grant of representation**           | Probate or letters of administration establish authority. Verify the grant, record the personal representatives, and grant them object-level authority over the estate's arrangements (`finance-expert` M11)                                                                                                                                         | Publish and meet a service standard for acting on a sighted grant                                                                                                                   |
| 8   | **Distribution and closure**          | Settle accrued interest to the date of closure, apply any death-provision rate, produce a final statement, pay to the personal representative or as directed, and produce the tax certificate for the period                                                                                                                                         | The final statement is an issued, immutable artifact (§7)                                                                                                                           |
| 9   | **Post-closure**                      | Retain everything. Late-arriving credits (a pension overpayment recall, a tax refund) need a defined path once the account is closed                                                                                                                                                                                                                 | Retention runs from closure, not from death                                                                                                                                         |

**Stored, not derived:** date of death, notification date, each restriction with its own applied-at
timestamp, the evidence references, who was granted authority and when, the interest basis actually
applied and the parameter version behind it, and the final settlement calculation. That set answers
every question a solicitor, an ombudsman or a supervisor asks. A `deceased` boolean answers none.

## 9. Dormancy, unclaimed balances and escheatment

**Dormancy criteria.** Dormancy is _absence of customer-initiated activity_, and the definition of
"customer-initiated" is where systems go wrong: interest capitalisation, a fee, statement generation
and a bank-initiated address cleanse are **not** customer activity; a login, a transaction, a call, a
responded-to communication, or activity on _any other_ account the customer holds with you generally
is. Encode it as a dated parameter (B2) — period, activity definition, aggregation scope.

**What keeps happening.** Interest continues to accrue and capitalise at the contractual rate: a
dormant account is not a lapsed one, and "we stopped paying interest because it went dormant" is a
redress exercise. The balance remains a liability, in the single-customer-view extract, and
deposit-insured. Statements may be suppressed; the record is not. Charging a dormancy fee is unlawful
in some jurisdictions and heavily constrained in others — treat it as prohibited unless legal has
said otherwise in writing, per jurisdiction.

**Reactivation must be a real path, not a ticket:** identity verification proportionate to elapsed
time and balance, re-screening against current sanctions and PEP lists (B12) — the world changed
while the account slept — refreshed CDD, and restoration of full transaction and interest history,
not just the balance. Test it end to end annually; a path that has never been exercised is not a path.

**Jurisdictional transfer.**

| Jurisdiction  | Regime                                                                                                                     | Trigger                                                                                                                                                                                                     | Effect                                                                                                                                                               | Verified                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| UK            | **Dormant Assets Scheme** (Dormant Bank and Building Society Accounts Act 2008; Dormant Assets Act 2022), Reclaim Fund Ltd | **15 years** with no customer-initiated activity for bank and building society accounts                                                                                                                     | Balance transferred to RFL; the customer retains a **lifelong right to reclaim** in full, exercised through the original institution, which verifies and facilitates | Yes                                                                                                                                  |
| UK, expansion | Dormant Assets Act 2022; FCA **PS24/10** (second phase)                                                                    | Extended to insurance and pensions, investment and wealth management, and securities                                                                                                                        | Same reclaim principle across the new asset classes                                                                                                                  | Yes                                                                                                                                  |
| US            | State unclaimed-property law; many states based on the **Revised Uniform Unclaimed Property Act (2016)**                   | Dormancy periods are **state law**, commonly 3–5 years for demand deposits and savings — the exact period, the due-diligence notice threshold and the reporting deadline vary by state and by property type | Escheat to the state; holder must send a due-diligence notice before reporting, then report and remit. Owner reclaims from the state                                 | Regime confirmed; **specific state periods and thresholds not verified here — read the state administrator's current holder manual** |
| EU            | No harmonised regime; national law                                                                                         | Varies                                                                                                                                                                                                      | Varies                                                                                                                                                               | Not verified                                                                                                                         |

**The record-keeping that survives it.** The obligation does not end at transfer. You must be able,
years later, to prove the balance, the dormancy determination, the tracing attempts, the transfer
itself, and then to process a reclaim — which means the arrangement, its posting history and its
customer identifiers survive in a queryable form after the money has left the balance sheet (B1).
Archiving that drops posting-level detail at transfer breaks the reclaim. So does a core migration
that treats zero-balance escheated accounts as out of scope; see `core-banking.md`.

## 10. Account opening, closing and switching

### 10.1 Onboarding, refusal and closure

The onboarding data model is not a form; it is the input to four obligations at once —
identification and verification, sanctions and PEP screening, tax status (FATCA/CRS
self-certification), and the counterparty classification that drives your liquidity and reporting
categories. Model it once, with provenance per attribute (source, date, verification method, expiry),
because each obligation needs to know not just the value but how you got it. The financial-crime side
— CDD tiers, risk rating, EDD triggers, ongoing monitoring — is `financial-crime-programme.md`; the
point here is that the deposit arrangement cannot exist without those attributes present and dated,
and "we'll enrich it later" produces an unreportable book. Set at opening and rarely revisited:
**titling and beneficial ownership** (sole, joint with survivorship, joint tenants in common,
trustee, client money, minor with guardian, business), which determines the deposit-insurance
calculation, the death path (§8) and whether set-off is available. Get it wrong at opening and it is
very hard to correct later without the customer.

**Refusal** is a decision about a person and must produce its evidence at decision time (B14): rule or
model version, inputs, reason, decision path, and what was communicated. Two constraints pull opposite
ways and both must be satisfied — **access and anti-discrimination obligations** (UK: the Payment
Accounts Regulations 2015 basic bank account duty; US: ECOA and Reg B for credit, fair-access
expectations for deposits) require a reason and a route to challenge, while **tipping-off
prohibitions** forbid telling a customer that a refusal relates to a suspicion report. The resolution
is a decision record rich enough for a supervisor and a customer communication constrained enough for
the law. Same for **de-banking** — exit decision, reason category, approval, notice, evidence
retained. Politically live in the UK since 2023; assume any closure decision may be reviewed.

**Closure is not deletion.** Settle accrued interest to the closure date; apply any break cost; issue
the final statement (§7); return the balance by an agreed method; cancel cards, mandates and standing
orders; suppress marketing; retain the record for the statutory period; keep the account reachable for
late credits and reopening. For UK payment accounts the framework contract governs; **termination by
the bank** has its own notice requirement in the contract and in PSRs 2017 reg. 51, and the FCA
expects a fair-treatment analysis, particularly where the customer is vulnerable or the account is
their only one. Immediate closure without notice is available in narrow circumstances (fraud,
sanctions, a court order), each an evidenced category rather than a general discretion.

### 10.2 Account switching

|             | UK — **Current Account Switch Service (CASS)**, operated by Pay.UK                                                                         | EU — Payment Accounts Directive 2014/92/EU, Art. 10                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duration    | **7 working days**                                                                                                                         | Receiving PSP requests within **2 business days** of authorisation; transferring PSP transmits within **5 business days**; overall ~12 business days                                                      |
| Redirection | Incoming and outgoing payments redirected **indefinitely**, with an automatic message to the originator each time carrying the new details | No equivalent central redirection; the receiving PSP sets up standing orders and direct debits                                                                                                            |
| Transferred | Balance, standing orders, direct debits; the old account is closed                                                                         | Standing orders, direct debit mandate information, and available information on **recurring incoming credit transfers and creditor-driven direct debits executed in the previous 13 months**; the balance |
| Guarantee   | Any charges or interest incurred on the old or new account **as a result of a switching error are refunded**                               | Fees for switching must be "reasonable and in line with the actual cost incurred" (Art. 13)                                                                                                               |
| Verified    | Yes                                                                                                                                        | Yes                                                                                                                                                                                                       |

**What this demands of your data.** The switch is only as good as the mandate and standing-order
data you can export and import, and that is where implementations fail:

- **Standing orders must be exportable as complete, unambiguous instructions** — beneficiary details,
  amount, frequency, next due date, end condition, reference. One stored as a cron-like rule plus a
  "special handling" free-text note does not survive the export.
- **Direct debit mandates carry a service-user number and a mandate reference the originator keys
  on.** The transfer is a message to the originator, not a copy of a row. Mandates with stale
  originator details simply fail, and the failure surfaces at the customer as a missed payment —
  which is what the guarantee then pays for.
- **The EU 13-month lookback is a query against posting history**, not a report the branch types up.
  If retention or archive tiering makes 13 months of credit-transfer and direct-debit history
  expensive to query per account, you have built a switching defect.
- **Indefinite redirection means the closed account's identifiers stay resolvable forever.** Sort code
  and account number cannot be recycled, the redirect record is permanent reference data, and the
  closed arrangement stays addressable in routing though it holds no balance. Systems that purge
  closed accounts from the routing table break redirection years later — no error at the bank, only a
  failed payment at the originator.
- **The switch is a payments-integrity event.** Redirection interacts with Confirmation of
  Payee/Verification of Payee and with instant rails: a redirected payment must still satisfy the
  payee-verification outcome the payer was shown. See `payment-operations-and-controls.md`.

## 11. Complaints and vulnerable customers

### 11.1 The complaint as a tracked object with a regulatory clock

A complaint is an expression of dissatisfaction, however made, whether or not the person uses the
word. Identification cannot depend on a customer selecting a menu item: the complaint object is
created by the _firm's_ recognition rules, and those rules must be testable.

```
complaint(complaint_id, customer_id, received_at, channel, received_by,
          root_cause_code, product_code, subject_category, acknowledged_at,
          final_response_at, outcome, upheld, redress_amount_minor, redress_paid_at,
          referred_to_ombudsman_at, ombudsman_outcome, linked_arrangements[], linked_postings[])
```

| Clock                                   | Obligation                                                                                                                                                                                                                                                                                                                                                                           | Verified                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| UK, general (DISP)                      | Final response within **8 weeks** of receipt; if not, a holding response explaining why and telling the customer of their Ombudsman rights                                                                                                                                                                                                                                           | Long-standing rule; **not re-verified today** — see §11.3 on the live reform |
| UK, payment services (PSRs 2017)        | Final response within **15 business days**, extendable to **35 business days** in exceptional circumstances with an explanation                                                                                                                                                                                                                                                      | Not re-verified today                                                        |
| UK, referral to the Financial Ombudsman | Generally **6 months** from the final response, and 6 years from the event / 3 years from awareness                                                                                                                                                                                                                                                                                  | Not re-verified today                                                        |
| US, electronic fund transfer errors     | Reg E § 1005.11: consumer must notify within **60 days** of the statement; investigate within **10 business days** (**20** for accounts open under 30 days); to take up to **45 days**, provisionally credit within **10 business days**; **90 days** for new-account, POS-debit and foreign-initiated transfers; written explanation of findings and the right to request documents | **Yes**                                                                      |
| US, credit billing errors               | Reg Z § 1026.13: consumer notifies within **60 days**; creditor acknowledges within **30 days**; resolves within **2 complete billing cycles, never more than 90 days**; no collection or adverse credit reporting on the disputed amount meanwhile                                                                                                                                  | **Yes**                                                                      |

Every one of these is a clock with an instrumented monitor that fires _before_ it expires (B4, B11) —
not a queue somebody looks at. The monitor watches the complaint's age against its own applicable
deadline (which depends on the complaint's category, set at creation and correctable), and the
evidence of compliance is system-produced: the acknowledgement, the final response, the dispatch
record, and the timestamps.

### 11.2 Root cause, redress and reporting

The purpose of complaint data is not to resolve complaints; it is to find and fix what causes them.
That requires a **root-cause code distinct from the subject category** the customer used, assigned
after investigation and mapped to a system, a process or a product parameter. Aggregate over root
cause × product × channel × period, with volume, uphold rate and average redress. The signal is a
rising uphold rate on stable volume — a control that has broken, and exactly what a supervisor asks
whether you monitor. Goodwill booked as a fee reversal (§4.3) removes the complaint from that data
and understates the problem.

Redress is direct loss, plus consequential loss where established, plus time value, plus any
distress-and-inconvenience award. It is calculated per customer from actual history — the same
re-accrual machinery as §3.3 — and posted as a **distinct, labelled posting type** against a redress
provision, never as an interest or fee adjustment (`finance-expert` M16, M20). Where a population is
remediated, the population definition, the exclusions and their reasons, and the reconciliation
between population, payments and total are the deliverable, not the payments (B3). UK firms report
complaints data to the FCA (DISP 1 Annex 1) and larger firms publish it; the Ombudsman publishes
firm-level referral data. Assume the two will be compared and that divergence is a question (B3).

### 11.3 The live UK reform — state it as unsettled

The FCA and the Financial Ombudsman Service consulted jointly in **CP26/9, "Modernising the Redress
System" (March 2026)**, and a policy statement followed in **August 2026**. Confirmed from that policy
statement: a **pre-registration and registration stage** before the Ombudsman investigates, with the
formal rules deferred pending alignment with a case-fee consultation; an expanded **dismissal
framework** (frivolous or vexatious complaints, unreasonable complainant conduct, prior regulatory
review, finality, alternative dispute routes), implemented from **1 October 2026**; and clarification
that the fair-and-reasonable test references the standards applicable **at the time of the act or
omission complained of**. **I could not confirm any change to the 8-week final response deadline or
to the referral time limits** — do not assume they moved; read the policy statement and the current
DISP text before encoding either.

### 11.4 Vulnerability

The FCA's **FG21/1** frames vulnerability as a spectrum of risk with four drivers: **health**
(including cognitive impairment), **life events** (bereavement, caring responsibilities, relationship
breakdown), **resilience** (low capacity to absorb a financial or emotional shock) and **capability**
(literacy, numeracy, digital, language). The FCA's October 2020 survey found **53% of UK adults**
displayed at least one characteristic; a multi-firm review followed in **March 2025**.

| Capability                         | Detail                                                                                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Record a need, not a label**     | Store the _adjustment required_ ("statements in large print", "allow extra time on calls", "third party X may be spoken to", "do not cold-call") alongside, not instead of, any driver. The need is what staff and channels act on |
| **Consent and lawful basis**       | Health and similar data is special-category: record the consent, its scope, its expiry and its withdrawal path. Sharing across group entities is a separate decision                                                               |
| **Propagate and survive**          | The need must reach every channel, every outsourced servicer and every replacement platform. Vulnerability data lost in a core migration is a direct harm — put it in the migration test plan (`core-banking.md`)                  |
| **Act automatically where it can** | Suppress the collections dialler, route to a trained team, disable the cross-sell, extend the response window, force human review of an automated decline                                                                          |
| **Review**                         | Needs change. A recorded need with no review date becomes wrong; a bereavement flag left on for five years is its own harm                                                                                                         |
| **Monitor outcomes, not activity** | FG21/1's monitoring expectation is about _outcomes_ for vulnerable customers relative to others — complaint rates, uphold rates, product and service outcomes — not the count of flags raised                                      |

**Consumer Duty (PRIN 2A)** is the framework these expectations bite through: four outcomes —
products and services, **price and value**, consumer understanding, consumer support — plus
cross-cutting obligations to act in good faith, avoid foreseeable harm and support customers in
pursuing their financial objectives. It applied to open products from **31 July 2023** and closed
products from **31 July 2024**, with an annual board assessment of outcomes. **Current state,
verified:** the FCA is consulting in **CP26/23, "Consumer Duty: scope and proportionality"** —
published **29 June 2026**, closing **18 September 2026**, policy statement expected **Q1 2027** —
proposing to remove business with non-UK customers from scope, make reliance within distribution
chains more proportionate, and clarify the interaction with product-governance rules. **I could not
confirm any proposal to remove the annual board report**; build to the current requirement.

For deposits, the Duty's sharp end is **price and value on savings**: the fair-value assessment must
cover on-sale _and_ off-sale (legacy) accounts, and the FCA reviews the timing of firms' rate changes
at each base-rate move. That makes §3.2's effective-dated schedule model a Consumer Duty control, not
an accrual convenience — you must be able to show, per product per date, what rate a customer was on,
how it compared with your on-sale range, and what you told them.

## 12. Cards issuing, from the bank's side

The issuer's view of a card is not the acquirer's. Four things happen on different clocks, and the
customer's balance is affected by all of them.

| Stage                      | What the issuer does                                                                                               | Balance effect                                                                               | Trap                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Authorisation**          | Decides in ~1s: valid card, not blocked, within limit/available balance, risk-scored, SCA satisfied where required | Creates a **hold** against available balance (`finance-expert` M13) — never a ledger posting | The hold amount may not equal the final amount (fuel, hotels, tips, dynamic currency). The hold must carry its own expiry per scheme rules and MCC, and expiring it must release funds, not strand them                      |
| **Clearing / presentment** | Receives the transaction in the scheme's clearing file, matches it to the authorisation                            | Releases the hold, posts to the ledger                                                       | Match failures: partial shipments, delayed presentment beyond hold expiry, a presentment with no authorisation. Each needs a defined path — the common defect is double-counting a matched presentment and an unexpired hold |
| **Settlement**             | Net settlement with the scheme, funded from the bank's settlement account                                          | The bank's own liquidity, per currency, per scheme, at intraday granularity (B7)             | Scheme settlement windows and the bank's own funding are two different clocks; see `payment-operations-and-controls.md`                                                                                                      |
| **Billing** (credit cards) | Statement, minimum payment, interest on revolving balances                                                         | A credit product                                                                             | `lending-credit.md` — affordability, persistent debt, arrears; `credit-impairment-and-problem-exposures.md` — provisioning                                                                                                   |

**Disputes as an issuer.** The customer's rights against the bank and the bank's rights against the
acquirer are two different systems, and confusing them is the most common issuer defect.

- **The regulatory layer** is what you owe the customer whether or not you recover anything: in the
  US, Reg E for debit (§11.1 — 10 business days, provisional credit, 45/90-day extensions, 60-day
  customer notice window) and Reg Z for credit (60 days, 2 billing cycles, max 90 days, no collection
  or adverse reporting on the disputed sum). Provisional credit under Reg E is a **posting with its
  own reversal path**, not a memo: a finding of no error requires notice and a stated date, and the
  customer must be given time.
- **The scheme layer** is chargeback — an issuer-initiated message under Visa or Mastercard rules,
  with reason codes, evidence requirements and its own limits (commonly 120 days from the transaction
  or expected delivery, but **reason-code specific; read the current Visa Core Rules and Mastercard
  Chargeback Guide — I did not verify the current windows here**), followed by representment,
  pre-arbitration and arbitration, each with fees and deadlines.
- **They share neither clock nor outcome.** You may owe the customer a permanent Reg E credit and
  simultaneously lose the chargeback. Model the customer-facing dispute and the scheme case as
  **linked but separate objects**, each with its own state machine and deadline monitor (B4). Systems
  that model one object drop the regulatory obligation whenever the scheme case fails.
- **UK:** for credit cards, s.75 Consumer Credit Act 1974 creates a connected-lender liability that is
  a different and often stronger remedy than chargeback, for transactions in a defined value band. A
  credit-product obligation — `lending-credit.md`.

**Card lifecycle events**, each first-class with its own evidence and effect: issue, activation, PIN
set/reset, customer block, bank freeze, replacement (**same PAN vs new PAN** — this decides whether
stored credentials and recurring mandates survive), expiry and auto-reissue, tokenisation and token
lifecycle (suspending a token does not suspend the card, or vice versa), destruction. Never log the
PAN or CVV (`finance-expert` M15). The consequence engineers most often miss: **reissuing with a new
PAN silently kills every card-on-file recurring payment**, experienced by the customer as failed
subscriptions — so the reissue path owes them a warning and, where the scheme supports account
updater, a propagation step.

## Where to check the current text

| Topic                                                                      | Source                                                                   | URL                                                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| UK deposit protection limits and the depositor-protection rules            | PRA Rulebook, Depositor Protection Part; PRA policy statement (Nov 2025) | https://www.bankofengland.co.uk/prudential-regulation/publication/2025/november/depositor-protection-policy-statement                         |
| UK savings disclosure and rate-change notice                               | FCA Handbook, BCOBS 2 and BCOBS 4                                        | https://handbook.fca.org.uk/handbook/bcobs4                                                                                                   |
| UK payment-account framework contract changes                              | Payment Services Regulations 2017, reg. 50                               | https://www.legislation.gov.uk/uksi/2017/752/regulation/50                                                                                    |
| UK overdraft pricing and repeat use                                        | FCA PS19/16                                                              | https://www.fca.org.uk/publications/policy-statements/ps19-16-high-credit-review-overdrafts                                                   |
| UK Consumer Duty, live consultation                                        | FCA CP26/23 (closes 18 Sep 2026)                                         | https://www.fca.org.uk/publications/consultation-papers/cp26-23-consumer-duty-scope-and-proportionality                                       |
| UK vulnerability and Consumer Duty guidance                                | FCA FG21/1 and the March 2025 multi-firm review                          | https://www.fca.org.uk/publications/finalised-guidance/guidance-firms-fair-treatment-vulnerable-customers                                     |
| UK redress reform                                                          | FCA/FOS CP26/9 and the August 2026 policy statement                      | https://www.fca.org.uk/publications/consultation-papers/cp26-9-modernising-redress-system                                                     |
| UK safeguarding (payments and e-money)                                     | FCA PS25/12, in force 7 May 2026                                         | https://www.fca.org.uk/publications/policy-statements/ps25-12-changes-safeguarding-regime-payments-and-e-money-firms                          |
| UK dormant assets; UK switching                                            | Reclaim Fund Ltd; Current Account Switch Guarantee (Pay.UK)              | https://www.reclaimfund.co.uk · https://www.currentaccountswitch.co.uk                                                                        |
| EU deposit guarantee, post-CMDI; EU switching                              | Directive (EU) 2026/804 amending 2014/49/EU; PAD 2014/92/EU Arts. 10–13  | https://eur-lex.europa.eu/eli/dir/2026/804/oj/eng · https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32014L0092                      |
| US interest disclosure and payment                                         | Reg DD, 12 CFR 1030.7 and Appendix A                                     | https://www.ecfr.gov/current/title-12/chapter-X/part-1030                                                                                     |
| US funds availability and accrual start                                    | Reg CC, 12 CFR 229.14 and the threshold adjustments                      | https://www.ecfr.gov/current/title-12/chapter-II/subchapter-A/part-229                                                                        |
| US EFT and credit-billing error resolution                                 | Reg E 12 CFR 1005.11; Reg Z 12 CFR 1026.13                               | https://www.consumerfinance.gov/rules-policy/regulations/1005/11/ · https://www.ecfr.gov/current/title-12/chapter-X/part-1026/section-1026.13 |
| US pass-through insurance; brokered deposits (proposal withdrawn Mar 2025) | 12 CFR 330.5; 12 CFR 337.6                                               | https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-330                                                                       |
| Basel deposit run-off categories                                           | Basel Framework, LCR40                                                   | https://www.bis.org/basel_framework/chapter/LCR/40.htm                                                                                        |

## Review questions

1. Pick any account and any date in the last six years. From stored records and without a
   spreadsheet, produce the balance, the rate schedule version, the band applied, the day-count, the
   accrual posted — and the approval that put that rate in force (B9, B10).
2. Is the product definition explicit, per product, about whether tiered rates are marginal or
   whole-balance, and is there a test asserting the interest at a balance sitting **exactly** on a
   band boundary?
3. Where does the sub-minor-unit accrual residue go? Show the carry on an arrangement, and show that
   a year of daily accrual on a constant balance reproduces the exact annual figure.
4. Show the deposit-insurance limit, the temporary-high-balance limit and the funds-availability
   thresholds as dated reference data with a named owner — not constants in any deployed artifact (B2).
5. For a rate change last year, produce the notice population, the notice decision per arrangement,
   the dispatch and delivery evidence, and the reconciliation between the arrangements on that
   schedule and the notices sent (B11).
6. Run the fee control both ways for last month: how many fee postings had no rule in force behind
   them, how many chargeable decisions never posted, and who owns the breaks?
7. Take a customer who died 40 days before the bank was notified. Show the interest actually paid,
   the parameter that governed it, each restriction with its own applied-at timestamp, and the final
   settlement calculation.
8. Reactivate a 12-year-dormant account in a test environment — identity verification, re-screening
   against current lists, refreshed CDD, full posting history restored. When was that last exercised
   end to end?
9. For a customer who switched away three years ago, is the closed account still resolvable in
   routing, and does a redirected payment still satisfy the payee-verification outcome the payer was
   shown?
10. For a debit-card dispute where the chargeback was lost, show that the customer-facing Reg E (or
    local equivalent) obligation was still met on its own clock, from a separate object with its own
    deadline monitor (B4).
