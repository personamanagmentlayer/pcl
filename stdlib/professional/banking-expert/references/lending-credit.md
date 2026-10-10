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

**Section numbers run across two files.** Sections 1 to 7 are here; sections 8 to 13 - impairment
under IFRS 9 and CECL, non-performing exposures, write-off and recovery, collateral, specialist
lending and the control surface - are in `credit-impairment-and-problem-exposures.md`. A bare
section reference resolves to whichever of the two files holds that number.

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

Sections 8 to 13 - impairment under IFRS 9 and CECL, non-performing exposures, write-off and
recovery, collateral, specialist lending and the control surface - continue in
`credit-impairment-and-problem-exposures.md`. The source table and review questions below cover both
files.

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
