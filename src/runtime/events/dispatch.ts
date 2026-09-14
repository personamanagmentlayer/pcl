/**
 * Delivers a runtime event to its handlers.
 *
 * A handler that throws, or returns a promise that rejects, is reported through
 * `onError` and never prevents the other handlers from receiving the event,
 * nor changes the outcome of the operation that emitted it. Without this,
 * rejected asynchronous handlers (file, database and analytics sinks) became
 * unhandled promise rejections.
 *
 * @module @pcl/runtime/events/dispatch
 */

import type { RuntimeEvent, RuntimeEventHandler } from '../index.js';

export function dispatchRuntimeEvent(
  handlers: Iterable<RuntimeEventHandler>,
  event: RuntimeEvent,
  onError: (error: unknown, event: RuntimeEvent) => void
): void {
  for (const handler of handlers) {
    try {
      const result = handler(event);
      if (result && typeof result.then === 'function') {
        result.then(undefined, (error: unknown) => onError(error, event));
      }
    } catch (error) {
      onError(error, event);
    }
  }
}
