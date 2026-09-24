# The core platform

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026;
confirm the current text before building to any of them.

## 1. What a core actually is

A core banking platform holds the institution's contractual obligations to its customers and generates the
postings that express them. That is the whole definition. Everything else sold under the name is a component of
it, a consumer of it, or a channel in front of it.

Decomposed by function it is seven things, separable and often separately sourced — which is why "we are
replacing the core" is ambiguous until someone says which of the seven is moving.

| Component                            | What it owns                                                                 | Failure if it is wrong                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Ledger**                           | Balances and postings, append-only, double-entry, in minor units             | Money is wrong; nothing downstream can be right                            |
| **Product engine (product factory)** | What a product _does_: interest, fees, limits, eligibility, lifecycle        | Nobody can state what the product does; migration becomes archaeology (B9) |
| **Arrangement / contract model**     | The instance of a product held by a party, with its own terms and dates      | Every downstream report aggregates the wrong population (B3)               |
| **Party / customer model**           | Who the counterparty is, their identity, relationships and legal form        | Deposit-insurance aggregation, large exposures and AnaCredit all break     |
| **Limits and holds engine**          | Available balance, authorisation holds, overdraft and credit lines, earmarks | Customers spend committed money; the bank takes an unfunded loss           |
| **Day model / batch scheduler**      | Accrual, capitalisation, statements, close-of-business, calendars            | The balance sheet is only correct on some days (B10)                       |
| **Interfaces**                       | Command APIs, query APIs, files, events, the reporting extract               | Everything is point-to-point and nothing can be replaced                   |

**Where `finance-expert`'s ledger contract sits.** The ledger is _inside_ the core and is the one part of it
this skill does not own. The ledger as source of truth (M1), double entry (M2) and append-only postings corrected
by reversal (M3), minor units and ISO 4217 (M4), declared rounding (M5), threefold time and closed periods (M10),
idempotency keys (M7) and at-least-once, forgeable external events (M8) are `finance-expert`'s contract and are
assumed here. This reference owns the layer that _drives_
the ledger: the product engine that decides a posting must exist, the arrangement model that says whose it is,
the day model that says when, and the problem of moving all of it elsewhere without changing a single customer's
balance.

The correct model is **ledger as a dumb, perfect substrate; product engine as the interpreter of contracts;
arrangement as the contract instance**. A core that mixes these — where an interest rule reads and writes
balances directly, or where the ledger schema has a column called `savings_rate` — has no seam at which to be
replaced, tested or evidenced.

### What is core and what only pretends to be

| Frequently called "core"   | Actually                             | Consequence of mislabelling                                                                                                       |
| -------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| The digital banking app    | System of engagement                 | Replacing it changes nothing about the bank's obligations, yet a channel rebuild is routinely scoped and sold as a core migration |
| The card management system | A sub-ledger plus a scheme interface | Authorisation holds live here; if the core cannot see them, available balance is wrong                                            |
| The payments hub           | Orchestration and messaging          | See `references/payments-and-messaging.md`; a hub holds no obligations                                                            |
| The data warehouse         | A read model                         | It can never be the record (B1); if a figure can only be computed there, lineage is already broken (B3)                           |
| CRM / party master         | Sometimes genuinely the party master | If both the CRM and the core hold "customer", one is wrong and reporting will prove it                                            |
| BaaS middleware "core"     | A programme sub-ledger               | See `references/bank-partnership-baas.md`; the bank owes B1 regardless of who runs it                                             |

A useful discriminator: **if it disappeared overnight, could you still state who is owed what?** If yes, it is
not the core.

### The regulatory floor the core must clear

Two examples in force, which between them constrain the party model, the arrangement model and the extract path:

- **UK.** PRA Depositor Protection Part rule 12.9 with SS18/15 (June 2023, effective 1 July 2023): a single
  customer view (SCV) file **within 24 hours** of a deposit becoming unavailable or of a PRA/FSCS request (clock
  starting at the end of the business day of the request); all specified fields present **in order even where
  empty**; eligible/ineligible marking details available within **12 hours**; a separate **exclusions view**
  covering inactive accounts, beneficiary accounts and safeguarded-funds accounts. Within **three months of a
  material system change** the firm must notify the PRA and FSCS with an **attestation from its governing body**
  that its systems remain compliant. A core migration is a material system change; that attestation is a named
  programme deliverable (B1).
- **EU.** The revised Deposit Guarantee Schemes Directive ("DGSD3") was adopted in 2026; the EBA published a
  roadmap for its eleven mandates on **29 June 2026** and consulted on the first four in July 2026 (closing **23
  October 2026**), including an RTS on **client funds** clarifying when reimbursement goes directly to
  underlying clients rather than to the account holder. A law-firm tracker reports OJ publication 20 April 2026
  and application 11 May 2028; _I could not confirm that pair against EUR-Lex — verify before planning to it._
  The direction holds either way: beneficiary-level records behind an intermediary account are becoming a
  supervised data structure.

## 2. The party and arrangement model

Most core data models are wrong in the same place: they conflate the human being, the legal person, the
commercial relationship and the contract into one table called `customer` with an `account_number`. Everything
downstream then aggregates the wrong population, and because the aggregation is _plausible_, nobody notices
until a supervisor diffs two returns (B3).

| Concept          | Definition                                                                                                                                       | Example of getting it wrong                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| **Party**        | Any entity the bank transacts with or about: natural person, legal entity, trust, unincorporated association, government body                    | Two parties merged on a name match; screening now covers one and misses the other (B12)    |
| **Legal entity** | A party with legal personality, a jurisdiction, a legal form and — where required — an LEI                                                       | Group structure flattened; large-exposure connected-client grouping understated            |
| **Customer**     | A party with an onboarded relationship, a KYC state, a risk rating and a review date                                                             | A guarantor modelled as a customer inflates the CDD population                             |
| **Relationship** | The dated role a party plays toward an arrangement: holder, joint holder, beneficiary, signatory, guarantor, trustee, attorney, beneficial owner | A power of attorney stored as a second joint holder; on death the balance is split wrongly |

Party-to-arrangement links are **roles with effective dates**, not columns. `account.holder_2_id` cannot express
a third holder, cannot express a role that ran 2019–2023, and cannot answer "who could operate this account on
14 March 2021" — the question an ombudsman, an executor and a fraud investigator all ask.

### Arrangement is the central abstraction

An **arrangement** is one instance of a contract between the bank and one or more parties, governed by one
version of one product, with its own dates, parameter overrides and state machine.

|                   | Product                                     | Product version                            | Arrangement                                   | Account                |
| ----------------- | ------------------------------------------- | ------------------------------------------ | --------------------------------------------- | ---------------------- |
| What it is        | A named commercial offering                 | The exact terms in force over a date range | A live contract instance                      | An addressable balance |
| Who changes it    | Product management                          | Product management, under governance       | Servicing, on an event                        | Rarely                 |
| Lifecycle         | Launched, closed to new business, withdrawn | Superseded                                 | Applied for, active, dormant, closed, matured | Opened, closed         |
| Carries a balance | No                                          | No                                         | Via one or more accounts                      | Yes                    |
| Carries terms     | No                                          | Yes                                        | Yes — the version reference plus overrides    | No                     |

Three relationships that matter and are usually missing:

- **One arrangement may own several accounts.** A mortgage has a principal balance, accrued interest, fees and
  possibly a reserve — one contract, several ledger positions.
- **One account may serve several arrangements.** A pooled client account with beneficiary-level
  sub-arrangements: where BaaS, escrow and safeguarded funds live.
- **An arrangement is not always an account.** A standing overdraft facility, a guarantee, a commitment to lend,
  a sweep instruction, a rate-lock. Cores that model only accounts push these into free text, and the commitment
  then vanishes from the leverage exposure and the liquidity view (B7).

Vendors name this differently. Temenos Transact calls it _Arrangement Architecture_, where a product is
assembled from dated property classes and an arrangement instantiates them for a customer; Thought Machine's
Vault Core expresses it as an account bound to a versioned smart contract. The abstraction is the same, and a
bank without it in its own domain model is renting its data model from a vendor.

### Joint and fiduciary structures

| Structure                          | What the model must express                                                                                            | What breaks otherwise                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Joint account**                  | N holders, each a dated role, a mandate type (any-to-sign / all-to-sign), a survivorship treatment                     | Coverage is per depositor, so a joint balance must split by holder. One "customer" per joint account double-counts or under-covers                  |
| **Trust / fiduciary**              | Legal owner (trustee) distinct from beneficial owner(s), with the fiduciary capacity in the bank's own account records | US pass-through insurance under 12 CFR 330.5 requires the fiduciary relationship to be **expressly disclosed in the IDI's deposit account records** |
| **Client / safeguarded funds**     | Pooled account with beneficiary-level entitlement, plus the reconciliation proving pool = sum of entitlements          | The UK exclusions view requires beneficiary accounts to be identified; DGSD3's client-funds RTS heads the same way                                  |
| **Deceased estate**                | Arrangement continues; roles change; interest may continue; the estate becomes the party                               | Interest stops or the account closes, and the executor gets a wrong final statement                                                                 |
| **Minor / attorney / court order** | Operator distinct from owner, with dated authority and operating restrictions                                          | Payments blocked or allowed against the wrong authority                                                                                             |

