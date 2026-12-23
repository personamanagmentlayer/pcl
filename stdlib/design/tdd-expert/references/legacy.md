# Legacy Code and RESCUE Mode

_Read when the code exists, the tests do not, and something has to change anyway._

Feathers' definition is the useful one: **legacy code is code without tests.** Age, language and
style are irrelevant; what matters is that you cannot change it and know you did not break it. RESCUE
mode is the procedure for getting from there to a state where DRIVE mode is possible.

## 1. The RESCUE procedure

```
1. Scope      What must change? Name the behaviour, not the file.
2. Triage     Which code is in the blast radius? (§6)
3. Seam       Find or create the smallest seam that lets you call it. (§3)
4. Pin        Characterization tests over the boundary until the budget is met. (§4, §10)
5. Commit     Tests only. Green. Separate commit, no production change. (T5)
6. Change     Now DRIVE: new behaviour is test-first, inside the safety net. (T1, §7)
7. Refactor   Only on green, structure-only commits. (T5)
8. Retire     Delete pins that duplicate the new intentional tests. (§4)
```

Steps 4 and 5 are the whole point. A characterization commit that also contains a production change
cannot be reviewed, cannot be reverted independently, and cannot prove the net was green _before_ you
touched anything.

## 2. The legacy dilemma and the way out

> You cannot safely change the code without tests, and you cannot write tests without changing the
> code — because it is untestable as written.

The resolution is a category distinction: **there is a class of edits so mechanical that they are
safer than the change you actually want to make.** Extract a method, add a parameter with a default,
extract an interface, widen a private method's visibility — edits an IDE performs, a reviewer
verifies by eye, and that do not alter behaviour.

Rules for this window of unprotected editing:

1. **Prefer automated refactorings.** An IDE's "Extract Method" is verifiable; a hand-edit is not.
2. **One mechanical edit per commit**, the message naming the technique
   (`refactor: parameterize InvoiceService constructor for tests`).
3. **Compile and run whatever tests exist after every edit** — even a smoke test.
4. **Never combine a seam edit with a behaviour edit.** If you catch yourself "fixing this while I'm
   here", stop and commit.
5. **Stop as soon as the seam exists.** The goal is a test, not a beautiful design.

## 3. Seams

A **seam** is a place where you can change behaviour without editing the code at that place. Every
seam has an **enabling point** — the place where you choose which behaviour is active.

| Seam                                      | Enabling point                                                                                          | Available in                                     | Cost                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| **Object seam**                           | Which object is passed/assigned — subclass, interface implementation, injected collaborator             | Any OO language                                  | Lowest. Preferred.                                        |
| **Parameter / dependency-injection seam** | The argument or constructor parameter                                                                   | Everywhere, including functional code            | Low. Preferred.                                           |
| **Preprocessing seam**                    | Macro/compile-time substitution, module mocking, import interception (`unittest.mock.patch`, `vi.mock`) | C/C++, and dynamic languages via monkey-patching | Medium — invisible from the call site, easy to abuse (T8) |
| **Link seam**                             | The build: which implementation is linked, which package resolves, classpath order                      | Compiled languages, Go build tags, JVM classpath | High — cannot vary per test, opaque to readers            |

**How to find one:** start from the thing you cannot tolerate in a test (the HTTP call, the clock,
the `INSERT`) and walk back up the call chain to the first place where _something is chosen_. That
choice point is your seam, or the nearest place to create one.

### Worked example — Python

```python
# Wrong: no seam. Cannot test without a network and a real clock.
class InvoiceService:
    def issue(self, invoice):
        rate = requests.get("https://fx.example.com/EURUSD").json()["rate"]
        invoice.issued_at = datetime.now()
        return invoice.total_in_usd(rate)
```

```python
# Right: a parameter seam, created by one mechanical edit — defaults preserve every caller.
class InvoiceService:
    def __init__(self, fx=None, clock=None):
        self._fx = fx or HttpFxRates()          # production default unchanged
        self._clock = clock or datetime.now

    def issue(self, invoice):
        invoice.issued_at = self._clock()
        return invoice.total_in_usd(self._fx.rate("EURUSD"))
```

