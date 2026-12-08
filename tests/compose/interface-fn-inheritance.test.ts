/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an interface's `fn` is inherited by every implementer (ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The user's decision: « A hérite directement de cette capacité pas besoin de
 * le déclarer. A peut le surcharger au besoin. c'est voulu » — and, on whether
 * an override needs a marker, « Non, implicite suffit ». Then, in the addendum:
 * « l'utilisateur aura le choix de le marquer ou pas, dans les deux cas le
 * compilateur le comprend » — `override` is optional, and a true one compiles
 * to the same program. What tells an override from a name clash is the shape
 * (D3), and what is never decided in silence is a conflict (D4).
 *
 * Each block pins one decision against the analyzer — the code and the span a
 * reader gets — and against the shared resolution every consumer reads.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../../src/compose/capability-desugar';
import { inheritedToolNames } from '../../src/compose/capability-identity';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { declaredCapabilityNames } from '../../src/capabilities/declared-names';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  type CapabilityImplementationResolver,
  type PCLError,
} from '../../src/types';

/** A project that implements every key, at the path the key names. */
const EVERYTHING: CapabilityImplementationResolver = {
  resolve: (key) => [`/p/capabilities/${key.split('::').join('/')}.ts`],
  candidates: (key) => [`/p/capabilities/${key.split('::').join('/')}.ts`],
};

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(
  source: string,
  implementations: CapabilityImplementationResolver = EVERYTHING
): PCLError[] {
  const analysis = analyze(programOf(source), {
    capabilityImplementations: implementations,
  });
  return analysis.ok ? [...analysis.value.errors] : [...analysis.error];
}

const codes = (errors: readonly PCLError[]): string[] =>
  errors.map((error) => error.code);

/** The persona `name` as every consumer reads it: desugared, then resolved. */
function effectiveOf(source: string, name: string) {
  const raw = programOf(source);
  const program = desugarCapabilities(
    raw,
    undefined,
    lookupsFromProgram(raw)
  ).program;
  const lookups = lookupsFromProgram(program);
  const decl = lookups.persona(name, null as never)!;
  return resolveEffectivePersona(decl, lookups);
}

function offsetOf(source: string, text: string, occurrence = 1): number {
  let at = -1;
  for (let i = 0; i < occurrence; i++) at = source.indexOf(text, at + 1);
  return at;
}

const SEARCHABLE = `interface Searchable {
  fn search(q: String) -> { hits: Array<String> }
}`;

describe('D1 — an interface fn is inherited, keyed by its interface', () => {
  it('grants Searchable::search to an implementer that declares nothing (T1)', () => {
    const source = `${SEARCHABLE}
persona Librarian implements Searchable { intent: "x" }`;
    expect(errorsOf(source)).toEqual([]);

    const effective = effectiveOf(source, 'Librarian');
    expect(
      effective.capabilities.map(({ tool, key, from, redefines }) => ({
        tool,
        key,
        from,
        redefines,
      }))
    ).toEqual([
      {
        tool: 'search',
        key: 'Searchable::search',
        from: { kind: 'interface', name: 'Searchable' },
        redefines: false,
      },
    ]);
  });

  it('refuses a missing implementation, naming capabilities/Searchable/search.ts (T2)', () => {
    const errors = errorsOf(
      `${SEARCHABLE}\npersona Librarian implements Searchable { intent: "x" }`,
      { resolve: () => [], candidates: () => [] }
    );
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain('"Searchable::search"');
    expect(errors[0]!.message).toContain('capabilities/Searchable/search.ts');
  });

  it('runs every fn check on an interface fn, with the interface path (T14)', () => {
    const body = errorsOf(
      'interface I {\n  fn f(q: String) -> { r: String } {\n    return 1\n  }\n}'
    );
    expect(codes(body)).toContain(ErrorCode.SEMANTIC_FN_CARRIES_A_BODY);
    expect(
      body.find((e) => e.code === ErrorCode.SEMANTIC_FN_CARRIES_A_BODY)!.message
    ).toContain('capabilities/I/f.ts');

    expect(
      codes(
        errorsOf('interface I {\n  async fn f(q: String) -> { r: String }\n}')
      )
    ).toEqual([ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE]);
    expect(codes(errorsOf('interface I {\n  fn f(q: String)\n}'))).toEqual([
      ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
    ]);
    // A type parameter and a decorator are refused on every declaration
    // alike, a fn included (ADR-039 superseded the fn-only refusal).
    expect(
      codes(errorsOf('interface I {\n  fn f<T>(q: String) -> { r: String }\n}'))
    ).toEqual([ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED]);
    expect(
      codes(errorsOf('interface I {\n  @x fn f(q: String) -> { r: String }\n}'))
    ).toEqual([ErrorCode.SEMANTIC_DECORATOR_REFUSED]);
  });

  it('makes `fn x(): T` in an interface a parse error that says how to write it (D1)', () => {
    const parsed = parse('interface I {\n  fn x(): String\n}');
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toHaveLength(1);
    expect(parsed.value.errors[0]!.message).toContain(
      'fn x(…) -> { field: Type }'
    );
  });
});

