# Payment operations and controls

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025-2026; confirm the current text before building to any of them.

Running the rails rather than choosing them: where screening sits in the payment chain and what it
must not break, what instant settlement does to a bank built around a settlement day, how a payment
is returned, recalled or investigated once it has left, the cut-offs and liquidity that govern the
payment day, the integrity controls on the message itself, and how all of it is tested and observed.

This continues `payments-and-messaging.md` at section 7 and keeps its numbering. That file's sections
1 to 6 - payment shapes and exposure, correspondent banking and nostro/vostro, RTGS and market
infrastructures, ISO 20022 in production, truncation and identifier continuity, and STP and repair -
are assumed here and not restated, and it carries the primary-source table and the review questions
for both files. A bare section reference resolves to whichever of the two files holds that
number.

## 7. Screening in the payment chain (B12)

### 7.1 Two regimes, not one

|                           | **Cross-border / correspondent**                                                   | **EU-internal, euro instant credit transfers**                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legal basis               | National sanctions law, correspondent expectations, FATF                           | Regulation (EU) 2024/886 (Instant Payments Regulation), inserting **Article 5d** into Regulation (EU) 260/2012                                                                                                                    |
| Model                     | Screen the transaction: parties, addresses, narrative, vessel and goods references | Screen your **own payment service users**                                                                                                                                                                                         |
| Frequency                 | Per message, in the payment path                                                   | **Immediately after the entry into force of any new targeted financial restrictive measure, and at least once every calendar day**                                                                                                |
| Per-transaction screening | Expected                                                                           | **Prohibited in addition**: the payer's and payee's PSPs "shall not verify whether the payer or the payee … are persons or entities subject to targeted financial restrictive measures in addition to" that periodic verification |
| Applies from              | —                                                                                  | 9 January 2025                                                                                                                                                                                                                    |

This is an inversion, and it is the reason B12 is an invariant rather than a preference. The
Regulation did not weaken sanctions control; it moved it off the millisecond path and onto the
counterparty book, where it can actually be done well. Note the practical caveat: DG FISMA's Q&A
confirms the Commission does not warrant its own consolidated list — the list you screen against is
your own governed reference data, with a version, a source and an ingestion time.

### 7.2 The broken design

```python
def send_instant(payment):
    if sanctions_api.check(payment.debtor, payment.creditor):   # network hop, 200–900ms, p99 3s
        return reject("sanctions")
    return rail.submit(payment)                                  # SLA: 10 seconds end to end
```

Every failure mode here is bad: the screening service times out and you either fail open (no
control) or fail the payment (SLA breach and a customer detriment); its latency distribution becomes
your rail's; a list update mid-flight makes two payments one second apart get different answers with
no record of which list version applied; and under Article 5d you are doing something the Regulation
tells you not to do.

### 7.3 The design that works

Four components, none of them in the payment path:

**1. A whole-book screening job that can finish fast.** It must screen every payment service user
against the current list in minutes, not hours — "immediately after entry into force" is not
satisfiable by an overnight batch. Size it against the whole customer population, not the delta, and
prove the runtime with a real rehearsal. Matching mechanics — normalisation, transliteration,
phonetic and edit-distance scoring, thresholds, alert generation — belong to
`finance-expert`'s `financial-crime-model-governance.md` and to the tooling covered in
`financial-crime-programme.md`; do not reimplement them here.

**2. An event trigger on list publication.** Ingestion of a new designation is an event that starts
a clock (B4): fetch, diff, version, screen the affected book, and record the elapsed time. The
metric a supervisor asks for is _time from designation entering force to completion of the book
screen_, with the distribution, not the mean.

**3. A local decision in the payment path.** The payment path reads a materialised per-party status
— clear, blocked, under review — that is local, in-memory or a single-digit-millisecond lookup, and
carries the **list version** that produced it. It makes no network call to a screening service.

