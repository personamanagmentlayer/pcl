/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an error that took its statement with it still refuses the load
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-076 C1 marked a declaration the reader resumed past an error. The
 * security re-review found the remaining hole of the same cause: an error
 * that no kept declaration carries left no trace in the AST, and
 * `Runtime.load` succeeded in silence —
 *
 *  - `persona D extends A with B { … }`: D is dropped whole by the recovery;
 *  - `context Session { x: 1 }`: dropped whole;
 *  - stray tokens at the head of a file: skipped to the next declaration;
 *  - a document constant with an invalid name, a router whose name is not an
 *    identifier: set aside by the document reader, the builder returning null.
 *
 * The closure: `parse()` and `parseSource()` mark the **program** whenever
 * they report an error, every rebuild of a program carries the mark, and
 * `assertNoRefusedForms` refuses it — naming each node's kind and place, and
 * nothing of the source. A warning marks nothing.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { parseSource } from '../../src/loader';
import { loadProgramFile } from '../../src/loader/program-loader';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

interface Read {
  readonly program: AST.Program;
  readonly errors: readonly { readonly code: string }[];
  readonly warnings: readonly { readonly code: string }[];
}

function readPcl(source: string): Read {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function readJson(source: string): Read {
  const result = parseSource(source, { file: 'program.json' });
  if (!result.ok) throw new Error('parseSource() is expected to return Ok');
  return result.value;
}

/** Loads without analysis; the refusal's message, or null. */
function loadRefusal(program: AST.Program): string | null {
  try {
    // The recovered mark is a check of its own (ADR-076), held even when the
    // host vouches for the program (ADR-080 D3): loaded by-host here.
    createRuntime({}).load(program, { analysed: 'by-host' });
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const CASES: readonly (readonly [string, () => Read, string])[] = [
  [
    'a persona with `with`',
    () =>
      readPcl(
        PERSONAS + 'persona D extends A with SECRET_MIXIN_1 { intent: "d" }'
      ),
    'SECRET_MIXIN_1',
  ],
  [
    '`context X { }`',
    () => readPcl(PERSONAS + 'context SECRET_CTX_2 { x: "SECRET_VAL_2" }'),
    'SECRET_',
  ],
  [
    'stray tokens at the head of the file',
    () => readPcl('%%% ??? SECRET_TOK_3\n' + PERSONAS),
    'SECRET_TOK_3',
  ],
  [
    'a document constant with an invalid name',
    () =>
      readJson(
        '{"constants":{"SECRET-CONST-4":"SECRET_VAL_4"},"personas":{"A":{"intent":"a"}}}'
      ),
    'SECRET',
  ],
  [
    'a document router with an invalid name',
    () =>
      readJson(
        '{"personas":{"A":{"intent":"a"},"B":{"intent":"b"}},' +
          '"routers":{"SECRET-ROUTER-5":{"rules":[{"when":{"topic":["x"]},"route":"A"}],"fallback":"B"}}}'
      ),
    'SECRET',
  ],
];

describe('an error no kept declaration carries marks the program, and load refuses it', () => {
  it.each(CASES)('%s', (_label, read, marker) => {
    const { program, errors } = read();
    expect(errors.length).toBeGreaterThan(0);
    // No surviving declaration carries the error: only the program can.
    expect(program.statements.some((s) => s.recovered === true)).toBe(false);
    expect(program.recovered).toBe(true);

    const refusal = loadRefusal(program);
    expect(refusal).toMatch(
      /^Runtime\.load refuses a program the reader resumed past an error \(ADR-076 C1\)/
    );
    // Kind and place only: no name, no value, nothing written in the source.
    expect(refusal).toMatch(/\n {2}Program at \d+:\d+\n/);
    expect(refusal).not.toContain(marker);
    expect(refusal).not.toMatch(/"[A-Za-z]/);
  });

  it('the same sources without the fault load', () => {
    expect(loadRefusal(readPcl(PERSONAS).program)).toBeNull();
    expect(
      loadRefusal(
        // A document constant is its PCL source: `"3"` is the literal 3.
        readJson('{"constants":{"Good":"3"},"personas":{"A":{"intent":"a"}}}')
          .program
      )
    ).toBeNull();
  });
});

describe('a warning marks nothing', () => {
  it('a program with warnings only loads', () => {
    const read = readPcl(
      PERSONAS + 'workflow Negotiation {\n  steps: A <-> B (3)\n}'
    );
    expect(read.errors).toEqual([]);
    expect(read.warnings.map((w) => w.code)).toEqual(['E_PARSE_006']);
    expect('recovered' in read.program).toBe(false);
    expect(loadRefusal(read.program)).toBeNull();
  });
});

describe('the import merge carries the mark of every file it merges', () => {
  it('an imported file read past an error marks the loaded closure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr076-'));
    writeFileSync(
      join(dir, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
    try {
      const lib = join(dir, 'lib.pcl');
      const main = join(dir, 'main.pcl');
      writeFileSync(
        lib,
        'export persona Critic { intent: "c" }\ncontext Session { }\n'
      );
      const source =
        'import { Critic } from "./lib.pcl"\npersona Main { intent: "m" }\n';
      writeFileSync(main, source);
      const loaded = loadProgramFile(main, source);
      expect(loaded.ok).toBe(false);
      expect(loaded.program.recovered).toBe(true);
      expect(loaded.declared.recovered).toBe(true);
      expect(loadRefusal(loaded.program)).toMatch(/ADR-076 C1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a clean closure carries no mark', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pcl-adr076-'));
    writeFileSync(
      join(dir, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
    try {
      const lib = join(dir, 'lib.pcl');
      const main = join(dir, 'main.pcl');
      writeFileSync(lib, 'export persona Critic { intent: "c" }\n');
      const source =
        'import { Critic } from "./lib.pcl"\npersona Main { intent: "m" }\n';
      writeFileSync(main, source);
      const loaded = loadProgramFile(main, source);
      expect(loaded.ok).toBe(true);
      expect('recovered' in loaded.program).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('every rebuild of a program carries the mark', () => {
  it('a spread copy keeps it, so a consumer past a rewrite still refuses', () => {
    const { program } = readPcl(PERSONAS + 'context X { }');
    const rebuilt: AST.Program = {
      ...program,
      statements: [...program.statements],
    };
    expect(loadRefusal(rebuilt)).toMatch(/ADR-076 C1/);
  });
});
