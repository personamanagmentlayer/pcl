# Capital and the prudential framework

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

## 1. What capital is for, and the only framing that survives contact with a codebase

Capital is not money set aside. It is a statement about the _ordering of claims_: which liabilities absorb loss first, and how much loss can be absorbed before depositors and senior creditors are touched. A bank does not "spend" its capital in a crisis; it discovers that its assets are worth less, and the question is who bears that discovery. Everything in the framework — instrument eligibility, deductions, buffers, resolution liabilities — is an answer to that question.

The framework does three things at once, and confusing them is the most common analytical error in a bank's own documentation.

| Pillar       | What it is                                                                                                 | What it produces                                                                                        | Who owns it                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **Pillar 1** | Prescribed minimum own funds requirements against credit, market, operational and CVA risk                 | A number computed by rule from position data                                                            | Finance and risk, jointly; the calculation is mechanical |
| **Pillar 2** | Supervisory review of risks not, or not fully, captured in Pillar 1, plus the institution's own assessment | A firm-specific add-on (P2R) and a guidance level (P2G), set by the supervisor after reading your ICAAP | The supervisor decides; you supply the evidence          |
| **Pillar 3** | Public disclosure on a prescribed template set                                                             | A structured submission the supervisor can diff mechanically against your regulatory returns            | Reporting; see `regulatory-reporting.md`                 |

### Minimum, buffer, guidance — three different things with three different failure modes

The stack looks like one column of percentages. It is not. Each layer has a different legal character and a different consequence on breach, and a system that treats them as one number will report a breach that is not one, or miss one that is.

| Layer                                                                                             | Legal character                                              | Consequence of breach                                                                                                                        | Met with                                                              | Counts in the MDA test                                               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Pillar 1 minimum** (EU: CET1 4.5%, T1 6%, Total 8% of TREA)                                     | Own funds requirement; a condition of authorisation          | Breach of a requirement. Escalates to authorisation withdrawal and, with the failing-or-likely-to-fail determination, to resolution          | CET1/AT1/T2 per tier                                                  | Yes — CET1 used here is not available for the buffer                 |
| **Pillar 2 requirement (P2R)**                                                                    | Binding own funds requirement, firm-specific (CRD Art. 104a) | Same character as Pillar 1: a breach of a requirement                                                                                        | At least 75% Tier 1, of which at least 75% CET1 → 56.25% CET1 minimum | Yes                                                                  |
| **Combined buffer requirement (CBR)** — conservation, countercyclical, G-SII/O-SII, systemic risk | Buffer, not a requirement                                    | _Automatic_ restriction on distributions (MDA) and a capital conservation plan within five working days (CRD Art. 142). Not a licence breach | CET1 only, and only CET1 not used to meet anything below it           | Yes — this is the test                                               |
| **Pillar 2 guidance (P2G)**                                                                       | Non-binding supervisory expectation                          | No automatic consequence; supervisory dialogue, and an input to the next SREP score                                                          | CET1                                                                  | **No** — sits above the CBR and is excluded from the MDA calculation |
| **Leverage ratio requirement and its buffer**                                                     | Parallel, non-risk-based constraint                          | Separate leverage-based distribution restriction (L-MDA, CRD Art. 141b–141c)                                                                 | T1; the buffer with CET1                                              | Separate test, separate answer                                       |

Three practical consequences follow. First, the ratio your treasury manages to is almost never the Pillar 1 minimum — it is the distance to the MDA trigger, which is a different arithmetic (§2). Second, P2G is the layer most often hard-coded into a limit framework as if it were binding; it is not, and a system that halts a dividend on a P2G shortfall is wrong. Third, the buffer stack is met with CET1 _left over_ after everything below it is satisfied, which means a shortfall in a completely different instrument class — AT1 — silently eats buffer headroom.

### The framing for an engineer

Capital is a **computed, reported, constrained** number.

- **Computed** from every system in the bank. The loan book supplies exposures, collateral and ratings; the trading system supplies positions and sensitivities; the general ledger supplies the P&L lines that drive the operational risk Business Indicator; HR supplies headcount for the fixed-cost base in some Pillar 2 models; the payments estate supplies intraday exposures; the deposit book supplies the funding profile that drives Pillar 2 interest-rate add-ons. There is no "capital system" that owns its own data. Every input has an owner elsewhere and a lineage obligation (B3).
- **Reported** on a fixed calendar, in a prescribed taxonomy, signed by a named person, and — since the EBA's Pillar 3 Data Hub went live in January 2026 — machine-comparable against the same institution's supervisory returns. A prudential number, a statistical number and an accounting number describing the same thing must agree, or the difference must be an explained bridge (B3).
- **Constrained** in the specific sense that the value of the number changes what the institution is legally permitted to do: pay a dividend, pay variable remuneration, pay an AT1 coupon, take a new large exposure, distribute from a subsidiary. This is why "we'll fix the number next quarter" is not available: a number that was wrong on a reference date was a permission that was wrongly granted or wrongly withheld.

Money arithmetic underneath all of this — minor units, no floats, declared rounding, no implicit cross-currency arithmetic — belongs to `finance-expert` (M4–M6) and is assumed here, not restated. So is the rule that reports come from the ledger rather than from a parallel spreadsheet (M19) and that periods close (M10).

## 2. The capital stack, the buffer stack, and the MDA

### 2.1 The tiers

| Tier              | Instruments                                                                                                                              | Key eligibility features                                                                                                       | Loss absorption           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| **CET1**          | Ordinary shares, share premium, retained earnings, accumulated other comprehensive income, other reserves, qualifying minority interests | Perpetual, most subordinated, fully discretionary and non-cumulative distributions, no redemption incentive                    | Going concern, first loss |
| **AT1**           | Perpetual instruments with a write-down or conversion trigger at a CET1 ratio no higher than 5.125%                                      | Fully discretionary, non-cumulative coupons; no maturity; call only with supervisory permission and no earlier than five years | Going concern, on trigger |
| **Tier 2**        | Subordinated debt, original maturity ≥ 5 years                                                                                           | Amortised straight-line in the final five years for regulatory purposes; call only with permission                             | Gone concern              |
| **Tier 1**        | CET1 + AT1                                                                                                                               | —                                                                                                                              | —                         |
| **Total capital** | Tier 1 + Tier 2                                                                                                                          | —                                                                                                                              | —                         |

### 2.2 Deductions and prudential filters — where accounting and prudential capital diverge

This is the layer engineers underestimate. Each item below is a _different query against a different system_, computed at a different frequency, and several are non-linear (threshold-based), which means they cannot be allocated proportionally across a group.

| Item                                                                        | Nature                                                                              | Engineering note                                                                                                                                      |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goodwill and other intangibles                                              | Full CET1 deduction (net of associated deferred tax liabilities)                    | Needs the intangibles sub-ledger split by acquisition, and the DTL offset rule                                                                        |
| Deferred tax assets relying on future profitability                         | Deduction, partly via the 10%/15% threshold buckets                                 | Requires the tax pack, not the GL balance; the split between temporary-difference and carry-forward DTAs is a tax judgement                           |
| IRB expected-loss shortfall vs accounting provisions                        | CET1 deduction where regulatory EL exceeds provisions                               | A join between the IRB engine and the impairment engine at the same reference date and the same exposure perimeter — the classic reconciliation break |
| Defined-benefit pension fund assets                                         | Deduction net of DTLs                                                               | Actuarial input, annual, with a stale-data risk                                                                                                       |
| Holdings in own instruments, and reciprocal cross-holdings                  | Deduction                                                                           | Needs the treasury book _and_ the trading book, including indirect and synthetic holdings                                                             |
| Significant and non-significant investments in financial sector entities    | Threshold deductions (10%/15% buckets); above the threshold, risk weighting applies | Non-linear: a small move in CET1 moves the threshold and therefore the deduction, which moves CET1                                                    |
| Prudent valuation additional valuation adjustments (AVA)                    | CET1 deduction (CRR Art. 105)                                                       | Independent of accounting fair value; a separate calculation over the same positions                                                                  |
| Securitisation positions elected for deduction instead of 1250% risk weight | Deduction                                                                           | An election, therefore a governed choice with an owner                                                                                                |
| NPE insufficient-coverage backstop (CRR Art. 47c)                           | CET1 deduction                                                                      | Driven by vintage and secured/unsecured status; needs the _date of non-performing classification_ per exposure, held forever                          |
| Cash-flow hedge reserve filter; own-credit-risk (DVA) filter                | Prudential filters, added back or removed                                           | Depends on hedge designation — an engineering-visible classification decision (B6); see `balance-sheet-alm.md`                                        |

The threshold deductions deserve a specific warning: they are **circular**. The 10% and 15% thresholds are calculated on CET1 _after_ certain other deductions, which are themselves affected. Implement the sequence as specified, in order, with intermediate values retained and reportable — not as a single expression. A capital engine that cannot show the intermediate CET1 at each deduction step cannot answer a supervisory question about it.

### 2.3 The buffer stack and how the buffers combine

