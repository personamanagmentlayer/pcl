# Technical plan — Invoice export

| Field                    | Value                           |
| ------------------------ | ------------------------------- |
| **Spec ID**              | 001                             |
| **Spec**                 | ./spec.md — approved 2026-02-02 |
| **Owner**                | Ravi Menon, Billing platform    |
| **Status**               | approved                        |
| **Branch**               | 001-invoice-export              |
| **Created**              | 2026-02-03                      |
| **Last reviewed**        | 2026-02-10 by Dana Okonkwo      |
| **Constitution version** | 1.2.0                           |

---

## 1. Context and constraints

| Constraint                                                     | Kind           | Consequence for this plan                           |
| -------------------------------------------------------------- | -------------- | --------------------------------------------------- |
| Invoice data is owned by the ledger team and is read-only here | Organisational | No upstream schema change; a read model is required |
| A produced file must survive a process restart                 | Operational    | Request state cannot live only in memory            |
| Periods of up to 10 000 invoices must meet NFR-001             | Non-functional | Production cannot be synchronous with the request   |
| The finance role already exists in the identity service        | Organisational | No new role model; the object-level check uses it   |

**Requirements in scope of this plan.** FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, NFR-001,
NFR-002, NFR-003.

---

## 2. Constitution check — Gate G2

| Article                         | Verdict (pass/violated/N-A) | Evidence                                                                                |
| ------------------------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| 1 — Library/module first        | pass                        | `invoice_export` module has no web or queue dependency; see `pyproject.toml`            |
| 2 — Contract first              | pass                        | `contracts/openapi.yaml` merged 2026-02-05, before T-008                                |
| 3 — Test first                  | pass                        | T-005 and T-006 assert a failing run before T-009 begins                                |
| 4 — Observability               | pass                        | Duration, outcome and correlation id emitted; thresholds in § 7.3                       |
| 5 — Simplicity budget           | violated                    | Three components plus a blob store; see § 10 CT-1                                       |
| 6 — Anti-abstraction            | pass                        | The ledger client is used directly; no wrapper introduced                               |
| 7 — Integration-first testing   | pass                        | Every acceptance criterion is decided at contract or integration level, § 8             |
| 8 — Reversibility and migration | pass                        | No data migration; feature flag reverses the whole capability, § 7.5                    |
| 9 — Security and data baseline  | pass                        | Object-level check in § 7.1; retention in § 5; no personal data beyond the requester id |

---

## 3. Architecture summary

Export production is asynchronous. A request is accepted, recorded, and prepared by a worker that
reads the ledger read model and writes a file to object storage; the requester then fetches the
file by reference. Asynchrony is the one property that makes NFR-001 reachable for a
10 000-invoice period without holding a connection open.

### 3.1 Component and boundary map

```
 analyst ──HTTP──▶ [ export API ] ──enqueue──▶ [ export worker ] ──read──▶ ledger read model
                        │                            │
                        └────── export store ◀───────┘
                                    │
                                    └──▶ object storage (files, lifecycle-expired)
```

| Component     | Responsibility                                | Owns                   | Depends on                        | Boundary crossed | Satisfies                |
| ------------- | --------------------------------------------- | ---------------------- | --------------------------------- | ---------------- | ------------------------ |
| Export API    | Accept, authorise and report on requests      | Nothing                | Export store                      | Process, trust   | FR-004, FR-005, FR-006   |
| Export worker | Select invoices and write the file            | Nothing                | Ledger read model, object storage | Process          | FR-001, FR-002, FR-003   |
| Export store  | Hold request lifecycle and the file reference | Export request records | —                                 | —                | FR-004, NFR-002, NFR-003 |

### 3.2 What is deliberately not built

- No scheduler. Recurring exports are a non-goal of the spec.
- No filtering dimension beyond the period. Adding one would require a second spec.
- No notification channel. The requester asks; nothing is pushed.

---

## 4. Decisions

