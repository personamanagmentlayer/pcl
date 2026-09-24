# Bank service specification — `<Harbour Savings — EUR instant-access retail deposit>`

> Copy to `BANK-SERVICE-SPEC.md`. One spec per **institution, product line, portfolio or platform
> component** — not one per microservice. A `<bracket>` still in place at review is an open question
> and belongs in §8 with an owner and a date, never left blank and never deleted.
>
> **Order is not decorative.** §1 is what an examiner reads first. §2 is signed by treasury and §4 by
> the reporting owner **before build starts**, not before launch. Do not write §3 until §1.3 names an
> owner for every regime.
>
> Money arithmetic, the ledger contract, idempotency and reconciliation mechanics belong to
> `finance-expert` (M1–M20) and to `finance-expert/assets/FINANCIAL-SYSTEM-SPEC.template.md`. Cite
> them; do not restate them.
>
> **Every date, rate, threshold and phase-in factor here is reference data (B2), not prose.** Name
> the parameter set it lives in and its owner, and confirm the current rule text before building to
> it; this domain moved materially in 2025–2026.

| Field                                              | Value                                                                                        |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Service / product line                             | `<Harbour Savings — EUR instant-access retail deposit, own-brand, direct channel>`           |
| Legal entity and licence                           | `<Harbour Bank Europe SA (LU), credit institution, ECB-supervised significant institution>`  |
| Engineering owner                                  | `<R. Okonkwo, Deposits Platform>`                                                            |
| Risk owner (second line)                           | `<A. Behnke, Head of Non-Financial Risk>`                                                    |
| Finance / treasury owner                           | `<M. Duarte, Head of ALM>`                                                                   |
| Reporting owner                                    | `<J. Farrow, Head of Regulatory Reporting>`                                                  |
| Approver (signs this spec)                         | `<S. Whitfield, CFO>`                                                                        |
| Accountable person (regulated designation, if any) | `<S. Whitfield — SMF2 equivalent / fit-and-proper notified>`                                 |
| Version                                            | `<1.2>`                                                                                      |
| Status                                             | `<draft \| in review \| approved \| superseded by …>`                                        |
| Date                                               | `<2026-09-10>`                                                                               |
| Supersedes                                         | `<v1.1 — added the tiered rate structure and the notice variant>`                            |
| Supervisory notification required?                 | `<No — product is within the approved deposit strategy. Yes/No is a decision, not a blank.>` |

---

## 1. Framing

_The ten questions from the skill's §2. Answer all ten before a schema, a parameter table or a
Jira epic exists. "The team will decide" is an §8 entry with a name and a date against it. If nobody
in the organisation can answer one of these, that is your first finding and it goes in §8 marked as
blocking._

### 1.1 What is the licence, and what does it permit?

_Name the entity, the permission and the specific activity this work relies on. A bad answer names
the group ("we're a bank") when the activity sits in a subsidiary with narrower permissions, or
assumes a passport that was never notified for this product type._

**Answer:** `<Harbour Bank Europe SA holds a full credit-institution licence (CSSF, ECB-supervised).
Deposit-taking from EU retail consumers is within permission. Distribution into <DE, NL, IE> relies
on freedom-of-services notifications filed <ref>; <ES> is NOT notified and is excluded at
onboarding by a hard rule, not by marketing choice. No third-party licence is relied upon.>`

### 1.2 Whose ledger is the record — and could you reconstruct it alone?

_State how you would establish who is owed what if the counterparty, vendor or middleware provider
stopped answering the phone tomorrow (B1). A bad answer is "we get a daily file from the partner",
with no statement of what you could produce on the day the file stops arriving. Name the
reconstruction format and the elapsed time. See `references/bank-partnership-baas.md`._

| System                        | Holds                                      | Authoritative for       | Reconciled to               | Reconstructible unaided? |
| ----------------------------- | ------------------------------------------ | ----------------------- | --------------------------- | ------------------------ |
| `<Harbour core (Vault Core)>` | `<Accounts, postings, balances, accruals>` | `<Customer liability>`  | `<GL daily>`                | `<Yes — source>`         |
| `<GL (SAP)>`                  | `<Statutory books>`                        | `<Statutory reporting>` | `<Daily journal from core>` | `<Yes — downstream>`     |

**Decision:** `<The Harbour core is the sub-ledger of record for all customer liabilities (B1,
finance-expert M1). No partner holds a monetary sub-ledger. A single-customer-view extract in the
resolution authority's format is producible for any past close of business within <24h>; last test
<2026-06-30>, elapsed <5h12m>, evidence `<ref>`.>`

### 1.3 Which regimes apply, and who owns each obligation by name?

_One named owner per regime, or the regime has no owner. A bad answer lists acronyms with no
obligation attached, or writes "Compliance" in the owner column. The concrete obligation column is
what §3 is built from._

