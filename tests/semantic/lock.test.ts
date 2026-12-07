/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `lock` in the file: what the analyzer accepts and refuses (ADR-016 D1, D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A lock is a reason string or `true`, declared once. `E_SEMANTIC_073` refuses a
 * lock that means nothing — another value, an empty reason, a second `lock`, or
 * `lock: false` where nothing above is locked, which writes the default as if
 * it were a setting. `E_SEMANTIC_074` refuses a child that declares the seal
 * away under a locked ancestor. Every refusal asserts its code and its span.
 *
 * The same rules hold for a document (`lock:` in YAML or JSON) and survive
 * every target: a generated config or document that dropped the seal would
 * build the same persona unsealed.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';

/** A persona with no program around it: nothing to inherit (ADR-040). */
function isolated(decl: AST.PersonaDeclaration) {
  return lookupsFromProgram({
    kind: 'Program',
    statements: [decl],
    comments: [],
    span: decl.span,
  });
}
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

function check(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return { program: parsed.value.program, errors: analysis.value.errors };
}

/** The 1-based line of a span, which is what an author reads. */
const lineOf = (error: { span?: { start: { line: number } } }) =>
  error.span?.start.line;

describe('lock — accepted', () => {
  it.each([
    ['a reason', 'persona A {\n  intent: "x"\n  lock: "production seal"\n}'],
    ['true', 'persona A {\n  intent: "x"\n  lock: true\n}'],
  ])('accepts %s', (_, source) => {
    expect(check(source).errors).toEqual([]);
  });

  it('seals a child of a locked parent without the child saying so (D3)', () => {
    const { program, errors } = check(
      'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base { intent: "y" }'
    );
    expect(errors).toEqual([]);
    const [base, child] = program.statements as AST.PersonaDeclaration[];
    const effective = resolveEffectivePersona(
      child!,
      lookupsFromProgram(program)
    );
    expect(effective.lock).toEqual({ reason: 'seal', from: 'Base' });
    expect(effective.problems).toEqual([]);
  });

  it('lets a child restate the lock with its own reason', () => {
    const { program, errors } = check(
      'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base { intent: "y" lock: "the child\'s own" }'
    );
    expect(errors).toEqual([]);
    const [base, child] = program.statements as AST.PersonaDeclaration[];
    const effective = resolveEffectivePersona(
      child!,
      lookupsFromProgram(program)
    );
    expect(effective.lock).toEqual({ reason: "the child's own", from: null });
  });
});

describe('lock — E_SEMANTIC_073, a lock that means nothing', () => {
  it.each([
    ['a number', 'lock: 3'],
    ['an empty reason', 'lock: ""'],
    ['a blank reason', 'lock: "   "'],
    ['an identifier', 'lock: sealed'],
    ['two locks', 'lock: true\n  lock: "again"'],
    ['lock: false with nothing above locked', 'lock: false'],
  ])('refuses %s', (_, member) => {
    const { errors } = check(`persona A {\n  intent: "x"\n  ${member}\n}`);
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_LOCK_MALFORMED,
    ]);
    // On the lock itself, not on the persona header.
    expect(lineOf(errors[0]!)).toBe(3);
  });

  it('reads a malformed lock as sealed, for an AST that skipped the analyzer', () => {
    const parsed = parse('persona A { intent: "x" lock: 3 }');
    if (!parsed.ok) throw new Error('parse');
    const decl = parsed.value.program.statements[0] as AST.PersonaDeclaration;
    // Fail closed: a lock nobody can read is a lock.
    expect(resolveEffectivePersona(decl, isolated(decl)).lock).toEqual({
      reason: null,
      from: null,
    });
  });
});

