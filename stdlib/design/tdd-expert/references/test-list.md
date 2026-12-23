# Building the Test List

_Read when deciding what to test — the scenarios, boundaries and failure modes that belong on the
list before the first test is written._

The test list is step 1 of Canon TDD (`references/canon-tdd.md` §1–2) and the only artefact that
connects a specification to the loop. A thin list produces a suite that covers what the author
happened to imagine; a systematic list produces one that covers what the system actually promises.
Building it is behavioural analysis — **no implementation decisions on the list**.

## 1. Where the list comes from

| Source                                                      | Yields                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| Acceptance criteria (`sdd-expert/references/acceptance.md`) | The behaviours that must hold for the work to be accepted   |
| Input domains (types, ranges, collections)                  | Boundaries and degenerate cases                             |
| Dependencies and their failure modes                        | Error paths                                                 |
| Domain invariants                                           | Properties, and the regression guards on existing behaviour |

Run **four passes**, in this order. Each pass has a different question and finds items the others
miss; skipping a pass is how a suite ends up with nine happy-path tests and no error handling.

**Pass 1 — one per acceptance criterion.** Transcribe each criterion into one or more concrete,
observable outcomes. A criterion phrased in ISO 29148 terms (necessary, unambiguous, **singular**,
verifiable) maps to roughly one item; a criterion that maps to five items was not singular, and that
is a specification finding to feed back, not a problem to paper over here.

**Pass 2 — one per input domain.** For every parameter, field and piece of collaborating state, walk
the partitions and boundaries (§2).

**Pass 3 — one per failure mode.** For everything the code depends on, ask what happens when that
dependency misbehaves (§3).

**Pass 4 — one per invariant.** State what must be true before and after, regardless of input, and
decide which of those deserve a property-based test rather than examples (§4).

## 2. Equivalence partitioning and boundary-value analysis

Partition the input space into classes where the behaviour is expected to be the same, then test
**one value per class plus every boundary between classes**. Bugs congregate at boundaries because
that is where the comparison operators live.

For any bounded input, the seven points:

```
  below-min   min   min+1   typical   max-1   max   above-max
      ✗        ✓      ✓        ✓        ✓      ✓        ✗
```

Do not write all seven every time. Write **min-1, min, max, max+1** always; add `min+1`, `typical`
and `max-1` when the interior is not obviously uniform (e.g. a tiered discount table has interior
boundaries of its own — each tier edge is a fresh set of four).

| Input shape             | Items to list                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Collection**          | empty · exactly one · many · duplicates · maximum permitted size · one over the maximum · null/absent (if the type allows)                                                                                                                                   |
| **String**              | empty · whitespace only · leading/trailing whitespace · unicode and emoji (grapheme clusters, combining marks) · very long (at and over the limit) · injection-shaped (`'`, `<script>`, `../`, `\0`, newline) · wrong encoding                               |
| **Number**              | zero · negative · smallest positive · fractional where integers are expected · precision limits (`0.1 + 0.2`) · rounding half-way cases · overflow / `MAX_SAFE_INTEGER` · `NaN` and infinities if reachable                                                  |
| **Date / time**         | epoch · DST spring-forward and fall-back (the repeated and the non-existent local hour) · leap day (29 Feb) · leap second tolerance · month/quarter/year boundaries · timezone boundary (23:59 local on either side of UTC midnight) · far future · far past |
| **Money**               | zero · smallest unit (1 cent) · rounding half-way (`0.005`) · currencies with 0 and 3 decimal places (JPY, KWD) · mixed-currency operations (must be rejected) · negative (credit note)                                                                      |
| **Enum / state**        | every member · the initial state · every terminal state · an illegal transition · an unknown value arriving from outside the process                                                                                                                         |
| **Optional / nullable** | present · absent · present-but-empty (distinct from absent)                                                                                                                                                                                                  |
| **Identifier**          | well-formed · unknown · malformed · belonging to another tenant                                                                                                                                                                                              |

Two rules that keep this from exploding:

1. **One value per equivalence class, not three.** `1000`, `1200` and `1500` are the same test.
2. **Boundaries compose only where the spec says they interact.** Do not cross-product every input
   with every other; list the combinations the specification actually distinguishes.

## 3. Failure-mode enumeration

List the dependencies, then for each, list what it does when it misbehaves. Most production
incidents live here, and almost no naive test list contains any of it.

