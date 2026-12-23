/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the one resolver of declaration names (ADR-041 D3, D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `resolveDeclarationName` is the rule the analyzer, the runtime, the targets
 * and the editor share; each adapts its own storage to `DeclarationScope`.
 * Tested here on the AST index, the adapter the targets use.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  bareNameHint,
  canonicalDeclarations,
  describePathRefusal,
  indexProgramScopes,
  resolveDeclarationName,
  resolveInProgram,
  resolveReference,
} from '../../src/compose/scope';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { parse } from '../../src/parser';

function scopesOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return {
    program: parsed.value.program,
    scopes: indexProgramScopes(parsed.value.program.statements),
  };
}

const SOURCE = `
persona Top { intent: "t" }
module A {
  persona Private { intent: "p" }
  export persona Public { intent: "p" }
  pub persona Pubbed { intent: "p" }
  persona Listed { intent: "l" }
  export { Listed }
  export module B {
    export persona X { intent: "x" }
    persona Y { intent: "y" }
  }
  module C { export persona Z { intent: "z" } }
}
`;

describe('the canonical key', () => {
  it('is the path of the enclosing modules, then the name', () => {
    const { scopes } = scopesOf(SOURCE);
    expect(canonicalDeclarations(scopes).map((entry) => entry.key)).toEqual([
      'Top',
      'A',
      'A::Private',
      'A::Public',
      'A::Pubbed',
      'A::Listed',
      'A::B',
      'A::B::X',
      'A::B::Y',
      'A::C',
      'A::C::Z',
    ]);
  });
});

describe('visibility — export, export { }, pub (D2)', () => {
  it.each([
    ['A::Public', true],
    ['A::Pubbed', true],
    ['A::Listed', true],
    ['A::Private', false],
  ])('%s from the top level resolves: %s', (path, ok) => {
    const { scopes } = scopesOf(SOURCE);
    const resolved = resolveDeclarationName(scopes.file, path);
    expect(resolved.ok).toBe(ok);
    if (!resolved.ok) expect(resolved.reason).toBe('not-exported');
  });
});

describe('resolution (D3)', () => {
  it('a bare name walks up, never down', () => {
    const { scopes } = scopesOf(SOURCE);
    expect(resolveDeclarationName(scopes.file, 'Public')).toMatchObject({
      ok: false,
      reason: 'unknown-head',
    });
  });

  it('a path whose middle segment is not exported stops there', () => {
    const { scopes } = scopesOf(SOURCE);
    const resolved = resolveDeclarationName(scopes.file, 'A::C::Z');
    expect(resolved).toMatchObject({
      ok: false,
      reason: 'not-exported',
      segment: 1,
      owner: 'A',
    });
  });

  it('a path through a persona is not-a-module', () => {
    const { scopes } = scopesOf(SOURCE);
    expect(resolveDeclarationName(scopes.file, 'Top::X')).toMatchObject({
      ok: false,
      reason: 'not-a-module',
      owner: 'Top',
    });
  });

  it('a name a module does not declare is no-such-member, with its exports', () => {
    const { scopes } = scopesOf(SOURCE);
    const resolved = resolveDeclarationName(scopes.file, 'A::Ghost');
    expect(resolved).toMatchObject({
      ok: false,
      reason: 'no-such-member',
      exports: ['Public', 'Pubbed', 'Listed', 'B'],
    });
  });

  it('from inside a module, its own members are visible, exported or not', () => {
    const { program, scopes } = scopesOf(SOURCE);
    const a = program.statements[1] as AST.ModuleDeclaration;
    const b = (
      a.body.find(
        (s) =>
          s.kind === 'ExportDeclaration' &&
          (s as AST.ExportDeclaration).declaration?.kind === 'ModuleDeclaration'
      ) as AST.ExportDeclaration
    ).declaration as AST.ModuleDeclaration;
    const y = b.body.find(
      (s) =>
        s.kind === 'PersonaDeclaration' &&
        (s as AST.PersonaDeclaration).id.name === 'Y'
    )!;
    // Written in B: A::B::Y names a member B does not export — S lies in B.
    expect(resolveInProgram(scopes, y, 'A::B::Y')).toMatchObject({
      ok: true,
      key: 'A::B::Y',
    });
    // And A::Private, from inside B, which lies inside A.
    expect(resolveInProgram(scopes, y, 'A::Private')).toMatchObject({
      ok: true,
      key: 'A::Private',
    });
  });

  it('an owned capability key is one name, not a path', () => {
    const { program } = scopesOf(`
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
`);
    // The desugar hoists the interface's fn as the key Searchable::search.
    const scopes = indexProgramScopes(programAsLoaded(program).statements);
    expect(resolveReference(scopes.file, 'Searchable::search')).toMatchObject({
      ok: true,
      key: 'Searchable::search',
    });
    // Read as a path it names nothing: Searchable is an interface.
    expect(
      resolveDeclarationName(scopes.file, 'Searchable::search')
    ).toMatchObject({ ok: false, reason: 'not-a-module' });
  });
});