### The downstream damage (B3)

A wrong model does not produce an error. It produces a _number_, wrong in every return at once.

| Return / process                                                        | Aggregates by                               | Effect of a bad model                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------- |
| Deposit insurance / SCV                                                 | Depositor, with joint splits and exclusions | Coverage over- or understated; the payout file fails validation at the worst moment |
| Large exposures                                                         | Group of connected clients                  | Connected parties unlinked; a breach is invisible until the supervisor computes it  |
| AnaCredit (threshold €25,000; NACE Rev. 2.1 mandatory from 31 Jan 2026) | Identified counterparties in several roles  | Counterparty reference data rejected; resubmission cycles                           |
| FINREP sector / NACE splits                                             | Legal entity attributes                     | Prudential and accounting views diverge and the bridge cannot be explained          |
| Financial-crime screening                                               | The counterparty book (B12)                 | A party that exists twice is screened once                                          |
| Complaints and vulnerability                                            | The natural person                          | A vulnerability flag on one arrangement does not follow the person                  |

**The rule.** Model the party once, the role as a dated relationship, the contract as an arrangement, and derive
every population from those three. If a report needs a population the model cannot express, fix the model — do
not add a flag to the extract.

```python
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from enum import StrEnum
# ---- BROKEN: the shape almost every legacy extract has ----
@dataclass
class BrokenAccount:
    account_number: str
    customer_id: str               # which holder? the first one entered?
    joint_customer_id: str | None  # cannot express a third holder
    product_code: str              # no version -> cannot say what terms applied
    interest_rate: Decimal         # the rate is ON the account: no history, no source
    balance_minor: int
    # No effective dates anywhere. "Who could operate this on 2021-03-14?" is unanswerable.

# ---- FIXED ----
class PartyRole(StrEnum):  # a role is a dated edge, never a column
    HOLDER = "HOLDER"; JOINT_HOLDER = "JOINT_HOLDER"; BENEFICIARY = "BENEFICIARY"
    TRUSTEE = "TRUSTEE"; SIGNATORY = "SIGNATORY"; ATTORNEY = "ATTORNEY"

@dataclass(frozen=True)
class PartyLink:
    party_id: str
    role: PartyRole
    valid_from: date
    valid_to: date | None            # None = open
    capacity: str | None = None      # e.g. "TRUSTEE_OF:TRUST-4471"

    def active_on(self, d: date) -> bool:
        return self.valid_from <= d and (self.valid_to is None or d < self.valid_to)

@dataclass
class Arrangement:
    arrangement_id: str
    product_version_id: str          # WHICH terms, not which product (B9)
    opened_on: date
    closed_on: date | None
    parties: list[PartyLink] = field(default_factory=list)
    account_ids: list[str] = field(default_factory=list)
    overrides: dict[str, object] = field(default_factory=dict)  # each needs its own audit

    def parties_on(self, d: date, role: PartyRole | None = None) -> list[PartyLink]:
        return [p for p in self.parties
                if p.active_on(d) and (role is None or p.role == role)]

    def insurance_holders_on(self, d: date) -> list[str]:
        """Depositor-level split for coverage. Joint holders share equally only if the
        mandate says so - an unequal share is a modelled field, never a default."""
        held = self.parties_on(d, PartyRole.HOLDER) + self.parties_on(d, PartyRole.JOINT_HOLDER)
        return sorted({p.party_id for p in held})
```

## 3. The product factory — the central architectural decision

Everything else in a core is a solved problem with known trade-offs. This one is not, and it determines who can
change the bank, how fast, and what an upgrade costs for the next fifteen years.

1. **Hard-coded.** Behaviour is application code with no product abstraction: `if product_code == 'SAV01'`.
   Common in bank-built cores and the oldest vendor releases.
2. **Parameterised product factory.** The vendor defines the _dimensions_ of product behaviour — interest bases,
   tier structures, fee triggers, capitalisation frequencies, condition tables — and a product is a row-set
   within them. Temenos Transact, Infosys Finacle, Oracle FLEXCUBE and TCS BaNCS are canonical; Mambu's no-code
   templates and 10x's config-driven model sit here with an escape hatch.
3. **Code-as-product-definition (smart-contract style).** Behaviour is versioned code the bank owns, executed by
   the ledger through a constrained, deterministic API. Thought Machine's Vault Core, whose contracts are Python
   executed against the account by the ledger, is the reference case.

| Dimension                               | Parameterised product factory                                                                                                                                                                    | Code-as-product-definition                                                                                                                                                                 | Hard-coded                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Expressivity**                        | Complete _inside_ the vendor's dimensions; a cliff edge outside them. Anything unanticipated is a change request or a hook                                                                       | Bounded only by the contract API and execution model. Unusual accrual, bespoke tiering, novel lifecycles are ordinary work                                                                 | Unbounded and unmanaged: anything expressible, nothing discoverable                |
| **Time to market, inside the envelope** | Days: configure, test, release as reference data                                                                                                                                                 | Days to weeks: write, unit-test, simulate, deploy through the software pipeline                                                                                                            | Weeks to months, plus a release                                                    |
| **Time to market, outside it**          | Months to never: vendor change request, roadmap negotiation, upgrade dependency                                                                                                                  | Unchanged — this is the whole value proposition                                                                                                                                            | Weeks to months (there is no envelope)                                             |
| **Who can change a product**            | A trained configurer; in practice a small guild who understand the condition tables                                                                                                              | An engineer. Product management cannot act alone — a real cost and a real control                                                                                                          | An engineer, with a full release                                                   |
| **Testability**                         | Weak by default: configuration is tested by pushing transactions through an environment, not by asserting behaviour. Coverage is unmeasurable                                                    | Strong by construction: unit tests, property tests, simulation and coverage all apply, and vendors ship simulation endpoints for it                                                        | Testable in principle, untested in practice, entangled with plumbing               |
| **Versioning under a live balance**     | Dated condition records — powerful, and the hardest thing to reason about, because effective-dating is per-property and interactions are implicit                                                | Explicit: a version is an artifact, and moving an account between versions is a deliberate, scripted, observable act. The hard part becomes migration semantics, which is at least visible | Absent. Code changes and every account changes with it, silently and retroactively |
| **Migration cost, inbound**             | Lower for like-for-like: parameters map to parameters                                                                                                                                            | Higher: every product must be _re-expressed_, forcing the behavioural archaeology to happen — painful, and the reason it later reconciles                                                  | n/a                                                                                |
| **Migration cost, outbound**            | High: definitions live in the vendor's data model and semantics; nothing portable to take                                                                                                        | Moderate: you own the code, written to one vendor's API. Portable as specification, not as artifact                                                                                        | Very high; the definition exists only as the running system                        |
| **Vendor lock-in**                      | Deep: data model, semantics, extension points, upgrade cadence, and the specialist labour market                                                                                                 | Shallower on definitions, deep on the runtime                                                                                                                                              | Total lock-in to your own history                                                  |
| **Audit and evidencing**                | Requires generating a human-readable statement of terms from parameter tables — often only by export and interpretation, which is why "what did this product do in March 2022" takes days        | The contract at a commit is the evidence: reviewable by a non-vendor party, diffable across versions, with an approval trail from code review                                              | None                                                                               |
| **Characteristic failure mode**         | The parameter exists but means something subtly different from the product terms, surfacing at capitalisation or on a leap year; or three overlapping condition records and no stated precedence | A contract defect deploys and posts wrong to live accounts _fast_, because deployment is fast. Needs full release discipline plus a rollback story for postings already made               | Behaviour nobody can state                                                         |
| **Regulatory posture**                  | Established; supervisors have examined it for thirty years                                                                                                                                       | Acceptable, but the burden shifts to you: DORA's Article 16 and 17 expectations on development, testing, approval independence and fall-back apply to your product contracts               | Indefensible on evidencing                                                         |

### The criterion for choosing

Both are defensible. Anyone who says otherwise is selling one of them.

**Choose the parameterised factory when the bank's products are, and will remain, ordinary for its market, and
the binding constraint is operating cost and regulatory conservatism rather than product differentiation.** A
mid-size retail or commercial bank running current accounts, savings, term deposits and standard lending, in a
jurisdiction the vendor already supports, gets lower total cost of ownership, a deeper labour market and a
supervisor who has examined the platform elsewhere. The envelope is not a constraint if your products live
inside it.

**Choose code-as-product-definition when product behaviour is a differentiator, when you expect a material rate
of genuinely novel products, or when the ability to state and test exactly what a product does is itself the
requirement.** Embedded-finance and partner-programme propositions, banks whose regulator has already asked them
to evidence product behaviour, and banks building a new balance sheet rather than migrating an old one are the
clear cases.

**The disqualifying question for each.** For the factory: _name three products you will launch in the next three
years, and have the vendor demonstrate each in their configuration, on your data, in their sandbox, without a
code change._ For code-as-product: _can you fund and retain, for fifteen years, an engineering team that owns
the product definitions — and if that team leaves, who reads the contracts?_ An institution that cannot answer
its own side has chosen wrong.

**What is never defensible** is hard-coding, and its common modern form: a product notionally defined in a
factory with the interesting half of its behaviour in a batch job, a stored procedure, a treasury spreadsheet
and a hook script. That is the state B9 exists to name, and the largest single work package in any migration.

