# Data model — Invoice export

Generated artefact of [`./plan.md`](./plan.md) (S13). Nothing here is decided in `spec.md`; if a
row below contradicts a requirement, the requirement wins and this file is the defect (S10).

| Field             | Value      |
| ----------------- | ---------- |
| **Spec ID**       | 001        |
| **Owner**         | Ravi Menon |
| **Status**        | approved   |
| **Last reviewed** | 2026-02-10 |

---

## 1. Entities owned by this capability

### `export_request`

| Column           | Type        | Null | Notes                                                        |
| ---------------- | ----------- | ---- | ------------------------------------------------------------ |
| `id`             | text        | no   | Opaque, prefixed `exp_`; primary key                         |
| `tenant_id`      | text        | no   | Carried from the period; every query is scoped by it         |
| `period_id`      | text        | no   | Ledger read model identifier of a closed period              |
| `requested_by`   | text        | no   | Identity service subject of the requester                    |
| `requested_at`   | timestamptz | no   | Moment of acceptance, UTC                                    |
| `state`          | text        | no   | One of `requested`, `prepared`, `empty`, `failed`, `expired` |
| `file_ref`       | text        | yes  | Object storage key; null until `prepared`                    |
| `failure_reason` | text        | yes  | Set exactly when `state = 'failed'` (NFR-003)                |
| `watermark_read` | timestamptz | yes  | Read model position the worker read (RISK-001)               |
| `expires_at`     | timestamptz | no   | `requested_at` plus 30 days (NFR-002)                        |

**Indexes.** `(tenant_id, period_id, requested_at desc)` for the requester's own history;
`(state, requested_at)` for the worker's queue drain.

**Invariants.**

1. `file_ref` is non-null if and only if `state = 'prepared'`.
2. `failure_reason` is non-null if and only if `state = 'failed'` — this is NFR-003 in the schema.
3. `state` never moves backwards out of `prepared`, `empty` or `failed`.

---

## 2. Entities read but not owned

| Entity              | Owner  | Read via                         | Fields used                                                  |
| ------------------- | ------ | -------------------------------- | ------------------------------------------------------------ |
| `invoice`           | Ledger | Read model, `invoices_by_period` | issuer, number, issued_at, amount_minor, currency, voided_at |
| `accounting_period` | Ledger | Read model, `periods`            | id, tenant_id, opens_at, closes_at, closed_at                |

Nothing in this capability writes to either. A voided invoice is excluded at selection time, per
the answer recorded against OQ-001 in the specification.

---

## 3. State transitions

```
requested ──prepare succeeds, rows found──▶ prepared ──lifecycle──▶ expired
    │
    ├──prepare succeeds, no rows──────────▶ empty        (FR-002)
    └──prepare fails──────────────────────▶ failed       (NFR-003)
```

---

## 4. Retention and deletion

| Class              | Where          | Retention       | Mechanism                                           |
| ------------------ | -------------- | --------------- | --------------------------------------------------- |
| Produced file      | Object storage | 30 days         | Bucket lifecycle rule, asserted by T-012            |
| Request record     | Primary store  | 90 days         | Daily delete of rows past `expires_at` plus 60 days |
| Requester identity | Request record | With the record | No separate copy is kept                            |

Money is stored in minor units as an integer together with an ISO 4217 currency code; no floating
point value is persisted or exported.
