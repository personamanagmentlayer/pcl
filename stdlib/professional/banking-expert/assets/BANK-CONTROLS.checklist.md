# Bank controls checklist — `<Harbour Savings launch / Q4 2026 examination>`

> Completed and signed **before a launch** and **before an examination**, and re-run before any
> change that widens the institutional surface: a new product, a new entity, a new rail, a new
> partner, a new jurisdiction, a core migration.
>
> **How to answer an item.** Every line is phrased so it can only be answered by pointing at
> something a second person can open: a query, a test name, a run id, a timestamped record, a
> measured elapsed time, a signed document. "Yes", "that's covered by policy" and "it's in the design
> doc" are not answers. Write the evidence next to the box:
>
> `- [x] Show the elapsed time of the last exit rehearsal for the core platform — **evidence:** rehearsal record `EXIT-2026-03-11`, extract completed in 9h04m; full stand-up not attempted (waived, W-3).`
>
> The money layer is assumed, not restated: run
> `finance-expert/assets/MONEY-CONTROLS.checklist.md` first. This checklist starts where that one
> ends.
>
> **An unchecked item is a launch blocker.** It may be waived only with a named owner, a written
> rationale and a review date, recorded in the waiver table at the end — never by consensus in a
> meeting, and never by whoever is closest to the deadline.

## 1. Ledger of record and reconstructability (B1)

- [ ] **Produce** a single-customer-view extract in the resolution authority's format, for a past
      close of business, and state the elapsed time. Not "we can" — the file and the clock.
- [ ] Show the query that answers "who is owed what, as at `<past date>`" using **only** systems the
      institution controls, derived from postings rather than a stored balance (`finance-expert` M1),
      with no call to a partner, vendor or middleware provider.
- [ ] Name every system that holds a monetary sub-ledger for this institution's liabilities. For each
      one not under the institution's control, show the daily reconciliation and the last break.
- [ ] Where beneficial-owner records sit behind an intermediary, show the record in **the
      institution's own** account records that discloses the fiduciary relationship, and show that
      every tier of a multi-tier chain is disclosed.

## 2. Regulatory parameters as versioned data (B2)

- [ ] Show the parameter store: every regulatory rate, threshold, factor, shock magnitude and
      deadline, each with `effective_from`, `effective_to` and a named owner.
- [ ] Run the CI check that greps calculation and monitor code for those values as literals, and show
      it failing on a deliberately introduced constant.
- [ ] Show a parameter with a **future** effective date and the check that fails the build if no
      implementing change is merged before it bites.
- [ ] Show the last verification log entry: which parameter, checked against which primary text, on
      what date, by whom — including entries where nothing changed.
- [ ] Show the phase-in factors that step on calendar dates (output floor: 50% 2025, 55% 2026,
      60% 2027, 65% 2028, 70% 2029, 72.5% 2030) held as data, and the calculation reading them by id.

## 3. Lineage and reconciliation (B3)

- [ ] Open the machine-readable lineage artifact and walk one reported line item back to source
      columns in source systems. A diagram in a slide deck is not this.
- [ ] Show the prudential figure, the statistical figure and the accounting figure for the same
      concept side by side, and either their equality or the named bridge that explains the
      difference.
- [ ] Show the test that re-derives a reported figure from postings for a random past reference date
      and asserts equality to the minor unit.
- [ ] Show the ad-hoc query capability under stress: a dataset, its owner, and the record of the last
      drill in which an unplanned question was answered against it under a time limit.
- [ ] Show that every reported figure is derived from the ledger rather than an operational table
      (`finance-expert` M19), and the break register with owners and ages behind it (M9).

## 4. Clocks and monitors (B4)

- [ ] Open the obligation register and show that every row has an owner who is a person, a monitor
      that is a named check, and an evidence artifact that is a record id or a path.
- [ ] Pick a clock at random and **make its monitor fire**. Show the alert, the destination and the
      acknowledgement.
- [ ] Show the warning threshold calculation for that clock and the reasoning for why the slowest
      realistic human response still lands inside the deadline.
