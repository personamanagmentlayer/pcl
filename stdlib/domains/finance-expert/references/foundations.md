# Domain foundations

The primitives every other file in this directory assumes, the engineering practice each one dictates,
and the mechanism behind the failures that keep recurring. Read this before the topic references if
the vocabulary of money systems is new to you; read `SKILL.md` §4 for the invariants (M1–M20) these
primitives justify, and §9 for the compressed anti-pattern lookup table.

This file defines concepts. It does not restate the rules: every statement here ends in a pointer to
the invariant that makes it enforceable and the reference that develops it.

## Core Concepts

**Double entry and the ledger invariant.** An economic event is not a change to a number; it is a
_journal entry_ of two or more _postings_ whose debits and credits are equal, within one currency.
The invariant is arithmetic and global: over the whole book, in every currency, the signed sum of all
postings is zero. That single property is what makes a trial balance possible, and a trial balance is
the only cheap way to discover that money has gone missing. The corollary is that no amount may move
without naming where it came from: an entry with one side is an unexplained gain or loss wearing a
transaction's clothes (M2; `ledger.md`).

**Append-only history, and correction by reversal.** The ledger is a log, not a table of current
values. A balance is a _fold_ over postings, not a field; when it is stored it is a cache with a
declared staleness bound, verified against a recomputation. A mistake is never edited away — it is
answered by a reversing entry that cites the original, so the book shows both what was believed and
what was concluded. History is the evidence; an `UPDATE` destroys the evidence and the reconciliation
that depended on it (M1, M3, M17; `ledger.md`).

**Clearing is not settlement, and neither is authorisation.** Three separate events, routinely
collapsed into one boolean in a schema:

- _Authorisation_ establishes that funds exist and reserves them. Nothing has moved. The reservation
  expires.
- _Clearing_ exchanges the instruction and the amounts owed, and computes net positions. The
  customer's statement is affected; no money has moved between institutions.
- _Settlement_ moves the money, and at some rail-defined moment that movement becomes _final_ —
  irrevocable as a matter of law, not of policy.

Each boundary has its own latency, its own reversal mechanism, and its own exposure while it is open.
The question that drives the design is never "which API" but **who settles, in what money, and when
does the obligation become irrevocable** (`payments.md` §1–2 for cards, §4–6 for bank rails;
`reconciliation-close.md` for the in-transit balance that exists because these are different events).

**Value date, booking date, and the period.** Time in a money system is at least threefold. The
_value date_ is when an amount is economically effective — the day interest starts accruing, the day
a balance is considered funded. The _booking date_ is when your system recorded it. The _accounting
period_ is which closed window it belongs to. They differ constantly and legitimately: a credit can
arrive today with a value date three days in the past, which rewrites balance history and therefore
every interest accrual and every available-balance decision derived from it. A system with one
timestamp cannot answer "what was the balance on the 14th?" twice with the same number (M10;
`banking-open-finance.md` §4–5, `reconciliation-close.md`).

**Idempotency of money movement.** Every mutating money operation is an effect that must happen at
most once no matter how many times it is requested. The key is supplied by the caller and derived
from the _business action_ — not generated per HTTP attempt, because the retry is exactly the case it
must cover. Replaying the key returns the original outcome; it never performs the effect again. The
corollary for inbound events is the mirror image: external money events are at-least-once and
forgeable, so you verify the signature, deduplicate on the provider's event id _before_ posting, and
tolerate out-of-order arrival (M7, M8; `architecture-ops.md` §4–5).

**Reconciliation.** Your database is not the authority for money that moved; the institution that
holds the money is. Reconciliation is the scheduled comparison of your postings against that external
record, and its output is not a percentage but a set of _breaks_ — each one an object with an owner,
an age, a classification and a closing entry. A reconciliation that produces a number instead of a
worklist is a dashboard, not a control (M9; `reconciliation-close.md`).

**Exact decimal arithmetic.** A monetary amount is a pair: an exact quantity and an ISO 4217 currency.
The quantity is an integer count of minor units, or a decimal type with a declared scale — never a
binary float, because the values money systems handle most often are the ones binary floats cannot
represent. Rounding is a _policy_ applied at _declared points_, and allocation preserves the total:
the parts sum exactly to the whole with the residual assigned by a stated rule. Cross-currency
arithmetic does not exist implicitly; a conversion is an event with a rate, a source, a timestamp and
a posting for the spread (M4, M5, M6, M16; `money-arithmetic.md`).

```python
from decimal import Decimal

# A total split three ways, with the residual placed by a stated rule.
def allocate(total_minor: int, weights: list[int]) -> list[int]:
    """Largest-remainder allocation: the parts always sum to total_minor."""
    denominator = sum(weights)
    exact = [total_minor * w / Decimal(denominator) for w in weights]
    floors = [int(x) for x in exact]
    residual = total_minor - sum(floors)
    order = sorted(range(len(weights)), key=lambda i: exact[i] - floors[i], reverse=True)
    for i in order[:residual]:
        floors[i] += 1
    return floors

assert sum(allocate(1000, [1, 1, 1])) == 1000   # 334, 333, 333 - not 333, 333, 333
```

