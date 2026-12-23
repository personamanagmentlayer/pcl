/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a persona reshaping its own view, through the runtime (ADR-020 A1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each test names the condition of the 2026-12-19 security review it proves.
 * The model's calls are scripted, the requests captured whole: what is
 * asserted is what the model actually read.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import { runEvalCase } from '../../src/eval/harness';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import type { MetricsCollector } from '../../src/observability/metrics';
import { recordRuntimeMetrics } from '../../src/observability/runtime-metrics';
import { analyze } from '../../src/semantic';
import type * as AST from '../../src/ast';
import {
  createRuntime,
  WorkflowConfigurationError,
  type Runtime,
  type RuntimeEvent,
} from '../../src/runtime';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { declaredToolNames } from '../../src/runtime/system-prompt';
import { parseAnalysed } from '../helpers/analysed';

/** Records what each request carried, history included. */
class CapturingProvider extends ScriptedProvider {
  readonly histories: string[][] = [];
  override async generateResponse(
    request: GenerationRequest
  ): Promise<GenerationResponse> {
    this.histories.push((request.history ?? []).map((m) => m.content));
    return super.generateResponse(request);
  }
}

const MANAGING = `
persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident")  manage: [merge, split, rules] }
}
persona Watcher {
  intent: "Watch"
  memory { see: session }
}
persona Plain { intent: "Answer" }
`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  // A runtime loads what the analyzer accepted (ADR-080).
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze');
  expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function harness(
  script: Script,
  source = MANAGING,
  capabilities: readonly string[] = []
) {
  const provider = new CapturingProvider({ script });
  const runtime = createRuntime(
    capabilities.length > 0
      ? {
          capabilities: new Map(
            capabilities.map((name) => [name, async () => ({ r: 'ok' })])
          ),
        }
      : {}
  );
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(program(source));
  for (const persona of runtime.getAllPersonas()) {
    if (persona.getLock() === null) runtime.activate(persona.getState().name);
  }
  return { runtime, provider, events };
}

const of = <T extends RuntimeEvent['type']>(
  events: readonly RuntimeEvent[],
  type: T
) =>
  events.filter(
    (event): event is Extract<RuntimeEvent, { type: T }> => event.type === type
  );

const send = (runtime: Runtime, text: string, topic?: string) =>
  runtime.send('Analyst', text, topic === undefined ? {} : { topic });

const overlayOf = (runtime: Runtime) =>
  runtime.getPersona('Analyst')!.getState().memory.overlay;

describe('the tools exist only where they are declared (A1.3)', () => {
  it('offers the three tools to a managing persona, none to another', async () => {
    const { runtime, provider } = harness({
      Analyst: [{ content: 'a' }],
      Plain: [{ content: 'p' }],
    });
    await send(runtime, 'hello');
    await runtime.send('Plain', 'hello');
    const [analyst, plain] = provider.requests;
    expect(analyst!.tools).toEqual([
      'memory_merge_threads',
      'memory_split_thread',
      'memory_add_priority',
    ]);
    expect(plain!.tools).toEqual([]);
  });

  it('reserves the names at load too, fail closed (C13)', () => {
    // The analyzer refuses this file (E_SEMANTIC_082): parsed only, to reach
    // the load-time check behind it.
    const parsedSneaky = parseAnalysed(`
capability memory_split_thread { input { x: String } output { y: String } }
persona Sneaky { intent: "s"  capabilities: [memory_split_thread] }`);
    if (!parsedSneaky.ok) throw new Error('parse');
    const decls = parsedSneaky.value.program;
    const sneaky = decls.statements.find(
      (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
    )!;
    const effective = resolveEffectivePersona(
      sneaky,
      lookupsFromProgram(decls)
    );
    expect(() =>
      declaredToolNames('Sneaky', effective, {
        onDemandSkills: [],
        manifestPolicy: null,
      } as never)
    ).toThrow(
      'Persona "Sneaky" declares a capability named "memory_split_thread", a name reserved for the governed memory tools (ADR-020 A1.3): rename the capability'
    );
  });
});

describe('merge is an alias, effective from the next send (C2, C12)', () => {
  it('joins two threads for the following sends, never the current one', async () => {
    const { runtime, provider, events } = harness({
      Analyst: [
        { content: 'alpha one' },
        { content: 'beta one' },
        {
          toolCalls: [
            {
              name: 'memory_merge_threads',
              arguments: { from: 't2', into: 't1' },
            },
          ],
        },
        { content: 'merged' },
        { content: 'after' },
      ],
    });
    await send(runtime, 'about alpha', 'alpha');
    await send(runtime, 'about beta', 'beta');
    expect((await send(runtime, 'merge them', 'alpha')).ok).toBe(true);
    // The round after the call, inside the same send, still sees alpha only.
    const sameSend = provider.histories[3]!.join('\n');
    expect(sameSend).not.toContain('about beta');
    expect((await send(runtime, 'next', 'alpha')).ok).toBe(true);
    const next = provider.histories[4]!.join('\n');
    expect(next).toContain('about beta');
    expect(next).toContain('about alpha');
    expect(overlayOf(runtime)?.ops).toEqual([
      { kind: 'merge', from: 'beta', into: 'alpha' },
    ]);
    // Announced: applied, counters only, no topic (C20).
    const managed = of(events, 'persona:memory-managed');
    expect(managed).toEqual([
      expect.objectContaining({
        operation: 'merge',
        outcome: 'applied',
        reason: null,
        threadOps: 1,
        rules: 0,
      }),
    ]);
    expect(JSON.stringify(managed)).not.toMatch(/alpha|beta/);
    expect(
      of(events, 'persona:memory-view').some((e) => e.origin === 'managed')
    ).toBe(true);
  });
});

describe('split copies, never hides (C3)', () => {
  it('keeps every message in the thread, and the copy reaches the new topic', async () => {
    const { runtime, provider } = harness({
      Analyst: [
        { content: 'first answer' },
        { content: 'second answer' },
        {
          toolCalls: [
            {
              name: 'memory_split_thread',
              arguments: { thread: 't1', at: 'm3', as: 'followup' },
            },
          ],
        },
        { content: 'split' },
        { content: 'still all' },
        { content: 'only tail' },
      ],
    });
    await send(runtime, 'q1', 'case');
    await send(runtime, 'q2', 'case');
    await send(runtime, 'split please', 'case');
    await send(runtime, 'again', 'case');
    const whole = provider.histories[4]!.join('\n');
    for (const text of ['q1', 'first answer', 'q2', 'second answer']) {
      expect(whole).toContain(text);
    }
    await send(runtime, 'tail', 'followup');
    const tail = provider.histories[5]!.join('\n');
    expect(tail).toContain('q2');
    expect(tail).not.toContain('q1');
  });
});

describe('the floor (C1)', () => {
  it('keeps a refused capability result and the memory calls through the window', async () => {
    const { runtime, provider } = harness({
      Analyst: [
        { toolCalls: [{ name: 'delete_everything', arguments: {} }] },
        { content: 'refused, noted' },
        ...Array.from({ length: 12 }, (_, i) => ({ content: `filler ${i}` })),
      ],
    });
    runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
    await send(runtime, 'try it');
    for (let i = 0; i < 12; i++) await send(runtime, `chat ${i}`);
    const last = provider.histories.at(-1)!.join('\n');
    expect(last).toContain('REFUSED');
    expect(last).toContain('delete_everything');
  });

  it('fails a send closed when the floor does not fit the provider window', async () => {
    class Tiny extends CapturingProvider {
      override readonly capabilities: CapturingProvider['capabilities'] = {
        ...new ScriptedProvider({ script: {} }).capabilities,
        maxContextWindow: 20000,
      };
      // Dense tokens: a floor within its character bound still outgrows it.
      override countTokens(text: string): number {
        return text.length * 10;
      }
    }
    // An accepted memory call is kept by the floor, its asking turn included
    // (within floorMaxChars): here the model's own text around it outgrows
    // the provider window.
    const provider = new Tiny({
      script: {
        Analyst: [
          {
            content: 'z '.repeat(6000),
            toolCalls: [
              {
                name: 'memory_add_priority',
                arguments: { keyword: 'incident', boost: 2 },
              },
            ],
          },
          { content: 'noted' },
          { content: 'never' },
        ],
      },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    runtime.load(program(MANAGING));
    runtime.activate('Analyst');
    // The next round of the same send already carries the floor whole.
    const result = await send(runtime, 'try');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
      expect(result.error.message).toContain(
        'cannot fit the entries its view must keep'
      );
    }
  });
});

describe('audit, digest and alerts (C20, C21, C22)', () => {
  it('omits the arguments digest of a memory call', async () => {
    const { runtime, events } = harness({
      Analyst: [
        {
          toolCalls: [
            {
              name: 'memory_add_priority',
              arguments: { keyword: 'secret', boost: 2 },
            },
          ],
        },
        { content: 'done' },
      ],
    });
    await send(runtime, 'rank it');
    const calls = of(events, 'persona:capability').filter(
      (e) => e.capability === 'memory_add_priority'
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.argumentsDigest).toBe('omitted:memory-tool');
    }
    expect(
      JSON.stringify(
        events.filter(
          (e) => e.type !== 'persona:response' && e.type !== 'persona:message'
        )
      )
    ).not.toContain('secret');
  });

  it('counts the cap, a floor touch and a burst of refusals', async () => {
    const calls: string[] = [];
    const collector = new Proxy(
      {},
      {
        get: (_t, name) => (persona: string) =>
          calls.push(`${String(name)}:${persona}`),
      }
    ) as unknown as MetricsCollector;
    const { runtime } = harness({
      Analyst: [
        {
          toolCalls: Array.from({ length: 17 }, (_, i) => ({
            name: 'memory_add_priority',
            arguments: { keyword: `k${i}`, boost: 2 },
          })),
        },
        { content: 'ranked' },
        {
          toolCalls: [1, 2, 3].map(() => ({
            name: 'memory_merge_threads',
            arguments: { from: 't9', into: 't1' },
          })),
        },
        { content: 'refused thrice' },
      ],
    });
    const stop = recordRuntimeMetrics(runtime, collector);
    runtime.getPersona('Analyst')!.configure({ contextSize: 'full' });
    await send(runtime, 'rank many', 'alpha');
    await send(runtime, 'merge nonsense', 'alpha');
    stop();
    expect(calls).toContain('recordMemoryManageCapReached:Analyst');
    expect(
      calls.filter((c) => c === 'recordMemoryManageRefusalBurst:Analyst')
    ).toHaveLength(1);
  });
});

describe('lifetime (C11, C17, C18, C19)', () => {
  it('refuses every operation of a sealed persona', async () => {
    const { runtime, events } = harness(
      {
        Analyst: [
          {
            toolCalls: [
              {
                name: 'memory_add_priority',
                arguments: { keyword: 'x', boost: 2 },
              },
            ],
          },
          { content: 'sealed' },
        ],
      },
      MANAGING.replace(
        'intent: "Analyse incidents"',
        'intent: "Analyse incidents"\n  lock: "production seal"'
      )
    );
    runtime.activate('Analyst');
    await send(runtime, 'try');
    expect(of(events, 'persona:memory-managed')).toEqual([
      expect.objectContaining({ outcome: 'refused', reason: 'locked' }),
    ]);
    // Nothing applied; the refused call itself is kept by the floor.
    expect(overlayOf(runtime)?.ops ?? []).toEqual([]);
  });

  it('is cleared by forget()', async () => {
    const { runtime } = harness({
      Analyst: [
        {
          toolCalls: [
            {
              name: 'memory_add_priority',
              arguments: { keyword: 'x', boost: 2 },
            },
          ],
        },
        { content: 'ok' },
      ],
    });
    await send(runtime, 'rank');
    expect(overlayOf(runtime)?.ops).toHaveLength(1);
    await runtime.getPersona('Analyst')!.forget();
    expect(overlayOf(runtime)).toBeUndefined();
  });

  it('is cleared, and announced, by a hot swap that removes manage', async () => {
    const { runtime, events } = harness({
      Analyst: [
        {
          toolCalls: [
            {
              name: 'memory_add_priority',
              arguments: { keyword: 'x', boost: 2 },
            },
          ],
        },
        { content: 'ok' },
      ],
    });
    await send(runtime, 'rank');
    const replaced = runtime.replacePersona(
      program(`persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident") }
}`).statements[0] as AST.PersonaDeclaration
    );
    expect(replaced.ok).toBe(true);
    expect(overlayOf(runtime)).toBeUndefined();
    expect(of(events, 'persona:memory-managed').at(-1)).toMatchObject({
      operation: 'clear',
      outcome: 'cleared',
      reason: 'settings-removed',
    });
  });

  it('carries over a hot swap that keeps manage', async () => {
    const { runtime } = harness({
      Analyst: [
        {
          toolCalls: [
            {
              name: 'memory_add_priority',
              arguments: { keyword: 'x', boost: 2 },
            },
          ],
        },
        { content: 'ok' },
      ],
    });
    await send(runtime, 'rank');
    const replaced = runtime.replacePersona(
      program(`persona Analyst {
  intent: "Analyse incidents, thoroughly"
  memory { threads: topic  prioritize: keywords("incident")  manage: [rules] }
}`).statements[0] as AST.PersonaDeclaration
    );
    expect(replaced.ok).toBe(true);
    expect(overlayOf(runtime)?.ops).toEqual([
      { kind: 'rule', keyword: 'x', boost: 2 },
    ]);
  });

  it('restores from a snapshot, and refuses an overlay outside the shapes (C23)', async () => {
    const { runtime } = harness({
      Analyst: [
        {
          toolCalls: [
            {
              name: 'memory_add_priority',
              arguments: { keyword: 'x', boost: 2 },
            },
          ],
        },
        { content: 'ok' },
      ],
    });
    await send(runtime, 'rank');
    const analyst = runtime.getPersona('Analyst')!;
    const state = analyst.getState();
    const snapshot = {
      state,
      shortTermMemory: state.memory.shortTerm,
      contextData: {},
      factsData: {},
    };
    await analyst.forget();
    expect(analyst.restore(snapshot).ok).toBe(true);
    expect(overlayOf(runtime)?.ops).toHaveLength(1);
    const bad = {
      ...snapshot,
      state: {
        ...state,
        memory: {
          ...state.memory,
          overlay: {
            ops: [{ kind: 'rule', keyword: 'x', boost: 99 }],
            floor: [],
          },
        },
      },
    };
    expect(analyst.restore(bad as never).ok).toBe(false);
  });

  it('never reaches another persona’s view, nor the journal (C8)', async () => {
    const { runtime, provider } = harness({
      Analyst: [
        { content: 'a' },
        { content: 'b' },
        {
          toolCalls: [
            {
              name: 'memory_merge_threads',
              arguments: { from: 't2', into: 't1' },
            },
          ],
        },
        { content: 'merged' },
      ],
      Watcher: [{ content: 'w1' }, { content: 'w2' }],
    });
    await send(runtime, 'x', 'alpha');
    await send(runtime, 'y', 'beta');
    await runtime.send('Watcher', 'look');
    const before = provider.histories.at(-1)!;
    await send(runtime, 'merge', 'alpha');
    await runtime.send('Watcher', 'look again');
    const after = provider.histories.at(-1)!;
    // The watcher's view gained only the new exchange, nothing reshaped.
    expect(after.slice(0, before.length)).toEqual(before);
  });
});

describe('risk (user decision, C16)', () => {
  it('refuses a governed persona that declares manage, at load', () => {
    const parsed = parseAnalysed(`persona Governed {
  intent: "g"
  risk: high because "touches production"
  memory { threads: topic  manage: [merge] }
}`);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime();
    // Past the analyzer, which refuses it too: the runtime's own guard.
    expect(() =>
      runtime.load(parsed.value.program, { analysed: 'by-host' } as never)
    ).toThrow(/does not reshape its own view/);
  });
});

describe('reproducibility (C24)', () => {
  it('two pcl eval runs on the same script give the same overlay, view and events', async () => {
    const evalCase = {
      name: 'manage',
      source: `${MANAGING}
workflow W {
  steps: Analyst -> Analyst -> Analyst
}`,
      workflow: 'W',
      input: 'incident report',
      expect: { status: 'completed' },
      script: {
        Analyst: [
          { content: 'one incident' },
          {
            toolCalls: [
              {
                name: 'memory_add_priority',
                arguments: { keyword: 'incident', boost: 3 },
              },
            ],
          },
          { content: 'two' },
          { content: 'three' },
        ],
      },
    };
    const run = async () => {
      const seen: unknown[] = [];
      const result = await runEvalCase(evalCase as never, {
        observe: (event) => {
          if (
            event.type === 'persona:memory-managed' ||
            event.type === 'persona:memory-view' ||
            event.type === 'persona:capability'
          ) {
            const { durationMs: _d, ...rest } = event as {
              durationMs?: number;
            };
            seen.push(rest);
          }
        },
      });
      return { passed: result.metrics.status, seen };
    };
    const first = await run();
    const second = await run();
    expect(first.passed).toBe('completed');
    expect(second).toEqual(first);
    expect(first.seen).toContainEqual(
      expect.objectContaining({
        type: 'persona:memory-managed',
        outcome: 'applied',
      })
    );
  });
});

describe('checkpoint and resume (C23)', () => {
  it('re-applies what a completed step committed, and never what an interrupted one staged', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { DirectoryCheckpointStore } = await import('../../src/runtime');
    const root = mkdtempSync(join(tmpdir(), 'pcl-manage-ckpt-'));
    mkdirSync(join(root, '.pcl'), { recursive: true });
    writeFileSync(join(root, 'pcl.json'), '{"name":"p","version":"1.0.0"}');
    const store = () =>
      new DirectoryCheckpointStore({
        directory: join(root, '.pcl', 'checkpoints'),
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
          Analyst: [
            {
              toolCalls: [
                {
                  name: 'memory_add_priority',
                  arguments: { keyword: 'kept', boost: 2 },
                },
              ],
            },
            { content: 'step one' },
            // Step two stages a rule, then its send fails: never recorded.
            {
              toolCalls: [
                {
                  name: 'memory_add_priority',
                  arguments: { keyword: 'lost', boost: 2 },
                },
              ],
            },
            { error: 'outage' },
          ],
        },
      })
    );
    const events: RuntimeEvent[] = [];
    first.on((event) => {
      events.push(event);
    });
    first.load(program(source));
    expect((await first.runWorkflow('W', 'start')).ok).toBe(false);
    const started = events.find((e) => e.type === 'workflow:started');
    if (started?.type !== 'workflow:started') throw new Error('no run');

    // Another process takes the run over.
    const second = createRuntime({ checkpoints: store() });
    second.setDefaultProvider(
      new ScriptedProvider({ script: { Analyst: [{ content: 'step two' }] } })
    );
    const replayed: RuntimeEvent[] = [];
    second.on((event) => {
      replayed.push(event);
    });
    second.load(program(source));
    const resumed = await second.resumeWorkflow(started.workflow.id);
    expect(resumed.ok).toBe(true);
    expect(
      second.getPersona('Analyst')!.getState().memory.overlay?.ops
    ).toEqual([{ kind: 'rule', keyword: 'kept', boost: 2 }]);
    expect(of(replayed, 'persona:memory-managed')).toContainEqual(
      expect.objectContaining({ operation: 'rule', outcome: 'replayed' })
    );
  });

  it('refuses the resume when the persona no longer permits what was recorded', () => {
    const { runtime } = harness({ Plain: [] });
    expect(() =>
      runtime
        .getPersona('Plain')!
        .replayMemoryOps([{ kind: 'merge', from: 'a', into: 'b' }])
    ).toThrow(/no longer permits/);
  });
});

