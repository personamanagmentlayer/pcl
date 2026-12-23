# PCL and the standards it follows

**Last reviewed against the code:** 2026-12-20

This page is for an assessor. For each engineering standard the codebase
follows, it says what is implemented, the file that implements it, the test
that exercises it, and where it stops. How to _use_ each signal — configuring
telemetry, registering an SLO, scraping metrics — is in the
[Observability guide](OBSERVABILITY.md). The governance mechanisms PCL offers
an assessor (access rules, the lock, contracts, gates, the event stream) are
listed in [Standards and compliance](FEATURES.md#standards-and-compliance).

**Nothing here is certified**, and no conformance suite from any of the
standards bodies named here is run against PCL. This page used to open with
"Compliance Score: 100%"; that claim is withdrawn — no tool computed it, so
nothing could refute it.

The HTTP surface (problem documents, `/metrics`, the SLO routes, the health
probes) lives in `src/http` and is started by `pcl serve http` (ADR-033;
default bind `127.0.0.1:3000`, `JWT_SECRET` required unless
`NODE_ENV=development`). The SLO, cost and profiler routes need the
`operator` role; the health probes and `/metrics` stay anonymous.

## Contents

- [RFC 7807 - Problem Details for HTTP APIs](#rfc-7807---problem-details-for-http-apis)
- [OpenTelemetry Semantic Conventions](#opentelemetry-semantic-conventions)
- [SLO & Error Budget Tracking](#slo--error-budget-tracking)
- [Result Type Pattern](#result-type-pattern)
- [Circuit Breaker Pattern](#circuit-breaker-pattern)
- [Kubernetes Health Checks](#kubernetes-health-checks)
- [Prometheus Metrics](#prometheus-metrics)
- [W3C Trace Context](#w3c-trace-context)
- [Summary — what is implemented, and where](#summary--what-is-implemented-and-where)
- [How to check these claims](#how-to-check-these-claims)

---

## RFC 7807 - Problem Details for HTTP APIs

**Standard:** [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) (obsoletes [RFC 7807](https://datatracker.ietf.org/doc/html/rfc7807))
**Status:** implemented in `src/`, exercised by the test suite — not certified

### Response Format

Every HTTP error the server answers — route refusals, validation, rate
limits, unknown routes, unhandled exceptions — is one problem document, built
by `sendProblem` (`src/http/utils/response.ts`), with
`Content-Type: application/problem+json`:

```json
{
  "type": "/errors/validation-error",
  "title": "Bad Request",
  "status": 400,
  "detail": "Invalid request data",
  "instance": "/api/v1/artifacts",
  "traceId": "550e8400e29b41d4a716446655440000",
  "spanId": "00f067aa0ba902b7",
  "success": false,
  "error": {
    "type": "/errors/validation-error",
    "title": "Bad Request",
    "status": 400,
    "detail": "Invalid request data",
    "instance": "/api/v1/artifacts",
    "traceId": "550e8400e29b41d4a716446655440000",
    "spanId": "00f067aa0ba902b7",
    "code": "VALIDATION_ERROR",
    "message": "Invalid request data",
    "details": [{ "field": "name", "message": "Name cannot be empty" }],
    "timestamp": "2026-01-23T10:30:45.123Z"
  }
}
```

The problem members are at the top level, as the RFC requires. `success` and
`error` are extension members (RFC 9457 §3.2), kept for clients that read
`error.code`; `error` repeats the problem members beside the PCL fields.

### Field Mapping

| Member              | Meaning                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `type`              | `/errors/<code>`, the code lower-cased with `_` → `-` (`NOT_FOUND` → `/errors/not-found`) |
| `title`             | The HTTP reason phrase of `status` (`Not Found`, `Too Many Requests`, …)                  |
| `status`            | The HTTP status code                                                                      |
| `detail`            | A fixed sentence for this occurrence — never an exception's message on a hardened server  |
| `instance`          | The request path, without its query string                                                |
| `traceId`, `spanId` | The active OpenTelemetry span; absent when tracing is off                                 |
| `error.code`        | Machine-readable code (`VALIDATION_ERROR`, `SLO_NOT_FOUND`, …)                            |
| `error.message`     | Same as `detail`                                                                          |
| `error.details`     | Field-level validation errors, when there are any                                         |
| `error.timestamp`   | ISO 8601                                                                                  |

---

## OpenTelemetry Semantic Conventions

**Standard:** [OpenTelemetry Semantic Conventions for Generative AI](https://opentelemetry.io/docs/specs/semconv/gen-ai/)
**Status:** partial — the spans `traceWorkflows` records use the GenAI attribute names below; the `pcl_*` metrics are PCL's own names, not GenAI metric conventions. Not certified.

### Span attributes (`traceWorkflows`)

`traceWorkflows(runtime)` (`src/observability/workflow-tracing.ts`) records one
span per workflow run and one per step. A persona step is named
`invoke_agent <persona>` and carries:

```text
gen_ai.operation.name                       "invoke_agent"
gen_ai.agent.name                           the persona
gen_ai.provider.name                        the provider that answered
gen_ai.response.model                       the model it reported
gen_ai.usage.input_tokens                   summed over the step
gen_ai.usage.output_tokens
gen_ai.usage.cache_read.input_tokens
gen_ai.usage.cache_creation.input_tokens
error.type                                  the error code of a failed step
```

PCL-specific attributes are namespaced `pcl.*` (`pcl.workflow.name`,
`pcl.step.type`, `pcl.gate.*`, …). No content is recorded unless
`captureContent` is set, and then it is redacted and truncated.

### Metrics

The metric names are PCL's (`pcl_persona_*`, `pcl_workflow_*`,
`pcl_provider_*`, …), listed in [OBSERVABILITY.md](OBSERVABILITY.md#available-metrics).
They do not implement `gen_ai.client.token.usage` or
`gen_ai.client.operation.duration`.

---

## SLO & Error Budget Tracking

**Standard:** [Google SRE Book - Service Level Objectives](https://sre.google/sre-book/service-level-objectives/)
**Status:** implemented in `src/`, exercised by the test suite — not certified

An SLO is a target success rate over a rolling window (`target`,
`windowSeconds`); its error budget is the number of failures the target
allows in the window, reported as `total`, `consumed`, `remaining` and
`consumedPercent`; `healthy` holds while the success rate meets the target
and the budget is not exceeded. Four presets ship as
`CommonSLOs` (99.9 %, 99.5 % and 99 % availability; 95 % AI-operation
success). The tracker counts what the host records — `recordSuccess()`,
`recordFailure()` — and nothing else: PCL does not feed an SLO from its own
runs unless the host does.

Registering, recording and reading an SLO, from the library or over
`/api/v1/slo` (operator role), is shown in
[Observability → SLO & Error Budget Tracking](OBSERVABILITY.md#slo--error-budget-tracking).

---

## Result Type Pattern

**Standard:** Rust Result<T, E> pattern
**Status:** implemented in `src/`, exercised by the test suite — not certified

PCL uses Result types for fallible operations:

```typescript
type Result<T, E = PCLError> = { ok: true; value: T } | { ok: false; error: E };
```

**Example** — `Runtime.runWorkflow` returns one:

```typescript
const result = await runtime.runWorkflow(
  'Answer',
  'How do I learn TypeScript?'
);

if (result.ok) {
  console.log('Success:', result.value);
} else {
  console.error('Error:', result.error.message);
}
```

`parse()` and `analyze()` return a `Result` too, and it is `ok: true` even
when the source has errors: the diagnostics are in `value.errors`. `ok`
means the call ran, not that the program is valid.

---

## Circuit Breaker Pattern

**Standard:** Netflix Hystrix / Resilience4j
**Status:** implemented in `src/`, exercised by the test suite — not certified

Every provider registered on a `ProviderRegistry` gets a health monitor
(`ProviderHealthMonitor`, `src/runtime/providers/health.ts`) with a circuit
breaker:

- **Closed**: normal operation
- **Open**: fast-fail, after `failureThreshold` consecutive failures (3)
- **Half-Open**: after `recoveryTimeout` (30 s), probing recovery; closed again
  after `successThreshold` successes (2)

The thresholds are the defaults shown; `ProviderRegistry.register` takes no
circuit option (its only option is `rateLimiter`), so a host does not tune
them from the public API. The monitor's state is read with
`registry.getHealthMonitor(name)?.getStats()` — see the
[providers guide](providers/README.md). A health probe is a real, billed
generation call, recorded on the registry's cost tracker.

---

## Kubernetes Health Checks

**Standard:** Kubernetes Probe Conventions
**Status:** implemented in `src/`, exercised by the test suite — not certified

**Liveness Probe:**

```yaml
livenessProbe:
  httpGet:
    path: /api/v1/health/liveness
    port: 3000
  initialDelaySeconds: 10
  periodSeconds: 30
```

**Readiness Probe:**

```yaml
readinessProbe:
  httpGet:
    path: /api/v1/health/readiness
    port: 3000
  initialDelaySeconds: 5
  periodSeconds: 10
```

---

## Prometheus Metrics

**Standard:** [Prometheus Naming Conventions](https://prometheus.io/docs/practices/naming/)
**Status:** implemented in `src/`, exercised by the test suite — not certified

**Conventions:**

- ✅ Use snake_case
- ✅ Suffix counters with `_total`
- ✅ Use base units (seconds, bytes)
- ✅ Prefix with application name

**Example metrics** (the full list is in
[Observability → Available Metrics](OBSERVABILITY.md#available-metrics)):

```
pcl_persona_activations_total{persona_id}
pcl_persona_response_duration_seconds{persona_id}
pcl_provider_tokens_total{provider, model, type}
```

Labels carry declared names, never instance ids or content, so the number of
series is bounded by the program, not by traffic.

---

## W3C Trace Context

**Standard:** [W3C Trace Context](https://www.w3.org/TR/trace-context/)
**Status:** implemented in `src/`, exercised by the test suite — not certified (via OpenTelemetry)

PCL uses OpenTelemetry which implements W3C Trace Context:

The header format is the standard one
(`traceparent: 00-<trace-id>-<span-id>-<flags>`). What propagates, and over
which hops, is whatever the OpenTelemetry SDK the host installs is configured
to instrument — see the summary below.

---

## Summary — what is implemented, and where

A percentage used to stand here. It is replaced by the two things a reader can
act on: the file that implements the mechanism, and the test that exercises it.

| Standard                            | Implemented in                                                                        | Exercised by                                        | Reachable without a launcher?             |
| ----------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------- |
| RFC 7807 problem details            | `src/http/middleware/error-handler.ts`, `src/http/types/response.ts`                  | `tests/http/middleware/error-handler.test.ts`       | no — HTTP only                            |
| OpenTelemetry GenAI span attributes | `src/observability/workflow-tracing.ts`                                               | `tests/observability/workflow-tracing.test.ts`      | yes, as a library                         |
| SLO and error budget                | `src/observability/slo.ts`                                                            | `tests/observability/slo.test.ts`                   | the computation yes; the `/slo` routes no |
| `Result<T, E>`                      | `src/types/index.ts`, used across the compiler and runtime                            | the whole suite                                     | yes                                       |
| Circuit breaker                     | `src/runtime/providers/health.ts`                                                     | `tests/runtime/providers/`                          | yes, as a library                         |
| Liveness and readiness probes       | `src/http/routes/health.ts`                                                           | `tests/observability/health.test.ts`                | no — HTTP only                            |
| Prometheus metric naming            | `src/observability/metrics.ts`, `src/http/routes/metrics.ts`                          | `tests/observability/metrics.test.ts`               | the naming yes; the endpoint no           |
| W3C Trace Context                   | **none of PCL's own** — provided by the OpenTelemetry SDK when the host configures it | `tests/observability/tracing.test.ts` (correlation) | depends on the host                       |

Two honest qualifications, both of which the percentage hid:

- **Nothing here is certified.** No conformance suite from any of these
  standards bodies is run against PCL.
- **The last row is not PCL's work.** `traceparent` propagation comes from the
  OpenTelemetry SDK a host installs and configures. Counting it as a PCL
  feature was the clearest case of the score flattering itself.

---

## How to check these claims

The suite below is the check that is exact about each claim, because it
asserts the shapes rather than eyeballing a response (all passed on
2026-12-20):

```bash
npx vitest run tests/http/middleware/error-handler.test.ts  # RFC 7807 shape
npx vitest run tests/observability/metrics.test.ts          # Prometheus metrics
npx vitest run tests/observability/workflow-tracing.test.ts
npx vitest run tests/observability/slo.test.ts              # SLO + error budget
npx vitest run tests/observability/health.test.ts           # health probes
npx vitest run tests/observability/tracing.test.ts          # trace correlation
```

To look at a live server instead, start `pcl serve http` and request
`/api/v1/health/liveness` or `/api/v1/metrics`; the routes that need the
`operator` role are described in [Observability](OBSERVABILITY.md#http-api-reference).

---

## References

- [RFC 7807 - Problem Details for HTTP APIs](https://datatracker.ietf.org/doc/html/rfc7807)
- [OpenTelemetry Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/)
- [Google SRE Book - SLOs](https://sre.google/sre-book/service-level-objectives/)
- [Prometheus Best Practices](https://prometheus.io/docs/practices/naming/)
- [W3C Trace Context](https://www.w3.org/TR/trace-context/)
- [Kubernetes Probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