```python
from dataclasses import dataclass
from datetime import datetime
from enum import Enum

class Status(Enum):
    CLEAR = "clear"; BLOCKED = "blocked"; UNDER_REVIEW = "under_review"; STALE = "stale"

@dataclass(frozen=True, slots=True)
class PartyStatus:
    party_id: str
    status: Status
    list_version: str          # e.g. "EU-CFSP-2026-08-31T14:02Z"
    screened_at: datetime

def decide(p: PartyStatus, now: datetime, max_age_s: int = 86_400) -> Status:
    """A status older than the mandated cadence is STALE — which is a control failure to
    escalate, never an implicit CLEAR."""
    if p.status is not Status.CLEAR:
        return p.status
    return Status.CLEAR if (now - p.screened_at).total_seconds() <= max_age_s else Status.STALE
```

**4. Evidence, at decision time.** Store the party status, the list version, and the decision against
the payment's UETR. When the regulator asks "what did you know when you released this payment on
14 March", the answer is a row, not a reconstruction (B1, B14).

Note what this does _not_ remove: for **cross-border** payments outside the Article 5d perimeter,
transaction screening of narrative fields, addresses and non-customer parties remains necessary, and
CPMI Brief 11's finding that firms are still screening ISO messages with MT-era rules bites hardest
there — a rule tuned to a 4×35 free-text block behaves differently against structured elements, both
in recall and in false positives. Re-tune against the structured message and evidence the re-tuning.

## 8. Instant payments from the bank's side

### 8.1 The SLA and what it forbids architecturally

Under the Instant Payments Regulation, an instant credit transfer must reach the payee's account
**within 10 seconds** of receipt, and the time of receipt is "the moment it has been received by the
payer's PSP, **regardless of the hour or calendar day**". Payers must be able to set their own daily
or per-transaction maxima.

Ten seconds end-to-end, 24/7/365, forbids:

- Any synchronous call whose p99 you do not control (§7.2).
- Batch posting. The ledger must accept a single posting, in a transaction, at 03:00 on a Sunday
  (M1, and see `core-banking.md` for the core-side consequence).
- Maintenance windows that stop the rail. Availability is per-rail and near-continuous; plan
  releases as rolling, and prove the rail survives one.
- End-of-day cycles that block posting. Your daily accrual (B10) and close must run _alongside_
  live traffic on a business-date model, not by quiescing the ledger.
- Human intervention anywhere on the happy path — including screening (§7) and including fraud
  review, which must be a scored decision with a pre-agreed threshold, not a queue.

### 8.2 24/7 traffic on a 22.5/5 settlement rail

Instant rails run continuously; the RTGS underneath does not. In the euro area TIPS settles in
central bank money continuously, but the **liquidity** that funds a TIPS position moves through T2,
which is closed from 18:00 CET Friday until Sunday evening's start of day, and closed on the six
TARGET holidays. Extended T2 hours are on the Eurosystem roadmap **with no date** — a May 2026 report
and a next market consultation expected in early 2027, with a first phase covering weekend and
holiday liquidity-transfer windows, auto-remuneration of excess TIPS liquidity, and rule-based
liquidity transfers. Plan on the current window.

The consequence is a real funding decision, made on Friday afternoon, about a stochastic weekend:

| Decision                                                       | Consequence                                                                                                                         |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Fund the instant position for the expected weekend net outflow | Ordinary cost of carry                                                                                                              |
| Fund for the _tail_                                            | Idle central bank balance across the weekend and a worse LCR/NSFR optics conversation                                               |
| Underfund                                                      | Payments queue or reject on a Saturday night, which is a Regulation breach and a customer-visible failure with no ops staff on site |

So: model the weekend net position as a distribution from your own history, per rail, per currency;
automate rule-based liquidity transfers where the rail supports them; alert on _projected_ depletion
time rather than on a balance threshold; and put the residual decision in front of a named treasury
owner every Friday with the numbers pre-computed (B7; `balance-sheet-alm.md`).

### 8.3 Verification of Payee: a new synchronous dependency in every channel

VoP is the one place where a synchronous hop is _mandatory_. It applies to credit transfers — not
only instant ones — in euro, and it must be offered free of charge.