Whichever you choose, the definition is an artifact with an owner, a version, a review and a test suite.
`assets/PRODUCT-DEFINITION.template.md` forces the fields otherwise discovered during migration: day-count
basis, accrual and capitalisation frequency and their calendars, rounding rule and direction, tier boundary
inclusivity, fee trigger and waiver conditions, the treatment of a month-end that does not exist, back-dated
value date behaviour, and what happens on the last day.

## 4. Product versioning under a live balance

The problem nobody plans for and everybody eventually has: the terms change, 340,000 accounts are on the old
terms, some of those terms were promised in writing, some are now illegal, and one was wrong.

The failure is architectural. **A core that stores the rate on the account has no representation of "the terms
that applied"; a core that stores only the current product version has no representation of "the terms that
applied _then_."** Both make B9 and B18 unachievable.

| Mechanism                                         | What it does                                                       | When it is right                                                           | What it requires                                                                                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Effective-dated parameters within one version** | A property changes on a date; version identity is unchanged        | Routine rate and index moves the contract explicitly permits               | Per-property effective dating, a stated resolution rule for overlaps, and a recorded source per value (B2)                                     |
| **New version + grandfathering**                  | Existing arrangements stay on version N; new business opens on N+1 | Terms genuinely differ and existing customers have a right to the old ones | Two (or ten) live versions, each of which must stay executable, testable and reportable while one arrangement uses it                          |
| **Migration between versions**                    | An arrangement is re-bound from N to N+1 on an effective date      | A commercial or regulatory decision to move customers, with notice given   | An explicit, audited, reversible event recording before and after terms, and a decision on the part-period                                     |
| **Retroactive correction**                        | Terms are restated as of a past date and consequences recomputed   | The product did not do what its terms said — a defect, not a change        | Recomputation from the effective date, compensating postings (never mutation), a redress population, and restatement of affected reports (B18) |

### The change-class decision table

| Change                                        | Mechanism                                                   | Also required                                                                                                                           |
| --------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Variable rate moves with the base rate        | Effective-dated parameter                                   | Contractual notice period; the rate's source is reference data with an owner (B2)                                                       |
| Bonus rate expires after 12 months            | Not a change — it is the definition                         | Expiry must be _in_ the definition and testable, not a diarised task                                                                    |
| New fee introduced                            | New version, grandfather existing                           | Never apply a new fee to an existing arrangement by effective-dating a parameter: that is a term change wearing a rate change's clothes |
| Day-count basis changes (Act/365 → Act/360)   | New version; existing arrangements migrate only by decision | Changes the interest customers receive. Model the per-arrangement impact before deciding                                                |
| Rounding direction changes                    | New version, no retroactivity                               | Per-posting effects are tiny, the aggregate is not; recomputation would move every historical balance                                   |
| Tier boundary changes                         | New version                                                 | Boundary inclusivity (`>=` vs `>`) is a term. Get it stated, not inferred                                                               |
| Regulatory mandate (e.g. a prohibited charge) | Forced migration of all arrangements on a mandated date     | Customer notice, a completeness check that no arrangement was missed, evidence of the population moved                                  |
| Product closed to new business                | Version marked closed-to-new                                | The version must remain fully executable — this is the state that quietly accumulates                                                   |
| The product misbehaved against its own terms  | Retroactive correction                                      | Redress calculation, compensating postings, restatement, and usually a supervisory notification                                         |

### Proving what terms applied on a given day

A supervisor or ombudsman applies a blunt test: _pick an account and a past date; produce the terms that
governed it that day, and re-derive that day's interest to the minor unit._ If a person must reason about which
condition record was in force, the bank does not meet B9.

```python
@dataclass(frozen=True)
class VersionBinding:
    """An arrangement's binding to a product version. Migration closes one binding and
    opens the next; it never edits one in place, because the old binding is evidence."""
    product_version_id: str
    valid_from: date
    valid_to: date | None
    reason: str            # "ORIGINATION" | "MIGRATION:CR-2481" | "REMEDIATION:RD-77"
    approved_by: str

@dataclass(frozen=True)
class ParameterValue:
    """One dated value of one property. Never mutated: a correction is a new record with
    a later recorded_at and the same effective_from (M10's threefold time)."""
    key: str
    value: Decimal | str | bool
    effective_from: date
    recorded_at: date
    source: str            # "BOE_BASE_RATE" | "PRICING_CTTEE_2026_04" | ...

def binding_on(bindings: list[VersionBinding], as_of: date) -> VersionBinding:
    live = [b for b in bindings
            if b.valid_from <= as_of and (b.valid_to is None or as_of < b.valid_to)]
    if len(live) != 1:
        raise ValueError(f"{len(live)} version bindings effective on {as_of}")  # never guess
    return live[0]

def parameter_on(values: list[ParameterValue], key: str, as_of: date,
                 knowledge_date: date | None = None) -> ParameterValue:
    """as_of = the business date the value governs. knowledge_date = what the bank knew
    at a past moment: omit it for today's best view, supply it to reproduce the
    submitted report (B18)."""
    c = [v for v in values
         if v.key == key and v.effective_from <= as_of
         and (knowledge_date is None or v.recorded_at <= knowledge_date)]
    if not c:
        raise ValueError(f"no value for {key} effective {as_of}")
    return max(c, key=lambda v: (v.effective_from, v.recorded_at))
```

That `knowledge_date` argument is the whole of B18. Without it, re-running a past reference date silently
applies today's corrected reference data and produces a number different from the one submitted — with no
restatement, no approver and no record that anything happened.

## 5. Batch, close-of-business and the day model

### What still has to be batch

"Batch is legacy" is wrong, and believing it produces cores that pretend to be real-time and then quietly run an
overnight cycle nobody may cross. Some work is inherently a **set operation over a population at a point in
time**, and event-driven architecture does not convert it into a stream.

| Work                                               | Why it is a set operation                                                        | Can it be spread?                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Daily accrual (B10)                                | Every arrangement accrues for the same business date on balances at the same cut | Yes, if balance-as-at-EOD is deterministic. Most banks discover it is not |
| Capitalisation / interest posting                  | A contractual event on a date                                                    | By anniversary yes; not if the product says calendar month-end            |
| Statement generation                               | Requires the period to be closed                                                 | No — a statement produced before close can be contradicted                |
| Period fees (maintenance, minimum-balance)         | Requires the whole period's behaviour                                            | No                                                                        |
| Delinquency ageing and staging                     | A rules pass over the book at a consistent date                                  | Partially                                                                 |
| Regulatory extracts (COREP/FINREP, AnaCredit, SCV) | A consistent snapshot at a reference date                                        | No — consistency is the point                                             |
| Full-book sanctions rescreening (B12)              | A whole-book pass, and immediately on each new designation                       | Yes, and it must be, given EU IPR Article 5d                              |

### Three dates, and they are not interchangeable

`finance-expert`'s threefold time (M10) is the contract; what follows is what the three dates _mean_ in a bank,
where the damage is specific.

| Date                | Definition                                                                                 | What breaks if it is conflated                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Value date**      | The date from which the amount earns or costs interest, and affects the liquidity position | Back-dated credits accrue from the wrong day; interest is wrong for every affected account and compounds until capitalisation                        |
| **Booking date**    | The date the posting was made to the ledger                                                | Two systems close on different booking dates and the sub-ledger stops tying to the GL                                                                |
| **Processing date** | The business date the core is operating as; the date the cycle is running _for_            | A transaction arriving after cut-off but before the cycle is booked on the wrong business date; one arriving mid-cycle may be lost or double-counted |

The costliest failure is **a back-dated value date on an interest-bearing arrangement**. The posting is trivial;
the consequence is recomputation of every accrual from the value date forward, a compensating interest
adjustment, and — if the period has closed — a decision between a current-period correction and a restatement. A
core that accepts a back-dated value date without triggering that recomputation is silently wrong until
capitalisation. Test it explicitly (§11).

### The COB dependency graph

Close-of-business is a DAG, and it is hard because it is mostly _serial_.

| #   | Stage                                                              | Depends on | Why it cannot move                                           |
| --- | ------------------------------------------------------------------ | ---------- | ------------------------------------------------------------ |
| 1   | Cut-off: stop accepting postings for business date D               | —          | Defines "as at D" for everything below                       |
| 2   | Inbound file ingestion (clearing, cards, direct debits)            | 1          | Files arrive on the scheme's clock, not yours                |
| 3   | Position and balance consolidation                                 | 2          | Accrual needs a settled balance                              |
| 4   | Accrual and amortisation (B10)                                     | 3          | Per-arrangement, per-day                                     |
| 5   | Product events: capitalisation, maturity, rollover, fee assessment | 4          | Some fees are computed on the accrued amount                 |
| 6   | Limits and delinquency reassessment                                | 5          | Ageing must see today's postings                             |
| 7   | GL summarisation and sub-ledger-to-GL reconciliation               | 5          | The tie-out is the control                                   |
| 8   | Statement and advice generation                                    | 5, 7       | A statement contradicting the GL is a customer-facing defect |
| 9   | Regulatory and MI extracts                                         | 7          | Must reconcile to the accounts (B3)                          |
| 10  | Treasury and FTP feeds                                             | 4, 7       | ALM's position is as-at-D                                    |
| 11  | Open business date D+1                                             | all        | Until this completes, nothing can post to D+1                |

