/**
 * `RuntimeConfig.scheduler`: a host-supplied bulkhead over provider calls.
 *
 * Every provider call a persona makes waits for a slot; only the call is
 * held, so a team's members answer one at a time under `maxConcurrent: 1`,
 * the `pcl_scheduler_*` bridge sees each call, and a call aborted while it
 * waits is a cancellation that never reaches the provider.
 */

import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  TaskScheduler,
  WorkflowCancelledError,
  WorkflowConfigurationError,
} from '../../src/runtime';
import { recordSchedulerMetrics } from '../../src/observability/runtime-metrics';
import type { MetricsCollector } from '../../src/observability/metrics';
import { parseAnalysed } from '../helpers/analysed';

/** Counts how many calls are inside the provider at once. */
class GaugedProvider extends ScriptedProvider {
  inside = 0;
  peak = 0;
  calls = 0;
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.calls += 1;
    this.inside += 1;
    this.peak = Math.max(this.peak, this.inside);
    try {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return await super.generateResponse(request);
    } finally {
      this.inside -= 1;
    }
  }
}

const SOURCE = `
persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
team Panel {
  members: [A, B, C]
  merge: append
}
workflow W {
  steps: Panel
}`;

function load(scheduler?: TaskScheduler) {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok || parsed.value.errors.length > 0) throw new Error('parse');
  const provider = new GaugedProvider({
    script: {
      A: [{ content: 'a' }],
      B: [{ content: 'b' }],
      C: [{ content: 'c' }],
    },
  });
  const runtime = createRuntime(scheduler ? { scheduler } : {});
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return { runtime, provider };
}

describe('RuntimeConfig.scheduler', () => {
  it('without one, a team’s members call the provider together', async () => {
    const { runtime, provider } = load();
    expect((await runtime.runWorkflow('W', 'q')).ok).toBe(true);
    expect(provider.peak).toBe(3);
  });

  it('bounds concurrent provider calls, and every call is a scheduled task', async () => {
    const scheduler = new TaskScheduler({ maxConcurrent: 1 });
    const counted: string[] = [];
    const collector = {
      recordTaskQueued: () => counted.push('queued'),
      recordTaskDequeued: () => undefined,
      recordTaskStarted: () => counted.push('started'),
      recordTaskCompleted: () => counted.push('completed'),
      recordTaskFailed: () => counted.push('failed'),
      releaseRunningTask: () => undefined,
    } as unknown as MetricsCollector;
    const stop = recordSchedulerMetrics(scheduler, collector);
    const { runtime, provider } = load(scheduler);

    expect((await runtime.runWorkflow('W', 'q')).ok).toBe(true);
    stop();

    expect(provider.calls).toBe(3);
    expect(provider.peak).toBe(1);
    expect(counted.filter((c) => c === 'completed')).toHaveLength(3);
    expect(counted).not.toContain('failed');
    expect(scheduler.getStats()).toMatchObject({ running: 0, queued: 0 });
  });

  it('a call aborted while it waits never reaches the provider', async () => {
    const scheduler = new TaskScheduler({ maxConcurrent: 1 });
    const held = await scheduler.acquire(); // the only slot, taken
    const { runtime, provider } = load(scheduler);
    runtime.activate('A');
    const controller = new AbortController();
    const pending = runtime.send('A', 'q', {}, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await pending;
    held();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(WorkflowCancelledError);
    }
    expect(provider.calls).toBe(0);
    expect(scheduler.getStats().queued).toBe(0);
  });

  it('refuses anything but a TaskScheduler', () => {
    expect(() =>
      createRuntime({ scheduler: { acquire: () => undefined } as never })
    ).toThrow(WorkflowConfigurationError);
  });
});
