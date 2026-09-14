/**
 * describeRuntimeEvent: severity, message and content-free data for every
 * runtime event.
 */

import {
  describeRuntimeEvent,
  MAX_SUMMARY_ERROR_CHARS,
} from '../../../src/runtime/events/summary';
import { ANALYTICS_EVENT_NAMES } from '../../../src/runtime/events/adapters/analytics-adapter';
import { allEvents, eventOf, SECRET, workflow } from './fixtures';

describe('describeRuntimeEvent', () => {
  it('describes every event type the runtime emits', () => {
    const events = allEvents();
    expect(new Set(events.map((e) => e.type))).toEqual(
      new Set(Object.keys(ANALYTICS_EVENT_NAMES))
    );
    for (const event of events) {
      const summary = describeRuntimeEvent(event);
      expect(summary.message.length).toBeGreaterThan(0);
      expect(['debug', 'info', 'warn', 'error']).toContain(summary.level);
    }
  });

  it('never includes prompt, response, input, output, memory or configuration content', () => {
    for (const event of allEvents()) {
      expect(JSON.stringify(describeRuntimeEvent(event))).not.toContain(SECRET);
    }
  });

  it.each([
    ['persona:message', 'debug'],
    ['persona:response', 'info'],
    ['workflow:started', 'info'],
    ['workflow:step', 'warn'],
    ['workflow:completed', 'info'],
    ['workflow:failed', 'error'],
    ['workflow:gate', 'warn'],
    ['workflow:retry', 'warn'],
    ['workflow:escalation', 'warn'],
    ['workflow:fallback', 'warn'],
    ['workflow:iteration-limit', 'warn'],
    ['error', 'error'],
  ] as const)('reports %s at level %s', (type, level) => {
    expect(describeRuntimeEvent(eventOf(type)).level).toBe(level);
  });

  it('reports a passing gate and a running step at lower levels', () => {
    expect(
      describeRuntimeEvent({ ...eventOf('workflow:gate'), status: 'pass' })
        .level
    ).toBe('info');
    const step = eventOf('workflow:step');
    expect(
      describeRuntimeEvent({
        ...step,
        step: { ...step.step, status: 'running', error: null, endTime: null },
      }).level
    ).toBe('debug');
  });

  it('summarizes model usage and correlation ids of a response', () => {
    expect(describeRuntimeEvent(eventOf('persona:response')).data).toEqual({
      personaId: 'writer-id',
      persona: 'Writer',
      responseId: 'resp-1',
      runId: 'run-1',
      stepId: 'run-1:1',
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      durationMs: 42,
      tokens: {
        prompt: 100,
        completion: 20,
        cacheRead: 80,
        cacheWrite: 0,
        total: 120,
      },
    });
  });

  it('summarizes run outcomes with duration and error code', () => {
    expect(describeRuntimeEvent(eventOf('workflow:completed')).data).toEqual({
      runId: 'run-1',
      workflow: 'Release',
      durationMs: 10000,
      fallbackUsed: true,
    });
    const failed = describeRuntimeEvent(eventOf('workflow:failed'));
    expect(failed.message).toBe('Workflow "Release" failed (GATE_FAILED)');
    expect(failed.data).toMatchObject({
      errorCode: 'GATE_FAILED',
      status: 'failed',
    });
  });

  it('classifies failures without an error code and truncates long errors', () => {
    const summary = describeRuntimeEvent({
      type: 'workflow:failed',
      workflow: workflow({ status: 'failed', endTime: null }),
      error: 'x'.repeat(MAX_SUMMARY_ERROR_CHARS + 100),
    });
    expect(summary.data.errorCode).toBe('UNCLASSIFIED');
    expect(summary.data).not.toHaveProperty('durationMs');
    expect(String(summary.data.error)).toHaveLength(
      MAX_SUMMARY_ERROR_CHARS + 1
    );
  });

  it('keeps gate evidence as a digest only', () => {
    expect(describeRuntimeEvent(eventOf('workflow:gate')).data).toMatchObject({
      gate: 'tests',
      verifier: 'typescript.test',
      status: 'fail',
      evidenceDigest: 'a'.repeat(64),
    });
  });
});
