/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inherited `requires(...)` resolves where its ancestor wrote it
 * (ADR-010 D4, ADR-041 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `requires(Careful)` written by `M::Base` names `M::Careful`, whoever extends
 * `M::Base`. The runtime composed `M::Careful`; the analyzer resolved the name
 * from the child's scope, so it refused a valid program (`E_SEMANTIC_027`) or,
 * beside a top-level decoy of the same name, checked the decoy's contracts
 * while `M::Careful` ran.
 *
 * The effective resolution deduplicated entries by their spelling: a child's
 * own `Careful` and its ancestor's `M::Careful`, two skills, were one — a false
 * `E_SEMANTIC_227` at analysis, and the child's skill and its `verify` binding
 * dropped in silence at load. Entries are now keyed by the skill each one
 * designates, and every consumer reads that key.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { collectGenerationContext, generatePrompt } from '../../src/codegen';
import { parse } from '../../src/parser';
import { createRuntime, VerifierRegistry } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import { analysedProgram } from '../helpers/analysed';

const MODULE_CAREFUL = `skill Careful {
    instructions: "Cite the module source."
    constraints { "Cite a source" -> sourced }
    verify { sourced: "v.a" }
  }`;

const TOP_CAREFUL = `skill Careful {
  instructions: "Never guess at the top level."
  constraints { "Never guess" -> honest }
  verify { honest: "v.b" }
}`;

/** `M::Base` composing `M::Careful`, under the spelling given. */
const moduleBase = (written = 'Careful') => `module M {
  export ${MODULE_CAREFUL}
  export persona Base requires(${written}) { intent: "base" }
}`;

function diagnostics(source: string): { code: string; message: string }[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysed = analyze(parsed.value.program);
  const errors = analysed.ok ? analysed.value.errors : analysed.error;
  return errors.map((error) => ({ code: error.code, message: error.message }));
}

function loaded(program: AST.Program, persona: string) {
  const runtime = createRuntime({
    verifiers: new VerifierRegistry(
      ['v.a', 'v.b', 'v.own'].map((id) => ({
        id,
        run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
      }))
    ),
  });
  runtime.load(program);
  return runtime.getPersona(persona)!.getState().config;
}

function promptOf(program: AST.Program, persona: string): string {
  const context = collectGenerationContext(program);
  return generatePrompt(context.personas.get(persona)!, context);
}

describe('an inherited requires(...) resolves in its ancestor’s scope', () => {
  it.each(['Careful', 'M::Careful'])(
    'analyses, composes and emits M::Careful for Base requires(%s)',
    (written) => {
      const source = `${moduleBase(written)}\npersona P extends M::Base { intent: "pay" }`;
      expect(diagnostics(source)).toEqual([]);
      const program = analysedProgram(source);
      const config = loaded(program, 'P');
      expect(config.composedFrom).toEqual(['M::Careful']);
      expect(config.verify).toContainEqual(
        expect.objectContaining({ name: 'sourced', verifier: 'v.a' })
      );
      expect(promptOf(program, 'P')).toContain('Cite the module source.');
    }
  );

  it('checks the contracts of M::Careful, not those of a top-level decoy', () => {
    // P binds `sourced` to v.b, as the decoy does; M::Careful — what runs —
    // binds it to v.a. Checked against the decoy, the conflict went unseen.
    const source =
      `${moduleBase()}\n` +
      `skill Careful { verify { sourced: "v.b" } }\n` +
      `persona P extends M::Base { intent: "pay" verify { sourced: "v.b" } }`;
    const found = diagnostics(source);
    expect(found.map((entry) => entry.code)).toEqual([
      ErrorCode.SEMANTIC_CONFLICTING_FRAGMENTS,
    ]);
    expect(found[0]!.message).toContain("binds contract 'sourced' twice");
  });

  it('does not refuse M::Careful over a decoy that would conflict', () => {
    const source =
      `${moduleBase()}\n` +
      `skill Careful { verify { honest: "v.b" } }\n` +
      `persona P extends M::Base { intent: "pay" verify { honest: "v.own" } }`;
    expect(diagnostics(source)).toEqual([]);
    const program = analysedProgram(source);
    expect(loaded(program, 'P').composedFrom).toEqual(['M::Careful']);
    expect(promptOf(program, 'P')).not.toContain('Never guess');
  });

  it('resolves an ancestor’s own extends in its module', () => {
    const source =
      `module M {\n  persona Root { intent: "root" }\n` +
      `  export persona Base extends Root { intent: "base" }\n}\n` +
      `persona P extends M::Base { intent: "pay" }`;
    expect(diagnostics(source)).toEqual([]);
  });
});

describe('effective requires(...) are keyed by the skill, not its spelling', () => {
  it.each(['Careful', 'M::Careful'])(
    'composes both of two skills written Careful (Base requires(%s))',
    (written) => {
      const source =
        `${moduleBase(written)}\n${TOP_CAREFUL}\n` +
        `persona P extends M::Base requires(Careful) { intent: "pay" }`;
      expect(diagnostics(source)).toEqual([]);
      const program = analysedProgram(source);
      const config = loaded(program, 'P');
      expect(config.composedFrom).toEqual(['M::Careful', 'Careful']);
      expect(config.verify).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'sourced', verifier: 'v.a' }),
          expect.objectContaining({ name: 'honest', verifier: 'v.b' }),
        ])
      );
      const prompt = promptOf(program, 'P');
      expect(prompt).toContain('Cite the module source.');
      expect(prompt).toContain('Never guess at the top level.');
    }
  );

  it('still refuses one skill composed by the ancestor and again by the child', () => {
    const source =
      `${moduleBase()}\n` +
      `persona P extends M::Base requires(M::Careful) { intent: "pay" }`;
    const found = diagnostics(source);
    expect(found.map((entry) => entry.code)).toEqual([
      ErrorCode.SEMANTIC_SKILL_COMPOSED_TWICE,
    ]);
    expect(found[0]!.message.split('\n')[0]).toBe(
      `Persona "P" composes skill M::Careful twice (inherited from 'Base' and 9:36)`
    );
  });

  it('the prompt attributes a fragment by its key, as the runtime does', () => {
    const source =
      `${moduleBase()}\n${TOP_CAREFUL}\n` +
      `persona P extends M::Base requires(Careful) { intent: "pay" }`;
    const program = analysedProgram(source);
    const config = loaded(program, 'P');
    const context = collectGenerationContext(program);
    const prompt = generatePrompt(context.personas.get('P')!, context);
    expect(config.fragmentInstructions?.map((entry) => entry.from)).toEqual([
      'M::Careful',
      'Careful',
    ]);
    expect(prompt).toContain('Cite the module source.');
  });
});
