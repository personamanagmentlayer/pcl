# Deployment and operations — serving, proxies, probes, observability, performance (F15, F16)

Read this when shipping a service, putting it behind a proxy or load balancer, sizing workers, wiring
logs/metrics/traces, or diagnosing production symptoms. Container and cluster mechanics in depth:
docker-expert, kubernetes-expert; metrics and tracing stacks: monitoring-expert.

## 1. Serving

| Command                                           | Use                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| `fastapi dev`                                     | development: auto-reload, binds `127.0.0.1`, sets `FASTAPI_ENV=development` |
| `fastapi run`                                     | production: no reload, binds `0.0.0.0`, reads `[tool.fastapi] entrypoint`   |
| `uvicorn app.asgi:app --host 0.0.0.0 --port 8000` | the same server with every flag exposed                                     |
| `uvicorn app.main:create_app --factory`           | serve a factory directly                                                    |

Never ship `--reload` or `fastapi dev` in an image, Procfile or manifest (FA-O04), and never hard-wire
`reload=True` / `debug=True` in code (FA-S05).

### Processes

- **Containers under an orchestrator: one process per container**, scale with replicas. The orchestrator
  already restarts, balances and health-checks; a process manager inside the container duplicates it and
  hides crashes.
- **VMs / bare metal**: `fastapi run --workers N` or `uvicorn --workers N` (uvicorn supervises its
  workers), or gunicorn with the `uvicorn-worker` package (`-k uvicorn_worker.UvicornWorker`).
  `uvicorn.workers.UvicornWorker` is deprecated and warns on import (FA-U06).
- Start from `workers = CPU cores` for I/O-bound async apps and measure; each worker has its own event
  loop, threadpool, engine pool and memory.
- `--limit-max-requests N` (with jitter at the orchestrator) recycles workers that leak memory; it is a
  mitigation, not a fix.

## 2. Behind a proxy or load balancer

**Forwarded headers.** The client IP, scheme (`https`) and host come from `X-Forwarded-*` headers set by
the proxy. uvicorn honours them (`--proxy-headers`, on by default) **only from trusted addresses**:
`--forwarded-allow-ips` / `FORWARDED_ALLOW_IPS` (default `127.0.0.1`). Set it to your proxy's addresses
or CIDR range. `*` (FA-O03) lets any client spoof its IP and scheme — acceptable only when network policy
guarantees nothing but the proxy can reach the process.

Symptoms of getting it wrong: redirects to `http://`, `request.url_for` producing internal hostnames,
rate limits keyed on the proxy's IP, audit logs full of `10.0.0.12`.

**`root_path`.** When the proxy mounts the service under a prefix (`/api` → `/`), set
`root_path="/api"` (setting or `--root-path`) so OpenAPI and `url_for` produce public URLs.

**Timeouts, from the outside in**: client > load balancer > proxy > app > dependencies. Two rules that
prevent intermittent 502s:

- The app's **keep-alive timeout must exceed the load balancer's idle timeout** (uvicorn
  `--timeout-keep-alive`, default 5 s; AWS ALB idle default 60 s → set 65). Otherwise the server closes an
  idle connection exactly as the balancer reuses it.
- The proxy's upstream timeout must exceed the app's own request budget, or the proxy answers 504 for
  work that is still running.

**TLS** terminates at the proxy; HSTS and security headers belong there too. Enforce `Host` validation at
the ingress or with `TrustedHostMiddleware`.

## 3. Graceful shutdown

On SIGTERM uvicorn stops accepting connections, waits for in-flight requests, then runs the lifespan
shutdown. Make the budgets nest:

```
orchestrator grace period (e.g. 30 s)
  > preStop sleep (5 s, lets the load balancer deregister the pod)
  + uvicorn --timeout-graceful-shutdown (20 s)
  + lifespan shutdown (dispose engines, close clients)
```

Long streams (SSE, WebSockets) must end within the budget: send a final event and close on shutdown
rather than being killed mid-message.

## 4. Probes (F15)

- **Liveness** (`/livez`): the process can serve. No dependency checks — a database outage must not
  restart every healthy pod at once.
- **Readiness** (`/readyz`): dependencies answer within a short timeout (2 s). Failing readiness takes the
  pod out of rotation without restarting it.
- **Startup** probe for slow boots, so liveness does not kill a pod that is still migrating caches.
- Keep probes cheap and unauthenticated, exclude them from access logs and rate limits, and give them no
  side effects.

## 5. Container image

The starter's `Dockerfile`: uv resolving against the committed lockfile, a slim runtime stage, a non-root
user, `PYTHONUNBUFFERED=1`, exec-form `CMD ["fastapi", "run", ...]` so signals reach the server, and
`FORWARDED_ALLOW_IPS` scoped to the ingress network. Also: pin the base image digest, scan the image,
never bake secrets or `.env` files into layers, and set memory limits the worker count fits in.

## 6. Observability

