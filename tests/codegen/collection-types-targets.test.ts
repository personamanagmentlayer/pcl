/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `Map`, `Set`, `Tuple`, `Option`, `Result` in every target (ADR-072 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * TypeScript and JavaScript emit what each name's expansion is — never the
 * global `Map` or `Set` of JavaScript, which `Map<String, Int>` written as is
 * would name, and which a JSON value cannot be. JSON, YAML and Markdown keep
 * the spelling the author wrote, and a document re-reads to the same program.
 * The TypeScript is compiled here by `tsc`, under `strict`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import ts from 'typescript';
import type * as AST from '../../src/ast';
import {
  generateJavaScript,
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const SOURCE = `type Counts = Map<String, Int>
type ByLang = Map<"python" | "go", Int>
type Tags = Set<String>
type Pair = Tuple<String, Int>
type MaybeName = Option<String>
type Outcome = Result<Int, String>
type Bag = { counts: Counts, tags: Tags, pair: Pair, name: MaybeName, out: Outcome, langs: ByLang }

persona Agent {
  intent: "answer"
}

workflow W {
  input: Bag
  steps: Agent
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  return parsed.value.program;
}

/** The `type X = …` lines a TypeScript or JavaScript module declares. */
function typeLines(text: string): string[] {
  return text
    .split('\n')
    .filter(
      (line) =>
        /^(export type |\/\*\* @typedef )(Counts|ByLang|Tags|Pair|MaybeName|Outcome)\b/.test(
          line
        ) ||
        /@typedef \{.*\} (Counts|ByLang|Tags|Pair|MaybeName|Outcome) \*\//.test(
          line
        )
    );
}

describe('TypeScript', () => {
  const generated = generateTypeScript(programOf(SOURCE));

  it('emits each expansion, never a JavaScript global', () => {
    expect(typeLines(generated)).toEqual([
      'export type Counts = Record<string, number>;',
      'export type ByLang = Partial<Record<"python" | "go", number>>;',
      'export type Tags = Array<string>;',
      'export type Pair = [string, number];',
      'export type MaybeName = (string | null);',
      'export type Outcome = ({ ok: true; value: number } | { ok: false; error: string });',
    ]);
    expect(generated).not.toMatch(/\bMap<string/);
    expect(generated).not.toMatch(/\bSet<string/);
  });

  it('compiles under strict, and the types hold the values each admits', () => {
    // The types alone: the persona and workflow classes import the runtime,
    // whose package this in-memory compilation does not resolve.
    const declarations = generateTypeScript(
      programOf(SOURCE.slice(0, SOURCE.indexOf('persona Agent')))
    )
      .split('\n')
      .filter((line) => !line.startsWith('import '))
      .join('\n');
    const probe = `${declarations}
const counts: Counts = { a: 1 };
const byLang: ByLang = { python: 1 };
// @ts-expect-error rust is not a key
const wrongKey: ByLang = { rust: 1 };
const tags: Tags = ['a', 'b'];
// @ts-expect-error a Set arrives as JSON: an array, never a JavaScript Set
const jsSet: Tags = new Set(['a']);
const pair: Pair = ['a', 1];
// @ts-expect-error a pair is two positions, in order
const wrongPair: Pair = [1, 'a'];
const none: MaybeName = null;
const ok: Outcome = { ok: true, value: 1 };
const failed: Outcome = { ok: false, error: 'no' };
// @ts-expect-error a failed Result carries an error, not a value
const mixed: Outcome = { ok: false, value: 1 };
export { counts, byLang, wrongKey, tags, jsSet, pair, wrongPair, none, ok, failed, mixed };
`;
    expect(typeCheck(probe)).toEqual([]);
    // A whole TypeScript program is compiled: seconds, not the default 5 s.
  }, 60_000);
});

describe('JavaScript', () => {
  it('writes the same expansions as JSDoc typedefs', () => {
    const generated = generateJavaScript(programOf(SOURCE));
    expect(generated).toContain(
      '/** @typedef {Record<string, number>} Counts */'
    );
    expect(generated).toContain(
      '/** @typedef {Partial<Record<"python" | "go", number>>} ByLang */'
    );
    expect(generated).toContain('/** @typedef {Array<string>} Tags */');
    expect(generated).toContain('/** @typedef {[string, number]} Pair */');
    expect(generated).toContain('/** @typedef {(string | null)} MaybeName */');
    expect(generated).toContain(
      '/** @typedef {({ ok: true; value: number } | { ok: false; error: string })} Outcome */'
    );
  });
});

describe.each([
  ['json', generateJSON],
  ['yaml', generateYAML],
] as const)('%s', (format, write) => {
  const written = write(programOf(SOURCE));

  it('keeps the spelling the author wrote', () => {
    for (const spelling of [
      'Map<String, Int>',
      'Map<"python" | "go", Int>',
      'Set<String>',
      'Tuple<String, Int>',
      'Option<String>',
      'Result<Int, String>',
    ]) {
      // A JSON string escapes the quotes of a literal key; the text is the same.
      const escaped = JSON.stringify(spelling).slice(1, -1);
      expect(
        written.includes(spelling) || written.includes(escaped),
        spelling
      ).toBe(true);
    }
  });

  it('re-reads to a program that writes the same document: a fixed point', () => {
    const reread = parseSource(written, { format });
    if (!reread.ok) throw new Error('the document is expected to re-read');
    expect(reread.value.errors.map((e) => e.message)).toEqual([]);
    const analysis = analyze(reread.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors).toEqual([]);
    expect(write(reread.value.program)).toBe(written);
  });
});

describe('Markdown', () => {
  it('documents each type as written', () => {
    const markdown = generateMarkdown(programOf(SOURCE));
    for (const line of [
      'type Counts = Map<String, Int>',
      'type ByLang = Map<"python" | "go", Int>',
      'type Tags = Set<String>',
      'type Pair = Tuple<String, Int>',
      'type MaybeName = Option<String>',
      'type Outcome = Result<Int, String>',
    ]) {
      expect(markdown).toContain(line);
    }
  });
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
