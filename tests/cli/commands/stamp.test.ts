/**
 * `pcl stamp` (ADR-085 D8) — the one path that writes `meta { modified }`,
 * and only when the author runs it.
 *
 * Each rewrite is asserted as the exact text written: only the literal, the
 * entry or the block changes, every other byte stays. A stamp that would not
 * compile, or that has nothing unambiguous to stamp, leaves the file as it
 * was — bytes compared.
 */

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../../../src/parser';
import { analyze } from '../../../src/semantic';
import type * as AST from '../../../src/ast';
import { stampCommand, stampSource } from '../../../src/cli/commands/stamp';

function persona(source: string, name = 'P'): AST.PersonaDeclaration {
  const parsed = parse(source, { source: 's.pcl' });
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program.statements.find(
    (s): s is AST.PersonaDeclaration =>
      s.kind === 'PersonaDeclaration' && s.id.name === name
  )!;
}

const stamp = (source: string, date = '2026-12-20', name = 'P') =>
  stampSource(source, persona(source, name), date);

function compilesClean(source: string): void {
  const parsed = parse(source, { source: 's.pcl' });
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysed = analyze(parsed.value.program, { source: 's.pcl' });
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysed.value.errors).toEqual([]);
}

describe('stampSource — the text written', () => {
  it('replaces the modified literal, and nothing else', () => {
    const source =
      'persona P {\n  intent: "i"\n  meta {\n    created: "2026-01-01"\n    modified: "2026-02-01"\n  }\n}\n';
    expect(stamp(source)).toBe(source.replace('"2026-02-01"', '"2026-12-20"'));
  });

  it('adds the entry at the indentation of the block’s entries', () => {
    const source =
      'persona P {\n  intent: "i"\n  meta {\n    author: "Ada"\n  }\n}\n';
    const out = stamp(source);
    expect(out).toBe(
      'persona P {\n  intent: "i"\n  meta {\n    author: "Ada"\n    modified: "2026-12-20"\n  }\n}\n'
    );
    compilesClean(out);
  });

  it('adds the entry inside a block written on one line', () => {
    const source = 'persona P {\n  intent: "i"\n  meta { author: "Ada" }\n}\n';
    const out = stamp(source);
    expect(out).toBe(
      'persona P {\n  intent: "i"\n  meta { author: "Ada" modified: "2026-12-20" }\n}\n'
    );
    compilesClean(out);
  });

  it('adds a block at the indentation of the persona’s members, never a created date', () => {
    const source = 'persona P {\n    intent: "i"\n}\n';
    const out = stamp(source);
    expect(out).toBe(
      'persona P {\n    intent: "i"\n    meta {\n      modified: "2026-12-20"\n    }\n}\n'
    );
    expect(out).not.toContain('created');
    compilesClean(out);
  });

  it('adds a block inside a persona written on one line', () => {
    const source = 'persona P { intent: "i" }\n';
    const out = stamp(source);
    expect(out).toBe(
      'persona P { intent: "i" meta { modified: "2026-12-20" } }\n'
    );
    compilesClean(out);
  });

  it('keeps CRLF line endings', () => {
    const source = 'persona P {\r\n  intent: "i"\r\n}\r\n';
    const out = stamp(source);
    expect(out).toBe(
      'persona P {\r\n  intent: "i"\r\n  meta {\r\n    modified: "2026-12-20"\r\n  }\r\n}\r\n'
    );
    expect(out.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('edits at the right place after non-ASCII text', () => {
    const source =
      'persona P {\n  intent: "Révise le code — «vite» 🚀"\n  meta { modified: "2026-01-01" }\n}\n';
    expect(stamp(source)).toBe(source.replace('"2026-01-01"', '"2026-12-20"'));
  });

  it('stamps only the persona named, in a file of several', () => {
    const source =
      'persona A {\n  intent: "a"\n  meta { modified: "2026-01-01" }\n}\npersona B {\n  intent: "b"\n  meta { modified: "2026-01-01" }\n}\n';
    const out = stamp(source, '2026-12-20', 'B');
    expect(out).toBe(
      'persona A {\n  intent: "a"\n  meta { modified: "2026-01-01" }\n}\npersona B {\n  intent: "b"\n  meta { modified: "2026-12-20" }\n}\n'
    );
  });

  it('writes a date-time as given', () => {
    const source = 'persona P { intent: "i" }\n';
    expect(stamp(source, '2026-12-20T09:30:00Z')).toContain(
      'modified: "2026-12-20T09:30:00Z"'
    );
  });
});

describe('stampCommand — what reaches the disk', () => {
  let dir: string;
  let logs: string[];
  let errors: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-stamp-'));
    logs = [];
    errors = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      logs.push(String(m));
    });
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fileWith = (text: string, name = 'p.pcl') => {
    const file = join(dir, name);
    writeFileSync(file, text);
    return file;
  };

  it('writes the given date and says so', () => {
    const file = fileWith('persona P {\n  intent: "i"\n}\n');
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(
      'persona P {\n  intent: "i"\n  meta {\n    modified: "2026-12-20"\n  }\n}\n'
    );
    expect(logs.join('\n')).toContain(
      '✓ P: meta { modified: "2026-12-20" } in p.pcl'
    );
    // No temporary file is left beside it.
    expect(readdirSync(dir)).toEqual(['p.pcl']);
  });

  it('writes today in UTC when no date is given', () => {
    const file = fileWith('persona P { intent: "i" }\n');
    const today = new Date().toISOString().slice(0, 10);
    expect(stampCommand(file, {})).toBe(0);
    const written = readFileSync(file, 'utf8');
    // A run across midnight UTC may see the next day; both are today’s stamp.
    const tomorrow = new Date(Date.now() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect([
      `persona P { intent: "i" meta { modified: "${today}" } }\n`,
      `persona P { intent: "i" meta { modified: "${tomorrow}" } }\n`,
    ]).toContain(written);
  });

  it.each([
    ['a date that is not RFC 3339', '20/12/2026', 'is not an RFC 3339 date'],
    ['a date before created', '2026-01-01', 'is earlier than "created"'],
  ])('refuses %s and leaves the file untouched', (_label, date, message) => {
    const text =
      'persona P {\n  intent: "i"\n  meta { created: "2026-06-01" }\n}\n';
    const file = fileWith(text);
    expect(stampCommand(file, { date })).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(errors.join('\n')).toContain('nothing was written');
    expect(errors.join('\n')).toContain(message);
    expect(readdirSync(dir)).toEqual(['p.pcl']);
  });

  it('does not count a refusal the file already had against the stamp', () => {
    // The file is already refused for another meta key; stamping adds nothing.
    const text =
      'persona P {\n  intent: "i"\n  meta { lastUsed: "x"  modified: "2026-01-01" }\n}\n';
    const file = fileWith(text);
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(
      text.replace('"2026-01-01"', '"2026-12-20"')
    );
  });

  it('asks which persona when a file declares several', () => {
    const text = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';
    const file = fileWith(text);
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(1);
    expect(errors.join('\n')).toContain('declares 2 personas (A, B)');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('refuses a persona the file does not declare', () => {
    const text = 'persona A { intent: "a" }\n';
    const file = fileWith(text);
    expect(stampCommand(file, { persona: 'Z', date: '2026-12-20' })).toBe(1);
    expect(errors.join('\n')).toContain(
      'declares no persona "Z"; it declares A'
    );
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('stamps an exported persona and one inside a module', () => {
    const file = fileWith(
      'export persona A { intent: "a" }\nmodule M { persona B { intent: "b" } }\n'
    );
    expect(stampCommand(file, { persona: 'B', date: '2026-12-20' })).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(
      'export persona A { intent: "a" }\nmodule M { persona B { intent: "b" meta { modified: "2026-12-20" } } }\n'
    );
  });

  it('refuses a document: it stamps the .pcl a document is generated from', () => {
    const text = '{ "personas": { "P": { "intent": "i" } } }';
    const file = fileWith(text, 'p.json');
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(1);
    expect(errors.join('\n')).toContain('is not one');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('refuses a file that does not parse', () => {
    const text = 'persona P { intent: ';
    const file = fileWith(text);
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(1);
    expect(errors.join('\n')).toContain('does not parse');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('refuses a missing file', () => {
    expect(stampCommand(join(dir, 'absent.pcl'), {})).toBe(1);
    expect(existsSync(join(dir, 'absent.pcl'))).toBe(false);
  });

  it('says a signature beside the file no longer verifies', () => {
    const file = fileWith('persona P { intent: "i" }\n');
    writeFileSync(`${file}.sig`, '{}');
    expect(stampCommand(file, { date: '2026-12-20' })).toBe(0);
    expect(logs.join('\n')).toContain(
      'p.pcl.sig no longer verifies: meta { } is part of the signed declaration — run pcl sign again'
    );
  });

  it('prints nothing with --quiet', () => {
    const file = fileWith('persona P { intent: "i" }\n');
    expect(stampCommand(file, { date: '2026-12-20', quiet: true })).toBe(0);
    expect(logs).toEqual([]);
  });
});
