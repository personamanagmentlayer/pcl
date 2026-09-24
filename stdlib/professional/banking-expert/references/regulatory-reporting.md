# Regulatory and statistical reporting

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

Regulatory reporting is a data supply chain with a supervisor at the end of it and a legal signature in the
middle. It is not a reporting function that sits downstream of engineering; it is the engineering discipline
that decides whether a bank can prove anything about itself. Everything below assumes the money-correctness
layer of `finance-expert` (ledger as source of truth, minor units, closed periods, reports from the ledger —
M1, M4, M10, M19) and does not restate it.

---

## 1. The reporting estate

### 1.1 What a mid-to-large EU bank actually files

| Family                                                    | Primary instrument                                                                 | Owner (typical)                           | Frequency                                                                | Typical lag from reference date                       | Consumer                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------- |
| COREP own funds, credit/market/op risk, leverage          | ITS on supervisory reporting (CRR3)                                                | Regulatory reporting, capital team        | Quarterly (some semi-annual)                                             | 6 weeks (solo) / 8 weeks (consolidated), NCA-specific | NCA → EBA → SSM                                 |
| COREP LCR / NSFR / ALMM                                   | Same ITS, liquidity modules                                                        | Treasury reporting                        | Monthly (LCR, ALMM) / quarterly (NSFR)                                   | ~15 business days (LCR)                               | NCA, SSM horizontal liquidity                   |
| COREP Large Exposures                                     | CRR Part Four                                                                      | Credit risk reporting                     | Quarterly                                                                | With COREP                                            | NCA, concentration monitoring                   |
| FINREP                                                    | ITS on supervisory reporting, IFRS or nGAAP                                        | Finance / external reporting              | Quarterly (some annual tables)                                           | 6–8 weeks                                             | NCA, SSM, EBA risk dashboard                    |
| Resolution planning (LDT, CFR, MREL/TLAC — Z/M templates) | ITS on resolution reporting, BRRD/SRMR                                             | Resolution/recovery-planning team         | Annual + quarterly MREL                                                  | Varies by template                                    | SRB / national resolution authority             |
| AnaCredit                                                 | Reg (EU) 2016/867 (ECB/2016/13)                                                    | Statistical reporting                     | Monthly (instrument/financial), quarterly (some counterparty attributes) | ~10–20 working days, NCB-set                          | NCB → ECB                                       |
| BSI / MIR                                                 | Reg (EU) 2021/379 (BSI), 2021/1935 (MIR)                                           | Statistical reporting                     | Monthly                                                                  | ~10–15 working days                                   | NCB → ECB monetary statistics                   |
| Securities holdings (SHS-G / SHSG)                        | Reg (EU) 2012/1011 as amended                                                      | Statistical / securities ops              | Quarterly (group data)                                                   | ~55 days                                              | NCB → ECB                                       |
| Pillar 3 disclosure                                       | ITS on public disclosures + EBA Pillar 3 Data Hub                                  | Regulatory reporting + investor relations | Semi-annual / annual (large: quarterly key metrics)                      | Aligned to financial report publication               | Public, via EBA hub                             |
| Payment statistics                                        | Reg (EU) 2020/2011 (ECB/2020/59)                                                   | Payments ops                              | Semi-annual / annual                                                     | NCB-set                                               | NCB → ECB                                       |
| Conduct / national returns                                | National (e.g. PRA regulatory reporting, FCA RegData, BdF SURFI-successors, BaFin) | Mixed — often orphaned                    | Monthly to annual                                                        | Highly variable                                       | National regulator                              |
| DORA Register of Information                              | Reg (EU) 2022/2554 + ITS                                                           | Third-party risk / procurement            | Annual, to NCA by 31 March                                               | Fixed calendar date                                   | NCA → ESAs (see `resilience-and-operations.md`) |
| ECB statistical: MMSR, RIAD, insurance corporations, IVF  | Various ECB regulations                                                            | Treasury / statistical reporting          | Daily (MMSR) to annual                                                   | MMSR T+1                                              | NCB → ECB                                       |
| US (branch/subsidiary)                                    | FFIEC 002, FR Y-7N, FR 2052a                                                       | US regulatory reporting                   | Daily to quarterly                                                       | 2052a daily for LISCC-scope                           | Federal Reserve                                 |

The national and conduct returns are where reporting estates rot. They are individually small, individually
owned by whoever built them, frequently produced from a spreadsheet fed by an extract nobody has re-derived
in five years, and they are the returns that produce the supervisory finding — because the supervisor reads
them alongside COREP and notices they disagree.

### 1.2 The framing that changes the architecture

These are not reports. **They are queries against a versioned model of the bank, evaluated as at a reference
date, expressed in a taxonomy that is itself versioned.** Three consequences follow immediately:

1. **A template is an output format, not a design unit.** If your architecture has a "COREP C 07.00 process"
   and an "AnaCredit process" and a "FINREP F 18.00 process", you have built the same exposure ten times and
   you will reconcile them ten times, forever. The design unit is the _enriched exposure record_ — one row per
   instrument per reference date carrying every attribute any framework needs — and templates are projections
   of it.
