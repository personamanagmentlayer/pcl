---
name: fastapi-expert
version: 2.0.0
description: >-
  Builds, reviews, hardens, tests, operates and upgrades production FastAPI services on the current
  stack (FastAPI 0.14x, Starlette 1.x, Pydantic v2, SQLAlchemy 2 async, Python 3.10+). Brings the
  execution model and its blocking-call traps, a layering contract (storage never on the wire),
  dependency lifecycles (lifespan, yield scopes, commit before the response), RFC 9457 errors,
  PyJWT/pwdlib auth with object-level authorization, bounded pagination, streaming (SSE, JSON Lines,
  WebSockets), ASGI-level testing, deployment behind proxies, a legacy upgrade path, a runnable service
  starter and a 58-check audit harness. Use when someone writes, scaffolds, extends, reviews, debugs,
  tests, secures, deploys or upgrades a FastAPI or Starlette app — a path operation, a Pydantic model, a
  Depends, a lifespan, an APIRouter, a background task, an SSE or WebSocket endpoint, an async
  SQLAlchemy session, a TestClient test, uvicorn or `fastapi run` settings — or asks for a new async
  Python HTTP API.
category: frameworks
tags:
  [
    fastapi,
    python,
    api,
    async,
    rest,
    openapi,
    pydantic,
    starlette,
    uvicorn,
    sqlalchemy,
    asgi,
    sse,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, pip:*, uv:*, pytest:*, ruff:*, mypy:*, uvicorn:*, fastapi:*)
dependencies:
  [
    api-design-expert,
    python-expert,
    postgresql-expert,
    identity-access-expert,
    docker-expert,
    monitoring-expert,
    supply-chain-security-expert,
  ]
author: pcl-stdlib
license: Apache-2.0
---

# FastAPI Expert

FastAPI's value is that **type annotations are the contract**: one declaration drives validation,
serialization, documentation and dependency injection. Its failure modes are the same fact inverted.
Whatever you annotate carelessly becomes public contract. Whatever blocks inside an `async def` stalls
every request in the process. Whatever you create at import time lives outside every lifecycle. Nearly
every serious FastAPI defect is one of these three, and everything below follows from them.

The stack assumed here, as of September 2026: FastAPI 0.141 (`requires-python >= 3.10`, Pydantic v2
only), Starlette 1.x, Pydantic 2.13, SQLAlchemy 2.0 (2.1 in release candidates), uvicorn, PyJWT, pwdlib.
FastAPI is 0.x: **minor releases carry breaking changes**. Read the pinned version before writing code, and
never write code for a newer FastAPI than the lockfile allows (SSE via `fastapi.sse` needs 0.135,
`Depends(scope=...)` needs 0.121).

## Rule 0 — the service already has conventions

If a codebase exists, its layout, error format, authentication model, session handling, pagination
scheme and test style are **decided**. Extend them consistently, even where this skill would have chosen
otherwise; an inconsistent service is worse than a consistently mediocre one. Changing a convention
(sync to async, a new error format, a new layout) is a **costed proposal** — what it costs today, what the
migration costs, who is affected — never a side effect of a feature pull request.

Two things are not conventions and are fixed when found, flagged as such: **security defects**
(unverified tokens, CORS wildcard with credentials, secrets in code, cross-tenant reads) and **APIs that
no longer exist** in the pinned versions (`pydantic.v1` on FastAPI ≥ 0.128, `AsyncClient(app=)` on
httpx ≥ 0.28, Starlette 1.0 removals).

## Modes

| Mode        | Trigger                                                                 | Output                                                                                                  |
| ----------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **BUILD**   | new service, endpoint, feature, integration                             | spec → code from the starter's patterns → tests → clean audit                                           |
| **REVIEW**  | a pull request, an inherited service, "is this OK?"                     | harness findings + semantic findings ranked by blast radius, each with the failing scenario and the fix |
| **UPGRADE** | old FastAPI/Pydantic/Starlette, deprecation warnings, tutorial-era code | inventory (`--only FA-U,FA-V`), ordered migration plan, one reviewable step per breaking change         |
| **OPERATE** | latency spikes, 502s, pool exhaustion, memory growth, a deploy          | diagnosis from the symptom table, the config or code change, a regression test or alert                 |

