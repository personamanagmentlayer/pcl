/**
 * Analytics, error tracking and database adapters: content-free output for
 * every runtime event.
 */

import {
  ANALYTICS_EVENT_NAMES,
  AnalyticsAdapter,
  createAnalyticsAdapter,
} from '../../../../src/runtime/events/adapters/analytics-adapter';
import {
  DatabaseAdapter,
  createDatabaseAdapter,
} from '../../../../src/runtime/events/adapters/database-adapter';
import {
  ErrorTrackingAdapter,
  createErrorTrackingAdapter,
} from '../../../../src/runtime/events/adapters/error-tracking-adapter';
import { CostCalculator } from '../../../../src/runtime/providers/cost-tracker';
import type { RuntimeEvent } from '../../../../src/runtime';
import { allEvents, eventOf, response, SECRET } from '../fixtures';

const deliver = async (
  handler: (event: RuntimeEvent) => void | Promise<void>,
  events: RuntimeEvent[]
) => {
  for (const event of events) await handler(event);
};

describe('AnalyticsAdapter', () => {
  it('tracks every event under its analytics name without content', async () => {
    const track = vi.fn();
    await deliver(
      createAnalyticsAdapter({
        provider: { track },
        userId: 'user-1',
        globalProperties: { app: 'pcl' },
      }),
      allEvents()
    );

    expect(track).toHaveBeenCalledTimes(allEvents().length);
    for (const [name, properties] of track.mock.calls) {
      expect(Object.values(ANALYTICS_EVENT_NAMES)).toContain(name);
      expect(properties).toMatchObject({ app: 'pcl', userId: 'user-1' });
    }
    expect(JSON.stringify(track.mock.calls)).not.toContain(SECRET);
    expect(track).toHaveBeenCalledWith(
      'Gate Evaluated',
      expect.objectContaining({
        eventType: 'workflow:gate',
        gate: 'tests',
        status: 'fail',
      })
    );
  });

  it('applies the filter', async () => {
    const track = vi.fn();
    await deliver(
      new AnalyticsAdapter({
        provider: { track },
        filter: (event) => event.type === 'workflow:failed',
      }).getHandler(),
      allEvents()
    );
    expect(track.mock.calls.map(([name]) => name)).toEqual(['Workflow Failed']);
  });

  it('logs provider failures instead of throwing', async () => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const handler = createAnalyticsAdapter({
      provider: {
        track: () => {
          throw new Error('network down');
        },
      },
    });
    await expect(handler(eventOf('workflow:started'))).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('ErrorTrackingAdapter', () => {
  it('is a handler that carries its breadcrumb buffer', async () => {
    const tracker = createErrorTrackingAdapter({
      provider: { captureException: () => 'id' },
    });
    expect(typeof tracker).toBe('function');
    await tracker(eventOf('workflow:started'));
    expect(tracker.getBreadcrumbs().map((crumb) => crumb.type)).toEqual([
      'workflow:started',
    ]);
    tracker.clearBreadcrumbs();
    expect(tracker.getBreadcrumbs()).toEqual([]);
  });

  it('captures runtime errors and failed runs with content-free context', async () => {
    // Typed, or `mock.calls` is `[]` and indexing an argument checks nothing.
    const captureException = vi.fn(
      (_error: unknown, _context?: Record<string, unknown>) => 'id'
    );
    const setContext = vi.fn();
    await deliver(
      createErrorTrackingAdapter({
        provider: { captureException, setContext },
        environment: 'production',
        release: '1.2.3',
        globalTags: { region: 'eu' },
      }),
      allEvents()
    );

    expect(setContext).toHaveBeenCalledWith('pcl', {
      environment: 'production',
      release: '1.2.3',
      region: 'eu',
    });
    expect(captureException).toHaveBeenCalledTimes(2);

    const [failedRun, runtimeError] = captureException.mock.calls;
    expect(failedRun[0]).toBeInstanceOf(Error);
    expect((failedRun[0] as Error).name).toBe('GATE_FAILED');
    expect(failedRun[1]).toMatchObject({
      eventType: 'workflow:failed',
      runId: 'run-1',
      errorCode: 'GATE_FAILED',
      region: 'eu',
    });
    expect((runtimeError[0] as Error).message).toBe('handler crashed');
    expect(JSON.stringify(captureException.mock.calls)).not.toContain(SECRET);
  });

  it('keeps at most 50 content-free breadcrumbs', async () => {
    const adapter = new ErrorTrackingAdapter({
      provider: { captureException: () => 'id' },
    });
    const handler = adapter.getHandler();
    for (let i = 0; i < 60; i++) await handler(eventOf('persona:response'));

    expect(adapter.getBreadcrumbs()).toHaveLength(50);
    expect(JSON.stringify(adapter.getBreadcrumbs())).not.toContain(SECRET);
    adapter.clearBreadcrumbs();
    expect(adapter.getBreadcrumbs()).toEqual([]);
  });

  it('does not record breadcrumbs when disabled', async () => {
    const adapter = new ErrorTrackingAdapter({
      provider: { captureException: () => 'id' },
      captureBreadcrumbs: false,
    });
    await adapter.getHandler()(eventOf('workflow:started'));
    expect(adapter.getBreadcrumbs()).toEqual([]);
  });
});

describe('DatabaseAdapter', () => {
  const adapters: DatabaseAdapter[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(adapters.splice(0).map((adapter) => adapter.close()));
  });

  const create = (
    config: Partial<ConstructorParameters<typeof DatabaseAdapter>[0]> = {}
  ) => {
    const rows: Array<[string, Record<string, unknown>]> = [];
    const provider = {
      insert: vi.fn(async (table: string, data: Record<string, unknown>) => {
        rows.push([table, data]);
      }),
    };
    const adapter = new DatabaseAdapter({
      provider,
      flushInterval: 60_000,
      ...config,
    });
    adapters.push(adapter);
    return { adapter, handler: adapter.getHandler(), rows, provider };
  };

  it('persists event summaries without content', async () => {
    const { adapter, handler, rows } = create({ batchSize: 100 });
    await deliver(handler, allEvents());
    await adapter.flush();

    const events = rows.filter(([table]) => table === 'pcl_events');
    expect(events).toHaveLength(allEvents().length);
    expect(events[0][1]).toMatchObject({
      type: 'persona:activated',
      level: 'info',
    });
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });

  it('flushes when the batch is full', async () => {
    const { handler, rows } = create({ batchSize: 2 });
    await deliver(handler, [
      eventOf('workflow:started'),
      eventOf('workflow:skipped'),
    ]);
    expect(rows.filter(([table]) => table === 'pcl_events')).toHaveLength(2);
  });

  it('records persona executions, workflow runs and priced costs', async () => {
    const { handler, rows } = create({ costCalculator: new CostCalculator() });
    await deliver(handler, [
      eventOf('persona:response'),
      eventOf('workflow:completed'),
      eventOf('workflow:failed'),
    ]);

    const byTable = (name: string) =>
      rows.filter(([table]) => table === name).map(([, data]) => data);
    expect(byTable('pcl_persona_executions')).toEqual([
      expect.objectContaining({
        personaName: 'Writer',
        runId: 'run-1',
        stepId: 'run-1:1',
        model: 'claude-haiku-4-5',
        promptTokens: 100,
        cacheReadTokens: 80,
        totalTokens: 120,
      }),
    ]);
    expect(byTable('pcl_workflow_executions')).toEqual([
      expect.objectContaining({
        runId: 'run-1',
        status: 'completed',
        fallbackUsed: true,
        errorCode: null,
      }),
      expect.objectContaining({ status: 'failed', errorCode: 'GATE_FAILED' }),
    ]);
    const [cost] = byTable('pcl_costs');
    expect(cost).toMatchObject({
      model: 'claude-haiku-4-5',
      provider: 'anthropic',
    });
    expect(cost.cost).toBeGreaterThan(0);
  });

  it('writes no cost record without a calculator or for unpriced models', async () => {
    const withoutCalculator = create();
    await withoutCalculator.handler(eventOf('persona:response'));
    expect(
      withoutCalculator.rows.some(([table]) => table === 'pcl_costs')
    ).toBe(false);

    const unpriced = create({ costCalculator: new CostCalculator({}) });
    await unpriced.handler({
      ...eventOf('persona:response'),
      response: {
        ...response,
        metadata: { ...response.metadata, model: 'unknown' },
      },
    });
    expect(unpriced.rows.some(([table]) => table === 'pcl_costs')).toBe(false);
  });

  it('keeps failed batches within the buffer bound and counts dropped events', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The signature is declared, or `mock.calls` is `[]` and the assertion on
    // the batch below indexes nothing.
    const insertMany = vi.fn(
      async (_table: string, _rows: readonly unknown[]): Promise<void> => {
        throw new Error('database down');
      }
    );
    const adapter = new DatabaseAdapter({
      provider: { insert: async () => undefined, insertMany },
      batchSize: 1_000,
      maxBufferedEvents: 3,
      flushInterval: 60_000,
    });
    adapters.push(adapter);
    const handler = adapter.getHandler();

    await deliver(handler, [
      eventOf('workflow:started'),
      eventOf('workflow:started'),
    ]);
    await adapter.flush();
    await deliver(handler, [
      eventOf('workflow:started'),
      eventOf('workflow:started'),
    ]);

    expect(adapter.getDroppedEventCount()).toBe(1);
    await adapter.flush();
    expect(insertMany.mock.calls.at(-1)?.[1]).toHaveLength(3);
  });

  it('flushes and closes the provider on close', async () => {
    const close = vi.fn(async () => undefined);
    const insert = vi.fn(async () => undefined);
    const db = createDatabaseAdapter({
      provider: { insert, close },
      batchSize: 100,
      flushInterval: 60_000,
    });
    await db.handler(eventOf('workflow:started'));
    await db.close();
    expect(insert).toHaveBeenCalledWith(
      'pcl_events',
      expect.objectContaining({ type: 'workflow:started' })
    );
    expect(close).toHaveBeenCalled();
  });

  it('exposes flush and the dropped-event count on what the factory returns', async () => {
    const insert = vi.fn(async () => {
      throw new Error('backend down');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = createDatabaseAdapter({
      provider: { insert },
      batchSize: 100,
      flushInterval: 60_000,
      maxBufferedEvents: 1,
    });
    await db.handler(eventOf('workflow:started'));
    await db.handler(eventOf('workflow:completed'));
    await db.flush();
    expect(insert).toHaveBeenCalled();
    expect(db.getDroppedEventCount()).toBeGreaterThan(0);
    error.mockRestore();
  });
});
