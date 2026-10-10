# Schools: Classicist and Mockist

_Read when deciding whether to test through collaborators or around them, and where in a feature to
start._

Two traditions answer "what is a unit?" differently, and the answer determines what your tests are
coupled to for the rest of the codebase's life. This file takes a position (§3) rather than
surveying; the survey exists so you can recognise which style a suite you inherit was written in.

## 1. The two traditions

|                         | **Detroit / Chicago / classicist**                               | **London / mockist**                                                                |
| ----------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Origin                  | Beck's _TDD by Example_; the C3 team                             | Freeman & Pryce, _Growing Object-Oriented Software Guided by Tests_                 |
| What is a "unit"        | A **behaviour**, however many objects implement it               | A **class or role**, isolated from every collaborator                               |
| What is verified        | **State** — the value returned, the state left behind            | **Interactions** — which messages were sent to which collaborators                  |
| Collaborators           | Real, unless they cross a process boundary                       | Mocked, by default all of them                                                      |
| Direction               | **Inside-out** — build the domain core, compose upward           | **Outside-in** — start at the entry point, discover roles you need                  |
| Where design comes from | **Refactoring** — duplication is removed and abstractions emerge | **Role discovery** — naming the collaborator you wish existed, then implementing it |
| Test failure locality   | Coarse: one defect reddens a cluster of tests                    | Sharp: one defect reddens one test                                                  |
| Refactoring safety      | High — internal structure can change freely                      | Low — moving a call between objects breaks tests                                    |

**Classicist taken to its extreme** produces slow, coarse tests. The "unit" quietly grows until each
test starts a container, seeds four tables and exercises three modules; failures arrive in clusters
of thirty and nobody can tell which one is the cause; a cycle takes four minutes and the discipline
dies (T14).

**Mockist taken to its extreme** produces tests that encode the implementation. Every test rebuilds
the call graph in its arrange block; renaming a method breaks forty tests that were about nothing
else; every collaborator is stubbed, so the suite is green while production is broken because no
two real objects were ever connected. The tests prove the code calls what you wrote down that it
calls — a tautology one level up (T7).

## 2. Sociable vs solitary

Fowler's terms, and more useful than the school labels because they describe one test rather than a
worldview.

- **Solitary test** — the subject is isolated; every collaborator is a double.
- **Sociable test** — the subject uses its real collaborators, which may in turn use theirs.

**The rule this skill enforces:** _sociable within a module, solitary at a process boundary_ (T8).

```
   ┌──────────── module: billing ─────────────┐
   │  Invoice ─ LineItem ─ DiscountPolicy     │   <- real objects, sociable tests
   │  Money   ─ TaxTable                      │
   └────────────────┬─────────────────────────┘
                    │  ports (interfaces you own)
   ┌────────────────┴─────────────────────────┐
   │ InvoiceRepository   PaymentGateway       │   <- doubled: fake or stub, solitary here
   │ ClockPort           EventPublisher       │
   └──────────────────────────────────────────┘
```

`DiscountPolicy` is _not_ mocked when testing `Invoice`: it is part of the behaviour under test, and
mocking it would mean asserting that `Invoice` calls a method — which proves nothing about the
discounted amount. `PaymentGateway` _is_ doubled: it crosses a process boundary, it is slow, and it
has side effects you cannot undo.

## 3. The position this skill takes

**Outside-in for the boundary, inside-out for the core.** Concretely:

1. Start at the outside with **one acceptance test** for the acceptance criterion. It exercises the
   real application through its entry point (HTTP handler, CLI command, message consumer), with only
   process-boundary dependencies doubled. Writing it forces you to design the _external_ interface
   first — the request shape, the response shape, the error contract.
2. That test goes red and **stays red** while you work inward.
3. Inside, run Canon TDD **state-based and sociable** over the domain. Real value objects, real
   policies, real entities. Assert on returned values and resulting state.
4. Use a double **only** where the inner work reaches a port. Prefer a **fake** over a mock
   (`references/doubles.md` §5).
5. When the acceptance test goes green, the feature exists. Delete any inner test that has become a
   duplicate of another.

**Where the switch happens — the rule:** _the double appears at the first interface that represents
something outside this process, and nowhere else._ Not "at the service layer", not "at every class
boundary". If you can answer "what process does this talk to?" with "none", do not double it.

**The one legitimate mockist move inside the domain:** when the behaviour under test _is_ the
sending of a message (§7 of `references/doubles.md`), interaction verification is correct even
though nothing crosses a process boundary yet — because the outcome is the interaction.