| Regime                                    | Applies because                                        | Concrete obligation created here                                                                   | Owner (named)             |
| ----------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------- |
| `<Prudential (CRR/CRD as transposed)>`    | `<Deposit liability, capital and liquidity treatment>` | `<LCR outflow classification per deposit category; NSFR ASF factor; leverage exposure>`            | `<M. Duarte, ALM>`        |
| `<Deposit guarantee scheme>`              | `<Covered retail deposits>`                            | `<SCV file production and DGS contribution base>`                                                  | `<J. Farrow, Reporting>`  |
| `<Consumer conduct / distance marketing>` | `<Retail, direct channel>`                             | `<Pre-contractual disclosure, rate-change notice, statement delivery>`                             | `<L. Marchetti, Conduct>` |
| `<AML/CTF>`                               | `<New customer relationships>`                         | `<CDD at onboarding, periodic review, screening of the book (B12)>`                                | `<P. Adeyemi, MLRO>`      |
| `<Operational resilience (DORA)>`         | `<Credit institution in scope>`                        | `<Incident classification and notification clocks, register of information entries, exit testing>` | `<A. Behnke, NFR>`        |
| `<Statistical reporting>`                 | `<Deposit balances by counterparty sector>`            | `<Balance-sheet items return; residency and sector tagging at account level>`                      | `<J. Farrow, Reporting>`  |

### 1.4 What is the shape of the balance sheet — and what does this do to it?

_Deposit mix and stickiness, insured versus uninsured share, asset tenor and repricing profile,
funding concentration, encumbrance. A bad answer describes the product in isolation without stating
what it displaces. Quantify the intended and the plausible-adverse case._

**Answer:** `<Target <EUR 1.2bn> in 24 months, ~<92%> DGS-covered, average balance <EUR 14,000>,
top-20 concentration <<0.4%>. Contractually overnight; behaviourally <65%> core / <35%> non-core
(B5, model `<NMD-EUR-2026.1>`). Cannibalises ~<30%> of current-account balances, so the funding
benefit is net <EUR 840m>, not <EUR 1.2bn>, and the plan is stated net. Assets funded: <mortgage
book, 4.1y average repricing>. Encumbrance unchanged. Plausible-adverse: rate-chasing outflow of
<40%> of non-core in <30 days> on a <100bp> competitor move — see §2.>`

### 1.5 What are the important business services, and what is the impact tolerance for each?

_In time **and** in customers, value and market impact (B16). A bad answer expresses tolerance only
in hours — a named supervisory weakness. A tolerance nobody has tested to breach is an assertion._

| Important business service                              | Tolerance (time)   | Tolerance (customers)                   | Tolerance (value)                             | Last tested to breach                                                                     |
| ------------------------------------------------------- | ------------------ | --------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `<Access to funds (withdrawal to a nominated account)>` | `<4h>`             | `<≤2,000 customers unable to withdraw>` | `<≤EUR 5m of instructed withdrawals delayed>` | `<2026-05-14, severe-but-plausible scenario, breached at 5h10m — remediation R-2026-081>` |
| `<Balance and transaction visibility>`                  | `<8h>`             | `<≤25,000>`                             | `<n/a>`                                       | `<2026-05-14, held>`                                                                      |
| `<Interest accrual and posting>`                        | `<1 business day>` | `<all>`                                 | `<accrual backlog ≤1 day>`                    | `<not yet tested — §8-3>`                                                                 |

### 1.6 Where does product behaviour live today?

_A parameterised product factory, versioned product code, or — the common and expensive answer —
implicitly, in a core nobody can read (B9). "In the core" is not an answer: name the artifact, its
version store, and who can change it without a release._

**Answer:** `<Versioned product contracts executed by the ledger, one per version, in
`<repo>/products/`, released through the standard change pipeline. The authoritative human-readable
definition is `PRODUCT-SAV-EUR-INSTANT-01.md`, instantiated from
`assets/PRODUCT-DEFINITION.template.md` (B9). Two behaviours are NOT yet in it — <the legacy
bonus-rate carve-over> and <the closure interest rule> — and are §8 items. Accrual behaviour cannot
change without a code review; rate values are reference data changed by <Treasury Ops> under
four-eyes (B2).>`

### 1.7 What is the reporting calendar and its critical path?

_Which submissions, which reference dates, which upstream data is late, and what happens when it is
(B18). A bad answer lists returns without naming the latest-arriving input on the path._

| Submission                                  | Reference date              | Internal deadline       | Latest-arriving input                  | What happens when it is late                                                                               |
| ------------------------------------------- | --------------------------- | ----------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `<Prudential own funds / liquidity return>` | `<quarter-end>`             | `<RD+18 business days>` | `<Behavioural model refresh, RD+9>`    | `<Prior-period assumption applied and flagged in §4.3 lineage; a late change becomes a restatement (B18)>` |
| `<Statistical balance-sheet return>`        | `<month-end>`               | `<RD+7 business days>`  | `<Sector reclassification file, RD+4>` | `<Submit with unclassified bucket; resubmit within the correction window>`                                 |
| `<DGS single customer view>`                | `<on demand / annual test>` | `<per scheme rules>`    | `<Address and residency refresh>`      | `<Blocking — this is B1, not a report>`                                                                    |

