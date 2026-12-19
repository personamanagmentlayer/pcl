# HTTP Suite

Tests for `src/http`: the REST surface, its middleware, its schemas and the
server lifecycle.

## Running

The HTTP tests run under their own config, not the default one.

```bash
npm run test:http                       # whole suite
npx vitest run --config vitest.http.config.ts tests/http/routes/   # one folder
npx vitest run --config vitest.http.config.ts --coverage --coverage.include='src/http/**'
```

Measured 2026-10-10 with `npm run test:http`: 22 files, 956 tests, 0 skipped.

## Layout

| File                                    | What it pins                                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `server.test.ts`                        | Health, version, API root, 404 handler                                                                                              |
| `server.lifecycle.test.ts`              | start, stop, idempotent stop, EADDRINUSE, two servers in one process                                                                |
| `integration.test.ts`                   | End-to-end auth → artifact → version → search flows                                                                                 |
| `auth.test.ts`                          | Auth endpoints over HTTP                                                                                                            |
| `routes/authorization.test.ts`          | The per-route and per-object authorization matrix, plus a route-inventory fingerprint                                               |
| `routes/validation.test.ts`             | Malformed bodies, oversized payloads, unknown and missing fields, traversal in path parameters, query bounds                        |
| `routes/observability.test.ts`          | metrics, health, profiler, costs (with a registry injected), SLO                                                                    |
| `routes/observability-failures.test.ts` | The catch branch of every observability handler, with the collaborator forced to throw                                              |
| `middleware/auth.test.ts`               | `createAuthMiddleware` (`authenticate`, `optionalAuthenticate`), `requireRole`, `requireAllRoles`                                   |
| `accounts-persistence.test.ts`          | Accounts, write access and refresh sessions survive a restart (JSON file, SQLite); designations do not; `DELETE /auth/me` (ADR-065) |
| `routes/yank.test.ts`                   | Version yank over HTTP: who may, what it refuses, lists, `latest` and search with `includeYanked` (ADR-065)                         |
| `middleware/error-handler.test.ts`      | RFC 7807 shape, Zod and JWT mapping, body-parser mapping, production redaction                                                      |
| `controllers/*.test.ts`                 | Controller wiring with the services mocked                                                                                          |
| `services/*.test.ts`                    | Store behaviour, ownership, semver progression                                                                                      |
| `services/auth.rehash.test.ts`          | The password-hash upgrade on login                                                                                                  |
| `schemas/schemas.test.ts`               | Zod schemas for artifacts, versions, search and auth                                                                                |
| `utils/*.test.ts`                       | jwt, password, params, response helpers                                                                                             |

## Conventions

- Vitest globals: no `describe`/`it`/`expect`/`vi` imports.
- Every refusal test asserts the status, the error `code` and the actionable
  part of the message. A test that would pass on a different error is not
  acceptable here.
- No wall-clock dependence and no fixed ports. `server.lifecycle.test.ts` takes
  an ephemeral port from the OS; everything else drives the Express app through
  supertest without binding.
- Routes that destroy what they address are exercised against scratch fixtures
  recreated per case, so no test depends on the order of another.
- Authorization decisions live in one place: `routes/authorization.test.ts`
  lists every mounted route as either anonymous or token-required, and its
  route-inventory fingerprint fails when a route is added, renamed or removed,
  which forces the new route into one of the two tables.

## Authorization policy under test

- Anonymous: reads of artifacts, versions and search; the download counters;
  `/api/v1/metrics`; `/api/v1/health/*` (probe and scrape surfaces).
- Token required: everything that writes, plus `/api/v1/profiler/*`,
  `/api/v1/costs/*` and `/api/v1/slo/*`.
- Object-level: only the author of an artifact may update or delete it, or add,
  change or remove one of its versions. A version addressed under an artifact it
  does not belong to is a 404.

Role separation (operator versus ordinary user) is not expressible yet:
registration grants `['user']` and nothing provisions any other role, so
`requireRole` on the operator routes would make them unreachable. The
middleware itself is covered in `middleware/auth.test.ts`.