2. **Every framework must reconcile to every other framework that touches the same population (B3).** A
   supervisor does exactly this, mechanically, and now does it across disclosure too (§9). The reconciliations
   are not a quarter-end activity; they are assertions the platform evaluates continuously.
3. **The model is versioned along two independent axes at once**: the _business_ version (what the bank looked
   like at reference date T) and the _regulatory_ version (what the rules and the taxonomy said at T). These
   are separate. Conflating them is the single most common cause of an unreproducible submission (§5).

State this in the architecture document, because it determines whether the platform can survive a taxonomy
change, a restatement, or a supervisor's ad-hoc request — the three things it will actually be judged on.

---

## 2. Taxonomy and framework versioning as a first-class engineering problem

### 2.1 The current EU state, and why it breaks naive designs

Verified against the EBA's published framework schedule:

| Framework       | Release | First application                                                           | What it carries                                                                                           |
| --------------- | ------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **4.2**         | Q4 2025 | **Module-specific from 12/2025** — in force now                             | Completes the **DPM 2.0** transition and its new semantic glossary; CRR3 op risk C 16.01 technical tables |
| **4.3**         | Q2 2026 | Module-specific from **12/2026**                                            | Incremental COREP/FINREP changes                                                                          |
| **4.4 Phase 1** | Q3 2026 | **12/2026** (IFRS 18 FINREP amendments 03/2027)                             | Resolution planning, AMLA eligibility reporting, Pillar 3 ITS amendments                                  |
| **4.4 Phase 2** | Q3 2026 | **09/2027** (DORA technical amendments 12/2027; Pillar 3 for SNCIs 12/2027) | CRR3/CRD6 enhancements, simplification, ESG, COREP, FINREP, liquidity, IMMA                               |

DPM 2.0 is **done**, not upcoming — 4.2 finalised it. Any design document that still describes DPM 2.0 as a
future migration is out of date and should be rewritten before it is used to size work.

The engineering consequence is sharper than the dates suggest. The EBA split 4.4 in two explicitly "to
accommodate for the IFRS18 earlier application". That split means the **December 2026 reference date is served
by two frameworks simultaneously**: some modules bind to 4.3, some to 4.4 Phase 1. Then September 2027 moves a
different subset again while others stay put.

> **The rule: taxonomy version is a property of (module, reference date), never a property of the firm.**

An architecture with a single `TAXONOMY_VERSION` setting — a config value, an environment variable, a folder
name, a vendor "upgrade to 4.4" toggle — cannot represent December 2026. It will be upgraded wholesale, and
the modules that should still be on 4.3 will fail EBA validation, or worse, pass a _newer_ ruleset that the
NCA's receiving system does not apply, producing a silent semantic mismatch.

The broken design:

```python
# BROKEN — one version for the whole firm, resolved at run time from config
TAXONOMY = load_taxonomy(config["eba_framework_version"])  # "4.4"

def render(module: str, reference_date: date) -> bytes:
    return TAXONOMY.render(module, collect_facts(module, reference_date))
```

The fix — an explicit, dated binding table, itself reference data with a named owner (B2):

```python
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

@dataclass(frozen=True, slots=True)
class ModuleBinding:
    """One row of dated reference data. Owned by Regulatory Reporting Change,
    reviewed against the NCA's published entry points before each cycle."""
    module: str                  # "COREP_OF", "FINREP_9", "COREP_LCR_DA", ...
    valid_from: date             # first reference date this binding applies to
    valid_to: date | None        # None = open
    framework_version: str       # "4.2", "4.3", "4.4"
    entry_point: str             # taxonomy entry-point URI, exact
    validation_ruleset: str      # EBA validation rules release identifier
    filing_indicator: str        # as required by the filing rules
    national_extension: str | None = None   # NCA add-on taxonomy, if any

def bind(module: str, reference_date: date,
         table: list[ModuleBinding]) -> ModuleBinding:
    hits = [b for b in table
            if b.module == module
            and b.valid_from <= reference_date
            and (b.valid_to is None or reference_date <= b.valid_to)]
    if len(hits) != 1:
        raise LookupError(
            f"{module} at {reference_date}: expected exactly one binding, got {len(hits)}"
        )
    return hits[0]
```

Two properties matter more than the code. First, `bind` **raises on ambiguity** rather than picking the
newest — an overlapping binding is a change-control defect and must stop the pipeline, not be resolved by a
tie-break. Second, the binding table is versioned reference data with an owner (B2), so "which taxonomy did we
use for Q4 2026 COREP OF?" is answerable in 2029 by reading a row, not by archaeology on a config repository.

### 2.2 What the DPM actually gives you, and what it does not

The Data Point Model is a dictionary of _dimensional facts_: a reported number is a value plus a set of
dimension members (exposure class, counterparty sector, currency, maturity bucket, accounting portfolio…)
plus a metric. XBRL is the serialisation; the DPM is the semantics. The practical consequences:

