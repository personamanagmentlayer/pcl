# Beyond Example-Based Tests

_Read when example-based tests have stopped finding bugs — or before trusting a suite you did not
write._

Example-based tests encode the cases you thought of. They are the backbone of TDD and they have a
hard ceiling: they cannot find the case you did not imagine, and cannot tell you whether they assert
anything at all. The techniques here attack those gaps — properties and fuzzing generate cases you
did not imagine; mutation testing measures whether your assertions bite.

## 1. Property-based testing

A **property** is a statement true of _all_ valid inputs, not of one. The framework generates
hundreds of inputs per run, checks the statement, and on failure **shrinks** the counterexample to
something minimal and readable.

### 1.1 The six archetypes worth knowing

| Archetype                           | Shape                                        | Invoicing example                                                                                 |
| ----------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Round-trip / inverse**            | `decode(encode(x)) == x`                     | Serialise an `Invoice` to JSON and back; parse a money string from its own formatting             |
| **Idempotence**                     | `f(f(x)) == f(x)`                            | Applying a coupon twice does not double the discount                                              |
| **Invariance under transformation** | `f(t(x)) == f(x)`                            | Reordering line items does not change the total                                                   |
| **Oracle / comparison**             | `fast(x) == simple(x)`                       | The optimised tax engine agrees with the naive loop over brackets                                 |
| **Metamorphic relation**            | A relation between outputs of related inputs | Adding a line item never _decreases_ the subtotal                                                 |
| **Conservation / counting**         | Something is preserved or bounded            | `sum(allocations) == total_to_split`; rounding remainders are distributed, never invented or lost |

### 1.2 Finding properties in your own domain

Stop at two or three real ones.

1. **What must never happen?** Negative totals, money created from nothing, an invoice both `paid`
   and `void`. Each "never" is a property.
2. **What is preserved?** Sums, counts, set membership. Allocation and splitting code is a
   conservation property waiting to be written.
3. **What order should not matter?** If it should not, assert it — catches accumulator bugs.
4. **Is there a slow obviously-correct version?** That is your oracle. It lives in the test file
   forever and is allowed to be O(n²).
5. **Is there a serialiser?** Round-trip.
6. **Which operations must be repeatable?** Retries, syncs, migrations, upserts — idempotence.

### 1.3 Worked example — Python, Hypothesis 6.168.0 (_verified September 2026_)

```python
from decimal import Decimal
from hypothesis import given, settings, strategies as st, assume, event

money = st.decimals(min_value=Decimal("0.01"), max_value=Decimal("100000"), places=2)
line_item = st.builds(LineItem, unit_price=money, quantity=st.integers(1, 999))

@given(st.lists(line_item, min_size=1, max_size=20))
def test_subtotal_is_order_independent(items):
    """Reordering line items never changes the subtotal. (invariance)"""
    event(f"items={len(items)}")          # shows up in --hypothesis-show-statistics
    assert Invoice(items).subtotal() == Invoice(list(reversed(items))).subtotal()

@given(total=money, parts=st.integers(min_value=1, max_value=12))
def test_split_conserves_the_total(total, parts):
    """Splitting an amount N ways loses and invents nothing. (conservation)"""
    shares = split_evenly(total, parts)
    assert len(shares) == parts
    assert sum(shares) == total
    assert max(shares) - min(shares) <= Decimal("0.01")  # remainder spread by at most a cent
```

Custom generators matter more than the framework. Unconstrained `st.decimals()` hands you `NaN`,
`Infinity` and 28-digit values. Constrain the generator to your domain's _actual_ value set, once, in
a shared module.

CLI (_verified September 2026_): `--hypothesis-seed=<int>` pins the run, `--hypothesis-show-statistics`
prints how much of the input space you actually explored, `--hypothesis-profile=<name>` selects a
registered `settings` profile, `--hypothesis-explain` annotates failures.

### 1.4 Worked example — TypeScript, fast-check 4.10.0 (_verified September 2026_)

```ts
import fc from 'fast-check';
import { expect, test } from 'vitest';

const money = fc.integer({ min: 1, max: 10_000_000 }); // minor units — never floats for money

test('applying a coupon twice is the same as applying it once', () => {
  fc.assert(
    fc.property(money, fc.integer({ min: 1, max: 100 }), (sub, percent) => {
      const once = applyCoupon(sub, percent);
      expect(applyCoupon(once, percent)).toBe(once); // idempotence — coupons do not stack
    }),
    { numRuns: 500, seed: Number(process.env.FC_SEED) || undefined }
  );
});

test('adding an item never decreases the subtotal', () => {
  // metamorphic
  fc.assert(
    fc.property(
      fc.array(money),
      money,
      (items, extra) => subtotal([...items, extra]) >= subtotal(items)
    )
  );
});
```

