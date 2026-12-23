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
import { WorkflowConfigurationError } from '../workflow/errors.js';

/**
 * Refuses, at subscription, a handler that is not a function.
 *
 * Without it a plain-JavaScript `runtime.on('workflow:step', fn)` stored the
 * string as the handler and every later event failed into the error path, or
 * — where observation errors are swallowed — vanished without a trace.
 */
export function requireHandler<H>(
  handler: H,
  subscription: string,
  position = 'as its only argument'
): H {
  if (typeof handler === 'function') return handler;
  const received =
    handler === null
      ? 'null'
      : typeof handler === 'string'
        ? `the string ${JSON.stringify(handler.length > 40 ? `${handler.slice(0, 40)}…` : handler)}`
        : `a value of type ${typeof handler}`;
  const typed =
    typeof handler === 'string' && position === 'as its only argument'
      ? ' To receive one event type, test event.type inside the handler, or use createEventEmitter().onType(type, handler).'
      : '';
  throw new WorkflowConfigurationError(
    `${subscription} takes a handler function ${position}; received ${received}.${typed}`
  );
}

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
