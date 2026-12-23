# Reporting controls and the individual frameworks

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025-2026; confirm the current text before building to any of them.

The controls that make a reporting estate trustworthy, and the frameworks that exercise them: data
quality as executable checks with owners, AnaCredit and granular reporting, Pillar 3 as a submission
a supervisor can diff, the US estate, operational-risk loss reporting worked end to end, and what it
takes to build the platform.

This continues `regulatory-reporting.md` at section 7 and keeps its numbering. That file's sections 1
to 6 - the reporting estate, taxonomy and framework versioning, lineage, cross-framework
reconciliation, reproducibility and restatement, and the submission pipeline - are assumed here and
not restated, and it carries the primary-source table and the review questions for both files.
A bare section reference resolves to whichever of the two files holds that
number.

---

## 7. Data quality as a control system

### 7.1 The four dimensions, as executable checks

Completeness, accuracy, timeliness and consistency are only useful when each is a query with a threshold, an
owner and a schedule. Written as prose in a policy, they do nothing.

| Dimension    | Executable form                                                             | Example                                                                                                                     |
| ------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Completeness | Row counts and mandatory-attribute fill rates against declared expectations | `NACE code populated for 100% of non-natural-person counterparties in the AnaCredit population`                             |
| Accuracy     | Agreement with an independent source or a recomputation                     | `Reported exposure value = recomputed from EAD components, per instrument, zero tolerance`                                  |
| Timeliness   | Arrival timestamp versus declared cut-off                                   | `95% of source extracts land ≥ 24h before internal freeze; any miss raises to the source owner`                             |
| Consistency  | Cross-framework and cross-period agreement                                  | `AnaCredit outstanding nominal ties to FINREP loans and advances for the overlapping population within the declared bridge` |

```python
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum

class Severity(StrEnum):
    BLOCKING = "blocking"       # cannot submit
    ESCALATING = "escalating"   # can submit, must be signed off explicitly
    MONITORING = "monitoring"   # tracked, trended

@dataclass(frozen=True, slots=True)
class DataQualityCheck:
    check_id: str
    dimension: str
    module: str
    sql: str
    threshold: Decimal
    severity: Severity
    owner_id: str               # a named person in a source or business team
    sla_hours: int              # from failure to first response
    rationale: str              # why this threshold; reviewed annually
```

Note where `owner_id` points: at the person who can _fix the data_, in the source system, not at the
reporting analyst who can only observe it. A DQ framework whose owners are all in the reporting team is a
framework for documenting failure.

### 7.2 Threshold checks and trend checks are different controls

Threshold checks catch breaches of a stated limit. Trend checks catch the thing that is far more common and
far more damaging: a number that is individually plausible but has moved in a way nothing explains.

- **Period-on-period movement** per cell, with an expected-movement band derived from history and from known
  business events. A cell that moves outside its band without an explanation is a blocking item until
  someone explains it — that explanation is also, conveniently, the movement commentary the supervisor wants.
- **Ratio stability**: coverage ratios, average risk weights, default rates, RWA density by portfolio. These
  move slowly in reality; a step change is either a real event or a defect, and you need to know which before
  sign-off, not after.
- **Population stability**: instrument counts, new/matured/modified, counterparty counts by sector. A 3%
  drop in AnaCredit instrument count with no portfolio event is a feed failure.
- **Zero and null appearance**: a cell that was populated for eight quarters and is now zero is the single
  highest-yield check in the whole set, and the cheapest to implement.

### 7.3 Run the supervisor's plausibility checks first

Supervisors and central banks run their own plausibility analysis on what you send, and will come back with
questions. Every one of those checks should already be running inside your pipeline, before submission:

- Cross-template internal consistency (the published validation rules — the floor, not the ceiling).
- Cross-framework consistency: COREP vs FINREP vs AnaCredit vs Pillar 3 (§4, §9).
- Peer-relative outliers: your average risk weight, NPL ratio, LCR composition, cost of risk against the
  published EBA Risk Dashboard / transparency exercise distributions. You will not have the peer data at
  their granularity, but you can compute where you sit against the public aggregates and know which of your
  numbers looks strange before someone else says so.