describe('D2/D3 — an own fn of an inherited name overrides it, keeping its shape', () => {
  const ARCHIVIST = `${SEARCHABLE}
persona Archivist implements Searchable {
  intent: "x"
  fn search(q: String) -> { hits: Array<String> }
}
persona Librarian implements Searchable { intent: "y" }`;

  it('re-keys the override as Archivist::search, the implementer without one keeps Searchable::search (T3)', () => {
    expect(errorsOf(ARCHIVIST)).toEqual([]);
    const archivist = effectiveOf(ARCHIVIST, 'Archivist');
    expect(archivist.capabilities).toMatchObject([
      {
        tool: 'search',
        key: 'Archivist::search',
        from: { kind: 'own', name: 'Archivist' },
        redefines: true,
        replaces: ['Searchable::search'],
      },
    ]);
    expect(effectiveOf(ARCHIVIST, 'Librarian').capabilities).toMatchObject([
      { tool: 'search', key: 'Searchable::search', redefines: false },
    ]);
  });

  it('accepts a redefinition written through a type alias of the same shape (T3)', () => {
    const source = `type Hits = { hits: Array<String> }
type Query = String
${SEARCHABLE}
persona Archivist implements Searchable { intent: "x" fn search(q: Query) -> Hits }`;
    expect(errorsOf(source)).toEqual([]);
  });

  it('gives two implementers that both redefine two keys, and no collision (T3)', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" fn search(q: String) -> { hits: Array<String> } }
persona B implements Searchable { intent: "y" fn search(q: String) -> { hits: Array<String> } }`;
    expect(errorsOf(source)).toEqual([]);
    expect(declaredCapabilityNames(programOf(source))).toEqual([
      'A::search',
      'B::search',
      'Searchable::search',
    ]);
  });

  it.each([
    [
      'a renamed parameter',
      'fn search(query: String) -> { hits: Array<String> }',
      'input field "q"',
    ],
    [
      'a changed type',
      'fn search(q: Int) -> { hits: Array<String> }',
      'input field "q"',
    ],
    [
      'a changed optionality',
      'fn search(q: String?) -> { hits: Array<String> }',
      'input field "q"',
    ],
    [
      'an added output field',
      'fn search(q: String) -> { hits: Array<String>, total: Int }',
      'output field "total"',
    ],
    [
      'a removed output field',
      'fn search(q: String) -> { }',
      'output field "hits"',
    ],
  ])('refuses %s with E_SEMANTIC_130 naming the field (T4)', (_, fn, field) => {
    const source = `${SEARCHABLE}\npersona A implements Searchable { intent: "x" ${fn} }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    ]);
    expect(errors[0]!.message).toContain(field);
    expect(errors[0]!.message).toContain('Searchable::search');
    // On the redefining fn, where the author edits.
    expect(errors[0]!.span?.start.offset).toBe(offsetOf(source, 'search', 2));
  });

  it('refuses an accidental fn of an inherited name with another meaning (T4)', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" fn search(path: String) -> { found: Bool } }`;
    expect(codes(errorsOf(source))).toEqual([
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    ]);
  });
});

