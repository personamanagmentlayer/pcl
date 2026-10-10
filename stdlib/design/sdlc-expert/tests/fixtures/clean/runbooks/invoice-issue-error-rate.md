# Runbook — invoice issue error rate above SLO

**Alert**: `InvoiceIssueErrorRateHigh` · **Severity**: Sev 2 · **Owner**: billing-platform

## The first five commands

```
kubectl -n billing rollout status deploy/invoice-service
kubectl -n billing logs deploy/invoice-service --since=10m | jq -r 'select(.event=="invoice.issue.failed") | .reason' | sort | uniq -c
promtool query instant $PROM 'sum by (version) (rate(invoice_issue_errors_total[5m]))'
kubectl -n billing get rollout invoice-service -o jsonpath='{.status.currentStepIndex}'
gh api repos/acme/invoice-service/deployments --jq '.[0:3] | .[] | {sha, created_at}'
```

## Decide

| What you see                     | Do                                                                  |
| -------------------------------- | ------------------------------------------------------------------- |
| Errors only on the new version   | Abort the canary: `kubectl argo rollouts abort invoice-service`     |
| `tax_provider_timeout` dominates | Flip `tax_engine_v2_readpath` to the last-known-rates path          |
| Errors across all versions       | Not a deploy. Check the ledger and the payment provider             |
| Reconciliation failures          | Kill switch `disable_payment_webhooks`, then page the payments team |

## Rollback

Trigger, decider, command and time-to-safe are in the charter under `release.rollback`.
Expected time to safe: 4 minutes for the rollout, 90 seconds for a flag flip.
What cannot be undone: rows already written to `total_minor`, emails already sent.