- Time-series discontinuity across your own submitted history, including across a taxonomy change — the
  discontinuity a framework migration introduces is exactly the one a supervisor asks about.
- Reasonableness of derived ratios against the underlying components.

The rule: **the supervisor should never be the first party to notice something about your data.** If they
are, the finding is not the number — it is the control environment.

### 7.4 The ownership model that makes a failure someone's problem before the deadline

Detection is worthless without a routing model that has teeth (B4):

| Element                   | Requirement                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Named owner per check     | An individual, in the team that owns the _data_, with a named deputy                                                                           |
| SLA measured from failure | Not from the reporting deadline. A check that fires on day 2 and is looked at on day 30 has provided no value                                  |
| Escalation on SLA breach  | Automatic, by time, to a defined ladder ending at an accountable executive — no human decides whether to escalate                              |
| Pre-deadline monitor      | Every submission has a monitor that fires _before_ the deadline, on the trajectory of open breaks, not at the deadline on their existence (B4) |
| Break register            | Open breaks are inventoried with age, value impact and remediation date; ageing is reported to the risk committee                              |
| Repeat-failure trigger    | The same check failing three cycles running triggers a root-cause review, not a third manual workaround                                        |

The last row is the one that prevents the standard degradation: a manual adjustment introduced as a one-off
workaround becomes permanent, then becomes the process, then becomes an undocumented dependency on one
person's spreadsheet. Measure and cap it (§12.4).

---

## 8. AnaCredit and granular reporting

### 8.1 Population and structure

AnaCredit (Reg (EU) 2016/867, ECB/2016/13) is the template case for granular reporting, and the discipline
generalises to every dataset that replaces aggregates with instrument-level records.

| Aspect               | Position                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reporting population | Credit institutions resident in reporting Member States (and, per national decisions, foreign branches); national derogations exist for small reporters                                   |
| Threshold            | **€25,000** — assessed at the level of the debtor's total commitment amount to the observed agent, not per instrument. Crossing it brings _all_ of that debtor's instruments into scope   |
| Debtor scope         | Legal entities and other institutional units — **not** natural persons. Household mortgages are out of scope today                                                                        |
| Frequency            | Monthly for instrument, financial and (where applicable) protection data; quarterly for parts of counterparty reference data. NCB deadlines vary                                          |
| Datasets             | Counterparty reference, instrument, financial, counterparty-instrument, joint liabilities, protection received, instrument-protection received, accounting, and counterparty risk/default |

Two engineering points that decide whether the build works:

**The threshold is a stateful, debtor-level rule.** A debtor that crosses €25,000 brings its whole
relationship into scope, and a debtor that falls below does not silently disappear — the entry and exit
behaviour is defined and must be implemented as such. Implementing the threshold per instrument is a common
and expensive error: it produces a population that never reconciles to the sub-ledger, and it is exactly the
break the NCB's feedback loop surfaces.

**Counterparty reference data is the hard half.** Instrument data comes from the loan system; counterparty
data comes from wherever KYC, credit and onboarding happen to have put it, in whatever quality they left it
(see `core-banking.md` on the customer master). Identifiers, legal form, sector, size class, and the
enterprise/immediate-parent/ultimate-parent chain must be complete and stable. AnaCredit is usually the first
system that forces a bank to admit its counterparty master is not authoritative.

### 8.2 The NCB feedback loop is part of the pipeline

National central banks return data-quality feedback: acceptance/rejection, validation results, plausibility
findings, and cross-checks against other collections (BSI, securities holdings) and against other reporters
via the ECB's counterparty reference dataset (RIAD). Because the same counterparty is reported by multiple
banks, **your description of a counterparty is compared with other banks' descriptions of the same
counterparty.** Persistent disagreement is visible to the supervisor and is yours to resolve.

Treat feedback as an inbound data feed with an SLA, not as correspondence:

1. Ingest feedback files automatically; parse to structured findings.
2. Match each finding to the instruments and attributes that caused it, via lineage (§3).
3. Route to the owner of the _source_ attribute with a deadline.
4. Track recurrence per finding type; a recurring finding is a systemic defect, not a correction.
5. Feed resolved findings back as new DQ checks so the same class cannot recur silently.