No caller changes, no behaviour changes; the test now passes a `FakeFxRates` and a frozen clock (T9).
`x or Default()` is the cheapest seam in a dynamic language — and a stepping stone: once tests exist,
make the dependency required and inject it from the composition root.

### Worked example — TypeScript

```ts
// Wrong: module-level import is the only enabling point, so tests must monkey-patch the module.
import { chargeCard } from './payments';
export async function settle(invoice: Invoice) {
  const receipt = await chargeCard(invoice.total);
  return { ...invoice, status: 'paid', receipt };
}
```

```ts
// Right: an object seam. One added parameter, one default, zero caller changes.
export type Charger = (amountMinor: number) => Promise<Receipt>;

export async function settle(invoice: Invoice, charge: Charger = chargeCard) {
  const receipt = await charge(invoice.total);
  return { ...invoice, status: 'paid', receipt };
}
```

In Java the equivalent is **Extract Interface** on `PaymentGateway` plus **Parameterize
Constructor**; in Go, replace the concrete struct field with a one-method interface declared _in the
consuming package_.

## 4. Characterization tests

A characterization test documents what the code **does**, not what it should do. Feathers' procedure,
exactly:

1. Call the code in a test harness with a concrete input.
2. Assert something you know is **wrong** — `assert result == "THIS WILL FAIL"`.
3. Run it. The failure message tells you the real value.
4. Replace the wrong value with the real one. Run again. Green.
5. Repeat for the next input, chosen to reach a different branch.

```python
def test_characterize_late_fee_on_a_30_day_overdue_invoice():
    # CHARACTERIZATION — pins current behaviour, not intended behaviour.
    fee = LateFeeCalculator().fee(amount=Decimal("100.00"), days_overdue=30)
    assert fee == Decimal("4.93")   # observed @ 8f21ac3; spec says 5.00 — SUSPECTED BUG #4812
```

**The warning that must never be dropped: you are pinning current behaviour, including its bugs.** A
characterization test is not a specification; it is a tripwire. Skip step 2 and write what you
_think_ the answer should be, and you will "fix" behaviour that eleven downstream systems depend on.

**Marking suspected bugs.** When an observed value contradicts the spec, keep the test green — it
pins reality — and make the suspicion unmissable:

- A comment on the assertion line: `# SUSPECTED BUG #4812 — spec says 5.00`.
- A ticket, linked. A suspicion with no ticket evaporates.
- Name it `test_characterize_...`, never `test_should_...`. The prefix tells every future reader the
  value is descriptive, not normative (T6 governs intentional tests; these deliberately are not).
- Keep them under `tests/characterization/` so nobody mistakes the directory for a specification.

**When to stop pinning.** Stop when the budget (§10) is met, not when coverage looks nice. You are
buying confidence for one change, and every extra pin is a test you will later have to delete. **Delete a pin when an intentional test now covers the same behaviour** (step 8
of §1); leaving both means the pin will one day contradict the spec and someone will "fix" the spec
test to match.

## 5. Approval tests for wide output

When the unit produces a large artifact — a rendered invoice, a ledger export, a settlement file —
characterizing it field by field is a day's work. Pin the whole thing instead: run it, dump the
output, read it once, approve it. Twenty minutes of net for a week's worth of refactoring. Scrubbing
non-determinism is mandatory before approving. Full workflow and the never-re-approve-blindly rule:
`references/beyond-examples.md` §3.

The cost: an approval test tells you _that_ output changed, not _which rule_ changed. Use it as
scaffolding, then replace the parts you now understand with targeted assertions.

## 6. Coverage-first triage

**Do not choose what to pin by looking at a coverage report.** Coverage tells you what is untested,
not what is dangerous. Rank by **change frequency × blast radius**:

- **Change frequency**: `git log --format= --name-only --since=1.year | sort | uniq -c | sort -rn |
head -30`. Code that changes often is code you will change again.
- **Blast radius**: how many callers, how much money or data flows through it, whether failure is
  silent. Silent-failure code (pricing, tax, allocation, permissions) outranks code that throws.