describe('D4 — a conflict is refused, never arbitrated', () => {
  const INDEXABLE = `interface Indexable {
  fn search(q: String) -> { hits: Array<String> }
}`;

  it('refuses two interfaces providing one tool, naming both keys (T5)', () => {
    const source = `${SEARCHABLE}\n${INDEXABLE}\npersona A implements Searchable, Indexable { intent: "x" }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_INHERITED_CAPABILITY_CONFLICT,
    ]);
    expect(errors[0]!.message).toContain(
      '"A" inherits "search" from Searchable (Searchable::search) and from Indexable (Indexable::search)'
    );
    expect(effectiveOf(source, 'A').capabilities).toEqual([]);
  });

  it('accepts an own fn matching both shapes, keyed A::search (T5)', () => {
    const source = `${SEARCHABLE}\n${INDEXABLE}
persona A implements Searchable, Indexable { intent: "x" fn search(q: String) -> { hits: Array<String> } }`;
    expect(errorsOf(source)).toEqual([]);
    expect(effectiveOf(source, 'A').capabilities).toMatchObject([
      {
        key: 'A::search',
        replaces: ['Searchable::search', 'Indexable::search'],
      },
    ]);
  });

  it('refuses an own fn when the two inherited shapes differ, naming the one it departs from (T5)', () => {
    const source = `${SEARCHABLE}
interface Indexable { fn search(q: String) -> { ids: Array<String> } }
persona A implements Searchable, Indexable { intent: "x" fn search(q: String) -> { hits: Array<String> } }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    ]);
    expect(errors[0]!.message).toContain('Indexable::search');
  });

  it('accepts a diamond: one key reached twice is one grant (T6)', () => {
    const source = `${SEARCHABLE}
interface Left extends Searchable { }
interface Right extends Searchable { }
persona A implements Left, Right { intent: "x" }`;
    expect(errorsOf(source)).toEqual([]);
    expect(effectiveOf(source, 'A').capabilities).toMatchObject([
      { tool: 'search', key: 'Searchable::search' },
    ]);
  });

  it('refuses a parent and an interface providing one tool (T8)', () => {
    const source = `${SEARCHABLE}
persona P { intent: "p" fn search(q: String) -> { hits: Array<String> } }
persona C extends P implements Searchable { intent: "c" }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_INHERITED_CAPABILITY_CONFLICT,
    ]);
    expect(errors[0]!.message).toContain('P (search)');
    expect(errors[0]!.message).toContain('Searchable (Searchable::search)');
  });

  it('refuses a written grant colliding with an inherited tool (T9)', () => {
    const source = `${SEARCHABLE}
capability search { input { q: String } output { hits: Array<String> } }
persona A implements Searchable { intent: "x" capabilities: [search] }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_INHERITED_CAPABILITY_CONFLICT,
    ]);
    expect(errors[0]!.message).toContain('its own grant (search)');
  });
});

describe('extends — a redefinition through a parent (T7)', () => {
  it('re-keys a child redefinition C::search, with no collision and no duplicate', () => {
    const source = `persona P { intent: "p" fn search(q: String) -> { hits: Array<String> } }
persona C extends P { intent: "c" fn search(q: String) -> { hits: Array<String> } }
persona G extends C { intent: "g" }`;
    expect(errorsOf(source)).toEqual([]);
    expect(effectiveOf(source, 'C').capabilities).toMatchObject([
      { key: 'C::search', redefines: true, replaces: ['search'] },
    ]);
    expect(effectiveOf(source, 'G').capabilities).toMatchObject([
      { key: 'C::search', from: { kind: 'parent', name: 'C' } },
    ]);
  });

  it('refuses a child redefinition of another shape', () => {
    const source = `persona P { intent: "p" fn search(q: String) -> { hits: Array<String> } }
persona C extends P { intent: "c" fn search(q: String) -> { total: Int } }`;
    expect(codes(errorsOf(source))).toEqual([
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    ]);
  });
});

describe('D5 — an interface member with no consumer is refused by name (T11)', () => {
  it.each([
    ['an index signature', '[key: String]: String', 'index signature'],
    ['a bare method', 'search(q: String): String', 'method signature'],
    ['readonly', 'readonly tone: String', 'readonly'],
  ])(
    'refuses %s with E_SEMANTIC_131 and its own message',
    (_, member, words) => {
      const source = `interface I {\n  ${member}\n}`;
      const errors = errorsOf(source);
      expect(codes(errors)).toEqual([
        ErrorCode.SEMANTIC_INTERFACE_MEMBER_REFUSED,
      ]);
      expect(errors[0]!.message).toContain(words);
      expect(errors[0]!.span?.start.line).toBe(2);
    }
  );

  it('leaves the same forms in an object type alone: a type, not an interface body', () => {
    expect(errorsOf('type T = { readonly a: String }')).toEqual([]);
  });
});

