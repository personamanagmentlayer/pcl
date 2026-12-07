# src/http

> The PCL artifact registry over HTTP: an Express server (auth, artifacts, versions, search, and the operator surfaces — health, metrics, profiler, costs, SLOs). Started by `pcl serve http` (ADR-033).

## Role in the pipeline

Off to the side of the compiler and runtime. A REST front end over its own in-memory stores and over `src/observability`, hardened per ADR-014: it refuses to start rather than fall back to a permissive default when required configuration is missing.

## Entry points

`serveHttp(options)` in `server.ts` is the one launcher, called by `pcl serve http` (`src/cli/commands/serve.ts`). It builds an `HTTPRegistryServer`, runs the preflight, seeds the operator account, listens (127.0.0.1:3000 by default), and stops gracefully on SIGINT/SIGTERM or an `AbortSignal`. Exit codes: 0 stopped, 1 cannot listen, 2 configuration refused.

`server.ts` no longer starts itself when run directly, and is not a `tsup` entry: its self-start guard compared `import.meta.url` with `file://${argv[1]}`, never equal on Windows and broken by chunking everywhere — run directly, the built file printed nothing and listened on nothing. There is no `./http` exports subpath.

## Consumed by

`src/cli/commands/serve.ts` only (dynamic import).

## Depends on

`src/observability/{telemetry,health,profiler,slo}.ts`, `src/runtime/providers/cost-tracker.ts`, and `express`/`cors`/`helmet`/`compression`/`swagger-ui-express`/`jsonwebtoken`/`bcrypt`/`zod`.

## Authorization model (ADR-033)

| Surface                                                                      | Who                                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/health/liveness`, `/health/readiness`, `/metrics`                          | anyone (probes)                                                                                                                                                                    |
| Artifact, version and search **reads**                                       | anyone, for **published** objects; a bearer token also shows its holder their own unpublished ones. A presented token that does not verify is refused (401), not read as anonymous |
| Artifact and version **writes**, star/unstar, `/auth/me`, `/auth/logout`     | a valid access token; update/delete also need ownership                                                                                                                            |
| `/health/status`, `/health/components*`, `/profiler/*`, `/costs/*`, `/slo/*` | the `operator` role                                                                                                                                                                |

- **Object level** (`services/artifact.service.ts` `isVisibleTo`, `findVisible`; `services/version.service.ts` `readerMaySeeUnpublished`): an object the caller may not see is **404**, never 403 — a 403 would confirm it exists. Lists and their `total` count only visible objects. A version is addressed under its artifact and checked against it.
- **Function level** (`routes/index.ts` `operatorOnly`): `authenticate` then `requireRole('operator')`. The role is held only by the account `PCL_HTTP_OPERATOR_USERNAME` / `_EMAIL` / `_PASSWORD` name, created before the server listens (`seedOperatorAccount`) so nobody can register the name first. All three or none (`utils/operator.ts`).
- **Credentials** (`middleware/auth.ts`, `utils/jwt.ts`): roles are read from the user store, never from the token; a token whose subject the store does not know is refused; access and refresh tokens carry `typ` and each verification names the kind it expects; HS256 is pinned.

## Key files

| group                             | files                                                                                                                                                     |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server + startup**              | `server.ts`, `utils/preflight.ts`, `utils/environment.ts`, `utils/cors-origin.ts`, `utils/operator.ts`                                                    |
| **Auth**                          | `controllers/auth.controller.ts`, `services/auth.service.ts`, `routes/auth.ts`, `schemas/auth.schema.ts`, `middleware/auth.ts`, `utils/{jwt,password}.ts` |
| **Artifacts / versions / search** | `controllers/*`, `services/{artifact,version,search}.service.ts`, `routes/{artifacts,versions,search}.ts`, `schemas/*`                                    |
| **Operator surfaces**             | `routes/{health,metrics,profiler,slo,costs}.ts`                                                                                                           |
| **Middleware / utils**            | `middleware/{error-handler,logger,rate-limit}.ts`, `utils/{response,route-error,params}.ts`                                                               |
| **Docs**                          | `docs/openapi.ts` — every route with the access it requires, pinned by `tests/http/docs/openapi.test.ts`                                                  |

## Tests

`tests/http/**` — run in the default suite. `routes/authorization.test.ts` is the authorization contract: every route in exactly one of three tables (anonymous, token, operator), the anonymous / stranger / owner case for every route that addresses an object, and a route inventory that fails when a route is added without a decision. `server.serve.test.ts` covers the launcher; `utils/operator.test.ts` the operator configuration.

## Invariants and gotchas

- Any new required-configuration check belongs in `collectStartupProblems`, not in an ad hoc throw. A check that guards an **absence** is skipped in a relaxed posture; one that refuses an **expressed** configuration it cannot honour is marked `always`.
- Do not reintroduce a direct `NODE_ENV` comparison for a security branch; use `utils/environment`.
- Every error path goes through `utils/route-error` or the error handler: no `error.message` to the client.
- Stores (users, refresh tokens, artifacts, versions, rate-limit counters) are in memory: everything vanishes on stop, and a restart reopens registration of every name except the operator's.
- `initTelemetry` is process-wide and throws on a second call; the server reuses running telemetry. The Prometheus exporter is a second, unauthenticated listener: it binds 127.0.0.1 unless `METRICS_HOST` says otherwise, whatever host the API binds.