Pin the top-right quadrant; ignore the stable, low-radius corner entirely. Untested code that has not
changed in three years and computes a display string is not your problem today.

**Pin the boundary, not the internals.** Write the characterization tests against the widest stable
interface that still lets you observe the behaviour — the service method, the HTTP handler, the CLI
command — not the private helpers. Internals are what you are about to change; a test that pins them
will be deleted by the refactor it was supposed to protect. The boundary is what must stay constant.

## 7. Sprout and wrap

When you must add behaviour to code you cannot safely test, do not add it inline. Put the new
behaviour somewhere testable and call it. **New code is written test-first, always, including inside
untested code (T1).**

| Technique         | Use when                                                                | Shape                                                                           |
| ----------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Sprout method** | The new logic is a few lines in the middle of a long method             | Write a new, fully tested method; call it from the untested one                 |
| **Sprout class**  | The new logic needs state, or the host class is untestable              | Write a new, fully tested class; instantiate and call it from the untested code |
| **Wrap method**   | New behaviour runs _before or after_ the existing behaviour             | Rename the original; a new method with the old name calls both                  |
| **Wrap class**    | New behaviour applies at every call site, or the decorator is permanent | A decorator on the same interface, delegating to the original                   |

```python
# Sprout method — surcharge is new. It is written test-first; the host method is untouched apart
# from one call.
class InvoiceService:
    def issue(self, invoice):
        ...200 untested lines...
        invoice.total += self._card_surcharge(invoice)   # <- the only edit
        ...more untested lines...

    def _card_surcharge(self, invoice):       # new, 100% covered, driven by tests first
        if invoice.payment_method != "card":
            return Money.zero()
        return invoice.subtotal * Decimal("0.015")
```

```python
# Wrap method — emitting an audit event must happen on every issue, before the existing logic.
class InvoiceService:
    def issue(self, invoice):                 # new method, takes the old name
        self._audit.issued(invoice.id)        # new behaviour, driven by tests
        return self._issue_original(invoice)  # untouched legacy, renamed

    def _issue_original(self, invoice):       # was: issue()
        ...200 untested lines...
```

```ts
// Wrap class — a decorator; the interface is the seam, callers are unchanged.
export class AuditingInvoiceService implements InvoiceService {
  constructor(
    private readonly inner: InvoiceService,
    private readonly audit: Audit
  ) {}
  async issue(invoice: Invoice) {
    this.audit.issued(invoice.id); // new, tested behaviour
    return this.inner.issue(invoice); // legacy, untouched
  }
}
```

Sprout/wrap buys a clean, fully tested island in an untested sea. It does not pay down the debt —
the 200 lines are still untested — and that is the right trade when the alternative is shipping
untested logic or taking a two-week detour.

## 8. Breaking dependencies

Each technique below has a cost. **None should be applied wholesale** — apply one, to one dependency,
for one test you are about to write.

| Technique                                   | What it does                                                                          | Cost                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Extract interface**                       | Pull the collaborator's used methods into an interface; depend on that                | One-implementation interfaces are noise; keep it narrow and name it for the _consumer's_ need (`FxRates`, not `HttpClientInterface`) |
| **Parameterize constructor**                | Add a constructor parameter for the dependency, defaulted to the current concrete one | Defaults hide production wiring; migrate to explicit injection once tests exist                                                      |
| **Extract and override call**               | Move the awkward call into a protected method; override it in a test subclass         | A test-only subclass coupled to the hierarchy — a bridge, not a destination                                                          |
| **Introduce instance delegator**            | Add an instance method that forwards to a static, so the instance can be substituted  | Two ways to call the same thing during migration; delete the static path when done                                                   |
| **Expose a static as an injected function** | Replace `Clock.now()` / `UUID.randomUUID()` with an injected `() => T`                | Touches every call site; do it per-module — port pattern in `references/flakiness.md` §1.1                                           |

