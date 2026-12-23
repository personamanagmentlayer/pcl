/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `export` is a visibility, never a reason to drop a declaration (ADR-035)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on 2026-10-17: `export persona P` and `export capability C` passed
 * `pcl check`, the runtime loaded neither, and the JSON target emitted an
 * empty document; an exported or in-module team naming an undeclared member
 * passed the analyzer. Each assertion below is one of those consumers.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generateJSON, generateTypeScript } from '../../src/codegen';
import {
  programAsLoaded,
  unwrapExports,
} from '../../src/compose/loaded-program';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { parseAnalysed } from '../helpers/analysed';

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function errorCodes(source: string): string[] {
  const analysis = analyze(programOf(source));
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error) => error.code);
}

const EXPORTED = `export persona P {
  intent: "exported"
}
export capability C {
  input { q: String }
  output { r: String }
}
persona Q {
  intent: "uses C"
  capabilities: [C]
}`;

describe('unwrapExports', () => {
  it('replaces each export with the declaration it carries, modules included', () => {
    const program = unwrapExports(
      programOf(
        'export persona A { intent: "a" }\nmodule M {\n  export persona B { intent: "b" }\n}'
      )
    );
    expect(program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
      'ModuleDeclaration',
    ]);
    // A module keeps its visibility as one canonical export at its end
    // (ADR-041 D9): the runtime and the targets resolve paths by it.
    const body = (program.statements[1] as AST.ModuleDeclaration).body;
    expect(body.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
      'ExportDeclaration',
    ]);
    const canonical = body[1] as AST.ExportDeclaration;
    expect(canonical.declaration).toBeNull();
    expect(canonical.specifiers.map((s) => s.local.name)).toEqual(['B']);
  });

  it('ends a module in one export { … } of every spelling, in declaration order (ADR-041 D9)', () => {
    const once = programAsLoaded(
      programOf(`module M {
  export persona A { intent: "a" }
  persona B { intent: "b" }
  pub persona C { intent: "c" }
  persona D { intent: "d" }
  export { B }
}`)
    );
    const body = (once.statements[0] as AST.ModuleDeclaration).body;
    expect(body.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
      'PersonaDeclaration',
      'PersonaDeclaration',
      'PersonaDeclaration',
      'ExportDeclaration',
    ]);
    const canonical = body[4] as AST.ExportDeclaration;
    expect(canonical.declaration).toBeNull();
    expect(canonical.specifiers.map((s) => s.local.name)).toEqual([
      'A',
      'B',
      'C',
    ]);
    // A second pass is the same program, to the object.
    expect(programAsLoaded(once)).toBe(once);
    expect(unwrapExports(once)).toBe(once);
  });

  it('writes no export into a module that exports nothing', () => {
    const loaded = programAsLoaded(
      programOf('module M { persona A { intent: "a" } }')
    );
    expect(
      (loaded.statements[0] as AST.ModuleDeclaration).body.map((s) => s.kind)
    ).toEqual(['PersonaDeclaration']);
  });

  it('drops `export { A }`, which names a declaration already made', () => {
    const program = unwrapExports(
      programOf('persona A { intent: "a" }\nexport { A }')
    );
    expect(program.statements.map((s) => s.kind)).toEqual([
      'PersonaDeclaration',
    ]);
  });

  it('returns the very program when nothing is exported, and is idempotent', () => {
    const plain = programOf('persona A { intent: "a" }');
    expect(unwrapExports(plain)).toBe(plain);
    const once = programAsLoaded(programOf(EXPORTED));
    expect(programAsLoaded(once)).toBe(once);
  });
});

describe('every consumer sees an exported declaration', () => {
  it('the runtime loads an exported persona and an exported capability', () => {
    const runtime = createRuntime({
      capabilities: new Map([['C', async () => ({ r: 'ok' })]]),
    });
    runtime.load(programOf(EXPORTED));

    expect(runtime.getPersona('P')).toBeDefined();
    expect(runtime.getCapabilityDeclaration('C')).not.toBeNull();
    // Q's grant resolves against the exported declaration.
    expect(runtime.getPersona('Q')).toBeDefined();
  });

  it('the runtime loads a persona exported from a module', () => {
    const runtime = createRuntime({});
    runtime.load(
      programOf('module M {\n  export persona P {\n    intent: "x"\n  }\n}')
    );
    expect(runtime.getPersona('M::P')).toBeDefined();
  });

  it('the JSON and TypeScript targets emit an exported declaration as an unexported one', () => {
    const unexported = EXPORTED.replace(/^export /gm, '');
    expect(generateJSON(programOf(EXPORTED))).toBe(
      generateJSON(programOf(unexported))
    );
    expect(generateTypeScript(programOf(EXPORTED))).toBe(
      generateTypeScript(programOf(unexported))
    );
  });
});

describe('the analyzer checks what an export or a module carries', () => {
  it.each([
    ['plain', 'team T { members: [Ghost] }'],
    ['exported', 'export team T { members: [Ghost] }'],
    ['in a module', 'module M {\n  team T { members: [Ghost] }\n}'],
    [
      'exported from a module',
      'module M {\n  export team T { members: [Ghost] }\n}',
    ],
  ])('refuses an unknown team member, %s', (_label, source) => {
    expect(errorCodes(source)).toEqual(['E_TYPE_002']);
  });

  it('resolves `extends` against an exported parent', () => {
    expect(
      errorCodes(
        'export persona Base {\n  intent: "base"\n}\npersona Child extends Base {\n  tone: formal\n}'
      )
    ).toEqual([]);
  });
});
