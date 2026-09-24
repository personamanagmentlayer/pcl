# Bank partnerships, BaaS and the ledger of record

**Verified against primary sources on 2026-09-10.** Dates, thresholds and even whole regimes moved in 2025–2026; confirm the current text before building to any of them.

A bank partnership is an arrangement in which a licensed institution holds the money and somebody
else holds the customer. Every commercial description of it — sponsor bank, BaaS, embedded finance,
programme management, agency — is a description of the same split, and none of them changes the
legal position: the bank owes the deposit, the bank is examined, the bank is resolved. The partner
owes the bank a contract.

There is exactly one question that decides whether such an arrangement survives contact with a bad
day, and it is not a commercial question. **Can the bank reconstruct who owns what, alone, as of any
past close of business, without the partner's cooperation and in the format the resolution authority
will ask for? (B1)** If the answer is no, everything else in the programme — the unit economics, the
API, the growth plan — is a rounding error against the day the answer is tested. This file is about
making the answer yes, and about the regulatory scaffolding that decides what "yes" has to look
like.

The money-correctness layer underneath — the append-only double-entry ledger, minor units,
idempotency, the reconciliation contract — belongs to `finance-expert` and is assumed here, not
restated. The product side of a programme belongs to `fintech-expert`. This file owns the bank's
side of the boundary.

## 1. The arrangement shapes and their consequences

Six shapes cover almost everything. They differ in one variable that matters — how many parties sit
between the bank's records and the human being who thinks they have a bank account — and everything
else follows from it.

