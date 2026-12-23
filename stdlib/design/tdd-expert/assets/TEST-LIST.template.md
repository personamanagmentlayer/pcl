# Test list — <behaviour or capability name>

> **What this is.** The Canon TDD step-1 artefact: an enumeration of the _behaviours_ this change
> must exhibit. It is **behavioural analysis, not design**. No class names, no framework names, no
> "mock the repository", no "use a hash map" — those are step-2 and step-4 decisions and they do not
> belong here (see `references/canon-tdd.md` §2).
>
> **Why it exists.** So that step 2 can be disciplined. You write _one_ test because everything else
> you thought of is safely parked on this list. When you discover a new scenario while making a test
> pass, you **append it here and keep going** — you do not widen the current test and you do not
> start a second one (**T2**). The list is what makes it safe to ignore a good idea for ten minutes.
>
> **Rules that govern this file.** T2 (one test at a time; the list holds the rest), T6 (a test names
> a behaviour, not a method), T7 (expected values come from the specification), T13 (every bug gets
> a failing test first). See SKILL.md § DRIVE and `references/test-list.md` for the four derivation
> passes.
>
> **How to use it.** Copy next to the code under test, or to `docs/test-lists/<slug>.md`. Fill
> section 1, then derive section 2 using the prompts in sections 3 and 4. Delete every _italic_
> guidance line and every row marked `— example, delete —` as you go. Keep it open during the whole
> cycle; it is a living file until section 6 says stop.

| Field            | Value                                                        |
| ---------------- | ------------------------------------------------------------ |
| **Behaviour**    | `<short noun phrase — the words a user would use>`           |
| **Mode**         | `DRIVE` \| `RESCUE` \| `REVIEW` — see SKILL.md § Modes       |
| **Owner**        | `<person driving this cycle>`                                |
| **Started**      | `YYYY-MM-DD`                                                 |
| **Last updated** | `YYYY-MM-DD`                                                 |
| **Status**       | `open` \| `closed` — closed only when section 6 is satisfied |

---

## 1. The behaviour under test and its source

### 1.1 Statement

_One to three sentences, observable from outside. What becomes true, for whom, under what
condition. If you cannot state it without naming a function, you are describing an implementation,
not a behaviour — go back to the specification._

### 1.2 Source

_Where this behaviour is specified. Every list item in section 2 must trace back to one of these
rows, or to a row you add here. An item with no source is either a guess or an undocumented
requirement — decide which before you write its test (**T7**)._

| Source id  | Kind                   | Where                                  | What it says                                                                     |
| ---------- | ---------------------- | -------------------------------------- | -------------------------------------------------------------------------------- |
| `FR-###`   | functional requirement | `specs/NNN-slug/spec.md §x.y`          | _<one line>_                                                                     |
| `AC-###.#` | acceptance criterion   | `specs/NNN-slug/spec.md §x.y`          | _<one line, in Given/When/Then or EARS form>_                                    |
| `BUG-####` | defect report          | `<tracker link>`                       | _<the observed wrong behaviour>_                                                 |
| `INV-#`    | domain invariant       | `<where the rule is written down>`     | _<the rule that must always hold>_                                               |
| `AC-014.2` | acceptance criterion   | `specs/014-cart-discount/spec.md §4.2` | _A percentage discount never takes a cart total below zero. — example, delete —_ |

### 1.3 Known state before this change

_RESCUE and bug-fix mode only. What tests exist today, what they cover, and what they lock in that
may be wrong. In DRIVE mode write "greenfield behaviour, no existing tests" and move on._

---

## 2. The list

_One row per behaviour. `Scenario` is written as an outcome under a condition, in the language of
the domain — it will become the test name, so if it reads badly here it will read badly in the
runner output (**T6**). `Kind` classifies it. `Source` is an id from §1.2. `Status` tracks the
cycle; exactly one row may be `red` at any moment (**T2**)._

_Kinds: `happy` (the intended path) · `boundary` (an edge of an input domain) · `error` (a rejected
input or a failing dependency) · `invariant` (something that must hold across many inputs —
candidate for section 4) · `integration` (crosses a process boundary you own)._

_Statuses: `todo` (listed, not started) · `red` (test written, failing for the intended reason —
**T3**) · `green` (passing, refactor not yet considered) · `done` (passing and the structure is one
you would defend in review)._

| #   | Scenario                                                                | Kind     | Source     | Status                      |
| --- | ----------------------------------------------------------------------- | -------- | ---------- | --------------------------- |
| 1   | _<empty cart totals zero>_                                              | happy    | `AC-014.1` | todo                        |
| 2   | _<...>_                                                                 | boundary | `AC-014.2` | todo                        |
| 3   | _<...>_                                                                 | error    | `FR-014`   | todo                        |
| 4   | discount larger than the subtotal clamps the total to zero              | boundary | `AC-014.2` | `red` _— example, delete —_ |
| 5   | a discount of exactly the subtotal totals zero, not a rounding artefact | boundary | `AC-014.2` | todo _— example, delete —_  |

### 2.1 Added mid-cycle

_Every item discovered **while** making a test pass goes here first, with the cycle it came out of.
This column is the evidence that T2 was respected: a list with an empty §2.1 across a non-trivial
change usually means scenarios were absorbed into the test being written instead of parked._

