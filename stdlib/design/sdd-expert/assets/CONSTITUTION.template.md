# Engineering constitution — <organisation or product>

> **What this is.** The small set of rules that every plan in this repository is checked against.
> It is deliberately short, deliberately hard to change, and deliberately superior to any
> individual plan: **where a plan and this document disagree, this document wins** (S9).
>
> **What this is not.** A style guide, a tech-radar, or a list of preferences. If a rule can be
> broken on a Tuesday because someone was in a hurry, it is not an article — it is advice, and it
> belongs elsewhere.
>
> **How to use it.** Copy to `.specify/memory/constitution.md` (or `docs/constitution.md`). The
> nine articles below are written to be adopted as they stand: they are defaults that work, not
> placeholders. Read each one, and for each either keep it, sharpen the numbers in it, or delete it
> with a recorded reason. An article you keep without believing is worse than no article.
>
> Every article has the same four parts: **Statement** (normative, MUST form), **Rationale** (why
> it earns its place), **Verification** (how a gate decides compliance — this is what makes the
> article real), **Exceptions** (the procedure, never the permission).
>
> Verify with `python scripts/audit_spec.py <repo root>`.

| Field            | Value                                        |
| ---------------- | -------------------------------------------- |
| **Version**      | `1.0.0`                                      |
| **Ratified**     | `YYYY-MM-DD`                                 |
| **Last amended** | `YYYY-MM-DD`                                 |
| **Custodian**    | `<role accountable for amendments>`          |
| **Applies to**   | `<repositories, services or teams in scope>` |

---

## Article 1 — Library/module first

**Statement.** Every capability MUST begin its life as a standalone library or module with a
declared public interface, no dependency on a transport, a framework, or a request context, and its
own tests. Application entry points — HTTP handlers, CLI commands, jobs, UI controllers — MUST be
thin adapters that translate and delegate, containing no domain decision of their own.

**Rationale.** A capability that can only run inside a web request cannot be tested quickly,
reused, or extracted. Forcing the domain to compile without its delivery mechanism is the cheapest
architectural discipline available: it costs nothing on day one and pays every time the delivery
mechanism changes. It also makes the boundary of a capability visible, which is what makes S1
(one capability, one spec) enforceable in code rather than in prose.

**Verification.** At **G2**, `plan.md` § 2 names the module and shows that its dependency list
contains no transport or framework package. At **G4**, the module's test suite runs with the
application's web, queue and scheduler layers absent; if it cannot, the article is violated.

**Exceptions.** Purely presentational code with no domain decision, and code generated from a
contract, are out of scope. Anything else requires a Complexity Tracking entry in `plan.md` § 10
with a named owner and an expiry date.

---

## Article 2 — Contract first

**Statement.** Any interface crossing a team, process or trust boundary MUST have a written,
version-controlled contract — schema, API document, event definition or protocol file — reviewed
and merged **before** the code that implements or consumes it. The contract is a generated artefact
of the plan (S13); it MUST NOT be reverse-engineered from an implementation after the fact.

**Rationale.** A contract written after the code documents an accident. Written first, it is the
one artefact two teams can disagree about cheaply — the disagreement costs a review comment instead
of a migration. It also makes compatibility a decision rather than a discovery.

**Verification.** At **G2**, every contract in `plan.md` § 6 exists in `contracts/` and names a
real consumer. At **G3**, the task that writes each contract precedes the task that implements it.
At **G4**, a contract test asserts that the running implementation matches the merged contract.

**Exceptions.** Interfaces private to a single deploy unit, changed atomically with all callers,
need no separate contract. Prototypes exempt for a maximum of one iteration, recorded with an
expiry date.

---

## Article 3 — Test first

**Statement.** No implementation code MAY be written before a test that fails for the intended
reason exists, is committed, and has been observed to fail. The failure MUST be an assertion about
behaviour, not an import error, a missing fixture or a syntax error. Tests MUST be written from the
acceptance criteria in `spec.md`, not from the implementation.

**Rationale.** A test written after the code tests the code that exists; a test written before it
tests the requirement. The distinction is not ceremonial — the first cannot tell you the
requirement was misunderstood, which is the failure mode that actually costs money. Observing the
failure is what makes the test trustworthy: an assertion that has never failed has never been
shown to assert anything.

**Verification.** At **G3**, the wave ordering in `tasks.md` places contract and acceptance tests
before implementation tasks, and each such task's Verify column asserts a _failing_ run. At **G4**,
version history shows the test committed no later than the implementation it covers, and every
acceptance criterion in `spec.md` maps to at least one automated test (S8, audit check `AC001`).

**Exceptions.** Spikes and throwaway exploration, provided the result is deleted rather than
merged. Bug fixes MUST add the failing test first; this is not an exception but the clearest case.

