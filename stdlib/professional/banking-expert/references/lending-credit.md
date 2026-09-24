# Lending and credit

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

A loan is not a balance that decreases. It is a **contract in a state machine**, wrapped in three
parallel measurement systems that disagree with each other by design: the _contractual_ view (what
the customer owes, what the arrears letter says, what the court enforces), the _accounting_ view
(amortised cost at the effective interest rate, expected credit loss, stage), and the _prudential_
view (exposure at default, defaulted/non-defaulted, non-performing, forborne, the calendar backstop).
The same loan on the same day is simultaneously 60 days past due, in Stage 2, non-defaulted and
performing-forborne — and every one of those is a reportable attribute with a different owner, a
different rule set and a different reconciliation.

The organising rule of this file: **the three views are three derived states over one event history,
each reproducible as of any past date, and no view is allowed to be the input to another without a
posted, explained bridge** (B1, B3, B18). Everything that goes wrong in a lending platform goes
wrong because someone made one of them a mutable column.

The money-correctness layer is assumed: minor units and ISO 4217, declared rounding, total-preserving
allocation, idempotency, closed periods, append-only postings. That is `finance-expert` (M1–M20).
Schedule generation, rounding of instalments, allocation of a payment across components and the
arithmetic of interest are `finance-expert`'s `money-arithmetic.md`. This file is what the
_bank_ must produce on top.

---

## 1. The credit lifecycle as a state machine

The lifecycle is not a workflow diagram. It is a typed state machine whose transitions are the only
places where money posts, obligations attach and clocks start (B4, B11). Model it explicitly; do not
infer state from balances.

| State                     | Entry condition                                                                     | What posts                                                                                                                                                                                                                        | Obligations that attach                                                                                                                                                                 | Legal exits                                    |
| ------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `APPLICATION_RECEIVED`    | Application captured, applicants identified                                         | Nothing on the ledger. Off-ledger: application record, consent record, bureau-pull authorisation                                                                                                                                  | Customer due diligence starts (`financial-crime-programme.md`); adverse-action clock starts (30 days, Reg B §1002.9); UK CONC 5 / MCOB 11 creditworthiness duty; data-minimisation      | `DECISIONED`, `WITHDRAWN`, `INCOMPLETE`        |
| `DECISIONED`              | Scorecard + policy rules + affordability run to a verdict                           | Nothing                                                                                                                                                                                                                           | **Decision record must be complete and immutable at this instant** (B14); decline reasons derived here, not later; right to human review where automated                                | `OFFERED`, `DECLINED`, `REFERRED`              |
| `DECLINED`                | Verdict = decline, or offer lapsed                                                  | Nothing                                                                                                                                                                                                                           | Adverse-action notice with _specific principal reasons_; FCRA risk-based-pricing / credit-score disclosure where a consumer report was used; retention (25 months Reg B, 12 months UK)  | terminal                                       |
| `OFFERED`                 | Priced, disclosed, documents issued                                                 | Nothing. Commitment may become an off-balance-sheet exposure                                                                                                                                                                      | Pre-contract disclosure (ESIS/SECCI in the EU; Loan Estimate under TRID in the US); cooling-off / withdrawal right; offer expiry clock                                                  | `ACCEPTED`, `LAPSED`                           |
| `ACCEPTED` / `COMMITTED`  | Customer accepts; facility exists, undrawn                                          | **Off-balance-sheet commitment recognised**; CCF-weighted exposure enters capital and large-exposure measurement; IFRS 9 ECL on the _undrawn_ commitment                                                                          | Commitment fee accrual; the commitment is a reportable exposure before a cent moves                                                                                                     | `DRAWN`, `CANCELLED`                           |
| `DRAWN` (partial or full) | Disbursement instruction settles                                                    | Dr loan asset / Cr customer account or nostro; deferred fee and directly attributable cost recognised into the **gross carrying amount**, not P&L; day-1 12-month ECL                                                             | AnaCredit instrument record (EU, ≥ €25 000); large-exposure inclusion; Reg Z rescission window on certain dwelling-secured refinances                                                   | `PERFORMING`                                   |
| `PERFORMING`              | Current, ≤ 30 DPD, no forbearance                                                   | Daily interest accrual at the EIR on the gross carrying amount (B10); fee amortisation is _inside_ that accrual                                                                                                                   | Statements, rate-change notices, annual/periodic disclosures; each has an instrumented clock (B11)                                                                                      | `PRE_ARREARS`, `ARREARS`, `FORBORNE`, `CLOSED` |
| `PRE_ARREARS`             | Behavioural trigger fires before a missed payment                                   | Nothing                                                                                                                                                                                                                           | UK: pre-arrears intervention duty (CONC 6.7.2R / MCOB 13.3); EU: EBA GL on arrears and foreclosure. Contact is a _duty_, not a collections choice                                       | back to `PERFORMING`, or `ARREARS`             |
| `ARREARS`                 | ≥ 1 unpaid contractual instalment                                                   | Accrual continues on gross; arrears fees post only where the contract and conduct rules allow                                                                                                                                     | Arrears notices on a statutory cadence; charge caps; forbearance offer duty; DPD counter starts and must not silently reset                                                             | `PERFORMING` (cure), `FORBORNE`, `DEFAULTED`   |
| `FORBORNE`                | Concession granted to a borrower in financial difficulty                            | Modification accounting: if non-substantial, recompute gross carrying amount as PV of new flows at the **original** EIR and post the modification gain/loss (IFRS 9 5.4.3); if substantial, derecognise and recognise a new asset | FINREP forbearance flag; 2-year probation for performing-forborne; 1-year cure minimum for non-performing-forborne; NPV-loss test against the 1% threshold can _itself_ trigger default | `PERFORMING` after probation, `DEFAULTED`      |
| `DEFAULTED`               | 90 days past due on a material obligation **or** unlikeliness to pay (CRR Art. 178) | Stage 3: allowance to lifetime ECL on a specific cash-flow basis; interest recognised on the **net** carrying amount                                                                                                              | Regulatory default flag; NPE classification; calendar-provisioning clock starts (CRR Art. 47c); default notice / formal demand under national law                                       | `CURED` after probation, `RECOVERY`            |
| `RECOVERY`                | Enforcement, repossession, sale of collateral, agency placement                     | Recovery cash reduces the gross carrying amount; costs to sell are in the cash-flow estimate, not a separate cost line                                                                                                            | Repossession conduct rules (MCOB 13.6, national foreclosure law); collections conduct rules (Reg F in the US); limitation clock runs                                                    | `WRITTEN_OFF`, `CLOSED`                        |
| `WRITTEN_OFF`             | No reasonable expectation of recovery (IFRS 9 5.4.4)                                | Dr allowance / Cr gross carrying amount. **Derecognition for accounting, not extinguishment of the legal claim**                                                                                                                  | Write-off approval evidence; continued reporting of written-off-but-enforceable amounts; tax treatment; the customer may still owe                                                      | `RECOVERED_POST_WRITE_OFF`                     |
| `CLOSED`                  | Settled, redeemed, or claim extinguished                                            | Final settlement figure; unamortised fee and terminal rounding cleared                                                                                                                                                            | Closure confirmation; retention clock replaces the servicing clocks                                                                                                                     | terminal                                       |