| Aspect             | Rule                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roles              | **Requesting PSP** (payer side, initiates the check) and **Responding PSP** (payee side, answers). Every bank is both                                                                               |
| Routing            | Via the EPC Directory Service (**EDS**): mandatory to check the Responding PSP's scheme participation, and available for the API endpoint routing data                                              |
| Timing             | Immediately **before** the payer is offered the possibility to authorise                                                                                                                            |
| Response time      | Maximum **5 seconds**, "preferably 1 second or less" (VoP scheme rulebook)                                                                                                                          |
| Outcomes           | **Match** / **Close Match with the Name of the Payment Counterparty** / **No Match** / **Verification check not possible**                                                                          |
| Matching algorithm | **Not mandated** by the rulebook; deferred to the EPC _Recommendations for the Matching Processes_. Alternative unambiguous identifiers (LEI, VAT or fiscal number) may be used instead of the name |
| Payer override     | A discrepancy notification does not prevent authorisation. The payer may proceed                                                                                                                    |
| Liability          | A PSP that fails to perform the verification correctly must refund the payer without delay. A payer who proceeds despite the warning bears the loss                                                 |
| Bulk               | Non-consumer payers submitting multiple orders as a package may **opt out** of the service, and may opt back in                                                                                     |
| Scheme version     | EPC VoP Scheme Rulebook **v1.1, effective 20 September 2026 at 03:30:00.000 CET**, with API specifications v1.1.1 and API Security Framework v2.1                                                   |

Engineering notes that decide whether this works:

- **Every initiation channel** — mobile, web, branch, host-to-host file, open-banking PIS, the
  telephone desk — needs the request, the four outcomes rendered comprehensibly, and the override
  captured as evidence. A channel that silently skips VoP is the one that produces the refund
  liability.
- **The override is the liability boundary.** Store what was displayed, when, in which language, the
  outcome code, the name returned on a Close Match, and the payer's action, keyed to the payment.
  This is a B11 obligation with system-produced evidence, not a screenshot in a ticket.
- **As Responding PSP you have a 5-second SLA on a lookup against your own account book**, available
  whenever any European bank's customer is typing. That is a new, uncapped, externally-driven
  read load on your customer master. Capacity-plan it and rate-limit it: it is also an
  account-enumeration surface, and the rulebook's constraint that a Close Match returns only the name
  associated with the account in the request exists precisely for that reason.
- **Design the "verification not possible" path deliberately.** It will fire on timeouts, on
  non-participants, and during any EDS or counterparty incident. It must not become an implicit
  "match".
- **Standing orders**: the Regulation ties verification to the moment before authorisation, and for a
  standing order that authorisation happens once, at set-up. _I could not confirm from the
  Regulation text or from the VoP rulebook an explicit rule requiring re-verification of subsequent
  instalments_ — confirm against the current rulebook and your scheme's implementation guidance
  before designing the recurring-payment path.

### 8.4 Charge parity and irrevocability

Charges for an instant credit transfer must not exceed the charges for a corresponding non-instant
credit transfer. That kills the pricing lever that would otherwise manage instant volume — capacity
and liquidity planning must absorb demand you cannot price away.

Irrevocability changes the fraud model completely. There is no recall window to hide behind; a
fraudulent payment is a loss at second ten. The controls therefore move _before_ the payment:
behavioural and device signals at initiation, velocity and new-payee rules, per-customer limits the
customer sets, the VoP outcome as a fraud feature (a Close Match override is a strong signal), and a
mule-detection capability on the **inbound** side, since your account is somebody else's fraud loss.
`financial-crime-programme.md` owns the programme; the point here is architectural: the decision
budget is milliseconds and the decision is final.

## 9. Returns, recalls and investigations

Three different things that are constantly conflated:

| Concept                                | Message                                                                   | Who initiates             | Nature                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| **Return**                             | **pacs.004**                                                              | The receiving institution | A **new payment** back to the sender, with a reason code, because the original could not be applied |
| **Recall / cancellation request**      | **camt.056** (FIToFIPaymentCancellationRequest)                           | The sending institution   | A **request**. It creates no obligation to return the funds                                         |
| **Response to a cancellation request** | **camt.029** (ResolutionOfInvestigation)                                  | The receiving institution | Accepts or rejects, with a code. Acceptance is normally followed by a pacs.004                      |
| **Investigation / claim**              | **camt.110** (InvestigationRequest), **camt.111** (InvestigationResponse) | Either side               | A structured case, replacing MT 19x free-text queries under the CBPR+ roadmap                       |

