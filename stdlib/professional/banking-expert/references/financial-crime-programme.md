# The financial-crime programme

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

## 1. Scope — what this file owns, and the line it does not cross

This file is the **institution's programme**: who is accountable, which obligations attach, how the operating
model is built, what evidence it produces, and what happens when a supervisor examines it. It is not about how
a detector works.

| Topic                                                                                                                                | Owner                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Features, scoring, name-matching algorithms, fuzzy-match tuning, model mechanics, graph typologies                                   | `finance-expert` → `risk-fraud-credit.md`, `financial-crime-model-governance.md` |
| Vendor selection, screening/monitoring platform implementation, list-data plumbing products                                          | `regtech-expert`                                                                 |
| Screening placement in the payment path and returns                                                                                  | `payment-operations-and-controls.md`                                             |
| ISO 20022 field content and cover payments                                                                                           | `payments-and-messaging.md`                                                      |
| Ledger, postings, reversal, reconciliation, the audit trail itself                                                                   | `finance-expert` M1–M20 (esp. **M14**)                                           |
| Partner-programme financial crime, sponsor-bank oversight of a fintech's book                                                        | `bank-partnership-baas.md`                                                       |
| **Governance, EWRA, CDD/KYB lifecycle, screening and monitoring operating models, SAR, correspondent DD, exams, lookbacks, metrics** | **this file**                                                                    |

Cross-link; do not duplicate. If you are writing about Jaro-Winkler thresholds or a gradient-boosted alert
model, you are in `finance-expert`'s file.

**This is engineering guidance, not legal advice.** Whether an obligation applies to your institution, what
its text requires, and whether a customer or transaction must be reported are decisions for your
money-laundering reporting officer / BSA officer / head of financial crime compliance and, where they say so,
counsel. Throughout, _"the compliance owner decides"_ means exactly that: engineering builds the mechanism and
the evidence, and does not choose the answer.

## 2. Why it is a programme and not a control

A control either fired or did not. A programme is a standing capability assessed for **adequacy** — design,
resourcing, governance, demonstrated effectiveness — independently of whether any alert was right. This is the
most misunderstood point in bank engineering: you can dispose of every alert correctly and still fail an
examination, and you can miss a laundering network and survive one, if the programme was adequately designed,
resourced and evidenced.

### 2.1 The named officer, and personal accountability

Every regime requires a named human — not a team, not a function.

| Jurisdiction              | Hook                                                                                                          | The named role(s)                                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **US**                    | 31 CFR 1020.210; AML Act 2020 §6101                                                                           | A designated individual coordinating and monitoring day-to-day compliance — the **BSA officer**. Programme must also carry internal controls, independent testing, training, and risk-based ongoing CDD (the five pillars)                                         |
| **UK**                    | MLR 2017 reg. 21; POCA 2002 ss. 330–332; FCA SYSC 6.3; SM&CR                                                  | A **board/senior-management member** responsible for MLR compliance and a **nominated officer (MLRO)** who receives internal reports and files SARs; under SM&CR a senior management function with a statement of responsibilities                                 |
| **EU (to 9 Jul 2027)**    | AMLD4/5 as transposed; EBA guidelines on the role and responsibilities of AML/CFT compliance officers         | A management-body member accountable for AML/CFT, plus a compliance officer running it                                                                                                                                                                             |
| **EU (from 10 Jul 2027)** | Reg. (EU) 2024/1624 (**AMLR**, applies **10 July 2027**), Dir. (EU) 2024/1640, Reg. (EU) 2024/1620 (**AMLA**) | Same two-role split, directly applicable. AMLA (Frankfurt) begins **direct supervision of selected obliged entities from 2028**; the EBA published a draft reporting framework in August 2026 for a **2027 data collection** determining eligibility for selection |

Engineering consequence: **the BSA officer/MLRO is a required approver on a defined change set**, recorded as
a system record and not an email — thresholds, scenario retirement, whitelist entries, CDD tier definitions,
list sources, screening algorithm changes. If your pipeline cannot show who approved a threshold and when, the
threshold has no owner.

### 2.2 Three lines, stated as who does what to whose artifact

| Line    | Who                                                           | Owns                                                                                                                     | Does _not_ own                                                |
| ------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| **1st** | Business, onboarding, operations, alert handling, engineering | Executing CDD, dispositioning alerts, running the platform, data quality at source                                       | Risk appetite, what is suspicious as policy, signing the EWRA |
| **2nd** | Financial crime compliance under the MLRO/BSA officer         | Policy, EWRA, CDD tiers, scenarios and thresholds, lists and match rules, SAR decisions, training, regulatory engagement | Building or operating the platform; marking its own homework  |
| **3rd** | Internal audit / independent testing                          | Independent assessment of design and operating effectiveness, reported to the audit committee                            | Designing the controls it tests                               |

The failure mode is a bank where engineering owns the thresholds because engineering owns the config file:
a second-line function executed by the first line with no evidence trail, findable in an afternoon by asking
who last changed a parameter and where the approval is.

### 2.3 Board reporting and independent audit

| Artifact                             | Cadence                                     | Must contain                                                                                                                         |
| ------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| MLRO/BSA officer report to the board | ≥ annually; MI monthly/quarterly            | Effectiveness, EWRA outcome, exceptions and breaches, backlogs, **resourcing adequacy**, regulatory interactions, remediation status |
| Independent testing / internal audit | Risk-based, commonly annual, rotating scope | Coverage map, testing approach, sample sizes, findings with severity, management response with dated owners                          |
| Model validation                     | By materiality (§6.4)                       | Conceptual soundness, outcomes analysis, ongoing monitoring, limitations                                                             |
| EWRA                                 | ≥ annually + on trigger                     | §3                                                                                                                                   |

The board report is the document an examiner reads first to decide whether the board was told the truth. The
fastest way to fail is a report showing only green while operating MI shows a 40,000-file review backlog.
**Generate the board pack from the same store as the operating MI**, with the same definitions, or you will
publish two numbers for the same thing and be asked which one you believed.

## 3. The enterprise-wide risk assessment

### 3.1 Structure

```
inherent risk  (likelihood × impact per risk factor, from data — not opinion)
    ↓  control effectiveness  (design + operating effectiveness, evidenced by testing)
residual risk  → compared to stated appetite → gap → action with an owner and a date
```

Three structural rules most first attempts get wrong. **Inherent risk is assessed before controls and written
down separately** — a bank that scores inherent risk low _because_ it has controls has produced a document
with no analytical content. **Control effectiveness is evidenced, not asserted**: "we screen daily" is a
design claim; the evidence is a test result showing the run completed against the current list version with a
measured exception rate. **Residual risk above appetite produces an action, not a footnote** — an EWRA with no
actions is either a perfect institution or an unread document.

### 3.2 The risk factors that actually drive it

| Category             | Factors that move the score                                                                                                                                                            | Data required to score it                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Customer**         | Trusts, foundations, nominee structures; PEPs and associates; cash-intensive businesses; MSBs and non-bank PSPs; CASPs; non-residents; layered ownership; turnover-to-balance outliers | Party master with entity type, UBO chain, PEP status, industry code, residency, behaviour                          |
| **Product**          | Correspondent accounts, trade finance, private banking, pooled/client-money accounts, prepaid, FX, instant payments, remote-opened accounts, cash, payable-through arrangements        | Product catalogue mapped to risk attributes (`products-and-servicing.md`)                                          |
| **Geography**        | FATF grey/black lists, EU high-risk third countries (delegated act), national lists, sanctions-adjacent and ownership-opaque jurisdictions                                             | Customer residence/nationality, UBO jurisdictions, counterparty country, incorporation jurisdiction of every layer |
| **Channel/delivery** | Non-face-to-face onboarding, remote IDV, intermediated introduction, agents and distributors, API-only partner channels, third-party initiation                                        | Onboarding channel as a first-class party attribute, not inferred from a source-system name                        |
| **Transaction**      | Volume/value distribution, cross-border share, instant share, cash share, counterparty concentration, round-amount behaviour                                                           | Complete transaction data with counterparty identifiers preserved end to end (B13)                                 |

Every risk factor is a query over data you must therefore hold in queryable form. An EWRA whose geography
section says "we do not have counterparty country for acquiring" has just written your engineering backlog.

### 3.3 Cadence and triggers

Annual is the floor. Refresh on: a new product or market; a material acquisition or portfolio purchase; a
partner-programme launch (`bank-partnership-baas.md`); a change in the national risk assessment; a supervisory
finding; an enforcement action against a peer with the same model; **a step change in volume** — which is
precisely the fact pattern in the 2026 OCC consent order in §11.3.

### 3.4 The engineering point: thresholds descend from the EWRA or they are unevidenced

Every monitoring threshold, screening match setting, CDD tier boundary and review interval must trace to a
risk factor in a specific, identified version of the EWRA (B2 — dated reference data with a named owner).

**Broken, and extremely common:**

```python
# monitoring/scenarios/structuring.py — deployed with the application
CASH_STRUCTURING_THRESHOLD = 9500   # who chose this? when? approved by whom?
LOOKBACK_DAYS = 30                  # changed in a hotfix in 2023; nobody remembers why
```

