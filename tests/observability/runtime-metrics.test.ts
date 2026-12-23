/**
 * The `pcl_*` instruments fed from what actually happens: a real runtime's
 * event stream, a real scheduler, a real cost registry — read back through a
 * real SDK meter provider, not asserted as "does not throw".
 */

import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  type DataPoint,
  type Histogram,
  MeterProvider,
  MetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  getMetricsCollector,
  SECONDS_BUCKETS,
} from '../../src/observability/metrics';
import {
  recordCostMetrics,
  recordRuntimeMetrics,
  recordSchedulerMetrics,
} from '../../src/observability/runtime-metrics';
import { createRuntime, type Runtime } from '../../src/runtime';
import { CostTrackerRegistry } from '../../src/runtime/providers/cost-tracker';
import { MockProvider } from '../../src/runtime/providers/mock';
import { TaskScheduler } from '../../src/runtime/scheduler';
import { parseAnalysed } from '../helpers/analysed';

class TestReader extends MetricReader {
  constructor() {
    super({
      aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE,
    });
  }
  protected async onShutdown(): Promise<void> {}
  protected async onForceFlush(): Promise<void> {}
}

let reader: TestReader;
let provider: MeterProvider;

beforeEach(() => {
  reader = new TestReader();
  provider = new MeterProvider({ readers: [reader] });
  metrics.disable();
  metrics.setGlobalMeterProvider(provider);
});

afterEach(async () => {
  metrics.disable();
  await provider.shutdown();
});

/** Every data point of one instrument, by its attributes. */
async function points(name: string): Promise<DataPoint<unknown>[]> {
  const { resourceMetrics } = await reader.collect();
  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as DataPoint<unknown>[]);
}

async function value(
  name: string,
  attributes: Record<string, string>
): Promise<unknown> {
  const match = (await points(name)).find((point) =>
    Object.entries(attributes).every(([k, v]) => point.attributes[k] === v)
  );
  return match?.value;
}

const PROGRAM = `
persona Echo { intent: "Answer" }
persona Other { intent: "Answer too" }
team Pair {
  members: [Echo, Other]
  merge: chain
}
workflow Flow {
  steps: Echo
}
`;

function runtimeWith(answer: MockProvider): Runtime {
  const parsed = parseAnalysed(PROGRAM);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error('fixture does not parse');
  }
  const runtime = createRuntime();
  runtime.setDefaultProvider(answer);
  runtime.load(parsed.value.program);
  return runtime;
}