### 8.3 NACE Rev. 2.1: a reference-data migration with a hard cut

Verified: **NACE Rev. 2.1 became mandatory for AnaCredit reporting as of 31 January 2026.** Reporters used
NACE Rev. 2 up to and including the 31 December 2025 reference date. The ECB was explicit that only one
version of a code list can be valid at any given time, so AnaCredit got a defined cutover date rather than a
double-reporting period — even though the Commission indicated some other statistics would have one.

This is a textbook B2 event and worth studying as a pattern:

| Property                                  | Consequence                                                                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hard cut, no dual basis in the collection | The mapping must be complete and correct _before_ the first reference date after the cut; there is no run-in period to discover gaps                                                                  |
| Dual basis in the _data_, unavoidably     | Reference dates ≤ 31 Dec 2025 are Rev. 2; ≥ 31 Jan 2026 are Rev. 2.1. Any historical query spanning the boundary must handle both, and a re-run of a pre-cut reference date must use Rev. 2 (§5)      |
| Not a 1:1 mapping                         | Rev. 2 → Rev. 2.1 includes splits and merges. Splits require a business decision per counterparty, not an algorithm; a default mapping applied silently is a data-quality finding waiting to be found |
| Source availability lagged the deadline   | The ECB noted national statistical business registers would only carry the new classification during H2 2025 — so the migration had to proceed on incomplete external reference data                  |
| Blast radius beyond AnaCredit             | Sector classification drives FINREP counterparty breakdowns, large exposures, concentration limits, ESG/Pillar 3 templates and internal credit policy. A code-list version is not a local concern     |

The generalisable rule: a code list is dated reference data with a named owner (B2), stored with effective
dates, never hard-coded, never "the current list", and any code list used across frameworks must migrate
across all of them in a coordinated, dated way with the mapping itself stored as auditable reference data.

### 8.4 IReF: a five-year deferral, not a plan

The Integrated Reporting Framework is the ECB's programme to replace overlapping national statistical
collections (AnaCredit, BSI, MIR, SHS and national add-ons) with one integrated euro-area collection.

**Verified: on 8 June 2026 the ECB announced the roll-out milestones** — public consultation on the draft
IReF Regulation in the **second half of 2027**; a **one-year pilot phase starting in Q2 2030**; **first
official reporting of IReF data in Q2 2031**; followed by an **initial one-year parallel reporting phase**
during which existing statistical reporting within IReF scope continues alongside it. The ECB flags the
timeline as conditional on adoption of the Regulation and the outcome of the consultation.

Any material still citing 2027 or 2029 for IReF is obsolete. Draw the consequence explicitly, because it
changes investment decisions being made now:

> **"We'll fix it in IReF" is now a deferral of roughly five years to first official reporting, and six to
> the end of parallel running.** No duplication, no mapping mess and no quality problem in the national
> collections gets to wait for it. The national collections are the reality for the rest of this decade, and
> anything you defer to IReF you are choosing to run broken until 2031.

What is worth doing anyway, because it is right regardless of IReF and is what IReF will demand:

- **Build the granular layer once, project it many times.** IReF's premise is that everything is derived from
  one granular dataset. That is the correct architecture today; it just gets you the national collections
  cheaply in the meantime.
- **Model to a stable semantic layer**, not to national template shapes, so a future collection is a new
  projection rather than a new pipeline.
- **Treat national add-ons as configuration**, not as forks of the codebase.
- **Do not build an IReF migration programme yet.** Draft-Regulation consultation is in H2 2027; the
  requirements are not stable and anything built to today's draft will be rebuilt. Track it; do not staff it.

---

## 9. Pillar 3 as a submission

**Verified: the EBA Pillar 3 Data Hub went live in January 2026 — institutions began submitting on 26 January
2026 and the hub went live on 28 January 2026.** The EBA describes it as the first time prudential
information from all EEA institutions is publicly accessible through a single, harmonised digital platform.
The transitional phase covered the June, September and December 2025 reference dates, with the full dataset
expected by June 2026; the ITS amendments in framework 4.4 Phase 1 apply from the December 2026 reference
date, and Pillar 3 for small and non-complex institutions follows at December 2027.

