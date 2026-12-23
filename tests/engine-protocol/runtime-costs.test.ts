/**
 * ADR-073 D4 amendé F — `runtime/costs`: the engine keeps one cost registry
 * per session, hands it to the runtime as `costRegistry`, and the host reads
 * it — never the registry object itself. A priced call is priced at the
 * shipped table, an unpriced model is counted as unpriced (never as free),
 * and the reply validates against `CostReport` before it is written.
 */

import { describe, expect, it } from 'vitest';
import { CostCalculator } from '../../src/runtime/providers/cost-tracker';
import { validateResult } from '../../src/engine/protocol/validate';
import {
  initializeParams,
  request,
  startEngine,
  STOP_REPLY,
  until,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const USAGE = { promptTokens: 30, completionTokens: 4, totalTokens: 34 };

/** An initialized engine whose host provider serves `models`, and `text` loaded. */
async function opened(
  text: string,
  models: readonly string[]
): Promise<EngineHarness> {
  const engine = startEngine();
  const params = initializeParams();
  const providers = (params.extensions as JsonObject).providers as JsonObject[];
  ((providers[0]!.capabilities as JsonObject).models as unknown) = [...models];
  expect(
    (await request(engine, 1, 'engine/initialize', params)).result
  ).toBeDefined();
  const load = await request(engine, 2, 'program/load', {
    source: { text },
  });
  expect((load.result as JsonObject)?.ok, JSON.stringify(load)).toBe(true);
  expect(
    (await request(engine, 3, 'runtime/activate', { persona: 'Analyst' }))
      .result
  ).toEqual({});
  return engine;
}

async function sendAnswered(engine: EngineHarness, id: number): Promise<void> {
  engine.send({
    jsonrpc: '2.0',
    id,
    method: 'runtime/send',
    params: { target: 'Analyst', text: 'summarize' },
  });
  const call = (
    await until(engine, (frame) => frame.method === 'host/provider.generate')
  ).frame;
  engine.send(STOP_REPLY(call.id as number));
  const reply = (
    await until(engine, (frame) => frame.id === id && !('method' in frame))
  ).frame;
  expect(reply.result, JSON.stringify(reply)).toBeDefined();
}

async function costs(engine: EngineHarness, id: number): Promise<JsonObject> {
  const reply = await request(engine, id, 'runtime/costs', {});
  expect(reply.result, JSON.stringify(reply)).toBeDefined();
  const result = reply.result as JsonObject;
  expect(validateResult('runtime/costs', result).ok).toBe(true);
  return result;
}

describe('runtime/costs (D4 amendé F)', () => {
  it('starts empty, then prices a call to a model of the shipped table', async () => {
    const engine = await opened(
      'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n  model: "gpt-4"\n}\n',
      ['gpt-4']
    );
    const before = await costs(engine, 4);
    expect(before.byProvider).toEqual({});
    expect((before.global as JsonObject).requestCount).toBe(0);
    expect((before.global as JsonObject).totalCost).toBe(0);

    await sendAnswered(engine, 5);
    const after = await costs(engine, 6);
    const expected = new CostCalculator().calculateCost(USAGE, 'gpt-4');
    expect(expected).toBeGreaterThan(0);
    const global = after.global as JsonObject;
    expect(global).toMatchObject({
      requestCount: 1,
      totalTokens: USAGE.totalTokens,
      totalPromptTokens: USAGE.promptTokens,
      totalCompletionTokens: USAGE.completionTokens,
      unpricedRequestCount: 0,
      unmeteredRequestCount: 0,
      unpricedModels: [],
    });
    expect(global.totalCost).toBeCloseTo(expected, 12);
    // Under the provider's own name (AIProvider.name), not the key the file writes.
    expect(Object.keys(after.byProvider as JsonObject)).toEqual([
      'python-host',
    ]);
    expect(global.byModel).toEqual({
      'gpt-4': { cost: global.totalCost, tokens: 34, requests: 1 },
    });
    expect(global.byPersona).toEqual({
      Analyst: { cost: global.totalCost, tokens: 34, requests: 1 },
    });
    engine.close();
    await engine.exited;
  });

  it('counts a model without a price as unpriced, never as free', async () => {
    const engine = await opened(
      'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n  model: "m1"\n}\n',
      ['m1']
    );
    await sendAnswered(engine, 4);
    const global = (await costs(engine, 5)).global as JsonObject;
    expect(global).toMatchObject({
      requestCount: 1,
      totalCost: 0,
      totalTokens: 34,
      unpricedRequestCount: 1,
      unpricedModels: ['m1'],
    });
    engine.close();
    await engine.exited;
  });

  it('refuses any parameter: the session has one registry', async () => {
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    expect(
      await request(engine, 2, 'runtime/costs', { provider: 'python-host' })
    ).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect(await request(engine, 3, 'runtime/costs', {})).toMatchObject({
      result: { byProvider: {} },
    });
    engine.close();
    await engine.exited;
  });

  it('is refused before engine/initialize', async () => {
    const engine = startEngine();
    expect(await request(engine, 1, 'runtime/costs', {})).toMatchObject({
      error: { code: 'NOT_INITIALIZED' },
    });
    engine.close();
    await engine.exited;
  });
});
