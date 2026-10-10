# Production readiness — FastAPI service

> Tick a box only with its witness: the audit check that passes, the test that proves it, or the
> artifact you can link. A box ticked on belief is worse than an open one. Items marked ◆ block launch.

Service: **\*\***\_\_**\*\*** · Version: **\_\_** · Reviewer: **\_\_** · Date: **\_\_**

## Contract (F1, F2, F7, F11)

- [ ] ◆ Every path operation declares a Pydantic response model or return type — _witness: FA-C01 = 0, FA-X02 = 0_
- [ ] ◆ No ORM entity is accepted or returned on the wire — _FA-C02 = 0_
- [ ] ◆ One error format (RFC 9457) including 404/405/422/500; bodies never contain exception text — _tests + FA-E03 = 0_
- [ ] Error responses documented per operation under `application/problem+json` — _FA-X04 = 0, contract test_
- [ ] ◆ Every collection paginated with an enforced maximum — _FA-C03/C04/X08/X09 = 0, a test that sends limit=max+1_
- [ ] OpenAPI committed and diffed against the published baseline in CI — _pipeline link_
- [ ] operationIds unique and stable — _FA-X01 = 0_

## Execution model (F3, F4, F5)

- [ ] ◆ No blocking call inside `async def` — _FA-A01/A02/A03/A05 = 0, ruff `ASYNC` rules clean_
- [ ] ◆ Engines, pools and clients created in the lifespan and closed on shutdown — _FA-R01 = 0, FA-U03 = 0_
- [ ] ◆ One session per request; commit happens before the response is sent — _code review of the session dependency_
- [ ] Async sessions use `expire_on_commit=False`; no lazy loads in async code (`lazy="raise"` where relevant) — _FA-R02 = 0_
- [ ] No fire-and-forget tasks; durable work goes through a queue/outbox — _FA-A04 = 0, design note_
- [ ] DB pool budget computed: pool × workers × replicas ≤ max*connections — \_SERVICE-SPEC §7*

## Security (F8, F9, F10)

- [ ] ◆ Tokens verified with pinned algorithms, audience, issuer, expiry — _FA-S01 = 0, tests for wrong aud/iss/exp_
- [ ] ◆ Object-level authorization on every read and write of tenant data; cross-tenant access returns 404 — _tests_
- [ ] ◆ No secret in source, images or logs; `SecretStr` in settings — _FA-S04 = 0, secret scanner in CI_
- [ ] ◆ CORS: explicit origins; never `*` with credentials — _FA-S03 = 0, FA-X05 = 0_
- [ ] Docs/OpenAPI exposure decided per environment — _FA-S06, FA-X06 reviewed_
- [ ] `debug` and auto-reload off in every deployed artifact — _FA-S05 = 0, FA-O04 = 0_
- [ ] Strict JSON content-type left on (or waiver recorded) — _FA-S07_
- [ ] Body and upload size limits enforced at the proxy or in the app — _config link_
- [ ] Rate limits per identity at the gateway or in the app, with 429 + Retry-After — _config link / test_
- [ ] `pip-audit` (or equivalent) gates the lockfile — _pipeline link, FA-V02 = 0_

## Operations (F15, F16)

- [ ] ◆ `/livez` has no dependency checks; `/readyz` checks dependencies with a short timeout — _tests_
- [ ] ◆ Forwarded headers trusted only from the proxy's addresses — _FA-O03 = 0, deployment config_
- [ ] JSON logs with request id; access log per request; no tokens or bodies logged — _sample log line_
- [ ] RED metrics per route template and traces exported — _dashboard link_
- [ ] Graceful shutdown budget shorter than the orchestrator's grace period — _manifest link_
- [ ] App keep-alive timeout longer than the load balancer's idle timeout — _config link_
- [ ] One process per container (or workers justified) — _SERVICE-SPEC §7_
- [ ] ◆ FastAPI bounded to one minor, lockfile committed, upgrade path owned — _FA-V01 = 0_
- [ ] No deprecated APIs left (on*event, pydantic.v1, ORJSONResponse, uvicorn.workers, httpx app=) — \_FA-U* = 0\*

## Tests (F14)

- [ ] ◆ API tests drive the app through ASGI with its lifespan running — _conftest link_
- [ ] Every error path in the catalogue has a test — _list_
- [ ] Tests isolate the database per test (rollback or fresh database) — _conftest link_
- [ ] Contract test on the generated OpenAPI (schemas, problem media type, security, limits) — _test link_
- [ ] Load test at 2× expected peak shows no event-loop stalls or pool exhaustion — _report link_

## Sign-off

| Role          | Name | Decision | Date |
| ------------- | ---- | -------- | ---- |
| Service owner |      |          |      |
| Security      |      |          |      |
| Operations    |      |          |      |