- [ ] Show the pre-populated incident notification artifact for a major ICT incident, and the last
      time it was produced under a synthetic trigger with the elapsed time recorded.
- [ ] Confirm and show where it is recorded that the weekend and holiday extension for incident
      notification does **not** apply to a credit institution.

## 5. Behavioural models (B5)

- [ ] Show the model inventory entry for every behavioural assumption feeding a prudential number:
      deposit beta, non-maturity deposit profile, prepayment, drawdown, recovery, attrition.
- [ ] For the deposit model, show the data window and demonstrate it spans more than one rate regime.
      A window starting after the last regime change is a finding.
- [ ] Show the independent challenge record and who signed it — a person outside the model owner's
      reporting line.
- [ ] Show the last back-test, its exception count and what happened to the exceptions.

## 6. Classification and hedging evidence (B6)

- [ ] Show the classification tag on the portfolio (held-to-maturity, available-for-sale, or the
      local equivalent) and the audit trail of every transfer between categories, with the approver.
- [ ] Show the hedge designation documentation for a named relationship, its effectiveness testing
      and the last test result.
- [ ] Show the sensitivity tool that answers "what does reclassifying this do to capital" **before**
      the decision, and the last time it was run for a real proposal.
- [ ] Show where unrealised gains and losses flow through to capital under the applicable regime, and
      the parameter that governs any opt-out or transition — held as dated data, not assumed.

## 7. Intraday liquidity (B7)

- [ ] Show the intraday position for a chosen date, broken out **per legal entity, per currency and
      per settlement system** — not a single end-of-day number.
- [ ] Show what the position looks like at 03:00 on a Sunday for a product on an instant rail, and
      the monitoring that covers it. If the answer is "the day is closed", the product is not.
- [ ] Show the alert that fires before the intraday buffer is consumed, and the last time it fired.
- [ ] Show the collateral position: what is pre-pledged, where, valued when, and the record of the
      last live test draw against the central bank facility.

## 8. The two capital stacks (B8)

- [ ] Show the standardised calculation and the modelled calculation for the same reference date, at
      every level of consolidation the rules require.
- [ ] Show that the standardised run is a **production path** — in the pipeline, scheduled, monitored
      — and show the pipeline failing when it does not complete.
- [ ] Show the phase-in factor applied, read from the parameter store by id, and the report stating
      which parameter version was used.
- [ ] Show that both stacks ran on the **same snapshot** of positions, and the check that asserts it.

## 9. Product definition and reproducibility (B9)

- [ ] Open the single versioned product definition and show the rule that decides whether rate bands
      are **marginal or whole-balance**, stated in words.
- [ ] Reproduce the accrual for a named account for a named past month **from the definition alone**,
      and show it equals what was posted, to the minor unit.
- [ ] Show that a superseded version is still executable — the code exists and its tests pass. A
      version whose implementation has been deleted cannot reproduce a historical balance.
- [ ] Show the golden test suite for the product and the tests covering: band boundaries, leap day,
      mid-period rate change, promotional expiry, back-dated posting, negative rate, closure.
- [ ] Name any behaviour that exists only in a core parameter table, a batch job or one person's
      memory, and show where it is tracked as undocumented behaviour.

## 10. Daily accrual (B10)

- [ ] Show yesterday's accrual journal and its tie-out to the general ledger.
- [ ] Show the completeness check: accounts open vs accounts accrued, and what happens when the
      difference is non-zero.
- [ ] Show the residue carry (`finance-expert` M5): a month of daily rounded postings summing to the
      mathematically correct total within one minor unit, and the field carrying the unrounded remainder.
- [ ] Show the handling of a back-dated posting: an adjustment accrual on the current booking date
      with the original value date, and no edit to any prior posting.

## 11. Customer obligations and evidence (B11)

- [ ] For each customer clock, show a **system-produced** record with timestamps: created, actioned,
      communicated, resolved. A spreadsheet compiled for this checklist does not count.
