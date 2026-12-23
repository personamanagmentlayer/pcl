# Test Design

_Read when writing the body of a test, or reviewing one that is hard to read, hard to name, or fails
without telling you why._

A test is read far more often than it is written, and it is read at the worst possible moment — when
it is red and someone is under pressure. Everything here optimises for that moment.

## 1. Naming (T6)

**A test name states a behaviour and the condition under which it holds. It never names a method.**
If the production method is renamed, the test name should not change; if the behaviour changes, it
must.

Three defensible conventions. Pick one per repository and enforce it.

| Convention                            | Shape                                                  | Example                                                      |
| ------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------ |
| `should_<behaviour>_when_<condition>` | Explicit, greps well                                   | `should_clamp_discount_to_subtotal_when_promo_exceeds_total` |
| Given/When/Then                       | Three clauses, reads as a spec line                    | `given_expired_promo_when_applied_then_invoice_is_rejected`  |
| Plain sentence                        | Natural in `describe`/`it` and pytest with a docstring | `it("charges no tax on a zero-total invoice")`               |

Rules that apply to all three: no method names, no `test1`/`test2`, no ticket IDs, no "works
correctly", no "happy path". A reader who has never seen the production code must be able to state
what the system does from the name alone.

| Wrong                      | Right                                                      |
| -------------------------- | ---------------------------------------------------------- |
| `testApplyDiscount()`      | `applies_percentage_discount_to_invoice_subtotal`          |
| `test_calculate_total_2()` | `sums_line_totals_across_multiple_lines`                   |
| `testInvoiceNull()`        | `rejects_an_invoice_with_no_line_items`                    |
| `it("works")`              | `it("rounds a half-cent discount up to the nearest cent")` |
| `test_settle_BILL_4412()`  | `marks_a_fully_paid_invoice_as_settled`                    |
| `testGetTotalReturnsInt()` | _(delete — the type system proves this)_                   |

## 2. Structure: Arrange / Act / Assert

Every test has three parts, separated by **blank lines**, in this order. Given/When/Then is the same
shape in BDD spelling; use whichever vocabulary the repo already uses.

```python
def test_clamps_discount_to_the_invoice_subtotal():
    invoice = an_invoice().with_line(unit_price_cents=1000, quantity=1).build()   # Arrange
    promo = PercentPromotion(percent_off=150)

    total = invoice.total_with(promo)                                             # Act

    assert total.cents == 0                                                       # Assert
```

- **Exactly one Act.** Two calls to the subject means two behaviours, which means two tests. The
  exception is a deliberate sequence that _is_ one behaviour (`apply(); apply()` to test
  idempotence) — then the sequence is the Act.
- **Blank lines beat `# Arrange` comments.** The comments add noise, drift out of date, and are a
  sign the blocks are too long to read at a glance. If a test needs the labels to be legible, it is
  too long.
- **Arrange goes in the test, not above it**, when it is relevant (§7).
- **No assertion in the Arrange block.** If you need to assert the precondition, your builder is
  untrustworthy — fix the builder.

## 3. One reason to fail

Multiple assertions are fine **when they describe one behaviour**, and wrong when they describe
several.

```ts
// ✓ One behaviour: "a settled invoice reports itself as paid in full".
expect(invoice.status).toBe('settled');
expect(invoice.amountDueCents).toBe(0);
expect(invoice.settledAt).toEqual(FIXED_NOW);

// ✗ Three behaviours crammed into one test — the name cannot be honest, and the first
//   failure hides the other two (assertion roulette).
expect(invoice.totalCents).toBe(750);
expect(repo.saved).toHaveLength(1);
expect(emails.sent[0].subject).toBe('Your receipt');
```

The test for "is this one behaviour?" is the name: if you cannot name it without "and", split it.

## 4. FIRST, as concrete checks

| Property                   | Concrete check                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fast**                   | A unit test completes in single-digit milliseconds. The unit suite runs in seconds, not minutes (T14). If a test sleeps, touches disk, opens a socket or starts a container, it is not a unit test — move it to the right level (`references/scope-strategy.md`). |
| **Isolated / Independent** | Shuffle the suite order and it still passes. No shared mutable global, no ordering between tests, no state left in a database or temp directory. Run the same test twice in one process: same result (T9).                                                        |
| **Repeatable**             | No wall clock, no `random()` without a fixed seed, no network, no locale or timezone dependence, no reliance on today's date. Every one of these is injected (`references/flakiness.md`).                                                                         |
| **Self-validating**        | The test passes or fails on its own. No printed output for a human to inspect, no "check the log", no assertion that is a comment.                                                                                                                                |
| **Timely**                 | Written before the production code it exercises (T1). A test written afterwards tends to assert what the code does rather than what the spec requires.                                                                                                            |

