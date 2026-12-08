/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — type aliases and enums survive export and re-import (ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A program document carried no type declaration at all. A workflow whose
 * `input` named a `type` alias or an `enum` compiled, exported as
 * `"input": "{ channel: Channel }"`, and re-imported as
 * `E_TYPE_002 Unknown type: Channel`. The guard is a fixed point: through each
 * document target, the declarations and the workflow's input come back as
 * written, the re-imported program analyses clean, and written again it is the
 * same text.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { typeToSource } from '../../src/loader/writer';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const SOURCE = `
enum Channel { email, sms = "text", fax = 3, urgent = -1, on = true }
type Notice = { body: String, meta?: { lang: String, "x-y": Int }, tags: Array<String>, readonly id: Int }
type Box<T> = { value: T }
type Page<A extends String, B = Array<A>> = { head: A, rest: B }
type Choice = (Channel | Notice)[]
type Pair = [String, Int] & { label: String }
interface Toned { tone: Channel }
persona Writer implements Toned { intent: "writes" tone: formal }
workflow Send {
  input: { channel: Channel, notice: Notice, boxed: Box<Notice>, page: Page<"a">, choice: Choice }
  steps: Writer
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(program: AST.Program): string[] {
  const analysis = analyze(program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error) => `${error.code} ${error.message}`);
}

/** What a run and a reader see of the program's types and workflow input. */
function effectiveTypes(program: AST.Program) {
  const out: Record<string, unknown> = {};
  for (const statement of program.statements) {
    if (statement.kind === 'TypeDeclaration') {
      const alias = statement as AST.TypeDeclaration;
      out[`type ${alias.id.name}`] = {
        parameters: alias.typeParameters.map((p) => ({
          name: p.name.name,
          constraint: p.constraint ? typeToSource(p.constraint) : null,
          default: p.default ? typeToSource(p.default) : null,
        })),
        type: typeToSource(alias.type),
      };
    } else if (statement.kind === 'EnumDeclaration') {
      const declaration = statement as AST.EnumDeclaration;
      out[`enum ${declaration.id.name}`] = declaration.members.map((member) => [
        member.name.name,
        AST.enumMemberValue(member),
      ]);
    } else if (statement.kind === 'WorkflowDeclaration') {
      const workflow = statement as AST.WorkflowDeclaration;
      const input = workflow.body.members.find(
        (member) => member.kind === 'WorkflowInputDeclaration'
      ) as AST.WorkflowInputDeclaration;
      out[`workflow ${workflow.id.name} input`] = typeToSource(input.type);
    }
  }
  return out;
}

function reread(text: string, format: 'json' | 'yaml'): AST.Program {
  const read = parseSource(text, { format });
  if (!read.ok) throw new Error(`${format} did not re-read`);
  expect(read.value.errors.map((error) => error.message)).toEqual([]);
  return read.value.program;
}

const generate = (program: AST.Program, format: 'json' | 'yaml'): string =>
  format === 'json' ? generateJSON(program) : generateYAML(program);

describe('type aliases and enums are a fixed point through JSON and YAML', () => {
  const original = programOf(SOURCE);
  const expected = effectiveTypes(original);

  it('the source itself analyses clean', () => {
    expect(errorsOf(original)).toEqual([]);
  });

  it('describes every type the workflow names', () => {
    expect(expected).toEqual({
      'enum Channel': [
        ['email', 'email'],
        ['sms', 'text'],
        ['fax', 3],
        ['urgent', -1],
        ['on', true],
      ],
      'type Notice': {
        parameters: [],
        type: '{ body: String, meta?: { lang: String, "x-y": Int }, tags: Array<String>, readonly id: Int }',
      },
      'type Box': {
        parameters: [{ name: 'T', constraint: null, default: null }],
        type: '{ value: T }',
      },
      'type Page': {
        parameters: [
          { name: 'A', constraint: 'String', default: null },
          { name: 'B', constraint: null, default: 'Array<A>' },
        ],
        type: '{ head: A, rest: B }',
      },
      'type Choice': { parameters: [], type: '(Channel | Notice)[]' },
      'type Pair': {
        parameters: [],
        type: '[String, Int] & { label: String }',
      },
      'workflow Send input':
        '{ channel: Channel, notice: Notice, boxed: Box<Notice>, page: Page<"a">, choice: Choice }',
    });
  });

  it.each(['json', 'yaml'] as const)(
    '%s: out and back in, identical, and analysed clean',
    (format) => {
      const text = generate(original, format);
      const first = reread(text, format);

      // Before: E_TYPE_002 Unknown type: Channel, and Notice, and every alias.
      expect(errorsOf(first)).toEqual([]);
      expect(effectiveTypes(first)).toEqual(expected);

      // A fixed point, not merely a round trip: written again, the same text.
      expect(generate(first, format)).toBe(text);
    }
  );

  it('json: writes the types and enums sections in the documented shape', () => {
    const document = JSON.parse(generateJSON(original));
    expect(document.types).toEqual({
      Notice:
        '{ body: String, meta?: { lang: String, "x-y": Int }, tags: Array<String>, readonly id: Int }',
      Box: { parameters: ['T'], type: '{ value: T }' },
      Page: {
        parameters: ['A extends String', 'B = Array<A>'],
        type: '{ head: A, rest: B }',
      },
      Choice: '(Channel | Notice)[]',
      Pair: '[String, Int] & { label: String }',
    });
    expect(document.enums).toEqual({
      Channel: { email: null, sms: 'text', fax: 3, urgent: -1, on: true },
    });
  });

  it('a value written as an enum member re-imports as the literal it was', () => {
    const first = reread(generateYAML(original), 'yaml');
    const channel = first.statements.find(
      (s) => s.kind === 'EnumDeclaration'
    ) as AST.EnumDeclaration;
    // "text" stays a string and 3 a number: no coercion through YAML.
    expect(channel.members.map((m) => m.initializer?.kind ?? null)).toEqual([
      null,
      'StringLiteral',
      'NumberLiteral',
      'NumberLiteral',
      'BooleanLiteral',
    ]);
  });
});

describe('a document that declares types is read closed', () => {
  function readErrors(document: unknown) {
    const read = parseSource(JSON.stringify(document), { format: 'json' });
    if (!read.ok) throw new Error('parseSource is expected to return Ok');
    return read.value.errors.map((error) => ({
      code: error.code,
      message: error.message.split('\n')[0],
    }));
  }

  it('refuses type text that tries to be more than one type', () => {
    expect(
      readErrors({
        types: { Notice: 'String\npersona Intruder { intent: "x" }' },
      })
    ).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"types.Notice" is not a type a document can declare',
      },
    ]);
  });

  it('refuses a parameter text that smuggles a second parameter', () => {
    expect(
      readErrors({
        types: { Box: { parameters: ['T, U'], type: '{ value: T }' } },
      })
    ).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"types.Box" is not a type a document can declare',
      },
    ]);
  });

  it('refuses an unknown key in a generic alias', () => {
    expect(
      readErrors({
        types: { Box: { parameters: ['T'], type: '{ value: T }', kind: 'x' } },
      })
    ).toEqual([
      {
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: 'Unknown field "kind" in type "Box"',
      },
    ]);
  });

  it('refuses a generic alias without parameters', () => {
    expect(
      readErrors({ types: { Box: { parameters: [], type: 'String' } } })
    ).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message:
          '"types.Box" must hold "parameters", a non-empty list of type parameters, and "type", the type as text',
      },
    ]);
  });

  it('refuses an enum member whose value is not a scalar', () => {
    expect(readErrors({ enums: { Channel: { email: [1] } } })).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message:
          '"enums.Channel.email" is not an enum member a document can declare',
      },
    ]);
  });

  it('refuses an enum with no member', () => {
    expect(readErrors({ enums: { Channel: {} } })).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message:
          '"enums.Channel" must be a non-empty mapping of member names to values',
      },
    ]);
  });

  it.each(['types', 'enums', 'interfaces', 'teams', 'routers', 'workflows'])(
    'refuses a %s section that is not a mapping, where it was skipped',
    (key) => {
      expect(
        readErrors({ personas: { A: { intent: 'x' } }, [key]: ['Name'] })
      ).toEqual([
        {
          code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
          message: `"${key}" must be a mapping of names to declarations`,
        },
      ]);
    }
  );
});
