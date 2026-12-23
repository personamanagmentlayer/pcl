/**
 * `retrieval { }` at compile time (ADR-066 D6): the block read once, its
 * source resolved as the runtime resolves it, its shape and the effective
 * tool policy checked — every refusal E_SEMANTIC_190 at the place written,
 * and the block refused in any body but a persona's.
 */

import { compile } from '../../src';
import { generateJSON, generateYAML } from '../../src/codegen';
import type * as AST from '../../src/ast';
import { createRuntime } from '../../src/runtime';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

const SOURCE = `capability searchDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}
`;

function errors(text: string): { code: string; message: string }[] {
  const compiled = compile(text);
  if (compiled.ok) return [];
  return compiled.error.map((error) => ({
    code: error.code,
    message: error.message,
  }));
}

/** The program `text` parses to; a parse error fails the test. */
function programOf(text: string): AST.Program {
  const parsed = parseAnalysed(text);
  if (!parsed.ok) throw new Error('parse failed');
  return parsed.value.program;
}

const codes = (text: string) => errors(text).map((error) => error.code);

/** A document read back into the program the grammar produces. */
function readSourceProgram(text: string, format: 'yaml' | 'json'): AST.Program {
  const read = parseSourceAnalysed(text, { file: `doc.${format}` });
  if (!read.ok || read.value.errors.length > 0) {
    throw new Error(`document did not read: ${format}`);
  }
  return read.value.program;
}

