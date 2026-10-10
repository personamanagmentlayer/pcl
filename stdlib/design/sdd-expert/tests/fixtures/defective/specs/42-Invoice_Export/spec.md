# Invoice Export (deliberately defective fixture)

This file exists to trigger the audit harness. Every defect below is intentional; the folder name,
the missing metadata block, the missing review checklist, the leaked technology, the vague
requirements and the unanswered questions are all on purpose. Do not copy it.

## 1. Problem

Finance wants invoices out of the product. We will build an export endpoint that reads from
Postgres and writes to an S3 bucket. TODO: confirm with finance which periods matter.

The export will use a Redis cache so it feels fast.

## 2. Scope

- Export invoices.
- Maybe export credit notes later.

Out of scope: nothing has been decided yet.

## 3. User stories

### US-1 — Analyst exports a period

As an analyst I want an export so that I can do my job.

Acceptance scenarios:

- AC-1.1 The export works.
- AC-1.2 The empty period case is handled somehow.

## 4. Functional requirements

| ID      | Requirement                                                                                                                                                                                                                                                                                                    | Priority  | Source | ACs    |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------ | ------ |
| FR-001  | When an analyst requests an export, the system shall produce the file quickly.                                                                                                                                                                                                                                 | P1        | US-1   | AC-1.1 |
| FR-001  | The system shall store every exported invoice in Postgres.                                                                                                                                                                                                                                                     | P1        | US-1   | AC-1.1 |
| FR-002  | The system should notify the analyst once the export is ready.                                                                                                                                                                                                                                                 | P2        | US-1   | AC-1.2 |
| FR-003  | Exports are available to authorised people.                                                                                                                                                                                                                                                                    | P2        | US-1   |        |
| FR-004  | The system shall archive each produced export and shall delete every expired export.                                                                                                                                                                                                                           | WITHDRAWN | US-1   | AC-1.2 |
|         | The system shall handle every error condition.                                                                                                                                                                                                                                                                 | P3        | US-1   | AC-1.1 |
| NFR-001 | Invoices shall be exported by the system within a reasonable time.                                                                                                                                                                                                                                             | P1        | US-2   |        |
| FR-005  | When an analyst who belongs to the finance team requests an export of a closed accounting period that holds at least one issued invoice and no voided invoice, the system shall produce a file that holds every invoice of that period together with the currency of each amount and the moment of production. | P1        | US-1   | AC-1.1 |

## 5. Key entities

| Entity  | Identity          | Owns       | Lifecycle       |
| ------- | ----------------- | ---------- | --------------- |
| Invoice | invoice_id column | line items | drafted, issued |
| Export  | export_id column  | the file   | requested, done |

## 6. Success criteria

| ID     | Statement                                     | Baseline | Target         | Instrument      | Window    |
| ------ | --------------------------------------------- | -------- | -------------- | --------------- | --------- |
| SC-001 | Analysts are happier with exports             |          | soon           |                 |           |
| SC-002 | The Redis cache hit rate for exports improves | 40 %     | 90 %           | Redis dashboard | 30 days   |
| SC-003 | Period close takes less time                  |          | at most 2 days |                 | Quarterly |

## 7. Open questions

- [NEEDS CLARIFICATION: do voided invoices appear in an export?]
- [NEEDS CLARIFICATION: how long is a produced file kept?]
- [NEEDS CLARIFICATION: who may fetch someone else's export?]
- [NEEDS CLARIFICATION: what happens when a period is reopened?]
- [NEEDS CLARIFICATION: which currencies must be shown?]
- [NEEDS CLARIFICATION]
