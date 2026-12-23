/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What the package entry point exports, checked at run time
 *
 * `src/index.ts` is what `dist/index.d.ts` is built from, so a consumer writing
 * `import { … } from '@pcl/sdk'` gets what these assertions exercise.
 *
 * Every assertion here runs. Type-level assertions live in
 * `tests/public-api.types.ts` instead, because the project's `tsconfig.json`
 * **excludes `tests/`**: a type assertion written in a `.test.ts` is checked by
 * nothing and can never fail. That file is checked by
 * `tsconfig.public-api.json`, which `npm run typecheck` runs.
 *
 * What both guard: until 2026-09-30, `PersonaState` and `WorkflowState` at this
 * entry point resolved to same-named interfaces in `src/types` that nothing
 * produced — the archive's state model, removed with the 30 exports that only
 * served it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  analyze,
  ContextPrioritizer,
  CostCalculator,
  CostTrackerRegistry,
  KNOWN_MODEL_PRICING,
  createPersona,
  createRuntime,
  KnowledgeSharing,
  parse,
  SemanticDeduplicator,
  sharedKnowledgeBlock,
  ThreadManager,
  VerifierRegistry,
  type ContextMessage,
  type KnowledgeStore,
  type SkillFragment,
  type Verifier,
} from '../src/index';
import * as RuntimeSubpath from '../src/runtime/index';
import { eventOf } from './runtime/events/fixtures';

describe('@pcl/sdk — PersonaState is the shape the runtime returns', () => {
  it('has the runtime fields, and none of the removed ones', () => {
    const state = createPersona('a', 'Agent').getState();

    // Asserted on the object, not on its type: this cannot be erased by the
    // compiler, and it is the shape a consumer actually receives.
    expect(Object.keys(state).sort()).toEqual([
      'active',
      'config',
      'id',
      'memory',
      'name',
      'stats',
    ]);
    // The removed declaration's fields, which a consumer used to be typed
    // against.
    for (const absent of [
      'primary',
      'weights',
      'spawned',
      'instances',
      'calibration',
    ]) {
      expect(state).not.toHaveProperty(absent);
    }
  });

  it('describes one persona rather than a table of personas', () => {
    const state = createPersona('a', 'Agent').getState();

    expect(state.name).toBe('Agent');
    expect(state.active).toBe(false);
    expect(state.memory.shortTerm).toEqual([]);
    expect(state.stats.messagesProcessed).toBe(0);
  });

  it('carries the composition fields phase 9 added', () => {
    const state = createPersona('a', 'Agent').getState();

    expect(state.config.composedFrom).toEqual([]);
    expect(state.config.fragmentInstructions).toEqual([]);
  });
});

