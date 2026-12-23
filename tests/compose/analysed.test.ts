/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the analysis mark stays PCL's own (ADR-080 D1, C2, C7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The mark `analyze()` puts on a program it accepted is a guard only while
 * PCL's code alone writes it and every derived program goes through the one
 * constructor that propagates it. These tests read the sources so that a new
 * path cannot appear unnoticed:
 *
 *   - a program is built or copied only in a closed list of files (C2), each
 *     with its reason, and every derivation elsewhere is `derivedProgram`;
 *   - `src/compose/analysed.ts` is re-exported by no module, so no entry point
 *     of the package hands out `markAnalysed` (D1), and the build keeps one
 *     instance of it across entry points (`--splitting`);
 *   - the literal `'by-host'` appears only where PCL decides it (C7): the
 *     runtime's reading of `load`'s options and the TypeScript target, and no
 *     surface of PCL passes `load` a second argument it was handed.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import {
  derivedProgram,
  isAnalysed,
  markAnalysed,
} from '../../src/compose/analysed';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ROOT = join(import.meta.dirname, '..', '..');
const SRC = join(ROOT, 'src');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (entry.endsWith('.ts')) out.push(path);
  }
  return out;
}

const FILES = sources(SRC).map((path) => ({
  file: relative(ROOT, path).split(sep).join('/'),
  text: readFileSync(path, 'utf8'),
}));

/** Code, comments removed: a comment may quote `{ ...program }`. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/**
 * Where a program may be built or copied without `derivedProgram`, and why.
 * A new entry is reviewed: it is a program no mark reaches.
 */
const PROGRAM_BUILDERS: Readonly<Record<string, string>> = {
  'src/compose/analysed.ts': 'derivedProgram itself',
  'src/parser/index.ts': 'what parse() reads: never marked',
  'src/loader/index.ts': 'what parseSource() reads: never marked',
  'src/loader/program-loader.ts':
    'a merge of files none of which was read: never marked',
  'src/ast/index.ts': 'the AST factory: never marked',
  'src/commands/families/state.ts':
    'wraps one loaded declaration for an export, never loaded',
  'src/codegen/index.ts':
    'the text the TypeScript target embeds, loaded by its digest (C5)',
  'src/runtime/inline-context.ts':
    'the input of an analysis in context (D6): copies of accepted statements, marked only by that analysis, never loaded',
};

describe('every derived program goes through derivedProgram (C2)', () => {
  it('builds or copies a program only in the closed list of files', () => {
    const found = new Set<string>();
    for (const { file, text } of FILES) {
      const body = code(text);
      if (
        /kind:\s*'Program'(?![A-Za-z])/.test(
          body.replace(/readonly kind: 'Program';/g, '')
        ) ||
        /\{\s*\.\.\.[A-Za-z_.]*[pP]rogram\b/.test(body)
      ) {
        found.add(file);
      }
    }
    expect([...found].filter((file) => !(file in PROGRAM_BUILDERS))).toEqual(
      []
    );
  });

  it('propagates the mark only from a marked, unchanged source', () => {
    const parsed = parse('persona A { intent: "a" }');
    if (!parsed.ok) throw new Error('parse');
    const program = parsed.value.program;
    expect(isAnalysed(derivedProgram(program, program.statements))).toBe(false);
    analyze(program);
    const derived = derivedProgram(program, program.statements);
    expect(isAnalysed(derived)).toBe(true);
    expect(
      isAnalysed(
        derivedProgram(program, program.statements, { covered: false })
      )
    ).toBe(false);
    (program.statements as unknown[]).push(program.statements[0]);
    expect(isAnalysed(derivedProgram(program, program.statements))).toBe(false);
  });

  it('never marks a recovered program', () => {
    const parsed = parse('persona A { intent: "a" }\ncontext S { }');
    if (!parsed.ok) throw new Error('parse');
    markAnalysed(parsed.value.program);
    expect(isAnalysed(parsed.value.program)).toBe(false);
  });
});

describe('the mark is PCL’s own (D1)', () => {
  it('no module re-exports src/compose/analysed', () => {
    const reexports = FILES.filter(({ text }) =>
      /export\s+(?:\*|\{[^}]*\})\s+from\s+'[^']*compose\/analysed(?:\.js)?'/.test(
        text
      )
    ).map(({ file }) => file);
    expect(reexports).toEqual([]);
  });

  it('the runtime’s internal handle is imported by the runtime and the command language only, re-exported by none (D6)', () => {
    const importing = FILES.filter(({ text }) =>
      /from\s+'[^']*runtime\/internal(?:\.js)?'|from\s+'\.\/internal(?:\.js)?'/.test(
        text
      )
    ).map(({ file }) => file);
    expect(importing.sort()).toEqual(
      ['src/commands/families/orchestration.ts', 'src/runtime/index.ts'].sort()
    );
    const reexports = FILES.filter(({ text }) =>
      /export\s+(?:\*|\{[^}]*\})\s+from\s+'[^']*internal(?:\.js)?'/.test(text)
    ).map(({ file }) => file);
    expect(reexports).toEqual([]);
  });

  it('the build keeps one instance of it across entry points', () => {
    const pkg = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8')
    ) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.build).toContain('--splitting');
  });
});

describe('the host’s word is decided only where PCL decides it (C7)', () => {
  it("'by-host' appears in the code of two files only", () => {
    const using = FILES.filter(({ text }) =>
      code(text).includes("'by-host'")
    ).map(({ file }) => file);
    expect(using.sort()).toEqual([
      'src/codegen/index.ts',
      'src/runtime/index.ts',
    ]);
  });

  it('no surface of PCL passes load a second argument', () => {
    const calls: string[] = [];
    for (const { file, text } of FILES) {
      if (file === 'src/codegen/index.ts') continue; // emitted text, C5
      const body = code(text);
      for (const match of body.matchAll(/\b(\w+)\.load\(/g)) {
        // A comma at the call's own depth is a second argument.
        let depth = 0;
        for (let i = match.index + match[0].length - 1; i < body.length; i++) {
          const c = body[i];
          if (c === '(' || c === '[' || c === '{') depth++;
          else if (c === ')' || c === ']' || c === '}') {
            depth--;
            if (depth === 0) break;
          } else if (c === ',' && depth === 1) {
            calls.push(`${file}: ${match[1]}.load(…, …)`);
            break;
          }
        }
      }
    }
    expect(
      calls.filter(
        (call) => !/loader\.load\(|this\.load\(|persistence\.load\(/.test(call)
      )
    ).toEqual([]);
  });
});