describe('interface extends — what an interface requires and provides (T12)', () => {
  it('refuses an unknown parent interface with E_SEMANTIC_036', () => {
    const errors = errorsOf('interface I extends Nope { tone: String }');
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNKNOWN_INTERFACE]);
    expect(errors[0]!.message).toContain('Nope');
  });

  it('refuses an interface cycle with E_SEMANTIC_032', () => {
    const errors = errorsOf(
      'interface A extends B { }\ninterface B extends A { }'
    );
    expect(
      codes(errors).every(
        (code) => code === ErrorCode.SEMANTIC_INHERITANCE_CYCLE
      )
    ).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('holds an implementer to what a parent interface requires (E_SEMANTIC_035)', () => {
    const source = `interface Toned { tone: String }
interface Reporter extends Toned { verify { secrets } }
persona A implements Reporter { intent: "x" verify { secrets: "output.no-secrets" } }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_INTERFACE_NOT_SATISFIED]);
    expect(errors[0]!.message).toContain("interface 'Toned'");
    expect(errors[0]!.message).toContain("'tone'");
  });

  it('provides a parent interface fn through the child interface', () => {
    const source = `${SEARCHABLE}
interface Catalog extends Searchable { }
persona A implements Catalog { intent: "x" }`;
    expect(errorsOf(source)).toEqual([]);
    expect(effectiveOf(source, 'A').capabilities).toMatchObject([
      {
        key: 'Searchable::search',
        from: { kind: 'interface', name: 'Catalog' },
      },
    ]);
  });
});

describe('an interface problem reaches every implementer', () => {
  it('reports a conflict inside a shared interface to a child whose parent resolved it first', () => {
    // The parent's resolution meets `I` first; the child then reuses it. A
    // cache that kept the capabilities and dropped the problems would load
    // the child missing a tool, with nothing said.
    const source = `interface J { fn search(q: String) -> { hits: Array<String> } }
interface K { fn search(q: String) -> { hits: Array<String> } }
interface I extends J, K { }
persona P implements I { intent: "p" }
persona C extends P implements I { intent: "c" }`;
    const effective = effectiveOf(source, 'C');
    expect(
      effective.problems
        .filter((problem) => problem.kind === 'capability-conflict')
        .map((problem) => (problem as { owner: string }).owner)
    ).toContain('I');
  });
});

describe('the tool policy reads the tool name (T13)', () => {
  it('refuses an inherited capability outside the allowlist, at the implements clause', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" tools: { allowlist: [{ id: "other" }] } }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0]!.message).toContain(
      'inherits from interface \'Searchable\' capability "search"'
    );
    expect(errors[0]!.span?.start.offset).toBe(
      offsetOf(source, 'Searchable', 2)
    );
  });

  it('admits Searchable::search under an allowlist of `search`', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" tools: { allowlist: [{ id: "search" }] } }`;
    expect(errorsOf(source)).toEqual([]);
  });
});

describe('a written owned key (T15)', () => {
  it('refuses Searchable::search granted without implements, with E_SEMANTIC_042', () => {
    const source = `${SEARCHABLE}
persona A { intent: "x" capabilities: [Searchable::search] }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([ErrorCode.SEMANTIC_UNKNOWN_CAPABILITY]);
    expect(errors[0]!.message).toContain('implement Searchable');
  });

  it('accepts restating a key the persona inherits', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" capabilities: [Searchable::search] }`;
    expect(errorsOf(source)).toEqual([]);
    expect(effectiveOf(source, 'A').capabilities).toMatchObject([
      { key: 'Searchable::search', tool: 'search' },
    ]);
  });
});