Modes compose and rarely arrive labelled. "Add an endpoint that calls the pricing service" is BUILD plus a
review of the async boundary (Core Concepts) and a timeout budget (OPERATE). Never skip the framing because the request sounds
small: "just an endpoint that returns the user's orders" is a paginated, authorized, tenant-scoped,
documented resource with an error contract.

## Frame before you build

Answer these seven before writing a path operation. If the answers are unavailable, ask; if the work is
unattended, state the assumption at the top of the deliverable.

1. **Who calls it, and can you break them atomically?** First-party UI only / another team / a partner /
   the public. Anything beyond your own deploy unit makes the contract a design problem: run
   api-design-expert first.
2. **What is the I/O profile?** Database-bound, outbound-HTTP-bound, CPU-bound, streaming. It decides
   `async def` vs `def` vs a worker (Core Concepts).
3. **Which drivers are async-native?** For each dependency: the async client, or the reason this path is
   `def`. One sync SDK changes the design.
4. **What state, and which transactions?** Stores, operations that must be atomic together, who owns
   migrations.
5. **What is the trust boundary?** Authentication scheme, tenancy model, the object-level authorization
   rule — and the worst thing a caller could reach if that rule were missing.
6. **Where does it run?** Container or VM, behind which proxy, processes per container, replicas,
   graceful-shutdown budget.
7. **Which versions are pinned, and who upgrades them?** Python, FastAPI minor, Starlette, Pydantic,
   SQLAlchemy.

## Core Concepts — the execution model

| Code                                    | Runs on                                                                    | Consequence                                               |
| --------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- |
| `async def` path operation / dependency | the event loop, one per worker process                                     | any blocking call stalls **every** request in the process |
| `def` path operation / dependency       | AnyIO threadpool, **40** tokens shared by all sync work                    | blocking is fine; 41 concurrent blocking calls queue      |
| CPU-bound work                          | neither (the GIL)                                                          | process pool for short work, a queue worker for long work |
| `BackgroundTasks`                       | same process, after the response                                           | lost on crash or deploy: best-effort only                 |
| Lifespan                                | once per worker process, before serving                                    | the only place to create engines, pools, clients          |
| `yield` dependency teardown             | after the response by default; before it with `scope="function"` (≥ 0.121) | commits belong in `scope="function"`                      |
| Module import                           | before any event loop exists                                               | no I/O, no clients, no environment-dependent globals      |

The rule: **`async def` only when everything awaited is async-native end to end**; otherwise `def`, or
`await run_in_threadpool(blocking_call, ...)` for the one blocking call. A `def` endpoint doing blocking
I/O is correct. An `async def` endpoint doing it is the most expensive bug FastAPI allows. Details and the
replacement table: `references/async-concurrency.md`.

## The invariants

Each invariant has a **witness**: an audit check (`FA-…`) that fails when it is violated, or a test that
must exist. An invariant without a witness is a wish. Cite them by ID in reviews.

