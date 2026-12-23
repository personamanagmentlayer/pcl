# Operational resilience and running the bank

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

## 1. The unit of analysis is the service, not the system

Availability engineering asks "was the platform up?". Operational resilience asks "could a customer do the thing, and for how long could they not?". The two questions have different subjects, different owners and different evidence, and a bank that answers the first while being examined on the second fails the examination with a green dashboard on the wall.

Three definitions carry the whole regime. An **important business service** is a service delivered to an external user whose disruption could cause intolerable harm to consumers or intolerable risk to market integrity. An **impact tolerance** is, in the FCA's own words on its operational resilience page, "the maximum tolerable disruption to your important business services" — a stated maximum, not a target, not an SLA, not an aspiration. And **resilience is measured from the outside**: the clock starts when the customer or the market first cannot transact, not when your monitoring fired, and it stops when they can transact again, not when the incident bridge stands down.

| Availability thinking                                  | Resilience thinking                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Subject is a system, application or data centre        | Subject is a service delivered to an external user                                      |
| Metric is uptime percentage over a period              | Metric is duration and depth of a single disruption                                     |
| Target is an internal SLO negotiated with the business | Tolerance is a stated maximum harm, set at board level, disclosed to the supervisor     |
| Success = the component recovered                      | Success = the customer outcome was preserved, by any means including manual workaround  |
| Evidence = monitoring history                          | Evidence = tested scenarios, self-assessment, board minutes, remediation roadmap        |
| Third party outage is "the vendor's incident"          | Third party outage is your breach of your tolerance (B15)                               |
| Owner is the CTO                                       | Owner is the accountable executive for the service, with the board approving tolerances |

The practical consequence is that a resilience programme cannot be run out of an infrastructure team. It needs a service taxonomy that maps onto how a customer describes what they wanted, and that taxonomy is the artifact everything else hangs from.

### 1.1 Identifying important business services properly

The test is external delivery plus intolerable harm. Work it in this order:

1. **Enumerate what an external user actually tries to do.** "Make a payment", "access funds", "draw down an agreed facility", "receive a salary credit", "get a card authorisation approved", "execute and settle a trade", "obtain a mortgage offer within an agreed rate lock". Not "the payments hub", not "internet banking".
2. **Split where the harm differs.** "Make a payment" is at least four services if the harm profiles diverge: instant retail credit transfer, scheduled bulk payroll, high-value same-day corporate payment, card authorisation. A ten-minute outage is a nuisance for one and a market-integrity event for another.
3. **Test each candidate for intolerable harm** against named consumer harms (inability to meet an essential payment, loss of access to funds, detriment to vulnerable customers) and named market harms (failure to settle, inability to price or hedge, disorderly withdrawal from a market you make in).
4. **Exclude internal-only services** — they are dependencies to be mapped in §2.2, not important business services in their own right. A general ledger is not an important business service; it is a resource behind several.
5. **Include the ones you outsource.** Delivery by a third party does not remove the service from your list; it moves the resource, not the accountability.

Two scoping errors recur and both make the list shorter than it should be.

**Substitutability by competitors is not a valid exclusion.** The FCA named this directly in its 28 May 2024 insights and observations: "Outlier firms exclude certain business services based on substitutability from competitor firms, believing that in the event of an outage their competitors will be able to service the consumer/client need." The reasoning fails on two counts. Individually, a customer cannot open an account elsewhere in the four hours during which they cannot pay their rent — substitution is not available at the timescale of the disruption. Collectively, it is circular: every firm in a concentrated market can reason that the others will absorb the load, and the aggregate assumption is not funded by anyone. The only place substitutability legitimately enters is in _calibrating_ how severe the harm is once you have already scoped the service in.

**Aggregation to hide a thin tail.** Rolling twelve retail journeys into one "retail banking" service with a single tolerance lets a severe failure of one journey disappear into the average. If two candidate services would rationally carry different tolerances, they are two services.

The output is a register, not a slide. Treat it as versioned reference data with a named owner (B2): each entry carries the service definition, the accountable executive, the tolerance and its basis, the mapping reference, the last test, and the open vulnerabilities.

## 2. Impact tolerances, mapping and testing (B16)

### 2.1 Setting a tolerance that means something

The single most common weakness is a tolerance expressed only as a duration. The FCA observed that firms have "primarily set [impact tolerances] as time-bound tolerances" and said firms "should consider using other metrics to complement this measure. Additional metrics may be defined by considering types of customers, values and types of transactions, criticality of transaction and estimated losses etc." Its follow-up review one year after the deadline — _Operational resilience: insights and observations one year on_, published **27 March 2026** — went further, criticising firms that lack "distinct impact tolerances for market integrity and consumer harm" and praising those using "quantitative non-time-based metrics ... alongside time-based measures".

A defensible tolerance is a small vector, each element of which can be measured from live telemetry.

| Dimension          | What it states                                                                                    | How it is measured in production                                                     | Why it matters                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Elapsed duration   | Maximum wall-clock disruption before harm is intolerable                                          | Time from first failed external interaction to first sustained successful one        | The only dimension most firms have; necessary, not sufficient                                  |
| Customers affected | Maximum count, and maximum count in a named vulnerable cohort                                     | Distinct customer identifiers with a failed or unattempted interaction in the window | A four-hour outage of a niche journey and of the main app are not the same event               |
| Value at risk      | Maximum aggregate value of transactions unable to complete                                        | Sum of queued, rejected and unattempted instruction value                            | Drives whether the failure becomes a credit or settlement event                                |
| Market integrity   | Maximum missed settlement windows, missed regulatory deadlines, or duration of inability to quote | Cutoff-relative measure: minutes before the next hard external cutoff                | Harm is discontinuous at a cutoff, not linear in time                                          |
| Timing sensitivity | Whether the tolerance varies by calendar point                                                    | Tolerance table keyed on business date class                                         | Payroll days, month-end, tax deadlines, and the day of a bond redemption are not ordinary days |

Timing sensitivity is worth insisting on. A tolerance of four hours for a bulk payroll service is meaningless as a scalar: four hours on the 12th is invisible, and forty minutes ending after the last submission cutoff on the 28th is a front-page event. Encode the tolerance as a function of the business date and the position of the disruption relative to the next external cutoff, not as a constant (B2).

```python
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal
from enum import StrEnum

class DateClass(StrEnum):
    ORDINARY = "ordinary"
    PAYROLL = "payroll"
    PERIOD_END = "period_end"
    SETTLEMENT_PEAK = "settlement_peak"

@dataclass(frozen=True)
class Tolerance:
    """One row of the tolerance table. Effective-dated, owned, board-approved."""
    service_id: str
    date_class: DateClass
    max_duration: timedelta
    max_customers_affected: int
    max_vulnerable_customers_affected: int
    max_value_at_risk: Decimal          # minor units, single currency per row
    currency: str                        # ISO 4217; no cross-currency arithmetic
    max_minutes_lost_before_cutoff: int | None   # None where no external cutoff applies
    effective_from: datetime
    effective_to: datetime | None
    owner: str
    approved_by: str                     # board or delegated committee, with minute reference

@dataclass
class DisruptionObservation:
    """Computed continuously from live service telemetry, not reconstructed afterwards."""
    service_id: str
    started_at: datetime
    ended_at: datetime | None
    customers_affected: int
    vulnerable_customers_affected: int
    value_at_risk: Decimal
    next_external_cutoff: datetime | None
    breaches: list[str] = field(default_factory=list)

def evaluate(obs: DisruptionObservation, tol: Tolerance, now: datetime) -> DisruptionObservation:
    """Return the observation annotated with every dimension currently in breach.

    Deliberately evaluates all dimensions rather than short-circuiting: the board
    needs to know which kind of harm bit, not merely that something did.
    """
    elapsed = (obs.ended_at or now) - obs.started_at
    if elapsed > tol.max_duration:
        obs.breaches.append(f"duration {elapsed} > {tol.max_duration}")
    if obs.customers_affected > tol.max_customers_affected:
        obs.breaches.append(f"customers {obs.customers_affected} > {tol.max_customers_affected}")
    if obs.vulnerable_customers_affected > tol.max_vulnerable_customers_affected:
        obs.breaches.append("vulnerable-customer tolerance exceeded")
    if obs.value_at_risk > tol.max_value_at_risk:
        obs.breaches.append(f"value at risk {obs.value_at_risk} > {tol.max_value_at_risk}")
    if tol.max_minutes_lost_before_cutoff is not None and obs.next_external_cutoff:
        lost = max(0, int(((obs.ended_at or now) - obs.started_at).total_seconds() // 60))
        remaining = int((obs.next_external_cutoff - now).total_seconds() // 60)
        if remaining <= 0 or lost > tol.max_minutes_lost_before_cutoff:
            obs.breaches.append("cutoff-relative tolerance exceeded")
    return obs
```

If this function cannot be run during an incident because the inputs do not exist as telemetry, the tolerance is a document, not a control. Building the inputs — a per-service external success signal, a distinct-customer counter, a value-at-risk aggregation, a cutoff calendar — is the actual work.

### 2.2 Mapping the resources behind a service

Six resource classes must appear for every important business service: **people, processes, technology, facilities, data (including its provenance and classification), and third parties**. The FCA's March 2026 review found mapping "largely focused on technology" while neglecting "facilities, people, processes, information", and noted "more work to do on identifying, assessing and remediating third party vulnerabilities". Good practice it named includes "clear ownership and accountability of mapping data" and "reviewing the concentration of staff in single locations" — a facilities-and-people concentration test that most technology-led maps never perform.

