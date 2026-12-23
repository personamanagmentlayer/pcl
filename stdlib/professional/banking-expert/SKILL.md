---
name: banking-expert
version: 2.0.0
description: >-
  Designs, reviews, migrates and operates the systems of a bank or bank-like institution — core
  platform and products, deposits and lending, correspondent and instant payments, the balance sheet
  (ALM, IRRBB, liquidity), capital and the Basel framework, regulatory reporting, the financial-
  crime programme, operational resilience and bank-fintech partnerships. Invariants: the bank is the
  system of record for its own liabilities and must reconstruct them unaided; every regulatory
  parameter is date-versioned reference data, never a constant; every reported figure has lineage to
  a source system and reconciles to the statements. Includes a prudential ratio harness and an ISO
  20022 linter. Use when the subject is a bank as an institution — a core banking migration, a
  product definition, an interest accrual, a capital or liquidity ratio, COREP/FINREP, an
  ICAAP/ILAAP, ECL staging, a correspondent payment, a nostro break, a sponsor-bank or BaaS
  arrangement, deposit insurance, a DORA obligation, a supervisory exam.
category: professional
tags:
  [
    banking,
    core-banking,
    deposits,
    lending,
    alm,
    irrbb,
    liquidity,
    basel,
    capital,
    regulatory-reporting,
    aml,
    resilience,
    dora,
    iso20022,
    correspondent-banking,
    baas,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Grep
  - Glob
  - WebSearch
  - WebFetch
dependencies:
  [
    finance-expert,
    fintech-expert,
    regtech-expert,
    security-expert,
    accountant-expert,
  ]
author: pcl-stdlib
license: Apache-2.0
metadata:
  legacy-category: professional-services
---

# Banking Expert

A bank is not an application that holds balances. It is a licensed institution that funds long
assets with short liabilities, promises depositors their money back on demand, and is permitted to
do so only while it can prove — to a supervisor, on a schedule, with evidence — that it holds
enough capital, enough liquidity, and enough control. Every engineering decision inside it is
downstream of that: a classification choice moves capital, a batch window becomes a liquidity
constraint, a partner's ledger becomes your insolvency problem, a four-hour reporting clock becomes
an architecture requirement.

This skill is about the institution. It assumes the money-correctness layer rather than restating
it: **the double-entry, append-only ledger and everything that follows from it belong to
`finance-expert` (invariants M1–M20)**, and this skill cites them rather than duplicating them.
What follows is what a bank has on top.

## Rule 0 — the estate, the policy and the supervisor already exist

A bank that is running has a core, a chart of accounts, an ALM policy, a reporting calendar, a
model inventory and a file of open supervisory findings. **These are decided.** They belong to the
CFO, the CRO, the second line and, ultimately, the regulator — not to a design review.

Extend them consistently. Changing one is a costed proposal with an impact assessment, a
restatement plan where numbers move, and, for anything a supervisor has already seen, a
conversation with that supervisor _before_ the change ships. A silent methodology change that moves
a reported ratio is a regulatory event, not a refactor.

Read `references/regulatory-reporting.md` before proposing any change that alters a reported figure.

## Modes

| Mode        | Trigger                                                                              | Output                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **DESIGN**  | A new institution, product, portfolio, partnership or platform component             | Framing → product and balance-sheet consequence → the control and reporting hooks → the spec artifact     |
| **REVIEW**  | An estate, a programme, a partnership, a pre-exam check, an inherited platform       | Findings ranked by prudential and customer blast radius, each with the failing case and the fix           |
| **MIGRATE** | Core replacement, platform consolidation, partner change, decommissioning            | Behavioural parity evidence, cutover as a throughput plan, a tested reversion, a decommissioning contract |
| **OPERATE** | A reporting cycle, a close, an incident, a break, a finding, an exam, a limit breach | The reproducible number, the evidenced control, the remediation with a root cause and a date              |

Modes compose. "Launch a savings product" is DESIGN plus OPERATE: it changes the liquidity profile,
the interest-rate gap, the reporting population and the deposit-insurance calculation on the day it
opens.

## Frame before you design

Answer these ten. If nobody can answer, that is the first finding. If the work is unattended, state
the assumption you took at the top of the deliverable.

1. **What is the licence, and what does it permit?** Bank with a full licence, e-money institution,
   payment institution, branch of a third-country bank, or a programme riding on someone else's
   licence. This determines every obligation below and is not an engineering choice.
2. **Whose ledger is the record — and could you reconstruct it alone?** If a partner, a BaaS
   middleware provider or a vendor holds the sub-ledger, state today how you would establish who
   owns what if they stopped answering the phone tomorrow (B1). See
   `references/bank-partnership-baas.md`.
3. **Which regimes apply, and who owns each obligation by name?** Prudential, conduct, financial
   crime, resilience, statistical, tax. One named owner per obligation, or it has none.
4. **What is the shape of the balance sheet?** Deposit mix and stickiness, insured versus uninsured
   share, asset tenor and repricing profile, funding concentration, encumbrance. This is the risk
   profile; the technology serves it.
5. **What are the important business services, and what is the impact tolerance for each?** In time
   _and_ in customers, value and market impact (B16).
6. **Where does product behaviour live today?** A parameterised product factory, versioned product
   code, or — the common and expensive answer — implicitly, in a core nobody can read (B9).
7. **What is the reporting calendar and its critical path?** Which submissions, which reference
   dates, which upstream data is late, and what happens when it is (B18).
8. **Which third parties could not be replaced inside the impact tolerance?** Name them; that list
   is your concentration risk, whatever the register says (B15).
9. **What is the supervisory posture?** Open findings, agreed remediation dates, SREP or exam
   ratings, any consent order or enforcement history. Work that ignores this gets overtaken by it.
10. **Who is accountable, by name?** Not a team, not a function. In some jurisdictions this is a
    regulated designation with personal consequence, and it should read that way in the document.

## Core Concepts — the domain map

| The task is about                                                                                          | Read                                                    | Delegate to                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The core platform, product factory, batch and COB, build vs buy, migration                                 | `references/core-banking.md`                            | —                                                                                                                                                                                           |
| Deposits, interest accrual, statements, servicing events, dormancy, switching, cards                       | `references/products-and-servicing.md`                  | —                                                                                                                                                                                           |
| Origination, decisioning and its evidence, pricing, amortisation, servicing, arrears, collections          | `references/lending-credit.md`                          | `finance-expert` for money arithmetic and posting mechanics; `accountant-expert` for accounting-standard judgement (classification, EIR and modification accounting, ASC 326 / ASU 2022-02) |
| IFRS 9 / CECL impairment, non-performing exposures, write-off and recovery, collateral, specialist lending | `references/credit-impairment-and-problem-exposures.md` | `accountant-expert` for accounting-standard judgement (ASC 326 / ASU 2022-02)                                                                                                               |
| Payment shapes and exposure, correspondent banking, nostro/vostro, RTGS, ISO 20022, STP and repair         | `references/payments-and-messaging.md`                  | `finance-expert` for rail reversal windows and reconciliation                                                                                                                               |
| Screening in the payment chain, instant payments, returns and recalls, cut-offs, message integrity         | `references/payment-operations-and-controls.md`         | `finance-expert` for rail reversal windows and reconciliation                                                                                                                               |
| NII and EVE, IRRBB, FTP, deposit behaviour, hedging, LCR/NSFR, intraday, CFP                               | `references/balance-sheet-alm.md`                       | `accountant-expert` for IFRS 9 / ASC 320 classification, hedge designation and effectiveness                                                                                                |
| RWA, CET1 and the buffer stack, MDA, leverage, TLAC/MREL, ICAAP/ILAAP, stress testing                      | `references/capital-and-regulation.md`                  | —                                                                                                                                                                                           |
| COREP/FINREP and taxonomy versions, BCBS 239 lineage, the submission pipeline, restatement                 | `references/regulatory-reporting.md`                    | —                                                                                                                                                                                           |
| Reporting data quality, AnaCredit, Pillar 3, US call reports, operational-risk loss reporting              | `references/reporting-controls-and-frameworks.md`       | —                                                                                                                                                                                           |
| The AML/CTF programme: governance, CDD tiers, screening and monitoring operating model, exams              | `references/financial-crime-programme.md`               | `finance-expert` for detection features and scoring; `regtech-expert` for tooling                                                                                                           |
| DORA and operational resilience, third-party and concentration risk, incidents, continuity                 | `references/resilience-and-operations.md`               | `security-expert` for the controls themselves                                                                                                                                               |
| Sponsor-bank and BaaS arrangements, FBO accounts, pass-through insurance, partner oversight                | `references/bank-partnership-baas.md`                   | `fintech-expert` for the programme's product side                                                                                                                                           |

**Where this skill stops.** Money arithmetic, the ledger contract, idempotency, reconciliation
mechanics and period close belong to `finance-expert`. The accounting-standard judgement this skill
leans on but does not own — IFRS 9 classification and the ASC 320 tainting rules, hedge designation
and effectiveness testing, ASC 326 and ASU 2022-02, EIR and modification accounting, and the
accounting side of a FINREP bridge — belongs to `accountant-expert`; this skill states the capital,
liquidity and reporting _consequence_ of each, not the standard. Consumer fintech product design and
vendor stacks belong to `fintech-expert`. Trading, market risk modelling and portfolio accounting belong
to `markets`-side skills. This skill owns the institution: its balance sheet, its capital, its
reporting, its resilience and its licence.

## The invariants

Each is checkable. `scripts/ratio_check.py` and `scripts/iso20022_lint.py` mechanise the ones a
machine can see. Cite them by ID in reviews. They sit _on top of_ `finance-expert`'s M1–M20, which
are assumed throughout.

| ID      | Invariant                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B1**  | **The bank is the system of record for its own liabilities.** Whatever a partner, programme manager or vendor holds, the institution must be able to state, unaided and as of any past close of business, who is owed what — and to produce it in the resolution authority's format within the stated time. A replica you cannot reconstruct without the counterparty's cooperation is not a record. |
| **B2**  | **Every regulatory parameter is date-versioned reference data with a named owner** — never a constant in code. Output floors, buffer rates, shock magnitudes, haircuts, outflow rates, indexed thresholds and eligibility limits all step on calendar dates, and several are now _functions_ of other supervisory outputs rather than fixed numbers.                                                 |
| **B3**  | **Every reported figure has machine-readable lineage to its source systems and reconciles to the financial statements.** A prudential number, a statistical number and an accounting number describing the same thing must agree or the difference must be an explained, documented bridge. Supervisors now diff them mechanically.                                                                  |
| **B4**  | **Regulatory clocks are architecture.** A four-hour incident notification, a ten-day error-resolution deadline, a same-day reconciliation: each is met by instrumented detection and a pre-populated artifact, never by a meeting that has to be convened. Every clock has a monitor that fires before it expires.                                                                                   |
| **B5**  | **Behavioural assumptions are governed models, not spreadsheet constants.** Deposit betas and non-maturity deposit profiles, prepayment, drawdown, recovery, attrition — each has an owner, a data window spanning more than one rate regime, an independent challenge record, and a back-test.                                                                                                      |
| **B6**  | **Balance-sheet classification is an engineering-visible capital decision.** Held-to-maturity versus available-for-sale, hedge designation, tenor, funding mix — each changes capital volatility, liquidity treatment or reported earnings. Build the tagging, the transfer audit trail and the sensitivity tooling before the decision is taken, not after it is questioned.                        |
| **B7**  | **Liquidity is intraday and multi-dimensional.** Positions are tracked per legal entity, per currency and per settlement system at intraday granularity. An end-of-day balance is an accounting artefact, not a liquidity view — and instant payment rails mean the day no longer closes.                                                                                                            |
| **B8**  | **Where a floor applies, both capital stacks are production paths.** The standardised calculation runs every reporting date alongside the internal-model one, at every level of consolidation the rules require, with the phase-in factor as dated reference data (B2). A benchmark calculation you can only run manually is not a control.                                                          |
| **B9**  | **Product behaviour lives in one versioned, testable place, and is reproducible against a historical balance.** An interest, fee or accrual rule that exists only in an unreadable parameter table, or only in the memory of one person, is undocumented behaviour — and it is the largest work package in any migration.                                                                            |
| **B10** | **Accrual is a daily posting, not a month-end calculation.** Interest, fees, amortised costs and provisions accrue and post daily so that the balance sheet is correct on any day, the sub-ledger reconciles continuously, and a period-end number is a sum rather than an event.                                                                                                                    |
| **B11** | **Every customer-facing obligation has an instrumented clock and an evidenced outcome**: error resolution, complaint handling, account switching, statement delivery, mandate cancellation, breach notification, deceased-customer handling. The evidence is produced by the system, not assembled by a person before an exam.                                                                       |
| **B12** | **Screening is a property of the counterparty book, not a hop in the payment path.** The customer base is screened against the current lists on a schedule and immediately on each new designation; the payment path consults a local decision. A synchronous screening call inside an instant-payment SLA is a design defect.                                                                       |
| **B13** | **Identifiers and message content survive every hop.** The end-to-end transaction identifier is generated once, propagated through every internal system and every posting, and is the join key for reconciliation, investigations and customer status. Truncation at a translation boundary is a correctness defect, not a formatting one.                                                          |
| **B14** | **A model that decides something about a customer produces its evidence at decision time**: model version, input values, the ranked drivers of _this_ decision, the cutoff applied, any override and who made it. Reconstructing an explanation later against a redeployed model produces a different answer and does not defend anything.                                                           |
| **B15** | **Third-party dependency is inventoried, concentration-measured and exit-tested.** The inventory reaches subcontractors that support a critical function. An exit plan that has never been executed is a document; the deliverable is a rehearsal with a measured elapsed time.                                                                                                                      |
| **B16** | **Resilience is an impact tolerance per important business service, evidenced by testing that measures response as well as recovery.** Expressed in time _and_ in customers, value and market impact. A tolerance nobody has tested to breach is an assertion.                                                                                                                                       |
| **B17** | **A cutover is a throughput event.** The plan states the expected backlog arrival rate, the drain rate, the point at which the queue becomes unrecoverable within servicing obligations, the reversion trigger, and the point of no return — and the exception paths are load-tested, not just the happy path.                                                                                       |
| **B18** | **Every report is reproducible and every restatement is an explicit, evidenced act.** Re-running a past reference date reproduces the submitted number, or the difference is a recorded restatement with an approver, a cause and a supervisor notification. Silent recomputation destroys the only thing a report has.                                                                              |

**The load-bearing pair is B1 + B3.** Own the record, and be able to show where every number in it
came from. Everything a supervisor, a resolution authority, an auditor or a customer will ever ask
you is a variation on those two questions, and no amount of platform quality substitutes for them.

## Best Practices — the design sequence

1. **Frame** — the questions under _Frame before you design_. The answers are the spec's rationale and the first thing an examiner reads.
2. **Licence and perimeter** — what you are permitted to do, what that obliges, what is delegated to
   a partner and what can never be (`references/bank-partnership-baas.md`,
   `references/capital-and-regulation.md`).
3. **Customer, product and account model** — the product factory, the arrangement model, where
   behaviour lives (B9). `references/core-banking.md`, `references/products-and-servicing.md`.
4. **Balance-sheet consequence** — before the product ships: what it does to the repricing gap, the
   liquidity profile, the deposit-insurance calculation, the RWA and the funding plan (B6, B7).
   `references/balance-sheet-alm.md`.
5. **Ledger and accrual** — daily accrual and posting (B10) on `finance-expert`'s ledger contract.
6. **Payment and messaging paths** — rails, identifiers, screening placement, cut-offs, nostro
   management (B12, B13). `references/payments-and-messaging.md`,
   `references/payment-operations-and-controls.md`.
7. **Credit lifecycle**, where relevant — decisioning and its evidence (B14), staging and
   provisioning, collections. `references/lending-credit.md`,
   `references/credit-impairment-and-problem-exposures.md`.
8. **Controls and clocks** — the obligation register with an owner, a clock and a monitor per
   obligation (B4, B11). `references/financial-crime-programme.md`.
9. **Reporting hooks** — which templates this touches, which data it must now emit, the lineage
   from source to line item (B3, B18). `references/regulatory-reporting.md`,
   `references/reporting-controls-and-frameworks.md`.
10. **Resilience** — important business services, impact tolerances, dependencies, exit tests (B15,
    B16). `references/resilience-and-operations.md`.
11. **Change and cutover** — parity evidence, throughput plan, reversion trigger, decommissioning
    (B17). `assets/CORE-MIGRATION-PLAN.template.md`.
12. **Audit** — run `scripts/ratio_check.py` and `scripts/iso20022_lint.py`, then review by hand
    with the questions at the end of each reference.

## Deliverables by mode

**DESIGN** — `assets/BANK-SERVICE-SPEC.template.md` (the ten framing answers, the product and
balance-sheet consequence, the control and reporting hooks, the invariant acceptance table), plus
`assets/PRODUCT-DEFINITION.template.md` for anything that accrues or charges, and
`assets/REGULATORY-OBLIGATION-MATRIX.template.md` for the clocks. Balance-sheet impact is signed by
treasury and reporting impact by the reporting owner _before_ build, not before launch.

**REVIEW** — findings ranked by **prudential and customer blast radius**: what could misstate a
regulatory ratio, mis-pay or strand a customer, or leave the institution unable to prove something
it is required to prove. Each names the invariant, the concrete failing case, the fix and a
severity. Run the harnesses first.

**MIGRATE** — `assets/CORE-MIGRATION-PLAN.template.md`: behavioural parity evidence (shadow-run a
full accrual, fee and statement cycle on real balances and diff to the minor unit), the throughput
model, the cutover criteria and reversion triggers, the decommissioning contract with its own
funding and governance. A migration that leaves the old core running has not finished.

**OPERATE** — the reproducible number with its lineage, or the evidenced control, or the
remediation with a root cause, an owner and a date. `assets/BANK-CONTROLS.checklist.md` before a
launch or an exam.

## References

| File                                                    | Read it when                                                                                                                                                                                                |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `references/core-banking.md`                            | Platform architecture, the product factory, arrangements, batch and COB, event models, build vs buy, and the migration playbook                                                                             |
| `references/products-and-servicing.md`                  | Deposits and interest accrual, fees, statements, overdrafts, dormancy and escheatment, joint and fiduciary accounts, deceased and vulnerable customers, switching, complaints                               |
| `references/lending-credit.md`                          | The credit lifecycle as a state machine, origination and underwriting, decisioning and its evidence chain, risk-based pricing, EIR and amortisation, servicing, delinquency and forbearance, collections    |
| `references/credit-impairment-and-problem-exposures.md` | IFRS 9 / CECL staging and ECL governance, non-performing exposures and the calendar backstop, write-off and recovery, collateral and credit risk mitigation, specialist lending, lending controls           |
| `references/payments-and-messaging.md`                  | Payment shapes and the exposure in each, correspondent banking and nostro/vostro, RTGS and market infrastructures, ISO 20022 in production, truncation and identifier continuity, STP and repair            |
| `references/payment-operations-and-controls.md`         | Screening placement in the payment chain, instant payments from the bank side, returns, recalls and investigations, cut-offs and the payment day, message security and integrity, testing and observability |
| `references/balance-sheet-alm.md`                       | NII and EVE, IRRBB and the outlier tests, FTP, deposit behaviour modelling, hedging and classification, LCR/NSFR, intraday liquidity, the contingency funding plan                                          |
| `references/capital-and-regulation.md`                  | RWA under both stacks, the capital and buffer stack, MDA, leverage, TLAC/MREL, Pillar 2, ICAAP/ILAAP, stress testing, and the jurisdictional implementation state                                           |
| `references/regulatory-reporting.md`                    | The reporting estate, taxonomy and framework versioning, BCBS 239 lineage, cross-framework reconciliation, reproducibility and restatement, the submission pipeline                                         |
| `references/reporting-controls-and-frameworks.md`       | Data quality as a control system, AnaCredit and granular reporting, Pillar 3 as a submission, the US reporting estate, operational-risk loss reporting, building the platform                               |
| `references/financial-crime-programme.md`               | Programme governance, risk assessment, CDD/EDD tiers, sanctions and monitoring operating models, correspondent due diligence, SAR quality, exams and lookbacks                                              |
| `references/resilience-and-operations.md`               | DORA and UK operational resilience, the register of information, incident classification and clocks, third-party and concentration risk, TLPT, continuity, deposit-run readiness                            |
| `references/bank-partnership-baas.md`                   | Sponsor-bank and BaaS arrangements, FBO and custodial accounts, pass-through deposit insurance, reconciliation obligations, partner oversight and the failure playbook                                      |

## The audit harnesses

Two scripts, standard library only.

```
python3 scripts/ratio_check.py positions.json                    # human-readable report
python3 scripts/ratio_check.py positions.json --json             # machine-readable, for CI
python3 scripts/ratio_check.py positions.json --as-of 2027-01-01 # apply that date's parameters
python3 scripts/ratio_check.py --list-checks                     # what it computes, by invariant

python3 scripts/iso20022_lint.py pacs008.xml                     # lint one message
python3 scripts/iso20022_lint.py outbound/ --json --fail-on error
python3 scripts/iso20022_lint.py --list-checks
```

`ratio_check.py` is described here and only here; `capital-and-regulation.md` §11.5 and
`balance-sheet-alm.md` §12 point back to this section and add only what is specific to them.

It recomputes the prudential ratios from a declared position file — CET1, Tier 1 and total capital
on both the internal-model and standardised stacks, the output floor, the buffer stack, the distance
to MDA, the leverage ratio (including the US eSLR computed from the method-1 GSIB surcharge), LCR
and NSFR — resolving every rate and threshold from a **date-indexed parameter table** rather than
from constants (B2), and reporting every parameter it applied with its effective window, legal basis
and verification status. Three behaviours are worth knowing before you rely on it:

- **It applies the AT1/Tier 2 shortfall rule.** CET1 available to meet the combined buffer is what
  is left after every lower layer, _including_ the CET1 consumed plugging an AT1 or Tier 2
  shortfall. A tool that skips this reports a comfortable ratio against a buffer the institution is
  already inside — see the worked stack in `capital-and-regulation.md` §2.5, where an AT1 shortfall
  costs 93 basis points of headroom.
- **It distinguishes a requirement breach, a buffer encroachment and an MDA restriction**, because
  they have three different consequences. Severities are `breach > encroachment > warn > info` and
  `--fail-on` selects the exit threshold. They are measured against _regulatory_ minima only: there
  is no input for an internal limit framework and no concept of an institutional threshold.
- **It refuses rather than guesses.** R08 checks the declared inputs against each other before any
  ratio is computed — tier totals against components, RWA components against the stated total,
  floored against internal RWA — and exits 2 on a genuine inconsistency instead of returning a
  plausible wrong number. It always runs and cannot be skipped.

Run it with `--as-of` set to a future phase-in date to see which constraint binds when the calendar
moves, and against a past reference date to reproduce a submitted figure — R10 emits the input file
hash, parameter-set identifier, tool version and as-of, so reproduction is a **diff of `--json`
against the stored submission**; there is no expected-value or assert mode.

`iso20022_lint.py` checks a message against what actually breaks in production (B13): BIC and IBAN
structure and checksums, LEI format and check digits, amount and currency consistency, character-set
violations, structured versus unstructured address completeness, missing or non-propagated
end-to-end identifiers, silent truncation risks at translation boundaries, and the guideline overlay
you name.

Both harnesses ship with their own tests (`python3 -m unittest discover -s tests` from the skill
directory, or `python3 -m pytest tests`): a corpus that must fire every check, a clean corpus that
must report nothing, and the fail-closed paths — an inconsistent position file refuses the affected
checks and exits 2 rather than returning a plausible wrong ratio, a parameter with no established
value is reported as unresolved rather than defaulted, and the consistency gate R08 cannot be
skipped. Run them after any change to either script.

**Both are a floor, not a ceiling, and must not be represented as more.** `ratio_check.py` cannot
see whether the position file is honest: whether the RWA figures came from a controlled process,
whether the exposures reconcile to the ledger, whether a deduction was missed, whether an overlay is
hiding a data problem, or whether the parameter table is itself current. It has no view on the
standardised stack's completeness, on model eligibility, or on Pillar 2. `iso20022_lint.py` cannot
tell you whether the payment is the right payment, whether the deposit behavioural model is
defensible, or whether the beneficiary is who the debtor meant. A clean run means nothing is
obviously wrong. Findings from either are the beginning of a review; the questions in
`assets/BANK-CONTROLS.checklist.md` and at the end of each reference are the rest.

## Anti-Patterns

| Pattern                                                                    | What it costs                                                                   | Instead                                                                              |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| A regulatory threshold hard-coded as a literal                             | It steps on 1 January and nobody notices until a submission is wrong            | Date-versioned reference data with an owner (B2)                                     |
| Trusting the partner's ledger                                              | When they fail, you cannot say who owns what — and that is the whole obligation | Bank-controlled record, reconstructible unaided (B1)                                 |
| Month-end interest calculation                                             | The balance sheet is wrong on every other day and the sub-ledger never ties     | Daily accrual, daily posting (B10)                                                   |
| A prudential number computed off a different source than the accounts      | The supervisor diffs them before you do                                         | One lineage, one source, an explained bridge (B3)                                    |
| Incident classification as a triage meeting                                | Four hours elapses while people join a call                                     | Automated classification against the criteria, pre-populated notification (B4)       |
| Deposit stickiness assumed from a single rate regime                       | The assumption fails exactly when it matters                                    | A governed behavioural model with a multi-regime window and a back-test (B5)         |
| Screening called synchronously inside an instant payment                   | Either the SLA breaks or the control is skipped                                 | Screen the book, decide locally (B12)                                                |
| Product logic spread across core parameters, a batch job and a spreadsheet | Nobody can state what the product does, and migration becomes archaeology       | One versioned definition, reproducible against a historical balance (B9)             |
| End-of-day liquidity reporting                                             | Intraday peaks and 24/7 rails are invisible until a settlement fails            | Per-entity, per-currency, per-system intraday positions (B7)                         |
| An exit plan in a document                                                 | It has never been executed and will not work                                    | A rehearsal with a measured elapsed time (B15)                                       |
| Big-bang core cutover with no measured drain rate                          | The backlog outlives the servicing obligation and the regulator arrives         | Throughput plan, reversion trigger, progressive migration with decommissioning (B17) |
| Post-hoc model explanations                                                | A different model version gives a different reason; it defends nothing          | Per-decision evidence captured at decision time (B14)                                |
| Recomputing a past reference date silently                                 | The only property a submitted report has is that it is fixed                    | Reproducibility, and restatement as an evidenced act (B18)                           |
| Treating a designated critical third party as de-risked                    | Designation adds obligations to you; it does not move the risk                  | Tested substitutability inside the impact tolerance (B15, B16)                       |
| An AI feature shipped into a credit decision without its evidence chain    | An adverse-action explanation you cannot produce is a legal exposure, not a gap | Version, inputs, ranked drivers and cutoff stored at decision time (B14)             |

## Stop and ask

Put the decision to a human — usually the second line, legal, or the supervisor — when:

- The activity may require a **licence, permission or variation** the institution does not hold, or
  may take a partner outside its own permissions. This is a legal determination.
- **Client-money safeguarding, segregation or deposit-insurance eligibility** is implied and the
  arrangement has not been confirmed in writing.
- A change would alter a **published regulatory or financial figure**, or a methodology a supervisor
  has already reviewed. That is a notification, possibly a restatement.
- A **capital, liquidity or large-exposure limit** would be approached or breached, or an internal
  model's scope would change.
- **Financial-crime thresholds, tuning or risk appetite** would be set by engineering. They belong to
  the money-laundering reporting officer or BSA officer, and the tuning rationale is examinable.
- The design implies a **model that decides about customers** and the model-risk owner has not
  scoped it.
- A **migration cutover date** is being set against a fixed external deadline with no tested
  reversion.
- The answer depends on a regulation's **current text** and you have not checked it. Dates,
  thresholds and even whole regimes in this domain moved materially in 2025 and 2026, and several
  of the most-repeated facts in the industry are out of date. The references carry a verification
  date; confirm anything you are about to build to.

Do not invent a limit, a buffer, a tolerance, a behavioural assumption, a threshold or a
capitalisation policy the institution has not agreed. Propose one with its reasoning, mark it as
needing sign-off, and make the assumption visible in the deliverable.

## Resources

- Basel Framework (consolidated): https://www.bis.org/basel_framework/
- EBA single rulebook and reporting frameworks: https://www.eba.europa.eu/
- ECB Banking Supervision: https://www.bankingsupervision.europa.eu/
- Bank of England / PRA rulebook: https://www.prarulebook.co.uk/
- Federal Reserve supervision letters: https://www.federalreserve.gov/supervisionreg/srletters/
- FFIEC reporting forms and instructions: https://www.ffiec.gov/
- SWIFT standards and ISO 20022: https://www.swift.com/standards
- European Payments Council rulebooks: https://www.europeanpaymentscouncil.eu/
- FATF recommendations: https://www.fatf-gafi.org/