**Logs**: JSON lines to stdout, one access line per request with method, path, status, duration and the
**request id** — the same id returned in `X-Request-ID` and in every problem's `trace_id`. Generate it in
a pure ASGI middleware (the starter's `RequestContextMiddleware`), accept an inbound id only if it matches
a safe pattern (log injection), and put it in a `ContextVar` so every log line in the request carries it.
Replace uvicorn's access log with yours to avoid two lines per request. Never log tokens, cookies,
passwords or bodies (see `security.md` §8); `print()` in application code bypasses all of this (FA-O01).

**Metrics**: RED per **route template** (`/v1/projects/{project_id}`, never the raw path — cardinality),
plus pool usage (checked-out connections, overflow, wait time), threadpool saturation, event-loop lag,
worker restarts. Prometheus via an instrumentation library or OpenTelemetry metrics.

**Traces**: OpenTelemetry (`opentelemetry-instrumentation-fastapi`, plus the SQLAlchemy and HTTPX
instrumentations) with the request id as an attribute. Instrumentation libraries that reach into FastAPI's
router internals broke on the 0.137 router refactor — keep them upgraded with FastAPI and covered by a smoke
test.

## 7. Performance

In order of payoff:

1. **No blocking in async code** (F3). One `requests.get` in an `async def` costs more than every
   micro-optimisation below combined.
2. **Declare response types**: since 0.130 FastAPI serializes declared Pydantic types in Rust. Drop
   `ORJSONResponse`/`UJSONResponse` (deprecated, FA-U05) and `jsonable_encoder` in hot paths.
3. **Pools sized and reused**: one `httpx.AsyncClient`, one engine per process; short transactions; no
   network calls while holding a database connection.
4. **Query shape**: eager loading, keyset pagination, indexes for every filter and order (postgresql-expert).
5. **Middleware**: pure ASGI for anything on the hot path; `BaseHTTPMiddleware` (and
   `@app.middleware("http")`) adds per-request overhead and buffers streaming bodies (FA-O02). Compress at
   the proxy; if in-app, `GZipMiddleware` with a `minimum_size` (Starlette 1.5 skips already-compressed
   content types and partial responses).
6. **`uvicorn[standard]`** (uvloop, httptools) is included by `fastapi[standard]`.
7. **Profile before tuning**: `py-spy record` on a worker under load, `pyinstrument` for a single request,
   k6/Locust for the whole path. Measure p99, not averages.

## 8. Symptom → cause

| Symptom                                                              | Likely cause                                                 | Where to look                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------- |
| Latency of _all_ endpoints spikes together, CPU low                  | blocking call in `async def`                                 | FA-A01–A05; `py-spy dump`                                |
| Only `def` endpoints slow under load                                 | threadpool exhaustion (40 tokens)                            | count sync work; raise tokens or go async                |
| `QueuePool limit ... reached` / timeouts after N concurrent requests | pool too small, or sessions held during slow calls/streams   | `data-sqlalchemy.md` §1                                  |
| Intermittent 502 at the load balancer                                | app keep-alive shorter than LB idle timeout                  | §2                                                       |
| Redirects to `http://`, wrong hosts in `Location`                    | proxy headers not trusted / `root_path` unset                | §2                                                       |
| 422 on JSON posts after upgrading to ≥ 0.132                         | clients not sending `Content-Type: application/json`         | fix clients or `strict_content_type=False` with a waiver |
| 401 instead of 403 after upgrading to ≥ 0.122                        | security classes now answer 401 when credentials are missing | intended; update clients/tests                           |
| Deprecation warnings from uvicorn workers / TestClient               | `uvicorn.workers`, plain `httpx` in tests                    | `uvicorn-worker`, `httpx2`                               |
| Browser reports CORS error on a failing call                         | unhandled 500 has no CORS headers                            | server logs by request id                                |
| Memory grows per worker                                              | per-request caches, unbounded in-memory queues, leaked tasks | `tracemalloc`; recycle as mitigation                     |
| Pods restart during a database incident                              | liveness checks the database                                 | §4                                                       |

## 9. Upgrade cadence (F16)

FastAPI is 0.x: **minor releases carry breaking changes** (the maintainers' own versioning note). Bound
FastAPI to one minor (`fastapi[standard]>=0.141.0,<0.142.0`) or commit a lockfile (FA-V01), let a bot
propose upgrades, and take them one minor at a time with the full suite, the contract diff and the audit
harness green. Do not pin Starlette or Pydantic tightly — FastAPI declares the ranges it supports — but do
gate the lockfile with `pip-audit` so a vulnerable Starlette inside that range cannot ship (FA-V02).
See `upgrade.md`.

## Review questions

1. How many processes serve each container, and who restarts a crashed one?
2. From which addresses are forwarded headers trusted?
3. Do the timeouts nest from the client down to the database, with keep-alive above the LB idle timeout?
4. Does liveness depend on anything but the process?
5. Can you find every log line of one failed request from the `trace_id` a user reports?
6. Which metric would show event-loop blocking before users do?