describe('lock — E_SEMANTIC_074, a child declaring the seal away (D3)', () => {
  it("refuses lock: false under a locked parent, on the child's lock", () => {
    const { errors } = check(
      'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base {\n  intent: "y"\n  lock: false\n}'
    );
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_LOCK_RELAXED,
    ]);
    expect(lineOf(errors[0]!)).toBe(4);
    expect(errors[0]!.message).toContain("'Base' is locked");
  });

  it('refuses it two levels down, naming the ancestor that locked', () => {
    const { errors } = check(
      [
        'persona Root { intent: "x" lock: "root seal" }',
        'persona Middle extends Root { intent: "y" }',
        'persona Leaf extends Middle { intent: "z" lock: false }',
      ].join('\n')
    );
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_LOCK_RELAXED,
    ]);
    expect(errors[0]!.message).toContain("'Root' is locked");
  });

  it('keeps the child sealed even when the analyzer is skipped', () => {
    const parsed = parse(
      'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base { intent: "y" lock: false }'
    );
    if (!parsed.ok) throw new Error('parse');
    const [, child] = parsed.value.program
      .statements as AST.PersonaDeclaration[];
    const effective = resolveEffectivePersona(
      child!,
      lookupsFromProgram(parsed.value.program)
    );
    expect(effective.lock).toEqual({ reason: 'seal', from: 'Base' });
    expect(effective.problems.map((problem) => problem.kind)).toEqual([
      'relaxed-lock',
    ]);
  });
});

describe('lock — documents and targets', () => {
  const persona = (source: string, file: string) => {
    const result = parseSource(source, { file });
    if (!result.ok) throw new Error('parseSource is expected to return Ok');
    return result.value;
  };

  it('reads lock from YAML and JSON as the .pcl grammar spells it', () => {
    for (const [source, file] of [
      ['name: A\nintent: "x"\nlock: "production seal"\n', 'a.persona.yaml'],
      ['{ "name": "A", "intent": "x", "lock": true }', 'a.persona.json'],
    ] as const) {
      const read = persona(source, file);
      expect(read.errors.map((error) => error.message)).toEqual([]);
      const decl = read.program.statements[0] as AST.PersonaDeclaration;
      expect(resolveEffectivePersona(decl, isolated(decl)).lock).not.toBeNull();
      const analysis = analyze(read.program);
      if (!analysis.ok) throw new Error('analyze');
      expect(analysis.value.errors).toEqual([]);
    }
  });

  it('refuses a document lock that is neither a reason nor a boolean', () => {
    const read = persona(
      'name: A\nintent: "x"\nlock: [1, 2]\n',
      'a.persona.yaml'
    );
    expect(read.errors.length).toBeGreaterThan(0);
    expect(read.errors[0]!.message).toContain('lock');
  });

  it('holds a document to E_SEMANTIC_073 like a file', () => {
    const read = persona(
      'name: A\nintent: "x"\nlock: false\n',
      'a.persona.yaml'
    );
    expect(read.errors).toEqual([]);
    const analysis = analyze(read.program);
    if (!analysis.ok) throw new Error('analyze');
    expect(analysis.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_LOCK_MALFORMED,
    ]);
  });

  it('survives JSON and YAML export, and reads back sealed', () => {
    const { program } = check(
      'persona A { intent: "x" lock: "production seal" }'
    );
    for (const [text, file] of [
      [generateJSON(program), 'a.persona.json'],
      [generateYAML(program), 'a.persona.yaml'],
    ] as const) {
      expect(text).toContain('production seal');
      const read = persona(text, file);
      expect(read.errors.map((error) => error.message)).toEqual([]);
      const decl = read.program.statements.find(
        (statement) => statement.kind === 'PersonaDeclaration'
      ) as AST.PersonaDeclaration;
      expect(resolveEffectivePersona(decl, isolated(decl)).lock).toEqual({
        reason: 'production seal',
        from: null,
      });
    }
  });

  it('carries the effective lock into the TypeScript config and the Markdown page', () => {
    const { program } = check(
      'persona Base { intent: "x" lock: "seal" }\npersona Child extends Base { intent: "y" }'
    );
    const ts = generateTypeScript(program);
    expect(ts).toContain('lock: {"reason":"seal","from":null}');
    expect(ts).toContain('lock: {"reason":"seal","from":"Base"}');

    const md = generateMarkdown(program);
    expect(md).toContain('#### Lock');
    expect(md).toContain('Locked: seal _(inherited from Base)_');
  });

  it('says nothing about a lock to the model: the seal is enforced, not asked for', () => {
    const { program } = check(
      'persona A { intent: "x" lock: "production seal" }'
    );
    const decl = program.statements[0] as AST.PersonaDeclaration;
    const prompt = generatePrompt(decl, {}, collectGenerationContext(program));
    expect(prompt).toContain('x');
    expect(prompt).not.toContain('production seal');
  });
});