- **Model your internal warehouse on DPM dimensions, not on template cells.** A cell is a coordinate in
  dimension space. If your warehouse stores `c07_00_r010_c010`, you cannot answer "which exposures are behind
  this number?" without a lookup table that will drift. If it stores the dimensional fact, the cell is derived
  and the drill-down is free.
- **The semantic glossary is a mapping target, not documentation.** Every internal attribute that feeds a
  reported fact should carry the DPM dimension and member it maps to, as metadata on the column, tested.
- **XBRL is not the hard part.** Rendering valid instance documents is a solved, largely vendor-supplied
  problem. The hard part is that the taxonomy tells you nothing about which of _your_ rows belong in a member.
  That mapping is bank-specific logic and it is where the errors live.

### 2.3 Validation rules are executable artifacts, not a PDF annex

The EBA publishes validation rules with each technical package, and the NCA's receiving system rejects on
them. Treat them the way you treat a test suite from an upstream dependency:

| Practice          | Broken version                            | Correct version                                                                                                                            |
| ----------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Acquisition       | Reporting analyst reads the release notes | Rules ingested as data, diffed release-to-release, diff reviewed                                                                           |
| Execution         | Run in the vendor tool at submission time | Run in the pipeline on every build, against production data, from the first day of the cycle                                               |
| Deactivated rules | Ignored                                   | Tracked explicitly — the EBA deactivates rules; a deactivated rule you still enforce is a false break, one you silently drop is a real one |
| Severity          | All-or-nothing                            | Blocking vs non-blocking modelled separately; non-blocking rules still routed to an owner                                                  |
| Your own rules    | Undistinguished                           | Bank-specific rules in the same engine, same reporting, marked as internal so a supervisor can see the difference                          |

Run the EBA ruleset **and** the NCA's national extension rules. They are not the same set, and a submission
that passes the EBA rules can still be rejected nationally.

### 2.4 How to test a taxonomy upgrade

A taxonomy upgrade is a code change with a legal consequence. The test is not "does it produce a file".

1. **Re-render the last submitted reference date under the new taxonomy.** Every cell that should not have
   changed must be bit-identical. Every cell that changed must map to a documented DPM change. An
   unexplained delta at this step is the whole finding — stop and diagnose.
2. **Diff the validation rulesets** and confirm each newly failing rule against your own data, before the
   first live use.
3. **Run both taxonomies in parallel for at least one full cycle** where the calendar allows it — this is the
   only way to distinguish "the taxonomy changed" from "our mapping was wrong all along".
4. **Test the mixed-version case explicitly.** Build a December 2026 dress rehearsal in which COREP OF binds
   to one framework and resolution planning binds to another, and confirm the pipeline produces both without
   a shared mutable taxonomy handle. This is the failure that the December 2026 date guarantees.
5. **Test the rollback.** If 4.4 Phase 1 has to be reverted for one module, can you re-render on 4.3 without
   redeploying the whole platform? If the answer is no, the version is not really per-module.

Cross-link: the phase-in factors and dated parameters behind the numbers themselves (output floor, IRRBB
shocks, transitional multipliers) are in `capital-and-regulation.md`, and are governed by the same rule (B2).

---

## 3. Lineage

### 3.1 What the supervisor actually said, and what it means

Two facts have to be held at once.

**BCBS 239 has no binding force, and the Basel Committee said so in writing.** BCBS Newsletter No. 36,
_Implementation of the Principles for effective risk data aggregation and risk reporting_, 6 January 2026,
states plainly: "This document is for informational purposes only and does not constitute new supervisory
guidance or expectations." The Principles are a standard for national implementation; the Committee has no
enforcement power and does not claim any.

**Enforceability is entirely jurisdictional, and in the SSM it is real.** The ECB's _Guide on effective risk
data aggregation and risk reporting_ (3 May 2024) sets out supervisory expectations for significant
institutions, and the SSM's escalation ladder for persistent RDARR deficiencies runs through binding
qualitative measures under Article 16 of the SSM Regulation, escalating to periodic penalty payments, a
report on data governance signed by the management body, and RDARR weakness feeding SREP scoring and
therefore Pillar 2 outcomes. _(Confirm the current escalation detail against the ECB Banking Supervision site
before quoting it in a paper — the Guide's publication date is verified above; the specific escalation
mechanics were not confirmable from a primary page in this session.)_

Do not argue "BCBS 239 is not law" to a supervisor. It is true and it is irrelevant: the binding instrument
is the national or SSM measure, and the substance is identical.

**The two weaknesses the BCBS named as persistent are exactly the two this section is about.** From
Newsletter No. 36: on lineage — "Legacy systems, distributed data estates and the dynamic nature of data
lineage complicate banks' efforts to confirm end-to-end data traceability"; on ad-hoc reporting — "The
ability to produce timely, accurate and complete ad-hoc reports remains a significant hurdle for some banks,
particularly during crises." (It also names data-driven culture and cross-border alignment.)

