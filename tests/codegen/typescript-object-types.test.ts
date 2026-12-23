/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the TypeScript target writes every type it is given
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `typeToString` had no `ObjectType` case and a default that wrote `unknown`:
 * `type Notice = { body: String }` was generated as
 * `export type Notice = unknown`, and every TS consumer of the generated types
 * lost the shape without a word. A parenthesized type went the same way, a
 * generic alias lost its parameters (`export type Box = { value: T }` does not
 * compile), and an `enum` was not emitted at all, so a workflow input naming
 * it referred to a type the module never declared.
 *
 * The last test compiles what is generated with the TypeScript compiler
 * itself: a rendering that reads right and does not type-check is the same
 * defect.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import ts from 'typescript';
import type * as AST from '../../src/ast';
import { generateTypeScript } from '../../src/codegen';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** The `export type`/`export const` lines the program generates. */
function declarations(source: string): string[] {
  return generateTypeScript(programOf(source))
    .split('\n')
    .filter(
      (line) =>
        line.startsWith('export type ') ||
        line.startsWith('export const ') ||
        line.startsWith('export interface ')
    );
}

describe('TypeScript target: object types', () => {
  it('writes a simple object type alias as its shape, never unknown', () => {
    expect(declarations('type Notice = { body: String }')).toEqual([
      'export type Notice = { body: string };',
    ]);
  });

  it('writes a nested object type', () => {
    expect(
      declarations(
        'type Notice = { body: String, meta: { lang: String, size: Int } }'
      )
    ).toEqual([
      'export type Notice = { body: string; meta: { lang: string; size: number } };',
    ]);
  });

  it('writes optional, readonly and quoted fields as TypeScript spells them', () => {
    expect(
      declarations(
        'type Notice = { body: String, lang?: String, retries: Int?, readonly id: Int, "x-trace": Bool }'
      )
    ).toEqual([
      'export type Notice = { body: string; lang?: string; retries?: number; readonly id: number; "x-trace": boolean };',
    ]);
  });

  it('writes an object type inside Array<T>, T[] and a parenthesized union', () => {
    expect(
      declarations(`
        type Notices = Array<{ body: String }>
        type Batches = { id: Int }[]
        type Either = ({ ok: Bool } | String)[]
      `)
    ).toEqual([
      'export type Notices = Array<{ body: string }>;',
      'export type Batches = { id: number }[];',
      'export type Either = ({ ok: boolean } | string)[];',
    ]);
  });

  it('writes an empty object type as the empty record, not as any object', () => {
    expect(declarations('type Empty = {}')).toEqual([
      'export type Empty = Record<string, never>;',
    ]);
  });

  it('writes an object type in an interface property through the same rendering', () => {
    expect(
      declarations(
        'interface Labelled { label: { text: String, lang?: String } }'
      )
    ).toEqual(['export interface Labelled {']);
    expect(
      generateTypeScript(
        programOf(
          'interface Labelled { label: { text: String, lang?: String } }'
        )
      )
    ).toContain('  label: { text: string; lang?: string };');
  });

  it("types a workflow's execute() with its object input", () => {
    const text = generateTypeScript(
      programOf(`
        type Notice = { body: String }
        persona Writer { intent: "writes" }
        workflow Send { input: { notice: Notice, urgent: Bool? } steps: Writer }
      `)
    );
    expect(text).toContain(
      "async execute(input: { notice: Notice; urgent?: boolean }, options: NonNullable<Parameters<$PclRuntime['runWorkflow']>[2]> = {}): Promise<any> {"
    );
  });

  it('escapes a string literal type rather than closing it early', () => {
    expect(declarations(`type Quote = "it's" | "a\\"b"`)).toEqual([
      'export type Quote = "it\'s" | "a\\"b";',
    ]);
  });

  it('keeps the parameters of a generic alias', () => {
    expect(
      declarations(`
        type Box<T> = { value: T }
        type Page<A extends String, B = Array<A>> = { head: A, rest: B }
      `)
    ).toEqual([
      'export type Box<T> = { value: T };',
      'export type Page<A extends string, B = Array<A>> = { head: A; rest: B };',
    ]);
  });

  it('writes an enum as the type of its member names, and its values apart (F-U4)', () => {
    expect(
      declarations(
        'enum Channel { email, sms = "text", fax = 3, urgent = -1, on = true }'
      )
    ).toEqual([
      'export type Channel = "email" | "sms" | "fax" | "urgent" | "on";',
      'export const ChannelValues: Readonly<Record<Channel, string | number | boolean>> = { email: "email", sms: "text", fax: 3, urgent: -1, on: true };',
    ]);
  });

  it('leaves a capability shape on its own rendering: flat fields, resource types as wire types', () => {
    // A capability field is not an object type: it is the tool-schema
    // vocabulary (ADR-013 D2), rendered by `capabilityFieldType`.
    expect(
      declarations(
        'capability Fetch { input { url: Url, tags: Array<String>, mode: "a" | "b" } output { ok: Bool } }'
      )
    ).toEqual([
      'export interface FetchInput {',
      'export interface FetchOutput {',
      'export type FetchHandler = (',
    ]);
    const text = generateTypeScript(
      programOf(
        'capability Fetch { input { url: Url, tags: Array<String>, mode: "a" | "b" } output { ok: Bool } }'
      )
    );
    expect(text).toContain('  readonly url: string;');
    expect(text).toContain('  readonly tags: string[];');
    expect(text).toContain('  readonly mode: "a" | "b";');
  });

  it('generates TypeScript the TypeScript compiler accepts, and that holds the shapes', () => {
    const generated = generateTypeScript(
      programOf(`
        enum Channel { email, sms = "text", fax = 3 }
        type Notice = { body: String, meta?: { lang: String }, readonly id: Int, "x-y": Bool }
        type Box<T> = { value: T }
        type Page<A extends String, B = Array<A>> = { head: A, rest: B }
        type Notices = Array<Notice>
        type Mixed = Notice & { extra: Bool }
        type Quote = "it's" | "plain"
        type Empty = {}
      `)
    )
      .split('\n')
      // The runtime import names the published package; the shapes are what
      // is checked here.
      .filter((line) => !line.startsWith('import '))
      .join('\n');

    const probe = `${generated}
const channel: Channel = 'sms';
const sent: string | number | boolean = ChannelValues[channel];
// @ts-expect-error a member's value is not a Channel: the wire carries the name
const asValue: Channel = 'text';
const notice: Notice = { body: 'b', id: 1, 'x-y': true, meta: { lang: 'fr' } };
const boxed: Box<number> = { value: 3 };
const page: Page<'a'> = { head: 'a', rest: ['a'] };
const notices: Notices = [notice];
const mixed: Mixed = { ...notice, extra: true };
const quote: Quote = "it's";
const empty: Empty = {};
// @ts-expect-error a Notice has a body
const missing: Notice = { id: 1, 'x-y': true };
// @ts-expect-error "voice" is not a Channel
const wrong: Channel = 'voice';
export { channel, sent, asValue, boxed, page, notices, mixed, quote, empty, missing, wrong };
`;
    expect(typeCheck(probe)).toEqual([]);
    // A whole TypeScript program is compiled: seconds, not the default 5 s.
  }, 60_000);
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