| Buffer                             | Basis                                                                                                                                              | Combination rule                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Capital conservation buffer (CCoB) | Fixed 2.5% of TREA                                                                                                                                 | Always additive                                                                                                       |
| Countercyclical buffer (CCyB)      | Institution-specific: weighted average of the rates set in each jurisdiction, weighted by the geographic distribution of relevant credit exposures | Additive. Requires exposure data tagged by _obligor location_, not booking entity — a distinct data problem           |
| G-SII buffer                       | Bucket-based, from the annual systemic score                                                                                                       | At consolidated level, the **higher** of the G-SII and O-SII buffer applies                                           |
| O-SII buffer                       | Set by the designating authority                                                                                                                   | As above                                                                                                              |
| Systemic risk buffer (SyRB)        | Set by the Member State, possibly on a subset of exposures                                                                                         | **Additive** to the G-SII/O-SII buffer since CRD V — a change that still catches implementations built against CRD IV |

The CBR is the sum after those rules are applied. It is met with CET1 only.

### 2.4 The MDA trigger, and what an automatic distribution restriction actually means

If CET1 available to meet the CBR falls short, then, without any supervisory decision and without any discretion:

1. The institution must not make any distribution that would further reduce CET1 (CRD Art. 141(1)).
2. It must calculate the Maximum Distributable Amount and notify the competent authority _before_ distributing anything.
3. It must submit a capital conservation plan within five working days of identifying the shortfall (CRD Art. 142); the authority may extend this to ten.
4. "Distributions" for this purpose include dividends and other CET1 distributions, **variable remuneration and discretionary pension benefits**, and **payments on AT1 instruments**. The AT1 coupon is the reason this is a market-moving event rather than an internal one.

The MDA itself is a fraction of distributable profits, scaled by which quartile of the CBR is met:

| Quartile of the CBR met by available CET1 | MDA factor |
| ----------------------------------------- | ---------- |
| First (lowest)                            | 0          |
| Second                                    | 0.2        |
| Third                                     | 0.4        |
| Fourth (highest)                          | 0.6        |

### 2.5 A worked stack, with the distance to MDA

An EU institution, consolidated, at the 2026 reference date. All figures € million. The arithmetic below was computed with `Decimal` and is reproduced exactly. That last clause is not a formality: a stated total capital figure that is not the sum of its tiers is exactly the inconsistency `scripts/ratio_check.py` R08 refuses to compute on — it exits 2 rather than returning a plausible wrong ratio — so a worked example that fails its own harness is worse than no example at all.

```python
from dataclasses import dataclass
from decimal import Decimal as D

@dataclass(frozen=True)
class Stack:
    cet1: D; at1: D; t2: D; trea: D
    p1_cet1: D; p1_t1: D; p1_total: D
    p2r_total: D          # as a ratio of TREA
    cbr: D                # combined buffer requirement, CET1 only

    @property
    def p2r_cet1(self) -> D: return self.p2r_total * D("0.5625")   # 75% of 75%
    @property
    def p2r_t1(self)   -> D: return self.p2r_total * D("0.75")

    def distance_to_mda(self) -> tuple[D, D]:
        req_cet1 = (self.p1_cet1 + self.p2r_cet1) * self.trea
        req_t1   = (self.p1_t1   + self.p2r_t1)   * self.trea
        req_tot  = (self.p1_total + self.p2r_total) * self.trea
        at1_shortfall = max(D(0), (req_t1 - req_cet1) - self.at1)
        t2_shortfall  = max(D(0), (req_tot - req_t1)  - self.t2)
        # CET1 available for the buffer is what is left after every lower layer,
        # INCLUDING plugging shortfalls in AT1 and T2.
        available = self.cet1 - req_cet1 - at1_shortfall - t2_shortfall
        surplus   = available - self.cbr * self.trea
        return surplus, surplus / self.trea
```

Inputs: CET1 11,900; AT1 900; T2 2,600; TREA 95,500. Pillar 1 4.5/6.0/8.0%. P2R 2.00% total. CBR = 2.50 (CCoB) + 0.83 (CCyB) + 1.00 (O-SII) + 0.50 (SyRB) = **4.83%**. P2G 1.25%.

| Line                                      | Ratio      | Amount                                       |
| ----------------------------------------- | ---------- | -------------------------------------------- |
| CET1 ratio                                | 12.461%    | 11,900                                       |
| Tier 1 ratio                              | 13.403%    | 12,800                                       |
| Total capital ratio                       | 16.126%    | 15,400                                       |
| CET1 requirement (P1 4.500 + P2R 1.125)   | 5.625%     | 5,371.875                                    |
| Tier 1 requirement (P1 6.000 + P2R 1.500) | 7.500%     | 7,162.500                                    |
| Total requirement (P1 8.000 + P2R 2.000)  | 10.000%    | 9,550.000                                    |
| AT1 needed to fill the Tier 1 layer       | 1.875%     | 1,790.625                                    |
| AT1 held                                  | —          | 900 → **shortfall 890.625**                  |
| T2 needed to fill the Total layer         | 2.500%     | 2,387.500 (held 2,600 → no shortfall)        |
| CET1 available for the CBR                | —          | 11,900 − 5,371.875 − 890.625 = **5,637.500** |
| CBR requirement                           | 4.830%     | 4,612.650                                    |
| **Surplus, i.e. distance to MDA**         | **1.073%** | **1,024.850**                                |
| Overall CET1 expectation including P2G    | 11.705%    | 11,178.275                                   |

Now the point. Fill the AT1 layer — issue 890.6 of AT1, changing nothing else — and the distance to MDA goes from 1.073% to **2.006%**. The AT1 shortfall was costing **93 basis points of CET1 headroom**. A capital engine that reports "CET1 ratio 12.46% against a 5.625% requirement" and stops there has hidden the constraint that actually binds.

Roll the same balance sheet to the 2029 reference date, where the output floor bites (§3): TREA rises to 97,790, the CET1 ratio falls to 12.169%, the AT1 shortfall grows to 933.6, and the distance to MDA falls to **0.759%** — a 31 basis point loss of headroom from a calendar step, with no change to a single exposure.

### 2.6 Leverage, TLAC and MREL

The leverage ratio is Tier 1 over a total exposure measure that ignores risk weights: on-balance-sheet assets, derivatives under SA-CCR, securities financing transactions, and off-balance-sheet items at credit conversion factors. In the example: 12,800 / 385,000 = **3.325%** against a 3% minimum, a surplus of 1,250 of Tier 1.

In the EU, G-SIIs carry a leverage ratio buffer equal to **50% of the G-SII buffer rate** (CRR Art. 92(1a)), with its own distribution restriction. In the US, the enhanced supplementary leverage ratio was rebuilt by a final rule of 25 November 2025, effective 1 April 2026 — see §4, because the change turns the leverage buffer into a downstream dependency of the systemic-score pipeline.

**TLAC** (FSB term sheet, for G-SIBs) and **MREL** (BRRD/SRMR, for all EU institutions in scope) are the gone-concern layer: they require a quantity of liabilities that can be written down or converted in resolution, not just capital. Under the FSB standard, external TLAC has been 18% of RWA and 6.75% of the leverage exposure measure since 1 January 2022, and must be met _in addition to_ the buffers, not out of them.

MREL calibration in the Banking Union is built from a loss absorption amount plus a recapitalisation amount, with a market confidence charge, expressed against **both** the risk-weighted (TREA) and leverage (TEM) denominators — both must be met, and a subordination requirement applies on top for the larger banks. The engineering consequence is in §10: MREL is only as good as your ability to say, on any past date, which liabilities rank where.

## 3. RWA: the two stacks, and the output floor (B8)

### 3.1 The four risk categories, both ways

| Risk            | Standardised path                                                                                                                                                                                                                                                                  | Modelled path                                                                                                                   | Notes                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Credit**      | SA-CR: risk weights by exposure class, external rating (or, in the US re-proposal, non-ratings-based), loan-to-value grids for real estate, transactor/revolver split for cards, credit conversion factors for off-balance-sheet including unconditionally cancellable commitments | F-IRB and A-IRB, with input floors on PD, LGD and CCF; CRR3 removes A-IRB for large corporates, institutions and equities       | The SA path needs data an IRB shop never collected — see below                           |
| **Market**      | FRTB SA: sensitivities-based method + default risk charge + residual risk add-on                                                                                                                                                                                                   | FRTB IMA: expected shortfall + stressed capital add-on for non-modellable risk factors + default risk charge, per approved desk | Desk-level approval; failure of PLAT moves a desk to SA                                  |
| **Operational** | Standardised Measurement Approach: Business Indicator → Business Indicator Component → multiplied by the internal loss multiplier                                                                                                                                                  | None. AMA is gone everywhere                                                                                                    | §5                                                                                       |
| **CVA**         | BA-CVA and SA-CVA                                                                                                                                                                                                                                                                  | None. The internal model method for CVA is gone                                                                                 | SA-CVA needs sensitivities, i.e. a market-risk-grade pipeline over the counterparty book |

### 3.2 The output floor