---

## Article 4 — Observability

**Statement.** Every capability MUST emit, from the day it ships: structured events for its
significant outcomes (success, each distinct failure class, each state transition), a measurement
of each non-functional target it claims, and a correlation identifier that survives every boundary
it crosses. Every alert MUST name the condition, the threshold and the human action it implies.

**Rationale.** Software you cannot observe is software you cannot operate, and a non-functional
requirement you do not measure is an opinion. The correlation identifier is the difference between
a ten-minute and a ten-hour incident. Retrofitting all three is disproportionately expensive
because the interesting values are no longer in scope at the point you need them.

**Verification.** At **G2**, `plan.md` § 7.3 lists a signal for every `NFR-###` with a threshold.
At **G4**, each listed signal is observable in a running environment, and an alert has been fired
deliberately at least once (a drill) rather than assumed to work.

**Exceptions.** Code with no runtime — build tooling, pure static generation — is out of scope.
Otherwise, an owner and an expiry in § 10.

---

## Article 5 — Simplicity budget

**Statement.** A plan MUST introduce no more than **three** new runtime components (service,
datastore, queue, cache, scheduler, third-party dependency with an operational footprint) and no
more than **one** new persistence technology. Exceeding either number requires a Complexity
Tracking entry naming the simpler alternative that was tried or rejected, with the concrete reason
it fails.

**Rationale.** Complexity is added one defensible step at a time and removed never. A hard number
does not make the right design obvious; it makes the _cost_ of the design explicit at the moment
someone can still choose otherwise. The exact number matters less than its existence — pick one
your team feels, and keep it.

**Verification.** At **G2**, the reviewer counts the components in `plan.md` § 3.1 and the
persistence technologies in § 5. Over budget with no § 10 entry fails the gate (audit check
`PL002`).

**Exceptions.** Replacing a component one-for-one does not count against the budget. Emergencies
may exceed it with a maximum 30-day expiry, after which the entry is a build break.

---

## Article 6 — Anti-abstraction

**Statement.** Code MUST use its frameworks, libraries and platform features directly. Wrappers,
facades, adapters and "just in case" interfaces MUST NOT be introduced before a second concrete
implementation exists or a dated, documented commitment to one exists. One implementation behind an
interface is a violation, regardless of how likely the second one feels.

**Rationale.** Speculative abstraction pays a certain cost now for an uncertain benefit later, and
the abstraction invented before the second case is almost always wrong — it generalises the one
case you have. Worse, it hides the framework it wraps, so the team ends up maintaining a private,
undocumented, worse version of something that had documentation. Deleting the wrapper later is
cheap; un-learning a wrong abstraction is not.

**Verification.** At **G2**, every interface in `plan.md` § 3.1 with exactly one implementation is
listed in § 10 with the second implementation named and dated. At **G4**, review rejects any
single-implementation interface added during execution.

**Exceptions.** Test doubles at a genuine boundary. Interfaces that exist to invert a dependency
the constitution itself requires (Article 1). Both are recorded, not assumed.

---

## Article 7 — Integration-first testing

**Statement.** Every acceptance criterion MUST be decided by a test that exercises the real
boundary it concerns: real database for persistence claims, real serialisation for contract
claims, real process boundary for integration claims. Mocks and stubs MAY stand in for
third parties outside your control and for genuinely slow or destructive operations — never for
your own components, and never for the boundary the criterion is about.

**Rationale.** A unit test with the boundary mocked proves the code does what the author believed
the boundary does. Every expensive outage sits in the gap between that belief and the boundary's
behaviour. Testing at the real boundary is slower per run and far cheaper per year. It is also the
only way S8 means anything: "every acceptance criterion has an automated test" is worthless if the
test asserts against a mock the author wrote.

**Verification.** At **G2**, `plan.md` § 8 names a level for each acceptance criterion and states
what is real at that level. At **G4**, every acceptance criterion maps to a test that runs against
the real boundary named in § 8 (audit checks `AC001`, `TR005`).

**Exceptions.** Third-party services without a usable test environment: stub, and record a
contract test against the real service running on a schedule. Destructive or chargeable
operations: stub, and record the manual verification that was performed instead.

---

## Article 8 — Reversibility & migration

**Statement.** Every change MUST be reversible, or MUST state in `plan.md` § 7.5 the exact moment
it stops being reversible and what is lost. Schema and data changes MUST follow expand → migrate →
contract, with old and new readable simultaneously for at least one full release cycle. Every
backfill MUST be restartable and idempotent. Deployment MUST NOT require a coordinated,
simultaneous release of more than one deploy unit.