Two properties of this graph govern everything else:

- **The batch window is a hard constraint on every other design decision in the bank.** If the window is five
  hours and the cycle takes four hours fifty, a new product that adds ten minutes of accrual is a capacity
  decision, not a product decision. Carry the critical-path duration as a tracked metric with a threshold, and
  treat a breach as an incident: a cycle overrunning into the business day is a customer-impacting outage
  wearing an operations hat.
- **The graph is where restart semantics live.** A stage that is not idempotent cannot be restarted, so a
  failure at stage 5 becomes a full restore and rerun. Every stage must be individually re-runnable to the same
  result — `finance-expert`'s idempotency contract (M7) applied to batch, and the difference between a 20-minute
  recovery and a 6-hour one.

### What 24/7 rails do to a day-based core (B7)

The day model was designed when the rails also closed. They no longer do, and the mismatch is legal rather than
merely inconvenient.

- **Retail is 24/7 by law in the EU.** Regulation (EU) 2024/886, inserting Article 5a into Regulation (EU) No
  260/2012, requires payment accounts to be **reachable for instant credit transfers 24 hours a day and on any
  calendar day**, with the payee's PSP making funds available **within 10 seconds** of the payer's PSP receiving
  the order. Receive applied 9 January 2025 for euro-area PSPs; send and Verification of Payee from 9 October
  2025 (euro), with non-euro dates in 2027.
- **Wholesale settlement did not follow.** T2's operational day runs **19:30 → 18:00 CET**, 22.5 hours, Monday
  to Friday, in two segments: **RTS I, 19:30–02:30**, for ancillary systems and liquidity transfers, and
  **RTS II, 02:30–18:00**, for all payment types. It is closed at weekends and on six TARGET holidays, with a
  non-optional maintenance window from 02:30 Saturday to 02:30 Monday. The Eurosystem's June 2025 consultation
  on extending hours has **no implementation date**; the Eurosystem stated changes "cannot be expected to
  materialise in the short term." Full calendar in `references/payments-and-messaging.md` §3.1.

So the bank must make retail money available at 03:00 on a Sunday while its own core is mid-cycle, against a
central-bank settlement leg that moves on a calendar the retail rail ignores. Be exact about which calendar,
because the two cases size differently. **On a weeknight the settlement leg is not stranded**: RTS I reopens at
19:30 and a liquidity transfer is possible, so the gap that cannot be funded is the 18:00–19:30 close plus
whatever your own cut-off and overnight staffing add. **Across a weekend or a TARGET holiday it genuinely
cannot move until the next operating day**, and a Sunday-morning outflow is funded entirely from what was
pre-positioned before Friday's close. Three consequences the architecture must state:

1. **Liquidity is a 24/7 position against a 5-day settlement window** — per legal entity, per currency, per
   settlement system, at intraday granularity (B7). An end-of-day balance is meaningless for a rail that never
   closes. See `references/balance-sheet-alm.md`.
2. **Value date is a first-class decision for weekend and holiday traffic.** A payment received at 03:00 on
   Sunday has a value date the product definition must state; the answer changes interest, available balance and
   the liquidity report. Do not let it default to whatever business date the core happened to be on.
3. **The cycle must not be a service outage.**

### The failure mode: a "real-time core" with an untouchable overnight cycle

> The core is API-first and posts in milliseconds. It also runs a nightly cycle. During the cycle the business
> date is rolling, so the platform rejects or queues postings for 20–90 minutes. The channel team implements a
> retry; the instant-payments team implements a queue; neither is documented as a service constraint. Then the
> rail's 10-second obligation meets the queue, and the bank is non-compliant for 40 minutes every night — a
> period during which it is also, by construction, not monitoring the thing.

| Fix                                                  | Mechanism                                                                                                   | Cost                                                                                                                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shorten the window                                   | Parallelise and shard; move non-critical stages off the critical path                                       | Low, and it only defers the problem                                                                                                                                                         |
| **Store-and-forward at the perimeter**               | An idempotent inbound queue that accepts, acknowledges inside the rail's SLA, and posts when the core opens | Moderate — but acknowledging a payment you have not posted is a commitment against a balance you have not checked. Safe only with a perimeter-held available balance and a reservation (§6) |
| **Roll the business date without stopping postings** | The ledger accepts D+1 postings while the cycle completes D on a closed snapshot                            | High. The correct answer, and a core-engine property you cannot bolt on                                                                                                                     |
| **Continuous accrual, no date roll**                 | Accrual is a stream; there is no cycle to cross                                                             | Highest; available only if you chose the platform for it                                                                                                                                    |

**Ask the vendor in exactly this form: "During the daily cycle, for how many minutes can the platform not accept
an inbound instant-payment posting, and what is the documented behaviour — reject, queue, or
accept-and-post-later?"** The answer in minutes is an input to every downstream decision. A vendor who answers
"it is real-time" has not answered.

## 6. Real-time vs eventual

| Operation                                                | Synchronous                                 | Why                                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Balance check and reserve for an authorisation           | **Yes**                                     | An eventually-consistent available balance is an unfunded credit line the bank did not price                                                                                |
| Card authorisation decision                              | **Yes**                                     | Scheme timeout, low single-digit seconds end to end                                                                                                                         |
| Instant-payment debit-side funds check                   | **Yes**                                     | The 10-second obligation includes your decision                                                                                                                             |
| Limit and hold placement / release                       | **Yes**                                     | Must be atomic with the check — see `finance-expert` on atomic reservation                                                                                                  |
| Object-level authorisation on the operation              | **Yes**                                     | An eventually-consistent permission check is not a permission check                                                                                                         |
| Posting the settlement side of an authorised transaction | No                                          | Reserve now, post on clearing                                                                                                                                               |
| Propagation to read model, statements, search            | No                                          | Bounded staleness, monitored, and surfaced to the consumer                                                                                                                  |
| Customer notification                                    | No                                          | Bound it, and never notify before the posting is durable                                                                                                                    |
| Regulatory and MI extracts                               | No                                          | Snapshot consistency beats latency                                                                                                                                          |
| Sanctions in the payment path                            | **Local decision yes; screening itself no** | B12: screen the book on a schedule and on each new designation; the path consults a cached decision. A synchronous screening call inside a 10-second SLA is a design defect |

### The hot-account problem in a bank

Contention concentrates on a predictable set of rows: nostro and settlement accounts, suspense and clearing
accounts, interest income and expense GL positions, the pooled client account in a BaaS or safeguarding
structure, and a single large corporate account during payroll. The naive fix — sharding a balance into N
stripes and summing — is right for the _internal_ accounts and wrong for the _customer_ accounts, and that
distinction is what people get wrong.

| Account type                                    | Strict ordering needed?                                         | Technique                                                                                                                                                         |
| ----------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Internal GL / nostro / clearing                 | No — only the total matters, and only at the cut                | Shard into N stripes, sum for the balance, rebalance in the cycle                                                                                                 |
| Customer account with an available-balance rule | **Yes** — the decision depends on the current committed balance | Do not shard the decision. Serialise per account (single-writer partition keyed by account), keep the reservation atomic, make _posting propagation_ asynchronous |
| Pooled client account with sub-arrangements     | Yes at beneficiary level, no at pool level                      | Enforce at the sub-arrangement; the pool balance is a derived total, reconciled continuously                                                                      |

The bank-specific constraint generic advice misses: **an available-balance decision that is wrong in the
permissive direction is a credit exposure the bank never underwrote.** In a retail current account it becomes an
unauthorised overdraft with conduct consequences; at scale during an outage it becomes an operational-risk loss
event, which in the EU lands in the mandatory ten-year loss dataset (collection mandatory at a business
indicator ≥ €750m). "Allow the spend and chase it" is therefore a reportable number, not an operations
judgement.

### Idempotency at the core boundary (M7, M8)

The core receives at-least-once delivery from every rail, channel and file, and is the last place a duplicate
can be stopped before it becomes a duplicate posting. `finance-expert` owns the contract; what is bank-specific
is what the key is made of.

```python
from dataclasses import dataclass
from datetime import date
from enum import StrEnum

class PostingOutcome(StrEnum):
    APPLIED = "APPLIED"
    DUPLICATE = "DUPLICATE"      # same key, same payload -> return the original result
    CONFLICT = "CONFLICT"        # same key, different payload -> refuse, alert, never guess

@dataclass(frozen=True)
class PostingRequest:
    idempotency_key: str         # derived from the SOURCE event, stable across retries
    arrangement_id: str
    leg: str                     # "DR" | "CR" - one rail event legitimately produces both
    amount_minor: int
    currency: str                # ISO 4217 alpha-3
    value_date: date             # three dates, never one (M10)
    booking_date: date
    end_to_end_id: str           # UETR / EndToEndId - survives every hop (B13)
```

1. **The key comes from the source event, not the adapter.** For a payment, derive it from the rail's identifier
   — the UETR for an ISO 20022 payment, the scheme reference for a card — never from a UUID the adapter
   generates, which changes on retry.