| ID      | Invariant                                                                                                                                                                                                                                   | Witness                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **F1**  | **The contract comes from declared types.** Every path operation declares its response model (return annotation or `response_model`); bodies and parameters are Pydantic models; the generated OpenAPI is committed and diffed.             | FA-C01, FA-U05, FA-X01, FA-X02; OpenAPI diff in CI           |
| **F2**  | **Storage is never the wire, and the domain never imports the framework.** ORM models are not request or response schemas; services and repositories take plain values and raise domain errors; handlers translate.                         | FA-C02, FA-C05                                               |
| **F3**  | **Nothing blocks the event loop.** No sync I/O, sleep, sync driver or `asyncio.run` inside `async def`; CPU work leaves the process.                                                                                                        | FA-A01–FA-A05; ruff `ASYNC`; load test                       |
| **F4**  | **Every resource has an owner and a lifetime.** Engines, pools and clients are created in the lifespan, one per worker process, and closed on shutdown; nothing does I/O at import time.                                                    | FA-R01, FA-U03                                               |
| **F5**  | **One session per request, one unit of work, committed before the response leaves.** Sessions are never shared across requests or tasks; no lazy loading under asyncio.                                                                     | FA-R02, FA-U07; commit-failure test                          |
| **F6**  | **Dependencies are the seams.** Every external collaborator arrives through `Annotated[..., Depends(...)]`, so tests replace it without patching globals.                                                                                   | FA-U08; tests build the app from the factory (F14)           |
| **F7**  | **One error contract.** Every error — domain, routing, validation, security, unexpected — is RFC 9457 `application/problem+json` with a stable `code` and a `trace_id`; no internals in bodies; mapped in one place.                        | FA-E01–FA-E05, FA-X04, FA-X07; one test per catalogued error |
| **F8**  | **Authenticate once at the edge, authorize on the object.** Security dependencies verify tokens with pinned algorithms, audience, issuer and expiry; tenant scoping lives in the query; nothing is decided from the URL path in middleware. | FA-S01, FA-S02, FA-S08, FA-S09, FA-X03; cross-tenant tests   |
| **F9**  | **Configuration is typed, comes from the environment, and fails at boot.** pydantic-settings, `SecretStr`, no secret literals, no debug or reload in deployed code.                                                                         | FA-S04, FA-S05; settings validator tests                     |
| **F10** | **The browser surface is explicit.** CORS allow-list (never `*` with credentials), host validation, docs exposure per environment, strict JSON content type on.                                                                             | FA-S03, FA-S06, FA-S07, FA-X05, FA-X06                       |
| **F11** | **Everything that can grow is bounded.** Page size (with a maximum), body, upload, stream duration, concurrency, outbound fan-out — each with a documented error.                                                                           | FA-C03, FA-C04, FA-X08, FA-X09; limit test                   |
| **F12** | **Canonical scalars.** Aware UTC datetimes, `Decimal` or minor units for money, opaque string identifiers, open enums on output.                                                                                                            | FA-P01, FA-P02                                               |
| **F13** | **Pydantic v2 is the boundary.** Input models forbid unknown fields; Create, Update and Read are separate; PATCH distinguishes absent from null; no v1 API.                                                                                 | FA-U01, FA-U02; 422 test for unknown fields                  |
| **F14** | **Tests drive the app through ASGI with the lifespan running**, a clean state per test, every catalogued error and the OpenAPI contract asserted.                                                                                           | FA-T01, FA-T02, FA-U04                                       |
| **F15** | **Observable and operable.** A request id in every log line and every problem; structured logs without secrets; liveness ≠ readiness; graceful shutdown; forwarded headers trusted only from the proxy.                                     | FA-O01–FA-O04, FA-R03, FA-U06; probe tests                   |
| **F16** | **Versions under control.** FastAPI bounded to one minor or locked; deprecated APIs tracked to zero; security floors enforced; Python ≥ 3.10.                                                                                               | FA-V01–FA-V04, FA-U09, FA-Z01; `pip-audit` in CI             |

**The central pair is F2 + F5.** Wire types separate from storage, and one unit of work per request that
commits before the response is sent. Get those right and the service can change its schema without a
client migration, test its rules without HTTP, and never tell a client "201 Created" for data that was not
written.

## Best Practices — the build sequence

Work in this order. Skipping ahead is how services acquire the defects listed under Anti-Patterns.

1. **Frame** — the seven questions above. The answers become the first section of `SERVICE-SPEC.md`.
2. **Contract** — for anything callers outside your deploy unit depend on, design it with
   api-design-expert (resources, statuses, compatibility), then implement it here.
3. **Skeleton** — factory, lifespan, settings, problem handlers, request-id middleware, probes: copy
   them from `assets/service-starter/`, do not re-derive them. See `references/architecture.md`.
4. **Wire models** — Create / Update / Read per resource, `extra="forbid"` on inputs, canonical scalars
   (`references/pydantic.md`).
5. **Persistence** — models with a naming convention, internal key + public id, version column; the
   session dependency with `scope="function"`; repository queries scoped by tenant
   (`references/data-sqlalchemy.md`).
6. **Use cases** — framework-free services that flush and map constraint violations to domain errors.
7. **Handlers** — thin: parse, authorize, call, map; declared return types; `Location`, `ETag`,
   documented error responses (`references/http-contract.md`).
8. **Security** — the bearer dependency, object-level rules, CORS/hosts/docs per environment, limits
   (`references/security.md`).
9. **Tests** — factory + `LifespanManager` + ASGI transport; every error path; the OpenAPI contract
   (`references/testing.md`).
