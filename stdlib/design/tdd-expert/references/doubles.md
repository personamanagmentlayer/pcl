# Test Doubles

_Read before typing `mock`, `patch`, `stub`, `spy` or `fake` — and before accepting a test that
already contains one._

A test double is a design decision, not a testing convenience. Every double freezes an assumption
about a collaborator; when the assumption and reality diverge, the suite stays green and production
breaks. This file says which doubles are legitimate, where, and why.

## 1. The taxonomy (Meszaros)

Five kinds. Using the right word is not pedantry: teams that call everything a "mock" end up
verifying interactions they never meant to verify.

| Kind      | Definition                                                                                     | One-line example                                     | Right choice when                                                                      |
| --------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Dummy** | Passed to satisfy a signature; never used                                                      | `new Invoice(lines, NULL_LOGGER)`                    | A parameter is required by a constructor but irrelevant to this behaviour              |
| **Stub**  | Returns canned answers to calls made during the test                                           | `clock.now() -> 2026-01-31T00:00:00Z`                | The subject needs an input from a collaborator, and you assert on the subject's output |
| **Spy**   | A stub that also records how it was called                                                     | `gateway.charged == [{amount: 750}]`                 | You need to inspect an interaction, but as data rather than through a framework DSL    |
| **Mock**  | Pre-programmed with expectations; **fails the test itself** if the expected calls do not occur | `verify(publisher).publish(InvoiceSettled("inv_1"))` | The interaction _is_ the behaviour (§3)                                                |
| **Fake**  | A working, lightweight implementation                                                          | `InMemoryInvoiceRepository`                          | Anything stateful you own the interface of — the default choice (§5)                   |

The load-bearing distinction is mock vs the rest: a **mock verifies**, everything else **provides**.
A test can have many stubs and still be a state-verification test; one mock makes it an
interaction-verification test, with all the coupling that implies.

## 2. State verification vs interaction verification

|                      | State verification                           | Interaction verification                            |
| -------------------- | -------------------------------------------- | --------------------------------------------------- |
| Asserts              | The value returned, or the state left behind | Which messages were sent to which collaborators     |
| Couples the test to  | The subject's contract                       | The subject's _implementation_ — the calls it makes |
| Survives refactoring | Yes                                          | Only if the call graph is unchanged                 |
| Default              | **Yes**                                      | No                                                  |

## 3. When interaction verification is legitimate

**Only when the interaction is the behaviour** (T8). The test is: _if this call did not happen, has
the promise to the user been broken?_

Legitimate:

- A receipt email **must be sent** when an invoice settles.
- An `InvoiceSettled` event **must be published** to the bus.
- An audit record **must be written** for a refund.
- A payment **must be submitted** to the gateway exactly once, with an idempotency key.
- A cache entry **must be invalidated** when a price changes.

Not legitimate:

- `verify(policy).discountFor(1000)` — the promise is the _total_, not the call. Assert the total.
- `verify(repo).save(any())` — the promise is that a later read sees the new state. Use a fake and
  read it back.
- `verify(logger).info(...)` — logging is not a promise to the user unless it is a compliance
  requirement, in which case say so and treat it as an audit record.
- `verify(mapper).toDto(entity)` — an internal collaborator. Assert the DTO.

Even when verification is legitimate, **prefer a recording spy-fake over a mock framework**: assert
on the recorded list as data, so the failure message shows the whole picture rather than "wanted but
not invoked".

```ts
// ✓ Interaction is the behaviour, asserted as state on a recording fake.
const gateway = new RecordingGateway();
await settleInvoice('inv_1', gateway);
expect(gateway.charges).toEqual([
  { invoiceId: 'inv_1', amountCents: 750, idempotencyKey: 'inv_1' },
]);
```

## 4. The mocking policy

Three rules, in priority order.

1. **Mock at process boundaries you own the interface of.** A process boundary is anything that
   leaves your process: network, disk, database, clock, random source, message bus, subprocess,
   environment. _Own the interface_ means the type is yours — a port you declared, not a vendor's
   class.
2. **Never double internal collaborators by default.** If the dependency is a value object, a policy,
   an entity or a pure function, use the real one. A need to double an internal collaborator is a
   design finding: it usually means the class has two jobs, or infrastructure leaked into the domain.