2. **The key must survive translation.** MT/MX coexistence for cross-border payments ended **22 November 2025**,
   but translation boundaries remain (SWIFT's auto-conversion of the MT 103/202 family has been chargeable since
   1 January 2026; MI-CUGs and SCORE FIN stay on MT). A key truncated or regenerated at a hop is a correctness
   defect, not a formatting one (B13). Run `scripts/iso20022_lint.py` on outbound traffic.
3. **Same key, different payload is a `CONFLICT`** — never silently accepted, never silently dropped. Two things
   claimed one identity: a bug or an attack. Alert it.
4. **Retention must exceed the rail's longest recall or return window,** not the API timeout. A direct-debit
   indemnity window measured in months means the dedupe record lives for months.
5. **File ingestion needs a file-level key as well as a record-level one.** The classic incident is a re-sent
   clearing file whose records each carry a valid, distinct reference: the duplicate is at the file level and
   record-level idempotency cannot see it.

## 7. Extension and integration

### Customisation is what makes an upgrade impossible

The strongest predictor of whether a bank can take its vendor's next release is how much behaviour lives in
supported extension points versus in modifications to vendor code and vendor data structures. This is not a
vendor-quality question; it applies to every parameterised platform.

| Extension mechanism                                     | Upgrade-safe?                                                | Use it for                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Configuration within the product model                  | Yes                                                          | Product terms, calendars, charge structures                                                      |
| Published hooks with a versioned signature              | Usually, with a compatibility test per release               | Validation, enrichment, routing, bespoke charge calculation                                      |
| Vendor extension modules with their own lifecycle       | Yes, if genuinely versioned separately                       | Local regulatory variants, jurisdiction packs                                                    |
| Direct database **read**                                | Fragile: the schema is internal and changes between releases | Nothing that matters. Use the vendor's extract or CDC contract                                   |
| Direct database **write**                               | No                                                           | Never — it bypasses every invariant the engine enforces                                          |
| Modified vendor source                                  | No                                                           | Never, at any price. Every upgrade becomes a three-way merge and support lapses when you need it |
| "Temporary" batch job that patches data after the cycle | No                                                           | A modification with worse observability                                                          |

**The governance artifact that works** is a register of every extension with its hook, owner, regression test
and the last release against which that test passed. At upgrade time the register _is_ the impact assessment.
Banks that cannot produce it are banks that cannot upgrade — and a platform frozen three major versions behind
is a resilience finding, since unsupported software is an ICT risk under DORA and squarely inside Priority 2
(operational resilience and robust ICT capabilities) of the ECB's SSM supervisory priorities for 2026–2028,
published 18 November 2025.

### The anti-corruption layer

The core's data model leaks into every system that touches it unless something stops it. The ACL is a bank-owned
translation boundary expressing the bank's own domain language, behind which the vendor's model is contained. It
carries four things:

- **Identifier translation**, with a bank-owned primary key. If your customer identifier is the vendor's
  internal key, changing vendor changes every customer's identifier and every historical record downstream
  becomes unjoinable.
- **Vocabulary translation**: vendor product, status and transaction codes mapped to a bank-owned taxonomy — the
  one your reporting, warehouse and supervisors see.
- **Semantic normalisation**: amount signs, date semantics (value / booking / processing), balance definitions
  (ledger, available, cleared), normalised once and documented.
- **Failure translation**: vendor error codes to a bank-owned taxonomy with defined retry and escalation
  semantics. Retrying a business rejection forever is a common, expensive bug.

The ACL is also the only thing that makes migration tractable: if downstream systems consume the bank's model,
replacing the core is a change behind the ACL rather than a change to two hundred integrations. Building it
before you need it is the cheapest migration insurance available.

### Events out of a core that was not designed to emit them

| Approach                                     | Correctness                        | Latency    | Why it fails                                                                                                                                        |
| -------------------------------------------- | ---------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Poll a table for changed rows                | Poor                               | Minutes    | Misses deletes and intra-poll changes; the "changed" column is not maintained by every code path                                                    |
| Trigger writing to an event table            | Fair                               | Seconds    | Triggers sit inside the vendor's transaction and can break upgrades; one the vendor does not know about is a modification                           |
| **Log-based CDC** off the transaction log    | Good — sees every committed change | Sub-second | Emits the vendor's _physical_ schema, coupling consumers to internal structures. Project to bank-owned events inside the ACL; never publish raw CDC |
| **Transactional outbox** written by the core | Best                               | Sub-second | Requires the core to cooperate — available only if the platform supports it or you own the code                                                     |
| End-of-cycle extract file                    | Adequate for reporting             | Daily      | Not an event stream; do not pretend otherwise                                                                                                       |

Two bank-specific rules regardless of mechanism. **An event is not a posting**: publish business events
("interest capitalised", "arrangement matured", "limit breached") derived from committed ledger state, never an
intent that may not commit. And **ordering must be per-arrangement with gap detection** — sequence numbers per
arrangement, not a global clock. A consumer that cannot detect a gap diverges silently, and the divergence
surfaces as a customer complaint.

### The CQRS-shaped read path

Balances and statements are the highest-volume reads in the bank with different consistency requirements from
each other. Serving both from the transactional core is what makes cores fall over during a market event or a
deposit run.

| Read                                 | Consistency requirement                               | Serve from                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Available balance at authorisation   | Strong; it is part of the write path                  | The core, synchronously. Not a read model                                                                                                   |
| Balance displayed in a channel       | Bounded staleness, bounded contractually or displayed | Read model, sub-second, carrying the source timestamp                                                                                       |
| Transaction list / recent activity   | Seconds                                               | Read model                                                                                                                                  |
| Statement for a closed period        | Immutable once produced                               | Generated once from the closed period and **stored**. A statement recomputed on each view will eventually differ from the one that was sent |
| Regulatory extract                   | Consistent snapshot at a reference date, reproducible | Point-in-time extract with a knowledge date (B18)                                                                                           |
| Customer-facing interest projections | Approximate, and labelled so                          | Read model using the _same_ product definition as the core. A second implementation of the interest rule is a guaranteed future defect (B9) |

The non-negotiable: **the read model is never the record (B1).** It is derived, reconstructible from the ledger,
and a scheduled job proves it still matches. A drifted read model that cannot be rebuilt is a second,
unreconciled source of truth.

## 8. Evaluating a core platform

Criteria age better than recommendations. The market moves; these questions do not.

| Criterion                                     | The question that discriminates                                                                                                                                                                                                                  | A weak answer                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| **Deployment model**                          | Vendor-operated SaaS, bank-operated on the bank's cloud, or on-premise — and who holds operational responsibility for the ledger's availability? Under DORA a vendor-operated core is an ICT service supporting a critical or important function | "Cloud-native" offered as a deployment answer                     |
| **Product-modelling approach**                | Parameterised, code-as-definition or hard-coded (§3) — demonstrate three of _our_ planned products in _your_ sandbox on _our_ data                                                                                                               | A product-catalogue slide; a demo on the vendor's own data        |
| **Day model**                                 | Exact minutes during which the platform cannot accept an inbound posting, and the documented behaviour (§5)                                                                                                                                      | "Real-time"; "no batch"                                           |
| **Event capability**                          | Does it emit business events transactionally, or must we build CDC? Are events versioned and gap-detectable?                                                                                                                                     | A daily extract described as an event stream                      |
| **Upgrade story**                             | Release cadence; how many releases behind is the median customer; what share are older than N-2; the documented path when we hold extensions                                                                                                     | Cadence quoted with no adoption data                              |
| **Migration tooling**                         | Bulk load with dated balances and history; loading an arrangement mid-life with accrued-but-uncapitalised interest; a parity harness we run ourselves                                                                                            | "Our SI partner handles migration"                                |
| **Reference base at your size and geography** | Live banks of your balance-sheet size, in your regime, that migrated an existing book rather than starting greenfield. Ask to speak to one that had a difficult go-live                                                                          | References that are all greenfield, all smaller, or all elsewhere |
| **Data ownership and exit**                   | Can you extract the complete arrangement, party, posting and product-definition set, in a documented format, unilaterally, at any time — and have you tested it? (B15)                                                                           | An exit clause with no tested extract                             |
| **Regulatory evidencing**                     | Can it produce, for one account on one past date, the terms that applied and that day's interest derivation?                                                                                                                                     | "It is all in the audit log"                                      |
| **Vendor viability**                          | Runway, revenue trajectory, ownership, and what happens to the source if the vendor fails                                                                                                                                                        | A funding announcement offered as a viability answer              |

### Vendor viability is a genuine architectural input

Not because vendors fail often, but because the mitigation must be designed before it is needed and is
expensive: escrow tested for buildability, an exit rehearsed with a measured elapsed time (B15), and an extract
you can run unilaterally. Publicly verifiable data points as of September 2026, offered as examples of the
_kind_ of evidence to gather, not as a ranking or an endorsement:

| Vendor             | Verified data point                                                                                                                                                                                                                                                                   | As at      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Thought Machine    | Surpassed **$100m** annual revenue in 2025, **+57%** year on year; losses narrowed from ~£70m to ~£12m; **not yet profitable**; **£30m (~$41m)** from an unnamed tier-1 bank client disclosed July 2026, part of ~£80m including a previously undisclosed £44.8m round from July 2025 | Jul 2026   |
| 10x                | **£40m** led by AshGrove Capital with BlackRock and JPMorgan Chase participating; **EBITDA-positive for the first time**; ARR **+30%** year on year; ten new institutional customers                                                                                                  | 4 Aug 2026 |
| Pismo              | Acquired by **Visa**, completed **16 January 2024**; cloud-native issuer processing and core banking platform                                                                                                                                                                         | Jan 2024   |
| Engine by Starling | Bank-built platform sold externally; New Zealand's SBS Bank announced as its fourth market; agreement with Tangerine (Canada) announced November 2025                                                                                                                                 | 2025–26    |