| Shape                                                                                                                            | Who holds the money                                           | Who holds the customer relationship           | Who holds the ledger of record                                                                        | Who is liable to the end customer                                                                             | Who the regulator calls                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bank distributing through a partner** (introducer / marketing channel; accounts opened in the customer's own name at the bank) | Bank, in individual accounts                                  | Partner for acquisition; bank for the account | Bank, natively                                                                                        | Bank                                                                                                          | Bank. The partner is a vendor under the third-party regime                                                                                                               |
| **Programme manager under the bank's licence** (partner operates the product; bank owns the charter)                             | Bank, usually in a custodial/FBO structure                    | Partner, entirely                             | Contested — this is the failure surface                                                               | Bank for the deposit; both for conduct                                                                        | Bank. "The programme manager runs it" is not an answer an examiner accepts                                                                                               |
| **Middleware / BaaS provider between bank and programme** (multi-tier: bank → middleware → programme(s) → end users)             | Bank                                                          | Programme (which the bank may never see)      | Almost always the middleware, in a system the bank does not control                                   | Bank for the deposit; liability for everything else is negotiated and usually mispriced                       | Bank — and the bank must be able to answer _about parties it has no contract with_                                                                                       |
| **Agent or distributor of an e-money or payment institution**                                                                    | The EMI/PI, in a safeguarding account at a credit institution | Agent/distributor                             | The EMI/PI                                                                                            | The EMI/PI, in full, for the agent's acts                                                                     | The EMI/PI. The credit institution holding the safeguarding account is a third party, not the obligor                                                                    |
| **Partner bank arrangement for a card programme** (BIN sponsorship)                                                              | Bank (settlement and any stored balance)                      | Programme                                     | Split: scheme records the transaction, processor holds the authorisation state, bank owes the balance | Bank to the scheme; bank to the customer for the deposit                                                      | Bank — and the card scheme separately, which is a second regulator-like body with its own rules                                                                          |
| **Marketplace holding funds** (platform holding buyer funds pending release to sellers)                                          | Bank, in a custodial account titled to the marketplace        | Marketplace                                   | Marketplace                                                                                           | Depends entirely on whether the marketplace is a regulated payment/e-money firm or is relying on an exclusion | Whoever is licensed. If the marketplace is unlicensed and the funds are not properly safeguarded, this is an unauthorised-business problem before it is a ledger problem |

Four consequences fall straight out of the table, and they are the ones people argue about after it
is too late to change them.

**The regulator calls the licence holder.** Not the party with the customers, the brand or the
engineers. In every shape above, the entity that must produce records, answer questions and take the
enforcement action is the licensed one. A contract can allocate cost; it cannot allocate the
obligation. Build on the assumption that a supervisor's question arrives at the bank with a
two-week deadline and the partner does not answer email.

**Multi-tier is a different regime, not a longer version of the same one.** The moment there is a
middleware provider with programmes underneath it, the bank has counterparties it did not
underwrite, holding funds for people it cannot name, under contracts it is not party to. US
pass-through deposit insurance has a specific rule for exactly this chain (§3), and it is
unforgiving. Treat the addition of a tier as a licence-level design change requiring board
visibility, not as an integration.

**"Who holds the ledger" is not a preference.** The bank is the system of record for its own
liabilities (B1). A partner sub-ledger is an input to that record and a control on it; it is never a
substitute for it. A design in which the bank's core holds one omnibus balance and the partner's
system holds the customer detail has not delegated the ledger — it has created an unreconstructable
liability and left it on the bank's balance sheet.

**Distribution constrains the licence, not only the marketing.** In the EU, an e-money institution
may distribute and redeem e-money through persons acting on its behalf, but **may not issue e-money
through agents** (EMD2 Art. 3(4)–(5)). That is an architectural constraint, not a compliance
footnote: the issuance event must originate inside the institution's perimeter and its records, and
a partner integration that lets a third party mint a balance breaks it.

**What the programme may say about insurance is regulated separately.** In the US, 12 CFR part 328
subpart B (current as of 4 September 2026) prohibits knowingly making false or misleading
representations about deposit insurance, and requires a non-bank representing that deposits are
FDIC-insured to disclose clearly and conspicuously that it is not itself an insured depository
institution, that insurance covers the failure of the insured bank only, and — the operationally
awkward one — **to identify the insured depository institution(s) with which the deposits are
placed**. For a multi-bank sweep programme this is a data requirement, not a copy requirement: the
app must know, per customer, which banks hold their money, and that mapping must agree with the
banks' own records. Cross-link `financial-crime-programme.md` for conduct and marketing review, and
`products-and-servicing.md` for disclosure mechanics.

## 2. The account structures

Most engineering teams building on these structures have never been told what they are. Here is the
plain version.

**FBO / for-benefit-of account.** A deposit account titled in the name of a party (the partner, a
programme manager, a marketplace) _for the benefit of_ others. The title is doing legal work: it is
the express signal that the named account holder does not own the money. The bank's deposit account
records show one account holder; the beneficial owners are established somewhere else. An FBO title
with no supporting records is a label on an empty claim.

**Custodial deposit account.** The generic term for an account held by one party for others. The
FDIC's 2024 proposal (a proposal — see §4) defines a narrower species, the _custodial deposit
account with transactional features_, by three tests: it is established for the benefit of
beneficial owners; it holds commingled deposits of multiple beneficial owners; and a beneficial
owner may authorise or direct a transfer through the account holder from the account to a party
other than the account holder or the beneficial owner. That third test is the one that catches
BaaS: a stored balance the customer can _spend_ is a different risk from a balance they can only
withdraw.

**Omnibus versus individual.** An omnibus account is one bank account holding many customers' money.
Individual accounts open one account per customer in that customer's own name. The trade is stark:
omnibus is cheap, fast to open, easy to sweep and reconcile in aggregate, and puts the entire
identification problem in a sub-ledger; individual accounts are heavier to operate and reconcile per
account, and put the identification problem in the bank's core where it is safe. There is no third
option that gets both. **If the programme cannot bear individual accounts, it must bear the full
recordkeeping specification in §5.**

**Safeguarding account (EU/UK e-money and payment institutions).** Not a deposit-insurance concept
at all. A safeguarding account is where a payment or e-money institution places relevant funds — at
a credit institution or central bank, or invested in secure liquid low-risk assets — so that on the
institution's insolvency those funds are separated from its estate. The alternative permitted method
is an insurance policy or comparable guarantee from an authorised insurer or credit institution.
Under UK PSRs 2017 reg. 23 the segregated funds sit in an account in which no other person may have
an interest, and on insolvency the claims of payment service users are paid from the asset pool **in
priority to all other creditors** (subject to narrow exceptions for account-operating fees and
expenses). EMD2 Art. 7 requires funds received for e-money to be safeguarded, and where funds are
still to be received, within five business days of issuance.

**The trust / beneficial-ownership overlay.** Whether the pool is a trust — and therefore outside
the account holder's estate — depends on the governing law, the account documentation and, above
all, whether the money was actually kept separate and identifiable. Commingling the partner's own
revenue, float or reserve into an FBO pool is the single most reliable way to destroy the
characterisation you are relying on.

### 2.1 What each structure means when something goes wrong

| Structure                                                        | On the partner's insolvency                                                               | Set-off risk                                                                              | Garnishment / levy against the partner                                | The customer's actual legal position                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Account titled in the partner's own name, no fiduciary reference | Pool is prima facie the partner's asset; customers are unsecured creditors of the partner | **High** — bank may set off against the partner's own obligations, hitting customer money | Bank has nothing on its face to resist a levy with                    | Customer has a contractual claim against a failed company. Not a depositor of the bank                    |
| FBO title, beneficial-owner records held only by the partner     | Characterisation is arguable; proof depends on records that just became inaccessible      | Reduced by title, but the bank must be able to _show_ the funds are not the partner's     | Bank can resist only if it can identify whose funds these are         | Depositor in principle; unprovable in practice; funds frozen while it is litigated                        |
| FBO title + bank-held, daily-reconciled beneficial-owner records | Pool is identifiable and attributable; distribution is arithmetic, not litigation         | Waived in the account agreement; the bank knows the money is not the partner's            | Bank answers the levy with a record                                   | Depositor, with a provable balance                                                                        |
| Individual accounts in the customer's own name                   | Irrelevant — the partner never held the money                                             | None against customer accounts                                                            | None                                                                  | Depositor. Direct. This is the boring, correct answer                                                     |
| Safeguarding account (EU/UK EMI/PI)                              | Funds outside the institution's estate; asset pool pays users in priority                 | Account documentation must exclude any other person's interest in the funds               | Resisted by the statutory characterisation, provided segregation held | Beneficiary of a segregated pool — **not** an insured depositor. There is no deposit insurance on e-money |

Two things follow that programme teams routinely get wrong.

**Set-off is a real, mechanical risk, not a lawyer's hypothetical.** A bank's standard account terms
usually give it a right of set-off against the account holder. If the account holder of record is
the partner and the title carries no fiduciary designation, the bank's own systems may be capable of
applying customer money to the partner's debts. The fix is three things together, and all three:
express fiduciary titling in the deposit account records; a contractual waiver of set-off and of any
security interest over the custodial account; and a system-level block preventing the account from
being included in any set-off, sweep, or collections process. The third one is engineering — a flag
on the account that the collections and treasury paths respect.

**The customer's legal position differs by regime, and the app usually claims otherwise.** A US
custodial-account customer may be an insured depositor _if_ the pass-through conditions are met. An
EU/UK e-money holder is never an insured depositor; they hold a claim on a safeguarded pool. Product
copy that says "your money is protected" without distinguishing these is a conduct problem in both
jurisdictions and, in the US, engages part 328 subpart B directly.

## 3. Pass-through deposit insurance, precisely

The governing rule is **12 CFR 330.5** — _Recognition of deposit ownership and fiduciary
relationships_. Its source citations remain 63 FR 25756 (11 May 1998) and 64 FR 15656 (1 April
1999); the text is **unchanged** as of the eCFR current-as-of date checked (4 September 2026). It is
short, and it is the whole ballgame.

| Provision       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The engineering obligation it creates                                                                                                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **330.5(a)(1)** | The FDIC presumes deposited funds are owned as indicated in the deposit account records of the insured institution                                                                                                                                                                                                                                                                                                                                               | The account title and the deposit account records are the _default_ answer. If they say "Partner Inc.", that is who the FDIC believes owns the money                                                                                                                           |
| **330.5(a)(2)** | For commingled custodial deposits, a beneficial owner's insured interest may be determined on a fractional or percentage basis — the same share of the insured pool as their share of the commingled funds                                                                                                                                                                                                                                                       | Per-owner balances must be exact enough that fractions sum correctly. This is where an unattributed residual becomes everybody's problem                                                                                                                                       |
| **330.5(b)(1)** | A fiduciary relationship must be **expressly disclosed, by way of specific references, in the deposit account records** of the insured institution                                                                                                                                                                                                                                                                                                               | Account titling is a controlled artifact with a required form. It is set at account opening and must be verifiable in the core, not in a side agreement                                                                                                                        |
| **330.5(b)(2)** | The details of the relationship and the beneficial owners' interests must be **ascertainable** either from the institution's deposit account records **or** from records maintained in good faith and in the regular course of business by the depositor or by a person or entity that has agreed to maintain records for the depositor                                                                                                                          | This is the sentence the whole BaaS industry leans on — and it says _ascertainable_, in _good faith_, in the _regular course of business_. A file nobody has ever read, in a format nobody has ever parsed, held by a company that has stopped answering, is not ascertainable |
| **330.5(b)(3)** | Multi-tier chains: either every level is expressly indicated in the institution's records with the names and interests at that level, or the institution's records disclose that multiple levels exist and the remaining levels are held in the parties' own records. Critically: **no person in the chain may claim to be acting in a fiduciary capacity unless the possible existence of such a relationship is revealed at some previous level in the chain** | A middleware tier that the bank's records do not reveal is fatal to every tier below it. The bank must know that its account holder is itself holding for others, and record that fact                                                                                         |
| **330.5(b)(4)** | Narrow exceptions for negotiable instruments and deposit obligations forwarded for collection by agents                                                                                                                                                                                                                                                                                                                                                          | Not a BaaS route                                                                                                                                                                                                                                                               |

Related, and frequently conflated: **12 CFR 330.7** insures funds deposited by an agent, custodian
or nominee for a principal _to the same extent as if deposited in the name of the principal_, and
treats funds held for two or more persons jointly under the joint-account rules. 330.7 is the
coverage mechanic; 330.5 is the evidentiary condition on getting there.

### 3.1 What fails pass-through in practice

Every one of these is a real architecture, and every one of them fails.

| Architecture                                                                                                                                                        | Which condition it fails                   | Why it fails                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account titled "Partner Inc." or "Partner Inc. Operating — Program", no fiduciary reference in the core's account records                                           | 330.5(b)(1)                                | The presumption in (a)(1) applies. The FDIC believes the partner owns the money, and the partner's creditors will agree                                                                           |
| FBO title, but per-owner balances exist only inside the middleware's platform, never transmitted to the bank, never parsed by the bank, never tested                | 330.5(b)(2)                                | "Ascertainable" is tested on the day the middleware is dark. A system the bank has never read from is not a record the bank can rely on                                                           |
| Bank → middleware → programme → end user, and the bank's records name only the middleware as account holder with no indication that further tiers exist             | 330.5(b)(3)                                | The chain is broken at the first hop. No lower tier may claim fiduciary capacity because the possibility was never revealed above it                                                              |
| Partner's own corporate cash — float, revenue, an interchange reserve, a fraud-loss buffer — sits in the same FBO pool                                              | 330.5(a)(2) and the trust characterisation | The fractional determination is unreliable and the pool is contaminated. This also destroys the insolvency argument in §2                                                                         |
| Per-owner balances are the partner's _display_ balance: they include pending card authorisations and unsettled ACH, so they do not sum to the bank's ledger balance | 330.5(a)(2)                                | The fractions do not sum to 1. Somebody's insured amount is wrong, and nobody knows whose                                                                                                         |
| Beneficial owners are recorded but their **ownership category** is not (single, joint, certain retirement, revocable trust)                                         | 330.5 read with part 330 generally         | Coverage is per owner **per ownership category** and must aggregate with that owner's other deposits at the same institution. Without a category code, the calculation cannot be performed at all |
| Multi-bank sweep: balances are split across several banks by an allocation the partner computes and neither bank mirrors                                            | 330.5(b)(2) at every bank                  | Each bank must independently know its own share per owner. "The sweep provider knows" is the same failure as "the middleware knows"                                                               |
| Owner identity is a pseudonymous programme key with no name, tax identifier or address held by the bank                                                             | 330.5(b)(2)                                | A key is not an owner. The record must identify a person the FDIC can pay                                                                                                                         |

The design rule that follows: **treat pass-through as a property the bank must be able to prove
unilaterally on any given day, not as a status conferred by a contract clause.** Test it the way you
would test a backup — by restoring it, from the bank's side, with the partner assumed absent (L8).

## 4. The FDIC custodial-account recordkeeping proposal — status, then content

Get the status right, because it is the most commonly mis-stated item in this domain in both
directions. People assert it is finalised (it is not) and people assert it was withdrawn (it was
not).

| Fact                       | Verified position on 2026-09-10                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instrument                 | _Recordkeeping for Custodial Accounts_, **RIN 3064-AG07**, notice of proposed rulemaking                                                               |
| Publication                | **2 October 2024**, **89 FR 80135**, FR document 2024-22565                                                                                            |
| Original comment deadline  | 2 December 2024                                                                                                                                        |
| Extension                  | 89 FR 91586, 20 November 2024, extending the comment period                                                                                            |
| Comments closed            | **16 January 2025**                                                                                                                                    |
| Projected final rule       | **March 2025** in the Unified Agenda timetable — that date **lapsed**                                                                                  |
| Later Unified Agenda entry | **None found.** The most recent Unified Agenda entry for this RIN is the Fall 2024 edition; requests for later editions return that same entry         |
| Finalised?                 | **No.** 12 CFR part 375 does not exist in the current CFR (the eCFR returns no such part)                                                              |
| Withdrawn?                 | **No.** No withdrawal notice for RIN 3064-AG07 appears in the Federal Register, and it was **not** among the proposals the FDIC withdrew in March 2025 |
| Net status                 | **Stalled — neither finalised nor withdrawn.** Say exactly this whenever you cite it                                                                   |

Everything that follows in this section is **proposed content, not law**. Cite it that way every
time, in every document, including internal ones — a design note that says "the rule requires" about
an unfinalised proposal will be quoted back at you.

### 4.1 The proposed content, as a design target

| Element (proposed)             | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New CFR part                   | 12 CFR part 375, _Requirements for Accurate Custodial Deposit Accounts with Transactional Features and Prompt Payment of Deposit Insurance to Depositors_                                                                                                                                                                                                                                                                                                                                            |
| Scope                          | Custodial deposit accounts **with transactional features**: established for the benefit of beneficial owners; holding commingled deposits of multiple beneficial owners; and a beneficial owner may authorise or direct a transfer through the account holder to a party other than the account holder or beneficial owner                                                                                                                                                                           |
| Size threshold                 | **None on the institution.** Unlike part 370, it would apply regardless of the IDI's size                                                                                                                                                                                                                                                                                                                                                                                                            |
| Minimum beneficial owners      | **None.** No floor on the number of beneficial owners in an account                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Records required               | The **beneficial owners** of the account, the **balance attributable to each**, and the **ownership category** in which each holds the funds                                                                                                                                                                                                                                                                                                                                                         |
| Reconciliation                 | **No less frequently than at the close of business daily**, with the proposal expressly acknowledging that variances arise from unposted transactions and transaction timing                                                                                                                                                                                                                                                                                                                         |
| Output format                  | A prescribed standardised electronic file format — **appendix A** to the proposed part, one row per beneficial owner — with **appendix B** supplying ownership right and capacity codes                                                                                                                                                                                                                                                                                                              |
| Policies and procedures        | Written policies and procedures to achieve compliance                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Annual certification           | Signed by the CEO, COO or highest-ranking official, stating that the IDI has implemented **and tested** the recordkeeping requirements and is in compliance                                                                                                                                                                                                                                                                                                                                          |
| Annual report                  | Material changes to IT systems since the prior report; the list of account holders maintaining in-scope custodial accounts with total balances and total beneficial-owner counts; **the results of the IDI's testing**; and **the results of any independent validation of records maintained by third parties**                                                                                                                                                                                     |
| Exemptions                     | An enumerated list of roughly ten categories, including trust accounts under 12 CFR 330.10/330.12, government depositors, broker-dealer and investment-adviser accounts, IOLTA, employee benefit and retirement plans under 330.14, real-estate/title/qualified-intermediary accounts, mortgage-servicer custodial accounts, accounts where law prohibits disclosing beneficial-owner identity, a limited exemption for deposit-placement/reciprocal networks, and certain housing security deposits |
| Relationship to existing rules | The proposal positions itself as complementing 12 CFR 360.9 and 12 CFR part 370, and notes the FDIC will continue to consider whether amendments to part 370 are warranted                                                                                                                                                                                                                                                                                                                           |

### 4.2 Part 370 — the rule that already exists

12 CFR part 370, _Recordkeeping for Timely Deposit Insurance Determination_, is **in force** (current
as of 8 September 2026) and is the template the proposal borrows from.

|                 | 12 CFR part 370 (in force)                                                                                               | Proposed 12 CFR part 375 (proposal)                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Applies to      | "Covered institutions": IDIs with **2 million or more deposit accounts**, plus voluntary electors                        | Any IDI holding custodial deposit accounts with transactional features, **regardless of size**                         |
| Focus           | The whole deposit book                                                                                                   | Custodial accounts with transactional features                                                                         |
| Core capability | IT systems that calculate deposit insurance per part 330 and can restrict access to uninsured portions                   | Records of beneficial owner, balance per owner, ownership category                                                     |
| Timing          | Insurance calculation **within 24 hours** of the FDIC's appointment as receiver                                          | Reconciliation **daily at close of business**; records available for prompt determination                              |
| Format          | Appendix A ownership right and capacity codes; appendix B output files (Customer, Account, Account Participant, Pending) | Appendix A prescribed file, one row per beneficial owner; appendix B ownership right and capacity codes                |
| Assurance       | Annual certification and a deposit insurance coverage summary report                                                     | Annual certification plus an annual report including testing results and independent validation of third-party records |

### 4.3 Build to it now — the argument, plainly

Build the proposed capability now, before and irrespective of any final rule. Four reasons, none of
which depends on the rule being finalised.

1. **12 CFR 330.5 already conditions pass-through on ascertainable records.** The proposal does not
   create the obligation to know who owns what; it specifies a format and a cadence for something
   the insurance rule has required since 1998. A bank whose records are not ascertainable is already
   exposed, today, with no new rule needed.
2. **The examination expectation exists independently.** Supervisors ask custodial-account questions
   at every exam of a bank with a meaningful programme book, and the proposal is a published,
   citable statement of what the FDIC believes it needs at 4pm on a Friday. Declining to build to a
   published statement of the resolution authority's needs is a position you will have to defend.
3. **Every enforcement action in this space assumes the capability.** A consent order that requires
   a lookback, a customer-level remediation or an attributed shortfall calculation is unexecutable
   without per-owner historical records. The order will not accept "we cannot" as an answer.
4. **The retrofit cost under duress is a multiple of the build cost in calm.** Retrofitting
   beneficial-owner history onto an omnibus estate after the fact means reconstructing years of
   attribution from a partner's exports, under a deadline, with a consultant billing.

The only thing the proposal's status changes is your right to choose the _format_. Build the
capability; make the export format a versioned adapter (B2) so that a final rule — in whatever
shape — is a mapping change, not a rebuild.

## 5. What the bank must be able to prove about its ledger

This is the core of the file. Ten numbered requirements. Each is buildable, each is testable, and a
programme that cannot demonstrate all ten should not be onboarded.

### L1 — A bank-controlled record of beneficial ownership, not a copy of the partner's

The bank holds, in systems the bank operates and can read without the partner, a record of every
beneficial owner in every custodial account: a stable owner identifier, the identifying attributes
needed to pay a person (legal name, tax identifier where lawfully held, address), the programme and
tier they belong to, and the effective-dated history of all of it. A nightly file dropped in an S3
bucket and never parsed is not this. The test is: **can the bank's own systems answer "who owns this
money" with the partner's platform switched off?**

The distinction between a _copy_ and a _record_ is that a record is validated on receipt, versioned,
reconciled, queried in production, and covered by the bank's own retention and audit controls. Reject
the file on receipt if it fails validation; a silently accepted bad file is worse than no file,
because it creates the appearance of a record.

### L2 — Ownership-category tagging per beneficial owner

Every beneficial owner carries an ownership right and capacity code, sourced from the code set the
resolution authority uses (part 370 appendix A today; proposed part 375 appendix B if finalised).
Not per account, not per programme — **per beneficial owner per interest**, because a single person
may hold a single-ownership interest and a joint interest in the same programme. A missing category
code is a hard break (L9), not a data-quality warning: without it no insurance determination is
possible for that owner.

### L3 — Three-way daily reconciliation at close of business

Two-way reconciliation between the partner's sub-ledger and the bank's ledger is the industry norm
and it is insufficient. It cannot detect the case where both are wrong in the same direction, and it
cannot detect that the money is not actually at the institution. Reconcile **three** legs, every
business day, at a defined close of business:

- **Leg A — partner sub-ledger ↔ bank ledger.** Sum of per-owner balances in the partner's file
  against the bank's per-owner sub-ledger positions, owner by owner, not in aggregate.
- **Leg B — bank ledger ↔ custodial account balance at the institution.** Sum of the bank's per-owner
  positions against the actual ledger balance of the custodial deposit account.
- **Leg C — bank ledger ↔ the bank's general ledger deposit liability.** The programme's deposits
  must land in the financial statements and reconcile to them (B3). A programme book that does not
  tie to the GL is a reporting defect and a capital/liquidity misstatement.

### L4 — In-flight differences bounded and _explained_, never netted to zero

The near-universal broken design:

```python
# BROKEN. Two errors of opposite sign cancel and the check passes.
delta = sum(partner_balances) - bank_omnibus_balance
assert abs(delta) < TOLERANCE, "reconciliation failed"
```

A single netted tolerance hides everything it is supposed to find: a duplicated credit and a missing
credit of similar size net to nothing. A tolerance sized to accommodate normal in-flight volume is,
by construction, large enough to hide a material misattribution.

The fix is to decompose the difference into named, individually identified, individually aged
in-flight items, and require the **residual after decomposition to be exactly zero**.

```python
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

@dataclass(frozen=True)
class InFlightItem:
    """One named, dated reason why two legs legitimately differ."""
    kind: str                      # "ach_credit_in_transit", "card_auth_uncleared", ...
    reference: str                 # the originating instruction identifier (B13)
    amount_minor: int              # signed, minor units — never float (finance-expert)
    expected_clear: date           # when this item must be gone
    beneficial_owner_id: str | None  # None only for genuine pool-level items

@dataclass
class ThreeWayResult:
    as_of: date
    leg: str                                     # "A", "B" or "C"
    left_minor: int
    right_minor: int
    explained: list[InFlightItem] = field(default_factory=list)

    @property
    def gross_delta_minor(self) -> int:
        return self.left_minor - self.right_minor

    @property
    def residual_minor(self) -> int:
        return self.gross_delta_minor - sum(i.amount_minor for i in self.explained)

    def overdue(self) -> list[InFlightItem]:
        """An in-flight item past its expected clearing date is a BREAK, not an explanation."""
        return [i for i in self.explained if i.expected_clear < self.as_of]


def assert_reconciled(r: ThreeWayResult) -> None:
    if r.residual_minor != 0:
        raise ReconciliationBreak(leg=r.leg, as_of=r.as_of, amount=r.residual_minor)
    if r.overdue():
        raise AgedInFlight(leg=r.leg, as_of=r.as_of, items=r.overdue())
```

Two rules make this work in production. **An in-flight item past its expected clearing date stops
being an explanation and becomes a break** — otherwise "in transit" becomes the drawer everything is
swept into. And **the sum of explanations must be attributable**: an in-flight item with
`beneficial_owner_id is None` is permitted only for genuinely pool-level movements (an accrued
interest posting yet to be allocated, a scheme settlement), is separately capped, and is reported to
the programme owner monthly. Cross-link `finance-expert` for the underlying reconciliation contract
and break ownership; do not reimplement it here.

### L5 — Full-chain resolution for multi-tier programmes

Where a middleware provider sits between the bank and one or more programmes, the bank's records
must resolve the whole chain, not the first hop. Concretely: the bank's deposit account records must
indicate that its account holder is itself holding for others (330.5(b)(3)), and the bank's
beneficial-owner record must carry, for each owner, the full path — custodial account → tier-1 party
→ programme → owner — with effective dates on every edge. A programme that migrates from one
middleware to another mid-life must produce a _dated_ re-parenting event, not an overwrite.

The chain is also the unit of concentration measurement (B15). Measure exposure at the tier that
actually fails: a single middleware provider carrying eleven programmes is one dependency, not
eleven.

### L6 — Production of the prescribed export as a tested capability with an SLA

The bank can generate, on demand, the full beneficial-owner export in the prescribed format — one
row per beneficial owner, with balance and ownership category — for any custodial account or for
the whole book, as at any specified close of business. This is a **capability with a measured
elapsed time**, not a documented procedure.

- **Target**: produced within the resolution timeframe you are designing to. Part 370's in-force
  standard is a deposit-insurance calculation **within 24 hours** of the FDIC's appointment as
  receiver; design to that even if part 370 does not apply to you by size.
- **Tested**: at a stated frequency (monthly for the largest programmes, quarterly at minimum), by
  actually running it, on production data, end to end, and recording the elapsed time and the row
  counts.
- **SLA'd**: the elapsed time is a monitored metric with a threshold that pages (B4). A capability
  that has degraded from four hours to thirty-one hours since the last test is a finding you want to
  discover on a Tuesday.
- **Format-versioned**: the export writer is a versioned adapter over a stable internal model (B2),
  so a change to the prescribed appendix is a mapping change.

### L7 — Point-in-time reconstruction of any past close of business

The bank can reproduce the exact per-owner position as at any past close of business, from an
append-only, effective-dated record with a full audit trail. This is the append-only ledger contract
and the threefold-time model from `finance-expert` (**M1, M3, M10**) applied to the programme book —
do not build a second one here, and do not accept a design that mutates balances in place.

```sql
-- Per-owner position as at a past close of business.
-- No UPDATE exists anywhere in this path; value time and knowledge time are separate.
SELECT bo.beneficial_owner_id,
       bov.ownership_category_code,
       SUM(p.amount_minor) AS balance_minor
FROM   posting p
JOIN   beneficial_owner_version bov
       ON  bov.beneficial_owner_id = p.beneficial_owner_id
       AND :as_of >= bov.effective_from
       AND :as_of <  bov.effective_to
JOIN   beneficial_owner bo ON bo.beneficial_owner_id = bov.beneficial_owner_id
WHERE  p.custodial_account_id = :account
  AND  p.value_date  <= :as_of              -- when it happened
  AND  p.recorded_at <  :cob_cutoff         -- what we knew at the time
GROUP  BY 1, 2;
```

The `recorded_at < :cob_cutoff` predicate is what makes the answer _reconstruct_ rather than
_restate_. Without it you produce today's view of a past date, which is a different number and, in a
dispute, the wrong one (B18).

### L8 — Independence from the partner's cooperation

Assume, as the design case, that at the moment you need the data the counterparty is **insolvent and
unresponsive**: no support, no API, no engineer to call, possibly an administrator instructing staff
not to assist. Three mechanisms, all three required, none sufficient alone.

| Mechanism                      | What it means concretely                                                                                                                                                                                                                                                                                                            | How it fails if done badly                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Escrowed data**              | A scheduled deposit — daily for balances, at least daily for the owner master and category codes — into storage the bank controls, in a documented, self-describing format, with a schema version and a checksum                                                                                                                    | Escrow of the partner's _application_, or of an encrypted blob whose key is held by the partner, or a format only the partner's code can read     |
| **Contractual step-in rights** | The right to take over operation of the programme's records, to instruct the partner's subcontractors directly, to obtain source data on demand and on termination, and to require assistance for a defined period after termination — surviving insolvency and binding on an administrator to the extent the governing law permits | A right to "reasonable cooperation" with no defined artefacts, no timeframe, and no consequence                                                   |
| **Tested restore**             | A rehearsal, at a stated cadence, in which the bank produces the L6 export **using only escrowed data**, with the partner's systems treated as unavailable, measured end to end, with the gaps written down and closed                                                                                                              | A tabletop discussion; a restore performed with the partner's help; a restore that produces a file nobody validates against the prescribed format |

Write the restore test's acceptance criterion as a number: _produce a valid prescribed-format export
for programme X as at the last close of business, from escrow only, in under N hours, with zero
unattributed owners and zero missing category codes._ Anything softer will pass forever and prove
nothing.

### L9 — A break taxonomy specific to this arrangement

Generic reconciliation break categories are useless here because they do not distinguish "timing"
from "we do not know whose money this is". Classify every break at detection, assign an owner, and
age it. A break with no owner and no age is not a break, it is a rumour.

| Class                                     | Typical cause                                                                                      | Attributable to an owner? | Acceptable ageing           | Escalation                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| **T1 Settlement in transit**              | ACH/SEPA credit or debit between origination and settlement; wire after cut-off                    | Yes                       | To expected clear date only | Aged item → break                                                                      |
| **T2 Authorisation vs clearing**          | Card authorisation held on the partner's display balance, not yet cleared to the bank              | Yes                       | Scheme clearing window      | Aged item → break; recurring → design defect                                           |
| **T3 Unposted partner transaction**       | Partner posted, bank has not received or has rejected the instruction                              | Yes                       | Same day                    | Next business day                                                                      |
| **T4 Partner posting error**              | Duplicate, reversed-and-re-sent, wrong owner, wrong sign                                           | Yes, after investigation  | 2 business days             | Immediate to programme owner                                                           |
| **T5 Fee, interest or rebate divergence** | Partner accrues monthly, bank accrues daily (B10); fee computed on different balance basis         | Yes                       | 1 accrual cycle             | Product definition defect (`products-and-servicing.md`)                                |
| **T6 Return / chargeback timing**         | Return or chargeback recognised at different times on each side                                    | Yes                       | Scheme/rules window         | Aged → break                                                                           |
| **T7 Cross-bank sweep allocation drift**  | Multi-bank programme where allocation is computed once and mirrored inconsistently                 | Sometimes                 | Same day                    | Immediate — this is a part 328 disclosure problem too                                  |
| **T8 Commingled partner funds**           | Partner float, revenue or reserve inside the custodial pool                                        | No                        | **Zero**                    | Immediate; stop-the-line; contract breach                                              |
| **T9 Unattributed residual**              | Money in the account that no owner claims, or owner balances exceeding the account balance         | **No**                    | **Zero**                    | Immediate; programme freeze threshold; board-reportable above a set amount             |
| **T10 Unknown or unmapped owner**         | Owner present in balances, absent from the owner master; or present with no identifying attributes | **No**                    | **Zero**                    | Immediate; blocks the L6 export; no new account opening on the programme until cleared |
| **T11 Missing ownership category**        | Owner known, category code absent or invalid                                                       | Partially                 | **Zero**                    | Immediate; no insurance determination possible for that owner                          |
| **T12 Ledger divergence at rest**         | Same posting present on both sides with different amounts or dates                                 | Yes                       | Zero                        | Immediate; indicates a translation or rounding defect (`finance-expert`)               |

T8 through T11 are the ones that end programmes. They are not "operational noise"; they are the
direct evidence that pass-through would fail. Track their **count and value separately** from the
timing classes, and never report them in a single blended "break rate".

### L10 — Independent validation of the partner's records

Once a year at minimum — and the proposed part 375 annual report would require reporting its results
— an independent party validates that the partner's records agree with the bank's for a statistical
sample of owners, tracing to source. Independent means not the programme team and not the partner:
internal audit, or an external firm. The output is a sample size, an exception rate, and a list of
exceptions with dispositions, not an opinion.

## 6. The failure playbook

### 6.1 What actually goes wrong

The documented pattern — set out in the FDIC's own rationale for the 2024 proposal (a proposal), and
consistent across the third-party failures that produced it — runs in a fixed order.

1. **Divergence accumulates unnoticed.** Reconciliation is two-way and netted (L3–L4). Small errors of
   opposite sign cancel. A tolerance sized for in-flight volume absorbs a growing real difference.
   Nobody is looking at unattributed residual as a separate number.
2. **The middleware or programme operator enters distress.** File delivery becomes late, then
   partial, then stops. Support degrades. This is the last moment at which the data could have been
   captured cleanly, and it passes without anyone treating it as an event.
3. **The bank discovers its own records are one omnibus balance and a stale file.** The per-owner
   detail the bank thought it had is either absent, or present but not validated, or present in a
   format nobody has ever successfully parsed under time pressure.
4. **Balances freeze.** This is not malice or slowness. A bank cannot lawfully pay out amounts it
   cannot attribute, and it cannot attribute them. Customers who did nothing wrong lose access to
   money that exists.
5. **A shortfall appears and cannot be attributed.** The pool is smaller than the sum of claimed
   balances, and there is no record from which to determine whose claim is overstated. The
   difference may be a partner's misappropriation, an accumulated posting error, or a duplicate — and
   without records the three are indistinguishable.
6. **Pro-rata becomes the only available distribution.** Every owner takes the same percentage
   haircut. Owners whose balances were correct subsidise owners whose balances were wrong. This is
   the outcome the recordkeeping requirements exist to prevent.

Be precise about attribution when you write this up internally: the safe ground is the FDIC's
published rulemaking rationale and the structural mechanics above. Do not assert specifics about any
named failure that you cannot source.

### 6.2 The pre-emptive controls that make it survivable

| Failure stage            | The control that would have prevented it                                                                                                                               | Where it lives               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Divergence accumulating  | Three-way reconciliation with zero residual after decomposition (L3–L4)                                                                                                | Daily batch, monitored       |
| Divergence accumulating  | T8–T11 tracked and reported separately from timing breaks                                                                                                              | Break taxonomy (L9)          |
| Distress unnoticed       | Partner financial and operational health monitoring with defined triggers: late file delivery, missed SLAs, key-person departures, funding events, audit qualification | Ongoing monitoring (§7)      |
| Data lost at distress    | Escrow that is continuous and independent of the partner's cooperation (L8)                                                                                            | Contract + daily pipeline    |
| Records unusable         | Tested restore producing the prescribed export from escrow only, with a measured elapsed time (L6, L8)                                                                 | Quarterly exercise           |
| Freeze                   | Bank-controlled beneficial-owner record with category codes (L1–L2)                                                                                                    | Bank core / programme ledger |
| Unattributable shortfall | Per-owner append-only history with point-in-time reconstruction (L7)                                                                                                   | Ledger design                |
| Pro-rata haircut         | All of the above, plus a documented shortfall-allocation policy agreed _before_ it is needed                                                                           | Programme governance         |

### 6.3 The wind-down runbook

Six phases. Each has an owner, an entry trigger, an evidence artefact and a clock (B4, B11). Rehearse
it; a runbook that has never been executed is a document, not a control.

| Phase              | Entry trigger                                                                                    | Actions                                                                                                                                                                                                                                                                                                      | Evidence produced                                                                                             | Clock                                      |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **1. Freeze**      | Distress trigger met, or termination notice served, or T9/T10 residual above the board threshold | Stop new account opening on the programme; stop new inbound funding; decide explicitly whether outbound is permitted and on what basis; notify supervisor                                                                                                                                                    | Freeze decision record with named approver and rationale; supervisor notification                             | Same business day                          |
| **2. Snapshot**    | Immediately on freeze                                                                            | Take an immutable, checksummed snapshot of: the bank's per-owner positions, the partner's last delivered file, the custodial account balance, all in-flight items, and the escrow set. Seal it                                                                                                               | Snapshot manifest with hashes; storage location; access log                                                   | Within hours                               |
| **3. Reconcile**   | Snapshot sealed                                                                                  | Run the three-way reconciliation against the snapshot. Decompose the difference fully. Age every in-flight item. Produce the residual                                                                                                                                                                        | Reconciliation pack: three legs, explained items, residual, break classification                              | 1–2 business days                          |
| **4. Attribute**   | Reconciliation complete                                                                          | Resolve every owner to an identified person with a balance and an ownership category. List unattributed owners and unattributed value explicitly and separately. Apply the shortfall-allocation policy if a shortfall exists                                                                                 | The prescribed-format export; an unattributed exceptions register; a shortfall attribution memorandum         | Within the L6 SLA                          |
| **5. Communicate** | Attribution has a defensible position — not before                                               | Customer notification: what has happened, what their balance is, what protection applies (and does not), what happens next and when. Regulator reporting. Partner/administrator correspondence. Ensure statements about insurance comply with 12 CFR part 328 subpart B, including naming the institution(s) | Approved customer communications with legal/compliance sign-off; regulatory filings; a complaints intake plan | Per the applicable notification obligation |
| **6. Distribute**  | Attribution complete and approved                                                                | Return funds: transfer to a receiving institution, pay out directly, or distribute pro-rata under the shortfall policy. Reconcile the distribution back to the attribution, owner by owner, to zero                                                                                                          | Distribution reconciliation to zero; residual balance disposition; closure report                             | Defined per programme                      |

The sequencing is not negotiable. Communicating before attribution produces numbers you will have to
correct in public. Distributing before reconciliation produces preferences you cannot unwind.

## 7. Oversight of the partner is a regulated obligation, not a commercial one

The operative US framework is the **interagency guidance on third-party relationships: risk
management**, issued **7 June 2023** (SR 23-4 / FDIC FIL-29-2023 / OCC Bulletin 2023-17), which
replaced each agency's prior general guidance. It structures oversight across the relationship life
cycle: planning; due diligence and third-party selection; contract negotiation; ongoing monitoring;
and termination. The full third-party regime — including DORA, the UK operational-resilience
regime, critical-third-party designation, subcontractor inventories and concentration measurement
(B15, B16) — belongs to `resilience-and-operations.md`; this section covers what is specific to a
partner that holds your customers.

### 7.1 Due diligence before contracting

Beyond the standard financial, legal and security review, a custodial programme demands answers to
questions that are specific to holding other people's money:

- **Where do the beneficial-owner records physically live**, in what schema, and who else can read
  them? Name the subcontractors, including the cloud region and any offshore processing.
- **Can the partner produce, today, a per-owner export with ownership categories** for an existing
  client? Ask to see one, redacted. If they cannot, the capability does not exist.
- **What is the partner's own reconciliation practice** — legs, frequency, tolerance, break ageing,
  who owns breaks? Ask for the last three months of break reports, not a policy document.
- **What is under the partner?** Sub-programmes, sub-tiers, other banks. A middleware provider with
  three other sponsor banks is a concentration and a data-comingling risk you are inheriting.
- **What happens to the records on the partner's insolvency** under the partner's own governing law?
- **What is the growth plan**, and against what compliance capacity (§8)?

### 7.2 The contract terms that must exist

| Term                            | What it must actually say                                                                                                                                                                                                                  | Why the usual version fails                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| **Audit and access**            | Right for the bank, its internal audit, its external auditor and its regulators to audit the partner and its subcontractors on notice, on site, with access to systems and records — not just to a SOC report                              | "Right to receive the annual SOC 2" gives you a scoped opinion on controls you did not choose            |
| **Data rights and escrow**      | The bank owns, and may take at any time, the beneficial-owner master, balances, transaction history, category codes and mapping keys, in a documented format; continuous escrow with a schema version; survives termination and insolvency | "Data will be provided on request in a mutually agreed format" is unusable at the only moment it matters |
| **Sub-outsourcing consent**     | Prior written consent for material subcontractors; a maintained register; notice of change; flow-down of these same terms; the bank's right to object                                                                                      | Silent assignment of the records function to a fourth party the bank never assessed                      |
| **Service levels**              | File delivery time and completeness; break resolution times by class; export production time; incident notification within a stated number of hours; with credits **and** a termination trigger                                            | SLAs on API uptime and none on data delivery or record quality                                           |
| **Termination and assistance**  | Termination for convenience with a defined notice; immediate termination on defined triggers; a mandatory assistance period after termination at agreed rates; obligation to support migration to a named successor                        | A 12-month notice period with no assistance obligation, so the partner exits on day one of the notice    |
| **Step-in**                     | Right to assume operation of the record-keeping function, instruct subcontractors directly, and access systems, on defined triggers                                                                                                        | A "cooperation" clause with no artefacts and no trigger                                                  |
| **Account control and set-off** | Express fiduciary titling; the partner disclaims any beneficial interest; the bank waives set-off and any security interest over the custodial account; no third party may take an interest                                                | Standard account terms silently preserve set-off over customer money                                     |
| **Compliance flow-down**        | The partner and its sub-programmes must comply with named obligations — AML/CFT, sanctions, consumer protection, marketing and insurance-representation rules — with the bank's right to review and veto marketing                         | "Partner shall comply with applicable law", which allocates nothing                                      |
| **Records retention**           | Retention periods that meet the bank's obligations, surviving termination, with a delivery-then-deletion protocol                                                                                                                          | Partner's own retention schedule, shorter than the bank's lookback needs (§8)                            |

### 7.3 Ongoing monitoring with real telemetry

Attestations are lagging, self-reported and uncorrelated with failure. Monitor the programme the way
you would monitor a production dependency: with metrics the bank computes itself.

| Signal                                                           | Source                                 | What it detects                                            |
| ---------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| File delivery time and completeness, daily                       | Bank's ingestion pipeline              | Partner operational distress, weeks before it is announced |
| Reconciliation break value and age, by class (L9)                | Bank's reconciliation engine           | Ledger divergence and attribution failure                  |
| Unattributed value and unmapped-owner count                      | Bank's programme ledger                | The specific failure that freezes customer funds           |
| Export test currency and elapsed time                            | L6 test log                            | Erosion of the capability you are relying on               |
| Restore-from-escrow test result                                  | L8 exercise                            | Whether independence is real                               |
| Programme growth rate versus approved plan                       | Bank's account and volume data         | Compliance capacity outrunning (§8)                        |
| Complaint volume and theme; chargeback and return rates          | Bank's complaints and payments data    | Conduct issues before the regulator finds them             |
| KYC exception rate, alert backlog, SAR volume per 1,000 accounts | `financial-crime-programme.md`         | Financial-crime capacity relative to volume                |
| Subcontractor register deltas                                    | Contractual notice + independent check | Silent re-outsourcing of the records function              |

The risk assessment for each programme is refreshed at least annually and on trigger — a material
growth step, a new tier, a new product with transactional features, a change of middleware, an
adverse event at the partner. Board reporting carries programme-level health, not an aggregate:
value at risk per programme, unattributed value, export capability status, and the exit-test result
(§11). See §12 for the pack.

## 8. Compliance capacity must scale with programme volume

The enforcement pattern in bank-fintech arrangements is not landing on ledger rules. It is landing
on **BSA/AML capacity that did not scale with the payment volume the bank took on**.

The documented example: an OCC consent order (reported as docket **AA-ENF-2025-21**, made public
**21 May 2026**) against a bank found to have _"significantly expanded its payment processing
capabilities relative to its size"_ without a corresponding expansion of its compliance programme.
The remedies follow the standard shape: a compliance committee of the board; a 90-day action plan;
engagement of an independent BSA consultant; an overhaul of customer due diligence; a risk-based
review of suspicious activity; a **SAR lookback**; and staffing. _(Verification note: the substance
of this order is taken from the research digest; on 2026-09-10 the OCC's enforcement search and
newsroom were not retrievable to confirm the docket number and date directly. Confirm before citing
it externally.)_

The engineering consequence is precise and it is not "hire more people".

### 8.1 Volume-indexed tripwires

Compliance capacity must be a **monitored ratio to volume**, with automatic escalation, in the same
way a service's error budget is monitored against traffic. Fixed headcount plans and annual budget
cycles cannot track a programme that triples in a quarter.

| Capacity dimension                | Index it against                                                                   | Tripwire (illustrative — calibrate to your risk assessment)                 | Automatic action when breached                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Transaction monitoring throughput | Alerts generated per analyst per day; alert backlog age                            | Backlog older than the review SLA; alerts/analyst above the tested capacity | Freeze programme growth; escalate to the BSA officer and the programme committee           |
| CDD/EDD                           | New accounts per period vs onboarding review capacity; refresh backlog             | Refresh backlog beyond policy period; exception rate above threshold        | Throttle onboarding on the programme; report to the board committee                        |
| SAR capacity                      | SARs filed per period; median days from alert to filing vs the regulatory deadline | Filing latency approaching the deadline; unfiled decisions ageing           | Escalate; add capacity before the deadline, not after                                      |
| Sanctions screening               | Screened population growth; hit rate; manual review queue age                      | Queue ageing past same-day; tuning stale relative to list changes           | See B12 — screening is a property of the counterparty book, `financial-crime-programme.md` |
| Programme growth vs plan          | Accounts and payment value vs approved programme plan                              | Above plan by a defined margin                                              | Growth gate: no further volume until capacity is re-approved                               |

Wire these as monitors that fire before the threshold is crossed, not reports that describe it after
(B4). The examination question is not "did you have enough people"; it is "how would you have known
you did not, and what happened automatically when you did not".

### 8.2 A lookback is a data-retention requirement

A SAR lookback — re-examining a historical period against current expectations, and filing what
should have been filed — is unexecutable without data that most programmes silently discard. What
must be retained, and **queryable in place** rather than restorable from cold backup:

- Raw transactions for the full lookback horizon, with original identifiers and counterparty
  content preserved end to end (B13) — not truncated at a translation boundary, not summarised.
- Party attributes **as at the time**, effective-dated: names, addresses, identifiers, risk ratings,
  occupations, expected activity. Today's customer record cannot answer what you knew in 2024.
- The full alert and disposition history: what fired, on which rule and which version, who reviewed
  it, what they decided and why.
- The versions of the rules, thresholds and models themselves, with their parameters as dated
  reference data (B2), so a historical period can be re-scored under either the rules then in force
  or the rules now in force — and the difference explained.
- Programme, tier and beneficial-owner mapping as at the time, so activity can be attributed to the
  right programme years later (L5, L7).

"Queryable" means a lookback is a query and a review, taking weeks. "Restorable" means it is a data
engineering project first, taking months you do not have under a 90-day action plan.

### 8.3 What is actually operative in the US today

The **interagency Request for Information on bank-fintech arrangements** (OCC, Board and FDIC),
published **31 July 2024** with comments due **30 September 2024**, asked about arrangement types,
risk management practices, consumer protection, data ownership and whether guidance needed
enhancement. It produced **no rulemaking and no new guidance**. Design accordingly: the operative
constraints are not a forthcoming BaaS rulebook, they are the ones that already exist.

| Operative constraint                                   | Status                                                  | What it binds                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **12 CFR 330.5**                                       | In force, unchanged since 1998/1999                     | Whether pass-through insurance exists at all                                                                   |
| **12 CFR part 370**                                    | In force                                                | Deposit-insurance determination capability at covered institutions (≥2m deposit accounts); 24-hour calculation |
| **12 CFR part 328 subpart B**                          | In force                                                | What may be said about deposit insurance, and the duty to name the institution(s)                              |
| **Interagency third-party risk guidance, 7 June 2023** | In force (guidance)                                     | The oversight life cycle, contracts, monitoring, termination                                                   |
| **Enforcement precedent**                              | Continuous                                              | Compliance capacity relative to volume; lookbacks; CDD; staffing                                               |
| **Proposed 12 CFR part 375 (RIN 3064-AG07)**           | **Proposal — stalled, neither finalised nor withdrawn** | Nothing yet. Build to it anyway (§4.3)                                                                         |

## 9. Stablecoin reserves and tokenised deposits held at a bank

### 9.1 The FDIC's stablecoin proposal — a proposal

On **10 April 2026** the FDIC published a notice of proposed rulemaking, _GENIUS Act Requirements and
Standards for FDIC-Supervised Permitted Payment Stablecoin Issuers and Insured Depository
Institutions_, **RIN 3064-AG19**, **91 FR 18534**, with comments closing **9 June 2026**. It is
**not final**. Every statement below is proposed content.

| Proposed element                | Detail (proposal, not final)                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Deposit insurance treatment** | Deposits held as payment-stablecoin reserves would be insured **to the permitted payment stablecoin issuer under the corporate-deposit rules, and would NOT be insured to stablecoin holders on a pass-through basis**                                                                                                                                                         |
| Reserve ratio                   | At least 1:1 against the total outstanding issuance value, at all times                                                                                                                                                                                                                                                                                                        |
| Eligible reserve assets         | US coins and currency; Federal Reserve balances; demand deposits at IDIs (or insured shares at credit unions); Treasury instruments with **93 days or less** remaining maturity; overnight repo backed by short-term Treasuries; overnight reverse repo collateralised by Treasuries (tri-party or centrally cleared); government money market funds investing in those assets |
| **Concentration limit**         | Total counterparty exposure to any **one eligible financial institution: no more than 40% of reserve assets**                                                                                                                                                                                                                                                                  |
| Disclosure                      | **Monthly** publication by month-end covering the prior month's composition                                                                                                                                                                                                                                                                                                    |
| Assurance                       | The monthly report **examined by a registered public accounting firm**                                                                                                                                                                                                                                                                                                         |
| Certification                   | **Monthly CEO/CFO certification**, with criminal penalties for false certification                                                                                                                                                                                                                                                                                             |

The no-pass-through position is the design-relevant one, and it cuts both ways. For the **issuer**,
it means the reserve deposit at your bank is a single corporate deposit insured only to the standard
maximum — which is to say, overwhelmingly uninsured, and therefore the 40% concentration limit is
doing real work. For the **bank holding the reserve**, it means a very large, single-name, uninsured,
highly runnable deposit whose behaviour under stress is nothing like a retail deposit book: model it
as such in the liquidity profile and the deposit-behaviour assumptions (B5, B7), and see
`balance-sheet-alm.md`. Do not build a beneficial-owner recordkeeping capability for stablecoin
holders on the assumption it produces pass-through — under the proposal, it would not.

### 9.2 GENIUS Act status and the constants that are safe to design to

The **GENIUS Act** was enacted **18 July 2025** as **Public Law 119-27**. Every implementing
rulemaking is still at **proposal** stage as at 10 September 2026:

| Rulemaking                                                                                                       | Status on 2026-09-10                                                                          |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| OCC — _Implementing the GENIUS Act for issuance of stablecoins by entities subject to OCC jurisdiction_          | **Proposed rule**, published 2 March 2026                                                     |
| FDIC — _Approval Requirements for Issuance of Payment Stablecoins by Subsidiaries of FDIC-Supervised IDIs_       | **Proposed rule**, published 19 December 2025                                                 |
| FDIC — _GENIUS Act Requirements and Standards…_ (RIN 3064-AG19, 91 FR 18534)                                     | **Proposed rule**, published 10 April 2026; comments closed 9 June 2026                       |
| Treasury — _GENIUS Act Regulations on Payment Stablecoin Issuance, Offer, and Sale_ (RIN 1505-AC95, 91 FR 53368) | **Proposed rule**, published 18 August 2026; **comment period open, closing 19 October 2026** |
| Treasury/FinCEN — PPSI customer identification program; PPSI AML/CFT and sanctions compliance                    | **Proposed rules**, published June 2026                                                       |
| **Any final rule**                                                                                               | **None**                                                                                      |

The statutory constants — enacted, and therefore safe to design to even while the rules are
proposals:

- **Reserve backing of at least 1:1**, against a defined list of eligible high-quality liquid assets
  (US currency, demand deposits at IDIs, short-dated Treasuries, overnight repo/reverse repo,
  government money market funds, and tokenised versions of the same).
- **No yield to holders.** The Act provides that no permitted payment stablecoin issuer or foreign
  payment stablecoin issuer shall pay the holder of any payment stablecoin any form of interest or
  yield. This is a product constraint, not a marketing one: a design that routes reserve earnings
  back to holders by any mechanism is designing around a statutory prohibition.
- **Redemption**, with publicly disclosed redemption policies and clear, conspicuous procedures for
  timely redemption.
- Effective timing: the Act's general effective date is framed as the earlier of a period after
  enactment and a period after the primary federal payment stablecoin regulators issue final
  implementing regulations. _(The digest's reading is the earlier of 18 January 2027 or 120 days
  after final rules; the effective-date section could not be retrieved verbatim on 2026-09-10 —
  confirm §20 of Public Law 119-27 before relying on a specific date.)_

### 9.3 A bank issuing a deposit token

A tokenised deposit is a deposit. The token is a representation; the liability is the deposit, and
the deposit is the thing the bank is examined and resolved on (B1). The invariant is therefore
absolute and it is enforced **at the ledger boundary**, not reconciled after the fact:

> For every legal entity and every currency, at every instant: **tokens outstanding on the token
> ledger == the deposit liability balance on the core for the tokenised product.**

Three mechanisms enforce it.

1. **Mint only against a confirmed debit; burn only against a confirmed credit.** The token supply
   change and the core posting are one unit of work, or — where they genuinely cannot be atomic —
   they are joined by a durable, idempotent, monitored compensation queue whose depth and age are
   first-class metrics. A queue that can silently drift is the whole failure.
2. **Continuous supply-versus-balance reconciliation.** Not end of day. A comparison at a cadence
   short enough that the maximum possible divergence is bounded by a number you have written down
   and the board has accepted.
3. **An automatic halt.** On divergence beyond tolerance, minting stops without human intervention;
   burns and redemptions are considered separately (halting redemption is itself a customer-harm and
   possibly a conduct event, so make the halt asymmetric and decide the redemption posture in
   advance, in writing).

```python
def enforce_supply_invariant(entity: str, ccy: str) -> None:
    tokens = token_ledger.total_supply_minor(entity, ccy)
    liability = core.deposit_liability_minor(entity, ccy, product=TOKENISED_DEPOSIT)
    in_flight = mint_burn_queue.net_pending_minor(entity, ccy)   # signed, bounded, aged
    residual = tokens - (liability + in_flight)
    if residual != 0 or mint_burn_queue.oldest_age(entity, ccy) > MAX_QUEUE_AGE:
        halt_minting(entity, ccy, residual=residual)             # automatic, no approval step
        page(SEV1, "deposit token supply invariant breached",
             entity=entity, ccy=ccy, residual=residual)
```

Note the same discipline as L4: the in-flight term is bounded and aged, and the residual after
accounting for it must be **exactly zero**. Cross-link `core-banking.md` for where the tokenised
product's behaviour lives and how it is versioned (B9), and `payments-and-messaging.md` for the
movement rails.

## 10. The EU and UK equivalents

Different mechanism, same engineering. The EU/UK regimes do not use deposit insurance to protect
customer money held through an intermediary; they use **segregation plus insolvency ranking**, and
they impose the reconciliation obligation directly on the institution.

### 10.1 EU

As at 10 September 2026, **PSD2 (Directive (EU) 2015/2366)** and **EMD2 (Directive 2009/110/EC)**
remain the operative framework. The PSD3/PSR package proposed in June 2023 has not applied; the EBA
itself refers to supervisory priorities _"until PSD3/PSR apply"_. _(I could not confirm the current
trilogue milestone on 2026-09-10 — check before asserting a stage or date.)_

| Provision                       | What it requires                                                                                                                                                                                                                                                                      | Engineering consequence                                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PSD2 Art. 10** — safeguarding | Either segregate relevant funds from the institution's own funds (in an account at a credit institution or central bank, or invested in secure liquid low-risk assets), or cover them by an insurance policy or comparable guarantee from an authorised insurer or credit institution | The account structure and the "relevant funds" calculation are both system outputs; the relevant-funds figure must be produced daily and be reconstructable |
| **PSD2 Art. 19** — agents       | Agents must be notified to the competent authority with specified information and entered on the public register before they act                                                                                                                                                      | Agent onboarding is a regulatory event with a register dependency, not a CRM record                                                                         |
| **PSD2 Art. 20** — liability    | The payment institution remains **fully liable** for the acts of its agents, branches and outsourced entities                                                                                                                                                                         | Contractual indemnities do not move the obligation; monitoring is mandatory                                                                                 |
| **EMD2 Art. 3(4)**              | E-money may be **distributed and redeemed** through persons acting on the institution's behalf                                                                                                                                                                                        | Distributors are permitted                                                                                                                                  |
| **EMD2 Art. 3(5)**              | E-money may **not be issued through agents**                                                                                                                                                                                                                                          | Hard architectural boundary: the issuance event originates inside the institution. A partner integration that mints a balance breaks the licence            |
| **EMD2 Art. 7**                 | Safeguard funds received for e-money, applying the PSD safeguarding framework; where funds are not yet received, safeguard within **five business days** of issuance                                                                                                                  | A dated obligation with a clock — instrument it (B4)                                                                                                        |
| **EMD2 Art. 11**                | Issue at par value on receipt of funds; redeem **at any moment and at par value** on request                                                                                                                                                                                          | Redemption is an always-available path, not a support ticket                                                                                                |

### 10.2 UK

The UK has moved, and the move is the most operationally significant safeguarding change on either
side of the Atlantic in this period.

**Baseline: PSRs 2017 reg. 23.** Relevant funds are kept segregated from any other funds the
institution holds, placed in a separate account with an authorised credit institution or the Bank of
England, or invested in secure liquid assets held with an authorised custodian — or covered by an
insurance policy or comparable guarantee. No person other than the institution may have an interest
in or right over the funds or assets in the account, save as the regulation permits. **On insolvency,
the claims of payment service users are paid from the asset pool in priority to all other
creditors**, subject to narrow exceptions for account-operating fees and expenses.

**FCA PS25/12**, published **7 August 2025**, following CP24/20 (consultation closed **17 December
2024**), sets out final rules for a **Supplementary Regime** which came **into force on 7 May 2026**
after a nine-month implementation period (extended from the six months consulted on).

| Supplementary Regime requirement (in force 7 May 2026) | Detail                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Internal reconciliation**                            | At least once per _reconciliation day_ (excluding weekends, bank holidays and days on which relevant foreign markets are closed), comparing balances in the firm's internal records with the accounts holding relevant funds. Non-standard methods permitted only where independently reviewed by an auditor |
| **External reconciliation**                            | At least once per reconciliation day, comparing internal records with the third party's (typically the bank's) records — explicitly to prevent loss, misappropriation and fraud                                                                                                                              |
| **Notification**                                       | Notify the FCA **without delay** where records are materially inaccurate, reconciliations cannot be performed, or discrepancies cannot be remedied                                                                                                                                                           |
| **Resolution pack**                                    | Documents and records to facilitate timely return of relevant funds in insolvency: where funds are held, a **list of agents and distributors**, and procedures for managing and transferring relevant funds and assets                                                                                       |
| **Monthly safeguarding return**                        | A new monthly regulatory return, replacing safeguarding questions in other reports, enabling the FCA to identify shortfalls and target supervision                                                                                                                                                           |
| **Annual safeguarding audit**                          | Authorised PIs and EMIs must arrange an annual audit by a qualified auditor. Exempt: firms safeguarding no more than **£100,000** in relevant funds over any 53-week period. First audit due **6 months** after the audit period ends; subsequent audits **4 months** after                                  |
| **Transitionals**                                      | No requirement to document reasons for third-party selections made before the implementation deadline; existing acknowledgement letters in the current format remain acceptable during transition                                                                                                            |