### 1.8 Which third parties could not be replaced inside the impact tolerance?

_Name them; that list is your concentration risk whatever the register says (B15). A bad answer
copies the procurement vendor list. Include subcontractors supporting the critical function, and
state the measured elapsed time of the last exit rehearsal — not whether a plan exists._

| Third party                                  | Supports                               | Substitutable inside tolerance? | Last exit rehearsal                             | Measured elapsed time                            |
| -------------------------------------------- | -------------------------------------- | ------------------------------- | ----------------------------------------------- | ------------------------------------------------ |
| `<Core platform vendor (SaaS)>`              | `<Ledger, accrual, product execution>` | `<No>`                          | `<Data-extract rehearsal 2026-03-11 (partial)>` | `<Extract 9h; full stand-up untested — §8-1>`    |
| `<Cloud provider (designated CTP in-scope)>` | `<All compute>`                        | `<No>`                          | `<Region-failover 2026-06-02>`                  | `<2h47m within region; cross-provider untested>` |
| `<Sanctions list data provider>`             | `<Screening reference data (B12)>`     | `<Yes — secondary contracted>`  | `<2026-04-20 cutover test>`                     | `<3h20m>`                                        |

**Designation note:** `<Cloud provider is a designated critical third party in <jurisdiction>.
Designation adds obligations to us; it does not move the risk (B15, B16).>`

### 1.9 What is the supervisory posture?

_Open findings, agreed remediation dates, SREP or exam outcomes, any consent order or enforcement
history, and any commitment this work touches. A bad answer says "good relationship". Work that
ignores an open finding gets overtaken by it._

**Answer:** `<Two open findings touch this work: F-2025-14 (liquidity-reporting lineage, committed
<2026-12-31>) and F-2026-03 (behavioural model back-testing evidence, committed <2027-03-31>). This
product's LCR classification uses the same lineage as F-2025-14, so launching before remediation
extends the finding's population. Decision: <launch, with the new lineage built to the target design
so it does not enlarge the gap — agreed with the JST on <date>>. No enforcement action
outstanding.>`

### 1.10 Who is accountable, by name?

_Not a team, not a function. In some jurisdictions this is a regulated designation with personal
consequence and the document should read that way. A bad answer is "Product Owner: Deposits Squad"._

| Accountability                               | Name                       | Basis                                                 |
| -------------------------------------------- | -------------------------- | ----------------------------------------------------- |
| `<Overall for this service>`                 | `<S. Whitfield, CFO>`      | `<Senior-manager designation / board delegation ref>` |
| `<Balance-sheet and liquidity consequence>`  | `<M. Duarte, Head of ALM>` | `<ALCO mandate>`                                      |
| `<Regulatory reporting figures>`             | `<J. Farrow>`              | `<Reporting policy §3>`                               |
| `<Financial-crime programme>`                | `<P. Adeyemi, MLRO>`       | `<Regulated designation>`                             |
| `<Operational resilience and third parties>` | `<A. Behnke>`              | `<Resilience policy §2>`                              |
| `<Model risk for any decisioning model>`     | `<K. Nwosu, Model Risk>`   | `<Model policy §4>`                                   |

---

## 2. Balance-sheet and capital consequence

_Completed and signed by treasury **before build**, not before launch. A bad answer states the
product's own numbers and omits the effect on the existing book. Every parameter used here is dated
reference data (B2) — state the parameter set version you ran against._

**Parameter set applied:** `<prudential-params v2026.2, as-of 2026-07-01, owner M. Duarte>`

### 2.1 Repricing and earnings effect

| Measure                                            | Before     | After                           | Delta      | Limit                                                               | Within appetite?              |
| -------------------------------------------------- | ---------- | ------------------------------- | ---------- | ------------------------------------------------------------------- | ----------------------------- |
| `<1y repricing gap (EUR m)>`                       | `<-1,420>` | `<-2,050>`                      | `<-630>`   | `<-2,500>`                                                          | `<Yes>`                       |
| `<ΔNII, +200bp, 12m (EUR m)>`                      | `<+38>`    | `<+21>`                         | `<-17>`    | `<board limit -25>`                                                 | `<Yes>`                       |
| `<ΔEVE, prescribed shocks, worst case (% Tier 1)>` | `<-8.2%>`  | `<-9.6%>`                       | `<-1.4pp>` | `<supervisory outlier test: EVE -15% of Tier 1; NII -5% of Tier 1>` | `<Yes — headroom 5.4pp>`      |
| `<Deposit beta assumed>`                           | `<n/a>`    | `<0.62 (model NMD-EUR-2026.1)>` | `<n/a>`    | `<B5 governance>`                                                   | `<Model approved 2026-04-17>` |