The threshold is now a code artifact: changing it is a deploy, reproducing last year's alerting means checking
out last year's commit and hoping it still runs, and the approver is a git blame line belonging to an engineer
who is not the compliance owner.

**Fixed — dated reference data with an approval and a lineage to the EWRA:**

```sql
CREATE TABLE fc_parameter (
  parameter_id     text        NOT NULL,   -- 'TM.STRUCT.CASH.AGG_THRESHOLD'
  scenario_id      text        NOT NULL,
  scenario_version int         NOT NULL,
  value_numeric    numeric(20,4),
  currency         char(3),                -- minor-unit discipline: finance-expert M4
  effective_from   date        NOT NULL,
  effective_to     date,                   -- NULL = current
  ewra_version     text        NOT NULL,   -- 'EWRA-2026.1'
  ewra_risk_factor text        NOT NULL,   -- 'CUST.CASH_INTENSIVE'
  rationale_ref    text        NOT NULL,   -- tuning study document id
  approved_by      text        NOT NULL,   -- the BSA officer / MLRO, by name and role
  approved_at      timestamptz NOT NULL,
  PRIMARY KEY (parameter_id, effective_from)
);
```

Two consequences worth stating to a sceptical delivery lead. **Re-running a past period becomes a query** —
select the row whose `[effective_from, effective_to)` contains the business date; this is what makes the
lookback in §7.6 possible at all. And **"why 9,500?" has an answer with a name on it**: `rationale_ref`,
`ewra_risk_factor`, `approved_by`. Without those three columns the honest answer is "we don't know", which in
an examination is indistinguishable from "we have no programme". Test it: pick three production thresholds and
try to reach the EWRA in two hops.

## 4. CDD, KYC and KYB as a data lifecycle

The gate at account opening is the easy part. The obligation that fails examinations is keeping the record
current and proving you did.

### 4.1 Onboarding evidence

| Step                                      | Produces                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Identify the customer                     | Identity attributes; for entities, legal form, registered address, constitutional documents         |
| Verify from reliable, independent sources | The **evidence itself** plus method, source, date, and the operator or system that performed it     |
| Identify and verify beneficial owners     | UBO set, ownership/control basis, and the chain that produced it                                    |
| Understand purpose and intended nature    | Expected activity — the baseline monitoring later compares against, captured as data, not free text |
| Rate the customer                         | Risk tier with the factor values and model version that produced it (B14)                           |

Retention is a **five-year** floor after the end of the relationship or occasional transaction across the EU
(AMLR Art. 77 and predecessors), UK (MLR 2017 reg. 40) and US (31 CFR 1020.410 and the SAR/CTR rules). The EU
and UK also impose a **duty to delete** at expiry absent another lawful basis — the source of the tension in
§12.3.

Store the **evidence**, not a boolean. `identity_verified = true` is worthless three years later. Store the
document or data source, the extracted attributes, the result, the provider and its reference, the timestamp,
and a hash of the artifact so you can prove it has not changed.

### 4.2 Tiers and EDD triggers

Tier boundaries are the compliance owner's, not engineering's. Simplified due diligence is not "no due
diligence", and permission for it differs by jurisdiction.

| Tier                         | Due diligence                                                                                 | Review interval | Approval                         |
| ---------------------------- | --------------------------------------------------------------------------------------------- | --------------- | -------------------------------- |
| Simplified (where permitted) | Reduced set; identity + verification still required                                           | Longest         | Automated                        |
| Standard                     | Full CDD                                                                                      | Medium          | Automated with exception routing |
| Enhanced                     | Full CDD + source of wealth/funds, adverse media, structure walk, enhanced ongoing monitoring | Shortest        | Named senior approver            |
| Prohibited                   | Decline (shell banks, unlicensed MSBs, appetite exclusions)                                   | n/a             | n/a                              |

Build EDD triggers as a rule set evaluated **continuously over the party record**, not as an onboarding
checklist. Each is a data dependency:

| Trigger                                       | Data needed                                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| PEP (self, family member, close associate)    | Screening result with relationship type and source. Domestic vs foreign PEP treatment differs by jurisdiction                                  |
| High-risk third country nexus                 | Jurisdiction on customer, UBO or material counterparty. EU list is a delegated act; FATF lists change each plenary — dated reference data (B2) |
| Third-country correspondent relationship      | Counterparty licence, jurisdiction, respondent type (§8)                                                                                       |
| Complex or unusual ownership                  | Depth of the ownership graph, nominees/bearer instruments, jurisdictional layering (§4.4)                                                      |
| Remote onboarding without a qualifying method | Onboarding channel and IDV method (EBA remote-onboarding guidelines apply in the EU)                                                           |
| Adverse media above a defined severity        | Screening result with source class and severity                                                                                                |
| Divergence from expected activity             | Onboarding baseline vs observed activity                                                                                                       |

### 4.3 Ongoing due diligence: risk-based, but clocked

The obligation is to keep documents, data and information **up to date** and scrutinise transactions against
the expected profile. AMLR's recitals put it plainly: reviews are periodic _and_ triggered by changes in
circumstances. That is a risk-based obligation with a calendar backstop, and it produces the most common
evidencing failure in a bank.

**Broken:** `SELECT * FROM party WHERE next_review_date <= current_date LIMIT 500`. The due date is set once at
onboarding and never recomputed when the tier changes; the `LIMIT` silently creates a backlog nobody measures;
there is no record of what was due and not done; a party whose row was never populated is invisible forever.

**Fixed — the due date is derived from the current tier, the backlog is a measured quantity, and the clock is
monitored (B11, B4):**

```sql
CREATE VIEW party_review_clock AS
SELECT p.party_id, r.tier,
       COALESCE(rv.completed_at, p.onboarded_at)                                  AS last_review_at,
       COALESCE(rv.completed_at, p.onboarded_at)
         + (i.interval_months || ' months')::interval                             AS review_due_at
FROM   party p
JOIN   LATERAL (SELECT tier FROM party_risk_rating x            -- append-only rating history
                WHERE x.party_id = p.party_id
                ORDER BY rating_seq DESC LIMIT 1) r ON true
JOIN   cdd_review_interval i ON i.tier = r.tier                 -- dated reference data (B2)
       AND i.effective_from <= current_date
       AND (i.effective_to IS NULL OR i.effective_to > current_date)
LEFT   JOIN LATERAL (SELECT completed_at FROM cdd_review v
                     WHERE v.party_id = p.party_id AND v.completed_at IS NOT NULL
                     ORDER BY completed_at DESC LIMIT 1) rv ON true
WHERE  p.status = 'ACTIVE';
```

`party_risk_rating` is append-only and carries, per rating: tier, score, `model_id`, `model_version`, ranked
`drivers`, any override with its author and reason, and `effective_from` (B14). Then a monitor fires **before**
the clock expires (B4): warn at 60 days to due for EDD files, 30 for standard, and page when the projected
completion rate cannot clear the queue before the due dates of files already in it. A backlog discovered by an
auditor is a finding; a backlog your own tripwire raised, with a dated plan, is a managed risk.

**Trigger events** that must re-evaluate the rating and may open a review: change of beneficial ownership or
control; change of legal form, name or registered address; change of residence, incorporation or tax
residence; a new cross-border or cash-enabled product; an undiscounted screening hit; a SAR filed on the
customer; unexplained activity change; PEP status change; adverse media; document expiry; migration between
partner programmes; reactivation after dormancy. Model these as **domain events with durable subscriptions**,
not batch diffs — a diff cannot tell you _when_ the change happened, and "when" is what the clock measures
from.

### 4.4 UBO and the layered-ownership problem

| Regime | Threshold                                                                                                                                                                                                                   | Registry position as at 2026-09-10                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EU** | 25% of shares/voting rights/ownership interest, or control by other means (AMLR Art. 51). AMLR contemplates **lower sector-specific thresholds** — do not hard-code 25% without checking Art. 51 and any delegated act (B2) | National registers, access reshaped after the 2022 CJEU judgment on public access; obliged entities retain access                                                                                                                                                                                                                                                                                                             |
| **UK** | 25% (PSC regime; MLR 2017)                                                                                                                                                                                                  | Companies House PSC register public; ECCTA identity-verification reforms phasing in                                                                                                                                                                                                                                                                                                                                           |
| **US** | 25% ownership prong **plus** one control-prong individual (31 CFR 1010.230)                                                                                                                                                 | **The federal registry is no longer a source for US entities.** FinCEN's BOI Reporting Requirement Revision was **finalised 11 August 2026, published 14 August 2026**, making permanent the March 2025 interim final rule: only entities formed under foreign law and registered to do business in a US state or tribal jurisdiction are reporting companies, and US-person beneficial owners are exempt from being reported |

The US position inverts an assumption much 2023-era architecture made: **a US bank cannot obtain beneficial
ownership for a US-formed legal entity customer from the FinCEN registry, because the registry no longer
collects it.** The bank's own CDD-rule obligation to collect it from the customer is unchanged; whether a
conforming amendment to 31 CFR 1010.230 has issued is worth checking before designing to either state.