| ID      | Decision                                             | Rationale                                                   | Alternatives rejected                                                                                                                       | Consequence                                                                                    | Satisfies               |
| ------- | ---------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------- |
| ADR-001 | Produce asynchronously; fetch by reference           | A 10 000-invoice period cannot meet NFR-001 synchronously   | Synchronous response — measured at 74 s for 10 000 invoices, over the 30 s target; streaming response — no retry after a dropped connection | A request lifecycle and an expiry now exist, and FR-004 becomes necessary                      | NFR-001, FR-001, FR-004 |
| ADR-002 | Read the ledger read model, not the ledger of record | The ledger team owns writes and will not take our read load | Direct read of the ledger of record — rejected by the ledger team's own capacity review                                                     | The read model watermark becomes a correctness concern; see RISK-001                           | FR-001                  |
| ADR-003 | Store files in object storage with a lifecycle rule  | Retention is a storage policy, not application logic        | Application-side deletion job — a second scheduled thing to operate and to page on                                                          | Retention is enforced outside our code, so NFR-002 is verified by inspecting the bucket policy | NFR-002                 |
| ADR-004 | Authorise on the period, not on the file             | The period is the thing a role grants; the file is derived  | File-level access lists — drift from the role model within one period                                                                       | A revoked role takes effect on the next fetch, which AC-1.3 requires                           | FR-005, FR-006          |

---

## 5. Data model

The full model lives in [`./data-model.md`](./data-model.md).

| Aspect                      | This plan                                                               |
| --------------------------- | ----------------------------------------------------------------------- |
| Entities introduced         | `ExportRequest`                                                         |
| Entities read but not owned | `Invoice`, `AccountingPeriod` (ledger read model)                       |
| Identity strategy           | Opaque prefixed identifier, `exp_`, generated on accept                 |
| Retention and deletion      | Files expire at 30 days via a bucket lifecycle rule; records at 90 days |
| Migration required          | no                                                                      |
| Backwards compatibility     | New table only; nothing existing is read or written                     |

---

## 6. Contracts

| Contract file            | Kind     | Owner            | Consumer(s)                   | Version / compatibility | Satisfies                      |
| ------------------------ | -------- | ---------------- | ----------------------------- | ----------------------- | ------------------------------ |
| `contracts/openapi.yaml` | HTTP API | Billing platform | Finance web client, audit ETL | Additive-only until v2  | FR-001, FR-003, FR-004, FR-005 |

**Contract test location.** `tests/contract/test_export_contract.py`, written by T-005.

---

## 7. Cross-cutting concerns

### 7.1 Authentication and authorisation

| Question                                          | Answer                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Who may invoke this, and how are they identified? | Signed-in staff, identified by the identity service token                                                                 |
| Object-level check                                | Every accept and every fetch re-reads the caller's period-level grant from the identity service; a stale token is refused |
| Tenancy / data isolation                          | One tenant per ledger; the period id carries the tenant and is compared to the caller's grant                             |
| Privilege escalation path to look for             | Fetching a file reference produced by another analyst — covered by AC-1.3                                                 |

### 7.2 Error model

| Question               | Answer                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Failure taxonomy       | Caller error (unknown or open period, no grant), our error (worker failure), dependency error (read model unavailable) |
| What a caller receives | The request state and a stated reason; never an internal message                                                       |
| What is retryable      | Dependency errors, with the worker retrying three times at 5 s, 20 s, 60 s                                             |
| What is never exposed  | Ledger identifiers, internal stack information, the read model watermark                                               |

### 7.3 Observability

| Signal                                | What it answers         | Emitted by    | Alert threshold                |
| ------------------------------------- | ----------------------- | ------------- | ------------------------------ |
| Preparation duration, 95th percentile | Are we meeting NFR-001? | Export worker | above 30 s for 10 minutes      |
| Failed request share                  | Is SC-002 holding?      | Export worker | above 2 % over 30 minutes      |
| Failures with no recorded reason      | Is NFR-003 holding?     | Export store  | any occurrence                 |
| Read model watermark age              | Is RISK-001 real?       | Export worker | above 5 minutes at accept time |

### 7.4 Migration and backfill

| Question                            | Answer                                                       |
| ----------------------------------- | ------------------------------------------------------------ |
| Is existing data changed?           | No. One new table; no read or write of existing rows         |
| Order of operations                 | Create table, deploy worker disabled, enable behind the flag |
| How long do old and new coexist?    | Not applicable; there is no old path                         |
| Restartable and idempotent backfill | Not applicable; there is no backfill                         |

