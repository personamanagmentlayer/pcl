# Tasks — Invoice Export (deliberately defective fixture)

Two `[P]` tasks in Wave 1 touch the same file on purpose, one task identifier is duplicated on
purpose, and one task cites a requirement that does not exist on purpose.

## Wave 1 — Build it

| ID    | [P] | Task                                 | Satisfies | Files         | Depends on | Verify                   | Done |
| ----- | --- | ------------------------------------ | --------- | ------------- | ---------- | ------------------------ | ---- |
| T-001 | P   | Write the export selection logic     | FR-001    | src/export.py | —          | pytest tests/unit        | [ ]  |
| T-002 | P   | Write the currency rendering         | FR-005    | src/export.py | —          | pytest tests/unit        | [ ]  |
| T-002 |     | Expose the export handler            | FR-002    | src/api.py    | T-001      | manual click-through     | [ ]  |
| T-003 |     | Tidy up the helper module            |           | src/util.py   | —          | code review              | [ ]  |
| T-004 |     | Add the reconciliation report        | FR-999    | src/report.py | —          |                          | [ ]  |
| T-005 |     | Delete expired exports on a schedule | FR-004    |               | —          | pytest tests/integration | [ ]  |
