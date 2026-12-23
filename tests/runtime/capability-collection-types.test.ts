/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `Option`, `Map`, `Set`, `Tuple`, `Result` in a capability (ADR-072 D2, T3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each form has one JSON Schema, so a capability carries it: the model is
 * offered that schema, and the runtime holds every argument and every result
 * to the same strict rule as any other field — nothing coerced, an undeclared
 * key refused, a Set duplicate refused rather than dropped, `null` admitted
 * by `Option` only (D6), a `Result` exactly one of its two branches (D11).
 */

import ts from 'typescript';
import { parse as parseYAML } from 'yaml';

import type * as AST from '../../src/ast';
import {
  generateJSON,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { programAsLoaded } from '../../src/compose/loaded-program';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  type CapabilityHandler,
  describeViolation,
  toolFor,
  validateShape,
} from '../../src/runtime/capabilities';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

const LOOKUP = `enum Lang { Python, Go }
capability Lookup {
  input { tags: Set<String>, limits: Map<String, Int>, pair: [String, Int], hint: Option<String>? }
  output { found: Result<Map<Lang, Tuple<String, Int>>, String>, notes: Array<Option<Int>> }
}`;

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

/** The declaration as the runtime holds it: every `type` and `enum` followed. */
function capability(source: string): AST.CapabilityDeclaration {
  return programAsLoaded(programOf(source)).statements.find(
    (s): s is AST.CapabilityDeclaration => s.kind === 'CapabilityDeclaration'
  )!;
}

describe('the tool schema of each form (D2)', () => {
  it('Set → uniqueItems, Map → additionalProperties, a tuple → prefixItems, Option → anyOf null', () => {
    const tool = toolFor(capability(LOOKUP));
    expect(tool.parameters).toEqual({
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        limits: { type: 'object', additionalProperties: { type: 'integer' } },
        pair: {
          type: 'array',
          prefixItems: [{ type: 'string' }, { type: 'integer' }],
          items: false,
          minItems: 2,
          maxItems: 2,
        },
        hint: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['tags', 'limits', 'pair'],
    });
  });

  it('a Map keyed by an enum lists its member names, closed; a Result is two closed branches', () => {
    const tool = toolFor(
      capability(`enum Lang { Python, Go }
capability R {
  input { found: Result<Map<Lang, Int>, String> }
  output { ok: Bool }
}`)
    );
    expect(tool.parameters.properties.found).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: {
            ok: { const: true },
            value: {
              type: 'object',
              properties: {
                Python: { type: 'integer' },
                Go: { type: 'integer' },
              },
              additionalProperties: false,
            },
          },
          required: ['ok', 'value'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: { ok: { const: false }, error: { type: 'string' } },
          required: ['ok', 'error'],
          additionalProperties: false,
        },
      ],
    });
  });
});