describe('phase 1 and phase 2 agree (T10)', () => {
  /**
   * Phase 1 decides a fn's key from the declarations as written; phase 2
   * resolves what the persona inherits on the rewritten program. If they
   * disagree, an override is keyed as a bare capability — and runs the
   * inherited code — or a plain fn is keyed as an override nobody wrote.
   */
  const FIXTURES = [
    `${SEARCHABLE}\npersona A implements Searchable { intent: "x" fn search(q: String) -> { hits: Array<String> } fn other() -> { ok: Bool } }`,
    `persona P { intent: "p" fn search(q: String) -> { hits: Array<String> } }\npersona C extends P { intent: "c" fn search(q: String) -> { hits: Array<String> } fn more() -> { ok: Bool } }`,
    `${SEARCHABLE}\ninterface Catalog extends Searchable { fn list() -> { ids: Array<String> } }\npersona A implements Catalog { intent: "x" fn list() -> { ids: Array<String> } fn search(q: String) -> { hits: Array<String> } }`,
    `capability search { input { q: String } output { hits: Array<String> } }\npersona P { intent: "p" capabilities: [search] }\npersona C extends P { intent: "c" fn search(q: String) -> { hits: Array<String> } }`,
  ];

  it.each(FIXTURES.map((source, index) => [index, source]))(
    'fixture %i: every own fn redefines exactly when phase 2 finds it inherited',
    (_, source) => {
      const raw = programOf(source as string);
      const rawLookups = lookupsFromProgram(raw);
      const program = desugarCapabilities(raw, undefined, rawLookups).program;
      const lookups = lookupsFromProgram(program);

      for (const statement of raw.statements) {
        if (statement.kind !== 'PersonaDeclaration') continue;
        const persona = statement as AST.PersonaDeclaration;
        const phase1 = inheritedToolNames(persona, rawLookups);
        const effective = resolveEffectivePersona(
          lookups.persona(persona.id.name, persona)!,
          lookups
        );
        for (const member of persona.body.members) {
          if (member.kind !== 'MethodDeclaration') continue;
          const name = (member as AST.MethodDeclaration).name.name;
          const resolved = effective.capabilities.find((c) => c.tool === name)!;
          expect(resolved.redefines).toBe(phase1.has(name));
          expect(resolved.key).toBe(
            phase1.has(name) ? `${persona.id.name}::${name}` : name
          );
        }
      }
    }
  );

  it('gives the analyzer, the program lookups and the loader the same keys', () => {
    const source = FIXTURES[2]!;
    expect(declaredCapabilityNames(programOf(source))).toEqual([
      'A::list',
      'A::search',
      'Catalog::list',
      'Searchable::search',
    ]);
    // The analyzer accepts exactly those keys: one implemented per key.
    const asked: string[] = [];
    const errors = errorsOf(source, {
      resolve: (key) => (asked.push(key), [`/p/${key}`]),
      candidates: () => [],
    });
    expect(errors).toEqual([]);
    expect([...asked].sort()).toEqual(
      declaredCapabilityNames(programOf(source))
    );
  });
});

describe('determinism (T19)', () => {
  it('offers own grants, then the parent, then interfaces in clause order — the same on every run', () => {
    const source = `${SEARCHABLE}
interface Fetching { fn fetch(id: String) -> { body: String } }
persona P { intent: "p" fn audit(x: String) -> { ok: Bool } }
persona A extends P implements Fetching, Searchable { intent: "x" fn note(t: String) -> { ok: Bool } }`;
    const runs = Array.from({ length: 5 }, () =>
      effectiveOf(source, 'A').capabilities.map((c) => c.key)
    );
    expect(runs[0]).toEqual([
      'note',
      'audit',
      'Fetching::fetch',
      'Searchable::search',
    ]);
    for (const run of runs) expect(run).toEqual(runs[0]);
  });
});

