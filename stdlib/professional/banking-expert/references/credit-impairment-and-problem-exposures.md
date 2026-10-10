# Credit impairment and problem exposures

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025-2026; confirm the current text before building to any of them.

What a lending platform must produce once a loan stops behaving: the accounting measurement of
expected loss, the prudential classification of a problem exposure, the mechanics of write-off and
recovery, collateral as risk mitigation, the places where specialist lending differs, and the tests
and controls that hold the whole thing together.

This continues `lending-credit.md` at section 8 and keeps its numbering. That file's sections 1 to 7

- the credit lifecycle state machine, origination, decisioning, pricing, amortisation, servicing and
  arrears - are assumed here and not restated, and it carries the primary-source table and the review
  questions for both files; a bare section reference resolves to whichever of the two holds that
  number. The organising rule is the same: the contractual, accounting and prudential
  views are three derived states over one event history, each reproducible as of any past date (B1, B3,
  B18).

---

## 8. Impairment — IFRS 9 and CECL as engineering problems

### 8.1 The three-stage model

|                        | Stage 1                                      | Stage 2                                                           | Stage 3                                                                                      |
| ---------------------- | -------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Entry                  | Initial recognition; no SICR                 | **Significant increase in credit risk** since initial recognition | Credit-impaired: one or more events with a detrimental impact on estimated future cash flows |
| Allowance              | **12-month ECL**                             | **Lifetime ECL**                                                  | **Lifetime ECL**, usually on a specific cash-flow basis                                      |
| Interest recognised on | Gross carrying amount                        | **Gross carrying amount**                                         | **Net** carrying amount (gross − allowance), IFRS 9 5.4.1(b)                                 |
| Presumptions           | Low-credit-risk exemption available (5.5.10) | 30 DPD rebuttable presumption (5.5.11)                            | 90 DPD is a strong but not automatic indicator                                               |

Stage 2 is where the engineering lives. Stage 1 is cheap, Stage 3 is individually assessed, and
Stage 2 is a model-driven population that moves the P&L by a large multiple with no change in the
customer's behaviour.

### 8.2 SICR, operationally

IFRS 9 5.5.9 requires comparing the risk of a default occurring **over the expected life** at the
reporting date with the risk **at initial recognition**. That sentence contains the whole problem:

- It is a comparison **over the same residual maturity**, so a 12-month PD today against a lifetime PD
  at origination is meaningless.
- It is a comparison **against origination**, so you must have stored the origination-date PD term
  structure — and stored it in a form that survives model recalibration. Recomputing "what the
  origination PD would have been under today's model" is a defensible _technique_ only if it is a
  documented policy, applied consistently, and reconciles; done silently it destroys the comparison.
- It is a comparison of **risk of default**, not of ECL, so LGD improvements do not offset PD
  deterioration for staging purposes.

The broken implementation:

```python
# WRONG: today's model, today's horizon, no origination baseline
sicr = pd_12m_today > 0.05
```

The workable one is a **stored origination baseline plus explicit relative and absolute triggers, plus
backstops**:

| Trigger type | Example                                                                                                             | Why both are needed                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Relative     | Lifetime PD over residual maturity has **more than doubled** since origination                                      | Catches deterioration on low-PD exposures                                                |
| Absolute     | Lifetime PD over residual maturity has risen by more than **N percentage points**, or has crossed an absolute level | Prevents relative triggers firing on trivially small PDs                                 |
| Qualitative  | Watchlist, forbearance, covenant breach, internal rating downgrade of _k_ notches                                   | Catches what the model does not see                                                      |
| Backstop     | **30 DPD** (rebuttable)                                                                                             | The floor. Rebutting it requires evidence, documented, and supervisors test the rebuttal |

Each of these thresholds is dated, owned reference data (B2), and each is a behavioural/model
assumption subject to independent challenge and back-testing (B5).

### 8.3 Worked staging-and-ECL example (verified with `python3`)

Same loan as §5.1. Reporting date is 12 months after drawdown. Remaining term 4 years. Annual
buckets; conditional (hazard) PDs; discounting at the **EIR**, mid-period convention.

**Stored at origination** — the origination-date view of the _same_ residual maturity (this is the
artifact most banks do not have): conditional PDs 1.20%, 1.10%, 1.00%, 0.95% → **lifetime PD 4.183%**.

**At the reporting date**: conditional PDs 3.60%, 3.00%, 2.60%, 2.20% → **lifetime PD 10.927%**.

