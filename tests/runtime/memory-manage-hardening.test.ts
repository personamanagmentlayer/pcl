/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the memory tools stay inside the governed loop, and the floor is
 * bounded (ADR-020 A1.3, A1.6, A1.7, A1.9 — security re-review of 2026-12-20)
 *
 * Two defects the re-review confirmed by probe, and what replaced them:
 *
 *   - the handler was a public method: a host holding the instance could
 *     stage an operation, committed and announced as applied with no
 *     `persona:capability` — now an ES-private method, served only while
 *     `serveCapability` serves that very call;
 *   - a refused call's raw request was pinned to the floor, which no bound
 *     counted: one oversized call killed the persona, thirty refused ones
 *     grew the floor past the window — now only accepted memory calls are
 *     pinned, the floor is bounded in entries (the window) and characters,
 *     and at the bound every new memory call is refused, announced, alerted.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createCipheriv } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  openMemoryOps,
  sealMemoryOps,
} from '../../src/runtime/session/sealed-ops';
import { join } from 'node:path';
import request from 'supertest';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import type { MetricsCollector } from '../../src/observability/metrics';
import { recordRuntimeMetrics } from '../../src/observability/runtime-metrics';
import {
  createRuntime,
  DirectoryCheckpointStore,
  PersonaInstance,
  type Runtime,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  boundedFloor,
  floorCapacity,
  MEMORY_OVERLAY_LIMITS,
  overlayProblem,
} from '../../src/runtime/session/overlay';
import { MEMORY_TOOL_NAMES } from '../../src/compose/session-settings';
import { CONTEXT_WINDOW_MESSAGES } from '../../src/runtime/cognitive';
import { PclServer } from '../../src/mcp/server/pcl-server';
import { MCP_VERSION, McpMethod } from '../../src/mcp/types/mcp';
import { errorOf, listingOf, resultOf } from '../helpers/jsonrpc';
import { HTTPRegistryServer } from '../../src/http/server.js';
import {
  executeFixture,
  executorToken,
  program as executeProgram,
} from '../http/helpers/execute.js';
import { analysedProgram } from '../helpers/analysed';

const MANAGING = `
persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident")  manage: [merge, split, rules] }
}
persona Watcher {
  intent: "Watch"
  memory { see: session }
}
`;

const RULE = (keyword: string) => ({
  toolCalls: [
    { name: 'memory_add_priority', arguments: { keyword, boost: 2 } },
  ],
});

function harness(script: Script, source = MANAGING) {
  const provider = new ScriptedProvider({ script });
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(analysedProgram(source));
  for (const persona of runtime.getAllPersonas()) {
    if (persona.getLock() === null) runtime.activate(persona.getState().name);
  }
  return { runtime, provider, events };
}

const managed = (events: readonly RuntimeEvent[]) =>
  events.filter(
    (e): e is Extract<RuntimeEvent, { type: 'persona:memory-managed' }> =>
      e.type === 'persona:memory-managed'
  );

const floorOf = (runtime: Runtime) =>
  runtime.getPersona('Analyst')!.getState().memory.overlay?.floor ?? [];

const send = (runtime: Runtime, text: string) => runtime.send('Analyst', text);

// ─────────────────────────────────────────────────────────────────────────────
//  Defect 1 — the handler is unreachable outside the governed loop
// ─────────────────────────────────────────────────────────────────────────────

