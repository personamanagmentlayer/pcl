# Runbook — authentication failure spike

**Alert**: `AuthFailureSpike` · **Severity**: Sev 2 · **Owner**: security

Authentication failures by principal and by source crossed the 5-minute threshold.
A spike in authorisation _denials_ usually means enumeration; a spike in authentication
failures usually means credential stuffing.

## The first five commands

```
logcli query '{app="invoice-service"} |= "auth.failed"' --since=15m --stats
logcli query '{app="invoice-service"} |= "authz.denied" | json | line_format "{{.principal}}"' --since=15m
kubectl -n billing get networkpolicy
vault audit list
gh api /orgs/acme/audit-log --jq '.[] | select(.action|startswith("org.")) | {action, actor, created_at}'
```

## Decide

Block the source range at the edge, force token revocation for the affected principals,
and declare a security incident if any attempt succeeded. Then ask the Phase 8 question:
why did our pipeline not catch this?
