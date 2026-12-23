/**
 * ADR-073 P13 — `event` notifications carry the content-free summary
 * (`describeRuntimeEvent`) unless the host opted in to content at initialize;
 * the caller a host asserts reaches the capability handler's context and no
 * event, log or reply. P8 — the audit log names the engine that judged.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  contentsOf,
  DirectoryAuditSink,
  verifyAuditLog,
} from '../../src/audit';
import {
  CAPABILITY_TEXT,
  initializeParams,
  request,
  startEngine,
  STOP_REPLY,
  TEST_IDENTITY,
  TOOL_REPLY,
  until,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const PROMPT = 'PROMPT-CONTENT-4c1d: summarize the incident';
const ANSWER = 'ANSWER-CONTENT-9e2b';
const CALLER = 'alice@example.com';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function conversation(
  events: 'none' | 'summaries' | 'content',
  options: JsonObject = {}
): Promise<{ readonly engine: EngineHarness; readonly invoke: JsonObject }> {
  const engine = startEngine();
  const params = initializeParams({
    subscriptions: { events, observations: false },
    options,
  });
  (params.extensions as JsonObject).capabilities = ['Search'];
  expect(
    (await request(engine, 1, 'engine/initialize', params)).result
  ).toBeDefined();
  engine.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'program/load',
    params: { source: { text: CAPABILITY_TEXT } },
  });
  await until(engine, (f) => f.id === 2 && !('method' in f));
  engine.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'runtime/activate',
    params: { persona: 'Analyst' },
  });
  await until(engine, (f) => f.id === 3 && !('method' in f));
  engine.send({
    jsonrpc: '2.0',
    id: 4,
    method: 'runtime/send',
    params: { target: 'Analyst', text: PROMPT, caller: CALLER },
  });
  const first = (
    await until(engine, (f) => f.method === 'host/provider.generate')
  ).frame;
  engine.send(TOOL_REPLY(first.id as number));
  const invoke = (
    await until(engine, (f) => f.method === 'host/capability.invoke')
  ).frame;
  engine.send({
    jsonrpc: '2.0',
    id: invoke.id,
    result: { value: { total: 2 } },
  });
  const second = (
    await until(engine, (f) => f.method === 'host/provider.generate')
  ).frame;
  engine.send(STOP_REPLY(second.id as number, ANSWER));
  await until(engine, (f) => f.id === 4 && !('method' in f));
  return { engine, invoke };
}

const eventsOf = (engine: EngineHarness): string[] =>
  engine.lines.filter((line) => line.includes('"method":"event"'));

describe('events and caller (P13)', () => {
  it('events are content-free by default: summaries carry no prompt and no answer', async () => {
    const { engine } = await conversation('summaries');
    const events = eventsOf(engine);
    expect(events.length).toBeGreaterThan(3);
    for (const line of events) {
      expect(line).not.toContain(PROMPT);
      expect(line).not.toContain(ANSWER);
      expect(JSON.parse(line).params).not.toHaveProperty('content');
    }
    engine.close();
    await engine.exited;
  });

  it('carries the raw event only under the explicit content opt-in', async () => {
    const { engine } = await conversation('content');
    const events = eventsOf(engine).map(
      (line) => JSON.parse(line).params as JsonObject
    );
    expect(events.every((event) => 'content' in event)).toBe(true);
    expect(JSON.stringify(events)).toContain(ANSWER);
    engine.close();
    await engine.exited;
  });

  it('sends no event at all under "none"', async () => {
    const { engine } = await conversation('none');
    expect(eventsOf(engine)).toEqual([]);
    engine.close();
    await engine.exited;
  });

  it('the caller reaches the capability handler and nothing else', async () => {
    for (const mode of ['summaries', 'content'] as const) {
      const { engine, invoke } = await conversation(mode);
      expect(((invoke.params as JsonObject).context as JsonObject).caller).toBe(
        CALLER
      );
      const elsewhere = [
        ...engine.lines.filter((line) => line !== JSON.stringify(invoke)),
        ...engine.logs,
      ];
      for (const line of elsewhere) expect(line).not.toContain(CALLER);
      engine.close();
      await engine.exited;
    }
  });
});

describe('audit header (P8)', () => {
  it('the audit header records the engine digest and the protocol version', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pcl-engine-audit-'));
    dirs.push(directory);
    const { engine } = await conversation('none', {
      audit: { directory, level: 'full' },
    });
    engine.close();
    await engine.exited;
    const lines = readdirSync(directory)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .flatMap((name) =>
        readFileSync(join(directory, name), 'utf8').split('\n')
      )
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as JsonObject);
    // The first entry after the segment opens names the engine.
    const header = lines.find((entry) => entry.type === 'engine:session');
    expect(header, 'an engine:session entry').toBeDefined();
    expect(lines.indexOf(header!)).toBe(1);
    expect(header!.data).toEqual({
      protocol: 'pcl.engine.v1',
      engine: {
        version: TEST_IDENTITY.version,
        node: TEST_IDENTITY.node,
        digest: TEST_IDENTITY.digest,
        selfDeclared: true,
      },
    });
    // The chain still verifies with the header in it.
    const verified = verifyAuditLog(
      contentsOf(new DirectoryAuditSink(directory)),
      null
    );
    expect(verified.ok, JSON.stringify(verified)).toBe(true);
  });
});