**A recall is not a reversal.** Once a payment has settled with finality, the funds are the
beneficiary's. A camt.056 asks the beneficiary's bank to seek the beneficiary's consent, or to
return funds not yet applied. If your product promises customers that a payment "can be cancelled",
you have promised something the rails do not provide. Build the UI around "we will ask", with the
outcome distribution from your own data, and never optimistically re-credit the payer.

Scheme deadlines for recalls, returns and their reason codes (SEPA's DUPL/TECH/FRAD/AM09/AC03 family
and the Request for Recall by the Originator) are **rulebook reference data with an effective date**
(B2), and they change with every annual release. Do not embed them; look them up from a dated table
whose source is the current rulebook (see §"Where to check the current text").

**The SEPA Direct Debit R-transaction taxonomy** is the canonical example of why a single "failed"
status is insufficient — each type has a different initiator, deadline, and money movement:

| R-transaction                | Initiated by            | When                                                               | Effect                                    |
| ---------------------------- | ----------------------- | ------------------------------------------------------------------ | ----------------------------------------- |
| **Reject**                   | Debtor bank or CSM      | Before settlement                                                  | Never settles                             |
| **Refusal**                  | Debtor (via their bank) | Before settlement                                                  | Never settles                             |
| **Return**                   | Debtor bank             | After settlement, short window                                     | Funds returned                            |
| **Refund**                   | Debtor                  | After settlement, long window (unauthorised: substantially longer) | Funds returned, mandate dispute follows   |
| **Reversal**                 | Creditor                | After settlement                                                   | Creditor gives the money back voluntarily |
| **Revocation**               | Creditor                | Before submission deadline                                         | Instruction withdrawn                     |
| **Request for cancellation** | Creditor bank           | Before settlement                                                  | Instruction withdrawn                     |

Model these as **distinct transitions with their own postings** (M1, M14), not as a status field. A
refund reverses money _and_ opens a mandate-validity question; a reversal does not. Collapsing them
loses the evidence you need when the mandate is disputed.

**Tracking an investigation end to end** means, at minimum: a case keyed to the **UETR** (not to a
free-text reference), the full message chain both ways attached to the case, every deadline in the
case instrumented with a monitor that fires before it expires (B4), the customer-facing clock and its
evidence (B11), and a resolution posting that ties to the ledger. An investigation whose evidence is
an email thread cannot be produced to a supervisor, and cannot be aged.

## 10. Cut-offs, liquidity and the payment day

### 10.1 The cut-off calendar is reference data (B2)

A cut-off is a function of currency, payment type, rail, correspondent, channel, customer agreement,
and **date** — because holidays differ by currency and by centre, and because an MI can extend or
shift a day at four hours' notice (§3.4).

```python
from dataclasses import dataclass
from datetime import date, time
from zoneinfo import ZoneInfo

@dataclass(frozen=True, slots=True)
class CutOff:
    currency: str
    rail: str                 # "T2", "CHAPS", "FEDWIRE", "CHIPS", "TIPS", "CORR:<BIC>"
    payment_type: str         # "CUSTOMER", "INTERBANK", "LIQUIDITY_TRANSFER"
    local_time: time
    tz: str                   # "Europe/Berlin", "Europe/London", "America/New_York"
    effective_from: date
    effective_to: date | None
    source: str               # operating schedule URL or correspondent agreement reference
    owner: str

CUTOFFS: tuple[CutOff, ...] = (
    CutOff("EUR", "T2", "CUSTOMER",  time(17, 0), "Europe/Berlin", date(2023, 3, 20), None,
           "ECB TARGET operating schedule", "eur-payments-owner"),
    CutOff("EUR", "T2", "INTERBANK", time(18, 0), "Europe/Berlin", date(2023, 3, 20), None,
           "ECB TARGET operating schedule", "eur-payments-owner"),
    CutOff("GBP", "CHAPS", "CUSTOMER",  time(17, 40), "Europe/London", date(2023, 6, 19), None,
           "BoE CHAPS pages", "gbp-payments-owner"),
    CutOff("USD", "FEDWIRE", "CUSTOMER",  time(18, 45), "America/New_York", date(2025, 7, 14), None,
           "FRB Services operating hours", "usd-payments-owner"),
    CutOff("USD", "FEDWIRE", "INTERBANK", time(19, 0),  "America/New_York", date(2025, 7, 14), None,
           "FRB Services operating hours", "usd-payments-owner"),
)
```