**Relative increase 2.612×; absolute increase 6.744 pp.** Against a "doubling" relative trigger, SICR
is met. The exposure moves to Stage 2 with no missed payment and no DPD.

EAD by bucket (amortised cost at the start of each remaining year): 163 636.12 / 126 506.30 /
86 963.27 / 44 850.18.

| Scenario                 | Weight | PD multiplier | LGD | 12-month ECL | Lifetime ECL |
| ------------------------ | ------ | ------------- | --- | ------------ | ------------ |
| Upside                   | 0.20   | 0.70          | 25% | 998.96       | 2 040.42     |
| Base                     | 0.50   | 1.00          | 30% | 1 712.50     | 3 469.30     |
| Downside                 | 0.30   | 1.90          | 45% | 4 880.61     | 9 647.19     |
| **Probability-weighted** |        |               |     | **2 520.22** | **5 036.89** |

Two numbers to put in front of the audit committee:

- **The transfer charge is 2 516.67** — the allowance more than doubles on a loan that is fully
  up to date.
- **The probability-weighted lifetime ECL (5 036.89) is 45% above the base case alone (3 469.30).**
  That gap is the value of the multiple-scenario requirement. If your weighted result sits within a
  rounding error of the base case, your scenarios are not doing any work, and a supervisor will say
  so.

**Postings.** At origination:

```
Dr  Loans and advances — principal                 200 000.00
    Cr  Customer account (disbursement)                        200 000.00
Dr  Customer account (fee collected)                 2 000.00
    Cr  Loans and advances — deferred fee                        2 000.00
Dr  Loans and advances — deferred cost                 500.00
    Cr  Cash / accrued expense                                     500.00
                                    → gross carrying amount 198 500.00
Dr  Impairment charge (P&L)                          1 019.06     # day-1 12-month ECL
    Cr  Loss allowance (contra-asset)                            1 019.06
```

The EIR **period** here is monthly and the **posting cadence is daily (B10)** — two different things,
and conflating them is the defect this worked example is most often copied into. The period arithmetic
is at the EIR on the gross carrying amount: 1 044.35 in month 1, of which 1 000.00 is contractual
interest and 44.35 is fee/cost amortisation. That figure is then pro-rated across the days of the
period on the product's day-count basis — 30/360 on this loan — and posted daily, with the residue
allocated so the daily postings sum exactly to the period figure (`finance-expert` M5): month 1 posts
as **25 × 34.81 + 5 × 34.82 = 1 044.35**, thirty postings, not one on the last day. Post them as one
interest-income line with a sub-analysis, not as two revenue types.

At month 12, on the Stage 1 → Stage 2 transfer:

```
Dr  Impairment charge (P&L)                          2 516.67
    Cr  Loss allowance                                           2 516.67
```

No change to the gross carrying amount. No change to how interest is recognised. **Staging is a
reportable attribute change, not a measurement basis change** — until Stage 3.

At month 24 the borrower defaults. Gross carrying amount 126 506.30. Best estimate of recoveries:
60 000 in 18 months and 25 000 in 30 months from a property sale, net of costs to sell, discounted at
the **original** EIR → present value **75 950.77**, so the specific allowance is **50 555.53** and the
Stage 2 → Stage 3 charge is **45 518.64**.

```
Dr  Impairment charge (P&L)                         45 518.64
    Cr  Loss allowance                                          45 518.64
```

From month 25, interest is recognised on the **net** carrying amount: 75 950.77 × EIR = **399.59** per
monthly EIR period, against 665.58 if it were still computed on gross. Most core systems cannot switch
the accrual base, so the standard implementation keeps the gross accrual and posts an offsetting
suppression of **265.99** per period.

That last figure is the point. Computed independently, allowance × EIR rounds to 265.98, and
665.58 − 265.98 = 399.60 — a cent more than the 399.59 the standard requires you to recognise.
Three legs each rounded to the nearest cent do not reconcile; one of them has to be the balancing
figure. **The recognised interest is fixed by the standard, so the suppression is the plug**:
665.58 − 399.59 = 265.99. Declare that rule once in the product definition and apply it everywhere
(`finance-expert` M5 — allocation preserves the total), or your interest income and your allowance
unwind will disagree by a cent per loan per period, which reconciles to nothing at portfolio scale.

Both legs post daily on the same day-count and the same total-preserving allocation as above (B10) —
the gross accrual as 12 × 22.18 + 18 × 22.19 = 665.58, the suppression as 11 × 8.86 + 19 × 8.87 =
265.99 — because a month-end suppression against a daily gross accrual leaves interest income
overstated on every day of the month but the last. That is
acceptable — provided the two lines net to 399.59 in the interest-income disclosure and the
suppression account reconciles to the allowance unwind. If it does not, your interest income is
overstated and your FINREP interest line is wrong (B3).

