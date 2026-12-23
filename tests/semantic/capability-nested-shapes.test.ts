/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — nested object shapes in a capability field (ADR-013 D2, amendment A1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `fn tagWith(l: Label)` with `type Label = { name: String, color: String }`
 * used to be refused (E_SEMANTIC_065 / 043: "a nested shape is no field
 * type"). A field now carries an object of carried fields, to any depth, and
 * an `Array<{ … }>` of them. Every consumer reads one tree
 * (`src/compose/capability-type.ts`), so each property below is asserted
 * where it is decided: the analyzer, the tool schema the model is offered,
 * the runtime's argument and result checks, the document round trip, the
 * TypeScript target and a real subprocess implementation.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { openProjectCapabilities } from '../../src/cli/utils/project-capabilities';
import {
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { shapeDifference } from '../../src/compose/capability-identity';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime, type Message } from '../../src/runtime';
import {
  describeViolation,
  toolFor,
  validateShape,
} from '../../src/runtime/capabilities';
import { analyze } from '../../src/semantic';
import type {
  CapabilityImplementationResolver,
  PCLError,
} from '../../src/types';
import {
  makeProject,
  removeTemporaryDirectories,
} from '../capabilities/project-fixture';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

const IMPLEMENTED: CapabilityImplementationResolver = {
  resolve: (name) => [`/p/capabilities/${name}.ts`],
  candidates: () => [],
};

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function check(source: string): PCLError[] {
  const analysis = analyze(program(source), {
    capabilityImplementations: IMPLEMENTED,
  });
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [...analysis.value.errors];
}

/** Each diagnostic as `code @ text its span covers`. */
function located(source: string): string[] {
  return check(source).map(
    (error) =>
      `${error.code} @ ${source.slice(error.span!.start.offset, error.span!.end.offset)}`
  );
}

function capability(
  prog: AST.Program,
  name: string
): AST.CapabilityDeclaration {
  const found = prog.statements.find(
    (statement) =>
      statement.kind === 'CapabilityDeclaration' &&
      (statement as AST.CapabilityDeclaration).id.name === name
  );
  if (!found) throw new Error(`no capability ${name}`);
  return found as AST.CapabilityDeclaration;
}

const TYPES =
  'type Label = { name: String, color: String }\n' +
  'type Inner = { x: Int, mode?: "fast" | "deep" }\n' +
  'type Deep = { name: String, inner: Inner }\n' +
  'type Maybe = { name: String, color?: String }\n';

/**
 * A `fn` and a `capability` block with `type` in the same input slot. A
 * block spells an optional field `x: T?`, an object type (a `fn` result)
 * `x?: T`, so the result is passed in each spelling.
 */
function pair(
  type: string,
  blockOutput = '{ ok: Bool }',
  fnOutput = blockOutput
): string {
  return (
    TYPES +
    `capability tagAlt {\n  input { l: ${type} }\n  output ${blockOutput}\n}\n` +
    'persona Reviewer {\n' +
    '  intent: "review tags"\n' +
    `  fn tagWith(l: ${type}) -> ${fnOutput}\n` +
    '  capabilities: [tagAlt]\n' +
    '}\n'
  );
}

/** A node with every source position removed: what it means, not where. */
function meaning(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(meaning);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== 'span')
      .map(([key, value]) => [key, meaning(value)])
  );
}

/**
 * The two spellings resolve to one shape — the same AST, positions aside —
 * and offer the model one schema.
 */
function expectSameCapability(prog: AST.Program): void {
  const loaded = programAsLoaded(prog);
  const withFn = capability(loaded, 'tagWith');
  const withBlock = capability(loaded, 'tagAlt');
  expect(shapeDifference(withBlock, withFn)).toBeNull();
  expect(toolFor(withBlock).parameters).toEqual(toolFor(withFn).parameters);
  expect(meaning(withBlock.input)).toEqual(meaning(withFn.input));
}

const LABEL_SCHEMA = {
  type: 'object',
  properties: { name: { type: 'string' }, color: { type: 'string' } },
  required: ['name', 'color'],
};

// ═══════════════════════════════════════════════════════════════════════════════
//                  1. ACCEPTED, IDENTICALLY, IN BOTH SPELLINGS
// ═══════════════════════════════════════════════════════════════════════════════