Total risk exposure amount = **max(U-TREA, f × S-TREA)**, where U-TREA is the amount using whatever approaches the institution is permitted to use, S-TREA is the amount computed as if every category used the standardised approach, and _f_ is the phase-in factor.

EU phase-in, applied since **1 January 2025** under CRR3 (Art. 465):

| From       | Factor | Floor amount on S-TREA 139,700 | TREA if U-TREA = 95,500 | Uplift       |
| ---------- | ------ | ------------------------------ | ----------------------- | ------------ |
| 1 Jan 2025 | 50.0%  | 69,850                         | 95,500                  | —            |
| 1 Jan 2026 | 55.0%  | 76,835                         | 95,500                  | —            |
| 1 Jan 2027 | 60.0%  | 83,820                         | 95,500                  | —            |
| 1 Jan 2028 | 65.0%  | 90,805                         | 95,500                  | —            |
| 1 Jan 2029 | 70.0%  | 97,790                         | **97,790**              | **+2,290**   |
| 1 Jan 2030 | 72.5%  | 101,282.5                      | **101,282.5**           | **+5,782.5** |

(You will see 67.5% quoted for 2029 in secondary commentary. It is wrong; the CRR3 step is 70%.)

This bank's modelled-to-standardised ratio is 68.361%. The floor is _invisible today and inevitable in 2029_. That is the normal shape: the floor does not announce itself, it arrives on a date, and the arrival is a calendar event, not a risk event.

### 3.3 The engineering consequence: two production paths, everywhere

The standardised calculation is no longer a benchmark. It is a **production path**, at every level of consolidation at which the floor applies, on the same cadence, with the same controls, the same lineage and the same sign-off as the modelled path (B8). The PRA states it directly for the UK: all firms, whether or not they hold IMA permissions, must calculate capital using the advanced standardised approach for the purposes of the output floor.

| Dimension       | What "benchmark" meant                           | What "production path" requires                                                                             |
| --------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Cadence         | Annual or ad hoc, for a QIS submission           | Every regulatory reference date, on the reporting critical path                                             |
| Consolidation   | Group only                                       | Every level at which the floor applies — solo, sub-consolidated, consolidated                               |
| Data            | Best-efforts proxies where SA fields are missing | Complete, sourced fields with lineage to the originating system (B3)                                        |
| Controls        | A reviewer                                       | The full control set: completeness, reconciliation to the sub-ledger, movement analysis, four-eyes sign-off |
| Reproducibility | None                                             | Recomputable for a past reference date with the parameters, data and code of that date (B18)                |
| Failure mode    | A late spreadsheet                               | A late or wrong **reported ratio**                                                                          |

**A benchmark calculation you can only run manually is not a control.** If the standardised stack lives in a quant's notebook, then on the day the floor binds, the number that determines your MDA distance is produced by an artefact with no owner, no change control and no lineage.

The data problem is specific and expensive. An IRB mortgage book has PD, LGD and EAD; the standardised grid needs the current loan-to-value, the valuation and its date, whether the exposure is income-producing real estate, whether there is a currency mismatch between the borrower's income and the loan, and whether the exposure is an acquisition, development and construction exposure. A corporate book modelled internally needs, for SA, an ECAI rating mapped to a credit quality step with the mapping version recorded. A card book needs a transactor flag defined consistently with the regulatory definition, not the marketing one. None of these are derivable from the IRB inputs. They must be sourced, and sourcing them is a multi-year origination-system change, not a reporting change.

## 4. Jurisdictional state as of 10 September 2026

### 4.1 The table

| Jurisdiction | Item                               | State on 2026-09-10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Engineering consequence                                                                                                                                                                                                                                 |
| ------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EU**       | CRR3 (Reg. (EU) 2024/1623)         | **Applied since 1 January 2025**, including credit risk, operational risk, CVA and the output floor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Both stacks are live now; the floor factor is a dated parameter, not a constant                                                                                                                                                                         |
| **EU**       | CRD6 (Dir. (EU) 2024/1619)         | Transposition measures to be adopted and published by **10 January 2026**, applying from **11 January 2026**; the third-country branch regime has a later full-compliance date (2029)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Your buffer, governance and P2R plumbing is national law — parameters differ by Member State, so the parameter table is keyed by jurisdiction as well as date                                                                                           |
| **EU**       | FRTB / market risk                 | **Not a third postponement.** The Commission had exhausted its deferral power and instead adopted a **delegated act on 4 June 2026** granting _temporary targeted operational reliefs_ and a **per-bank multiplier**. **FRTB applies from 1 January 2027**; the reliefs run for three years, 2027–2029. The multiplier scales an affected bank's FRTB requirement down toward its pre-FRTB level, and its calibration must account for the negative impact of the output floor and its phase-in. Subject to Parliament/Council scrutiny (three months, extendable by three)                                                                                            | Build FRTB for 1 January 2027. Treat the multiplier as a dated, per-entity parameter with a named owner — it is a _function of your own pre-FRTB numbers_, so you must be able to reproduce those too                                                   |
| **EU**       | Multiplier formula, OJ publication | **Unconfirmed.** The Commission Q&A describes the calibration objective (capital neutrality against pre-FRTB levels net of the output-floor phase-in) but I could not confirm the closed-form formula or the Official Journal citation                                                                                                                                                                                                                                                                                                                                                                                                                                 | Do not hard-code a formula you have not read in the OJ text                                                                                                                                                                                             |
| **UK**       | Basel 3.1                          | **PS9/24 is superseded.** **PS1/26, published 20 January 2026**, is the final rule (it also supersedes PS17/23 and PS7/25). Implementation **1 January 2027**; **FRTB-IMA 1 January 2028**, with legacy IMA permissions expiring 31 December 2027; transitional arrangements run to **1 January 2030**. CIU look-through threshold cut to **50%** (90% retained for trading-book allocation). Accompanied by PS2/26 (retiring the refined Pillar 2A methodology from 1 January 2027) and PS3/26 (CRR restatement into the PRA Rulebook)                                                                                                                                | Two Basel 3.1 go-lives, a year apart, in the same estate. The UK also requires the advanced standardised approach for the output floor for _all_ firms                                                                                                  |
| **UK**       | Market risk IMA                    | **CP9/26, 19 June 2026, consultation closes 18 September 2026** — proposes extending PLAT monitoring from one to three years without automatic de-eligibility, reducing RFET verifiable prices from 24 to 16 for risk factors with liquidity horizons over 20 days, splitting NMRFs into Type 1 (add-on, stays in the model) and Type 2 (removed), and recognising ASA–IMA diversification. **Not final.** Implementation date unchanged at 1 January 2028                                                                                                                                                                                                             | Design the NMRF pipeline to carry a type flag and a per-risk-factor observation ledger; the parameters here are in flight                                                                                                                               |
| **UK**       | Small firms                        | The **Interim Capital Regime was never implemented and was revoked on 20 January 2026**. The regime is **SDDT** (PS4/26, 20 January 2026, effective **1 January 2027**): three-year average total assets ≤ **£20bn**, trading book ≤ **£44m and ≤5% of total assets**, net FX position ≤2% of own funds, no commodities, **no IRB**, ≥75% of credit exposures in the UK at all times (85% three-year average), no non-UK parent, no clearing/settlement/custody/correspondent services outside the group, no payment system operation. Buffers collapse into a **Single Capital Buffer**, floored at 3.5% of RWAs. Consent to enter was due 31 March 2026              | If you built to the ICR, you built to a regime that never existed. SDDT is a different rule set with a different buffer object — one buffer, not a stack                                                                                                |
| **US**       | Basel III endgame                  | **Nothing final.** Three proposals were **re-proposed on 19 March 2026** (published in the Federal Register 27 March 2026); **comments closed 18 June 2026**; **no effective date is proposed** — the agencies ask the public how long they should allow between a final rule and its effective date                                                                                                                                                                                                                                                                                                                                                                   | You cannot plan a US go-live date. You can plan the data                                                                                                                                                                                                |
| **US**       | Scope and content                  | Mandatory scope narrowed to **Category I and II only**, with optional adoption by others. The **advanced approaches are removed**; a single expanded risk-based approach replaces the dual stack. **MSAs risk-weighted at 250%** instead of deducted. **AOCI** inclusion for Category III and IV is a _proposal_ with a **five-year** transition (up from three in 2023) and no effective date. Dollar thresholds indexed to CPI-W **every two years** (nine thresholds in the endgame proposal, three in the standardised proposal)                                                                                                                                   | CPI indexation makes thresholds _moving reference data on a two-year cycle_ — the clearest possible case for B2                                                                                                                                         |
| **US**       | GSIB surcharge                     | Method 2 coefficients **divided by 1.2**, reflecting the observed ~20% divergence between aggregate method 2 and method 1 score growth since Q4 2019; the **RWA denominator is removed from the short-term wholesale funding component**, which is recalibrated to ~20% of aggregate method 2 scores. **Proposal, not final**                                                                                                                                                                                                                                                                                                                                          | The systemic-score pipeline needs to run both the current and proposed calibrations — and see the next row for why it now feeds the leverage stack                                                                                                      |
| **US**       | **eSLR — FINAL**                   | Final rule **25 November 2025**, **effective 1 April 2026** (early adoption permitted from 1 January 2026). GSIB holding company: the flat 2% buffer is replaced by **50% of the method 1 GSIB surcharge**, uncapped. Covered IDI: the flat 6% standard becomes **3% plus the lesser of 1% or 50% of the parent GSIB's method 1 surcharge**. The eSLR is **removed from the definition of "well capitalized"** under prompt corrective action and operates as a buffer; 3% remains for "adequately capitalized". TLAC and long-term debt leverage components were conformed. Applicability thresholds unchanged (≥$700bn total assets or ≥$10trn assets under custody) | **The leverage buffer is now a downstream dependency of the GSIB scoring pipeline.** A systemic-indicator restatement now moves a leverage requirement, and PCA status no longer moves with the eSLR — two separate code paths that were previously one |

