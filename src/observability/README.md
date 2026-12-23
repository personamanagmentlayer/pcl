# src/observability

> OpenTelemetry-based telemetry, structured logging, metrics, health checks, profiling, SLO tracking, workflow tracing, PII redaction, and run recording for a PCL deployment. Mostly consumed by `src/http`, which itself is not reachable by a package consumer.

## Role in the pipeline

Off to the side of the compiler and runtime — this is instrumentation a host attaches around a `Runtime`, not something the runtime calls into during a normal compile or execution. Its primary current consumer is `src/http`'s routes (`health`, `metrics`, `profiler`, `slo`), which expose this module's data over HTTP, started by `pcl serve http` (ADR-033). The detailed health, profiler, cost and SLO views are operator surfaces there; liveness, readiness and the metrics location are anonymous.

## Entry points

`src/observability/index.ts` re-exports its sibling files wholesale (`export * from './telemetry.js'`, etc.): `telemetry.ts` (`initTelemetry` and OTel setup), `logger.ts` (structured logger), `metrics.ts` (the `pcl_*` instruments), `runtime-metrics.ts` (`recordRuntimeMetrics`, `recordCostMetrics`, `recordSchedulerMetrics`: event streams → `pcl_*`), `health.ts` (`health.ts`'s checks, consumed by `http/routes/health.ts`), `profiler.ts` (consumed by `commands/families/observability.ts` and `http/routes/profiler.ts`), `tracing.ts`, `slo.ts` (consumed by `http/routes/slo.ts`), `workflow-tracing.ts` (`traceWorkflows`, attaches to a `Runtime`'s event stream), `redaction.ts` (`redact`, PII/secret scrubbing for log/trace output), `run-recorder.ts` (`createRunRecorder`, records a run's gates and steps).

## Consumed by

`src/cli/index.ts` (`telemetry.ts`'s `initTelemetry`), `src/commands/families/observability.ts` (`profiler.ts`), `src/http/routes/{health,metrics,profiler,slo}.ts` and `src/http/server.ts` (`telemetry.ts`, `recordCostMetrics`), `src/http/routes/execute.ts` (`recordRuntimeMetrics` and `traceWorkflows`, on each request's runtime, subscribed before `load`). `run-recorder.ts` has no caller in `src/cli` or `src/commands`; `pcl run` does not trace or meter its runs (its telemetry has metrics and tracing off).

## Depends on

OpenTelemetry SDK packages (external), `src/runtime/index.ts` (type-only event-stream shapes, via `run-recorder.ts` and `workflow-tracing.ts`). No dependency on the compiler phases.

## Key files

| group                                | files                                                          | notes                                                                                                                                                                                                                                                          |
| ------------------------------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Telemetry core**                   | `telemetry.ts`, `tracing.ts`                                   | OTel SDK initialization; `initTelemetry` throws on a second call within one process (`HTTPRegistryServer.initializeObservability` in `src/http/server.ts` relies on this and documents it) — telemetry is process-wide, not per-request.                       |
| **Logging / metrics / redaction**    | `logger.ts` (242), `metrics.ts` (435), `redaction.ts` (139)    | `redaction.ts`'s `redact` is used by `workflow-tracing.ts` before any traced event reaches a sink — see Invariants. `metrics.ts` is fed by `runtime-metrics.ts`; `logger.ts` has no consumer outside its tests, `initTelemetry` (its level) and the re-export. |
| **Health / SLO / profiling**         | `health.ts` (243), `slo.ts` (364), `profiler.ts` (310)         | Each has a real external consumer via `src/http/routes/*` and/or `src/commands/families/observability.ts` — the three best-wired files in this directory.                                                                                                      |
| **Runtime-attached instrumentation** | `workflow-tracing.ts`, `runtime-metrics.ts`, `run-recorder.ts` | `traceWorkflows` and `recordRuntimeMetrics` are wired by the HTTP execution route; `createRunRecorder` has no call site in `src/`.                                                                                                                             |

## Declared but unconsumed

`tracing.ts` and `run-recorder.ts`'s `createRunRecorder` have no call site in `src/` outside the wholesale `export *` (host-facing library surface). `semantic-conventions.ts` was deleted on 2026-12-18: its constants had no consumer, named metrics nothing emitted (`ai.persona.*`, `gen_ai.client.operation.cost`) and the deprecated `gen_ai.system`; the GenAI attributes actually recorded are `workflow-tracing.ts`'s.

## Published surface

A `tsup` build entry and `./observability` exports subpath (`dist/observability/index.js`) — directly importable by a package consumer (`import { createRunRecorder } from 'pcl-lite/observability'`), independent of whether PCL's own CLI uses it. Not re-exported from the `.` entry (`src/index.ts` has no `observability` re-export).

## Tests

`tests/observability/*`: one file per sibling module (`health`, `logger`, `metrics`, `profiler`, `run-recorder`, `runtime-metrics`, `slo`, `telemetry`, `telemetry-signal-flags`, `tracing`, `workflow-tracing`, `workflow-tracing-sdk`). End to end: `tests/http/server.runtime-telemetry.test.ts` scrapes the real Prometheus listener after real executions and records what a real OTLP receiver got; `tests/http/server.telemetry-metrics-off.test.ts` proves metrics off sends no `/v1/metrics`.

## Invariants and gotchas

- `initTelemetry` is process-wide and throws on a second call (`HTTPRegistryServer.initializeObservability` in `src/http/server.ts` documents and relies on this) — do not call it more than once per process, and do not add a "reinitialize" path that silently no-ops instead of throwing.
- `workflow-tracing.ts` redacts before tracing (`redact` from `redaction.ts` is applied ahead of emitting a traced event) — any new field added to a traced workflow event must go through the same redaction path, not be appended after it.
- `run-recorder.ts` and `workflow-tracing.ts` are built against `src/runtime`'s real `Message`/event types, not a parallel shape — if the runtime's event shape changes, these two files are the ones to check for silent drift, since nothing currently exercises them against a live run that would surface a mismatch quickly.
- This directory's most-used files (`health`, `slo`, `profiler`, `telemetry`) all route through `src/http`, reached with `pcl serve http`; there is no `./http` exports subpath. `initTelemetry` binds the Prometheus exporter to 127.0.0.1 unless `exporters.prometheus.host` names another host (it was `0.0.0.0`); the HTTP server passes `METRICS_HOST` there. Every version this directory reports — the health status, the telemetry resource, the meter and tracer scopes — is `packageVersion()` (`src/package-version.ts`), read on first use. See `src/http/README.md`.