### 8.4 Forward-looking scenarios and their weighting

IFRS 9 requires an unbiased, probability-weighted amount determined by evaluating a range of possible
outcomes, reflecting the time value of money and reasonable and supportable information about past
events, current conditions and forecasts. In practice:

- **Scenarios are a governed model input (B5)**: named owner, macroeconomic paths (GDP, unemployment,
  house prices, policy rate, sector-specific drivers), a documented derivation of the weights, and a
  challenge process.
- **Weights are a judgement, and the judgement must be dated.** Changing weights between quarters
  moves the P&L directly; a weight change with no minuted rationale is an audit finding waiting to
  happen.
- **The non-linearity is the reason for the requirement.** The gap in §8.3 (45%) exists because ECL is
  convex in PD and LGD. If a bank produces the same answer with one scenario, either its portfolio is
  genuinely linear over the scenario range or its downside is not severe enough.
- **Scenario paths must be consistent with the ones used in stress testing and ICAAP** — different
  severities for the same named scenario in two documents is a governance finding, not a modelling
  choice. See `capital-and-regulation.md`.

### 8.5 Post-model adjustments and overlays

A PMA is a manual addition to (or subtraction from) modelled ECL for a risk the model cannot capture
— a novel event, a known data defect, a model limitation. Supervisors distrust them for good reasons:

- They are **P&L-shaped**. An overlay is a number a human chose, in a quarter with a result to manage.
- They **persist**. Overlays created for one event are still there three cycles later, repurposed.
- They are **unmodelled**, so they cannot be back-tested, cannot be allocated to exposures, and
  therefore cannot be staged, cannot be reported by segment, and break the ECL-to-FINREP breakdown.

The minimum discipline, which is what an examiner will ask you to produce:

| Requirement                                                                               | Artifact                                  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------- |
| Every overlay has an **owner, a written rationale and a quantification methodology**      | Overlay register entry                    |
| Every overlay has an **expiry or a defined release trigger**                              | The same entry, with a date               |
| Every overlay is **allocated to exposures** at the level needed for staging and reporting | An allocation table, not a single journal |
| Every overlay is **approved at a level proportionate to its size**                        | Committee minute                          |
| Overlays are **aged and reported** — how many, how old, how large as a % of total ECL     | A standing management-information pack    |
| Overlays for **data defects** have a remediation plan with a date                         | Linked issue in the data-quality register |

An overlay that is a single top-side journal with no allocation is a reconciliation break between the
model output and the posted provision by construction (§8.7).

### 8.6 CECL — the US contrast

|                             | IFRS 9                                                                       | CECL (ASC 326)                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Horizon                     | 12-month, then lifetime on SICR                                              | **Lifetime from day one**, for every asset                                                                                                                                                                                                                                                                                 |
| Staging                     | Three stages, transfers both ways                                            | **No stages.** There is no SICR concept and no 12-month bucket                                                                                                                                                                                                                                                             |
| Day-1 effect                | Small (12-month ECL)                                                         | Large — the full lifetime allowance is booked at origination, so growth itself creates a P&L charge                                                                                                                                                                                                                        |
| Forecast                    | Probability-weighted scenarios over the life                                 | A **reasonable and supportable forecast period**, then **reversion** to historical loss information — the reversion method and period are themselves policy choices                                                                                                                                                        |
| Interest on impaired assets | Net basis in Stage 3                                                         | Nonaccrual is a _regulatory_ concept from the call report instructions, not an ASC 326 one                                                                                                                                                                                                                                 |
| Modifications               | Modification accounting; forbearance is a separate reporting concept         | **ASU 2022-02 eliminated TDR recognition and measurement** for CECL adopters, replacing it with disclosures for modifications to borrowers experiencing financial difficulty, plus gross write-off vintage disclosures. The call-report instructions reflecting it were effective for the **31 December 2025** report date |
| Supervisory framework       | ECB/EBA, ICAAP, SREP                                                         | **Interagency Policy Statement on Allowances for Credit Losses (Revised April 2023)** — the April 2023 revision removed the TDR references following ASU 2022-02                                                                                                                                                           |
| Collateral-dependent assets | Cash-flow estimate, or fair value of collateral where recovery is through it | Practical expedient: fair value of collateral less costs to sell                                                                                                                                                                                                                                                           |
| Unfunded commitments        | ECL on the loan commitment                                                   | A **separate liability** for off-balance-sheet credit exposures that are not unconditionally cancellable                                                                                                                                                                                                                   |