Three rules about this table that are worth more than the table:

1. **A transition is the only place a posting happens.** If your code posts a provision movement
   outside a transition, you cannot reconcile provision movement to stage movement, and the
   ECL-to-ledger bridge (§8.7) will never close.
2. **Illegal transitions must be rejected, not reconciled away.** `WRITTEN_OFF → PERFORMING` is not a
   cure; it is a restatement (B18). `DEFAULTED → PERFORMING` without a probation period is a control
   failure that will show up as a supervisory finding on default-definition compliance.
3. **State is a function of the event history, not a column that was updated.** Store the transitions
   with effective dates and reasons; derive `state_as_of(date)`. A bank that cannot tell you what
   stage a loan was in on 31 December two years ago cannot reproduce that quarter's provision (B18).

```python
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from enum import StrEnum

class LoanState(StrEnum):
    APPLICATION_RECEIVED = "application_received"; DECISIONED = "decisioned"
    DECLINED = "declined"; OFFERED = "offered"; COMMITTED = "committed"
    PERFORMING = "performing"; PRE_ARREARS = "pre_arrears"; ARREARS = "arrears"
    FORBORNE = "forborne"; DEFAULTED = "defaulted"; RECOVERY = "recovery"
    WRITTEN_OFF = "written_off"; CLOSED = "closed"

@dataclass(frozen=True, slots=True)
class Transition:
    arrangement_id: str
    from_state: LoanState
    to_state: LoanState
    effective_date: date              # business effect date (M10: threefold time)
    booked_at: date                   # when the bank learned it
    reason_code: str                  # governed reference data, not free text
    evidence_ref: str                 # decision record, forbearance case, approval id
    posting_batch: str | None         # the ledger batch this transition produced

ALLOWED: dict[LoanState, frozenset[LoanState]] = {
    LoanState.PERFORMING: frozenset({LoanState.PRE_ARREARS, LoanState.ARREARS,
                                     LoanState.FORBORNE, LoanState.CLOSED}),
    LoanState.DEFAULTED: frozenset({LoanState.RECOVERY, LoanState.FORBORNE,
                                    LoanState.PERFORMING}),   # only via probation guard
    LoanState.WRITTEN_OFF: frozenset({LoanState.CLOSED}),      # never back to performing
    # ...
}
```

---

## 2. Origination and the data model

### 2.1 The entities

| Entity                     | What it is                                                                                              | Key attributes that are load-bearing                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Application**            | A request, with a decision attached                                                                     | Channel, submission timestamp, completeness date (starts the Reg B clock), decision record ref                             |
| **Applicant / party role** | A legal person in a role on the application                                                             | Role (borrower, co-borrower, guarantor, security-provider), LEI or national identifier, connected-clients group            |
| **Facility**               | The bank's _commitment_: a limit, a currency, a purpose, a pricing basis, a set of conditions precedent | Limit amount, limit currency, committed/uncommitted, revolving/non-revolving, expiry, tranche structure, syndication share |
| **Arrangement**            | The _drawn contract_ under a facility: a schedule, a rate, a balance                                    | Drawdown date, maturity, rate basis, repayment frequency, EIR, stage, DPD, forbearance flag                                |
| **Collateral**             | An asset over which security exists                                                                     | Type, valuation, valuation date and method, priority/ranking, jurisdiction, perfection status                              |
| **Protection allocation**  | The _link_ between a collateral item and one or more arrangements, with an allocated amount             | Allocated value, allocation basis, seniority — this is a separate entity, not a foreign key                                |
| **Guarantee**              | Unfunded credit protection                                                                              | Guarantor identity and rating, amount, scope, first-demand vs secondary, jurisdiction of enforcement                       |
| **Covenant**               | A testable obligation of the borrower                                                                   | Definition, test frequency, test date, cure period, breach consequence, waiver history                                     |

### 2.2 Why the facility/arrangement split is not optional

The broken model, which almost every first-generation lending system ships with:

```sql
CREATE TABLE loan (
  loan_id      TEXT PRIMARY KEY,
  customer_id  TEXT NOT NULL,
  limit_amount NUMERIC(18,2),
  balance      NUMERIC(18,2),
  rate         NUMERIC(9,6),
  collateral_id TEXT REFERENCES collateral(collateral_id)   -- one loan, one collateral
);
```

Four things break, none of which are visible until a supervisor asks:

- **Limits.** A revolving facility with three drawdowns in two currencies has one limit and three
  arrangements. Collapse them and you either enforce the limit three times or not at all. Limits are
  a `finance-expert` M12 concern mechanically, but _what_ is limited — the committed facility, the
  connected-client group, the country, the sector — is a bank concern and is a hierarchy, not a
  number on a row.
- **Syndication and participation.** The bank's share of a facility is a property of the facility; the
  borrower's obligation is a property of the arrangement. A single row cannot represent "we committed
  €50m of a €400m facility, of which €120m is drawn, of which our funded share is €15m." Get this
  wrong and both large exposures and the leverage ratio are wrong.
- **AnaCredit.** The ECB regulation's datasets are explicitly instrument-level, counterparty-level and
  protection-level, with protection _allocated_ to instruments through a separate `protection
received` linkage. A one-collateral-per-loan foreign key cannot express a floating charge over a
  pool securing eleven instruments, or one instrument secured by four properties. The €25 000
  reporting threshold is per debtor at the reporting agent, so the _aggregation_ must be derivable
  too. See `regulatory-reporting.md`.
- **Large exposures.** The measure is against a _group of connected clients_, aggregating facilities
  and arrangements across legal entities, adding CCF-weighted undrawn commitments, and netting
  eligible protection. If undrawn commitment lives only as `limit_amount - balance` computed at query
  time, you have no history of it and cannot reproduce last quarter's number (B18).

The fix is boring and structural:

```sql
CREATE TABLE facility (
  facility_id     TEXT PRIMARY KEY,
  obligor_group_id TEXT NOT NULL,          -- connected clients, not a single customer
  limit_minor      BIGINT NOT NULL,
  limit_ccy        CHAR(3) NOT NULL,
  committed        BOOLEAN NOT NULL,
  revolving        BOOLEAN NOT NULL,
  unconditionally_cancellable BOOLEAN NOT NULL,   -- drives the CCF bucket
  bank_share_bp    INT NOT NULL,           -- syndication share in basis points
  expiry           DATE
);
CREATE TABLE arrangement (
  arrangement_id  TEXT PRIMARY KEY,
  facility_id     TEXT NOT NULL REFERENCES facility(facility_id),
  product_version TEXT NOT NULL,           -- B9: which versioned product definition governs
  drawdown_date   DATE NOT NULL,
  eir_annual      NUMERIC(12,10) NOT NULL, -- fixed at initial recognition; see §5
  ...
);
CREATE TABLE protection_allocation (
  protection_id   TEXT NOT NULL,
  arrangement_id  TEXT NOT NULL,
  allocated_minor BIGINT NOT NULL,
  seniority       SMALLINT NOT NULL,
  effective_from  DATE NOT NULL,
  effective_to    DATE,                    -- bitemporal: allocations change over time
  PRIMARY KEY (protection_id, arrangement_id, effective_from)
);
```

Every figure that reaches COREP C 26/C 27/C 28 (large exposures), FINREP F 18/F 19 (NPE and
forbearance) or an AnaCredit transmission must be traceable to rows in these tables as they stood on
the reference date, not as they stand today (B3). That is the entire argument for bitemporality here;
it is not architectural taste.

### 2.3 Conditions precedent and the drawdown gate

Conditions precedent (security perfected, insurance in force, valuation not stale, covenant
certificate received) are a _machine-checkable gate on the `COMMITTED → DRAWN` transition_, not a
checklist in a document management system. A facility that can be drawn while security is unperfected
is a facility whose credit risk mitigation will not be recognised for capital (§11) and whose
recovery assumption in the ECL model is wrong.

---

## 3. Decisioning and its evidence chain (B14)

### 3.1 What decides

| Layer                        | What it does                                                                                                    | Failure mode when undocumented                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Data acquisition**         | Bureau pull, open-banking transaction data, internal history, application data                                  | The bureau file changes daily; without the _retrieved payload_ you cannot rebuild the decision      |
| **Feature computation**      | Derives model inputs from raw data                                                                              | The feature pipeline is versioned separately from the model and drifts under it                     |
| **Scorecard / model**        | Produces a score or PD                                                                                          | Retraining silently changes historical explanations                                                 |
| **Policy rules**             | Hard knockouts and mandates (age, residency, sanctions hit, minimum income, maximum LTV, adverse public record) | Rules encoded in three places diverge; declines get attributed to the model that did not cause them |
| **Affordability assessment** | Income, committed expenditure, stressed payment, residual income or DTI/DSTI                                    | The stress assumption is a behavioural/model assumption and is therefore governed (B5)              |
| **Cutoff and segmentation**  | The score threshold, per segment, per product                                                                   | A cutoff moved by a pricing committee with no dated record is an unexplainable population shift     |
| **Override**                 | Human decision against the system verdict, in either direction                                                  | Overrides without recorded authority and reason are the single most common fair-lending finding     |

### 3.2 The artifacts that must exist _at decision time_

B14 is not "log the decision". It is: the evidence is produced **as part of** the decision, stored
with it, and never regenerated. Regeneration is the failure. Six months later the model is on version
7, the bureau file has changed, and the feature pipeline has a bug fix in it; a "re-run" produces a
different answer and you have just told a complainant, a regulator or a court something untrue.

Store, atomically with the verdict:

```python
@dataclass(frozen=True, slots=True)
class CreditDecisionRecord:
    decision_id: str
    application_id: str
    decided_at: datetime                    # UTC, with the bank's business date
    verdict: str                            # approve | decline | refer | counter_offer
    # --- model identity -------------------------------------------------
    model_id: str
    model_version: str                      # immutable artifact hash, not "v2"
    scorecard_calibration_id: str           # PD calibration is separately versioned
    feature_pipeline_version: str
    policy_ruleset_version: str
    # --- the actual inputs ----------------------------------------------
    feature_values: dict[str, Decimal | str | None]   # the values used, post-derivation
    raw_source_refs: dict[str, str]         # immutable refs to the bureau payload, OB pull, etc.
    missing_features: tuple[str, ...]       # and the imputation applied to each
    # --- the actual output ----------------------------------------------
    score: Decimal
    pd_estimate: Decimal
    cutoff_applied: Decimal
    cutoff_reference: str                   # dated reference-data id (B2), not a literal
    # --- explanation ----------------------------------------------------
    ranked_drivers: tuple[tuple[str, Decimal], ...]   # this decision's drivers, ranked, signed
    explanation_method: str                 # e.g. "reason-code table v3", "SHAP-kernel v1.4"
    # --- rules and humans -----------------------------------------------
    policy_rules_fired: tuple[str, ...]
    affordability_result: "AffordabilityResult"
    override: "Override | None"             # actor, role, authority, reason code, timestamp
    # --- obligations ----------------------------------------------------
    adverse_action_reason_codes: tuple[str, ...] | None
    human_review_available: bool
    retention_until: date
```

Two details that engineers get wrong:

- **`ranked_drivers` must be the drivers of _this_ decision, not global feature importance.** Global
  importance is a property of the model; the obligation is to state why _this applicant_ was
  declined. A single global table of "top reasons" applied to everyone is exactly the practice
  supervisors and litigants look for.
- **The explanation must be consistent with the verdict.** If the model contributed nothing because a
  policy knockout fired first, the reasons must say so. Attributing a policy decline to model features
  is a misstatement in a regulated notice.

### 3.3 The obligations that consume the evidence — verified positions

