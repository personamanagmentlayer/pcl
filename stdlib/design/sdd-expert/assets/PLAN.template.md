# Technical plan — <capability name>

> **What this is.** The _how_, written only after `spec.md` passes gate **G1**. It answers the
> spec's WHAT with an architecture, a set of decisions, and the evidence that the constitution is
> respected. Contracts and the data model are **generated artefacts of this plan** (S13), not
> inputs to it.
>
> **Precedence.** The constitution outranks this plan (S9). Where the plan violates an article,
> the violation is either removed or justified in § 10 Complexity Tracking with a named owner and
> an expiry date. "We'll clean it up later" without an owner and a date is not a justification.
>
> **Gate G2** passes when § 2 has a verdict for every article, § 10 covers every `violated`
> verdict, and no unresolved `[NEEDS CLARIFICATION]` remains in `spec.md` (S6).
>
> **How to use it.** Copy to `specs/NNN-kebab-slug/plan.md`. Cite requirement IDs from `spec.md`
> constantly — every decision below exists to satisfy one. Delete the _italic_ guidance and the
> rows marked `— example, delete —`.
>
> Verify with `python scripts/audit_spec.py specs/NNN-kebab-slug`.

| Field                    | Value                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| **Spec ID**              | `NNN`                                                              |
| **Spec**                 | `./spec.md` — status must be `approved` before this plan is merged |
| **Owner**                | `<engineer accountable for the design>`                            |
| **Status**               | `draft` \| `in review` \| `approved` \| `superseded`               |
| **Branch**               | `NNN-kebab-slug`                                                   |
| **Created**              | `YYYY-MM-DD`                                                       |
| **Last reviewed**        | `YYYY-MM-DD` — and by whom                                         |
| **Constitution version** | `<semver — must match or supersede the version in spec.md>`        |

---

## 1. Context & constraints

_What already exists that this must live inside, and what you are not free to change. Be concrete:
name the systems, the team boundaries, the release train, the data you inherit. This is the
section that explains why the obvious design is not the chosen one._

| Constraint                                                                     | Kind           | Consequence for this plan                            |
| ------------------------------------------------------------------------------ | -------------- | ---------------------------------------------------- |
| _— example, delete —_ Invoice data is owned by another team and read-only here | Organisational | No schema changes upstream; a read model is required |
| _— example, delete —_ Exports must survive a process restart                   | Operational    | State cannot live only in memory                     |
|                                                                                |                |                                                      |

**Requirements in scope of this plan.** _List the `FR-###` / `NFR-###` IDs this plan addresses.
Every ID here must exist in `spec.md` (audit check `PL004`); every requirement in `spec.md` must
appear either here or in a named follow-up plan._

---

## 2. Constitution check — Gate G2

_One row per article, in article order. `pass` means you can point at the evidence. `N/A` means the
article genuinely does not apply and the Evidence column says why. `violated` means you are doing
it anyway — and § 10 must then carry a matching entry with owner and expiry (audit check `PL002`)._

_Fill this **before** the architecture section, not after. Its purpose is to change the design,
not to rubber-stamp it._

| Article                       | Verdict (pass/violated/N-A)    | Evidence                                                                   |
| ----------------------------- | ------------------------------ | -------------------------------------------------------------------------- |
| 1 — Library/module first      | _— example, delete —_ pass     | Export logic ships as `invoice-export` module with no transport dependency |
| 2 — Contract first            | _— example, delete —_ pass     | `contracts/export.openapi.yaml` written and reviewed before any handler    |
| 3 — Test first                | _— example, delete —_ pass     | `T-004` writes failing contract tests before `T-010` implements            |
| 4 — Observability             |                                |                                                                            |
| 5 — Simplicity budget         | _— example, delete —_ violated | Three components introduced where two would serve — see § 10 `CT-1`        |
| 6 — Anti-abstraction          |                                |                                                                            |
| 7 — Integration-first testing |                                |                                                                            |
| 8 — Reversibility & migration |                                |                                                                            |
| 9 — Security & data baseline  |                                |                                                                            |

---

## 3. Architecture summary

_Three to eight sentences of prose first: what the shape is, and the one property that makes it the
right shape for these requirements. Then the map._

### 3.1 Component & boundary map

_A component is something with an owner, a failure mode and a deployable identity. Draw the
boundaries that matter — process, trust, team, transaction — and say what crosses each._

```
<ASCII or mermaid diagram; boundaries drawn explicitly>
```

| Component                                 | Responsibility                          | Owns           | Depends on         | Boundary crossed | Satisfies          |
| ----------------------------------------- | --------------------------------------- | -------------- | ------------------ | ---------------- | ------------------ |
| _— example, delete —_ Export orchestrator | Accepts a request, tracks its lifecycle | Export records | Invoice read model | Process + trust  | `FR-001`, `FR-002` |
|                                           |                                         |                |                    |                  |                    |

### 3.2 What is deliberately _not_ built

_The design's non-goals. Each line prevents a future reader from "fixing" an intentional omission._

