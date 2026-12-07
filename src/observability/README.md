# src/observability

> OpenTelemetry-based telemetry, structured logging, metrics, health checks, profiling, SLO tracking, workflow tracing, PII redaction, and run recording for a PCL deployment. Mostly consumed by `src/http`, which itself is not reachable by a package consumer.

## Role in the pipeline

Off to the side of the compiler and runtime — this is instrumentation a host attaches around a `Runtime`, not something the runtime calls into during a normal compile or execution. Its primary current consumer is `src/http`'s routes (`health`, `metrics`, `profiler`, `slo`), which expose this module's data over HTTP, started by `pcl serve http` (ADR-033). The detailed health, profiler, cost and SLO views are operator surfaces there; liveness, readiness and the metrics location are anonymous.

## Entry points

`src/observability/index.ts` re-exports all eleven sibling files wholesale (`export * from './telemetry.js'`, etc.): `telemetry.ts` (`initTelemetry` and OTel setup), `logger.ts` (structured logger), `metrics.ts`, `health.ts` (`health.ts`'s checks, consumed by `http/routes/health.ts`), `profiler.ts` (consumed by `commands/families/observability.ts` and `http/routes/profiler.ts`), `tracing.ts`, `semantic-conventions.ts` (OTel semantic-convention constants), `slo.ts` (consumed by `http/routes/slo.ts`), `workflow-tracing.ts` (`traceWorkflows`, attaches to a `Runtime`'s event stream), `redaction.ts` (`redact`, PII/secret scrubbing for log/trace output), `run-recorder.ts` (`createRunRecorder`, records a run's gates and steps).

## Consumed by

`src/cli/index.ts` (`telemetry.ts`'s `initTelemetry`), `src/commands/families/observability.ts` (`profiler.ts`), `src/http/routes/{health,metrics,profiler,slo}.ts` and `src/http/server.ts` (`telemetry.ts`). `run-recorder.ts` and `workflow-tracing.ts` each import live types from `src/runtime/index.ts` to attach to the runtime's event stream, but — checked 2026-10-11 — **nothing in `src/cli` or `src/commands` constructs a `RunRecorder` or calls `traceWorkflows`**. They are complete, runtime-aware instrumentation with no caller.

## Depends on

OpenTelemetry SDK packages (external), `src/runtime/index.ts` (type-only event-stream shapes, via `run-recorder.ts` and `workflow-tracing.ts`). No dependency on the compiler phases.

## Key files

| group                                | files                                                                     | notes                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Telemetry core**                   | `telemetry.ts` (305), `tracing.ts` (330), `semantic-conventions.ts` (241) | OTel SDK initialization; `initTelemetry` throws on a second call within one process (`HTTPRegistryServer.initializeObservability` in `src/http/server.ts` relies on this and documents it) — telemetry is process-wide, not per-request. |
| **Logging / metrics / redaction**    | `logger.ts` (242), `metrics.ts` (435), `redaction.ts` (139)               | `redaction.ts`'s `redact` is used by `workflow-tracing.ts` before any traced event reaches a sink — see Invariants. `logger.ts` and `metrics.ts` have no consumer outside their own tests and the wholesale re-export.                   |
| **Health / SLO / profiling**         | `health.ts` (243), `slo.ts` (364), `profiler.ts` (310)                    | Each has a real external consumer via `src/http/routes/*` and/or `src/commands/families/observability.ts` — the three best-wired files in this directory.                                                                                |
| **Runtime-attached instrumentation** | `workflow-tracing.ts` (306), `run-recorder.ts` (260)                      | `traceWorkflows`/`createRunRecorder` — built against `src/runtime`'s real event types, tested, but with no call site in `src/cli` or `src/commands` (checked 2026-10-11).                                                                |

## Declared but unconsumed

`logger.ts`, `metrics.ts`, `semantic-conventions.ts` and `tracing.ts` have no consumer anywhere in `src/` outside the wholesale `export *` in `index.ts` itself (checked 2026-10-11) — each has a dedicated unit test but no call site. `run-recorder.ts`'s `createRunRecorder` and `workflow-tracing.ts`'s `traceWorkflows` are the more significant case: both are built directly against `src/runtime`'s live event-stream types (not speculative shapes), fully tested, and simply never invoked by the CLI or any command family — a `pcl run` does not record a `RunRecord` or trace its workflow through either of these, despite both existing specifically to do that.

## Published surface

A `tsup` build entry and `./observability` exports subpath (`dist/observability/index.js`) — directly importable by a package consumer (`import { createRunRecorder } from 'pcl-lite/observability'`), independent of whether PCL's own CLI uses it. Not re-exported from the `.` entry (`src/index.ts` has no `observability` re-export).

## Tests

`tests/observability/*`: one file per sibling module (`health`, `logger`, `metrics`, `profiler`, `run-recorder`, `semantic-conventions`, `slo`, `telemetry`, `telemetry-signal-flags`, `tracing`, `workflow-tracing`, `workflow-tracing-sdk`). Full per-module unit coverage; no integration test exercises these as attached to an actual `pcl run` invocation, consistent with the wiring gap above.

## Invariants and gotchas

- `initTelemetry` is process-wide and throws on a second call (`HTTPRegistryServer.initializeObservability` in `src/http/server.ts` documents and relies on this) — do not call it more than once per process, and do not add a "reinitialize" path that silently no-ops instead of throwing.
- `workflow-tracing.ts` redacts before tracing (`redact` from `redaction.ts` is applied ahead of emitting a traced event) — any new field added to a traced workflow event must go through the same redaction path, not be appended after it.
- `run-recorder.ts` and `workflow-tracing.ts` are built against `src/runtime`'s real `Message`/event types, not a parallel shape — if the runtime's event shape changes, these two files are the ones to check for silent drift, since nothing currently exercises them against a live run that would surface a mismatch quickly.
- This directory's most-used files (`health`, `slo`, `profiler`, `telemetry`) all route through `src/http`, reached with `pcl serve http`; there is no `./http` exports subpath. `initTelemetry` binds the Prometheus exporter to 127.0.0.1 unless `exporters.prometheus.host` names another host (it was `0.0.0.0`); the HTTP server passes `METRICS_HOST` there. Every version this directory reports — the health status, the telemetry resource, the meter and tracer scopes — is `packageVersion()` (`src/package-version.ts`), read on first use. See `src/http/README.md`.