| Resource class | Minimum captured                                                                           | Concentration question to answer                                                       | Typical system of record                                    |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| People         | Roles required to run and to recover, named deputies, location, out-of-hours reachability  | How many of these roles sit in one building, one country, one visa regime, one person? | HR system + on-call roster                                  |
| Processes      | The manual and semi-manual steps, including the workaround path                            | Which steps have no non-system alternative at all?                                     | Process repository, runbooks                                |
| Technology     | Applications, data stores, network paths, identity dependencies, batch jobs                | Which single component appears under the most services?                                | CMDB reconciled to IaC and to deployment records            |
| Facilities     | Sites, data centres, dealing rooms, cash centres, contact centres, power and telecom feeds | Which two "independent" sites share a substation, a fibre duct or a landlord?          | Property + facilities register                              |
| Data           | Datasets, their masters, their classification, retention, and the lineage to the ledger    | Which service silently depends on a dataset mastered outside the bank?                 | Data catalogue with lineage (see `regulatory-reporting.md`) |
| Third parties  | Provider, contract, criticality, subcontractors that support the service                   | Which provider appears behind services with combined tolerance headroom near zero?     | Contract system + DORA register (§4)                        |

Two rules make the map usable rather than ornamental:

**The map is derived, not drawn.** A hand-maintained diagram is stale on the day it is approved. Derive the technology layer from the same sources that deploy the estate — infrastructure-as-code state, service mesh topology, deployment manifests, database grants — and derive the third-party layer from the contract system of record. What cannot be derived (people, processes, facilities) gets an explicit owner and a review cadence, and the map records the date each element was last confirmed.

**Freshness is a monitored property.** Publish a coverage-and-staleness metric per service: percentage of resources with a confirmed owner, percentage confirmed within the review period, count of resources discovered in the estate but absent from the map. A map whose staleness is not measured will be presented to an examiner as complete and found within an hour not to be.

### 2.3 Testing: severe but plausible, and evidencing response

Scenario design is where most programmes quietly become theatre. Three tests of a scenario set:

- **Severity.** The scenario must be capable of breaching the tolerance. The FCA's March 2026 review criticised firms that assert they cannot fail any scenario yet show "no evidence of having tested this using sufficiently severe scenarios". A scenario portfolio in which everything passes is evidence of weak scenarios, not strong resilience.
- **Plausibility.** Anchored in something that has happened somewhere: a hyperscaler region loss, a ransomware event with backup encryption, a market infrastructure outage of several hours (see §7.6), a third-party SaaS provider entering administration, a data-corruption event discovered three days later, loss of a primary contact-centre site during a mass-contact event.
- **Response, not only recovery.** The FCA found "limited evidence of the testing of response plans, and firms primarily relied on recovery to understand if they could remain within their impact tolerance." Recovery answers "did the component come back". Response answers "while it was down, did the customer outcome survive" — the workaround, the manual process, the queue management, the communications, the decision authorities, the reconciliation of what happened during the gap.

| Test type                                                 | Evidences                                                 | What it cannot evidence            | Cadence                               |
| --------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| Desk-based walkthrough                                    | Understanding, escalation logic, decision rights          | Whether anything works             | Quarterly, cheap                      |
| Live failover of a component                              | Recovery mechanics, RTO of that component                 | Service-level outcome              | Per component, on a schedule          |
| Simulation with the business in the room                  | Response, workaround feasibility, comms, decision latency | Technical recovery under real load | Semi-annual per service               |
| Full service-level exercise in production-like conditions | End-to-end tolerance headroom                             | Adversary behaviour                | Annual per important business service |
| Threat-led penetration test (§6)                          | Detection and response against a real adversary path      | Business workaround adequacy       | Per regime (see §6)                   |
| Third-party exit execution (§5.3)                         | That the exit is possible and how long it takes           | Steady-state resilience            | Per critical provider, on a cycle     |

**Test the communication plan inside the scenario.** The FCA found limited evidence that "communications strategies are tested as part of scenario exercises" or that they address "loss of usual communication channels". Run at least one exercise a year in which the incident bridge tooling, the corporate email, or the status page is itself unavailable, and see whether the response still functions.

### 2.4 Self-assessment, vulnerabilities and the remediation roadmap

The self-assessment is the document the supervisor reads. It must be approved by the governing body and contain: the important business services and why each is in scope; the tolerances with their rationale and the metrics used; the mapping and its limitations; the scenarios tested, with **outcomes** rather than a list of exercise titles; the vulnerabilities identified; and the remediation roadmap with owners, funding and dates. The FCA's 2026 review found self-assessments lacking "details on the framework or end-to-end process for vulnerability identification and remediation", and boards showing "unclear engagement, approval processes, and document review trails" with insufficient "input from second or third line of defence".

Keep a **vulnerability register** with the same discipline as an audit-finding register: each entry names the service, the resource, the scenario that revealed it, the tolerance dimension it threatens, the interim mitigation, the permanent fix, the owner, the funded date, and the _re-test_ that will close it. The FCA's stated good practice is that "remediation activities are tracked and closed, with ongoing monitoring" and that remediation is "approved, funded, and verified through repeated testing". Closure without a re-test is not closure.

**The UK transition period ended 31 March 2025.** Firms in scope had until that date to ensure they could operate their important business services within their impact tolerances; the obligation since is not to prepare but to _remain_ within tolerance, and to keep the self-assessment current. There is no further ramp.

## 3. DORA in production: the clocks are architecture (B4)

DORA (Regulation (EU) 2022/2554) has been in application since **17 January 2025**. Most of the framework — governance, ICT risk management, third-party contractual requirements — is expensive but ordinary programme work. The incident reporting clocks are not: they are a hard architectural constraint that cannot be satisfied by process.

### 3.1 The clocks

Time limits are set by **Commission Delegated Regulation (EU) 2025/301 of 20 February 2025**, Article 5.

| Report               | Deadline                                                                                                                                   | Trigger                                 | Notes                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Initial notification | Within **4 hours from classification** as a major ICT-related incident, and **no later than 24 hours from becoming aware** of the incident | Whichever binds first                   | Where classification occurs later than 24 hours after awareness, the initial notification is due within 4 hours of that classification |
| Intermediate report  | **Within 72 hours of the initial notification**                                                                                            | Elapsed time alone                      | Due even where the status has not changed; further updates without undue delay and in any case when regular activities are recovered   |
| Final report         | **No later than one month** after the intermediate report, or after the latest updated intermediate report                                 | Elapsed time from the last intermediate | Root cause and remediation                                                                                                             |

The weekend and bank-holiday relief — permitting submission by noon of the next working day — is available to some entities but **does not apply to credit institutions**, nor to central counterparties, trading venue operators, or entities designated essential or important under NIS2. Competent authorities may also remove it from other financially significant entities. For a bank, the clocks run at 03:00 on a Sunday of a long weekend exactly as they run at 10:00 on a Tuesday.

For scale: the ESAs published their first report on DORA major ICT-related incidents on **3 June 2026**, covering approximately **3,383 major incidents** reported by EU financial entities, of which around one third had cross-border implications and only about 10% involved cyber threats — the dominant causes being system failures and external events. Incident reporting is not a rare-event pathway; it is a routine production flow.

### 3.2 The broken design

```
Detection  →  page on-call  →  triage  →  "this might be major"  →  convene major-incident call
           →  invite Legal, Compliance, ICT Risk  →  argue about the RTS thresholds
           →  someone opens the template  →  chase the missing fields  →  submit
```

This is the design nearly every bank actually has, and it cannot meet a four-hour clock — not because the people are slow, but because the clock starts at _classification_ and the design has no deterministic moment of classification. Worse, the failure mode is invisible in fair weather: the pathway works for a tidy incident detected at 14:00 on a weekday and fails for the 02:00 Saturday event that is also the one most likely to be major.

### 3.3 The build

**Continuous automated classification.** The classification criteria and materiality thresholds are specified by RTS; the point is that they are _evaluable_, and their inputs — clients affected, transactions affected, duration, geographical spread, data losses, economic impact, criticality of services affected — are quantities your telemetry either already produces or can be made to produce. Classification must therefore run as a continuous evaluation over the live incident record, re-evaluated on every material update, emitting a timestamped decision with the input values that produced it. The timestamp of the first `major = true` evaluation is the legal start of the four-hour clock, and it must be a machine-recorded fact, not a recollection.

**A pre-populated notification payload.** The submission artifact is generated from the incident record, not typed. Every field that can be derived — entity identifiers, incident reference, discovery and classification timestamps, affected services and their client counts, geographies, classification inputs — is derived. Humans supply narrative and confirm, and the system shows exactly which mandatory fields are still unpopulated and who owns each.

**A submission path per competent authority.** Channels differ by member state and by entity type; a group operating in several jurisdictions may face several portals, several file formats and several entity registrations. Build and _test_ each path, including credentials, certificate expiry and out-of-hours access. A credential that expired on a Friday is indistinguishable from having no submission path at all.

**A 24/7 classification rota.** Not a duty manager who can be reached, but a named rota with an authority to classify, a defined maximum acknowledgement time, and a monitored escalation if it is not met. Classification authority must be delegable downward far enough that the clock never waits on a single executive's phone.

**Every clock has a monitor that fires before it expires (B4).** Model each obligation as a scheduled row on the incident record with its own alerting at, say, 50% and 80% of elapsed budget, and an automatic escalation at 90%.

