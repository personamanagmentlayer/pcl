# Task list — Invoice export

| Field             | Value                                 |
| ----------------- | ------------------------------------- |
| **Spec ID**       | 001                                   |
| **Spec / Plan**   | ./spec.md · ./plan.md — both approved |
| **Owner**         | Ravi Menon                            |
| **Status**        | complete                              |
| **Branch**        | 001-invoice-export                    |
| **Created**       | 2026-02-03                            |
| **Last reviewed** | 2026-03-06                            |

`[P]` means the task touches no file another `[P]` task in the same wave touches. Waves run in
order; a wave does not start until the previous one is verified.

---

## Wave 1 — Setup

| ID    | [P] | Task                                                                     | Satisfies                  | Files                          | Depends on | Verify                                                                            | Done |
| ----- | --- | ------------------------------------------------------------------------ | -------------------------- | ------------------------------ | ---------- | --------------------------------------------------------------------------------- | ---- |
| T-001 |     | Create the invoice_export module with no transport dependency            | FR-001                     | src/invoice_export/**init**.py | —          | `python -c "import invoice_export"` exits 0 and `pipdeptree` shows no web package | [x]  |
| T-002 | P   | Add period fixtures for empty, single-invoice and 10 000-invoice periods | FR-001, FR-002, NFR-001    | tests/fixtures/periods.py      | —          | `pytest tests/fixtures --collect-only` lists three fixtures                       | [x]  |
| T-003 | P   | Wire the audit and test jobs into the delivery pipeline                  | — (infrastructure, exempt) | .github/workflows/ci.yml       | —          | Pipeline green on a no-op commit                                                  | [x]  |

## Wave 2 — Contracts and tests (each must fail before Wave 3, Article 3)

| ID    | [P] | Task                                                          | Satisfies                      | Files                                           | Depends on | Verify                                                             | Done |
| ----- | --- | ------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- | ---------- | ------------------------------------------------------------------ | ---- |
| T-004 | P   | Write the export request and fetch contract                   | FR-001, FR-003, FR-004         | specs/001-invoice-export/contracts/openapi.yaml | T-001      | Contract lints clean; reviewed by the audit ETL owner              | [x]  |
| T-005 | P   | Write the failing contract test for a period holding invoices | AC-1.1, AC-2.1, AC-2.2         | tests/contract/test_export_contract.py          | T-004      | `pytest tests/contract` fails on an assertion, not an import error | [x]  |
| T-006 | P   | Write the failing integration test for an empty period        | AC-1.2, FR-002                 | tests/integration/test_empty_period.py          | T-002      | `pytest tests/integration -k empty_period` fails on an assertion   | [x]  |
| T-007 | P   | Write the failing authorisation tests for refusal paths       | AC-1.3, AC-1.4, FR-005, FR-006 | tests/integration/test_authorisation.py         | T-002      | `pytest tests/integration -k authorisation` fails on an assertion  | [x]  |

## Wave 3 — Models

| ID    | [P] | Task                                                          | Satisfies       | Files                        | Depends on | Verify                                                              | Done |
| ----- | --- | ------------------------------------------------------------- | --------------- | ---------------------------- | ---------- | ------------------------------------------------------------------- | ---- |
| T-008 |     | Implement the export request record and its state transitions | FR-004, NFR-003 | src/invoice_export/models.py | T-005      | `pytest tests/unit/test_models.py` green; illegal transitions raise | [x]  |

## Wave 4 — Services

| ID    | [P] | Task                                                                        | Satisfies      | Files                             | Depends on | Verify                                                               | Done |
| ----- | --- | --------------------------------------------------------------------------- | -------------- | --------------------------------- | ---------- | -------------------------------------------------------------------- | ---- |
| T-009 |     | Implement period selection so only invoices issued in the period are chosen | FR-001, AC-1.1 | src/invoice_export/selection.py   | T-008      | `pytest tests/contract` and the boundary unit tests are green        | [x]  |
| T-010 |     | Implement the empty-period outcome with no file produced                    | FR-002, AC-1.2 | src/invoice_export/preparation.py | T-009      | `pytest tests/integration -k empty_period` now passes                | [x]  |
| T-011 |     | State the currency beside every exported amount                             | FR-003, AC-2.1 | src/invoice_export/rendering.py   | T-009      | `pytest tests/contract -k currency` passes for a two-currency period | [x]  |

## Wave 5 — Interfaces

| ID    | [P] | Task                                                               | Satisfies                      | Files                      | Depends on | Verify                                                 | Done |
| ----- | --- | ------------------------------------------------------------------ | ------------------------------ | -------------------------- | ---------- | ------------------------------------------------------ | ---- |
| T-012 |     | Expose accept and fetch, re-reading the period grant on every call | FR-005, FR-006, AC-1.3, AC-1.4 | src/invoice_export/http.py | T-010      | `pytest tests/integration -k authorisation` now passes | [x]  |

## Wave 6 — Integration

| ID    | [P] | Task                                                             | Satisfies               | Files                                | Depends on | Verify                                                              | Done |
| ----- | --- | ---------------------------------------------------------------- | ----------------------- | ------------------------------------ | ---------- | ------------------------------------------------------------------- | ---- |
| T-013 |     | Run the full accept, prepare and fetch path against a real store | AC-1.1, AC-1.2, NFR-001 | tests/integration/test_end_to_end.py | T-012      | `pytest tests/integration` green; run twice to prove idempotence    | [x]  |
| T-014 |     | Assert the retention lifecycle rule at deploy time               | NFR-002                 | tests/integration/test_retention.py  | T-012      | Deploy pipeline fails when the bucket policy is longer than 90 days | [x]  |

## Wave 7 — Polish

| ID    | [P] | Task                                                                                 | Satisfies                | Files                                     | Depends on | Verify                                                                                 | Done |
| ----- | --- | ------------------------------------------------------------------------------------ | ------------------------ | ----------------------------------------- | ---------- | -------------------------------------------------------------------------------------- | ---- |
| T-015 | P   | Emit duration, outcome and watermark-age signals with the plan's thresholds          | NFR-001, NFR-003         | src/invoice_export/telemetry.py           | T-013      | 95th percentile duration visible on the dashboard; the duration alert fired in a drill | [x]  |
| T-016 | P   | Measure NFR-001 at 10 000 invoices and 20 concurrent requests                        | NFR-001                  | tests/load/test_export_load.py            | T-013      | 95th percentile at or below 30 s across three runs; numbers recorded in the change     | [x]  |
| T-017 | P   | Regenerate the traceability file and confirm every requirement has a task and a test | — (verification, exempt) | specs/001-invoice-export/traceability.csv | T-013      | `python scripts/audit_spec.py specs/001-invoice-export --tests tests` exits 0          | [x]  |

---

## Definition of Done

- [x] The Verify column was run by the person ticking the box, on the current code
- [x] Every requirement in Satisfies is demonstrably met
- [x] An automated test exists for every acceptance criterion claimed
- [x] No new placeholder was introduced in a spec artefact
- [x] The constitution check in the plan is still accurate after the change
- [x] Scope discovered during execution is in the delta log below
- [x] Artefacts changed by the task were committed with the code
- [x] Code and specification still agree

---

## Delta log — scope discovered during execution

| Date       | Found in | What was discovered                                        | Kind            | Decision                                                          | Spec change                              | New IDs | Decided by      |
| ---------- | -------- | ---------------------------------------------------------- | --------------- | ----------------------------------------------------------------- | ---------------------------------------- | ------- | --------------- |
| 2026-02-18 | T-009    | A voided invoice was still selected at the period boundary | Requirement gap | Accept; the answer to OQ-001 was never written into a requirement | Edge case row added and pinned to FR-001 | —       | Finance manager |
| 2026-02-24 | T-012    | Analysts asked to filter an export by customer             | New capability  | Reject; a separate capability with its own specification          | Recorded as a non-goal in § 2.2          | —       | Priya Shah      |

---

## Traceability snapshot

| Metric                                        | Value                          |
| --------------------------------------------- | ------------------------------ |
| Requirements in the specification             | 9                              |
| Requirements with at least one task           | 9                              |
| Requirements with at least one automated test | 9                              |
| Tasks citing no requirement                   | 0, excluding two marked exempt |
| Acceptance criteria with an automated test    | 6 of 6                         |
| Open deltas with no decision                  | 0                              |