**The end-state ("Post-Repeal Regime") is not being implemented without further consultation.** Its
proposed features — a **statutory trust** over relevant funds, and funds received **directly** into
designated safeguarding accounts, a CASS-style regime — are contingent on repeal of the PSRs 2017
and EMRs 2011, and the FCA has said it will review the Supplementary Regime's effectiveness after a
full audit cycle before deciding whether to proceed. Design so that a statutory trust and
direct-receipt model is a configuration change, not a re-platforming: the two things it would demand
that the Supplementary Regime does not are (i) funds landing in the safeguarding account without an
intermediate operating hop, and (ii) client-money-style records that can support a trust claim per
customer. Both are the same capability as §5.

### 10.3 The differences that matter for a transatlantic architecture

| Dimension                                 | US custodial / pass-through                                                                            | EU/UK safeguarding                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| What protects the customer                | **Deposit insurance**, if 330.5's conditions are met                                                   | **Segregation and insolvency ranking** — no deposit insurance on e-money                             |
| Who must hold the records                 | The **bank** (or records ascertainable in good faith in the regular course of business)                | The **institution** (the PI/EMI), audited annually in the UK                                         |
| Reconciliation obligation                 | Proposed daily close-of-business reconciliation (proposal); part 370 in force for covered institutions | **In force in the UK from 7 May 2026**: internal and external reconciliation each reconciliation day |
| Commingling                               | Fatal to the fractional determination and the trust characterisation                                   | Prohibited outright — relevant funds segregated from all other funds                                 |
| The resolution artefact                   | Prescribed beneficial-owner export file (part 370 in force; part 375 proposed)                         | Resolution pack (UK, in force)                                                                       |
| Regulatory reporting                      | Annual certification (part 370 in force; part 375 proposed)                                            | **Monthly** safeguarding return (UK) plus annual audit                                               |
| Who is liable for the intermediary's acts | Bank for the deposit; allocation negotiated for the rest                                               | PI/EMI **fully liable** for agents, branches and outsourced entities (PSD2 Art. 20)                  |
| Issuance through a partner                | Permitted under the bank's licence with programme controls                                             | **Prohibited for e-money issuance through agents** (EMD2 Art. 3(5))                                  |

