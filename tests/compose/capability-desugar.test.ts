/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `fn` is the function-shaped spelling of a capability (ADR-026 D1–D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The rewrite is shared by the analyzer, the runtime and every target, so each
 * of its rules is pinned here once, on the pure function, and the consumers'
 * own suites assert only that they call it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  desugarCapabilities as desugarWithLookups,
  desugarPersona as desugarPersonaWithLookups,
  lookupsFromProgram,
  type FnProblem,
} from '../../src/compose/capability-desugar';

/** The rewrite over one program, which is all its own lookups (ADR-040). */
function desugarCapabilities(
  program: AST.Program,
  implementations?: CapabilityImplementationResolver
) {
  return desugarWithLookups(
    program,
    implementations,
    lookupsFromProgram(program)
  );
}

/** One persona with no program around it: nothing to inherit. */
function desugarPersona(decl: AST.PersonaDeclaration) {
  return desugarPersonaWithLookups(
    decl,
    lookupsFromProgram({
      kind: 'Program',
      statements: [],
      comments: [],
      span: decl.span,
    })
  );
}
import { parse } from '../../src/parser';
import type { CapabilityImplementationResolver } from '../../src/types';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** A project that implements exactly the names given, once each. */
function implementing(...names: string[]): CapabilityImplementationResolver {
  return {
    resolve: (name) =>
      names.includes(name) ? [`/p/capabilities/${name}.ts`] : [],
    candidates: (name) => [`/p/capabilities/${name}.ts`],
  };
}

/** Shape fields as `name: Type?` text, spans ignored. */
function fieldsOf(shape: AST.CapabilityShape | null): string[] {
  return (shape?.fields ?? []).map((field) => {
    const describe = (type: AST.TypeNode): string => {
      const reference = type as AST.TypeReference;
      const name = reference.typeName.parts.map((part) => part.name).join('::');
      const args = reference.typeArguments ?? [];
      return args.length > 0
        ? `${name}<${args.map(describe).join(',')}>`
        : name;
    };
    return `${field.name.name}: ${describe(field.type)}${field.optional ? '?' : ''}`;
  });
}

function capabilities(program: AST.Program): AST.CapabilityDeclaration[] {
  return program.statements.filter(
    (statement): statement is AST.CapabilityDeclaration =>
      statement.kind === 'CapabilityDeclaration'
  );
}

function kinds(problems: readonly FnProblem[]): string[] {
  return problems.map((problem) => `${problem.kind}:${problem.name}`);
}

