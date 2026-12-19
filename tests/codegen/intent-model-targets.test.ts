/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `instructions:` and `model:` through the five targets (ADR-048 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A spelling the analyzer accepts and one consumer ignores is this project's
 * signature defect. Each target is held here to what it owes the two:
 *
 *  - prompt: `instructions` is exactly `intent` — the compiled prompt is the
 *    one the runtime builds (ADR-045); `model` adds no text;
 *  - TypeScript: `intent` and `model` in the generated config;
 *  - Markdown: the purpose line and a `Model` row;
 *  - JSON and YAML: written under the canonical key (`intent`, `model`), read
 *    back, and written again unchanged — read → write → read is a fixed point.
 *
 * And the formatter keeps `instructions:` as the author wrote it.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { format } from '../../src/formatter';
import { ErrorCode } from '../../src/types';
import type * as AST from '../../src/ast';

function checked(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  return parsed.value.program;
}

function reread(text: string, format: 'json' | 'yaml'): AST.Program {
  const read = parseSource(text, { format });
  if (!read.ok) throw new Error('parseSource() is expected to return Ok');
  expect(read.value.errors).toEqual([]);
  const analysis = analyze(read.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  return read.value.program;
}

function propertyNames(program: AST.Program): string[] {
  const persona = program.statements.find(
    (statement) => statement.kind === 'PersonaDeclaration'
  ) as AST.PersonaDeclaration;
  return persona.body.members
    .filter(
      (member): member is AST.PropertyDeclaration =>
        member.kind === 'PropertyDeclaration'
    )
    .map((member) => member.name.name);
}

const INSTRUCTIONS =
  'persona P {\n  instructions: "Review patches for security defects"\n}\n';
const INTENT =
  'persona P {\n  intent: "Review patches for security defects"\n}\n';
const MODEL =
  'persona P {\n  intent: "Review patches"\n  provider: anthropic\n  model: "claude-sonnet-4-5"\n}\n';

describe('instructions: is intent in every target', () => {
  it('prompt: compiles to exactly the prompt intent: compiles to', () => {
    const prompt = generate(checked(INSTRUCTIONS), { target: 'prompt' });
    expect(prompt).toContain('Review patches for security defects');
    expect(prompt).toBe(generate(checked(INTENT), { target: 'prompt' }));
  });

  it('typescript: writes the intent key of the config', () => {
    expect(generate(checked(INSTRUCTIONS), { target: 'typescript' })).toContain(
      'intent: "Review patches for security defects",'
    );
  });

  it('markdown: documents it as the purpose', () => {
    expect(generate(checked(INSTRUCTIONS), { target: 'markdown' })).toContain(
      '**Purpose:** Review patches for security defects'
    );
  });

  it.each(['json', 'yaml'] as const)(
    '%s: written under intent, read back, written again unchanged',
    (target) => {
      const first = generate(checked(INSTRUCTIONS), { target });
      if (target === 'json') {
        const document = JSON.parse(first) as {
          personas: { P: Record<string, unknown> };
        };
        expect(document.personas.P).toEqual({
          intent: 'Review patches for security defects',
        });
      }
      const back = reread(first, target);
      expect(propertyNames(back)).toEqual(['intent']);
      expect(generate(back, { target })).toBe(first);
      // The same document an intent: persona writes: one meaning, one key.
      expect(first).toBe(generate(checked(INTENT), { target }));
    }
  );

  it('a document refuses the instructions key, naming the one it writes', () => {
    const read = parseSource('name: P\ninstructions: "x"\n', {
      format: 'yaml',
    });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_UNKNOWN_FIELD,
    ]);
    expect(read.value.errors[0]!.message).toContain('Write "intent"');
  });

  it('the formatter keeps the spelling the author wrote', () => {
    expect(format(INSTRUCTIONS)).toContain(
      'instructions: "Review patches for security defects"'
    );
  });
});

describe('model: in every target', () => {
  it('prompt: adds no text — a model is a request field, not an instruction', () => {
    const withModel = generate(checked(MODEL), { target: 'prompt' });
    const without = generate(
      checked(
        'persona P {\n  intent: "Review patches"\n  provider: anthropic\n}\n'
      ),
      { target: 'prompt' }
    );
    expect(withModel).toBe(without);
    expect(withModel).not.toContain('claude-sonnet-4-5');
  });

  it('typescript: writes the model key of the config, and a factory that takes the provider', () => {
    const typescript = generate(checked(MODEL), { target: 'typescript' });
    expect(typescript).toContain('model: "claude-sonnet-4-5",');
    // The constructor requires the provider the persona declares; the factory
    // passes it rather than calling the constructor with nothing.
    expect(typescript).toContain(
      'export function createP(provider: NonNullable<Parameters<typeof createPersona>[3]>): PPersona {'
    );
    expect(typescript).toContain('return new PPersona(provider);');
    expect(typescript).not.toContain('return new PPersona();');
  });

  // A persona with no provider of its own cannot answer without one: the
  // runtime refuses its first send. The host's provider is therefore a
  // parameter, optional — `createP()` still compiles, and is refused at its
  // first `process()` rather than at compile time, since the host may attach
  // nothing on purpose (a persona only remembered, configured, inspected).
  it('typescript: a persona with no provider takes the host provider, optionally', () => {
    const typescript = generate(checked(INTENT), { target: 'typescript' });
    expect(typescript).toContain(
      'export function createP(provider?: NonNullable<Parameters<typeof createPersona>[3]>): PPersona {'
    );
    expect(typescript).toContain(
      'constructor(provider?: NonNullable<Parameters<typeof createPersona>[3]>) {'
    );
    expect(typescript).toContain(
      "this.instance = createPersona('P', 'P', PConfig, provider);"
    );
    expect(typescript).toContain('return new PPersona(provider);');
    expect(typescript).not.toContain('return new PPersona();');
  });

  it('markdown: documents it in the settings table', () => {
    expect(generate(checked(MODEL), { target: 'markdown' })).toContain(
      '| Model | `claude-sonnet-4-5` |'
    );
  });

  it.each(['json', 'yaml'] as const)(
    '%s: written under model, read back, written again unchanged',
    (target) => {
      const first = generate(checked(MODEL), { target });
      if (target === 'json') {
        const document = JSON.parse(first) as {
          personas: { P: Record<string, unknown> };
        };
        expect(document.personas.P.model).toBe('claude-sonnet-4-5');
      }
      const back = reread(first, target);
      expect(propertyNames(back)).toEqual(['intent', 'provider', 'model']);
      expect(generate(back, { target })).toBe(first);
    }
  );

  it('a document holding a malformed id is refused by the analyzer, at the value (E_SEMANTIC_161)', () => {
    const text = 'name: P\nintent: "x"\nmodel: "has space"\n';
    const read = parseSource(text, { format: 'yaml' });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors).toEqual([]);
    const analysis = analyze(read.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_MODEL_ID_MALFORMED,
    ]);
    const span = analysis.value.errors[0]!.span!;
    expect(text.slice(span.start.offset, span.end.offset)).toBe('"has space"');
  });

  it('a document whose model is not a string is refused by the reader', () => {
    const read = parseSource('name: P\nintent: "x"\nmodel: 42\n', {
      format: 'yaml',
    });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
  });

  it('a document with tier and model is refused as the source is (E_SEMANTIC_162)', () => {
    const read = parseSource(
      'name: P\nintent: "x"\ntier: fast\nmodel: "gpt-4.1"\n',
      {
        format: 'yaml',
      }
    );
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors).toEqual([]);
    const analysis = analyze(read.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT,
    ]);
  });
});
