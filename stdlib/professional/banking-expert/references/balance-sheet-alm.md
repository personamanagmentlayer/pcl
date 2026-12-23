# The balance sheet: ALM, IRRBB and liquidity

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

## 1. What a bank actually does

A bank funds long, illiquid, credit-risky assets with short, liquid, promised-at-par liabilities. That sentence is the business model, the source of the profit, and the source of every way the institution can fail. **Maturity transformation**: a 25-year mortgage funded by a current account — the asset's rate is fixed for years, the funding reprices continuously, so the bank is short an option on rates. **Liquidity transformation**: the mortgage cannot become cash on Tuesday; the current account can, in full, by every holder at once — so the bank is short an option on confidence.

| Risk                      | Mechanism                                                                  | What it destroys first                                                     | Where                          |
| ------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------ |
| **Interest rate (IRRBB)** | Assets and liabilities reprice on different dates and by different amounts | Net interest income, then economic value, then capital via AFS/FVOCI marks | §3, §4                         |
| **Liquidity and funding** | Contractual outflows can be demanded faster than assets can be monetised   | The ability to settle — and a bank that cannot settle is closed that week  | §7–§10                         |
| **Credit**                | Borrowers do not repay; the asset side shrinks against fixed liabilities   | Capital, through provisions then write-offs                                | `references/lending-credit.md` |

They compose into one sequence, not three risks. Rates rise; the securities book falls in value; the fall is visible in AFS/FVOCI and invisible in amortised cost; depositors leave for better yields; the bank sells securities to fund the outflow; the unrealised loss becomes realised; capital falls; the remaining depositors read the disclosure and leave faster. That ran to completion in March 2023.

**The balance sheet, not the product catalogue, is the thing being managed.** A product is an instruction for adding a particular shape of cash flow to a position that already exists. Treasury does not care that the account is called "Flex Saver"; it cares that it adds €400m of non-maturity, uninsured, rate-sensitive, digitally-sourced funding whose behaviour has never been observed through a tightening cycle. Two products with identical customer terms can have opposite balance-sheet consequences depending on which segment buys them.

| Engineering decision                            | Balance-sheet consequence                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Savings product, no notice, online-only channel | Highest-outflow LCR category; behavioural core share must be modelled from scratch, not inherited                 |
| Fixed-rate mortgage with free prepayment        | A written option nobody prices, inside a 25-year profile — the prepayment model becomes a governed model (B5)     |
| Overdraft or revolving facility                 | Undrawn commitment: an LCR outflow, an NSFR charge, and a drawdown model                                          |
| Moving securities from AFS to HTM               | Reported capital volatility falls, monetisable liquidity falls, the transfer must be evidenced and may taint (B6) |
| Interest posted monthly rather than daily       | The balance sheet is wrong on 29 days in 30 and the ALM extract inherits the error (B10)                          |
| A partner holds the deposit sub-ledger          | You cannot segment by insured share or concentration, so you cannot build the stress scenario (B1)                |

`SKILL.md` design step 4 exists for this: **balance-sheet consequence is signed by treasury before build, not before launch.** Money arithmetic, the ledger contract and posting mechanics belong to `finance-expert` (M1–M20) and are assumed throughout.

## 2. The ALM data foundation

Everything here is a transformation of one dataset: every instrument decomposed into dated cash flows and dated repricings, at contract level, reconciled to the general ledger.

| View            | Definition                                                   | Source                                  | Example                                                 |
| --------------- | ------------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------- |
| **Contractual** | What the contract obliges, absent any option being exercised | Product definition + contract data (B9) | 300 scheduled mortgage instalments                      |
| **Behavioural** | What customers are expected to do with their options         | Governed model (B5)                     | 8% CPR prepayment; NMD 60% core amortising over 5 years |
| **Modelled**    | Flows generated by an assumption rather than an obligation   | Plan, replicating portfolio             | Constant-balance-sheet rollover in the NII SOT          |

All three must exist for the same instrument and be separable. An engine storing only the behavioural view cannot answer "what does contractual maturity say?" — which is what a resolution authority, an NSFR calculation and an encumbrance report all ask.

### 2.1 The repricing view

A repricing date is not a maturity date, and confusing them is the commonest modelling error. A 5-year floating loan on 3M Euribor matures in 5 years and reprices within 3 months. A 5-year fixed loan does both in 5 years. A current account matures on demand and reprices — behaviourally — never, or slowly, or all at once. A loan with a 0% floor reprices up but not below the floor: it contains an option, and a gap table treating it as plain floating misprices every down-shock.

```python
@dataclass(frozen=True)
class RepricingLeg:
    contract_id: str;  legal_entity: str;  currency: str   # ISO 4217 (M4); no cross-currency arithmetic (M6)
    as_of: date                    # position date — the report is reproducible from this (B18)
    view: str                      # "contractual" | "behavioural" | "modelled"
    model_version: str | None      # None for contractual; mandatory otherwise (B5)
    bucket_date: date              # next repricing date under this view
    notional_minor: int            # minor units (M4)
    rate_type: str                 # "fixed" | "floating" | "administered"
    index: str | None              # "EURIBOR_3M", "ESTR_COMPOUNDED", "ECB_DFR", ...
    current_rate_bp: int;  floor_bp: int | None;  cap_bp: int | None
    commercial_margin_bp: int      # separable — EVE may exclude it, NII must include it
    classification: str            # "AC" | "FVOCI" | "FVTPL"  (§5)
    hedge_designation: str | None  # hedge relationship id, if designated
    encumbrance: str | None        # counterparty/purpose if pledged (§9)
    gl_account: str                # the lineage key back to the ledger (B3)
```

Three fields carry more weight than they look. `commercial_margin_bp` must be separable because EVE is run with and without margins and the answers differ materially. `classification` and `hedge_designation` must live on the position record, not only in the accounting system, or the per-basis-point capital sensitivity in §5 cannot be computed. `gl_account` makes §2.2 possible.

**Run ALM at contract level and aggregate late.** Options are non-linear — the average of a book with floors is not a book with an average floor. Segmentation changes: when a supervisor asks for EVE by uninsured deposit share, a pre-aggregated feed cannot answer without a rebuild. Back-testing needs the granularity of the model that produced the assumption, and reconciliation needs an identity per row, not a total. Four million retail contracts across a scenario set is a few hundred million rows — large, not hard.

### 2.2 Reconciliation to the general ledger (B3)

**The commonest defect in an ALM stack is an extract nobody reconciles.** In the form it actually takes: a nightly file lands in the ALM datamart; the mapping was written at implementation by someone who has left; the file silently excludes closed-then-reopened accounts, or one legal entity, or every instrument in a currency added last year; nobody notices because the output is a ratio and the ratio looks plausible. It surfaces when a supervisor diffs the IRRBB return against FINREP and finds €300m of loans in one and not the other. Unlike a payment, a wrong repricing bucket produces no exception, no complaint and no settlement failure — only a number that is wrong.

```sql
-- Runs every position date, before any ALM measure. Fails the batch, not a dashboard.
WITH gl AS (
  SELECT legal_entity, currency, gl_account, SUM(balance_minor) AS gl_balance
  FROM ledger_balances WHERE as_of = :as_of GROUP BY 1,2,3),
alm AS (
  SELECT legal_entity, currency, gl_account, SUM(notional_minor) AS alm_balance, COUNT(*) AS contracts
  FROM alm_position WHERE as_of = :as_of AND view = 'contractual' GROUP BY 1,2,3)
SELECT COALESCE(gl.legal_entity, alm.legal_entity) AS legal_entity,
       COALESCE(gl.currency, alm.currency)         AS currency,
       COALESCE(gl.gl_account, alm.gl_account)     AS gl_account,
       COALESCE(gl.gl_balance,0) - COALESCE(alm.alm_balance,0) AS diff_minor,
       alm.contracts
FROM   gl FULL OUTER JOIN alm USING (legal_entity, currency, gl_account)
WHERE  COALESCE(gl.gl_balance,0) <> COALESCE(alm.alm_balance,0);
```

What makes it a control rather than a report: every difference is an **owned, named bridging item** with a reason code and a value, and an unexplained one blocks the run; the join is a **full outer** join, because rows present in ALM and absent from the ledger reveal a broken join and a left join hides them; **row counts as well as values**, because two errors netting to zero pass a value check; and the reconciliation is **stored with the position**, so re-running a past date reproduces the bridge as well as the number (B18). Break ownership and ageing mechanics belong to `finance-expert` (M9).

### 2.3 A repricing gap, worked

A retail bank, EUR m, position date 2026-06-30. Rate-sensitive assets 9,100 (plus 400 non-sensitive); rate-sensitive liabilities 8,700 (plus 800 equity and other). Tier 1 465.

| Bucket                         |       0–1M |      1–3M |     3–6M |    6–12M |      1–2Y |      2–5Y |       >5Y |     Total |
| ------------------------------ | ---------: | --------: | -------: | -------: | --------: | --------: | --------: | --------: |
| Cash and central bank reserves |        700 |         – |        – |        – |         – |         – |         – |       700 |
| Floating loans (3M Euribor)    |        700 |     1,700 |        – |        – |         – |         – |         – |     2,400 |
| Fixed-rate mortgages           |         60 |       120 |      180 |      360 |       700 |     1,900 |       880 |     4,200 |
| Securities                     |         40 |        90 |      140 |      280 |       420 |       600 |       230 |     1,800 |
| **Assets**                     |  **1,500** | **1,910** |  **320** |  **640** | **1,120** | **2,500** | **1,110** | **9,100** |
| Term deposits                  |        250 |       420 |      380 |      450 |       300 |       100 |         – |     1,900 |
| Wholesale funding              |        100 |       150 |      150 |      200 |       150 |        50 |         – |       800 |
| NMD — _contractual_            |      6,000 |         – |        – |        – |         – |         – |         – |     6,000 |
| NMD — _behavioural_            |      1,200 |       300 |      330 |      660 |       990 |     2,010 |       510 |     6,000 |
| **Gap — contractual**          | **−4,850** | **1,340** | **−210** |  **−10** |   **670** | **2,350** | **1,110** |           |
| **Cumulative — contractual**   |     −4,850 |    −3,510 |   −3,720 |   −3,730 |    −3,060 |      −710 |       400 |           |
| **Gap — behavioural**          |    **−50** | **1,040** | **−540** | **−670** |  **−320** |   **340** |   **600** |           |
| **Cumulative — behavioural**   |        −50 |       990 |      450 |     −220 |      −540 |      −200 |       400 |           |