describe('D1 — the signature becomes the shapes', () => {
  it('turns parameters into input fields and the return type into output fields', () => {
    const { program, problems } = desugarCapabilities(
      programOf(
        'fn analyze(target: String, depth: Int?, tags: Array<String>) -> { threats: Array<String>, riskScore: Int, note: String? }'
      ),
      implementing('analyze')
    );

    expect(problems).toEqual([]);
    const [capability] = capabilities(program);
    expect(capability.spelling).toBe('fn');
    expect(capability.id.name).toBe('analyze');
    expect(fieldsOf(capability.input)).toEqual([
      'target: String',
      'depth: Int?',
      'tags: Array<String>',
    ]);
    expect(fieldsOf(capability.output)).toEqual([
      'threats: Array<String>',
      'riskScore: Int',
      'note: String?',
    ]);
    // No FunctionDeclaration survives for any consumer to meet.
    expect(program.statements.map((statement) => statement.kind)).toEqual([
      'CapabilityDeclaration',
    ]);
  });

  it('gives a capability without parameters an empty input shape, never an absent one', () => {
    const { program } = desugarCapabilities(
      programOf('fn now() -> { iso: String }'),
      implementing('now')
    );
    const [capability] = capabilities(program);
    expect(capability.input).not.toBeNull();
    expect(capability.input!.fields).toEqual([]);
  });

  it('resolves a return type that names a `type` alias to a shape', () => {
    const { program, problems } = desugarCapabilities(
      programOf(
        'type Report = { threats: Array<String>, score: Int }\ntype Target = String\nfn analyze(target: Target) -> Report'
      ),
      implementing('analyze')
    );
    expect(problems).toEqual([]);
    const [capability] = capabilities(program);
    expect(fieldsOf(capability.input)).toEqual(['target: String']);
    expect(fieldsOf(capability.output)).toEqual([
      'threats: Array<String>',
      'score: Int',
    ]);
  });

  it('refuses a body, and still declares the capability so nothing cascades', () => {
    const { program, problems } = desugarCapabilities(
      programOf(
        'fn analyze(target: String) -> { score: Int } {\n  return 1\n}'
      ),
      implementing('analyze')
    );
    expect(kinds(problems)).toEqual(['body:analyze']);
    expect(capabilities(program).map((c) => c.id.name)).toEqual(['analyze']);
  });

  it('refuses a missing return type, and the fn leaves the program with its body', () => {
    const { program, problems } = desugarCapabilities(
      programOf('fn analyze(target: String) {\n  return 1\n}'),
      implementing('analyze')
    );
    expect(kinds(problems)).toEqual([
      'body:analyze',
      'missing-return-type:analyze',
    ]);
    // Not the original program: a refused `fn` must not survive into a pass
    // that would walk its body.
    expect(program.statements).toEqual([]);
  });

  it('refuses a scalar return type rather than inventing a field name', () => {
    const { problems } = desugarCapabilities(
      programOf('fn count(text: String) -> Int'),
      implementing('count')
    );
    expect(problems).toMatchObject([
      { kind: 'return-type-not-a-shape', name: 'count', described: 'Int' },
    ]);
  });

  it('refuses each parameter that cannot become a field, all in one pass', () => {
    const { problems } = desugarCapabilities(
      programOf(
        'fn f(a: String = "x", b, ...c: Array<String>) -> { ok: Bool }'
      ),
      implementing('f')
    );
    expect(
      problems.map((problem) =>
        problem.kind === 'parameter-not-a-field' ? problem.reason : problem.kind
      )
    ).toEqual(['default', 'untyped', 'rest']);
  });

  it('refuses async on a signature, and leaves type parameters and decorators to ADR-039', () => {
    // A type parameter and a decorator were refused here as signature
    // problems (E_SEMANTIC_065). They are refused on every declaration alike
    // now — E_SEMANTIC_125 and 124, by compose/refused-forms — so the rewrite
    // no longer reports them a second time under another code.
    const { problems } = desugarCapabilities(
      programOf('@x async fn f<T>(a: String) -> { ok: Bool }'),
      implementing('f')
    );
    expect(
      problems
        .filter((problem) => problem.kind === 'modifier')
        .map((problem) => (problem as { modifier: string }).modifier)
    ).toEqual(['async']);
  });

  it('names an alias that leaves the shape vocabulary, and one that loops', () => {
    const outside = desugarCapabilities(
      programOf('type When = Date\nfn f(at: When) -> { ok: Bool }'),
      implementing('f')
    );
    expect(outside.problems).toMatchObject([
      { kind: 'alias-outside-vocabulary', alias: 'When', resolved: 'Date' },
    ]);

    const cycle = desugarCapabilities(
      programOf('type A = B\ntype B = A\nfn f(x: A) -> { ok: Bool }'),
      implementing('f')
    );
    expect(cycle.problems).toMatchObject([{ kind: 'type-cycle', alias: 'A' }]);
  });
});

describe('D2 — one name, one definition', () => {
  it('refuses a fn and a capability of the same name', () => {
    const { problems } = desugarCapabilities(
      programOf(
        'capability Search {\n  input { q: String }\n  output { r: String }\n}\nfn Search(q: String) -> { r: String }'
      ),
      implementing('Search')
    );
    expect(kinds(problems)).toEqual(['collision:Search']);
  });

  it('refuses two fn of one name, the second one', () => {
    const { problems } = desugarCapabilities(
      programOf('fn a(x: String) -> { y: String }\nfn a(x: Int) -> { y: Int }'),
      implementing('a')
    );
    expect(kinds(problems)).toEqual(['collision:a']);
    expect(problems[0].span.start.line).toBe(2);
  });

  it('is idempotent and never mutates the program it was given', () => {
    const original = programOf(
      'fn a(x: String) -> { y: String }\npersona P {\n  intent: "x"\n  fn b() -> { z: Int }\n}'
    );
    const snapshot = JSON.stringify(original);
    const once = desugarCapabilities(original, implementing('a', 'b'));
    const twice = desugarCapabilities(once.program, implementing('a', 'b'));

    expect(JSON.stringify(original)).toBe(snapshot);
    expect(twice.program).toBe(once.program);
    expect(twice.problems).toEqual([]);
  });

  it('returns the very program when it carries no fn', () => {
    const program = programOf('persona P { intent: "x" }');
    expect(desugarCapabilities(program).program).toBe(program);
  });
});

