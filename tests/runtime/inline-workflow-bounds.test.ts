/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inline workflow's bounds hold before any analysis (ADR-080 B1, B2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A command — perhaps a model's — builds the workflow. Its size is refused
 * before the analyser runs: the analyser is spied on, and must not be called.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseCommand } from '../../src/commands';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime, type Runtime } from '../../src/runtime';
import { INLINE_WORKFLOW_LIMITS } from '../../src/runtime/inline-context';
import { analysedProgram } from '../helpers/analysed';

const calls = vi.hoisted(() => ({ analyze: 0 }));

vi.mock('../../src/semantic', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/semantic')>();
  return {
    ...original,
    analyze: (...args: Parameters<typeof original.analyze>) => {
      calls.analyze += 1;
      return original.analyze(...args);
    },
  };
});

const CAST = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

function runtime(): Runtime {
  const built = createRuntime({});
  built.setDefaultProvider(new ScriptedProvider({ script: { '*': [] } }));
  built.load(analysedProgram(CAST));
  return built;
}

async function command(target: Runtime, line: string) {
  const parsed = parseCommand(line);
  if (!parsed.ok)
    throw new Error(
      `${line}: ${parsed.error.map((e) => e.message).join('; ')}`
    );
  return target.execute(parsed.value);
}

/** Counts the analyses a command causes, the runtime built beforehand. */
async function analysesOf(target: Runtime, line: string) {
  const before = calls.analyze;
  const result = await command(target, line);
  return { result, analyses: calls.analyze - before };
}

describe('B1 — bounds before any analysis', () => {
  it('refuses steps past 64 nodes, and the analyser is not called', async () => {
    const target = runtime();
    const steps = Array.from(
      { length: INLINE_WORKFLOW_LIMITS.maxNodes + 1 },
      (_, i) => (i % 2 === 0 ? 'A' : 'B')
    ).join(' -> ');
    const { result, analyses } = await analysesOf(
      target,
      `/persona workflow ${steps} as Long`
    );
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('at most 64 nodes');
    expect(analyses).toBe(0);
  });

  it('accepts exactly 64 nodes (the bound is inclusive), and analyses it', async () => {
    const target = runtime();
    // A sequence of 63 steps is 64 nodes: the sequence and its steps.
    const steps = Array.from(
      { length: INLINE_WORKFLOW_LIMITS.maxNodes - 1 },
      (_, i) => (i % 2 === 0 ? 'A' : 'B')
    ).join(' -> ');
    const { result, analyses } = await analysesOf(
      target,
      `/persona workflow ${steps} as Edge`
    );
    expect(result.ok, result.suggestion).toBe(true);
    expect(analyses).toBeGreaterThan(0);
  });

  it('refuses steps nested past 8 levels, and the analyser is not called', async () => {
    const target = runtime();
    // Parentheses alone add no level (the reader drops a group and flattens a
    // sequence): a sequence inside a choice inside a sequence does.
    const nest = (levels: number): string =>
      levels <= 1
        ? 'A'
        : levels % 2 === 1
          ? `A -> (${nest(levels - 1)})`
          : `B | (${nest(levels - 1)})`;
    const deep = nest(INLINE_WORKFLOW_LIMITS.maxDepth + 2);
    const { result, analyses } = await analysesOf(
      target,
      `/persona workflow ${deep} as Deep`
    );
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('nest at most 8 levels');
    expect(analyses).toBe(0);
  });

  it('refuses a name past 64 characters, and the analyser is not called', async () => {
    const target = runtime();
    const name = `W${'x'.repeat(INLINE_WORKFLOW_LIMITS.maxName)}`;
    const { result, analyses } = await analysesOf(
      target,
      `/persona workflow A -> B as ${name}`
    );
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('at most 64 characters');
    expect(analyses).toBe(0);
  });
});

describe('B2 — at most 64 inline workflows, none evicted', () => {
  it('refuses the 65th, the analyser is not called, and the first still runs', async () => {
    const target = runtime();
    for (let i = 0; i < INLINE_WORKFLOW_LIMITS.maxSaved; i += 1) {
      expect(
        (await command(target, `/persona workflow A -> B as W${i}`)).ok
      ).toBe(true);
    }
    const { result, analyses } = await analysesOf(
      target,
      '/persona workflow A -> B as Extra'
    );
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('at most 64 inline workflows');
    expect(analyses).toBe(0);
    expect(target.getWorkflowNames()).toContain('W0');
    // Replacing one of the 64 is not a 65th.
    expect((await command(target, '/persona workflow B -> A as W0')).ok).toBe(
      true
    );
    // Deleting one frees a place.
    expect((await command(target, '/persona workflow delete W1')).ok).toBe(
      true
    );
    expect(
      (await command(target, '/persona workflow A -> B as Extra')).ok
    ).toBe(true);
  });
});