Prefer **parameterize constructor** and **extract interface**. Reach for **extract and override**
only when the dependency is too deep to parameterize in one commit, and delete the test subclass as
soon as the real seam exists.

## 9. Strangler fig and test-after recovery

**Strangler fig** for the large case: put a facade in front of the old component, route one behaviour
at a time to a new implementation, and delete the old path when nothing routes to it. The tests that
make the cutover safe are specific:

1. **Characterization tests at the facade**, parameterized over the implementation so the same file
   runs against both. The single most valuable artifact in a strangler migration.
2. **A shadow/comparison harness**: run both implementations on real traffic, log divergences, ship
   nothing until the divergence rate is zero or every divergence is explained.
3. **A kill switch per route**, tested, so cutover is reversible without a deploy.
4. When the old path is deleted, the characterization tests stay and become the new spec.

**Test-after recovery.** Code that has tests written _after_ the implementation is suspect until
proven otherwise: **assume tautology** (T7). The dominant defect is a test whose expected value was
copied from the code's actual output, so it passes no matter what the code does.

1. **Run mutation testing on the module** (`references/beyond-examples.md` §2). A high-coverage,
   low-mutation-score module has tests that assert nothing. That is the measurement; there is no
   substitute for it.
2. **Delete assertion-free tests outright.** A test that calls a function and asserts nothing, or
   asserts only `not None` / `toBeDefined()`, is negative value: it burns CI time and creates
   false confidence. `scripts/audit_tests.py` in this skill flags assertion-free tests, tests whose
   expected value is produced by calling the system under test, and tests that only assert on mocks.
3. **Rewrite survivors' expected values by hand from the specification** (T7). Do not "strengthen"
   them by adding more calls to the code.
4. **Treat what remains as characterization tests** — rename accordingly — until someone confirms the
   values against a spec.

## 10. The characterization budget

How much net is enough before you change something:

| Change risk   | Examples                                                                                  | Pin before changing                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Trivial**   | Log message, comment, rename in one file, dead-code deletion                              | Nothing. Compile and ship.                                                                                            |
| **Low**       | Adding a field, a new endpoint that reuses existing logic, a new branch guarded by a flag | The one behaviour you touch, at the boundary. 1–3 tests.                                                              |
| **Medium**    | Changing a rule, extracting a class, reordering logic                                     | Every branch of the method you change, plus its callers' happy paths. 5–15 tests.                                     |
| **High**      | Money, tax, permissions — anything failing silently                                       | Every branch, every boundary value, plus an approval test over the full output.                                       |
| **Migration** | Strangler cutover, engine replacement                                                     | Full characterization at the facade, parameterized over both implementations, plus shadow comparison on real traffic. |

The budget is spent to enable _this_ change, not to reach a coverage number. If you find yourself
pinning code you will not touch, stop — that is a coverage project wearing a rescue project's clothes.

## 11. Do not do this

- **Rewriting instead of covering.** The rewrite reproduces the bugs you did not know were features,
  takes three times the estimate, and has no oracle. If you must rewrite, characterize first — those
  tests are the only thing making the rewrite verifiable (§9).
- **Big-bang refactors.** A branch with 400 changed files and no intermediate green state cannot be
  reviewed or reverted. Refactor in commits that are individually green and shippable (T5).
- **Adding a test framework and no tests.** A `tests/` directory with one smoke test is decoration.
  Ship the framework and the first real characterization test in the same PR.
- **Pinning behaviour you are about to delete.** Check the deletion plan before spending the budget.
- **Renaming characterization tests to `test_should_*`.** The observed value is now blessed and the
  bug is now a requirement.
- **Fixing a bug you find while pinning.** File it, keep the pin green, change it deliberately in its
  own commit — with a failing test first (T13).
- **Disabling the pin when it goes red** during your refactor. Red means you changed behaviour. That
  is the net working (T10).

Related: `references/beyond-examples.md` (approval tests, mutation testing), `references/doubles.md`
(what to substitute at a seam), `references/canon-tdd.md` (DRIVE once the net exists),
`scripts/audit_tests.py` (the tautology audit).
