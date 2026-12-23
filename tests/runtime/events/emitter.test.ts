/**
 * Event Emitter Tests
 */

import {
  EventEmitter,
  createEventEmitter,
} from '../../../src/runtime/events/emitter';
import type { RuntimeEvent } from '../../../src/runtime/events/types';
import { eventOf } from './fixtures';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('EventEmitter', () => {
  let emitter: EventEmitter;

  beforeEach(() => {
    emitter = createEventEmitter();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    emitter.clear();
    vi.restoreAllMocks();
  });

  describe('subscription', () => {
    it('delivers events to every subscriber', () => {
      const a = vi.fn();
      const b = vi.fn();
      emitter.on(a);
      emitter.on(b);
      const event = eventOf('workflow:started');

      emitter.emit(event);

      expect(a).toHaveBeenCalledWith(event);
      expect(b).toHaveBeenCalledWith(event);
      expect(emitter.getStats().handlerCount).toBe(2);
    });

    it('unsubscribes with the returned function, off() and clear()', () => {
      const a = vi.fn();
      const b = vi.fn();
      const unsubscribe = emitter.on(a);
      emitter.on(b);

      unsubscribe();
      emitter.off(b);
      emitter.emit(eventOf('workflow:started'));

      expect(a).not.toHaveBeenCalled();
      expect(b).not.toHaveBeenCalled();

      emitter.on(a);
      emitter.onType('workflow:gate', vi.fn());
      emitter.clear();
      expect(emitter.getStats()).toMatchObject({
        handlerCount: 0,
        typedHandlerCounts: {},
      });
    });

    it('subscribes the same handler once', () => {
      const handler = vi.fn();
      emitter.on(handler);
      emitter.on(handler);
      emitter.emit(eventOf('workflow:started'));
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('filters events', () => {
      const handler = vi.fn();
      const unsubscribe = emitter.onFiltered(
        (event) => event.type.startsWith('workflow:'),
        handler
      );

      emitter.emit(eventOf('persona:message'));
      emitter.emit(eventOf('workflow:gate'));
      expect(handler.mock.calls.map(([e]) => e.type)).toEqual([
        'workflow:gate',
      ]);

      unsubscribe();
      emitter.emit(eventOf('workflow:gate'));
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('narrows typed subscriptions to one event type', () => {
      const gates: string[] = [];
      const unsubscribe = emitter.onType('workflow:gate', (event) => {
        gates.push(`${event.gate}:${event.status}`);
      });
      emitter.onType('workflow:gate', vi.fn());

      emitter.emit(eventOf('workflow:started'));
      emitter.emit(eventOf('workflow:gate'));

      expect(gates).toEqual(['tests:fail']);
      expect(emitter.getStats().typedHandlerCounts).toEqual({
        'workflow:gate': 2,
      });

      unsubscribe();
      emitter.emit(eventOf('workflow:gate'));
      expect(gates).toHaveLength(1);
    });
  });

  describe('error isolation', () => {
    it('reports a throwing handler as an error event and keeps delivering', () => {
      const errors: RuntimeEvent[] = [];
      const later = vi.fn();
      emitter.on(function failing(event) {
        if (event.type !== 'error') throw new Error('observer bug');
      });
      emitter.on(later);
      emitter.onType('error', (event) => {
        errors.push(event);
      });

      emitter.emit(eventOf('workflow:started'));

      expect(later).toHaveBeenCalled();
      expect(errors).toEqual([
        expect.objectContaining({
          type: 'error',
          context: { event: 'workflow:started', handler: 'failing' },
        }),
      ]);
      expect(emitter.getStats().errorCount).toBe(1);
    });

    it('reports a rejected asynchronous handler', async () => {
      const errors: RuntimeEvent[] = [];
      emitter.on(async (event) => {
        if (event.type !== 'error') throw new Error('sink down');
      });
      emitter.onType('error', (event) => {
        errors.push(event);
      });

      emitter.emit(eventOf('workflow:completed'));
      await flush();

      expect(errors).toHaveLength(1);
      expect(emitter.getStats().errorCount).toBe(1);
    });

    it('wraps non-Error throws', () => {
      const errors: Array<Extract<RuntimeEvent, { type: 'error' }>> = [];
      emitter.on((event) => {
        if (event.type !== 'error') throw 'plain string';
      });
      emitter.onType('error', (event) => {
        errors.push(event);
      });

      emitter.emit(eventOf('workflow:started'));

      expect(errors[0].error).toBeInstanceOf(Error);
      expect(errors[0].error.message).toBe('plain string');
    });

    it('does not loop when a handler fails on error events', () => {
      const handler = vi.fn(() => {
        throw new Error('always fails');
      });
      emitter.on(handler);

      emitter.emit(eventOf('workflow:started'));

      // workflow:started fails, the error event fails once, nothing more
      expect(handler).toHaveBeenCalledTimes(2);
      expect(emitter.getStats().errorCount).toBe(2);
    });
  });

  describe('emitAsync', () => {
    it('waits for asynchronous handlers and applies filters', async () => {
      const order: string[] = [];
      emitter.on(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('slow');
      });
      emitter.onFiltered(
        (event) => event.type === 'persona:message',
        () => {
          order.push('filtered');
        }
      );

      await emitter.emitAsync(eventOf('workflow:started'));

      expect(order).toEqual(['slow']);
      expect(emitter.getStats().emitCount).toBe(1);
    });

    it('reports synchronous and asynchronous failures without rejecting', async () => {
      emitter.on((event) => {
        if (event.type !== 'error') throw new Error('sync');
      });
      emitter.on(async (event) => {
        if (event.type !== 'error') throw new Error('async');
      });

      await expect(
        emitter.emitAsync(eventOf('workflow:started'))
      ).resolves.toBeUndefined();
      expect(emitter.getStats().errorCount).toBe(2);
    });
  });

  describe('statistics', () => {
    it('counts emissions and resets', () => {
      emitter.emit(eventOf('workflow:started'));
      emitter.emit(eventOf('workflow:completed'));
      expect(emitter.getStats().emitCount).toBe(2);

      emitter.resetStats();
      expect(emitter.getStats()).toMatchObject({ emitCount: 0, errorCount: 0 });
    });
  });
});