Ownership is a graph. The percentage test is on **effective** ownership through the chain; control is tested
separately and is not multiplied.

```python
from decimal import Decimal
from typing import Iterator

THRESHOLD, MAX_DEPTH = Decimal("0.25"), 12   # a chain deeper than this is itself a risk finding

def effective_owners(root: str, graph: dict, depth: int = 0,
                     carried: Decimal = Decimal("1"), path: tuple = ()) -> Iterator[tuple]:
    """Yield (node, effective_share, path, stop_reason). Unresolvable branches are yielded, never dropped."""
    if depth >= MAX_DEPTH:
        yield (root, carried, path, "MAX_DEPTH"); return
    entity = graph.get(root)
    if entity is None:
        yield (root, carried, path, "UNKNOWN_ENTITY"); return
    for h in entity.holdings:                       # h: holder_id, holder_kind, share, is_control
        p = path + (root,)
        if h.holder_kind == "NATURAL":
            yield (h.holder_id, carried * h.share, p, "NATURAL")
        elif h.holder_kind in ("UNKNOWN", "NOMINEE"):
            yield (h.holder_id, carried * h.share, p, h.holder_kind)
        elif h.holder_id in p:                      # circular cross-holding
            yield (h.holder_id, carried * h.share, p, "CYCLE")
        else:
            yield from effective_owners(h.holder_id, graph, depth + 1, carried * h.share, p)
```

Three rules matter more than the arithmetic. **An unresolvable branch is an escalation, not a zero** —
`UNKNOWN`, `NOMINEE`, `CYCLE` and `MAX_DEPTH` must surface to a human; code that silently drops them produces
a clean UBO list that is a lie. **Control by other means is not multiplied** — a 5% holder with a golden
share, board appointment rights or a shareholders' agreement is a beneficial owner at 5%, so keep control as a
separate evidenced flag. And **if no natural person is identified after exhausting ownership and control, the
senior managing official is recorded — and that fact is itself a risk factor**, not a resolution; record why
the fallback was used.

### 4.5 Remediating a legacy book

| Step                           | What good looks like                                                                                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Size it                        | Count files by gap type (no UBO, unverified UBO, expired ID, no source of funds, no expected activity, unrated) × risk tier. A single "non-compliant" number is not a plan          |
| Prioritise                     | Highest residual risk first — EDD population, high-risk jurisdiction nexus, cash-intensive, correspondent. Do **not** start with the easiest cohort to make the burn-down look good |
| Choose the mechanic per cohort | Straight-through re-verification from data sources; outreach with a deadline; governed exit for non-response                                                                        |
| Set exit criteria              | Written before the cohort starts, approved by the compliance owner                                                                                                                  |
| Instrument                     | Burn-down by cohort, **arrival rate of newly non-compliant files**, and a projected completion date recalculated weekly                                                             |
| Govern the exit                | Exit for failure to provide CDD is a conduct event; the compliance owner and conduct/legal decide, not operations                                                                   |

Success is determined by **arrival rate versus completion rate** — the number most remediation programmes do
not publish. If arrivals exceed completions you are not remediating, you are treading water. Publish it.

## 5. Screening as an operating model (B12)

> **B12 — Screening is a property of the counterparty book, not a hop in the payment path.** The customer base
> is screened against the current lists on a schedule and immediately on each new designation; the payment
> path consults a local decision. A synchronous screening call inside an instant-payment SLA is a design
> defect.

### 5.1 List management

| List class                               | Examples                                                                                                                                            | Legal force                                                                                                                                                                                    | Update pattern                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Sanctions — statutory                    | OFAC SDN and Consolidated (Non-SDN); UN Security Council Consolidated List; EU CFSP decisions + implementing regulations; UK OFSI consolidated list | **Binding.** The legal instrument is the source of truth, not any convenience file                                                                                                             | Irregular, without notice, sometimes intraday |
| Sanctions — aggregated convenience files | The European Commission's consolidated list of persons under EU financial sanctions                                                                 | **Not warranted.** DG FISMA's Instant Payments Regulation Q&A **161** states the Commission assumes no liability for the list and does not intend it to discharge a PSP's screening obligation | Frequent, best-effort                         |
| Export control / sectoral                | Entity lists, dual-use, sectoral measures                                                                                                           | Binding, different obligation shape                                                                                                                                                            | Irregular                                     |
| PEP data                                 | Commercial providers                                                                                                                                | **No legal list exists.** PEP status is a risk factor you determine                                                                                                                            | Provider-defined                              |
| Adverse media                            | Commercial providers                                                                                                                                | None                                                                                                                                                                                           | Continuous                                    |
| Internal                                 | Exited customers, known mules, policy prohibitions                                                                                                  | Policy                                                                                                                                                                                         | Yours                                         |

The Q&A 161 point generalises beyond the EU: **the list you screen against is your list, assembled by you from
binding instruments, and its correctness is your liability.** A provider feed is an input to your list of
record, not a substitute for it. Therefore: version every snapshot with a content hash, per-source publication
timestamps and the ingestion timestamp; reconcile provider deltas against the underlying instruments for at
least the highest-severity programmes and measure the lag from instrument to live list (a reportable control
metric); and treat a provider outage as an incident with a manual fallback, because the obligation does not
pause.

**Name matching itself is out of scope here** — normalisation, transliteration, phonetic encoding,
token-set scoring and secondary-identifier disambiguation belong to `finance-expert`'s
`financial-crime-model-governance.md`. What this file governs is what surrounds the matcher: which lists, at what
currency, over which population, with what evidence, and who owns the cut-off.

### 5.2 Screening points

| Point                                  | What is screened                                                                                                                   | Timing                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Prospect / pre-onboarding              | Applicant; for entities, directors, UBOs, authorised signatories                                                                   | Before the relationship is established                                                    |
| Onboarding decision                    | The same set                                                                                                                       | At decision                                                                               |
| The whole book, standing               | Every party record and every related party                                                                                         | On a schedule and on list change                                                          |
| Party attribute change                 | The changed record                                                                                                                 | On the event                                                                              |
| Payment initiation and receipt         | Counterparties not in your book, free-text fields, and non-party data (goods, vessels, jurisdictions) where the programme requires | Per message, for cross-border and non-exempt flows — `payment-operations-and-controls.md` |
| Trade finance and non-payment products | Documents, goods, vessels, ports, end users                                                                                        | Per transaction                                                                           |

### 5.3 The Instant Payments Regulation inversion — verified

For euro instant credit transfers under Regulation (EU) No 260/2012 as amended by Regulation (EU) 2024/886,
**Article 5d** requires a PSP to verify whether its own payment service users are subject to EU targeted
financial restrictive measures **immediately after the entry into force of any new such measure or amendment**
(DG FISMA Q&A **152** confirms the reading between daily checkpoints) and **at least once every calendar day**;
and, when executing an instant credit transfer, the PSP **shall not verify whether the payer or payee is
subject to targeted financial restrictive measures in addition to those verifications**. Article 5d applies to
PSPs in all Member States **from 9 January 2025** (DG FISMA Q&A 87).

|                   | Pre-IPR default                                                                                          | Under Art. 5d                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit of screening | The transaction                                                                                          | **The payment service user**                                                                                                                 |
| Frequency         | Per message, synchronously in the payment path                                                           | Daily minimum, plus immediately on each new designation                                                                                      |
| Latency budget    | Screening inside a ~10s end-to-end SLA                                                                   | None in the payment path                                                                                                                     |
| Failure mode      | Timeouts, false-positive queues blocking settlement, screening as a single point of failure for the rail | A stale book snapshot — a _screening_ failure, not a _payment_ failure                                                                       |
| What you evidence | Per-transaction screening logs                                                                           | List currency, run completion, coverage of the full PSU population, and the interval from designation entry into force to completed rescreen |

The scope is EU-internal SEPA instant credit transfers in euro; **it does not switch off transaction screening
for cross-border correspondent flows**, which remain message-screened. Both models therefore run in the same
institution against the same lists and must not diverge — a designation applied by book screening but not by
payment screening is a control gap that surfaces as inconsistent outcomes for the same name. This is B12 as
law rather than design preference; build the rest of the estate the same way.

### 5.4 Rescreening on list change

Delta screening (changed list entries against the whole book) is necessary but not sufficient. **A full
rescreen is required whenever matching behaviour changes**, not only when the list changes.

| Change                                                  | Delta enough?                           | Why                                         |
| ------------------------------------------------------- | --------------------------------------- | ------------------------------------------- |
| New or amended designation                              | Yes — delta against the full book       | Only the list side changed                  |
| New customer or changed party attribute                 | Yes — that record against the full list | Only the book side changed                  |
| Match algorithm, tokenisation or transliteration change | **No — full rescreen**                  | Every previously-cleared pair may now match |
| Threshold or score cut-off change                       | **No — full rescreen**                  | Same                                        |
| Alias / secondary-identifier handling change            | **No — full rescreen**                  | Same                                        |
| Provider data model change (e.g. new alias types)       | **No — full rescreen**                  | Same                                        |