Three properties this must have, all of which are usually missing:

- **An internal cut-off that is earlier than the external one**, by the measured p99 of your own
  processing (repair, screening decision, funding). Publishing the rail's cut-off to customers as
  your own is a promise you break on your worst day.
- **A calendar per currency and per centre**, not one holiday table. A USD payment on a UK bank
  holiday and a EUR payment on 26 December behave differently.
- **Overridability with an audit trail.** When an MI extends its day, someone must be able to shift
  the cut-off and have every dependent process — funding, customer messaging, batch scheduling —
  follow, with a record of who did it and why.

### 10.2 Queue management against available liquidity

Your outbound queue is the mirror of the MI's queue and needs the same discipline: release order by
obligation criticality (not FIFO, not by amount), a projected drain time against current and
expected liquidity, and an explicit hold-versus-release decision when liquidity is tight. Releasing
everything and letting the RTGS queue absorb it looks the same until a counterparty limit or a
throughput obligation bites — CHAPS, for example, imposes throughput expectations across the day so
that participants cannot simply hoard liquidity until the afternoon.

### 10.3 Prefunding, weekends and holidays

Prefunded rails (instant schemes, CHIPS-style hybrids, many domestic schemes) convert credit risk
into a liquidity cost you must carry through every non-settlement period. The prefunding decision is
therefore a _forecast_ problem over the weekend/holiday distribution (§8.2), and its inputs — your
own history, the calendar, the rail's top-up mechanics and their availability out of hours — are the
same reference data as the cut-off calendar. A rail whose top-up requires a T2 liquidity transfer
cannot be topped up on Saturday; know which of yours are in that class before Friday.

### 10.4 Intraday position tracking (B7)

The position that matters is **per legal entity, per currency, per settlement system, at intraday
granularity**, and it must be _live_, not reconstructed. Minimum event set: opening balance, each
settled debit and credit with its MI timestamp, each queued item with its priority, each reservation
and limit, each incoming expectation with its expected time, and each liquidity transfer.

```sql
-- Intraday liquidity usage and headroom, the shape BCBS 248 presumes you can produce.
WITH movements AS (
  SELECT entity_id, currency, system_id, event_ts,
         SUM(signed_amount_minor) OVER (
           PARTITION BY entity_id, currency, system_id, business_date
           ORDER BY event_ts, event_seq
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_minor
  FROM settlement_event
  WHERE business_date = :business_date          -- the MI's business date, not wall-clock (§3.4)
)
SELECT entity_id, currency, system_id,
       MIN(running_minor) AS max_negative_net_position_minor,   -- daily max intraday usage
       MAX(running_minor) AS max_positive_net_position_minor,
       MIN(running_minor) FILTER (WHERE event_ts < :cutoff_ts) AS pre_cutoff_trough_minor
FROM movements
GROUP BY entity_id, currency, system_id;
```

Alert on **projected time-to-depletion** given the queue and known expectations, not on a static
threshold. A balance of zero with nothing queued is fine; a balance of 200m with 600m queued
twenty minutes before cut-off is an incident that has not happened yet.

## 11. Security and integrity

### 11.1 SWIFT Customer Security Programme

The CSP imposes an annual cycle rather than a one-off certification, and the cycle is the part to
build to: SWIFT publishes an updated **Customer Security Controls Framework (CSCF)** each year,
users self-attest on **KYC-SA** against the applicable version within an annual attestation window
running to the end of the calendar year, an **independent assessment** (internal second or third
line of defence, or an external assessor) must be completed **before** the attestation is submitted,
and the applicable control set depends on your **architecture type** (A1–A4, B) — so an architecture
change can change your obligations without any control changing.