3. **Never mock a type you do not own.** Wrap it in your own port first, then double the port.

Rule 3 deserves its reasoning, because it is the one most often waived. **The vendor's semantics are
not yours to stub.** When you write `when(stripeClient.charge(any())).thenReturn(ok())`, you have
asserted your belief about how Stripe behaves — including its retries, error taxonomy, partial
failures, rate-limit responses and field nullability. Nothing checks that belief. The library
upgrades, the semantics shift, your stub does not, and the suite stays green while production fails.
Wrapping gives you a narrow interface with semantics **you define and can verify** (§5), and it
confines vendor knowledge to one adapter that is tested against the real thing.

```
  domain ──> PaymentPort (yours) ──> StripePaymentAdapter ──> stripe-sdk
             ^                        ^
             double this              integration-test this against a real/sandbox endpoint
```

## 5. Decision tree: "I need to isolate X"

```
Does X cross a process boundary (network, disk, db, clock, random, bus, subprocess)?
│
├─ NO ──> Is X slow (> ~1 ms) or non-deterministic?
│         ├─ NO  ──> USE THE REAL OBJECT. Do not isolate at all.
│         └─ YES ──> Fix the design. If truly unavoidable, stub the narrow method only.
│
└─ YES ─> Do you own the interface (is it a port you declared)?
          │
          ├─ NO  ──> Wrap it in a port you own, then re-enter this tree. Integration-test
          │           the adapter separately against the real dependency.
          │
          └─ YES ─> Is X stateful (things you write are read back later)?
                    │
                    ├─ YES ──> USE A FAKE, verified by the shared contract suite (§6).
                    │
                    └─ NO ──> Is the call itself the promised behaviour?
                              ├─ YES ──> SPY or MOCK, asserting that one interaction.
                              └─ NO  ──> STUB it and assert on the subject's output.
```

Two additional techniques worth knowing:

- **Nullable / infrastructure-with-an-off-switch** — the production class itself ships a
  `createNull()` constructor that turns off the outbound call and records what would have happened.
  One implementation, no parallel fake to drift.
- **Do not isolate at all** — in-process, in-memory dependencies (a `Clock` reading an injected
  instant, an in-process cache) can simply be real.

## 6. Fakes are usually right

A fake is a real implementation with the expensive parts removed. It is the double that scales: one
fake serves a hundred tests, gives realistic behaviour (ordering, uniqueness constraints,
not-found), and does not couple any test to a call graph.

**The rule that makes fakes safe: a fake must satisfy the same contract test suite as the real
implementation.** Without this, the fake drifts and the suite lies.

```python
# tests/contracts/invoice_repository_contract.py
class InvoiceRepositoryContract:
    """Every InvoiceRepository implementation must satisfy this. Subclasses supply `repo`."""

    def test_saved_invoice_is_readable_by_id(self, repo):
        repo.save(an_invoice(id="inv_1", status="open").build())
        assert repo.get("inv_1").status == "open"

    def test_get_unknown_id_raises_not_found(self, repo):
        with pytest.raises(InvoiceNotFound):
            repo.get("inv_missing")

    def test_save_is_idempotent_on_the_same_version(self, repo):
        inv = an_invoice(id="inv_1", version=3).build()
        repo.save(inv); repo.save(inv)
        assert repo.get("inv_1").version == 3

    def test_save_with_stale_version_raises_conflict(self, repo):
        repo.save(an_invoice(id="inv_1", version=3).build())
        with pytest.raises(VersionConflict):
            repo.save(an_invoice(id="inv_1", version=2).build())

    def test_list_open_returns_only_open_invoices_oldest_first(self, repo): ...


# tests/unit/test_in_memory_invoice_repository.py      (fast; runs on every cycle)
class TestInMemoryInvoiceRepository(InvoiceRepositoryContract):
    @pytest.fixture
    def repo(self): return InMemoryInvoiceRepository()


# tests/integration/test_postgres_invoice_repository.py (slow; runs in CI and pre-merge)
@pytest.mark.integration
class TestPostgresInvoiceRepository(InvoiceRepositoryContract):
    @pytest.fixture
    def repo(self, pg_schema): return PostgresInvoiceRepository(pg_schema)
```