```python
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import StrEnum

class Obligation(StrEnum):
    INITIAL = "dora_initial_notification"
    INTERMEDIATE = "dora_intermediate_report"
    FINAL = "dora_final_report"

@dataclass
class ClockObligation:
    obligation: Obligation
    due_at: datetime
    submitted_at: datetime | None = None
    channel: str | None = None
    receipt_reference: str | None = None

    def state(self, now: datetime) -> str:
        if self.submitted_at:
            return "met" if self.submitted_at <= self.due_at else "breached"
        return "open" if now <= self.due_at else "breached"

@dataclass
class IncidentRecord:
    incident_id: str
    became_aware_at: datetime
    classified_major_at: datetime | None = None
    obligations: dict[Obligation, ClockObligation] = field(default_factory=dict)

    def on_classified_major(self, at: datetime) -> None:
        """Called by the continuous classifier, once, at the first true evaluation."""
        if self.classified_major_at is not None:
            return
        self.classified_major_at = at
        four_hours_from_classification = at + timedelta(hours=4)
        twenty_four_hours_from_awareness = self.became_aware_at + timedelta(hours=24)
        # Art. 5 carve-out. Where classification itself falls later than 24 hours
        # after awareness, the four-hour window from classification is the only
        # live constraint. Taking the minimum unconditionally would set a due date
        # in the past and the obligation would be born breached.
        due = (
            four_hours_from_classification
            if at > twenty_four_hours_from_awareness
            else min(four_hours_from_classification, twenty_four_hours_from_awareness)
        )
        self.obligations[Obligation.INITIAL] = ClockObligation(Obligation.INITIAL, due)

    def on_initial_submitted(self, at: datetime, channel: str, receipt: str) -> None:
        o = self.obligations[Obligation.INITIAL]
        o.submitted_at, o.channel, o.receipt_reference = at, channel, receipt
        # The 72-hour intermediate is scheduled here, unconditionally.
        # It is due whether or not anything has changed, and whether or not the
        # incident is closed. This is the most commonly missed obligation.
        self.obligations[Obligation.INTERMEDIATE] = ClockObligation(
            Obligation.INTERMEDIATE, at + timedelta(hours=72)
        )
```

Note the branch, which is the whole of Article 5 in three lines: the initial deadline is the **earlier** of the two constraints, because the 24-hour-from-awareness limit binds independently of when you got round to classifying — **except** where classification itself falls later than 24 hours after awareness, in which case the four-hour window from classification is the only live one. Take the minimum unconditionally and an incident classified 36 hours after awareness is handed a due date twelve hours in the past: the obligation is born breached, the real four-hour window is never scheduled, and the monitor that should fire before expiry (B4) has nothing to fire against.

### 3.4 The obligation everyone misses

The **72-hour intermediate report** is the most commonly missed of the three, for a structural reason: it is the only one whose trigger is neither an event nor a resolution. The initial report is driven by an alarm; the final report is driven by closure and root-cause work that the organisation wants to do anyway. The intermediate is driven purely by elapsed time from the initial submission, is due _even if nothing has changed_, and typically falls at a point where the incident has stopped being interesting — either recovered and being written up, or grinding on with everyone's attention on the fix.

Model it as a scheduled obligation created at the moment the initial notification is accepted, owned by a named role, alerting independently of the incident bridge, and surviving incident closure. If your incident tool deletes or archives obligations when the incident is closed, the 72-hour report will be missed the first time an incident is recovered within a day.

## 4. The Register of Information

### 4.1 What is due, and when

| Item                                                  | Position                                                                                                                                | Source                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Reference date of the register                        | Status as at **31 December** of the preceding year                                                                                      | Central Bank of Ireland DORA reporting guidance for the 2026 cycle |
| Submission window to the national competent authority | **2 March to 31 March 2026** for the 2026 cycle; authorities recommend submitting early in the window                                   | Same                                                               |
| ESA data quality checks                               | Run by the **EBA in April**, on all registers, with resubmission requests following                                                     | Same                                                               |
| Format                                                | XBRL OIM-CSV files against the EBA data point model (DPM 4.0 for the 2026 cycle)                                                        | Same                                                               |
| Identifiers                                           | Valid LEI for the reporting entity; LEI or EU-ID for ICT third-party service providers, with other valid codes for non-EU providers     | Same                                                               |
| Third-country branches                                | Understood to be a later, best-efforts date (30 June) — **not confirmed against primary text for the 2026 cycle**; verify with your NCA | —                                                                  |

The formal position is unglamorous: one file, once a year, on a fixed date. The observed position in the 2026 cycle was severe lateness across several member states — reporting from Luxembourg indicated that only around 40% of in-scope entities had submitted by 16 March 2026 (a figure I could not re-confirm against a primary CSSF publication in this session).

### 4.2 Why it is late, and what that tells you

Read the lateness correctly. It is **not** an effort failure and it is not a deadline-awareness failure — the date has been known since 2023, and the entities concerned are not short of programme managers. It is a **data-availability failure**. The register demands, in machine-validated form, facts that most banks have never held in one place: every contractual arrangement for ICT services; the legal entity on both sides with a valid LEI; the function each arrangement supports; whether that function is critical or important; the subcontractors in the chain that materially support critical or important functions; the storage and processing locations; the substitutability assessment and exit arrangements. Individually each fact exists somewhere — in a contract PDF, a procurement record, a vendor questionnaire, a security review, an architect's head. Collectively they have never been reconciled, and the register's referential integrity rules will not accept "somewhere".

The diagnostic value is high. If the register cannot be produced by a data pipeline in March, the same facts are also unavailable in the middle of a provider outage in August, which is exactly when concentration and substitutability questions get asked. **Treat register readiness as a resilience metric, not a reporting metric.**

### 4.3 The build

Derive, do not collect:

- **Contract system of record as the spine.** Every ICT arrangement must exist as a contract record with the counterparty legal entity, term, renewal, notice and termination rights, and a link to the executed document. If procurement's system does not carry ICT arrangements entered directly by business units and by other group entities, fix that first — a register built from a survey will diverge from reality within a quarter.
- **Function catalogue linked to the important business services of §1.** The register's "function" dimension and the resilience programme's service mapping must be the same taxonomy, or you will maintain two truths and defend neither.
- **Subcontractor depth reaching those that support critical or important functions.** This is contractual work before it is data work: without a notification and disclosure right in the contract, subcontractor data is a vendor's goodwill. See §5.2.
- **LEI enrichment as a pipeline stage**, resolving against the GLEIF public data, with a queue and an owner for unresolved providers and a rule for non-EU providers lacking an LEI.
- **Continuous referential integrity validation** across the linked templates, run daily against the live data rather than in March against an extract.
- **Reconciliation against what the designated providers themselves file (B15).** Where a provider is a designated CTPP, the ESAs see both sides. A material divergence between your register and the provider's own picture of its financial-sector footprint is a supervisory question you should ask yourself first.

```sql
-- Referential integrity: run daily, not in March.
-- 1. Arrangements supporting a critical/important function with no identified provider LEI.
SELECT a.arrangement_id, a.provider_name, f.function_id
FROM ict_arrangement a
JOIN arrangement_function af ON af.arrangement_id = a.arrangement_id
JOIN ict_function f        ON f.function_id      = af.function_id
LEFT JOIN provider_entity p ON p.provider_id     = a.provider_id
WHERE f.criticality IN ('critical', 'important')
  AND (p.lei IS NULL AND p.alternative_code IS NULL);

-- 2. Functions marked critical/important with no linked arrangement at all
--    (a function delivered entirely in-house is legitimate; a function whose
--     arrangement was never recorded is not, and the two look identical here,
--     so this query produces a review queue with a named owner, not an error).
SELECT f.function_id, f.function_name, f.owning_entity_lei
FROM ict_function f
LEFT JOIN arrangement_function af ON af.function_id = f.function_id
WHERE f.criticality IN ('critical', 'important')
  AND af.arrangement_id IS NULL;

-- 3. Subcontractor chains that terminate before reaching a leaf, i.e. a
--    declared subcontractor whose own onward subcontracting is unknown.
SELECT s.arrangement_id, s.subcontractor_id, s.chain_rank
FROM subcontract_chain s
JOIN ict_arrangement a ON a.arrangement_id = s.arrangement_id
JOIN arrangement_function af ON af.arrangement_id = a.arrangement_id
JOIN ict_function f ON f.function_id = af.function_id
WHERE f.criticality IN ('critical', 'important')
  AND s.onward_subcontracting_confirmed IS NULL;

-- 4. Entity-level completeness: every in-scope group entity has filed.
--    :reference_date is bound by the caller from the dated cycle parameter
--    (31 December of the preceding year — 2025-12-31 for the 2026 cycle), never
--    written as a literal here: it steps every January and a hard-coded date
--    silently reports on the wrong cycle (B2).
SELECT e.entity_lei, e.entity_name
FROM group_entity e
LEFT JOIN register_submission r
       ON r.entity_lei = e.entity_lei AND r.reference_date = :reference_date
WHERE e.dora_in_scope AND r.submission_id IS NULL;
```

## 5. Third-party and concentration risk (B15)

### 5.1 The inventory

The inventory is the register of §4 plus the things the register does not ask for: the resilience posture of each provider, the tested recovery capability, the audit history, the financial standing, and the internal owner. Inventory to **subcontractor depth** for anything supporting a critical or important function — a bank that knows its provider is a hyperscaler and not that the provider's identity layer, its status page and its support tooling all sit with three further parties has an inventory that answers the easy question only.

Criticality is derived, not declared by the vendor manager: a provider is critical because it appears in the resource map (§2.2) of an important business service with a tight tolerance, not because someone ticked a box in procurement.

### 5.2 Contractual rights that must exist