describe('a well-formed retrieval compiles', () => {
  it('with every key', () => {
    expect(
      errors(`${SOURCE}persona A {
  intent: "x"
  retrieval { source: searchDocs  limit: 20  timeout: 60s }
}`)
    ).toEqual([]);
  });

  it('with defaults, and an optional limit', () => {
    expect(
      errors(`capability searchDocs {
  input { query: String, limit: Int? }
  output { passages: Array<{ text: String }> }
}
persona A { intent: "x"  retrieval { source: searchDocs } }`)
    ).toEqual([]);
  });

  it('with a source whose extra field is bound to a persona parameter (N1)', () => {
    expect(
      errors(`enum Tenant { Acme = "acme", Globex = "globex" }
persona A {
  param customer: Tenant
  intent: "x"
  fn searchDocs(query: String, limit: Int, tenant: Tenant = customer) -> {
    passages: Array<{ text: String, source?: String }>
  }
  retrieval { source: searchDocs }
}`).filter((e) => e.code !== 'E_SEMANTIC_061')
    ).toEqual([]);
  });

  it('inherited by a child', () => {
    expect(
      errors(`${SOURCE}persona A { intent: "x"  retrieval { source: searchDocs } }
persona B extends A { intent: "y" }`)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_190', () => {
  it.each([
    ['an unknown key', 'retrieval { source: searchDocs  topk: 3 }'],
    ['limit 0', 'retrieval { source: searchDocs  limit: 0 }'],
    ['limit 21', 'retrieval { source: searchDocs  limit: 21 }'],
    ['a fractional limit', 'retrieval { source: searchDocs  limit: 2.5 }'],
    ['a timeout under 1s', 'retrieval { source: searchDocs  timeout: 500ms }'],
    ['a timeout over 60s', 'retrieval { source: searchDocs  timeout: 2m }'],
    ['no source', 'retrieval { limit: 3 }'],
    ['a string source', 'retrieval { source: "searchDocs" }'],
    ['an undeclared source', 'retrieval { source: nothing }'],
    ['a key twice', 'retrieval { source: searchDocs  limit: 2  limit: 3 }'],
  ])('refuses %s', (_, block) => {
    expect(codes(`${SOURCE}persona A { intent: "x"  ${block} }`)).toEqual([
      'E_SEMANTIC_190',
    ]);
  });

  it('refuses two blocks', () => {
    expect(
      codes(`${SOURCE}persona A {
  intent: "x"
  retrieval { source: searchDocs }
  retrieval { source: searchDocs }
}`)
    ).toEqual(['E_SEMANTIC_190']);
  });

  it.each([
    [
      'no query',
      '{ limit: Int }',
      '{ passages: Array<{ text: String }> }',
      'query: String',
    ],
    [
      'an optional query',
      '{ query: String?, limit: Int }',
      '{ passages: Array<{ text: String }> }',
      'query: String',
    ],
    [
      'no limit',
      '{ query: String }',
      '{ passages: Array<{ text: String }> }',
      'limit: Int',
    ],
    [
      'a field nothing fills',
      '{ query: String, limit: Int, region: String }',
      '{ passages: Array<{ text: String }> }',
      '"region"',
    ],
    [
      'another output',
      '{ query: String, limit: Int }',
      '{ results: Array<String> }',
      'it is { results: Array<String> }',
    ],
    [
      'a passage with an extra field',
      '{ query: String, limit: Int }',
      '{ passages: Array<{ text: String, score: Float }> }',
      'passages',
    ],
    [
      'a required source',
      '{ query: String, limit: Int }',
      '{ passages: Array<{ text: String, source: String }> }',
      'passages',
    ],
  ])('refuses a source with %s', (_, input, output, words) => {
    const found = errors(`capability searchDocs {
  input ${input}
  output ${output}
}
persona A { intent: "x"  retrieval { source: searchDocs } }`);
    expect(found.map((e) => e.code)).toEqual(['E_SEMANTIC_190']);
    expect(found[0]!.message).toContain(words);
  });

  it('refuses a source the tool policy does not permit', () => {
    expect(
      codes(`${SOURCE}persona A {
  intent: "x"
  tools: { allowlist: [{ id: "other", purpose: "x" }] }
  retrieval { source: searchDocs }
}`)
    ).toEqual(['E_SEMANTIC_190']);
  });

  it('refuses an inherited retrieval a child’s narrower policy does not permit', () => {
    const found =
      errors(`${SOURCE}persona A { intent: "x"  retrieval { source: searchDocs } }
persona B extends A {
  intent: "y"
  tools: { denylist: ["searchDocs"] }
}`);
    expect(found.map((e) => e.code)).toEqual(['E_SEMANTIC_190']);
    expect(found[0]!.message).toContain('inherits retrieval');
  });

  it.each([
    [
      'a team',
      'persona P { intent: "x" }\nteam T { members: [P]  retrieval { source: searchDocs } }',
    ],
    [
      'a workflow',
      'persona P { intent: "x" }\nworkflow W { retrieval { source: searchDocs }\n  steps: P\n}',
    ],
    [
      'a skill',
      'skill S { instructions: "i"  retrieval { source: searchDocs } }',
    ],
    ['an interface', 'interface I { retrieval { source: searchDocs } }'],
    [
      'a router',
      'persona P { intent: "x" }\nrouter R { retrieval { source: searchDocs }  fallback: P }',
    ],
    ['a module', 'module M { retrieval { source: searchDocs } }'],
    ['the top of a file', 'retrieval { source: searchDocs }'],
  ])('refuses the block in %s', (_, body) => {
    const parsed = parseAnalysed(`${SOURCE}${body}`);
    const all = parsed.ok ? parsed.value.errors : parsed.error;
    expect(all.map((error) => error.code)).toEqual(['E_SEMANTIC_190']);
  });

  it('refuses retrieval: as a property, with the block as the fix (E_SEMANTIC_138)', () => {
    const found = errors(
      `${SOURCE}persona A { intent: "x"  retrieval: searchDocs }`
    );
    expect(found.map((e) => e.code)).toEqual(['E_SEMANTIC_138']);
    expect(found[0]!.message).toContain('retrieval { source: searchDocs');
  });
});

describe('what the block decides elsewhere', () => {
  it('lets approval gate a retrieval source, at compile time and at load (ADR-031)', () => {
    const text = `${SOURCE}persona A {
  intent: "x"
  retrieval { source: searchDocs }
  approval { capability searchDocs within 5m role("ops") }
}`;
    expect(errors(text)).toEqual([]);
    const runtime = createRuntime({
      capabilities: new Map([['searchDocs', async () => ({ passages: [] })]]),
      approvals: { decide: async () => ({ decision: 'approved' }) } as never,
    });
    expect(() => runtime.load(programOf(text))).not.toThrow();
  });

  it('refuses a retrieval on a persona that only decides (ADR-038 G2)', () => {
    const found = errors(`${SOURCE}persona Judge {
  intent: "decide"
  retrieval { source: searchDocs }
}
capability deploy {
  input { target: String }
  output { ok: Bool }
}
persona Ops {
  intent: "ship"
  capabilities: [deploy]
  approval { capability deploy within 5m agent(Judge) }
}`);
    expect(found.map((e) => e.message).join('\n')).toContain(
      'retrieval { } — it sends each request to a capability'
    );
  });

  it('is written and read back by the documents, to a fixed point (ADR-006)', () => {
    const text = `${SOURCE}persona A {
  intent: "x"
  retrieval { source: searchDocs  limit: 3  timeout: 5s }
}`;
    const program = programOf(text);
    for (const [format, write] of [
      ['yaml', generateYAML],
      ['json', generateJSON],
    ] as const) {
      const first = write(program);
      expect(first).toContain('retrieval');
      expect(first).toContain('timeout');
      const reread = readSourceProgram(first, format);
      expect(write(reread)).toBe(first);
    }
  });
});
