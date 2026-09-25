/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The document front end's threat model (ADR-006 D7)
 *
 * The Security Analyst approved D7 on one condition: that "unknown keys are
 * refused", "no custom tags" and the rest ship as tests rather than as
 * sentences in an ADR. This file is that condition. Every row of the D7 table
 * has an assertion here, and a file read by PCL is a file that may be hostile.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ALIASES_SUPPORTED,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_DEPTH,
  parseSource,
  readDocument,
} from '../../src/loader';
import { ErrorCode, type PCLError } from '../../src/types';

function errorsOf(source: string, file = 'a.yaml'): readonly PCLError[] {
  const result = parseSource(source, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  return result.value.errors;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

// ═══════════════════════════════════════════════════════════════════════════════
//                        ANCHORS AND ALIASES — REFUSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('anchors and aliases', () => {
  it('are not supported at all, which is stronger than bounding them', () => {
    expect(ALIASES_SUPPORTED).toBe(false);
  });

  it('refuses an alias with a message that says what to do instead', () => {
    const errors = errorsOf(
      ['name: A', 'intent: &i "x"', 'tags: *i'].join('\n')
    );

    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
    expect(headlines(errors).join(' ')).toContain(
      'Anchors and aliases are not supported'
    );
  });

  it('refuses the billion-laughs shape instead of expanding it', () => {
    // The classic amplification: each level references the one below it. The
    // reader never expands an alias, so the growth cannot begin.
    const bomb = [
      'name: A',
      'intent: "x"',
      'a: &a ["x", "x", "x", "x", "x", "x", "x", "x", "x"]',
      'b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]',
      'c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]',
      'tags: [*c, *c, *c, *c, *c, *c, *c, *c, *c]',
    ].join('\n');

    const started = Date.now();
    const errors = errorsOf(bomb);

    expect(errors.length).toBeGreaterThan(0);
    // Not a performance assertion dressed up as a security one: the point is
    // that it returns at all, promptly, with a diagnostic.
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              CUSTOM TAGS — REFUSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('custom tags', () => {
  it('refuses a document naming a type for the reader to construct', () => {
    const errors = errorsOf(
      ['name: A', 'intent: "x"', 'tags: !!python/object:os.system []'].join(
        '\n'
      )
    );

    expect(errors.length).toBeGreaterThan(0);
    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
  });

  it('refuses an unresolved tag rather than carrying it as a string', () => {
    const errors = errorsOf(['name: A', 'intent: !custom "x"'].join('\n'));
    expect(errors.length).toBeGreaterThan(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      PROTOTYPE-POLLUTING KEYS — REFUSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('prototype pollution', () => {
  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses "%s" as a key',
    (key) => {
      const errors = errorsOf(
        ['name: A', 'intent: "x"', `${key}: { polluted: true }`].join('\n')
      );

      expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
      expect(headlines(errors).join(' ')).toContain(
        `"${key}" cannot be used as a key`
      );
    }
  );

  it('refuses one nested inside a section too', () => {
    const errors = errorsOf(
      [
        'schema: "aral.persona.v1"',
        'metadata: { name: "A", id: "x", version: "1.0.0" }',
        'intent: "x"',
        'tools: { __proto__: { polluted: true } }',
      ].join('\n')
    );

    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
  });

  it('leaves Object.prototype untouched after reading a hostile document', () => {
    errorsOf(
      ['name: A', 'intent: "x"', '__proto__: { polluted: true }'].join('\n')
    );

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              BOUNDS
// ═══════════════════════════════════════════════════════════════════════════════

describe('size and depth are bounded', () => {
  it('refuses a document past the size bound without reading it', () => {
    const huge = `name: A\nintent: "${'x'.repeat(MAX_DOCUMENT_BYTES)}"\n`;
    const errors = errorsOf(huge);

    expect(codes(errors)).toEqual([ErrorCode.PARSE_DOCUMENT_TOO_LARGE]);
  });

  it('refuses nesting past the depth bound with a diagnostic, not a crash', () => {
    // A stack overflow is not a diagnostic: it takes the process with it.
    let nested = 'deep';
    for (let i = 0; i < MAX_DOCUMENT_DEPTH + 10; i++) {
      nested = `{ k: ${nested} }`;
    }
    const errors = errorsOf(
      [
        'schema: "aral.persona.v1"',
        'metadata: { name: "A" }',
        `audit: ${nested}`,
      ].join('\n')
    );

    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_TOO_DEEP);
  });

  it('accepts the depth the standard template actually reaches', () => {
    // `governance.lifecycle.transitions[].requires[]` is 6 deep; a bound that
    // refused real manifests would be a bug, not a mitigation.
    const errors = errorsOf(
      [
        'schema: "aral.persona.v1"',
        'metadata: { id: "x", name: "A", version: "1.0.0" }',
        'intent: "x"',
        'governance:',
        '  lifecycle:',
        '    transitions:',
        '      - from: "draft"',
        '        to: "review"',
        '        requires: ["schema_validation"]',
      ].join('\n')
    );

    expect(errors).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              AMBIGUITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('a document never means two things', () => {
  it('refuses a duplicate key rather than keeping one of them', () => {
    const errors = errorsOf(
      ['name: A', 'intent: "first"', 'intent: "second"'].join('\n')
    );

    // Two layers can catch this — the YAML parser's own uniqueness rule, and
    // the reader's check for the paths that reach it. The property under test
    // is the refusal and its position, not which layer spoke.
    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
    expect(errors[0].span?.start.line).toBe(3);
  });

  it('refuses a duplicate key in JSON, which JSON.parse would silently resolve', () => {
    // `JSON.parse('{"a":1,"a":2}')` keeps the last and says nothing. A persona
    // whose intent depends on which duplicate won is a persona nobody reviewed.
    const errors = errorsOf(
      '{ "name": "A", "intent": "first", "intent": "second" }',
      'a.json'
    );

    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
  });

  it('refuses a top level that is not a mapping', () => {
    const errors = errorsOf('- just\n- a\n- list\n');

    expect(codes(errors)).toEqual([ErrorCode.PARSE_DOCUMENT_INVALID]);
    expect(headlines(errors)[0]).toContain(
      'must be a mapping at the top level'
    );
  });

  it('refuses a non-string key', () => {
    const errors = errorsOf(['name: A', 'intent: "x"', '1: two'].join('\n'));
    expect(codes(errors)).toContain(ErrorCode.PARSE_DOCUMENT_INVALID);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE READER ITSELF
// ═══════════════════════════════════════════════════════════════════════════════

describe('readDocument', () => {
  it('returns errors rather than throwing, so they reach the usual channel', () => {
    expect(() => readDocument(': : :', 'yaml')).not.toThrow();
    expect(readDocument(': : :', 'yaml').errors.length).toBeGreaterThan(0);
  });

  it('reads an empty document as an empty mapping, not a failure', () => {
    const result = readDocument('', 'yaml');
    expect(result.errors).toEqual([]);
    expect(result.root?.entries).toEqual([]);
  });
});
