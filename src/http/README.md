# src/http

> The PCL artifact registry over HTTP: an Express server (auth, artifacts, versions, search, and the operator surfaces — health, metrics, profiler, costs, SLOs). Started by `pcl serve http` (ADR-033). Two routes are off by default: agent instantiation (ADR-044) and `POST /api/v1/execute`, which runs a program's personas, teams and workflows for the `executor` (ADR-049, `pcl serve http --program`).

## Role in the pipeline

Off to the side of the compiler and runtime. A REST front end over the registry the CLI uses (`RegistryManager`, ADR-056) — its artifacts and, since ADR-065, its accounts and refresh sessions (`RegistryManager.accounts()`; a server given no registry keeps them in a memory store of its own, and its banner says so) — and `src/observability`, hardened per ADR-014: it refuses to start rather than fall back to a permissive default when required configuration is missing.

## Entry points

`serveHttp(options)` in `server.ts` is the one launcher, called by `pcl serve http` (`src/cli/commands/serve.ts`). It opens the configured registry backend named by `--backend` (the default one without it; a memory backend, or a JSON-file backend with `"autoSave": false`, cannot be shared with the CLI and is refused, exit 2), builds an `HTTPRegistryServer` over it, runs the preflight, seeds the operator account, listens (127.0.0.1:3000 by default), and stops gracefully on SIGINT/SIGTERM or an `AbortSignal`. Exit codes: 0 stopped, 1 cannot listen, 2 configuration refused.

`server.ts` no longer starts itself when run directly: its self-start guard compared `import.meta.url` with `file://${argv[1]}`, never equal on Windows and broken by chunking everywhere — run directly, the built file printed nothing and listened on nothing.

