# src/http

> A standalone Express-based REST registry server (health, metrics, SLO, profiler, artifact/auth/search/version APIs). Built to `dist/http/server.js` but reachable by no `pcl` CLI subcommand, no bin entry, and no `package.json` `exports` subpath — a host runs it directly as its own process.

## Role in the pipeline

Entirely off to the side of the compiler and runtime. It is a REST front end over `src/registry` and `src/observability`, hardened per ADR-014 (f5c8612, this branch): it refuses to start rather than silently fall back to a permissive default when required configuration is missing.

## Entry points

`src/http/server.ts` — constructs and starts the Express app (telemetry init, CORS, rate limiting, routes, Swagger UI from `docs/openapi.ts`). There is no other way in: no CLI subcommand invokes it, and it has no `./http` exports subpath, so a consumer of the published npm package cannot `import 'pcl-lite/http'` either. The only documented way to run it is `node dist/http/server.js` (or an equivalent script a deploying host writes itself).

## Consumed by

Nothing in `src/` (checked 2026-10-11 — `node C:/tmp/who.mjs http` reports zero external importers for every file in the directory, and `server.ts` itself has zero importers too). It is a `tsup` build entry solely so `dist/http/server.js` exists to be run as a process.

## Depends on

`src/observability/telemetry.ts` (`initTelemetry`, `isInitialized_`), `src/runtime/providers/cost-tracker.ts` (via `routes/costs.ts` and `types/config.ts`), `src/observability/{health,profiler,slo}.ts` (via the matching routes), and `express`/`cors`/`helmet`/`compression`/`swagger-ui-express` (external). No dependency on `src/cli`.

## Key files

Grouped by concern (36 files):

| group                                | files                                                                                                                                                                                          | notes                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server + startup hardening**       | `server.ts` (410), `utils/preflight.ts` (219), `utils/environment.ts` (156), `utils/cors-origin.ts` (215)                                                                                      | `preflight.ts`'s `collectStartupProblems`/`formatStartupRefusal` centralize every "must be true before listening" check in one place (ADR-014) — see Invariants.                                                                        |
| **Auth**                             | `controllers/auth.controller.ts`, `services/auth.service.ts`, `routes/auth.ts`, `schemas/auth.schema.ts`, `middleware/auth.ts`, `utils/{jwt,password}.ts`                                      | JWT-based auth; `jwt.ts` used to gate its hardening on `NODE_ENV === 'production'` and was fixed to use `isTestEnvironment` (ADR-014) rather than the posture.                                                                          |
| **Artifacts / search / versions**    | `controllers/{artifact,search,version}.controller.ts`, `services/{artifact,search,version}.service.ts`, `routes/{artifacts,search,versions}.ts`, `schemas/{artifact,search,version}.schema.ts` | REST surface over `src/registry`.                                                                                                                                                                                                       |
| **Observability routes**             | `routes/{health,metrics,profiler,slo,costs}.ts`                                                                                                                                                | Thin HTTP wrappers over `src/observability/{health,telemetry,profiler,slo}.ts` and `src/runtime/providers/cost-tracker.ts` — this is the primary real-world consumer of those observability modules.                                    |
| **Middleware**                       | `middleware/{error-handler,logger,rate-limit}.ts`, `utils/{response,route-error}.ts`                                                                                                           | `route-error.ts` used to send `error.message` straight to the client; fixed so an internal error detail is never leaked in an HTTP response (fail-closed on error messages, ADR-014-adjacent).                                          |
| **Docs**                             | `docs/openapi.ts` (932)                                                                                                                                                                        | The OpenAPI spec served via Swagger UI.                                                                                                                                                                                                 |
| **Types**                            | `types/{config,response}.ts`                                                                                                                                                                   | `RegistryConfig` and the shared response envelope.                                                                                                                                                                                      |
| **Unreachable within the directory** | `utils/params.ts`                                                                                                                                                                              | Not imported by any other file in `src/http` or elsewhere (checked 2026-10-11) — the one file in this directory that is dead even by the module's own internal standard, independent of the directory-wide unreachability from outside. |

## Declared but unconsumed

The directory as a whole, from the rest of the codebase's perspective: it is a complete, hardened, tested REST server with zero callers anywhere in `src/` and no documented entry point (no CLI subcommand, no bin, no exports subpath). `utils/params.ts` additionally has no consumer even from its own sibling files. This is a materially different situation from `src/mcp` (reachable via `src/index.ts`'s `export * from './mcp'`) or `src/transactions` (at least has an exports subpath): `src/http` is built, and nothing — not even a deep `dist/` path — is a sanctioned way to reach it from the published package. The only way to use any of this is to know to run `node dist/http/server.js` directly, which is undocumented in `docs/`.

## Published surface

A `tsup` build entry (`src/http/server.ts` is in the `build` script's entry list), but **no** `exports` subpath, **no** bin entry, and **not** re-exported from `src/index.ts`. Functionally unreachable by a consumer of the npm package through any documented import path; only reachable by running the built file as a standalone process.

## Tests

`tests/http/*` (a separate vitest config per `npm run test:http`, per this project's own test-running conventions) across `controllers/`, `middleware/`, `routes/`, `schemas/`, `services/`, `utils/` — 28 files. Thoroughly tested in isolation; none of that testing exercises the directory's one missing piece, which is a path from a user running `pcl` to this server ever starting.

## Invariants and gotchas

- Startup hardening is centralized in `utils/preflight.ts` specifically because it used to be split across two call sites — the JWT contract fired in `start()`, the CORS contract in the constructor — so an operator would fix one missing setting and meet the next failure on the following boot (`src/http/utils/preflight.ts:10-13`). Any new required-configuration check belongs in `collectStartupProblems`, not in a new ad hoc throw somewhere else in `server.ts`.
- A startup refusal is formatted to be actionable (`formatStartupRefusal`): it names the missing settings, why each matters, the exact line to add, and that a local run can relax everything by naming its environment explicitly — "Refused, not defaulted" is the operative phrase (ADR-014, f5c8612).
- Three security decisions used to read `process.env.NODE_ENV === 'production'` directly (`src/http/utils/environment.ts:6`); they now go through `isTestEnvironment` and read posture, not environment-variable string equality, because `NODE_ENV` is not reliably set in every deployment context — do not reintroduce a direct `NODE_ENV` string comparison for a security-relevant branch.
- The hardened CORS branch used to **substitute** a localhost origin pair when nothing was configured — a silent, surprising default (`src/http/utils/cors-origin.ts:8`) — fixed as part of the same hardening pass; do not reintroduce a default-origin fallback.
- `route-error.ts` exists because observability error handlers used to send `error.message` straight to the client (`src/http/utils/route-error.ts:10`) — an internal error message is not a safe thing to hand to an unauthenticated caller; any new error path must go through this module's sanitized response construction, not `res.json({ error: err.message })` directly.
- `initTelemetry` is process-wide and throws on a second call (`src/http/server.ts:80`) — this server and any other process that also calls `initTelemetry` (none currently does) cannot share a process.
