/**
 * ADR-073 P3 — the bridge imposes its own finite deadline per extension point
 * (the runtime runs a capability with `timeoutMs: null`), request ids are
 * monotonic and never reused, a late reply is discarded and counted, and a
 * cancellation reaches the host.
 */

import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_TEXT,
  initializeParams,
  ready,
  startEngine,
  STOP_REPLY,
  TOOL_REPLY,
  until,
  type JsonObject,
} from './support/engine-harness';

function withDeadline(capabilityMs: number, providerMs = 30000): JsonObject {
  const params = initializeParams();
  (params.extensions as JsonObject).capabilities = ['Search'];
  const bridge = params.bridge as JsonObject;
  bridge.callbackTimeoutMs = {
    ...(bridge.callbackTimeoutMs as JsonObject),
    capability: capabilityMs,
    provider: providerMs,
  };
  return params;
}

const SEND = { target: 'Analyst', text: 'Summarize the incident' };

describe('bridge deadlines and ids (P3)', () => {
  it('a capability callback that never answers fails closed at the bridge deadline although the runtime passes timeoutMs null', async () => {
    const engine = startEngine();
    const id = await ready(engine, withDeadline(60), CAPABILITY_TEXT);
    const started = Date.now();
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const first = await engine.next();
    engine.send(TOOL_REPLY(first.id as number));
    const invoke = await engine.next();
    expect(invoke.method).toBe('host/capability.invoke');
    // The host never answers. The bridge cancels on the host and counts.
    const cancel = await engine.next(2_000);
    expect(cancel).toEqual({
      jsonrpc: '2.0',
      method: 'callback/cancel',
      params: { id: invoke.id },
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    const log = await engine.next();
    expect(log).toEqual({
      jsonrpc: '2.0',
      method: 'log',
      params: {
        level: 'warn',
        reason: 'callback-timeout',
        id: invoke.id,
        count: 1,
      },
    });
    // The run is not blocked: the model reads the documented refusal.
    const second = await engine.next();
    expect(second.method).toBe('host/provider.generate');
    const history = ((second.params as JsonObject).request as JsonObject)
      .history as JsonObject[];
    expect(history[history.length - 1]!.content).toContain(
      'REFUSED: "Search" failed'
    );
    engine.send(STOP_REPLY(second.id as number, 'No data.'));
    const reply = await engine.next();
    expect(reply).toMatchObject({ id, result: { content: 'No data.' } });
    expect(engine.server.counts().get('callback-timeout')).toBe(1);
    engine.close();
    await engine.exited;
  });

  it('a provider callback past its deadline fails the send as a provider failure', async () => {
    const engine = startEngine();
    const id = await ready(engine, withDeadline(30000, 60));
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const generate = await engine.next();
    const { frame, skipped } = await until(
      engine,
      (f) => f.id === id && !('method' in f),
      3_000
    );
    expect(frame.error).toMatchObject({ code: 'PROVIDER_INVOCATION' });
    expect(skipped).toContainEqual({
      jsonrpc: '2.0',
      method: 'callback/cancel',
      params: { id: generate.id },
    });
    engine.close();
    await engine.exited;
  });

  it('a late answer is discarded and never applied to a later call', async () => {
    const engine = startEngine();
    const id = await ready(engine, withDeadline(60), CAPABILITY_TEXT);
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const first = await engine.next();
    engine.send(TOOL_REPLY(first.id as number));
    const invoke = await engine.next();
    await engine.next(2_000); // callback/cancel
    await engine.next(); // log callback-timeout
    const second = await engine.next();
    expect(second.method).toBe('host/provider.generate');
    // Ids only grow: the next callback never reuses the abandoned one's.
    expect(second.id as number).toBeGreaterThan(invoke.id as number);

    // The late answer to the capability, well-formed, shaped like a provider
    // reply as well: it must not be taken as the answer to callback `second`.
    engine.send({
      jsonrpc: '2.0',
      id: invoke.id,
      result: { value: { total: 99 } },
    });
    engine.send({
      ...STOP_REPLY(invoke.id as number, 'FORGED'),
      id: invoke.id,
    });
    const late = await engine.next();
    expect(late).toEqual({
      jsonrpc: '2.0',
      method: 'log',
      params: { level: 'warn', reason: 'late-reply', id: invoke.id, count: 1 },
    });
    const late2 = await engine.next();
    expect(late2).toMatchObject({ params: { reason: 'late-reply', count: 2 } });

    engine.send(STOP_REPLY(second.id as number, 'No data.'));
    const reply = await engine.next();
    expect(reply).toMatchObject({ id, result: { content: 'No data.' } });
    expect(JSON.stringify(reply)).not.toContain('FORGED');
    engine.close();
    await engine.exited;
  });

  it('a reply to an id the engine never issued is a protocol violation that ends the session', async () => {
    const engine = startEngine();
    await ready(engine);
    engine.send(STOP_REPLY(999));
    const log = await engine.next();
    expect(log).toMatchObject({
      method: 'log',
      params: { level: 'error', reason: 'protocol-violation' },
    });
    expect(await engine.exited).toBe(2);
  });

  it('host request ids must grow: a reused id ends the session', async () => {
    const engine = startEngine();
    const id = await ready(engine);
    engine.send({
      jsonrpc: '2.0',
      id: id - 1,
      method: 'runtime/activate',
      params: { persona: 'Analyst' },
    });
    const log = await engine.next();
    expect(log).toMatchObject({
      method: 'log',
      params: { reason: 'protocol-violation' },
    });
    expect(await engine.exited).toBe(2);
  });

  it('runtime/cancel propagates the cancellation to the host callback and fails the call as cancelled', async () => {
    const engine = startEngine();
    const id = await ready(engine);
    engine.send({ jsonrpc: '2.0', id, method: 'runtime/send', params: SEND });
    const generate = await engine.next();
    engine.send({
      jsonrpc: '2.0',
      id: id + 1,
      method: 'runtime/cancel',
      params: { request: id },
    });
    const frames: JsonObject[] = [];
    while (!frames.some((f) => f.id === id && !('method' in f))) {
      frames.push(await engine.next());
    }
    expect(frames).toContainEqual({
      jsonrpc: '2.0',
      method: 'callback/cancel',
      params: { id: generate.id },
    });
    expect(frames).toContainEqual({ jsonrpc: '2.0', id: id + 1, result: {} });
    const reply = frames.find((f) => f.id === id && !('method' in f))!;
    expect(reply.error).toMatchObject({ code: 'WORKFLOW_CANCELLED' });
    // The host's answer, arriving after, is late.
    engine.send(STOP_REPLY(generate.id as number));
    expect(await engine.next()).toMatchObject({
      params: { reason: 'late-reply' },
    });
    engine.close();
    await engine.exited;
  });
});