### 3.2 What machine-readable lineage actually is

Lineage is a directed acyclic graph over _versioned_ nodes, queryable in both directions, generated from the
executing code rather than curated in a tool. The minimum viable model:

```python
from dataclasses import dataclass, field
from datetime import date
from enum import StrEnum

class NodeKind(StrEnum):
    SOURCE_FIELD   = "source_field"     # core banking column, at a named system
    STAGED_FIELD   = "staged_field"     # as landed, pre-transformation
    DERIVED_FIELD  = "derived_field"    # output of a transformation
    REFERENCE_ITEM = "reference_item"   # a dated parameter or code list value (B2)
    FACT           = "fact"             # a DPM dimensional fact
    CELL           = "cell"             # a template coordinate in a submission

@dataclass(frozen=True, slots=True)
class Node:
    kind: NodeKind
    qualified_name: str        # "T24.FBNK_ACCOUNT.WORKING_BALANCE"
    system_of_record: str      # the *system*, not the database
    reference_date: date
    schema_version: str

class EdgeKind(StrEnum):
    COPY = "copy"; CAST = "cast"; JOIN = "join"; FILTER = "filter"
    AGGREGATE = "aggregate"; CLASSIFY = "classify"; ALLOCATE = "allocate"
    FX_CONVERT = "fx_convert"; NETTING = "netting"; OVERRIDE = "override"
    MANUAL_ADJUSTMENT = "manual_adjustment"

@dataclass(frozen=True, slots=True)
class Edge:
    kind: EdgeKind
    inputs: tuple[Node, ...]
    output: Node
    logic_ref: str             # git SHA + module path + function name
    logic_version: str         # deployed artifact version
    parameters: tuple[str, ...]  # reference-data keys read, with their effective dates
    executed_at: str           # run identifier, not wall-clock
```

Three properties separate real lineage from a diagram:

**Granularity.** Field-level to instrument-level, not system-to-system. "The credit risk datamart feeds
COREP" is a data-flow diagram and answers nothing. The question a supervisor asks is: _this number, in this
cell, for this reference date — which instruments, from which systems, transformed how?_ A lineage graph that
cannot answer that at the instrument level is decorative.

**Transformations must be captured, not just dependencies.** The edges that hide the errors are the ones
teams forget to record: classification decisions (exposure class, forbearance, stage), netting and offsetting,
FX conversion (which rate, which source, which date — see `finance-expert` M6), allocation of a total across
buckets, defaulting of a missing value, exclusion by filter, and — above all — manual adjustments (§7.4,
§12.4). A lineage graph that records joins but not the CASE expression that assigned the exposure class has
recorded the plumbing and lost the meaning.

**Reference data is an input, not context.** Every dated parameter and code-list value read by a
transformation is a first-class lineage input, with its effective date (B2). Otherwise you cannot explain why
the same code produced a different number in two runs.

### 3.3 Lineage that is tested, not asserted

Curated lineage decays within one release. Generated lineage that nobody checks is equally worthless. The
discipline is three automated properties, run in CI and again on every production build:

```python
def test_no_orphan_cells(graph: LineageGraph, submission: Submission) -> None:
    """Every non-zero reported cell traces to at least one SOURCE_FIELD."""
    for cell in submission.non_zero_cells():
        roots = graph.ancestors(cell, kind=NodeKind.SOURCE_FIELD)
        assert roots, f"{cell.coordinate}: no path to any source system"

def test_no_undeclared_manual_edges(graph: LineageGraph) -> None:
    """Manual adjustments exist only where an approved adjustment record exists."""
    for edge in graph.edges_of_kind(EdgeKind.MANUAL_ADJUSTMENT):
        rec = adjustment_register.get(edge.logic_ref)
        assert rec is not None, f"undeclared manual edge {edge.logic_ref}"
        assert rec.approver_id != rec.preparer_id      # SoD, see finance-expert
        assert rec.cause_code and rec.expected_resolution_date

def test_lineage_matches_execution(graph: LineageGraph, run_id: str) -> None:
    """The graph was emitted BY the run, not maintained alongside it."""
    assert graph.provenance == "emitted"
    assert graph.run_id == run_id

def test_drilldown_is_complete(graph: LineageGraph, cell: Cell,
                               tolerance: Decimal) -> None:
    """Sum of the instrument-level contributions equals the reported cell."""
    contributions = graph.leaf_contributions(cell)
    assert abs(sum(contributions) - cell.value) <= tolerance
```

`test_drilldown_is_complete` is the one that matters and the one most banks fail. If the drill-down does not
add up to the cell, there is an undocumented transformation between them, and you will find it under
supervisory questioning rather than in CI.

### 3.4 Ad-hoc aggregation under stress, as a system capability

The BCBS names ad-hoc reporting under stress as a persistent weakness because it is the one capability that
cannot be faked at quarter-end. Define it concretely, or it will not exist:

> **Capability statement.** Given a risk aggregation not present in any standard template — for example
> "total on- and off-balance-sheet exposure to counterparties in NACE sector L, secured by real estate in one
> named region, split by internal rating and residual maturity, at group level and for the three largest
> legal entities, as at last night's close" — the platform can produce it, with lineage, within a stated SLA
> that is measured in hours, without a code release and without a data-warehouse change request.

Design implications, in order of how often they are the blocker:

1. **Granular retention.** If the platform keeps only template-level aggregates, no SLA is achievable. Keep
   the enriched instrument-level record, per reference date, for the full supervisory retention horizon.
2. **Dimensions the question will use.** Sector, geography, collateral type, rating, maturity, currency,
   legal entity, product must be _attributes on the record_, not derivable only by joining back to a source
   system that has since been re-platformed.
3. **A query surface that is not the submission pipeline.** Ad-hoc questions must not require running the
   quarterly job. The same enriched dataset, queryable directly, under the same access controls.
4. **Same-day counterparty aggregation.** "Total exposure to X across every entity and product" is the
   canonical stress question and the canonical failure — it requires a resolved counterparty hierarchy, which
   is a permanent data-management commitment, not a query (see `lending-credit.md` on group-of-connected-
   clients).

**Drill it.** Once a quarter, an independent party (internal audit, or the CRO's office, not the reporting
team) issues an unannounced request of exactly that shape, with a stated deadline, and the outcome — elapsed
time, number of manual steps, whether lineage was produced with the answer, whether the number was later
corrected — is recorded and reported to the risk committee. A firm that cannot show a log of such drills has
no evidence of the capability, and the absence of evidence is itself the supervisory finding (B4 — the clock
is architecture, and this clock is an SLA with a monitor, not a promise).

---

## 4. Reconciliation between frameworks

### 4.1 The required bridges

| Bridge                                       | Expected relationship                                                                                                                                                                                         | Tolerance                                                                  | What a break means                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **FINREP → statutory accounts**              | Identity on the consolidated IFRS figures for the same scope; differences only from prudential vs accounting consolidation scope                                                                              | Zero on same-scope line items; scope difference itemised                   | Either FINREP is not derived from the ledger (`finance-expert` M19) or the consolidation scope difference is undocumented |
| **COREP → FINREP**                           | Prudential exposure value bridges to accounting carrying amount via: consolidation scope, off-balance-sheet + CCF, provisions/impairment treatment, prudential filters, netting, securitisation derecognition | Each bridging item quantified; residual zero                               | An unexplained residual means one of the two populations is wrong; almost always a scope or off-balance-sheet issue       |
| **AnaCredit → loan sub-ledger**              | Instrument count and outstanding nominal reconcile to the sub-ledger for the reporting population, after applying the €25,000 threshold and the eligible-counterparty filter                                  | Zero on count; zero on nominal after documented threshold/scope exclusions | Population definition drift — the most common AnaCredit break, and the one the NCB's own feedback will find               |
| **AnaCredit → FINREP**                       | Corporate loan carrying amounts consistent with FINREP loans-and-advances for the overlapping population                                                                                                      | Small, explained (scope, threshold, valuation basis)                       | The NCB and the supervisor now run this comparison themselves                                                             |
| **Business Indicator → income statement**    | BI components (ILDC, SC, FC) map to named P&L lines under CRR3                                                                                                                                                | Zero, line by line                                                         | A BI that cannot be tied to the P&L cannot be defended; it also drives the loss-data collection obligation (§11)          |
| **Pillar 3 → COREP/FINREP**                  | Disclosure templates are projections of the same facts                                                                                                                                                        | Zero where the template is a direct restatement                            | Since the Data Hub went live (§9) the EBA can diff this mechanically                                                      |
| **LCR/NSFR → balance sheet**                 | HQLA and funding categories tie to balance-sheet totals after encumbrance and consolidation adjustments                                                                                                       | Explained bridge                                                           | Usually collateral encumbrance data that lives outside the ledger — see `balance-sheet-alm.md`                            |
| **Large exposures → counterparty hierarchy** | Exposure per group of connected clients ties to the sum of exposures to its members                                                                                                                           | Zero                                                                       | Hierarchy version drift between reference date and reporting date                                                         |
| **Resolution (LDT) → FINREP liabilities**    | Liability structure reconciles to the balance sheet, at legal-entity granularity                                                                                                                              | Zero on totals                                                             | B1: if this does not tie, the bank is not the system of record for its own liabilities                                    |

### 4.2 Publish the bridge; do not explain it

The discipline that separates a controlled estate from an explained one:

- **The bridge is a stored artifact with a schema, not a slide.** One row per bridging item, per reference
  date, per pair of frameworks, with a value, a cause code, an owner, and a link into lineage.
- **It is produced by the pipeline, every cycle, automatically**, whether or not anyone asks. A bridge you can
  only produce on request is a bridge you cannot produce during a crisis.
