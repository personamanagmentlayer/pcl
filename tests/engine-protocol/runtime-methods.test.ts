/**
 * ADR-073 D4 amendé C — `runtime/*` is the public `Runtime` API by mechanical
 * snake_case: each method reaches the runtime call of the same name, and
 * `runtime/stream` follows `send`'s resolution (no shortcut past `args`).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  initializeParams,
  request,
  startEngine,
  STOP_REPLY,
  until,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const PROGRAM = `persona Welcome {
  intent: "Welcome the visitor"
  provider: py
}
persona Onboarding {
  intent: "Onboard the customer"
  provider: py
}
router Desk {
  rules: [ { topic: "onboarding", route: Onboarding } ]
  fallback: Welcome
}
team Pair { members: [Welcome, Onboarding] }
workflow Greet {
  input: String
  steps: Welcome
}
state_machine Filing {
  initial: Start
  final: [Filed]
  states { Start { run: Welcome } Filed }
  transitions { Start -> Filed }
}
`;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function opened(
  text: string = PROGRAM,
  params: JsonObject = initializeParams()
): Promise<EngineHarness> {
  const engine = startEngine();
  const init = await request(engine, 1, 'engine/initialize', params);
  expect(init.result, JSON.stringify(init)).toBeDefined();
  const load = await request(engine, 2, 'program/load', { source: { text } });
  expect((load.result as JsonObject)?.ok, JSON.stringify(load)).toBe(true);
  return engine;
}

/** Answers every provider callback with `content` until the reply to `id` arrives. */
async function answer(
  engine: EngineHarness,
  id: number,
  content = 'ok'
): Promise<JsonObject> {
  for (;;) {
    const frame = await engine.next();
    if (frame.method === 'host/provider.generate') {
      engine.send(STOP_REPLY(frame.id as number, content));
      continue;
    }
    if (frame.id === id && !('method' in frame)) return frame;
  }
}

