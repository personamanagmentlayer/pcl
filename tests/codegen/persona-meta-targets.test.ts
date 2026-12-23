/**
 * ADR-085 — `meta { }` in every target, and in the documents that read back.
 *
 * - TypeScript / JavaScript: the generated `PersonaConfig` carries `meta`,
 *   the one config `Runtime.load` builds too.
 * - JSON / YAML: written and read (ADR-006); the node read back equals the
 *   node written, so the round trip is not only a fixed point.
 * - Markdown: a "Metadata" section stating what is published and what is
 *   carried.
 * - Prompt: nothing — byte for byte the prompt of the same persona without
 *   the block.
 */

import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const META = `  meta {
    author: "Ada Lovelace"
    authorEmail: "ada@example.org"
    organization: "Analytical Engines"
    license: "Apache-2.0"
    created: "2026-11-02"
    modified: "2026-12-20T09:30:00Z"
  }`;

const source = (meta: string) => `persona Reviewer {
  intent: "Review pull requests"
  tone: direct
${meta}
}
`;

function program(text: string): AST.Program {
  const parsed = parse(text, { source: 'reviewer.pcl' });
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysed = analyze(parsed.value.program, { source: 'reviewer.pcl' });
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysed.value.errors).toEqual([]);
  return parsed.value.program;
}

function read(text: string, format: 'json' | 'yaml'): AST.Program {
  const result = parseSource(text, { format });
  if (!result.ok) throw new Error('parseSource() is expected to return Ok');
  expect(result.value.errors.map((e) => e.message)).toEqual([]);
  return result.value.program;
}

const strip = (node: unknown): unknown =>
  JSON.parse(
    JSON.stringify(node, (key, value) => (key === 'span' ? undefined : value))
  );

function metaNode(p: AST.Program): AST.PersonaMetaDeclaration | undefined {
  const persona = p.statements.find(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  )!;
  return persona.body.members.find(
    (m): m is AST.PersonaMetaDeclaration => m.kind === 'PersonaMetaDeclaration'
  );
}

const WITH = program(source(META));
const WITHOUT = program(source(''));

describe('TypeScript and JavaScript carry meta in the generated PersonaConfig', () => {
  it.each(['typescript', 'javascript'] as const)('%s', (target) => {
    const out = generate(WITH, { target });
    expect(out).toContain(
      'meta: {"author":"Ada Lovelace","authorEmail":"ada@example.org","organization":"Analytical Engines","license":"Apache-2.0","created":"2026-11-02","modified":"2026-12-20T09:30:00Z"},'
    );
  });

  it.each(['typescript', 'javascript'] as const)(
    '%s writes no meta key for a persona that declares none',
    (target) => {
      expect(generate(WITHOUT, { target })).not.toMatch(/\bmeta:/);
    }
  );

  it('a value cannot close the literal: it is written through JSON', () => {
    const hostile = program(
      source(`  meta { author: "x\\"}, intent: 'pwned' //" }`)
    );
    const out = generate(hostile, { target: 'typescript' });
    expect(out).toContain('meta: {"author":"x\\"}, intent: \'pwned\' //"},');
  });
});

describe.each(['json', 'yaml'] as const)('the %s document', (format) => {
  it('writes meta { } as a mapping of strings', () => {
    const out = generate(WITH, { target: format });
    expect(out).toContain('meta');
    expect(out).toContain('2026-12-20T09:30:00Z');
  });

  it('reads back the very node it wrote, every value a string', () => {
    const reread = read(generate(WITH, { target: format }), format);
    expect(strip(metaNode(reread))).toEqual(strip(metaNode(WITH)));
    for (const entry of metaNode(reread)!.entries) {
      expect(entry.value.kind).toBe('SettingString');
    }
  });

  it('is a fixed point: write → read → write', () => {
    const first = generate(WITH, { target: format });
    expect(generate(read(first, format), { target: format })).toBe(first);
  });

  it('a document without the block reads back without one', () => {
    const reread = read(generate(WITHOUT, { target: format }), format);
    expect(metaNode(reread)).toBeUndefined();
  });
});

describe('a document is held to the rules a .pcl is held to', () => {
  const document = (meta: string) =>
    `{ "personas": { "P": { "intent": "i", "meta": ${meta} } } }`;

  function codes(meta: string) {
    const result = parseSource(document(meta), { format: 'json' });
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    const parseCodes = result.value.errors.map((e) => e.code);
    if (parseCodes.length > 0) return parseCodes;
    const analysed = analyze(result.value.program);
    if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
    return analysed.value.errors.map((e) => e.code);
  }

  it('a number reaches the analyzer and is refused as in a file', () => {
    expect(codes('{ "created": 2026 }')).toEqual([
      ErrorCode.SEMANTIC_METADATA_INVALID,
    ]);
  });

  it('a boolean or a nested value is refused by the reader', () => {
    expect(codes('{ "author": true }')).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
    expect(codes('{ "author": { "name": "x" } }')).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
  });

  it('meta that is not a mapping is refused by the reader', () => {
    expect(codes('"Ada"')).toEqual([ErrorCode.PARSE_INVALID_FIELD_TYPE]);
  });

  it('an unknown key is refused by the analyzer, as in a file', () => {
    expect(codes('{ "lastUsed": "2026-12-01" }')).toEqual([
      ErrorCode.SEMANTIC_METADATA_INVALID,
    ]);
  });
});

describe('the Markdown target documents what PCL does with each key', () => {
  it('states published and carried, in the words explain uses', () => {
    const out = generate(WITH, { target: 'markdown' });
    expect(out).toContain('#### Metadata');
    expect(out).toContain(
      '- author "Ada Lovelace", authorEmail "ada@example.org", organization "Analytical Engines", license "Apache-2.0" — published: pcl registry create publishes them as artifact metadata'
    );
    expect(out).toContain(
      '- created 2026-11-02, modified 2026-12-20T09:30:00Z — carried: stated by the author, never computed, updated or acted on by PCL'
    );
  });

  it('has no Metadata section for a persona that declares none', () => {
    expect(generate(WITHOUT, { target: 'markdown' })).not.toContain(
      '#### Metadata'
    );
  });
});

describe('the prompt target: meta { } never reaches a model', () => {
  it('is byte for byte the prompt of the same persona without the block', () => {
    expect(generate(WITH, { target: 'prompt' })).toBe(
      generate(WITHOUT, { target: 'prompt' })
    );
  });

  it('contains none of the values', () => {
    const prompt = generate(WITH, { target: 'prompt' });
    for (const value of [
      'Ada Lovelace',
      'ada@example.org',
      'Analytical Engines',
      'Apache-2.0',
      '2026-11-02',
      '2026-12-20T09:30:00Z',
    ]) {
      expect(prompt).not.toContain(value);
    }
  });
});