| Regime                 | Position as at 2026-09-10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | What it means for the build                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **US model risk**      | **SR 11-7 is superseded.** Interagency revised guidance issued **17 April 2026**: **SR 26-2** (Federal Reserve), **OCC Bulletin 2026-13**, **FDIC FIL-15-2026**. It supersedes SR 11-7 (2011) and SR 21-8 (BSA/AML model risk). Model is defined as "a complex quantitative method, system, or approach that applies statistical, economic, or financial theories to process input data into quantitative estimates"; **simple arithmetic/spreadsheet calculators, deterministic rule-based processes and tools with no statistical, economic or financial theory are outside scope**. Materiality-based tiering combining _exposure_ and _purpose_; immaterial models need identification and performance monitoring only; validation timing and frequency vary by model characteristics rather than a default annual cycle. Stated as "most relevant to banking organizations with over $30 billion in total assets". **Generative and agentic AI are explicitly out of scope**, with firms told to apply existing risk-management practice. | Re-tier your model inventory against the new definition — a rules engine may now fall outside the model definition but _not_ outside fair-lending scrutiny. Do not read the GenAI carve-out as a control holiday: it removes a framework, not a supervisor.                                                                                                                                                                                                                                                                                                                                                                                      |
| **US adverse action**  | **CFPB Circular 2023-03 was withdrawn effective 12 May 2025**, together with Circulars 2022-03 (complex algorithms) and 2024-06, in a bulk withdrawal of interpretive rules, policy statements and advisory opinions. The Bureau said the withdrawn guidance "should not be enforced or otherwise relied upon by the Bureau while this review is ongoing" and that it will deprioritise enforcement against non-conforming conduct. **ECOA and Regulation B §1002.9 are unchanged.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | The _duty_ is untouched: notice within 30 days of a completed application, and a statement of reasons that is "specific and indicates the principal reason(s)"; "internal standards or policies" and "failed to achieve a qualifying score" are insufficient; reasons must "relate to and accurately describe the factors actually considered or scored"; the commentary notes disclosure of more than four reasons is unlikely to be helpful. What is gone is the CFPB's gloss on applying that to opaque models — and state AGs, private ECOA litigation and the examiners of the prudential agencies are unaffected. Build to §1002.9 itself. |
| **EU AI Act**          | The AI Digital Omnibus, **Regulation (EU) 2026/1744**, was published in the OJ on **24 July 2026** and entered into force **27 July 2026**. It **deferred Annex III stand-alone high-risk obligations — including 5(b), creditworthiness evaluation and credit scoring of natural persons — from 2 August 2026 to 2 December 2027**, as a hard date. Annex I embedded high-risk moves to **2 August 2028**. **Article 50 transparency obligations did not move and apply from 2 August 2026.** AI intended to detect financial fraud is not Annex III high-risk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | You have until 2 Dec 2027 for the Chapter III high-risk stack (risk management system, data governance, technical documentation, logging, human oversight, accuracy/robustness, conformity assessment, registration). You do **not** have extra time on Article 50: a chatbot or synthetic content in the credit journey is in scope now. And the deferral changes nothing about the GDPR Article 22 and CCD2 duties below, which is where most of the real engineering work sits anyway.                                                                                                                                                        |
| **EU consumer credit** | Directive **(EU) 2023/2225** (CCD2), adopted 18 Oct 2023, in force 19 Nov 2023, replaces Directive 2008/48/EC. Scope raised to an upper limit of **EUR 100 000** and extended to credits below EUR 200, BNPL, certain overdrafts and deferred payment. **Article 18**: creditworthiness must be assessed on relevant and accurate information about income and expenses, "in the interest of the consumer"; **special categories of personal data under GDPR Art. 9(1) and data from social networks may not be used**; where automated processing is used the consumer has the right to **human intervention**, a **meaningful explanation of the assessment** (main variables, logic and risks), the right to **express a point of view** and to **request a review** of the decision.                                                                                                                                                                                                                                                       | _I could not confirm the exact Article 47/48 transposition and application dates against the primary text in this pass_ — the commonly cited dates are transposition in late 2025 and application in late 2026; read Art. 47–48 and your Member State's transposing act before you rely on a day. The substantive Art. 18 content above **is** verified and is the design driver: a decline path with no human-review route and no per-decision explanation is non-compliant regardless of what the AI Act says.                                                                                                                                 |
| **UK**                 | No AI-specific rules. PRA relies on **SS1/23** Model Risk Management; FCA is technology-neutral and applies the Consumer Duty (PRIN 2A), CONC 5 (creditworthiness), MCOB 11 (responsible lending) and the Equality Act. FCA AI Live Testing cohorts ran Oct 2025 and April 2026; the Mills Review was launched 27 Jan 2026 with practical guidance expected around end-2026.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Build to SS1/23 and the Duty's "consumer understanding" and "consumer support" outcomes. A decline explanation a customer cannot act on fails the Duty even if it satisfies nothing in particular elsewhere.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **ECB/SSM**            | More than 85% of significant institutions already use AI. Supervisory expectations: named accountability, senior-management oversight, independent challenge, drift monitoring, data lineage, bias safeguards, and explainability that is "meaningful for decision-making" rather than technical documentation. GenAI is framed as concentration, lock-in and exit risk under DORA (see `resilience-and-operations.md`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | "Meaningful for decision-making" is the test to design to: an explanation aimed at a validator, not at the credit officer or the customer, does not clear it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### 3.4 Retention — the number that decides your storage design