**Shock methodology note:** `<The prescribed interest-rate shock magnitudes and the near-zero-rate
methodology were recalibrated with effect from 1 Jan 2026. Confirm the version in the parameter set
before quoting any ΔEVE figure; the recalibration is a code change, not a table refresh (B2).>`

### 2.2 Liquidity classification

_State the classification per deposit sub-population and what evidences it. A bad answer applies one
outflow rate to the whole product. No jurisdiction has recalibrated the published outflow rates
since 2023 — supervisory pressure sits in the ILAAP/SREP conversation, not in a new number._

| Sub-population                                  | Basis for classification | Outflow rate applied  | Evidence for the classification                           | ASF factor (NSFR)     |
| ----------------------------------------------- | ------------------------ | --------------------- | --------------------------------------------------------- | --------------------- |
| `<Covered, transactional relationship>`         | `<Stable retail>`        | `<per parameter set>` | `<DGS coverage flag + relationship test, `<query ref>`>`  | `<per parameter set>` |
| `<Covered, rate-driven, no other relationship>` | `<Less stable retail>`   | `<per parameter set>` | `<Acquisition channel + rate sensitivity, `<query ref>`>` | `<per parameter set>` |
| `<Uncovered (above coverage limit)>`            | `<Higher outflow>`       | `<per parameter set>` | `<Balance above limit at each COB>`                       | `<per parameter set>` |

**Intraday consequence (B7):** `<Instant-rail withdrawal means the position is tracked per legal
entity, per currency and per settlement system at intraday granularity. Peak intraday outflow
assumption <EUR 45m> in any 60-minute window; the day no longer closes for this product. Monitoring
`<dashboard ref>`, alert at <60%> of the intraday buffer.>`

### 2.3 RWA, leverage and capital effect

| Item                                                | Effect                                                          | Amount                                   | Note                                                                                                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<Credit RWA>`                                      | `<Assets funded are unchanged; no direct RWA>`                  | `<0>`                                    | `<Do not claim zero if the funding enables new lending — state the linked asset plan>`                                                                                                         |
| `<Operational risk (business-indicator component)>` | `<Increases the services/interest component>`                   | `<+EUR <x>m RWA at next reference date>` | `<The internal loss multiplier is no longer a live scaler in the EU (set to 1) and is removed in the current US re-proposal; the 10-year loss dataset obligation is unaffected>`               |
| `<Leverage exposure>`                               | `<Cash held at central bank increases exposure measure>`        | `<+EUR <x>m>`                            | `<Where an enhanced leverage buffer applies, note that the buffer may now be a function of the GSIB surcharge rather than a flat rate — a downstream dependency of the scoring pipeline (B2)>` |
| `<Output floor interaction>`                        | `<Standardised stack must run alongside the modelled one (B8)>` | `<n/a for this product>`                 | `<Phase-in factor is dated reference data: 50% (2025) → 55% (2026) → 60% (2027) → 65% (2028) → 70% (2029) → 72.5% (2030)>`                                                                     |

### 2.4 Deposit-insurance effect

| Question                                     | Answer                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage category                            | `<Eligible retail deposit, covered to the scheme limit>`                                                                                                                                                                                                                                                                                |
| Effect on the contribution base              | `<+EUR <x>m covered deposits; contribution impact <EUR <y>k>/yr at the current rate>`                                                                                                                                                                                                                                                   |
| Single-customer-view impact                  | `<New product code must appear in the SCV extract; aggregation across this and the current account is by customer id, tested in <test ref>>`                                                                                                                                                                                            |
| Pass-through / beneficial-owner arrangements | `<None. If any existed, the fiduciary relationship must be expressly disclosed in the institution's deposit account records and beneficial owners ascertainable from those records or from records kept in good faith in the regular course of business by the depositor or agent; every tier of a multi-tier chain must be disclosed>` |

**Treasury sign-off (required before build):**

| Field                 | Value                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| Signed by             | `<M. Duarte, Head of ALM>`                                                                       |
| Date                  | `<2026-09-08>`                                                                                   |
| Conditions attached   | `<Non-core share to be re-estimated after 6 months of live behaviour; ALCO to review at <date>>` |
| ALCO minute reference | `<ALCO-2026-31, item 4>`                                                                         |

---

## 3. Control and clock register

_Every regulatory and customer-facing obligation this service creates, with the clock, the trigger
that starts it, the monitor that fires **before** it expires, and the system-produced evidence
(B4, B11). A bad answer names the obligation and leaves the monitor column as "alerting in place" —
name the check, its schedule and where it fires. Detail and the full institution-wide register live
in `assets/REGULATORY-OBLIGATION-MATRIX.template.md`; this section holds only what is new or changed
by this service._