A +100bp instantaneous parallel shift, static balance sheet, time-weighted to twelve months: **contractual view −36.6m; behavioural view +3.1m.** The non-maturity deposit assumption alone is worth **€39.8m** of reported one-year NII sensitivity. It is not a refinement; it is the answer. That is why §4 is the longest section here and why supervisors spend most of their IRRBB time there.

## 3. IRRBB

### 3.1 Two measures, both mandatory, frequently opposed

|                    | **NII — earnings**                                                  | **EVE — economic value**                                                |
| ------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Question           | How much interest income do I lose over the next 12 (or 36) months? | What is the change in the present value of all banking-book cash flows? |
| Horizon            | Rolling short horizon                                               | To final maturity                                                       |
| Balance sheet      | Constant or dynamic — flows are replaced                            | Run-off, no new business                                                |
| Commercial margins | **Included** — they are the earnings                                | May be excluded; run both, state which                                  |
| Equity             | Excluded from the funding profile                                   | Excluded from cash flows, so ΔEVE is measured against Tier 1            |
| Capital link       | Volatility of earnings, hence of retained capital                   | Direct: the outlier test is a ratio to Tier 1                           |
| Fails when         | Rates move gradually and margins compress                           | Rates jump and long fixed assets lose value                             |

**They point in opposite directions routinely, and that is information, not an error.** A bank funding long fixed mortgages with sticky deposits loses economic value when rates rise while its short-term margin widens — which is what 2022–2023 produced: record NII alongside deteriorating EVE and AFS marks. A bank managing only to NII holds that position happily until it must sell an asset; a bank managing only to EVE hedges away an earnings stream it was being paid to keep. Both measures, both limits, both at ALCO.

### 3.2 The standardised shocks and the 1 January 2026 recalibration

Six prescribed scenarios per currency, with `x = 4` and `t` the bucket midpoint in years: `Δr_parallel(t) = ±R_p`; `Δr_short(t) = ±R_s·e^(−t/4)`; `Δr_long(t) = R_l·(1 − e^(−t/4))`; steepener `= −0.65·|Δr_short| + 0.90·|Δr_long|`; flattener `= +0.80·|Δr_short| − 0.60·|Δr_long|`. NII uses the two parallel scenarios; EVE uses all six and the outlier test takes the **worst**.

**BCBS d578, _Recalibration of shocks for interest rate risk in the banking book_ (16 July 2024), is to be implemented by 1 January 2026.** The calibration window extends to 3 January 2000 – 31 December 2023; **global relative shock factors are replaced by currency-specific absolute shock sizes** — the near-zero-rate fix, because a proportional factor applied to a historical average rate produces nonsense when that average is near zero; the percentile rises from the 99th to the **99.9th**; rounding falls from 50bp to **25bp**. The six scenarios, the buckets and the 100bp floor / 500bp short, 400bp parallel, 300bp long caps on shock sizes are unchanged.

| Currency | Parallel | Short | Long | Prior (parallel/short/long) |
| -------- | -------: | ----: | ---: | --------------------------- |
| EUR      |      225 |   350 |  200 | 200 / 250 / 100             |
| USD      |      200 |   300 |  225 | 200 / 300 / 150             |
| GBP      |      275 |   425 |  250 | 250 / 300 / 150             |
| JPY      |      100 |   100 |  100 | —                           |
| CHF      |      175 |   250 |  200 | —                           |
| CAD      |      200 |   275 |  175 | —                           |
| AUD      |      350 |   425 |  300 | —                           |
| SEK      |      275 |   425 |  200 | —                           |
| CNY      |      225 |   300 |  150 | —                           |
| HKD      |      225 |   375 |  200 | —                           |

> **Parameter provenance for the table above (B2).** `basis:` BCBS d578 Table 2 · `effective:` 2026-01-01 · `source:` skill research, not the standard · **`verified: NO`**. These sizes were **not re-confirmed against d578 Table 2 as of 10 September 2026**. Take them from d578 itself before loading them as reference data; §3.4 shows what a single wrong row does to a supervisory conclusion. Check the **USD row first**: parallel and short are shown **unchanged at 200/300** under a recalibration that moved both the percentile (99th → 99.9th) and the rounding granularity (50bp → 25bp). That is possible — the two changes can offset, and the long size did move, 150 → 225 — but it is the one row where "unchanged" is the least likely outcome and the easiest transcription to have carried over from the 2016 column.

The standard covers roughly twenty currencies; take the full table from d578, not from here.

**The EU divergence is live.** The EU supervisory outlier test is set by **Commission Delegated Regulation (EU) 2024/856** (adopted 1 December 2023, published 24 April 2024, applying 14 May 2024), and its Annex still carries the **2016** sizes — EUR 200/250/100, USD 200/300/150, GBP 250/300/150. Amending that Annex is a **Commission** act, taken on an EBA technical standard; as of 10 September 2026 **no such amending act adopting the recalibrated sizes into the SOT could be confirmed**. So an EU bank must run **two currency-keyed shock sets over the same position** and state which produced which number. That is B2 in its purest form. The post-shock floor is a separate parameter and also differs:

|                             | Basel (SRP31) | EU SOT (2024/856 Art. 3(7)) |
| --------------------------- | ------------- | --------------------------- |
| Floor at immediate maturity | −100bp        | **−150bp**                  |
| Increase per year           | +5bp          | **+3bp**                    |
| Reaches 0% at               | 20 years      | **50 years**                |

**UK, separately.** The PRA has no role in amending an EU delegated act; a UK entity's outlier test is its own instrument on its own calendar. Consultancy commentary suggests a PRA adoption of the recalibrated sizes during 2026, but that **could not be confirmed against PRA text** and should not be relied on: check the PRA Rulebook and the current policy statement before keying a UK shock set, and carry the UK set as its own dated parameter row rather than as "the EU one, probably".

### 3.3 The supervisory outlier tests (EU)

| Test        | Measure            | Threshold                   | Scenarios    | Horizon                  | Balance sheet            |
| ----------- | ------------------ | --------------------------- | ------------ | ------------------------ | ------------------------ |
| **EVE SOT** | ΔEVE, worst of six | decline > **15% of Tier 1** | all six      | run-off                  | run-off                  |
| **NII SOT** | ΔNII               | decline > **5% of Tier 1**  | two parallel | **one year** (Art. 4(2)) | **constant** (Art. 4(4)) |

The NII threshold was **raised to 5% by the Commission**, which amended the EBA's final draft RTS upward from the **2.5%** the EBA had proposed; the EBA's **Opinion of 27 April 2023** was its _response_ to the Commission's amendments, not the instrument that made the change. The 5% and 15% thresholds themselves are not in doubt; the authorship is what to verify, and it was **not re-confirmed against the Opinion text** in this revision. Exceeding a threshold is not automatically a breach of a requirement: it makes the institution an outlier, triggering supervisory dialogue and potentially a Pillar 2 measure. It is treated internally as a hard limit because that conversation is expensive.

### 3.4 Worked EVE — a reference-data update that moves capital

Same book as §2.3, behavioural view, flat 2.5% base curve, discounted at bucket midpoints, Tier 1 465. PV(base) of the net repricing profile = 301.3m.

| Scenario      |    EU SOT sizes (200/250/100) |             | BCBS recalibrated (225/350/200) |             |
| ------------- | ----------------------------: | ----------: | ------------------------------: | ----------: |
|               |                  **ΔEVE (m)** | **% of T1** |                    **ΔEVE (m)** | **% of T1** |
| Parallel up   |                         −65.4 | **−14.07%** |                           −72.8 | **−15.67%** |
| Parallel down |                         +77.3 |     +16.62% |                           +87.9 |     +18.90% |
| Steepener     |                         −23.8 |      −5.12% |                           −49.7 |     −10.68% |
| Flattener     |                         +13.0 |      +2.80% |                           +30.1 |      +6.47% |
| Short up      |                          −7.7 |      −1.66% |                           −10.7 |      −2.31% |
| Short down    |                          +8.0 |      +1.73% |                           +11.3 |      +2.44% |
| **Worst**     | **−14.07%** — inside the test |             |       **−15.67%** — **outlier** |             |

Nothing on the balance sheet changed. A reference-data update moved the institution from inside the threshold to outside it. If the shock sizes are constants in the EVE engine, this is discovered when somebody reads a newsletter; if they are dated reference data with an owner, the 2026 values are loaded in 2024 and treasury has eighteen months to hedge or to prepare the conversation. For contrast, the same +200bp on the **contractual** view (NMD all overnight) gives ΔEVE **−276.3m = −59.4% of Tier 1** — the behavioural model is worth 45 points of Tier 1 in this measure alone.

### 3.5 Engineering the IRRBB stack

Shocks are reference data (B2) — not a constant, not a config file edited in place:

```python
@dataclass(frozen=True)
class ShockSet:
    set_id: str          # "BCBS_2024_RECAL" | "EU_SOT_2024_856" | "INTERNAL_2026H2"
    currency: str        # keyed per currency — a single global scalar is the 2016 design
    effective_from: date;  effective_to: date | None
    parallel_bp: int;  short_bp: int;  long_bp: int
    floor_immediate_bp: int       # -100 Basel, -150 EU
    floor_step_bp_per_year: int   # +5 Basel, +3 EU
    floor_horizon_years: int      # 20 Basel, 50 EU
    decay_x_years: int            # 4
    source: str                   # citation to the instrument
    owner: str                    # a named person, not a team
```

Selection is `(set_id, currency, as_of)`. Re-running 2025-12-31 must pick the 2016 sizes; re-running a 2026 date must pick whichever set that reporting stream requires. That is what makes B18 true for IRRBB.

**NII is not a variant of the EVE engine.** One cash-flow engine with discounting switched off produces a wrong NII, because NII projects _accruals along a path_, not a revaluation of a static profile:

|               | EVE engine                       | NII engine                                                                                                     |
| ------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Object        | PV of a run-off profile          | 12- and 36-month projection of interest income and expense                                                     |
| Rates         | Instantaneous shock to the curve | A **path**: forward curve plus shock, month by month                                                           |
| Margins       | Optionally excluded              | **Included and modelled** — new-business margin, deposit pass-through, floors                                  |
| Roll-over     | None                             | Explicit reinvestment/refinancing assumption per product                                                       |
| Basis risk    | Implicit in bucket assignment    | **Explicit** — Euribor vs €STR vs the administered savings rate diverge, and that divergence _is_ the exposure |
| Output        | One number per scenario          | A monthly path, decomposable by product, entity and driver                                                     |
| Reconciles to | Nothing directly                 | The financial plan and last period's realised NII — this is the back-test                                      |

Two engines over one position store. Requiring the NII path to tie back to realised NII month by month is the single most effective control on the stack: a projection never compared to an outturn is an opinion.

**Reporting.** EU institutions report the EVE and NII SOT results, the underlying exposures and the behavioural assumptions (including modelled NMD maturities and prepayment rates) on dedicated supervisory templates. Confirm the current template codes, population and reference dates against the framework version in force — EBA framework 4.2 completed the DPM 2.0 transition, 4.3 released Q2 2026, and 4.4 phases in December 2026 then September 2027, so two taxonomy versions run at once (`references/regulatory-reporting.md`). IRRBB also feeds the ICAAP (`references/capital-and-regulation.md`) and Pillar 3, which since the Pillar 3 Data Hub went live (submissions from 26 January 2026) is a structured submission the EBA can diff against COREP (B3).

## 4. Behavioural modelling (B5)

The heart of ALM, and where supervisors push hardest, because it is where a bank chooses its own answer.

### 4.1 Non-maturity deposits

| Assumption                  | What it says                                                                     | Typical failure                                                           |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Core / volatile split**   | What share persists through a stress and a rate cycle                            | Calibrated on a period with neither                                       |
| **Repricing beta**          | Pass-through: how much of a policy move reaches the customer rate, with what lag | One beta for a segmented book; symmetric up and down                      |
| **Decay / run-off profile** | How the core balance amortises across buckets                                    | Flat amortisation unrelated to observed attrition                         |
| **Cap on assumed maturity** | The longest tenor the core may be assigned                                       | Ignored, producing a five-year average maturity on an overnight liability |

**Caps.** Supervisory frameworks cap how long non-maturity deposits may be assumed to last, differing by category (retail transactional, retail non-transactional, wholesale) and by whether the standardised approach is used. Treat each cap as dated reference data per jurisdiction and per approach (B2) and read the current text — these are among the parameters most often quoted from memory and wrongly.

**Segment before parameterising.** A single beta across a deposit book is close to meaningless. Minimum split: retail / corporate / financial; transactional / savings; branch / digital / broker-sourced; insured / uninsured; balance band; relationship depth (single product vs salary-credited primary account). Beta and core share vary by an order of magnitude across those cells, and the worst-behaved cells are exactly the ones a growth strategy adds.

**The data window must span more than one rate regime (B5).** A model calibrated on 2015–2021 has seen one regime — rates at or below zero, deposits abundant, betas near zero because there was nothing to pass through. It estimates a low beta and a high core share, and it is wrong in the only scenario that matters. Minimum window: one full tightening and one full easing cycle, which as of 2026 reaches back at least to 2004–2009, with an explicit treatment of the structural break. An institution younger than that uses external or peer data, says so, and holds a larger uncertainty add-on.

**Back-test, worked.** A €6,000m savings book; the model assumed a 15% cumulative beta from a 2015–2021 window:

|    Policy rate | Rate paid | Cumulative beta |
| -------------: | --------: | --------------: |
|          0.00% |     0.00% |               — |
|          2.00% |     0.30% |           15.0% |
|          4.00% |     1.00% |           25.0% |
|          4.50% |     1.35% |       **30.0%** |
| 4.00% (easing) |     1.30% |           32.5% |
|          3.00% |     1.05% |           35.0% |
|          2.15% |     0.80% |       **37.2%** |

Two findings a properly designed back-test surfaces automatically. **Beta accelerates with the level and pace of the move**: 15% held for the first 200bp and then broke, and the annual NII error at the peak is `6,000 × (30% − 15%) × 4.50% = €40.5m` — against a Tier 1 of €465m in the §2.3 example. And **pass-through ratchets**: the easing-leg cumulative beta (37.2%) exceeds the tightening leg (30.0%), because rates paid fall more slowly than they rose. A symmetric beta understates down-cycle margin compression by construction; model up-beta and down-beta separately.

### 4.2 Prepayment, early redemption, pipeline and commitments

**Asset prepayment** — full redemption on move or refinance, partial and contractual overpayment. Drivers: rate incentive (contract rate vs currently available), seasoning, burnout, seasonality, LTV, channel, penalty structure and any regulatory cap on early-repayment charges. A pure rate-incentive model fails on books where prepayment is housing-transaction-driven and rate-insensitive. **Liability early redemption** — term-deposit breaks, notice-account behaviour, and the behaviour of a bonus-rate product at the end of its bonus period, a cliff the contractual view cannot see. Both sides are **written options**; if FTP does not charge for them (§6), the product looks more profitable than it is and sales will grow it.

**Pipeline** — offers made and not yet drawn are a rate exposure from the moment the customer's rate is fixed. Exposure is `pipeline × pull-through`, and pull-through is itself rate-dependent: it falls when rates drop and the customer can do better elsewhere, which is exactly when the hedge is loss-making. Model it as a function of the rate move, not as a constant. **Commitments** — undrawn revolvers, overdrafts and construction facilities. Drawdown correlates with borrower distress and market-wide stress, so ordinary-times utilisation is the wrong input, and regulatory drawdown factors are floors rather than estimates.

### 4.3 What "governed model" means as an artifact

| Component                 | Concretely                                                                                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner**                 | A named individual in the first line, and a named second-line validator. Not "Treasury" and "Risk".                                                                                           |
| **Documentation**         | Purpose, scope, theory, data, method, assumptions, limitations, and the uses it is approved for. A model approved for NII must not be silently reused for the CFP.                            |
| **Data window**           | Start and end dates, regimes covered, exclusions and why, treatment of structural breaks. Stated, not implied.                                                                                |
| **Independent challenge** | A validation report from someone who did not build it, with findings, materiality and a tracked remediation date. Challenge that produced no findings is not challenge.                       |
| **Back-test**             | Scheduled predicted-vs-realised comparison with a defined tolerance, a defined action on breach, retained history. Monthly for beta, quarterly for core and decay, annual full re-estimation. |
| **Sensitivity**           | The measure re-run at the plausible bounds of each parameter, so the reader knows what the assumption is worth (§3.4: 45 points of Tier 1).                                                   |
| **Version and lineage**   | A version id stamped on every position row that used it, so a past report reproduces with the model as it then was (B18).                                                                     |
| **Approval**              | ALCO or the model committee, minuted and dated, with the approved parameter values attached.                                                                                                  |

The US baseline changed in 2026: **SR 11-7 and SR 21-8 were superseded by the interagency SR 26-2 / OCC 2026-13 / FDIC FIL-15-2026 (17 April 2026)** — a narrower model definition, materiality-based tiering, and validation cadence tied to materiality rather than a default annual cycle. ALM behavioural models remain squarely in scope; what changes is that the tiering argument must now be made explicitly. The UK anchor remains PRA SS1/23.

### 4.4 What 2023 demonstrated — stated carefully

The claim worth making, and no more:

- **Speed.** The Federal Reserve's review of Silicon Valley Bank (28 April 2023) records that **"On March 9, SVB lost over $40 billion in deposits, and SVBFG management expected to lose over $100 billion more on March 10."** For scale, the same review notes Wachovia's 2008 failure involved about **$10bn over 8 days** and Washington Mutual's about **$19bn over 16 days** — roughly $1.2bn a day against $40bn in one day. Approximately **94% of SVB's deposits were uninsured** at year-end 2022.
- **Against the standard.** The BCBS _Report on the 2023 banking turmoil_ (October 2023) makes the comparison directly: outflows of the order of 85% of the deposit base in two days against LCR run-off assumptions of 3–40% over thirty days, concluding that banks "may not always be able to rely on an extended (eg 30-day) window of time."
- **On unrealised losses.** The same report finds unrealised interest-rate losses on fixed-income assets held at amortised cost were an important driver of several failures, and raises — without resolving — whether unrealised gains and losses on HTM assets should be treated like those on AFS.