For the 2026 framework the widely-reported figures are 32 controls with 26 mandatory and 6 advisory,
an attestation window from July to **31 December 2026**, and control **2.4 (back-office data flow
security)** moving from advisory to mandatory — a change that can also reclassify an architecture to
A4. **I could not verify these figures against the CSCF document itself, which is behind
swift.com's login**; treat the counts and the 2.4 change as needing confirmation from the published
CSCF before you build the control matrix from them. What does not need re-verification is the
architecture: the control set is version-dated reference data (B2), the architecture-type
determination is an input to it, and the attestation deadline is a clock that needs a monitor firing
well before December (B4).

### 11.2 Institution-level payment fraud controls

| Control                                 | What it must actually do                                                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Four-eyes on high-value outbound**    | Two _different_ authenticated humans on different credentials, with the threshold as dated reference data per currency and channel, and an enforced separation between the person who creates a beneficiary and the person who pays it (M11) |
| **Beneficiary allow-lists**             | A change to the list is itself a four-eyes, cooling-off-protected event. The attack is not the payment; it is the quiet addition of a beneficiary weeks earlier                                                                              |
| **Anomaly detection on outbound flows** | Baselines per corridor, per counterparty, per hour of day, per operator. Alert on _new_ combinations: a first-ever corridor, an out-of-hours release, a value far outside the entity's distribution, a burst after a long quiet period       |
| **Message-level integrity**             | Independent verification that what the payment engine emitted equals what the messaging interface sent (the §5.2 fingerprint applies here too), and reconciliation of emitted messages against the confirmations and statements received     |
| **Segregation of the messaging estate** | The SWIFT interface, its jump host and its operators are a separate security zone from the general corporate network, with independent logging shipped somewhere the operators of that zone cannot alter                                     |

### 11.3 The known SWIFT-related heists, stated as controls

Every publicly documented large messaging fraud combined the same elements. State them as
requirements, not as anecdotes:

1. **The confirmation channel was compromised together with the instruction channel.** Local printer
   and reconciliation output were manipulated so the fraudulent payments were invisible on the bank's
   own reports. → _Reconcile from an independent source, out of band from the messaging estate, and
   alert on absence of expected output as loudly as on unexpected output._
2. **The attack was timed to a weekend and to a cross-border holiday mismatch.** → _Detection cannot
   depend on staffed hours; out-of-hours activity is a first-class alerting dimension, and your
   nostro reconciliation must run on the days your correspondents' do not._
3. **Operator credentials were used, not exploits.** → _Privileged access to the payment estate is
   time-bound, individually attributed, and independently monitored; shared operator accounts are a
   finding._
4. **The beneficiary details were plausible and pre-positioned.** → _Beneficiary changes and
   first-use of a beneficiary are the highest-signal events you have; they justify friction._
5. **Funds were recovered only where a downstream bank noticed a data anomaly.** → _Your inbound
   controls protect other institutions, and theirs protect you. A payment whose narrative, amount and
   corridor are jointly improbable deserves a hold even when every field validates._

## 12. Testing and observability

### 12.1 Conformance and certification

| Layer                | Test                                                                                                 | Evidence produced                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Schema               | Message validates against the ISO 20022 XSD                                                          | Necessary; proves almost nothing                   |
| Usage guideline      | Message validates against the **destination's** guideline version (CBPR+, HVPS+, T2, CHAPS, Fedwire) | The layer that actually rejects you (§4.4)         |
| Content              | Field-level continuity and truncation checks (§5.2) across every hop                                 | B13 compliance                                     |
| Scheme certification | The rail's own certification suite, in its sandbox, against the release you will run                 | A pass certificate with a version and a date       |
| Behaviour            | Returns, cancellations, investigations, timeouts and duplicate handling, all exercised               | The half of the estate nobody tests until it fires |