Treat a full rescreen as a capacity-planned operation with a runbook: it produces a false-positive spike of a
different order to daily volume, and the day you most need it is the day you are least prepared.

### 5.5 False positives and the governance of a whitelist

A whitelist (good-guy list, discounted match) is a compliance artifact with a governance regime, not a
performance optimisation.

| Property      | Requirement                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Granularity   | Keyed to **(party record, list entry, list source, list version, match reason)** — never to a name string. A whitelist on "MOHAMMED ALI" is a control failure |
| Basis         | The evidence that discounted the match (date-of-birth mismatch, verified passport, confirmed different entity), stored with the entry                         |
| Approver      | The compliance owner, named, with a date                                                                                                                      |
| Expiry        | Mandatory; no permanent entries                                                                                                                               |
| Re-validation | Automatic invalidation when the list entry is amended, when identifying attributes change, or when matching behaviour changes (§5.4)                          |
| Audit         | Every use logged: which alert was suppressed, by which entry, when                                                                                            |
| Review        | Second-line sampling, plus an inventory in the board pack: count, age distribution, suppression volume                                                        |

The metric that reveals an abused whitelist is **suppression concentration**: if 3% of entries suppress 60% of
matches, someone has whitelisted a rule rather than a fact.

### 5.6 Blocking, rejecting and freezing

Different legal acts with different consequences; conflating them in code is a reportable error.

|              | Block / freeze                                                                                                                | Reject                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The funds    | Held in a blocked account (interest-bearing where required); the designated person's property interest is frozen              | Instruction refused, funds returned to sender, nothing held                                       |
| When         | A designated person, or an entity owned/controlled by one, has a property interest                                            | Prohibited transaction with no blockable property interest (varies by programme and jurisdiction) |
| Who decides  | The sanctions compliance owner, per programme and licence — **not** engineering, and not a rule engine's default branch       | Same                                                                                              |
| US reporting | To OFAC within **10 business days** (31 CFR 501.603); annual report of property blocked as of 30 June due **by 30 September** | Rejected transactions to OFAC within **10 business days** (31 CFR 501.604)                        |
| EU/UK        | Freeze and report to the competent authority / OFSI per the applicable instrument; timings are instrument-specific            | Report per the applicable instrument                                                              |

Two facts to hold onto. **OFAC civil liability is strict** — no intent or knowledge required, and "the vendor
missed it" is at most a mitigating factor in the penalty analysis; the UK civil monetary penalty regime for
financial sanctions likewise does not require knowledge or suspicion. And **ownership tests are
jurisdiction-specific**: OFAC's **50 Percent Rule** treats an entity owned 50% or more, directly or indirectly,
in the aggregate, by one or more blocked persons as itself blocked _whether or not it is listed_, while the EU
and UK apply ownership-and-control tests with different formulations. You cannot implement one rule and call
it sanctions screening; which rule applies to which programme is a compliance determination captured as dated
reference data (B2), not a branch in a rule file.

## 6. Transaction monitoring as a governed system

### 6.1 The scenario inventory

One row per scenario, and it must be complete — a scenario running in production that is not in the inventory
is worse than no scenario.

| Column                   | Content                                                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `scenario_id`, `version` | Stable identifier, incrementing version                                                                                    |
| Typology                 | The laundering behaviour it detects, in words                                                                              |
| **EWRA risk factor**     | The link back to §3. A scenario with no risk factor should be challenged; a risk factor with no scenario is a coverage gap |
| Population               | Which customers/products/channels, expressed as a query, and its size                                                      |
| Parameters               | Referenced by `parameter_id`, never inlined                                                                                |
| Data dependencies        | Which fields, from which systems, and the completeness required for the scenario to be meaningful                          |
| Owner, status, dates     | Compliance owner by name; live/suppressed/retired; first live; last tuned; next tuning due                                 |
| Performance              | Alert volume, alert-to-case, case-to-report, over a stated window                                                          |

Coverage is assessed **against the EWRA, not against the vendor's scenario library**. The examiner's question
is "you assessed trade-based money laundering as high inherent risk — which scenario detects it, over which
population, and how was it calibrated?"

The **typologies themselves and the detector shapes that catch them** — structuring, layering, pass-through,
dormant-then-active, profile inconsistency, and their characteristic false positives — belong to
`finance-expert`'s `financial-crime-model-governance.md`. This file governs the inventory around them: the link to the EWRA, the
parameter provenance, the tuning evidence, the versioning and the reproducibility.

### 6.2 Thresholds and the tuning cycle

Thresholds are the compliance owner's decision. Engineering runs the experiments, produces the evidence and
implements the result; it does not choose the number, and must not be able to change it without the approval
recorded in §3.4.

| Stage                      | Activity                                                                                     | Evidence produced                                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Data profiling             | Distribution of the driving variable over the population, by segment                         | Population statistics, segment definitions                                                                                                                         |
| **Below-the-line (BTL)**   | Sample items that fell **below** the threshold and did not alert; review them as if they had | Sample design (size, stratification, confidence), review outcomes, count of BTL items judged productive — the direct evidence on whether the threshold is too high |
| **Above-the-line (ATL)**   | Sample alerts above the threshold; measure productivity by band                              | Productivity by threshold band — evidence on whether the threshold could rise without losing detection                                                             |
| Proposal                   | Recommended threshold with expected volume and productivity change                           | The tuning study                                                                                                                                                   |
| Challenge                  | Second-line / model-validation review                                                        | Challenge record with questions asked and answered                                                                                                                 |
| Approval                   | The compliance owner signs                                                                   | Approval record: name, date, rationale reference                                                                                                                   |
| Implementation             | Parameter row inserted with `effective_from`                                                 | §3.4                                                                                                                                                               |
| Post-implementation review | Did volume and productivity move as predicted?                                               | PIR document                                                                                                                                                       |

BTL testing is the stage most often skipped and the one most often requested, because it is the only evidence
that a threshold is not simply set wherever alert volume matches staffing. If your answer to "why 9,500?" is
"because at 9,000 we get more alerts than we can handle", you have described a **resourcing** decision
presented as a **risk** decision — exactly the finding in §11.

### 6.3 Data completeness makes a scenario meaningful or meaningless

Publish, per scenario, the completeness of each driving field over the scenario population, daily and
retained, and set a floor below which the scenario is declared **impaired** — with an issue, an owner and a
date — rather than quietly under-alerting. A cross-border structuring scenario over a population where 8% of
rows have no counterparty country is not a control with an 8% defect; it is a control with an **unbounded**
defect, because the missing 8% is not random — it is whichever channel or partner drops the field (B13; see
`payments-and-messaging.md` on truncation at translation boundaries).

### 6.4 Model validation

| Jurisdiction | Framework as at 2026-09-10                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **US**       | **SR 11-7 is superseded.** Interagency **SR 26-2 / OCC 2026-13 / FDIC FIL-15-2026 (17 April 2026)** replaced SR 11-7 and SR 21-8: narrower model definition (excluding simple calculators and deterministic tools), materiality-based tiering, validation cadence tied to materiality rather than a default annual cycle, framed as most relevant above $30bn total assets, with **generative and agentic AI explicitly out of scope** pending an interagency RFI |
| **UK**       | PRA **SS1/23** Model Risk Management principles                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **EU**       | No single AML-specific model rule; ECB/SSM expectations — named accountability, senior-management oversight, independent challenge, drift monitoring, data lineage, bias safeguards, and explainability "meaningful for decision-making"                                                                                                                                                                                                                          |

The narrower US definition raises a live question engineering must not answer alone: **is a rules-based
monitoring scenario a "model"?** A deterministic threshold rule arguably falls outside it; a segmentation
model, risk-rating model, alert-scoring model or anomaly detector plainly does not. That classification
belongs to model risk management and the compliance owner and must be recorded per scenario in the inventory,
because it determines validation cadence, documentation standard and what an examiner asks for.

Whatever the classification, **B14 applies to anything that decides about a customer**: the risk-rating model
that assigns a CDD tier and any model that scores or auto-closes an alert must emit version, inputs, ranked
drivers, cut-off and override _at decision time_, stored with the decision. Emitting it later is
reconstruction, not evidence.

### 6.5 The funnel, and what engineering owes

```
transactions → scenario population → alerts → cases → internal reports → filed reports
                                   ↘ auto-closed / discounted (governed, sampled, audited)
```

| Measure                              | Tells you                        | Trap                                                                      |
| ------------------------------------ | -------------------------------- | ------------------------------------------------------------------------- |
| Alerts per period per scenario       | Volume and stability             | A stable number can mean a stable book or a saturated cap                 |
| Alert-to-case conversion             | Whether alerts carry information | Raising it by tightening thresholds is not an improvement                 |
| Case-to-report conversion            | Whether investigation adds value | A very high rate suggests cases are opened only when the answer is known  |
| Auto-close rate and sampled accuracy | Whether automation is safe       | Auto-close without ongoing sampling is an unvalidated model in production |
| Alert age **distribution**           | Queue health                     | The mean hides the tail; the tail is what is examined                     |
| Reopened / late-escalated alerts     | First-pass disposition quality   |                                                                           |

