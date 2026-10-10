# On-call handover

_Written, not spoken. Handover by memory is how a known-degraded dependency becomes a
surprise outage six hours later._

Complete at every rotation change. The incoming engineer acknowledges in the channel.

| Field                                            | This week                                                                  |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| **What is degraded**                             | Tax provider p99 elevated since 2026-09-09; vendor ticket ACME-4412        |
| **What is suppressed, and until when**           | `InvoiceExportLatency` muted until 2026-09-15 (known batch job)            |
| **What is expected to fire**                     | Month-end close on 2026-09-30 raises issue volume ~4x                      |
| **What changed this week**                       | Canary bake window raised 10 → 20 min; flag `invoice_export_csv` still off |
| **What the next shift must not be surprised by** | Backfill `total_minor` resumes Monday, cursor at 41%                       |