## 5. Assertion quality (T7)

### The tautological test

The dominant defect in machine-generated suites: the expected value is produced by the code under
test, so the assertion is true no matter what the code does.

```python
# ✗ Wrong — tautological. Passes if the discount maths is completely wrong.
def test_applies_discount():
    invoice = an_invoice().with_line(unit_price_cents=1000, quantity=1).build()
    expected = invoice.total_with(PercentPromotion(25))     # <- computed by the SUT
    assert invoice.total_with(PercentPromotion(25)) == expected

# ✗ Also tautological, one step subtler — the formula is re-implemented from the source.
def test_applies_discount_2():
    expected = 1000 - round(1000 * 25 / 100)                # <- mirrors the implementation
    assert invoice.total_with(PercentPromotion(25)).cents == expected

# ✓ Right — the expected value is hand-computed from the specification.
def test_a_25_percent_promotion_reduces_a_1000_cent_invoice_to_750():
    invoice = an_invoice().with_line(unit_price_cents=1000, quantity=1).build()
    assert invoice.total_with(PercentPromotion(25)).cents == 750
```

**Detection signal:** high line coverage (70%+) with a low mutation score (<50%), and tests that
survive deliberate mutations of the code they supposedly cover (T11). **Repair:** replace the
computed expectation with a literal derived from the acceptance criterion, and verify by breaking the
production code on purpose — the test must go red.

### Banned assertions

| Banned                                                 | Why                                                                               | Instead                                |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------- |
| `assertNotNull(x)` / `expect(x).toBeDefined()` alone   | True for almost every bug                                                         | Assert the value                       |
| `expect(x).toBeTruthy()`                               | `"0"`, `[]`, `{}` are truthy                                                      | Assert the exact value                 |
| `assert result` (Python)                               | Same, plus passes on any non-empty object                                         | `assert result == 750`                 |
| `assertTrue(list.size() > 0)`                          | Does not say what is in it                                                        | Assert the contents                    |
| `expect(fn).not.toThrow()`                             | Asserts the absence of one failure mode, not the presence of behaviour            | Assert the return value                |
| `assertEquals(expected.toString(), actual.toString())` | Sensitive equality: breaks on formatting, passes on semantically different values | Compare values or use a custom matcher |

### Whole object vs field by field

Assert on the **whole relevant object** when the behaviour is "produce this object"; assert
field-by-field when only some fields are behaviourally relevant and the rest are noise.

```ts
// ✓ Whole object — the behaviour is "produce this invoice line".
expect(line).toEqual({
  sku: 'SKU-1',
  quantityDue: 2,
  unitPriceCents: 499,
  totalCents: 998,
});

// ✓ Field-by-field — only the total is in this behaviour's contract; the rest is incidental.
expect(invoice.totalCents).toBe(750);
```

The failure mode to avoid is asserting on a whole object that contains generated ids, timestamps or
ordering that the behaviour does not promise — that is a flaky test wearing a thorough test's
clothes. Normalise or exclude those fields explicitly rather than loosening the whole assertion.

### Custom matchers and assertion helpers

A helper is worth writing when it makes the _failure message_ better, not merely the call site
shorter.

```ts
// ✗ Helper that destroys the message: failure reads "expected false to be true".
function expectSettled(inv: Invoice) {
  expect(inv.status === 'settled' && inv.dueCents === 0).toBe(true);
}

// ✓ Helper that preserves it: failure reads 'expected "open" to be "settled"'.
function expectSettled(inv: Invoice) {
  expect(inv.status).toBe('settled');
  expect(inv.amountDueCents).toBe(0);
}
```

**A good failure message is part of the test.** Before accepting a test, make it fail once and read
what it prints. If the message does not name the behaviour and show expected vs actual, fix it now —
you will not be in a position to fix it when it fires in CI six months from now.

## 6. Test data