describe('the memory handler is not public (A1.3)', () => {
  it('no instance and no prototype in its chain carries a handler', () => {
    const { runtime } = harness({ Analyst: [] });
    const instance = runtime.getPersona('Analyst')!;
    const names = new Set<string>(Object.getOwnPropertyNames(instance));
    for (
      let proto = Object.getPrototypeOf(instance) as object | null;
      proto !== null;
      proto = Object.getPrototypeOf(proto) as object | null
    ) {
      for (const name of Object.getOwnPropertyNames(proto)) names.add(name);
    }
    expect(names.has('manageMemory')).toBe(false);
    expect(
      (instance as unknown as Record<string, unknown>).manageMemory
    ).toBeUndefined();
    expect(Object.getOwnPropertyNames(PersonaInstance.prototype)).not.toContain(
      'manageMemory'
    );
  });

  it('a host acting while a send is in flight stages nothing', async () => {
    let instance: PersonaInstance | null = null;
    const tried: string[] = [];
    const provider = new ScriptedProvider({
      script: { Analyst: [{ content: 'one' }, { content: 'two' }] },
    });
    const generate = provider.generateResponse.bind(provider);
    vi.spyOn(provider, 'generateResponse').mockImplementation(async (req) => {
      // In flight: the host reaches for anything that could stage a memory
      // operation on the instance it holds.
      const target = instance as unknown as Record<string, unknown>;
      for (const name of ['manageMemory', 'memoryTool', 'manage']) {
        if (typeof target[name] === 'function') tried.push(name);
      }
      return generate(req);
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(analysedProgram(MANAGING));
    runtime.activate('Analyst');
    instance = runtime.getPersona('Analyst')!;
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    await send(runtime, 'a');
    await send(runtime, 'b');
    expect(tried).toEqual([]);
    expect(instance.getState().memory.overlay?.ops ?? []).toEqual([]);
    expect(managed(events)).toEqual([]);
  });

  it('persona_execute (MCP) offers and names no memory tool, and stages nothing', async () => {
    const { runtime, events } = harness({
      Analyst: [{ content: 'answer' }],
    });
    const server = new PclServer({ name: 'pcl', version: '1', runtime });
    let id = 0;
    const call = async (method: string, params: Record<string, unknown>) => {
      const response = await server.handleMessage({
        jsonrpc: '2.0',
        id: ++id,
        method,
        params,
      });
      if (response === null) throw new Error(`${method} sent no response`);
      return response;
    };
    resultOf(
      await call(McpMethod.Initialize, {
        protocolVersion: MCP_VERSION,
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
    );
    const tools = listingOf(await call(McpMethod.ToolsList, {}), 'tools').map(
      (tool) => (tool as { name: string }).name
    );
    for (const tool of MEMORY_TOOL_NAMES) expect(tools).not.toContain(tool);
    for (const tool of MEMORY_TOOL_NAMES) {
      const named = errorOf(
        await call(McpMethod.ToolsCall, {
          name: tool,
          arguments: { keyword: 'incident', boost: 2 },
        })
      );
      expect(named.code).toBe(-32602);
    }
    // A memory tool smuggled as an extra argument reaches nothing.
    await call(McpMethod.ToolsCall, {
      name: 'persona_execute',
      arguments: {
        persona: 'Analyst',
        input: 'hi',
        tool: 'memory_add_priority',
      },
    });
    expect(floorOf(runtime)).toEqual([]);
    expect(
      runtime.getPersona('Analyst')!.getState().memory.overlay?.ops ?? []
    ).toEqual([]);
    expect(managed(events)).toEqual([]);
  });

  it('POST /api/v1/execute refuses a body naming a tool, and has no target for one', async () => {
    const fixture = executeFixture({
      program: executeProgram(`${MANAGING}`),
      allow: { personas: ['Analyst'], teams: [], workflows: [] },
    });
    const server = new HTTPRegistryServer({ port: 0, execute: fixture.config });
    const app = server.getApp();
    try {
      const token = await executorToken(server, 'memoryexecutor');
      const smuggled = await request(app)
        .post('/api/v1/execute')
        .set('Authorization', `Bearer ${token}`)
        .send({
          kind: 'persona',
          target: 'Analyst',
          input: 'hi',
          tool: 'memory_add_priority',
        });
      expect(smuggled.status).toBe(400);
      for (const tool of MEMORY_TOOL_NAMES) {
        const named = await request(app)
          .post('/api/v1/execute')
          .set('Authorization', `Bearer ${token}`)
          .send({ kind: 'persona', target: tool, input: 'hi' });
        expect(named.status).toBeGreaterThanOrEqual(400);
      }
      expect(fixture.provider.requests).toEqual([]);
    } finally {
      await server.stop();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Defect 2 — the floor holds accepted calls only, and is bounded
// ─────────────────────────────────────────────────────────────────────────────

describe('a refused memory call pins nothing (A1.6)', () => {
  it('one oversized call is refused, and the persona keeps answering', async () => {
    const { runtime, events } = harness({
      Analyst: [
        RULE('y'.repeat(200_000)),
        { content: 'noted' },
        { content: 'still alive' },
      ],
    });
    expect((await send(runtime, 'try')).ok).toBe(true);
    const next = await send(runtime, 'again');
    expect(next.ok).toBe(true);
    expect(floorOf(runtime)).toEqual([]);
    expect(managed(events).map((e) => e.outcome)).toEqual(['refused']);
  });

  it('thirty refused calls under a window of ten grow neither the floor nor the conversation', async () => {
    const refusedTurns = Array.from({ length: 30 }, () => [
      RULE(''),
      { content: 'refused' },
    ]).flat();
    const { runtime } = harness({ Analyst: refusedTurns });
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    for (let i = 0; i < 30; i++)
      expect((await send(runtime, `x${i}`)).ok).toBe(true);
    expect(floorOf(runtime)).toEqual([]);
    expect(
      runtime.getPersona('Analyst')!.getState().memory.shortTerm.length
    ).toBeLessThanOrEqual(10);
  });
});

describe('the floor is bounded (A1.7)', () => {
  it('in entries: at most half the window, then every memory call is refused at the bound and alerted', async () => {
    const calls: string[] = [];
    const collector = new Proxy(
      {},
      {
        get: (_t, name) => (persona: string) =>
          calls.push(`${String(name)}:${persona}`),
      }
    ) as unknown as MetricsCollector;
    const turns = Array.from({ length: 8 }, (_, i) => [
      RULE(`k${i}`),
      { content: `ok ${i}` },
    ]).flat();
    const { runtime, events } = harness({ Analyst: turns });
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    const stop = recordRuntimeMetrics(runtime, collector);
    for (let i = 0; i < 8; i++) await send(runtime, `rank ${i}`);
    stop();
    expect(floorOf(runtime).length).toBeLessThanOrEqual(5);
    const atBound = managed(events).filter((e) => e.reason === 'floor');
    expect(atBound.length).toBeGreaterThan(0);
    expect(atBound[0]).toMatchObject({
      operation: 'rule',
      outcome: 'cap-reached',
    });
    expect(calls).toContain('recordMemoryManageFloorFull:Analyst');
    // Accepted until the bound, refused after. Identical results ("recorded:
    // …") are kept once, so each accepted call adds its request only.
    const applied = managed(events).filter((e) => e.outcome === 'applied');
    expect(applied.length).toBe(3);
    expect(floorOf(runtime)).toHaveLength(4);
  });

  it('in characters: an accepted call whose request outgrows the bound is not kept, and that is announced', async () => {
    const { runtime, events } = harness({
      Analyst: [
        {
          content: 'w'.repeat(MEMORY_OVERLAY_LIMITS.floorMaxChars + 1),
          ...RULE('incident'),
        },
        { content: 'ok' },
        { content: 'after' },
      ],
    });
    expect((await send(runtime, 'rank')).ok).toBe(true);
    const instance = runtime.getPersona('Analyst')!;
    const held = new Set(floorOf(runtime));
    const kept = instance
      .getState()
      .memory.shortTerm.filter((m) => held.has(m.id));
    expect(kept.every((m) => m.content.length < 1_000)).toBe(true);
    expect(managed(events)).toContainEqual(
      expect.objectContaining({
        operation: 'pin',
        outcome: 'cap-reached',
        reason: 'floor',
      })
    );
    expect((await send(runtime, 'next')).ok).toBe(true);
  });

  it('a non-memory refusal is kept until the bound, never beyond', async () => {
    const turns = Array.from({ length: 14 }, (_, i) => [
      { toolCalls: [{ name: `nothing_${i}`, arguments: {} }] },
      { content: 'refused' },
    ]).flat();
    const { runtime, events } = harness({ Analyst: turns });
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    for (let i = 0; i < 14; i++)
      expect((await send(runtime, `t${i}`)).ok).toBe(true);
    expect(floorOf(runtime)).toHaveLength(5);
    expect(managed(events).filter((e) => e.operation === 'pin').length).toBe(9);
  });
});

describe('the conversation keeps half the window (A1.7, re-probe P8)', () => {
  it('after twelve injected refusals, the last question and its answer are in the next request', async () => {
    const injected = Array.from({ length: 12 }, () => [
      { toolCalls: [{ name: 'delete_everything', arguments: {} }] },
      { content: 'refused, noted' },
    ]).flat();
    const provider = new ScriptedProvider({
      script: {
        Analyst: [
          ...injected,
          { content: 'answer one' },
          { content: 'answer two' },
          { content: 'answer three' },
          { content: 'answer four' },
        ],
      },
    });
    const histories: string[][] = [];
    const generate = provider.generateResponse.bind(provider);
    vi.spyOn(provider, 'generateResponse').mockImplementation(async (req) => {
      histories.push((req.history ?? []).map((m) => m.content));
      return generate(req);
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(analysedProgram(MANAGING));
    runtime.activate('Analyst');
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    for (let i = 0; i < 12; i++) {
      expect((await send(runtime, `injected ${i}`)).ok).toBe(true);
    }
    for (const question of ['question one', 'question two', 'question three']) {
      expect((await send(runtime, question)).ok).toBe(true);
    }
    expect((await send(runtime, 'question four')).ok).toBe(true);
    const last = histories.at(-1)!.join('\n');
    expect(last).toContain('question three');
    expect(last).toContain('answer three');
    // One copy of the same refusal holds the guarantee.
    expect(floorOf(runtime)).toHaveLength(1);
    expect(last).toContain('delete_everything');
  });

  it('under a window of two, the floor keeps one entry and the conversation the other', async () => {
    const turns = Array.from({ length: 4 }, (_, i) => [
      { toolCalls: [{ name: `nothing_${i}`, arguments: {} }] },
      { content: 'refused' },
    ]).flat();
    const { runtime, events } = harness({
      Analyst: [...turns, { content: 'real answer' }],
    });
    runtime.getPersona('Analyst')!.configure({ contextSize: 'minimal' });
    for (let i = 0; i < 4; i++) await send(runtime, `t${i}`);
    expect((await send(runtime, 'real question')).ok).toBe(true);
    expect(floorOf(runtime)).toHaveLength(1);
    // Saturation is announced the first time a pin is refused.
    expect(
      managed(events).filter((e) => e.operation === 'pin').length
    ).toBeGreaterThan(0);
    const kept = runtime
      .getPersona('Analyst')!
      .getState()
      .memory.shortTerm.map((m) => m.content)
      .join('\n');
    expect(kept).toContain('real answer');
  });
});

describe('a narrower window drops floor entries out loud (A1.7, re-probe P9)', () => {
  it('twenty refusals kept under the standard window, then compact: the floor is cut to its bound and that is announced', async () => {
    const turns = Array.from({ length: 20 }, (_, i) => [
      { toolCalls: [{ name: `nothing_${i}`, arguments: {} }] },
      { content: 'refused' },
    ]).flat();
    const { runtime, events } = harness({ Analyst: turns });
    for (let i = 0; i < 20; i++) await send(runtime, `t${i}`);
    expect(floorOf(runtime)).toHaveLength(20);
    const before = managed(events).length;

    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });

    expect(floorOf(runtime).length).toBeLessThanOrEqual(5);
    expect(managed(events).slice(before)).toEqual([
      expect.objectContaining({
        operation: 'pin',
        outcome: 'cleared',
        reason: 'window',
        touchesFloor: true,
      }),
    ]);
  });

  it('cuts a floor that fits the new window but not its half, the oldest first', async () => {
    // Six refusals in one round: nine messages, six kept, under the standard
    // window; compact keeps all nine messages and at most five floor entries.
    const { runtime, events } = harness({
      Analyst: [
        {
          toolCalls: Array.from({ length: 6 }, (_, i) => ({
            name: `nothing_${i}`,
            arguments: {},
          })),
        },
        { content: 'refused' },
      ],
    });
    await send(runtime, 'try six');
    const instance = runtime.getPersona('Analyst')!;
    const pinnedBefore = [...floorOf(runtime)];
    expect(pinnedBefore).toHaveLength(6);
    const before = managed(events).length;

    instance.configure({ contextSize: 'compact' });

    expect(instance.getState().memory.shortTerm).toHaveLength(9);
    expect(floorOf(runtime)).toEqual(pinnedBefore.slice(1));
    expect(managed(events).slice(before)).toEqual([
      expect.objectContaining({ operation: 'pin', outcome: 'cleared' }),
    ]);
  });

  it('a window of 1 keeps no floor entry at all — never the whole floor', () => {
    const conversation = ['a', 'b', 'c'].map((id) => ({
      id,
      from: 'Analyst',
      to: null,
      content: id,
      metadata: {},
      timestamp: new Date(0),
    }));
    expect(floorCapacity(1)).toBe(0);
    expect(boundedFloor(['a', 'b', 'c'], conversation, 1)).toEqual([]);
    expect(boundedFloor(['a', 'b', 'c'], conversation, 2)).toEqual(['c']);
    expect(boundedFloor(['a', 'c'], conversation, 10)).toEqual(['a', 'c']);
    expect(boundedFloor(['a', 'gone'], conversation, 10)).toEqual(['a']);
  });

  it('every declared window leaves the floor at least one entry and the conversation at least one place', () => {
    for (const [size, window] of Object.entries(CONTEXT_WINDOW_MESSAGES)) {
      expect(window, size).toBeGreaterThanOrEqual(2);
    }
  });

  it('a window change that drops nothing announces nothing', async () => {
    const { runtime, events } = harness({
      Analyst: [
        { toolCalls: [{ name: 'nothing_here', arguments: {} }] },
        { content: 'refused' },
      ],
    });
    await send(runtime, 't');
    const before = managed(events).length;
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    expect(floorOf(runtime)).toHaveLength(1);
    expect(managed(events).slice(before)).toEqual([]);
  });
});

describe('the scope guard is the barrier behind reflection (A1.3, re-probe P7)', () => {
  it('the handler reached through the private handler map is refused, outside a send and during one', async () => {
    let handler:
      | ((args: Record<string, unknown>, context: object) => Promise<unknown>)
      | undefined;
    const outcomes: string[] = [];
    const provider = new ScriptedProvider({
      script: { Analyst: [{ content: 'one' }] },
    });
    const generate = provider.generateResponse.bind(provider);
    vi.spyOn(provider, 'generateResponse').mockImplementation(async (req) => {
      try {
        await handler!({ keyword: 'host', boost: 2 }, { persona: 'Analyst' });
        outcomes.push('in-flight: accepted');
      } catch (error) {
        outcomes.push(`in-flight: ${(error as Error).message}`);
      }
      return generate(req);
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(analysedProgram(MANAGING));
    runtime.activate('Analyst');
    const instance = runtime.getPersona('Analyst')!;
    // TypeScript's `private` is not a runtime barrier: reflection reads it.
    handler = (
      instance as unknown as {
        capabilityHandlers: ReadonlyMap<string, typeof handler>;
      }
    ).capabilityHandlers.get('memory_add_priority');
    expect(typeof handler).toBe('function');

    await expect(
      handler!({ keyword: 'host', boost: 2 }, { persona: 'Analyst' })
    ).rejects.toThrow('runs only inside the persona');
    await send(runtime, 'a');
    expect(outcomes).toEqual([
      expect.stringContaining('runs only inside the persona'),
    ]);
    expect(instance.getState().memory.overlay?.ops ?? []).toEqual([]);
    expect(managed(events)).toEqual([]);
  });
});

describe('a snapshot cannot bring an unbounded floor (A1.7, A1.9)', () => {
  it('overlayProblem refuses too many, too long or repeated floor ids', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);
    expect(
      overlayProblem({
        ops: [],
        floor: ids(MEMORY_OVERLAY_LIMITS.floorMaxEntries + 1),
      })
    ).toMatch(/floor entries/);
    expect(
      overlayProblem({
        ops: [],
        floor: ['x'.repeat(MEMORY_OVERLAY_LIMITS.floorIdMaxChars + 1)],
      })
    ).toMatch(/not an id/);
    expect(overlayProblem({ ops: [], floor: ['a', 'a'] })).toMatch(/twice/);
    expect(overlayProblem({ ops: [], floor: ids(10) })).toBeNull();
  });

  it('restore refuses a floor larger than half the persona window', () => {
    const { runtime } = harness({ Analyst: [] });
    const instance = runtime.getPersona('Analyst')!;
    instance.configure({ contextSize: 'compact' });
    const state = instance.getState();
    const restored = instance.restore({
      state: {
        ...state,
        memory: {
          ...state.memory,
          overlay: {
            ops: [],
            floor: Array.from({ length: 6 }, (_, i) => `m${i}`),
          },
        },
      },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(restored.ok).toBe(false);
    if (!restored.ok) {
      expect(restored.error.message).toContain('beyond its bound of 5');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Checkpointed operations under a plaintext store (A1.7, user decision)
// ─────────────────────────────────────────────────────────────────────────────

describe('a persona that declares an encrypted store keeps its operations sealed in a plaintext checkpoint (A1.7)', () => {
  const ENCRYPTED = `
persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident")  manage: [rules]  store: disk(retain: 30d) }
}
workflow W {
  steps: Analyst -> Analyst
}`;
  const UNDECLARED = `
persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident")  manage: [rules] }
}
workflow W {
  steps: Analyst -> Analyst
}`;

  function project() {
    const root = mkdtempSync(join(tmpdir(), 'pcl-manage-sealed-'));
    mkdirSync(join(root, '.pcl'), { recursive: true });
    writeFileSync(join(root, 'pcl.json'), '{"name":"p","version":"1.0.0"}');
    const directory = join(root, '.pcl', 'checkpoints');
    const store = () =>
      new DirectoryCheckpointStore({
        directory,
        root,
        key: null,
        plaintext: true,
        retainMs: 3600_000,
        durable: false,
      });
    const onDisk = () =>
      readdirSync(directory, { recursive: true })
        .map(String)
        .filter((file) => !file.endsWith('.lease'))
        .map((file) => {
          try {
            return readFileSync(join(directory, file), 'utf8');
          } catch {
            return '';
          }
        })
        .join('\n');
    return { root, directory, store, onDisk };
  }

  /** Step one commits a rule, step two fails: the run waits for a resume. */
  async function interruptedRun(
    source: string,
    p: ReturnType<typeof project>,
    key: Buffer | null
  ) {
    const runtime = createRuntime({
      checkpoints: p.store(),
      ...(key !== null && {
        memoryStore: {
          directory: join(p.root, '.pcl', 'memory'),
          root: p.root,
          key,
        },
      }),
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: {
          Analyst: [
            RULE('confidential-keyword'),
            { content: 'step one' },
            { error: 'outage' },
          ],
        },
      })
    );
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(analysedProgram(source));
    expect((await runtime.runWorkflow('W', 'start')).ok).toBe(false);
    const started = events.find((e) => e.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');
    return started.workflow.id;
  }

  async function resume(
    source: string,
    p: ReturnType<typeof project>,
    key: Buffer,
    runId: string
  ) {
    const runtime = createRuntime({
      checkpoints: p.store(),
      memoryStore: {
        directory: join(p.root, '.pcl', 'memory'),
        root: p.root,
        key,
      },
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { Analyst: [{ content: 'step two' }] } })
    );
    runtime.load(analysedProgram(source));
    return { runtime, resumed: await runtime.resumeWorkflow(runId) };
  }

  const KEY = Buffer.alloc(32, 7);

  it('seals the keyword on disk, and a resume with the key replays it', async () => {
    const p = project();
    const runId = await interruptedRun(ENCRYPTED, p, KEY);
    const text = p.onDisk();
    expect(text).toContain('sealed');
    expect(text).not.toContain('confidential-keyword');
    // The step's output stays in the store's own (plaintext) mode.
    expect(text).toContain('step one');

    const { runtime, resumed } = await resume(ENCRYPTED, p, KEY, runId);
    expect(resumed.ok).toBe(true);
    expect(
      runtime.getPersona('Analyst')!.getState().memory.overlay?.ops
    ).toEqual([{ kind: 'rule', keyword: 'confidential-keyword', boost: 2 }]);
  });

  it('refuses a resume under another key', async () => {
    const p = project();
    const runId = await interruptedRun(ENCRYPTED, p, KEY);
    const { resumed } = await resume(ENCRYPTED, p, Buffer.alloc(32, 9), runId);
    expect(resumed.ok).toBe(false);
    if (!resumed.ok) {
      expect(String(resumed.error.message)).toContain(
        'does not open with this persona, run, step and memory key'
      );
    }
  });

  it('a sealed record opens only for its persona, run and step, under a purpose subkey', () => {
    const binding = { persona: 'Analyst', runId: 'run-1', stepKey: 'W#1' };
    const ops = [{ kind: 'rule', keyword: 'k', boost: 2 }] as const;
    const sealed = sealMemoryOps(KEY, binding, ops);
    expect(openMemoryOps(KEY, binding, sealed)).toEqual({ ok: true, ops });
    for (const elsewhere of [
      { ...binding, persona: 'Watcher' },
      { ...binding, runId: 'run-2' },
      { ...binding, stepKey: 'W#2' },
    ]) {
      expect(openMemoryOps(KEY, elsewhere, sealed).ok).toBe(false);
    }
    // Not the raw key: a record sealed under it directly does not open.
    const raw = (() => {
      const nonce = Buffer.alloc(12, 1);
      const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
      cipher.setAAD(
        Buffer.from(
          JSON.stringify([
            'pcl.checkpoint.memory-ops',
            'Analyst',
            'run-1',
            'W#1',
          ])
        )
      );
      const data = Buffer.concat([
        cipher.update(JSON.stringify(ops)),
        cipher.final(),
      ]);
      return {
        alg: 'AES-256-GCM',
        nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      };
    })();
    expect(openMemoryOps(KEY, binding, raw).ok).toBe(false);
  });

  it('refuses a sealed record moved to another step of the same run', async () => {
    const p = project();
    const THREE = ENCRYPTED.replace(
      'steps: Analyst -> Analyst',
      'steps: Analyst -> Analyst -> Analyst'
    );
    const runtime = createRuntime({
      checkpoints: p.store(),
      memoryStore: {
        directory: join(p.root, '.pcl', 'memory'),
        root: p.root,
        key: KEY,
      },
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: {
          Analyst: [
            RULE('confidential-keyword'),
            { content: 'step one' },
            { content: 'step two' },
            { error: 'outage' },
          ],
        },
      })
    );
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(analysedProgram(THREE));
    expect((await runtime.runWorkflow('W', 'start')).ok).toBe(false);
    const started = events.find((e) => e.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');

    // Step one's sealed record is moved to step two's completed record.
    let moved = 0;
    for (const file of readdirSync(p.directory, { recursive: true }).map(
      String
    )) {
      if (file.endsWith('.lease')) continue;
      const path = join(p.directory, file);
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      const parsed = lines.map((line) => {
        if (line.trim() === '') return null;
        const body = JSON.parse(line) as { alg: string; data: string };
        return {
          body,
          record: JSON.parse(body.data) as Record<string, unknown>,
        };
      });
      const completed = parsed
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => entry?.record.type === 'completed');
      if (completed.length < 2) continue;
      const [first, second] = completed;
      second!.entry!.record.memory = first!.entry!.record.memory;
      delete first!.entry!.record.memory;
      for (const { entry, index } of [first!, second!]) {
        lines[index] = JSON.stringify({
          ...entry!.body,
          data: JSON.stringify(entry!.record),
        });
      }
      writeFileSync(path, lines.join('\n'));
      moved++;
    }
    expect(moved).toBe(1);

    const { runtime: second, resumed } = await resume(
      THREE,
      p,
      KEY,
      started.workflow.id
    );
    expect(resumed.ok).toBe(false);
    if (!resumed.ok) {
      expect(String(resumed.error.message)).toContain(
        'does not open with this persona, run, step and memory key'
      );
    }
    expect(
      second.getPersona('Analyst')!.getState().memory.overlay?.ops ?? []
    ).toEqual([]);
  });

  it('refuses a record put back in clear for that persona', async () => {
    const p = project();
    const runId = await interruptedRun(ENCRYPTED, p, KEY);
    for (const file of readdirSync(p.directory, { recursive: true }).map(
      String
    )) {
      if (file.endsWith('.lease')) continue;
      const path = join(p.directory, file);
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split('\n').map((line) => {
        if (line.trim() === '') return line;
        const body = JSON.parse(line) as { alg: string; data: string };
        const record = JSON.parse(body.data) as {
          memory?: Record<string, unknown>[];
        };
        if (record.memory === undefined) return line;
        record.memory = record.memory.map((entry) => ({
          persona: entry.persona,
          ops: [{ kind: 'rule', keyword: 'injected', boost: 4 }],
        }));
        return JSON.stringify({ ...body, data: JSON.stringify(record) });
      });
      writeFileSync(path, lines.join('\n'));
    }
    const { runtime, resumed } = await resume(ENCRYPTED, p, KEY, runId);
    expect(resumed.ok).toBe(false);
    if (!resumed.ok) {
      expect(String(resumed.error.message)).toContain(
        'in clear, and the persona declares an encrypted memory store'
      );
    }
    expect(
      runtime.getPersona('Analyst')!.getState().memory.overlay?.ops ?? []
    ).toEqual([]);
  });

  it('without that declaration, the store mode applies: plaintext stays plaintext', async () => {
    const p = project();
    await interruptedRun(UNDECLARED, p, null);
    const text = p.onDisk();
    expect(text).toContain('confidential-keyword');
    expect(text).not.toContain('sealed');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Side points — a replay is the persona's own, and a sealed persona has none
// ─────────────────────────────────────────────────────────────────────────────

describe('replay (A1.7, A1.9)', () => {
  it('a sealed persona refuses a replay, as restore does', () => {
    const { runtime } = harness(
      { Sealed: [] },
      `persona Sealed {
  intent: "s"
  lock: "seal"
  memory { threads: topic  prioritize: keywords("incident")  manage: [rules] }
}`
    );
    expect(() =>
      runtime
        .getPersona('Sealed')!
        .replayMemoryOps([{ kind: 'rule', keyword: 'k', boost: 2 }])
    ).toThrow(/replayMemoryOps/);
  });

  it('refuses a recorded operation of a persona the step did not run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pcl-manage-owner-'));
    mkdirSync(join(root, '.pcl'), { recursive: true });
    writeFileSync(join(root, 'pcl.json'), '{"name":"p","version":"1.0.0"}');
    const directory = join(root, '.pcl', 'checkpoints');
    const store = () =>
      new DirectoryCheckpointStore({
        directory,
        root,
        key: null,
        plaintext: true,
        retainMs: 3600_000,
        durable: false,
      });
    const source = `${MANAGING}
workflow W {
  steps: Analyst -> Analyst
}`;
    const first = createRuntime({ checkpoints: store() });
    first.setDefaultProvider(
      new ScriptedProvider({
        script: {
          Analyst: [RULE('kept'), { content: 'step one' }, { error: 'outage' }],
        },
      })
    );
    const events: RuntimeEvent[] = [];
    first.on((event) => {
      events.push(event);
    });
    first.load(analysedProgram(source));
    expect((await first.runWorkflow('W', 'start')).ok).toBe(false);
    const started = events.find((e) => e.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');

    // The record is rewritten to name another persona, as a tampered
    // plaintext checkpoint would.
    let rewritten = 0;
    for (const file of readdirSync(directory, { recursive: true }).map(
      String
    )) {
      const path = join(directory, file);
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      if (!file.endsWith('.jsonl') && !text.includes('"alg":"none"')) continue;
      const lines = text.split('\n').map((line) => {
        if (line.trim() === '') return line;
        const body = JSON.parse(line) as { alg: string; data: string };
        const record = JSON.parse(body.data) as {
          memory?: { persona: string; ops: unknown[] }[];
        };
        if (record.memory === undefined) return line;
        for (const entry of record.memory) entry.persona = 'Watcher';
        rewritten++;
        return JSON.stringify({ ...body, data: JSON.stringify(record) });
      });
      writeFileSync(path, lines.join('\n'));
    }
    expect(rewritten).toBeGreaterThan(0);

    const second = createRuntime({ checkpoints: store() });
    second.setDefaultProvider(
      new ScriptedProvider({ script: { Analyst: [{ content: 'step two' }] } })
    );
    second.load(analysedProgram(source));
    const resumed = await second.resumeWorkflow(started.workflow.id);
    expect(resumed.ok).toBe(false);
    if (!resumed.ok) {
      expect(String(resumed.error.message)).toContain(
        'persona "Watcher" under persona step "Analyst", which does not run it'
      );
    }
    expect(
      second.getPersona('Watcher')!.getState().memory.overlay?.ops ?? []
    ).toEqual([]);
  });
});