| Obligation                                           | Clock                                                                                                               | Trigger (what starts it)                                             | Monitor (the check that fires early)                                                                | Evidence artifact                                                       | Owner            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------- |
| `<Major ICT incident — initial notification>`        | `<≤4h from classification as major; ≤24h from becoming aware>`                                                      | `<Automated classification against the criteria, not a triage call>` | `<`incident_clock_watch`, fires at 50% of the shorter remaining clock, pages the on-call NFR lead>` | `<Notification payload, pre-populated, stored with hash and timestamp>` | `<A. Behnke>`    |
| `<Major ICT incident — intermediate report>`         | `<≤72h from initial, even if nothing has changed>`                                                                  | `<Initial notification timestamp>`                                   | `<Same watcher, second stage>`                                                                      | `<Intermediate report record>`                                          | `<A. Behnke>`    |
| `<Rate-change customer notice>`                      | `<`<notice period>` — take from the rule text and the T&Cs, record the citation>`                                   | `<Rate reference-data change approved>`                              | `<Release gate: a rate effective date inside the notice window fails the deploy>`                   | `<Per-customer notice record with send and delivery status>`            | `<L. Marchetti>` |
| `<Statement delivery>`                               | `<`<frequency and deadline from the rule and the product T&Cs>`>`                                                   | `<Statement period end>`                                             | `<`statement_run_completeness` — count of accounts vs statements produced, T+1>`                    | `<Per-account statement id and delivery evidence>`                      | `<L. Marchetti>` |
| `<Customer error / disputed transaction resolution>` | `<`<from the applicable rule — record the citation, do not assume>`>`                                               | `<Case created in servicing>`                                        | `<Case ageing monitor at 60% of the clock>`                                                         | `<Case record with timestamps and outcome letter>`                      | `<L. Marchetti>` |
| `<Screening of the customer book>`                   | `<At least daily, and immediately after each new designation enters force where the instant-payments rule applies>` | `<List publication event + daily schedule>`                          | `<`list_version_freshness` — alerts if the applied list version is older than the published one>`   | `<Screening run record: list version, population, hits, dispositions>`  | `<P. Adeyemi>`   |
| `<Interest accrual posted daily (B10)>`              | `<Every calendar day, by <07:00 local>>`                                                                            | `<COB batch completion>`                                             | `<`accrual_completeness` — accounts accrued vs accounts open; non-zero gap pages>`                  | `<Daily accrual journal, tied to the GL>`                               | `<M. Duarte>`    |

**Rule for this table:** _a clock with no monitor is not implemented. A monitor that fires on the
deadline is not a monitor. Every reconciliation this register relies on is owned and aged per
`finance-expert` M9._

---

## 4. Reporting impact

_Signed by the reporting owner before build (B3, B18). A bad answer says "reporting will pick it up
in the standard extract" — name the templates, the new fields and the join keys._

### 4.1 Templates and returns touched

| Return / template                           | Effect                                                                            | New data required                                                                            | First affected reference date          |
| ------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------- |
| `<Own funds / capital return>`              | `<Business-indicator component grows>`                                            | `<Product revenue tagged to the correct BI category>`                                        | `<`<first quarter-end after launch>`>` |
| `<Liquidity return>`                        | `<New rows in the retail deposit split>`                                          | `<Stability classification per account (§2.2)>`                                              | `<`<first month-end after launch>`>`   |
| `<Financial reporting / FINREP-equivalent>` | `<New deposit product code>`                                                      | `<Counterparty sector, residency, original maturity>`                                        | `<`<first quarter-end>`>`              |
| `<Statistical balance-sheet return>`        | `<New instrument category rows>`                                                  | `<Sector, residency, rate type>`                                                             | `<`<first month-end>`>`                |
| `<Deposit guarantee scheme return / SCV>`   | `<Covered balance grows>`                                                         | `<Coverage flag, aggregation key>`                                                           | `<`<next scheme cycle>`>`              |
| `<Pillar 3 disclosure>`                     | `<Structured submission; supervisors can diff it against the prudential returns>` | `<Consistency with §4.2 lineage — a disclosure that disagrees with the return is a finding>` | `<`<next disclosure date>`>`           |

**Taxonomy note:** `<Two live taxonomy versions may be in scope at once during a phased framework
release. State which version each affected return is submitted under and who owns the mapping.
Taxonomy version is dated reference data (B2), owner `<J. Farrow>`.>`

### 4.2 New data this service must emit