**Magic literals repeated across tests are a defect.** `1000` appearing in nine tests means nine
places to edit and no indication of which nine are about the same thing.

**Object Mother** — named, canonical examples. Good when the domain has a small set of recognised
archetypes.

```python
class Invoices:
    @staticmethod
    def open_with_one_line(): ...
    @staticmethod
    def fully_settled(): ...
```

**Test Data Builder** — defaults plus overrides. The default choice for anything with more than three
fields, because it makes the _relevant_ field visible and everything else invisible.

```python
class InvoiceBuilder:
    def __init__(self):
        self._lines = [Line(sku="SKU-1", unit_price_cents=1000, quantity=1)]
        self._currency = "EUR"
        self._status = "open"

    def with_line(self, **kw): self._lines.append(Line(**{**DEFAULT_LINE, **kw})); return self
    def with_no_lines(self):   self._lines = [];                                   return self
    def settled(self):         self._status = "settled";                           return self
    def build(self):           return Invoice(self._lines, self._currency, self._status)

def an_invoice() -> InvoiceBuilder: return InvoiceBuilder()
```

Read at the call site, the builder names the scenario:

```python
an_invoice().with_no_lines().build()
an_invoice().with_line(unit_price_cents=1, quantity=3).build()   # rounding case, visible
a_customer().with_expired_card().build()
```

Rules:

1. **Defaults must be valid and boring.** A default that is itself an edge case makes every test
   accidentally about that edge.
2. **Only the fields the test is about appear in the test.** If `with_currency("EUR")` appears and
   the test is not about currency, delete it.
3. **Builders are production-quality code** (T12) — typed, reviewed, and shared across the suite.
4. **No randomness in builders.** A builder that generates a random SKU makes failures
   irreproducible (T9). If you want varied data, that is property-based testing
   (`references/beyond-examples.md`), which controls its own seed.

## 7. Parameterised and table-driven tests

**The rule: same behaviour, different data → parameterise. Different behaviour → separate tests.**

```go
// ✓ Same behaviour ("the discount percentage is applied to the subtotal"), five data points.
func TestPercentDiscount(t *testing.T) {
    cases := []struct {
        name        string
        subtotal    int64
        percentOff  int
        wantTotal   int64
    }{
        {"no discount",        1000, 0,   1000},
        {"quarter off",        1000, 25,  750},
        {"all off",            1000, 100, 0},
        {"rounds half up",      999, 50,  499},  // 999 - 500 = 499, computed by hand
        {"clamps above 100",   1000, 150, 0},
    }
    for _, tc := range cases {
        t.Run(tc.name, func(t *testing.T) {
            got := ApplyPercent(tc.subtotal, tc.percentOff)
            if got != tc.wantTotal {
                t.Errorf("ApplyPercent(%d, %d) = %d, want %d", tc.subtotal, tc.percentOff, got, tc.wantTotal)
            }
        })
    }
}
```

```python
@pytest.mark.parametrize(
    ("subtotal_cents", "percent_off", "expected_cents"),
    [(1000, 0, 1000), (1000, 25, 750), (1000, 100, 0), (999, 50, 499), (1000, 150, 0)],
    ids=["no-discount", "quarter-off", "all-off", "rounds-half-up", "clamps-above-100"],
)
def test_percent_discount(subtotal_cents, percent_off, expected_cents):
    assert apply_percent(subtotal_cents, percent_off) == expected_cents
```

Non-negotiables: **every case is named** (`t.Run`, `ids=`) so the failure output identifies the row;
**no conditionals inside the loop body** — a case that needs `if tc.wantErr` is a different behaviour
and belongs in its own test; **no computation of the expected value from the inputs** (T7).

When parameterisation _hides_: when the cases differ in setup, in the method called, or in what they
assert. A table with three optional fields and two branches is a worse test than three plain ones.

## 8. Fixtures and setup

| Situation                                                                      | Rule                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup is **relevant** to the behaviour (the expired card, the empty line list) | **Show it in the test body.** Hiding it makes the test unreadable in isolation.                                                                                                                                                                   |
| Setup is **irrelevant** (a valid customer that must exist, a DI container)     | Hide it in a fixture or builder default.                                                                                                                                                                                                          |
| Shared setup used by **more than ~5 tests**                                    | Smell. Either the tests are about different things (split the file) or the setup is really a builder (make it one).                                                                                                                               |
| Setup differs per test by a flag (`setUp(withPromo: true)`)                    | Always wrong. Two setups means two fixtures or a builder.                                                                                                                                                                                         |
| Teardown                                                                       | Prefer designs that need none: no shared files, transactional rollback or a fresh schema per test for databases, no global registry mutation. Where teardown is unavoidable, make it unconditional (`try/finally`, `t.Cleanup`, fixture `yield`). |

