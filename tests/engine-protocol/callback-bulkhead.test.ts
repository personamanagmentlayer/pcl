/**
 * ADR-073 P4 — bulkheads without a queue: callbacks in flight and host
 * requests in flight are each bounded, and refused beyond — at once. The
 * re-entrance bound, exact along the `within` chain, is `correlation.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import {
  initializeParams,
  ready,
  startEngine,
  STOP_REPLY,
  until,
  type JsonObject,
} from './support/engine-harness';

function limits(
  callbacks: number,
  requests: number,
  depth: number
): JsonObject {
  const params = initializeParams();
  const bridge = params.bridge as JsonObject;
  bridge.maxCallbacksInFlight = callbacks;
  bridge.maxRequestsInFlight = requests;
  bridge.maxReentrancyDepth = depth;
  return params;
}

const SEND = { target: 'Analyst', text: 'Summarize the incident' };

describe('bulkheads (P4)', () => {
  it('refuses beyond the callback bulkhead without queuing', async () => {
    const engine = startEngine();
    const id = await ready(engine, limits(1, 8, 8));
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const generate = await engine.next();
    expect(generate.method).toBe('host/provider.generate');
    // A second send needs a second callback: refused at once, not queued.
    engine.send({
      jsonrpc: '2.0',
      id: id + 1,
      method: 'runtime/send',
      params: SEND,
    });
    const { frame, skipped } = await until(
      engine,
      (f) => f.id === id + 1 && !('method' in f)
    );
    expect(frame.error).toMatchObject({ code: 'PROVIDER_INVOCATION' });
    expect(skipped).toContainEqual({
      jsonrpc: '2.0',
      method: 'log',
      params: { level: 'warn', reason: 'bulkhead-full', count: 1 },
    });
    // No second callback was ever sent.
    expect(
      skipped.filter((f) => f.method === 'host/provider.generate')
    ).toEqual([]);
    engine.send(STOP_REPLY(generate.id as number));
    expect(await engine.next()).toMatchObject({
      id,
      result: { content: 'Two incidents.' },
    });
    engine.close();
    await engine.exited;
  });

  it('refuses a host request beyond maxRequestsInFlight, answered at once', async () => {
    const engine = startEngine();
    const id = await ready(engine, limits(8, 1, 8));
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const generate = await engine.next();
    engine.send({
      jsonrpc: '2.0',
      id: id + 1,
      method: 'runtime/route',
      params: { router: 'R' },
    });
    expect(await engine.next()).toMatchObject({
      method: 'log',
      params: { reason: 'bulkhead-full', id: id + 1 },
    });
    expect(await engine.next()).toMatchObject({
      id: id + 1,
      error: { code: 'BULKHEAD_FULL' },
    });
    // runtime/cancel is never refused by the bulkhead: a full engine stays cancellable.
    engine.send({
      jsonrpc: '2.0',
      id: id + 2,
      method: 'runtime/cancel',
      params: { request: id },
    });
    const { frame } = await until(
      engine,
      (f) => f.id === id && !('method' in f)
    );
    expect(frame.error).toMatchObject({ code: 'WORKFLOW_CANCELLED' });
    void generate;
    engine.close();
    await engine.exited;
  });
});
