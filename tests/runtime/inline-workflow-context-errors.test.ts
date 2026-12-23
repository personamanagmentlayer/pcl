/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an error on a context declaration is never repeated (ADR-080 I4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `analyseInContext` runs the combined analysis once the context alone is
 * known clean (cached per generation): by that invariant, every error the
 * combined analysis can report through this analyzer's own checks — name
 * collision, reference resolution, composition cycles — falls on the new
 * declaration's own span, because nothing in the context can reference a
 * name that exists only once the new declaration is added without breaking
 * the context-alone invariant first. `tests/runtime/inline-workflows.test.ts`
 * exercises that path with real diagnostics.
 *
 * The generic-message branch (`ownSpans`, ADR-080 D6, I4) is defense in
 * depth against an analyzer check added later that is not reference-based —
 * a global, non-local invariant over the whole program. This file proves the
 * mechanism itself: `analyze` is intercepted to inject an error whose span
 * is a real span object taken from a **context** statement, never one
 * synthesized — so the comparison in `ownSpans` is the real `Set.has` over
 * real AST span objects, exactly as the runtime builds it — and checks that
 * the refusal names no code, no span: the generic line, not the specific one.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseCommand } from '../../src/commands';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime, type Runtime } from '../../src/runtime';
import { analysedProgram } from '../helpers/analysed';

const state = vi.hoisted(() => ({ inject: false }));

vi.mock('../../src/semantic', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/semantic')>();
  return {
    ...original,
    analyze: (...args: Parameters<typeof original.analyze>) => {
      const [program] = args;
      const result = original.analyze(...args);
      const last = program.statements[program.statements.length - 1];
      const isProbe =
        last?.kind === 'WorkflowDeclaration' &&
        (last as { id: { name: string } }).id.name === 'Probe';
      if (!state.inject || !isProbe || !result.ok) return result;
      // A span taken from a CONTEXT statement — never Probe's own subtree —
      // the same object identity `ownSpans` compares against.
      const contextSpan = program.statements[0]!.span;
      return {
        ok: true,
        value: {
          ...result.value,
          errors: [
            ...result.value.errors,
            {
              code: 'E_TEST_SYNTHETIC',
              message: 'a synthetic error on a context span',
              span: contextSpan,
            },
          ],
        },
      };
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

describe('an error on a context-only span is reported generically (I4)', () => {
  it('names no code when the error falls on a context statement', async () => {
    const target = runtime();
    state.inject = true;
    try {
      const result = await command(target, '/persona workflow A -> B as Probe');
      expect(result.ok).toBe(false);
      expect(result.suggestion).toContain('do not analyse with "Probe"');
      expect(result.suggestion).not.toContain('E_TEST_SYNTHETIC');
      expect(result.suggestion).not.toContain('synthetic error');
    } finally {
      state.inject = false;
    }
  });

  it('is unaffected when the same program is analysed without the injection', async () => {
    const target = runtime();
    const result = await command(target, '/persona workflow A -> B as Probe');
    expect(result.ok).toBe(true);
  });
});