10. **Runtime** — serving command, proxy trust, timeouts, probes, logs, metrics (`references/deployment-ops.md`).
11. **Audit** — `scripts/audit_fastapi.py . --fail-on warn`, then the review questions at the end of each
    reference, then `assets/PRODUCTION-READINESS.checklist.md` before launch.

## Deliverables by mode

**BUILD** — in this order:

1. `SERVICE-SPEC.md` from `assets/SERVICE-SPEC.template.md`: framing answers, execution model, dependency
   graph, transactions, error catalogue, security, limits, operations. Values nobody has agreed to (an
   SLO, a rate limit, a retention window) are marked _proposed — needs sign-off_.
2. Code that follows the starter's structure and passes `audit_fastapi.py --fail-on warn`.
3. Tests at the layers in `references/testing.md`, including every error in the catalogue.
4. The committed OpenAPI document (`--app app.asgi:app --export-openapi openapi.json`).

For a new service, start by copying `assets/service-starter/` (runnable: `uv lock && uv sync && uv run
pytest`), renaming the `projects` feature, and keeping the plumbing. Do not write handler code before the
wire models and error catalogue exist.

**REVIEW** — run the harness first so mechanical findings cost nothing, then spend attention on what it
cannot see: whether the authorization rule is right, whether the transaction boundaries match the
business operation, whether a change breaks a real caller. Each finding states the invariant, the location,
a concrete failing scenario (a request that stalls every other request, a token for another audience that
passes, a user reading another tenant's object, a 201 for a rolled-back write), the fix, and a severity.
Rank by blast radius. **Never report a finding you have not located in the code.**

**UPGRADE** — inventory with `--only FA-U,FA-V,FA-S02`, then follow `references/upgrade.md` §3: Python,
then Pydantic v2, then FastAPI one breaking change per step, each a pull request with the suite, the
OpenAPI diff and the harness green. Changes to status codes or error bodies are API changes: announce
them.

**OPERATE** — match the symptom in `references/deployment-ops.md` §8, confirm with evidence (a stack dump,
pool metrics, the failing request by `trace_id`), fix, and leave behind the test or alert that would have
caught it.

## References

Load only what the task needs.

| File                              | Read it when                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `references/architecture.md`      | Starting or restructuring a service: layout, factory, lifespan and state, settings, routers, middleware order, layering, frontends |
| `references/pydantic.md`          | Modelling bodies, parameters, settings; validators, unions, enums, scalars, serialization and performance                          |
| `references/dependencies.md`      | `Depends` graphs, `yield` dependencies and `scope`, caching, security dependencies, overrides, WebSocket auth                      |
| `references/async-concurrency.md` | `async def` vs `def`, blocking calls, threadpool, timeouts, fan-out, background work, SSE, JSON Lines, WebSockets                  |
| `references/data-sqlalchemy.md`   | Async SQLAlchemy 2: engine and pool, sessions, transactions, eager loading, tenancy, pagination, concurrency, Alembic              |
| `references/security.md`          | Tokens, JWKS, passwords, API keys, cookies and CSRF, CORS, hosts, limits, SSRF, secrets, advisories, OWASP API Top 10              |
| `references/http-contract.md`     | Problem details, error documentation, statuses and headers, ETags, idempotency keys, pagination, caching, OpenAPI hygiene          |
| `references/testing.md`           | Test layers, async client with lifespan, database isolation, auth in tests, contract and property tests, streams                   |
| `references/deployment-ops.md`    | Serving, workers, proxies and timeouts, shutdown, probes, images, logs/metrics/traces, performance, symptom table                  |
| `references/upgrade.md`           | Legacy code: version timeline, Pydantic v1→v2, FastAPI/Starlette/httpx/uvicorn/SQLAlchemy migrations, procedure                    |

Assets:

| File                                       | Use                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assets/service-starter/`                  | Runnable service: factory, lifespan, settings, RFC 9457 handlers, PyJWT resource server, async SQLAlchemy with `scope="function"` sessions, keyset pagination, ETags, probes, JSON logs, Dockerfile, tests |
| `assets/SERVICE-SPEC.template.md`          | The BUILD deliverable: one page per service                                                                                                                                                                |
| `assets/PRODUCTION-READINESS.checklist.md` | Go-live gate; every box has a witness                                                                                                                                                                      |

## The audit harness

`scripts/audit_fastapi.py` checks a codebase against the invariants. Standard library only — it parses
code with `ast` and never imports it, except with `--app`.

```
python3 scripts/audit_fastapi.py .                                # human-readable report
python3 scripts/audit_fastapi.py . --json                         # machine-readable, for CI
python3 scripts/audit_fastapi.py . --fail-on warn                 # stricter gate
python3 scripts/audit_fastapi.py . --only FA-U,FA-V               # upgrade inventory
python3 scripts/audit_fastapi.py --openapi openapi.json           # audit an exported OpenAPI document
python3 scripts/audit_fastapi.py . --app app.asgi:app --export-openapi openapi.json   # imports your app
python3 scripts/audit_fastapi.py --list-checks                    # the 58 checks, by invariant
```

Four sources: **static** (Python sources: blocking calls in async code, import-time resources, ORM
entities on the wire, unbounded lists, error leaks, JWT misuse, CORS, secrets, Pydantic v1 and Starlette
1.0 removals, test anti-patterns), **config** (pyproject, requirements, lockfiles against security floors,
Dockerfiles, Procfiles, manifests), **openapi** (duplicate operation ids, schema-less responses,
undocumented errors, unbounded page sizes, the inventory of unauthenticated operations) and **runtime**
(`--app`: live CORS options, docs exposure, validation handler).

Exit code `0` when nothing reaches `--fail-on` (default `error`), `1` otherwise, `2` for usage errors or
nothing auditable. Suppress with a reason on the line — `# audit-fastapi: ignore[FA-A01] <why>` — or for a
file with `ignore-file[...]` in its first lines; an OpenAPI operation opts out with
`x-audit-fastapi-ignore`. Every waiver goes in the service spec with an owner and an expiry.

The harness ships with its own tests (`python3 -m unittest discover -s tests` from the skill directory):
a defective corpus that must fire every check, a clean corpus of look-alike-but-correct code and the
service starter that must report **nothing at any severity**. Run them after any change to the harness — a
check that fires on correct code is worse than no check.

Two rules. **Run it before reviewing by hand.** And **it is a floor, not a ceiling**: it cannot see whether
the authorization rule is right, whether a transaction matches the business operation, or whether a change
breaks a real client. A clean run means the service is not obviously wrong.

## Anti-Patterns

| Pattern                                                                     | What it costs                                                          | Instead                                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- |
| `requests.get` / `time.sleep` / a sync driver in `async def`                | every request in the process waits; p99 collapses under load           | async client, `def`, or `run_in_threadpool` (F3)          |
| Returning the ORM model (`response_model=User`)                             | columns leak; every migration becomes a breaking API change            | Read model + explicit mapping (F2)                        |
| Accepting the ORM model as the body                                         | mass assignment (`is_admin`, `owner_id`)                               | Create/Update models with `extra="forbid"` (F13)          |
| `engine = create_async_engine(...)` at module level                         | wrong loop in tests, never disposed, not configurable per test         | lifespan + lifespan state (F4)                            |
| `@app.on_event("startup")`                                                  | deprecated; ignored when a lifespan exists; removed from Starlette 1.0 | `lifespan` (F4)                                           |
| Commit after `yield` with the default dependency scope                      | client gets 201, the commit fails afterwards                           | `Depends(get_session, scope="function")` (F5)             |
| `HTTPException` raised in services                                          | HTTP leaks into the domain; one error, three formats                   | domain errors + one mapping module (F2, F7)               |
| `detail=str(exc)`                                                           | SQL, hostnames and internals in client responses                       | stable `code` + `trace_id`, log the exception (F7)        |
| `except Exception: pass`, or a `yield` dependency that does not re-raise    | silent wrong answers; 500s with empty logs                             | catch narrowly, re-raise (F7)                             |
| `jwt.decode(token, key)` without `algorithms`, or python-jose               | algorithm confusion; unverified claims                                 | PyJWT with allow-list, `aud`, `iss`, `exp` (F8)           |
| Ownership checked in the handler "when we remember"                         | broken object-level authorization — the most exploited API flaw        | tenant-scoped repository queries; 404 across tenants (F8) |
| `allow_origins=["*"]` + `allow_credentials=True`                            | any website acts as the logged-in user                                 | explicit origins from settings (F10)                      |
| A signing key with a default value in code (`SECRET_KEY`, even "change-me") | secret in git history forever                                          | `SecretStr` from the environment, no default (F9)         |
| `limit: int = 100` without `le=`                                            | one request asks for a million rows                                    | `Annotated[int, Query(ge=1, le=100)]` + cursor (F11)      |
| `datetime.utcnow()`, `price: float`                                         | naive timestamps, rounding errors in money                             | aware UTC, `Decimal` (F12)                                |
| `BackgroundTasks` for emails and webhooks                                   | silently lost on every deploy                                          | a queue or an outbox (F3)                                 |
| `TestClient(app)` at module level, overrides never cleared                  | lifespan never runs; state leaks between tests                         | factory per test + `LifespanManager` (F14)                |
| `uvicorn --reload` / `debug=True` in the image                              | file watcher in production; tracebacks to clients                      | `fastapi run`, settings-driven flags (F9, F15)            |
| `--forwarded-allow-ips "*"` on a reachable process                          | clients spoof their IP and scheme                                      | the proxy's CIDR (F15)                                    |
| `fastapi>=0.100` with no lockfile                                           | the next minor breaks production on rebuild                            | bound the minor, commit the lock (F16)                    |

## Stop and ask

Stop and put the decision to a human when:

- The API is consumed outside your deploy unit and nobody owns the framing questions — design it
  with api-design-expert first.
- The tenancy or authorization rule is ambiguous (who may read whose data). Guessing here produces a data
  breach, not a bug.
- A fix would change observable behaviour for existing clients: status codes (403 → 401), error bodies,
  field names, strict content type, pagination — that is an API change with a deprecation path.
- The request is to change an existing convention (Rule 0): cost it, do not decide it.
- A migration is destructive or cannot run while the previous release still serves traffic.
- Running a command would deploy or touch shared infrastructure (`fastapi deploy`, migrations against a
  shared database, anything with production credentials): do it only on an explicit instruction.

Do not invent an SLO, a rate limit, a retention window or a timeout budget the business has not agreed to.
Propose one with its reasoning and mark it as needing sign-off.

## Boundaries

This skill owns the FastAPI implementation. The contract design (resource model, compatibility,
deprecation, governance) is **api-design-expert**; the language itself **python-expert**; identity
provider and flow design **identity-access-expert**; the database engine **postgresql-expert**; images and
clusters **docker-expert** / **kubernetes-expert**; metrics and tracing stacks **monitoring-expert**;
dependency provenance and SBOMs **supply-chain-security-expert**. Django and Flask services belong to
**django-expert** and **flask-expert**.

## Resources

- FastAPI documentation and release notes — https://fastapi.tiangolo.com/ ·
  https://fastapi.tiangolo.com/release-notes/
- FastAPI: dependencies with yield and `scope` —
  https://fastapi.tiangolo.com/tutorial/dependencies/dependencies-with-yield/
- FastAPI: Server-Sent Events · JSON Lines · strict content type · CLI —
  https://fastapi.tiangolo.com/tutorial/server-sent-events/ ·
  https://fastapi.tiangolo.com/tutorial/stream-json-lines/ ·
  https://fastapi.tiangolo.com/advanced/strict-content-type/ · https://fastapi.tiangolo.com/fastapi-cli/
- FastAPI: OAuth2 with JWT (PyJWT + pwdlib) — https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/
- Starlette release notes (1.0 removals, security fixes) — https://starlette.dev/release-notes/
- Pydantic v2 documentation and migration guide — https://docs.pydantic.dev/
- SQLAlchemy asyncio extension — https://docs.sqlalchemy.org/en/20/orm/extensions/asyncio.html
- RFC 9457 Problem Details for HTTP APIs — https://www.rfc-editor.org/rfc/rfc9457
- RFC 9110 HTTP Semantics (conditional requests) — https://www.rfc-editor.org/rfc/rfc9110
- OWASP API Security Top 10 (2023) — https://owasp.org/API-Security/
- PyJWT — https://pyjwt.readthedocs.io/ · pwdlib — https://frankie567.github.io/pwdlib/
- asgi-lifespan — https://github.com/florimondmanca/asgi-lifespan
- uvicorn deployment — https://www.uvicorn.org/deployment/