### 1.5 Shrinking, seeds and CI

**Shrinking** is why property tests are usable. A raw failure might be a 17-element cart with prices
like `8342.71`; the shrinker reduces it to the minimal failing input — typically a two-element cart
with `0.01` and `0.02`, which names the bug ("banker's rounding on the remainder") without debugging.

**Seeds.** Both frameworks print the seed on failure (fast-check prints `seed` and `path` for exact
replay). CI policy: run **random seeds** — that is the point, new seeds find new bugs; make the
printed seed copy-pasteable into a local rerun; when a property fails, commit an **example-based
regression test for the shrunk counterexample** (T13) alongside the fix — the property stays, the
example pins the bug forever. Cache Hypothesis's `.hypothesis/` database so found failures replay
first. Never fix the seed as the only mode; that is a slow example test.

### 1.6 Stateful / model-based testing

For an API or aggregate with a lifecycle, generate **sequences of operations** and check the real
implementation against a trivially-correct model after every step.

```ts
// sketch: shopping cart, fast-check model-based
class AddItem implements fc.Command<Model, Cart> {
  constructor(
    readonly sku: string,
    readonly qty: number
  ) {}
  check = (m: Model) => m.lines.size < 50;
  run(m: Model, cart: Cart) {
    cart.add(this.sku, this.qty);
    m.lines.set(this.sku, (m.lines.get(this.sku) ?? 0) + this.qty);
    expect(cart.count()).toBe([...m.lines.values()].reduce((a, b) => a + b, 0));
  }
}
// commandArb generates: AddItem | RemoveItem | ApplyCoupon | Checkout
fc.assert(
  fc.property(fc.commands(commandArb), (cmds) =>
    fc.modelRun(() => ({ model: freshModel(), real: new Cart() }), cmds)
  )
);
```

Hypothesis offers `RuleBasedStateMachine` with `@rule`, `@invariant` and `@precondition` for the same
pattern. It finds the bug examples never reach: _remove the last item after applying a coupon, then
re-add it_. Reserve it for stateful components — carts, schedulers, pools, caches, state machines.

### 1.7 Honest limits

- **Properties do not replace examples.** An example documents intended behaviour in concrete terms a
  reader can check against the spec. Keep both: examples for the spec, properties for the space
  between them.
- **A property that is really three properties** fails unreadably and shrinks badly. One statement
  per property.
- **Generators that never produce the interesting case** give false confidence: one capping quantity
  at 999 will never find the overflow at 2³¹. Check with `--hypothesis-show-statistics`,
  `event()`/`target()`, or `fc.statistics()`; if a branch is never hit, bias the generator toward it.
- **Slow properties get deleted.** Cap `numRuns`/`max_examples`; run the expensive profile nightly.
- **A property full of `assume()`** is a generator problem — heavy filtering discards most inputs.

## 2. Mutation testing (T11)

### 2.1 Mechanism

The tool makes one small semantic change to production code — a **mutant** — reruns the tests
covering that line, and records whether any failed. A failing test **kills** the mutant. A survivor
means: _this change to your code breaks nothing your tests assert._

`mutation score = killed / (total − equivalent)`. The operators that find real gaps:

| Operator               | Example                     | What a survivor proves                                                 |
| ---------------------- | --------------------------- | ---------------------------------------------------------------------- |
| Conditional boundary   | `>` → `>=`                  | No test at the boundary — the classic off-by-one gap                   |
| Negate condition       | `if (x)` → `if (!x)`        | Branch executed, effect unasserted                                     |
| Arithmetic replacement | `+` → `-`                   | Totals computed but never checked, or checked against themselves       |
| Return value           | `return total` → `return 0` | Return value unasserted — the tautology fingerprint                    |
| Remove call            | drop `audit.log(...)`       | An unverified side effect — sometimes fine, sometimes your audit trail |
| Increments             | `i++` → `i--`               | Loops covered, outputs unchecked                                       |
| Literal                | `0.2` → `0.0`               | Rates copy-pasted into both code and test                              |

### 2.2 Mutation score vs coverage — the tautology diagnosis

> **70%+ line coverage with <50% mutation score is the signature of tests that call the code to
> compute their own expected value.**