Engineering owes the compliance owner three things, none negotiable. **Reproducibility of a past alert
decision (B18)**: given an alert id, reproduce the scenario version and parameter values as at the run date,
the input transactions as they stood, the party attributes and rating as at that time, the list version if
screening was involved, the model version and drivers, and the disposition with author and timestamp — if any
element is a _current_ value the reproduction is fiction. **Scenario versioning with an execution record**:
every run records scenario id and version, parameter set, population definition and size, business date,
start/end, records evaluated, alerts raised and completion status, so that a run which did not complete is
visible as such rather than as a day with few alerts. And **data completeness as a published, monitored
property** (§6.3), with impairment raised as an issue rather than absorbed.

## 7. Suspicious activity reporting

### 7.1 Escalation and the decision record

Internal report (from any employee, or from an alert) → investigation → recommendation → **MLRO/BSA officer
decision** → file or do not file → record. The decision is the named officer's and cannot be delegated to a
model, a score, or a committee that does not include them. Every step needs a timestamp, because §7.2's clock
runs from a defined event and you must be able to show when that event occurred.

The **no-file** decision is examined at least as hard as the file decision, and is the one most often
undocumented. The record must carry: trigger (alert ids, internal report, referral source); subject (party
ids, accounts, related parties considered); activity examined (period, transactions, amounts, counterparties);
analysis (what was considered and checked, what explanation was obtained and from where); conclusion with
reasoning that addresses the indicators rather than restating the conclusion; decision maker and timestamp;
and whether the subject goes on continuing review.

"Customer explained the activity" is not analysis. "Customer stated the funds were proceeds of a property
sale; completion statement obtained and matched to a £412,000 credit from a regulated conveyancer on 3 March;
consistent with declared source of wealth" is analysis. The difference is whether a reviewer three years later
can tell what you actually knew.

### 7.2 Filing clocks and quality

| Jurisdiction | Obligation                                                                                | Clock                                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **US**       | SAR (31 CFR 1020.320)                                                                     | **30 calendar days** from initial detection of facts that may constitute a basis for filing; if no suspect identified, up to **30 additional days**, never more than **60**                                                                                                |
| **US**       | Continuing activity                                                                       | Review at roughly **90-day** intervals; file a continuing SAR no later than **120 calendar days** after the previous related filing                                                                                                                                        |
| **US**       | CTR (31 CFR 1010.306)                                                                     | Within **15 days**                                                                                                                                                                                                                                                         |
| **US**       | 314(a) information request                                                                | Search records and respond within **14 days**                                                                                                                                                                                                                              |
| **UK**       | SAR to the NCA (POCA 2002 ss. 330–332)                                                    | "As soon as practicable" — no fixed day count, which makes your internal SLA the examinable clock                                                                                                                                                                          |
| **UK**       | DAML (defence against money laundering)                                                   | **7 working day** notice period; if refused, a **31 calendar day** moratorium (POCA s. 335/336), extendable by court order in further periods up to the statutory maximum introduced by the Criminal Finances Act 2017 — confirm the current maximum before building to it |
| **EU**       | Report promptly to the FIU and refrain from carrying out the transaction until instructed | Instrument- and Member-State-specific                                                                                                                                                                                                                                      |

Filing **quality** is what supervisors have escalated on for a decade: the narrative must say who, what, when,
where, why it is suspicious and how the institution identified it, with the transactions attached usably. A
technically timely SAR with an unusable narrative fails the obligation in substance — and "risk-based SAR
review" is a standard remediation article in consent orders (§11.3).

### 7.3 Tipping-off — what it forbids operationally

The prohibition (UK: POCA ss. 333A and 342, TACT ss. 21D and 39; US: SAR confidentiality under 31 CFR
1020.320(e); EU: the AMLR/AMLD disclosure prohibition) forbids disclosing that a report has been made or an
investigation contemplated where that would prejudice it. In systems terms:

| Forbidden in practice                                                                       | The build requirement                                                                                                                            |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A SAR flag visible on the customer record to front-line staff or a partner console          | Suspicion state lives in the case system with its own access model; the party record carries no general-readable "under investigation" attribute |
| A support macro, chat response or IVR message referencing a review, freeze reason or report | Customer-facing restriction and closure reason codes come from an approved non-disclosing set; the true reason lives in the case record          |
| A closure or exit letter giving a SAR-derived reason                                        | Templates approved by the compliance owner; the reason-code mapping is governed                                                                  |
| A partner or agent receiving the underlying reason for a restriction                        | Contractual and technical restriction of what the partner API returns (`bank-partnership-baas.md`)                                               |
| Unrestricted internal search returning SAR content                                          | Case-system access is role-based, least-privilege and logged, and the access log is itself reviewed                                              |
| A data-subject access request returning SAR content                                         | A documented, legally-reviewed exemption process — counsel's decision, not engineering's                                                         |

The awkward corollary: **the person best placed to breach this is an engineer building a customer-facing
feature who has never heard of the prohibition.** Put it in the design-review checklist for anything that
surfaces account status, restriction reasons or closure reasons.

### 7.4 Retention and lawful information sharing

Five years is the common floor for the report, the supporting documentation and the CDD record; some regimes
run the clock from filing, others from the end of the relationship. Supporting documentation means the
material the decision rested on, retrievable and readable — not a pointer into a decommissioned system.

US institutions may share with other participating institutions under the 31 CFR 1010.540 (§314(b)) safe
harbour, subject to registration, notice and use limitations; the UK has a POCA information-sharing regime and
the EU AMLR its own provisions. All are **narrow**, and none is a general licence to exchange customer data.
Build sharing as a governed, logged, purpose-limited channel with a legal-basis field on every exchange, and
have the compliance owner and counsel define what may be shared. Do not build a "financial crime data
exchange" and work out the legal basis afterwards.

### 7.5 The lookback — the thing engineering must be able to deliver

A **lookback** is an instruction — from a supervisor, from an independent consultant under a consent order, or
from your own remediation — to re-examine a past period: re-run monitoring with corrected scenarios or
thresholds over historical data, review the resulting alerts, and file the reports that should have been
filed. It is a routine remediation article (the 2026 OCC order in §11.3 includes one) and the capability most
banks discover they do not have on the day they are told to do it.

**Broken:** history sits in a warehouse holding current dimension values, party attributes are overwritten in
place, list snapshots are not retained, scenario configuration lives in a deployed file, and the alert store
keeps only the final disposition. The lookback then means reconstructing a past date from artifacts never
designed to answer that question — realistically 9–18 months, a large consulting bill, and a contestable
output.

**Fixed:** retain the following as-of, and **test the retrieval annually**, because untested retention is a
belief, not a capability (B1, B18).

| Data                                | Retained as                                                                                                                                  | Why the lookback needs it                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Transactions                        | As-booked **and** as-corrected with both timestamps, full counterparty identifiers, original message references, UETR where applicable (B13) | Re-run over what was known then, and explain corrections                                    |
| Party attributes                    | Bi-temporally — valid time and system time (`finance-expert` M10)                                                                            | Population membership depends on attributes as at the business date                         |
| Risk ratings                        | Append-only history with drivers and model version (§4.3, B14)                                                                               | A scenario's population is tier-dependent                                                   |
| Scenario definitions and parameters | Versioned, with the population query text; parameters as dated rows (§3.4)                                                                   | Re-run the scenario as it was, or corrected, and say which                                  |
| Screening lists                     | Immutable snapshots with content hash and source publication times                                                                           | To answer "was this name designated on that date?"                                          |
| Alerts and dispositions             | Append-only with author, timestamp, rationale, and evidence attached at the time                                                             | To distinguish "not alerted" from "alerted and closed" — a completely different remediation |
| Reference data                      | Country codes, programme mappings, product mappings, all dated (B2)                                                                          | Re-running with today's mappings produces today's answer                                    |
| Data completeness records           | Daily per-scenario completeness (§6.3)                                                                                                       | To scope the lookback honestly: which parts of the period are unreliable                    |

Say this plainly to a sponsor who wants to defer it: **a lookback cannot be retrofitted.** Every month run
without as-of retention is a month that will either be excluded from the lookback — which the supervisor
decides, not you — or reconstructed at extreme cost with a contestable result. That retention decision is
being made today whether or not anyone is making it deliberately.

## 8. Correspondent banking due diligence

In a correspondent relationship you serve another institution's customers, whom you have not onboarded and
cannot see. The obligation is therefore about the **respondent's programme**, plus payment transparency so you
can see what flows.

