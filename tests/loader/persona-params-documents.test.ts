/**
 * ADR-043 D11 — persona parameters, bound arguments and step arguments in
 * the JSON and YAML documents (ADR-006: an input as much as an output).
 *
 * A fixed point alone is not enough: an export that dropped `args:` from a
 * workflow step on both passes reached a fixed point while losing the
 * binding. Each test also asserts the nodes the document reads back as.
 */

import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const SOURCE = `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  param region: Region = Region.Eu
  intent: \`Review \${language} code with \${rigor}\`
  fn search(query: String, region: Region = region) -> { hits: Array<String> }
}
persona PyReviewer extends Reviewer {
  const language = Language.Python
}
workflow Review {
  input: { code: String, language: Language }
  steps: Reviewer(language: input.language, rigor: Rigor.Audit)
}
`;

function original(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

function read(text: string, format: 'json' | 'yaml'): AST.Program {
  const result = parseSource(text, { format });
  if (!result.ok) throw new Error('parseSource() is expected to return Ok');
  expect(result.value.errors.map((error) => error.message)).toEqual([]);
  return result.value.program;
}

function persona(program: AST.Program, name: string): AST.PersonaDeclaration {
  return program.statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration' && statement.id.name === name
  )!;
}

const strip = <T>(node: T): unknown =>
  JSON.parse(
    JSON.stringify(node, (key, value) => (key === 'span' ? undefined : value))
  );

describe.each(['json', 'yaml'] as const)('a %s document', (format) => {
  it('reads back the parameters, defaults included, as the grammar builds them', () => {
    const back = read(generate(original(), { target: format }), format);
    const params = persona(back, 'Reviewer').body.members.filter(
      (member): member is AST.ParamDeclaration =>
        member.kind === 'ParamDeclaration'
    );
    const written = persona(original(), 'Reviewer').body.members.filter(
      (member) => member.kind === 'ParamDeclaration'
    );
    expect(params.map(strip)).toEqual(written.map(strip));
  });

  it('reads back the constant that fixes an inherited parameter', () => {
    const back = read(generate(original(), { target: format }), format);
    const fixed = persona(back, 'PyReviewer').body.members.find(
      (member): member is AST.ConstDeclaration =>
        member.kind === 'ConstDeclaration'
    );
    expect(strip(fixed?.value)).toEqual({
      kind: 'MemberExpression',
      object: { kind: 'Identifier', name: 'Language' },
      property: { kind: 'Identifier', name: 'Python' },
      optional: false,
    });
  });

  it('reads back the bound argument of the capability', () => {
    const back = read(generate(original(), { target: format }), format);
    const search = back.statements.find(
      (statement): statement is AST.CapabilityDeclaration =>
        statement.kind === 'CapabilityDeclaration' &&
        statement.id.name === 'search'
    );
    const region = search?.input?.fields.find(
      (field) => field.name.name === 'region'
    );
    expect(region?.bound?.name).toBe('region');
    expect(region?.optional).toBe(false);
  });

  it('reads back the arguments of a workflow step', () => {
    const back = read(generate(original(), { target: format }), format);
    const workflow = back.statements.find(
      (statement): statement is AST.WorkflowDeclaration =>
        statement.kind === 'WorkflowDeclaration'
    )!;
    const steps = workflow.body.members.find(
      (member): member is AST.WorkflowStepsDeclaration =>
        member.kind === 'WorkflowStepsDeclaration'
    )!.steps as AST.WorkflowPersonaRef;
    expect(
      steps.arguments.map((arg) => ({
        name: arg.name.name,
        value: strip(arg.value),
      }))
    ).toEqual([
      {
        name: 'language',
        value: {
          kind: 'MemberExpression',
          object: { kind: 'Identifier', name: 'input' },
          property: { kind: 'Identifier', name: 'language' },
          optional: false,
        },
      },
      {
        name: 'rigor',
        value: {
          kind: 'MemberExpression',
          object: { kind: 'Identifier', name: 'Rigor' },
          property: { kind: 'Identifier', name: 'Audit' },
          optional: false,
        },
      },
    ]);
  });

  it('reaches a fixed point that analyses clean', () => {
    const first = generate(original(), { target: format });
    const back = read(first, format);
    expect(generate(back, { target: format })).toBe(first);
    const analysis = analyze(back);
    expect(
      analysis.ok &&
        analysis.value.errors
          .map((error) => error.code)
          .filter((code) => code !== 'E_SEMANTIC_061')
    ).toEqual([]);
  });
});

describe('the document reader refuses what a parameter is not', () => {
  const personaDocument = (body: string) =>
    `personas:\n  R:\n${body}\n    properties:\n      intent: "x"\n`;

  it.each([
    [
      'a parameter without a type',
      '    params:\n      a: { default: Language.Go }',
    ],
    [
      'a string default',
      '    params:\n      a: { type: Language, default: \'"Go"\' }',
    ],
    ['a literal union type', '    params:\n      a: { type: \'"x" | "y"\' }'],
    [
      'an unknown field',
      '    params:\n      a: { type: Language, choices: 2 }',
    ],
    ['a list', '    params:\n      a: [Language]'],
  ])('refuses %s', (_, body) => {
    const result = parseSource(personaDocument(body), { format: 'yaml' });
    expect(
      result.ok && result.value.errors.map((error) => error.code)
    ).toContain(ErrorCode.PARSE_INVALID_FIELD_TYPE);
  });

  it.each([
    [
      'an optional bound argument',
      `input: { region: '"eu" | "us"? = region' }`,
    ],
    ['a bound result field', `output: { region: '"eu" | "us" = region' }`],
  ])('refuses %s in a capability document', (_, shape) => {
    const result = parseSource(
      `capabilities:\n  search:\n    spelling: fn\n    ${shape}\n`,
      { format: 'yaml' }
    );
    expect(
      result.ok && result.value.errors.map((error) => error.code)
    ).toContain(ErrorCode.PARSE_INVALID_FIELD_TYPE);
  });

  it('reads a step argument that is not an expression as a refusal', () => {
    const result = parseSource(
      'workflows:\n  W:\n    steps:\n      type: persona\n      ref: R\n      args:\n        language: "+++"\n',
      { format: 'yaml' }
    );
    expect(
      result.ok && result.value.errors.map((error) => error.code)
    ).not.toEqual([]);
  });
});