- ***

## 4. Decisions

_One row per decision that a competent engineer could reasonably have made differently. If there
was no alternative, it is not a decision — it is a constraint, and belongs in § 1._

_Alternatives rejected must name the alternative and the reason. "Not a good fit" is not a reason.
Consequence is what you have signed up to live with, including the cost of reversing it._

| ID        | Decision                                                                           | Rationale                                                   | Alternatives rejected                                                                                                           | Consequence                                                         | Satisfies           |
| --------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------- |
| `ADR-001` | _— example, delete —_ Exports are produced asynchronously and fetched by reference | A 10 000-invoice period cannot meet `NFR-001` synchronously | Synchronous response — breaches the 30 s target above ~2 000 invoices; streaming response — no retry after a dropped connection | Callers must poll or subscribe; a lifecycle and an expiry now exist | `NFR-001`, `FR-001` |
| `ADR-002` |                                                                                    |                                                             |                                                                                                                                 |                                                                     |                     |

_Decisions with consequences beyond this capability get their own file in `docs/adr/` and are
referenced here by ID._

---

## 5. Data model

_The full model lives in [`./data-model.md`](./data-model.md) — a **generated artefact of this
plan** (S13). This section carries only the summary and the things a reviewer must not miss._

| Aspect                      | This plan                                         |
| --------------------------- | ------------------------------------------------- |
| Entities introduced         | _— example, delete —_ `Export`, `ExportItem`      |
| Entities read but not owned | _— example, delete —_ `Invoice` (owned by ledger) |
| Identity strategy           |                                                   |
| Retention & deletion        |                                                   |
| Migration required          | yes / no — if yes, § 7.4                          |
| Backwards compatibility     |                                                   |

_If `spec.md` § 7 lists key entities and no `data-model.md` exists, the audit reports `PL005`._

---

## 6. Contracts

_Contracts live in [`./contracts/`](./contracts/) and are generated from this plan, never
hand-negotiated after implementation (S13). One row per contract file. A contract with no named
consumer is speculative — delete it or name the consumer._

| Contract file                                             | Kind         | Owner                 | Consumer(s)                     | Version / compatibility | Satisfies          |
| --------------------------------------------------------- | ------------ | --------------------- | ------------------------------- | ----------------------- | ------------------ |
| _— example, delete —_ `contracts/export.openapi.yaml`     | HTTP API     | Billing platform team | Finance web client, partner ETL | Additive-only until v2  | `FR-001`, `FR-003` |
| _— example, delete —_ `contracts/export-ready.event.json` | Event schema | Billing platform team | Notification service            | Additive-only           | `FR-001`           |
|                                                           |              |                       |                                 |                         |                    |

**Contract test location.** _Where the tests that hold each contract honest live, and which task
writes them._

---

## 7. Cross-cutting concerns

_Every subsection must be answered. "Not applicable" is an acceptable answer only with a reason._

### 7.1 Authentication & authorisation

| Question                                                              | Answer |
| --------------------------------------------------------------------- | ------ |
| Who may invoke this, and how are they identified?                     |        |
| Object-level check — what proves _this_ caller may see _this_ record? |        |
| Tenancy / data isolation model                                        |        |
| Privilege escalation path a reviewer should look for                  |        |

### 7.2 Error model

| Question                                                       | Answer |
| -------------------------------------------------------------- | ------ |
| Failure taxonomy (caller error / our error / dependency error) |        |
| What a caller receives, and what it can do about it            |        |
| What is retryable, and with what backoff                       |        |
| What is never exposed to the caller                            |        |

### 7.3 Observability

_Article 4 is checked here. Name the signals, not the tooling category._

| Signal                                     | What it answers           | Emitted by   | Alert threshold   |
| ------------------------------------------ | ------------------------- | ------------ | ----------------- |
| _— example, delete —_ Export duration, p95 | Are we meeting `NFR-001`? | Orchestrator | > 30 s for 10 min |
|                                            |                           |              |                   |

### 7.4 Migration & backfill

| Question                                             | Answer |
| ---------------------------------------------------- | ------ |
| Is existing data changed?                            |        |
| Order of operations (expand → migrate → contract)    |        |
| How long do old and new coexist?                     |        |
| How is the backfill made restartable and idempotent? |        |

### 7.5 Rollback

_Article 8. A plan you cannot reverse is a plan you cannot ship._

| Question                                                       | Answer |
| -------------------------------------------------------------- | ------ |
| What is the trigger to roll back?                              |        |
| Exact reversal procedure                                       |        |
| What becomes irreversible, and at which moment                 |        |
| Data written by the new path — what happens to it on rollback? |        |

---

## 8. Testing strategy

_One row per level. The point of the table is the last column: every acceptance criterion in
`spec.md` must appear at least once, and every row must name a level at which it is decided
(S8, Article 7). A criterion tested only by a unit test is usually not tested._

