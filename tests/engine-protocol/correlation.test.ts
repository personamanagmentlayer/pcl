/**
 * ADR-073 P4 — request → callback correlation, exact.
 *
 * Every engine→host callback carries `origin`, the host request that caused
 * it; a host request made inside a callback handler carries `within`, that
 * callback's id. The re-entrance depth is computed along that chain — not
 * guessed from whatever callbacks happen to be waiting — and refused beyond
 * `maxReentrancyDepth` with its own code, `REENTRANCE_DEPTH`.
 */

import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_TEXT,
  initializeParams,
  request,
  startEngine,
  STOP_REPLY,
  TOOL_REPLY,
  until,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const TWO_PERSONAS =
  'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n' +
  'persona Helper {\n  intent: "Help"\n  provider: py\n}\n';

async function open(
  depth: number,
  text = TWO_PERSONAS
): Promise<EngineHarness> {
  const engine = startEngine();
  const params = initializeParams();
  (params.bridge as JsonObject).maxReentrancyDepth = depth;
  (params.extensions as JsonObject).capabilities = ['Search'];
  expect(
    (await request(engine, 1, 'engine/initialize', params)).result
  ).toBeDefined();
  const load = await request(engine, 2, 'program/load', { source: { text } });
  expect((load.result as JsonObject).ok, JSON.stringify(load)).toBe(true);
  for (const [id, persona] of [
    [3, 'Analyst'],
    [4, 'Helper'],
  ] as const) {
    if (!text.includes(`persona ${persona} `)) continue;
    expect(await request(engine, id, 'runtime/activate', { persona })).toEqual({
      jsonrpc: '2.0',
      id,
      result: {},
    });
  }
  return engine;
}

const send = (
  engine: EngineHarness,
  id: number,
  target: string,
  within?: number
): void =>
  engine.send({
    jsonrpc: '2.0',
    id,
    ...(within !== undefined && { within }),
    method: 'runtime/send',
    params: { target, text: 'go' },
  });