| Dependency kind           | Failure modes to list                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Any network call**      | timeout · connection refused · slow-but-successful · 5xx · 429 with `Retry-After` · malformed body · unexpected `null` field · TLS failure                                |
| **Database / store**      | unique-constraint violation · optimistic-lock conflict · partial write / transaction rollback · deadlock · connection-pool exhaustion · read-your-writes lag on a replica |
| **Message bus**           | duplicate delivery · out-of-order delivery · poison message · consumer restart mid-batch · dead-letter path                                                               |
| **Filesystem**            | missing file · permission denied · disk full · partial read · concurrent modification                                                                                     |
| **External API / vendor** | quota exceeded · credential expired · schema change · idempotency-key reuse · webhook replay                                                                              |
| **Clock / scheduler**     | clock skew · DST shift mid-operation · scheduled job runs twice · runs late                                                                                               |
| **Caller**                | malformed payload · missing required field · unknown enum member · payload exceeding the size limit · unauthenticated · authenticated but not permitted                   |

For each item, the list entry states **the outcome**, not the mechanism: `payment gateway timeout
leaves the invoice open and schedules a retry`, not `mock the gateway to throw`.

**Where each is tested:** the translation of a failure into your domain's error type belongs at the
adapter level (integration), while the domain's _response_ to that error belongs in a fast unit test
against a fake that can produce it (`references/doubles.md` §6). Mark the level on the list entry.

## 4. Invariants and properties

An invariant is a statement that holds for **all** valid inputs. Six shapes account for most of the
invariants worth a property-based test; hand them to `references/beyond-examples.md`.

| Shape                                  | Statement                                     | Invoicing example                                               |
| -------------------------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| **Round-trip**                         | `decode(encode(x)) == x`                      | An invoice serialised to JSON and back is equal to the original |
| **Idempotence**                        | `f(f(x)) == f(x)`                             | Settling an already-settled invoice changes nothing             |
| **Commutativity / order independence** | `f(a,b) == f(b,a)`                            | Line order does not change the subtotal                         |
| **Conservation**                       | Something sums or is preserved                | Subtotal − discount + tax == total, for every invoice           |
| **Ordering / monotonicity**            | Increasing an input never decreases an output | A larger discount percentage never increases the total          |
| **Oracle / metamorphic**               | Two routes agree                              | The batch discount engine agrees with the single-invoice path   |

**How to spot one:** you find yourself writing the fourth example test of the same rule with
different numbers. That rule is a property; keep two or three examples as documentation and express
the rule once as a property.

Invariants also generate ordinary example tests: the degenerate cases of the invariant (`subtotal ==
0`, `single line`) are usually worth a named example even when a property covers the general case,
because a named example is what a reader consults.

## 5. Ordering the list (T2, and Beck's point about order)

Order changes both the experience and the result. Rules, in priority:

1. **Pick the test that most reduces uncertainty.** Not the easiest and not the first one written —
   the one whose answer you are least sure of, or whose failure would most change the design.
2. **Degenerate case first when the interface is unknown.** `empty cart totals zero` costs nothing to
   pass and forces you to name the function, its parameters and its return type. Getting the shape
   settled before the maths is worth a cycle.
3. **Central case first when the interface is known.** If the signature is fixed (you are extending
   an existing type), the degenerate case teaches nothing; go straight to the behaviour that carries
   the domain rule.
4. **Defer error paths until the happy path exists.** An error path tested before the success path
   has no baseline: you cannot tell "correctly rejected" from "never worked".
5. **One conceptual leap per step.** If the next test requires both a new data structure and a new
   rule, insert an item between them.
6. **Regression guards early.** Items protecting existing behaviour go near the front — they are
   cheap, they should pass immediately, and if one fails you have learned something urgent.
7. **Re-order freely.** The list is a working document. Striking an item that turned out to be
   subsumed by another is progress, not a lapse.

## 6. When to stop

Stop adding items when **all four** hold:

1. Every acceptance criterion has at least one item.
2. Every boundary identified in pass 2 appears **once** — not once per calling path.
3. Every named failure mode from pass 3 has an item at a named level.
4. The next candidate item **adds no new information**: no new branch, no new boundary, no new
   failure mode, no new invariant.

**"One more test" with no new information is waste.** It costs authoring time, review time, suite
runtime (T14) and future maintenance, and buys nothing. A second test for a 30% discount when 25% is
already covered does not increase confidence — it increases the cost of changing the discount rule.

Stopping rules for the _suite_, not the list: coverage tells you where you have **nothing** (T11),
so use it to find unlisted behaviour, not to justify additional tests in covered code. A mutation run
tells you whether the items you did write actually assert anything.

## 7. What does not belong on the list

| Excluded                                       | Why                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Getters, setters, trivial delegation           | No behaviour; a test asserts the compiler did its job                                      |
| Framework behaviour (routing, DI, ORM mapping) | Test your _configuration_ once at integration level, never the framework                   |
| Third-party library behaviour                  | Not yours to specify. Test your adapter's translation (`references/doubles.md` §4)         |
| Private methods                                | Reachable only by breaking encapsulation; test through the public behaviour that uses them |
| Anything the type system proves                | `returns an int`, `field is non-null` — the compiler is a cheaper, more complete test      |
| Constructors that only assign                  | Exercised by every other test                                                              |
| Logging output                                 | Unless it is a compliance-mandated audit record, in which case it is a real behaviour      |
| "Should not crash"                             | Not a behaviour; state what it _should do_                                                 |