- **Bridging items are typed and closed.** Every item belongs to a defined cause taxonomy — consolidation
  scope, off-balance-sheet/CCF, provisioning basis, netting, valuation basis, threshold/population, timing,
  known defect. "Other" must be zero, or it is a break.
- **Movement in a bridging item is itself monitored.** The scope difference between prudential and accounting
  consolidation should move only when the group structure moves. A bridging item that changes without a
  corresponding structural event is an unexplained change and should raise before sign-off.

```sql
-- The bridge as a first-class table, not a reconciliation spreadsheet.
CREATE TABLE framework_bridge (
    reference_date      date         NOT NULL,
    bridge_id           text         NOT NULL,   -- 'COREP_TO_FINREP_CARRYING_AMOUNT'
    source_framework    text         NOT NULL,
    target_framework    text         NOT NULL,
    line_item           text         NOT NULL,
    source_value_minor  bigint       NOT NULL,   -- minor units, finance-expert M4
    target_value_minor  bigint       NOT NULL,
    currency            char(3)      NOT NULL,
    cause_code          text         NOT NULL,   -- closed vocabulary; 'OTHER' must not appear
    bridging_value_minor bigint      NOT NULL,
    owner_id            text         NOT NULL,
    lineage_ref         text         NOT NULL,   -- into the lineage graph
    run_id              text         NOT NULL,
    PRIMARY KEY (reference_date, bridge_id, line_item, cause_code, run_id)
);

-- A bridge that does not close is a blocking break, evaluated by the pipeline.
SELECT reference_date, bridge_id, line_item,
       source_value_minor - target_value_minor
       - SUM(bridging_value_minor) AS residual_minor
FROM   framework_bridge
WHERE  run_id = :run_id
GROUP  BY reference_date, bridge_id, line_item,
          source_value_minor, target_value_minor
HAVING source_value_minor - target_value_minor
       - SUM(bridging_value_minor) <> 0;
```

Scheduled reconciliation with owned breaks is a `finance-expert` invariant (M9); what is added here is that
the counterparties to the reconciliation are _other regulatory frameworks_, and the break has a deadline
attached to it.

---

## 5. Reproducibility and restatement (B18)

### 5.1 The property a submitted report has

A submitted regulatory report has exactly one property that distinguishes it from any other number in the
bank: **someone signed it, and it can be reproduced.** Re-running the June 2025 COREP submission in September
2026 must produce, bit for bit, the numbers that were submitted — not today's best estimate of June 2025.

This is not a nice-to-have. It is what makes a restatement meaningful. If the platform silently recomputes
history, then "we restated" and "we changed our mind" are indistinguishable, and every past submission
becomes an unverifiable assertion.

### 5.2 The four things that must be frozen

| Frozen item                   | Failure if not frozen                                                                | Implementation                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Point-in-time source data** | Late-arriving or corrected source rows change a past number                          | Bi-temporal source capture: business effective date _and_ system-recorded date (`finance-expert` M10, threefold time). Query "as known at submission time", not "as true now" |
| **Transformation logic**      | A bug fix or classification change silently rewrites history                         | Every pipeline artifact version-pinned; the submission records the deployed version, not "latest"                                                                             |
| **Reference data (B2)**       | An FX rate correction, a re-mapped NACE code, a revised risk weight moves the number | Reference data is bi-temporal too: effective date and knowledge date. Re-runs read the reference data _as known on the submission date_                                       |
| **Parameter set**             | A recalibrated model parameter or a changed materiality threshold shifts the result  | A frozen, hashed parameter set per submission, stored with it                                                                                                                 |

The submission manifest is the artifact that makes this checkable:

```python
from dataclasses import dataclass
from datetime import date, datetime

@dataclass(frozen=True, slots=True)
class SubmissionManifest:
    submission_id: str
    module: str
    reference_date: date
    framework_version: str
    taxonomy_entry_point: str
    validation_ruleset: str
    pipeline_artifact_versions: dict[str, str]   # component -> version
    source_snapshot_ids: dict[str, str]          # source system -> snapshot id
    reference_data_knowledge_ts: datetime        # "as known at" for all ref data
    parameter_set_hash: str
    manual_adjustments: tuple[str, ...]          # adjustment register ids
    instance_document_sha256: str
    signed_by: str
    signed_at: datetime
    supersedes: str | None = None                # prior submission_id, if a resubmission

def reproduce(manifest: SubmissionManifest) -> bytes:
    """Deterministic. Any non-determinism here is a defect, not a tolerance."""
    ...
```

**Test the property, do not assume it.** A monthly job picks a random past submission, re-runs it from its
manifest, and compares the SHA-256 of the produced instance document to the stored one. Divergence is an
incident. This test finds, cheaply and early: unpinned dependencies, reference data read "as of now",
non-deterministic ordering in aggregation, wall-clock reads, and source snapshots that were never really
immutable. Every one of those is fatal to a restatement defence, and every one is invisible until you test.

### 5.3 Restatement as an explicit act

A restatement is a governed event with four mandatory components. None of them is optional, and none is
satisfied by re-running the pipeline.

