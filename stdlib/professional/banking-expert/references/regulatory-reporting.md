# Regulatory and statistical reporting

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

Regulatory reporting is a data supply chain with a supervisor at the end of it and a legal signature in the
middle. It is not a reporting function that sits downstream of engineering; it is the engineering discipline
that decides whether a bank can prove anything about itself. Everything below assumes the money-correctness
layer of `finance-expert` (ledger as source of truth, minor units, closed periods, reports from the ledger —
M1, M4, M10, M19) and does not restate it.

---

**Section numbers run across two files.** Sections 1 to 6 are here; sections 7 to 12 - data quality
as a control system, AnaCredit and granular reporting, Pillar 3, the US reporting estate, an
operational-risk loss worked example, and building the platform - are in
`reporting-controls-and-frameworks.md`. A bare section reference resolves to whichever of the two
files holds that number.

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

Sections 7 to 12 - data quality as a control system, AnaCredit and granular reporting, Pillar 3,
the US reporting estate, an operational-risk loss worked example, and building the platform -
continue in `reporting-controls-and-frameworks.md`. The source table and review questions below
cover both files.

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