For a group reporting under both, the reconciliation between IFRS 9 group ECL and US-subsidiary CECL
is a permanent bridge, not a one-off, and it is one of the harder items in a group's provision
disclosure.

### 8.7 The engineering consequences

| Requirement                                   | What it forces                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Data history**                              | Enough history to estimate lifetime PD/LGD/EAD across at least one full credit cycle, per segment, per product, with consistent definitions. A definition change (e.g. the move from "distressed restructuring" to "diminished financial obligation", §7.5) breaks the series and must be recorded as a break, not smoothed                          |
| **Reproducibility of a past provision (B18)** | Given a reporting date, you must be able to reproduce: the exposure population, each exposure's stage and _why_, the model version, the scenario set and weights, every input value, every overlay, and the resulting number — to the cent. That means storing model inputs and outputs, not just outputs, and versioning the reference data (B2)    |
| **Staging as a reportable attribute**         | Stage is stored per exposure per reporting date, with its trigger, and feeds FINREP F 04.04.1 / F 12 and the Pillar 3 credit-quality tables. It is not recomputed at reporting time from current data                                                                                                                                                |
| **Reconciliation to the ledger (B3)**         | The model produces an ECL number; the ledger holds a provision balance. They will differ — timing, overlays, exposures the model does not cover, FX, rounding. Every difference is an **explained bridge line**, owned, with a threshold above which it is investigated. "Model output = 412.6m, GL = 418.1m, difference immaterial" is not a bridge |
| **Movement analysis**                         | The provision movement must decompose into: new originations, derecognitions, stage transfers (each direction), model/assumption changes, scenario/weight changes, overlay movements, write-offs, unwind of discount, and FX. This decomposition is a disclosure requirement _and_ the only practical control over the model                         |

---

## 9. Non-performing exposures

### 9.1 Three definitions that are related and not identical

| Concept                           | Source            | Trigger                                                                               | Scope                                                                                           |
| --------------------------------- | ----------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Default**                       | CRR Art. 178      | >90 DPD on a material obligation, or unlikeliness to pay                              | Obligor-level for non-retail (contagion across all exposures); may be facility-level for retail |
| **Non-performing exposure (NPE)** | CRR Art. 47a      | >90 DPD, or unlikely to pay without collateral realisation, or defaulted, or impaired | Includes debt securities and off-balance-sheet items; drives FINREP and the backstop            |
| **Stage 3 / credit-impaired**     | IFRS 9 Appendix A | One or more events with a detrimental impact on estimated future cash flows           | Accounting measurement                                                                          |

Alignment is expected but not automatic, and the _differences_ are what get examined. A bank should be
able to produce, on demand, the population that is defaulted but not Stage 3, and Stage 3 but not
NPE, with a reason for each. If the answer is "they are the same by construction because we set them
from one flag", that is itself the finding — it means one of the three definitions is not being
applied.

### 9.2 Unlikeliness-to-pay criteria

These are the ones that do not depend on a counter, and therefore the ones that require judgement,
evidence and a workflow:

- The bank puts the exposure on **non-accrued status**.
- A **specific credit adjustment** is recognised reflecting a significant perceived decline in credit
  quality.
- The bank **sells the credit obligation at a material credit-related economic loss**.
- A **diminished financial obligation arising from a forbearance measure** — the CRR3 formulation,
  tested against the **1% NPV threshold** (§7.5).
- The obligor's **bankruptcy or similar protection** is filed for, or has occurred.

Each needs a case record with the trigger, the evidence, the assessor and the date. UTP identified by
a relationship manager in an email is not evidence; UTP identified by a triggered workflow with a
recorded assessment is.

### 9.3 Ratios and the supervisory apparatus

- **NPE ratio** = NPE gross carrying amount / total gross carrying amount of loans and advances. The
  EBA Guidelines on management of non-performing and forborne exposures require institutions with an
  NPE ratio **at or above 5%** to establish an NPE reduction strategy with targets and an operational
  plan, and to report on it.
- **Coverage ratio** = accumulated impairment on NPE / NPE gross carrying amount. Low coverage with
  high collateral reliance is the pattern supervisors probe, because it makes the provision a function
  of a valuation you control.
