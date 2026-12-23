/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Event Types
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The event system consumes the events the runtime actually emits: there is a
 * single `RuntimeEvent` union, defined next to the code that emits it
 * (`src/runtime/index.ts`) and re-exported here.
 *
 * A previous revision declared a second, incompatible union (`persona:before`,
 * `workflow:start`, `llm:response`, …) that nothing emitted: handlers written
 * against it never matched a real event.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events
 */

import type { RuntimeEvent } from '../index.js';

export type { RuntimeEvent, RuntimeEventHandler } from '../index.js';

/** Every event type the runtime can emit. */
export type RuntimeEventType = RuntimeEvent['type'];

/** Event filter for selective subscription. */
export type EventFilter = (event: RuntimeEvent) => boolean;

/** Handler narrowed to one event type. */
export type TypedEventHandler<T extends RuntimeEventType> = (
  event: Extract<RuntimeEvent, { type: T }>
) => void | Promise<void>;