| Component        | Requirement                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approval**     | Named approver at a level defined by materiality thresholds, distinct from the preparer (`finance-expert`, separation of duties). Approval recorded before resubmission, not after                                                                         |
| **Cause**        | A classified root cause: source data defect, transformation defect, misinterpretation of the rule, taxonomy/mapping error, late information, scope change. Free text alongside, never instead                                                              |
| **Notification** | The NCA is told, in the channel and timeframe the NCA specifies, and the notification is an artifact with a timestamp. Whether a resubmission requires prior notification varies by regulator and by materiality — confirm against your NCA's filing rules |
| **Audit trail**  | Both the original and the restated submission retained in full, with their manifests, linked by `supersedes`, and both reproducible. The original is never overwritten                                                                                     |

And the corresponding prohibition, which is the whole point:

> **A past reference date is never silently recomputed.** If the pipeline can produce a different number for a
> submitted reference date without producing a restatement record, it has destroyed the only property the
> submission had.

Enforce it mechanically: a re-run of a signed reference date produces a _comparison_, not a replacement, and
writing a new signed submission for an already-signed (module, reference date) requires an approved
restatement record to exist. Make the storage append-only (`finance-expert`, auditable append-only trail) so
the enforcement is not merely a convention.

---

## 6. The submission pipeline

### 6.1 The stages and where the controls sit

| Stage               | What happens                                                                      | Control that must sit here                                                                                                                             |
| ------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Ingestion**       | Source extracts land, unmodified, with a snapshot id                              | Completeness against a declared expected-file manifest; record-count and control-total agreement with the source system; extraction timestamp captured |
| **Staging**         | Type-cast, structurally validated, still one-for-one with source                  | Referential integrity; rejection of malformed rows to a quarantine with an owner — never a silent drop                                                 |
| **Enrichment**      | Attributes attached: counterparty, sector, rating, collateral, classification, FX | Mandatory-attribute completeness per framework; default/fallback usage counted and thresholded; reference data effective-dated                         |
| **Aggregation**     | Dimensional facts computed; templates projected                                   | Reconciliation to source control totals; cross-framework bridges (§4); recomputation determinism check                                                 |
| **Validation**      | EBA/NCA rules + internal rules + plausibility checks                              | Blocking vs non-blocking separated; every failure routed to a named owner with a deadline                                                              |
| **Sign-off**        | Human accountability attaches                                                     | See §6.2                                                                                                                                               |
| **Submission**      | Instance document transmitted                                                     | Transmission is idempotent and keyed (`finance-expert` M7); the submitted artifact is hashed and stored                                                |
| **Acknowledgement** | Regulator ACK/NACK received and matched                                           | Unmatched ACK after an SLA is an incident, not a housekeeping item — B4                                                                                |
| **Resubmission**    | Corrections issued                                                                | Only via §5.3; every resubmission carries `supersedes`                                                                                                 |

### 6.2 What sign-off must mean to be evidence

Sign-off is the point at which a person becomes personally answerable. A checkbox in a workflow tool is not
evidence of anything. To function as evidence, sign-off must record:

1. **Who** — an identity, not a role mailbox, with the authority to sign recorded in a delegation register.
2. **What exactly** — the SHA-256 of the instance document being signed, so the artifact cannot change after
   signature. If the file can be regenerated after sign-off, the signature covers nothing.
3. **On what basis** — the validation report (pass/fail per rule), the reconciliation and bridge results, the
   list of manual adjustments with their causes, and the movement analysis versus the prior period, all
   presented at the moment of signature and stored with it.
4. **With what exceptions** — every known defect accepted, each with an owner, a remediation date, and a
   quantified impact. An accepted defect with no quantified impact is not an accepted defect; it is an
   unknown.
5. **When** — timestamped, before submission, and not backdatable (`finance-expert`, auditable append-only
   trail).

The test: hand the sign-off pack to someone who did not prepare it and ask them what they would have to
believe for the numbers to be wrong. If the pack does not let them form that view, it is not evidence.

### 6.3 Late-arriving source data against a fixed reference date

This is the recurring operational problem, and the source of most quiet restatements. A reference date is
fixed; source systems keep producing information about it after it passes — a trade booked late, a valuation
corrected, a collateral revaluation, a counterparty reclassified, an accrual adjusted.

The broken pattern is to let the extract float: re-pull from source at submission time, take whatever is
there, and be unable to explain why last week's dry run differed. The correct pattern has three rules:

1. **Cut-off is declared, dated and per-source.** Each source has a stated cut-off (e.g. "T+4 business days,
   23:00 CET") recorded as reference data. Everything arriving before it is in; everything after is out and
   _visible_.
2. **Post-cut-off arrivals are captured, not discarded.** They land in a late-arrival register with their
   value impact quantified against the affected cells, and are assessed against a materiality threshold. Below
   threshold, they roll into the next reference date with the difference disclosed in the bridge. Above
   threshold, they trigger the restatement decision (§5.3) — a decision, made by a person, recorded.
3. **The pipeline is bi-temporal so both questions are answerable.** "What did we know at cut-off?" (what was
   submitted) and "what do we know now?" (what is true) are different queries over the same store, and both
   must work. Squashing them into one is what makes a submission unreproducible.

This is the same closed-period discipline as the accounting close, and it must be aligned with it — see
`finance-expert` M10 (threefold time and closed periods); a regulatory cut-off that sits inside an open
accounting period will produce a FINREP-to-statutory break every quarter, by construction.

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

## Where to check the current text

| Topic                                                                        | Source                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EBA reporting frameworks, release and application dates                      | https://www.eba.europa.eu/risk-and-data-analysis/reporting/reporting-frameworks                                                                                  |
| Framework 4.4 phases and module dates                                        | https://www.eba.europa.eu/risk-and-data-analysis/reporting/reporting-frameworks/reporting-framework-4.4                                                          |
| EBA validation rules and technical packages                                  | Published with each framework release on the pages above                                                                                                         |
| BCBS 239 implementation status (no binding force)                            | BCBS Newsletter No. 36, 6 Jan 2026 — https://www.bis.org/publ/bcbs_nl36.htm                                                                                      |
| ECB Guide on effective risk data aggregation and risk reporting (3 May 2024) | https://www.bankingsupervision.europa.eu — Framework → Legal framework                                                                                           |
| AnaCredit Regulation (EU) 2016/867                                           | https://eur-lex.europa.eu/eli/reg/2016/867/oj/eng                                                                                                                |
| AnaCredit Q&A, incl. NACE Rev. 2.1 from 31 Jan 2026                          | https://www.ecb.europa.eu/stats/ecb_statistics/anacredit/questions/html/index.en.html                                                                            |
| IReF milestones (8 June 2026)                                                | https://www.ecb.europa.eu/press/pr/date/2026/html/ecb.pr260608~6766ec7154.en.html                                                                                |
| EBA Pillar 3 Data Hub go-live                                                | https://www.eba.europa.eu/publications-and-media/press-releases/eba-pillar-3-data-hub-goes-live                                                                  |
| EBA operational risk reporting, June 2026 reference date                     | https://www.eba.europa.eu/publications-and-media/press-releases/eba-provides-guidance-banks-enhanced-reporting-requirements-operational-risk-ahead-new-june-2026 |
| EBA final report, RTS on operational risk loss mandates (Aug 2025)           | https://www.eba.europa.eu — Regulation and policy → Operational risk                                                                                             |
| US Call Report RFI (1 Dec 2025, comments closed 30 Jan 2026)                 | https://www.federalregister.gov/documents/2025/12/01/2025-21621/request-for-information-streamlining-the-call-report                                             |
| FFIEC forms and instructions (031 / 041 / 051), deadlines                    | https://www.ffiec.gov/resources/reporting-forms                                                                                                                  |
| FR Y-9C forms and instructions                                               | https://www.federalreserve.gov/apps/reportingforms/                                                                                                              |

---

## Review questions

1. Show the binding table that resolves taxonomy version per module per reference date. For the December 2026
   reference date, which modules bind to 4.3 and which to 4.4 Phase 1 — and can the pipeline produce both in
   one run without a shared mutable taxonomy handle?
2. Pick any non-zero cell in the last submitted COREP return. Produce, from the system and without manual
   work, the list of instruments behind it, the transformations applied, the reference data versions read,
   and demonstrate that the instrument-level contributions sum to the reported value.
3. Re-run a submission from eighteen months ago from its stored manifest. Does the SHA-256 of the produced
   instance document match the one that was submitted? If not, which of the four frozen items (source
   snapshot, logic version, reference data knowledge date, parameter set) was not actually frozen?
4. Can the platform produce a number for a signed reference date that differs from the submitted number
   _without_ an approved restatement record existing? Show the mechanism that prevents it.
5. Show the published COREP-to-FINREP bridge for the last four quarters. Is every bridging item typed to a
   closed cause vocabulary, is "other" zero, and is the residual zero?
6. Produce the log of ad-hoc risk-aggregation drills for the last four quarters: who set the request, what
   was the SLA, what was the elapsed time, was lineage delivered with the answer, and was the number later
   corrected?
7. For each data-quality check that failed in the last cycle, name the individual who owns the _source_ data.
   How many of those owners sit inside the regulatory reporting team?
8. List every manual adjustment applied in the last cycle with its value impact, cause code, root-cause
   ticket and recurrence count. How many have recurred three or more consecutive cycles, and who accepted
   them?
9. Show the sign-off record for the last submission: the hash of the signed artifact, the validation report
   as at signature, the reconciliation results, the manual adjustment register, and the list of accepted
   defects with quantified impact. Could the file have been regenerated after signature?
10. When NACE Rev. 2.1 became mandatory on 31 January 2026, which other frameworks consumed the same code
    list, how was the split-and-merge mapping decided and stored, and can a pre-31-January-2026 reference date
    still be re-run on NACE Rev. 2?