Read these as inputs. A vendor unprofitable but funded by its own customers has a different risk shape from one
that is EBITDA-positive but concentrated in a few accounts; both are viable, and both require the
escrow-and-exit work anyway. The commonly repeated position that Temenos reported around 11% ARR growth in Q2
2026 with deal slippage into Q3, and split the CPTO role in August 2026, is plausible and directionally
consistent with the sector, but **I could not verify it against Temenos's own reporting within this session's
search budget — check investor relations before relying on it.**

## 9. Build vs buy vs assemble

### When a bank should build a ledger

Rarely, and only when all five of these hold, not some:

1. Product behaviour is genuinely outside every available product model — tested by putting three real products
   into three vendors' sandboxes, not asserted.
2. The bank can fund and retain a permanent engineering organisation for the ledger _and_ its operations for the
   platform's whole life. Not a project team; the run cost is the real number.
3. The bank can produce unaided the evidence a supervisor requires of a ledger — point-in-time reconstruction,
   lineage, reproducibility, controls over its own change process — and staff the independent assurance of it.
4. The volume or latency profile is genuinely unserved by the market. Far less often true than engineers
   believe.
5. Executive commitment is measured in a decade, with a named accountable owner who will still be there.

Banks that satisfy these are large, technically deep, and usually building a differentiated proposition rather
than replacing an old book. Starling building Engine and then selling it is the honest version of the argument:
the build was justified by turning the platform into a product.

| Option                                                                          | Choose it when                                                                                                                       | Watch out for                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Buy a whole core**                                                            | Products are conventional; the constraint is cost and time; you want one vendor accountable for ledger, product engine and day model | The envelope (§3). Once in, the vendor's roadmap is your roadmap                                                                                                                                                            |
| **Compose** — ledger, product engine, cards and payments from different vendors | You have a genuinely differentiated product story, strong integration capability, and an ACL you already trust                       | **Who reconciles?** Composition moves the hard problem from configuration to reconciliation. Every seam is a break population with an owner. Do not compose without naming the reconciliation owner per seam, in the design |
| **Build the ledger, buy the periphery**                                         | The five conditions hold                                                                                                             | The periphery is 70% of the work and it is boring, which is why it is under-resourced                                                                                                                                       |
| **Build the product engine on a bought ledger**                                 | You want product control without ledger risk — what code-as-product-definition platforms actually sell                               | You still own a permanent software team for products                                                                                                                                                                        |

### The honest cost model

Programme costs are quoted; run costs decide.

| Cost line                                                                                                    | Typically omitted?  | Note                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------------- |
| Licence / subscription                                                                                       | No                  | The only line most business cases contain properly                                        |
| Implementation and SI fees                                                                                   | Usually understated | See NS&I in §10                                                                           |
| **Dual run** — two platforms, two support teams, two reconciliation sets, two reporting paths                | **Almost always**   | The largest overrun driver. Not a contingency: a certainty with a duration                |
| **Behavioural reverse-engineering** of the existing book                                                     | **Almost always**   | The largest work package, and discovery work, so it cannot be fixed-priced honestly       |
| Data remediation before migration                                                                            | Usually             | You will not migrate the data you have; you will migrate data you have fixed              |
| Downstream integration change                                                                                | Usually understated | What the ACL exists to reduce                                                             |
| Regulatory re-evidencing: report reconstruction, SCV attestation, model re-validation                        | Usually             | The PRA's three-month governing-body attestation is a hard deliverable                    |
| Decommissioning of the old estate                                                                            | **Almost always**   | Funded and governed separately, or it does not happen (§10)                               |
| Run-the-bank cost of the target: operations, configuration guild or engineering team, upgrades, environments | Frequently          | An upgrade every 12–18 months, each with a regression cycle, is a permanent standing cost |
| Retained legacy for historical enquiry, statements and litigation hold                                       | Frequently          | A read-only archive is still an ICT asset with resilience obligations                     |

## 10. The migration playbook

### What the documented record actually says

| Case                                         | What happened                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | What it demonstrates                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Deutsche Bank / Postbank**                 | BaFin appointed a **special representative on 29 September 2023** (announced 2 October 2023) over disruptions to the retail business of the Postbank and DSL Bank branches, tasked with ensuring the bank processes customer orders within a reasonable time and clears its backlog of outstanding orders. The measure was framed as protecting the collective interests of consumers, with the representative reporting regularly to BaFin; press reporting indicates the mandate ended around November 2025. The failure was **servicing capacity and backlog drain at cutover**, not ledger correctness                                                          | The regulator's intervention trigger is _customer access and backlog_, not a balance error. A migration can be arithmetically perfect and still draw a supervisory intervention. Model servicing throughput (B17)                                                                                                                     |
| **NS&I Business Transformation ("Rainbow")** | NAO, **14 November 2025**: costs rose about **£1.3bn**, from **£1.7bn** in the 2020 Outline Business Case to roughly **£3.0bn** across 2020-21 to 2030-31, with delivery costs alone rising from £401m to £841m. IPA-rated red in 2022-23 and 2023-24. On the core piece the NAO is direct: **"replacing the core banking engine carries an extremely high level of risk because of its potential impact on customer data."** The systems integrator (Capgemini) was appointed **May 2025**, about five years after the programme began; programme documentation contained **no end date**, with NS&I treating the end as expiry of the Atos contract in March 2028 | Three compounding causes: de-outsourcing, core replacement and channel rebuild attempted together; procurement executed poorly; integration accountability appointed years late. **Do not run a core replacement concurrently with an outsourcing change.** A programme with no end date in its own documentation has no cutover plan |
| **Intesa Sanpaolo**                          | Announced **2 July 2026**: over **800 applications** migrated to Google Cloud regions in Turin and Milan hosted in TIM data centres, with **an equal number decommissioned** and no major incidents recorded. **Correction to the common framing: this was an infrastructure and cloud migration of core IT systems, not a replacement of the core banking platform**                                                                                                                                                                                                                                                                                               | The transferable lesson is real: decommissioning at parity with migration is what made the estate shrink, alongside large-scale staff re-skilling. Do not cite it as evidence that a core _platform_ replacement succeeded                                                                                                            |
| **Bank of England RT2**                      | The renewed RTGS service went live **28 April 2025**, with ISO 20022 for CHAPS delivered separately in 2023                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A central bank replaced the ledger at the centre of a national payment system — phased, not big bang                                                                                                                                                                                                                                  |

**On failure statistics.** No named large-bank core migration _abandonment_ in 2023–2026 could be confirmed. The
widely circulated claim that a large majority of core migrations fail is vendor-sourced with no regulator or
research-body support; do not repeat it, and challenge any business case resting on it. The verifiable pattern
is not abandonment — it is **overrun, and servicing failure at cutover**.

### Strategy comparison

|                              | Strangler (progressive)                                                                            | Coexistence (parallel books)                                                              | Big bang                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Shape**                    | Move product families or segments one at a time; the old core shrinks                              | Both cores live indefinitely; new business on the new core, old book runs off             | One cutover, whole book                                                                 |
| **Prerequisite**             | An ACL and a routing layer that answers "which core owns this customer" for every channel and rail | The same, plus a permanent reconciliation between the two                                 | A tested reversion and a drain plan                                                     |
| **Reconciliation surface**   | Grows then shrinks                                                                                 | Permanent, and the dominant cost                                                          | Short and intense                                                                       |
| **Customer experience risk** | Segments experience a migration; some customers move twice                                         | Two experiences coexist for years; product parity becomes a conduct question              | Everyone at once                                                                        |
| **Decommissioning**          | Built in — the old core shrinks continuously                                                       | **Never happens** unless run-off is forced. This is the failure mode                      | The point of the exercise                                                               |
| **When it is right**         | Almost always, for a book of any size                                                              | Only for a book genuinely running off with a known end date, or a legal-entity separation | Small books, single product families, or a regulatory deadline with no alternative      |
| **Fatal weakness**           | Duration: it must survive leadership change and budget cycles                                      | It is a decision to have two cores forever, usually taken by not deciding                 | No partial reversion; the queue that builds during the incident _is_ the incident (B17) |

**The default is strangler with a forced decommissioning contract.** Coexistence is what a strangler becomes
when nobody funds the last 15%.

### Behavioural reverse-engineering — the largest work package

The old core's documented behaviour and its actual behaviour differ, and the difference is where every parity
defect lives. This is discovery work: it cannot be fixed-priced, compressed, or fully delegated to the SI,
because the answers are in your book.

1. **Enumerate the behaviour surface per product**: day-count basis, accrual frequency and calendar,
   capitalisation date rule (including 31 January anniversaries in February), rounding rule and direction at
   every step, tier boundary inclusivity, the order in which fees and interest apply, waiver logic,
   minimum-balance evaluation window, back-dated value date treatment, overdraft interest and its grace, and the
   last-day rule.