| Field                                 | Source system            | Granularity        | Consumed by                        | Why it exists                             |
| ------------------------------------- | ------------------------ | ------------------ | ---------------------------------- | ----------------------------------------- |
| `<deposit_stability_class>`           | `<Core, derived at COB>` | `<Account, daily>` | `<Liquidity return>`               | `<§2.2 classification (B3)>`              |
| `<dgs_covered_flag + covered_amount>` | `<Core>`                 | `<Account, daily>` | `<SCV, DGS return>`                | `<§2.4>`                                  |
| `<counterparty_sector, residency>`    | `<Customer master>`      | `<Customer>`       | `<Statistical return>`             | `<§1.3>`                                  |
| `<accrual_posting_id>`                | `<Ledger>`               | `<Posting>`        | `<Reconciliation, audit>`          | `<B10, finance-expert M1>`                |
| `<end_to_end_id>`                     | `<Payment gateway>`      | `<Transaction>`    | `<Investigations, reconciliation>` | `<B13 — generated once, never truncated>` |

### 4.3 Lineage

_Machine-readable, not a diagram in a slide (B3). State the artifact that carries it and the test
that proves a reported figure can be walked back to postings. "Data lineage" and "ad-hoc reporting
under stress" are the two most-named persistent weaknesses in supervisory data-governance work — do
not hand-wave this section._

**Answer:** `<Lineage emitted as `<format/tool>`at`<path>`: one record per reported line item →
transformation → source column → source system. Every figure originates in postings, never in an
operational table (`finance-expert`M19).`test_liquidity_line_traces_to_postings`re-derives
<line item ref> from postings for a random past reference date and asserts equality to the minor
unit. The prudential, statistical and accounting figures for total customer deposits agree, or the
difference is a named bridge in`<bridge artifact>`(B3). Ad-hoc capability under stress:`<dataset

- owner + last drill date>`.>`

### 4.4 Reproducibility and restatement (B18)

| Question                                                                | Answer                                                                                                                                                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a past reference date be re-run and reproduce the submitted number? | `<Yes — parameter set and source snapshots are versioned; `<job>`with`--as-of`. Closed periods do not move (`finance-expert` M10)>`                        |
| What makes a re-run differ?                                             | `<A parameter-set change, a source restatement, or a code change to a derivation. Each is detected by `<diff job>` and raised as a restatement candidate>` |
| Restatement procedure                                                   | `<Recorded act: cause, approver `<J. Farrow>`, supervisor notification decision, disclosure. Never a silent recomputation>`                                |
| Where restatements are logged                                           | `<`<register ref>`>`                                                                                                                                       |

**Reporting owner sign-off (required before build):** `<J. Farrow, 2026-09-08. Condition: the
stability classification must be reproducible for a past date before the first liquidity submission
that includes this product.>`

---

## 5. Resilience

_Impact tolerances from §1.5, the dependencies from §1.8, and what has actually been tested (B15,
B16). A bad answer records recovery time and says nothing about response — a named supervisory
weakness, along with tolerances expressed only in time units and scoping by competitor
substitutability alone._

| Item                                               | Answer                                                                                                                                                                              |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Important business services in scope               | `<§1.5 rows 1–3>`                                                                                                                                                                   |
| Scenario set used                                  | `<Severe but plausible: core platform unavailable; cloud region loss; screening data provider outage; mass rate-driven withdrawal>`                                                 |
| Last test, and what it measured                    | `<2026-05-14 — measured detection (11m), response (decision to invoke, 34m), customer communication (1h12m) and recovery (5h10m). Response time, not only recovery>`                |
| Tolerance breached?                                | `<Yes — access to funds breached at 5h10m against a 4h tolerance. Remediation R-2026-081, due <2026-11-30>, owner <A. Behnke>>`                                                     |
| Register-of-information entries created or changed | `<3 new contractual arrangements; annual submission to the NCA by 31 March; ensure entries exist before the cycle opens — the binding constraint is data availability, not effort>` |
| Substitutability assessment                        | `<Per §1.8. Do not score substitutability by "another vendor exists"; score it by measured time to stand up inside the tolerance>`                                                  |
| Exit test evidence                                 | `<Elapsed times in §1.8. An exit plan that has never been executed is a document (B15)>`                                                                                            |
| Threat-led penetration testing in scope?           | `<`<Yes/No per the applicable RTS and the NCA's scoping — confirm against the primary text, do not assume frequency>`>`                                                             |

---

## 6. Model inventory entry

_Complete this section if **anything in this service decides something about a customer** — pricing,
eligibility, limits, fraud disposition, servicing treatment — or if a behavioural assumption feeds
§2 (B5, B14). If nothing does, write "No model" and say what you checked. A bad answer scopes only
the obvious credit model and omits the behavioural deposit model that drives the liquidity numbers._