What the evidence does **not** support: that deposit betas or core shares have a new universal value — the 2023 failures were concentrated, uninsured, digitally-connected institutional books, and a branch-sourced insured retail book did not behave that way; and that the standards were found wanting and changed — the BCBS set out **two competing views** (re-examine the LCR's scope, or treat the standards as adequate and the issue as implementation) and **declined to recommend recalibration**, prioritising supervisory effectiveness and further empirical work.

The defensible conclusion is narrower and more useful: **a deposit assumption is only as good as the segment it was estimated on and the regime it was estimated in, and concentration, uninsured share and channel are first-order drivers of outflow speed.** Which is why §10 requires the deposit book to be segmented on exactly those dimensions.

## 5. Classification and hedging as engineering-visible capital decisions (B6)

| IFRS 9             | US GAAP     | Measurement                 | P&L on a rate move  | Capital effect                        | Capital _volatility_            |
| ------------------ | ----------- | --------------------------- | ------------------- | ------------------------------------- | ------------------------------- |
| **Amortised cost** | **HTM**     | Cost less ECL, EIR accrual  | None                | None until sold or impaired           | **Zero — and that is the trap** |
| **FVOCI**          | **AFS**     | Fair value, movement to OCI | None until recycled | Through AOCI, _if AOCI is in capital_ | High, if included               |
| **FVTPL**          | **Trading** | Fair value, movement to P&L | Immediate           | Immediate, via retained earnings      | Highest                         |

The decision is made once per instrument at initial recognition — on business model and cash-flow characteristics under IFRS 9, on intent and ability under US GAAP — and it determines whether a €200m unrealised loss is a number in the risk system, a number in equity, or a number in the income statement. It is not an accounting decision with an engineering consequence; it is a capital decision that the engineering must make visible. The trap in the first row is that amortised cost removes the _signal_, not the loss: a liquidity buffer held at amortised cost is not a liquidity buffer, because monetising it recognises the loss and — under US GAAP — taints the rest of the portfolio.

**Tainting and transfers.** Under **ASC 320**, selling or transferring an HTM security other than in narrowly permitted circumstances (near maturity, substantially all principal collected, isolated non-recurring events beyond the entity's control) calls the assertion of intent and ability into question and **taints the entire HTM portfolio**, which must be reclassified to AFS, with the entity generally barred from HTM for a period. Under **IFRS 9** there is no tainting rule; reclassification out of amortised cost is permitted **only** on a change in the business model for managing those assets, expected to be very infrequent, determined by senior management as a result of significant external or internal change, and applied prospectively. The practical effect is at least as strict: an unplanned sale does not trigger reclassification, it triggers a question about whether the business-model assertion was ever valid. Either way the engineering requirement is identical and not optional: **every sale, transfer and reclassification out of amortised cost/HTM is an audited event with a reason code, an approver, a date, and a link to the permitted circumstance relied on** — not a journal entry with a free-text narrative.

**AOCI in regulatory capital.** Under the US capital rule, non-advanced-approaches banking organisations may make a one-time **AOCI opt-out election**, excluding most unrealised gains and losses on AFS securities from CET1; Category I and II may not. This is the mechanism by which SVB's AFS losses were absent from its reported ratios. **Status as of 10 September 2026: a proposal, not a rule.** The federal banking agencies proposed on 19 March 2026 (published 27 March 2026, FR document 2026-05960; comments closed 18 June 2026) to **remove the AOCI opt-out for Category III and Category IV banking organisations**, phased in over **five years at 20% / 40% / 60% / 80% / 100%** of AOCI recognition. **There is no proposed effective date** — the transition runs five years from the effective date of any final rule. Build for it; do not report as if it had happened.

**Hedge accounting** exists to stop an accounting mismatch: the derivative is at fair value through P&L, the hedged item may not be. It is an _election_, it is expensive, and it is reversible only at a cost.

|                    | **Fair value hedge**                                                                        | **Cash flow hedge**                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Hedges             | Change in fair value of a recognised item or firm commitment, attributable to a hedged risk | Variability in future cash flows of a recognised item or a highly probable forecast transaction |
| Typical ALM use    | Pay-fixed swap against a fixed-rate mortgage book or fixed-rate issuance                    | Receive-fixed swap against floating funding or rolling short-term deposits                      |
| Accounting         | Hedged item's carrying amount adjusted for the hedged risk; both legs in P&L                | Effective portion to OCI, recycled when the hedged cash flows affect P&L                        |
| Capital volatility | Reduces P&L volatility; the basis adjustment stays with the item                            | **Creates an OCI reserve** that is itself a capital-volatility source                           |
| Fails when         | Effectiveness lapses; the hedged item is derecognised early (prepayment)                    | The forecast transaction is no longer highly probable — the reserve recycles immediately        |

**Designation is a dated, documented act**: at inception, the hedging instrument, the hedged item, the hedged risk, the risk-management objective and strategy, and the method of assessing effectiveness. Undocumented at inception means no hedge accounting for that relationship, retrospectively. On **effectiveness**, IFRS 9 replaced the IAS 39 80–125% bright line with a qualitative economic-relationship test plus measurement and recognition of ineffectiveness; US GAAP remains more prescriptive, with ASU 2017-12 easing several requirements and a later ASU introducing the portfolio layer method for a designated last layer of a closed or open portfolio — confirm the standard, amendment and effective dates applicable to your framework before building, because this reference does not assert those dates. **Portfolio and macro hedges** make the hedged item a layer or a proportion, so the system must track which instruments are in the designated pool, what happens when they prepay out of it, and how the basis adjustment amortises; this is where most hedge accounting systems break. **The documentation burden is the deliverable**: designation memos, effectiveness assessments at each reporting date with the numbers, ineffectiveness recognised, de-designation events with reasons, each linked to the position record — generated by the system, or assembled by a person the week before the audit, which is the same as not having it.

```python
def cet1_sensitivity_bp(positions, shock_bp: int, aoci_included: bool) -> dict[str, Decimal]:
    """Delta CET1 in minor units, decomposed by classification bucket.
       Must exist BEFORE anyone asks 'what would 100bp do to our capital?', not after."""
    out = {"AC": Decimal(0), "FVOCI": Decimal(0), "FVTPL": Decimal(0)}
    for p in positions:
        dv = delta_fair_value(p, shock_bp)         # negative when rates rise on a fixed asset
        if p.classification == "FVOCI":
            out["FVOCI"] += dv * tax_effect(p) if aoci_included else Decimal(0)
        elif p.classification == "FVTPL":
            out["FVTPL"] += dv * tax_effect(p)
        # AC contributes nothing to regulatory capital — report it separately, never omit it
        if p.hedge_designation:
            out[p.classification] -= hedge_offset(p, shock_bp)
    out["AC_economic_only"] = sum(delta_fair_value(p, shock_bp)
                                  for p in positions if p.classification == "AC")
    return out
```

Three deliverables, in this order: **classification tagging on the position record**, not only in the accounting sub-ledger, so risk, treasury and reporting read the same tag (B3); **a transfer and reclassification audit trail** with reason codes and approvers; and **per-basis-point CET1 sensitivity by classification bucket**, run every position date under both AOCI conventions, with the amortised-cost economic loss reported alongside even though it is not in capital. The bank that could answer "what is our AFS duration and what is 100bp worth to CET1?" in an afternoon in March 2023 was in a materially different position from the bank that needed three weeks.

## 6. Funds transfer pricing

FTP is an internal market. Every asset **buys** funding from treasury at a transfer rate; every liability **sells** funding to treasury at a transfer rate. It isolates interest-rate risk in treasury so businesses earn a credit spread and a deposit spread rather than a mismatch position they did not choose; it prices funding by tenor; it prices liquidity; and it makes product profitability real. **An FTP framework that is wrong makes every product profitability number wrong, and therefore every pricing decision, every incentive and every strategic choice about the balance sheet.** Charge long fixed assets at an overnight rate and the mortgage book looks extraordinarily profitable, the business is told to grow it, and the resulting rate exposure lands in treasury as a position nobody chose.

**The curve.** One per currency, built from instruments the bank could actually transact — the swap curve plus the bank's own senior unsecured funding spread, not a risk-free curve and not the policy rate. Published, versioned and dated: the curve used to price a deal is the curve stamped on that deal, and it never changes retrospectively. Tenor points dense enough that interpolation creates no arbitrage between adjacent products. Governed by ALCO, owned by treasury, construction method documented (B2).

**Matched-maturity mechanics**, at origination: (1) determine the FTP tenor from the repricing/behavioural profile, not the legal maturity — a 5-year floating loan on 3M Euribor gets the 3M point, a 5-year fixed loan the 5-year point, an amortising loan a cash-flow-weighted strip across the curve; (2) add the **liquidity premium** for that tenor; (3) stamp the resulting rate on the contract **immutably for the life of the deal**, so the business margin is fixed at origination and cannot be improved or destroyed by later rate moves; (4) treasury holds the difference between the book of transfer rates and actual funding cost, and manages it as a position with its own limits.

Worked, on a 5-year transfer curve of 2.60% and an overnight rate of 2.10%:

| Product                        | Customer rate | FTP components                     | FTP rate |                   Business margin |
| ------------------------------ | ------------: | ---------------------------------- | -------: | --------------------------------: |
| 5y fixed mortgage              |         4.20% | 2.60 base + 0.45 liquidity premium |    3.05% |                        **1.15pp** |
| — same, mispriced at overnight |         4.20% | 2.10                               |    2.10% | 2.10pp — **overstated by 0.95pp** |
| 1y term deposit                |    1.80% paid | 1y curve 2.30                      |    2.30% |                        **0.50pp** |
| NMD savings, 60% core          |    0.90% paid | 0.60 × 2.60 + 0.40 × 2.10          |   2.400% |                       **1.500pp** |
| — same, 30% core               |    0.90% paid | 0.30 × 2.60 + 0.70 × 2.10          |   2.250% |                           1.350pp |

The last two rows are §4 restated in euros: on a €2,400m savings book, a 30-point difference in the assumed core share moves **€3.60m a year** of attributed margin between the deposit business and treasury. Nobody's cash changed; the behavioural model decided who is profitable.

**Two liquidity charges, frequently conflated.** The **liquidity (term) premium** is charged on _funded_ assets by tenor — the marginal cost of raising term funding over the swap curve, which is what makes a 10-year asset genuinely more expensive than a 1-year asset even on a flat curve. The **contingent liquidity charge** is charged on _unfunded_ commitments as `undrawn × drawdown factor × liquidity premium`. On €1,200m of undrawn corporate facilities at a 10% drawdown factor and a 45bp premium: `1,200 × 0.10 × 0.0045 = €0.54m` a year — small per facility, decisive when a relationship manager is deciding whether to grant a €200m line to win a mandate. Add, separately and visibly, the cost of carrying the liquidity buffer, allocated to the businesses that generate the outflow requirement.

**Behavioural FTP for non-maturity deposits.** The core/volatile split becomes a **replicating portfolio**: the balance is notionally invested in a ladder of tenors whose weights reproduce the modelled decay profile, and the FTP credit is the ladder's weighted yield. **Tranche the credit, do not average it** — a single blended rate hides composition and cannot be back-tested. **The ladder rolls and the model does not re-price history** — new balances enter at today's curve, existing tranches keep their original rate until they roll, and re-striking the whole book monthly recreates exactly the rate exposure FTP is meant to remove. **Recalibration is prospective and minuted**, applied to new tranches and disclosed to the affected business as a dated margin change. And **publish the assumption to the business measured on it**, because a business held to a margin it cannot derive will manage around the number.

| FTP failure                         | Symptom                                       | Consequence                                                        |
| ----------------------------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| Single pool rate for everything     | Every product shows the same spread shape     | All rate risk is attributed to the businesses; nobody manages it   |
| Rate re-struck each period          | Margins move with rates on a fixed-rate book  | The business hedges a risk it did not take                         |
| No liquidity premium                | Long assets look cheap to fund                | The balance sheet lengthens and NSFR deteriorates quietly          |
| No contingent liquidity charge      | Undrawn lines are free                        | Commitments grow without limit, and LCR outflows with them         |
| FTP rate not stored on the contract | Historic profitability cannot be reproduced   | B18 fails for management reporting                                 |
| Curve owned by nobody               | Ad-hoc adjustments before a pricing committee | The internal market becomes negotiable and stops being information |

## 7. Liquidity: the ratios

### 7.1 LCR — what it actually measures

**"Can this bank survive thirty days of a prescribed, standardised stress using assets it can certainly monetise?"** A stock measure with a prescribed scenario, not a forecast. Its value is comparability across institutions, not accuracy about yours. `LCR = HQLA / (outflows − min(inflows, 75% of outflows)) ≥ 100%`

**HQLA.** Basel: Level 1 without haircut or limit; Level 2 capped at 40% of the buffer; Level 2B capped at 15%; Level 2A haircut 15%; Level 2B 25% (qualifying RMBS) or 50% (qualifying corporate debt and common equity). The EU expresses the same caps as minima — Level 1 ≥ 60% of the buffer, Level 1 excluding covered bonds ≥ 30%, Level 2B ≤ 15% — with haircuts of at least 7% on extremely-high-quality covered bonds, at least 15% on Level 2A, 25–35% on qualifying ABS, 30% on certain covered bonds, 50% on qualifying corporate debt and shares.

| Category (EU Delegated Regulation 2015/61)                                                                     |                                                                         Factor |
| -------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------------------------: |
| Stable retail, DGS-covered, relationship/transactional criteria met                                            | 5% (3% where the Commission has confirmed the scheme, DGS-covered to €100,000) |
| Other retail                                                                                                   |                                                                            10% |
| Retail meeting one higher-risk criterion, or balance > €500,000                                                |                                                                         10–15% |
| Retail meeting several higher-risk criteria                                                                    |                                                                         15–20% |
| Operational deposits — DGS-covered portion / remainder                                                         |                                                                       5% / 25% |
| Correspondent banking and prime brokerage balances                                                             |                                                                           100% |
| Non-operational, non-financial customers — DGS-covered / remainder                                             |                                                                      20% / 40% |
| Undrawn committed facilities — retail / non-financial corporates / credit institutions and financial customers |                                                                 5% / 10% / 40% |
| Inflows — monies due from retail and non-financial customers / financial customers                             |                                                                     50% / 100% |
| **Inflow cap**                                                                                                 |                                                      **75% of total outflows** |

Higher-risk retail criteria include internet-only access, an above-market rate, foreign-currency denomination and maturity inside the 30 days — a precise description of the deposit a growth product acquires.

**The operational-deposit distinction is the highest-value classification in the calculation** (25% versus 100% for a financial counterparty) and it is a _substantive_ test, not a label: the deposit must arise from clearing, custody or cash-management services on which the customer has substantive dependency, be held in a specifically designated account, be priced without an incentive to leave excess balances, and have excess balances above the operational requirement stripped out and treated as non-operational. Build the excess-balance calculation as a scheduled job with a stored methodology, or the classification is an assertion.

**The inflow cap** means no bank can rely on collecting from others: at most 75% of outflows can be offset, so everyone holds a real buffer. In a bank with a large short-dated interbank asset book it binds hard, and effort spent accelerating inflows is wasted. **The currency dimension**: the consolidated LCR can be comfortable while the bank is short in a currency it cannot fund. Report and limit **by material currency**, and know who can convert what, in what size, in stress, at what cost — an FX swap market that funds a USD position in calm conditions is exactly what closes in a dollar squeeze. Same B7 multi-dimensionality that §8 applies intraday.

### 7.2 LCR, worked

| HQLA                                                 | Gross | Haircut |                      Counted |
| ---------------------------------------------------- | ----: | ------: | ---------------------------: |
| Level 1 (reserves + government bonds)                | 700.0 |      0% |                        700.0 |
| Level 2A                                             | 500.0 |     15% |                        425.0 |
| Level 2B                                             | 300.0 |     50% |                        150.0 |
| Level 2B cap (15% of buffer) = 198.5 — does not bind |       |         |                        150.0 |
| Level 2 cap (40% of buffer) = 466.7 — **binds**      |       |         | **466.7** (108.3 disallowed) |
| **HQLA**                                             |       |         |                  **1,166.7** |

| Flow                                                                 |           Balance |         Factor |              Amount |
| -------------------------------------------------------------------- | ----------------: | -------------: | ------------------: |
| Stable retail, DGS-covered, criteria met                             |             2,600 |             5% |               130.0 |
| Other retail                                                         |             1,400 |            10% |               140.0 |
| Retail, higher-outflow category                                      |               300 |            15% |                45.0 |
| Operational deposits — DGS-covered / remainder                       |         100 / 500 |       5% / 25% |         5.0 / 125.0 |
| Corporate non-operational — DGS-covered / remainder                  |         150 / 750 |      20% / 40% |        30.0 / 300.0 |
| Financial customer deposits                                          |               400 |           100% |               400.0 |
| Undrawn facilities — retail / corporates / credit institutions       | 500 / 1,200 / 200 | 5% / 10% / 40% | 25.0 / 120.0 / 80.0 |
| **Total outflows**                                                   |                   |                |         **1,400.0** |
| Inflows: retail 180 @ 50%, corporate 220 @ 50%, financial 300 @ 100% |                   |                |               500.0 |
| Inflow cap 75% × 1,400 = 1,050.0 — does not bind                     |                   |                |               500.0 |
| **Net cash outflow**                                                 |                   |                |           **900.0** |

**LCR = 1,166.7 / 900.0 = 129.6%.**

Now change one thing that is not cash. Reclassify €300m of "operational" deposits as financial non-operational — because the excess-balance test was applied properly, or because a supervisor disagreed with the designation: **outflows 1,625.0, net cash outflow 1,125.0, LCR 103.7%.** A fall of **25.9 percentage points** with no money moving and no decision taken. Two consequences follow: the operational classification must be evidenced per account and re-tested on a schedule, and the ratio must be decomposable so a movement is attributable to a balance change, a factor change or a classification change (B3, B18). A ratio that moves 26 points and cannot be decomposed is a finding on its own.

### 7.3 NSFR, and what did and did not change after 2023

The structural counterpart: available stable funding over required stable funding, over a one-year horizon, ≥ 100%. ASF factors weight liabilities by tenor and stickiness (capital and funding beyond one year at the top, stable retail next, short wholesale from financial counterparties at zero); RSF factors weight assets by liquidity and residual maturity, with encumbrance beyond one year forcing 100%. The exact factor tables and maturity bands are in Basel NSF30/NSF40 and, in the EU, CRR Part Six Title IV, and they differ across jurisdictions in ways that matter. **Treat every factor as dated reference data with a named owner, keyed by jurisdiction (B2) — do not embed a factor table from a textbook or from this document.** What is stable and worth internalising is the behaviour: NSFR penalises encumbrance and short financial-institution funding and rewards term issuance and retail deposits, so a repo book that looks free in the LCR is expensive in the NSFR.

**No jurisdiction has recalibrated LCR or NSFR outflow rates in response to the 2023 turmoil.** The Basel outflow chapter (LCR40) has been in force in its current form since 30 March 2023 and the BCBS declined to recommend recalibration (§4.4). All movement has been supervisory: ILAAP and SREP scrutiny of deposit segmentation, concentration and uninsured share; realism of monetisation — can you actually sell or repo the buffer, in size, in days, at the assumed price, and have you ever tried (§9, §10); central bank facility readiness (§9.3); and intraday capability (§8). Do not build to an expectation that the ratios will be re-cut. Build to the expectation that you will be asked to evidence the assumptions behind your own numbers.

### 7.4 The internal metrics that matter more than the ratio

| Metric                                        | Definition                                                                                          | Why it beats the LCR                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Survival horizon**                          | Days until counterbalancing capacity is exhausted, per scenario, currency and entity                | Answers "how long have we got?" not "did we pass?"                    |
| **Counterbalancing capacity by time-to-cash** | Buffer split into cash today / repo today / repo in 3 days / sale in 5 days / central bank in 1 day | Makes monetisation a schedule rather than a total                     |
| **Funding concentration**                     | Top-10 and top-20 depositor share; largest single counterparty; largest channel                     | The LCR treats 10,000 corporates and one corporate identically at 40% |
| **Uninsured share by segment**                | Balances above the insurance limit, by segment and channel                                          | The strongest observed predictor of outflow speed (§4.4)              |
| **Wholesale maturity ladder**                 | Refinancing due by week for 12 months, against buffer                                               | Shows the cliff the 30-day window cannot see                          |
| **Behavioural vs contractual run-off**        | Both, side by side, per segment                                                                     | Makes the assumption visible instead of embedded                      |
| **Encumbrance ratio and trend**               | Encumbered / total assets, plus unencumbered eligible collateral                                    | Falling unencumbered collateral leads a funding squeeze               |
| **Intraday peak usage vs available**          | §8                                                                                                  | An end-of-day ratio cannot see a midday failure                       |

## 8. Intraday liquidity (B7)

An end-of-day balance is an accounting artefact. A bank fails when it cannot settle at 11:40, and that evening's end-of-day position — had it survived — would have looked fine.

**BCBS 248**, _Monitoring tools for intraday liquidity management_ (**11 April 2013**, unchanged), applies to internationally active banks, is **reported monthly from 1 January 2015**, **per currency** where intraday liquidity is managed currency by currency, and **per large-value payment system** for each system in which the bank participates.

| Tool                                                    | Applies to                             | What it measures                                                                     |
| ------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ |
| A(i) Daily maximum intraday liquidity usage             | All reporting banks                    | Largest net negative (and positive) cumulative position across the day               |
| A(ii) Available intraday liquidity at start of day      | All reporting banks                    | Reserves, committed and uncommitted lines, unencumbered eligible collateral          |
| A(iii) Total payments                                   | All reporting banks                    | Gross values sent and received                                                       |
| A(iv) Time-specific obligations                         | All reporting banks                    | Obligations that must settle by a fixed time or have an expected intraday deadline   |
| B(i) Payments made on behalf of correspondent customers | Banks providing correspondent services | Concentration of the customer flow you fund                                          |
| B(ii) Intraday credit lines extended to customers       | Banks providing correspondent services | Exposure granted, and its peak usage                                                 |
| C(i) Intraday throughput                                | Direct participants                    | Percentage of outgoing payments settled by defined times, by value, within each hour |

Four stress scenarios: **own financial stress**; **counterparty stress**; **customer bank stress**; and **market-wide credit or liquidity stress**.

**The data model.** The monitoring tools are an output. The requirement underneath is a **time series of the settlement position, per legal entity, per currency, per settlement system**, at the granularity the system itself moves — for an RTGS that is every settlement event, not an hourly snapshot. Everything else is a query over it. Store events and derive positions, because a position table updated in place cannot answer "what was the position at 11:40 last Tuesday" (B18). Include the _sources_ of intraday liquidity, not just the balance: reserves, committed lines (grantor named, limit dated), uncommitted lines shown separately because they are not liquidity in stress, unencumbered eligible collateral at current haircut, and confirmed incoming payments. Never net across entities or currencies — a surplus elsewhere is not available without a transfer that has a cut-off, a cost and possibly a restriction.

**Worked**, single currency, single LVPS, EUR m:

|                                              |                                                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------: |
| Available intraday liquidity at start of day |                          **850** = 400 reserves + 300 committed line + 150 pre-positioned collateral |
| Daily maximum net debit position             |                                                                                     **620** at 11:40 |
| Headroom at peak                             |                                                                               230 (27% of available) |
| Committed line drawn at peak                 |                                                                                 220 of 300 (**73%**) |
| Throughput, cumulative % of outgoing value   | 09:00 8 · 10:00 19 · 11:00 31 · **12:00 45** · 13:00 58 · 14:00 71 · 15:00 86 · 16:00 97 · 17:00 100 |
| Policy floor 50% by 12:00                    |                                                   **Breached at 45%** — logged, explained, escalated |
| Time-specific obligations due by 15:00       |                                                      210 against 400 available at 14:00 — cover 1.9× |

The end-of-day position is flat and the LCR is 129.6%, yet intraday the bank consumed 73% of a committed line it does not control, was late against its own throughput policy, and could not have met a €620m peak had the line been withdrawn that morning — which is precisely what a counterparty does when it is worried about you.

**What 24/7 rails do to a concept built around a settlement day.** BCBS 248 assumes an opening balance, a throughput curve and a close. Instant rails have none. **The day does not close** — EU instant payments (receive since 9 January 2025 for euro; send and Verification of Payee since 9 October 2025), FedNow and RTP settle continuously, so deposits can leave at 03:00 on a Sunday. **The funding source does close — but read the window precisely, because two different floors fall out of it.** The T2 operational day runs **19:30 → 18:00 CET, 22.5 hours**, five days a week, in two segments: **RTS I, 19:30–02:30**, for ancillary systems and liquidity transfers, and **RTS II, 02:30–18:00**, for all payment types (`payments-and-messaging.md` §3.1). So **on a weeknight the rail is not shut**: RTS I reopens at 19:30 and a liquidity transfer into the pre-funded instant position is possible, which makes the unreplenishable gap the 18:00–19:30 close plus whatever your own operational cut-off and staffing add — not the whole night. **Across a weekend or a TARGET holiday there is no replenishment at all**, and the position must survive from Friday's last transfer window to the next operating day's start unaided, longer over a long weekend; extended hours and weekend liquidity-transfer windows are a Eurosystem roadmap item with no date. The two cases need two numbers. Size the nightly floor off the weekend rule and you over-fund a central-bank balance every weeknight; size the Friday buffer off the weeknight rule and you under-fund, queue or reject on a Saturday night, and that is a Regulation (EU) 2024/886 breach, not a service incident (`payment-operations-and-controls.md` §8.2). **The peak moves**: with instant rails the maximum net debit position can occur outside the T2 operating day, when no line can be drawn and no collateral pledged, and monitoring "the business day" misses it entirely. The consequence is a hard operational limit — a floor on the pre-funded position, **calibrated separately for a weeknight and for a weekend or TARGET holiday**, monitored continuously, with an automated alert and a defined action (throttle, pull liquidity forward before cut-off, draw in RTS I where the calendar allows it, or stop sending) and a rehearsed weekend escalation with a named authority. A limit whose only remedy is a T2 liquidity transfer is not a limit once the operating day has closed — and from Friday's close it is not a limit for the rest of the weekend. For rails and nostro management see `references/payments-and-messaging.md`, and for cut-offs and pre-funding mechanics `references/payment-operations-and-controls.md`; the liquidity view here must be built from the same event stream or the two will disagree.

## 9. Collateral, encumbrance and facility readiness

### 9.1 The inventory, eligibility and revaluation

One collateral inventory, reconciled daily in three directions: **your books**, the **custodian/tri-party agent**, and the **central bank pool**. Per position: instrument, ISIN, nominal, market value, price source, location, legal owner, pledgee, purpose, eligibility per pool, haircut per pool, and current encumbrance. The failure is universal and boring: the securities book says the bond is available, the custodian says it was delivered out under a repo on Tuesday, and the central bank pool report shows it pledged. All three are right about different things, and the number that matters — unencumbered, eligible, deliverable today — is none of them.

**Eligibility is a property of a pool, not of an asset.** The same bond may be ECB-eligible, ineligible at the Fed, acceptable to a tri-party agent at one haircut and unacceptable bilaterally; model it as `(instrument, pool, as_of) → eligible?, haircut`. **Haircuts and eligibility criteria change on dates by decision of the pool operator** — dated reference data with a named owner (B2); a haircut schedule embedded in a valuation job is a defect. **Revalue daily and on trigger**, because a downgrade, an index exclusion, a change to the central bank's framework or a market move can remove an asset from the buffer overnight, and counterbalancing capacity must move the same day. **Report post-haircut deliverable value as the headline**, never nominal — nominal collateral has never funded anything.

### 9.2 Asset encumbrance

Encumbrance is reported to supervisors (in the EU through the dedicated COREP asset-encumbrance templates — `references/regulatory-reporting.md`) and tells a supervisor, a rating agency and a senior unsecured creditor how much of the balance sheet is already spoken for. Sources: repo, covered bond cover pools, retained securitisation notes, central bank operations, margin posted to CCPs and bilateral counterparties, cash collateral. Two rules: **over-collateralisation counts** — a cover pool at 115% encumbers 115%, not 100%; and **trend beats level** — a rising encumbrance ratio with a falling unencumbered-eligible balance is the classic pre-stress signature and belongs in the early-warning set with a trigger (§10.3).

### 9.3 Central bank facility readiness as an engineering deliverable

Since 2023 this has hardened from a good idea into a supervisory expectation. In the US, the interagency **Addendum to the Interagency Policy Statement on Funding and Liquidity Risk Management (28 July 2023)** states that where the discount window is part of a firm's contingency funding plan the firm **should establish and maintain operational readiness to use it**, including **periodic transactions**. In the euro area, the ECB's **13 March 2024** changes to the operational framework put main refinancing operations at the centre of meeting banks' liquidity needs, retained fixed-rate full allotment and narrowed the MRO–deposit facility spread from 50 to 15 basis points — a design in which regular recourse is intended to be ordinary rather than a distress signal. (Read the statement itself before characterising it as an explicit de-stigmatisation: the design supports that reading; the text is about the framework.)

| Readiness artifact                                                      | Evidence                                                                                   |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Signed legal agreement** in force, per entity and per currency        | Executed agreement, counterparties, effective date, annual confirmation                    |
| **Collateral pre-pledged and valued** in the pool, in size              | Pool report, post-haircut value, dated, reconciled to §9.1                                 |
| **Operational access tested** — people, credentials, connectivity       | A named, currently-employed authorised list with credentials exercised in the last quarter |
| **A test draw executed**, with the **elapsed time measured** end to end | Date, amount, request-to-funds timing, what went wrong, what was fixed                     |
| **Board and ALCO awareness** that use is planned and not exceptional    | Minuted, so drawing in stress is not a first-time decision                                 |

The measured elapsed time is the deliverable. "We have a signed agreement" and "we drew €50m on 14 May 2026 and the funds arrived in 43 minutes" are different statements, and only the second is an input to a survival-horizon calculation.

## 10. Stress testing and the contingency funding plan

### 10.1 Scenarios and severity

| Family            | Shock                                                                                      | What it tests                                                               |
| ----------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| **Idiosyncratic** | Multi-notch downgrade, adverse press, an operational or fraud event, a partner failure     | Funding flight _to you_, rating triggers, collateral calls, line withdrawal |
| **Market-wide**   | Funding markets close, asset prices fall, haircuts widen, the FX swap market seizes        | Monetisation capacity, encumbrance headroom, currency mismatch              |
| **Combined**      | Both, with the market-wide shock removing your ability to respond to the idiosyncratic one | The realistic case, and the one that must drive the CFP                     |

Also run **reverse stress tests**: not "what happens under X" but "what set of events makes this institution non-viable" — the answer names the concentrations and assumptions that actually carry the firm. Severity is where stress testing is won or lost, and the argument must be written. **Anchor to observed events, then justify going beyond them** — §4.4 gives the anchors, and if your scenario is milder the document must say why _your_ book is different (segment mix, insured share, channel, concentration) in measured data, not conviction. **State the calibration basis per assumption** — historical, hypothetical, peer, or regulatory floor; mixing them unlabelled produces a scenario nobody can defend. **The regulatory factor is a floor, not an estimate**: 10% on other retail is what the LCR prescribes, but what would _your_ digitally-acquired, above-market-rate, uninsured segment do? It should be worse. **Recalibrate when the book changes** — adding €2bn of aggregator-sourced deposits invalidates the previous calibration, so tie recalibration to a portfolio-composition trigger, not only the annual cycle.

### 10.2 Monetisation timelines evidenced by execution

The most consequential untested assumption in any liquidity stress test is that the buffer converts to cash on schedule. Replace assumption with evidence:

| Buffer component                      | Assumed time to cash | Evidence required                                                                |
| ------------------------------------- | -------------------- | -------------------------------------------------------------------------------- |
| Central bank reserves                 | Same day             | Trivially true                                                                   |
| Central bank facility draw            | Same day             | **A measured test draw** (§9.3)                                                  |
| Repo of government bonds              | Same day / T+1       | Executed trades in size, with date, size and haircut achieved                    |
| Outright sale of Level 2A             | 1–3 days             | Executed sales, and the price achieved against the marked price                  |
| Level 2B, less liquid securities      | 3–5 days+            | Rarely evidenced — assume worse, and say so                                      |
| Committed facilities from other banks | On demand            | The agreement, plus a view on whether it is drawable when they are also stressed |

Where no execution evidence exists, the honest treatment is a longer timeline and a larger haircut, with the gap recorded as a known limitation. A CFP whose first three actions have never been performed is a document — the logic that makes an untested exit plan worthless (B15) applies here.

### 10.3 Early-warning indicators

An EWI is not a chart. It is a **metric, a threshold, an owner and a defined action**:

| Indicator                               | Trigger                                             | Action                                                         |
| --------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------- |
| Net daily deposit flow by segment       | > 1% of segment in a day, or > 3% in five days      | Treasury alert; segment analysis within 4 hours; ALCO notified |
| Uninsured deposit balance trend         | Fall > 5% in a month                                | CFP amber; funding plan review                                 |
| Top-20 depositor concentration          | Increase > 3pp in a quarter                         | Concentration limit review at ALCO                             |
| Senior unsecured / CDS spread           | > 50bp widening vs peer index in a week             | Market-wide monitoring; pre-emptive buffer build               |
| Unencumbered eligible collateral        | Below the CFP minimum                               | Halt new encumbrance; escalate                                 |
| Intraday peak usage vs available        | > 80% on any day, or 3 days in a rolling 10         | Intraday review; line renegotiation                            |
| Wholesale rollover rate                 | < 80% of maturing volume in a week                  | Amber; extend tenor; reduce dependence                         |
| Retail online withdrawal request volume | > 3× the 90-day mean in an hour                     | **Automated** — 24/7 rails make this hourly, not daily         |
| Rate-comparison-site position           | Product falls out of the top 10 while balances grow | Pricing and stickiness review                                  |

Amber and red states are declared by a named role against stated criteria, not by consensus in a meeting (B4).

### 10.4 The CFP as a tested runbook, and outflow in hours

A contingency funding plan is a runbook, not a policy. It states **invocation criteria** — the specific EWI states that move the firm to amber and red, and the named role (plus deputy) with authority to declare each; **actions in priority order**, each with expected amount, expected time to cash, named owner, approval required, operational steps and dependencies — "draw the central bank facility" is not an action, "Treasury Operations submits via [channel] under agreement [ref], authorised signatories [named], expected €X within 43 minutes based on the 14 May 2026 test" is; **who talks to whom** — supervisor (and when notification becomes mandatory), central bank, deposit insurer, rating agencies, major depositors, market, staff — with drafts written; **what is stopped** — new lending commitments, buybacks, dividend, non-essential encumbrance; and **a tested rehearsal** at least annually that measures elapsed times and produces findings (`references/resilience-and-operations.md`, B16), including a **weekend and out-of-hours variant**, because §8.

Thirty-day and five-day ladders remain necessary for the ratios and are not sufficient. The internal scenario must run on an **hourly grid for at least the first 72 hours**, because that is the timescale of the observed events: over $40bn in one day at SVB with over $100bn more expected the next — roughly $6bn an hour across a US business day, against a 2008 benchmark of $1.2bn a _day_. A workable shape, per currency and per legal entity:

| Hour                                          | Uninsured digital | Uninsured relationship | Insured retail |        Wholesale | Line drawdown |
| --------------------------------------------- | ----------------: | ---------------------: | -------------: | ---------------: | ------------: |
| H+0 to H+4 (news breaks, business hours)      |               15% |                     5% |             1% |              10% |            5% |
| H+4 to H+12                                   |               25% |                    10% |             2% |              40% |           15% |
| H+12 to H+24 (overnight — instant rails only) |               15% |                     5% |             2% | 0% (RTGS closed) |            0% |
| H+24 to H+48                                  |               20% |                    15% |             5% |              40% |           30% |
| H+48 to H+72                                  |               10% |                    10% |             5% |        remainder |     remainder |

The overnight row exists only because of instant payments, and it is the row where no mitigating action is available. Calibrate the percentages to your own segmentation and defend them per §10.1; the structure is the point.

### 10.5 The data model that makes it possible

```sql
CREATE VIEW deposit_stress_segments AS
SELECT d.as_of, d.legal_entity, d.currency, d.product_code,
       d.channel,                       -- branch | online | mobile | broker | aggregator | api_partner
       CASE WHEN d.balance_minor <= s.coverage_limit_minor
            THEN 'insured' ELSE 'partly_uninsured' END          AS insurance_status,
       LEAST(d.balance_minor, s.coverage_limit_minor)           AS insured_minor,
       GREATEST(d.balance_minor - s.coverage_limit_minor, 0)    AS uninsured_minor,
       c.relationship_tier,             -- primary | secondary | single_product
       c.salary_credited_last_90d,      -- the strongest stickiness signal there is
       c.tenure_months, d.rate_bp,
       d.rate_bp - m.market_best_bp                             AS rate_vs_market_bp,
       d.balance_minor
FROM   deposit_balance d
JOIN   customer c       ON c.customer_id = d.customer_id
JOIN   deposit_scheme s ON s.scheme_id = d.scheme_id AND d.as_of BETWEEN s.valid_from AND s.valid_to
LEFT JOIN market_rate m ON m.product_class = d.product_class AND m.as_of = d.as_of;
```

**Insured/uninsured is computed per depositor, not per account** — the coverage limit applies across a depositor's accounts and depends on account category and ownership, with joint and fiduciary accounts following special rules; the aggregation key is the legal depositor, and getting this wrong overstates the insured share, which is the direction that flatters you. `salary_credited_last_90d` and `relationship_tier` are the segmentation that predicts behaviour; product code is not. Concentration is computed from the same view — top-N depositors by uninsured balance, per entity and currency — and is a limit, not a chart. **If a partner or BaaS programme holds the depositor-level record, none of this exists**; that is the balance-sheet cost of B1, and why `references/bank-partnership-baas.md` treats beneficial-owner-level records as non-negotiable.

## 11. Governance

**ALCO** owns the balance-sheet position between board meetings. What makes it real: **delegated authority from the board in writing**, with a stated remit and limits it may not change; **membership** covering treasury, finance, risk (independently, with the right to dissent on the record) and the business lines whose products move the position; **decisions minuted with the number attached** — position, limit, utilisation, decision, owner, date, because a minute recording a discussion and not a decision is an audit finding; and **monthly at minimum with a defined emergency convening path** (B4): named quorum, contactable out of hours, able to act within hours.

| Limit                             | Typical form                                                                 | Set by                  | On breach                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| ΔEVE, worst scenario              | % of Tier 1, inside the 15% SOT with headroom                                | Board, on ALCO proposal | Immediate ALCO notification; dated remediation plan; board if not cured in a defined period |
| ΔNII, 12m                         | % of Tier 1 or of budgeted NII, inside the 5% SOT                            | Board                   | As above                                                                                    |
| Repricing gap by bucket           | Absolute or % of assets, per bucket                                          | ALCO                    | Treasury action; escalation if not cured next cycle                                         |
| LCR, and LCR by material currency | Internal floor above 100% (e.g. 115% amber, 125% target); per-currency floor | Board / ALCO            | Amber triggers CFP monitoring; a regulatory breach is a notification event                  |
| NSFR                              | Internal floor above 100%                                                    | Board                   | Funding plan revision                                                                       |
| Survival horizon                  | Minimum days per scenario                                                    | Board                   | CFP amber                                                                                   |
| Intraday peak usage               | % of available intraday liquidity                                            | ALCO                    | §8                                                                                          |
| Depositor concentration           | Top-10 / top-20 share, single-name cap                                       | ALCO                    | New-business restriction on the segment                                                     |
| Encumbrance ratio                 | % of total assets                                                            | Board                   | Halt to discretionary encumbrance                                                           |

**Limits are dated reference data with a named owner (B2)** — a limit that changed on 1 July must be retrievable as it stood on 30 June, or a past breach cannot be reconstructed. **A breach is an event with a lifecycle**: detected automatically, timestamped, notified within a defined window, assigned an owner and a remediation date, tracked to closure, and reported to the board and where required the supervisor. A breach resolved by a retrospective limit increase is a finding, and examiners look for exactly that pattern.

|                | **ICAAP**                                                                        | **ILAAP**                                                                                   |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Question       | Do we hold enough capital for the risks we run, under stress?                    | Do we hold enough liquidity and stable funding, and can we survive our own stress?          |
| Core outputs   | Risk identification, capital planning, capital stress testing, risk appetite     | Liquidity risk identification, buffer adequacy, funding plan, liquidity stress testing, CFP |
| Owns from here | IRRBB in the capital assessment (§3), classification and capital volatility (§5) | Everything in §7–§10                                                                        |
| Feeds          | SREP → Pillar 2 capital requirement and guidance                                 | SREP → Pillar 2 liquidity measures, possibly a quantitative requirement                     |

They are not independent. The same stress scenarios must run through both — a scenario generating a €300m credit loss in the ICAAP and no funding consequence in the ILAAP has not been run through both. Consistency is a standard supervisory test, easy to spot and hard to explain. `references/capital-and-regulation.md` owns the capital side.

**Cadence.** Intraday position and peak usage: continuous, with alerting. LCR, deposit flows and the EWI dashboard: **daily**. Survival horizon, counterbalancing capacity and currency LCR: daily or weekly. Repricing gap, ΔNII, ΔEVE and limit utilisation: monthly, to ALCO. Behavioural back-tests: monthly for beta, quarterly for core and decay. Regulatory submissions: per the reporting calendar. Stress test suite and CFP review: quarterly. CFP rehearsal and central bank test draw: at least annually. ILAAP and ICAAP: annual. Full model re-estimation and independent validation: annual or on trigger.

## 12. Building and testing an ALM stack

**Reproducibility of a past position (B18)** is the acceptance test for the whole stack: pick a past reporting date, re-run, and reproduce the submitted number exactly. That requires four things versioned and stored together. (1) **The position as it was** — an immutable snapshot per `as_of`, not a query against current data with a date filter; late-arriving corrections create a new snapshot version and the original is retained. (2) **The parameters** — shock sets, LCR factors, haircuts, caps, limits, the transfer curve — selected by `as_of`, never by "current" (B2). (3) **The model versions**, stamped on the position rows that used them, with the model itself retained at that version. (4) **The code**, by commit, with the run recording which commit produced it. A re-run that differs is either a bug or a **restatement**, and a restatement is an explicit act with an approver, a cause, a quantified difference and — where a submitted figure moves — a supervisor notification.

**Scenario determinism.** Same inputs, same scenario, same code → bit-identical output. **No wall-clock and no `today()`** anywhere in the calculation path; the position date is an input. **Deterministic ordering** in every aggregation, because floating-point summation over a `GROUP BY` whose row order varies gives different last digits and destroys the diff. **Seeded RNG** where any simulation is used, with the seed in the run record. **A run manifest** persisted with every result: code commit, parameter set ids and their effective dates, model versions, position snapshot id, scenario id, host, start and end time. **Golden-file tests** over a small fixed portfolio with hand-computed expected values per scenario, failing CI on any change — when the expected value legitimately changes, the diff in the golden file is the evidence of what changed and why.

| Reconciliation control                                                    | Catches                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| GL-to-ALM three-way, both directions, values **and** counts (§2.2)        | Missing entity, missing currency, broken join, silent filter |
| Contract count and notional vs prior day, tolerance per portfolio         | Truncated file, duplicated file, partial load                |
| Sum of bucketed cash flows = contractual notional + accrued, per contract | Bucketing errors, dropped final instalment                   |
| Every contract has a bucket in every view                                 | Silent nulls falling out of the aggregation                  |
| Behavioural notional = contractual notional, per portfolio                | A decay profile that does not conserve balance               |
| Currency and entity totals vs FINREP/COREP source                         | The difference the supervisor will find first (B3)           |
| Parameter-set effective dates cover the position date, no gap, no overlap | The 1 January step nobody loaded                             |
| Model version present on every row where `view != 'contractual'`          | An assumption applied by an unversioned spreadsheet          |
| Prior-day position reproducible from the prior snapshot                   | A snapshot being mutated in place                            |

The last is the control most often missing and the one that makes B18 true rather than aspirational.

```
python3 scripts/ratio_check.py positions.json --json --as-of 2026-01-01   # that date's parameters, machine-readable
```

`ratio_check.py` recomputes LCR and NSFR alongside the capital ratios from a declared position file, resolving every rate and threshold from a **date-indexed parameter table** rather than from constants (B2). The full description of what it does and what it cannot be represented as doing is in `SKILL.md` §8; two points are specific to this file. **The reproduction test is a diff, not an assertion.** The tool has no expected-value or assert mode: run it in CI against the current position date, then again with `--as-of` set to a past reference date, and **diff the `--json` output against the stored submission for that date**. R10 emits the input file hash, the parameter-set identifier, the tool version and the as-of alongside the result, so a difference is attributable to a changed input, a changed parameter set or a changed tool rather than left as an unexplained move (B18). **It measures against regulatory minima only.** Its severities are `breach / encroachment / warn / info`; there is no input for your internal limit framework and no concept of an institutional threshold, so the early-warning limits in §10.3 and the alert table below are your monitor's job, not the tool's. What it cannot tell you: whether the position file is honest, whether the behavioural model is defensible, whether the operational-deposit classification would survive challenge, or whether the buffer can be monetised. A clean run means nothing is obviously wrong.

| Metric                                                        | Alert                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| GL-to-ALM unexplained difference                              | Any non-zero value without an owned bridging item — **fail the batch**   |
| ALM feed completeness (entities × currencies × portfolios)    | Any missing — fail the batch                                             |
| Position snapshot immutability check                          | Any prior snapshot whose hash changed — **page**                         |
| Parameter coverage for the position date                      | Any gap or overlap in effective dates — fail the batch                   |
| Reproduction of the prior submitted LCR / NSFR / EVE          | Any difference not recorded as a restatement — page                      |
| Behavioural model back-test error                             | Outside the model's stated tolerance — model owner within 1 business day |
| Deposit beta realised vs modelled, rolling 3 months           | > 5pp divergence — recalibration review                                  |
| Time-specific obligation cover at any point in the day        | < 1.2× — **page**                                                        |
| Central bank test draw recency                                | > 12 months since a measured draw — board risk committee                 |
| Limit breach open beyond its remediation date                 | Any — board risk committee                                               |
| IRRBB engine runtime and completion vs the reporting calendar | Missed internal cut-off — reporting owner (B4)                           |

## Where to check the current text

| Topic                                                | Source                                                                                                                                                                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IRRBB standard and standardised framework            | Basel Framework SRP31 / SRP98 — https://www.bis.org/basel_framework/chapter/SRP/31.htm                                                                                                                      |
| Recalibrated shocks, effective 1 Jan 2026            | BCBS d578, 16 July 2024 — https://www.bis.org/bcbs/publ/d578.htm                                                                                                                                            |
| EU supervisory outlier tests, shocks, floor          | Delegated Regulation (EU) 2024/856 — https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32024R0856                                                                                                 |
| EU IRRBB RTS, guidelines and SOT status              | EBA SREP / IRRBB regulatory activities — https://www.eba.europa.eu/activities/single-rulebook/regulatory-activities/supervisory-review-and-evaluation-process-srep-and                                      |
| LCR — Basel                                          | Basel Framework LCR30 and LCR40 — https://www.bis.org/basel_framework/chapter/LCR/40.htm                                                                                                                    |
| LCR — EU                                             | Delegated Regulation (EU) 2015/61, consolidated — https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A02015R0061-20220708                                                                           |
| NSFR — EU                                            | Regulation (EU) 575/2013 Part Six Title IV, consolidated on EUR-Lex                                                                                                                                         |
| Intraday liquidity monitoring tools                  | BCBS 248, 11 April 2013 — https://www.bis.org/publ/bcbs248.htm                                                                                                                                              |
| 2023 turmoil: outflows vs LCR assumptions            | BCBS _Report on the 2023 banking turmoil_, Oct 2023 — https://www.bis.org/publications/report-2023-banking-turmoil.pdf                                                                                      |
| SVB outflow figures and chronology                   | Federal Reserve SVB review, 28 April 2023 — https://www.federalreserve.gov/publications/files/svb-review-20230428.pdf                                                                                       |
| US discount-window readiness expectation             | Interagency Addendum, 28 July 2023 — https://www.federalreserve.gov/newsevents/pressreleases/bcreg20230728a.htm                                                                                             |
| US AOCI opt-out removal (proposal)                   | FR doc 2026-05960, published 27 March 2026 — https://www.federalregister.gov/documents/2026/03/27/2026-05960/regulatory-capital-rules-regulatory-capital-and-standardized-approach-for-risk-weighted-assets |
| ECB operational framework and refinancing operations | ECB statement, 13 March 2024 — https://www.ecb.europa.eu/press/pr/date/2024/html/ecb.pr240313~807e240020.en.html                                                                                            |
| EU reporting taxonomy versions and IRRBB templates   | EBA reporting frameworks — https://www.eba.europa.eu/risk-and-data-analysis/reporting-frameworks                                                                                                            |

## Review questions

1. Pick a reporting date from twelve months ago. Can you re-run the LCR, the NSFR and the EVE outlier test and reproduce the submitted figure exactly — with the parameter set, model versions, position snapshot and code commit that produced it — or is every difference a recorded restatement with an approver and a cause (B18)?
2. Show the reconciliation of the ALM position to the general ledger for that date: both directions, values and row counts, every difference an owned, named bridging item. Who owns the largest one and when was it last reviewed (B3)?
3. Where do the interest-rate shock sizes live? Show them as currency-keyed, date-versioned reference data with a named owner, and show that a run as of 31 December 2025 selects the 2016 sizes while a run under the BCBS recalibration selects the 1 January 2026 sizes (B2).
4. What is your ΔEVE under the worst of the six scenarios, as a percentage of Tier 1, under both the shock set your supervisory return uses and the recalibrated Basel set? If those two answers straddle 15%, who knows, and when were they told?
5. For the non-maturity deposit model: name the owner, the independent challenger, the exact data window and the rate regimes it spans, the date of the last back-test, and the realised versus modelled beta in that back-test. Is the up-beta modelled separately from the down-beta (B5)?
6. Re-run your one-year NII sensitivity with the NMD core share at the plausible lower bound of the model's own confidence interval. How many percentage points of Tier 1 does the assumption move, and is that number in the ALCO pack?
7. Produce the per-basis-point CET1 sensitivity by classification bucket — amortised cost, FVOCI, FVTPL — for the latest position date, under both the AOCI-included and AOCI-excluded conventions, with the amortised-cost economic loss alongside. How long did it take to produce (B6)?
8. Show the audit trail for every sale, transfer or reclassification out of amortised cost / HTM in the last two years: reason code, permitted circumstance relied on, approver, date.
9. For a mortgage originated three years ago, show the FTP rate stamped at origination, the curve version it came from, and the liquidity premium applied. Can you reproduce that product's profitability as it was reported in the month of origination?
10. When did you last draw on the central bank facility as a test, for how much, and how long did it take from request to funds? Show the intraday position for that day, per entity, per currency, per settlement system, including the peak, its timestamp and the throughput curve (B7).