2. **Extract the actual answer from the production book, not the documentation.** For each behaviour, find real
   arrangements that exercise it and derive the rule from the postings.
3. **Shadow-run a full cycle on real balances** — not a sample transaction but a complete accrual, fee and
   statement cycle across the whole book on the target platform, against the same day's opening balances,
   diffing **every posting to the minor unit**. Run at least one full month including a month-end, a
   capitalisation date and a quarter boundary.
4. **Classify every difference** as (a) a defect in the new configuration, (b) a defect in the old core that
   customers have been living with, or (c) a deliberate change. Category (b) is the dangerous one: it forces a
   redress decision and a conversation with the second line _before_ cutover.
5. **Freeze the parity suite as a regression asset** and keep running it through cutover and beyond.

**A DORA constraint on step 3.** Commission Delegated Regulation (EU) 2024/1774 (13 March 2024), Article 16,
requires non-production environments to use anonymised, pseudonymised or randomised production data, permitting
actual production data only for specific testing occasions, for limited periods, subject to approval. A shadow
run on real balances is exactly such an occasion: document the approval, period and controls in advance. That is
a required artifact of the right approach, not an obstacle to it.

### Data migration and its reconciliation

| Object                                         | Migrate what                                                                 | The control                                                                                                                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parties and relationships                      | Full history of dated roles, not current state                               | Count and hash by role type and date band; hand-verify authority-bearing roles by sample                                                                                  |
| Arrangements                                   | Terms, version binding, dates, state, overrides                              | Every arrangement maps to exactly one target product version, signed off per product by the product owner                                                                 |
| Balances                                       | Opening balance at the cut plus accrued-not-yet-capitalised amounts          | **Sum by product, currency and GL position, and tie to the GL on both sides.** A total that ties while the per-account distribution does not is a real and common outcome |
| Transaction history                            | As much as statement, complaint, tax and litigation-hold obligations require | Decide retained depth explicitly. A read-only archive is legitimate; discovering the requirement after decommissioning is not                                             |
| Holds and reservations                         | Everything in flight at the cut                                              | Frequently missed. An unmigrated hold is money the customer can spend twice                                                                                               |
| Standing instructions, mandates, direct debits | Including scheme-side references                                             | A mandate that loses its scheme reference cannot be collected against                                                                                                     |
| Accrual state                                  | Part-period accruals mid-cycle                                               | Migrating a balance without its accrual state produces a first-period interest error on every account                                                                     |

**The reconciliation is three-way** — source core, target core, general ledger. Two-way ties hide compensating
errors.

### Dual run and its reconciliation surface

Dual run is not "we will keep the old system for a while". It is a decision to operate two banks and reconcile
them daily, and its cost is dominated by that reconciliation, not by infrastructure. Before starting one, state:
which transactions flow to both; who resolves a difference and within what time; whether the old core remains
the record (if so, the new one is not live); what a difference above a threshold triggers; and — the question
that sets the duration — **what condition ends the dual run.** A dual run without a stated exit condition ends
when the budget does.

### Cutover as a throughput event (B17)

A cutover is a queueing problem. Every plan states five numbers, and none of them is a date.

| Quantity                | Definition                                                                                                                                                       | How to obtain it                                                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Arrival rate**        | Customer contacts, payment instructions, exceptions and manual items per hour during and after cutover — including the _elevated_ rate the cutover itself causes | Production base rate multiplied by an uplift observed in a comparable event (a prior release, an outage, a scheme incident). With no observed uplift, load-test the exception path, not the happy path |
| **Drain rate**          | Items resolved per hour by the actual staffed teams, on the actual target tooling, at day-one competence                                                         | Measure it in a dress rehearsal with real staff. Vendor throughput figures are not your drain rate                                                                                                     |
| **Unrecoverable point** | The queue depth at which the backlog cannot clear inside servicing and regulatory obligations at the drain rate                                                  | Derived: the obligation clocks (complaint deadlines, payment execution, error resolution) divided into the queue                                                                                       |
| **Reversion trigger**   | The observable condition — queue depth, break count, failed control, error rate, clock time — at which reversion is _invoked_, not discussed                     | Set before cutover, with a named person who can pull it without further approval                                                                                                                       |
| **Point of no return**  | The moment reversion becomes impossible, stated as a clock time and a system state                                                                               | Determined by the first irreversible act — usually the first customer-visible posting on the target that cannot be replayed to the source                                                              |

DORA Article 17 makes fall-back explicit: ICT change management must include fall-back procedures and
responsibilities, including for aborting changes or recovering from changes not successfully implemented, and
must ensure the independence of the functions approving changes from those requesting and implementing them. A
cutover plan without a tested reversion is non-compliant, not merely unwise.

#### Cutover criteria

Every row is a gate with a measurement, not a judgement. Any red is a no-go.

| #   | Criterion                          | Measurement                                                                                         | Threshold                                                                             |
| --- | ---------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1   | Balance parity                     | Per-account diff, source vs target, at the cut                                                      | **Zero** differences in minor units; each is investigated and explained, never netted |
| 2   | GL tie-out                         | Three-way: source, target, GL                                                                       | Zero unexplained; every explained item has an owner and a date                        |
| 3   | Accrual parity                     | Full-cycle shadow diff over ≥1 month including a month-end and a capitalisation                     | Zero unexplained; legacy defects carry a documented redress decision                  |
| 4   | Statement parity                   | Regenerated statements for a stratified sample, figures compared                                    | Zero figure differences; formatting differences signed off by conduct and legal       |
| 5   | In-flight items                    | Holds, reservations, unmatched items, pending payments reconciled across the cut                    | Zero unaccounted; each has a stated disposition                                       |
| 6   | Mandates and standing instructions | Count and scheme-reference integrity                                                                | 100% with valid scheme references                                                     |
| 7   | Regulatory extract reproduction    | Depositor/SCV file and the last submitted COREP/FINREP reference date, reproduced from the target   | Reproduces the submitted figure, or the difference is a recorded restatement (B18)    |
| 8   | Servicing readiness                | Rehearsal-measured drain rate vs modelled arrival rate                                              | Drain ≥ modelled peak arrival for the first 72 hours                                  |
| 9   | Reversion rehearsed                | Executed end to end in a production-like environment, with elapsed time                             | Elapsed time < the window before the point of no return                               |
| 10  | Exception paths load-tested        | Rejects, repairs, returns, manual postings — not just the happy path                                | Tested at modelled peak, not average                                                  |
| 11  | Cycle window                       | Target's measured full-cycle duration at production volume                                          | Fits the window with ≥30% headroom                                                    |
| 12  | Attestation readiness              | Material-system-change attestation package prepared (UK PRA/FSCS); equivalents identified elsewhere | Drafted and reviewed before cutover, not within three months after                    |

#### Reversion decision

| Observation                                            | Before the point of no return                                                            | After it                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Balance difference on any account                      | **Revert.** There is no acceptable non-zero                                              | Freeze the affected population, post nothing further, remediate under a documented correction with a restatement decision |
| Queue depth exceeds the unrecoverable-point projection | **Revert**                                                                               | Invoke the servicing surge plan and notify the supervisor proactively; Postbank is the precedent for not doing so         |
| Break count above threshold and rising                 | **Revert**                                                                               | Stop non-essential processing; the break population must shrink within one cycle                                          |
| Cycle overruns the batch window                        | **Revert** if it will overrun a second time                                              | Declare an operational incident: the customer impact is real even though no balance is wrong                              |
| A rail rejects at elevated rate                        | Assess source; **revert if it is the target**                                            | Fail traffic to any surviving path — this is an impact-tolerance event (B16)                                              |
| A single product family misbehaves                     | Revert that family only, if partial reversion is designed in (usually it is not — check) | Isolate the family, suspend its product events, remediate                                                                 |
| The reversion window itself is closing                 | **Revert now.** The worst available decision is to let the window close while deciding   | —                                                                                                                         |

### The servicing-capacity failure mode

This is what brings the regulator, and it is not a technology failure. At cutover three things happen at once:
contact volume rises (customers check, and some cannot get in), exception volume rises (edge cases surface at
scale for the first time), and staff productivity falls (new tooling, screens and procedures). Arrival rate
climbs while drain rate falls. The resulting queue is the incident, and it is visible to customers and the
supervisor long before an internal metric turns red.

Model and staff for: inability to access accounts, failed or delayed payments, incorrect balance display, cards
declined at merchants, missing standing orders, bereavement and vulnerability cases that cannot progress, and
complaints whose regulatory clock is already running (B11). Each has a clock and each clock is instrumented
(B4). Staff to the modelled peak, not the average, and hold the surge capacity for at least two full cycles
after the dashboards look calm.

### Decommissioning is the success metric

A migration that leaves the old core running has not finished; it has added a system.

- **Decommissioning gets its own funding line, owner and completion date**, set at programme approval and not
  transferable to the run budget.
- **Define "decommissioned" precisely**: source systems powered off, licences terminated, data archived to a
  named read-only store with a stated retention and owner, integrations removed (not disabled), access revoked,
  and the entry removed from the ICT asset inventory and the DORA register of information.
- **Report the count both ways.** Intesa's programme is instructive precisely because the estate shrank: 800+
  applications migrated and an equal number decommissioned. A scoreboard reporting only migrations measures half
  the outcome.
