# invoice-service

Issues invoices for closed billing periods and reconciles payments against them.

- Life-cycle charter: `sdlc.charter.yaml` — audited by `audit_sdlc.py`
- Service record (owner, SLO, alerts, runbooks, EOL): `docs/services/invoice-service.md`
- Pipeline: `.github/workflows/pipeline.yml` — the only path to production
- Compliance matrix: `COMPLIANCE-MATRIX.csv`

```
python scripts/audit_sdlc.py . --risk R3
```