| Field                                                 | Value                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model id and version                                  | `<NMD-EUR-2026.1>`                                                                                                                                                                                                                                                                                                                       |
| What it decides / produces                            | `<Core vs non-core split and deposit beta for the instant-access population>`                                                                                                                                                                                                                                                            |
| Model owner                                           | `<M. Duarte>`                                                                                                                                                                                                                                                                                                                            |
| Independent challenge / validation                    | `<K. Nwosu, Model Risk — validation report `<ref>`, dated <2026-04-17>>`                                                                                                                                                                                                                                                                 |
| Data window                                           | `<2014–2026, spanning the negative-rate, tightening and easing regimes (B5). A single-regime window is a finding, not a limitation>`                                                                                                                                                                                                     |
| Back-test                                             | `<Quarterly; last back-test `<ref>`, exceptions <2 of 24 buckets>, within tolerance>`                                                                                                                                                                                                                                                    |
| Tiering / materiality                                 | `<`<per the institution's model policy — validation cadence follows materiality, not a default annual cycle>`>`                                                                                                                                                                                                                          |
| Per-decision evidence captured at decision time (B14) | `<n/a. Where a model does decide about a customer: model version, input values, ranked drivers of *this* decision, cutoff applied, override and who made it — written at decision time, not reconstructed later>`                                                                                                                        |
| Adverse-action / explanation obligation               | `<`<state the applicable duty and where the explanation text is generated. The duty to give reasons for a credit decision does not depend on any particular interpretive guidance remaining in force>`>`                                                                                                                                 |
| AI-specific classification                            | `<`<State whether the use is in a category the applicable AI regime treats as high-risk, the date that classification bites, and the owner. Fraud-detection use is generally outside the high-risk creditworthiness category; transparency obligations may apply on a different timetable. Record the determination, do not infer it>`>` |
| Drift monitoring                                      | `<`<metric, threshold, alert destination>`>`                                                                                                                                                                                                                                                                                             |

---

## 7. Invariant acceptance

_One row per invariant. **Status is met, waived or N-A — never blank.** A waiver needs a rationale, a
named owner and a review date, and is a decision by the risk owner, not by the delivery team. "N-A"
must be defensible: write why it does not apply, not "not relevant". A bad answer marks eight rows
"met" with the evidence column reading "see design doc"._

| Invariant                                                                   | Status                       | Evidence or waiver rationale                                                                                                                            | Owner            |
| --------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **B1** — bank is the system of record; reconstructible unaided              | `<met>`                      | `<§1.2; SCV rehearsal 2026-06-30, 5h12m, `<ref>`>`                                                                                                      | `<R. Okonkwo>`   |
| **B2** — regulatory parameters as dated reference data                      | `<met>`                      | `<`prudential-params v2026.2`; CI check `test_no_regulatory_literal` greps for banned literals>`                                                        | `<M. Duarte>`    |
| **B3** — lineage and reconciliation to the financial statements             | `<waived until 2027-Q1>`     | `<§4.3 lineage emitted; the bridge to the statutory accounts is manual for the first two quarters. Risk accepted by <A. Behnke>, review <2027-03-31>>`  | `<J. Farrow>`    |
| **B4** — clocks are architecture, with monitors that fire early             | `<met>`                      | `<§3 register; each monitor has a test asserting it fires before the deadline>`                                                                         | `<A. Behnke>`    |
| **B5** — behavioural assumptions are governed models                        | `<met>`                      | `<§6; multi-regime window, validation `<ref>`, quarterly back-test>`                                                                                    | `<M. Duarte>`    |
| **B6** — classification is an engineering-visible capital decision          | `<N-A>`                      | `<This service creates liabilities only; no HTM/AFS or hedge-designation decision arises. The tagging and sensitivity tooling remains a group control>` | `<M. Duarte>`    |
| **B7** — intraday, per-entity, per-currency, per-system liquidity           | `<met>`                      | `<§2.2 intraday note; dashboard `<ref>`; alert at 60% of buffer>`                                                                                       | `<M. Duarte>`    |
| **B8** — both capital stacks are production paths where a floor applies     | `<N-A>`                      | `<No modelled approach used for this product; the group-level dual-stack control is unchanged by it. Phase-in factor remains dated reference data>`     | `<M. Duarte>`    |
| **B9** — product behaviour in one versioned, testable place                 | `<met>`                      | `<`PRODUCT-SAV-EUR-INSTANT-01.md`v1.0 + contract`<sha>`; golden accrual tests>`                                                                         | `<R. Okonkwo>`   |
| **B10** — accrual is a daily posting                                        | `<met>`                      | `<§3 `accrual_completeness`; daily journal ties to GL>`                                                                                                 | `<M. Duarte>`    |
| **B11** — customer obligations have instrumented clocks and system evidence | `<met>`                      | `<§3 rows 4–6; evidence produced by the system, not assembled pre-exam>`                                                                                | `<L. Marchetti>` |
| **B12** — screening is a property of the counterparty book                  | `<met>`                      | `<Book screened at least daily and on each new designation; payment path consults a local decision, no synchronous call>`                               | `<P. Adeyemi>`   |
| **B13** — identifiers survive every hop                                     | `<met>`                      | `<`end_to_end_id`generated once;`iso20022_lint.py` in CI on outbound messages; truncation test>`                                                        | `<R. Okonkwo>`   |
| **B14** — model decisions produce evidence at decision time                 | `<N-A>`                      | `<No per-customer model decision in this service (§6). Becomes "met" the day risk-based pricing is added — tracked as §8-4>`                            | `<K. Nwosu>`     |
| **B15** — third parties inventoried to subcontractors, exit-tested          | `<waived>`                   | `<Core vendor full stand-up untested; extract rehearsal only. Accepted by <A. Behnke> to <2027-06-30>, with a funded rehearsal in the FY27 plan>`       | `<A. Behnke>`    |
| **B16** — impact tolerance per service, tested for response and recovery    | `<met, with an open breach>` | `<§5; response measured; R-2026-081 open>`                                                                                                              | `<A. Behnke>`    |
| **B17** — cutover is a throughput event                                     | `<N-A>`                      | `<Greenfield product on the existing core; no cutover. Applies if this ever migrates — see `assets/CORE-MIGRATION-PLAN.template.md`>`                   | `<R. Okonkwo>`   |
| **B18** — reports reproducible; restatement is an evidenced act             | `<met>`                      | `<§4.4; `--as-of`re-run tested for`<past date>`; restatement register `<ref>`>`                                                                         | `<J. Farrow>`    |