A test must be comprehensible **without scrolling to a `beforeEach` 200 lines up**. That is the whole
principle; every rule above is a corollary.

## 9. Test smell catalogue

| Smell                            | Detection                                                                                      | Repair                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Conditional logic in a test**  | `if`/`switch`/ternary in the test body                                                         | Split into one test per branch; the branch was a second behaviour                 |
| **Loop hiding the failing case** | `for (x of xs) expect(...)` — output says nothing about which `x`                              | Parameterise with named cases (§7)                                                |
| **try/except swallowing**        | `try: ... except: pass`, or `assertThrows` around the whole body                               | Assert the exception type _and_ message/field; never catch broadly                |
| **Mystery guest**                | The test depends on a fixture file, seeded row or env var defined elsewhere                    | Inline the data the test is about, or construct it with a builder                 |
| **Eager test**                   | One test exercises five operations in sequence                                                 | One Act per test (§2)                                                             |
| **Assertion roulette**           | Many bare assertions; a failure does not say which expectation broke                           | Split, or add per-assertion messages/custom matchers                              |
| **Sensitive equality**           | Comparing `toString()`, formatted output, serialised JSON strings                              | Compare structured values; normalise ordering explicitly                          |
| **Test code duplication**        | The same five-line arrange copied across a file                                                | Extract a builder — not a `beforeEach` (§8)                                       |
| **Over-specified mocks**         | `verify` on calls the behaviour never promised; strict call ordering                           | Assert outcomes; `references/doubles.md` §7                                       |
| **Obscure name**                 | `test_case_3`, `it("works")`                                                                   | Rename to a behaviour (§1)                                                        |
| **Commented-out test**           | A block comment containing `expect`/`assert`                                                   | Delete it. Version control remembers; a commented test protects nothing           |
| **Focus left in**                | `.only`, `fdescribe`, `fit`, `t.Run` with an early `return`, `pytest.mark.skip` with no expiry | Lint it as a CI error; a focused file silently green-lights the rest of the suite |
| **Sleep**                        | `sleep`, `setTimeout`, `Thread.sleep`                                                          | Inject the clock, await a condition with a deadline; `references/flakiness.md`    |
| **Dead assertion**               | Assertion after an unconditional `return`/`raise`, or in an unreached branch                   | Delete or fix; a mutation run will find these                                     |

## 10. Tests are production code (T12)

Tests get the same review, the same static analysis, the same refactoring and the same ownership as
the code they protect. A PR that adds 400 lines of unreadable test code has added 400 lines of
maintenance liability, not 400 lines of safety.

What this means in practice:

- Test helpers are designed, named and typed. Dead helpers get deleted.
- A test file that is hard to read is a review blocker, exactly like a production file that is.
- When a behaviour is deleted, its tests are deleted with it. A suite that only grows is a suite
  nobody trusts.
- Test code is refactored on green, in structure-only commits, like everything else (T5).

**The one exception: DRY is applied more carefully in tests than in production.** In production,
duplication is almost always removable. In tests, some duplication is load-bearing, because **a test
must be readable in isolation** — the reader arrives from a CI failure, opens exactly one test, and
must understand it without following three layers of helper.

The distinction to apply:

| Deduplicate                                                    | Keep duplicated                                                  |
| -------------------------------------------------------------- | ---------------------------------------------------------------- |
| Construction mechanics (builders, factories, container wiring) | The values the test is _about_ — the `1000`, the `25`, the `750` |
| Assertion helpers that improve the message                     | The Act line, always written out in full                         |
| Fixture teardown, resource management                          | The scenario's distinguishing setup                              |

The failure mode of over-DRY tests is a suite where every test reads `expectStandardBehaviour(case3)`
and nobody can say what case 3 is. That is worse than the duplication it removed. Duplicated
_intent_, however — two tests asserting the same behaviour through different paths — is always a
defect: delete one (T12).