describe('validateShape holds each form strictly (D1, D6, D11)', () => {
  const decl = capability(LOOKUP);
  const input = { tags: ['a', 'b'], limits: { a: 1 }, pair: ['x', 2] };

  it('accepts what the schema describes', () => {
    expect(validateShape(decl.input, input)).toEqual([]);
    expect(validateShape(decl.input, { ...input, hint: null })).toEqual([]);
    expect(validateShape(decl.input, { ...input, hint: 'h' })).toEqual([]);
    expect(
      validateShape(decl.output, {
        found: { ok: true, value: { Go: ['g', 1] } },
        notes: [1, null],
      })
    ).toEqual([]);
    expect(
      validateShape(decl.output, {
        found: { ok: false, error: 'none' },
        notes: [],
      })
    ).toEqual([]);
  });

  it('Option and ? are orthogonal: null needs Option, an absent key needs ?', () => {
    const O = capability(
      'capability O {\n  input { maybe: Option<Int> }\n  output { ok: Bool }\n}'
    );
    expect(validateShape(O.input, { maybe: null })).toEqual([]);
    expect(validateShape(O.input, {})).toEqual([
      { kind: 'missing', field: 'maybe', expected: 'Option<Int>' },
    ]);
    expect(validateShape(O.input, { maybe: '1' })).toEqual([
      { kind: 'wrong-type', field: 'maybe', expected: 'Int', actual: 'string' },
    ]);
    // A field without Option refuses null, as it always did.
    expect(validateShape(decl.input, { ...input, pair: null })).toEqual([
      {
        kind: 'wrong-type',
        field: 'pair',
        expected: 'Tuple<String, Int>',
        actual: 'null',
      },
    ]);
  });

  it('a Set duplicate is refused at its position, never de-duplicated; 1 and "1" are two items', () => {
    expect(validateShape(decl.input, { ...input, tags: ['a', 'a'] })).toEqual([
      { kind: 'duplicate', field: 'tags[1]', expected: 'Set<String>' },
    ]);
    const S = capability(
      'capability S {\n  input { ids: Set<1 | "1"> }\n  output { ok: Bool }\n}'
    );
    expect(validateShape(S.input, { ids: [1, '1'] })).toEqual([]);
    expect(validateShape(S.input, { ids: [1, 1] })).toEqual([
      { kind: 'duplicate', field: 'ids[1]', expected: 'Set<1 | "1">' },
    ]);
  });

  it('a Map value is checked per key, and a key outside an enum is refused', () => {
    expect(validateShape(decl.input, { ...input, limits: { a: '1' } })).toEqual(
      [
        {
          kind: 'wrong-type',
          field: 'limits.a',
          expected: 'Int',
          actual: 'string',
        },
      ]
    );
    expect(validateShape(decl.input, { ...input, limits: [1] })).toEqual([
      {
        kind: 'wrong-type',
        field: 'limits',
        expected: 'Map<String, Int>',
        actual: 'an array',
      },
    ]);
    expect(
      validateShape(decl.output, {
        found: { ok: true, value: { Python: ['p', 1], Rust: ['r', 2] } },
        notes: [],
      })
    ).toEqual([{ kind: 'unknown', field: 'found.value.Rust' }]);
  });

  it('a tuple has its exact length and each position its type', () => {
    expect(validateShape(decl.input, { ...input, pair: ['x'] })).toEqual([
      {
        kind: 'wrong-type',
        field: 'pair',
        expected: 'Tuple<String, Int>',
        actual: 'an array',
      },
    ]);
    expect(validateShape(decl.input, { ...input, pair: ['x', '2'] })).toEqual([
      {
        kind: 'wrong-type',
        field: 'pair[1]',
        expected: 'Int',
        actual: 'string',
      },
    ]);
  });

  it('a Result is exactly one branch: ok decides which field is due, and the other is refused', () => {
    const notes: unknown[] = [];
    expect(
      validateShape(decl.output, { found: { ok: true, error: 'e' }, notes })
    ).toEqual([
      {
        kind: 'missing',
        field: 'found.value',
        expected: 'Map<"Python" | "Go", Tuple<String, Int>>',
      },
      { kind: 'unknown', field: 'found.error' },
    ]);
    expect(validateShape(decl.output, { found: { value: {} }, notes })).toEqual(
      [{ kind: 'missing', field: 'found.ok', expected: 'Bool' }]
    );
    expect(
      validateShape(decl.output, { found: { ok: 'yes', value: {} }, notes })
    ).toEqual([
      {
        kind: 'wrong-type',
        field: 'found.ok',
        expected: 'Bool',
        actual: 'string',
      },
    ]);
  });

  it('says a duplicate without repeating the item', () => {
    expect(
      describeViolation({
        kind: 'duplicate',
        field: 'tags[1]',
        expected: 'Set<String>',
      })
    ).toBe(
      '"tags[1]" repeats an earlier item of a Set<String> — a Set is refused with a duplicate, never de-duplicated'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A fn, under the real runtime
// ═══════════════════════════════════════════════════════════════════════════════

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

async function runFn(script: Script, handler: CapabilityHandler) {
  const program = programOf(`persona Finder {
  intent: "find"
  fn lookup(tags: Set<String>, limits: Map<String, Int>) -> { found: Result<Int, String> }
}`);
  const provider = new ScriptedProvider({ script });
  const runtime = createRuntime({
    capabilities: new Map([['lookup', handler]]),
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(program);
  await runtime.getPersona('Finder')!.process(message('go'));
  const outcomes = events
    .filter(
      (e): e is Extract<RuntimeEvent, { type: 'persona:capability' }> =>
        e.type === 'persona:capability'
    )
    .map((e) => e.outcome);
  return { outcomes, provider };
}

const call = (args: Record<string, unknown>): Script => ({
  Finder: [
    { toolCalls: [{ name: 'lookup', arguments: args }] },
    { content: 'done' },
  ],
});

describe('a fn typed with the forms, through the runtime', () => {
  it('offers the tool and serves a call whose arguments and result conform', async () => {
    const seen: unknown[] = [];
    const { outcomes, provider } = await runFn(
      call({ tags: ['a', 'b'], limits: { a: 1 } }),
      async (args) => {
        seen.push(args);
        return { found: { ok: false, error: 'none' } };
      }
    );
    expect(provider.requests[0]!.tools).toEqual(['lookup']);
    expect(outcomes).toEqual(['served']);
    expect(seen).toEqual([{ tags: ['a', 'b'], limits: { a: 1 } }]);
  });

  it('refuses a Set duplicate before the handler runs, naming the position and not the item', async () => {
    let called = false;
    const { outcomes, provider } = await runFn(
      call({ tags: ['secret-tag', 'secret-tag'], limits: {} }),
      async () => {
        called = true;
        return { found: { ok: true, value: 1 } };
      }
    );
    expect(outcomes).toEqual(['invalid-arguments']);
    expect(called).toBe(false);
    // The block is escaped text inside <capability_result>.
    const block = provider.requests[1]!.capabilityBlocks[0] ?? '';
    expect(block).toContain(
      '"tags[1]" repeats an earlier item of a Set&lt;String&gt;'
    );
    expect(block).not.toContain('secret-tag');
  });

  it('refuses a Result that is neither branch', async () => {
    const { outcomes } = await runFn(
      call({ tags: [], limits: {} }),
      async () => ({ found: { ok: true } })
    );
    expect(outcomes).toEqual(['invalid-result']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     Targets and documents
// ═══════════════════════════════════════════════════════════════════════════════

const PROGRAM = `${LOOKUP}
persona A { intent: "a" capabilities: [Lookup] }`;

describe('the targets write the forms (D3)', () => {
  it('TypeScript types the handler with each expansion, says where uniqueness is held, and compiles', () => {
    const code = generateTypeScript(programOf(PROGRAM));
    expect(code).toContain('readonly tags: string[];');
    expect(code).toContain('readonly limits: Record<string, number>;');
    expect(code).toContain('readonly pair: [string, number];');
    expect(code).toContain('readonly hint?: string | null;');
    expect(code).toContain(
      'readonly found: { readonly ok: true; readonly value: Partial<Record<"Python" | "Go", [string, number]>> } | { readonly ok: false; readonly error: string };'
    );
    expect(code).toContain('readonly notes: (number | null)[];');
    expect(code).toContain(
      '/** Unique items: each Set here is an array the runtime refuses with a duplicate (ADR-072 D3). */'
    );

    // The shapes are what is checked: the handler type and the persona
    // factory need the published runtime and a DOM lib, not under test here.
    const shapes =
      code.match(/export interface Lookup(Input|Output) \{[\s\S]*?\n\}/g) ?? [];
    expect(shapes).toHaveLength(2);
    const probe = `${shapes.join('\n')}
const input: LookupInput = { tags: ['a'], limits: { a: 1 }, pair: ['x', 1], hint: null };
const output: LookupOutput = { found: { ok: true, value: { Go: ['g', 1] } }, notes: [null, 2] };
const failed: LookupOutput = { found: { ok: false, error: 'e' }, notes: [] };
// @ts-expect-error a tuple position has its type
const badPair: LookupInput = { tags: [], limits: {}, pair: ['x', 'y'] };
// @ts-expect-error a key outside the enum
const badKey: LookupOutput = { found: { ok: true, value: { Rust: ['r', 1] } }, notes: [] };
export { input, output, failed, badPair, badKey };
`;
    expect(typeCheck(probe)).toEqual([]);
  }, 60_000);

  it.each([
    ['json', generateJSON, (text: string) => JSON.parse(text)],
    ['yaml', generateYAML, (text: string) => parseYAML(text)],
  ] as const)(
    '%s writes the source spelling and reads it back as a fixed point',
    (format, write, read) => {
      const first = write(programOf(PROGRAM));
      const document = read(first) as {
        capabilities: Record<
          string,
          { input: Record<string, string>; output: Record<string, string> }
        >;
      };
      expect(document.capabilities.Lookup).toEqual({
        input: {
          tags: 'Set<String>',
          limits: 'Map<String, Int>',
          pair: '[String, Int]',
          hint: 'Option<String>?',
        },
        output: {
          found: 'Result<Map<"Python" | "Go", Tuple<String, Int>>, String>',
          notes: 'Array<Option<Int>>',
        },
      });
      const reread = parseSourceAnalysed(first, { format });
      if (!reread.ok) {
        throw new Error('parseSourceAnalysed() is expected to return Ok');
      }
      expect(reread.value.errors.map((e) => e.message)).toEqual([]);
      expect(write(reread.value.program)).toBe(first);
    }
  );
});

/** Diagnostics of one in-memory module under `strict`, no library lookups. */
function typeCheck(source: string): string[] {
  const fileName = 'generated.ts';
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    lib: ['lib.es2022.d.ts'],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => (name === fileName ? source : readFile(name));
  host.fileExists = (name) => name === fileName || ts.sys.fileExists(name);
  host.getSourceFile = (name, version, onError, create) =>
    name === fileName
      ? ts.createSourceFile(name, source, version)
      : getSourceFile(name, version, onError, create);
  const program = ts.createProgram([fileName], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}