The mechanism: if the test computes `expected = calculateTotal(cart)` and asserts
`actual == expected`, _any_ mutation changes both sides identically and the test still passes.
Coverage is high because the code ran; mutation score is low because nothing was pinned. This is the
dominant defect in AI-generated tests (`references/agent-loop.md` §4) and in test-after code
(`references/legacy.md` §9). The fix is T7: **hand-compute the expected value from the spec**, write
the literal, and never call the system under test on the right-hand side of an assertion.

### 2.3 Adopting it without burning CI

Mutation testing is O(mutants × test time); a naive full run on a large repo takes hours.

1. **Changed files only, on PRs** — the default posture. Stryker `--incremental` with
   `--incrementalFile` (default `reports/stryker-incremental.json`); PIT offers SCM-based goals and
   incremental analysis; `mutmut` 3.7.0 runs `mutmut run` then `mutmut results` / `mutmut browse`,
   with `source_paths` in the `[mutmut]` section of `setup.cfg` (_verified September 2026_).
2. **Nightly full run**, charted as a trend, not a gate.
3. **Gate only on the diff**, and only once the baseline is understood. A repo-wide gate on day one
   blocks everyone for reasons unrelated to their change.

Thresholds worth setting (adjust after one nightly baseline): **break below 60%** on changed files,
**warn below 75%**, **85%+ on core domain modules**, and no target at all on adapters, generated
code, config and DTOs — exclude those from `mutate`/`targetClasses` so the number means something.

### 2.4 Equivalent mutants