`index.ts` is the `@pcl/sdk/http` subpath (a `tsup` entry and an `exports` key), for a host that runs the server in its own process beside its own runtime — the only way to enable the agent route (ADR-044 D8). It exports the server and its launcher, the router, the agent route, the account service (`createAccountService`, over a registry's `AccountStore`), the authentication middleware built on it (`createAuthMiddleware`) and `requireRole`, the privileged roles and their environment variables. `HTTPRegistryServer.getAccounts()` hands a host the server's account service. Its declarations use Express and `cors` types, so `@types/express` and `@types/cors` are dependencies, not devDependencies (`tests/package-contract.test.ts`).

## Consumed by

`src/cli/commands/serve.ts` only (dynamic import).

## Depends on

`src/observability/{telemetry,health,profiler,slo}.ts`, `src/runtime/providers/cost-tracker.ts`, and `express`/`cors`/`helmet`/`compression`/`swagger-ui-express`/`jsonwebtoken`/`bcrypt`/`zod`.

## Authorization model (ADR-033)

| Surface                                                                      | Who                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/health/liveness`, `/health/readiness`, `/metrics`                          | anyone (probes)                                                                                                                                                                                                                                        |
| Artifact, version and search **reads**                                       | anyone, for **published** objects; a bearer token also shows the unpublished ones its holder has a role on (owner, editor, viewer — the registry access list, ADR-059). A presented token that does not verify is refused (401), not read as anonymous |
| Artifact and version **writes**, star/unstar, `/auth/me`, `/auth/logout`     | a valid access token, and the registry grant for that action on that object: update and publish for owner or editor, delete for the owner                                                                                                              |
| `PUT` / `DELETE /artifacts/:id/versions/:version/yank` (ADR-065)             | a valid access token and the `yank` grant (owner or editor); 404 for what the caller may not read, 403 for what it may read                                                                                                                            |
| `DELETE /auth/me` (ADR-065)                                                  | a valid access token **and** the account's password in the body; rate limited as sign-in. Erases the account and its sessions; its artifacts stay                                                                                                      |
| `/health/status`, `/health/components*`, `/profiler/*`, `/costs/*`, `/slo/*` | the `operator` role                                                                                                                                                                                                                                    |
| `POST /execute` (only when configured, ADR-049)                              | the `executor` role; per object, only the targets the host listed — any other is 404 with the bytes of an undeclared name                                                                                                                              |

- **Object level** (`services/artifact.service.ts` `findReadable`, `authorized`, over the registry's `allows` / `isReadableBy` in `src/registry/access.ts`): an object the caller may not read is **404** on every route, never 403 — a 403 would confirm it exists; an object the caller may read without the grant is **403**. Lists and their `total` count only readable objects, filtered by the registry (`readableBy`), and a list the backend returns unfiltered is refused (500), not served. A version is addressed by its artifact and its semantic version. Without a registry, `/artifacts` and `/search` answer **503** `REGISTRY_UNAVAILABLE`.
- **Function level** (`routes/index.ts` `operatorOnly`): `authenticate` then `requireRole('operator')`. The role is held only by the account `PCL_HTTP_OPERATOR_USERNAME` / `_EMAIL` / `_PASSWORD` name, created (or, if it exists, designated once its password verifies) before the server listens (`AccountService.seedOperatorAccount`) so nobody can register the name first. A designation is held by the server's account service, never stored: a restart without it revokes the role (ADR-065). All three or none (`utils/operator.ts`). The agent route (`/agents`, ADR-044, mounted only when the host passes `agents`) requires the separate `agent-operator` role (`agentOperatorOnly`), designated the same way by `PCL_HTTP_AGENT_OPERATOR_USERNAME` / `_EMAIL` / `_PASSWORD`; neither role implies the other. The execution route (`/execute`, ADR-049, mounted only when the host passes a complete `execute`) requires `executor` (`executorOnly`), designated by `PCL_HTTP_EXECUTOR_USERNAME` / `_EMAIL` / `_PASSWORD`; no privileged role implies another, and the executor may share no account with the other two (`sharedExecutorAccount`, refused at startup).
- **Credentials** (`middleware/auth.ts`, `utils/jwt.ts`): roles are read from the account store and the server's designations, never from the token; a token whose subject the store does not know is refused (an erased account included); a refresh session is stored as the SHA-256 digest of its token and spent atomically, at most `MAX_SESSIONS_PER_ACCOUNT` (20) per account; access and refresh tokens carry `typ` and each verification names the kind it expects; HS256 is pinned.

## Key files

| group                             | files                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Server + startup**              | `server.ts`, `utils/preflight.ts`, `utils/environment.ts`, `utils/cors-origin.ts`, `utils/operator.ts`                                                                                           |
| **Auth**                          | `controllers/auth.controller.ts`, `services/auth.service.ts`, `routes/auth.ts`, `schemas/auth.schema.ts`, `middleware/auth.ts`, `utils/{jwt,password}.ts`                                        |
| **Artifacts / versions / search** | `controllers/*`, `services/{artifact,version,search}.service.ts`, `routes/{artifacts,versions,search}.ts`, `schemas/*`                                                                           |
| **Operator surfaces**             | `routes/{health,metrics,profiler,slo,costs}.ts`                                                                                                                                                  |
| **Execution (ADR-049)**           | `routes/execute.ts` (`prepareExecuteRoute`: the startup checks and the route; its own body parser, limiter, bulkhead, deadline, audit, counters), `utils/tls.ts` (TLS 1.3 from `PCL_HTTP_TLS_*`) |
| **Middleware / utils**            | `middleware/{error-handler,logger,rate-limit}.ts`, `utils/{response,route-error,params}.ts`                                                                                                      |
| **Docs**                          | `docs/openapi.ts` — every route with the access it requires, pinned by `tests/http/docs/openapi.test.ts`                                                                                         |

## Tests

`tests/http/**` — run in the default suite. `routes/authorization.test.ts` is the authorization contract: every route in exactly one of three tables (anonymous, token, operator), the anonymous / stranger / owner case for every route that addresses an object, and a route inventory that fails when a route is added without a decision. `server.serve.test.ts` covers the launcher; `utils/operator.test.ts` the operator configuration. `routes/execute.test.ts` and `server.execute.serve.test.ts` hold the execution route to ADR-049 B1–B12, one `describe` per condition.

## Invariants and gotchas

- Any new required-configuration check belongs in `collectStartupProblems`, not in an ad hoc throw. A check that guards an **absence** is skipped in a relaxed posture; one that refuses an **expressed** configuration it cannot honour is marked `always`.
- Do not reintroduce a direct `NODE_ENV` comparison for a security branch; use `utils/environment`.
- Every error path goes through `utils/route-error` or the error handler: no `error.message` to the client. The execution route answers only from its closed table `EXECUTE_ERRORS`, which `tests/http/docs/openapi.test.ts` holds equal to the document.
- With the execution route configured, no environment relaxes the JWT secret or the rate limiters: its checks in `collectStartupProblems` are all `always`, and the server builds limiters of its own instead of the shared ones a test run disables.
- `req` emits `close` as soon as its body is read; a client going away is `res` closing before it was written. The execution route aborts on the latter.
- Artifacts, versions, stars, accounts and refresh sessions live in the registry and survive a restart (ADR-065): a returning user keeps their principal id and so their write access. Privileged designations and rate-limit counters are in memory. Without a registry, accounts are in memory too and vanish on stop. An erased account's name can be registered again, but the new account does **not** inherit the artifacts: the registry access list holds the user **id**, not the name.
- `initTelemetry` is process-wide and throws on a second call; the server reuses running telemetry. The Prometheus exporter is a second, unauthenticated listener: it binds 127.0.0.1 unless `METRICS_HOST` says otherwise, whatever host the API binds.