Properties this buys you:

1. Any behaviour the fake gets wrong fails against Postgres, loudly, in CI.
2. The contract is the **written specification of the port** — new implementations have a checklist.
3. Domain tests run against the fake in microseconds; the expensive suite runs once per pipeline
   (T14; level budgets in `references/scope-strategy.md`).
4. Contract violations that real infrastructure enforces (uniqueness, optimistic locking, ordering)
   are forced into the fake rather than discovered in production.

**Fakes must fail like the real thing.** A fake that never raises `VersionConflict`, never returns
empty pages, never rejects a duplicate key teaches your domain code that those cases do not exist.
Every error the contract names, the fake produces.

## 7. Over-mocking

### Symptoms

| Symptom                                                 | What it means                                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Test setup longer than the behaviour under test         | The test is about wiring, not behaviour                                                      |
| Mocks returning mocks (`when(a.b()).thenReturn(mockC)`) | You are re-implementing the object graph in the test; Law of Demeter violation in production |
| A behaviour-preserving refactor breaks 40 tests         | The suite tests implementation (`references/schools.md` §8)                                  |
| Suite green, production broken on integration           | No two real objects were ever connected — add the acceptance loop                            |
| Every test names the same five doubles                  | The subject has too many collaborators; split it                                             |
| `verify` count exceeds assertion count                  | The test verifies calls instead of outcomes                                                  |

### The measured heuristic

Count **distinct doubles per test**:

| Doubles | Verdict                                                                      |
| ------- | ---------------------------------------------------------------------------- |
| 0       | Ideal for domain tests                                                       |
| 1–2     | Normal for an application service with ports                                 |
| 3–4     | Smell — the subject probably has too many responsibilities                   |
| 5+      | Finding. Either the design needs splitting or the test is at the wrong level |

Count **interaction assertions per test**: more than **one** is almost always over-specification. The
behaviour rarely promises two independent side effects; if it does, that is two tests.

### Repair path

1. Replace stubs of stateful ports with a fake, verified by a contract suite (§6).
2. Replace `verify(...)` with an assertion on returned value or observable state, unless §3 applies.
3. Un-double every internal collaborator; use the real object.
4. Where doubling was hiding a design problem, extract the responsibility, then delete the doubles.
5. Re-run. Tests that now fail were asserting implementation; rewrite them against behaviour.

## 8. Framework traps

### Python — `unittest.mock`

```python
# ✗ Wrong: patches where the symbol is DEFINED. billing.service already holds its own reference.
mocker.patch("billing.gateways.stripe_client.charge")

# ✓ Right: patch where it is USED.
mocker.patch("billing.service.charge")
```

| Trap                               | Consequence                                                                                 | Control                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Patching the definition site       | The patch silently does nothing; the test exercises the real dependency or passes vacuously | Patch the _importing_ module's namespace                                         |
| `MagicMock()` without `spec`       | Any attribute or method exists; a typo becomes a passing test                               | `autospec=True` / `create_autospec` — signature and attribute names are enforced |
| `MagicMock` truthiness             | `if result:` is always true; `len()`, `__iter__`, `__contains__` all "work"                 | `autospec`, and explicit `return_value` derived from the spec                    |
| `patch` as a decorator stack       | Argument order is bottom-up; a mis-ordered signature silently swaps doubles                 | Use `with` blocks, or `mocker` fixtures, one per line                            |
| Forgetting `assert_called_*` typos | `mock.assert_called_once()` misspelled as `assert_called_once` (no parens) never fails      | `autospec`, plus a lint rule for bare `assert_called` attributes                 |

### TypeScript — Vitest

```ts
// ✗ Wrong: vi.fn() with no implementation returns undefined. The subject silently gets undefined,
//    and a downstream `?? 0` turns the bug into a plausible-looking pass.
const gateway = { charge: vi.fn() };

// ✓ Right: every double returns a value derived from the specification.
const gateway = {
  charge: vi.fn().mockResolvedValue({ status: 'captured', id: 'ch_1' }),
};
```