- Both are computed for FINREP and disclosed in Pillar 3 (now via the **EBA Pillar 3 Data Hub**, live
  since 28 January 2026 — see `regulatory-reporting.md`), which means the supervisor can diff your
  disclosure against your COREP/FINREP submission automatically.

### 9.4 Calendar provisioning / the prudential backstop

CRR Art. 47c requires a **CET1 deduction** for "insufficient coverage" of non-performing exposures,
computed against a time-based ladder from the date of NPE classification. Verified factors:

| Part of the exposure                                                                                   | Factor by year following NPE classification                                    |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| **Unsecured**                                                                                          | **0.35** during the third year; **1.00** from the first day of the fourth year |
| Secured by **other** eligible credit protection                                                        | 0.25 (year 4), 0.35 (5), 0.55 (6), 0.80 (7), **1.00** (8)                      |
| Secured by **immovable property**, or a residential loan guaranteed by an eligible protection provider | 0.25 (year 4), 0.35 (5), 0.55 (6), 0.70 (7), 0.80 (8), 0.85 (9), **1.00** (10) |

Art. 47c(6) allows the applicable factor to be held for one additional year where a first forbearance
measure is granted in the defined window. Read the article as in force — CRR3 has been amending around
this area and the ladder is dated reference data (B2).

Worked, continuing §8.3. At the point of NPE classification the gross carrying amount is 126 506.30,
of which the secured part after eligible-collateral valuation and haircut is 70 000.00, leaving an
unsecured part of **56 506.30**. The accounting allowance of 50 555.53 allocated pro rata gives
**22 581.53** against the unsecured part.

| Year after NPE classification | Factor | Required coverage on the unsecured part | Allowance allocated | **CET1 deduction** |
| ----------------------------- | ------ | --------------------------------------- | ------------------- | ------------------ |
| Year 3                        | 0.35   | 19 777.21                               | 22 581.53           | **0.00**           |
| Year 4                        | 1.00   | 56 506.30                               | 22 581.53           | **33 924.77**      |

The step from 0 to 33 924.77 in one year, with no change in the borrower, is the mechanism working as
intended: it prices the passage of time. Engineering consequence — **the NPE classification date is a
capital-relevant field with a four-to-ten-year memory** and must survive every migration, every
restructure and every system replacement (B1). Losing it is not a data-quality issue; it is a capital
misstatement. Note also that the ECB's supervisory expectations for NPEs (the 2018 Addendum to the NPL
Guidance) sit alongside the Pillar 1 backstop; check the current SSM position rather than assuming the
Pillar 1 ladder is the whole picture.

### 9.5 Disposal

A sale of NPE is a derecognition event, and it is the point at which every optimistic assumption in
the provision is priced by a third party.

- **Derecognition test first.** If the bank retains significant risks and rewards (deferred
  consideration linked to collections, first-loss retention, a servicing obligation with recourse),
  the assets may stay on balance sheet.
- **The loss on sale is the difference between the net carrying amount and the consideration**, and it
  posts through impairment, not through other income.
- **A sale at a material credit-related economic loss is itself a UTP indicator** for any _retained_
  exposures to the same obligor.
- **Reporting.** The sale must be visible in the NPE movement analysis as a distinct line, not netted
  into write-offs. Buyers and servicers in the EU are regulated under the Credit Servicers and Credit
  Purchasers Directive, and the transferring institution has continuing obligations, including data
  provision on standardised NPL transaction templates.
- **The gap between the sale price and the pre-sale carrying amount is a back-test of the LGD model**
  — and should be reported to the model owner as one.

---

## 10. Write-off and recovery

### 10.1 The decision

IFRS 9 5.4.4: a gross carrying amount is written off when there is **no reasonable expectation of
recovering** it, in whole or in part. This is an _accounting_ derecognition. In most jurisdictions it
does **not** extinguish the legal claim, and the bank may continue to pursue it.

| Question                      | Answer that must be documented                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is the policy trigger?   | Objective criteria (enforcement exhausted, bankruptcy discharged, uneconomic to pursue, DPD threshold for unsecured retail) **plus** the judgement overlay |
| Who approves?                 | Authority matrix by amount, with separation of duties (M11) — the officer who approved the loan cannot approve its write-off                               |
| Is there a partial write-off? | Yes, and it must be supported: the written-off part is the part with no reasonable expectation, not a round number                                         |
| What is retained?             | The customer record, the balance owed, the enforceability status, the limitation date                                                                      |

### 10.2 The postings

