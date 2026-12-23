# Canon TDD

_Read before writing the first test of any new behaviour, and whenever a red-green-refactor cycle
has stopped feeling like three distinct steps._

Canon TDD is Kent Beck's own description of the loop, written to correct the strawmen that circulate
("write all the tests first", "TDD means 100% coverage", "you must refactor every cycle"). Five
steps, with the test list as the artefact holding them together.

## 1. The five steps

| #   | Step                    | Operationally                                                                                                                                                         | Mistakes named for this step                                                                                                             |
| --- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Write a test list**   | Enumerate every behavioural scenario you can think of: happy paths, edge cases, error paths, and _existing_ behaviour that must not break. Behavioural analysis only. | Mixing implementation decisions into the list ("use a hash map"); skipping the list and improvising test by test.                        |
| 2   | **Write one test**      | Turn **exactly one** item into a concrete, runnable test: setup, invocation, assertions. This is where interface design decisions surface — you are the first caller. | Converting all list items to tests at once; a test with no assertions; a test you cannot name.                                           |
| 3   | **Make it pass**        | Change the system so this test _and every previous test_ passes. Newly discovered scenarios go **onto the list**, not into this cycle (T2).                           | Refactoring while making it pass; deleting or weakening assertions to get green; copying a computed value into the expected result (T7). |
| 4   | **Optionally refactor** | Improve the _implementation_ design now that behaviour is pinned. Optional means optional.                                                                            | Over-tidying; premature abstraction; mixing a structural change into the behavioural commit (T5).                                        |
| 5   | **Repeat**              | Until the list is empty. Items may be added, reordered or struck out as understanding improves.                                                                       | Treating the list as immutable; declaring done while items remain unexplained.                                                           |

Beck's further observation, which most treatments omit: **test order significantly affects both the
programming experience and the final result.** Picking the next test is a design decision, not
housekeeping — ordering rules in `references/test-list.md` §6.

## 2. The test list is the central artefact

The list is a to-do list of _behaviours_, not of tests. It exists so step 2 can be disciplined: you
write one test because everything else you thought of is safely parked.

**Building one from acceptance criteria.** Each acceptance criterion seeds a group of list items —
see `sdd-expert/references/acceptance.md` for the criterion format this skill expects, and
`references/test-list.md` for the four derivation passes.

**What belongs on it:**

- A behaviour as an observable outcome under a condition: `empty cart totals 0`.
- Boundaries and degenerate cases: `quantity of zero`, `discount equal to subtotal`.
- Failure modes of the things this code depends on.
- Existing behaviour at risk from this change (regression guards).

**What does not:** implementation notes (`use Decimal`, `memoise the subtotal`) — those are
refactor-time decisions; test mechanics (`mock the repository`) — that is step 2's problem; anything
the type system already proves.

**The discipline (T2):** while making a test pass you _will_ discover new scenarios. Write them on
the list. Do not widen the current test, do not start a second one. The list is what makes it safe
to ignore them.

```
TEST LIST — cart subtotal & promotional discount
[x] empty cart totals 0
[x] single line: unit price x quantity
[ ] multiple lines sum
[ ] percent discount reduces subtotal
[ ] discount larger than subtotal clamps to zero          <- added mid-cycle 2
[ ] rounding: 3 x 0.333 does not lose a cent              <- added mid-cycle 2
[ ] negative quantity is rejected
```

## 3. The three phases as a state machine

You are always in exactly one phase. "I'm refactoring while I get it passing" is not a phase; it is
step 3 and step 4 collapsed, and it is the single most common way a TDD session degrades.

```
        ┌──────────────────────────── list not empty ─────────────────────────┐
        v                                                                     │
   ┌─────────┐  test fails for                 ┌───────┐  all tests    ┌──────────┐
   │   RED   │ ──the predicted reason──────>   │ GREEN │ ──pass───>    │ REFACTOR │
   └─────────┘                                 └───────┘               └──────────┘
        ^                                          │                        │
        │                                          │ (optional: skip)       │ tests still
        └──────── revert if stuck > ~10 min ───────┘ <──────────────────────┘ green
```

