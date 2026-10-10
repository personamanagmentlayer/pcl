# Engineering constitution — Northwind Billing

| Field            | Value                              |
| ---------------- | ---------------------------------- |
| **Version**      | 1.2.0                              |
| **Ratified**     | 2025-03-04                         |
| **Last amended** | 2026-01-19                         |
| **Custodian**    | Head of Engineering                |
| **Applies to**   | All services in the billing estate |

---

## Article 1 — Library/module first

**Statement.** Every capability MUST begin as a standalone module with a declared public
interface, no dependency on a transport or a framework, and its own tests. Entry points MUST be
thin adapters that translate and delegate.

**Rationale.** A capability that only runs inside a web request cannot be tested quickly or
extracted later. Forcing the domain to compile without its delivery mechanism costs nothing on
day one and pays every time the delivery mechanism changes.

**Verification.** At G2 the plan names the module and shows its dependency list carries no
transport package. At G4 the module's tests run with the web and queue layers absent.

**Exceptions.** Presentational code with no domain decision, and code generated from a contract.
Anything else needs a Complexity Tracking entry with an owner and an expiry.

## Article 2 — Contract first

**Statement.** Any interface crossing a team, process or trust boundary MUST have a written,
version-controlled contract reviewed and merged before the code that implements or consumes it.

**Rationale.** A contract written after the code documents an accident. Written first, it is the
one artefact two teams can disagree about cheaply.

**Verification.** At G2 every contract listed in the plan exists and names a real consumer. At G3
the task writing each contract precedes the task implementing it. At G4 a contract test asserts
the running implementation matches the merged contract.

**Exceptions.** Interfaces private to a single deploy unit changed atomically with all callers.

## Article 3 — Test first

**Statement.** No implementation code MAY be written before a test that fails for the intended
reason exists, is committed, and has been observed to fail with an assertion rather than an
import error.

**Rationale.** A test written after the code tests the code that exists; a test written before it
tests the requirement. Only the second can tell you the requirement was misunderstood.

**Verification.** At G3 the wave ordering places contract and acceptance tests before
implementation. At G4 version history shows each test committed no later than the code it covers.

**Exceptions.** Spikes, provided the result is deleted rather than merged.

## Article 4 — Observability

**Statement.** Every capability MUST emit structured events for its significant outcomes, a
measurement of each non-functional target it claims, and a correlation identifier that survives
every boundary it crosses.

**Rationale.** A non-functional target you do not measure is an opinion, and the correlation
identifier is the difference between a ten-minute and a ten-hour incident.

**Verification.** At G2 the plan lists a signal with a threshold for every stated target. At G4
each signal is observable in a running environment and one alert has been fired in a drill.

**Exceptions.** Build tooling with no runtime.

## Article 5 — Simplicity budget

**Statement.** A plan MUST introduce no more than three new runtime components and no more than
one new persistence technology.

**Rationale.** Complexity is added one defensible step at a time and removed never. A hard number
makes the cost explicit while someone can still choose otherwise.

**Verification.** At G2 the reviewer counts components in the architecture map. Over budget with
no Complexity Tracking entry fails the gate.

**Exceptions.** One-for-one replacement does not count. Emergencies may exceed the budget for at
most thirty days.

## Article 6 — Anti-abstraction

**Statement.** Code MUST use its frameworks and libraries directly. A wrapper or interface MUST
NOT be introduced before a second concrete implementation exists or is dated and committed to.

**Rationale.** The abstraction invented before the second case generalises the one case you have,
and hides the documented thing it wraps behind an undocumented one.

**Verification.** At G2 every single-implementation interface is listed in Complexity Tracking
with the second implementation named and dated.

**Exceptions.** Test doubles at a genuine boundary, and inversions Article 1 itself requires.

## Article 7 — Integration-first testing

**Statement.** Every acceptance criterion MUST be decided by a test exercising the real boundary
it concerns. Doubles MAY stand in for third parties outside your control, never for your own
components.

**Rationale.** A test with the boundary mocked proves the code does what the author believed the
boundary does. Outages live in that gap.

**Verification.** At G2 the testing strategy names a level per criterion and states what is real
at that level. At G4 each criterion maps to a test running against that boundary.

**Exceptions.** Third parties with no usable test environment, stubbed plus a scheduled contract
test against the real service.

## Article 8 — Reversibility and migration

**Statement.** Every change MUST be reversible, or MUST state the exact moment it stops being
reversible and what is lost. Data changes MUST follow expand, migrate, contract. Every backfill
MUST be restartable and idempotent.

**Rationale.** The ability to undo is what makes shipping frequently safe, and a backfill that
cannot be resumed will be run twice by a tired person at an awkward hour.

**Verification.** At G2 the rollback trigger, the procedure and the point of no return are stated
concretely. At G4 the rollback has been executed outside production and the backfill run twice
with identical results.

**Exceptions.** Genuinely irreversible operations, documented with a compensating action where
one exists.

## Article 9 — Security and data baseline

**Statement.** Every capability MUST authenticate the caller, perform an object-level
authorisation check on every access to a specific record, validate external input at the
boundary, hold no secret in source or in a log, encrypt personal and financial data in transit
and at rest, and declare a retention period with a deletion path.

**Rationale.** These are the failures in every breach report, and the object-level check is the
most commonly omitted: role checks pass and the caller reads another tenant's record.

**Verification.** At G2 the plan states the object-level check and the retention rule for every
class of personal data. At G4 an authorisation test proves a second tenant's record is refused
and the deletion path has been executed end to end.

**Exceptions.** None for the object-level check, secrets, or encryption in transit.

---

# Governance

## G.1 Precedence

This constitution outranks every plan, design document and individual preference. Where a plan
conflicts with an article, the plan is corrected or the conflict is recorded in that plan's
Complexity Tracking table with a named owner and an expiry date.

## G.2 Amendment procedure

Propose in writing, circulate for five working days, decide by the custodian, record in the log
below, and re-check in-flight plans at their next gate. An amendment MUST NOT be made to unblock
a change already in progress.

## G.3 Versioning

MAJOR when an article is added, removed or narrowed. MINOR when an article is loosened or an
exception added. PATCH for clarification only.

## G.4 Amendment log

| Version | Date       | Article(s) | Change                                     | Decided by          |
| ------- | ---------- | ---------- | ------------------------------------------ | ------------------- |
| 1.0.0   | 2025-03-04 | all        | Initial ratification                       | Head of Engineering |
| 1.1.0   | 2025-09-11 | 5          | Budget raised from two components to three | Head of Engineering |
| 1.2.0   | 2026-01-19 | 9          | Retention and deletion path added          | Head of Engineering |