describe('an optional `override` marker (ADR-040 addendum, T22)', () => {
  /** A value with every span removed: what is left is what the program says. */
  const withoutSpans = (value: unknown): string =>
    JSON.stringify(value, (key, entry) => (key === 'span' ? undefined : entry));

  const unmarked = `${SEARCHABLE}
persona P { intent: "p" fn note(t: String) -> { ok: Bool } }
persona Archivist extends P implements Searchable {
  intent: "x"
  fn search(q: String) -> { hits: Array<String> }
  fn note(t: String) -> { ok: Bool }
}`;
  const marked = unmarked.replace(
    '  fn search(q: String) -> { hits: Array<String> }\n  fn note(',
    '  override fn search(q: String) -> { hits: Array<String> }\n  override fn note('
  );

  it('compiles a marked override exactly as the unmarked one: same keys, same program', () => {
    expect(marked).toContain('override fn search');
    expect(marked).toContain('override fn note');
    expect(errorsOf(unmarked)).toEqual([]);
    expect(errorsOf(marked)).toEqual([]);

    const plain = effectiveOf(unmarked, 'Archivist').capabilities;
    const written = effectiveOf(marked, 'Archivist').capabilities;
    expect(written.map(({ key, redefines }) => ({ key, redefines }))).toEqual([
      { key: 'Archivist::search', redefines: true },
      { key: 'Archivist::note', redefines: true },
    ]);
    expect(withoutSpans(written)).toBe(withoutSpans(plain));

    // The whole desugared program — what the runtime, the targets and a
    // signature manifest read — carries no trace of the marker.
    const desugared = (source: string) => {
      const raw = programOf(source);
      return desugarCapabilities(raw, undefined, lookupsFromProgram(raw))
        .program;
    };
    expect(withoutSpans(desugared(marked))).toBe(
      withoutSpans(desugared(unmarked))
    );
  });

  it('still checks the shape of a marked override (E_SEMANTIC_130)', () => {
    const errors = errorsOf(`${SEARCHABLE}
persona A implements Searchable { intent: "x" override fn search(q: Int) -> { hits: Array<String> } }`);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    ]);
  });

  it('refuses `override` on a fn that redefines nothing, naming what is inherited (E_SEMANTIC_133)', () => {
    const source = `${SEARCHABLE}
persona A implements Searchable { intent: "x" override fn serch(q: String) -> { hits: Array<String> } }`;
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
    ]);
    expect(errors[0]!.code).toBe('E_SEMANTIC_133');
    expect(errors[0]!.span?.start.offset).toBe(offsetOf(source, 'override'));
    expect(errors[0]!.message).toContain(
      "'serch' in A is marked override, and A inherits no 'serch' to redefine; it inherits 'search'"
    );
    expect(errors[0]!.message).toContain('capabilities/serch.ts');
  });

  it('refuses `override` in a persona that inherits nothing (E_SEMANTIC_133)', () => {
    const source =
      'persona A { intent: "x" override fn s(q: String) -> { r: String } }';
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
    ]);
    expect(errors[0]!.span?.start.offset).toBe(offsetOf(source, 'override'));
    expect(errors[0]!.message).toContain('it inherits no capability at all');
  });

  it('refuses `override` on an interface fn, which never redefines (E_SEMANTIC_133)', () => {
    const source = 'interface I { override fn s(q: String) -> { r: String } }';
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
    ]);
    expect(errors[0]!.span?.start.offset).toBe(offsetOf(source, 'override'));
    expect(errors[0]!.message).toContain(
      "'s' in interface I is marked override, and an interface fn never redefines: it provides I::s to every implementer"
    );
  });

  it('refuses `override` on a top-level fn (E_SEMANTIC_133)', () => {
    const source = 'override fn s(q: String) -> { r: String }';
    const errors = errorsOf(source);
    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
    ]);
    expect(errors[0]!.span?.start.offset).toBe(0);
    expect(errors[0]!.message).toContain(
      'a top-level fn inherits nothing to redefine'
    );
  });

  it('refuses `override` on a property or a declaration, as every inert modifier (E_SEMANTIC_106)', () => {
    const property =
      'persona A extends P { override intent: "x" }\npersona P { intent: "p" }';
    const onProperty = errorsOf(property);
    expect(codes(onProperty)).toEqual([ErrorCode.SEMANTIC_MODIFIER_REFUSED]);
    expect(onProperty[0]!.span?.start.offset).toBe(
      offsetOf(property, 'override')
    );
    expect(onProperty[0]!.message).toContain(
      "'override' has no meaning on a property"
    );

    const onPersona = errorsOf('override persona A { intent: "x" }');
    expect(codes(onPersona)).toEqual([ErrorCode.SEMANTIC_MODIFIER_REFUSED]);
    expect(onPersona[0]!.span?.start.offset).toBe(0);
  });

  it.each([
    ['skills', 'persona A { intent: "x" override skills { "a" } }'],
    ['access', 'persona A { intent: "x" final access { } }'],
    ['import', 'override import { A } from "./a.pcl"'],
  ])(
    'refuses a modifier before `%s`, which carries none (E_SEMANTIC_132)',
    (before, source) => {
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      expect(parsed.value.errors.map((error) => error.code)).toEqual([
        ErrorCode.SEMANTIC_MODIFIER_WITHOUT_DECLARATION,
      ]);
      expect(parsed.value.errors[0]!.message).toContain(
        `before \`${before}\` modifies nothing`
      );
    }
  );

  it('keeps `override` usable as a property name', () => {
    // A persona property is one something reads (E_SEMANTIC_138): here, an
    // interface declares it.
    expect(
      errorsOf(
        'interface Marked { override: String }\npersona A implements Marked { override: "x" intent: "y" }'
      )
    ).toEqual([]);
  });
});