| Obligation                             | US                                                                                                                                                                                                                                                          | EU/UK                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| EDD for foreign correspondent accounts | 31 USC 5318(i) and the §312 rules: assess the respondent's AML programme, its supervision, and the jurisdiction                                                                                                                                             | AMLR/AMLD cross-border correspondent EDD: assess controls, obtain senior management approval, document each party's responsibilities |
| Shell banks                            | **Prohibited** (31 USC 5318(j)); and you must ensure the account is not indirectly used by one                                                                                                                                                              | Prohibited; also prohibited to deal with banks known to permit shell-bank use of their accounts                                      |
| Senior management approval             | Before establishing                                                                                                                                                                                                                                         | Before establishing                                                                                                                  |
| Foreign bank records                   | 31 USC 5318(k) — certification and record-production regime, including subpoena provisions                                                                                                                                                                  | National equivalents                                                                                                                 |
| Special measures                       | 31 USC 5318A (§311) — FinCEN may impose measures up to prohibiting correspondent accounts for a named institution or jurisdiction; a §311 special-measure proposal was published as recently as **1 September 2026**, so treat this as live and fast-moving | EU/UK countermeasures against high-risk third countries                                                                              |

**The Wolfsberg questionnaire.** The Correspondent Banking Due Diligence Questionnaire (CBDDQ) and the shorter
Financial Crime Compliance Questionnaire (FCCQ) are the industry-standard instruments. Two engineering notes:
**version drift is real** — question numbering and content change between releases, so key to the question
identifier _and_ the declared version and fail loudly on an unknown version; and **a CBDDQ answer is an
attestation, not evidence** — corroborate the material answers against licence registers, the respondent's
regulator, adverse media, transaction behaviour and, for higher risk, documentary review or a site visit.
Storing the PDF is not due diligence. Related Wolfsberg material worth reading first: _Guidance on Payment
Transparency — Roles and Responsibilities_ (2024), _Statement on Effective Monitoring for Suspicious Activity,
Part II_ (2025), _Guidance on Banking Services to non-bank Payment Service Providers_ (2026), _Guidance on the
Risk-Based Approach_ (2026).

**Nesting and downstream relationships.** Nesting is a respondent providing your correspondent services to its
_own_ respondents, so a third institution's customers transact across your books invisibly; payable-through
accounts are the extreme case. Controls: ask in writing whether the respondent offers downstream services and
to whom (CBDDQ plus contractual representation); **detect it in the data regardless of the answer** — monitor
for third-institution BICs in the instructing-agent chain, unexpected jurisdictional spread, and counterparty
populations inconsistent with the stated business; set and enforce appetite with a contractual right to
require disclosure and terminate; and escalate divergence as a governance event, not a data-quality ticket.
Detection is a monitoring scenario over the payment chain, so the chain data must survive every hop (B13) — if
translation drops `InstgAgt`/`PrvsInstgAgt` or truncates the debtor agent you cannot detect nesting at all
(`payments-and-messaging.md`).

**Payment transparency.** You must know, and pass on, meaningful information about originator and beneficiary.
FATF Recommendation 16 is the international standard (revised in 2025 to align with ISO 20022 — verify the
adopted text and timeline on fatf-gafi.org before citing a date). It is implemented as the US Travel Rule
(31 CFR 1010.410(e)–(f), **$3,000** threshold; a 2020 proposal to lower it to $250 has not, so far as could be
confirmed, been finalised) and in the EU as the recast Transfer of Funds Regulation (**Reg. (EU) 2023/1113**,
applicable from 30 December 2024, extending to crypto-asset transfers). Operationally: do not accept or send
payments with meaningless party data, and remember that a `pacs.009 COV` carries the underlying customer
credit transfer details precisely so the correspondent can screen and monitor them — stripping or ignoring
them is the classic enforcement fact pattern.

**De-risking.** Exiting a whole class to avoid the cost of managing it is itself a supervisory concern: the
EBA has issued guidelines on managing ML/TF risk when providing access to financial services, and FATF has
repeatedly said wholesale de-risking is not a risk-based approach.

|                 | Exit the class                                                                                     | Manage the class                                                   |
| --------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Cost            | Low ongoing                                                                                        | High: EDD, monitoring, staffing, correspondent oversight           |
| Risk            | Flows concentrate into fewer or less transparent channels; conduct and access-to-services scrutiny | Residual ML/TF risk accepted, and you must evidence controlling it |
| Evidence needed | A documented appetite decision at the right level, with the analysis behind it                     | The full programme above, per relationship                         |

Either is defensible; **neither is defensible without a documented decision at the right governance level.**
The failure is exiting by attrition — declining applications and closing accounts with no policy, no record
and no appetite statement.

## 9. Fraud and AML convergence

|                               | Fraud                               | AML                                          |
| ----------------------------- | ----------------------------------- | -------------------------------------------- |
| Objective                     | Prevent and recover loss            | Detect and report, loss or not               |
| Timing                        | Real time, pre-authorisation        | Retrospective, post-settlement               |
| Tolerance for false positives | Low — a decline is a customer event | Higher — an alert is an internal event       |
| Success measure               | Loss rate, decline rate             | Report quality, coverage, programme adequacy |
| Legal basis for processing    | Fraud prevention                    | AML/CTF legal obligation                     |

What changed: **authorised push payment fraud made the victim the payer and the launderer's account a customer
of a bank with an AML obligation**, and mule networks are simultaneously both problems. Reimbursement regimes
then made it a balance-sheet problem:

- **UK.** PSR mandatory reimbursement from **7 October 2024** for APP scam payments over **Faster Payments and
  CHAPS** between UK accounts, cost split **50:50** between sending and receiving PSP, most victims reimbursed
  within **five business days**, with a maximum reimbursement level set at **£85,000** (cut from a much higher
  proposed figure shortly before go-live), an optional excess and carve-outs for vulnerable customers. Verify
  the current cap and scope, and note that the payments regulator has been under reorganisation.
- **EU.** The IPR's **Verification of Payee** obligation (send side, euro, from **9 October 2025**; EPC VoP
  Rulebook v1.1 effective **20 September 2026**) with four outcomes — match, close match with the correct name
  supplied, no match, verification not possible — and **liability shifting to the payer once warned**.
  Standing orders are verified at creation only; non-consumer payers may opt out for bulk.
- **US.** Nacha requires a **risk-based** fraud-monitoring process evidenced by an **annual review** — not
  per-entry screening — phased **20 March 2026** (all ODFIs plus the largest non-consumer
  Originators/TPSPs/TPS and RDFIs) and **19 June 2026** (everyone else).

The receiving side is where the disciplines collide: the same account is a fraud beneficiary, a mule
candidate, a CDD file and probably a SAR subject. What stops you simply merging the data: purpose limitation
and lawful basis (data collected for fraud prevention is not automatically usable for AML, and vice versa);
tipping-off (§7.3); restricted-information rules keeping SAR content out of a fraud platform or a partner
console; cross-border transfer questions for a shared platform; retention conflicts (§12.3); and model
governance for any merged model that decides customer outcomes (§6.4, B14).

| Operating model                       | Works when                                      | Honest cost                                                                                                                                                                         |
| ------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Separate, liaison only**            | Low APP exposure, simple products               | Mule detection is late; the same customer is investigated twice with different conclusions                                                                                          |
| **Shared data layer, separate teams** | Most mid-size banks                             | Real work in access control and legal-basis tagging, plus governance overhead — but it removes the worst failure, two versions of the customer                                      |
| **Merged financial crime unit**       | High APP exposure, instant-payment-heavy retail | Highest change cost; the SAR decision must stay ring-fenced under the MLRO regardless of the org chart; real risk that fraud's real-time culture erodes AML's evidencing discipline |
| **Fraud-first with an AML feed**      | Fast-growing digital banks                      | Tempting and usually wrong alone — an engine tuned for loss avoidance systematically under-detects laundering that costs the bank nothing                                           |

Whichever is chosen, two things do not move: the **SAR decision stays with the MLRO/BSA officer**, and each
detection purpose keeps its own documented lawful basis.

## 10. The programme's clocks and evidence (B4, B11)

Every row is an obligation with an instrumented clock, a system-produced artifact and a named owner. ▲ marks
rows that differ materially by jurisdiction.