describe('request → callback correlation (P4)', () => {
  it('every callback carries its origin', async () => {
    const engine = await open(2, CAPABILITY_TEXT);
    send(engine, 10, 'Analyst');
    const first = await engine.next();
    expect(first).toMatchObject({
      method: 'host/provider.generate',
      origin: 10,
    });
    engine.send(TOOL_REPLY(first.id as number));
    const invoke = await engine.next();
    expect(invoke).toMatchObject({
      method: 'host/capability.invoke',
      origin: 10,
    });

    // A request made inside the capability handler (within it) is served;
    // the nested request's own callbacks carry ITS id as origin — shown by
    // "re-entrance depth is exact along the within chain" (origin 12).
    engine.send({
      jsonrpc: '2.0',
      id: 11,
      within: invoke.id,
      method: 'program/check',
      params: { source: { text: 'persona X {\n  intent: "x"\n}\n' } },
    });
    expect(await engine.next()).toMatchObject({ id: 11, result: { ok: true } });

    engine.send({
      jsonrpc: '2.0',
      id: invoke.id,
      result: { value: { total: 2 } },
    });
    const second = await engine.next();
    expect(second).toMatchObject({
      method: 'host/provider.generate',
      origin: 10,
    });
    engine.send(STOP_REPLY(second.id as number));
    expect(await engine.next()).toMatchObject({ id: 10, result: {} });

    // Every callback line the engine wrote names an origin.
    const callbacks = engine.lines
      .map((line) => JSON.parse(line) as JsonObject)
      .filter(
        (frame) =>
          typeof frame.method === 'string' && frame.method.startsWith('host/')
      );
    expect(callbacks.length).toBe(3);
    for (const frame of callbacks) expect(frame.origin).toBe(10);
    engine.close();
    await engine.exited;
  });

  it('re-entrance depth is exact along the within chain', async () => {
    const engine = await open(1);
    // Depth 0: a send, waiting on its provider callback (c1, origin 10).
    send(engine, 10, 'Analyst');
    const c1 = await engine.next();
    expect(c1).toMatchObject({ origin: 10 });

    // A request made at the same time but NOT within a callback is at depth 0:
    // it is admitted although callbacks wait (no conservative counting).
    engine.send({
      jsonrpc: '2.0',
      id: 11,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toEqual({ jsonrpc: '2.0', id: 11, result: {} });

    // Depth 1, within c1: admitted, and its callback (c2) has origin 12.
    send(engine, 12, 'Helper', c1.id as number);
    const c2 = await engine.next();
    expect(c2).toMatchObject({ method: 'host/provider.generate', origin: 12 });

    // Depth 2, within c2: beyond maxReentrancyDepth 1, refused with its own code.
    engine.send({
      jsonrpc: '2.0',
      id: 13,
      within: c2.id,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toEqual({
      jsonrpc: '2.0',
      method: 'log',
      params: { level: 'warn', reason: 'reentrance-depth', id: 13, count: 1 },
    });
    const refused = await engine.next();
    expect(refused).toMatchObject({
      id: 13,
      error: { code: 'REENTRANCE_DEPTH' },
    });
    expect((refused.error as JsonObject).message).toContain('depth 2');

    // Depth 1 again, within c1 while c2 still waits: admitted — the depth is
    // the chain's, not the deepest callback's.
    engine.send({
      jsonrpc: '2.0',
      id: 14,
      within: c1.id,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toEqual({ jsonrpc: '2.0', id: 14, result: {} });

    engine.send(STOP_REPLY(c2.id as number, 'helped'));
    expect(await engine.next()).toMatchObject({
      id: 12,
      result: { content: 'helped' },
    });
    engine.send(STOP_REPLY(c1.id as number, 'analysed'));
    expect(await engine.next()).toMatchObject({
      id: 10,
      result: { content: 'analysed' },
    });
    expect(engine.server.counts().get('reentrance-depth')).toBe(1);
    expect(engine.server.counts().get('bulkhead-full')).toBeUndefined();
    engine.close();
    await engine.exited;
  });

  it('with maxReentrancyDepth 0, a request within any callback is refused, others are not', async () => {
    const engine = await open(0);
    send(engine, 10, 'Analyst');
    const c1 = await engine.next();
    send(engine, 11, 'Helper', c1.id as number);
    await engine.next(); // log reentrance-depth
    expect(await engine.next()).toMatchObject({
      id: 11,
      error: { code: 'REENTRANCE_DEPTH' },
    });
    engine.send({
      jsonrpc: '2.0',
      id: 12,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toEqual({ jsonrpc: '2.0', id: 12, result: {} });
    engine.send(STOP_REPLY(c1.id as number));
    expect(await engine.next()).toMatchObject({ id: 10, result: {} });
    engine.close();
    await engine.exited;
  });

  it('a within naming no in-flight callback is refused', async () => {
    const engine = await open(2);
    // Never issued.
    engine.send({
      jsonrpc: '2.0',
      id: 10,
      within: 99,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toMatchObject({
      id: 10,
      error: { code: 'INVALID_PARAMS' },
    });
    // Issued, then answered: no longer in flight.
    send(engine, 11, 'Analyst');
    const c1 = await engine.next();
    engine.send(STOP_REPLY(c1.id as number));
    expect(await engine.next()).toMatchObject({ id: 11, result: {} });
    engine.send({
      jsonrpc: '2.0',
      id: 12,
      within: c1.id,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    const refused = await engine.next();
    expect(refused).toMatchObject({
      id: 12,
      error: { code: 'INVALID_PARAMS' },
    });
    // Nothing ran: the session goes on.
    engine.send({
      jsonrpc: '2.0',
      id: 13,
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toEqual({ jsonrpc: '2.0', id: 13, result: {} });
    // A string `within` is no request id: the frame is refused, answered on its id.
    engine.send({
      jsonrpc: '2.0',
      id: 14,
      within: '1',
      method: 'runtime/activate',
      params: { persona: 'Helper' },
    });
    expect(await engine.next()).toMatchObject({
      id: 14,
      error: { code: 'INVALID_PARAMS' },
    });
    const { frame } = await until(engine, () => true, 50).catch(() => ({
      frame: null,
    }));
    expect(frame).toBeNull();
    engine.close();
    await engine.exited;
  });
});