describe('@pcl/sdk — the surfaces a host needs are reachable from the root', () => {
  it('exports the verifier registry and its contract', () => {
    const verifier: Verifier = {
      id: 'demo.ok',
      run: () => Promise.resolve({ status: 'pass', summary: 'ok' }),
    };

    expect(new VerifierRegistry([verifier]).ids()).toEqual(['demo.ok']);
  });

  it('exports SkillFragment, what getSkillFragment returns for a loaded skill', () => {
    const parsed = parse(
      'skill FromDisk {\n  instructions: "Cite the source file."\n}\n'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    // The root exports what a host needs to load: analyze() accepts the
    // program, and load requires that it did (ADR-080).
    const analysed = analyze(parsed.value.program);
    expect(analysed.ok && analysed.value.errors).toEqual([]);
    const runtime = createRuntime();
    runtime.load(parsed.value.program);

    const fragment: SkillFragment | null = runtime.getSkillFragment('FromDisk');
    expect(fragment?.instructions).toBe('Cite the source file.');
    expect(fragment?.preconditions).toEqual([]);
  });
});

describe('@pcl/sdk — the cost calculator createDatabaseAdapter takes', () => {
  it('is handed out by the root entry and by @pcl/sdk/runtime, as the same objects', () => {
    expect(typeof CostCalculator).toBe('function');
    expect(typeof KNOWN_MODEL_PRICING).toBe('object');
    expect(RuntimeSubpath.CostCalculator).toBe(CostCalculator);
    expect(RuntimeSubpath.KNOWN_MODEL_PRICING).toBe(KNOWN_MODEL_PRICING);
  });

  it('prices a usage from the default list, and tells unknown from free', () => {
    const calculator = new CostCalculator();
    const usage = {
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    };
    expect(
      calculator.calculateCostBreakdown(usage, 'deepseek-chat')
    ).toMatchObject({
      known: true,
    });
    expect(calculator.calculateCost(usage, 'deepseek-chat')).toBeGreaterThan(0);
    expect(
      calculator.calculateCostBreakdown(usage, 'no-such-model').known
    ).toBe(false);
  });

  it('publishes a frozen price list: a write cannot reprice later calculators', () => {
    expect(Object.isFrozen(KNOWN_MODEL_PRICING)).toBe(true);
    expect(Object.isFrozen(KNOWN_MODEL_PRICING['deepseek-chat'])).toBe(true);
    expect(() => {
      (
        KNOWN_MODEL_PRICING['deepseek-chat'] as { inputCostPer1M: number }
      ).inputCostPer1M = 0;
    }).toThrow(TypeError);
    expect(() => {
      (KNOWN_MODEL_PRICING as Record<string, unknown>)['free-model'] = {};
    }).toThrow(TypeError);
    expect(new CostCalculator().getPricing('free-model')).toBeUndefined();
  });

  it('writes a cost row when given to createDatabaseAdapter, as documented', async () => {
    const rows: Array<[string, Record<string, unknown>]> = [];
    const db = RuntimeSubpath.createDatabaseAdapter({
      provider: {
        insert: async (table, data) => {
          rows.push([table, data]);
        },
      },
      costCalculator: new CostCalculator(),
      flushInterval: 60_000,
    });
    await db.handler(eventOf('persona:response'));
    await db.close();

    const costs = rows.filter(([table]) => table === 'pcl_costs');
    expect(costs).toHaveLength(1);
    expect(costs[0][1]).toMatchObject({ model: 'claude-haiku-4-5' });
    expect(costs[0][1].cost).toBeGreaterThan(0);
  });
});

describe('@pcl/sdk — memory and context classes a host runs directly (ADR-020)', () => {
  it('CostTrackerRegistry: records a provider spend and totals it', () => {
    const registry = new CostTrackerRegistry();
    const anthropic = registry.register('anthropic');

    anthropic.record('anthropic', 'claude-sonnet-5', {
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    });

    expect(registry.get('anthropic')?.getTotalCost()).toBeGreaterThan(0);
    expect(registry.getGlobal().getTotalCost()).toBe(0);
  });

  it('ContextPrioritizer: scores a message by recency, role and length', () => {
    const prioritizer = new ContextPrioritizer();
    const message: ContextMessage = {
      id: 'm1',
      role: 'user',
      content: 'Please review this diff for leaked credentials.',
      timestamp: Date.now(),
      importance: 0,
      tokenCount: 10,
      metadata: {},
    };

    const scored = prioritizer.computeImportance(message);

    expect(scored.importance).toBeGreaterThan(0);
    expect(scored.importance).toBeLessThanOrEqual(1);
  });

  it('SemanticDeduplicator: drops a message that repeats an earlier one', () => {
    const deduplicator = new SemanticDeduplicator(0.7);
    const base = {
      role: 'user' as const,
      timestamp: Date.now(),
      importance: 0.5,
      tokenCount: 5,
      metadata: {},
    };
    const messages: ContextMessage[] = [
      { ...base, id: 'm1', content: 'deploy the staging build' },
      { ...base, id: 'm2', content: 'deploy the staging build' },
    ];

    const result = deduplicator.deduplicate(messages);

    expect(result.kept).toEqual(['m1']);
    expect(result.duplicates).toEqual(['m2']);
  });

  it('KnowledgeSharing: publishes to a declared topic and a receiver reads it', async () => {
    const entries = new Map<string, Parameters<KnowledgeStore['put']>[0]>();
    const store: KnowledgeStore = {
      put: (entry) => {
        entries.set(entry.id, entry);
        return Promise.resolve();
      },
      get: (id) => Promise.resolve(entries.get(id) ?? null),
      list: (topic) =>
        Promise.resolve(
          [...entries.values()].filter((entry) => entry.topic === topic)
        ),
      remove: (id) => Promise.resolve(entries.delete(id)),
    };

    const sharing = new KnowledgeSharing(store, 'session-1');
    const publishSettings = {
      publish: ['security.findings'],
      receive: [],
      limit: 10,
      retain: null,
      retainMs: null,
    };

    const entry = await sharing.publish({
      persona: 'Auditor',
      settings: publishSettings,
      topic: 'security.findings',
      content: 'No leaked credentials found in this diff.',
      source: 'host',
    });

    const received = await sharing.receive({
      ...publishSettings,
      publish: [],
      receive: ['security.findings'],
    });
    const block = sharedKnowledgeBlock(received);

    expect(entry.topic).toBe('security.findings');
    expect(received).toHaveLength(1);
    expect(block).toContain('No leaked credentials');
  });

  it("ThreadManager: groups a persona's messages into a thread and disposes cleanly", () => {
    const threads = new ThreadManager();
    try {
      const thread = threads.createThread('assistant', { topic: 'demo' });

      const message: ContextMessage = {
        id: 'm1',
        role: 'user',
        content: 'What is PCL?',
        timestamp: Date.now(),
        importance: 0,
        tokenCount: 4,
        metadata: {},
      };
      threads.addToActiveThread('assistant', message);

      const active = threads.getActiveThread('assistant');

      expect(active?.id).toBe(thread.id);
      expect(active?.messages).toHaveLength(1);
      expect(threads.getPersonaThreads('assistant')).toHaveLength(1);
    } finally {
      // Idempotent by contract; calling it twice must not throw.
      threads.dispose();
      threads.dispose();
    }
  });
});

describe('@pcl/sdk — the removed state model is gone', () => {
  it('no longer exports any of its runtime values', async () => {
    // A name re-added to `src/types` would silently start being exported
    // again, so this is checked by name rather than by absence of an import.
    const api = (await import('../src/index')) as Record<string, unknown>;

    for (const name of [
      'DEFAULT_STATE',
      'DEFAULT_COGNITIVE',
      'TRACE_LEVELS',
      'AUDIT_MODES',
      'RUNTIME_STATUSES',
      'STEP_STATUSES',
      'SessionId',
      'SnapshotId',
    ]) {
      expect(api[name], `${name} should no longer be exported`).toBeUndefined();
    }
  });

  it('no longer exports the branded ids, because nothing types them', async () => {
    // This case used to assert the opposite, for a reason it stated: "the
    // registry types them, so they stay". The registry that typed them was
    // `src/registry/types.ts` — the second, personas/teams/workflows model —
    // and it is gone along with `FileBackend`, its only implementation. With
    // that pair deleted, `tests/public-surface.test.ts` reported `PersonaId`,
    // `TeamId`, `WorkflowId`, `SkillId`, `SemVer` and `UUID` as exported and
    // imported nowhere, so they were removed too. The live model identifies an
    // artefact with a plain `string`.
    const api = (await import('../src/index')) as Record<string, unknown>;

    for (const name of [
      'PersonaId',
      'TeamId',
      'WorkflowId',
      'SkillId',
      'SemVer',
      'UUID',
      'Brand',
    ]) {
      expect(api[name], `${name} should no longer be exported`).toBeUndefined();
    }
  });
});

describe('@pcl/sdk/loader — the host-recovery path the runtime names', () => {
  // `persona-config.ts` and `Runtime.load` refuse an unresolved program by
  // telling the host to call loadProgramFile(): it must be importable.
  it('exports loadProgramFile and skillSourcesFor', async () => {
    const loader = await import('../src/loader/index');
    expect(typeof loader.loadProgramFile).toBe('function');
    expect(typeof loader.skillSourcesFor).toBe('function');
  });

  it('loadProgramFile loads a program the runtime accepts', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { loadProgramFile } = await import('../src/loader/index');
    const dir = mkdtempSync(join(tmpdir(), 'pcl-loader-api-'));
    writeFileSync(join(dir, 'pcl.json'), '{"name":"p","version":"1.0.0"}');
    const file = join(dir, 'a.pcl');
    const source = 'persona Solo { intent: "s" }\n';
    writeFileSync(file, source);

    const loaded = loadProgramFile(file, source);
    expect(loaded.ok).toBe(true);
    const runtime = createRuntime();
    expect(() => runtime.load(loaded.program)).not.toThrow();
  });
});
