# Engineering constitution — Acme Billing (deliberately defective fixture)

This file is a fixture. It is missing its governance metadata on purpose, and Article 1 is
missing its Verification clause on purpose. Do not copy it.

| Field          | Value               |
| -------------- | ------------------- |
| **Custodian**  | Someone, probably   |
| **Applies to** | Everything, vaguely |

---

## Article 1 — Library first

**Statement.** Capabilities SHOULD be modules where convenient.

**Rationale.** Modules are nice.

**Exceptions.** Ask in chat.

## Article 2 — Contract first

**Statement.** Interfaces crossing a team boundary MUST have a contract merged before the code
that implements them.

**Rationale.** A contract written after the code documents an accident.

**Verification.** At G2 every contract named by the plan exists and names a consumer.

**Exceptions.** Interfaces private to one deploy unit.

## Article 3 — Test first

**Statement.** No implementation code MAY be written before a test that fails for the intended
reason has been observed to fail.

**Rationale.** A test written after the code tests the code that exists.

**Verification.** At G4 history shows each test committed no later than the code it covers.

**Exceptions.** Spikes that are deleted rather than merged.