```
Write-off, fully provided:
Dr  Loss allowance                                  X
    Cr  Loans and advances — gross carrying amount           X          # no P&L effect

Write-off, under-provided (the allowance was too small):
Dr  Loss allowance                                  X
Dr  Impairment charge (P&L)                         Y                   # top-up at write-off
    Cr  Loans and advances — gross carrying amount           X + Y

Recovery after write-off:
Dr  Cash / customer account                         R
    Cr  Impairment charge (P&L) — recoveries                 R          # credit to impairment
```

Three rules:

- **A write-off with a large P&L top-up is a provisioning failure, and the size of the top-up is a
  standing metric.** If write-offs routinely exceed the allowance carried, the LGD model is optimistic
  and the back-test (§13.3) should already have said so.
- **Recoveries credit impairment, not other income.** Putting them in other income flatters the cost
  of risk and breaks the FINREP impairment line.
- **A written-off exposure that is still legally enforceable must remain on a subsidiary record** with
  its balance, its limitation date and its enforcement status. This is memorandum accounting, and it
  is the thing that most often disappears in a core migration (`core-banking.md`).

### 10.3 Statute of limitations

| Jurisdiction    | Period                                                                                                                                              | Restart                                                                                                                                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| England & Wales | **6 years** for a simple contract debt (Limitation Act 1980 s.5); **12 years** for the principal sum secured by mortgage, 6 for the interest (s.20) | Written acknowledgment or part payment restarts the clock (ss.29–30) — which means **accepting a token payment from a customer can revive a statute-barred debt**, a fact that must be in the collections system's logic, not in a training deck |
| Scotland        | 5 years (prescription), with its own rules                                                                                                          | Differs from England & Wales — do not treat "UK" as one jurisdiction                                                                                                                                                                             |
| US              | **State-specific**, commonly 3–6 years; the applicable state and the choice-of-law clause both matter                                               | Partial payment or written acknowledgment revives the debt in many states; **Reg F §1006.26 prohibits suing or threatening to sue on a time-barred debt** regardless                                                                             |
| EU              | National civil codes; no harmonisation                                                                                                              | Varies from 3 to 30 years depending on the claim                                                                                                                                                                                                 |

The limitation date is a **computed, stored field per debt**, with the jurisdiction and the events that
affected it. A collections platform that cannot say whether a debt is time-barred cannot lawfully be
pointed at it in the US.

### 10.4 Reporting

Write-offs appear in the impairment movement analysis, in the NPE movement, in FINREP, and — under
ASU 2022-02 in the US — as **gross write-offs by vintage** in the credit-quality disclosures. Because
they are disclosed by origination year, a write-off applied to the wrong vintage is a disclosure
error. The origination year is another field that must survive migration (B1).

---

## 11. Collateral and credit risk mitigation

Credit risk mitigation is worth capital only when the data supports it. Detail on the capital
treatment is in `capital-and-regulation.md`; what follows is what lending systems must produce.

| Requirement               | What must exist                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Legal certainty**       | The security is legally effective and enforceable in the relevant jurisdiction, with a documented legal opinion for the class. Perfection status is a field, and an unperfected charge is not eligible                                                                                                                                                                                                                      |
| **Valuation**             | An independent valuation at origination, by a qualified valuer, with the method recorded (full inspection, drive-by, desktop, automated valuation model). An AVM's confidence interval and hit rate are model attributes and are governed (B5)                                                                                                                                                                              |
| **Revaluation frequency** | Monitored regularly, with a full revaluation triggered by a decline indicator or when the exposure is significant. **CRR3 changed both the monitoring requirements and the treatment of the property value — including constraints on recognising increases above the value at origination.** Read Art. 208 and Art. 229 as in force; the frequencies and the value cap are dated reference data (B2), not folklore         |
| **Haircuts**              | Volatility adjustments for financial collateral (supervisory or own-estimate); property is handled through LTV bands and the value cap rather than a haircut. Currency mismatch and maturity mismatch each carry their own adjustment                                                                                                                                                                                       |
| **Allocation**            | Which collateral secures which exposure, in what amount, at what seniority — the `protection_allocation` entity of §2.2. Over-collateralisation on one exposure does not help another unless the security documents say so                                                                                                                                                                                                  |
| **Guarantees**            | Unfunded protection produces a **substitution effect**: the guaranteed portion takes the guarantor's risk weight. That requires the guarantor to be an eligible protection provider, the guarantee to be direct, explicit, irrevocable and unconditional, and the _guarantor's_ rating and exposure to be maintained — so a guarantee creates a new exposure to the guarantor for concentration and large-exposure purposes |

