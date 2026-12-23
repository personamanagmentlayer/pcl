# Evidence index

_Auditors do not want documents; they want to pick a sample and see it. Every row points
at a live query or a link, never an attachment._

| Obligation                    | Control                                               | Evidence, as a query                                  |
| ----------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| CRA Art. 14 early warning     | Security-incident path triggers the CRA runbook       | `incidents.query(type=security, cra_reportable=true)` |
| CRA Annex I Pt II SBOM        | SBOM at build, signed, attached to the digest         | `registry.referrers(digest).sbom`                     |
| CRA Art. 13(8) support period | Declared before first release                         | `service_catalog.invoice_service.eol`                 |
| SOC 2 CC8.1 change management | Branch protection, approvals, pipeline-only deploy    | `deploy_ledger.join(merge_records).period(Q3)`        |
| GDPR Art. 33 notification     | Personal-data determination step in the incident path | `incidents.query(personal_data=true).notification_ts` |

Audit yourself against this index quarterly, on a sample of 25 production changes.