describe('runtime/* maps the Runtime API', () => {
  it('activate, deactivate and activateTeam', async () => {
    const engine = await opened();
    expect(
      await request(engine, 3, 'runtime/activateTeam', { team: 'Pair' })
    ).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
    expect(
      await request(engine, 4, 'runtime/deactivate', { persona: 'Welcome' })
    ).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
    // Every refusal carries a code, an uncoded runtime error included.
    expect(
      await request(engine, 5, 'runtime/activate', { persona: 'Nobody' })
    ).toMatchObject({
      id: 5,
      error: {
        code: 'WORKFLOW_CONFIGURATION',
        message: 'Unknown persona: Nobody',
      },
    });
    expect(
      await request(engine, 6, 'runtime/send', { target: 'Welcome', text: 'x' })
    ).toMatchObject({
      id: 6,
      error: {
        code: 'WORKFLOW_CONFIGURATION',
        message: 'Persona Welcome is not active',
      },
    });
    engine.close();
    await engine.exited;
  });

  it('route decides without a model call; sendVia sends to what it chose', async () => {
    const engine = await opened();
    await request(engine, 3, 'runtime/activateTeam', { team: 'Pair' });
    expect(
      await request(engine, 4, 'runtime/route', {
        router: 'Desk',
        metadata: { topic: 'onboarding' },
      })
    ).toEqual({
      jsonrpc: '2.0',
      id: 4,
      result: {
        router: 'Desk',
        target: 'Onboarding',
        targetKind: 'persona',
        rule: 0,
      },
    });
    engine.send({
      jsonrpc: '2.0',
      id: 5,
      method: 'runtime/sendVia',
      params: {
        router: 'Desk',
        text: 'hello',
        metadata: { topic: 'onboarding' },
      },
    });
    const reply = await answer(engine, 5, 'Welcome aboard.');
    expect(reply.result).toMatchObject({
      personaId: 'Onboarding',
      content: 'Welcome aboard.',
    });
    engine.close();
    await engine.exited;
  });

  it('sendToTeam, runWorkflow and runStateMachine', async () => {
    const engine = await opened();
    await request(engine, 3, 'runtime/activateTeam', { team: 'Pair' });
    engine.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'runtime/sendToTeam',
      params: { team: 'Pair', text: 'hello' },
    });
    expect((await answer(engine, 4, 'merged')).result).toMatchObject({
      content: expect.any(String),
    });
    engine.send({
      jsonrpc: '2.0',
      id: 5,
      method: 'runtime/runWorkflow',
      params: { workflow: 'Greet', input: 'a visitor' },
    });
    expect((await answer(engine, 5, 'Hello there.')).result).toEqual({
      output: 'Hello there.',
    });
    engine.send({
      jsonrpc: '2.0',
      id: 6,
      method: 'runtime/runStateMachine',
      params: { machine: 'Filing', input: 'a form' },
    });
    expect((await answer(engine, 6, 'Filed it.')).result).toMatchObject({
      machine: 'Filing',
      finalState: 'Filed',
      output: 'Filed it.',
      transitions: 1,
    });
    // A team takes no `args`: the schema has no such field (absent, not refusing).
    expect(
      await request(engine, 7, 'runtime/sendToTeam', {
        team: 'Pair',
        text: 'x',
        args: { a: 'B' },
      })
    ).toMatchObject({
      error: { code: 'INVALID_PARAMS' },
    });
    // resumeWorkflow without checkpoints is the runtime's own refusal.
    expect(
      await request(engine, 8, 'runtime/resumeWorkflow', { runId: 'run-1' })
    ).toMatchObject({
      error: { code: 'WORKFLOW_CONFIGURATION' },
    });
    engine.close();
    await engine.exited;
  });

  it('instantiate and retire an agent (ADR-044), under a keyed audit log', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pcl-engine-agents-'));
    dirs.push(directory);
    const params = initializeParams({
      options: {
        audit: {
          directory,
          subjectSalt: Buffer.from('a-host-salt-of-at-least-16-bytes').toString(
            'base64'
          ),
        },
      },
    });
    const engine = await opened(
      'persona Concierge {\n  slot customer: Name(max: 48)\n  intent: `Assist the customers of ${customer}`\n  provider: py\n}\n',
      params
    );
    const created = await request(engine, 3, 'runtime/instantiate', {
      template: 'Concierge',
      agent: 'concierge-acme',
      slots: { customer: 'Acme' },
      owner: 'host-a',
    });
    expect(created.result, JSON.stringify(created)).toMatchObject({
      name: 'concierge-acme',
      template: 'Concierge',
      instances: [
        {
          instance: 'concierge-acme',
          promptDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ],
    });
    expect(
      await request(engine, 4, 'runtime/retire', {
        agent: 'concierge-acme',
        owner: 'host-b',
      })
    ).toMatchObject({
      error: { code: 'AGENT_UNKNOWN' },
    });
    expect(
      await request(engine, 5, 'runtime/retire', {
        agent: 'concierge-acme',
        owner: 'host-a',
      })
    ).toEqual({
      jsonrpc: '2.0',
      id: 5,
      result: {},
    });
    engine.close();
    await engine.exited;
  });

  it('share and forget', async () => {
    const params = initializeParams();
    (params.extensions as JsonObject).knowledgeStore = true;
    const engine = await opened(
      'persona Welcome {\n  intent: "w"\n  provider: py\n  share { publish: [notes] }\n}\n',
      params
    );
    const store = new Map<string, JsonObject>();
    engine.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'runtime/share',
      params: { persona: 'Welcome', topic: 'notes', content: 'a note' },
    });
    let shared: JsonObject;
    for (;;) {
      const frame = await engine.next();
      const p = frame.params as JsonObject;
      if (frame.method === 'host/knowledge.put') {
        const entry = p.entry as JsonObject;
        store.set(entry.id as string, entry);
        engine.send({ jsonrpc: '2.0', id: frame.id, result: {} });
      } else if (frame.method === 'host/knowledge.get') {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: { entry: store.get(p.id as string) ?? null },
        });
      } else if (frame.method === 'host/knowledge.list') {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: {
            entries: [...store.values()].filter((e) => e.topic === p.topic),
          },
        });
      } else if (frame.method === 'host/knowledge.remove') {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: { removed: store.delete(p.id as string) },
        });
      } else if (frame.id === 3) {
        shared = frame;
        break;
      }
    }
    expect(shared!.result).toMatchObject({
      topic: 'notes',
      content: 'a note',
      persona: 'Welcome',
      source: 'host',
    });
    expect(store.size).toBe(1);
    engine.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'runtime/forget',
      params: { scope: { persona: 'Welcome' } },
    });
    for (;;) {
      const frame = await engine.next();
      const p = frame.params as JsonObject;
      if (frame.method === 'host/knowledge.list') {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: {
            entries: [...store.values()].filter((e) => e.topic === p.topic),
          },
        });
      } else if (frame.method === 'host/knowledge.remove') {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: { removed: store.delete(p.id as string) },
        });
      } else if (
        typeof frame.method === 'string' &&
        frame.method.startsWith('host/knowledge.')
      ) {
        engine.send({
          jsonrpc: '2.0',
          id: frame.id,
          result: frame.method === 'host/knowledge.get' ? { entry: null } : {},
        });
      } else if (frame.id === 4) {
        expect(frame).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
        break;
      }
    }
    engine.close();
    await engine.exited;
  });
});

