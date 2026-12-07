# PCL and the standards it follows

**Last reviewed against the code:** 2026-10-16

> **This document used to open with "Compliance Score: 100%".** That claim is
> withdrawn, for two reasons.
>
> **A percentage is not a measurement.** No tool in this repository computes
> it, so nothing could have refuted it. PCL _implements_ the mechanisms below
> and has tests for them; it holds no certification and runs no conformance
> suite from any of the standards bodies named here.
>
> **The HTTP surface has a launcher.** RFC 7807 responses, the Prometheus
> endpoint, the SLO routes and the health probes all live in `src/http`, and
> `pcl serve http` starts that server (ADR-033; default bind `127.0.0.1:3000`,
> `JWT_SECRET` required unless `NODE_ENV=development`). The SLO, cost and
> profiler routes need the `operator` role; the health probes and `/metrics`
> stay anonymous. The claims below are exercised by the test suite, which is
> what the validation section at the end runs.

## Overview

PCL implements industry-standard practices for error handling, observability
and API design. This document details what is implemented, where it lives and
which test exercises it.

---

## Table of Contents

- [PCL Standards Compliance Guide](#pcl-standards-compliance-guide)
  - [Overview](#overview)
  - [Table of Contents](#table-of-contents)
  - [RFC 7807 - Problem Details for HTTP APIs](#rfc-7807---problem-details-for-http-apis)
    - [Response Format](#response-format)
    - [Field Mapping](#field-mapping)
    - [Error Types](#error-types)
    - [Example: Validation Error](#example-validation-error)
  - [OpenTelemetry Semantic Conventions](#opentelemetry-semantic-conventions)
    - [Metric Names](#metric-names)
    - [Attributes](#attributes)
    - [Usage Example](#usage-example)
    - [Span Names](#span-names)
  - [SLO \& Error Budget Tracking](#slo--error-budget-tracking)
    - [SLO Configuration](#slo-configuration)
    - [Common SLOs](#common-slos)
    - [Recording Results](#recording-results)
    - [SLO Status](#slo-status)
    - [HTTP API Endpoints](#http-api-endpoints)
    - [Response Example](#response-example)
  - [Result Type Pattern](#result-type-pattern)
  - [Circuit Breaker Pattern](#circuit-breaker-pattern)
  - [Kubernetes Health Checks](#kubernetes-health-checks)
  - [Prometheus Metrics](#prometheus-metrics)
  - [W3C Trace Context](#w3c-trace-context)
  - [Compliance Summary](#compliance-summary)
  - [Validation](#validation)
    - [Automated Compliance Checks](#automated-compliance-checks)
  - [References](#references)

---

## RFC 7807 - Problem Details for HTTP APIs

**Standard:** [RFC 7807](https://datatracker.ietf.org/doc/html/rfc7807)
**Status:** implemented in `src/`, exercised by the test suite — not certified

### Response Format

PCL's HTTP error responses now include all RFC 7807 fields:

```json
{
  "success": false,
  "error": {
    // RFC 7807 standard fields
    "type": "/errors/validation",
    "title": "Validation Error",
    "status": 400,
    "detail": "Invalid request data",
    "instance": "/api/v1/artifacts/123",

    // PCL extensions
    "code": "VALIDATION_ERROR",
    "message": "Invalid request data",
    "details": [
      {
        "field": "name",
        "message": "Name is required"
      }
    ],
    "timestamp": "2026-01-23T10:30:45.123Z",
    "traceId": "a1b2c3d4e5f6g7h8",
    "spanId": "i9j0k1l2m3n4"
  }
}
```

### Field Mapping

| RFC 7807 Field | PCL Field   | Purpose                          |
| -------------- | ----------- | -------------------------------- |
| `type`         | `type`      | URI identifying error type       |
| `title`        | `title`     | Short summary                    |
| `status`       | `status`    | HTTP status code                 |
| `detail`       | `detail`    | Specific explanation             |
| `instance`     | `instance`  | Request URI                      |
| -              | `code`      | Machine-readable code            |
| -              | `message`   | Error message (alias for detail) |
| -              | `details`   | Validation errors array          |
| -              | `timestamp` | ISO 8601 timestamp               |
| -              | `traceId`   | OpenTelemetry trace ID           |
| -              | `spanId`    | OpenTelemetry span ID            |

### Error Types

PCL uses URI-based error types:

```
/errors/validation      - Request validation failed
/errors/unauthorized    - Authentication/authorization failed
/errors/not-found      - Resource not found
/errors/conflict       - Resource conflict
/errors/internal       - Internal server error
```

### Example: Validation Error

**Request:**

```bash
POST /api/v1/artifacts
{
  "name": ""  # Empty name
}
```

**Response:**

```json
{
  "success": false,
  "error": {
    "type": "/errors/validation",
    "title": "Validation Error",
    "status": 400,
    "detail": "Invalid request data",
    "instance": "/api/v1/artifacts",
    "code": "VALIDATION_ERROR",
    "message": "Invalid request data",
    "details": [
      {
        "field": "name",
        "message": "Name cannot be empty"
      }
    ],
    "timestamp": "2026-01-23T10:30:45.123Z",
    "traceId": "550e8400e29b41d4a716446655440000",
    "spanId": "00f067aa0ba902b7"
  }
}
```

---

## OpenTelemetry Semantic Conventions

**Standard:** [OpenTelemetry Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/)
**Status:** implemented in `src/`, exercised by the test suite — not certified

### Metric Names

PCL uses OpenTelemetry semantic conventions for AI/LLM metrics:

```typescript
// AI Persona Metrics
ai.persona.activations.total
ai.persona.messages.total
ai.persona.tokens.used{type="input|output"}
ai.persona.response.duration
ai.persona.active

// Gen AI Provider Metrics (Official OpenTelemetry Gen AI conventions)
gen_ai.client.operation.duration
gen_ai.client.token.usage
gen_ai.client.operation.cost
```

### Attributes

Standard attribute names aligned with OpenTelemetry:

```typescript
// Gen AI Provider Attributes
gen_ai.system; // "anthropic", "openai"
gen_ai.request.model; // "claude-3-5-sonnet-20241022"
gen_ai.usage.input_tokens; // Input token count
gen_ai.usage.output_tokens; // Output token count

// AI Persona Attributes
ai.persona.id;
ai.persona.role;
ai.persona.tone;

// Workflow Attributes
workflow.name;
workflow.status;
```

### Usage Example

```typescript
import {
  SemanticMetrics,
  SemanticAttributes,
  createGenAIAttributes,
} from '@pcl/observability';

// Record provider request with semantic conventions
const attributes = createGenAIAttributes({
  system: 'anthropic',
  model: 'claude-3-5-sonnet-20241022',
  operation: 'chat.completion',
  temperature: 0.7,
  maxTokens: 2000,
});

metrics.recordProviderRequest('anthropic', 'claude-3-5-sonnet', 245);
```

### Span Names

```typescript
workflow.execute; // Workflow execution
ai.persona.process; // Persona processing
ai.team.process; // Team collaboration
gen_ai.client.request; // Provider API call
task.execute; // Task execution
```

---

## SLO & Error Budget Tracking

**Standard:** [Google SRE Book - Service Level Objectives](https://sre.google/sre-book/service-level-objectives/)
**Status:** implemented in `src/`, exercised by the test suite — not certified

### SLO Configuration

```typescript
import { getSLORegistry, CommonSLOs } from '@pcl/observability';

const registry = getSLORegistry();

// Register an SLO
registry.register({
  name: 'api-availability',
  target: 0.999, // 99.9% success rate
  windowSeconds: 30 * 24 * 60 * 60, // 30-day rolling window
  description: '99.9% API availability over 30 days',
});
```

### Common SLOs

PCL provides predefined SLOs:

```typescript
// 99.9% availability (allows 0.1% errors)
CommonSLOs.HIGH_AVAILABILITY;

// 99.5% availability (allows 0.5% errors)
CommonSLOs.STANDARD_AVAILABILITY;

// 99% availability (allows 1% errors)
CommonSLOs.BASIC_AVAILABILITY;

// 95% success rate for AI operations
CommonSLOs.AI_OPERATION_SUCCESS;
```

### Recording Results

```typescript
const tracker = registry.get('api-availability');

// Record successful request
tracker.recordSuccess();

// Record failed request
tracker.recordFailure();

// Or record explicitly
tracker.record(success);
```

### SLO Status

```typescript
const status = tracker.getStatus();

console.log({
  name: status.name,
  target: status.target, // 0.999
  current: status.current, // 0.9995 (current success rate)
  errorBudget: {
    total: status.errorBudget.total, // 100 allowed errors
    consumed: status.errorBudget.consumed, // 50 errors consumed
    remaining: status.errorBudget.remaining, // 50 errors remaining
    consumedPercent: status.errorBudget.consumedPercent, // 50%
  },
  healthy: status.healthy, // true
});
```

### HTTP API Endpoints

```bash
# Get all SLO statuses
GET /api/v1/slo

# Get specific SLO
GET /api/v1/slo/api-availability

# Register new SLO
POST /api/v1/slo
{
  "name": "custom-slo",
  "target": 0.995,
  "windowSeconds": 86400
}

# Record request result
POST /api/v1/slo/api-availability/record
{
  "success": true
}

# Get common presets
GET /api/v1/slo/presets/common
```

### Response Example

```json
{
  "success": true,
  "data": {
    "name": "api-availability",
    "target": 0.999,
    "current": 0.9995,
    "errorBudget": {
      "total": 100,
      "consumed": 50,
      "remaining": 50,
      "consumedPercent": 50
    },
    "window": {
      "seconds": 2592000,
      "startTime": "2026-01-01T00:00:00.000Z",
      "endTime": "2026-01-23T10:30:45.123Z"
    },
    "metrics": {
      "totalRequests": 100000,
      "successfulRequests": 99950,
      "failedRequests": 50
    },
    "healthy": true
  }
}
```

---

## Result Type Pattern

**Standard:** Rust Result<T, E> pattern
**Status:** implemented in `src/`, exercised by the test suite — not certified

PCL uses Result types for fallible operations:

```typescript
type Result<T, E = PCLError> = { ok: true; value: T } | { ok: false; error: E };
```

**Example:**

```typescript
const result = await workflow.execute(input);

if (result.ok) {
  console.log('Success:', result.value);
} else {
  console.error('Error:', result.error);
}
```

---

## Circuit Breaker Pattern

**Standard:** Netflix Hystrix / Resilience4j
**Status:** implemented in `src/`, exercised by the test suite — not certified

PCL implements full circuit breaker pattern in provider health monitoring:

**States:**

- **Closed**: Normal operation
- **Open**: Fast-fail mode
- **Half-Open**: Testing recovery

**Configuration:**

```typescript
const monitor = new ProviderHealthMonitor('anthropic', {
  failureThreshold: 5, // Open after 5 failures
  recoveryTimeout: 30000, // Wait 30s before half-open
  successThreshold: 2, // Close after 2 successes
});
```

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

**Example Metrics:**

```
ai_persona_activations_total
ai_persona_response_duration_seconds
gen_ai_client_token_usage{type="input"}
```

---

## W3C Trace Context

**Standard:** [W3C Trace Context](https://www.w3.org/TR/trace-context/)
**Status:** implemented in `src/`, exercised by the test suite — not certified (via OpenTelemetry)

PCL uses OpenTelemetry which implements W3C Trace Context:

**HTTP Headers:**

```
traceparent: 00-550e8400e29b41d4a716446655440000-00f067aa0ba902b7-01
tracestate: pcl=t61rcWkgMzE
```

**Automatic Propagation:**

- HTTP requests
- Workflow → Persona → Provider
- Async operations

---

## Summary — what is implemented, and where

A percentage used to stand here. It is replaced by the two things a reader can
act on: the file that implements the mechanism, and the test that exercises it.

| Standard                           | Implemented in                                                                        | Exercised by                                        | Reachable without a launcher?             |
| ---------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------- |
| RFC 7807 problem details           | `src/http/middleware/error-handler.ts`, `src/http/types/response.ts`                  | `tests/http/middleware/error-handler.test.ts`       | no — HTTP only                            |
| OpenTelemetry semantic conventions | `src/observability/`                                                                  | `tests/observability/semantic-conventions.test.ts`  | yes, as a library                         |
| SLO and error budget               | `src/observability/slo.ts`                                                            | `tests/observability/slo.test.ts`                   | the computation yes; the `/slo` routes no |
| `Result<T, E>`                     | `src/types/index.ts`, used across the compiler and runtime                            | the whole suite                                     | yes                                       |
| Circuit breaker                    | `src/runtime/providers/health.ts`                                                     | `tests/runtime/providers/`                          | yes, as a library                         |
| Liveness and readiness probes      | `src/http/routes/health.ts`                                                           | `tests/observability/health.test.ts`                | no — HTTP only                            |
| Prometheus metric naming           | `src/observability/metrics.ts`, `src/http/routes/metrics.ts`                          | `tests/observability/metrics.test.ts`               | the naming yes; the endpoint no           |
| W3C Trace Context                  | **none of PCL's own** — provided by the OpenTelemetry SDK when the host configures it | `tests/observability/tracing.test.ts` (correlation) | depends on the host                       |

Two honest qualifications, both of which the percentage hid:

- **Nothing here is certified.** No conformance suite from any of these
  standards bodies is run against PCL.
- **The last row is not PCL's work.** `traceparent` propagation comes from the
  OpenTelemetry SDK a host installs and configures. Counting it as a PCL
  feature was the clearest case of the score flattering itself.

---

## How to check these claims

The commands that used to be here were `curl http://localhost:3000/...`, written
when no command started that server. `pcl serve http` does now; the suite below
is still the check that is exact about each claim, because it asserts the shapes
rather than eyeballing a response:

```bash
npx vitest run tests/http/middleware/error-handler.test.ts  # RFC 7807 shape
npx vitest run tests/observability/metrics.test.ts          # Prometheus metrics
npx vitest run tests/observability/semantic-conventions.test.ts
npx vitest run tests/observability/slo.test.ts              # SLO + error budget
npx vitest run tests/observability/health.test.ts           # health probes
npx vitest run tests/observability/tracing.test.ts          # trace correlation
```

A reader who wants to query a live server needs a launcher, which is open
work — not a step missing from this page.

---

## References

- [RFC 7807 - Problem Details for HTTP APIs](https://datatracker.ietf.org/doc/html/rfc7807)
- [OpenTelemetry Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/)
- [Google SRE Book - SLOs](https://sre.google/sre-book/service-level-objectives/)
- [Prometheus Best Practices](https://prometheus.io/docs/practices/naming/)
- [W3C Trace Context](https://www.w3.org/TR/trace-context/)
- [Kubernetes Probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)

---

**Questions or Issues?**
Report at: <https://github.com/personalayer/pcl/issues>
