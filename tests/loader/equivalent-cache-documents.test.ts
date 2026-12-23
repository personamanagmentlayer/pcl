/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `cache: equivalent(…)` survives a document (ADR-067 D8, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Found by the language review of 2026-12-18: the document reader read every
 * named argument's strings as words or durations, so `ignore: ["5m"]` came
 * back a duration and `["sum up"]` a word no `.pcl` could have written. The
 * declared vocabularies are strings, word for word, in every target.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { stringify as stringifyYAML } from 'yaml';
import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { readSessionSettings } from '../../src/compose/session-settings';
import { parseSource, personaToDocument } from '../../src/loader';
import { parse } from '../../src/parser';

const SOURCE = `persona Helpdesk {
  intent: "answer the helpdesk"
  cache: equivalent(ttl: 10m, fold: [case, space, politeness], ignore: ["the", "5m", "1d"], synonyms: [["summarize", "sum up"], ["e-mail", "email"]])
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function reread(document: string, file: string): AST.Program {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  expect(result.value.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([]);
  return result.value.program;
}

const cacheOf = (program: AST.Program) => {
  const persona = program.statements.find(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  )!;
  return readSessionSettings(persona.body.members).cache;
};

/** Positions differ between two texts; the settings must not. */
const withoutSpans = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (key, v) => (key === 'span' ? undefined : v))
  );

describe('cache: equivalent(…) in a document', () => {
  const program = programOf(SOURCE);
  const declared = cacheOf(program);

  it('is read from the .pcl as declared', () => {
    expect(declared).toMatchObject({
      mode: 'equivalent',
      ttlMs: 600_000,
      equivalence: {
        fold: ['case', 'space', 'politeness'],
        ignore: ['the', '5m', '1d'],
        synonyms: [
          ['summarize', 'sum up'],
          ['e-mail', 'email'],
        ],
      },
    });
  });

  it.each([
    ['JSON', generateJSON, 'helpdesk.json'],
    ['YAML', generateYAML, 'helpdesk.yaml'],
  ] as const)(
    'a %s program re-reads to the same settings — "5m", "1d" and "sum up" stay strings',
    (_label, emit, file) => {
      const back = cacheOf(reread(emit(program), file));
      expect(withoutSpans(back)).toEqual(withoutSpans(declared));
    }
  );

  const persona = program.statements.find(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  )!;
  const FORMATS: [string, (doc: unknown) => string][] = [
    ['helpdesk.yaml', (doc) => stringifyYAML(doc)],
    ['helpdesk.json', (doc) => JSON.stringify(doc, null, 2)],
    ['helpdesk.md', (doc) => `---\n${stringifyYAML(doc)}---\n`],
  ];

  it.each(FORMATS)(
    'a persona document %s re-reads to the same settings, and writing it again is a fixed point',
    (file, write) => {
      const first = write(personaToDocument(persona));
      const back = reread(first, file);
      expect(withoutSpans(cacheOf(back))).toEqual(withoutSpans(declared));
      const again = back.statements.find(
        (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
      )!;
      expect(write(personaToDocument(again))).toBe(first);
    }
  );
});