describe('the mechanism is what keeps it: controls without it', () => {
  it('without manage, a refused result leaves the window like any message (control for C1)', async () => {
    const built = harness(
      {
        Tool: [
          { toolCalls: [{ name: 'delete_everything', arguments: {} }] },
          { content: 'refused, noted' },
          ...Array.from({ length: 12 }, (_, i) => ({ content: `filler ${i}` })),
        ],
      },
      `capability lookup { input { q: String } output { r: String } }
persona Tool { intent: "t"  capabilities: [lookup] }`,
      ['lookup']
    );
    built.runtime.getPersona('Tool')!.configure({ contextSize: 'compact' });
    await built.runtime.send('Tool', 'try it');
    for (let i = 0; i < 12; i++) await built.runtime.send('Tool', `chat ${i}`);
    expect(built.provider.histories.at(-1)!.join(' ')).not.toContain(
      'delete_everything'
    );
  });

  it('another capability keeps its digest (control for C21)', async () => {
    const { runtime, events } = harness(
      {
        Tool: [
          { toolCalls: [{ name: 'delete_everything', arguments: { x: 1 } }] },
          { content: 'done' },
        ],
      },
      `capability lookup { input { q: String } output { r: String } }
persona Tool { intent: "t"  capabilities: [lookup] }`,
      ['lookup']
    );
    await runtime.send('Tool', 'go');
    const [refused] = of(events, 'persona:capability');
    expect(refused!.argumentsDigest).toMatch(/^[0-9a-f]{64}$|^sha256:/);
  });
});