## 8. Worked list — apply a promotional discount to an invoice

**Behaviour.** Given an open invoice in a single currency and a promotion (percentage or fixed
amount, with an optional minimum-subtotal threshold and an expiry), produce the discounted total and
record the promotion on the invoice. Promotions do not stack. Expired, unknown or ineligible
promotions leave the invoice unchanged and report a reason.

Notation: `[P]` = property-based candidate · `[I]` = integration level · `[u]` = unit (default).

```
--- Degenerate & shape (interface discovery) --------------------------------------------
 1. [u] an invoice with no line items has a subtotal of 0 and a total of 0
 2. [u] applying a 0% promotion leaves the total equal to the subtotal
 3. [u] an invoice with no promotion has total == subtotal

--- Core rule: percentage ----------------------------------------------------------------
 4. [u] 25% off a 1000-cent subtotal gives a 750-cent total
 5. [u] 100% off gives a 0-cent total, and the invoice is still valid
 6. [u] a percentage above 100 is rejected as an invalid promotion (not clamped silently)
 7. [u] 50% off 999 cents rounds half up to a 500-cent discount, leaving 499

--- Core rule: fixed amount ---------------------------------------------------------------
 8. [u] a 300-cent fixed promotion on a 1000-cent subtotal gives 700
 9. [u] a fixed promotion larger than the subtotal clamps the total at 0, never negative
10. [u] a fixed promotion in a different currency from the invoice is rejected

--- Eligibility ---------------------------------------------------------------------------
11. [u] a promotion with a 5000-cent minimum is rejected on a 4999-cent subtotal   (boundary)
12. [u] the same promotion applies on a 5000-cent subtotal                          (boundary)
13. [u] a promotion whose expiry is one second in the past is rejected as expired
14. [u] a promotion expiring one second in the future still applies                 (boundary)
15. [u] applying a second promotion to an already-discounted invoice is rejected (no stacking)
16. [u] a promotion applied to a settled invoice is rejected; the invoice is unchanged

--- Invariants (properties) ---------------------------------------------------------------
17. [P] for every invoice and valid promotion: 0 <= total <= subtotal
18. [P] applying the same promotion twice yields the same total as applying it once (idempotence)
19. [P] reordering line items never changes the subtotal or the total (order independence)

--- Errors, boundaries of the wider system ------------------------------------------------
20. [u] an unknown promotion code leaves the invoice unchanged and reports `promo_not_found`
21. [u] a malformed promotion code (empty, whitespace, 300 chars) is rejected before lookup
22. [I] the promotion repository returning a timeout leaves the invoice open and reports
        `promo_lookup_unavailable` (retryable)
23. [I] a concurrent settle during promotion application fails with a version conflict and
        does not double-apply the discount

--- Regression guards ---------------------------------------------------------------------
24. [u] tax is computed on the discounted total, not the subtotal    (existing behaviour)
25. [u] the discount is recorded on the invoice as its own line for audit
```

Reading of the ordering: 1–3 settle the interface with near-free tests; 4 is the central rule; 7 and
9 are the boundaries most likely to hide a defect; 11–14 are paired boundaries (one inside, one
outside, per threshold); the error paths (20–23) come after the happy paths exist; the regression
guards would be pulled to the very front if they were protecting code already in production.

Note what is _absent_: no item for "the invoice object stores the promotion field" (type system), no
item for "the repository issues a SELECT" (implementation), no item for "25% and 30% and 35%" (one
equivalence class, one test), and no item for logging.

## 9. Five-minute checklist

Apply to any new behaviour before writing the first test.

```
[ ] Every acceptance criterion has at least one concrete, observable item
[ ] Degenerate case listed: empty / zero / none / first-ever
[ ] Every bounded input: min-1, min, max, max+1
[ ] Every collection: empty, one, many, duplicates, at-limit
[ ] Every string: empty, whitespace, unicode, over-length, injection-shaped
[ ] Every number: zero, negative, rounding half-way, precision limit
[ ] Every date: DST, leap day, timezone boundary, far future
[ ] Every state machine: each transition, one illegal transition
[ ] Every dependency: timeout, error response, malformed payload, duplicate delivery
[ ] Every invariant named; the round-trip / idempotence / ordering ones marked [P]
[ ] Existing behaviour at risk listed as a regression guard
[ ] Each item marked [u] / [I] / [P] so suite runtime stays budgeted (T14)
[ ] No implementation notes, no mock instructions, no getters, no framework behaviour
[ ] Ordered: degenerate or central first, error paths last
[ ] The next candidate item would add no new information -> stop
```

Take the top item, write exactly one test, and go to `references/canon-tdd.md` §3. Everything you
discover while making it pass comes back here, not into the current cycle (T2).