---

## 8. Open questions and assumptions taken

_Every unanswered `<bracket>` above, every assumption the team took because nobody was available to
decide, and every waiver from §7 with a date. A bad answer writes "TODO" — write what is unknown,
who decides, by when, and what happens if the date passes._

| #   | Question or assumption                                                                                                                    | Blocking?       | Assumption taken in the meantime                                                          | Owner            | Due            | What happens if the date passes                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------- | ---------------- | -------------- | ------------------------------------------------------------------------------------------------------------------- |
| 8-1 | `<Core vendor full stand-up has never been rehearsed (B15)>`                                                                              | `<No — waived>` | `<Extract-only recovery assumed; RTO stated as unknown rather than optimistic>`           | `<A. Behnke>`    | `<2027-06-30>` | `<Waiver lapses; product goes to ALCO for re-approval>`                                                             |
| 8-2 | `<Rate-change notice period — rule citation not yet confirmed by Legal>`                                                                  | `<Yes>`         | `<Longest of the candidate periods applied>`                                              | `<L. Marchetti>` | `<2026-09-24>` | `<Launch gate does not open>`                                                                                       |
| 8-3 | `<Accrual-service impact tolerance not tested to breach>`                                                                                 | `<No>`          | `<Tolerance asserted at 1 business day (B16 — an assertion, and labelled as one)>`        | `<A. Behnke>`    | `<2026-12-15>` | `<Recorded as an untested tolerance in the resilience self-assessment>`                                             |
| 8-4 | `<Risk-based or per-customer pricing is on the roadmap but out of scope for v1.0 — the B14 "N-A" in §7 holds only while that stays true>` | `<No>`          | `<Flat published rate schedule; no per-customer model decision is taken in this service>` | `<K. Nwosu>`     | `<2027-03-31>` | `<B14 is re-assessed before any pricing model enters the service; the §7 status changes from N-A to met or waived>` |
| 8-5 | `<Supervisory notification decision for the F-2025-14 interaction (§1.9)>`                                                                | `<Yes>`         | `<None — no notification made without a decision>`                                        | `<S. Whitfield>` | `<2026-09-19>` | `<Escalate to the board risk committee>`                                                                            |

---

## 9. Sign-off

_Roles, not individuals in the abstract: write the role, then the name of the person holding it on
the date signed. A signature here means the signer has read §7 and accepts the waivers in it._

| Role                     | Name             | Signed | Date  | What this signature means                                                                       |
| ------------------------ | ---------------- | ------ | ----- | ----------------------------------------------------------------------------------------------- |
| Engineering owner        | `<R. Okonkwo>`   | `< >`  | `< >` | `<The build matches this spec; the evidence cited in §7 exists and can be produced on request>` |
| Risk owner (second line) | `<A. Behnke>`    | `< >`  | `< >` | `<The §7 waivers are accepted risks with owners and review dates; §5 reflects tested reality>`  |
| Treasury / ALM owner     | `<M. Duarte>`    | `< >`  | `< >` | `<§2 is the agreed balance-sheet consequence and is within appetite>`                           |
| Reporting owner          | `<J. Farrow>`    | `< >`  | `< >` | `<§4 is complete; the first affected reference dates are in the reporting calendar>`            |
| Financial-crime owner    | `<P. Adeyemi>`   | `< >`  | `< >` | `<§1.3 and §3 screening and CDD obligations are implementable as described>`                    |
| Approver                 | `<S. Whitfield>` | `< >`  | `< >` | `<Approved for build, subject to the §8 blocking items closing before launch>`                  |

**An unfilled field in this document is not "not applicable". It is an open question with no owner,
and it is read as one by an examiner, an auditor and by anyone who inherits this service. If a field
does not apply, write why it does not apply and who decided that.**