**Rationale.** The ability to undo is what makes shipping frequently safe, and shipping frequently
is what makes each change small enough to reason about. The expand/migrate/contract sequence is
what converts an irreversible schema change into three reversible ones. A backfill that cannot be
resumed will be run twice by a tired person at an awkward hour, so it must be safe to run twice.

**Verification.** At **G2**, § 7.4 and § 7.5 are answered concretely — trigger, procedure, point of
no return. At **G4**, the rollback procedure has been executed in a non-production environment, and
the backfill has been run twice against the same data with identical results.

**Exceptions.** Genuinely irreversible operations (external payment capture, physical dispatch,
a deletion required by law) are permitted once documented, with the point of no return stated and
a compensating action named where one exists.

---

## Article 9 — Security & data baseline

**Statement.** Every capability MUST: authenticate the caller and perform an **object-level**
authorisation check on every access to a specific record; validate all external input at the
boundary and reject rather than coerce; hold no secret in source, in a URL, or in a log; encrypt
personal and financial data in transit and at rest; declare a retention period and a deletion path
for every class of personal data it stores; and log security-relevant events without logging the
sensitive values themselves.

**Rationale.** These are the failures that appear in every breach report, and every one of them is
cheaper to prevent at design time than to remediate. The object-level check is called out
separately because it is the single most common omission: role checks pass, and the caller reads
another tenant's record. Retention is included because data you no longer hold cannot leak, and
because deletion paths retrofitted under legal pressure are always wrong.

**Verification.** At **G2**, `plan.md` § 7.1 states the object-level check and § 5 states retention
and deletion for every personal-data class. At **G4**, an authorisation test proves a second
tenant's record is refused, secret scanning passes on the change, and the deletion path has been
executed end to end at least once.

**Exceptions.** None for the object-level check, secrets, or encryption in transit. Retention
periods may be provisional for one release with a dated § 10 entry naming who sets the final value.

---

# Governance

## G.1 Precedence

This constitution outranks every `plan.md`, every design document, every convention and every
individual preference (S9). Where a plan conflicts with an article, the plan is wrong. The plan is
corrected, or the conflict is recorded in that plan's Complexity Tracking table with a named owner
and an expiry date — and an expired entry is a build break, not a note.

Where this constitution conflicts with a legal, regulatory or contractual obligation, the
obligation wins and the article is amended to say so. Silence is not resolution.

## G.2 Amendment procedure

1. **Propose.** A written amendment: the article touched, the exact new text, the problem that the
   current text causes, and at least one real change that would have gone differently.
2. **Circulate.** A minimum of five working days for objection. Objections are answered in
   writing, not in a meeting that leaves no record.
3. **Decide.** The custodian decides. A MAJOR amendment additionally requires the explicit consent
   of every team in scope.
4. **Record.** The amendment log below gains a row. The version and `Last amended` date are
   updated in the same commit as the article text.
5. **Migrate.** Plans already approved against the previous version remain valid until their
   feature ships. Plans in flight are re-checked against the new version at their next gate.

An amendment MUST NOT be made to unblock a specific change in progress. If an article is blocking
work today, the correct instrument is a Complexity Tracking entry with an expiry, and the amendment
is proposed afterwards, calmly.

## G.3 Versioning

This document is versioned `MAJOR.MINOR.PATCH`, independently of any software it governs.

| Bump      | When                                                                                                                                                    | Effect on existing plans                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **MAJOR** | An article is added, removed, or its Statement is narrowed — anything that could make a currently compliant plan non-compliant                          | All in-flight plans re-run their constitution check at the next gate |
| **MINOR** | An article's Statement is loosened, an exception is added, or Rationale/Verification gains materially new obligations that no compliant plan could fail | No re-check required; new plans use the new text                     |
| **PATCH** | Clarification, wording, examples, typography — no change to what is permitted or required                                                               | None                                                                 |

Every `spec.md` and `plan.md` records the constitution version it was written against. A plan whose
recorded version is behind by a MAJOR is re-checked before gate **G2** passes.

## G.4 Amendment log

| Version | Date         | Article(s) | Change               | Rationale | Decided by    |
| ------- | ------------ | ---------- | -------------------- | --------- | ------------- |
| `1.0.0` | `YYYY-MM-DD` | all        | Initial ratification | —         | `<custodian>` |
|         |              |            |                      |           |               |

## G.5 Ratification

| Field                     | Value                              |
| ------------------------- | ---------------------------------- |
| **Version**               | `1.0.0`                            |
| **Ratified**              | `YYYY-MM-DD`                       |
| **Last amended**          | `YYYY-MM-DD`                       |
| **Custodian**             | `<role>`                           |
| **Next scheduled review** | `YYYY-MM-DD` — at minimum annually |

| Signatory | Role | Date |
| --------- | ---- | ---- |
|           |      |      |
