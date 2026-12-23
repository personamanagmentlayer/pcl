# invoice-service — service record

_The production ownership contract (L12). Seven rows, all of them links or a "no" with a date._

|     | Artefact                   | Value                                                                                             |
| --- | -------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | **Owner**                  | Team `billing-platform`; accountable person **Priya Raman**                                       |
| 2   | **SLO**                    | `invoice-issue-availability` 99.5% over a rolling 28 days — `slo/invoice-issue-availability.yaml` |
| 3   | **Alert**                  | `monitoring/alerts/invoice-service.yaml`, symptom-based, routed to BILL-P1                        |
| 4   | **Runbook**                | `runbooks/invoice-issue-error-rate.md` — linked from every alert payload                          |
| 5   | **On-call rotation**       | PagerDuty schedule BILL-P1, 7 people, second tier `billing-platform-escalation`                   |
| 6   | **Dashboard**              | Grafana `billing/invoice-service`, golden signals with deploy and flag markers                    |
| 7   | **Support period and EOL** | Supported until **2031-04-01**; end-of-life **2031-10-01** (declared 2026-04-01)                  |

## Purpose

Issues invoices for closed billing periods, reconciles payments against them, and
emits the events the ledger consumes.

## Dependencies

| Dependency                  | Failure mode              | Degraded behaviour                               |
| --------------------------- | ------------------------- | ------------------------------------------------ |
| `ledger-service`            | Invoices cannot be posted | Queue and retry; alert after 10 min              |
| Tax provider (external)     | Rates unavailable         | Serve last-known rates, flag invoices for review |
| Payment provider (external) | Reconciliation stalls     | Kill switch `disable_payment_webhooks`           |

## What breaks if this is down

Customers see no new invoices and no payment confirmations. Revenue recognition
stalls for the period. Nothing is lost — issuance is idempotent and resumes.

## Data classification and retention

Customer PII, financial records, billing identifiers, payment references.
Retention per `docs/compliance/retention.md`; financial records 10 years.

## Capacity and cost

12 replicas, p99 380 ms at 140 rps peak. Run cost approximately £4,100/month.

## Escalation

On-call → `billing-platform-escalation` → Priya Raman → Head of Engineering.