## 4. Double-loop TDD (ATDD)

The outer loop is driven by an acceptance criterion from the specification
(`sdd-expert/references/acceptance.md`); the inner loop is Canon TDD.

```
  ┌───────────────────────── OUTER LOOP (one acceptance criterion) ───────────────────────┐
  │                                                                                       │
  │   write failing                                        acceptance test                │
  │   acceptance test ──────────────────────────────────>  passes ─────> next criterion   │
  │        │                                                   ^                          │
  │        │ stays RED for many inner cycles                   │                          │
  │        v                                                   │                          │
  │   ┌──────────────── INNER LOOP (Canon TDD) ────────────────┴──┐                       │
  │   │  test list  ->  RED  ->  GREEN  ->  REFACTOR  ->  repeat   │                       │
  │   └────────────────────────────────────────────────────────────┘                      │
  └───────────────────────────────────────────────────────────────────────────────────────┘
```

Rules that make it work:

1. **The outer test stays red for several inner cycles.** This is normal and must be tolerated — an
   agent that panics at a persistent red and starts stubbing things to go green has destroyed the
   loop. Run the inner suite continuously; run the outer test at the end of each inner cycle to see
   how far it gets.
2. **One outer test at a time.** Exactly the T2 rule, one level up.
3. **The outer test is written in the language of the criterion**, not of the code: `POST /invoices
with an expired promo code returns 422 and no invoice is created`.
4. **Outer tests are few.** One per acceptance criterion, sometimes one per criterion group. They are
   the slowest tests you own (T14).
5. **The outer red tells you what is missing; the inner red tells you what is wrong.** If the outer
   test fails and no inner test does, you have a wiring or contract gap — that is exactly the gap
   solitary tests cannot see.

## 5. Hexagonal architecture dissolves most of the question

In a ports-and-adapters design the domain has no infrastructure collaborators to mock. `Invoice`,
`DiscountPolicy` and `Money` take data in and give data back. There is nothing to stub, so the
school debate does not arise: the domain gets sociable, state-based tests, and the adapters get
solitary tests against a contract.

| Layer                                      | Test style                                 | Doubles                                                  | Speed           |
| ------------------------------------------ | ------------------------------------------ | -------------------------------------------------------- | --------------- |
| Domain (entities, value objects, policies) | Sociable, state-based                      | None                                                     | Microseconds    |
| Application services / use cases           | Sociable over the domain, doubled at ports | Fakes for ports                                          | Sub-millisecond |
| Adapters (repository, gateway, consumer)   | Solitary, contract-verified                | Real infrastructure (container) for the integration side | Hundreds of ms  |
| Entry points                               | One acceptance test per criterion          | Process boundaries only                                  | Seconds         |

If you find yourself _needing_ to mock an internal collaborator, that is usually a design finding:
the class is doing two jobs, or infrastructure has leaked into the domain. Fix the design instead of
reaching for the mock.

## 6. Choice by code shape

| Code shape                                                 | Start                             | Style                                  | Doubles                                             | Notes                                                                                        |
| ---------------------------------------------------------- | --------------------------------- | -------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Pure computation** (discount maths, tax table, parser)   | Inside-out                        | Sociable, state-based                  | None                                                | Best value per test; the place property-based testing pays (`references/beyond-examples.md`) |
| **Orchestration / workflow** (place order, settle invoice) | Outside-in                        | Sociable over domain, doubled at ports | Fakes for repositories and gateways                 | Interaction verification only for the side effects that _are_ the outcome                    |
| **Adapter to an external system** (payment gateway client) | Outside-in                        | Solitary + contract test               | Real service in a container, or a recorded contract | Never assert on the vendor's behaviour; assert on your translation of it                     |
| **UI component**                                           | Outside-in                        | Sociable within the component tree     | Doubled network layer only                          | Assert on rendered output and accessible roles, never on internal state                      |
| **Data access** (repository implementation)                | Inside-out from the port contract | Solitary against a real database       | None — use the real engine                          | Same contract suite runs against the in-memory fake (`references/doubles.md` §5)             |
| **Event handler / consumer**                               | Outside-in                        | Sociable                               | Doubled publisher; real domain                      | Must cover duplicate delivery and out-of-order (T9)                                          |
| **Legacy tangle**                                          | Characterisation from outside     | Whatever the seams permit              | Whatever is cheapest to break the dependency        | Suspend the ideal; see `references/legacy.md`                                                |