`scripts/iso20022_lint.py` mechanises the second and third layers — the usage-guideline overlay and
the content checks: BIC and IBAN structure and checksums, LEI
format and check digits, amount and currency consistency, character-set violations, structured versus
unstructured address completeness, missing or non-propagated end-to-end identifiers, silent
truncation risks at translation boundaries, and the guideline overlay you name. It is **not** an XSD
validator — it loads no schemas and says nothing about cardinality, element order or type facets, so
the first layer still needs a real schema validator — and it is not a scheme-certification tool, so a
clean run is not a prediction that the destination will accept the message. It says so itself, in the
human report and in the `scope_note` of its JSON. Run it on outbound
traffic in CI **and** as a sampling monitor in production — the production run is what catches a
correspondent's change to their in-flow translation preferences.

```
python3 scripts/iso20022_lint.py outbound/ --json --fail-on error
python3 scripts/iso20022_lint.py pacs008.xml --profile cbpr --fail-on warn
python3 scripts/iso20022_lint.py --list-checks
```

### 12.2 Replaying a settlement day

The test that finds what unit tests cannot: take a recorded production day — every inbound and
outbound message with its timestamp, every liquidity transfer, the MI's queue and settlement events —
and replay it against a candidate release at the original rate. What you are looking for is not
"does it produce the same output" but:

- Does the **end-of-day position** reconcile to the recorded one, per entity, per currency, per
  system?
- Does the **STP rate** move, and which rule caused the change?
- Does anything take longer such that it would now cross a cut-off?
- Under a compressed replay (2× rate, or the busiest hour repeated), where does the queue stop
  draining — and is that point above or below your worst recorded day?

Then replay a **bad** day: the MI unavailable for four hours mid-session, a correspondent's statement
arriving twelve hours late, a duplicate file, and a cut-off shifted by two hours. A cutover or a
release that has not been measured against arrival rate and drain rate is being planned by hope
(B17; `resilience-and-operations.md` for the impact-tolerance framing).

### 12.3 The metric set

| Metric                                                     | Dimensions                                  | Suggested alert                                                                        |
| ---------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| **STP rate**                                               | Corridor, channel, destination, currency    | Absolute below the per-corridor SLO; **and** a fall of >2 percentage points day on day |
| **Repair queue depth**                                     | Cause, currency                             | Depth exceeding measured drain capacity before the next cut-off                        |
| **Repair queue age**                                       | p50/p95, oldest item                        | Any item older than the time remaining to its payment's cut-off                        |
| **Reject rate by reason**                                  | Reason code, destination, guideline version | Any _new_ reason code appearing at all; any reason exceeding its trailing 30-day p95   |
| **Validation failure rate**                                | Schema versus usage rule, destination       | Any non-zero schema failure; usage-rule failures trending up                           |
| **Reference continuity rate** (UETR survival across hops)  | Hop, destination                            | Below 100% — this is a correctness metric, not a quality one (B13)                     |
| **Truncation events**                                      | Field, hop, destination                     | Any occurrence, with the field and lost-suffix length                                  |
| **Settlement lag**                                         | Rail, p50/p95/p99, acceptance→finality      | p99 above the rail's expected distribution; any unbounded tail                         |
| **Unmatched nostro value and age**                         | Nostro, currency, ageing bucket             | Value in the >5-day bucket above threshold; any item entering >30 days                 |
| **Auto-match rate by rule**                                | Nostro, rule name                           | Last-resort rule (`amt_date_ccy`) above a declared share of matches                    |
| **Cut-off misses**                                         | Rail, currency, cause                       | Any occurrence; each one gets a root cause, not a count                                |
| **Time from designation in force to book screen complete** | List source                                 | Above the mandated cadence (B12)                                                       |
| **VoP response time as Responding PSP**                    | p95/p99                                     | p99 approaching 5 seconds; any sustained "verification not possible" rate              |
| **Instant rail availability**                              | Rail                                        | Any planned or unplanned unavailability, since the obligation is continuous            |
| **MTTD / MTTR**                                            | Incident class                              | Per your impact tolerances (B16)                                                       |

Every one of these is per legal entity and per currency, or it hides the problem it exists to find.