| Phase        | Goal                                             | Allowed                                                                                              | Forbidden                                                                          | Exit proof                                                                                |
| ------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **RED**      | One new test that fails for the predicted reason | Test code; the minimum skeleton needed to make it _compile and run_; deleting and rewriting the test | Production logic; a second test (T2); asserting nothing; guessing at the failure   | Runner shows this test failing with the predicted message, every other test still passing |
| **GREEN**    | All tests pass, by the smallest honest change    | Fake it (return a constant); obvious implementation; triangulating with a listed test                | Refactoring; speculative generality; unrelated files; weakening the new test (T10) | Full suite green, diff contains only what this test demanded (T4)                         |
| **REFACTOR** | Better structure, identical behaviour            | Rename, extract, inline, move, deduplicate, replace a data structure                                 | Adding behaviour; adding a test; changing an assertion; "while I'm here" fixes     | Full suite green **with no test edited**, in a structure-only commit (T5)                 |

Two exit conditions are routinely skipped: in RED, _every other test still passing_; in REFACTOR,
_no test was edited_ — if a refactor forces a test change, the test was coupled to structure, not
behaviour (see `references/schools.md` §7).

## 4. RED done right (T3)

A red test is not a checkbox. It is an experiment with a predicted result, and the prediction is the
part that carries information.

