# <Service name> — FastAPI service spec

> One page per service. Written before the first handler, updated in the same pull request as any change
> it describes. Every `TBD` is an owner and a date, not a placeholder. Values nobody has agreed to (an SLO,
> a limit, a retention window) are marked **proposed — needs sign-off**.

| Field                           | Value                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------- |
| Owner (team / on-call rotation) |                                                                                   |
| Status                          | draft · in review · accepted · superseded by …                                    |
| Versions pinned                 | Python 3.** · FastAPI 0.\_** · Pydantic 2.** · Starlette 1.** · SQLAlchemy 2.\_\_ |
| Related                         | API spec (`API-SPEC.md` from api-design-expert) · ADRs · runbook                  |

## 1. Framing (the seven answers)

1. **Callers and breakability** — who calls it (first-party UI / other team / partner / public) and whether
   you can break them atomically:
2. **I/O profile** — database-bound, outbound-HTTP-bound, CPU-bound, streaming; the dominant one:
3. **Async-capable drivers** — for each dependency, the async client used, or why a `def` path is used:
4. **State and data** — stores, transactions that span operations, who owns migrations:
5. **Trust boundary** — authentication scheme, tenancy model, the object-level authorization rule, the worst
   thing a caller could reach if that rule were missing:
6. **Runtime topology** — where it runs, behind which proxy, processes per container, replicas, graceful
   shutdown budget:
7. **Change policy** — how FastAPI/Starlette/Pydantic upgrades are taken (cadence, who, gate):

## 2. Execution model

| Work                                 | Where it runs                               | Why                                           |
| ------------------------------------ | ------------------------------------------- | --------------------------------------------- |
| Path operations                      | `async def` / `def`                         |                                               |
| Blocking libraries (list)            | threadpool via `def` or `run_in_threadpool` |                                               |
| CPU-heavy work                       | process pool / worker                       |                                               |
| Post-response best-effort work       | `BackgroundTasks`                           | loss on crash accepted because …              |
| Work that must not be lost           | queue / outbox (name it)                    |                                               |
| Streams (SSE, JSON Lines, WebSocket) |                                             | disconnect handling, keep-alive, max duration |

Threadpool size (default 40 tokens, shared by every sync endpoint, sync dependency and file operation):
kept / raised to ** because **.

## 3. Layers and dependency graph

```
router (HTTP)  ->  service (rules, framework-free)  ->  repository (queries)  ->  AsyncSession
     |                                                                             ^
     +-- Depends: PrincipalDep, SessionDep(scope="function"), settings, clients ----+
lifespan: engine, sessionmaker, HTTP clients, token verifier  (one per worker process)
```

| Dependency    | Scope                        | Created in          | Overridden in tests by             |
| ------------- | ---------------------------- | ------------------- | ---------------------------------- |
| Settings      | process                      | factory argument    | fixture `Settings(...)`            |
| Engine / pool | process                      | lifespan            | test database URL                  |
| Session       | request (`scope="function"`) | `get_session`       | — (real SQLite/PG per test)        |
| Principal     | request                      | `current_principal` | real tokens signed with a test key |

## 4. Data and transactions

- Unit of work: one transaction per request, committed **before** the response is sent.
- Constraint violations mapped at flush time to: (table of constraint → domain error)
- Concurrency control: version column + `ETag`/`If-Match` · last-write-wins (written down as a decision)
- Pagination: keyset on ** · offset (why) — maximum page size **
- Migrations: tool, expand/contract policy, who runs them, rollback:

## 5. Error catalogue

All errors are `application/problem+json` (RFC 9457). `code` is stable forever.

| code               | HTTP | title                                   | when                    | client action     | retryable     |
| ------------------ | ---- | --------------------------------------- | ----------------------- | ----------------- | ------------- |
| `validation`       | 422  | The request is not valid                | schema violation        | fix request       | no            |
| `unauthenticated`  | 401  | Authentication is required              | missing/invalid token   | re-authenticate   | after refresh |
| `not_found`        | 404  | The resource does not exist             | absent **or not yours** | —                 | no            |
| `version_mismatch` | 412  | The resource changed since you read it  | stale If-Match          | re-read, retry    | yes           |
| `version_required` | 428  | This change requires an If-Match header | missing If-Match        | send it           | yes           |
| `internal`         | 500  | Internal error                          | unexpected              | report `trace_id` | maybe         |

## 6. Security

- Token validation: issuer **, audience **, algorithms **, JWKS **, leeway \_\_ s.
- Authorization rule (object level), and where it is enforced (one place):
- Tenancy isolation (query scoping / row-level security):
- Browser surface: CORS origins **, credentials yes/no, TrustedHost **, docs exposure per environment \_\_.
- Limits: page size **, body size ** (enforced at **), upload size **, rate ** per ** (enforced at \_\_).
- Secrets: source (env / vault), rotation, what must never be logged.

## 7. Operations

| Item                                     | Value                                                                |
| ---------------------------------------- | -------------------------------------------------------------------- |
| Serve command                            | `fastapi run` · uvicorn flags · workers per container                |
| Proxy trust                              | `FORWARDED_ALLOW_IPS` = ** · `root_path` = **                        |
| Keep-alive vs load balancer idle timeout | app ** s > LB ** s                                                   |
| Graceful shutdown                        | uvicorn `--timeout-graceful-shutdown` ** s < orchestrator grace ** s |
| Probes                                   | `/livez` (no dependencies) · `/readyz` (dependencies, 2 s budget)    |
| Logs                                     | JSON, request id, fields: \_\_ ; never: tokens, passwords, bodies    |
| Metrics / traces                         | RED per route template · OpenTelemetry exporter \_\_                 |
| DB pool                                  | size ** × workers ** × replicas ** = ** ≤ `max_connections` \_\_     |
| SLOs (proposed — needs sign-off)         | availability ** · p99 latency ** ms on \_\_                          |

## 8. Verification

- `audit_fastapi.py . --fail-on warn` in CI — waivers listed below with an expiry.
- Test layers: units (services), API through ASGI with lifespan, OpenAPI contract test, (schemathesis) fuzz.
- OpenAPI snapshot diffed against the published baseline on every pull request.

## 9. Waivers

| Invariant / check | Where | Why | Owner | Expires |
| ----------------- | ----- | --- | ----- | ------- |
|                   |       |     |       |         |