describe('recordRuntimeMetrics', () => {
  it('feeds persona, provider, team and workflow instruments from real events', async () => {
    const mock = new MockProvider();
    vi.spyOn(mock, 'generateResponse').mockResolvedValue({
      content: 'ok',
      finishReason: 'stop',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      metadata: { model: 'mock-1' },
    });
    const runtime = runtimeWith(mock);
    const stop = recordRuntimeMetrics(runtime);

    runtime.activate('Echo');

    expect((await runtime.send('Echo', 'hi')).ok).toBe(true);
    expect(runtime.activateTeam('Pair').ok).toBe(true);
    expect((await runtime.sendToTeam('Pair', 'hi')).ok).toBe(true);
    expect((await runtime.runWorkflow('Flow', 'hi')).ok).toBe(true);

    expect(
      await value('pcl_persona_messages_total', { persona_id: 'Echo' })
    ).toBe(3);
    expect(
      await value('pcl_persona_tokens_used_total', { persona_id: 'Echo' })
    ).toBe(45);
    expect(
      await value('pcl_provider_requests_total', {
        provider: 'mock',
        model: 'mock-1',
      })
    ).toBe(4);
    expect(
      await value('pcl_provider_tokens_total', {
        provider: 'mock',
        model: 'mock-1',
        type: 'input',
      })
    ).toBe(40);
    expect(
      await value('pcl_team_merges_total', {
        team_id: 'Pair',
        merge_mode: 'chain',
      })
    ).toBe(1);
    expect(
      await value('pcl_workflow_executions_total', {
        workflow_name: 'Flow',
        status: 'completed',
      })
    ).toBe(1);
    expect(
      await value('pcl_workflow_steps_total', {
        workflow_name: 'Flow',
        step_name: 'Echo',
      })
    ).toBe(1);
    expect(await value('pcl_active_workflows', { workflow_name: 'Flow' })).toBe(
      0
    );
    stop();
  });

  it('counts a provider failure by provider and reason, before the error is thrown', async () => {
    const mock = new MockProvider();
    vi.spyOn(mock, 'generateResponse').mockRejectedValue(
      new Error('upstream said: secret prompt text')
    );
    const runtime = runtimeWith(mock);
    const stop = recordRuntimeMetrics(runtime);

    runtime.activate('Echo');

    expect((await runtime.send('Echo', 'hi')).ok).toBe(false);

    expect(
      await value('pcl_provider_errors_total', {
        provider: 'mock',
        error_type: 'exception',
      })
    ).toBe(1);
    // Nothing of the provider's message reaches a label.
    const labels = JSON.stringify(
      (await points('pcl_provider_errors_total')).map((p) => p.attributes)
    );
    expect(labels).not.toContain('secret');
    stop();
  });

  it('counts a finish-reason error as its own reason', async () => {
    const mock = new MockProvider();
    vi.spyOn(mock, 'generateResponse').mockResolvedValue({
      content: '',
      finishReason: 'error',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    });
    const runtime = runtimeWith(mock);
    const stop = recordRuntimeMetrics(runtime);

    runtime.activate('Echo');

    expect((await runtime.send('Echo', 'hi')).ok).toBe(false);
    expect(
      await value('pcl_provider_errors_total', { error_type: 'finish-error' })
    ).toBe(1);
    stop();
  });

  it('records durations in seconds, in buckets meant for seconds', async () => {
    const mock = new MockProvider();
    vi.spyOn(mock, 'generateResponse').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {
        content: 'ok',
        finishReason: 'stop' as const,
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    });
    const runtime = runtimeWith(mock);
    const stop = recordRuntimeMetrics(runtime);
    runtime.activate('Echo');
    await runtime.send('Echo', 'hi');

    const [point] = await points('pcl_persona_response_duration_seconds');
    const histogram = point!.value as Histogram;
    expect(histogram.buckets.boundaries).toEqual([...SECONDS_BUCKETS]);
    // ~0.03 s: above the 0.025 bound, far below the SDK default's first
    // bound of 5 — which is where every call landed when the bounds were
    // milliseconds.
    expect(histogram.sum!).toBeGreaterThan(0.02);
    expect(histogram.sum!).toBeLessThan(5);
    const firstNonEmpty = histogram.buckets.counts.findIndex((c) => c > 0);
    expect(histogram.buckets.boundaries[firstNonEmpty]).toBeGreaterThan(0.025);
    stop();
  });

  it('takes off the active gauges what a dropped runtime left on them', async () => {
    const runtime = runtimeWith(new MockProvider());
    const stop = recordRuntimeMetrics(runtime);
    runtime.activate('Echo');
    expect(await value('pcl_active_personas', { persona_id: 'Echo' })).toBe(1);

    stop();

    expect(await value('pcl_active_personas', { persona_id: 'Echo' })).toBe(0);
    // Unsubscribed: what happens next is not recorded.
    await runtime.send('Echo', 'hi');
    expect(
      await value('pcl_persona_messages_total', { persona_id: 'Echo' })
    ).toBeUndefined();
  });

  it('counts an escalation by origin, target and outcome', async () => {
    const confident = (name: string, value: number) => {
      const mock = new MockProvider();
      Object.defineProperty(mock, 'name', { value: name });
      Object.defineProperty(mock, 'capabilities', {
        value: {
          ...mock.capabilities,
          confidence: { measured: 'test', estimate: null },
        },
      });
      vi.spyOn(mock, 'generateResponse').mockResolvedValue({
        content: `${name} answer`,
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        confidence: {
          value,
          source: 'measured',
          basis: 'test',
          provider: name,
        },
      });
      return mock;
    };
    const parsed = parseAnalysed(
      'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n'
    );
    if (!parsed.ok || parsed.value.errors.length > 0) {
      throw new Error('fixture does not parse');
    }
    const runtime = createRuntime({
      providers: new Map([
        ['drafts', confident('drafts', 0.1)],
        ['seniors', confident('seniors', 0.9)],
      ]),
    });
    runtime.load(parsed.value.program);
    const stop = recordRuntimeMetrics(runtime);

    runtime.activate('D');
    expect((await runtime.send('D', 'hi')).ok).toBe(true);

    expect(
      await value('pcl_persona_escalations_total', {
        persona_id: 'D',
        target: 'Senior',
        outcome: 'escalated',
      })
    ).toBe(1);
    stop();
  });

  it('records into the provider registered after it subscribed', async () => {
    // Subscribed while no SDK is registered: the OpenTelemetry metrics API
    // has no proxy, and a collector made then would record into nothing.
    metrics.disable();
    const runtime = runtimeWith(new MockProvider());
    const stop = recordRuntimeMetrics(runtime);
    metrics.setGlobalMeterProvider(provider);

    runtime.activate('Echo');
    await runtime.send('Echo', 'hi');
    expect(
      await value('pcl_persona_messages_total', { persona_id: 'Echo' })
    ).toBe(1);
    stop();
  });
});