describe('runtime/stream', () => {
  function streamingParams(): JsonObject {
    const params = initializeParams();
    const provider = (
      (params.extensions as JsonObject).providers as JsonObject[]
    )[0]!;
    (provider.capabilities as JsonObject).streaming = true;
    return params;
  }

  it('streams a persona through host/provider.stream: chunks become stream/piece, the reply is the Response', async () => {
    const engine = await opened(
      'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n',
      streamingParams()
    );
    await request(engine, 3, 'runtime/activate', { persona: 'Analyst' });
    engine.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'runtime/stream',
      params: { target: 'Analyst', text: 'go' },
    });
    const call = (
      await until(engine, (f) => f.method === 'host/provider.stream')
    ).frame;
    engine.send({
      jsonrpc: '2.0',
      method: 'provider/chunk',
      params: { call: call.id, chunk: { content: 'Two ', done: false } },
    });
    engine.send({
      jsonrpc: '2.0',
      method: 'provider/chunk',
      params: { call: call.id, chunk: { content: 'incidents.', done: false } },
    });
    engine.send({
      jsonrpc: '2.0',
      id: call.id,
      result: {
        content: '',
        done: true,
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
      },
    });
    const { frame: reply, skipped } = await until(
      engine,
      (f) => f.id === 4 && !('method' in f)
    );
    const pieces = skipped
      .filter((f) => f.method === 'stream/piece')
      .map((f) => (f.params as JsonObject).text);
    expect(pieces.join('')).toBe('Two incidents.');
    for (const piece of skipped.filter((f) => f.method === 'stream/piece')) {
      expect((piece.params as JsonObject).request).toBe(4);
    }
    expect(reply.result).toMatchObject({
      personaId: 'Analyst',
      content: 'Two incidents.',
    });
    engine.close();
    await engine.exited;
  });

  it('validates a streamed final chunk like any reply (P1)', async () => {
    const engine = await opened(
      'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n',
      streamingParams()
    );
    await request(engine, 3, 'runtime/activate', { persona: 'Analyst' });
    engine.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'runtime/stream',
      params: { target: 'Analyst', text: 'go' },
    });
    const call = (
      await until(engine, (f) => f.method === 'host/provider.stream')
    ).frame;
    engine.send({
      jsonrpc: '2.0',
      id: call.id,
      result: {
        content: '',
        done: true,
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: -2 },
      },
    });
    const { frame } = await until(
      engine,
      (f) => f.id === 4 && !('method' in f)
    );
    expect(frame.error).toMatchObject({ code: 'PROVIDER_INVOCATION' });
    engine.close();
    await engine.exited;
  });

  it('refuses args a persona without parameters does not declare, as send does', async () => {
    const engine = await opened(
      'persona Analyst {\n  intent: "Summarize incidents"\n  provider: py\n}\n'
    );
    await request(engine, 3, 'runtime/activate', { persona: 'Analyst' });
    const viaSend = await request(engine, 4, 'runtime/send', {
      target: 'Analyst',
      text: 'go',
      args: { rigor: 'Audit' },
    });
    const viaStream = await request(engine, 5, 'runtime/stream', {
      target: 'Analyst',
      text: 'go',
      args: { rigor: 'Audit' },
    });
    expect(viaSend).toMatchObject({ error: { code: 'ARGUMENT_REFUSED' } });
    expect(viaStream).toMatchObject({ error: { code: 'ARGUMENT_REFUSED' } });
    engine.close();
    await engine.exited;
  });

  it('refuses a persona with parameters rather than resolving it a second way (F0)', async () => {
    const engine = await opened(
      'enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }\npersona Reviewer {\n  param rigor: Rigor\n  intent: `Review with ${rigor}`\n  provider: py\n}\n'
    );
    const reply = await request(engine, 3, 'runtime/stream', {
      target: 'Reviewer',
      text: 'go',
      args: { rigor: 'Audit' },
    });
    expect(reply).toMatchObject({ error: { code: 'WORKFLOW_CONFIGURATION' } });
    expect((reply.error as JsonObject).message).toContain('runtime/send');
    engine.close();
    await engine.exited;
  });
});