An **equivalent mutant** changes code without changing observable behaviour — `i <= n` → `i < n+1`, a
log message, a value immediately overwritten. No test can kill it and it depresses your score
permanently. Handle it by excluding untestable regions (`// Stryker disable next-line all`, PIT's
`@DoNotMutate`, `mutmut`'s ignore comments) **with a comment saying why**, excluding whole categories
(logging, `toString`, generated code) from the mutate glob, and accepting that 100% is not the
goal — a stable 80% with reviewed exclusions is.

### 2.5 Tools per ecosystem (_verified September 2026_)

| Ecosystem             | Tool                                                                                      | Latest                    |
| --------------------- | ----------------------------------------------------------------------------------------- | ------------------------- |
| JS/TS (+ .NET, Scala) | Stryker — `@stryker-mutator/core` plus a runner plugin (`@stryker-mutator/vitest-runner`) | 10.0.0                    |
| Java / JVM            | PIT — `pitest`, `pitest-maven`                                                            | 1.25.7 (July 2026)        |
| Python                | `mutmut`; `cosmic-ray`                                                                    | 3.7.0; 8.7.0              |
| Go                    | `go-gremlins/gremlins`; forks of `go-mutesting`                                           | check repo activity first |

## 3. Approval / golden-master testing

Use when output is **large or awkward to assert field by field**: an invoice PDF's text layer, a
ledger export, an HTML email, a report CSV.

Workflow: **produce → review → approve → diff on change.** The test writes actual output to
`*.received.txt`; the first run fails (no approved file); you **read** it line by line against the
specification; you promote it to `*.approved.txt` and commit; later runs diff received vs approved.

**The rule that makes this safe: an approved file is reviewed like code, and is never re-approved
blindly.** Re-approving to make a red test green is deleting an assertion (T10). A diff to an
`.approved.*` file gets the same scrutiny as a diff to production code — more, because it is the only
thing standing between you and a silent behaviour change.

**Scrub non-determinism before approving** (T9): timestamps, UUIDs, absolute paths, hostnames,
durations, hash-map iteration order, locale-dependent formatting. Replace each with a stable token
(`[invoice_id]`, `2026-01-01T00:00:00Z`). A golden file with a live timestamp is a flake.

**The three names, distinguished:**

|                           | Intent                                                  | Source of truth                        | Lifetime                                   |
| ------------------------- | ------------------------------------------------------- | -------------------------------------- | ------------------------------------------ |
| **Approval test**         | Pin output hard to assert piecewise                     | A human read and approved it           | Permanent                                  |
| **Characterization test** | Pin what legacy code _currently_ does, bugs included    | The running code                       | Until replaced (`references/legacy.md` §4) |
| **Snapshot test**         | A framework-generated serialisation, often auto-written | Whatever ran first — frequently nobody | Should be short                            |

Tooling: `approvaltests` 19.1.1 (PyPI), `approvals` 7.3.0 (npm) (_verified September 2026_).

## 4. Snapshot testing

Legitimate, narrow uses: a serialiser's exact output, rendered markup where the markup _is_ the
contract, an error-message catalogue, a CLI's `--help` text. The discipline that makes it safe:

1. **Small snapshots.** One component, one state. A 400-line snapshot is never read.
2. **Inline snapshots** (`toMatchInlineSnapshot()`) over external files — the expected value sits next
   to the assertion, so a diff is unmissable in review.
3. **Review every snapshot diff.** A PR changing only snapshot files changes behaviour.
4. **Never run `-u` / `--update` without reading the diff first.** Bulk-updating snapshots is the
   single most common way a real regression ships with a green suite.
5. **A snapshot is not a substitute for a real assertion.** Keep the explicit one that matters
   (`expect(invoice.total).toBe(4200)`) alongside it.

## 5. Fuzzing

Coverage-guided fuzzing mutates inputs, keeps the ones reaching new code paths, and drives toward
crashes, hangs and panics. Its home is **parsers, decoders, deserialisers and protocol handlers** —
an EDI invoice parser, a webhook signature verifier, a CSV importer.

Go has it natively (flags confirmed from `go help testflag`, _verified September 2026_):

```go
func FuzzParseInvoiceLine(f *testing.F) {
    f.Add("SKU-1,2,19.99")                  // seed corpus
    f.Fuzz(func(t *testing.T, s string) {
        line, err := ParseInvoiceLine(s)
        if err != nil { return }            // rejecting is fine; crashing is not
        round, err := ParseInvoiceLine(line.String())   // round-trip under fuzz
        if err != nil || round != line { t.Fatalf("round-trip broke for %q", s) }
    })
}
```

`go test -fuzz=FuzzParseInvoiceLine -fuzztime=60s` fuzzes; `-fuzzminimizetime` bounds minimisation;
without `-fuzz` the seed corpus runs as ordinary unit tests on every build. **Crashers land in
`testdata/fuzz/<FuzzName>/` and must be committed** — that is how a found bug becomes a permanent
regression test (T13). Python: Atheris 3.1.0 (_verified September 2026_). JS/TS: jazzer.js.

**Fuzz target vs property:** fuzz when the input is **unstructured bytes from an untrusted source**
and the bar is "does not crash or hang". Use a property when the input is **structured domain data**
and the bar is "computes the right answer". Parsing is fuzzing; pricing is properties. Hypothesis and
fast-check sample a generator's distribution; they do not steer toward new branches.

## 6. Contract testing

Contracts do the third thing example tests cannot: detect that _someone else_ broke you. Consumer
expectations become a pact published to a broker; the provider verifies every pact in its own
pipeline; `can-i-deploy` gates deploys on the verified-version matrix. Mechanics and exact CLI:
`references/scope-strategy.md` §6.

The failure mode to name here: **contracts that assert on data instead of shape.** A pact containing
`"total": 4200` couples the consumer to the provider's fixtures, and the provider can no longer
change seed data without reddening a repo it does not own. Assert types, formats, required-ness and
enum membership; assert a literal only when the literal _is_ the contract.

## 7. Selection table

| Signal you observe                                | Technique to add                                            |
| ------------------------------------------------- | ----------------------------------------------------------- |
| Bugs live in edge cases nobody listed             | Property-based testing (§1)                                 |
| High coverage, bugs still ship                    | Mutation testing (§2) — expect a low score                  |
| Coverage ~70%+, mutation score <50%               | Tautological tests. Rewrite expected values by hand (T7)    |
| Cannot tell if an inherited test asserts anything | Mutation testing on that file; `scripts/audit_tests.py`     |
| Asserting output field-by-field is 80 lines       | Approval testing (§3)                                       |
| Crashes on malformed external input               | Fuzzing (§5)                                                |
| Breakages arrive from another team's deploy       | Contract testing (§6)                                       |
| Rounding/allocation bugs in money                 | Conservation properties (§1.1)                              |
| Retry or sync produces duplicates                 | Idempotence properties; stateful testing (§1.6)             |
| A refactor changed output unnoticed               | Approval or characterization tests (`references/legacy.md`) |

**What to add first, for a team with only example-based unit tests:**

1. **Mutation testing on one core module.** Diagnostic, needs no new test-writing skill, and tells
   you whether the rest of this list is even your problem.
2. **Property tests for the two or three conservation/round-trip invariants** in your domain — the
   highest bug-per-line-of-test-code ratio available.
3. **Contract tests**, if you have more than one deployable.
4. **Approval tests**, if you have wide output or legacy to pin.
5. **Fuzzing**, if you parse anything from outside.

Snapshot testing is not on this list. It is something you already have too much of.
