/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one alias resolution for both spellings of a capability shape
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `fn tagWith(l: Mode) -> { ok: Bool }` and `capability tagAlt { input { l: Mode }
 * output { ok: Bool } }` declare the same capability. Before, the `fn` followed
 * `Mode` through the desugar's own vocabulary while the block refused it with
 * E_SEMANTIC_043 through the analyzer's — two vocabularies, two verdicts. Both
 * now go through `resolveFieldType` in src/compose/capability-desugar.ts, and
 * every case below is asserted on both spellings, down to the tool schema the
 * model is offered.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { shapeDifference } from '../../src/compose/capability-identity';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { loadProgramFile } from '../../src/loader/program-loader';
import { createRuntime } from '../../src/runtime';
import { toolFor } from '../../src/runtime/capabilities';
import { analyze } from '../../src/semantic';
import type {
  CapabilityImplementationResolver,
  PCLError,
} from '../../src/types';
import {
  parseAnalysed,
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

const IMPLEMENTED: CapabilityImplementationResolver = {
  resolve: (name) => [`/p/capabilities/${name}.ts`],
  candidates: () => [],
};

const TYPES =
  'interface Thing { id: String }\n' +
  'type Label = { name: String, color: String }\n' +
  'type Bad = { name: String, thing: Thing }\n' +
  'type Mode = "fast" | "deep"\n' +
  'enum Sev { Low = "low", High = "high" }\n' +
  'type Nested = Mode\n' +
  'type Twice = Nested\n' +
  'type Box<T> = { v: T }\n';

/** A `fn` and a `capability` block with `type` in the same input slot. */
function pair(type: string, output = 'Bool'): string {
  return (
    TYPES +
    `capability tagAlt {\n  input { l: ${type} }\n  output { ok: ${output} }\n}\n` +
    'persona Reviewer {\n' +
    '  intent: "review tags"\n' +
    `  fn tagWith(l: ${type}) -> { ok: ${output} }\n` +
    '  capabilities: [tagAlt]\n' +
    '}\n'
  );
}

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

/** The two spellings carry one shape and offer the model one schema. */
function expectSameCapability(prog: AST.Program): void {
  const loaded = programAsLoaded(prog);
  const withFn = capability(loaded, 'tagWith');
  const withBlock = capability(loaded, 'tagAlt');
  expect(shapeDifference(withBlock, withFn)).toBeNull();
  expect(toolFor(withBlock).parameters).toEqual(toolFor(withFn).parameters);
}

describe('an alias in a capability block resolves exactly as in a fn signature', () => {
  it.each([
    ['a literal-union type', 'Mode', ['fast', 'deep']],
    // An enum is offered as its member names, the data a run carries (F-U4).
    ['an enum, as the union of its member names', 'Sev', ['Low', 'High']],
    ['an alias of an alias', 'Nested', ['fast', 'deep']],
    ['an alias of an alias of an alias', 'Twice', ['fast', 'deep']],
  ])('%s: accepted, one tool schema', (_label, type, values) => {
    const source = pair(type);
    expect(check(source)).toEqual([]);
    expectSameCapability(program(source));

    const tool = toolFor(
      capability(programAsLoaded(program(source)), 'tagAlt')
    );
    expect(tool.parameters).toEqual({
      type: 'object',
      properties: { l: { type: 'string', enum: values } },
      required: ['l'],
    });
  });

  it('resolves an alias in an output block too', () => {
    const source = pair('String', 'Sev');
    expect(check(source)).toEqual([]);
    const loaded = programAsLoaded(program(source));
    expect(
      shapeDifference(
        capability(loaded, 'tagAlt'),
        capability(loaded, 'tagWith')
      )
    ).toBeNull();
  });

  it('carries a resource type in both spellings alike', () => {
    // The desugar's old vocabulary had no resource types: a `fn` refused
    // `Path<read>` with E_SEMANTIC_065 where the block accepted it.
    const source =
      'capability readAlt {\n  input { p: Path<read> }\n  output { text: String }\n}\n' +
      'persona Reader {\n  intent: "read"\n' +
      '  fn readWith(p: Path<read>) -> { text: String }\n' +
      '  capabilities: [readAlt]\n' +
      '  access { path { platform: posix  allow read under "/srv" } }\n}\n';
    expect(check(source)).toEqual([]);
    const loaded = programAsLoaded(program(source));
    expect(toolFor(capability(loaded, 'readAlt')).parameters).toEqual(
      toolFor(capability(loaded, 'readWith')).parameters
    );
  });
});

describe('an alias that does not resolve to a field type is refused once, in both spellings', () => {
  it('an alias of a shape with an uncarried field: the alias, and the path inside it', () => {
    // A nested shape is a field type (ADR-013 D2, amendment A1); what is
    // refused is the part of it a schema cannot carry, named by its path.
    const source = pair('Bad');
    const errors = check(source);
    expect(located(source)).toEqual([
      'E_SEMANTIC_043 @ l: Bad',
      'E_SEMANTIC_065 @ l: Bad',
    ]);
    expect(errors[0]!.message).toContain(
      'Capability "tagAlt" field "l" names "Bad", and "l.thing" is Thing'
    );
    expect(errors[1]!.message).toContain(
      '"tagWith" names "Bad", and "l.thing" is Thing'
    );
  });

  it('a generic alias: a schema has no type parameters', () => {
    const source = pair('Box<String>');
    const errors = check(source);
    expect(located(source)).toEqual([
      'E_SEMANTIC_043 @ l: Box<String>',
      'E_SEMANTIC_065 @ l: Box<String>',
    ]);
    for (const error of errors) {
      expect(error.message).toContain('"Box" is a generic type');
    }
  });

  it('an alias cycle', () => {
    const source = pair('Loop').replace(
      TYPES,
      TYPES + 'type Loop = Back\ntype Back = Loop\n'
    );
    // One refusal per spelling at the field; the alias's own E_SEMANTIC_107
    // stays at its declaration, where the fix is.
    expect(located(source)).toEqual([
      'E_SEMANTIC_043 @ l: Loop',
      'E_SEMANTIC_065 @ l: Loop',
      'E_SEMANTIC_107 @ Loop',
    ]);
    for (const error of check(source).slice(0, 2)) {
      expect(error.message).toContain(
        'names type "Loop", which refers to itself'
      );
    }
  });

  it('keeps the refused field as written for a consumer past the analyzer', () => {
    // Dropped, the field would vanish from a target's output in silence.
    const loaded = programAsLoaded(program(pair('Bad')));
    for (const name of ['tagAlt', 'tagWith']) {
      const [field] = capability(loaded, name).input!.fields;
      expect(field!.name.name).toBe('l');
      expect(field!.type.kind).toBe('TypeReference');
    }
  });

  itByHost(
    'the runtime refuses the block at load, as it refuses the fn',
    () => {
      const runtime = createRuntime();
      const source =
        TYPES +
        'capability tagAlt {\n  input { l: Bad }\n  output { ok: Bool }\n}\n';
      expect(() => runtime.load(program(source), hostVouched())).toThrow(
        /capability declarations whose shapes cannot be built: "tagAlt" \(alias-outside-vocabulary\)/
      );
    }
  );
});

describe('a name nothing declares is an unknown type, not an uncarried one', () => {
  it('E_TYPE_002 at the name, in both spellings', () => {
    const source = pair('Nope');
    const errors = check(source);
    expect(located(source)).toEqual(['E_TYPE_002 @ Nope', 'E_TYPE_002 @ Nope']);
    expect(errors[0]!.message).toContain(
      'Capability "tagAlt" field "l" names unknown type "Nope"'
    );
    expect(errors[1]!.message).toContain(
      'Capability "tagWith" field "l" names unknown type "Nope"'
    );
  });

  it('a declared name that is no field type stays E_SEMANTIC_043', () => {
    const source =
      'persona Weird { intent: "w" }\n' +
      'capability c {\n  input { q: Weird }\n  output { ok: Bool }\n}\n';
    expect(located(source)).toEqual(['E_SEMANTIC_043 @ q: Weird']);
  });

  it.each([
    [
      'a shape written inline, with an uncarried field',
      '{ z: Critic }',
      'E_SEMANTIC_043',
    ],
    [
      'a shape written inline, with an unknown field type',
      '{ z: Nope }',
      'E_TYPE_002',
    ],
    ['a declared persona name', 'Critic', 'E_SEMANTIC_043'],
    // A built-in form is known: carried (ADR-072 T3), or refused by its own
    // rule — never "unknown".
    [
      'a built-in form breaking its own rule',
      'Map<Int, String>',
      'E_SEMANTIC_210',
    ],
  ])('%s: the same code in both spellings', (_label, type, code) => {
    const source = pair(type) + 'persona Critic { intent: "c" }\n';
    expect(check(source).map((error) => error.code)).toEqual([code, code]);
  });

  it('Array is no unknown type: Array<Critic> is uncarried, not undeclared', () => {
    const source = pair('Array<Critic>') + 'persona Critic { intent: "c" }\n';
    expect(located(source)).toEqual([
      'E_SEMANTIC_043 @ Critic',
      'E_SEMANTIC_043 @ Critic',
    ]);
    expect(check(source)[0]!.message).toContain('field "l[]" has a type');
  });
});

describe('an imported type or enum resolves in both spellings', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pcl-shape-alias-'));
    writeFileSync(
      join(root, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
    writeFileSync(
      join(root, 'types.pcl'),
      'type Inner = "fast" | "deep"\n' +
        'export type Mode = Inner\n' +
        'export enum Sev { Low = "low", High = "high" }\n'
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.each(['Mode', 'Sev'])(
    '%s, through its own file for an unexported link',
    (type) => {
      const text =
        `import { ${type} } from "./types.pcl"\n` +
        `capability tagAlt {\n  input { l: ${type} }\n  output { ok: Bool }\n}\n` +
        'persona Reviewer {\n  intent: "review"\n  capabilities: [tagAlt]\n}\n';
      const path = join(root, 'main.pcl');
      writeFileSync(path, text);
      const loaded = loadProgramFile(path, text, { display: 'main.pcl' });
      expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
    }
  );

  it('an unexported alias of the imported file stays invisible', () => {
    const text =
      'import { Mode } from "./types.pcl"\n' +
      'capability tagAlt {\n  input { l: Inner }\n  output { ok: Bool }\n}\n';
    const path = join(root, 'main.pcl');
    writeFileSync(path, text);
    const loaded = loadProgramFile(path, text, { display: 'main.pcl' });
    expect(
      loaded.files.flatMap((file) => file.errors.map((error) => error.code))
    ).toEqual(['E_TYPE_002']);
  });
});

describe('the documented examples say what the code does', () => {
  it('LANGUAGE.md: an enum and an alias of an alias in a capability block', () => {
    const source =
      'enum Severity { Low = "low", High = "high" }\n' +
      'type Mode = "fast" | "deep"\n' +
      'type Depth = Mode\n' +
      'capability Triage {\n' +
      '  input  { severity: Severity, depth: Depth }\n' +
      '  output { ok: Bool }\n' +
      '}\n';
    expect(check(source)).toEqual([]);
    const tool = toolFor(
      capability(programAsLoaded(program(source)), 'Triage')
    );
    expect(tool.parameters.properties).toEqual({
      severity: { type: 'string', enum: ['Low', 'High'] },
      depth: { type: 'string', enum: ['fast', 'deep'] },
    });
  });

  it('ERROR-CODES.md E_SEMANTIC_043: a persona, a nested persona, no output; a shape is accepted', () => {
    const source =
      'type Label = { name: String, color: String }\n' +
      'persona Reviewer { intent: "review" }\n' +
      'capability Tag {\n' +
      '  input {\n' +
      '    label: Label\n' +
      '    who: Reviewer\n' +
      '    meta: { by: Reviewer }\n' +
      '  }\n' +
      '}\n';
    expect(located(source)).toEqual([
      expect.stringMatching(/^E_SEMANTIC_043 @ capability Tag/),
      'E_SEMANTIC_043 @ who: Reviewer',
      'E_SEMANTIC_043 @ Reviewer',
    ]);
    expect(check(source)[2]!.message).toContain('field "meta.by" has a type');
  });
});

describe('a capability block written with an alias is a document fixed point', () => {
  it.each(['json', 'yaml'] as const)('%s: write, read, write', (format) => {
    const source = pair('Sev');
    const write = (prog: AST.Program): string =>
      format === 'json' ? generateJSON(prog) : generateYAML(prog);

    const first = write(program(source));
    const read = parseSourceAnalysed(first, { format });
    if (!read.ok) throw new Error(`${format} did not re-read`);
    expect(read.value.errors.map((error) => error.message)).toEqual([]);
    expect(write(read.value.program)).toBe(first);
    expectSameCapability(read.value.program);
  });
});