describe('program/check, program/generate, eval/run', () => {
  it('checks without loading, and generates a target', async () => {
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    const check = await request(engine, 2, 'program/check', {
      source: { text: PROGRAM, display: 'desk.pcl' },
    });
    expect(check.result).toEqual({
      ok: true,
      files: [{ file: 'desk.pcl', errors: [], warnings: [] }],
    });
    expect(
      await request(engine, 3, 'runtime/activate', { persona: 'Welcome' })
    ).toMatchObject({ error: {} });
    const prompt = await request(engine, 4, 'program/generate', {
      source: {
        text: 'persona Analyst {\n  intent: "Summarize incidents"\n}\n',
      },
      target: 'prompt',
    });
    expect((prompt.result as JsonObject).text).toContain('Summarize incidents');
    const json = await request(engine, 5, 'program/generate', {
      source: { text: PROGRAM },
      target: 'json',
    });
    expect(() =>
      JSON.parse((json.result as JsonObject).text as string)
    ).not.toThrow();
    engine.close();
    await engine.exited;
  });

  it('replays a suite read under a root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pcl-engine-eval-'));
    dirs.push(root);
    writeFileSync(
      join(root, 'suite.json'),
      JSON.stringify({
        name: 'smoke',
        cases: [
          {
            name: 'greets',
            source:
              'persona Greeter {\n  intent: "Greet"\n}\nworkflow Hello {\n  input: String\n  steps: Greeter\n}\n',
            workflow: 'Hello',
            input: 'hi',
            script: { Greeter: [{ content: 'Hello!' }] },
            expect: { status: 'completed', output: { equals: 'Hello!' } },
          },
        ],
      })
    );
    const engine = startEngine();
    await request(engine, 1, 'engine/initialize', initializeParams());
    const report = await request(engine, 2, 'eval/run', {
      root,
      path: 'suite.json',
    });
    expect(report.result, JSON.stringify(report)).toMatchObject({
      suite: 'smoke',
      total: 1,
      passed: 1,
      failed: 0,
    });
    expect(
      await request(engine, 3, 'eval/run', { root, path: '../outside.json' })
    ).toMatchObject({
      error: { code: 'INVALID_PARAMS' },
    });
    engine.close();
    await engine.exited;
  });
});