describe('the words of E_SEMANTIC_137', () => {
  it('an unknown head is the position’s to report', () => {
    const { scopes } = scopesOf(SOURCE);
    const resolved = resolveDeclarationName(scopes.file, 'Nobody::X');
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(describePathRefusal(resolved)).toBeNull();
  });

  it('a bare name a module holds gets its path, and the export it needs', () => {
    const { scopes } = scopesOf(SOURCE);
    expect(bareNameHint(scopes.file, 'Public')).toBe(
      "'Public' is declared in module A: write A::Public"
    );
    expect(bareNameHint(scopes.file, 'Private')).toBe(
      "'Private' is declared in module A: write A::Private, and export it from A"
    );
    expect(bareNameHint(scopes.file, 'Nothing')).toBeNull();
  });
});

describe('a capability field’s type resolves where the field is written', () => {
  /** The literal values a capability's input field `level` admits, loaded. */
  function levelValues(source: string, capability: string): unknown {
    const { program } = scopesOf(source);
    const loaded = programAsLoaded(program);
    const scopes = indexProgramScopes(loaded.statements);
    const entry = canonicalDeclarations(scopes).find(
      ({ key }) => key === capability
    )!;
    const decl = entry.declaration as AST.CapabilityDeclaration;
    const field = decl.input!.fields.find((f) => f.name.name === 'level')!;
    const type = field.type as AST.UnionType;
    return type.types.map(
      (member) => (member as AST.LiteralType).literal.value
    );
  }

  it('a module’s enum shadows a top-level one of the same name', () => {
    expect(
      levelValues(
        `enum Level { Low, High }
module M {
  enum Level { Red, Blue }
  capability Pick { input { level: Level } output { ok: Bool } }
}`,
        'M::Pick'
      )
    ).toEqual(['Red', 'Blue']);
  });

  it('a top-level field is not answered by a module’s alias', () => {
    expect(
      levelValues(
        `module M { enum Level { Red, Blue } }
enum Level { Low, High }
capability Pick { input { level: Level } output { ok: Bool } }`,
        'Pick'
      )
    ).toEqual(['Low', 'High']);
  });

  it('a path reaches an exported alias', () => {
    expect(
      levelValues(
        `module M { export enum Level { Red, Blue } }
capability Pick { input { level: M::Level } output { ok: Bool } }`,
        'Pick'
      )
    ).toEqual(['Red', 'Blue']);
  });
});

describe('module clashes (D5)', () => {
  it('a reopened module and a module sharing a name are recorded', () => {
    const { scopes } = scopesOf(`
module M { persona X { intent: "x" } }
module M { persona Y { intent: "y" } }
persona N { intent: "n" }
module N { }
`);
    expect(scopes.moduleClashes.map((clash) => clash.key)).toEqual(['M', 'N']);
  });
});