describe('D3 — in a persona, fn declares and grants', () => {
  it('hoists the declaration before the persona and adds a capabilities block', () => {
    const { program, problems } = desugarCapabilities(
      programOf(
        'persona SEC {\n  intent: "Find vulnerabilities"\n  fn scan(url: String, depth: Int?) -> { findings: Array<String> }\n}'
      ),
      implementing('scan')
    );
    expect(problems).toEqual([]);
    expect(
      program.statements.map(
        (statement) =>
          `${statement.kind}:${(statement as { id: AST.Identifier }).id.name}`
      )
    ).toEqual(['CapabilityDeclaration:scan', 'PersonaDeclaration:SEC']);

    const persona = program.statements[1] as AST.PersonaDeclaration;
    expect(persona.body.members.map((member) => member.kind)).toEqual([
      'PropertyDeclaration',
      'PersonaCapabilitiesDeclaration',
    ]);
    const grant = persona.body.members[1] as AST.PersonaCapabilitiesDeclaration;
    expect(grant.capabilities.map((c) => c.typeName.parts[0].name)).toEqual([
      'scan',
    ]);
  });

  it('appends to an existing capabilities list instead of adding a second one', () => {
    const { program } = desugarCapabilities(
      programOf(
        'capability Search {\n  input { q: String }\n  output { r: String }\n}\npersona P {\n  intent: "x"\n  capabilities: [Search]\n  fn scan(url: String) -> { ok: Bool }\n}'
      ),
      implementing('scan')
    );
    const persona = program.statements.find(
      (statement) => statement.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration;
    const blocks = persona.body.members.filter(
      (member) => member.kind === 'PersonaCapabilitiesDeclaration'
    ) as AST.PersonaCapabilitiesDeclaration[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0].capabilities.map((c) => c.typeName.parts[0].name)).toEqual(
      ['Search', 'scan']
    );
  });

  it('collides a persona fn with a top-level capability exactly as a top-level fn does', () => {
    const { problems } = desugarCapabilities(
      programOf(
        'capability scan {\n  input { q: String }\n  output { r: String }\n}\npersona P {\n  intent: "x"\n  fn scan(q: String) -> { r: String }\n}'
      ),
      implementing('scan')
    );
    expect(kinds(problems)).toEqual(['collision:scan']);
  });

  it('desugarPersona grants a fn even when its shapes need aliases it cannot see', () => {
    const program = programOf(
      'type Report = { ok: Bool }\npersona P {\n  intent: "x"\n  fn check(x: String) -> Report\n}'
    );
    const persona = program.statements.find(
      (statement) => statement.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration;

    const rewritten = desugarPersona(persona);
    const grant = rewritten.body.members.find(
      (member) => member.kind === 'PersonaCapabilitiesDeclaration'
    ) as AST.PersonaCapabilitiesDeclaration;
    expect(grant.capabilities.map((c) => c.typeName.parts[0].name)).toEqual([
      'check',
    ]);
    expect(
      rewritten.body.members.some(
        (member) => member.kind === 'MethodDeclaration'
      )
    ).toBe(false);
  });
});

describe('a nested persona', () => {
  it('is refused before the rewrite can see it (E_SEMANTIC_126)', () => {
    // The rewrite once descended into a nested persona to hoist its `fn`.
    // A nested persona no longer parses, so that branch is gone; the parser's
    // refusal is what stands in its place.
    const parsed = parse(
      'persona A {\n  intent: "x"\n  persona B {\n    intent: "y"\n    fn f(x: String) -> { y: String }\n  }\n}'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((error) => error.code)).toEqual([
      'E_SEMANTIC_126',
    ]);
    const [outer] = parsed.value.program.statements as AST.PersonaDeclaration[];
    expect(outer!.body.members.map((member) => member.kind)).toEqual([
      'PropertyDeclaration',
    ]);
  });

  it('fails closed in desugarPersona when one is spliced in by hand', () => {
    const outer = programOf('persona A { intent: "x" }')
      .statements[0] as AST.PersonaDeclaration;
    const inner = programOf('persona B { intent: "y" }').statements[0];
    const nested = {
      ...outer,
      body: {
        ...outer.body,
        members: [
          ...outer.body.members,
          inner,
        ] as unknown as AST.PersonaMember[],
      },
    };
    expect(() => desugarPersona(nested)).toThrow(/E_SEMANTIC_126/);
  });
});

describe('export — the rewrite sees through the visibility wrapper', () => {
  it('rewrites `export fn` into an exported capability, and refuses its body', () => {
    const { program, problems } = desugarCapabilities(
      programOf('export fn f(x: String) -> { y: String } {\n  return 1\n}'),
      implementing('f')
    );
    expect(kinds(problems)).toEqual(['body:f']);
    const [exported] = program.statements as AST.ExportDeclaration[];
    expect(exported.kind).toBe('ExportDeclaration');
    expect(exported.declaration?.kind).toBe('CapabilityDeclaration');
  });

  it('rewrites a fn inside `export persona`, and checks its implementation', () => {
    const { problems } = desugarCapabilities(
      programOf('export persona P {\n  intent: "x"\n  fn g() -> { z: Int }\n}'),
      implementing()
    );
    expect(kinds(problems)).toEqual(['no-implementation:g']);
  });
});

describe('D4/D5 — what the project implements', () => {
  it('refuses a fn the project does not implement, naming what to create', () => {
    const { problems } = desugarCapabilities(
      programOf('fn analyze(x: String) -> { y: String }'),
      implementing()
    );
    expect(problems).toMatchObject([
      {
        kind: 'no-implementation',
        name: 'analyze',
        candidates: ['/p/capabilities/analyze.ts'],
      },
    ]);
  });

  it('refuses every fn when no project is known — the fail-closed reading', () => {
    const { problems } = desugarCapabilities(
      programOf('fn analyze(x: String) -> { y: String }')
    );
    expect(problems).toMatchObject([
      { kind: 'no-implementation', name: 'analyze', candidates: [] },
    ]);
  });

  it('refuses two implementations rather than choosing one', () => {
    const { problems } = desugarCapabilities(
      programOf('fn analyze(x: String) -> { y: String }'),
      {
        resolve: () => [
          '/p/capabilities/analyze.ts',
          '/p/capabilities/analyze.cap.json',
        ],
        candidates: () => [],
      }
    );
    expect(problems).toMatchObject([
      {
        kind: 'ambiguous-implementation',
        paths: [
          '/p/capabilities/analyze.ts',
          '/p/capabilities/analyze.cap.json',
        ],
      },
    ]);
  });

  const SEARCH =
    'capability Search {\n  input { q: String }\n  output { r: String }\n}';

  it('never refuses a `capability` the project does not implement — the host may', () => {
    const asked: string[] = [];
    const { problems } = desugarCapabilities(programOf(SEARCH), {
      resolve: (name) => {
        asked.push(name);
        return [];
      },
      candidates: () => [],
    });
    // Asked, because `pcl run` loads the project's file for it (ADR-026 D4);
    // finding none is not a defect.
    expect(asked).toEqual(['Search']);
    expect(problems).toEqual([]);
  });

  it('refuses a `capability` with two project files, which `pcl run` refuses to load', () => {
    const { problems } = desugarCapabilities(programOf(SEARCH), {
      resolve: () => ['/p/capabilities/Search.ts', '/p/capabilities/Search.js'],
      candidates: () => [],
    });
    expect(problems).toEqual([
      {
        kind: 'ambiguous-implementation',
        name: 'Search',
        paths: ['/p/capabilities/Search.ts', '/p/capabilities/Search.js'],
        span: expect.anything(),
      },
    ]);
  });

  it('asks nothing about a `capability` when no project is known', () => {
    expect(desugarCapabilities(programOf(SEARCH)).problems).toEqual([]);
  });

  it('turns a lookup the resolver refuses into a problem, never a throw — both spellings', () => {
    const { problems } = desugarCapabilities(
      programOf(`${SEARCH}\nfn analyze(x: String) -> { y: String }`),
      {
        resolve: (name) => {
          throw new Error(`"${name}" is not a capability key`);
        },
        candidates: () => [],
      }
    );
    expect(problems).toEqual([
      {
        kind: 'unresolvable-implementation',
        name: 'Search',
        reason: '"Search" is not a capability key',
        span: expect.anything(),
      },
      {
        kind: 'unresolvable-implementation',
        name: 'analyze',
        reason: '"analyze" is not a capability key',
        span: expect.anything(),
      },
    ]);
  });
});
