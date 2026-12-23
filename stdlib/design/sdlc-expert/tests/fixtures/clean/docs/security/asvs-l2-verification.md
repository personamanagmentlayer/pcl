# ASVS L2 verification record — invoice service

**Level**: ASVS L2 (OWASP ASVS 5.0.0). **Verified on**: 2026-08-19. **Release**: 4.7.0.
**Verifier**: Dinesh Achar (security), with Wei Chen (billing-platform).

The level is a function of the data classification, not of ambition: customer PII,
financial records and billing identifiers, but no payment credentials and no funds
movement of our own. That is ASVS L2.

| Chapter                 | Verdict               | Evidence                                                                                |
| ----------------------- | --------------------- | --------------------------------------------------------------------------------------- |
| Authentication          | Pass                  | Delegated to the platform identity component; no local session code                     |
| Session management      | Pass                  | Same component; logout propagation tested                                               |
| Access control          | Pass with one finding | `tests/security/test_object_authz.py`; finding BILL-2377 (admin path) open, SLA 30 days |
| Validation and encoding | Pass                  | Schema allowlist at the boundary; CSV export escapes formula prefixes                   |
| Cryptography            | Pass                  | Platform KMS only; no primitives in application code                                    |
| Errors and logging      | Pass                  | Redaction layer verified against the exception paths                                    |
| Data protection         | Pass                  | Retention rules per class, `docs/compliance/retention.md`                               |
| Configuration           | Pass                  | No environment-selected code path; config schema identical across environments          |

Re-verify each release cycle. A level chosen and never verified creates a claim in a
customer questionnaire that nobody can evidence.
