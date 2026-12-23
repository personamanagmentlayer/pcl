# PCL Observability Guide

**Last structural review:** 2026-12-20

---

## Table of Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [OpenTelemetry Integration](#opentelemetry-integration)
4. [Metrics Collection](#metrics-collection)
5. [Distributed Tracing](#distributed-tracing)
6. [Structured Logging](#structured-logging)
7. [Health Checks](#health-checks)
8. [Performance Profiling](#performance-profiling)
9. [Cost Tracking](#cost-tracking)
10. [HTTP API Reference](#http-api-reference)
11. [SLO & Error Budget Tracking](#slo--error-budget-tracking)
12. [Grafana Dashboards](#grafana-dashboards)
13. [Standards](#standards)
14. [Best Practices](#best-practices)

---

## Overview

This guide shows how to use the signals `@pcl/sdk/observability` and
`pcl serve http` produce: OpenTelemetry metrics and traces, structured logs,
health probes, the profiler, cost tracking and SLOs. Metrics are exposed in
the Prometheus format and spans are exported over OTLP/HTTP, so a Prometheus
server, Jaeger, Tempo or an OpenTelemetry Collector can ingest them; the
Grafana panels below are PromQL examples, not a shipped dashboard. Nothing on
this page was run against a live Prometheus, Jaeger or Grafana from this
repository.

Which standard each mechanism follows, the file that implements it and the
test that exercises it are in [PCL and the standards it follows](STANDARDS-COMPLIANCE.md).
What a run emits as events — the content-free stream every governed decision
is reported on — is in the [Event System guide](guides/EVENT-SYSTEM.md).

### Features

- **OpenTelemetry** - metrics and traces, each signal off unless configured
- **Prometheus metrics** - the `pcl_*` families listed under [Available Metrics](#available-metrics)
- **Workflow tracing** - one span per run and per step (`traceWorkflows`)
- **Structured logging** - context-aware logging with trace correlation
- **Health checks** - liveness, readiness and component health
- **Performance profiling** - CPU, memory and runtime statistics over HTTP
- **Cost tracking** - spend per provider and model, for priced calls

---

## Quick Start

### Installation

Observability dependencies are included by default. `@pcl/sdk` is not on npm
yet — see [Installation](INSTALLATION.md) for the from-source steps. Once
published:

```bash
npm install @pcl/sdk
```

### Basic Setup

```typescript
import { initTelemetry } from '@pcl/sdk/observability';

// Initialize telemetry
initTelemetry({
  serviceName: 'my-pcl-app',
  environment: 'production',
  enableTracing: true,
  enableMetrics: true,
  exporters: {
    prometheus: {
      port: 9464,
      endpoint: '/metrics',
    },
  },
});
```

### Verify Setup

```bash
# Check Prometheus metrics
curl http://localhost:9464/metrics

# Check that the HTTP server is alive (anonymous)
curl http://localhost:3000/api/v1/health/liveness
```

---

## OpenTelemetry Integration

### Configuration

```typescript
import { initTelemetry, TelemetryConfig } from '@pcl/sdk/observability';

const config: TelemetryConfig = {
  serviceName: 'pcl-runtime',
  serviceVersion: '1.0.0',
  environment: 'production',
  enableTracing: true,
  enableMetrics: true,
  // Spans are exported over OTLP/HTTP (protobuf). Jaeger, Tempo and any
  // OpenTelemetry Collector ingest it; there is no Jaeger-native exporter.
  tracing: {
    enabled: true,
    endpoint: 'http://localhost:4318/v1/traces',
  },
  samplingRatio: 0.25, // keep 25% of root traces; children follow their parent
  exporters: {
    prometheus: {
      port: 9464,
      endpoint: '/metrics',
      host: '0.0.0.0',
    },
    console: {
      enabled: true, // OpenTelemetry's own diagnostics on the console
      logLevel: 'info',
    },
  },
};

initTelemetry(config);
```

### Shutdown

```typescript
import { shutdown } from '@pcl/sdk/observability';

// Graceful shutdown
await shutdown();
```

### What each signal does when it is off

Every signal is configured explicitly: a signal that is off has no reader, no
processor and sends nothing. Metrics off means no `/v1/metrics` request and
no listener; tracing off means no span processor; OpenTelemetry logs are never
exported. A configuration `initTelemetry` cannot honour — a `samplingRatio`
outside `[0, 1]`, a non-http(s) or credential-carrying traces URL, an unknown
log level, `metrics.port` and `exporters.prometheus.port` that disagree —
throws `TelemetryConfigurationError` before anything starts.

### Configuration options

| Option                              | Effect                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enableMetrics` / `metrics.enabled` | Prometheus listener on `exporters.prometheus` (`host` default `127.0.0.1`, `port` default `9464`)                                                            |
| `metrics.port`                      | Same as `exporters.prometheus.port`; both given must agree                                                                                                   |
| `enableTracing` / `tracing.enabled` | Auto-instrumentation and OTLP span export                                                                                                                    |
| `tracing.endpoint`                  | OTLP/HTTP traces URL. Unset: `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, then `OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/traces`, then `http://localhost:4318/v1/traces` |
| `samplingRatio`                     | Parent-based ratio sampler; unset leaves `OTEL_TRACES_SAMPLER` in charge (always-on by default)                                                              |
| `logging` / `exporters.console`     | OpenTelemetry diagnostics on the console at `level`; `logging.level` also sets the default `getLogger()` level                                               |

`telemetryTracesEndpoint()` returns the URL spans are actually sent to.

### Environment variables of `pcl serve http`

```bash
TELEMETRY_ENABLED=true             # false: no telemetry at all
METRICS_ENABLED=true               # false: no listener, nothing exported
METRICS_HOST=127.0.0.1
METRICS_PORT=9464
TRACING_ENABLED=false
TRACING_ENDPOINT=http://localhost:4318/v1/traces   # OTLP/HTTP
TRACING_SAMPLING_RATIO=1
LOGGING_ENABLED=true
LOG_LEVEL=info                     # debug | info | warn | error
```

`JAEGER_ENDPOINT` is no longer read: a server that finds it set refuses to
start and names `TRACING_ENDPOINT` as the fix, rather than sending the spans
somewhere other than where the operator believes.

### Tracing and metering a command (`pcl run`)

The CLI reads `TELEMETRY_ENABLED`, `TRACING_ENABLED`, `TRACING_ENDPOINT`,
`TRACING_SAMPLING_RATIO` and `LOG_LEVEL` the same way. Its metrics are
**pushed** over OTLP/HTTP — never a Prometheus listener, which nothing would
scrape during a command that lasts seconds and whose port would collide with a
running `pcl serve http`. Both are opt-in, and both are flushed before the
process exits:

```bash
TELEMETRY_ENABLED=true \
  TRACING_ENABLED=true TRACING_ENDPOINT=http://localhost:4318/v1/traces \
  METRICS_ENABLED=true METRICS_ENDPOINT=http://localhost:4318/v1/metrics \
  pcl run flow.pcl --input "hi"
```

`METRICS_ENDPOINT` unset: `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, then
`OTEL_EXPORTER_OTLP_ENDPOINT` + `/v1/metrics`, then
`http://localhost:4318/v1/metrics`. In code, the same push is
`metrics: { enabled: true, exporter: 'otlp', endpoint, exportIntervalMs }`;
`metricsExporterStatus()` then reports `{ state: 'pushing', endpoint }`.

---

## Metrics Collection

### Available Metrics

Every family below is fed from what actually runs (see [Recording Metrics](#recording-metrics)).
Labels carry declared names, never instance ids or content: `persona_id` is
the persona's declared name (a parameterised instance's key), `team_id` the
team's, so the number of series is bounded by the program, not by traffic.
Every `_seconds` histogram uses second-scaled buckets — `0.005, 0.01, 0.025,
0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300` (`SECONDS_BUCKETS`).

#### Persona Metrics

```
pcl_persona_activations_total{persona_id}
pcl_persona_messages_total{persona_id}
pcl_persona_tokens_used_total{persona_id}
pcl_persona_response_duration_seconds{persona_id}
pcl_active_personas{persona_id}
pcl_persona_escalations_total{persona_id, target, outcome}
```

`pcl_persona_escalations_total` counts each `on_low_confidence: escalate(…)`
decision: `outcome` is `escalated` (the answer was replaced by `target`'s) or
`not-measured` (no measured confidence, so nothing could be decided).

#### Team Metrics

```
pcl_team_merges_total{team_id, merge_mode}
pcl_team_response_duration_seconds{team_id, merge_mode}
pcl_active_teams{team_id}
```

#### Workflow Metrics

```
pcl_workflow_executions_total{workflow_name, status}   # status: completed | failed | cancelled | skipped
pcl_workflow_duration_seconds{workflow_name, status}
pcl_workflow_steps_total{workflow_name, step_name}
pcl_active_workflows{workflow_name}
```

#### Provider Metrics

```
pcl_provider_requests_total{provider, model}
pcl_provider_errors_total{provider, error_type}      # error_type: exception | finish-error
pcl_provider_latency_seconds{provider, model}
pcl_provider_tokens_total{provider, model, type}     # type: input | output
pcl_provider_cost_usd{provider, model}               # priced calls only: an unpriced call adds nothing
```

#### Scheduler Metrics

```
pcl_scheduler_queued{priority}
pcl_scheduler_running{priority}
pcl_scheduler_completed_total{priority}
pcl_scheduler_failed_total{priority}
pcl_scheduler_wait_time_seconds{priority}
pcl_scheduler_execution_time_seconds{priority}
```

### Recording Metrics

The instruments are fed from event streams, not from calls sprinkled through
the runtime:

| Source                             | Bridge                              | Feeds                                                                                                                                                       |
| ---------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a `Runtime` (or workflow executor) | `recordRuntimeMetrics(runtime)`     | `pcl_persona_*`, `pcl_active_personas`, `pcl_team_*`, `pcl_workflow_*`, `pcl_provider_requests_total`, `_latency_seconds`, `_tokens_total`, `_errors_total` |
| a `CostTrackerRegistry`            | `recordCostMetrics(registry)`       | `pcl_provider_cost_usd`                                                                                                                                     |
| a `TaskScheduler`                  | `recordSchedulerMetrics(scheduler)` | `pcl_scheduler_*`                                                                                                                                           |

`pcl run` subscribes `recordRuntimeMetrics` and `traceWorkflows` to the
runtime of each run, and releases them when the run ends. `pcl serve http --program` also builds one `TaskScheduler` (`--max-concurrent-provider-calls`, 16 by default) that every request's provider calls wait on, and bridges it with `recordSchedulerMetrics`, so `pcl_scheduler_*` describes that queue. `pcl serve http` wires the first two itself: each request of the execution
route subscribes its runtime before the program is loaded and unsubscribes it
when the request ends, taking off the active gauges whatever that runtime left
on them. It also traces the runtime (`traceWorkflows`). A host embedding the
runtime calls them:

```typescript
import {
  initTelemetry,
  recordRuntimeMetrics,
  traceWorkflows,
} from '@pcl/sdk/observability';

initTelemetry({
  serviceName: 'my-app',
  environment: 'production',
  enableMetrics: true,
});

const runtime = createRuntime();
const stopMetrics = recordRuntimeMetrics(runtime);
const stopTracing = traceWorkflows(runtime);
// … later
stopMetrics();
stopTracing();
```

A subscription made before `initTelemetry` still records: the default
collector is rebuilt when the registered meter provider changes.

### Prometheus Scraping

Configure Prometheus to scrape PCL metrics:

```yaml
# prometheus.yml
scrape_configs:
  - job_name: 'pcl-runtime'
    static_configs:
      - targets: ['localhost:9464']
    scrape_interval: 15s
```

---

## Distributed Tracing

### Automatic Instrumentation

HTTP requests are automatically instrumented when telemetry is enabled.
Runtime spans — workflow runs, steps, every persona answer and team merge —
come from `traceWorkflows` (see
[Governed Execution → Tracing](guides/GOVERNED-EXECUTION.md#tracing)), which
`pcl run` and `pcl serve http` subscribe themselves. A provider request has no
span of its own: its provider, model and token usage are attributes of the
persona's `invoke_agent` span.

### Manual Instrumentation

```typescript
import { getTracingInstrumentation } from '@pcl/sdk/observability';

const tracing = getTracingInstrumentation();

// Create workflow span
const workflowSpan = tracing.createWorkflowSpan({
  workflowName: 'data-pipeline',
  input: { query: 'analyze trends' },
});

try {
  // Create nested persona span
  const personaSpan = tracing.createPersonaSpan({
    personaId: 'analyst',
    role: 'data-analyst',
    parent: workflowSpan,
  });

  // Add events
  tracing.addSpanEvent(personaSpan, 'processing.started');

  // Your logic here

  tracing.setSpanOK(personaSpan);
  tracing.endSpan(personaSpan);

  tracing.setSpanOK(workflowSpan);
} catch (error) {
  tracing.setSpanError(workflowSpan, error);
  throw error;
} finally {
  tracing.endSpan(workflowSpan);
}
```

### Using Span Helpers

```typescript
// Async function with span
await tracing.withSpan('database-query', async (span) => {
  tracing.setSpanAttributes(span, {
    'db.system': 'postgresql',
    'db.statement': 'SELECT * FROM users',
  });

  const result = await db.query('SELECT * FROM users');
  return result;
});

// Sync function with span
const result = tracing.withSpanSync('calculation', (span) => {
  tracing.setSpanAttributes(span, { 'calc.type': 'aggregate' });
  return performCalculation();
});
```

### Jaeger Setup

Jaeger ingests OTLP natively; PCL exports to it over OTLP/HTTP:

```bash
# Run Jaeger all-in-one, OTLP/HTTP on 4318
docker run -d --name jaeger \
  -p 16686:16686 \
  -p 4318:4318 \
  jaegertracing/all-in-one:latest

TRACING_ENABLED=true TRACING_ENDPOINT=http://localhost:4318/v1/traces pcl serve http …

# View traces at http://localhost:16686
```

Workflow runs and their steps are spans once the runtime is traced
(`traceWorkflows`); the execution route of `pcl serve http` does it for
every request.

---

## Structured Logging

### Basic Usage

```typescript
import { getLogger } from '@pcl/sdk/observability';

const logger = getLogger({ component: 'workflow-executor' });

logger.info('Workflow started', { workflowName: 'analysis' });
logger.warn('High memory usage detected', { heapUsed: 95 });
logger.error('Provider request failed', new Error('Timeout'), {
  provider: 'anthropic',
  model: 'claude-3-5-sonnet',
});
```

### Child Loggers

```typescript
const baseLogger = getLogger({ service: 'pcl-runtime' });
const workflowLogger = baseLogger.child({ workflow: 'analysis-pipeline' });

workflowLogger.info('Step 1 complete'); // Includes workflow context
```

### Log Levels

```typescript
import { createLogger } from '@pcl/sdk/observability';

const logger = createLogger({
  minLevel: 'warn', // Only log warn and error
  includeTrace: true, // Include trace IDs
});

logger.setLevel('debug'); // Change level at runtime
```

### Log Output Format

```json
{
  "timestamp": "2026-01-23T10:30:45.123Z",
  "level": "info",
  "message": "Workflow completed",
  "context": {
    "component": "workflow-executor",
    "workflow": "analysis-pipeline"
  },
  "metadata": {
    "duration": 5230,
    "status": "success"
  },
  "traceId": "a1b2c3d4e5f6g7h8",
  "spanId": "i9j0k1l2m3n4"
}
```

---

## Health Checks

### Endpoints

#### Liveness Probe

```bash
GET /api/v1/health/liveness
# Returns 200 if service is alive
```

#### Readiness Probe

```bash
GET /api/v1/health/readiness
# Returns 200 if service is ready to accept traffic
```

#### Detailed Status

```bash
GET /api/v1/health/status
# Returns detailed component health
```

### Response Format

```json
{
  "success": true,
  "data": {
    "status": "healthy",
    "timestamp": "2026-01-23T10:30:45.123Z",
    "uptime": 3600,
    "version": "1.0.0",
    "components": {
      "runtime": {
        "status": "healthy",
        "metadata": {
          "heapUsedPercent": 45,
          "heapUsed": 123456789,
          "heapTotal": 274877906
        }
      },
      "eventLoop": {
        "status": "healthy",
        "metadata": {
          "lagMs": 2
        }
      }
    }
  }
}
```

### Registering Custom Health Checks

```typescript
import { getHealthAggregator } from '@pcl/sdk/observability';

const health = getHealthAggregator();

health.registerCheck('database', async () => {
  try {
    await db.ping();
    return { status: 'healthy' };
  } catch (error) {
    return {
      status: 'unhealthy',
      message: `Database connection failed: ${error.message}`,
    };
  }
});

health.registerCheck('cache', async () => {
  const latency = await cache.ping();
  return {
    status: latency < 100 ? 'healthy' : 'degraded',
    metadata: { latencyMs: latency },
  };
});
```

### Kubernetes Integration

```yaml
# Deployment configuration
apiVersion: v1
kind: Pod
spec:
  containers:
    - name: pcl-runtime
      livenessProbe:
        httpGet:
          path: /api/v1/health/liveness
          port: 3000
        initialDelaySeconds: 10
        periodSeconds: 30

      readinessProbe:
        httpGet:
          path: /api/v1/health/readiness
          port: 3000
        initialDelaySeconds: 5
        periodSeconds: 10
```

---

## Performance Profiling

### Endpoints

#### Start Profiling

```bash
POST /api/v1/profiler/start
```

#### Stop Profiling

```bash
POST /api/v1/profiler/stop
# Returns profile data
```

#### Memory Snapshot

```bash
GET /api/v1/profiler/memory
```

#### Runtime Statistics

```bash
GET /api/v1/profiler/stats
```

### Example Usage

```bash
# Start profiling
curl -X POST http://localhost:3000/api/v1/profiler/start

# Run your workload...

# Stop and get profile
curl -X POST http://localhost:3000/api/v1/profiler/stop
```

### Memory Snapshot Response

```json
{
  "success": true,
  "data": {
    "heapUsed": 123456789,
    "heapTotal": 274877906,
    "external": 12345678,
    "arrayBuffers": 1234567,
    "rss": 345678901,
    "timestamp": "2026-01-23T10:30:45.123Z",
    "formatted": {
      "heapUsed": "117.75 MB",
      "heapTotal": "262.14 MB",
      "external": "11.77 MB",
      "arrayBuffers": "1.18 MB",
      "rss": "329.64 MB"
    }
  }
}
```

### Runtime Stats Response

```json
{
  "success": true,
  "data": {
    "heapUsed": 123456789,
    "heapTotal": 274877906,
    "external": 12345678,
    "rss": 345678901,
    "eventLoopLag": 2,
    "activeHandles": 15,
    "activeRequests": 3,
    "uptime": 3600,
    "cpuUsage": {
      "user": 1234567,
      "system": 234567
    }
  }
}
```

---

## Cost Tracking

### Endpoints

#### Cost Summary

```bash
GET /api/v1/costs
```

#### Costs by Provider

```bash
GET /api/v1/costs/providers
```

#### Costs by Model

```bash
GET /api/v1/costs/models
```

#### Export Cost Data

```bash
# Export as JSON
GET /api/v1/costs/export?format=json

# Export as CSV
GET /api/v1/costs/export?format=csv
```

#### Reset Tracking

```bash
POST /api/v1/costs/reset
```

### Response Format

```json
{
  "success": true,
  "data": {
    "summary": {
      "totalCost": 45.67,
      "totalTokens": 1234567,
      "totalPromptTokens": 800000,
      "totalCompletionTokens": 434567,
      "requestCount": 156,
      "byProvider": {
        "anthropic": {
          "cost": 30.45,
          "tokens": 800000,
          "requests": 100
        },
        "openai": {
          "cost": 15.22,
          "tokens": 434567,
          "requests": 56
        }
      },
      "byModel": {
        "claude-3-5-sonnet-20241022": {
          "cost": 25.3,
          "tokens": 600000,
          "requests": 80
        },
        "gpt-4-turbo": {
          "cost": 10.15,
          "tokens": 300000,
          "requests": 40
        }
      }
    },
    "timestamp": "2026-01-23T10:30:45.123Z"
  }
}
```

---

## HTTP API Reference

### Base URL

```
http://localhost:3000/api/v1
```

### Authentication

The health probes (`/health/liveness`, `/health/readiness`) and `/metrics`
answer anyone. Detailed health (`/health/status`, `/health/components*`), the
profiler, costs and SLOs require a token **and** the `operator` role, granted
only to the account `PCL_HTTP_OPERATOR_USERNAME`, `PCL_HTTP_OPERATOR_EMAIL` and
`PCL_HTTP_OPERATOR_PASSWORD` designate (all three or none; `src/http/utils/operator.ts`).

### Common Response Format

```typescript
// Success response
{
  "success": true,
  "data": { ... }
}

```

An error is one RFC 9457 problem document (`application/problem+json`), its
members described in
[STANDARDS-COMPLIANCE.md](STANDARDS-COMPLIANCE.md#rfc-7807---problem-details-for-http-apis).

### Rate Limiting

Verified against `src/http/middleware/rate-limit.ts` (2026-12-18). Limits are
per IP, and differ by route — **not** a single "100 per minute" default:

| Scope                     | Limit                     |
| ------------------------- | ------------------------- |
| General API (default)     | 100 requests / 15 minutes |
| Auth routes (login, etc.) | 5 requests / 15 minutes   |
| Search                    | 30 requests / minute      |
| Downloads                 | 50 requests / hour        |
| Artifact creation         | 10 requests / hour        |

The `/api/v1/execute` and agent-instantiation routes have their own,
separately configurable per-caller limiter (see
[EXECUTE-ROUTE.md](guides/EXECUTE-ROUTE.md)), not this table. A limit
exceeded answers `429` as `application/problem+json`, with a code such as
`RATE_LIMIT_EXCEEDED` or `AUTH_RATE_LIMIT_EXCEEDED` naming which limiter
refused it.

---

## Grafana Dashboards

### Example Dashboard Panels

#### Request Rate

```promql
rate(pcl_persona_messages_total[5m])
```

#### Response Time (95th percentile)

```promql
histogram_quantile(0.95,
  rate(pcl_persona_response_duration_seconds_bucket[5m])
)
```

#### Error Rate

```promql
rate(pcl_workflow_executions_total{status="failed"}[5m]) /
rate(pcl_workflow_executions_total[5m])
```

#### Cost Over Time

```promql
increase(pcl_provider_cost_usd[1h])
```

#### Active Resources

```promql
pcl_active_personas + pcl_active_teams + pcl_active_workflows
```

### Dashboard JSON

Example Grafana dashboard JSON is available in the repository at `examples/grafana/pcl-dashboard.json`.

---

## SLO & Error Budget Tracking

PCL implements Service Level Objectives (SLO) and error budget tracking based on Google SRE practices.

### Configuration

```typescript
import { getSLORegistry, CommonSLOs } from '@pcl/sdk/observability';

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
```

### HTTP API

```bash
# Get all SLO statuses
GET /api/v1/slo

# Get specific SLO
GET /api/v1/slo/api-availability

# Register new SLO
POST /api/v1/slo

# Record request result
POST /api/v1/slo/api-availability/record

# Get common presets
GET /api/v1/slo/presets/common
```

### SLO Status Response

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

## Standards

Which standards these signals follow (RFC 9457 problem documents, the
OpenTelemetry GenAI span attributes, Prometheus naming, Kubernetes probes, W3C
Trace Context), where each is implemented and what it does not cover, is in
[PCL and the standards it follows](STANDARDS-COMPLIANCE.md). None of it is
certified.

---

## Best Practices

### 1. Enable Telemetry in Production

Always enable telemetry in production for visibility:

```typescript
const isProd = process.env.NODE_ENV === 'production';

initTelemetry({
  serviceName: 'pcl-runtime',
  environment: isProd ? 'production' : 'development',
  enableTracing: isProd,
  enableMetrics: true,
});
```

### 2. Use Structured Logging

Prefer structured logging with context:

```typescript
// Good
logger.info('Request processed', {
  requestId: 'abc123',
  duration: 250,
  status: 'success',
});

// Avoid
console.log('Request abc123 processed in 250ms with status success');
```

### 3. Monitor Cost in Real-Time

Set up alerts for unexpected cost increases:

```promql
# Alert if hourly cost exceeds $10
increase(pcl_provider_cost_usd[1h]) > 10
```

### 4. Profile Regularly

Run profiling sessions during load testing to identify bottlenecks before production.

### 5. Component Health Checks

Register health checks for all critical components (database, cache, external APIs).

### 6. Trace Context Propagation

Ensure trace context is propagated across async boundaries and external calls.

### 7. Sampling for High-Volume

In high-volume scenarios, use trace sampling to reduce overhead:

```typescript
initTelemetry({
  // ... other config
  samplingRatio: 0.1, // Keep 10% of root traces; children follow their parent
});
```

`pcl serve http` reads it from `TRACING_SAMPLING_RATIO`. A value outside
`[0, 1]` is refused at startup.

### 8. Metric Cardinality

Avoid high-cardinality labels (e.g., user IDs) in metrics to prevent memory issues.

### 9. Graceful Shutdown

Always shut down telemetry gracefully:

```typescript
process.on('SIGTERM', async () => {
  await shutdown();
  process.exit(0);
});
```

### 10. Security

Protect profiling and cost endpoints in production:

```typescript
app.use('/api/v1/profiler', authMiddleware);
app.use('/api/v1/costs', authMiddleware);
```

---

## Troubleshooting

### Metrics Not Appearing

1. Check Prometheus exporter is running:

   ```bash
   curl http://localhost:9464/metrics
   ```

2. Verify telemetry initialization:
   ```typescript
   import { isInitialized_ } from '@pcl/sdk/observability';
   console.log('Telemetry initialized:', isInitialized_());
   ```

### Traces Not in Jaeger

1. Verify Jaeger endpoint configuration
2. Check trace sampling rate
3. Ensure HTTP instrumentation is enabled

### High Memory Usage

1. Check for metric cardinality issues
2. Review active spans (may not be closed)
3. Monitor event loop lag

---

## Next Steps

- Explore [Prometheus documentation](https://prometheus.io/docs/)
- Learn about [OpenTelemetry](https://opentelemetry.io/)
- Set up [Grafana](https://grafana.com/) for visualization
- Configure [Jaeger](https://www.jaegertracing.io/) for distributed tracing

---

**Questions or Issues?**
Report issues at: https://github.com/personamanagmentlayer/pcl/issues