**One engine, two obligations.** Build a single reconciliation and record-keeping capability, tag
each account and each programme with its regime as dated reference data (B2), and configure to the
**stricter** requirement per dimension: daily internal _and_ external reconciliation (UK), zero
unattributed residual (both), per-owner records with ownership category (US), resolution pack and
agent/distributor list (UK), prescribed export format (US). Do not build two half-systems; the
divergence between them becomes its own break class.

## 11. Designing the programme so it can end

A partnership with no tested exit is a concentration risk on both sides (B15) — the bank cannot leave
without stranding customers, and the partner cannot leave without the bank's records. That mutual
hostage position is precisely what makes programmes persist past the point at which either party
would choose them.

**Exit is a first-class requirement, specified at design time.** Write the exit specification into
the programme's service spec (`assets/BANK-SERVICE-SPEC.template.md`) before go-live, alongside the
functional requirements, and make its acceptance criteria part of the launch gate.

| Exit requirement                  | Specification                                                                                                                                                                                                                                                                                        | Test                                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Data portability**              | The bank can produce, without the partner, a complete customer and balance dataset in a documented, receiver-agnostic format: identity attributes, balances, ownership categories, transaction history for the retention period, product terms, rate history, statement history, tax-reporting basis | The L8 restore exercise, extended to produce the migration dataset, not only the insurance export                                                                                          |
| **Receiving-institution mapping** | A tested mapping from the internal model to at least one plausible receiving institution's onboarding format                                                                                                                                                                                         | Performed in the exit rehearsal; gaps written down                                                                                                                                         |
| **Customer communication**        | Notice content and timing pre-drafted and pre-cleared: what is happening, when, the customer's balance, what protection applies during and after transition, what they must do. Insurance statements compliant with 12 CFR part 328 subpart B, including naming the institution(s)                   | Legal/compliance sign-off held on file, refreshed annually                                                                                                                                 |
| **Account migration**             | The mechanics: new account identifiers, re-pointing direct debits and ACH originators, card BIN and token migration, statement and tax continuity, accrual continuity across the boundary (B10)                                                                                                      | Rehearsed as a **throughput event** (B17): arrival rate, drain rate, unrecoverable point, reversion trigger, point of no return — see `core-banking.md` and `resilience-and-operations.md` |
| **Assistance obligation**         | Contractual, with defined artefacts, rates and duration, surviving termination (§7.2)                                                                                                                                                                                                                | Enforceability reviewed against the partner's governing law                                                                                                                                |
| **Concentration measurement**     | Exposure measured at the tier that fails (L5), on both sides: the bank's dependence on the partner and the partner's dependence on the bank                                                                                                                                                          | Reported to the board (§12)                                                                                                                                                                |