| Obligation                         | Clock                                                                                                                           | Evidence artifact                                                                                  | Owner                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------- |
| Onboarding CDD decision            | Internal SLA; regulatory limit is "before the relationship is established" (limited exceptions)                                 | Decision record: evidence set, verification method/source, rating with drivers (B14)               | 1st line; policy by MLRO    |
| EDD approval                       | Before onboarding                                                                                                               | Named senior approver, rationale, EDD evidence pack                                                | Compliance owner            |
| Periodic review ▲                  | Tier interval from last completed review; monitor fires _before_ due (§4.3)                                                     | `party_review_clock` history, completion records, backlog and arrival-rate MI                      | 1st line; interval by MLRO  |
| Trigger-event review               | From event timestamp; internal SLA                                                                                              | Event → review linkage                                                                             | 1st line                    |
| Alert disposition                  | Internal SLA; age distribution reported, not the mean                                                                           | Append-only alert record: author, timestamp, rationale, evidence attached at the time              | 1st line; SLA by MLRO       |
| **SAR filing ▲**                   | **US: 30 days from initial detection, 60 max.** UK: as soon as practicable. EU: promptly                                        | Filed report, acknowledgement, decision record (§7.1)                                              | MLRO / BSA officer          |
| **Continuing SAR (US)**            | ~90-day review; file within **120 days** of the prior related filing                                                            | Continuing-review record and filing                                                                | BSA officer                 |
| **CTR (US)**                       | **15 days**                                                                                                                     | Filed report plus exemption records                                                                | BSA officer                 |
| **314(a) response (US)**           | **14 days** from request                                                                                                        | Search record covering the required scope, with the result                                         | BSA officer                 |
| **Blocked / rejected report (US)** | **10 business days** (31 CFR 501.603 / 501.604)                                                                                 | Filed report plus the underlying decision                                                          | Sanctions compliance owner  |
| **Annual blocked property (US)**   | Holdings as of 30 June, filed **by 30 September**                                                                               | Filed report reconciled to the blocked-account ledger                                              | Sanctions compliance owner  |
| **Screening on new designation ▲** | **EU instant payments: immediately on entry into force, and at least daily** (Art. 5d). Elsewhere policy-set, commonly same-day | Run record: list version + hash, coverage count, completion time, designation-to-rescreen interval | Sanctions compliance owner  |
| List ingestion currency            | Per source; lag from publication to live                                                                                        | Ingestion log per source with timestamps and hash                                                  | Sanctions compliance owner  |
| Threshold / scenario change        | Change lead time and PIR date                                                                                                   | Parameter row + tuning study + approval (§3.4, §6.2)                                               | Compliance owner            |
| Model validation ▲                 | By materiality tier (US SR 26-2); SS1/23 in the UK                                                                              | Validation report, findings, management response                                                   | Model risk management       |
| Training                           | ≥ annually, plus on joining and role change                                                                                     | Completion records per person per module, with assessment evidence                                 | MLRO                        |
| EWRA refresh                       | ≥ annually + on trigger                                                                                                         | Signed EWRA with version, board approval minute                                                    | MLRO, board                 |
| Independent testing / audit        | Risk-based, commonly annual                                                                                                     | Audit report, findings, tracked remediation with dates                                             | Internal audit              |
| Retention / deletion ▲             | 5-year floor; **plus a deletion duty at expiry in the EU and UK**                                                               | Retention policy and register, evidence of executed deletion                                       | Data owner + MLRO           |
| Remediation milestone              | Dates in the finding or order (§11)                                                                                             | Milestone evidence pack per article                                                                | Named executive per article |

Populate `assets/REGULATORY-OBLIGATION-MATRIX.template.md` with this specialised to your licences, and give
each row a monitor. **A clock with no monitor is a clock you will discover has expired** (B4).

## 11. Examinations, findings and remediation

### 11.1 What an examiner actually asks for

The first request list is boringly predictable, which is the point: everything on it should already exist as a
standing artifact, generated rather than assembled. Policies with version history and approval dates · the
current and prior EWRA with methodology · the org chart and the MLRO/BSA officer's appointment and reporting
line · board and committee minutes covering AML · the scenario inventory with thresholds, tuning studies and
approvals · the model inventory and validation reports · list sources, ingestion evidence and screening run
records · alert and case populations with dispositions · **a sample of SARs and a sample of no-file decisions**
· the CDD population by tier with review status and backlog · new-account and high-risk customer samples ·
correspondent relationship files · training records · independent testing reports and tracked remediation ·
the issue log with ages · **staffing levels and the analysis supporting them**.

Two of these are where examinations turn. **No-file decision samples** test whether the programme thinks or
merely processes. **Staffing analysis** tests whether risk decisions were resourcing decisions in disguise
(§6.2).

### 11.2 Finding versus enforcement

|            | Supervisory finding                                                                                             | Formal enforcement                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **US**     | MRA / MRIA, supervisory letters, component ratings                                                              | Formal agreement, consent order, cease-and-desist, civil money penalties — public, generally with a compliance-committee and independent-consultant structure |
| **UK**     | Supervisory correspondence; a **s.166 skilled person review** at the firm's expense; risk mitigation programmes | FCA/PRA enforcement, penalties, restrictions on business                                                                                                      |
| **EU/SSM** | SREP findings and measures, on-site inspection findings                                                         | Art. 16 SSMR measures escalating to periodic penalty payments; national AML sanctions; from 2028, AMLA direct supervision for selected entities               |

The material difference is **who validates the fix**. A finding closes when your second line and supervisor
accept the evidence. A consent order article closes when an independent consultant, engaged on terms the
regulator approves, re-performs the testing — so your evidence must survive someone whose commercial interest
lies in finding it insufficient.

### 11.3 What a consent order imposes — the 2026 sponsor-bank pattern

The most instructive recent example for anyone building payment volume on a bank licence is OCC consent order
**AA-ENF-2025-21**, made public **21 May 2026**, against a bank that had _"significantly expanded its payment
processing capabilities relative to its size"_ without scaling compliance. The articles follow the standard
shape:

| Article                        | Requires                                                                         | Means for the build                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Compliance committee**       | Board-level committee on a fixed cadence, reporting progress                     | Programme reporting becomes a board artifact with dates                                         |
| **90-day action plan**         | Written plan with milestones and accountable owners, submitted for non-objection | Ninety days is enough to plan, not to build — so the plan must be honest about multi-year items |
| **Independent BSA consultant** | External firm to assess and re-test                                              | Every claim is re-performed against your evidence                                               |
| **CDD overhaul**               | Rebuilt due diligence including risk rating and ongoing review                   | §4 becomes a dated deliverable on a live book                                                   |
| **Risk-based SAR review**      | Review of past suspicious activity decisioning                                   | §7.1's decision records read by a hostile reviewer                                              |
| **SAR lookback**               | Re-examination of a past period, with filings where warranted                    | §7.5 — impossible without as-of retention                                                       |
| **Staffing**                   | Demonstrated adequate resourcing                                                 | Headcount plans become supervisory commitments                                                  |

The pattern to extract: **the enforcement risk in a fast-growing payments or partner business is not ledger
correctness — it is that financial crime capacity did not scale with volume.** See
`bank-partnership-baas.md` for the partner-programme dimension.

### 11.4 The engineering consequence: capacity scales with volume, with tripwires

Headcount planning is annual and lagging; payment volume is not. Define capacity ratios in the same governance
instrument as the thresholds and instrument them as tripwires that fire automatically, so growth is throttled
or resourced _before_ the queue tells a supervisor first.

| Tripwire                                 | Shape                                                                                         | Action on breach                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Alerts per analyst per month             | Rolling 3-month actual vs approved productive capacity                                        | Escalate to the compliance owner: resource, or constrain volume                      |
| Alert queue age P95                      | Days, against the internal SLA                                                                | Same                                                                                 |
| Alert backlog trend                      | Arrivals minus completions, 4-week trend                                                      | Positive for 3 consecutive weeks: the queue is diverging, not fluctuating — escalate |
| Periodic review backlog                  | Files overdue, and files due within 60 days vs projected completion capacity                  | Escalate before the due date (B4)                                                    |
| Onboarding volume vs KYC capacity        | Applications per week vs completed CDD per week                                               | Same                                                                                 |
| New partner programme go-live            | Projected monthly transaction and customer volume vs approved incremental compliance capacity | **Go-live gate** — no launch without approved incremental capacity                   |
| Screening hits after a designation event | Hits per day vs disposition capacity                                                          | Surge plan invoked                                                                   |

Two design rules make this real rather than decorative. **The approved capacity figure is a governed
parameter** in the same table as the thresholds (§3.4), signed by the compliance owner — not a number an
engineer put in a dashboard. And **the breach action is defined in advance**, including the volume-constraint
option, because "hire more people" is a six-month answer to a six-week problem.

## 12. Systems and data

### 12.1 The case management system

| Requirement                                                                 | Why                                                                                            |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Append-only record of every action with actor, timestamp and rationale      | `finance-expert` **M14**; the trail is the evidence                                            |
| Evidence attached **at the time**, immutably (content-hashed)               | An attachment replaceable later proves nothing                                                 |
| Its own access model, least privilege, logged, with the access log reviewed | Tipping-off (§7.3) and insider risk                                                            |
| Linkage: alert(s) → case → subject parties → report → continuing reviews    | The examiner's traversal path                                                                  |
| Configurable, versioned workflow with recorded state transitions            | You must be able to say what the process was in March 2024                                     |
| Bulk, filtered, reproducible extraction                                     | Every exam and lookback starts with an extract; three weeks to produce one is itself a finding |
| Retention and legal hold                                                    | §12.3                                                                                          |

### 12.2 The golden party record

Everything above assumes you know your customers as **parties**, not accounts, applications or rows in a
partner's system, so entity resolution is the foundation rather than a nice-to-have. Screening a book requires
a book: a customer represented by three party records is screened three times, rated three ways, reviewed on
three clocks and exitable on one of them. Risk rating is per party and must aggregate exposure across
relationships and legal entities. Monitoring populations are defined over parties, so a fragmented party
master silently shrinks every scenario population. Related parties matter — UBOs, signatories, directors,
guarantors — and screening a customer but not their authorised signatories is a common, indefensible gap.
Partner programmes are the hard case: establish the identifier contract at the start of the relationship
(`bank-partnership-baas.md`), because you cannot resolve entities across a boundary that never agreed on one.

