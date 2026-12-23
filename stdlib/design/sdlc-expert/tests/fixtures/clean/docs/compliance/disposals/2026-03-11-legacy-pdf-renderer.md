# Disposal record — legacy-pdf-renderer

**Retired**: 2026-03-11. **Owner at disposal**: Priya Raman. **Replacement**: in-process renderer.

| What                           | Action                                | Basis                                        | Verified by                        |
| ------------------------------ | ------------------------------------- | -------------------------------------------- | ---------------------------------- |
| Rendered PDFs (2019-2026)      | Retained, archived to cold storage    | 10-year tax obligation                       | Object count query, 2026-03-11     |
| Render job logs                | Deleted                               | 30-day operational retention already expired | Log platform report                |
| Service account `pdf-renderer` | Revoked                               | Credential revocation at Retire              | IAM diff, 2026-03-11               |
| DNS `pdf.internal.acme`        | Removed                               | No consumers after migration window          | Zone diff                          |
| Container images               | Archived with SBOM and provenance     | Support period + 2 years                     | Registry referrers query           |
| Database `pdf_jobs`            | Dropped after 90-day read-only period | No retention obligation                      | Backup expiry confirmed 2026-06-10 |

Consumers were identified by usage telemetry and chased by name; the last holdout moved
on 2026-02-24. Brownout on 2026-02-10 surfaced one dependent that monitoring had not found.
