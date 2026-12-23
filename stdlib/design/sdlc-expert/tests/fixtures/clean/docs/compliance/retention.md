# Data retention and disposal — invoice service

_Retire is where compliance is actually lost. Everyone builds the create path; almost
nobody tests the delete path._

| Data class                       | Retention                | Basis                                                          | Disposal mechanism                                  | Backups                          |
| -------------------------------- | ------------------------ | -------------------------------------------------------------- | --------------------------------------------------- | -------------------------------- |
| Invoices and ledger entries      | 10 years                 | Tax and accounting obligation                                  | Archive to cold storage with access controls intact | Aged out on the same schedule    |
| Payment references               | 7 years                  | Financial-record obligation                                    | Archive, then crypto-shred the key                  | Key destruction propagates       |
| Customer contact details         | Account life + 90 days   | GDPR storage limitation                                        | Hard delete, verified by a query                    | Backup window 35 days, then gone |
| Change records                   | 7 years                  | SOC 2 / CRA evidence                                           | Append-only store; never deleted early              | Immutable                        |
| SBOM and provenance attestations | Support period + 2 years | CRA Annex I Pt II                                              | Registry retention policy                           | N/A                              |
| Agent transcripts                | 90 days                  | Inherit the classification of the most sensitive thing in them | Provider retention setting, verified annually       | N/A                              |
| Application logs                 | 30 days                  | Operational                                                    | Log platform policy                                 | N/A                              |

## Erasure requests

An erasure request is answered from the service record's data-class list, not from memory.
Deletion is **verified**, not assumed: the disposal job emits a count and a query anyone
can re-run. Backups and analytics copies are enumerated in the disposal record, because
that is where "deleted" data survives.

## At retirement

Classify, apply the rule per class, delete what may go, archive what must stay with its
access controls intact, revoke every credential, and write the disposal record
(`docs/compliance/disposals/`).