- [ ] Show statement delivery evidence for a named account: statement id, generation timestamp,
      channel, delivery status.
- [ ] Show the rate-change notice records for the last change, per customer, with the release gate
      that would have failed the deploy had the notice period been short.
- [ ] Show the bereavement, vulnerability and dormancy flags and the suppressions they actually
      applied — statements, marketing, collections.

## 12. Screening operating model (B12)

- [ ] Show the screening run record for the customer book: list version, publication timestamp,
      population screened, hits, dispositions.
- [ ] Show the time from a designation entering force to a completed re-screen of the book, measured
      on a real or synthetic designation.
- [ ] Show that the payment path consults a **local decision** and does not make a synchronous
      screening call inside an instant-payment SLA.
- [ ] Show that ISO 20022 messages are screened with ISO-aware rules, not rules written for the
      retired MT formats, and the evidence of the last tuning review.

## 13. Identifier continuity (B13)

- [ ] Trace one payment end to end and show the same end-to-end identifier at every hop and on every
      posting.
- [ ] Show the truncation test at every translation boundary, and what the system does when a field
      will not fit — refuse, not silently trim.
- [ ] Show the count of production messages that were auto-converted or translated from a retired
      format in the last 30 days, and the owner and removal date for each remaining dependency.
- [ ] Show the structured-address completeness figure for outbound traffic, and the plan that owns
      the gap. Industry readiness was poor enough to move a deadline; being on the wrong side of that
      average is not a defence.

## 14. Model decision evidence (B14)

- [ ] Pull a decision made about a customer 6 months ago and show the evidence stored **at decision
      time**: model version, input values, ranked drivers of that decision, cutoff applied, override
      and who made it.
- [ ] Show that the explanation was stored, not recomputed. Re-running today against a redeployed
      model is a different answer and defends nothing.
- [ ] Show the adverse-action or reasons text that was actually sent, and its link to the stored
      drivers.
- [ ] Show the determination of whether the use falls into a category the applicable AI regime treats
      as high-risk, who made it, when, and the date the classification bites — recorded, not
      inferred. A fraud-detection use is generally outside the creditworthiness category; record why
      you concluded what you concluded.

## 15. Third-party inventory and tested exit (B15)

- [ ] Show the inventory reaching **subcontractors** that support a critical function, not just
      direct suppliers.
- [ ] **Show the elapsed time of the last exit rehearsal** for each critical arrangement. Not that a
      plan exists — the measured time and what did not work.
- [ ] Show the register-of-information entries for this scope, complete in the mandatory fields,
      before the annual cycle opens. Lateness in this submission is a data-availability failure, not
      an effort one — show the completeness report that precedes it.
- [ ] For any designated critical third party, show the obligations designation places **on the
      institution**, and confirm nowhere in the assessment treats the provider as de-risked by its
      designation.

## 16. Impact tolerances and testing (B16)

- [ ] Show each important business service's impact tolerance expressed in time **and** in customers,
      value and market impact. Time alone is a named supervisory weakness.
- [ ] Show the last severe-but-plausible test and the measured **response** times — detection,
      decision to invoke, customer communication — not only recovery.
- [ ] Show a tolerance that was **breached** in testing, its remediation, owner and date. A test set
      in which nothing ever breaches is not testing to the tolerance.
- [ ] Show the scoping rationale for important business services, and confirm it is not based on
      competitor substitutability alone.

## 17. Change and cutover readiness (B17)

- [ ] Show the throughput model for the next cutover: arrival rate, drain rate, queue depth by day,
      and the point at which the queue cannot be cleared inside the binding servicing obligation.
- [ ] Show the adverse case run at a materially lower drain rate, and the day the reversion trigger
      fires in it.
- [ ] Show the reversion rehearsal record with its measured elapsed time, and the list of what cannot
      revert once the point of no return has passed.
- [ ] Show the parity evidence: a full accrual, fee and statement cycle shadow-run, diffed to the
      minor unit, on a sample selected for the shapes that break rather than at random alone.