The engineering consequence is larger than the operational one:

| Before                                                                                                                                | After                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Disclosure was a PDF, published on the bank's website, assembled by investor relations from a mix of reporting output and manual text | Disclosure is a structured submission to a central platform                                                   |
| Comparison against COREP/FINREP required someone to read the PDF                                                                      | The EBA can diff disclosure against supervisory reporting **mechanically, across all institutions, at scale** |
| An inconsistency was found occasionally, by a diligent analyst                                                                        | An inconsistency is found systematically, and the population of comparisons is complete                       |

Therefore:

> **Pillar 3 must be derived from the regulatory data warehouse, from the same facts that produce COREP and
> FINREP, in the same run — not produced as a document that happens to quote them.**

Concretely:

1. **One fact, many projections.** A disclosure template that restates a COREP figure reads the same
   dimensional fact, not a copy pasted into a document pipeline.
2. **Reconciliation to COREP/FINREP is a blocking pre-submission check** (§4.1), with zero tolerance where
   the template is a direct restatement, and a published bridge where it is not.
3. **Narrative and quantitative content are separated and separately controlled.** Free text is drafted and
   reviewed by people; numbers are generated. A number typed into a narrative table is a defect.
4. **Publication timing is a control.** The disclosure and the supervisory submission describe the same
   reference date and must not diverge because they were produced from different snapshots at different
   times. Same run, same snapshot, same manifest (§5.2).
5. **The versioning problem is the same one as §2.** Disclosure ITS amendments land at December 2026 under
   4.4 Phase 1 while other modules sit on 4.3. Same reference date, different frameworks.

If Pillar 3 is currently produced by a separate team from a separate extract, that is now a structural risk
rather than an inefficiency: the EBA is running the comparison you are not.

---

## 10. The US side

### 10.1 The families

| Report                                  | Filer                                                                  | Frequency                                    | Notes                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **FFIEC 031**                           | Banks with domestic **and** foreign offices                            | Quarterly                                    | Fullest form                                                                                  |
| **FFIEC 041**                           | Banks with domestic offices only, not eligible for 051                 | Quarterly                                    |                                                                                               |
| **FFIEC 051**                           | Banks with **domestic offices only and total assets < $5 billion**     | Quarterly, with reduced content in Q1 and Q3 | The short form                                                                                |
| **FR Y-9C**                             | Bank holding companies / IHCs above the reporting threshold            | Quarterly                                    | Consolidated holding-company financials; the basis for much of the Fed's supervisory analysis |
| **FR Y-9LP / Y-9SP / Y-11 / Y-14A/Q/M** | Parent-only, small BHCs, nonbank subsidiaries, capital-assessment data | Various                                      | Y-14 is the stress-testing collection; a separate discipline and a much heavier granular ask  |
| **FR 2052a**                            | Large firms                                                            | Daily / monthly by category                  | Liquidity monitoring at instrument granularity — see `balance-sheet-alm.md`                   |
| **FFIEC 002**                           | US branches/agencies of foreign banks                                  | Quarterly                                    |                                                                                               |
| **Call Report schedules RC-R**          | All                                                                    | Quarterly                                    | Regulatory capital; the US analogue of COREP own funds                                        |

Filing deadlines are short by EU standards — the Call Report is due within roughly 30 calendar days of
quarter-end (with a small extension for banks with foreign offices) and the FR Y-9C within roughly 40 days.
_Confirm the exact current deadlines in the form instructions; I did not verify them against primary text in
this session._ The practical consequence is that the US calendar leaves almost no room for a manual close:
the pipeline has to be right on the first pass, and the reconciliation to the general ledger has to be
available before the ledger is fully closed.

### 10.2 There is no modernisation rulemaking — do not build for one

**Verified: the only live item is a Request for Information.** The OCC, Federal Reserve and FDIC published
_Request for Information: Streamlining the Call Report_ in the Federal Register on **1 December 2025**, with
comments due **30 January 2026**. It asks, among other things: "Should the agencies set a higher size
threshold for the availability of the short form Call Report in the first and third quarters of the calendar
year? If so, what should the total asset size be?" — i.e. it floats raising FFIEC 051 eligibility above the
current $5 billion. It also asks how current and emerging technology could simplify Call Report reporting.
It supports the statutory five-year review of reporting requirements.

