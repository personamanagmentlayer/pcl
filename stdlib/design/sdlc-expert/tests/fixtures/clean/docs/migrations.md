# Irreversible migration steps

_A migration that destroys information is at least R3 — R4 if it destroys history a
regulator or a customer can ask for. Its recovery plan is a rehearsed restore, not a
rollback._

| Step                                    | Destroys                              | Verified backup                                               | Timed restore                                                                     | Invoked by  |
| --------------------------------------- | ------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------- |
| Drop `invoices.amount_cents` (step 6b)  | The original USD amount               | `pg_dump` of `invoices` immediately before, checksum recorded | Restore rehearsed on a production-shaped copy 2026-08-28, **measured 41 minutes** | Priya Raman |
| Collapse duplicate `invoice_lines` rows | Line-level history for 1,400 invoices | Full snapshot plus a CSV export of the affected rows          | Restore rehearsed 2026-07-02, **measured 9 minutes**                              | Priya Raman |

Nothing on this table ships without the backup taken, the restore timed, and the named
decider available on the day.
