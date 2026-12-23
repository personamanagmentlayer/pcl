# PCL Event System Guide

> **Status**: Implemented
> **Last Updated**: 2026-09-14

The PCL runtime emits a single, typed `RuntimeEvent` union — persona, team and
workflow lifecycle, and the governed decisions around them (approvals, routers,
hooks, sessions, experiments, commands), plus a catch-all `error` event. This guide
walks through subscribing to it, filtering, logging, sending events to
analytics/error-tracking/database systems, writing your own handler, and
testing handlers.

For the exhaustive list of event types, payload fields, and API signatures,
see the [Events API Reference](../api/EVENTS.md). For workflow-governance
semantics (gates, retries, escalation, fallback, iteration limits) in the
context of running a workflow, see
[Governed Execution → Running a workflow](GOVERNED-EXECUTION.md#running-a-workflow).

---

## Table of Contents

1. [Quick start](#quick-start)
2. [Subscribing](#subscribing)
3. [Filtering](#filtering)
4. [Logging to the console](#logging-to-the-console)
5. [Logging to files](#logging-to-files)
6. [Structured logging](#structured-logging)
7. [Analytics](#analytics)
8. [Error tracking](#error-tracking)
9. [Persisting runs and costs](#persisting-runs-and-costs)
10. [Writing a custom handler](#writing-a-custom-handler)
11. [Getting content (and why the built-ins don't give it to you)](#getting-content-and-why-the-built-ins-dont-give-it-to-you)
12. [Testing handlers](#testing-handlers)

---

## Quick start

```typescript
import { createRuntime } from '@pcl/sdk/runtime';

const runtime = createRuntime();
runtime.setDefaultProvider(provider);
runtime.load(program); // a parsed and analyzed program

runtime.on((event) => {
  switch (event.type) {
    case 'persona:response':
      console.log(`${event.persona.name} responded`);
      break;
    case 'workflow:completed':
      console.log(`Workflow "${event.workflow.name}" completed`);
      break;
    case 'workflow:failed':
      console.error(`Workflow "${event.workflow.name}" failed: ${event.error}`);
      break;
  }
});

const result = await runtime.runWorkflow('ResearchPipeline', 'quantum sensors');
```

`runtime.on(handler)` subscribes a `RuntimeEventHandler` to every event and
returns an unsubscribe function. There is no `runtime.on('name', ...)`
string-based API — every handler receives the full, typed `RuntimeEvent`
object and narrows on `event.type`.

---

## Subscribing

`Runtime` has a single subscription method, `on`. For typed or filtered
subscriptions, forward its events to an `EventEmitter`
(`src/runtime/events/emitter.ts`):

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

const unsubscribeAll = runtime.on((event) => {
  // fires for every RuntimeEvent
});

const emitter = createEventEmitter();
runtime.on((event) => emitter.emit(event));

const unsubscribeGates = emitter.onType('workflow:gate', (event) => {
  // event is narrowed to the workflow:gate member — status, gate,
  // verifier, durationMs, evidenceDigest are all typed here
  if (event.status !== 'pass') {
    console.warn(`gate "${event.gate}" ${event.status}`);
  }
});

// Later, to stop listening:
unsubscribeAll();
unsubscribeGates();
```

Use `onType` whenever a handler only cares about one event — it removes the
need for a manual `if (event.type === '...')` narrow and a matching
`Extract<RuntimeEvent, { type: '...' }>` cast.

---

## Filtering

`onFiltered(filter, handler)` subscribes a handler only for events that pass
a predicate, without narrowing the payload type:

```typescript
emitter.onFiltered(
  (event) => event.type.startsWith('workflow:'),
  (event) => {
    workflowAuditLog.push(event);
  }
);
```

For per-event filtering inside a handler that's already attached broadly
(e.g. an adapter), most built-in adapters accept their own `filter` option
instead — see [Analytics](#analytics) and
[Persisting runs and costs](#persisting-runs-and-costs).

---

## Logging to the console

```typescript
import { createConsoleLogger } from '@pcl/sdk/runtime';

runtime.on(
  createConsoleLogger({
    level: 'info', // 'debug' | 'info' | 'warn' | 'error', default 'info'
    colors: true,
    timestamps: true,
  })
);
```

Events below `level` are dropped before anything is printed. `error`-level
events go to `console.error`; everything else goes to `console.log`. Use
`level: 'debug'` in development to see `persona:message` and non-failing
`workflow:step` events, and raise it to `'warn'` in production to cut noise
down to retries, escalations, fallbacks, iteration limits, and failures.

---

## Logging to files

```typescript
import { createFileLogger } from '@pcl/sdk/runtime';

const fileLogger = createFileLogger({
  directory: './logs',
  filename: 'pcl-runtime',
  maxSize: 10 * 1024 * 1024, // rotate past 10 MiB
  maxFiles: 5,
});

runtime.on(fileLogger.handler);

// On shutdown — flushes the pending (debounced) batch and closes the stream.
process.on('beforeExit', () => {
  void fileLogger.close();
});
```

Each line is a JSON object (`{ timestamp?, level, event, message, data }`),
one per event, ready for `tail -f` or a log shipper. Writes are debounced
(100 ms) and batched, so **always call `close()` before the process exits**
— otherwise the last batch can be lost. Rotated files are named
`<filename>.log`, `<filename>.log.1`, `<filename>.log.2`, … up to `maxFiles`.

---

## Structured logging

`createStructuredLogger` is the building block for shipping JSON log lines
to something other than a plain file — stdout for a container log
collector, a custom transport, a test spy:

```typescript
import { createStructuredLogger } from '@pcl/sdk/runtime';

runtime.on(
  createStructuredLogger({
    metadata: { service: 'pcl-runtime', env: process.env.NODE_ENV },
    output: (entry) => myLogTransport.write(entry),
  })
);
```

Each `StructuredLogEntry` carries `timestamp`, `level`, `event` (the
`RuntimeEventType`), `message`, `data`, your `metadata`, and — for `error`
and `workflow:failed` events — an `error: { name, message, stack? }` object.
Set `includeStack: false` to drop stack traces from entries that leave the
process (they can reveal internal file paths). Supply `now: () => Date` in
tests to get deterministic timestamps.

---

## Analytics

```typescript
import { createAnalyticsAdapter } from '@pcl/sdk/runtime';

runtime.on(
  createAnalyticsAdapter({
    provider: segmentProvider, // { track(event, properties), identify?(userId, traits) }
    userId: currentUser.id,
    globalProperties: { plan: currentUser.plan },
    filter: (event) => event.type !== 'persona:message', // skip noisy events
  })
);
```

Every `RuntimeEventType` maps to a human-readable analytics event name via
`ANALYTICS_EVENT_NAMES` (e.g. `workflow:failed` → `"Workflow Failed"`) — see
the full table in the [API reference](../api/EVENTS.md#adapters). The
properties sent are the same content-free `data` produced by
`describeRuntimeEvent`, plus `eventType`, `userId`, and `timestamp`. A
`provider.track` failure is caught and logged; it never throws back into the
runtime, so a flaky analytics backend cannot break persona/workflow
execution.

---

## Error tracking

```typescript
import { createErrorTrackingAdapter } from '@pcl/sdk/runtime';

const tracker = createErrorTrackingAdapter({
  provider: sentryProvider, // { captureException(error, context?), ... }
  environment: process.env.NODE_ENV ?? 'development',
  release: process.env.GIT_SHA,
  captureBreadcrumbs: true, // default
});

runtime.on(tracker); // the returned value is the handler

// Later, e.g. when opening a support ticket:
const timeline = tracker.getBreadcrumbs();
```

`error` events are captured with the original `Error` object. `workflow:failed`
events are captured too — the adapter synthesizes an `Error` named after the
`errorCode` (e.g. `PROVIDER_INVOCATION`) so failed workflow runs show up in
your error tracker even though there is no dedicated `workflow:error` event.
Every other event is recorded as a breadcrumb (bounded ring buffer); the most
recent ones are attached as context to the next captured error, giving you a
short timeline of what the workflow was doing right before it failed.
`tracker.getBreadcrumbs()` returns that buffer, oldest first, e.g. to attach
it to a support ticket; `tracker.clearBreadcrumbs()` empties it.

---

## Persisting runs and costs

```typescript
import { createDatabaseAdapter, CostCalculator } from '@pcl/sdk/runtime';

const db = createDatabaseAdapter({
  provider: postgresProvider, // { insert(table, data), insertMany?(table, rows), close?() }
  costCalculator: new CostCalculator(), // computes cost from provider/model/usage; omit it and the pcl_costs table is never written
  batchSize: 25,
  flushInterval: 2000,
});

runtime.on(db.handler);

process.on('beforeExit', () => void db.close());

// Later, e.g. in a health check:
console.log('dropped events:', db.getDroppedEventCount());

// Write the buffered batch now (`close()` also stops the flush timer):
await db.flush();
```

The adapter batches every event into `pcl_events`, and additionally derives
rows for `pcl_persona_executions` (from `persona:response`),
`pcl_costs` (from `persona:response`, only when usage, model, and
`costCalculator` are all available), and `pcl_workflow_executions` (from
`workflow:completed`/`failed`/`skipped`) — see the full column list in the
[API reference](../api/EVENTS.md#adapters). Table names are configurable if
they collide with an existing schema. Flush failures are retried; if the
backend stays down long enough to exceed `maxBufferedEvents`, the oldest
buffered events are dropped and counted by `getDroppedEventCount()` rather
than growing memory without bound — monitor that counter as a health signal.
Always call `close()` on shutdown so the final batch isn't lost.

---

## Writing a custom handler

A handler is just a function — `(event: RuntimeEvent) => void | Promise<void>`.
Async handlers work correctly with error isolation, so `await`ing I/O
(a webhook call, a database write your own logic controls) is safe:

```typescript
import type { RuntimeEventHandler } from '@pcl/sdk/runtime';

const notifyOnFailure: RuntimeEventHandler = async (event) => {
  if (event.type !== 'workflow:failed') return;

  await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workflow: event.workflow.name,
      errorCode: event.errorCode,
      error: event.error,
    }),
  });
};

runtime.on(notifyOnFailure);
```

**Error isolation**: a handler that throws synchronously or returns a
rejecting promise cannot crash the runtime or block sibling handlers.
`Runtime` catches the failure and emits a synthetic `error` event
(`{ type: 'error', error, context: { event: <original type> } }`) so other
subscribers — e.g. an error-tracking adapter — still learn about it; a
handler failing on an `error` event is only logged, so failures cannot
recurse. `EventEmitter` does the same, adds `handler: <fn.name>` to the
context and counts failures in `getStats().errorCount`. Do not rely on your
handler's exceptions surfacing any other way; if a handler must guarantee its
own error is visible, catch it and report it explicitly.

The runtime does not wait for asynchronous handlers: a slow handler adds no
latency to the run, but its work may still be in flight when the run ends.
Flush buffering sinks (e.g. `db.flush()`) before the process exits.

---

## Getting content (and why the built-ins don't give it to you)

None of the loggers or adapters above ever see prompt/response content,
workflow `input`/`output`, or persona memory/configuration — they are all
built on `describeRuntimeEvent`, which produces identifiers, names,
statuses, durations, and token counts only. This is deliberate data
minimization (GDPR art. 5(1)(c)): a logging pipeline, analytics vendor, or
database you configured for telemetry should not silently start receiving
your users' prompts.

If you need content, read it directly from the full event in your own
handler — you own the redaction and retention decisions from there:

```typescript
runtime.on((event) => {
  if (event.type === 'persona:response') {
    auditStore.save({
      personaId: event.persona.id,
      content: event.response.content, // full content — your responsibility
    });
  }
});
```

Two helpers in `@pcl/sdk/observability` support this:

- `redact(text, options?)` — best-effort masking of secrets and personal
  data before content leaves the process. Treat it as risk reduction, not
  anonymization.
- `traceWorkflows(runtime, { captureContent: true })` — OpenTelemetry spans
  with redacted, truncated content attached; see
  [Governed Execution → Tracing](GOVERNED-EXECUTION.md#tracing).

---

## Testing handlers

Handlers are plain functions, so unit-test them by constructing a
`RuntimeEvent` literal and asserting on the handler's effect — no runtime
required:

```typescript
import { describe, expect, it, vi } from 'vitest';
import { createAnalyticsAdapter } from '@pcl/sdk/runtime';
import type { WorkflowState } from '@pcl/sdk/runtime';

describe('analytics adapter', () => {
  it('tracks a failed workflow with the right event name', async () => {
    const track = vi.fn();
    const handler = createAnalyticsAdapter({ provider: { track } });

    const workflow: WorkflowState = {
      id: 'run-1',
      name: 'research-pipeline',
      status: 'failed',
      currentStep: 2,
      input: null,
      output: null,
      steps: [],
      startTime: new Date(),
      endTime: new Date(),
    };

    await handler({
      type: 'workflow:failed',
      workflow,
      error: 'provider timed out',
      errorCode: 'PROVIDER_INVOCATION',
    });

    expect(track).toHaveBeenCalledWith(
      'Workflow Failed',
      expect.objectContaining({ errorCode: 'PROVIDER_INVOCATION' })
    );
  });
});
```

To test a handler's interaction with `EventEmitter` (subscription,
unsubscription, error isolation), drive a real `createEventEmitter()`
instance instead of mocking it — its behavior (especially the synthetic
`error` re-emission on handler failure) is part of the contract your
handler runs under:

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

it('isolates a throwing handler', () => {
  const emitter = createEventEmitter();
  const errors: unknown[] = [];

  emitter.onType('error', (event) => errors.push(event.error));
  emitter.on((event) => {
    // Throwing on the synthetic error event too would count a second failure.
    if (event.type !== 'error') throw new Error('boom');
  });

  emitter.emit({ type: 'workflow:started', workflow: makeWorkflowState() });

  expect(errors).toHaveLength(1);
  expect(emitter.getStats().errorCount).toBe(1);
});
```

See `tests/runtime/events/emitter.test.ts` and
`tests/runtime/events/handlers/*.test.ts` for the project's own test suites
covering this exact API.
