# Payments and messaging from the bank's side

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

A bank does not "send a payment". It accepts an instruction, chooses among structurally different
settlement paths, incurs a credit or liquidity exposure that runs from acceptance until finality on
the chosen path, and emits a message whose content it remains answerable for after three other
institutions have rewritten it. The merchant and PSP view — authorisation, capture, chargebacks,
scheme fees, reversal windows — belongs to `finance-expert`'s `payments.md`, and the
generic matching mechanics behind every reconciliation named here belong to
`finance-expert`'s `reconciliation-close.md` (M8, M9). This file is the institution's seat.

## 1. The shapes a payment can take, and the exposure in each

The first design question is never "which API" — it is **who settles, in what money, and when does
the obligation become irrevocable**. Everything downstream (limits, liquidity, reconciliation,
fraud) is a consequence of that answer.

| Shape                                                | Settlement                                                                                                                         | Finality                                                                                                                              | The bank's exposure until finality                                                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **On-us**                                            | Internal ledger transfer between two accounts on your own books                                                                    | At posting, subject to your own reversal rules                                                                                        | None external. Risk is ledger correctness and posting-order (M1, M13), not settlement                                                                                                                                      |
| **Intra-group**                                      | Inter-company account between two legal entities, settled later in central bank money or netted                                    | At the intercompany posting _for the customer_; the entities settle separately                                                        | Intragroup credit exposure and, for a large-exposures and resolution population, a reported one. Never "free" (see `capital-and-regulation.md`)                                                                            |
| **Via a scheme** (SEPA SCT/SCT Inst, Bacs, ACH, FPS) | Scheme clears; settlement in central bank money at scheme cycles or continuously                                                   | Scheme rulebook defines it — usually at settlement, not at message acceptance                                                         | Exposure to the scheme's settlement cycle and to other participants where there is a loss-sharing arrangement; prefunded rails convert it into a liquidity cost                                                            |
| **Via a correspondent, serial**                      | Each bank in the chain debits/credits its account with the next                                                                    | Bilaterally, hop by hop, as each account entry is made irrevocable                                                                    | Full principal against your correspondent from the moment you instruct until you see the entry. Also _duration_ risk: the chain is only as fast as its slowest hop                                                         |
| **Via a correspondent, cover** (pacs.009 COV)        | The customer instruction (pacs.008) goes direct to the beneficiary bank; the funds move separately through the correspondent chain | Two independent finality events that must both occur                                                                                  | The beneficiary bank may credit against a pacs.008 whose cover has not arrived. If you are that bank, you have unsecured exposure to the sender; if you are the sender, you have a settlement obligation you cannot recall |
| **Via a market infrastructure (RTGS)**               | Central bank money, gross, one by one                                                                                              | At the moment the MI books it — legally protected finality (Settlement Finality Directive in the EU, Regulation J / UCC 4A in the US) | Liquidity, not credit: you need the balance at the moment the MI tries to settle. Queued ≠ settled                                                                                                                         |
| **Via a hybrid MI** (CHIPS, EURO1)                   | Continuous bilateral/multilateral offsetting against a prefunded or capped position                                                | At the offsetting event; unsettled residuals go to an end-of-day process                                                              | Intraday position against the netting pool, plus the tail risk of an unsettled residual at close                                                                                                                           |
| **Instant rail** (SCT Inst, FedNow, RTP, FPS)        | Real-time, usually against prefunded balances at the central bank                                                                  | Within seconds, and **irrevocable** — no return path except a new payment                                                             | Prefunding drag 24/7, and fraud loss with no recall                                                                                                                                                                        |

Two consequences engineers get wrong:

**Accepted is not settled.** An instruction accepted into your outbound queue is a liability you have
recognised and an asset you have not yet delivered. Model the interval explicitly rather than
letting it live in a status enum nobody times.

```python
from dataclasses import dataclass
from datetime import datetime, date
from decimal import Decimal
from enum import Enum

class Path(Enum):
    ON_US = "on_us"; SCHEME = "scheme"; SERIAL = "serial"
    COVER = "cover"; RTGS = "rtgs"; HYBRID_MI = "hybrid_mi"; INSTANT = "instant"

@dataclass(frozen=True, slots=True)
class Leg:
    """One settlement obligation on one path, in one currency, against one counterparty."""
    uetr: str
    path: Path
    currency: str                 # ISO 4217; never mix without an explicit conversion (M4)
    amount_minor: int             # minor units only (M4)
    accepted_at: datetime         # when we became obliged to the customer
    settles_against: str | None   # BIC of correspondent / MI participant id, None for on-us
    value_date: date
    finality_at: datetime | None = None

    def exposure_seconds(self, now: datetime) -> int:
        """Open exposure window. A path whose p99 here is unbounded has no operable limit."""
        end = self.finality_at or now
        return int((end - self.accepted_at).total_seconds())

    def is_credit_exposure(self) -> bool:
        # RTGS and on-us consume liquidity, not counterparty credit lines.
        return self.path in (Path.SERIAL, Path.COVER, Path.HYBRID_MI, Path.SCHEME)
```

**Serial versus cover is a correctness decision, not a routing preference.** In a serial chain, the
customer data travels with the money and is degraded by every intermediary that rewrites it. In a
cover arrangement, the customer data travels once, direct, and the money travels separately — which
is better for data fidelity (B13) and worse for reconciliation, because you now have two message
flows to tie together and two ways to be half-done. If you send pacs.009 COV, the pacs.008 you sent
direct and the cover you sent through the correspondent **must** carry the same UETR; if they do not,
the beneficiary bank cannot match them and will either hold the credit or credit uncovered.