| Trap                             | Consequence                                                                                                | Control                                                                                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vi.mock` hoisting               | The factory runs before imports; referencing an outer `const` throws `Cannot access before initialization` | Define fixtures inside the factory, or use `vi.hoisted()`                                                                                               |
| Partial mocks                    | `vi.mock("./billing")` replaces the **whole** module; untouched exports become `undefined`                 | `importOriginal()` and spread, or double only what you must                                                                                             |
| Spying on your own module        | Internal calls use the local binding, not the module namespace — the spy never fires                       | Do not spy on internals; test the behaviour through the public entry point                                                                              |
| `vi.fn()` with no implementation | Silent `undefined` (above)                                                                                 | Always `mockReturnValue` / `mockResolvedValue`; lint bare `vi.fn()` in arrange blocks                                                                   |
| Mocks leaking between tests      | Order-dependent failures (T9)                                                                              | `restoreMocks` and `clearMocks` in the Vitest config — confirm the options against the installed version (`references/toolchain.md`), never from memory |

## 9. Time, randomness and identity

These are process-boundary dependencies even though they look like language built-ins, and they are
the most common cause of a non-deterministic suite (T9). Inject all four:

| Dependency         | Port                 | Test value                                                        |
| ------------------ | -------------------- | ----------------------------------------------------------------- |
| Current time       | `Clock.now()`        | A fixed instant with a real timezone, e.g. `2026-01-31T23:59:00Z` |
| Randomness         | `Rng.next()`         | A seeded generator, seed printed on failure                       |
| Identity           | `IdGenerator.next()` | A deterministic sequence `inv_1, inv_2, …`                        |
| Delay / scheduling | `Scheduler`          | Virtual time — advance explicitly, never sleep                    |

Full treatment — timezone and DST selection, virtual clocks, awaiting conditions instead of
sleeping, quarantine policy and flake-rate budgets — is in `references/flakiness.md`.

## 10. Wrong / Right — the same test twice

**Mock-heavy.** Four doubles, two interaction assertions, zero statements about the money.

```ts
// ✗
it('settles an invoice', async () => {
  const repo = {
    findById: vi.fn().mockResolvedValue(openInvoice),
    save: vi.fn(),
  };
  const policy = { discountFor: vi.fn().mockReturnValue(250) };
  const gateway = { charge: vi.fn().mockResolvedValue({ status: 'captured' }) };
  const bus = { publish: vi.fn() };

  await new SettleInvoice(repo, policy, gateway, bus).execute('inv_1');

  expect(repo.save).toHaveBeenCalled();
  expect(gateway.charge).toHaveBeenCalledWith(
    expect.objectContaining({ amountCents: 750 })
  );
});
```

It passes if the invoice is saved in the wrong state, if the status is never updated, if the event
carries the wrong payload, and if `discountFor` is fed the wrong base. Renaming `save` to `put`
breaks it. Inlining `policy` into `Invoice` breaks it. Neither change alters behaviour.

**Fake-based.** One real policy, two fakes, assertions on state and on the one interaction that _is_
the behaviour.

```ts
// ✓
it('charges the discounted total and records the invoice as settled', async () => {
  const repo = new InMemoryInvoiceRepository([
    anInvoice('inv_1').withLine(1000, 1).open(),
  ]);
  const gateway = new RecordingPaymentGateway();
  const bus = new RecordingEventBus();

  await new SettleInvoice(
    repo,
    new PercentPolicy(25),
    gateway,
    bus,
    FIXED_CLOCK
  ).execute('inv_1');

  expect(repo.get('inv_1')).toMatchObject({
    status: 'settled',
    amountDueCents: 0,
  });
  expect(gateway.charges).toEqual([
    { invoiceId: 'inv_1', amountCents: 750, idempotencyKey: 'inv_1' },
  ]);
  expect(bus.published).toEqual([
    { type: 'InvoiceSettled', invoiceId: 'inv_1', totalCents: 750 },
  ]);
});
```

The `Right` version survives renaming repository methods, inlining the policy, batching writes and
reordering the internals — and it fails if the discount maths is wrong, if the invoice is left open,
or if the idempotency key is dropped. That asymmetry is the whole argument: **the fake-based test is
coupled to the promise, the mock-based test is coupled to the code.**