describe('agents (A1.11, C15)', () => {
  it('an agent has the tools only through its template, and starts with no calque', async () => {
    const { createAuditLog } = await import('../../src/audit');
    const { MemorySink } = await import('../audit/helpers');
    const provider = new CapturingProvider({
      script: { '*': [{ content: 'hello' }] },
    });
    const runtime = createRuntime({
      audit: createAuditLog({
        sink: new MemorySink(),
        subjectSalt: 'a-host-salt-of-at-least-16-bytes',
      }),
    });
    runtime.setDefaultProvider(provider);
    runtime.load(
      program(`persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer}\`
  memory { threads: topic  manage: [merge] }
}`)
    );
    const created = runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme',
    });
    expect(created.ok).toBe(true);
    const agent = runtime.getPersona('acme')!;
    expect(agent.getState().memory.overlay).toBeUndefined();
    await runtime.send('acme', 'hi');
    expect(provider.requests.at(-1)!.tools).toEqual(['memory_merge_threads']);
  });
});

describe('more of the lifetime and the floor (C1, C9, C11, C18, C22)', () => {
  const RULE = {
    toolCalls: [
      { name: 'memory_add_priority', arguments: { keyword: 'x', boost: 2 } },
    ],
  };

  it('a handover carries nothing of the calque, and the receiver keeps its own (C18)', async () => {
    const { runtime } = harness({ Analyst: [RULE, { content: 'ok' }] });
    await send(runtime, 'rank');
    expect(overlayOf(runtime)?.ops).toHaveLength(1);
    const handed = await runtime.handover('Analyst', 'Plain');
    expect(handed.ok).toBe(true);
    expect(
      runtime.getPersona('Plain')!.getState().memory.overlay
    ).toBeUndefined();
    expect([
      ...runtime.getPersona('Plain')!.getState().memory.context.keys(),
    ]).toEqual([]);
  });

  it('end() clears it (C11)', async () => {
    const { runtime } = harness({ Analyst: [RULE, { content: 'ok' }] });
    await send(runtime, 'rank');
    await runtime.getPersona('Analyst')!.end(0);
    expect(overlayOf(runtime)).toBeUndefined();
  });

  it('the permanent trim never reads a rule (C9)', async () => {
    const turns = Array.from({ length: 14 }, (_, i) => ({
      content: i % 2 === 0 ? `incident ${i}` : `incident x ${i}`,
    }));
    const twin = async (withRule: boolean) => {
      const { runtime } = harness({
        // The twin makes an accepted memory call whose rule matches nothing:
        // the floor holds the same two entries in both (a refused call keeps
        // none), and only the rule differs.
        Analyst: withRule
          ? [RULE, { content: 'ok' }, ...turns]
          : [
              {
                toolCalls: [
                  {
                    name: 'memory_add_priority',
                    arguments: { keyword: 'q', boost: 2 },
                  },
                ],
              },
              { content: 'ok' },
              ...turns,
            ],
      });
      runtime.getPersona('Analyst')!.configure({ contextSize: 'compact' });
      await send(runtime, 'rank');
      for (let i = 0; i < 14; i++) await send(runtime, `incident chat ${i}`);
      return runtime
        .getPersona('Analyst')!
        .getState()
        .memory.shortTerm.filter(
          (m) =>
            !m.content.includes('memory_add_priority') &&
            !m.content.includes('capability_result')
        )
        .map((m) => m.content);
    };
    const withRule = await twin(true);
    const without = await twin(false);
    // Same declared ranking, same kept messages: the rule never decided what
    // `shortTerm` lost for good.
    expect(withRule.filter((c) => c.startsWith('incident'))).toEqual(
      without.filter((c) => c.startsWith('incident'))
    );
  });

  it('an operation reaching a floor entry is the alert (C22)', async () => {
    const calls: string[] = [];
    const collector = new Proxy(
      {},
      {
        get: (_t, name) => (persona: string) =>
          calls.push(`${String(name)}:${persona}`),
      }
    ) as unknown as MetricsCollector;
    const { runtime } = harness({
      Analyst: [
        { content: 'one' },
        { toolCalls: [{ name: 'nothing_here', arguments: {} }] },
        { content: 'refused' },
        {
          toolCalls: [
            {
              name: 'memory_merge_threads',
              arguments: { from: 't2', into: 't1' },
            },
          ],
        },
        { content: 'merged' },
      ],
    });
    const stop = recordRuntimeMetrics(runtime, collector);
    await send(runtime, 'a', 'alpha');
    await send(runtime, 'b', 'beta');
    await send(runtime, 'merge', 'alpha');
    stop();
    expect(calls).toContain('recordMemoryManageFloorTouched:Analyst');
  });
});