**The data quality that decides whether the mitigation counts.** In practice, capital relief is lost
to the same six fields, every time: missing or stale valuation date; missing valuation method; missing
or unverifiable perfection/registration reference; missing property address or type preventing the
correct exposure class; missing guarantor identifier preventing the substitution; and an allocation
that does not sum to the collateral's value. Build the eligibility test as a **first-class,
per-exposure, per-reporting-date computation with a reason code when it fails**, and report the
capital forgone. A bank that cannot quantify the relief it is losing to data quality has no case for
funding the fix.

---

## 12. Specialist lending — only where the mechanics differ

### 12.1 Mortgages

- **LTV is a live, computed field**, not an origination fact: current balance over current property
  value. It drives the capital treatment, the product transfer eligibility, the ERC and the
  affordability reassessment. CRR3 distinguishes non-IPRE from income-producing real estate and keys
  the treatment to LTV bands against a constrained `property value`; read Art. 124–126 as in force.
- **Offset** keeps the deposit as a deposit. It reduces interest, not the loan. It has consequences in
  deposit insurance, LCR outflow classification and NSFR that netting would hide
  (`balance-sheet-alm.md`).
- **Product transfer / rate switch** at the end of a fixed period is the highest-volume servicing
  event in a retail bank. It is a modification (§5.2), it is _not_ forbearance if the customer is not
  in difficulty, and under UK rules it can proceed on a modified affordability basis.
- **UK conduct, verified position.** The FCA's Mortgage Rule Review produced **PS25/11 (October 2025)**
  — permitting a modified affordability assessment where remortgaging to a more affordable product,
  allowing term reductions without a full affordability assessment, and clarifying when a conversation
  becomes regulated advice. These are _permissive_ changes, not mandates. **CP26/18** continues the
  review for first-time buyers and underserved consumers. MCOB 11 (responsible lending), MCOB 13
  (arrears and repossessions) and the Consumer Duty remain the frame.

### 12.2 SME lending and covenant monitoring

A covenant is a **scheduled test with a defined data source, a cure period and a consequence**. Build
it as such:

```python
@dataclass(frozen=True, slots=True)
class CovenantTest:
    covenant_id: str; facility_id: str
    definition_ref: str          # the contractual definition, versioned
    test_date: date
    data_source: str             # audited accounts, management accounts, borrower certificate
    received_at: datetime | None # a missing certificate is itself a breach
    computed_value: Decimal | None
    threshold: Decimal
    result: str                  # pass | breach | waived | not_tested
    cure_period_ends: date | None
    consequence: str             # margin ratchet | event of default | information undertaking
```

Two failure modes. **The unmonitored covenant**: no certificate arrives, nobody notices, and the bank
discovers at default that it held an unexercised right for two years — which is an unlikeliness-to-pay
signal it failed to see. **The perpetually waived covenant**: repeated waivers with no credit
assessment, which is forbearance in substance and should be flagged as such. Covenant breach is a
qualitative SICR trigger (§8.2) and belongs in the staging logic, not only in the relationship
manager's inbox.

### 12.3 Revolving credit and undrawn commitments

An undrawn commitment is an exposure before any money moves. Three consequences:

- **Capital.** A credit conversion factor converts the undrawn amount to an exposure. Under CRR3
  off-balance-sheet items are allocated to buckets in Annex I with distinct conversion factors,
  including a non-zero factor for **unconditionally cancellable commitments** — the CCF for UCCs is no
  longer nil. The EBA published **final RTS on the allocation of off-balance-sheet items and on the
  factors that constrain an institution's ability to cancel a UCC on 18 August 2025** (Art. 111(8)
  mandate): allocation turns on financial covenants, non-credit-related conditions and obligor
  optionality, and the constraining factors named are **risk-management processes, commercial
  considerations, reputational risk and litigation risk**. Verify the current Annex I bucket
  percentages against the regulation as in force. Practical consequence: **a facility your credit
  policy will not actually cancel is not unconditionally cancellable**, whatever the contract says,
  and your CCF assignment must be defensible against your own collections and forbearance behaviour.
- **IFRS 9.** ECL applies to the undrawn commitment. For revolving facilities where the drawn and
  undrawn components cannot be separately managed — credit cards being the standard case — IFRS 9
  B5.5.39 permits measurement over the **behavioural** life rather than the contractual notice period.
  That behavioural life is a governed assumption (B5) with a multi-regime data window, and it is one
  of the largest single judgements in a card book's ECL.
- **Utilisation is itself a risk signal.** A ramp in utilisation towards the limit before a default is
  the classic pattern, and it is both a SICR trigger and an EAD driver.