### 7.5 Rollback

| Question                     | Answer                                                                  |
| ---------------------------- | ----------------------------------------------------------------------- |
| Trigger to roll back         | Failed request share above 5 % for 15 minutes, or any wrong-period file |
| Reversal procedure           | Disable the feature flag, drain the worker, leave the table in place    |
| What becomes irreversible    | Nothing. Produced files are derived and expire on their own             |
| Data written by the new path | Export request rows remain and are read-only after rollback             |

---

## 8. Testing strategy

| Level                       | What it proves                                                     | Environment and doubles                                    | ACs covered            | Owning task |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------- | ----------- |
| Contract                    | The published shape matches what the service produces              | Real serialisation, no network                             | AC-1.1, AC-2.1, AC-2.2 | T-005       |
| Integration                 | A request produces a fetchable file end to end                     | Real store, real object storage, stubbed ledger read model | AC-1.1, AC-1.2         | T-006       |
| Integration (authorisation) | A caller outside the finance role is refused                       | Real identity service in test mode                         | AC-1.3, AC-1.4         | T-007       |
| Unit                        | Period boundary selection at the first and last second of a period | None                                                       | AC-1.1                 | T-009       |
| Non-functional              | NFR-001 holds at 10 000 invoices and 20 concurrent requests        | Load harness, production-shaped data                       | —                      | T-013       |

**Coverage statement.** Every acceptance criterion is decided at contract or integration level.
No criterion rests on a unit test alone.

---

## 9. Risks

| ID       | Risk                                                                  | Likelihood | Impact | Mitigation                                                            | Trigger                                         | Owner      |
| -------- | --------------------------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------- | ----------------------------------------------- | ---------- |
| RISK-001 | The ledger read model lags and a file omits a late invoice            | M          | H      | The worker records the watermark it read and refuses to run behind it | Watermark age above 5 minutes at accept time    | Ravi Menon |
| RISK-002 | Object storage lifecycle is misconfigured and files outlive retention | L          | M      | Bucket policy asserted by an integration test at deploy time          | The retention test fails in the deploy pipeline | Ravi Menon |
| RISK-003 | Concurrent requests for one period exhaust worker capacity            | M          | M      | Per-tenant concurrency limit of 20, measured against NFR-001          | Queue depth above 50 for 10 minutes             | Priya Shah |

---

## 10. Complexity tracking — Article exceptions

| ID   | Violation                                             | Article | Why it is necessary                                                                                                            | Simpler alternative rejected because                                                                                                                     | Owner      | Expiry     |
| ---- | ----------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- |
| CT-1 | Four runtime components where the budget allows three | 5       | The worker must outlive the request to meet NFR-001, and object storage is where retention is enforced without a scheduled job | Producing the file inside the API process was measured at 74 s for 10 000 invoices, over the NFR-001 target, and loses every in-flight request on deploy | Ravi Menon | 2026-08-31 |

---

## 11. Open technical questions

| ID     | Question                                                                                 | Blocks            | Owner      | Resolve by | Answer and date                                    |
| ------ | ---------------------------------------------------------------------------------------- | ----------------- | ---------- | ---------- | -------------------------------------------------- |
| OQ-101 | Can the ledger read model expose its watermark, or must we infer it from the newest row? | ADR-002, RISK-001 | Ravi Menon | 2026-02-20 | Exposed as of read model 4.3. Answered 2026-02-18. |

---

## 12. Plan review checklist — Gate G2

- [x] Every article has a verdict with evidence
- [x] The single violated verdict has a Complexity Tracking row with an owner and an expiry
- [x] No unresolved clarification remains in the specification
- [x] Every requirement identifier cited here exists in the specification
- [x] Contracts exist and each names a real consumer
- [x] A data model exists, because the specification lists key entities
- [x] Authorisation, error model, observability, migration and rollback are answered
- [x] Every acceptance criterion appears in § 8 at a level that decides it
- [x] Reviewed by a second person and recorded in version control
