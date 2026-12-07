/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every entry that takes a declaration refuses a refused form (ADR-039 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The security review of ADR-039 found doors past `load` and `programAsLoaded`
 * that took a declaration with no guard: the swap paths (G1), a saved or
 * directly-run workflow (G2), and the prompt of a team or of a persona built
 * against a hand-made context (G3). Each accepted a decorator, a type
 * parameter or a nested persona and dropped it in silence. And the parser
 * dropped a modifier written before `export` — `priv export persona Q`
 * exported Q with no diagnostic (item b, E_SEMANTIC_132).
 *
 * Each test fails when its guard is removed (mutation proofs in ADR-040 §10).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generatePrompt,
  generateTeamPrompt,
} from '../../src/codegen';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import { ErrorCode } from '../../src/types';

/** The AST as parsed: decorators and type parameters kept for the analyzer. */
function parsed(source: string): AST.Program {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value.program;
}

function first<T extends AST.Statement>(source: string, kind: T['kind']): T {
  return parsed(source).statements.find((s) => s.kind === kind) as T;
}

function loadedRuntime() {
  const runtime = createRuntime();
  runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
  runtime.load(parsed('persona P { intent: "p" }'));
  return runtime;
}

const DECORATED_P = '@deprecated("x") persona P { intent: "swapped" }';

describe('G1 — the swap paths refuse a refused form', () => {
  it('replacePersona refuses a decorated declaration and keeps the persona', () => {
    const runtime = loadedRuntime();
    const result = runtime.replacePersona(
      first<AST.PersonaDeclaration>(DECORATED_P, 'PersonaDeclaration')
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toContain(
      ErrorCode.SEMANTIC_DECORATOR_REFUSED
    );
    expect(runtime.getPersona('P')!.getState().config.intent).toBe('p');
  });

  it('replacePersonas and the dry runs refuse type parameters', () => {
    const runtime = loadedRuntime();
    const decl = first<AST.PersonaDeclaration>(
      'persona P<T> { intent: "swapped" }',
      'PersonaDeclaration'
    );
    for (const result of [
      runtime.replacePersonas([decl]),
      runtime.canReplacePersonas([decl]),
      runtime.canReplacePersona(decl),
    ]) {
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error.message).toContain(
        ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED
      );
    }
  });

  it('refuses an interface swapped in with a batch when it carries a refused member', () => {
    const runtime = loadedRuntime();
    const iface = first<AST.InterfaceDeclaration>(
      'interface I { readonly tone: String }',
      'InterfaceDeclaration'
    );
    const result = runtime.replacePersonas([], '', [
      { declaration: iface, capabilities: [] },
    ]);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toContain(
      ErrorCode.SEMANTIC_INTERFACE_MEMBER_REFUSED
    );
    expect(runtime.getInterface('I')).toBeNull();
  });
});

describe('G2 — a workflow handed to the runtime refuses a refused form', () => {
  const GENERIC = 'workflow W<T> { steps: P }';

  it('saveWorkflow refuses type parameters and stores nothing', () => {
    const runtime = loadedRuntime();
    expect(() =>
      runtime.saveWorkflow(
        first<AST.WorkflowDeclaration>(GENERIC, 'WorkflowDeclaration')
      )
    ).toThrow(ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED);
    expect(runtime.getWorkflow('W')).toBeUndefined();
  });

  it('runWorkflow refuses a decorated declaration handed in directly', async () => {
    const runtime = loadedRuntime();
    const result = await runtime.runWorkflow(
      first<AST.WorkflowDeclaration>(
        '@x workflow W { steps: P }',
        'WorkflowDeclaration'
      ),
      'go'
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toContain(
      ErrorCode.SEMANTIC_DECORATOR_REFUSED
    );
  });
});

describe('G3 — the prompt generators refuse what they read', () => {
  it('generateTeamPrompt refuses a decorated team', () => {
    const program = parsed(
      'persona A { intent: "a" }\n@x team T { members: [A] }'
    );
    const team = program.statements.find(
      (s) => s.kind === 'TeamDeclaration'
    ) as AST.TeamDeclaration;
    const members = new Map([
      ['A', program.statements[0] as AST.PersonaDeclaration],
    ]);
    expect(() => generateTeamPrompt(team, members)).toThrow(
      ErrorCode.SEMANTIC_DECORATOR_REFUSED
    );
  });

  it('generatePrompt refuses a context whose parent carries a refused form', () => {
    const child = first<AST.PersonaDeclaration>(
      'persona C extends B { intent: "c" }',
      'PersonaDeclaration'
    );
    const base = first<AST.PersonaDeclaration>(
      'persona B<T> { intent: "b" }',
      'PersonaDeclaration'
    );
    const context = {
      ...collectGenerationContext(
        parsed('persona C extends B { intent: "c" }\npersona B { intent: "b" }')
      ),
      personas: new Map([
        ['C', child],
        ['B', base],
      ]),
    };
    expect(() => generatePrompt(child, {}, context)).toThrow(
      ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED
    );
  });
});

describe('item (b) — a modifier with nothing to carry it is refused (E_SEMANTIC_132)', () => {
  const errorsOf = (source: string) => {
    const result = parse(source);
    if (!result.ok) throw new Error('parse() is expected to return Ok');
    return result.value.errors;
  };

  it('refuses `priv export persona Q` at `priv`, never exporting Q in silence', () => {
    const errors = errorsOf('priv export persona Q { intent: "x" }');
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_MODIFIER_WITHOUT_DECLARATION,
    ]);
    expect(errors[0]!.span?.start.offset).toBe(0);
    expect(errors[0]!.message).toContain("remove 'priv' to export it");
  });

  it.each([
    ['pub import { A } from "./a.pcl"', 'import'],
    ['pub module M { }', 'module'],
    ['mut let x = 1', 'let'],
    ['static if (a) { }', 'if'],
  ])('refuses the modifier in %j', (source, before) => {
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_MODIFIER_WITHOUT_DECLARATION
    );
    expect(
      errors.find(
        (e) => e.code === ErrorCode.SEMANTIC_MODIFIER_WITHOUT_DECLARATION
      )!.message
    ).toContain(`before \`${before}\``);
  });

  it('leaves a modifier on a declaration to the analyzer (pub persona parses clean)', () => {
    expect(errorsOf('pub persona Q { intent: "x" }')).toEqual([]);
  });
});