| Right                     | Minimum content                                                                                                                                          | Failure mode when absent                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Audit and access          | Direct audit by the bank, by its auditors and by the competent authority; on-site and remote; pooled audits acceptable but not as the sole route         | Supervisor asks to inspect; provider declines; the bank has no remedy and the supervisor's question becomes a finding against the bank |
| Information and reporting | Incident notification within a stated period, service reporting, notification of material change                                                         | You learn of the provider's incident from a news site while your own DORA clock runs                                                   |
| Sub-outsourcing           | Consent or objection right for subcontracting of critical or important functions; disclosure of the chain; notification before change                    | The register cannot be completed and concentration cannot be measured                                                                  |
| Data portability          | Export in a documented, usable format on demand and at exit, including history, not just current state                                                   | Exit is theoretically permitted and practically impossible                                                                             |
| Termination               | Termination for regulatory reason, for supervisory direction and for material breach, **without penalty** and with a stated transition assistance period | Exit costs so much that the bank rationally chooses to stay with a failing provider                                                    |
| Service levels            | Measurable, tied to the bank's tolerance dimensions, with credits that do not cap the bank's regulatory exposure                                         | Provider meets its SLA while the bank breaches its tolerance                                                                           |
| Location and jurisdiction | Named processing and storage locations, notification of change, governing law and forum                                                                  | Concentration analysis cannot answer the region question in §5.4                                                                       |
| Business continuity       | Provider's own BCP, its testing cadence, and the bank's right to see the results and to participate                                                      | Provider's "tested" DR turns out to mean a document review                                                                             |

### 5.3 Exit plans that are executed, not documented

An exit plan that has never been run is an assertion. The invariant is that third-party dependency is **exit-tested** (B15), and the evidence is a measured elapsed time.

Levels of exit evidence, in ascending order of worth:

1. A written plan naming an alternative provider. Worth roughly nothing.
2. A plan with a costed, staffed migration schedule. Worth something to a planner.
3. A **data extraction rehearsal**: a full historical export in the contractual format, restored into a target and reconciled. Proves portability.
4. A **partial live cutover**: a defined slice of volume — a product, a region, a customer segment — actually running on the alternative for a sustained period. Proves the alternative works.
5. A **timed full exit rehearsal** producing an elapsed-time figure that feeds the concentration analysis and the tolerance assessment.

Record for each critical provider: the exit strategy (alternative provider, insource, or run-off), the last exercise, its type from the list above, the **measured elapsed time to restore service on the alternative**, the residual blockers, and the date the figure expires. An exit time of "18 months" is an honest answer and a useful one; "documented" is neither.

The awkward cases are where an alternative genuinely does not exist — a single market infrastructure, a sole-source data feed, a payment scheme. Say so explicitly and treat it as an accepted concentration with a stated compensating control (§7.6), rather than writing a fictional exit plan.

### 5.4 Concentration analysis that answers a question

The concentration report must be able to answer, without a project: **"what breaks if provider X is unavailable in region Y for 48 hours?"** — naming the important business services affected, the tolerance headroom of each, the customers and value at risk, the workarounds available, and the aggregate position.

```sql
-- Given a provider and a region, list affected important business services
-- ranked by how little tolerance headroom they have.
WITH affected AS (
  SELECT DISTINCT ibs.service_id, ibs.service_name, ibs.max_duration_minutes
  FROM important_business_service ibs
  JOIN service_resource sr   ON sr.service_id = ibs.service_id
  JOIN ict_arrangement a     ON a.arrangement_id = sr.arrangement_id
  LEFT JOIN subcontract_chain s ON s.arrangement_id = a.arrangement_id
  WHERE (a.provider_id = :provider_id OR s.subcontractor_id = :provider_id)
    AND :region = ANY (a.processing_regions)
)
SELECT af.service_id,
       af.service_name,
       af.max_duration_minutes,
       (2880 - af.max_duration_minutes)          AS minutes_over_tolerance,  -- 48h scenario
       w.workaround_exists,
       w.workaround_capacity_pct,
       m.customers_served_daily,
       m.value_processed_daily
FROM affected af
LEFT JOIN service_workaround w ON w.service_id = af.service_id
LEFT JOIN service_metrics    m ON m.service_id = af.service_id
ORDER BY minutes_over_tolerance DESC;
```

Run the same query for the top providers on a schedule and put the output in the board pack. Concentration that is only computed on request is concentration that is not managed.

### 5.5 The designation regimes

Two designation regimes are now live and a third framework has been finalised.

| Regime                                                           | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Who is designated                                                                                                                       | Effect                                                                                                                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DORA critical ICT third-party providers (CTPPs)**              | First designations made **18 November 2025**, reportedly **19 providers**, with ESA oversight from **January 2026**. Confirmed subset: AWS, Google Cloud, Microsoft, Oracle, SAP, Deutsche Telekom. _The ESAs' designation announcement exists but its body text was not retrievable in this session; treat the count and the full list as unverified and check the ESAs' published register._ Corroborating primary point: the ESAs and the UK financial regulators signed an MoU on oversight of critical ICT third-party service providers under DORA on **14 January 2026** (EBA press release) | Providers, not banks                                                                                                                    | A lead overseer is assigned; the provider is subject to oversight, recommendations and requests; the bank's own obligations are unchanged                                           |
| **UK Critical Third Parties**                                    | **Live.** The Critical Third Parties (Designation) Regulations 2026, **SI 2026/777**, made **8 July 2026**, coming into force **13 July 2026**, under s.312L(1) FSMA 2000 — HM Treasury having determined that disruption to these parties' services "could threaten the stability of, or confidence in, the UK financial system". _(A separate "10 July 2026" designation date is sometimes quoted; the SI's own made/in-force dates are 8 and 13 July 2026 and I could not corroborate the 10 July figure.)_                                                                                      | **Four**: Amazon Web Services EMEA SARL; Google Cloud EMEA Limited; Microsoft Ireland Operations Limited; Oracle Corporation UK Limited | Bank of England, PRA and FCA oversight of the designated entities. CTP-specific incident-reporting deadlines could not be confirmed here — check the regulators' CTP rules directly |
| **BCBS Principles for the sound management of third-party risk** | Published **10 December 2025**; supersede the 2005 Joint Forum paper _Outsourcing in financial services_ for the banking sector. **No implementation date.**                                                                                                                                                                                                                                                                                                                                                                                                                                        | Standard, not a designation                                                                                                             | Sets the international baseline that national implementations will converge on; useful as a gap-analysis frame ahead of local rules                                                 |
| **United States**                                                | **Nothing new.** The Interagency Guidance on Third-Party Relationships: Risk Management (**SR 23-4**, 7 June 2023, superseding SR 13-19/CA 13-21; OCC 2023-17; FDIC FIL-29-2023) and the May 2024 community-bank guide remain the position. There is no US critical-third-party designation regime                                                                                                                                                                                                                                                                                                  | —                                                                                                                                       | US firms manage third-party risk under guidance whose burden falls entirely on the bank                                                                                             |

**Designation adds obligations; it moves no risk.** This deserves stating plainly because the opposite belief is common and expensive. When your cloud provider is designated a CTPP or a UK CTP, the supervisor gains a direct line to that provider, and the provider gains obligations it did not have. What does not happen: your impact tolerance does not loosen, your mapping obligation does not shrink, your exit-testing obligation does not lapse, and your accountability for the important business service does not transfer. The FCA is explicit that the CTP regime "does not diminish firms' accountability for operational resilience and outsourcing compliance". A designated provider that fails still puts _you_ in breach of _your_ tolerance, and the supervisory conversation afterwards is with you.

## 6. Threat-led penetration testing and adversarial assurance

**Commission Delegated Regulation (EU) 2025/1190 of 13 February 2025**, entering into force **8 July 2025**, is the RTS specifying the criteria used for identifying financial entities required to perform threat-led penetration testing and the requirements and standards governing the testing. I could **not** confirm the frequency and scope criteria against the primary text in this session — the regulation's substantive articles were not retrievable — so do not build a compliance calendar from any secondary summary of them. Read the RTS itself, and read your national TLPT authority's implementation, which in most member states follows the TIBER-EU framework.

### 6.1 What threat-led testing against production actually demands

TLPT is not a penetration test with a bigger scope. Its distinguishing features are that it runs against **live production systems supporting critical or important functions**, it is driven by a **targeted threat intelligence** picture of adversaries actually plausible for your institution, and it is measured on **your detection and response**, not on the tester's ingenuity.

| Component                   | What it requires                                                                                                                    | Where it goes wrong                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Scope                       | Critical or important functions, defined by the entity and agreed with the authority; includes the production systems, not a mirror | Scoping down to a non-production environment, which invalidates the exercise |
| Threat intelligence         | A provider producing entity-specific adversary scenarios with real TTPs                                                             | Generic threat report; scenarios the red team would have chosen anyway       |
| Red team                    | Independent, appropriately certified, contractually permitted to operate against production                                         | Internal team testing systems its own colleagues built                       |
| Control team ("white team") | A very small group inside the entity who know the test is happening                                                                 | Too large: blue team learns, and detection metrics become fiction            |
| Blue team                   | **Not informed.** The entire measurement is of unprimed detection and response                                                      | Blue team told "there may be a test this quarter", which primes everything   |
| Purple teaming / replay     | Structured replay after the test, walking the attack path with the blue team                                                        | Skipped, so the findings never become detections                             |
| Closure                     | Findings tracked to remediation with a re-test                                                                                      | Report filed; nothing changes                                                |

Procurement and independence are regulated features, not commercial preferences: providers must meet suitability requirements, the threat-intelligence and red-team roles are typically separated, internal testers (where permitted at all) are subject to additional conditions and cannot be used for every test, and the entity must be able to demonstrate the provider's independence from the systems under test. Budget for a longer procurement than you expect, and note that the same small pool of qualified providers serves every bank in your jurisdiction on a similar cycle.

### 6.2 The blocker nobody puts in the plan