| Level                | What it proves                                                               | Environment & doubles                | ACs covered        | Owning task |
| -------------------- | ---------------------------------------------------------------------------- | ------------------------------------ | ------------------ | ----------- |
| Contract             | _— example, delete —_ The published schema matches what the service produces | Real serialisation, no network       | `AC-1.1`, `AC-2.1` | `T-004`     |
| Integration          | _— example, delete —_ A request produces a fetchable file end to end         | Real datastore, stubbed ledger       | `AC-1.1`, `AC-1.2` | `T-005`     |
| Unit                 |                                                                              |                                      |                    |             |
| Non-functional       | _— example, delete —_ `NFR-001` holds at 10 000 invoices                     | Load harness, production-shaped data | —                  | `T-014`     |
| Manual / exploratory |                                                                              |                                      |                    |             |

**Coverage statement.** _Name any acceptance criterion with no automated test, and why. Each one
is a violation of S8 and needs an entry in § 10._

---

## 9. Risks

_Things that could make this plan wrong. Not "the code might have bugs" — risks specific to these
decisions. The trigger column is what makes this table useful: the observable event that tells you
the risk has become real, so you act on evidence rather than anxiety._

| ID         | Risk                                                                         | Likelihood (L/M/H) | Impact (L/M/H) | Mitigation                                                               | Trigger — how we will know           | Owner    |
| ---------- | ---------------------------------------------------------------------------- | ------------------ | -------------- | ------------------------------------------------------------------------ | ------------------------------------ | -------- |
| `RISK-001` | _— example, delete —_ Ledger read model lags, producing an incomplete export | M                  | H              | Export records the ledger watermark it read and refuses to run behind it | Watermark age > 5 min at export time | `<name>` |
| `RISK-002` |                                                                              |                    |                |                                                                          |                                      |          |

---

## 10. Complexity tracking — Article 9 exceptions

> Every `violated` verdict in § 2 needs exactly one row here (audit check `PL002`). Every row needs
> a named human and a date (audit check `PL003`). An expired entry is a build break, not a note.

_"Simpler alternative rejected because" must describe the simpler thing you actually considered and
the concrete reason it fails. If you cannot name a simpler alternative, you have not looked._

| ID     | Violation                                             | Article               | Why it is necessary                                                                 | Simpler alternative rejected because                                                            | Owner    | Expiry     |
| ------ | ----------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------- | ---------- |
| `CT-1` | _— example, delete —_ Three components instead of two | 5 — Simplicity budget | The lifecycle store must outlive the request handler to satisfy `NFR-002` retention | Folding the store into the handler loses all exports on restart, breaking `AC-1.1` under deploy | `<name>` | 2026-06-30 |
| `CT-2` |                                                       |                       |                                                                                     |                                                                                                 |          |            |

---

## 11. Open technical questions

*Questions about *how*, not *what*. A question about what the system should do belongs in
`spec.md` § 11 — move it there rather than answering it here (S11).*

| ID       | Question                                                                                  | Blocks                | Owner    | Resolve by | Answer & date |
| -------- | ----------------------------------------------------------------------------------------- | --------------------- | -------- | ---------- | ------------- |
| `OQ-101` | _— example, delete —_ Can the ledger read model expose a watermark, or must we infer one? | `ADR-001`, `RISK-001` | `<name>` | 2026-02-01 | —             |
|          |                                                                                           |                       |          |            |               |

---

## 12. Plan review checklist — Gate G2

**Conformance**

- [ ] Every constitution article has a verdict in § 2, with evidence (S9 → `PL001`)
- [ ] Every `violated` verdict has a Complexity Tracking row (S9 → `PL002`)
- [ ] Every Complexity Tracking row has a named owner and a dated expiry (S9 → `PL003`)
- [ ] No unresolved `[NEEDS CLARIFICATION]` remains in `spec.md` (S6 → `CL001`)
- [ ] Every requirement ID cited here exists in `spec.md` (S7 → `PL004`)

**Design**

- [ ] Every requirement in scope is satisfied by a named component or decision (S7)
- [ ] Every decision names a rejected alternative and a concrete reason (S12)
- [ ] Boundaries are drawn explicitly and what crosses each is stated
- [ ] The plan says what it deliberately does not build (§ 3.2)
- [ ] The plan introduces no capability that `spec.md` does not require (S14)

**Contracts & data**

- [ ] Contracts exist in `contracts/` and each names a real consumer (S13 → `ST006`)
- [ ] `data-model.md` exists if `spec.md` lists key entities (S13 → `PL005`)
- [ ] Compatibility policy stated for every contract

**Operability**

- [ ] Authn/authz answered, including the object-level check
- [ ] Error model answered, including what is retryable
- [ ] Observability signals named, with thresholds (Article 4)
- [ ] Migration answered, including restartability
- [ ] Rollback answered, including what is irreversible and when (Article 8)

**Verification**

- [ ] Every acceptance criterion appears in § 8 at a level that genuinely decides it (S8)
- [ ] Non-functional targets have a test that measures them, not an opinion
- [ ] Reviewed by a second person; review recorded in version control (S12)