An RFI is not a proposal. There is no NPRM, no final rule, no effective date, and no committed direction. I
could not confirm that any follow-on proposal has issued.

**The one substantive 2025 change was narrow and accounting-driven:** Call Report instructions implementing
ASU 2022-02 loan-modification reporting — reporting applicable modified loans for a 12-month period after
modification — took effect at the **31 December 2025 report date**, with early implementation permitted at
30 September 2025.

The engineering position:

> **Do not build for Call Report modernisation yet.** Building to an RFI means building to a question. What
> _is_ worth doing — because it pays off under any outcome and is required today — is making the FFIEC/FR Y-9C
> pipeline derive from the same granular layer as everything else, so that a threshold change or a schedule
> retirement is a configuration change rather than a project.

The threshold question is worth one specific piece of preparation: if 051 eligibility rises, an institution
between $5bn and the new threshold gets a _reduced_ Q1/Q3 content set. A platform that can produce the full
set and project the short form from it absorbs that in a day. A platform with a separate "051 process"
rebuilds. That is a design choice you can make now without betting on the outcome.

---

## 11. Operational-risk loss reporting as a worked example

### 11.1 What is required, and when

CRR3 makes operational-risk loss data a mandatory, long-horizon dataset even though the EU does not use it to
scale the capital requirement — the EU does not apply the Basel internal loss multiplier adjustment (see
`capital-and-regulation.md`).

Verified positions:

| Element              | Position                                                                                                                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who must collect     | Institutions with a **Business Indicator above €750 million** must build and maintain a loss data set. Institutions with a BI between €750m and €1bn may request an exemption where the calculation would be unduly burdensome                      |
| Horizon              | A **ten-year** time window of loss data                                                                                                                                                                                                             |
| Thresholds           | **€20,000** (CRR Art. 319(1)) and **€100,000** (CRR Art. 318(2)) — two thresholds serving different purposes; check which applies to which computation in the current consolidated text before implementing                                         |
| Templates            | COREP **C 16.02, C 16.03, C 16.04**; C 16.01 must be reported on the updated release 4.2 technical tables                                                                                                                                           |
| First reference date | **30 June 2026**, postponed from March 2026 by **Regulation (EU) 2025/2475**                                                                                                                                                                        |
| March 2026 treatment | C 16.02/16.03/16.04 were **not required** for the March 2026 reference date; information on other operating expenses was likewise exempt for that date. Voluntary submission from March 2026 was permitted. EBA guidance published 17 December 2025 |

### 11.2 Why this is a sourcing problem, not a template problem

The templates are trivial. The dataset is not, and every difficulty is upstream:

| Requirement                          | Where the difficulty is                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ten years of history                 | The loss database probably exists but was built for internal op-risk management, with different capture rules, thresholds and completeness in 2016 than in 2026. Backfilling a decade of consistently-defined losses is the actual project |
| A defined loss event                 | Requires a boundary definition (op risk vs credit vs market), grouping of related events, and a rule for when an event starts and ends — applied consistently across ten years                                                             |
| Gross loss, recoveries, timing       | Gross amounts, insurance and non-insurance recoveries, and the _dates_ of each. Recoveries frequently sit in different systems from losses, on different keys                                                                              |
| Net loss over time                   | Losses evolve: provisions raised, revised, released, settled. The dataset needs the time series, not a snapshot                                                                                                                            |
| Reconciliation to the general ledger | Every material loss should tie to postings in the ledger (`finance-expert` M1). If it does not, either the loss database or the ledger is incomplete, and both are auditable                                                               |
| Threshold application                | Applied to the loss event, consistently, across a decade in which the threshold and the event definition may both have moved                                                                                                               |
| Business Indicator linkage           | The BI derives from the income statement (§4.1) and determines whether the obligation applies at all                                                                                                                                       |

The pattern generalises to every new regulatory dataset: **when a new requirement arrives, ask what it needs
from source systems over what history, not what the template looks like.** The template is a week; the
sourcing is a year.

### 11.3 The trap in the postponement