The most common reason a TLPT programme stalls is not procurement and not scoping. It is that **production is not architecturally survivable under adversarial testing** — and everyone knows it. Symptoms: a single production administrative path whose compromise is unrecoverable; no ability to isolate a segment without taking the service down; identity infrastructure with no break-glass that has been exercised; backups reachable with production credentials; a change pipeline that can push to production without a second party; monitoring that would not distinguish a red team from a batch job.

Where this is the state, the honest sequence is: fix the survivability, then test. Running a TLPT against an estate you already know cannot survive it produces a report you cannot act on within the remediation window and a finding you could have written yourself. The useful intermediate step is a **scenario-based tabletop against the known weak path** plus targeted remediation — segmentation, tiered administration, immutable and credential-isolated backups, exercised break-glass — with the TLPT scheduled after. That sequencing is defensible to a supervisor; discovering the same weaknesses through a formal TLPT and then asking for eighteen months is less so.

## 7. Continuity and recovery for a bank specifically

Generic DR guidance underdetermines a bank in four places: the ledger, the batch, the market infrastructure, and the money.

### 7.1 RPO = 0 is the only acceptable answer for postings

For the ledger of record, a non-zero recovery point objective means the bank has agreed in advance to lose customer money. Not "lose track of" — lose. A posting acknowledged to a customer and then absent after recovery is a liability the bank still owes and no longer knows about; a posting present in the customer's statement and absent from the ledger is a reconciliation break that grows with every subsequent balance-dependent calculation. B1 makes the bank the system of record for its own liabilities; an RPO measured in minutes contradicts it directly.

Architecturally this means synchronous commit for the ledger across failure domains, not asynchronous replication with a monitored lag. The correctness properties themselves — append-only double-entry, idempotency keys, at-least-once external events, atomic reservation, closed periods — belong to `finance-expert` (M-series) and are assumed here. What belongs here is the consequence: **the ledger's replication topology is a resilience decision with a capital and conduct consequence, and it is not the same decision as the one you make for the customer-facing channel**, where an RPO of seconds and an eventually-consistent read replica are perfectly acceptable. Banks that apply one storage standard estate-wide either overpay everywhere or under-protect the one place that matters.

A related trap: RPO = 0 for the ledger does not give you RPO = 0 for everything derived from it. Balances, limits, arrears states, interest accruals and reservations are derived state, and derived state must be _recomputable from the ledger_ rather than separately protected (see `finance-expert`, verified derived state). Design recovery so that the recovery procedure is "restore the ledger, recompute derived state, reconcile" — and prove the recomputation is deterministic.

### 7.2 The batch and COB dependency graph is a recovery constraint

A bank's overnight cycle is a directed acyclic graph with hard external edges: inbound clearing files that arrive in a window, outbound files that must leave before a cutoff, interest accrual that must post on the correct value date (B10, and see `core-banking.md`), statement and regulatory extracts that depend on a completed close.

The recovery constraint that generic DR misses is that **the graph, not the RTO, determines whether a recovery succeeded**. Restoring the core at 04:00 with an RTO of four hours is a failure if the payroll file cutoff was 03:30, and a success if the next hard edge is at 09:00. So:

- Model the batch graph explicitly with each node's dependencies, duration distribution, and the external cutoffs it feeds.
- For each node, know the **latest start time** that still meets the downstream cutoff, and publish it as a monitored value on the night's run.
- Know the **restartability class** of each node: idempotent and restartable from the beginning; restartable from a checkpoint; not restartable without a compensating reversal. Nodes in the third class are where a recovery turns into an incident.
- Know which nodes can be **skipped or deferred** by a day without a correctness or regulatory consequence, and which absolutely cannot. This list is the recovery decision-maker's most valuable artifact and it must be pre-agreed with Finance and Compliance, not negotiated at 05:00.
- Recovery testing must include a **mid-batch failure**, not only a clean start. Restoring before the batch and restoring at 60% through it are different exercises, and only the second one tests the compensating logic.

See `core-banking.md` for the cycle design itself and `regulatory-reporting.md` for the reporting dependencies that hang off the close.

### 7.3 Backup verification means replaying a trial balance

"Backup succeeded" is a statement about a job, not about data. "Restore tested" is usually a statement about a file appearing. The bank-specific verification is:

1. Restore the ledger backup into an isolated environment.
2. Recompute the **trial balance as at the backup's as-of date** from the restored data.
3. Reconcile it, line by line, to the trial balance the production system reported for that date.
4. Recompute a sample of derived state — customer balances, accrued interest, arrears buckets — and reconcile those too.
5. Record the elapsed time from "decision to restore" to "reconciled trial balance", because that, not the storage restore time, is the real RTO of the ledger.

Do this on a schedule, and do it for **backups of different ages**, including one older than your longest plausible detection delay for silent corruption. A ransomware or corruption event discovered on day nine is only survivable if a day-ten-old backup restores and reconciles, and the only way to know is to have done it.

Two further properties are non-negotiable for the ledger backup: it must be **immutable** for its retention period, and it must be **reachable only with credentials that production cannot use**. A backup that a compromised production identity can delete or encrypt is not a backup.

### 7.4 Cross-region topology

| Topology                                          | Ledger RPO         | Failover time                        | Cost                                               | When it is right                                                                                                                                        |
| ------------------------------------------------- | ------------------ | ------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single region, multi-AZ, synchronous              | 0 within region    | Minutes, automatic                   | Low                                                | Never sufficient alone for a bank with an important business service tolerance under a day                                                              |
| Active–passive across regions, asynchronous       | Non-zero (lag)     | Hours, and a data-loss decision      | Moderate                                           | Acceptable for channels and analytics; **not** for the posting ledger                                                                                   |
| Active–passive across regions, synchronous commit | 0                  | Minutes to an hour                   | High; latency-constrained by inter-region distance | The default for the posting ledger where regional distance permits                                                                                      |
| Active–active, partitioned by entity/currency     | 0 within partition | Sub-minute for unaffected partitions | High; complex                                      | Large multi-entity banks; the partition boundary must match the legal entity and currency boundaries, because liquidity is per entity per currency (B7) |
| Multi-cloud active–active                         | 0                  | Varies                               | Very high; the hardest to operate                  | Justified mainly where concentration analysis (§5.4) shows a single provider breaching tolerance across many services                                   |

Two cautions. First, **latency is a correctness constraint, not a performance one**: synchronous commit across regions adds round-trip time to every posting, which changes throughput at cutover peaks (B17 — see `core-banking.md`). Second, **the identity and control plane must fail over too**. A perfectly replicated ledger in region B is useless if authentication, secrets, deployment, monitoring and the operator's access path all terminate in region A. Map the control plane in §2.2 like any other resource, and test failover with the primary region's control plane assumed gone, not merely degraded.

### 7.5 The "redundant is not isolated" lesson

The **TARGET Services incident of 27 February 2025** is the cleanest available illustration. On that day the Eurosystem's T2 real-time gross settlement service was unavailable for approximately **ten hours** and T2S for approximately **eight hours**. The reported root cause was a **failure of dual redundant Ethernet ports on a storage control unit** in a configuration where the failure mode defeated the automatic isolation mechanism that redundancy exists to trigger: rather than the faulty component being detected and fenced, the partial failure propagated. Roughly twenty remediation actions followed, and the capacity of the ECONS II contingency settlement component was increased. _(These specifics are carried from the research digest; I was unable to retrieve the ECB's primary incident material in this session — verify against the ECB's TARGET incident reporting and the TARGET Annual Report before citing them externally.)_

The engineering lesson generalises well beyond market infrastructure:

- **Redundancy without isolation is a shared failure domain wearing a costume.** Two ports on one control unit, two power supplies on one busbar, two availability zones on one control plane, two providers behind one DNS registrar — in each case the second copy does not fail independently.
- **The detection-and-isolation mechanism is itself a component that can fail**, and it fails in the correlated case, which is the only case in which it matters. Test it by injecting the _partial_ failure — a degraded, flapping, half-alive component — rather than the clean one. Pulling the cable is the test the system passes.
- **Ask "what is the largest thing that fails together?"** rather than "how many copies do we have?". Then check whether your answer is derived from a diagram or from an actual dependency trace.
- The contingency path must have **capacity**, not merely existence. ECONS II existed on 27 February 2025; the follow-up increased its capacity, which tells you what was learned.

### 7.6 The market-infrastructure-unavailable scenario

Every bank should hold, and exercise, a scenario in which an infrastructure it cannot replace is down for a working day: the RTGS system, the instant payments scheme, the card network, the CSD, a correspondent, or the messaging network. There is no exit plan here (§5.3) and pretending otherwise is worse than admitting it. What you can have:

- **A queue that behaves.** Instructions accumulate in a defined order with a defined prioritisation rule, do not time out into failure, do not double-send on recovery (idempotency, per `finance-expert`), and can be released at a controlled rate rather than as a thundering herd. Release rate at recovery is a throughput problem with the same shape as a cutover (B17).
- **A prioritisation policy agreed in advance** — which payments go first when the window reopens, who decides, and what the customer commitment is for the rest.
- **A contingency settlement path that has actually been exercised.** Contingency modules exist in several infrastructures; correspondent routes exist in others; some flows can settle bilaterally. All of them require credentials, connectivity, agreed formats, mandates, limits and people who have used them before. Exercise the path end-to-end at least annually and record the elapsed time from decision to first settled instruction.
- **A liquidity view for the outage.** Positions that cannot settle are positions that consume intraday liquidity elsewhere; a market infrastructure outage is a liquidity event per entity, per currency, per system (B7 — see `balance-sheet-alm.md`).
- **A communication position** for corporates and for the market, prepared and legally cleared in advance.

## 8. Change and release under supervision

Most severe bank incidents are self-inflicted changes. Supervisors know this, examine it directly, and expect general IT controls that produce evidence rather than assertions.