| Jurisdiction        | Minimum retention of the decision evidence                                                                                               | Source                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| US, consumer credit | **25 months** from notification (12 months for business applicants with ≤ $1m revenue, subject to the rule's own conditions)             | Reg B §1002.12                           |
| US, mortgage        | HMDA loan/application register retention plus record-retention under Reg Z / TRID (3 years for most; 5 years for the Closing Disclosure) | Reg C, Reg Z                             |
| UK                  | Duration of the relationship plus, in practice, 6 years, driven by the Limitation Act and FOS jurisdiction                               | FCA SYSC 9, Limitation Act 1980          |
| EU                  | Contract life plus national limitation; AnaCredit and prudential model use pull longer                                                   | National law; CRR model-use requirements |

Retention of the _decision record_ is not the same as retention of the _loan_. A declined application
has no loan, and it is the declines that get complained about. Sizing storage for approvals only is a
classic and expensive mistake.

---

## 4. Pricing

### 4.1 Risk-based pricing mechanics

Price is built, not chosen:

```
customer_rate = reference_rate
              + funding_spread(tenor, currency)      # from the FTP curve — balance-sheet-alm.md
              + expected_loss_margin(PD, LGD, EAD)   # 12-month EL as a running margin
              + capital_charge(RWA × hurdle_rate)    # unexpected loss, at the target return
              + operating_cost_allocation
              + strategic_adjustment                 # competitive, retention, campaign
```

Each term is a governed, dated input (B2, B5). Two engineering consequences:

- **The reference rate and the funding spread are not the same object.** A rate change caused by the
  index moving is a contractual pass-through with a disclosure obligation; a rate change caused by a
  margin decision is a _repricing_ with a different notice regime and, in most consumer regimes, a
  right to exit. Storing one `rate` field makes it impossible to say which happened.
- **The expected-loss margin uses the _pricing_ PD, not the _accounting_ PD, not the _regulatory_ PD.**
  Three PDs, three purposes, three governance regimes (through-the-cycle for capital, point-in-time
  and forward-looking for IFRS 9, whatever the pricing committee approved for pricing). Label them
  (M20) and never let one substitute for another because it was the one in the table.

### 4.2 The constraint set

| Constraint                          | What it binds                                                 | Notes and jurisdictional variation                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Usury / rate caps**               | Maximum nominal or effective rate                             | Highly jurisdictional. US: state usury law, with federal preemption for national banks and the exportation doctrine; **Military Lending Act 36% MAPR** for covered borrowers; **SCRA 6%** cap on pre-service obligations. EU: national caps (France's _taux de l'usure_, Italy's _tasso soglia_, Germany's _Wucher_ case law) — there is no EU-wide cap. UK: no general cap, but a price cap on high-cost short-term credit (CONC 5A) and the unfair relationship provisions of CCA 1974 ss.140A–140C |
| **APR / APRC disclosure**           | The _calculation_ of the disclosed rate, not just its display | The APR formula is prescribed, and it is not the EIR. US: Reg Z Appendix J, with accuracy tolerances of **1/8 of 1 percentage point** for regular transactions and **1/4 of 1 point** for irregular ones (§1026.22). EU: CCD/MCD APRC formula in the directive annexes, with prescribed assumptions for open-ended and variable-rate credit. **The set of charges included differs between regimes** — the same loan has two different lawful disclosed rates in two countries                        |
| **Rate-change notice**              | Timing and content before a rate takes effect                 | US credit cards: 45 days (Reg Z §1026.9(c), (g)). UK: MCOB 12 / CONC 6.7 notice requirements. EU: national. A tracker following an index is generally not a "change" requiring notice; a margin change is                                                                                                                                                                                                                                                                                             |
| **Cost-of-credit caps beyond rate** | Total cost, default charges, ERC                              | UK: total cost cap on HCSTC; MCOB 12.3.1R requires an early repayment charge to be a reasonable pre-estimate of cost. EU CCD: early-repayment compensation capped by the directive                                                                                                                                                                                                                                                                                                                    |
| **Price and value**                 | Whether the price is _fair_, not merely disclosed             | UK Consumer Duty price-and-value outcome requires a documented fair-value assessment per product and per distribution channel, refreshed. This is an artifact a supervisor asks for by name                                                                                                                                                                                                                                                                                                           |

### 4.3 Proxy discrimination, stated concretely

The problem is not that anyone put race or gender in the model. It is that a model trained on
outcomes learns the _correlates_ of protected characteristics, and the correlates are ordinary credit
features.

- Postcode/ZIP is the canonical proxy for race and ethnicity in residentially segregated markets, and
  it is also a genuine predictor of collateral value and fraud. Both are true simultaneously.
- Employer name, occupation code, education field and university are proxies for national origin, sex
  and age.
- Device, browser and time-of-application features are proxies for income and age.
- Transaction-narrative features from open banking are proxies for pregnancy, religion, health and
  disability with almost no effort — a standing order to a fertility clinic, a mosque, a gambling
  block, a disability charity.
- A "thin file" penalty is a proxy for immigration recency and for age at both ends.

What may **not** be used: protected characteristics directly (except where a regime _mandates_
collection for monitoring — HMDA/Reg C, Reg B §1002.13 for dwelling-secured credit — in which case the
data is collected and firewalled from the decision); GDPR Art. 9(1) special-category data and social
network data under CCD2 Art. 18; and, in the US, age except as permitted for an "empirically derived,
demonstrably and statistically sound" credit scoring system, with a hard prohibition on discounting
the elderly (Reg B §1002.6(b)(2)).

What testing must exist, as artifacts with owners and dates:

| Test                                               | Question                                                                                                                        | Cadence                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Disparate treatment scan**                       | Does any input, rule or override path key on a protected characteristic or a near-perfect proxy?                                | Every model or ruleset change       |
| **Adverse impact ratio / standardised difference** | Do approval, pricing and limit outcomes differ by protected class beyond a stated threshold?                                    | Quarterly, per product, per channel |
| **Less-discriminatory-alternative search**         | Does a comparably predictive model with a smaller disparity exist? Document the search, not just the conclusion                 | On each material model rebuild      |
| **Proxy strength analysis**                        | How well does each feature predict the protected class? Rank and justify retention of high-proxy features on business necessity | On each rebuild                     |
| **Override analysis**                              | Do human overrides move outcomes in a protected-class-correlated direction?                                                     | Quarterly                           |
| **Pricing distribution analysis**                  | Discretionary spread and fee waivers by class and by originator/broker                                                          | Quarterly                           |

Because the US protected-class data is generally not collected outside mortgage, testing uses proxy
methods (BISG for race/ethnicity, name-based for sex). **Say in the methodology document that the
proxy is a proxy, and state its error rate.** Presenting a BISG-derived disparity as a measured one is
its own finding.

---

## 5. Amortisation and the effective interest rate

The arithmetic — instalment derivation, day-count, rounding, total-preserving allocation, the
schedule generator itself — is `finance-expert`'s `money-arithmetic.md`. What follows is
what the _bank_ must produce and keep.

### 5.1 Two schedules, always

|              | Contractual schedule                                                  | EIR / amortised-cost schedule                                                                                          |
| ------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Purpose      | What the customer owes; arrears letters; redemption statements; court | Interest income; carrying amount; ECL discounting                                                                      |
| Rate         | Contractual nominal rate                                              | EIR, fixed at initial recognition (IFRS 9 Appendix A)                                                                  |
| Base         | Outstanding principal                                                 | **Gross carrying amount** = principal ± unamortised fees, costs, premiums, discounts                                   |
| Fees         | Charged when incurred                                                 | Integral fees and directly attributable incremental costs are spread _inside_ the interest line (IFRS 9 B5.4.1–B5.4.3) |
| Changes with | Contract events                                                       | Estimate changes, floating-rate resets, modifications                                                                  |

Worked, and verified with `python3`. A EUR 200 000 term loan, 5 years, monthly in arrears, 6.00%
nominal p.a., with a EUR 2 000 arrangement fee received at drawdown and EUR 500 of directly
attributable incremental origination cost:

| Quantity                                              | Value           |
| ----------------------------------------------------- | --------------- |
| Contractual monthly payment                           | **3 866.56**    |
| Sum of contractual payments                           | 231 993.60      |
| Initial gross carrying amount (200 000 − 2 000 + 500) | **198 500.00**  |
| **Monthly EIR** solving PV(payments) = 198 500        | **0.005261216** |
| EIR, nominal annual (×12)                             | 6.313460%       |
| EIR, effective annual                                 | 6.499393%       |
| Month-1 interest **income** (198 500 × EIR)           | **1 044.35**    |
| Month-1 contractual interest (200 000 × 0.5%)         | 1 000.00        |
| Difference = month-1 fee/cost amortisation            | **44.35**       |
| Gross carrying amount at month 12                     | 163 636.12      |
| Contractual principal at month 12                     | 164 639.37      |
| Unamortised net fee at month 12                       | **1 003.25**    |

The 44.35 is the entire point. It is not a fee posting; it is _interest income_. A system that posts
fee amortisation as a separate revenue line and interest at the contractual rate produces the right
total and the wrong two numbers, and the FINREP interest-income and fee-income splits will both be
wrong (B3).

### 5.2 The recalculation rules — get these four right and the rest follows

| Event                                                                              | IFRS 9 treatment                                                                                 | Effect on EIR                    | Effect on carrying amount                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------- | ---------------------------------------------- |
| **Floating-rate reset** tracking market rates                                      | B5.4.5: periodic re-estimation of cash flows to reflect movements in market rates                | **EIR is revised prospectively** | No catch-up gain or loss                       |
| **Change in estimated cash flows** on a fixed-rate instrument (not a modification) | B5.4.6: recompute gross carrying amount as PV of revised estimated flows at the **original** EIR | Unchanged                        | **Catch-up adjustment to P&L**                 |
| **Non-substantial modification** (including most forbearance)                      | 5.4.3: recompute gross carrying amount as PV of renegotiated flows at the **original** EIR       | Unchanged                        | Modification gain/loss to P&L immediately      |
| **Substantial modification**                                                       | Derecognition (3.2.3); recognise a new asset at fair value                                       | **New EIR**                      | Derecognition gain/loss; new asset may be POCI |

The "substantial vs non-substantial" boundary for _assets_ is a qualitative judgement, not the 10%
test that IFRS 9 prescribes for liabilities. Whatever policy you adopt, it must be written, applied
consistently and testable, because it decides whether a forbearance case produces a modification loss
or a derecognition — and those land in different FINREP cells.

### 5.3 The four servicing events that force a recalculation

- **Payment holiday / deferral.** If interest continues to accrue and is added to the balance, this is
  a change in estimated cash flows at minimum and usually a modification. Capitalising the deferred
  interest changes the terminal payment; extending the term changes the EIR only if the modification
  is substantial. The customer-facing figure that must be produced: the _new_ total cost of credit and
  the _new_ maturity, not just "your payments resume in three months".
- **Capitalised arrears.** Arrears rolled into the balance are a concession to a borrower in financial
  difficulty in almost every case, which means: forbearance flag, FINREP reporting, a probation
  period, and the NPV-loss test against the **1% threshold** in the default definition (§7.5). Systems
  that let a collections agent capitalise arrears with a single click and no forbearance case are the
  most common source of under-reported forbearance.
- **Variable-rate recalculation.** Two design choices with different customer outcomes: hold the term
  and change the payment, or hold the payment and change the term. Which one applies must be a
  property of the versioned product definition (B9), not of the code path that happens to run.
- **Terminal-payment adjustment.** Rounding each instalment to the minor unit leaves a residue. For a
  GBP 175 000 mortgage at 4.49% over 300 monthly payments of 971.71, the residue after 300 level
  payments is **+2.18** — the final payment must absorb it. The rule ("the final instalment is the
  balancing figure") must be in the product definition and identical in the schedule generator, the
  redemption-statement service and the arrears calculator, or a customer who redeems at month 299 gets
  a figure that does not match their statement.

---

## 6. Servicing

### 6.1 Disbursement

Disbursement is a payment, and it is where the loan asset and the payment obligation meet. It is
idempotent (M7), reversible only by a compensating posting (M3), and it is the moment the arrangement
becomes an AnaCredit instrument and a large-exposure line. Split disbursements (to a solicitor, to a
dealer, to a refinanced lender, to the customer) each need their own instruction, their own
settlement confirmation and their own failure handling — the loan is drawn when the _money leaves_,
not when the instruction is created. See `payments-and-messaging.md`.

### 6.2 Repayment allocation order is a policy decision with conduct consequences

The order in which a receipt is consumed — charges, insurance, arrears interest, accrued interest,
current instalment, oldest arrears, principal — determines how fast the customer gets out of debt and
how much they pay. It is not a technical detail.

| Order                       | Effect                                                                                               | Where it is mandated or prohibited                                                                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fees and charges first      | Maximises fee recovery, slows arrears cure, can leave the customer permanently one instalment behind | Widely criticised; in UK arrears cases it interacts with the CONC 7 / MCOB 13 forbearance duties                                                                                                                                                                                                                     |
| Oldest arrears first        | Cures the oldest missed instalment, which _reduces DPD correctly_                                    | The default assumption behind DPD counting (§7.1)                                                                                                                                                                                                                                                                    |
| Highest interest rate first | Minimises customer cost                                                                              | **Mandated** in the US for credit-card payments above the minimum: Reg Z **§1026.53** requires allocation of the excess to the highest-APR balance first (with a narrow deferred-interest exception in the final two cycles). **Mandated** in the UK for credit cards and retail revolving credit by **CONC 6.7.4R** |
| Pro rata across balances    | Neutral, and almost always worse for the customer than highest-rate-first                            | Not permitted where the above rules bite                                                                                                                                                                                                                                                                             |

Whatever order you choose must be (a) in the versioned product definition, (b) identical in the
posting engine, the arrears engine and the redemption calculator, and (c) reproducible against a
historical balance (B9). Changing it is a product change with a customer-outcome assessment, not a
config tweak.

### 6.3 Overpayment, early settlement, redraw

| Event                      | What must happen                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Overpayment**            | Decide and disclose: does it reduce the balance immediately (saving interest) or sit in a suspense/reserve? Does it reduce the term or the payment? Both are lawful; only one is what the customer expected. Interest recalculation is immediate on the amortised-cost schedule                                                                                                                        |
| **Early settlement quote** | The figure is prescribed in most consumer regimes — the EU CCD rebate rules and the UK Consumer Credit (Early Settlement) Regulations 2004 use a _statutory_ formula with a deferment period, not the lender's own arithmetic. The quote has a validity window and a stated basis; producing it from the contractual schedule when the statute prescribes a different one is a redress event           |
| **Early repayment charge** | Must be a reasonable pre-estimate of cost (MCOB 12.3.1R) or within the directive cap; it is a fee posting (M16), and it interacts with the EIR because it was contemplated at initial recognition                                                                                                                                                                                                      |
| **Redraw / offset**        | A redraw facility means the "balance" is a net figure over a facility with an available limit — so the _undrawn_ portion is a commitment with a CCF and an ECL. Offset mortgages reduce the interest-bearing balance without reducing the loan: the deposit stays a deposit (a liability, in scope for deposit insurance and LCR) and the loan stays a loan. Netting them in the ledger is wrong twice |
| **Restructure**            | Any change to rate, term, payment or amount is a modification (§5.2). If the borrower is in financial difficulty, it is _also_ forbearance. Product transfers and rate switches for borrowers **not** in difficulty are modifications but not forbearance — the distinction must be made by evidence, not by which team processed it                                                                   |

---

## 7. Arrears and collections

### 7.1 DPD counting and the partial-payment trap

Days past due are counted from the **due date of the oldest unpaid contractual instalment**, with
receipts applied to the oldest arrears first. Two wrong methods are common and both understate DPD.

The broken implementations:

```python
# WRONG 1 — any payment resets the clock
if payment_received_this_month: dpd = 0

# WRONG 2 — convert an arrears amount into days with a 30-day proxy
dpd = int((arrears_amount / contractual_instalment) * 30)
```

Worked. Instalment 500, due on the 1st of each month. January and February are missed; 500 is
received in March and 500 in April. As at 5 April:

| Method                                              | Result     | Verdict                                                  |
| --------------------------------------------------- | ---------- | -------------------------------------------------------- |
| Days since the oldest unpaid instalment (1 January) | **94 DPD** | Correct. Past the 90-day default trigger                 |
| Days from the second unpaid instalment (1 February) | 63 DPD     | Wrong — a receipt was applied to the wrong instalment    |
| `arrears / instalment × 30` proxy                   | 60 DPD     | Wrong, and structurally biased downward                  |
| "A payment arrived, reset"                          | 0 DPD      | Catastrophically wrong — suppresses a regulatory default |

The difference between 94 and 60 is the difference between a defaulted, non-performing, Stage 3
exposure carrying a calendar-provisioning clock, and a Stage 2 exposure. It moves capital, provisions
and the NPE ratio. Under the EU framework the counting rules for what constitutes a _material_
obligation and how DPD are counted are set by CRR Art. 178 and the EBA Guidelines on the definition of
default; they are not the lender's to choose.

**Cure** is a definition, not an event: the exposure returns to non-arrears when the arrears amount
falls below the materiality threshold _and_ stays there. Regulatory cure out of default requires a
minimum **probation period** — at least one year for exposures defaulted because of a forbearance
measure — and re-defaulting inside the probation restarts it.

### 7.2 Buckets and what they are for

| Bucket        | Typical trigger                       | What it drives                                                                                                                                                                                                                                                     |
| ------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pre-arrears   | Behavioural signal, no missed payment | Intervention duty; no accounting or prudential effect                                                                                                                                                                                                              |
| 1–29 DPD      | Instalment missed                     | Operational collections only                                                                                                                                                                                                                                       |
| 30+ DPD       | Instalment missed 30 days             | **IFRS 9 rebuttable presumption of significant increase in credit risk** (5.5.11)                                                                                                                                                                                  |
| 60–89 DPD     |                                       | Escalation; usually the last chance for a non-default forbearance                                                                                                                                                                                                  |
| **90+ DPD**   | On a _material_ obligation            | **Regulatory default** (CRR Art. 178) and **non-performing** (CRR Art. 47a); US: nonaccrual under call report instructions unless well secured and in process of collection                                                                                        |
| 120 / 180 DPD |                                       | US retail charge-off under the FFIEC **Uniform Retail Credit Classification and Account Management Policy**: 120 cumulative days for closed-end retail, 180 for open-end; residential real estate and home equity charged down to net realisable value at 180 days |

The 30-day IFRS 9 presumption is _rebuttable_, and the 90-day default trigger is _not_ (in the EU,
outside the narrow options in the CRR). Do not implement them with the same mechanism.

### 7.3 Pre-arrears intervention

In the UK this is an explicit duty: CONC 6.7.2R requires a firm to monitor a customer's repayment
record for signs of actual or possible repayment difficulties and to take appropriate action, and
MCOB 13.3 imposes the equivalent in mortgages, reinforced by the Consumer Duty's consumer-support
outcome. Engineering consequence: you need behavioural triggers (minimum-payment-only streak, credit
utilisation ramp, direct-debit failure, a first missed payment on _another_ product with the same
bank) wired to contact workflows with evidenced outcomes (B11). "We sent an email" is not evidence of
appropriate action; "we contacted, offered these options, recorded the response" is.

### 7.4 The forbearance taxonomy and its reporting consequence

Forbearance is a **concession** (a modification of terms, or a refinancing) granted to a debtor who
is, or is about to be, in **financial difficulty**. Both limbs are required. A rate switch offered to
every customer at the end of a fixed period is not forbearance; the same rate switch offered because
the customer told you they cannot pay is.

| Measure                         | Mechanics                                               | Accounting                                                 | Prudential                                             |
| ------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| Payment holiday / deferral      | Payments suspended, interest usually continues          | Modification; catch-up or PV recalculation at original EIR | Forbearance flag; NPV-loss test                        |
| Term extension                  | Maturity pushed out, payment falls                      | Modification                                               | Forbearance flag; NPV-loss test                        |
| Interest-only period            | Principal suspended                                     | Modification                                               | Forbearance flag                                       |
| Rate reduction                  | Below-market rate for a period or permanently           | Modification, often material NPV loss                      | Very likely default via the diminished-obligation test |
| Arrears capitalisation          | Arrears added to principal                              | Modification                                               | Forbearance flag; frequently triggers default          |
| Partial debt forgiveness        | Principal written down as part of an agreement          | Derecognition of the forgiven part                         | Default; the forgiven amount is a loss                 |
| Refinancing with a new facility | Old facility repaid by a new one on concessionary terms | Assess for derecognition                                   | Forbearance travels to the _new_ exposure              |

Reporting consequence, and it is severe: a forborne exposure is **flagged in FINREP for years after
the concession**. Performing-forborne carries a **two-year probation period** before the forbearance
flag can be removed, and non-performing-forborne requires a minimum **one-year cure** before it can
move to performing (and then starts the two-year performing-forborne probation). A bank whose systems
clear the flag when the arrears clear will under-report forborne exposures by an order of magnitude
and will fail the first thematic review that touches it.

### 7.5 Default — the regulatory definition, and what changed in 2026

Under **CRR Art. 178**, default occurs when either:

1. the obligor is **more than 90 days past due** on a **material** credit obligation; or
2. the institution considers the obligor **unlikely to pay** in full without recourse to actions such
   as realising security.

**Materiality** is set by Commission Delegated Regulation (EU) 2018/171: an _absolute_ component
capped at **€100 for retail** and **€500 for non-retail** exposures, plus a _relative_ component of
**1% of the total on-balance-sheet exposures** to the obligor. **The actual figures are set by each
competent authority within those caps, so they vary by Member State** — they are dated reference data
with a named owner (B2), never a constant. Some jurisdictions historically applied a 180-day option
for certain property-secured retail and public-sector exposures; check whether it survives in your
jurisdiction under CRR3 rather than assuming.

**Verified 2026 change.** The EBA amended its Guidelines on the application of the definition of
default: **EBA/GL/2026/05**, published with a compliance deadline of **17 September 2026** and an
**application date of 19 October 2026**. The substantive changes:

- **"Distressed restructuring" is replaced by "diminished financial obligation due to a forbearance
  measure"**, tracking the CRR3 amendment to Art. 178 made by Regulation (EU) 2024/1623.
- The **1% net-present-value threshold** for deciding whether a forbearance measure produces a
  diminished financial obligation is **retained** — the EBA explicitly rejected raising it to 5%.
  Below the threshold, institutions must still assess other unlikeliness-to-pay indicators.
- For **non-recourse factoring**, the exceptional treatment of days past due at the individual invoice
  level moves from **30 to 90 days**.
- The **one-year minimum probation period** for exposures defaulted because of a forbearance measure
  is unchanged, aligned to CRR Art. 47a.

Engineering consequence: the NPV test is a _computation the lending system must run at the moment a
concession is agreed_, at the original EIR, producing a stored result with the inputs. It cannot be a
quarterly batch, because default classification must be right on the day.

### 7.6 Conduct rules on collections

| Rule                                                | Substance                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **US — Reg F** (12 CFR 1006, effective 30 Nov 2021) | Presumption of harassment at more than 7 call attempts in 7 days per debt, or a call within 7 days of a conversation; validation notice content and timing; consumer control over email/text and a required opt-out; limited-content messages; **prohibition on suing or threatening to sue on time-barred debt** |
| **US — FDCPA**                                      | Applies directly to third-party collectors; first-party creditors are exposed through UDAAP instead, which is not narrower                                                                                                                                                                                        |
| **UK — CONC 7**                                     | Arrears, default and recovery: no misleading pressure, forbearance duty, treatment of vulnerable customers, restrictions on charges, requirement to suspend pursuit while a dispute is investigated                                                                                                               |
| **UK — MCOB 13**                                    | Mortgage arrears: repossession as a last resort, evidence of the alternatives considered, restrictions on arrears charges                                                                                                                                                                                         |
| **EU**                                              | EBA Guidelines on arrears and foreclosure (mortgage), plus the Credit Servicers and Credit Purchasers Directive (EU) 2021/2167 for sold portfolios                                                                                                                                                                |
| **Everywhere**                                      | Vulnerability. A customer disclosing a health condition, bereavement or coercive control changes what the bank may do. That disclosure is special-category data: it must be actionable in the collections journey **and** firewalled from credit decisioning (§4.3)                                               |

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

## Where to check the current text

| Topic                                                                      | Source                                                                                                                            |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| CRR (default, NPE, backstop, CRM, CCF)                                     | EBA Interactive Single Rulebook — https://www.eba.europa.eu/regulation-and-policy/single-rulebook                                 |
| EBA Guidelines on the definition of default (as amended by EBA/GL/2026/05) | https://www.eba.europa.eu/activities/single-rulebook/regulatory-activities/credit-risk/guidelines-application-definition-default  |
| EBA Guidelines on loan origination and monitoring (EBA/GL/2020/06)         | https://www.eba.europa.eu/activities/single-rulebook/regulatory-activities/credit-risk/guidelines-loan-origination-and-monitoring |
| EBA RTS on off-balance-sheet items and UCC constraints (18 Aug 2025)       | https://www.eba.europa.eu/activities/single-rulebook/regulatory-activities/credit-risk                                            |
| US model risk — SR 26-2                                                    | https://www.federalreserve.gov/supervisionreg/srletters/SR2602.htm (OCC 2026-13; FDIC FIL-15-2026)                                |
| Regulation B §1002.9 (adverse action)                                      | https://www.ecfr.gov/current/title-12/chapter-X/part-1002/section-1002.9                                                          |
| CFPB withdrawn guidance (incl. Circulars 2022-03, 2023-03, 2024-06)        | https://www.consumerfinance.gov/compliance/guidance/withdrawn-guidance/                                                           |
| Interagency Policy Statement on ACL (Revised April 2023)                   | https://www.fdic.gov/news/financial-institution-letters/2023/fil23017.html                                                        |
| EU AI Act as amended by the AI Omnibus, Reg. (EU) 2026/1744                | https://eur-lex.europa.eu/eli/reg/2026/1744/oj                                                                                    |
| Consumer Credit Directive 2 — Dir. (EU) 2023/2225                          | https://eur-lex.europa.eu/eli/dir/2023/2225/oj                                                                                    |
| FCA Mortgage Rule Review (PS25/11, CP26/18)                                | https://www.fca.org.uk/firms/mortgage-rule-review                                                                                 |
| FCA Handbook — CONC, MCOB                                                  | https://www.handbook.fca.org.uk/                                                                                                  |
| IFRS 9                                                                     | https://www.ifrs.org/issued-standards/list-of-standards/ifrs-9-financial-instruments/                                             |
| ASC 326 / CECL                                                             | https://www.fasb.org/ (ASU 2016-13, ASU 2022-02)                                                                                  |
| AnaCredit Regulation (EU) 2016/867 and manual                              | https://www.ecb.europa.eu/stats/money_credit_banking/anacredit/                                                                   |

## Review questions

1. Show me the decision record for a specific declined application from eighteen months ago. Does it
   contain the model version, the feature values as used, the ranked drivers of _that_ decision, the
   cutoff and its reference-data id, and any override with its authorising role — all stored at
   decision time, not regenerated (B14)?
2. Reproduce the 31 December provision for a named portfolio from stored inputs. Does every exposure
   land in the same stage for the same reason, and does the total agree to the cent with what was
   reported (B18)?
3. Produce the bridge from the ECL model output to the provision balance in the general ledger for the
   last reporting date. Is every line explained and owned, or is there a residual described as
   immaterial (B3)?
4. For a loan that received a partial payment while two instalments were outstanding, show the DPD
   the system recorded and the method used. Was it counted from the oldest unpaid instalment?
5. How many exposures carry a forbearance flag, and how many of those are inside a probation period?
   Show the flag removals in the last twelve months and the evidence that each probation completed.
6. What is the NPE classification date on your oldest non-performing exposure, and can you show it
   survived your last core migration? What CET1 deduction does the calendar backstop produce today
   and next year?
7. Show the overlay register: for each post-model adjustment, the owner, the rationale, the
   quantification method, the allocation to exposures, the approval, and the release trigger with a
   date. How many overlays are older than four quarters?
8. Show the fair-lending testing pack: the adverse impact ratios by product and channel, the
   less-discriminatory-alternative search for the last model rebuild, the proxy-strength analysis, and
   the override analysis. Where a proxy method was used to infer protected class, is its error rate
   stated?
9. Take twenty loans from the live book with payment holidays, capitalised arrears and part
   redemptions in their history. Replay them through the schedule engine from origination. Do all
   instalments, accruals, month-end balances, the EIR and the redemption figure agree to the minor
   unit (B9)?
10. Which model in your inventory is the SICR trigger set, who owns it, when was it last independently
    challenged and back-tested, and what did the back-test say about the default-rate multiple between
    Stage 1 and Stage 2 (B5)?
