/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Event Emitter
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Type-safe event emitter for runtime events: fan out the events of a runtime
 * to handlers with filters, per-type subscriptions and error isolation.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events
 */

import type {
  EventFilter,
  RuntimeEvent,
  RuntimeEventHandler,
  RuntimeEventType,
  TypedEventHandler,
} from './types.js';
import { requireHandler } from './dispatch.js';

/**
 * Event emitter with type-safe handlers and filtering
 *
 * @example
 * ```typescript
 * const emitter = createEventEmitter();
 * runtime.on((event) => emitter.emit(event));
 * emitter.onType('workflow:failed', (event) => alert(event.errorCode));
 * ```
 */
export class EventEmitter {
  private readonly handlers: Set<RuntimeEventHandler> = new Set();
  private readonly filteredHandlers: Map<RuntimeEventHandler, EventFilter> =
    new Map();
  private readonly typedHandlers: Map<string, Set<RuntimeEventHandler>> =
    new Map();
  private emitCount = 0;
  private errorCount = 0;

  /**
   * Subscribe to all events
   *
   * @returns Unsubscribe function
   */
  on(handler: RuntimeEventHandler): () => void {
    this.handlers.add(requireHandler(handler, 'emitter.on()'));
    return () => this.off(handler);
  }

  /**
   * Subscribe to events matching a filter
   *
   * @example
   * ```typescript
   * emitter.onFiltered(
   *   (event) => event.type.startsWith('workflow:'),
   *   (event) => console.log(event.type)
   * );
   * ```
   */
  onFiltered(filter: EventFilter, handler: RuntimeEventHandler): () => void {
    requireHandler(
      filter,
      'emitter.onFiltered()',
      'as its first argument (the filter)'
    );
    requireHandler(handler, 'emitter.onFiltered()', 'as its second argument');
    this.handlers.add(handler);
    this.filteredHandlers.set(handler, filter);
    return () => this.off(handler);
  }

  /**
   * Subscribe to a specific event type (type-safe)
   *
   * @example
   * ```typescript
   * emitter.onType('workflow:gate', (event) => {
   *   // event is narrowed to the workflow:gate variant
   *   console.log(event.gate, event.status);
   * });
   * ```
   */
  onType<T extends RuntimeEventType>(
    type: T,
    handler: TypedEventHandler<T>
  ): () => void {
    requireHandler(handler, 'emitter.onType()', 'as its second argument');
    if (!this.typedHandlers.has(type)) {
      this.typedHandlers.set(type, new Set());
    }

    const wrappedHandler: RuntimeEventHandler = (event: RuntimeEvent) => {
      if (event.type === type) {
        return handler(event as Extract<RuntimeEvent, { type: T }>);
      }
    };

    this.typedHandlers.get(type)!.add(wrappedHandler);
    this.handlers.add(wrappedHandler);

    return () => {
      this.typedHandlers.get(type)?.delete(wrappedHandler);
      this.handlers.delete(wrappedHandler);
    };
  }

  /**
   * Unsubscribe a handler
   */
  off(handler: RuntimeEventHandler): void {
    this.handlers.delete(handler);
    this.filteredHandlers.delete(handler);

    for (const handlers of this.typedHandlers.values()) {
      handlers.delete(handler);
    }
  }

  /**
   * Remove all event handlers
   */
  clear(): void {
    this.handlers.clear();
    this.filteredHandlers.clear();
    this.typedHandlers.clear();
  }

  /**
   * Emit an event to all subscribers. Handler failures, synchronous or
   * asynchronous, are counted and reported as `error` events.
   */
  emit(event: RuntimeEvent): void {
    this.emitCount++;

    for (const handler of this.handlers) {
      const filter = this.filteredHandlers.get(handler);
      if (filter && !filter(event)) {
        continue;
      }

      try {
        const result = handler(event);
        if (result instanceof Promise) {
          result.catch((error: unknown) =>
            this.reportHandlerError(error, event, handler)
          );
        }
      } catch (error) {
        this.reportHandlerError(error, event, handler);
      }
    }
  }

  /**
   * Emit an event and wait for every asynchronous handler
   */
  async emitAsync(event: RuntimeEvent): Promise<void> {
    this.emitCount++;

    const pending: Promise<void>[] = [];

    for (const handler of this.handlers) {
      const filter = this.filteredHandlers.get(handler);
      if (filter && !filter(event)) {
        continue;
      }

      try {
        const result = handler(event);
        if (result instanceof Promise) {
          pending.push(
            result.catch((error: unknown) =>
              this.reportHandlerError(error, event, handler)
            )
          );
        }
      } catch (error) {
        this.reportHandlerError(error, event, handler);
      }
    }

    await Promise.all(pending);
  }

  /**
   * Get statistics about event emission
   */
  getStats(): {
    handlerCount: number;
    emitCount: number;
    errorCount: number;
    typedHandlerCounts: Record<string, number>;
  } {
    const typedHandlerCounts: Record<string, number> = {};
    for (const [type, handlers] of this.typedHandlers) {
      typedHandlerCounts[type] = handlers.size;
    }

    return {
      handlerCount: this.handlers.size,
      emitCount: this.emitCount,
      errorCount: this.errorCount,
      typedHandlerCounts,
    };
  }

  /**
   * Reset statistics
   */
  resetStats(): void {
    this.emitCount = 0;
    this.errorCount = 0;
  }

  private reportHandlerError(
    error: unknown,
    event: RuntimeEvent,
    handler: RuntimeEventHandler
  ): void {
    this.errorCount++;
    console.error('[PCL EventEmitter] Handler error:', error);

    // An error handler that fails must not trigger another error event.
    if (event.type !== 'error') {
      this.emit({
        type: 'error',
        error: error instanceof Error ? error : new Error(String(error)),
        context: { event: event.type, handler: handler.name },
      });
    }
  }
}

/**
 * Create a new event emitter
 */
export function createEventEmitter(): EventEmitter {
  return new EventEmitter();
}