### 12.4 Asset finance

Hire purchase, finance lease, conditional sale and operating lease share an amortisation engine and
differ in ownership, accounting and remedies. The bank-side differences that matter: the asset is
usually **titled to the lender**, so repossession is a different legal route (and in the UK, protected
goods provisions under CCA 1974 ss.90–91 require a court order after one third has been paid);
residual value is a **separate risk** with its own model and its own back-test; and IFRS 16 classifies
the lessor side into finance and operating leases with different measurement. Balloon payments create
a terminal concentration that behaves like a bullet maturity in ALM terms.

---

## 13. Testing and controls

### 13.1 Schedule regression against a historical loan book

The highest-value test in a lending platform. Take a stratified sample from the live book — every
product, every rate basis, every day-count, loans with payment holidays, capitalised arrears, term
changes, overpayments and part redemptions — and replay each one from origination to today through the
new engine. Assert to the **minor unit** on: every instalment, every interest accrual, the balance at
every month end, the EIR, the redemption figure at three arbitrary dates, and the terminal payment.

A single-cent difference is a finding, not noise: it is either a rounding-rule divergence that will
recur on every loan, or a day-count difference that will show up in a customer complaint. This test is
the concrete form of B9 and it is the acceptance gate for any core migration
(`core-banking.md`, `assets/CORE-MIGRATION-PLAN.template.md`).

### 13.2 Staging reproducibility

Pick a past reporting date. Re-run staging from stored inputs and reference data as of that date.
Assert that **every exposure lands in the same stage, for the same reason**. Then assert that the
number of exposures whose stage changes when you re-run with _today's_ model is reported as a
known, quantified effect — because it will not be zero, and the difference between "we know it is
1 847 exposures and here is the bridge" and "it does not reproduce" is the difference between a clean
opinion and a finding (B18).

### 13.3 Provision back-testing

| Test                       | Question                                                                                  | Failure signal                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| PD back-test               | Do realised default rates fall within the predicted intervals, per grade, per segment?    | Systematic under-prediction in one segment                                       |
| LGD back-test              | Do realised recoveries match modelled LGD, per collateral type, discounted consistently?  | Write-off top-ups (§10.2) exceeding the allowance carried                        |
| EAD/CCF back-test          | Do observed drawdowns before default match the CCF assumed?                               | Revolving facilities drawn to the limit pre-default                              |
| Stage-transition back-test | Do Stage 2 exposures default at a higher rate than Stage 1, and by the expected multiple? | Stage 2 defaulting at the Stage 1 rate means SICR is firing on noise             |
| Overlay back-test          | Did the risk the overlay was created for materialise?                                     | Overlays released with no loss — record it, and use it to calibrate the next one |

### 13.4 The arrears state-machine test set

Property-based tests over the transition table of §1, plus a fixed corpus of adversarial cases:

- Partial payment mid-arrears (§7.1) — assert DPD does **not** reset.
- Payment reversal after a cure — assert the exposure returns to the prior state with the prior DPD,
  not to zero.
- Forbearance granted, then a second forbearance inside the probation — assert probation restarts.
- Cure attempted before the probation period expires — assert rejection.
- Backdated payment received after a month-end close — assert it is recognised on its effective date
  and produces a restatement path, not a silent adjustment (M10, B18).
- Write-off followed by a recovery — assert the recovery credits impairment and does **not** resurrect
  the exposure to performing.
- Leap-day and month-end due dates (29th, 30th, 31st) across February — assert the DPD count and the
  instalment date roll rule.
- A customer with two arrangements under one facility, one in arrears — assert obligor-level default
  contagion applies where the framework requires it.

### 13.5 Sub-ledger to general ledger reconciliation

Daily, automated, with owned breaks (M9):

| Reconciliation                            | Assertion                                                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| Sum of arrangement gross carrying amounts | = GL loans and advances gross balance, per product, per currency, per legal entity |
| Sum of loss allowances                    | = GL allowance balance, per stage                                                  |
| Sum of daily interest accruals            | = GL interest income for the day (B10)                                             |
| Undrawn commitment total                  | = the off-balance-sheet memorandum balance feeding the CCF calculation             |
| Written-off memorandum balances           | = the subsidiary record, reconciled to recoveries received                         |
| Stage population counts and balances      | = the figures submitted in FINREP for the reference date (B3)                      |

Breaks are aged, owned and escalated. A break that is written off to a suspense account is a
reconciliation that has stopped working.

---