**The procedure:** write the test; **say what the failure will be** before running it ("`expected 0
to be 998`") — predicting forces you to hold a model of the system; run it; **read the message**, not
the colour; if the message is not the one you predicted, stop — your model is wrong, and writing
production code now encodes that wrongness.

**The failure taxonomy.** What kind of red you got tells you something different:

| Failure kind                | Example message                                                              | What it means                                                                      | Correct response                                                                             |
| --------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Assertion failure**       | `AssertionError: expected 0 to be 998`                                       | The system ran and produced a well-defined wrong answer. This is the red you want. | Proceed to GREEN.                                                                            |
| **Compile / import error**  | `Failed to resolve import "./cart"`; `cannot find symbol: applyDiscount`     | The interface you just designed does not exist yet. Legitimate first red.          | Add the _minimum_ skeleton so the next run is an assertion failure. Do not implement.        |
| **Error inside the test**   | `TypeError: Cannot read properties of undefined` raised in the arrange block | The test is broken, not the system.                                                | Fix the test. Never make this pass by changing production code.                              |
| **Wrong test failed**       | New test passes; an old one fails                                            | You did not test what you thought, or you already broke something.                 | Investigate before writing any production code.                                              |
| **Test passes immediately** | green on first run                                                           | Behaviour already exists, or the assertion is vacuous (T7).                        | Break the production code deliberately. If it still passes, it is tautological — rewrite it. |

**Never make a red go away by disabling, skipping, retrying or relaxing it (T10).** `test.skip`,
`@Disabled`, a widened tolerance, a `retry(3)` — each converts a signal into silence.

## 5. GREEN: the smallest honest change (T4)

Beck names three implementation strategies. Not a maturity ladder — each is correct in different
circumstances, and a good session uses all three.

| Strategy                   | Use when                                                           | Move                                                                | Cost paid later                                                              |
| -------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Fake it**                | You do not yet see the general shape, or the interface is in doubt | Return the literal the test expects                                 | The literal duplicates the test; remove it in REFACTOR or with the next test |
| **Obvious implementation** | The real thing is as short as the fake and you are confident       | Type the real thing                                                 | None — but if you are wrong twice running, drop back to fake it              |
| **Triangulation**          | One example does not constrain the generalisation                  | Add the _next list item_ as a second test, forcing the general form | One extra cycle                                                              |

```ts
// Cycle 1 — fake it. The test says 0; the smallest honest change is 0.
export function subtotal(cart: Cart): number {
  return 0;
}

// Cycle 2 — the second example makes the constant untenable. Obvious implementation now.
export function subtotal(cart: Cart): number {
  return cart.lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
}
```

**"Honest" is the operative word.** `return 0` is honest for cycle 1: it passes the only test that
exists, and the duplication it creates is visible and will be removed. `if (cart.lines.length === 0)
return 0; else return computeSomethingSpeculative()` is dishonest: it adds a branch no test demanded
(T1).

**Transformation priority, in brief.** When you must generalise, prefer the transformation that
changes the code least: constant → variable → array → conditional → loop → recursion → function
call. Use the ordering as a tie-breaker when two implementations both pass, not as a ritual.

## 6. REFACTOR: structure only (T5)

Refactoring means **changing structure without changing behaviour**; the suite is the proof. Unsure
whether a change is structural? Ask: _could I revert it and the suite would still pass, unmodified?_

**The separate-commits rule (Tidy First).** Structural and behavioural commits never mix — a reviewer
reading a mixed commit cannot tell which line changed the answer.

```
commit A  [behaviour]  add promotional percent discount to cart total
commit B  [structure]  extract Money value object from cents arithmetic
commit C  [behaviour]  clamp discount at subtotal
```

Two commits touching the same file is fine. One commit doing both is not.

**Refactor decision criteria** — refactor when one of these is true, and otherwise say "no
refactoring needed" and move on:

| Trigger             | Signal                                                                   | Typical move     |
| ------------------- | ------------------------------------------------------------------------ | ---------------- |
| Duplication         | The same expression or decision appears twice (a fake-it literal counts) | Extract function |
| Unclear name        | You had to read the body to know what it does                            | Rename           |
| Long method         | More than one level of abstraction in one function                       | Extract method   |
| Feature envy        | A function reads more of another object's data than its own              | Move method      |
| Primitive obsession | `number` that is really money, `string` that is really a currency code   | Value object     |

**"No refactoring needed" is a legitimate outcome of step 4.** Beck wrote _optionally_ on purpose.
Over-tidying — reshaping code that is not in your way, abstracting on the second occurrence, adding
an interface with one implementation — costs review time and forecloses designs the next test wanted.

## 7. Cycle length

A cycle should complete in **2–10 minutes**. Longer is diagnostic, not merely slow:

| Symptom                       | Likely cause                                    | Correction                                |
| ----------------------------- | ----------------------------------------------- | ----------------------------------------- |
| RED takes 15 minutes to write | List item too big, or interface unclear         | Split it; write the degenerate case first |
| GREEN drags on                | Step too large, or implementing beyond the test | Revert; take a smaller bite               |
| Red for more than ~10 minutes | You are debugging inside a cycle                | **Revert to last green, smaller step**    |

**The revert rule deserves emphasis.** After ten minutes red, the working tree is a hypothesis you
no longer understand. `git reset --hard` to the last green, then re-approach with a smaller test.
The work is the understanding, and you keep that. An agent should treat "third consecutive failed
GREEN attempt" as a hard revert trigger — see `references/agent-loop.md`.

## 8. Bugs (T13)

A bug report is a missing list item that escaped to production. The workflow is fixed:

1. **Reproduce with a failing test** — before touching the fix. If you cannot make a test fail, you
   do not understand the bug, and any fix is a guess.
2. **Write it at the lowest level that can express it.** A rounding error in discount maths is a unit
   test on the calculator, not an end-to-end checkout test. Climb a level only if the lower level
   cannot observe the defect (wiring, serialisation, a transaction boundary).
3. **Confirm the red is the bug** — the failure message should be recognisably the symptom (T3).
4. **Fix**, minimally (T4).
5. **Keep the test**, named for the behaviour, not the ticket: `applies_discount_before_tax`, not
   `regression_BILL_4412`.
6. **Add the neighbours to the list.** If `3 x 0.333` lost a cent, so will `7 x 0.142`.

## 9. Worked example — cart subtotal, three cycles

TypeScript, Vitest. Test list as in §2.

### Cycle 1 — `empty cart totals 0`

```ts
// src/cart.test.ts
import { describe, expect, it } from 'vitest';
import { subtotalCents } from './cart';

describe('cart subtotal', () => {
  it('is zero for an empty cart', () => {
    expect(subtotalCents({ lines: [] })).toBe(0);
  });
});
```

Prediction: import failure — `./cart` does not exist.

```
 FAIL  src/cart.test.ts [ src/cart.test.ts ]
Error: Failed to resolve import "./cart" from "src/cart.test.ts". Does the file exist?
```

Predicted kind, so proceed: create the skeleton, re-run, get a real assertion red.

```ts
// src/cart.ts
export type Cart = { lines: { unitPriceCents: number; quantity: number }[] };
export function subtotalCents(_cart: Cart): number {
  throw new Error('not implemented');
}
```

```
 FAIL  src/cart.test.ts > cart subtotal > is zero for an empty cart
Error: not implemented
 ❯ src/cart.ts:2:44
```

GREEN — fake it:

```ts
export function subtotalCents(_cart: Cart): number {
  return 0;
}
```

Suite green. REFACTOR: nothing worth doing. Strike item 1.

### Cycle 2 — `single line: unit price x quantity`

```ts
it('multiplies unit price by quantity for a single line', () => {
  const cart = { lines: [{ unitPriceCents: 499, quantity: 2 }] };
  expect(subtotalCents(cart)).toBe(998); // 499 x 2, computed by hand (T7)
});
```

Prediction: `expected 0 to be 998`.

```
 FAIL  src/cart.test.ts > cart subtotal > multiplies unit price by quantity for a single line
AssertionError: expected 0 to be 998 // Object.is equality

- Expected
+ Received

- 998
+ 0

 ❯ src/cart.test.ts:11:32
```

Exactly as predicted. The constant is untenable; obvious implementation:

```ts
export function subtotalCents(cart: Cart): number {
  return cart.lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
}
```

Green. Mid-cycle discovery — _what if quantity is negative?_ — goes **onto the list** (T2).

### Cycle 3 — `percent discount reduces subtotal`

```ts
it('reduces the total by a percentage promotion', () => {
  const cart = { lines: [{ unitPriceCents: 1000, quantity: 1 }] };
  expect(totalCents(cart, { percentOff: 25 })).toBe(750); // 1000 - 25% = 750, by hand
});
```

Prediction: `totalCents is not a function`.

```
 FAIL  src/cart.test.ts > cart subtotal > reduces the total by a percentage promotion
TypeError: totalCents is not a function
 ❯ src/cart.test.ts:17:12
```

GREEN — smallest honest change, integer cents, rounding deferred to a listed item:

```ts
export type Promotion = { percentOff: number };
export function totalCents(cart: Cart, promo: Promotion): number {
  const sub = subtotalCents(cart);
  return sub - Math.round((sub * promo.percentOff) / 100);
}
```

Green. **Now** REFACTOR has something — `Math.round(sub * pct / 100)` is an unnamed domain concept:

```ts
function discountCents(baseCents: number, percentOff: number): number {
  return Math.round((baseCents * percentOff) / 100);
}
export function totalCents(cart: Cart, promo: Promotion): number {
  const sub = subtotalCents(cart);
  return sub - discountCents(sub, promo.percentOff);
}
```

Suite green, **no test edited** — the exit proof. Commit structure-only (T5). List still carries:
multiple lines sum, clamp at subtotal, rounding, negative quantity.

## 10. What TDD is not

Stating this prevents two arguments per project.

- **Not a testing strategy.** TDD is a design and feedback discipline that leaves tests behind. The
  suite it produces is developer-facing regression protection, not a QA plan. Levels, environments,
  non-functional testing and release gates live in `references/scope-strategy.md`.
- **Not a substitute for exploratory testing.** TDD only tests what you thought of. A human poking
  at the system finds what nobody listed. Both are required; neither replaces the other.
- **Not a coverage programme.** Coverage is a floor detector, not a target (T11). A genuinely
  test-driven suite has high coverage as a side effect; a suite retro-fitted to a coverage number
  has high coverage and no assertions worth the name.
- **Not applicable to everything.** Spikes and throwaway prototypes are legitimately untested —
  provided the spike is _deleted_, not promoted. If it ships, it gets tests; the route back is
  `references/legacy.md`.
- **Not a guarantee of good design.** It applies pressure toward decoupling. It does not supply
  domain knowledge, and will happily let you drive a well-tested implementation of the wrong thing —
  which is why the list is derived from a specification, not from imagination.