The March 2026 exemption removed the obligation for that reference date — and, for many institutions, removed
the production dry run with it.

A postponement that makes a submission voluntary is not extra time; it is the deletion of a rehearsal. A firm
that skipped March 2026 met its first mandatory submission at 30 June 2026 with a pipeline that had never run
against production data under a real deadline, with real sign-off, real validation and real reconciliation.

The correct response to any such deferral is to **run the exempt cycle anyway, end to end, as if it were
mandatory**: full pipeline, full validation, full reconciliation, full sign-off pack, up to but not including
transmission (or including it, where voluntary submission is accepted — which it was here). The cost is one
cycle of effort; the alternative is discovering your sourcing gaps on the date the number becomes legally
binding. This is the same logic as the cutover discipline in `core-banking.md` (B17): the rehearsal is the
control, and skipping it because it is optional is how a deferral becomes an incident.

---

## 12. Building the platform

### 12.1 The regulatory data warehouse and its neighbours

Three estates, three purposes, one directional rule:

| Estate                                                         | Purpose                                         | Authoritative for                                         | Consistency model                         |
| -------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------- | ----------------------------------------- |
| **Operational** (core banking, loan systems, payments, ledger) | Running the bank                                | Balances, positions, customer records, postings           | Strongly consistent, real time            |
| **Regulatory data warehouse**                                  | Reporting, reproducibly, as at a reference date | Nothing. It is a _derived, point-in-time, versioned copy_ | Bi-temporal, immutable per reference date |
| **Analytics / risk modelling**                                 | Insight, models, stress testing                 | Nothing                                                   | Flexible, mutable, latest-view            |

> **The regulatory warehouse is never authoritative for the ledger.** It is downstream of it, always. See
> `finance-expert` M19 — reports are produced from the ledger, not the reverse. A warehouse that becomes the
> place where balances get "corrected" has quietly become an unaudited second ledger, and the correction will
> not be in the accounts.

Two rules that follow and are worth writing into the architecture standard:

- **No write-back to source.** A defect found in the warehouse is fixed in the source system and reflows.
  Warehouse-only fixes are manual adjustments (§12.4) and are counted as such.
- **Reporting and analytics do not share a mutable layer.** Analytics needs the latest and best view;
  reporting needs the frozen view as at a reference date. Sharing one physical layer means every model
  refresh is a potential restatement.

### 12.2 The layers

```
Source systems
      │  extract, with declared cut-off and control totals (§6.1)
      ▼
Ingestion / staging          immutable, one-for-one with source, snapshot id
      ▼
Enrichment                   attributes, hierarchies, dated reference data (B2)
      ▼
Granular semantic layer      one enriched record per instrument/exposure/counterparty
      │                      per reference date; the ad-hoc query surface (§3.4)
      ▼
Calculation layer            RWA, EAD, LCR components, BI, loss aggregation —
      │                      versioned, testable, reproducible (B18); the one place
      │                      each regulatory computation lives
      ▼
Reporting layer              dimensional facts → template projections → instance
                             documents, bound per (module, reference date) (§2.1)
      ▼
Validation → sign-off → submission → acknowledgement
```

The two boundaries that carry all the value:

**The granular semantic layer** is the answer to the ad-hoc question, the source of every framework, and the
thing that makes IReF a projection change rather than a programme. If templates read from anywhere else, that
layer is decorative.

**The calculation layer is separate from the reporting layer.** Regulatory calculations belong in one
versioned, unit-tested place, consumed by reporting, by internal capital management, by planning and by
stress testing. When the same RWA calculation exists in three places, the three answers diverge and the
divergence surfaces as a reconciliation break you cannot close (see `capital-and-regulation.md` — the output
floor makes this worse, since B8 requires both stacks as production paths).

### 12.3 The metric set

Measure the pipeline, not the team's effort. Six metrics, reported to the same committee that sees the
sign-off:

| Metric                                   | Definition                                                                                 | Why it matters                                                                     | A reasonable target                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Submission timeliness**                | Submissions filed on or before the deadline / total, and the margin in hours               | The binary supervisory fact                                                        | 100%; margin trending up, not flat                               |
| **Validation pass rate first-time**      | Submissions passing all blocking rules on the first full pipeline run of the cycle / total | The single best proxy for pipeline health; falling means the estate is degrading   | High and rising; a fall is investigated even if timeliness holds |
| **Manual adjustment count and value**    | Number of adjustments and their absolute value impact, per module per cycle                | Manual adjustments are unlineaged, unreproducible and unowned by definition        | Both trending down; each one has a remediation date              |
| **Reconciliation break value**           | Absolute value of unexplained residuals across all bridges (§4) at sign-off                | Unexplained residual is the definition of a control failure                        | Zero unexplained; explained items typed and ageing               |
| **Days from reference date to sign-off** | Calendar days, per module                                                                  | Compression is what creates capacity for ad-hoc work and for late-arrival handling | Shrinking; the gap to the deadline is your resilience buffer     |
| **Ad-hoc SLA achievement**               | Drill requests (§3.4) answered within the stated SLA, with lineage                         | The BCBS-named weakness, made measurable                                           | 100%, with elapsed time trending down                            |

Timeliness alone is the metric that hides everything. A bank can file on time forever with a decaying
pipeline held together by manual adjustments — until the quarter it cannot. Validation pass rate first-time
and manual adjustment count are the leading indicators; timeliness is the lagging one.

### 12.4 The control that flags a manual adjustment nobody can explain

Manual adjustments are inevitable and are not, in themselves, a failure. An adjustment that nobody can
explain is a failure, and it is the thing that turns up in an inspection. Make explanation structurally
impossible to skip:

```python
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

@dataclass(frozen=True, slots=True)
class ManualAdjustment:
    adjustment_id: str
    module: str
    reference_date: date
    target_coordinates: tuple[str, ...]   # cells or facts affected
    value_impact_minor: int               # minor units, signed
    currency: str
    cause_code: str          # closed vocabulary: SOURCE_DEFECT, TIMING, MAPPING_GAP,
                             # RULE_INTERPRETATION, KNOWN_SYSTEM_LIMITATION, LATE_ARRIVAL
    root_cause_ticket: str   # a real ticket in the system the defect belongs to
    preparer_id: str
    approver_id: str         # must differ — separation of duties, see finance-expert
    approved_at: datetime
    expected_resolution_date: date
    recurrence_count: int    # how many consecutive cycles this adjustment has been made
    evidence_ref: str        # supporting calculation, stored, not attached to an email

MAX_RECURRENCE = 3

def gate(adjustments: list[ManualAdjustment],
         materiality_minor: int) -> list[str]:
    """Blocking findings, evaluated before sign-off. Empty list or no submission."""
    findings: list[str] = []
    for a in adjustments:
        if not a.root_cause_ticket:
            findings.append(f"{a.adjustment_id}: no root-cause ticket")
        if a.approver_id == a.preparer_id:
            findings.append(f"{a.adjustment_id}: preparer approved own adjustment")
        if a.expected_resolution_date < a.reference_date:
            findings.append(f"{a.adjustment_id}: resolution date already passed")
        if a.recurrence_count >= MAX_RECURRENCE:
            findings.append(
                f"{a.adjustment_id}: recurring {a.recurrence_count} cycles — "
                "permanent workaround, requires executive acceptance"
            )
        if abs(a.value_impact_minor) >= materiality_minor and not a.evidence_ref:
            findings.append(f"{a.adjustment_id}: material with no stored evidence")
    return findings
```

The design intent, stated plainly so it survives the first argument with a deadline:

- **An adjustment with no root-cause ticket cannot be applied.** Not "should not" — cannot. The ticket is
  what converts a workaround into a defect somebody owns.
- **Recurrence is the alarm.** The third consecutive cycle of the same adjustment means it is now part of the
  process, and it must either be fixed at source or be formally accepted at executive level with a stated
  end date. Silent permanence is the failure mode.
- **The adjustment register is a lineage input** (§3.3): the adjustment appears as an `OVERRIDE` or
  `MANUAL_ADJUSTMENT` edge in the graph, so the drill-down from the cell reaches it rather than stopping at a
  number that does not add up.
- **The register is in the sign-off pack** (§6.2), with values and causes, every cycle. If the signer does
  not see the adjustments, the signature does not cover them.

---