| Control                               | What the auditor asks for                                                                                                               | What fails                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Change authorisation                  | For a sampled production change: the ticket, the approval, the approver's identity, and evidence the approver is not the author         | Approvals recorded as a group mailbox, or the author approving under a shared account |
| Segregation of duties in the pipeline | Proof that the person who wrote the change cannot alone deploy it to production, enforced by the system, not by policy                  | A CI service account with both merge and deploy rights that any engineer can trigger  |
| Deployment traceability               | For a sampled production binary: the commit it was built from, the pipeline run that built it, and the approval that released it        | Binaries built on a laptop; a "hotfix" branch with no linked ticket                   |
| Environment separation                | Evidence that non-production cannot write to production data stores, and that production data in lower environments is masked or absent | Copies of production databases in test with real customer data                        |
| Testing evidence                      | Test results tied to the specific change, including regression on the financial-calculation suite                                       | "Tested OK" in a comment field                                                        |
| Emergency change                      | The break-glass procedure, the post-hoc approval within a stated window, and a monitored count of emergency changes with trend          | Emergency route used routinely to bypass approval; no count reported to the board     |
| Access to production                  | The list of humans with production write or admin access, per system, with justification, recertification date, and last-used date      | The list is long, stale, and includes leavers                                         |
| Privileged session evidence           | Session recording or command logging for interactive production access, retained and reviewable                                         | Logging exists but is written to a store the same admin can delete                    |
| Rollback                              | Evidence that rollback was tested for the specific change, including data migration reversibility                                       | "Roll forward only" asserted for a change to a balance-bearing table                  |

**A shared production administrative account is an immediate finding**, and it is worth understanding why it is treated as more serious than it feels. It is not primarily about the risk of misuse. It is that a shared account destroys attribution: after any incident touched by that account, the bank cannot state who did what. That defeats segregation of duties (it cannot be evidenced), defeats the audit trail (`finance-expert` — auditable append-only trail), defeats any forensic investigation, and defeats the accountability regimes under which named individuals are answerable for a function. The correct construction is individual named identities, elevated just-in-time into a role, with the elevation approved, time-bounded, recorded, and the session logged to an isolated store. Break-glass credentials exist, are sealed, alert on use, and are rotated after every use.

**Emergency change is where good pipelines die.** Track the ratio of emergency to normal changes per team per quarter and report it; a rising ratio is a leading indicator both of a coming incident and of a control that has been rationalised away. Every emergency change gets the same evidence as a normal one, produced afterwards within a stated window, and a review that asks why the normal path could not be used.

For the reporting estate specifically, change controls carry an additional burden — reproducibility of a previously filed figure and the explicit, evidenced act of restatement (B18). Those controls are described in `regulatory-reporting.md` and are not repeated here.

## 9. The deposit-run playbook

### 9.1 What changed

A deposit run used to be a physical, visible, daytime event constrained by branch hours and queue length. It is now a **mobile-app event**: initiated by a message in a group chat, executed by API in seconds, unconstrained by hours or geography, and concentrated in exactly the uninsured, professionally-advised, socially-networked segment that moves first. The observable consequence in 2023 was that deposit outflow rates far exceeded the assumptions embedded in liquidity frameworks, and that the binding constraint became operational — the ability to mobilise collateral and draw liquidity within the same business day — rather than the ability to identify an eventual shortfall.

_The FDIC published a staff study of the 2023 deposit flows; I could not retrieve its numeric findings, and this file therefore asserts none. Do not quote outflow percentages from secondary summaries._

For the balance-sheet consequences — outflow assumptions as governed behavioural models (B5), the HTM/AFS classification decision that determines whether assets can be sold without recognising losses (B6), and the multi-dimensional intraday liquidity view (B7) — see `balance-sheet-alm.md`. This section is about whether the bank can _operate_ through it.

### 9.2 The telemetry that matters

A daily liquidity report is useless in a run. The required instrument is a **per-hour outflow view, segmented**, available to Treasury, the CEO and the supervisor on the same screen:

| Segmentation                                                                            | Why                                                                           | Typical failure                                                                                                    |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Insured vs uninsured balance (per depositor, per ownership category)                    | Uninsured moves first and largest; it is the leading indicator                | The bank can only compute insured/uninsured at month-end, or not at all below the account level                    |
| Channel: app, web, wire desk, branch, ACH/SEPA pull, card                               | Tells you which control surface can throttle, and which is a third party's    | Channel data lives in five systems with different timestamps                                                       |
| Depositor type: retail, SME, corporate, financial institution, brokered, BaaS programme | Different behaviour, different notice, different legal position               | Programme deposits held through a partner are invisible at beneficial-owner level (see `bank-partnership-baas.md`) |
| Concentration: top 10, 20, 100 depositors and their aggregate share                     | A run can be ten phone calls                                                  | Counterparty grouping is not maintained                                                                            |
| Currency and legal entity                                                               | Liquidity is per entity per currency (B7)                                     | Group-level view only                                                                                              |
| Cumulative vs rate                                                                      | Both matter: the level triggers actions, the acceleration triggers escalation | Only cumulative reported                                                                                           |

Build this before you need it, and **run it in every liquidity exercise** so that its latency, gaps and reconciliation quirks are known in calm conditions. A metric first used in anger is a metric first debugged in anger.

### 9.3 Raising liquidity intraday

The playbook must state, per action, the **elapsed time to cash in the account** and who authorises it:

| Action                                    | Realistic elapsed time                         | Pre-conditions that must already be true                                             |
| ----------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| Draw down committed facilities            | Same day if tested                             | Documentation executed, drawdown mechanics tested, counterparty contactable          |
| Repo of eligible collateral in the market | Hours, and only if the market is open and calm | Collateral identified, unencumbered, and settleable within the day                   |
| Central bank facility draw                | Same day **only if** pre-positioned            | Agreement signed, collateral **pre-pledged and valued**, operational draw **tested** |
| Sale of liquid assets                     | Same day to T+2 depending on instrument        | HTM classification not blocking the sale (B6); settlement capacity available         |
| Intragroup transfer                       | Hours to days                                  | Local regulatory consent, ring-fencing rules, entity-level limits                    |
| New wholesale funding                     | Days; unavailable precisely when needed        | —                                                                                    |

**Central bank facility readiness is the item most often left as an assumption.** The supervisory expectation — not a rule, but examined — is a signed agreement, collateral **pre-pledged and valued at the central bank**, and **periodic live test draws** to prove the operational path works, including out of hours where the facility permits. The ECB has explicitly worked to de-stigmatise use of its facilities. The failure mode is entirely mundane: a bank with ample eligible collateral sitting in the wrong custody account on the wrong day, and a drawdown process no one present has ever executed.

### 9.4 Communications and decision authorities

- **Pre-drafted, legally cleared communications** for each audience: retail customers, corporate customers, employees, the supervisor, the deposit insurer, and the market. Approval routing agreed in advance, with a named deputy at every step.
- **Silence is a decision** and usually the wrong one; so is a reassurance that is later contradicted. Both are conduct risks.
- **Decision authorities written down with thresholds**: who can suspend a product, who can impose a limit, who can invoke a facility, who can call the supervisor, and what each of them does when unreachable. A run is the scenario in which the chain of command is most likely to be tested at 23:00 on a Friday.
- **Contact-centre and channel capacity** are part of the plan. A run generates a call volume spike that itself becomes an important-business-service disruption.
- **Coordination with the supervisor is continuous, not a single call.** Agree the reporting cadence and format before you need it, ideally reusing the §9.2 telemetry.

### 9.5 Resolution-readiness data obligations (B1)

The bank is the system of record for its own liabilities, and it must be able to produce depositor records **unaided**, as of a past close of business, **in the resolution authority's format, within the stated timeframe**. This is a build, not a policy.

| Jurisdiction | Obligation                                            | Key parameters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| US           | **12 CFR Part 370**                                   | Applies to insured depository institutions with **2 million or more deposit accounts** (or those opting in by written notice). Records must carry unique identifiers for account holders and beneficial owners and the applicable ownership right and capacity codes (Appendix A). IT systems must be capable of accurately calculating deposit insurance coverage per 12 CFR Part 330, restricting access to deposits pending determination, and debiting uninsured amounts — **within 24 hours after the appointment of the FDIC as receiver**. Output is a set of pipe-delimited files in the Appendix B format: Customer File, Account File, Account Participant File, Pending File. An **annual certification signed by the CEO or COO** plus a deposit insurance coverage summary report is required, and the FDIC conducts periodic compliance testing at most every three years |
| EU           | **Directive 2014/49/EU (DGSD)**                       | Credit institutions must mark eligible deposits and provide information to the scheme on request (Arts 4–5); the repayment period for covered deposits was reduced on a transitional schedule that completed on **1 January 2024** (seven working days under the recast schedule — confirm against your national transposition, as the primary text detail was not retrievable here). DGSs are subject to stress testing (Art 4(10)), which in practice tests _your_ file                                                                                                                                                                                                                                                                                                                                                                                                               |
| UK           | PRA Depositor Protection rules — single customer view | Firms must be able to produce an SCV file and an exclusions view to the FSCS on request within the rule's stated timeframe. _I could not retrieve the PRA Rulebook text in this session; confirm the timeframe and file specification directly_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The engineering requirements are common to all three and are harder than they look:

- **Beneficial-owner-level records**, not account-level, wherever deposits are held through an agent, a fiduciary or a programme partner. Where you are a sponsor bank, this is the single largest resolution-readiness exposure — see `bank-partnership-baas.md` and 12 CFR 330.5 on pass-through insurance.
- **Ownership category classification** applied correctly and consistently, since insurance is computed per category.
- **As-of reconstruction**: the file must be producible for a _past_ close of business, which means the classification and the balances must be point-in-time reconstructible from the ledger, not read from current state.
- **Unaided production**: no dependency on a vendor, a partner or a person who may not be available. Test it that way — produce the file with the assumption that the fintech partner's API is unavailable and the vendor's support desk does not answer.
- **Reconciliation to the ledger**, because the file's totals must tie to the balance sheet (B3, and `finance-expert` — reports from the ledger).
- **Timed rehearsal at least annually**, measuring elapsed time from request to a validated, reconciled file — and treat the result as a resilience metric alongside the tolerance headroom figures of §12.

## 10. Cyber and payment-system security at institution level

Detailed control design belongs to `security-expert`; what follows is the bank-specific surface.

### 10.1 The SWIFT Customer Security Programme

Attestation against the Customer Security Controls Framework is an annual obligation with counterparty consequences: counterparties can see your attestation status through KYC-SA, and a lapsed or heavily-exception-laden attestation is a commercial as well as a supervisory problem.

Confirmed from SWIFT's own material: SWIFT publishes an updated CSCF **annually in July, a year before it comes into effect**; the attestation window runs **from 1 July until 31 December**; and compliance must be validated through **independent assessment**, either internally via the second or third line of defence or externally through independent assessors — the assessment must be completed before the attestation is submitted.

_Not confirmed here:_ the CSCF v2026 control counts and the specific control that changed status. The research position is that CSCF v2026 contains **32 controls, 26 mandatory and 6 advisory**, with **control 2.4 moving from advisory to mandatory** — a change that can reclassify an architecture type (relevant to A4 architectures in particular) and therefore change which controls apply to you at all. I could not retrieve the CSCF document to verify these figures; obtain the current CSCF PDF from SWIFT's document centre and read the change log yourself before planning the cycle.

Two operational points that trip banks regardless of version. First, **architecture type drives scope**, so an infrastructure change during the year — moving the messaging interface, adopting a service bureau, introducing a new connectivity path — can silently change your applicable control set; re-run the architecture determination whenever the SWIFT footprint changes, not annually. Second, **the independent assessment has lead time**; starting it in November against a 31 December attestation deadline is how exceptions get attested rather than fixed.

### 10.2 Identity and privileged access

The bank-specific weight falls on the paths that can move money or change the ledger:

- **Tiered administration.** Identities that administer the payment estate, the ledger and the backup estate are separate from ordinary corporate identities, do not log into email or browse the web, and are used from dedicated privileged access workstations.
- **Just-in-time elevation** with approval, time bounds, recorded justification, and automatic revocation — not standing membership of an administrative group.
- **Phishing-resistant authentication** for every privileged path and for every payment-authorisation role. The known payment-system intrusions turned on credential theft plus operator impersonation, and shared or phishable credentials are the enabling condition.
- **Backup and recovery credentials isolated** from production identity, so that compromise of the production directory does not compromise recovery (§7.3).
- **Break-glass exercised**, with the assumption that the identity provider itself is unavailable.
- **Joiner/mover/leaver enforced with evidence**, and recertification with last-used data so that unused entitlements are removed rather than re-approved.

### 10.3 Controls that follow from the known payment-system intrusions

Stated as controls rather than as war stories. Each addresses a step that has been used in real attacks on bank payment operations:

| Attack step                                                                     | Control                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compromise of an operator credential                                            | Phishing-resistant MFA on every payment role; no shared accounts; privileged workstations                                                                                                                                  |
| Creation or modification of a payment instruction inside the bank's own systems | Dual authorisation enforced by the system, on separate credentials, with the second party unable to be the first; object-level authorisation per `finance-expert`                                                          |
| Sending outside normal patterns (unusual corridor, beneficiary, hour, amount)   | Outbound payment anomaly detection on the bank's own traffic, tuned on the bank's own history, alerting to an operations team with authority to hold                                                                       |
| Suppression or manipulation of confirmations and statements                     | Independent confirmation channel; reconciliation of outbound instructions to counterparty confirmations from a system the payment operator cannot write to (`finance-expert` — scheduled reconciliation with owned breaks) |
| Destruction of local evidence                                                   | Log shipping to an isolated, append-only store with separate credentials and retention beyond the plausible detection delay                                                                                                |
| Exploiting the gap between the messaging interface and the back office          | Reconciliation of the messaging estate's sent items against the ledger's payment records, on a cycle short enough to matter — daily is not short enough for high-value flows                                               |
| Operating during a period the bank cannot observe                               | Coverage of the full calendar including weekends and holidays for payment monitoring; explicit ownership of the hours when the back office is closed but the network is not                                                |
| Timing the attack to a settlement window                                        | Value-date and cutoff-aware alerting: an instruction created just before a cutoff on a day the desk is short-staffed is a higher-risk instruction                                                                          |

Add the identifier-integrity control from `payments-and-messaging.md`: identifiers and message content must survive every hop (B13). Truncation or reconstruction at a translation boundary is both a correctness defect and a screening evasion opportunity (B12).

## 11. Incident management end to end

### 11.1 Severity taxonomy mapped to regulatory classification

Keep **one** severity taxonomy and map it to each regulatory classification, rather than running a technical severity scale and a separate compliance assessment that meet only at the point of dispute.

| Internal severity             | Definition                                                                                                     | Regulatory mapping                                                                       | Automatic actions                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| SEV-1                         | Important business service unavailable or materially degraded for external users; or tolerance breach imminent | Evaluate for DORA major immediately and continuously; evaluate other regimes' thresholds | Executive on-call paged; classification rota engaged; clock monitors armed; comms drafted |
| SEV-2                         | Important business service degraded within tolerance; or a non-important service unavailable                   | Evaluate for DORA major; usually not, but the evaluation is recorded                     | Service owner engaged; classification evaluated hourly                                    |
| SEV-3                         | Contained impact, workaround in place                                                                          | Recorded; aggregated for the recurring-incident test                                     | Standard handling                                                                         |
| SEV-4                         | No customer impact                                                                                             | Recorded                                                                                 | Standard handling                                                                         |
| **Security incident overlay** | Any severity, plus confirmed or suspected unauthorised access, data compromise or integrity loss               | Additional regimes: data protection notification, national cyber regimes, scheme rules   | Forensic preservation before remediation; legal engaged                                   |

The overlay matters: a security incident of low technical severity can carry the shortest clock of all, and remediation that destroys evidence is a decision that must be made deliberately.

### 11.2 The kill switch

Every money-moving flow needs a **kill switch**: the ability to stop that flow specifically, quickly, from a documented control, by an authorised person, without stopping everything else.

Requirements: per-flow granularity (a scheme, a channel, a partner programme, a corridor, a product), a single documented control point, an authorisation list with out-of-hours coverage, an execution time measured in seconds to minutes, a defined behaviour for in-flight instructions (queued, not failed, and not duplicated on resume), a controlled resume that manages the release rate, and a test on a schedule.

It must exist **before it is needed**, for a reason worth stating: the situations that call for it — a fraud wave against one partner, a compromised channel, a duplicate-posting defect in one product, a partner's own incident — are situations in which the alternative is stopping the whole bank. Teams that lack a per-flow switch reliably do one of two things under pressure: they stop everything, converting a contained problem into a tolerance breach across many services; or they let the flow run while debating, converting a contained problem into a large financial loss. Building it during an incident is not possible.

### 11.3 Customer communication and remediation

Every customer-facing obligation has an instrumented clock and system-produced evidence (B11). Applied to incidents:

- **Identify affected customers from data**, not from complaint volume. If the population can only be established by waiting for complaints, the remediation will be both late and incomplete.
- **Communicate within a stated internal deadline** from severity declaration, and monitor that deadline like any other clock.
- **Remediate proactively**: reverse fees caused by the incident, correct interest, repair credit-bureau reporting where an incident caused a false arrears state, and pay redress where due — all as ledger postings with a reason code, not as manual adjustments (see `finance-expert`, and `products-and-servicing.md` for the servicing mechanics).
- **Evidence the remediation** at the individual customer level: who was affected, what was done, when, and by what calculation.

### 11.4 Reporting obligations and their different clocks

The clocks are not aligned, and a single incident routinely triggers several. Maintain this as a live matrix per legal entity and jurisdiction — the template `assets/REGULATORY-OBLIGATION-MATRIX.template.md` exists for it.

| Regime                                         | Trigger                                               | Clock                                                                                                | Verified?                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| DORA — initial notification                    | Classification as a major ICT-related incident        | **4 hours from classification**, and no later than **24 hours from awareness**                       | Yes — Delegated Reg (EU) 2025/301, Art 5                                                           |
| DORA — intermediate                            | Elapsed time from initial notification                | **72 hours**, due even if nothing changed                                                            | Yes — same                                                                                         |
| DORA — final                                   | Elapsed time from the (last) intermediate             | **1 month**                                                                                          | Yes — same                                                                                         |
| DORA — weekend/holiday relief                  | —                                                     | **Not available to credit institutions**, CCPs, trading venues, or NIS2 essential/important entities | Yes — same                                                                                         |
| UK — PRA/FCA operational incident notification | Operational incident meeting the regulators' criteria | Prompt notification; specific deadlines depend on the applicable rules                               | Not verified here — check the current PRA/FCA operational incident and third-party reporting rules |
| UK CTP regime                                  | Incident at a designated critical third party         | CTP-specific deadlines                                                                               | **Not confirmed** — check the regulators' CTP rules                                                |
| Data protection (GDPR/UK GDPR)                 | Personal data breach                                  | 72 hours to the supervisory authority; without undue delay to data subjects where high risk          | Not re-verified here                                                                               |
| Payment scheme rules                           | Scheme-defined incident thresholds                    | Scheme-specific, often much shorter than statutory clocks                                            | Per scheme rulebook                                                                                |
| Deposit insurer / resolution authority         | Material operational or liquidity event               | Jurisdiction-specific                                                                                | Per authority                                                                                      |
| Market abuse / trading venue                   | Inability to trade or settle                          | Venue and regime specific                                                                            | Per venue                                                                                          |