Record the resolution decisions themselves — merges and splits, with evidence and actor — because a merge
changes a party's rating, review clock and alert history, and an unexplained merge in the audit trail looks
exactly like an attempt to hide a history.

### 12.3 Retention against privacy — state the tension, do not paper over it

You must keep CDD and transaction records for a minimum period, keep SAR material confidential, and — in the
EU and UK — **delete** personal data once the retention period expires absent another lawful basis.
Simultaneously, data-subject rights apply, with jurisdiction- and context-specific exemptions.

| Tension                                 | The honest position                                                                                                                                                                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Erasure request vs AML retention        | The legal obligation generally prevails **for the retained set**, but the boundary of that set is a legal determination; engineering's job is to make it explicitly defined and separable                                                             |
| Access request vs SAR confidentiality   | An exemption applies in most regimes, scoped by counsel; the system must reliably and demonstrably **exclude** the SAR-derived set from an access-request extract                                                                                     |
| Retention expiry vs lookback capability | You cannot retain indefinitely "in case a supervisor asks"; if a lookback needs data you were obliged to delete, that is a lawful outcome and a scoping conversation for the compliance owner and counsel                                             |
| Model training on financial crime data  | A separate lawful-basis analysis, and in the EU an AI Act analysis — note that AI intended to detect financial fraud is **not** Annex III high-risk, while creditworthiness scoring is, and was deferred to **2 December 2027** (`lending-credit.md`) |

Do not resolve this in code by picking a side. Build the sides **separable**: purpose-tagged data sets, an
explicit retained set with a retention basis per record, executable deletion evidenced when it runs, and legal
hold overriding deletion with a recorded reason. Then let the compliance owner and counsel set the policy, and
change parameters rather than code (B2).

### 12.4 The audit trail

`finance-expert` **M14** owns the trail itself. What this file adds is **B14 for anything model-driven**: a
risk-rating model that puts a customer into EDD, an alert-scoring model that auto-closes, a segmentation model
that determines a monitoring population — each must emit at decision time, and store with the decision, its
identifier and version, the input values used, the ranked drivers, the cut-off applied, and any override with
author and reason. Reconstructing this afterwards from a re-scored batch is not evidence, because the model,
the data and the reference data have all moved.

## 13. Metrics that mean something versus metrics that flatter

| Metric                         | How it flatters                                                             | What makes it meaningful                                                            | Board pack                                  |
| ------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------- |
| Alert volume                   | Alone it says nothing; a fall reads as improvement and may be a broken feed | With population size, data completeness (§6.3) and run-completion status            | With context                                |
| False-positive rate            | Improved by tightening thresholds and whitelisting aggressively             | With BTL evidence that detection did not fall, and whitelist suppression volume     | Yes, paired                                 |
| Alert age                      | The mean hides the tail                                                     | Distribution — P50/P95/max — plus count over SLA                                    | Yes                                         |
| Alert-to-case conversion       | Raised by suppressing weak alerts before counting                           | Measured from the raw alert population, including auto-closed                       | Yes                                         |
| Case-to-report conversion      | A very high rate means cases open only when the answer is known             | With the no-file decision sample quality result                                     | Yes                                         |
| SAR volume                     | Treated as a target in either direction — both wrong                        | With timeliness against the 30/60-day clock, and FIU feedback where given           | Yes                                         |
| Periodic-review backlog        | A count hides direction                                                     | **Arrivals vs completions**, overdue by tier, projected clear date                  | Yes                                         |
| Screening list currency        | "Lists updated daily"                                                       | Lag per source from publication to live; designation-to-completed-rescreen interval | Yes                                         |
| Screening coverage             | "100% screened"                                                             | Records screened / records in the book, with the difference reconciled              | Yes                                         |
| Model performance drift        | Usually not measured at all                                                 | Population stability, score distribution shift, productivity by band over time      | Summary                                     |
| Training completion            | 98% completion of a module nobody failed                                    | Completion **and** assessment outcomes, with role-appropriate content mapping       | Summary                                     |
| Data completeness per scenario | Absent                                                                      | Per scenario, per driving field, with impairment status                             | Summary, impairments named                  |
| Capacity tripwires (§11.4)     | Absent                                                                      | State per tripwire, with breaches and the action taken                              | **Yes — the one that predicts the finding** |

The board pack should answer three questions without a supplementary paper: _is the programme keeping up with
the volume it is being given?_, _is detection working, or has it been tuned to the staffing?_, and _what did
we decide not to do, and who accepted that risk?_

## Where to check the current text

| Subject                                                                                                                | Source                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| EU AMLR / AMLD6 / AMLA                                                                                                 | `https://eur-lex.europa.eu/eli/reg/2024/1624/oj/eng` · `.../dir/2024/1640/oj` · `.../reg/2024/1620/oj`                             |
| AMLA (scope, standards, timelines)                                                                                     | `https://www.amla.europa.eu/`                                                                                                      |
| EBA AML/CFT guidelines (risk factors, compliance officer, access to services, remote onboarding, restrictive measures) | `https://www.eba.europa.eu/regulation-and-policy/anti-money-laundering-and-countering-financing-terrorism`                         |
| IPR Art. 5d and DG FISMA Q&A (incl. 152, 161)                                                                          | `https://finance.ec.europa.eu/publications/clarification-requirements-instant-payments-regulation_en`                              |
| EU consolidated sanctions list and its caveats                                                                         | `https://finance.ec.europa.eu/eu-and-world/sanctions-restrictive-measures/overview-sanctions-and-related-resources_en`             |
| FFIEC BSA/AML Examination Manual                                                                                       | `https://bsaaml.ffiec.gov/manual`                                                                                                  |
| FinCEN regulations, advisories, GTOs, §311 actions, BOI rule                                                           | `https://www.fincen.gov/` · `https://www.federalregister.gov/agencies/financial-crimes-enforcement-network`                        |
| OFAC lists, FAQs, 50 Percent Rule guidance, Part 501 reporting                                                         | `https://ofac.treasury.gov/`                                                                                                       |
| OCC enforcement actions (incl. AA-ENF-2025-21)                                                                         | `https://apps.occ.gov/EASearch`                                                                                                    |
| UK MLR 2017; POCA 2002                                                                                                 | `https://www.legislation.gov.uk/uksi/2017/692` · `https://www.legislation.gov.uk/ukpga/2002/29`                                    |
| UK SARs, DAML, UKFIU guidance                                                                                          | `https://www.nationalcrimeagency.gov.uk/what-we-do/crime-threats/money-laundering-and-illicit-finance/suspicious-activity-reports` |
| UK financial sanctions (OFSI)                                                                                          | `https://www.gov.uk/government/organisations/office-of-financial-sanctions-implementation`                                         |
| JMLSG guidance (HMT-approved UK industry guidance)                                                                     | `https://www.jmlsg.org.uk/`                                                                                                        |
| FATF Recommendations, mutual evaluations, jurisdiction lists                                                           | `https://www.fatf-gafi.org/`                                                                                                       |
| Wolfsberg CBDDQ/FCCQ and guidance                                                                                      | `https://wolfsberg-group.org/`                                                                                                     |
| US model risk guidance (SR 26-2 / OCC 2026-13 / FDIC FIL-15-2026)                                                      | `https://www.federalreserve.gov/supervisionreg/srletters/`                                                                         |

## Review questions

1. Pick three monitoring thresholds and three screening match settings at random from production. For each,
   can you produce — in two hops — the EWRA version and risk factor they descend from, the tuning study, and
   the compliance owner's approval with a date?
2. Over the last twelve months, what was the interval between a designation entering into force and your
   completed rescreen of the full customer book against it? Is it reported to the board, and what was the
   worst case?
3. Show the record proving which list version you screened against on a named date eighteen months ago,
   including the content hash and the publication timestamps of each source.
4. Take one alert closed two years ago and reproduce the decision: scenario version, parameter values as at
   that date, input transactions as they stood, the party's rating and attributes as at that date, the model
   version and ranked drivers, and the disposition author. Which of those was a current value rather than an
   as-of value?
5. For the periodic-review population: what are arrivals and completions per week for the last quarter, what
   is the projected clear date, and did your own monitor raise the divergence before anyone asked?
6. Produce the last twenty no-file decisions. Do they contain analysis of the indicators and the corroborating
   evidence obtained, or do they contain a conclusion?
7. If a supervisor ordered a SAR lookback over the last three years tomorrow, name the data element you could
   not produce as-of, and say what you would tell them about the scope of the period you could cover.
8. What is your whitelist inventory — count, age distribution, expiry status — and what share of suppressed
   matches comes from the top 5% of entries? Who approved the oldest live entry, and when was it last
   re-validated?
9. Which capacity tripwires are defined, what are their approved capacity figures, who signed them, and what
   happened the last time one breached: was volume constrained, resourced, or was the tripwire moved?
10. For your three largest correspondent respondents, where is the evidence that you challenged their CBDDQ
    answers rather than filed them, and what monitoring detects nested relationships they did not disclose?