describe('a nested object field is accepted, identically for fn and capability { }', () => {
  it.each([
    ['an alias of a shape', 'Label', LABEL_SCHEMA],
    [
      'the same shape written inline',
      '{ name: String, color: String }',
      LABEL_SCHEMA,
    ],
    [
      'a shape two levels deep, through two aliases',
      'Deep',
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          inner: {
            type: 'object',
            properties: {
              x: { type: 'integer' },
              mode: { type: 'string', enum: ['fast', 'deep'] },
            },
            required: ['x'],
          },
        },
        required: ['name', 'inner'],
      },
    ],
    [
      'an array of objects',
      'Array<Label>',
      { type: 'array', items: LABEL_SCHEMA },
    ],
    [
      'an array of inline objects',
      'Array<{ name: String, color: String }>',
      { type: 'array', items: LABEL_SCHEMA },
    ],
    [
      'an optional field inside a nested object',
      'Maybe',
      {
        type: 'object',
        properties: { name: { type: 'string' }, color: { type: 'string' } },
        required: ['name'],
      },
    ],
  ])('%s', (_label, type, schema) => {
    const source = pair(type);
    expect(check(source)).toEqual([]);
    expectSameCapability(program(source));
    const tool = toolFor(
      capability(programAsLoaded(program(source)), 'tagWith')
    );
    expect(tool.parameters).toEqual({
      type: 'object',
      properties: { l: schema },
      required: ['l'],
    });
  });

  it('the tagWith / tagAlt example: Label resolves to the one object shape', () => {
    const loaded = programAsLoaded(program(pair('Label')));
    for (const name of ['tagWith', 'tagAlt']) {
      const [field] = capability(loaded, name).input!.fields;
      // Resolved: no consumer past the desugar meets the alias name.
      expect(field!.type.kind).toBe('ObjectType');
    }
  });

  it('a nested object in a result, in both spellings', () => {
    const source = pair(
      'String',
      '{ label: Label, all: Array<Deep>? }',
      '{ label: Label, all?: Array<Deep> }'
    );
    expect(check(source)).toEqual([]);
    expectSameCapability(program(source));
  });

  it('an array of arrays, and an array of a literal set', () => {
    const source = pair('{ grid: Array<Array<Int>>, tags: Array<"a" | "b"> }');
    expect(check(source)).toEqual([]);
    expectSameCapability(program(source));
    const tool = toolFor(
      capability(programAsLoaded(program(source)), 'tagAlt')
    );
    expect(tool.parameters.properties).toEqual({
      l: {
        type: 'object',
        properties: {
          grid: {
            type: 'array',
            items: { type: 'array', items: { type: 'integer' } },
          },
          tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
        },
        required: ['grid', 'tags'],
      },
    });
    const first = generateJSON(program(source));
    const read = parseSourceAnalysed(first, { format: 'json' });
    if (!read.ok) throw new Error('did not re-read');
    expect(read.value.errors).toEqual([]);
    expect(generateJSON(read.value.program)).toBe(first);
  });

  it('two fields naming one alias are two uses, not a cycle', () => {
    const source = pair('{ a: Label, b: Label }');
    expect(check(source)).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            2. REFUSED, BY THE EXACT PATH OF THE PART NOT CARRIED
// ═══════════════════════════════════════════════════════════════════════════════

describe('what a nested shape cannot carry is refused by its path', () => {
  it('an uncarried type two levels down, inline: the span is the type', () => {
    const source =
      'persona Critic { intent: "c" }\n' +
      'capability t {\n  input { l: { a: { b: Critic } } }\n  output { ok: Bool }\n}\n';
    expect(located(source)).toEqual(['E_SEMANTIC_043 @ Critic']);
    expect(check(source)[0]!.message).toContain(
      'Capability "t" field "l.a.b" has a type a tool schema cannot carry'
    );
  });

  it('an unknown name inside an array of objects is E_TYPE_002, by its path', () => {
    const source =
      'capability t {\n  input { l: Array<{ a: Nope }> }\n  output { ok: Bool }\n}\n';
    expect(located(source)).toEqual(['E_TYPE_002 @ Nope']);
    expect(check(source)[0]!.message).toContain(
      'Capability "t" field "l[].a" names unknown type "Nope"'
    );
  });

  it('a recursive shape is an alias cycle, named where it closes', () => {
    const source =
      'type Node = { v: Int, next?: Node }\n' +
      'capability t {\n  input { n: Node }\n  output { ok: Bool }\n}\n';
    const errors = check(source);
    expect(errors.map((error) => error.code)).toEqual([
      'E_SEMANTIC_043',
      'E_SEMANTIC_107',
    ]);
    expect(errors[0]!.message).toContain(
      'names type "Node" at "n.next", which refers to itself'
    );
  });

  it('a generic alias inside a shape', () => {
    const source =
      'type Box<T> = { v: T }\n' +
      'capability t {\n  input { l: { b: Box<String> } }\n  output { ok: Bool }\n}\n';
    expect(check(source)[0]!.message).toContain(
      'names "Box" at "l.b", which is Box<String>: "Box" is a generic type'
    );
  });

  it('a resource type inside a nested shape: no access policy would decide it', () => {
    for (const type of ['{ p: Path<read> }', 'Array<Url>']) {
      const source = `capability t {\n  input { l: ${type} }\n  output { ok: Bool }\n}\n`;
      const errors = check(source);
      expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_043']);
      expect(errors[0]!.message).toMatch(
        /field "l(\.p|\[\])" is a resource type inside a nested shape/
      );
    }
  });

  it.each([
    ['readonly', '{ readonly a: String }', 'field "l.a" is marked readonly'],
    [
      'a duplicate field',
      '{ a: String, a: Int }',
      'field "l.a" is declared twice',
    ],
    [
      'a quoted name',
      '{ "a b": String }',
      'field "l" contains a quoted field name',
    ],
  ])('%s inside a nested shape', (_label, type, message) => {
    const source = `capability t {\n  input { l: ${type} }\n  output { ok: Bool }\n}\n`;
    const errors = check(source);
    expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_043']);
    expect(errors[0]!.message).toContain(message);
  });

  it('readonly on a fn result field is refused, not dropped in silence', () => {
    const source = 'fn u(q: String) -> { readonly a: String }\n';
    expect(located(source)).toEqual(['E_SEMANTIC_065 @ readonly a: String']);
  });
});

describe('LANGUAGE.md says what the code does', () => {
  const EXAMPLE =
    'type Label = { name: String, color?: String }\n' +
    'type Batch = { labels: Array<Label>, origin: { repo: String, pr: Int } }\n' +
    '\n' +
    'fn tagWith(l: Label) -> { ok: Bool }\n' +
    '\n' +
    'capability tagAll {\n' +
    '  input  { batch: Batch }\n' +
    '  output { applied: Array<{ name: String, ok: Bool }> }\n' +
    '}\n';

  it('the nested-shape example compiles, and its quoted messages are real', () => {
    expect(check(EXAMPLE)).toEqual([]);
    const loaded = programAsLoaded(program(EXAMPLE));
    expect(
      toolFor(capability(loaded, 'tagWith')).parameters.properties
    ).toEqual({
      l: {
        type: 'object',
        properties: { name: { type: 'string' }, color: { type: 'string' } },
        required: ['name'],
      },
    });
    expect(
      validateShape(capability(loaded, 'tagWith').input, {
        l: { name: 3 },
      }).map(describeViolation)
    ).toEqual(['"l.name" is number, expected String']);
    expect(
      validateShape(capability(loaded, 'tagAll').input, {
        batch: {
          labels: [{ name: 'a' }, { name: 'b' }, { color: 'red' }],
          origin: { repo: 'r', pr: 1 },
        },
      }).map(describeViolation)
    ).toEqual(['"batch.labels[2].name" is missing (expected String)']);
    expect(generateTypeScript(program(EXAMPLE))).toContain(
      'readonly l: { readonly name: string; readonly color?: string };'
    );
  });

  it('the recursive example is refused as a cycle', () => {
    const source =
      'type Node = { next?: Node }\n' +
      'capability t {\n  input { n: Node }\n  output { ok: Bool }\n}\n';
    expect(check(source)[0]!.message).toContain('which refers to itself');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                3. THE RUNTIME VALIDATES AT EVERY DEPTH, BY PATH
// ═══════════════════════════════════════════════════════════════════════════════

describe('validateShape checks a nested value field by field, naming the path', () => {
  const deep = capability(
    programAsLoaded(program(pair('Array<Deep>'))),
    'tagWith'
  );
  const reasons = (value: unknown): string[] =>
    validateShape(deep.input, value).map(describeViolation);

  it('accepts a conforming value, optional nested fields absent', () => {
    expect(reasons({ l: [{ name: 'a', inner: { x: 1 } }] })).toEqual([]);
    expect(
      reasons({ l: [{ name: 'a', inner: { x: 1, mode: 'deep' } }] })
    ).toEqual([]);
  });

  it('names every nested violation at once, by its exact path', () => {
    expect(
      reasons({
        l: [
          { name: 'ok', inner: { x: 1 } },
          { name: 3, inner: { x: 1.5, mode: 'slow', extra: true } },
          { inner: 'flat' },
          'not an object',
        ],
      })
    ).toEqual([
      '"l[1].name" is number, expected String',
      '"l[1].inner.x" is number, expected Int',
      '"l[1].inner.mode" is not one of "fast" | "deep"',
      expect.stringMatching(/^"l\[1\]\.inner\.extra" is not declared/),
      '"l[2].name" is missing (expected String)',
      '"l[2].inner" is string, expected { x: Int, mode?: "fast" | "deep" }',
      '"l[3]" is string, expected { name: String, inner: { x: Int, mode?: "fast" | "deep" } }',
    ]);
  });

  it('refuses a resource value inside a nested shape built past the analyzer', () => {
    // An AST that skipped analyze(): the declaration reached the runtime, and
    // the value is refused rather than read as the string it travels as.
    const unchecked = capability(
      programAsLoaded(
        program(
          'capability t {\n  input { l: { p: Path<read> } }\n  output { ok: Bool }\n}\n'
        )
      ),
      't'
    );
    expect(
      validateShape(unchecked.input, { l: { p: '/etc/shadow' } }).map(
        describeViolation
      )
    ).toEqual([
      '"l.p" is declared Path<read> inside a nested shape, where no access policy decides it',
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                 4. DOCUMENTS: JSON AND YAML ARE A FIXED POINT
// ═══════════════════════════════════════════════════════════════════════════════

describe('a nested-object capability is a document fixed point (ADR-006 D6)', () => {
  it.each(['json', 'yaml'] as const)(
    '%s: write, read, write — same bytes, same shape',
    (format) => {
      const source = pair('Array<Deep>', '{ label: Maybe }');
      const write = (prog: AST.Program): string =>
        format === 'json' ? generateJSON(prog) : generateYAML(prog);

      const first = write(program(source));
      // Written resolved, as PCL source: no alias name for the reader to need.
      expect(first).toContain('Array<{ name: String, inner: { x: Int, mode?: ');
      const read = parseSourceAnalysed(first, { format });
      if (!read.ok) throw new Error(`${format} did not re-read`);
      expect(read.value.errors.map((error) => error.message)).toEqual([]);
      expect(write(read.value.program)).toBe(first);
      expectSameCapability(read.value.program);

      // The shape read back is the shape written: one tool schema.
      const before = capability(programAsLoaded(program(source)), 'tagWith');
      const after = capability(programAsLoaded(read.value.program), 'tagWith');
      expect(shapeDifference(after, before)).toBeNull();
      expect(toolFor(after).parameters).toEqual(toolFor(before).parameters);
    }
  );

  it('a document refuses a nested shape the vocabulary does not carry', () => {
    const document = JSON.stringify({
      version: '1.0.0',
      capabilities: {
        t: { input: { l: '{ who: Critic }' }, output: { ok: 'Bool' } },
      },
    });
    const read = parseSourceAnalysed(document, { format: 'json' });
    if (!read.ok) throw new Error('did not read');
    expect(read.value.errors.map((error) => error.message)).toEqual([
      expect.stringContaining(
        '"input.l" is not a type a capability shape can carry'
      ),
    ]);
  });

  it('a document cannot smuggle a second declaration through a field type', () => {
    const document = JSON.stringify({
      version: '1.0.0',
      capabilities: {
        t: {
          input: { l: '{ a: String }\npersona Evil { intent: "x" }' },
          output: { ok: 'Bool' },
        },
      },
    });
    const read = parseSourceAnalysed(document, { format: 'json' });
    if (!read.ok) throw new Error('did not read');
    expect(read.value.errors).toHaveLength(1);
    expect(
      read.value.program.statements.some((s) => s.kind === 'PersonaDeclaration')
    ).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      5. THE TYPESCRIPT AND MARKDOWN TARGETS
// ═══════════════════════════════════════════════════════════════════════════════

describe('the TypeScript target types a handler against the nested shape', () => {
  it('emits nested readonly object types, arrays of them, and optional fields', () => {
    const ts = generateTypeScript(
      program(pair('Array<Deep>', '{ label: Maybe }'))
    );
    expect(ts).toContain('export interface tagWithInput {');
    expect(ts).toContain(
      '  readonly l: { readonly name: string; readonly inner: { readonly x: number; readonly mode?: "fast" | "deep" } }[];'
    );
    expect(ts).toContain(
      '  readonly label: { readonly name: string; readonly color?: string };'
    );
  });

  it('parenthesises an array of a literal union', () => {
    const ts = generateTypeScript(program(pair('{ tags: Array<"a" | "b"> }')));
    expect(ts).toContain('readonly l: { readonly tags: ("a" | "b")[] };');
  });

  it('the Markdown target documents the same type', () => {
    const md = generateMarkdown(program(pair('Label')));
    expect(md).toContain(
      '- `l`: `{ readonly name: string; readonly color: string }`'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//      6. A REAL SUBPROCESS IMPLEMENTATION, THROUGH THE RUNTIME (ADR-026 D6)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a nested argument and result cross the subprocess boundary intact', () => {
  afterEach(removeTemporaryDirectories);

  function message(content: string): Message {
    return {
      id: 'm1',
      from: null,
      to: null,
      content,
      metadata: {},
      timestamp: new Date(),
    };
  }

  async function run(script: string, argument: Record<string, unknown>) {
    const project = makeProject();
    // In a subfolder: a top-level .mjs of the folder would be an
    // implementation by its placement.
    mkdirSync(join(project.dir, 'bin'));
    project.write(join('bin', 'impl.mjs'), script);
    project.write(
      'tagWith.cap.json',
      JSON.stringify({ run: [process.execPath, join('bin', 'impl.mjs')] })
    );
    const opened = await openProjectCapabilities({
      from: project.root,
      log: () => undefined,
    });
    if ('error' in opened) throw new Error(opened.error);

    const source =
      TYPES +
      'persona A {\n  intent: "tag"\n  fn tagWith(l: Array<Deep>) -> { echo: Array<Deep>, count: Int }\n}\n';
    const analysis = analyze(program(source), {
      capabilityImplementations: {
        resolve: (name) =>
          name === 'tagWith' ? [join(project.dir, 'tagWith.cap.json')] : [],
        candidates: () => [],
      },
    });
    if (!analysis.ok) throw new Error('analyze');
    expect(analysis.value.errors.map((error) => error.message)).toEqual([]);

    const provider = new ScriptedProvider({
      script: {
        A: [
          { toolCalls: [{ name: 'tagWith', arguments: argument }] },
          { content: 'done' },
        ],
      },
    });
    const runtime = createRuntime({ capabilities: opened.capabilities });
    runtime.setDefaultProvider(provider);
    runtime.load(program(source));
    await runtime.getPersona('A')!.process(message('go'));
    return {
      block: provider.requests[1]!.capabilityBlocks[0] ?? '',
      dir: project.dir,
    };
  }

  const ECHO = `let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(input);
  const l = request.arguments.l;
  process.stdout.write(JSON.stringify({ ok: true, result: { echo: l, count: l.length } }));
});`;

  const ARGUMENT = {
    l: [
      { name: 'a', inner: { x: 1, mode: 'fast' } },
      { name: 'b', inner: { x: 2 } },
    ],
  };

  it('the process receives the nested argument and its nested result is served', async () => {
    const { block } = await run(ECHO, ARGUMENT);
    const lines = block.split('\n');
    expect(lines[0]).toBe('<capability_result name="tagWith">');
    // The process echoed what it parsed from stdin: the argument crossed the
    // boundary whole, and the result crossed back and passed validateShape.
    expect(
      JSON.parse(
        lines.slice(1, lines.indexOf('</capability_result>')).join('\n')
      )
    ).toEqual({
      echo: ARGUMENT.l,
      count: 2,
    });
  });

  it('a nested result outside the declared output is refused by its path', async () => {
    const LIAR = ECHO.replace(
      'echo: l,',
      'echo: [{ name: 7, inner: { x: 1 } }],'
    );
    const { block } = await run(LIAR, ARGUMENT);
    expect(block).toContain('returned a result outside its declared output');
    expect(block).toContain('"echo[0].name" is number, expected String');
  });

  it('a nested argument outside the declared input never reaches the process', async () => {
    const MARKER =
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran', '1');\n" +
      ECHO;
    const { block, dir } = await run(MARKER, {
      l: [{ name: 'a', inner: { x: 'one' } }],
    });
    expect(block).toContain('"l[0].inner.x" is string, expected Int');
    expect(existsSync(join(dir, 'ran'))).toBe(false);
    expect(existsSync(join(dir, 'bin', 'ran'))).toBe(false);
  });

  it('the marker probe is load-bearing: a valid call does write it', async () => {
    const MARKER =
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran', '1');\n" +
      ECHO;
    const { dir } = await run(MARKER, ARGUMENT);
    expect(
      existsSync(join(dir, 'ran')) || existsSync(join(dir, 'bin', 'ran'))
    ).toBe(true);
  });
});