Design principle (B4): each cell of this matrix becomes a **scheduled obligation object** created automatically when the triggering condition is first evaluated true, with its own monitor, its own owner, its own pre-populated artifact, and its own evidence of submission and receipt. The compliance function's job is to own the matrix's content; the platform's job is to make each row fire.

### 11.5 Post-incident review

The review must produce, at minimum: the timeline in **external terms** (when could customers not transact, when could they again) alongside internal terms; the tolerance dimensions breached and by how much; the detection latency and the **classification latency**; the contributing factors including the control that should have caught it; the actions with owners, dates and funding; and a decision on whether the tolerance, the mapping or the scenario set was wrong.

Two questions worth asking every time, because they are the ones that change architecture rather than process: **"what would have made this a non-event?"** and **"what is the next incident this one predicts?"** Feed the answers into the vulnerability register (§2.4), not into a separate action list that nobody re-tests.

### 11.6 The supervisory conversation is separate from the statutory filing

Statutory reporting is a filing to a channel against a deadline. **Supervisory notification is a relationship obligation**: your day-to-day supervisor expects to hear about a material incident from you, early, by phone or email, before it is a filing and often before you are certain it is reportable. The two are not substitutes and the failure mode is entirely predictable — a firm that files correctly and tells its supervisor nothing until the filing arrives has damaged the relationship in a way that outlasts the incident, and the supervisor's first question will be why they read about it elsewhere.

Write both into the playbook, with the supervisory notification having its own (shorter, internal) trigger and its own named caller, and record it as an artifact with a timestamp. The same applies to notifying the deposit insurer, the resolution authority, and any market infrastructure whose operations your incident affects.

## 12. Metrics, board reporting and the evidence file

### 12.1 The resilience metric set

Six metrics carry the programme. Each is computable from systems, each has a target and a trend, and each degrades visibly when the programme stalls.

| Metric                                    | Definition                                                                                                                                                                       | Why it is the right one                                                                     | Reporting                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Tolerance headroom**                    | Per important business service: tolerance minus the worst tested or observed disruption, per dimension                                                                           | The only metric that states the regulatory position directly; negative headroom is a breach | Monthly, per service, with trend            |
| **Dependency map coverage and freshness** | Percentage of resources with a named owner and a confirmation date within the review period; count of estate elements absent from the map                                        | Distinguishes a maintained map from a project deliverable                                   | Monthly                                     |
| **Exit-test currency**                    | Per critical provider: type of last exit exercise (§5.3 scale), its date, and the measured elapsed time; percentage of critical providers with an executed test within the cycle | Turns B15 from a policy into a number                                                       | Quarterly                                   |
| **Incident classification latency**       | Time from becoming aware to a recorded classification decision, distribution not mean; and time from classification to submission against the 4-hour budget                      | The direct leading indicator of a missed DORA clock                                         | Per incident, aggregated monthly            |
| **Register completeness**                 | Percentage of critical/important-function arrangements with a resolved provider identifier, a confirmed subcontractor chain, and passing referential integrity                   | Proxy for whether third-party facts exist at all (§4.2)                                     | Monthly; daily during the submission window |
| **TLPT and testing findings closure**     | Open findings by age and severity; percentage closed **with a re-test**; count re-opened                                                                                         | Closure without re-test is the standard way assurance programmes decay                      | Quarterly                                   |

Two supplementary figures earn their place on a bank board pack: the **emergency-change ratio** (§8) and the **resolution-file production time** (§9.5).

### 12.2 What the board sees

Not the metric table. The board sees: the list of important business services with tolerance headroom by dimension and a clear red/amber/green derived from _stated thresholds_, not judgement; the scenarios tested since the last report and what they showed, including the ones that failed; the vulnerabilities above a stated materiality with owner, funded date and re-test date; the concentration position for the top providers with the §5.4 answer for each; the incidents that breached or came within a stated margin of a tolerance; and the changes to the service list or the tolerances themselves, which the board approves.

The board's own evidence obligations are real: approval of the important business services and tolerances, approval of the self-assessment, and a documented review trail. The FCA's March 2026 review specifically criticised "unclear engagement, approval processes, and document review trails" and insufficient "input from second or third line of defence". Minutes that record a presentation are not minutes that record an approval.

### 12.3 The artifact list an examiner asks for

Have these ready, current, and produced by systems rather than assembled on request. `assets/BANK-CONTROLS.checklist.md` tracks them.

1. The important business service register, with owners, tolerances, tolerance rationale and version history.
2. The board minute approving the services and tolerances, and the current self-assessment with its approval.
3. The dependency map per service across all six resource classes, with confirmation dates and the coverage/staleness metric.
4. The scenario testing plan, the scenarios executed, and the **outcomes** — including failures.
5. The vulnerability register with remediation status, funding and re-test evidence.
6. The DORA register of information as submitted, the submission receipt, and the data-quality feedback with resolutions.
7. The incident log with, per incident: classification decision and its timestamp and inputs, every regulatory obligation with due and submitted times, receipts, and the post-incident review.
8. The third-party inventory to subcontractor depth, with criticality, contractual rights coverage, and exit-test evidence with measured elapsed times.
9. The concentration analysis output for the top providers.
10. TLPT scope agreement, report, findings and closure evidence (with the re-tests).
11. ITGC evidence: change samples with approvals and deployment traceability, the production access list with recertification, emergency-change log and trend.
12. Backup restore-and-reconcile evidence including the trial-balance replay and the elapsed times.
13. Central bank facility documentation, collateral pre-positioning statement, and the last test-draw record.
14. Resolution-readiness: the depositor file specification, the last timed production rehearsal with its elapsed time and reconciliation, and the required certification.
15. The regulatory obligation matrix with the clocks, per entity and jurisdiction.

## Where to check the current text

| Topic                                                        | Source                                                                                                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UK operational resilience rules and FCA findings             | https://www.fca.org.uk/firms/operational-resilience and https://www.fca.org.uk/publications/good-and-poor-practice/operational-resilience-insights-observations-one-year (27 March 2026) |
| DORA incident reporting time limits                          | Commission Delegated Regulation (EU) 2025/301, Art 5, on EUR-Lex                                                                                                                         |
| DORA TLPT RTS                                                | Commission Delegated Regulation (EU) 2025/1190 — https://eur-lex.europa.eu/eli/reg_del/2025/1190/oj/eng                                                                                  |
| DORA register of information mechanics                       | Your national competent authority's DORA reporting page (e.g. https://www.centralbank.ie/regulation/digital-operational-resilience-act-dora/reporting-registers-of-information)          |
| DORA CTPP designations and oversight                         | ESAs' joint publications and the ESAs' CTPP register (EBA/EIOPA/ESMA)                                                                                                                    |
| ESAs' first report on DORA major ICT incidents (3 June 2026) | EIOPA/EBA/ESMA newsrooms                                                                                                                                                                 |
| UK critical third parties designation                        | The Critical Third Parties (Designation) Regulations 2026, SI 2026/777 — https://www.legislation.gov.uk/uksi/2026/777/made                                                               |
| BCBS third-party risk principles (10 December 2025)          | https://www.bis.org/press/p251210.htm                                                                                                                                                    |
| US third-party risk guidance                                 | SR 23-4 — https://www.federalreserve.gov/supervisionreg/srletters/SR2304.htm ; OCC 2023-17; FDIC FIL-29-2023; May 2024 community-bank guide                                              |
| US depositor recordkeeping for resolution                    | 12 CFR Part 370 — https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-370                                                                                                |
| EU deposit guarantee obligations                             | Directive 2014/49/EU — https://eur-lex.europa.eu/eli/dir/2014/49/oj/eng                                                                                                                  |
| SWIFT CSP and the current CSCF                               | https://www.swift.com/myswift/customer-security-programme-csp and the CSCF document in SWIFT's document centre                                                                           |
| TARGET operating schedule and incident material              | ECB TARGET Services pages and the TARGET Annual Report                                                                                                                                   |

## Review questions

1. Can you produce the important business service register and show, for one service, the board minute that approved its impact tolerance and the rationale for the number?
2. For that service, is the tolerance expressed in at least one dimension other than elapsed time, and can you show the live telemetry that measures each dimension during an incident rather than reconstructing it afterwards?
3. Show the dependency map for one important business service across all six resource classes. What is its staleness metric, and how many estate elements exist that the map does not contain?
4. Point to a scenario in the last twelve months that the firm **failed**, and to the vulnerability register entry, the funded remediation and the **re-test** that closed it.
5. For the most recent major ICT incident: what was the recorded timestamp of the classification decision, what inputs produced it, and what was the elapsed time from that timestamp to the initial notification's receipt reference?
6. Show the 72-hour intermediate report for an incident that was fully recovered within 24 hours. If none exists, explain why not.
7. Produce the register of information as last submitted, the data-quality feedback received, and the daily referential-integrity check output for today.
8. For your largest cloud provider: what is the measured elapsed time from your last **executed** exit exercise, what type of exercise was it, and which important business services would breach tolerance if that provider were unavailable in one region for 48 hours?
9. Show the record of your last live test draw on the central bank facility, and the current statement of collateral pre-positioned and valued.
10. Produce the depositor file in the resolution authority's format as at a close of business three months ago, unaided, with the elapsed time recorded and the totals reconciled to the general ledger.