## Best Practices

**Model the ledger before the API.** The chart of accounts and the set of journal entries each
business event produces are the hardest things to change later and the cheapest things to get right
first. An endpoint shape can be versioned; a book of postings that never balanced cannot be repaired
retroactively. Start from "what entry does this event post, to which accounts, in which currency"
(`ledger.md` §1–3).

**Make the value date an input, never a default.** Any operation that creates a posting takes the
value date explicitly, in a date type, with the timezone question already answered at the boundary
where the external record is parsed — the source's timezone, recorded as such. Derive the accounting
period from the value date and the close calendar, not from `now()` (M10).

**Derive the key from the action.** Build the idempotency key from the business identity of the
event — `charge:{order_id}`, `accrual:{account_id}:{value_date}`, `payout:{invoice_id}` — so that two
independent code paths asking for the same effect collide on purpose. State the retention window, and
make it longer than the longest retry chain that can reach you (M7).

**Reconcile on the shortest cycle the rail allows.** Daily beats monthly, because a break found today
is a question for the person who made the change today. Give every clearing and suspense account an
owner, an expected balance of zero, and an alert on both absolute value and oldest-item age — a
monotonically growing suspense balance is an incident, not an accounting curiosity
(`reconciliation-close.md` §7).

**Keep fees, tax, FX spread and rounding residue as their own postings.** Netting them into the
principal is the one shortcut that cannot be undone later: once the gross amount is gone, revenue,
cost of payments and tax are unrecoverable from the books (M16).

**Separate the identity that initiates from the identity that approves,** for every outbound money
movement including refunds and manual journal entries. An automated process is an initiator. It is
never an approver, and the limit it is subject to is enforced in the write path, not in the UI
(M11, M12, M13).

**Test the arithmetic as properties, not as examples.** Allocation sums, round-trip conversion bounds
and ordering independence are universally quantified claims; assert them over generated inputs, and
assert a zero trial balance in CI over the golden ledgers each flow produces (M18).

## Anti-Patterns

The table in `SKILL.md` §9 is the lookup form of this list. What follows is the mechanism — why each
one is written in the first place, and how it is eventually discovered — for the five that cause the
most damage.

**Floating-point money.** It is written because the language's default numeric type is a float and the
first hundred test cases pass. `0.1 + 0.2` is not `0.3` in binary floating point, and the error is
neither constant nor signed, so it does not cancel. The discovery path is always the same: a
one-cent reconciliation break that nobody can explain, then the realisation that the break is not a
bug in one place but a property of every sum ever computed, then a restatement. **Instead:** integer
minor units, or a decimal type with a declared scale, enforced by the type so a float cannot reach a
posting (M4; `money-arithmetic.md`).

**Mutable ledger history.** It is written because "the posting was wrong" and an `UPDATE` makes the
balance correct in one statement. What it destroys is the ability to answer why: the prior balance,
the reconciliation that matched against the old value, and the audit trail that an examiner will ask
for. It also makes the two states unorderable — nothing records that the correction came after the
error. **Instead:** a reversing entry citing the original, and a fresh correct entry; the balance
converges and both beliefs remain visible (M3; `ledger.md`).

**Retries without an idempotency key.** It is written because the happy path never retries, and the
retry is added later by a load balancer, a client library, a queue redelivery or an impatient user —
none of which the original author saw. The effect is a double charge, then a refund, then a
chargeback, then an elevated dispute ratio with the scheme watching. A key generated per attempt is
the same defect with more code. **Instead:** a caller-supplied key derived from the business action,
stored with its outcome, replayed rather than re-executed (M7; `architecture-ops.md`).

**Rounding applied twice.** It is written because each component rounds defensibly on its own — the
tax engine rounds its line, the FX conversion rounds its result, the invoice total rounds the sum —
and no one owns the composition. Each rounding is a small transfer of value, and chains of them
neither cancel nor favour anyone predictably; the classic signature is a total that disagrees with
the sum of its own displayed lines. **Instead:** declare the points at which rounding happens, round
once at each, carry full scale between them, and allocate so the parts sum to the whole with the
residual placed by a stated rule (M5; `money-arithmetic.md`).

**Timezone-naive value dates.** It is written because a settlement file's dates have no offset, the
parser is in UTC, and the statement reconciles for weeks. It is discovered at a period boundary: a
transaction lands in the wrong month, the close is reopened or a late item posts with the wrong
reference date, and interest accrued on a day the counterparty says was a different day. Month-end
and the last business day before a holiday are where it surfaces, which is the worst time to find it.
**Instead:** record the source's own timezone at the parsing boundary, keep the value date as a date
in that calendar, and derive the accounting period from it and the close calendar — never from server
local time (M10; `reconciliation-close.md`).