## 7. "Test behaviour, not implementation" — made concrete

The slogan is useless until you can see the difference in a diff. Three pairs, same behaviour.

### Pair 1 — an outcome, not a call

```ts
// ✗ Wrong: asserts that a method was called. Survives a bug that computes the wrong number.
it('applies the discount', () => {
  const policy = { discountFor: vi.fn().mockReturnValue(250) };
  const invoice = new Invoice(lines, policy);
  invoice.total();
  expect(policy.discountFor).toHaveBeenCalledWith(1000); // proves nothing about the total
});

// ✓ Right: asserts the outcome, with the real policy.
it('reduces a 1000-cent invoice by the 25% promotion', () => {
  const invoice = new Invoice(lines, new PercentPolicy(25));
  expect(invoice.totalCents()).toBe(750); // 1000 - 250, computed by hand (T7)
});
```

### Pair 2 — persisted state, not the persistence call

```python
# ✗ Wrong: couples the test to the repository's method name and argument shape.
def test_settles_invoice(repo_mock):
    service = BillingService(repo_mock)
    service.settle("inv_1")
    repo_mock.save.assert_called_once()

# ✓ Right: asserts what a later reader would observe, using an in-memory fake.
def test_settled_invoice_is_readable_as_paid():
    repo = InMemoryInvoiceRepository(seed=[an_invoice(id="inv_1", status="open")])
    BillingService(repo).settle("inv_1")
    assert repo.get("inv_1").status == "paid"
```

The `Right` version survives renaming `save` to `put`, switching to an upsert, or batching writes —
none of which change the behaviour. The `Wrong` version breaks on all three.

### Pair 3 — the interaction that _is_ the behaviour

```ts
// ✗ Wrong: over-specified. Asserts the exact log line and call order of things nobody promised.
expect(logger.info).toHaveBeenNthCalledWith(1, 'starting settlement');
expect(gateway.charge).toHaveBeenCalledAfter(logger.info as Mock);

// ✓ Right: one interaction, because "a charge is submitted" is the promised behaviour.
expect(gateway.charged).toEqual([
  { invoiceId: 'inv_1', amountCents: 750, idempotencyKey: 'inv_1' },
]);
```

Note the `Right` form uses a **spy-fake** that records calls as data, so the assertion reads as a
state assertion on the fake. That keeps the failure message informative and avoids the mock
framework's call-order DSL, which is where over-specification creeps in.

## 8. The rename test

A single check that separates the two styles in practice:

> Rename a private method, extract a helper class, or inline a collaborator — **without changing any
> observable behaviour**. Run the suite.

- Zero tests break → the suite tests behaviour.
- A handful break → mild coupling; look for over-specified doubles.
- Dozens break → the suite tests implementation. That suite costs more than it protects, and it is
  the reason teams stop refactoring. Repair path in `references/legacy.md` and the smell catalogue in
  `references/test-design.md` §9.

This is the same exit proof as REFACTOR in `references/canon-tdd.md` §3, applied to a whole suite.

## 9. The honest cost for an agent

Mockist style is the one an AI agent over-applies, for three mechanical reasons:

1. **Mocks make green cheap.** A test whose collaborators are all stubbed passes as soon as the calls
   line up, with no correct behaviour anywhere. An agent optimising for "suite is green" is drawn
   straight to it.
2. **Mocks are locally inferable.** Writing a real `PercentPolicy` needs domain knowledge; writing
   `vi.fn().mockReturnValue(250)` needs only the call site. The second is available from the file in
   context; the first is not.
3. **Interaction assertions are auto-satisfiable.** `expect(x.f).toHaveBeenCalled()` can be made true
   by reading the production code — the same defect class as a tautological test (T7).

Countermeasures, enforced in `references/agent-loop.md`:

| Risk                           | Control                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| Mocking internal collaborators | Before any double, name the process the dependency talks to. No answer → no double (T8) |
| Green with no behaviour        | Mutate the production code deliberately; a test that survives is worthless (T11)        |
| Over-specified call assertions | Cap interaction assertions per test; prefer a recording fake                            |
| Silent stubs                   | Never `vi.fn()` / bare `MagicMock` without an explicit return derived from the spec     |

The classicist failure mode — slow, coarse tests — is _cheaper to recover from_ than the mockist
failure mode. Slow tests are fixed by splitting levels; implementation-coupled tests are fixed by
deleting and rewriting them. When the call is genuinely close, choose the sociable, state-based test.