describe('recordSchedulerMetrics', () => {
  it('follows queued, running, completed and failed tasks', async () => {
    const scheduler = new TaskScheduler({ maxConcurrent: 1 });
    const stop = recordSchedulerMetrics(scheduler);

    await scheduler.schedule({ priority: 'high', fn: async () => 'done' });
    await expect(
      scheduler.schedule({
        priority: 'low',
        fn: async () => {
          throw new Error('no');
        },
      })
    ).rejects.toThrow('no');

    expect(
      await value('pcl_scheduler_completed_total', { priority: 'high' })
    ).toBe(1);
    expect(await value('pcl_scheduler_failed_total', { priority: 'low' })).toBe(
      1
    );
    expect(await value('pcl_scheduler_running', { priority: 'high' })).toBe(0);
    expect(await value('pcl_scheduler_queued', { priority: 'low' })).toBe(0);
    stop();
  });

  it('takes a cancelled task off the queue gauge', async () => {
    const scheduler = new TaskScheduler({ maxConcurrent: 1 });
    const stop = recordSchedulerMetrics(scheduler);
    let release!: () => void;
    const blocking = scheduler.schedule({
      priority: 'normal',
      fn: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const waiting = scheduler.schedule({
      priority: 'normal',
      fn: async () => undefined,
    });
    waiting.catch(() => undefined);
    expect(await value('pcl_scheduler_queued', { priority: 'normal' })).toBe(1);

    scheduler.cancelAll();
    expect(await value('pcl_scheduler_queued', { priority: 'normal' })).toBe(0);
    release();
    await blocking;
    stop();
  });
});

describe('recordCostMetrics', () => {
  it('adds the cost of a priced call, and nothing for an unpriced one', async () => {
    const registry = new CostTrackerRegistry();
    const stop = recordCostMetrics(registry);

    registry.recordCall('anthropic', 'claude-3-5-sonnet-20241022', {
      promptTokens: 1_000_000,
      completionTokens: 0,
      totalTokens: 1_000_000,
    });
    registry.recordCall('anthropic', 'no-such-model', {
      promptTokens: 1_000,
      completionTokens: 0,
      totalTokens: 1_000,
    });
    registry.recordCall('anthropic', 'claude-3-5-sonnet-20241022', undefined);

    const cost = await value('pcl_provider_cost_usd', {
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    });
    expect(cost).toBe(registry.getGlobal().getStats().totalCost);
    expect(cost).toBeGreaterThan(0);
    expect(
      await value('pcl_provider_cost_usd', { model: 'no-such-model' })
    ).toBeUndefined();

    stop();
    registry.recordCall('anthropic', 'claude-3-5-sonnet-20241022', {
      promptTokens: 1,
      completionTokens: 0,
      totalTokens: 1,
    });
    expect(
      await value('pcl_provider_cost_usd', {
        model: 'claude-3-5-sonnet-20241022',
      })
    ).toBe(cost);
  });
});

describe('getMetricsCollector', () => {
  it('is rebuilt when the registered meter provider changes', () => {
    const first = getMetricsCollector();
    metrics.disable();
    const second = getMetricsCollector();
    expect(second).not.toBe(first);
    expect(getMetricsCollector()).toBe(second);
  });
});