| #   | Scenario                                 | Discovered during            | Kind     | Status                     |
| --- | ---------------------------------------- | ---------------------------- | -------- | -------------------------- |
| 6   | _<...>_                                  | _<cycle / test name>_        | _<kind>_ | todo                       |
| 7   | rounding: 3 x 0.333 must not lose a cent | _cycle 2 — percent discount_ | boundary | todo _— example, delete —_ |

### 2.2 Order

_Test order is a design decision, not housekeeping (`references/canon-tdd.md` §1). State in one or
two lines why the next test is next: it is the simplest that forces new structure, it is the one
whose interface you are least sure of, or it is the degenerate case that pins the shape. If the
order is "whatever is next in the table", say so — but say it deliberately._

**Next test:** `#<n>` — _<why this one>_

---

## 3. Boundary analysis prompts

_Run every applicable line before declaring the list complete. Each prompt that produces a real
scenario becomes a row in section 2; each one that does not, gets struck through with a reason.
This block is the single highest-yield part of the template — most missed defects are a boundary
nobody said out loud._

**Cardinality** — empty · exactly one · many · the documented maximum · one over the maximum
_<which of these are real for this behaviour, and what should happen at each?>_

**Numbers** — zero · negative · fractional / precision loss · overflow or the type's maximum
_<is money involved? is there a currency with no minor unit? what rounds, and toward what?>_

**Strings** — empty string · whitespace only · unicode (combining marks, emoji, RTL) · very long
_<what is the length limit, where is it enforced, and what does the caller see when it is hit?>_

**Time** — epoch / zero date · DST transition (both directions) · leap day and leap second ·
timezone other than the server's · the same instant expressed two ways
_<never satisfy these with the real clock — see **T9** and section 5 of TEST-STRATEGY>_

**Collaborators and I/O** — timeout · duplicate delivery · out-of-order arrival · partial failure ·
permission denied · empty response · malformed response
_<for each: is it this component's job to handle it, or to propagate it? the answer is a scenario
either way>_

**Concurrency** _(only if this behaviour is genuinely concurrent)_ — two callers at once · retry
after partial write · cancellation mid-flight
_<if you cannot make these deterministic, they are not unit tests; move them down a level and say
so in section 5>_

---

## 4. Property candidates

_Scenarios in section 2 are examples. Some behaviours are better pinned by a property that holds
across a generated input domain. Fill only the rows that apply; an empty table is a legitimate
answer for simple behaviours. A property never replaces the specific examples that document
intent — it supplements them._

| Property kind    | The claim                                                                                 | Input domain                            | Worth it?                                                                |
| ---------------- | ----------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| **Round-trip**   | _`decode(encode(x)) == x`_                                                                | _<what x ranges over>_                  | yes / no — _<why>_                                                       |
| **Idempotence**  | _`f(f(x)) == f(x)`_                                                                       |                                         |                                                                          |
| **Invariance**   | _<what stays true regardless of input — e.g. total is never negative>_                    |                                         |                                                                          |
| **Oracle**       | _<a slow, obviously-correct implementation to compare against>_                           |                                         |                                                                          |
| **Metamorphic**  | _<a relation between two runs — e.g. adding a line never lowers the subtotal>_            |                                         |                                                                          |
| **Conservation** | _<something that is neither created nor destroyed — e.g. sum of splits equals the whole>_ |                                         |                                                                          |
| **Conservation** | the sum of the per-line discounts equals the cart discount, exactly                       | carts of 1–50 lines, prices 1–10⁶ cents | yes — catches rounding drift no example test would _— example, delete —_ |

_If a property is adopted, record its seed policy: the generator must be seeded and the seed
printed on failure (**T9**). A property test that cannot reproduce its own failure is a rumour._

---

## 5. Out of scope for this list

_What this list deliberately does not cover, and where it is covered instead. This section prevents
the two failure modes of a test list: silently growing into a whole-system plan, and silently
dropping a concern because "someone else probably tests it"._

| Not covered here                        | Why                                          | Covered where                        |
| --------------------------------------- | -------------------------------------------- | ------------------------------------ |
| _<non-functional: latency, throughput>_ | _<not a behaviour of this unit>_             | _<perf suite / TEST-STRATEGY §2>_    |
| _<UI rendering of this result>_         | _<different level>_                          | _<component tests>_                  |
| _<third-party library internals>_       | _<not ours to test — we test our use of it>_ | _<contract test / TEST-STRATEGY §8>_ |
| _<authorisation of the caller>_         | _<enforced upstream>_                        | _<`AC-###.#`, its own list>_         |

---

## 6. Stopping rule

_The list is closed when **all** of the following hold. This is the definition of done for the
behaviour — not "the tests pass"._

- [ ] Every row in sections 2 and 2.1 is `done`, or struck through with a written reason.
- [ ] Every source id in §1.2 has at least one row that would fail if that requirement were removed
      from the implementation.
- [ ] Every prompt in section 3 has been answered — with a row, or with an explicit "not applicable
      because …".
- [ ] Section 4 has been considered; adopted properties are implemented and seeded, rejected ones
      have a reason.
- [ ] No row was made `done` by weakening an assertion, deleting a test, or adding a retry (**T10**).
- [ ] The last refactor left the suite green and touched no test file (**T5**).
- [ ] `python scripts/audit_tests.py <test dir>` reports zero error-level findings.

_If a new scenario arrives after closing, the list re-opens. That is normal and costs nothing;
pretending the list was complete is what costs._
