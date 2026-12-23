# Threat model — invoice service

_Four questions, ninety minutes, the people building it. Last run 2026-07-30 after the
payment-webhook integration crossed a new trust boundary._

## 1. What are we building?

One diagram, boundaries marked: browser → edge → invoice-service → {ledger, tax provider,
payment provider, Postgres}. Two trust boundaries are new since the last run: the inbound
payment webhook, and the tax provider's outbound call.

## 2. What can go wrong? (STRIDE per boundary crossing)

| Boundary                   | Threat                                     | Category               |
| -------------------------- | ------------------------------------------ | ---------------------- |
| Inbound webhook            | Forged payment confirmation                | Spoofing               |
| Inbound webhook            | Replay of a captured confirmation          | Tampering              |
| invoice-service → Postgres | Cross-tenant read via a missing predicate  | Information disclosure |
| Edge → service             | Enumeration of invoice ids                 | Information disclosure |
| Tax provider               | Slow responses exhaust the connection pool | Denial of service      |

## 3. What are we going to do about it?

| Threat              | Decision                                                                  | Owner                                          | Task / expiry                         |
| ------------------- | ------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| Forged confirmation | Mitigate — verify provider signature, reject unsigned                     | Wei Chen                                       | BILL-2291, done                       |
| Replay              | Mitigate — idempotency key with a 7-day window                            | Wei Chen                                       | BILL-2292, done                       |
| Cross-tenant read   | Mitigate — row-level security in the data layer, plus a test per resource | Priya Raman                                    | `tests/security/test_object_authz.py` |
| Enumeration         | Accept — ids are ULIDs, rate limited at the edge                          | **Accepted by Priya Raman**, expiry 2027-03-01 |
| Pool exhaustion     | Mitigate — per-dependency pool, 2s timeout, last-known-rates fallback     | Wei Chen                                       | BILL-2301, done                       |

## 4. Did we do a good job?

Re-run triggers: a new trust boundary, a new data class, a new external integration, an
authn/authz change, a tenancy change, or an incident in this service. Next scheduled
trigger review at the quarterly service review.

Independent review: not yet performed. Required at R4; this service is R2.