- **Retained historical access is a designed capability**, not a reason to keep the old core alive. If
  statements, tax records and litigation holds require ten years of history, build the archive and its access
  path as a programme deliverable.

### The evidence trail a supervisor will read

Assemble this as it is produced, not at the end.

| Artifact                                                                                                       | Why it is asked for                                                 | Regime hook                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Board/ExCo decision record with risk assessment and alternatives considered                                    | Governance of a material change                                     | DORA RTS Art. 15 (ICT project management, reporting to the management body); SR 24-6 / OCC 2024-26 (FFIEC Development, Acquisition and Maintenance booklet, 29 Aug 2024, replacing the April 2004 booklet) |
| Behavioural parity evidence: the full-cycle diff, its categorisation, the redress decisions                    | Proves customers were not harmed                                    | Conduct rules; B9                                                                                                                                                                                          |
| Three-way data migration reconciliation, signed                                                                | Proves the balances are the same balances                           | B1, B3                                                                                                                                                                                                     |
| Test strategy and results, including approval to use production data                                           | Testing and environment separation                                  | DORA RTS Art. 16                                                                                                                                                                                           |
| Change approval record with approver independent of implementer                                                | Segregation of duties in change                                     | DORA RTS Art. 17                                                                                                                                                                                           |
| Cutover plan with the five throughput numbers and the reversion trigger; rehearsal evidence with elapsed times | Fall-back and abort procedures                                      | DORA RTS Art. 17; B17                                                                                                                                                                                      |
| Cutover-window incident log with classification decisions and clocks                                           | Incident obligations attach during cutover like any other time (B4) | DORA incident reporting and local equivalents                                                                                                                                                              |
| Post-implementation review: defects, root causes, closure                                                      | Standard supervisory follow-up                                      | —                                                                                                                                                                                                          |
| Governing-body attestation on depositor-protection systems after the material change                           | Required, with a deadline                                           | PRA Depositor Protection / SS18/15: within three months                                                                                                                                                    |
| Decommissioning completion evidence and updated inventory entries                                              | ICT and third-party inventory accuracy                              | DORA register of information; B15                                                                                                                                                                          |

Use `assets/CORE-MIGRATION-PLAN.template.md` to hold this set; it is structured around the throughput model and
the tables above.

## 11. Testing a core

Core testing is not application testing with bank vocabulary. Four properties are specific.

**Golden-balance regression.** Freeze a set of arrangements — covering every product, every edge behaviour and
every awkward real case found during reverse-engineering — with opening state, an input transaction stream, and
expected closing state and postings to the minor unit. Run it on every product-definition change, platform
upgrade and configuration release. A golden set is only useful if it is _derived from production_: hand-written
cases encode what someone believed, and the whole problem is that belief and behaviour differ.

**The full-cycle simulation harness.** Unit-testing a product definition proves the arithmetic. It does not
prove that the day model, calendar, capitalisation and statements interact correctly.

```python
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

@dataclass
class Clock:
    """Deterministic business date. Nothing in product or batch code may call
    date.today(); every date comes from here. This is what makes a past reference
    date reproducible (B18) as well as what makes tests deterministic."""
    current: date

    def advance(self, days: int = 1) -> None:
        self.current += timedelta(days=days)

def simulate(clock: Clock, arrangements: list, until: date) -> dict[str, list[Decimal]]:
    """Run the day model day by day and return the DAILY ACCRUAL SERIES, not the
    closing balance: a wrong basis and a wrong calendar can produce the same closing
    balance for one month and diverge in the next."""
    series: dict[str, list[Decimal]] = {a.arrangement_id: [] for a in arrangements}
    while clock.current <= until:
        for a in arrangements:
            series[a.arrangement_id].append(accrue_one_day(a, clock.current))
        run_product_events(arrangements, clock.current)   # capitalisation, fees, maturity
        run_close_of_business(arrangements, clock.current)
        clock.advance()
    return series
```

**The date cases that must be in the suite.** Every one has produced a production defect somewhere.

| Case                                                                  | Why                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 29 February in a leap year                                            | Act/365, Act/366 and Act/365-fixed give three different answers                 |
| A non-leap year immediately after a leap year, same arrangement       | Catches a basis hard-coded rather than derived                                  |
| Anniversary on the 31st in a 30-day month, and 31 January in February | The month-end rule is a product term and is usually undocumented                |
| Capitalisation date on a non-business day                             | Move forward, move back, or accrue through — each defensible, only one is yours |
| Back-dated value date crossing a capitalisation                       | Requires recomputing the capitalised amount and a compensating posting          |
| Back-dated value date crossing a **closed period**                    | Must be a correction with a knowledge date, not a mutation (M10, B18)           |
| Forward-dated value date                                              | Interest starts in the future; today's available balance must still be right    |
| Year-end and a period boundary in the same cycle                      | Ordering of the closing entries                                                 |
| A day with no postings at all                                         | Accrual must still occur (B10)                                                  |
| Two rate changes on the same day                                      | The resolution rule must be deterministic and stated                            |
| A public holiday added to the calendar retroactively                  | Dated reference data with an owner (B2)                                         |
| The arrangement's first and last day                                  | Inclusive or exclusive, at both ends. This is a term                            |

**The parity harness for migration** differs from the regression suite: it does not assert expected values, it
asserts that two implementations agree.

- Feed both cores the **same input stream** for the same business dates from the same opening state.
- Diff **every posting**, not the closing balance: amount, sign, value date, booking date, posting type, GL
  position, and the narrative that will appear on the statement.
- Diff the **daily accrual series**, not the monthly total. Two wrong daily series can sum to the same monthly
  figure.
- Run it for **a full statement cycle including a month-end, a capitalisation and a quarter boundary**, on the
  real book, not a sample.
- Make the diff **categorised, not counted**: new-config defect, legacy defect, deliberate change. The count is
  a project metric; the categorisation is the deliverable.
- Keep the harness after cutover. It is the fastest detector of configuration drift, and during a dual run it
  _is_ the reconciliation.

## Where to check the current text

| Topic                                                                       | Source                                                                                                           |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| DORA ICT project, development and change management (Art. 15–17)            | Commission Delegated Regulation (EU) 2024/1774: https://eur-lex.europa.eu/eli/reg_del/2024/1774/oj/eng           |
| EU instant payments (Art. 5a: 24/7 reachability, 10 seconds)                | Regulation (EU) 2024/886: https://eur-lex.europa.eu/eli/reg/2024/886/oj/eng                                      |
| T2 operating schedule and any extension of hours                            | https://www.ecb.europa.eu/paym/target/ and the ECB payments-news consultations page                              |
| UK depositor protection, SCV and the exclusions view                        | PRA Rulebook, Depositor Protection Part: https://www.prarulebook.co.uk/ and SS18/15                              |
| Revised DGSD (DGSD3) mandates and timing                                    | https://www.eba.europa.eu/activities/single-rulebook/regulatory-activities/depositor-protection                  |
| SSM supervisory priorities (current: 2026–2028, 18 Nov 2025)                | https://www.bankingsupervision.europa.eu/framework/priorities/html/index.en.html                                 |
| US IT examination expectations for development, acquisition and maintenance | https://ithandbook.ffiec.gov/ ; SR 24-6; OCC Bulletin 2024-26                                                    |
| NS&I programme findings                                                     | NAO, 14 Nov 2025: https://www.nao.org.uk/reports/national-savings-investments-business-transformation-programme/ |
| BaFin consumer notices (Postbank special representative)                    | https://www.bafin.de/                                                                                            |

## Review questions

1. Pick one live account and a date eighteen months ago. Can the system produce, without a person reasoning
   about it, the product version and every parameter value that governed it that day, and re-derive that day's
   interest to the minor unit? (B9)
2. Can you answer "who was authorised to operate this arrangement on this past date, and in what capacity" from
   dated relationship records rather than current-state columns and a scanned mandate? (B3)
3. How many product versions are bound to at least one live arrangement, and is every one of them still
   executable, testable and covered by the regression suite?
4. During the daily cycle, for exactly how many minutes can the platform not accept an inbound posting, what is
   the documented behaviour in that window, and how does that reconcile with a 24/7 rail obligation? (B7)
5. Show the register of extensions to the vendor platform, each with its hook, owner, regression test and the
   last release against which that test passed. How many releases behind is production?
6. What is the measured critical-path duration of the close-of-business cycle at current production volume, what
   is the window, what is the alert threshold — and when did it last breach? (B10)
7. For the last platform migration, produce the three-way reconciliation (source, target, GL) and the full-cycle
   accrual parity diff, with every difference categorised as new-config defect, legacy defect or deliberate
   change. Where a legacy defect was found, where is the redress decision? (B1, B18)
8. What are the five numbers in the cutover throughput model — arrival rate, drain rate, unrecoverable point,
   reversion trigger, point of no return — who owns the trigger, and when was reversion last rehearsed end to
   end with a measured elapsed time? (B17)
9. Which systems that the last migration was supposed to decommission are still running, who owns their
   decommissioning date, and is that work funded outside the run budget?
10. If the core vendor ceased trading tomorrow, what exactly could you extract unilaterally — parties,
    arrangements, postings, product definitions — in what documented format, and when did you last execute that
    extract rather than describe it? (B1, B15)