- [ ] Show the decommissioning plan with its own funding, dates and governance, and the current count
      of applications decommissioned against plan.

## 18. Report reproducibility and restatement (B18)

- [ ] Re-run a past reference date and show the output equals what was submitted.
- [ ] Show the nightly replay job and its last difference, and what happened to it.
- [ ] Show the restatement register: cause, approver, supervisor-notification decision and disclosure
      for each entry — including any decision **not** to notify, with its rationale.
- [ ] Show the consistency check between the structured Pillar 3 submission and the corresponding
      prudential return, run before submission.

## 19. Financial-crime programme readiness

- [ ] Show the enterprise-wide risk assessment, its date, and the link from each identified risk to a
      control that exists.
- [ ] Show that compliance resourcing has been scaled to **payment and transaction volume**, with the
      analysis and the date. Volume growing faster than the programme is the pattern enforcement
      actions describe.
- [ ] Show the transaction-monitoring tuning rationale and the last threshold change, its approver
      and its back-test. Thresholds set by engineering without the MLRO or BSA officer are a finding.
- [ ] Show the lookback capability: given a control gap over a past period, the query that identifies
      the affected population and the estimated review effort.

## 20. Supervisory evidence readiness

- [ ] Show the open-findings file: each finding, its agreed remediation date, its owner, and its true
      status — not the status reported at the last committee.
- [ ] Answer, live, on an examiner-nominated account: how do you know this balance is right, and
      where did it come from.
- [ ] Show the record of the methodology changes made since the last examination, and which of them
      the supervisor was told about before they shipped.
- [ ] Show the board or committee minute in which the accountable person accepted the risks recorded
      in this checklist's waiver table.

## Waivers

_An item may be unchecked only if it appears here. A waiver is a risk acceptance by the risk owner,
not a delivery decision. A waiver with no review date is not a waiver._

| #   | Item waived                                                   | Rationale                                                                                                          | Compensating control                                         | Owner (accepts the risk) | Review date    |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------ | -------------- |
| W-1 | `<3.2 — statutory bridge is manual for two quarters>`         | `<Automation lands in Q1; the manual bridge is reviewed by Finance and re-performed by second line>`               | `<Dual re-performance, evidenced>`                           | `<A. Behnke>`            | `<2027-03-31>` |
| W-2 | `<16.5 — accrual-service tolerance untested>`                 | `<Test scheduled; tolerance is asserted, not measured, and is labelled as such in the resilience self-assessment>` | `<Daily accrual completeness monitor>`                       | `<A. Behnke>`            | `<2026-12-15>` |
| W-3 | `<15.2 — full stand-up of the core platform never rehearsed>` | `<Extract rehearsal only; full rehearsal funded in the FY27 plan>`                                                 | `<Contractual step-in rights; data extract tested at 9h04m>` | `<A. Behnke>`            | `<2027-06-30>` |
| W-4 | `<`<item>`>`                                                  | `<`<why, in one sentence a supervisor would accept>`>`                                                             | `<`<what reduces the risk in the meantime>`>`                | `<`<name>`>`             | `<`<date>`>`   |

## Sign-off

| Role                     | Name           | Signed | Date  | What this signature means                                                                                           |
| ------------------------ | -------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------------------- |
| Engineering owner        | `<R. Okonkwo>` | `< >`  | `< >` | `<Every checked item's evidence exists, is current, and can be produced on request without preparation>`            |
| Risk owner (second line) | `<A. Behnke>`  | `< >`  | `< >` | `<The waivers above are accepted risks with owners and review dates; the unchecked items are exactly those waived>` |
| Finance owner            | `<M. Duarte>`  | `< >`  | `< >` | `<The balance-sheet, capital, liquidity and reporting items are correct as evidenced, and the numbers reconcile>`   |

**The rule: an unchecked item is a launch blocker unless it appears in the waiver table with a named
owner and a review date.** An unfilled evidence note means the item is unchecked, whatever the box
says — a ticked box with no evidence beside it is an assertion, and this document exists to replace
assertions with artifacts.