Illustrative eSLR outcomes under the final rule:

| Method 1 surcharge | GSIB holdco eSLR standard | Covered IDI standard |
| ------------------ | ------------------------- | -------------------- |
| 1.0%               | 3.500%                    | 3.500%               |
| 1.5%               | 3.750%                    | 3.750%               |
| 2.5%               | 4.250%                    | 4.000% (cap binds)   |
| 3.5%               | 4.750%                    | 4.000% (cap binds)   |

### 4.2 Commonly-repeated statements that are now wrong

| Still widely repeated                                        | Actually true on 2026-09-10                                                                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "EU FRTB has been postponed again, to 2028"                  | No. The Commission's deferral power was exhausted. FRTB applies **1 January 2027**; a delegated act of **4 June 2026** grants temporary reliefs and a multiplier for 2027–2029 |
| "PS9/24 is the UK final rule"                                | Superseded by **PS1/26 (20 January 2026)**                                                                                                                                     |
| "UK Basel 3.1 starts 1 January 2026"                         | **1 January 2027**, with FRTB-IMA at **1 January 2028**                                                                                                                        |
| "Small UK firms move into the Interim Capital Regime"        | The ICR was **never implemented and was revoked on 20 January 2026**. The regime is **SDDT**                                                                                   |
| "US Basel III endgame applies to banks above $100bn"         | The 2026 re-proposal narrows mandatory scope to **Category I and II**                                                                                                          |
| "The US endgame effective date is 1 July 2025 / 2026 / 2027" | **No effective date has been proposed.** The agencies are asking for comment on what it should be                                                                              |
| "The eSLR proposal is still pending"                         | **Final since 25 November 2025, effective 1 April 2026**                                                                                                                       |
| "The IDI eSLR is 6%"                                         | **3% plus the lesser of 1% or 50% of the parent's method 1 surcharge** — and it is no longer part of "well capitalized"                                                        |
| "The output floor is 72.5%"                                  | **55% in 2026** in the EU; 72.5% from 2030                                                                                                                                     |
| "The ILM matters"                                            | Set to 1 in the EU; removed entirely in the US re-proposal (§5)                                                                                                                |
| "No ILM means no loss data"                                  | Wrong in the EU. The 10-year loss data set is still mandatory (§5)                                                                                                             |
| "The 2026 US stress test reset the stress capital buffer"    | It did not. The Federal Reserve stated the 2026 results **do not affect capital requirements**, which stay in place until 2027 (§8)                                            |

## 5. Operational risk: the Business Indicator, the SMA, and the dead ILM

### 5.1 The calculation

The Business Indicator is a proxy for size, built from three components, each a three-year average:

- **ILDC** — interest, leases and dividend component (a capped net interest margin measure plus dividend income);
- **SC** — services component (fee and commission income and expense, other operating income and expense);
- **FC** — financial component (net P&L on the trading book and the banking book).

The Business Indicator Component applies marginal coefficients across buckets:

| Bucket | BI range     | Marginal coefficient |
| ------ | ------------ | -------------------- |
| 1      | ≤ €1bn       | 12%                  |
| 2      | €1bn – €30bn | 15%                  |
| 3      | > €30bn      | 18%                  |

For BI = €4,200m: BIC = 0.12 × 1,000 + 0.15 × 3,200 = **600**. With ILM = 1, the operational risk own funds requirement is **600**, and the RWA equivalent is 600 × 12.5 = **7,500**.

### 5.2 The ILM is dead — and the loss data set is not

The Basel internal loss multiplier scales the BIC by the ratio of the bank's own loss experience to its size. It has been abandoned in both major jurisdictions this cycle: **the EU sets the loss component so that the ILM equals 1 for all institutions**, and the **US 2026 re-proposal removes the ILM entirely**, using a non-modelled operational risk method.

It does not follow that loss data has stopped mattering. In the EU:

| Obligation       | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loss data set    | **Ten years** of internal operational risk loss data                                                                                                                                                                                                                                                                                                                                                                                                     |
| Thresholds       | **€20,000** minimum; **€100,000** for larger institutions (confirm which threshold applies at your BI against the CRR text)                                                                                                                                                                                                                                                                                                                              |
| Who must collect | Mandatory at **BI ≥ €750m**. The EBA's proportionality line in its August 2026 consultation sits at the same €750m                                                                                                                                                                                                                                                                                                                                       |
| Reporting        | COREP operational risk templates **C 16.02, C 16.03 and C 16.04**, first reference date **30 June 2026** (the EBA reporting framework 4.2 page shows the COREP OF module's expected first reference date as 06/2026, postponed from 03/2026), introduced by **Commission Implementing Regulation (EU) 2025/2475 of 8 December 2025**, amending the ITS in IR (EU) 2024/3117 as regards operational risk supervisory reporting; in force 29 December 2025 |
| Framework RTS    | **EBA consultation opened 26 August 2026, closes 31 December 2026**, under CRR Art. 323(2): governance, the operational risk management process, the assessment system, operational risk data and taxonomy, BI components, reporting, validation and audit. **Draft — do not build to it as final**                                                                                                                                                      |

### 5.3 The engineering consequence: a warehouse whose only consumer is a regulator

This is the least loved system in a bank, and the one most likely to be discovered to be undeliverable eighteen months late. Its properties:

- **No internal demand pull.** The ILM is 1, so nothing in the capital number changes with the data. The only consumers are a COREP template and a supervisor's question. Systems without an internal consumer decay silently.
- **Ten years of history, backfilled.** For most institutions the first submission requires reconstructing losses recorded in a previous incident tool, a previous taxonomy, and possibly a previous legal entity structure.
- **Three dates per event, not one.** Date of occurrence, date of discovery, and date of accounting recognition. They determine which reference period an event falls into and are routinely conflated.
- **Gross and recovery are separate facts.** The gross loss, direct recoveries, and insurance recoveries are distinct amounts with distinct dates. A system that stores only the net figure has destroyed the required data.
- **Grouped losses.** Multiple losses arising from a common root cause or a common event must be aggregated into a single operational risk event over time — which means the event identity is mutable and the aggregation is a governed judgement with an audit trail.
- **Rapidly recovered losses** and timing/near-miss events have their own treatment; storing them undifferentiated makes the required exclusions impossible to compute later.

The broken design and the fix:

```sql
-- BROKEN: one row per loss, one date, one net amount, taxonomy as free text.
CREATE TABLE op_loss (
  id BIGSERIAL PRIMARY KEY,
  loss_date DATE,
  net_amount NUMERIC(18,2),
  category   TEXT,
  narrative  TEXT
);
```

Three defects. The single `loss_date` cannot answer "which reference period", because the answer depends on which of the three dates the rule names. `net_amount` has already destroyed the gross/recovery split the rule requires. `category` as free text cannot be mapped to the regulatory taxonomy without a manual exercise repeated at every submission.

```sql
-- FIXED: event as an aggregate, amounts as dated postings, taxonomy as a versioned mapping.
CREATE TABLE op_risk_event (
  event_id            TEXT PRIMARY KEY,
  legal_entity_id     TEXT        NOT NULL,
  date_of_occurrence  DATE        NOT NULL,
  date_of_discovery   DATE        NOT NULL,
  date_of_accounting  DATE        NOT NULL,       -- first GL recognition
  event_type_l1       TEXT        NOT NULL,       -- regulatory taxonomy, level 1
  event_type_l2       TEXT        NOT NULL,
  taxonomy_version    TEXT        NOT NULL,
  business_line       TEXT        NOT NULL,
  grouping_parent_id  TEXT REFERENCES op_risk_event(event_id),  -- grouped-loss logic
  grouping_rationale  TEXT,
  grouping_approved_by TEXT,
  excluded_flag       BOOLEAN     NOT NULL DEFAULT FALSE,
  exclusion_basis     TEXT,
  recorded_from       TIMESTAMPTZ NOT NULL,       -- system time; rows are never updated
  recorded_to         TIMESTAMPTZ
);

CREATE TABLE op_risk_amount (
  event_id       TEXT        NOT NULL REFERENCES op_risk_event(event_id),
  posting_seq    INT         NOT NULL,
  amount_type    TEXT        NOT NULL,            -- GROSS_LOSS | DIRECT_RECOVERY | INSURANCE_RECOVERY | PROVISION | REVERSAL
  amount_minor   BIGINT      NOT NULL,            -- minor units; finance-expert M4
  currency       CHAR(3)     NOT NULL,
  effective_date DATE        NOT NULL,
  gl_journal_id  TEXT,                            -- lineage to the ledger (B3, finance-expert M1)
  PRIMARY KEY (event_id, posting_seq)
);
```

The `gl_journal_id` column is the whole point. Every material loss amount must be traceable to a ledger posting, and the aggregate loss data set must reconcile to the general ledger for the period. Otherwise you have two versions of the bank's losses and no bridge between them (B3).

The same rule binds the Business Indicator itself, harder. The BI is built from P&L lines — interest income and expense, dividend income, fee and commission income and expense, other operating income and expense, net trading and banking book results. **These must come from the same source as the financial statements and FINREP**, with the regulatory adjustments applied as an explicit, itemised bridge rather than a separate extraction. If the BI is computed from a different pull of the ledger than the published accounts, you will be asked to explain a difference you cannot explain.

## 6. Internal models: permission, change, and whether they are worth the governance

### 6.1 The permission perimeter is the object, not the model

A model permission is granted over a defined perimeter: an approach, a model, a portfolio or set of exposure classes, a legal entity, and a jurisdiction. Everything in the estate must map to exactly one treatment within that perimeter, and the mapping is itself supervised. Three consequences engineers routinely miss:

- **Roll-out plans and permanent partial use are binding.** Which portfolios sit outside the model, and by when they come in, is a commitment, not a plan.
- **You cannot un-model at will.** Reverting a portfolio from IRB to standardised requires permission. "We switched it to SA because the model was unstable" is a supervisory event.
- **New products land somewhere.** A product launched without an explicit decision about its capital treatment has defaulted into one, usually wrongly. Make the capital treatment a required field on the product definition (`assets/PRODUCT-DEFINITION.template.md`) and see `products-and-servicing.md`.

The ECB's methodology for supervising these permissions is set out in the **ECB guide to internal models**. The version I could verify from the ECB's own document is **version 3.1, dated 19 February 2024** (general topics, credit risk, market risk, counterparty credit risk). **I could not confirm a June 2026 update** against the ECB site; treat any 2026 version as something to check before citing.

### 6.2 Model change: what counts as material

In the EU the test is set by **Commission Delegated Regulation (EU) No 529/2014**, which distinguishes extensions and changes that require **prior permission** from those requiring **notification** before or after implementation, using both quantitative thresholds (a change in the own funds requirement over the model's range of application, measured against defined percentages) and qualitative criteria (change in methodology, rating philosophy, data source, or the definition of default).

Two engineering obligations follow. First, **the materiality test is a computation**, which means you must be able to run the old model and the new model on the same portfolio at the same reference date and quantify the difference — a parallel run, on demand, as a supported capability rather than a project. Second, **a change is not only a code change**: a recalibration on new data, a new external data vendor, a change in the default flag produced by collections, or a change to the reference data behind an exposure class can all be model changes made by teams that do not know they are touching a model. Instrument the boundary: any change to an input the model consumes must trigger the materiality assessment.

### 6.3 PLAT, backtesting, NMRF — the market risk model as an evidence pipeline

| Test                                        | What it does                                                                                                                                                                | Consequence of failure                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Backtesting**                             | Compares one-day VaR (or the model's equivalent) against actual and hypothetical P&L at 99% and 97.5%                                                                       | Exceptions push the desk or the institution up a multiplier scale; sustained failure removes model use                    |
| **PLAT** (profit and loss attribution test) | Per desk, compares risk-theoretical P&L against hypothetical P&L using a Spearman correlation and a Kolmogorov–Smirnov statistic; produces green, amber or red              | Amber: a capital surcharge. **Red: the desk moves to the standardised approach** and stays there until it re-qualifies    |
| **RFET** (risk factor eligibility test)     | A risk factor is modellable only if it has enough _verifiable real prices_ — under Basel, 24 observations in the previous 12 months with no 90-day gap, or 100 observations | A non-modellable risk factor attracts a stressed capital add-on (SES), typically punitive relative to its ES contribution |

The UK is consulting (CP9/26, closes 18 September 2026) on softening all three: PLAT monitoring extended to three years without automatic de-eligibility, RFET cut to 16 verifiable prices for liquidity horizons over 20 days, and a Type 1/Type 2 split so that risk factors failing the quantitative test but passing the qualitative one stay in the model with an add-on. **Not final.**

The point for a builder: **modellability is a data-provenance problem, not a modelling one.** To prove, months later, that a risk factor was modellable on a given date, you need a per-risk-factor, per-day store of observations with their source, their verifiability basis and their bucketing rationale, retained and reproducible. Desks are moved to the standardised approach far more often for an inability to evidence observations than for a genuinely unmodellable factor.

### 6.4 Is a model worth its governance cost?

Ask this out loud, because the answer changed when the output floor arrived.

| Argument for keeping an internal model                                                                                   | Argument against                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| RWA saving on a large, homogeneous, well-data'd portfolio (retail mortgages, large corporates with long default history) | The floor caps the total saving from _all_ models combined at 27.5% of S-TREA from 2030 — and you must build and run the standardised stack anyway |
| Risk sensitivity that is genuinely used in pricing and limits                                                            | If the model's outputs do not drive a decision anywhere outside capital, the "use test" is not met and the permission is at risk                   |
| Independent challenge and validation you would want regardless                                                           | A validation function, an annual cycle, a model change process, supervisory inspections and remediation plans are a permanent multi-FTE cost       |
| Peer comparability                                                                                                       | Model risk is a supervisory finding surface: every model is an open question                                                                       |

For a mid-sized institution with a floored portfolio, handing back a permission is a legitimate and increasingly common answer. Model it: compute U-TREA and f × S-TREA over the phase-in, price the annual governance cost, and put the comparison in front of the board with a date. If the model saves less than the governance costs in the year the floor binds, the model is a liability.

## 7. Pillar 2: the ICAAP and the SREP

### 7.1 What an ICAAP actually contains

Not a document. A process with a document as its output. The supervisor is assessing whether the institution _runs on_ this, not whether it can write it.

| Component                           | Substance                                                                                                                                                                                   | The evidence that matters                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Risk identification and materiality | A complete inventory of risks, with a documented materiality assessment and a reason for every exclusion                                                                                    | The inventory reconciles to the risk register, the model inventory and the product catalogue  |
| Internal capital quantification     | Economic-perspective capital per material risk, including risks not in Pillar 1: interest rate risk in the banking book, credit concentration, sovereign, pension, model risk, step-in risk | Methodologies with owners, challenge records and back-tests (B5)                              |
| Normative perspective               | Multi-year projection of regulatory ratios under baseline and adverse scenarios, against all requirements, buffers and guidance                                                             | The projection starts from the _reported_ figures and reconciles to them (B3)                 |
| Capital planning                    | Dividend policy, issuance plan, management actions with triggers and lead times                                                                                                             | Management actions are costed, dated, and shown to be feasible — not "reduce RWAs by 10%"     |
| Stress testing                      | Internal scenarios, sensitivity analyses and reverse stress testing to the point of non-viability                                                                                           | The scenario library, the transmission mechanism, and the reproducibility of a past run (B18) |
| Governance and use                  | Board approval, risk appetite linkage, the capital allocation and limit framework                                                                                                           | Minutes showing the numbers were used _before_ a decision, not presented after one            |

The liquidity twin, the ILAAP, and everything about IRRBB, deposit behaviour and funding sits in `balance-sheet-alm.md`.

### 7.2 P2R vs P2G

|                       | P2R                                                                                                  | P2G                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Legal character       | Binding own funds requirement (CRD Art. 104a)                                                        | Non-binding supervisory expectation                                                     |
| Position in the stack | Immediately above Pillar 1, **below** the combined buffer                                            | **Above** the combined buffer                                                           |
| Composition           | ≥75% Tier 1, of which ≥75% CET1 (so ≥56.25% CET1)                                                    | CET1                                                                                    |
| Breach consequence    | Breach of a requirement; supervisory measures; contributes to a failing-or-likely-to-fail assessment | Supervisory dialogue; a SREP input; no automatic restriction                            |
| MDA relevance         | Yes — consumes CET1 before the buffer test                                                           | **No**                                                                                  |
| Disclosure            | Disclosed                                                                                            | Historically not required to be disclosed; check the current rule for your jurisdiction |
| Derivation            | Supervisory judgement informed by the ICAAP and SREP scoring                                         | Primarily the supervisory stress test result, plus judgement                            |

### 7.3 The SREP, and why the evidence base is the deliverable

The SSM SREP assesses four elements: **business model**, **internal governance and institution-wide controls**, **risks to capital** (credit, market, interest rate risk in the banking book, operational), and **risks to liquidity and funding**. Each is scored; the scores drive P2R, P2G, qualitative measures and, where needed, institution-specific liquidity requirements. The ECB streamlined the SREP process with a methodology update announced in November 2025.

Pillar 2 is where supervisory judgement enters the number. That has a direct build consequence: **you are not optimising a model, you are constructing an evidence base.** A sophisticated internal capital model whose inputs cannot be traced to the reported balance sheet is worth less than a simple one that reconciles line by line, because the first cannot be defended and the second can. Concretely, an ICAAP that will survive:

- starts every quantification from the same data extraction that produced COREP and FINREP for that reference date, with any adjustment shown as an itemised bridge (B3);
- names an owner for every assumption and shows the challenge record and back-test (B5);
- can be re-run for a prior reference date and reproduce the number that was submitted (B18);
- shows the board minute in which the output changed a decision.

## 8. Stress testing

### 8.1 Where the supervisory exercises stand

| Exercise            | State on 2026-09-10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EBA/ECB EU-wide** | The 2025 exercise concluded on **1 August 2025**: 64 banks from 17 EU/EEA countries, ~75% of EU banking sector assets, three-year horizon, constrained bottom-up with centralised elements, aggregate CET1 depletion of **370 basis points** to a **12.0%** end-point, ~**€547bn** of losses. The **2027 exercise** is in preparation: the EBA launched an early industry consultation on **11 June 2026**, with around 63 banks (47 from the euro area), a substantial reduction in data requirements, alignment of information with harmonised supervisory reporting, and integration of climate risk |
| **US CCAR/DFAST**   | 2026 scenarios released **4 February 2026**; results published **24 June 2026** for **32 banks**, aggregate CET1 decline of **1.6 percentage points** on ~**$708bn** of projected losses. Critically, the Federal Reserve stated that these results **do not affect large bank capital requirements**: current stress-test-related requirements stay in place **until 2027**, when the test will be run with loss-estimating models revised after public feedback. Proposals on stress test transparency and model disclosure remain open                                                               |

Do not describe the US stress capital buffer as having been reset by the 2026 run. It was not.

### 8.2 Static versus dynamic balance sheet

|                    | Static                                                                                                         | Dynamic                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Assumption         | Balance sheet composition and size held at the starting reference date; maturing assets replaced like for like | Balance sheet evolves with the scenario: volumes, mix, pricing and management actions                        |
| Used by            | Most supervisory exercises, to make results comparable across banks                                            | Internal ICAAP projections, capital planning, and recovery planning                                          |
| What it tests      | The vulnerability of the _current_ book                                                                        | The credibility of the _plan_                                                                                |
| Engineering demand | A frozen starting position, reconciled and signed                                                              | A projection engine with balance-sheet dynamics, behavioural assumptions and management-action triggers (B5) |
| Common failure     | Treating the static run as a forecast                                                                          | Management actions that assume liquidity or issuance capacity the scenario has removed                       |

An institution needs both, and needs them to reconcile at the starting point: the internal dynamic projection and the supervisory static run must begin from the same numbers, or the first supervisory question has no answer.

### 8.3 A stress test is a data-supply-chain exercise

The modelling is rarely the critical path. The critical path is:

1. **Freezing a starting position** across credit, market, treasury and accounting, at a granularity the templates demand — exposure class by country by sector by stage by collateral type, per legal entity — and reconciling it to COREP and FINREP.
2. **Producing the same slices for every projection year** under every scenario, in the prescribed template structure.
3. **Surviving the supervisory quality-assurance loop**, which asks for a decomposition of a number you produced eight weeks earlier and expects it re-derived, not re-estimated.
4. **Reproducing it all** afterwards (B18). Every submitted number must be recomputable from the pinned inputs, the pinned parameters and the pinned code version.

Build the run manifest before the first run, not after the first challenge (§11.2). Where scenario-conditional behavioural assumptions are used — deposit betas, prepayment, drawdown on committed facilities — they are governed models with their own owners and back-tests (B5), not scenario colour.

## 9. Large exposures and concentration

### 9.1 The limit framework

| Element        | EU rule                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Limit          | Exposure to a client or **group of connected clients** ≤ **25% of Tier 1 capital** (CRR Art. 395(1))                                                                                                   |
| G-SII to G-SII | ≤ **15% of Tier 1**                                                                                                                                                                                    |
| Exposure value | CRR Art. 390 — includes on- and off-balance-sheet, derivatives, and exposures to underlying assets of transactions with underlying exposures (funds, securitisations) via the look-through requirement |
| Exemptions     | CRR Art. 400 and the transitional provisions in Art. 493, several of which are national discretions — so they are _jurisdiction-keyed parameters_, not constants (B2)                                  |
| Reporting      | CRR Art. 394; COREP large exposures templates C 26.00–C 31.00                                                                                                                                          |
| Related        | Limits on exposures to shadow banking entities (EBA guidelines); Pillar 2 single-name and sector concentration add-ons                                                                                 |

### 9.2 The grouping is the hard part

The limit applies to a **group of connected clients** (CRR Art. 4(1)(39)): two or more natural or legal persons linked by **control**, or by an **economic dependency** such that financial difficulty at one would cause difficulty for the others. The EBA's guidelines on connected clients set out how to identify both.

Everything difficult about large exposures is in that definition, and none of it is arithmetic.

- The grouping is a **graph**, not a field. It is assembled from ownership data (often a vendor feed), contractual data, KYC data and human judgement. It must be stored as a graph with an as-of date, not denormalised onto the customer record.
- The graph **changes retroactively**. A newly discovered control relationship makes a past exposure a past breach. Your system must be able to state the grouping _as it was believed to be_ on a past reference date and _as it is now known_ — two different questions with two different answers.
- It **spans legal entities, products and systems**. The corporate lending system, the trading system, the treasury book and the payments estate each hold part of the exposure, keyed differently.
- It is **judgemental**, so every grouping decision needs an owner, a rationale and an approval, retained.

```sql
-- Bitemporal connected-client edges. valid_* is business time; recorded_* is system time.
CREATE TABLE connected_client_edge (
  edge_id        BIGSERIAL PRIMARY KEY,
  from_party_id  TEXT NOT NULL,
  to_party_id    TEXT NOT NULL,
  basis          TEXT NOT NULL,          -- CONTROL | ECONOMIC_DEPENDENCY
  evidence_ref   TEXT NOT NULL,          -- document, filing or analysis reference
  assessed_by    TEXT NOT NULL,
  approved_by    TEXT NOT NULL,
  valid_from     DATE NOT NULL,
  valid_to       DATE,
  recorded_from  TIMESTAMPTZ NOT NULL,
  recorded_to    TIMESTAMPTZ
);
```

The query "was this a breach on 2026-03-31?" is answered with `valid_from/valid_to`. The query "did we know it was a breach when we reported on 2026-03-31?" is answered with `recorded_from/recorded_to`. A single-timeline table cannot answer the second, and the second is the one the supervisor asks after a restatement (B18).

## 10. Recovery and resolution

### 10.1 The two plans

|                | Recovery plan                                                                               | Resolution plan                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Written by     | The institution                                                                             | The resolution authority (SRB, Bank of England, FDIC/Federal Reserve), with data from the institution              |
| Purpose        | Restore viability without public support, under the institution's own management            | Resolve the institution without financial stability damage, once it is failing or likely to fail                   |
| Core content   | Indicators, escalation, governance, recovery options with capacity and lead time, scenarios | Preferred strategy (single or multiple point of entry), MREL, operational continuity, valuation, bail-in mechanics |
| Trigger to act | Breach of a recovery indicator — which is a **notification duty**, not a discussion         | The failing-or-likely-to-fail determination                                                                        |

Recovery indicators span capital, liquidity, profitability, asset quality, market-based and macroeconomic categories. Each one is a clock (B4): a monitored threshold with instrumented detection, a defined escalation path, and a pre-agreed notification to the supervisor. An indicator that is checked at a monthly ALCO is not implemented.

### 10.2 What resolution demands of systems — and why B1 lives here

**B1: the bank is the system of record for its own liabilities, reconstructible unaided, as of any past close of business, in the resolution authority's format.**

That sentence is the entire operational content of resolvability, and it is a systems statement rather than a legal one.

| Obligation                               | What it actually requires                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Liability data / bail-in data set**    | A per-instrument, per-holder inventory of every liability: amount, currency, governing law, issuing entity, **rank in the insolvency hierarchy**, eligibility for bail-in, exclusions, collateralisation, set-off and netting rights, and the settlement/CSD path needed to execute a write-down or conversion. Produced for a _specified past close of business_, within a short window, in the authority's template |
| **Valuation data**                       | The data set that supports independent Valuation 1 (is the institution failing), Valuation 2 (the resolution action) and Valuation 3 (no-creditor-worse-off). Asset-level, with the drivers a valuer needs, delivered in a prescribed structure at speed                                                                                                                                                              |
| **MREL/TLAC monitoring**                 | Continuous eligibility tracking: instruments fall out of eligibility with residual maturity, with a call, with a governing-law issue, or with a change of holder. Eligibility is a _daily_ attribute, not an issuance-time one                                                                                                                                                                                        |
| **Operational continuity in resolution** | An inventory of critical services mapped to the entities and contracts that provide them, contracts that survive entry into resolution, arm's-length pricing, and the ability to keep paying staff and vendors while the parent is in resolution. Overlaps directly with `resilience-and-operations.md` and third-party inventory (B15)                                                                               |
| **FMI continuity**                       | Documented and tested contingency for continued access to payment, clearing and settlement systems through resolution. See `payments-and-messaging.md`                                                                                                                                                                                                                                                                |
| **Management information capability**    | The ability to produce all of the above without the cooperation of a vendor, a partner or an outsourced provider                                                                                                                                                                                                                                                                                                      |

Two tests distinguish an institution that is resolvable from one that has written a document saying it is:

1. **The unaided reconstruction test.** Disconnect the vendor, the BaaS middleware provider, the programme manager. Can you still state who is owed what, at last night's close, per entity, per currency, per insolvency rank? If the answer requires someone else's file, you are not the system of record. This is the most common finding in partnership models — see `bank-partnership-baas.md`.
2. **The past-date test.** Not "as of now" but "as of 31 March, before the restatement". Point-in-time reconstruction of a liability inventory requires bitemporal storage, and bolting it on later is a data migration, not a schema change.

## 11. Building a capital engine

### 11.1 Parameters are date-versioned reference data with an owner (B2)

Start with the defect, because it is in almost every codebase.

```python
# BROKEN
OUTPUT_FLOOR = Decimal("0.725")          # Basel III output floor
CCOB = Decimal("0.025")
MDA_QUARTILE_FACTORS = (0, Decimal("0.2"), Decimal("0.4"), Decimal("0.6"))

def floored_trea(u_trea: Decimal, s_trea: Decimal) -> Decimal:
    return max(u_trea, OUTPUT_FLOOR * s_trea)
```

Five defects, in increasing order of seriousness. It is **wrong for every reference date before 2030**. It has **no jurisdiction**, so it cannot serve a group with a UK subsidiary and an EU parent, whose floor factors differ in both value and phase-in start. It **cannot recompute a past reference date**, so it cannot support a restatement or a supervisory re-derivation (B18). It has **no owner and no legal basis**, so nobody is accountable for noticing that the CRR3 step happened on 1 January. And it makes a regulatory calendar event into a **code deployment**, which means the change follows your release train rather than the law's effective date.

```sql
CREATE TABLE prudential_parameter (
  parameter_id      BIGSERIAL PRIMARY KEY,
  parameter_key     TEXT        NOT NULL,   -- 'output_floor_factor', 'ccob_rate', 'p2r_total'
  jurisdiction      TEXT        NOT NULL,   -- 'EU','GB','US', or 'GROUP'
  consolidation     TEXT        NOT NULL,   -- 'CONSOLIDATED','SUB_CONSOLIDATED','SOLO'
  entity_id         TEXT,                   -- NULL = every entity in scope
  currency          CHAR(3),                -- for amount-valued parameters
  value_numeric     NUMERIC(20,10),
  value_text        TEXT,
  unit              TEXT        NOT NULL,   -- 'RATIO','BPS','AMOUNT','FACTOR','ENUM'
  valid_from        DATE        NOT NULL,   -- business effective date, from the legal text
  valid_to          DATE,                   -- NULL = open-ended
  legal_basis       TEXT        NOT NULL,   -- 'CRR Art. 465(1)(b)'
  source_url        TEXT        NOT NULL,
  owner_role        TEXT        NOT NULL,   -- a named role, never a person
  approved_by       TEXT        NOT NULL,
  approved_at       TIMESTAMPTZ NOT NULL,
  recorded_from     TIMESTAMPTZ NOT NULL,   -- system time: when we came to believe this
  recorded_to       TIMESTAMPTZ,
  supersedes_id     BIGINT REFERENCES prudential_parameter(parameter_id),
  CONSTRAINT one_value CHECK ((value_numeric IS NULL) <> (value_text IS NULL))
);

CREATE UNIQUE INDEX prudential_parameter_current
  ON prudential_parameter (parameter_key, jurisdiction, consolidation,
                           COALESCE(entity_id,''), valid_from)
  WHERE recorded_to IS NULL;
```

```python
@dataclass(frozen=True)
class ParameterSet:
    """Resolved once per run and pinned into the run manifest."""
    as_of: date
    jurisdiction: str
    values: Mapping[str, Decimal]
    provenance: Mapping[str, str]          # parameter_key -> legal_basis + parameter_id

def floored_trea(u_trea: Decimal, s_trea: Decimal, p: ParameterSet) -> Decimal:
    return max(u_trea, p.values["output_floor_factor"] * s_trea)
```

Bitemporality is not decoration. `valid_from/valid_to` answers "what was the rate on 31 March 2026". `recorded_from/recorded_to` answers "what did we believe the rate to be when we submitted on 12 May 2026". A restatement is the difference between those two answers, and you cannot evidence one without both.

Populate this table with, at minimum: output floor factors by year and jurisdiction; the CCoB; institution-specific CCyB rates and their per-jurisdiction components; G-SII/O-SII/SyRB rates; P2R and P2G with their effective dates; leverage minimum and buffer; MREL and TLAC calibrations; large exposure limits and each exemption in use; SA risk-weight grids and their CQS mappings; IRB input floors; operational risk BI bucket boundaries and coefficients; loss data thresholds; the CPI-indexed US thresholds with their indexation date; and — when the OJ text lands — the EU market risk multiplier per entity.

### 11.2 Recomputability, and the run manifest

A regulatory number is reproducible or it is an assertion (B18). Reproducibility requires that a run pins, and stores, everything that could change the answer:

| Pinned                                                                | Why                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Reference date and submission date                                    | The two are different, and the parameter resolution depends on which one governs |
| Parameter set version (the resolved `parameter_id`s)                  | The floor factor, buffer rates and thresholds of that date                       |
| Source data snapshot identifiers, per feeding system                  | Not "the exposure table" but the immutable snapshot of it                        |
| Model versions and their approval references                          | A recalibration between runs changes the number                                  |
| Calculation engine version (commit hash, container digest)            | Including the version of every library that does arithmetic                      |
| Manual adjustments and overlays, each with a reason code and approver | The overlays are where restatements come from                                    |
| Output hash                                                           | So a re-run can be proved identical, not merely similar                          |

Store the manifest alongside the submitted figures, and make "re-run reference date X and diff against the submitted output" a supported, tested command — not an archaeology project.

### 11.3 Parallel run, reconciliation and attribution

**Parallel run.** The output floor makes a permanent parallel run mandatory: modelled and standardised, side by side, forever, at every level of consolidation (B8). Beyond that, every methodology change needs its own parallel run for the materiality assessment (§6.2). The acceptance criterion is not "the numbers match" — they will not — but **"every difference is attributed to a named cause and the residual is below a stated threshold"**.

**Reconciliation to source.** At minimum, for each risk category and each level of consolidation:

- exposure count and gross carrying amount reconcile to the sub-ledger;
- the sub-ledger reconciles to the general ledger (`finance-expert` M1, M9);
- the regulatory perimeter reconciles to the accounting perimeter, with the entity-by-entity consolidation difference itemised;
- the credit risk exposure base reconciles to FINREP, and the operational risk BI to the P&L (§5.3);
- differences are **explained bridges** with owners, not tolerances (B3).

**Attribution / movement analysis.** Between any two reference dates, decompose the RWA movement into a fixed driver taxonomy and publish it — the EU Pillar 3 flow statements (credit risk IRB, counterparty credit risk, market risk IMA) require exactly this shape:

| Driver                     | Meaning                                                         |
| -------------------------- | --------------------------------------------------------------- |
| Asset size                 | Volume change at constant risk profile                          |
| Asset quality              | Rating migration, PD/LGD movement, stage movement               |
| Model updates              | Recalibration, methodology change within the model              |
| Methodology and policy     | Regulatory change, including a floor step or a parameter change |
| Acquisitions and disposals | Perimeter change                                                |
| Foreign exchange           | Translation                                                     |
| Other                      | Residual                                                        |

Two rules make this a control rather than a presentation. **"Other" must be small and shrinking** — a persistent large residual means your drivers are wrong or your data is. And **the floor step must appear explicitly** in the methodology line on the reference date it takes effect, because a step that only shows up in "other" is a step nobody in the institution has noticed.

### 11.4 The control set

| Control                  | Test                                                                                                             | Invariant |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- | --------- |
| Parameter currency       | No parameter in use has a `valid_to` in the past; every open regulatory change has a dated parameter row pending | B2, B4    |
| Hard-coded constant scan | CI fails on numeric literals matching known regulatory magnitudes outside the parameter loader                   | B2        |
| Both stacks produced     | S-TREA exists, is complete and is signed at every level of consolidation, every reference date                   | B8        |
| Reconciliation           | Exposure base to sub-ledger to GL, prudential to FINREP, with owned bridges                                      | B3        |
| Recomputability          | A scheduled re-run of a prior reference date reproduces the submitted output hash                                | B18       |
| Movement analysis        | Produced every period; "other" below a stated threshold                                                          | B3        |
| MDA distance             | Computed with the AT1/T2 shortfall rule, monitored daily, alerting before the threshold                          | B4        |
| Overlay register         | Every manual adjustment has a reason code, an approver, an expiry and a remediation plan                         | B18       |
| Restatement log          | Every change to a published figure is an explicit entry with cause, magnitude and notification record            | B18       |

### 11.5 `scripts/ratio_check.py`

```
python3 scripts/ratio_check.py positions.json --as-of 2029-01-01   # the output floor's binding step (§3.2)
```

The tool is described in `SKILL.md` §8. It is the executable form of §11.1 and §11.2: every rate and threshold resolved from a dated table, every applied parameter reported back with its effective window, legal basis and verification status (R09), and a run manifest carrying the input hash (R10). Two points belong to this chapter rather than to the tool's general description.

**Run it forward, not only at the reference date.** `--as-of` on a future phase-in date is how a constraint is found before the calendar arrives rather than after: the §2.5 stack is comfortably compliant in 2026 and 31 basis points thinner in 2029 on the same exposures, purely because the floor factor steps. A capital engine that can only be run at "now" cannot produce that sentence.

**Watch the unverified rows.** R09 warns once for every applied parameter marked unverified, and `--list-parameters` shows which they are and why — the US MDA quartile scale, for instance, is a different denominator, not a different number. A ratio measured against a parameter nobody has confirmed is an assertion with a decimal point on it, which is the failure §11.1 exists to prevent. The tool is a floor on arithmetic and parameter discipline, not an assurance over the number.

## 12. Governance and change: not letting a fix move a published ratio

A published ratio is a statement to the market, to a supervisor and, for a listed institution, to a securities regulator. Changing it later is an act with consequences. The discipline is to classify _before_ fixing, because the three classes have different obligations:

| Class                  | Example                                                                                    | Obligation                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Data correction**    | A feed dropped 400 exposures                                                               | Correct, restate if material, log the cause and the control that failed                                                                                                                          |
| **Methodology change** | A different treatment of an exposure class, a new mapping, a changed definition of default | Pre-approval internally; where it is a material model change, **prior supervisory permission** (in the EU, per Delegated Reg. (EU) No 529/2014); never ship it in the same release as a data fix |
| **Regulatory change**  | A floor step, a new buffer rate, an indexed threshold                                      | A dated parameter row that takes effect on the legal date, independent of the release train (B2)                                                                                                 |

Rules that hold in every institution I would sign off:

1. **One named owner per methodology.** Not a committee. The owner proposes; validation challenges independently; the risk committee approves; the CFO and CRO sign; the supervisor is informed on the schedule the rule requires.
2. **Materiality is computed, not asserted.** The impact of the change on the own funds requirement over the model's range of application is a number, produced by a parallel run, before the approval discussion.
3. **A "fix" never silently moves a published ratio.** Every re-run carries a reason code and produces a diff against the published figure. Above a stated threshold, the supervisor is told _before_ the change ships, not in the next submission. A silent methodology change that moves a reported ratio is a regulatory event, not a refactor.
4. **Restatement is an explicit, evidenced act** (B18): the reason, the magnitude, the periods affected, the control that failed, the remediation, the approval, and the notification — recorded together, retrievable years later.
5. **The parameter change follows the law's calendar, not yours.** If your release train cannot deliver on 1 January, the parameter table must be able to take effect without a release. That is the entire architectural argument for §11.1.
6. **Regulatory clocks are monitored** (B4). The output floor step, the FRTB application date, the SDDT effective date, the first COREP operational risk reference date, the eSLR effective date — each is a dated obligation with a monitor that fires before it arrives, and a pre-populated artefact behind it. See `assets/REGULATORY-OBLIGATION-MATRIX.template.md` and `regulatory-reporting.md`.

## Where to check the current text

| Source                                                                   | URL                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRR3 — Regulation (EU) 2024/1623                                         | https://eur-lex.europa.eu/eli/reg/2024/1623/oj                                                                                                                      |
| CRD6 — Directive (EU) 2024/1619                                          | https://eur-lex.europa.eu/eli/dir/2024/1619/oj                                                                                                                      |
| EU market risk delegated act (4 June 2026) and Q&A                       | https://finance.ec.europa.eu/publications/questions-and-answers-banking-package-amending-market-risk-requirements-preserve-international-level_en                   |
| Commission Implementing Regulation (EU) 2025/2475 (op risk reporting)    | https://eur-lex.europa.eu/eli/reg_impl/2025/2475/oj                                                                                                                 |
| EBA reporting framework 4.2 (first reference dates by module)            | https://www.eba.europa.eu/risk-and-data-analysis/reporting-frameworks/reporting-framework-42                                                                        |
| EBA consultation on operational risk management RTS (26 Aug 2026)        | https://www.eba.europa.eu/publications-and-media/press-releases/eba-consults-draft-technical-standards-institutions-operational-risk-management                     |
| EBA EU-wide stress testing                                               | https://www.eba.europa.eu/risk-and-data-analysis/risk-analysis/eu-wide-stress-testing                                                                               |
| PRA PS1/26 — Basel 3.1 final rules                                       | https://www.bankofengland.co.uk/prudential-regulation/publication/2026/january/implementation-of-the-basel-3-1-final-rules-policy-statement                         |
| PRA PS4/26 — Strong and Simple / SDDT                                    | https://www.bankofengland.co.uk/prudential-regulation/publication/2026/january/the-strong-and-simple-framework-final-policy-statement                               |
| PRA CP9/26 — market risk IMA adjustments                                 | https://www.bankofengland.co.uk/prudential-regulation/publication/2026/june/basel-3-1-adjustments-to-the-internal-model-approach-for-market-risk-consultation-paper |
| PRA Basel 3.1 permissions                                                | https://www.bankofengland.co.uk/prudential-regulation/authorisations/capital-requirements-regulation-permissions/basel-3-1-permissions                              |
| US capital re-proposal (Category I and II), Federal Register 27 Mar 2026 | https://www.federalregister.gov/documents/2026/03/27/2026-05959/regulatory-capital-rule-category-i-and-ii-banking-organizations-banking-organizations-with          |
| US eSLR final rule, Federal Register 1 Dec 2025                          | https://www.federalregister.gov/documents/2025/12/01/2025-21626/regulatory-capital-rule-modifications-to-the-enhanced-supplementary-leverage-ratio-standards-for-us |
| Federal Reserve 2026 stress tests                                        | https://www.federalreserve.gov/supervisionreg/dfa-stress-tests-2026.htm                                                                                             |
| Consolidated Basel Framework                                             | https://www.bis.org/basel_framework/                                                                                                                                |
| ECB guide to internal models                                             | https://www.bankingsupervision.europa.eu/activities/internal_models/html/index.en.html                                                                              |
| ECB SREP methodology and results                                         | https://www.bankingsupervision.europa.eu/activities/srep/html/index.en.html                                                                                         |

## Review questions

1. Show me the parameter table. For the output floor factor, point at the row that was in force on your last reference date, its legal basis, its named owner, and the system-time record of when you came to believe it — and show that no capital-relevant threshold exists as a literal anywhere in the calculation code (B2).
2. Re-run the capital calculation for a reference date twelve months ago and produce the identical output hash to what you submitted. If it differs, show me the manifest entry that changed and the restatement record (B18).
3. Produce your standardised total risk exposure amount for every level of consolidation at which the floor applies, for the most recent reference date, with the same sign-off, reconciliation and lineage as the modelled stack. Was it produced by a scheduled production job or by a person (B8)?
4. What is your distance to MDA, in basis points and in currency, and does the calculation deduct CET1 used to plug AT1 and Tier 2 shortfalls? Show the intermediate figures.
5. Show the RWA movement analysis between the last two reference dates against a fixed driver taxonomy. How large is "other", and is it shrinking? On the date a floor step took effect, does the step appear on the methodology line?
6. For your ten largest connected-client groups, show the grouping as it was _believed to be_ on a reference date twelve months ago, and as it is _now known to be_ for that same date. Who approved each edge, and against what evidence?
7. Produce the liability data set for last night's close, per legal entity, per governing law, per rank in the insolvency hierarchy, in the resolution authority's format — without the cooperation of any vendor, partner or outsourced provider. How long did it take, and who has ever tested it (B1)?
8. Your operational risk loss data set: pick an event and show me the date of occurrence, the date of discovery, the date of accounting recognition, the gross loss, each recovery separately, the grouping decision and its approver, and the general ledger journal each amount ties to (B3).
9. Name the owner of every behavioural and modelling assumption used in your last ICAAP and stress submission, and show the independent challenge record and back-test for three of them (B5). Then show a board minute in which one of those numbers changed a decision.
10. In the last twelve months, how many times did a reported prudential ratio change after publication? For each, show the classification (data correction, methodology change, regulatory change), the diff against the published figure, the failed control, and the record of what you told the supervisor and when.