**What "tested" means.** A document review is not a test. An exit test is a rehearsal that starts
from the escrow set, with the partner assumed unavailable, and ends with a validated migration
dataset and a measured elapsed time. Run it at least annually per material programme, and treat a
failed or unrun test as a finding with an owner and a date, not as an item on a roadmap.

**The concentration point, stated plainly for the board.** If the bank's programme book is
concentrated in one middleware provider, the failure of that provider is a simultaneous failure
across every programme underneath it — the same day, with the same data problem, competing for the
same recovery team. Measure it as a single exposure. If the partner's funding depends on the bank's
sponsorship, the bank's exit decision is also a solvency event for the partner, which changes how
the partner behaves in the months before it. Both directions belong in the risk assessment.

## 12. The control set and metrics

Report these per programme, and per tier where multi-tier. Aggregates hide exactly the programme
that is about to fail.

| Metric                                | Definition                                                                                                            | Target / tripwire                                                        | Owner                         | Evidence                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------- | ------------------------------- |
| **Reconciliation break value**        | Open break value by class (L9), split timing (T1–T7, T12) versus attribution (T8–T11)                                 | Attribution classes: **zero**. Timing: within class ageing               | Programme operations          | Daily reconciliation pack       |
| **Reconciliation break age**          | Oldest open break, by class                                                                                           | Beyond class ageing → escalation                                         | Programme operations          | Daily reconciliation pack       |
| **Unattributed value**                | Money in the custodial account no owner claims, plus owner balances exceeding the account balance                     | **Zero**; any non-zero board-reportable above a set amount               | Programme owner               | Three-way reconciliation output |
| **Unmapped owner count**              | Owners present in balances, absent or incomplete in the owner master                                                  | **Zero**; blocks the export                                              | Programme owner               | Export validation log           |
| **Missing ownership category**        | Owners with absent or invalid category codes                                                                          | **Zero**                                                                 | Programme owner               | Export validation log           |
| **Ledger divergence rate**            | Proportion of owners whose partner-reported and bank-recorded balance differ at close of business                     | Below a stated threshold and trending down; any step change investigated | Programme operations          | Leg A output                    |
| **Export capability — currency**      | Days since the L6 export was last produced end to end on production data                                              | Within the tested cadence                                                | Programme owner               | Test log with timestamps        |
| **Export capability — elapsed time**  | Measured wall-clock time to produce the prescribed export                                                             | Within the resolution SLA (design to part 370's 24 hours)                | Engineering                   | Test log                        |
| **Restore-from-escrow test**          | Result and date of the last restore performed with the partner assumed unavailable                                    | Passed within the cadence; gaps closed                                   | Engineering + programme owner | Exercise report                 |
| **Partner attestation currency**      | Days since the last SOC report, financial statements, subcontractor register update, and risk-assessment refresh      | Within policy                                                            | Third-party risk              | Vendor file                     |
| **Compliance capacity vs volume**     | The §8.1 ratios: alerts per analyst, backlog age, CDD refresh backlog, SAR filing latency, growth vs plan             | Within tripwires; breach triggers a growth gate                          | BSA officer                   | Compliance MI                   |
| **Programme growth vs approved plan** | Accounts and payment value against the approved programme plan                                                        | Within margin                                                            | Programme owner               | Programme MI                    |
| **Exit test result**                  | Date and outcome of the last exit rehearsal, with elapsed time                                                        | Passed within the cadence                                                | Programme owner               | Rehearsal report                |
| **Concentration**                     | Share of programme deposits, accounts and payment value dependent on a single middleware provider or single programme | Within board-set limits                                                  | Third-party risk              | Concentration report            |

**The board pack.** One page per material programme, showing: deposits and payment volume with the
trend; unattributed value and unmapped owners (the two numbers that predict a freeze); break value
and age split into timing versus attribution; export capability status with the last measured
elapsed time; restore and exit test dates and outcomes; compliance capacity ratios against the
tripwires; growth against plan; and open findings with owners and dates. Plus one portfolio page:
concentration by middleware provider, and the aggregate unattributed value across the book.

A programme's health is legible before it fails, but only in those numbers. Deposit growth, revenue
per account and API uptime are not among them; every failed programme had good ones right up to the
freeze.

## Where to check the current text

| Source                                                                                | URL                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 12 CFR 330.5 — recognition of deposit ownership and fiduciary relationships           | https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-330/section-330.5                                                                              |
| 12 CFR 330.7 — accounts held by an agent, nominee, guardian, custodian or conservator | https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-330/section-330.7                                                                              |
| 12 CFR part 370 — recordkeeping for timely deposit insurance determination            | https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-370                                                                                            |
| 12 CFR part 328 subpart B — misrepresentations of insured status                      | https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-328/subpart-B                                                                                  |
| _Recordkeeping for Custodial Accounts_ NPRM (proposal), 89 FR 80135                   | https://www.federalregister.gov/documents/2024/10/02/2024-22565/recordkeeping-for-custodial-accounts                                                               |
| Comment-period extension, 89 FR 91586                                                 | https://www.federalregister.gov/documents/2024/11/20/2024-27097/recordkeeping-for-custodial-accounts-extension-of-comment-period                                   |
| RIN 3064-AG07 Unified Agenda entry (latest edition: Fall 2024)                        | https://www.reginfo.gov/public/do/eAgendaViewRule?pubId=202410&RIN=3064-AG07                                                                                       |
| FDIC GENIUS Act NPRM (proposal), RIN 3064-AG19, 91 FR 18534                           | https://www.federalregister.gov/documents/2026/04/10/2026-06974/genius-act-requirements-and-standards-for-fdic-supervised-permitted-payment-stablecoin-issuers-and |
| Treasury GENIUS Act NPRM (proposal), RIN 1505-AC95, 91 FR 53368                       | https://www.federalregister.gov/documents/2026/08/18/2026-16796/genius-act-regulations-on-payment-stablecoin-issuance-offer-and-sale                               |
| GENIUS Act, Public Law 119-27                                                         | https://www.govinfo.gov/content/pkg/PLAW-119publ27/html/PLAW-119publ27.htm                                                                                         |
| Interagency RFI on bank-fintech arrangements (31 July 2024)                           | https://www.federalregister.gov/documents/2024/07/31/2024-16838/request-for-information-on-bank-fintech-arrangements-involving-banking-products-and-services       |
| Interagency guidance on third-party relationships (SR 23-4, 7 June 2023)              | https://www.federalreserve.gov/supervisionreg/srletters/SR2304.htm                                                                                                 |
| OCC enforcement action search                                                         | https://apps.occ.gov/EASearch/                                                                                                                                     |
| FCA PS25/12 — changes to the safeguarding regime                                      | https://www.fca.org.uk/publication/policy/ps25-12.pdf                                                                                                              |
| Payment Services Regulations 2017, reg. 23 (safeguarding)                             | https://www.legislation.gov.uk/uksi/2017/752/regulation/23                                                                                                         |
| PSD2 — Directive (EU) 2015/2366                                                       | https://eur-lex.europa.eu/eli/dir/2015/2366/oj/eng                                                                                                                 |
| EMD2 — Directive 2009/110/EC                                                          | https://eur-lex.europa.eu/eli/dir/2009/110/oj/eng                                                                                                                  |

## Review questions

1. Produce, right now, the per-beneficial-owner export for your largest custodial programme as at
   last Friday's close of business, in the prescribed file format, with ownership category codes —
   from the bank's systems, without contacting the partner. How long did it take, and what was the
   unattributed value?
2. Show the deposit account records for that custodial account. Do they expressly disclose the
   fiduciary relationship by specific reference (330.5(b)(1)), and where there are multiple tiers, do
   they reveal that further tiers exist (330.5(b)(3))?
3. Show the last three-way reconciliation. Is the residual after decomposition **exactly zero**, or
   is there a netted tolerance? Name every in-flight item that explained the difference and show its
   expected clearing date.
4. What is your open break value in classes T8–T11 (commingled partner funds, unattributed residual,
   unmapped owner, missing ownership category), and how old is the oldest one?
5. When did you last restore the beneficial-owner record from escrow **only**, with the partner's
   systems treated as unavailable, and produce a valid export? Show the exercise report and the
   measured elapsed time.
6. Point to the contract clause that gives you the beneficial-owner data on demand and on
   insolvency, and to the clause that waives the bank's set-off over the custodial account. Show the
   system-level flag that stops that account being swept or set off.
7. Which of your programmes' compliance capacity ratios — alerts per analyst, CDD refresh backlog,
   SAR filing latency — are indexed to programme volume with an automatic action on breach, and
   which are set by an annual budget?
8. If a supervisor ordered a SAR lookback over the last three years for one programme today, could
   you query the transactions, the party attributes as they were at the time, and the rule versions
   in force — without a restore project? Show the query.
9. For a programme you are currently onboarding: what is the exit specification, when was the exit
   rehearsal last run, and what elapsed time did it produce? If it has never been run, who owns that
   finding and by what date?
10. For each custodial programme, which regime is it tagged with — US pass-through, UK safeguarding,
    EU safeguarding — and is that tag dated reference data with a named owner (B2), or a constant in
    code?