The failure mode worth naming: a beneficiary bank that credits on receipt of pacs.008 without
waiting for cover has made an unsecured, uncommitted intraday advance to a correspondent. That is a
credit decision. It belongs in a limit framework with a named owner, not in a payments engine
default.

## 2. Correspondent banking, nostro and vostro

This is the section most engineers have never seen, and the one that generates the most operational
loss per line of code.

### 2.1 The account structure

To settle in a currency where you have no central bank account, you hold an account with a bank that
does. That account, seen from your books, is a **nostro** ("our account with you"). The same account
seen from theirs is a **vostro**/**loro** ("your account with us"). It is _one_ account with _two_
representations, and they are not copies of each other — they are two accounting entities that
should converge.

| Object                      | Whose books                            | What it is                                        | Updated by                                                         |
| --------------------------- | -------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| **Nostro (mirror) account** | Yours                                  | An asset: your claim on the correspondent         | _Your_ postings, when you instruct or expect a movement            |
| **Nostro statement**        | Theirs, sent to you                    | The correspondent's record of that same account   | Their postings, on their business day and their value-dating rules |
| **Vostro account**          | Theirs                                 | A liability: what they owe you                    | Their postings                                                     |
| **Vostro mirror**           | Yours, where you are the correspondent | Your record of a customer bank's account with you | Your postings                                                      |

The mirror exists because you must be able to state your own position in that currency **before**
the correspondent tells you what it is (B1). A bank that only knows its foreign-currency cash
position from the incoming statement is reporting yesterday's liquidity and cannot manage a cut-off.

### 2.2 Why nostro reconciliation is not ordinary reconciliation

Ordinary two-way reconciliation compares your record of an event with someone else's record of the
same event. Nostro reconciliation compares **three** things, and the third is what makes it hard:

1. Your mirror entry — what you _booked_.
2. The correspondent's statement entry — what they _booked_.
3. Your expectation — what you _instructed and have not yet seen_, including the entries you expect
   to receive because someone else instructed a payment towards you.

The third stream has no counterpart on the other side until it arrives. So a nostro break is not
only "the two sides disagree"; it is also "we are waiting, and we cannot yet tell whether waiting is
normal or whether something is lost". The generic matching mechanics — tolerance, keys, break
ownership, the scheduled job (M9) — are in
`finance-expert`'s `reconciliation-close.md`. What follows is what is specific to a nostro.

**Value date is not entry date.** A statement line carries a booking/entry date (when the
correspondent posted it) and a value date (the date from which it earns or costs interest and from
which it counts for your cash position). They differ routinely — backvalue corrections, weekend
value, holiday roll conventions. Reconciling on entry date gives you a clean reconciliation and a
wrong cash position; reconciling on value date gives you a correct position and breaks against a
statement that is ordered by entry. **Reconcile on both, separately, and reconcile them to each
other.** A backvalued entry is an interest-compensation event with a claim attached, not a
formatting difference.

**Expected credit versus actual credit.** An expectation is created by a message you or a
counterparty sent (a pacs.008 whose cover you are awaiting, an FX leg, a coupon). It has an expected
value date, an expected amount, and a decay: after some path-specific number of hours it is no
longer "in flight" but "missing". Modelling it as a nullable field on the payment record loses the
ageing; model it as its own object with a state machine.

Broken design, seen in production more often than not:

```sql
-- BROKEN: match on amount + date, take the first hit.
UPDATE stmt_line s
SET matched_mirror_id = (
  SELECT m.id FROM mirror_entry m
  WHERE m.amount_minor = s.amount_minor
    AND m.value_date   = s.value_date
    AND m.nostro_id    = s.nostro_id
    AND m.matched      = false
  LIMIT 1)                        -- non-deterministic; two 1,000,000.00 EUR items swap identities
WHERE s.matched_mirror_id IS NULL;
```

Two same-amount, same-date items match each other's counterparties. The reconciliation is green, the
two payments are attributed to the wrong customers, and the error only surfaces when one of them is
queried — typically weeks later, when the correspondent's evidence has rolled off.

The fix: match on the **reference that survived the hops**, in a declared order, and record which
rule fired.

```python
from decimal import Decimal
from typing import Iterable, Sequence

MATCH_RULES: Sequence[tuple[str, tuple[str, ...]]] = (
    ("uetr",        ("nostro_id", "uetr")),                          # exact, auditable
    ("e2e_ref",     ("nostro_id", "end_to_end_id", "value_date")),
    ("instr_ref",   ("nostro_id", "instruction_id", "amount_minor")),
    ("amt_date_ccy",("nostro_id", "amount_minor", "value_date", "currency")),  # last resort
)

def match_key(row: dict, fields: tuple[str, ...]) -> tuple | None:
    vals = tuple(row.get(f) for f in fields)
    return vals if all(v is not None for v in vals) else None

def reconcile(stmt: Iterable[dict], mirror: Iterable[dict]) -> list[dict]:
    """Returns one decision per statement line, naming the rule that fired.
    A match produced by the last-resort rule is a *candidate*, never an auto-match:
    it must be unique across the whole open population or it is a break."""
    open_mirror = list(mirror)
    out: list[dict] = []
    for line in stmt:
        decision = {"stmt_id": line["id"], "rule": None, "mirror_id": None, "status": "break"}
        for rule_name, fields in MATCH_RULES:
            key = match_key(line, fields)
            if key is None:
                continue
            hits = [m for m in open_mirror if match_key(m, fields) == key]
            if len(hits) == 1:
                decision |= {"rule": rule_name, "mirror_id": hits[0]["id"],
                             "status": "matched" if rule_name != "amt_date_ccy" else "candidate"}
                open_mirror.remove(hits[0])
                break
            if len(hits) > 1:
                decision |= {"rule": rule_name, "status": "ambiguous"}
                break                     # never guess; ambiguity is a break with a reason
        out.append(decision)
    return out
```

The rule name is not decoration. An institution whose auto-match rate is 98% on `amt_date_ccy` and
2% on `uetr` has no reconciliation — it has a coincidence detector. Report the rate **by rule**.

### 2.3 Unmatched items and their ageing

Unmatched items are not a queue; they are an inventory with a cost and a distribution.

| Bucket           | Interpretation                   | Required action                                                                                               |
| ---------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| < 1 business day | In-flight; normal for most paths | None; excluded from the break count only if the path's expected latency covers it                             |
| 1–5 days         | Genuine exception                | Owned break with a named investigator and an opened case                                                      |
| 5–30 days        | Probable loss of funds control   | Formal investigation to the correspondent (camt.110 / camt.111 — see §9); escalation                          |
| 30–90 days       | Provisioning candidate           | Impairment assessment on the receivable; disclose in the operational-loss dataset if the cause is operational |
| > 90 days        | Control failure, not an item     | Root cause and a control change; a supervisor will ask why the population exists at all                       |

Report unmatched by **value and age**, per nostro, per currency — never as a count. A hundred small
breaks and one 40m break are different institutions. Ageing runs on value date, so a backvalued
correction can move an item into an older bucket retrospectively; that is correct behaviour and your
dashboards must not "fix" it.

### 2.4 Cut-off times and what missing one costs

Each nostro has a **cut-off** per currency and per payment type — the local time by which the
correspondent must receive your instruction to give it same-day value. Miss it and one of three
things happens, in ascending cost:

1. The correspondent applies next-day value. You are short in that currency today and long
   tomorrow; you fund the gap overnight at the rate you can get late in the day (which is not the
   rate in your treasury model).
2. The correspondent processes it "best efforts" and you find out at their end of day whether it
   settled. You must hold liquidity against both outcomes.
3. The payment fails and your customer's obligation — a margin call, a bond coupon, a property
   completion — is missed. That is a conduct and reputational event with a claim attached, not a
   payments incident.

The cut-off is therefore **liquidity reference data with an owner** (B2), not a value in a routing
table. See §10 for its shape and §10.4 for the intraday consequence.

### 2.5 De-risking and relationship concentration

The correspondent network has been shrinking for a decade: the constraint on a currency is often
that only two or three banks will hold your nostro at an acceptable price, and one of them may exit
with 90 days' notice for reasons entirely about their own risk appetite. Treat this as a third-party
concentration exposure, not a procurement matter (B15; `resilience-and-operations.md`):

- Inventory nostros by currency with the **share of value settled** through each. A currency with a
  single viable correspondent is a single point of failure for every product denominated in it.
- Hold a tested alternative for each material currency. "Tested" means you have actually settled
  value through it, not that an account exists.
- Know the exit mechanics: notice period, balance repatriation route, the treatment of in-flight
  items at closure, and how long the statement archive remains retrievable (B1).
- Price the relationship honestly. A correspondent's compliance cost per payment on a low-value
  corridor is the reason the corridor disappears; a bank that cannot answer an RFI in days will lose
  the relationship regardless of the commercial terms.

## 3. RTGS and market infrastructures

### 3.1 The four you will meet

|                   | **T2** (EUR)                                                                                                                    | **Fedwire Funds** (USD)                                                                             | **CHAPS** (GBP)                                           | **CHIPS** (USD)                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- |
| Operator          | Eurosystem                                                                                                                      | Federal Reserve                                                                                     | Bank of England                                           | The Clearing House                                               |
| Model             | RTGS, central bank money                                                                                                        | RTGS, central bank money                                                                            | RTGS, central bank money                                  | Hybrid, prefunded, continuous offsetting                         |
| Window            | 22.5h × 5 days; RTS II (all payment types) **02:30–18:00 CET**; RTS I 19:30–02:30 for ancillary systems and liquidity transfers | Opens **21:00 ET previous calendar day**, closes **19:00 ET**                                       | **06:00–18:00** London                                    | ~21-hour processing window                                       |
| Cut-offs          | Customer payments **17:00 CET**; interbank and liquidity transfers **18:00 CET**; end of day **18:45**                          | Customer transfers **18:45 ET**; bank transfers **19:00 ET**; tax and special accounts **17:00 ET** | Customer payments **17:40**; bank-to-bank close **18:00** | Continuous; unsettled residuals go to end-of-day                 |
| Closing days      | Weekends plus 6: 1 Jan, Good Friday, Easter Monday, 1 May, 25 and 26 Dec (255 operating days in 2025)                           | Weekends and US federal holidays                                                                    | Weekends and England & Wales bank holidays                | US banking days                                                  |
| Scale             | 431,067 payments / €1,932.8bn average day (2025)                                                                                | > $4.7trn average day                                                                               | —                                                         | > 630,000 payments / > $2trn a day, 43 direct participants       |
| Liquidity feature | Priorities, reservations, limits, optimisation algorithms                                                                       | Daylight overdraft against net debit caps and collateral                                            | Throughput obligations across the day                     | ~26:1 liquidity efficiency; 95% of payments final within seconds |

### 3.2 Queueing, gridlock and dedicated liquidity

An RTGS does not fail a payment for want of funds — it **queues** it. That is the whole design, and
it is why "the payment was sent" is not a settlement state.

T2 exposes the mechanism directly: three priority classes (urgent, high, normal); _reservations_
that ring-fence part of the balance for urgent and high-priority traffic; bilateral and multilateral
_limits_ that cap what a participant will let flow to a specific counterparty; and a set of
optimisation algorithms that run over the queue — partial optimisation, multiple optimisation
(maximum settled volume for minimum liquidity), a variant for simultaneous multilateral settlement
of ancillary systems, and one that settles ancillary-system transfers from dedicated liquidity on
sub-accounts. Gridlock — everyone waiting for an incoming payment before releasing an outgoing one —
is resolved by these offsetting algorithms, not by anyone's operations desk.

Engineering consequences that are routinely missed:

- **A reservation is liquidity you cannot use for normal payments.** If treasury reserves for
  urgent traffic and the payment factory tags everything urgent, the reservation is defeated. Tag
  priority from the _obligation_, not from customer preference, and audit the distribution.
- **A limit against a counterparty produces a queued payment that looks identical to an unfunded
  one.** Distinguish "queued for liquidity" from "queued behind a limit" in your own state model,
  because the remedies differ (fund versus raise the limit versus reroute).
- **Queue position is a live metric.** The last thirty minutes before a cut-off is when a queue
  either drains or becomes tomorrow's problem; a system that only reports settled/unsettled at end
  of day discovers this too late to act.

### 3.3 Intraday liquidity as a measured thing (BCBS 248)

BCBS 248, _Monitoring tools for intraday liquidity management_ (BCBS, **11 April 2013**,
implementation from 1 January 2015, monthly reporting to the supervisor), defines **seven**
quantitative monitoring tools and a set of stress scenarios. It is a monitoring framework, not a
capital or liquidity requirement, and it has not been recalibrated since. What matters
architecturally is what it presumes you can produce: your **daily maximum intraday liquidity usage,
your available intraday liquidity at the start of the day, total payments sent and received, and
time-stamped throughput** — per currency, per settlement system, per legal entity (B7). If those
series are reconstructed monthly from a batch extract, you have a reporting artifact and no
management capability. Build them as a live position (§10.4). The ECB's _Sound practices for
intraday liquidity risk management_ (2024) is the current supervisory expectation layer over the
same data; see `balance-sheet-alm.md` for how it ties to LCR, collateral and the funding plan.

### 3.4 When an MI is unavailable for hours

The reference case is the **TARGET Services incident of 27 February 2025**, documented by the ECB in
November 2025. T2 was unavailable for approximately **10 hours** and T2S for approximately **8**.
Root cause: the _simultaneous_ failure of two redundant Ethernet ports on a storage control unit —
a combination the report describes as unprecedented across comparable vendor-supported installations
— which defeated the automatic isolation of the faulty component. The first diagnosis was a database
malfunction; because a software fault replicates to the secondary site, failover was judged
inadvisable, and the true hardware cause was only found after the investigation widened. Additional
consistency and integrity checks were then required before resumption, taking recovery well beyond
the one-hour RTO. Contingency (**ECONS II**) was activated at 11:49 and processed 146 items — 25
liquidity transfers and 121 payments, of which 94 settled, 25 failed for insufficient liquidity and
2 were rejected — closing at 19:02. T2 eventually closed at about **01:12 on 28 February** and T2S
at 00:45. The post-incident report carries **20 follow-up actions**.

Read as engineering requirements rather than as a story:

| Observation                                                       | Requirement it creates                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contingency processed 146 payments out of a day of 431,067        | Your contingency path is for **critical** payments only. Decide _now_, as reference data with an owner, which payments qualify — CLS pay-ins, margin calls, other MIs' settlement, payments whose failure is a customer-detriment event — and be able to produce that list in minutes          |
| 25 of 121 contingency payments failed for insufficient liquidity  | Contingency runs on a different liquidity basis from normal operation. If your treasury cannot state its position _inside contingency_, it cannot use it                                                                                                                                       |
| Closure at 01:12 rather than 18:45                                | Every downstream process keyed to "end of day" must tolerate an end of day that arrives seven hours late, out of order, and after your own general-ledger close window. Accrual (B10), position keeping and reporting must be driven by the **business date the MI stamps**, not by wall-clock |
| Recovery blocked by ambiguity between software and hardware fault | Your own runbooks must have an explicit decision rule for when failover is safe, and it must be exercised. "Escalate to the vendor" is not a rule                                                                                                                                              |
| The MI extended the day rather than dropping traffic              | Your cut-offs are dependent variables. A shifted MI cut-off must propagate automatically to customer cut-offs, correspondent instructions and the funding plan, or you will meet the MI's extension with your own batch already closed                                                         |

Design contingency as a **path you exercise**, not a document: a periodic live test that submits a
real critical payment through the contingency channel, times it, and records who was able to
authorise it. Untested contingency is scored as absent by any competent examiner (B16).

## 4. ISO 20022 in production, after the migration

The migration is over. What remains is a live standards estate with moving deadlines, and — for the
first time — a **fee** attached to being late.

### 4.1 End of coexistence: what actually happened

Cross-border MT/MX coexistence ended **22 November 2025**.

| Message                                            | Status after 22 Nov 2025                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| MT 102, 102 STP, 103 REMIT, 201, 203               | Removed from the network; **immediately NAK'd**                                                                                 |
| MT 103, 103 STP, 200, 202, 202 COV, 205, 205 COV   | Subject to SWIFT **contingency processing** (sender side) and **in-flow translation** (receiver side, per receiver preferences) |
| Both of the above services                         | **Chargeable from 1 January 2026**                                                                                              |
| Market-infrastructure closed user groups (MI-CUGs) | May continue to exchange MTs, including MT 103 and MT 202, **within the CUG**                                                   |
| SCORE FIN (corporate-to-bank)                      | May continue to exchange MTs                                                                                                    |

So "we still send MT" is now a line item. Every channel that emits MT — a legacy corporate host-to-
host feed, an acquired subsidiary's payment engine, a disaster-recovery path, a vendor adapter
nobody owns — is generating per-message charges _and_ a data-quality liability. Inventory the
emitters, attribute the charge to the owning product, and put the number in front of whoever funds
the remediation. That is the most effective architecture argument available in 2026.

Beyond payment instructions, SWIFT's CBPR+ roadmap (published June 2026) puts **cash reporting** on
a later track — MT 940/950 → camt.053, MT 942/941 → camt.052, MT 900/910 → camt.054, MT 920 →
camt.060 — with receipt of the ISO messages mandatory around November 2027 and end of coexistence
planned for SR 2028; and **exceptions and investigations** moving to camt.110/camt.111 with MT
195/295/196/296 end-of-life. Those dates were published _before_ the August 2026 payments deferral
and should be re-confirmed against SWIFT's next roadmap update before you plan to them.

### 4.2 The structured-address deadline: the correction that matters

**The November 2026 structured-address deadline no longer exists.**

| Body                | What happened                                                                                                      | Current state                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SWIFT**           | On **27 August 2026** accepted a community request and deferred the **payments** changes of Standards Release 2026 | **No replacement date.** SWIFT said it would consult banks, central banks and PMIs and give an update "by December at the latest". **SR2025 remains the operative payments release.** Non-payments SR2026 (securities, T+1 support) decoupled and proceeding to a **Q1 2027** go-live |
| **Federal Reserve** | Same day, rescheduled the Fedwire Funds Service November 2026 release                                              | Moved to **November 2027**; scope (including removal of the unstructured postal address format) to be detailed "this fall"                                                                                                                                                            |
| **Bank of England** | Same day, deferred the November 2026 RTGS standards release **in its entirety**                                    | Expectation of a shift to November 2027, **subject to confirmation**                                                                                                                                                                                                                  |

The readiness data behind it, from SWIFT's own tracking for April 2026: **61.2%** of payments still
carried an unstructured Debtor postal address and **62.9%** unstructured Creditor information — while
more than 98% of payment instructions are now sent in ISO 20022 format. Format migration succeeded;
_content_ migration did not.

A live hazard: SWIFT's public "call to action" page still carries the pre-deferral text ("After 14
November 2026, unstructured addresses will be removed… no Swift contingency measure") alongside the
August 2026 deferral statement. **Do not plan from a rendered web page.** Take the release date from
the Standards Release announcement itself, record it as dated reference data with a named owner
(B2), and put a monitor on the announcement page that fires on change (B4).

### 4.3 CHAPS, and why "ISO 20022" is not one deadline

The Bank of England's CHAPS enhanced-data mandates are separate from SWIFT's release calendar and
have their own history of movement:

| Requirement                                                                                      | Status                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Purpose codes for all payments **between financial institutions**, and for property transactions | Mandatory since **May 2025**                                                                                     |
| LEIs for all payments **between financial institutions**                                         | Mandatory since **May 2025**                                                                                     |
| Purpose codes for **all** CHAPS payments                                                         | Mandated for **November 2027**                                                                                   |
| LEIs on **pacs.004** returns and **pacs.009 COV** between FIs                                    | Mandated for **November 2027**                                                                                   |
| **Structured remittance data**                                                                   | **Rescinded.** As of July 2026 the Bank will not mandate it from November 2026 and has published no revised date |

### 4.4 CBPR+ versus HVPS+ versus MI variants

These are **not interchangeable** and treating them as one schema is the single most common
post-migration defect.

| Layer                                                   | Scope                             | Character                                                                                             | Consequence                                                                  |
| ------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **ISO 20022 base**                                      | The standard                      | Permissive; almost everything optional                                                                | Validating only against the base schema catches nothing that matters         |
| **CBPR+**                                               | Cross-border FI-to-FI over SWIFT  | Usage guidelines; UETR present on payment instructions; purpose code and LEI **effectively optional** | A CBPR+-valid message can be rejected by every MI you send it to             |
| **HVPS+**                                               | High-value market infrastructures | Tighter; MIs converge on it but do not implement it identically                                       | Your "HVPS+ compliant" message is compliant with an abstraction, not with T2 |
| **MI-specific variants** (T2, CHAPS, Fedwire, MEPS+, …) | One infrastructure                | Mandatory local elements: purpose codes, LEI, local party identification, local character sets        | This is the only layer that actually rejects you                             |

Your validator therefore needs a **guideline overlay per destination**, versioned by effective date,
not a single "ISO 20022 validation" step. `scripts/iso20022_lint.py` covers the **abstraction**
layers of that stack and only those — `--profile cbpr`, `hvps` or `sepa` against the base standard —
and it ships no MI-specific overlay, because the T2, CHAPS, Fedwire or MEPS+ layer is versioned,
licensed reference data. The bottom row of that table, the one that actually rejects you, has to
come from the market infrastructure's own validator and certification suite; treat that overlay as
reference data (B2) in its own right, and never read a clean `hvps` run as "T2 will take it".

### 4.5 CPMI's harmonised requirements and the end-2027 horizon

CPMI's _Harmonised ISO 20022 data requirements for enhancing cross-border payments — updated report_
(**26 February 2026**) sets **12** requirements with flexibility for adoption **until end-2027**:
message usage, externalised codes, character set, common time convention, **unique end-to-end
reference (Requirement 5 — the UETR, per RFC 4122 version 4, as the unique identification for all
cross-border payments)**, transparency on amounts and charges, account identifiers, financial
institution identification, entity identification, person identification, **postal address
(Requirement 11 — hybrid, minimum Country and Town Name, complemented with street, building number
and post code as far as possible)**, and remittance information transport.

One correction worth carrying: CPMI states explicitly that these "are not, and should not be
regarded as, regulatory requirements", and phrases them as "should" and "is recommended" rather than
as a mandatory/optional table. The UETR is mandatory **because CBPR+ and the market infrastructures
make it so**, not because CPMI does. Never cite CPMI as the legal basis for a control; cite the
scheme or MI rulebook that binds you.

### 4.6 What to do with a validator you already tightened

Many banks tightened outbound validation to reject unstructured addresses ahead of November 2026.
With the deadline gone, a hard reject is now **your** outage.

Broken:

```python
if not addr.country or not addr.town_name:
    raise ValidationError("structured address required")   # hard-coded to a date that moved
```

The fix is a dated, per-destination severity table, so the same rule can be `warn` today and `reject`
on a date someone owns:

```python
from dataclasses import dataclass
from datetime import date
from enum import Enum

class Severity(Enum):
    OFF = 0; WARN = 1; REJECT = 2

@dataclass(frozen=True, slots=True)
class RuleWindow:
    rule_id: str
    destination: str        # "CBPR+", "T2", "CHAPS", "FEDWIRE"
    severity: Severity
    effective_from: date
    source: str             # URL or document id of the mandate — required, not optional
    owner: str              # a named person or team, not "payments"

RULES: tuple[RuleWindow, ...] = (
    RuleWindow("addr.structured", "CBPR+",  Severity.WARN,   date(2025, 11, 22),
               "SWIFT SR2025 usage guidelines", "standards-owner"),
    # Deferred 27 Aug 2026, no replacement date. Do NOT invent one; leave the window open
    # and let the monitor that watches the SWIFT release page create it.
    RuleWindow("chaps.purpose_code.fi", "CHAPS", Severity.REJECT, date(2025, 5, 1),
               "BoE Mandating ISO 20022 enhanced data in CHAPS", "uk-payments-owner"),
    RuleWindow("chaps.purpose_code.all", "CHAPS", Severity.REJECT, date(2027, 11, 1),
               "BoE ISO 20022 page, Nov 2027 requirements", "uk-payments-owner"),
)

def severity_for(rule_id: str, destination: str, as_of: date) -> Severity:
    windows = [r for r in RULES
               if r.rule_id == rule_id and r.destination == destination
               and r.effective_from <= as_of]
    return max(windows, key=lambda r: r.effective_from).severity if windows else Severity.OFF
```

Rules with no confirmed date **stay at WARN with an open window**. Deleting the rule loses the
telemetry you need to prove readiness; hard-rejecting on a guessed date creates an incident.

### 4.7 Address remediation is a customer-data programme, not a payments change

Sixty-one percent of payments carrying unstructured addresses is not a message-mapping problem —
it is a statement about the customer master. Structure it accordingly:

1. **Measure at the source**, not at the gateway: percentage of _customer records_ with a parseable
   country and town, by segment, by onboarding vintage, by channel. A gateway that enriches a bad
   record produces a compliant message about a customer you still cannot identify.
2. **Fix on natural touchpoints** — onboarding, periodic KYC refresh, any customer-initiated change
   — because a bulk write to the customer master is a change-of-details event with conduct and
   financial-crime consequences (`financial-crime-programme.md`).
3. **Never geocode or infer silently.** An inferred address that reaches a sanctions screen changes
   a screening outcome. If you enrich, record the enrichment as a distinct, attributed field with
   its source and confidence, and screen on what the customer actually gave you.
4. **Treat corporate channels as third parties.** ERPs still emit unstructured data (CPMI Brief 11);
   your remediation plan needs a per-corporate-customer channel inventory with a migration date and
   a named relationship owner, or the residual will be entirely concentrated in your largest clients.

## 5. Truncation, translation and identifier continuity (B13)

**Every translation hop is lossy.** ISO 20022 → MT drops fields that have no MT equivalent and
truncates those whose MT counterpart is shorter. MT → ISO 20022 fabricates structure from free text.
Domestic-format hops truncate to local field lengths. In-flow translation, contingency processing,
a correspondent's own like-for-like mapping, a core banking adapter, and the beneficiary bank's
statement generator are all hops. Nobody along the chain will tell you that they truncated.

| Hop                                  | Typical loss                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ISO → MT 103                         | Structured address collapsed into 4×35 lines; remittance beyond 140 characters dropped; ultimate parties lost; LEI and purpose code lost |
| MT 103 → ISO                         | Address arrives as address lines with no country; party name and address indistinguishable; false structure if the mapper is clever      |
| ISO → domestic scheme                | Party identification narrowed to scheme-permitted schemes; extended remittance dropped                                                   |
| Any hop through a non-Latin corridor | Character-set substitution; diacritics folded; name no longer matches the sanctions list entry it should hit                             |
| Core adapter                         | Field lengths of a 1990s COBOL copybook applied silently                                                                                 |

### 5.1 The end-to-end reconciliation on the UETR

The UETR is the only identifier designed to survive the whole chain unchanged. Use it as the join
key for a **field-level** reconciliation, not merely for status tracking.

What must survive each hop, unchanged:

| Element                                    | Rule                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| UETR                                       | Byte-identical from origination to the last message about the payment, including returns, cover, cancellations and investigations |
| Interbank settlement amount and currency   | Unchanged, or accompanied by an explicit charge/FX posting explaining the difference (M4, M16)                                    |
| Debtor and Creditor name                   | Unchanged up to declared, logged normalisation                                                                                    |
| Debtor and Creditor account identification | Unchanged                                                                                                                         |
| Structured address components              | Present if present upstream; **never** silently downgraded to address lines                                                       |
| Remittance information                     | Unchanged, or a truncation event is raised                                                                                        |
| End-to-end identification                  | Unchanged                                                                                                                         |

### 5.2 A concrete check

Snapshot the canonical field set at each boundary, hash it, and compare. Detection must not depend on
the receiving bank noticing — it has no idea what you sent, and its own inbound validation passes
happily on a shorter string.

```python
import hashlib, unicodedata
from dataclasses import dataclass

CANONICAL = ("uetr", "amount_minor", "currency", "dbtr_nm", "dbtr_acct",
             "cdtr_nm", "cdtr_acct", "cdtr_ctry", "cdtr_twn", "rmt_inf", "e2e_id")

def _norm(v: str | int | None) -> str:
    if v is None:
        return "\x00"
    return unicodedata.normalize("NFC", str(v)).strip()

def fingerprint(msg: dict) -> str:
    return hashlib.sha256("\x1f".join(_norm(msg.get(f)) for f in CANONICAL).encode()).hexdigest()

@dataclass(frozen=True, slots=True)
class HopDiff:
    field: str; before: str; after: str
    @property
    def is_truncation(self) -> bool:
        return bool(self.before) and self.after == self.before[: len(self.after)] \
               and len(self.after) < len(self.before)

def diff_hop(before: dict, after: dict) -> list[HopDiff]:
    return [HopDiff(f, _norm(before.get(f)), _norm(after.get(f)))
            for f in CANONICAL if _norm(before.get(f)) != _norm(after.get(f))]
```

Wire it as: **fingerprint on acceptance → fingerprint on the message actually emitted → fingerprint
on every inbound status, return or investigation carrying the same UETR.** Any diff on `uetr`,
`amount_minor` or `currency` is a P1 (it is either a defect or a different payment). Any diff whose
`is_truncation` is true is a B13 defect: log the field, the lost suffix length, the hop and the
destination guideline, and count it.

### 5.3 The failure example

A pacs.008 accepted with a structured creditor address:

```xml
<Cdtr>
  <Nm>MASCHINENFABRIK GRÜNEWALD UND SÖHNE GMBH &amp; CO. KG</Nm>
  <PstlAdr>
    <StrtNm>Königsallee</StrtNm><BldgNb>127</BldgNb>
    <PstCd>40215</PstCd><TwnNm>Düsseldorf</TwnNm><Ctry>DE</Ctry>
  </PstlAdr>
</Cdtr>
```

routed through a correspondent that maps to MT 103 for its own downstream leg:

```
:59:/DE89370400440532013000
MASCHINENFABRIK GRUNEWALD UND SOHNE
KONIGSALLEE 127
40215 DUSSELDORF
```

Three losses, none reported: the name is truncated at 35 characters (`GMBH & CO. KG` gone, which is
the part distinguishing the legal entity), diacritics are folded (`GRÜNEWALD` → `GRUNEWALD`), and
`Ctry` no longer exists as a field — it is inferred, or not, from the last line. Downstream:

- The beneficiary bank's **name-matching** against the account holder now fails or produces a close
  match; under a Verification-of-Payee regime the same folding changes the outcome the payer sees.
- **Sanctions screening** at the next institution runs against `GRUNEWALD` and misses a list entry
  spelled `GRÜNEWALD`, or generates a false positive against a different entity.
- Your **repair queue** receives the return three days later with reason code `BE04` (missing
  creditor address) and an operator retypes the address by hand — creating a fourth version.

The check in §5.2 catches all three at the emitting hop, in milliseconds, before the money leaves.
The receiving bank catches none of them, ever.

## 6. STP, repair and exceptions

**STP rate is an SLO, not a statistic.** Define it precisely — _payments requiring no human touch
between acceptance and settlement, as a share of payments accepted_ — set a target per corridor and
per channel, and alert on the derivative, not the level. A rate that falls from 96% to 91% in a day
is a change at a correspondent, a schema update, or a broken enrichment; a rate that sits at 91% for
a year is a staffing decision someone made without saying so.

| Repair cause                                                | Typical share                       | Real fix                                                                                                                             |
| ----------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Address incomplete or unstructured                          | Largest single cause post-migration | Customer master remediation (§4.7), not gateway enrichment                                                                           |
| BIC invalid, non-existent, or not reachable for the service | High                                | Validate against the current BIC directory _and_ the service's reachability list at acceptance; refresh both as dated reference data |
| Missing or wrong purpose code                               | High on CHAPS and MI-bound traffic  | Derive from the product and payment context at initiation; never ask an operator to choose                                           |
| Remittance overflow or illegal characters                   | Moderate                            | Reject or split at the channel, with a message the customer can act on                                                               |
| Beneficiary account/IBAN check-digit failure                | Moderate                            | Validate at capture in the channel — the cheapest possible place                                                                     |
| Ambiguous intermediary routing                              | Low but expensive                   | Routing table as owned reference data, with a tested fallback per corridor                                                           |

**Auto-repair is a controlled risk, not a feature.** An auto-repair that fills a country from a BIC,
expands a known abbreviation, or applies a customer-specific standing instruction is defensible if —
and only if — it is versioned, logged with before/after and rule id, excluded from any field that
feeds screening or name matching without re-screening the repaired value, capped (a payment repaired
on more than N fields goes to a human), and reported. An auto-repair that guesses a beneficiary
address is manufacturing evidence about a customer.

The repair queue itself needs the same treatment as any other exception inventory: **depth and age,
not depth alone**, with an age threshold that is shorter than the cut-off it is racing.

CPMI Brief 11 (_The future of financial messaging: navigating the ISO 20022 migration journey_,
April 2026) names the post-migration failure modes directly — institutions still screening ISO
messages with MT-era rules, like-for-like message construction that keeps MT-shaped data inside ISO
envelopes, corporates whose ERPs still emit unstructured data, and market infrastructures relying on
translation rather than native ISO — and its Annex 1 gives the KPI set to run against them:
validation failure rate (schema and usage rules), **end-to-end transaction reference continuity
rate**, reject/exception rate by reason, end-to-end latency percentiles, queue depth and clearance
time, and MTTD/MTTR for incidents. Adopt those names; they are the vocabulary your supervisor will
use.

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
`finance-expert`'s `risk-fraud-aml.md` and to the tooling covered in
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

## Where to check the current text

| Subject                                                                    | Source                                                                                                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| SWIFT Standards Release status, SR2026 deferral                            | https://www.swift.com/news-events/news/swift-accepts-community-request-extend-structured-address-migration-iso-20022-payment-messages |
| MT to ISO 20022 conversion, contingency processing, charging               | https://www.swift.com/standards/iso-20022/iso-20022-faqs/mt-iso-20022-conversion                                                      |
| SWIFT CSP and the CSCF                                                     | https://www.swift.com/myswift/customer-security-programme-csp/security-controls                                                       |
| CPMI harmonised ISO 20022 data requirements (updated report, 26 Feb 2026)  | https://www.bis.org/cpmi/publ/d230.htm                                                                                                |
| CPMI Brief 11, post-migration lessons and KPIs (April 2026)                | https://www.bis.org/cpmi/publ/brief11.htm                                                                                             |
| BCBS 248, intraday liquidity monitoring tools                              | https://www.bis.org/publ/bcbs248.htm                                                                                                  |
| T2 operating schedule, closing days, incident reports                      | https://www.ecb.europa.eu/paym/target/t2/html/index.en.html                                                                           |
| TARGET Services incident of 27 February 2025                               | https://www.ecb.europa.eu/press/intro/publications/pdf/ecb.miptopical251107.en.pdf                                                    |
| Fedwire Funds operating hours and cut-offs                                 | https://www.frbservices.org/resources/financial-services/wires/operating-hours.html                                                   |
| Fedwire ISO 20022 releases and the Nov 2027 reschedule                     | https://www.frbservices.org/news/communications/082726-fedwire-november-release-rescheduled                                           |
| CHAPS ISO 20022 mandates, rescinded structured remittance                  | https://www.bankofengland.co.uk/payments/rtgs-renewal-programme/iso-20022                                                             |
| CHAPS hours and cut-offs                                                   | https://www.bankofengland.co.uk/payment-and-settlement/chaps                                                                          |
| Instant Payments Regulation, Articles 5a–5d                                | https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ:L_202400886                                                                    |
| EPC VoP scheme rulebook and API specifications                             | https://www.europeanpaymentscouncil.eu/document-library/rulebooks/verification-payee-scheme-rulebook-0                                |
| SEPA SCT / SCT Inst / SDD rulebooks, recall deadlines, R-transaction codes | https://www.europeanpaymentscouncil.eu/what-we-do/epc-payment-schemes                                                                 |
| CHIPS operating model and finality                                         | https://www.theclearinghouse.org/payment-systems/chips                                                                                |

## Review questions

1. Point at the artifact that lists, per rail and per currency, **who settles and when finality
   occurs** — and show where the resulting exposure is limited and by whom.
2. For each nostro, what is the **unmatched value and age distribution** today, and what share of
   your auto-matches were produced by the last-resort amount-and-date rule rather than by a
   surviving reference?
3. Can you produce your **intraday liquidity usage** per legal entity, per currency, per settlement
   system, for an arbitrary past business date, live rather than reconstructed (B7)?
4. Which payments would go through your **contingency path** if your primary MI were unavailable for
   ten hours — as a list, produced by a system, today — and when did you last settle real value
   through that path?
5. Where is the **effective date** of every messaging mandate you build to stored, who owns it, and
   what fires when the source page changes (B2, B4)?
6. Show the **UETR continuity and truncation** measurement across each translation hop, and the last
   truncation event it detected with the field and the lost content.
7. For EU-internal euro instant payments, demonstrate that you screen your **payment service users**
   at least daily and immediately on each new designation — and that no per-transaction screening
   call sits inside the instant path (B12, Article 5d).
8. How long does a **full-book screening run** take against the current list, measured on the whole
   population rather than a delta, and what is the recorded elapsed time from the last designation
   entering force to completion?
9. For a payer who was warned by **Verification of Payee** and proceeded anyway, produce the evidence
   you would rely on in a refund dispute: what was displayed, when, the outcome code, and the action
   taken (B11).
10. What is your **STP rate and repair queue age** by corridor right now, what is the oldest item's
    time to its own cut-off, and how many cut-off misses have you had this quarter, each with a root
    cause?
