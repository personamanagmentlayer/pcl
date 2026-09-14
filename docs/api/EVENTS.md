# Events API Reference

> **Status**: Implemented
> **Last Updated**: 2026-09-14

Complete reference for the PCL Runtime event system: the `RuntimeEvent` union
actually emitted by `Runtime`, how handlers are dispatched, the optional
`EventEmitter` utility, the
built-in loggers, and the analytics/error-tracking/database adapters.

This document only describes behavior found in
`src/runtime/index.ts` and `src/runtime/events/**`. For the semantics of
governed-execution events (gates, retries, escalation, fallback, iteration
limits) in the context of running a workflow, see
[Governed Execution](../guides/GOVERNED-EXECUTION.md#running-a-workflow),
which this reference links to rather than duplicates.

---

## Table of Contents

1. [Overview](#overview)
2. [The `RuntimeEvent` union](#the-runtimeevent-union)
3. [Event summaries (`describeRuntimeEvent`)](#event-summaries-describeruntimeevent)
4. [Core types](#core-types)
5. [`EventEmitter`](#eventemitter)
6. [`dispatchRuntimeEvent`](#dispatchruntimeevent)
7. [Loggers](#loggers)
8. [Adapters](#adapters)
9. [Data minimization](#data-minimization)
10. [Migration from the previous event names](#migration-from-the-previous-event-names)

---

## Overview

`Runtime` (from `src/runtime/index.ts`) emits a single, closed union of
events — `RuntimeEvent` — to the handlers registered with `runtime.on()`. There is no
`EventEmitter`-style string/args API (`runtime.on('name', (...args) => …)`);
handlers always receive one fully-typed event object.

```typescript
import type { RuntimeEvent } from '@pcl/sdk/runtime';

runtime.on((event: RuntimeEvent) => {
  if (event.type === 'workflow:failed') {
    console.error(`Workflow "${event.workflow.name}" failed: ${event.error}`);
  }
});
```

`runtime.on(handler)` returns an unsubscribe function. Handlers are called
through [`dispatchRuntimeEvent`](#dispatchruntimeevent): a handler that throws
or rejects never affects the emitting run. `Runtime` reports the failure as an
`error` event (`context: { event: <original type> }`); a handler failing on an
`error` event is only logged, so failures cannot recurse.

`Runtime` has no `onType`/`onFiltered`. For typed or filtered subscriptions,
feed an [`EventEmitter`](#eventemitter):

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

const emitter = createEventEmitter();
runtime.on((event) => emitter.emit(event));
emitter.onType('workflow:gate', (event) =>
  console.log(event.gate, event.status)
);
```

---

## The `RuntimeEvent` union

`RuntimeEvent` is declared in `src/runtime/index.ts` (around lines 235–314)
as a closed discriminated union of 18 members. `RuntimeEventType` (from
`src/runtime/events/types.ts`) is `RuntimeEvent['type']` — the union of all
18 discriminant strings.

| `type`                     | Payload fields (beyond `type`)                                                                                                                                                 | Emitted when                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `persona:activated`        | `persona: PersonaState`                                                                                                                                                        | A persona is activated.                                                                                                     |
| `persona:deactivated`      | `persona: PersonaState`                                                                                                                                                        | A persona is deactivated.                                                                                                   |
| `persona:message`          | `persona: PersonaState`, `message: Message`                                                                                                                                    | A persona receives a message.                                                                                               |
| `persona:response`         | `persona: PersonaState`, `response: Response`                                                                                                                                  | A persona produces a response.                                                                                              |
| `team:formed`              | `team: TeamState`                                                                                                                                                              | `Runtime.load()` creates a team (register handlers before loading to receive it).                                           |
| `team:disbanded`           | `team: TeamState`                                                                                                                                                              | `Runtime.reset()` clears a team, once per team.                                                                             |
| `team:merge`               | `team: TeamState`, `responses: Response[]`, `merged: Response`                                                                                                                 | A team merges member responses into one.                                                                                    |
| `workflow:started`         | `workflow: WorkflowState`                                                                                                                                                      | A workflow run starts.                                                                                                      |
| `workflow:step`            | `workflow: WorkflowState`, `step: WorkflowStepState`                                                                                                                           | A workflow step changes state (started, succeeded, failed, skipped).                                                        |
| `workflow:completed`       | `workflow: WorkflowState`                                                                                                                                                      | A workflow run completes successfully.                                                                                      |
| `workflow:failed`          | `workflow: WorkflowState`, `error: string`, `errorCode?: string`                                                                                                               | A workflow run fails without a usable fallback.                                                                             |
| `workflow:skipped`         | `workflow: WorkflowState`                                                                                                                                                      | A workflow run is skipped because its `when` condition is false.                                                            |
| `workflow:gate`            | `workflow: WorkflowState`, `stepId: string`, `gate: string`, `verifier: string`, `status: 'pass' \| 'fail' \| 'error'`, `durationMs: number`, `evidenceDigest: string \| null` | A verifier gate is evaluated. See [Governed Execution](../guides/GOVERNED-EXECUTION.md#running-a-workflow).                 |
| `workflow:retry`           | `workflow: WorkflowState`, `stepId: string`, `attempt: number`, `maxRetries: number`, `delayMs: number`, `errorCode: string`                                                   | A failed step is retried.                                                                                                   |
| `workflow:escalation`      | `workflow: WorkflowState`, `stepId: string`, `persona: string`, `round: number`, `maxRounds: number`, `errorCode: string`                                                      | A failed step is escalated to another persona.                                                                              |
| `workflow:fallback`        | `workflow: WorkflowState`, `persona: string`, `errorCode: string`                                                                                                              | A workflow failure is handled by a fallback persona instead of propagating.                                                 |
| `workflow:iteration-limit` | `workflow: WorkflowState`, `operator: '<->' \| 'loop'`, `limit: number`                                                                                                        | A bounded feedback loop (`<->`) or `loop` hits its configured iteration bound.                                              |
| `error`                    | `error: Error`, `context?: Record<string, unknown>`                                                                                                                            | An unhandled runtime error, including a failed handler reported by `Runtime` or `EventEmitter` (see [Overview](#overview)). |

### `RuntimeEventHandler`

```typescript
export type RuntimeEventHandler = (event: RuntimeEvent) => void | Promise<void>;
```

A handler may be synchronous or return a `Promise`. A handler that throws, or
whose returned promise rejects, is isolated by the dispatcher — see
[`dispatchRuntimeEvent`](#dispatchruntimeevent) — and never interrupts the
runtime or other handlers.

---

## Event summaries (`describeRuntimeEvent`)

`describeRuntimeEvent(event: RuntimeEvent): RuntimeEventSummary`
(`src/runtime/events/summary.ts`) converts any `RuntimeEvent` into a
content-free summary used by every built-in logger and adapter.

```typescript
export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RuntimeEventSummary {
  readonly level: EventLevel;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export const MAX_SUMMARY_ERROR_CHARS = 500;
```

Error text embedded in `message`/`data` (from `error.message`, `workflow:failed`'s
`error`, etc.) is truncated to `MAX_SUMMARY_ERROR_CHARS` characters.

| `type`                     | `level`                                            | `message`                                                                                  |
| -------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `persona:activated`        | `info`                                             | `Persona "<name>" activated`                                                               |
| `persona:deactivated`      | `info`                                             | `Persona "<name>" deactivated`                                                             |
| `persona:message`          | `debug`                                            | `Persona "<name>" received a message`                                                      |
| `persona:response`         | `info`                                             | `Persona "<name>" responded` (or `... in <ms>ms` when `response.metadata.duration` is set) |
| `team:formed`              | `info`                                             | `Team "<name>" formed`                                                                     |
| `team:disbanded`           | `info`                                             | `Team "<name>" disbanded`                                                                  |
| `team:merge`               | `info`                                             | `Team "<name>" merged <n> responses`                                                       |
| `workflow:started`         | `info`                                             | `Workflow "<name>" started`                                                                |
| `workflow:step`            | `warn` if `step.status === 'failed'`, else `debug` | `Workflow "<name>" <step.type> step "<step.name>" <step.status>`                           |
| `workflow:completed`       | `info`                                             | `Workflow "<name>" completed` (with a duration suffix when known)                          |
| `workflow:failed`          | `error`                                            | `Workflow "<name>" failed (<errorCode ?? 'UNCLASSIFIED'>)`                                 |
| `workflow:skipped`         | `info`                                             | `Workflow "<name>" skipped: its when condition is false`                                   |
| `workflow:gate`            | `info` if `status === 'pass'`, else `warn`         | `Gate "<gate>" (<verifier>) <status>`                                                      |
| `workflow:retry`           | `warn`                                             | `Retrying step after <errorCode> (attempt <attempt>/<maxRetries>, in <delayMs>ms)`         |
| `workflow:escalation`      | `warn`                                             | `Escalating failed step to "<persona>" (round <round>/<maxRounds>)`                        |
| `workflow:fallback`        | `warn`                                             | `Workflow "<name>" failed (<errorCode>); fallback "<persona>" runs`                        |
| `workflow:iteration-limit` | `warn`                                             | `Workflow "<name>": <operator> stopped at its bound of <limit>`                            |
| `error`                    | `error`                                            | `Runtime error: <message, truncated>`                                                      |

`data` carries only identifiers, counts, statuses, timings and (for
`persona:response`) token usage — never message/response content, workflow
`input`/`output`, or persona configuration/memory. Per type:

| `type`                                      | `data` fields                                                                                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:activated` / `persona:deactivated` | `personaId`, `persona` (name)                                                                                                                                                                                         |
| `persona:message`                           | `personaId`, `persona`, `messageId`, `from`                                                                                                                                                                           |
| `persona:response`                          | `personaId`, `persona`, `responseId`, `runId?`, `stepId?`, `provider?`, `model`, `durationMs`, `tokens?` (`{ prompt, completion, cacheRead, cacheWrite, total }` or just `{ total }` when only `tokensUsed` is known) |
| `team:formed` / `team:disbanded`            | `teamId`, `team` (name), `members` (count)                                                                                                                                                                            |
| `team:merge`                                | `teamId`, `team`, `mergeMode`, `responses` (count)                                                                                                                                                                    |
| `workflow:started` / `workflow:skipped`     | `runId`, `workflow` (name)                                                                                                                                                                                            |
| `workflow:step`                             | `runId`, `workflow`, `stepId`, `stepType`, `step` (name), `status`, `errorCode?`, `durationMs?`                                                                                                                       |
| `workflow:completed`                        | `runId`, `workflow`, `durationMs?`, `fallbackUsed?`                                                                                                                                                                   |
| `workflow:failed`                           | `runId`, `workflow`, `status`, `errorCode`, `error` (truncated), `durationMs?`                                                                                                                                        |
| `workflow:gate`                             | `runId`, `workflow`, `stepId`, `gate`, `verifier`, `status`, `durationMs`, `evidenceDigest`                                                                                                                           |
| `workflow:retry`                            | `runId`, `workflow`, `stepId`, `attempt`, `maxRetries`, `delayMs`, `errorCode`                                                                                                                                        |
| `workflow:escalation`                       | `runId`, `workflow`, `stepId`, `persona`, `round`, `maxRounds`, `errorCode`                                                                                                                                           |
| `workflow:fallback`                         | `runId`, `workflow`, `persona`, `errorCode`                                                                                                                                                                           |
| `workflow:iteration-limit`                  | `runId`, `workflow`, `operator`, `limit`                                                                                                                                                                              |
| `error`                                     | `errorName`, `error` (truncated), `context?`                                                                                                                                                                          |

`undefined` fields are omitted from `data` rather than serialized as `null`.

---

## Core types

From `src/runtime/events/types.ts`:

```typescript
export type { RuntimeEvent, RuntimeEventHandler } from '../index.js';

/** The discriminant of RuntimeEvent, e.g. 'workflow:failed'. */
export type RuntimeEventType = RuntimeEvent['type'];

/** Predicate used by EventEmitter#onFiltered. */
export type EventFilter = (event: RuntimeEvent) => boolean;

/** A handler narrowed to a single event type, used by EventEmitter#onType. */
export type TypedEventHandler<T extends RuntimeEventType> = (
  event: Extract<RuntimeEvent, { type: T }>
) => void | Promise<void>;
```

`TypedEventHandler<T>` is how you get a fully-typed payload for one event
without a manual type guard:

```typescript
import type { TypedEventHandler } from '@pcl/sdk/runtime';

const onGate: TypedEventHandler<'workflow:gate'> = (event) => {
  // event.status, event.gate, event.verifier, event.durationMs are all typed
  if (event.status !== 'pass') {
    console.warn(`gate ${event.gate} ${event.status}`);
  }
};

emitter.onType('workflow:gate', onGate);
```

---

## `EventEmitter`

`src/runtime/events/emitter.ts`. Construct with the factory:

```typescript
export function createEventEmitter(): EventEmitter;
```

### Methods

| Method       | Signature                                                                                                                 | Behavior                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `on`         | `on(handler: RuntimeEventHandler): () => void`                                                                            | Subscribes to every event. Returns an unsubscribe function.                                     |
| `onFiltered` | `onFiltered(filter: EventFilter, handler: RuntimeEventHandler): () => void`                                               | Subscribes only to events for which `filter(event)` is `true`. Returns an unsubscribe function. |
| `onType`     | `onType<T extends RuntimeEventType>(type: T, handler: TypedEventHandler<T>): () => void`                                  | Subscribes to one event type with a narrowed payload. Returns an unsubscribe function.          |
| `off`        | `off(handler: RuntimeEventHandler): void`                                                                                 | Removes a handler previously added with `on`.                                                   |
| `clear`      | `clear(): void`                                                                                                           | Removes every handler (all subscription kinds).                                                 |
| `emit`       | `emit(event: RuntimeEvent): void`                                                                                         | Synchronous fan-out to all matching handlers; each call is isolated (see below).                |
| `emitAsync`  | `emitAsync(event: RuntimeEvent): Promise<void>`                                                                           | Same fan-out, but awaits every handler's returned promise (via `Promise.all`) before resolving. |
| `getStats`   | `getStats(): { handlerCount: number; emitCount: number; errorCount: number; typedHandlerCounts: Record<string, number> }` | Snapshot of emitter usage.                                                                      |
| `resetStats` | `resetStats(): void`                                                                                                      | Resets `emitCount` and `errorCount` to `0`. Does not remove handlers.                           |

### Error isolation

Every handler invocation — sync or async — is wrapped individually. A
throwing handler, or a handler whose promise rejects, does not stop the
other handlers or the emit call. `errorCount` is incremented, the error is
logged (`console.error('[PCL EventEmitter] Handler error:', error)`), and a
synthetic event is re-emitted:

```typescript
{
  type: 'error',
  error, // the thrown/rejected value
  context: { event: event.type, handler: handler.name },
}
```

This re-emission is guarded so that a failure inside an `error`-type
handler cannot recurse.

### Example

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

const emitter = createEventEmitter();

const unsubscribe = emitter.on((event) => {
  console.log(event.type);
});

emitter.onType('workflow:failed', (event) => {
  console.error(event.workflow.name, event.errorCode);
});

emitter.onFiltered(
  (event) => event.type.startsWith('workflow:'),
  (event) => recordWorkflowEvent(event)
);

emitter.emit({ type: 'workflow:started', workflow });

unsubscribe();
console.log(emitter.getStats());
```

---

## `dispatchRuntimeEvent`

`src/runtime/events/dispatch.ts`:

```typescript
export function dispatchRuntimeEvent(
  handlers: Iterable<RuntimeEventHandler>,
  event: RuntimeEvent,
  onError: (error: unknown, event: RuntimeEvent) => void
): void;
```

Iterates `handlers`, invoking each with `event`. A handler that throws
synchronously is caught immediately; a handler that returns a thenable has
`.then(undefined, (err) => onError(err, event))` attached so a later
rejection is also routed to `onError`. `Runtime`, `PersonaInstance`,
`TeamInstance` and the workflow executor emit through it; `EventEmitter` has
its own equivalent loop. Use it directly only when writing a custom emitter.

---

## Loggers

All loggers consume `describeRuntimeEvent` output — they never see raw
`persona:message`/`persona:response` content, workflow `input`/`output`, or
persona memory/configuration.

### `createConsoleLogger`

```typescript
export function createConsoleLogger(
  config?: ConsoleLoggerConfig
): RuntimeEventHandler;

export interface ConsoleLoggerConfig {
  readonly level?: LogLevel; // default: 'info'
  readonly timestamps?: boolean; // default: true
  readonly colors?: boolean; // default: true
  readonly pretty?: boolean; // default: false
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
```

Events below the configured `level` (using the `debug < info < warn < error`
ordering) are dropped. Each line is `[timestamp?] [LEVEL] [type] message[context]`,
written with `console.error` for `level: 'error'` and `console.log`
otherwise.

```typescript
import { createConsoleLogger } from '@pcl/sdk/runtime';

runtime.on(createConsoleLogger({ level: 'warn', colors: false }));
```

### `createStructuredLogger`

```typescript
export function createStructuredLogger(
  config?: StructuredLoggerConfig
): RuntimeEventHandler;

export interface StructuredLoggerConfig {
  readonly metadata?: Record<string, unknown>; // default: {}
  readonly includeStack?: boolean; // default: true
  readonly output?: (entry: StructuredLogEntry) => void; // default: console.log(JSON.stringify(entry))
  readonly now?: () => Date; // default: () => new Date()
}

export interface StructuredLogEntry {
  readonly timestamp: string; // ISO 8601, from config.now()
  readonly level: EventLevel;
  readonly event: string; // RuntimeEventType
  readonly message: string;
  readonly data: Record<string, unknown>;
  readonly metadata?: Record<string, unknown>;
  readonly error?: {
    readonly message: string;
    readonly stack?: string; // present only when includeStack is true
    readonly name: string;
  };
}
```

`error` is populated for `type: 'error'` events (from the `Error` object)
and for `workflow:failed` (`name` is the `errorCode`, `message` is the
summary's `error` text). A throwing `output` function is not caught inside
the logger itself; it propagates to whatever dispatches the handler, which
isolates it (`Runtime` reports it as an `error` event, see
[Overview](#overview)).

```typescript
import { createStructuredLogger } from '@pcl/sdk/runtime';

runtime.on(
  createStructuredLogger({
    metadata: { service: 'pcl-runtime', env: process.env.NODE_ENV },
    output: (entry) => logStream.write(JSON.stringify(entry) + '\n'),
  })
);
```

### `createFileLogger`

```typescript
export function createFileLogger(config?: FileLoggerConfig): {
  handler: RuntimeEventHandler;
  close: () => Promise<void>;
};

export interface FileLoggerConfig {
  readonly directory?: string; // default: './logs'
  readonly filename?: string; // default: 'pcl-runtime'
  readonly maxSize?: number; // default: 10 * 1024 * 1024 (10 MiB)
  readonly maxFiles?: number; // default: 5
  readonly timestamps?: boolean; // default: true
  readonly pretty?: boolean; // default: false
}
```

Appends one JSON line per event to `<directory>/<filename>.log`:
`{ timestamp?, level, event, message, data }` (the same content-free summary
shape). Writes are batched with a 100 ms debounce (`flush()`); when the
buffered-plus-incoming size would exceed `maxSize`, the file is rotated
(`file` → `file.1` → `file.2` …, deleting the oldest file beyond `maxFiles`).
Call `close()` on shutdown to flush pending writes and close the stream —
failing to do so can lose the last (debounced) batch.

```typescript
import { createFileLogger } from '@pcl/sdk/runtime';

const fileLogger = createFileLogger({ directory: './logs', maxFiles: 10 });
runtime.on(fileLogger.handler);

process.on('beforeExit', () => void fileLogger.close());
```

---

## Adapters

### Analytics — `createAnalyticsAdapter`

```typescript
export function createAnalyticsAdapter(
  config: AnalyticsAdapterConfig
): RuntimeEventHandler;

export interface AnalyticsAdapterConfig {
  readonly provider: AnalyticsProvider; // required
  readonly userId?: string; // default: 'anonymous'
  readonly globalProperties?: Record<string, unknown>; // default: {}
  readonly filter?: (event: RuntimeEvent) => boolean;
}

export interface AnalyticsProvider {
  track(
    event: string,
    properties: Record<string, unknown>
  ): void | Promise<void>;
  identify?(
    userId: string,
    traits: Record<string, unknown>
  ): void | Promise<void>;
}
```

`ANALYTICS_EVENT_NAMES: Readonly<Record<RuntimeEventType, string>>` maps
every event type to a human-readable analytics event name (this mapping is
typed against `Record<RuntimeEventType, string>`, so it cannot silently omit
a member of the union):

| `RuntimeEventType`         | Analytics event name       |
| -------------------------- | -------------------------- |
| `persona:activated`        | `Persona Activated`        |
| `persona:deactivated`      | `Persona Deactivated`      |
| `persona:message`          | `Persona Message Received` |
| `persona:response`         | `Persona Responded`        |
| `team:formed`              | `Team Formed`              |
| `team:disbanded`           | `Team Disbanded`           |
| `team:merge`               | `Team Responses Merged`    |
| `workflow:started`         | `Workflow Started`         |
| `workflow:step`            | `Workflow Step`            |
| `workflow:completed`       | `Workflow Completed`       |
| `workflow:failed`          | `Workflow Failed`          |
| `workflow:skipped`         | `Workflow Skipped`         |
| `workflow:gate`            | `Gate Evaluated`           |
| `workflow:retry`           | `Step Retry Scheduled`     |
| `workflow:escalation`      | `Step Escalated`           |
| `workflow:fallback`        | `Workflow Fallback Used`   |
| `workflow:iteration-limit` | `Iteration Limit Reached`  |
| `error`                    | `Runtime Error`            |

The handler calls
`provider.track(ANALYTICS_EVENT_NAMES[event.type], { ...globalProperties, ...summary.data, eventType: event.type, userId, timestamp })`.
`provider.track` failures are caught and logged
(`console.error('[AnalyticsAdapter] Failed to track event:', error)`), never
thrown back into the runtime.

```typescript
import { createAnalyticsAdapter } from '@pcl/sdk/runtime';

runtime.on(
  createAnalyticsAdapter({
    provider: segmentProvider,
    userId: currentUser.id,
    filter: (event) => event.type !== 'persona:message',
  })
);
```

### Error tracking — `createErrorTrackingAdapter`

```typescript
export function createErrorTrackingAdapter(
  config: ErrorTrackingAdapterConfig
): RuntimeEventHandler;

export interface ErrorTrackingAdapterConfig {
  readonly provider: ErrorTrackingProvider; // required
  readonly environment?: string; // default: 'development'
  readonly release?: string; // default: 'unknown'
  readonly globalTags?: Record<string, string>; // default: {}
  readonly captureBreadcrumbs?: boolean; // default: true
}

export interface ErrorTrackingProvider {
  captureException(
    error: Error,
    context?: Record<string, unknown>
  ): string | Promise<string>;
  captureMessage?(message: string, level: EventLevel): string | Promise<string>;
  setUser?(user: Record<string, unknown>): void;
  setContext?(key: string, context: Record<string, unknown>): void;
}

export interface Breadcrumb {
  readonly type: string;
  readonly timestamp: Date;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export function getBreadcrumbs(): readonly Breadcrumb[];
export function clearBreadcrumbs(): void;
```

`type: 'error'` events are captured with `event.error` directly.
`workflow:failed` events are captured by synthesizing an `Error` (`name`:
`errorCode ?? 'WorkflowError'`, `message`: the summary's `error` text) —
there is no separate `workflow:error` event; see
[Migration](#migration-from-the-previous-event-names).

Every other event, when `captureBreadcrumbs` is `true`, is appended as a
breadcrumb (ring buffer of `MAX_BREADCRUMBS = 50`, oldest dropped first);
the most recent `BREADCRUMBS_PER_ERROR = 10` breadcrumbs are attached to the
`context` passed to `captureException`. Capture failures are caught and
logged (`console.error('[ErrorTrackingAdapter] Failed to capture error:', captureError)`).

```typescript
import { createErrorTrackingAdapter } from '@pcl/sdk/runtime';

runtime.on(
  createErrorTrackingAdapter({
    provider: sentryProvider,
    environment: process.env.NODE_ENV ?? 'development',
    release: process.env.GIT_SHA,
  })
);
```

### Database — `createDatabaseAdapter`

```typescript
export function createDatabaseAdapter(config: DatabaseAdapterConfig): {
  handler: RuntimeEventHandler;
  close: () => Promise<void>;
};

export interface DatabaseAdapterConfig {
  readonly provider: DatabaseProvider; // required
  readonly eventsTable?: string; // default: 'pcl_events'
  readonly personaExecutionsTable?: string; // default: 'pcl_persona_executions'
  readonly workflowExecutionsTable?: string; // default: 'pcl_workflow_executions'
  readonly costsTable?: string; // default: 'pcl_costs'
  readonly batchSize?: number; // default: 10
  readonly flushInterval?: number; // default: 1000 (ms)
  readonly maxBufferedEvents?: number; // default: 1000
  readonly filter?: (event: RuntimeEvent) => boolean;
  readonly costCalculator?: CostCalculator;
}

export interface DatabaseProvider {
  insert(table: string, data: Record<string, unknown>): Promise<void>;
  insertMany?(
    table: string,
    data: readonly Record<string, unknown>[]
  ): Promise<void>;
  close?(): Promise<void>;
}
```

`getDroppedEventCount(): number` returns how many events were discarded
because the in-memory retry buffer exceeded `maxBufferedEvents` while
inserts kept failing.

**Buffering:** every matching event is added to a batch; the batch flushes
either when it reaches `batchSize` or every `flushInterval` ms (a `setInterval`
that is `.unref()`'d, so it never keeps the process alive). A failed flush
re-queues the batch at the front for the next attempt; once the buffer would
exceed `maxBufferedEvents`, the oldest buffered events are dropped instead
(counted by `getDroppedEventCount()`). `provider.insertMany` is used when
available, otherwise `provider.insert` is called once per row. All flush and
per-table write failures are caught and logged
(`console.error('[DatabaseAdapter] Failed to flush events:', ...)` /
`'Failed to store specialized record:'`), never thrown. `close()` stops the
flush timer, flushes once more, and calls `provider.close?.()`.

**Tables written** (column lists, not full schemas — types are whatever the
`DatabaseProvider` implementation persists them as):

| Table (config key, default)                           | Written on                                                                                                            | Columns                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventsTable` (`pcl_events`)                          | every event that passes `filter`                                                                                      | `type`, `level`, `message`, `timestamp`, `data` (JSON string)                                                                                                                                                                            |
| `personaExecutionsTable` (`pcl_persona_executions`)   | `persona:response`                                                                                                    | `personaId`, `personaName`, `responseId`, `runId`, `stepId`, `model`, `durationMs`, `promptTokens`, `completionTokens`, `cacheReadTokens`, `cacheWriteTokens`, `totalTokens`, `timestamp` (missing numeric fields are written as `null`) |
| `costsTable` (`pcl_costs`)                            | `persona:response`, only when `usage`, `model`, and `costCalculator` are all present and the calculated cost is known | `provider`, `model`, `personaId`, `runId`, `stepId`, `promptTokens`, `completionTokens`, `cacheReadTokens`, `cacheWriteTokens`, `cost`, `timestamp`                                                                                      |
| `workflowExecutionsTable` (`pcl_workflow_executions`) | `workflow:completed`, `workflow:failed`, `workflow:skipped`                                                           | `runId`, `workflow`, `status`, `durationMs`, `errorCode`, `fallbackUsed`, `timestamp`                                                                                                                                                    |

```typescript
import { createDatabaseAdapter } from '@pcl/sdk/runtime';

const db = createDatabaseAdapter({
  provider: postgresProvider,
  costCalculator: myCostCalculator,
  batchSize: 25,
});
runtime.on(db.handler);

process.on('beforeExit', () => void db.close());
```

---

## Data minimization

Every built-in logger and adapter in this document is built on
`describeRuntimeEvent`, which never includes prompt or response content,
workflow `input`/`output`, persona memory, or persona configuration —
only identifiers (`personaId`, `runId`, `stepId`, …), names, statuses,
durations, and token/cost counts. This is a deliberate choice, not an
omission: shipping content-free summaries to loggers/analytics/error
tracking/databases by default avoids leaking sensitive data into systems
that were not necessarily provisioned to hold it (GDPR art. 5(1)(c), data
minimization).

A host application that genuinely needs message or response content —
for debugging, audit, or product features — should subscribe to
`runtime.on(handler)` directly and read the full, typed `RuntimeEvent`
payload (e.g. `event.message.content`, `event.response.content`,
`event.workflow.input`/`output`) itself; the built-in handlers documented
above intentionally do not expose it. That host is then responsible for its
own redaction and retention policy.

Two building blocks in `@pcl/sdk/observability` help with this:

- `redact(text, options?)` (`src/observability/redaction.ts`) — best-effort
  masking of secrets (private keys, JWTs, bearer tokens, API keys, AWS/GitHub
  tokens) and personal data (emails, IBANs, payment card numbers) in a
  string. It is pattern matching, not anonymization — treat redacted output
  as reduced risk, not as safe to retain indefinitely (GDPR recital 26).
- `traceWorkflows(runtime, options?)` (`src/observability/workflow-tracing.ts`)
  — subscribes to `RuntimeEvent`s and emits OpenTelemetry spans (one per
  workflow run, one child span per step) with no prompt/response/input/output
  captured unless `{ captureContent: true }` is set, in which case content is
  redacted via `redact()` and truncated to `maxContentLength`. See
  [Governed Execution → Tracing](../guides/GOVERNED-EXECUTION.md#tracing) for
  the full span/attribute layout.

---

## Migration from the previous event names

An earlier draft of this document (and of `docs/guides/EVENT-SYSTEM.md`)
described a second, incompatible event union — `persona:before`,
`persona:after`, `persona:error`, `workflow:start`, `workflow:step` (with
`stepName`/`stepIndex`/`totalSteps`), `workflow:complete`, `workflow:error`,
`llm:call`, `llm:response`, `llm:error`, a `timestamp` field on every event,
and exported types like `PersonaBeforeEvent`/`LLMResponseEvent`/`WorkflowCompleteEvent`
— that the runtime never actually emitted. That union has been removed. The
table below maps each removed name to what to use instead.

| Removed                                                                                                                                                                                                              | Replacement                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:before`                                                                                                                                                                                                     | `persona:message` (fired when the persona receives the message that will drive its response; there is no separate "about to execute" event)                                                                                                  |
| `persona:after`                                                                                                                                                                                                      | `persona:response` — duration is `response.metadata.duration` (ms), not a `timestamp` diff                                                                                                                                                   |
| `persona:error`                                                                                                                                                                                                      | No equivalent event. A persona/provider failure surfaces as `workflow:step` with `status: 'failed'`, then `workflow:retry` (if retries remain) or `workflow:failed` with `errorCode: 'PROVIDER_INVOCATION'` (or another provider error code) |
| `workflow:start`                                                                                                                                                                                                     | `workflow:started`                                                                                                                                                                                                                           |
| `workflow:step` (old shape: `stepName`, `stepIndex`, `totalSteps`)                                                                                                                                                   | `workflow:step` (new shape: `step: WorkflowStepState` with `id`, `name`, `type`, `status`, `error`; use `workflow.steps.length` for a total and `workflow.currentStep` for the index)                                                        |
| `workflow:complete`                                                                                                                                                                                                  | `workflow:completed`                                                                                                                                                                                                                         |
| `workflow:error`                                                                                                                                                                                                     | `workflow:failed` (`error: string`, `errorCode?: string`)                                                                                                                                                                                    |
| `llm:call`                                                                                                                                                                                                           | No equivalent event. There is no pre-call hook; instrument the `Provider` implementation directly if you need this, or use `traceWorkflows` for span-level visibility                                                                        |
| `llm:response`                                                                                                                                                                                                       | `persona:response` — model is `response.metadata.model`, token usage is `response.metadata.usage` (`TokenUsage`)                                                                                                                             |
| `llm:error`                                                                                                                                                                                                          | No equivalent event; see `persona:error` row above — provider failures surface through the workflow step lifecycle, not a dedicated LLM event                                                                                                |
| `timestamp` field on every event                                                                                                                                                                                     | Removed. `RuntimeEvent` members carry no `timestamp` field; handlers that need one should read their own clock (`Date.now()`) when the event is received, or use `StructuredLoggerConfig.now` for logger output                              |
| `PersonaBeforeEvent`, `PersonaAfterEvent`, `PersonaErrorEvent`, `WorkflowStartEvent`, `WorkflowCompleteEvent`, `WorkflowErrorEvent`, `LLMCallEvent`, `LLMResponseEvent`, `LLMErrorEvent` (exported types)            | Removed. Use `Extract<RuntimeEvent, { type: '...' }>`, or the `TypedEventHandler<T>` helper documented above                                                                                                                                 |
| `PersonaBeforeListener`, `WorkflowCompleteListener`, `LLMResponseListener`, etc. (listener aliases)                                                                                                                  | Removed. Use `RuntimeEventHandler` or `TypedEventHandler<T>`                                                                                                                                                                                 |
| `runtime.once(event, listener)` / `runtime.off(event, listener)` / `runtime.listeners(event)` / `runtime.listenerCount(event)` / `runtime.removeAllListeners(event)` (Node `EventEmitter`-style, per-event-name API) | Removed. `runtime.on(handler)` returns an unsubscribe function in place of `off`; for per-type or filtered subscriptions and `clear()`, feed an `EventEmitter` (`runtime.on((event) => emitter.emit(event))`)                                |
