/**
 * ═══════════════════════════════════════════════════════════════════════════
 * src/lsp is an ES module that Node can actually load
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * These are **source-level and child-process** guards, and they have to be:
 * every defect they cover passed its behavioural tests, because the test
 * runner's resolution is more forgiving than the runtime's. Vitest shims
 * `require`, shims nothing for `module`, and resolves extensionless subpaths
 * bundler-style. 621 LSP tests were green against a module Node could not
 * import at all.
 *
 * The package is `"type": "module"` and `npm run build` passes `--format esm`
 * only. Three failures followed, all measured on 2026-10-10, in the order
 * Node hits them:
 *
 * **1. Import resolution.** `vscode-languageserver@9.0.1` ships no `exports`
 * map (`exports: undefined`, `main: ./lib/node/main.js`), so under Node ESM a
 * subpath needs its filename. All 19 files of this module imported
 * `vscode-languageserver/node`, and the specifier survives tsup into `dist`
 * because the package is a runtime dependency and stays external:
 *
 *     node dist/lsp/server.js
 *     Error [ERR_MODULE_NOT_FOUND]: Cannot find module
 *       '…/node_modules/vscode-languageserver/node' imported from …/dist/lsp/server.js
 *       Did you mean to import "vscode-languageserver/node.js"?
 *
 * **2. Module evaluation.** `server.ts` ended with
 * `if (require.main === module)`. esbuild rewrites `require` to its `__require`
 * shim but leaves `module` alone. Running that shim verbatim (copied from
 * `dist/chunk-NSBPE2FW.js:2`) inside a real ESM module:
 *
 *     __require.main === module -> ReferenceError: module is not defined
 *
 * It throws while the module is being evaluated, so the `pcl-lsp` binary could
 * not start **and** importing `src/lsp/index.ts` crashed with it, since the
 * barrel re-exports `PCLLanguageServer` from that file.
 *
 * **3. A live code path.** `skill-diagnostics.ts` called
 * `require('fs').readFileSync(...)` inside the circular-dependency check:
 *
 *     __require('fs') -> Error: Dynamic require of "fs" is not supported
 *
 * The same family was found the same day in `src/skills/skill-resolver.ts:109`
 * and `src/registry/backends/json-file.ts:993`, both also passing their tests
 * — which is why these are guards rather than three one-line fixes.
 *
 * Scope: `src/lsp` only. The rules deserve to be repository-wide once the tree
 * is quiet; widening them now would fail on other agents' in-flight files.
 *
 * There is precedent for asserting over sources here: `public-surface.test.ts`
 * and `error-vocabulary.test.ts` both do.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const LSP_DIR = resolve(__dirname, '..', '..', 'src', 'lsp');
const REPO_ROOT = resolve(LSP_DIR, '..', '..');

const BACKSLASH = String.fromCharCode(92);
const NEWLINE = String.fromCharCode(10);

/**
 * The source with its comments, string literals and regex literals blanked.
 *
 * Two failure modes this exists for. Without it the guard trips on its own
 * explanation — the fixed files name `require('fs')` and `module` in prose.
 * And `code-actions.ts` holds `message.match(/module ['"]([^'"]+)['"]/)`: a
 * scanner that does not know a regex literal reads that `'` as opening a
 * string, loses track of the rest of the file, and then reports the word
 * `module` inside the pattern as a CommonJS global.
 *
 * Characters are replaced, never removed, so a reported line stays the file's
 * own.
 */
function strippedOf(source: string): string {
  type Mode =
    | 'code'
    | 'line-comment'
    | 'block-comment'
    | 'single'
    | 'double'
    | 'template'
    | 'regex';

  let out = '';
  let index = 0;
  let mode: Mode = 'code';
  /** Inside `[...]` of a regex, where an unescaped `/` is a literal. */
  let inCharClass = false;

  /** Whether a `/` here opens a regex literal rather than being a division. */
  const opensRegex = (): boolean => {
    const emitted = out.replace(/\s+$/u, '');
    if (emitted === '') return true;
    if ('(,=:[!&|?{};+-*%~^<>'.includes(emitted.slice(-1))) return true;
    return /\b(return|typeof|case|in|of|new|delete|void|do|else|yield)$/u.test(
      emitted
    );
  };

  const blank = (char: string): string => (char === NEWLINE ? NEWLINE : ' ');

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (mode === 'code') {
      if (char === '/' && next === '/') {
        mode = 'line-comment';
        out += '  ';
        index += 2;
      } else if (char === '/' && next === '*') {
        mode = 'block-comment';
        out += '  ';
        index += 2;
      } else if (char === "'" || char === '"' || char === '`') {
        mode = char === "'" ? 'single' : char === '"' ? 'double' : 'template';
        out += ' ';
        index += 1;
      } else if (char === '/' && opensRegex()) {
        mode = 'regex';
        inCharClass = false;
        out += ' ';
        index += 1;
      } else {
        out += char;
        index += 1;
      }
      continue;
    }

    if (mode === 'line-comment') {
      if (char === NEWLINE) mode = 'code';
      out += blank(char);
      index += 1;
      continue;
    }

    if (mode === 'block-comment') {
      if (char === '*' && next === '/') {
        mode = 'code';
        out += '  ';
        index += 2;
      } else {
        out += blank(char);
        index += 1;
      }
      continue;
    }

    // An escape consumes the next character in every remaining mode.
    if (char === BACKSLASH) {
      out += '  ';
      index += 2;
      continue;
    }

    if (mode === 'regex') {
      if (char === '[') {
        inCharClass = true;
      } else if (char === ']') {
        inCharClass = false;
      } else if (char === '/' && !inCharClass) {
        mode = 'code';
        out += ' ';
        index += 1;
        continue;
      }
      out += blank(char);
      index += 1;
      continue;
    }

    const closer = mode === 'single' ? "'" : mode === 'double' ? '"' : '`';
    if (char === closer) {
      mode = 'code';
      out += ' ';
      index += 1;
      continue;
    }
    out += blank(char);
    index += 1;
  }

  return out;
}

/**
 * Comments blanked, string literals kept.
 *
 * The CommonJS scan needs strings gone; the import scan needs them, since a
 * specifier *is* a string. Run as its own pass rather than a regex over the
 * raw file, so a specifier named in a comment is not taken for an import.
 */
function withoutComments(source: string): string {
  let out = '';
  let index = 0;
  let mode: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' =
    'code';

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (mode === 'code') {
      if (char === '/' && next === '/') {
        mode = 'line';
        index += 2;
        out += '  ';
      } else if (char === '/' && next === '*') {
        mode = 'block';
        index += 2;
        out += '  ';
      } else {
        if (char === "'") mode = 'single';
        else if (char === '"') mode = 'double';
        else if (char === '`') mode = 'template';
        out += char;
        index += 1;
      }
      continue;
    }

    if (mode === 'line') {
      if (char === NEWLINE) mode = 'code';
      out += char === NEWLINE ? NEWLINE : ' ';
      index += 1;
      continue;
    }

    if (mode === 'block') {
      if (char === '*' && next === '/') {
        mode = 'code';
        index += 2;
        out += '  ';
      } else {
        out += char === NEWLINE ? NEWLINE : ' ';
        index += 1;
      }
      continue;
    }

    // Inside a string: kept verbatim, closing quote included.
    if (char === BACKSLASH) {
      out += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    const closer = mode === 'single' ? "'" : mode === 'double' ? '"' : '`';
    if (char === closer) mode = 'code';
    out += char;
    index += 1;
  }

  return out;
}

/** Every `.ts` file of a directory, recursively, sorted. */
async function sourceFilesOf(dir: string): Promise<string[]> {
  const found: string[] = [];

  async function visit(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        found.push(full);
      }
    }
  }

  await visit(dir);
  return found.sort();
}

/** The CommonJS names that do not exist in an ES module, and what to use. */
const FORBIDDEN: Array<[RegExp, string]> = [
  [/\brequire\s*\(/u, "a static `import … from 'node:…'`"],
  [/\brequire\s*\./u, '`import.meta.url` compared to `process.argv[1]`'],
  [/(?<![.\w$])module(?![\w$])/u, '`import.meta`'],
  [/(?<![.\w$])exports(?![\w$])/u, 'a named `export`'],
  [/(?<![.\w$])__dirname(?![\w$])/u, '`fileURLToPath(import.meta.url)`'],
  [/(?<![.\w$])__filename(?![\w$])/u, '`fileURLToPath(import.meta.url)`'],
];

/** Which forbidden patterns a single stripped line matches. */
function offences(line: string): string[] {
  return FORBIDDEN.filter(([pattern]) => pattern.test(line)).map(
    ([, remedy]) => remedy
  );
}

/**
 * The three shapes an import statement's specifier can sit in.
 *
 * Anchored to the start of a line. A first attempt matched `from '…'` anywhere
 * in the file and dragged in fragments of unrelated string and template
 * literals — `from` appears in ordinary prose, and a multi-line template then
 * swallowed half a file into one "specifier". Anchoring is what makes the
 * result the real import graph.
 */
const IMPORT_SHAPES = [
  /^\s*(?:import|export)\s[^'"]*\sfrom\s*['"]([^'"]+)['"]/u,
  /^\s*\}\s*from\s*['"]([^'"]+)['"]/u,
  /^\s*import\s*['"]([^'"]+)['"]/u,
];

/**
 * Every bare-specifier module a set of sources imports, with its importers.
 *
 * Only bare specifiers: a relative import is bundled away by tsup and is not a
 * runtime specifier in `dist`. Node builtins stay in the list — they resolve,
 * so they cost nothing, and keeping them means the rule has no allowlist to go
 * stale.
 */
function bareImportsOf(
  sources: Array<[string, string]>
): Map<string, string[]> {
  const specifiers = new Map<string, string[]>();

  for (const [name, source] of sources) {
    for (const line of withoutComments(source).split(NEWLINE)) {
      for (const shape of IMPORT_SHAPES) {
        const match = shape.exec(line);
        if (!match) continue;
        const specifier = match[1];
        if (specifier.startsWith('.') || specifier.startsWith('/')) break;
        const importers = specifiers.get(specifier) ?? [];
        if (!importers.includes(name)) importers.push(name);
        specifiers.set(specifier, importers);
        break;
      }
    }
  }

  return specifiers;
}

/**
 * Ask Node whether each specifier loads, in a child process.
 *
 * **`import.meta.resolve` is the wrong instrument** and I checked: it resolves
 * a specifier without touching the disk, so it answers
 * `file:///…/node_modules/vscode-languageserver/node` happily for a path that
 * has no file. Only a real load distinguishes the two:
 *
 *     import.meta.resolve('vscode-languageserver/node') -> a URL
 *     await import('vscode-languageserver/node')        -> ERR_MODULE_NOT_FOUND
 *     await import('vscode-languageserver/node.js')     -> loads
 *
 * A child process, not this one: Vite resolves bundler-style inside the test
 * runner, which is the whole reason the defect shipped. Asking the runner
 * would reproduce the blindness being tested for.
 *
 * The list travels in the environment rather than in `argv`: quoting a JSON
 * blob through a shell is not portable, and on this host it arrived as
 * `undefined`.
 */
function unresolvableUnderNode(specifiers: string[]): string[] {
  const script = [
    'const specifiers = JSON.parse(process.env.PCL_SPECIFIERS);',
    'const failed = [];',
    'for (const specifier of specifiers) {',
    '  try { await import(specifier); }',
    '  catch (error) { failed.push(specifier + " -> " + (error.code ?? error.name)); }',
    '}',
    'process.stdout.write(JSON.stringify(failed));',
  ].join(NEWLINE);

  const output = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
      env: { ...process.env, PCL_SPECIFIERS: JSON.stringify(specifiers) },
    }
  );

  return JSON.parse(output) as string[];
}

describe('src/lsp uses no CommonJS global', () => {
  it('in any source file', async () => {
    const hits: string[] = [];

    for (const file of await sourceFilesOf(LSP_DIR)) {
      strippedOf(readFileSync(file, 'utf-8'))
        .split(NEWLINE)
        .forEach((line, offset) => {
          for (const remedy of offences(line)) {
            hits.push(
              `${file.slice(LSP_DIR.length + 1)}:${offset + 1} — use ${remedy}`
            );
          }
        });
    }

    // An exact list, so a new occurrence names itself rather than only moving
    // a count. All historical hits are fixed, so the list is empty.
    expect(hits).toEqual([]);
  });

  it('and the stripper still sees a real occurrence', () => {
    // The scan above is worth nothing if the stripper blanks code as well as
    // comments. These are the shapes it has to keep seeing.
    for (const line of [
      "const fs = require('fs');",
      'if (require.main === module) {}',
      'const here = __dirname;',
      'const self = __filename;',
      'module.exports = {};',
      'exports.thing = 1;',
      'const { join } = require("node:path");',
    ]) {
      expect(
        offences(strippedOf(line)),
        `the guard would not catch: ${line}`
      ).not.toEqual([]);
    }
  });

  it('without tripping on a comment, a string or a regex that mentions one', () => {
    // A guard that failed on its own documentation would be deleted by the
    // next person who touched it. The last two are real lines from this
    // module: `code-actions.ts:460` and the fixed `skill-diagnostics.ts`.
    for (const line of [
      "// it was require('fs') before",
      '/* require.main === module */',
      "const message = 'Dynamic require of fs is not supported';",
      'const hint = `use __dirname`;',
      "import { readFileSync } from 'node:fs';",
      'const match = message.match(/module [\'"]([^\'"]+)[\'"]/);',
      'const re = /__dirname|module\\.exports/u;',
    ]) {
      expect(offences(strippedOf(line)), `false positive on: ${line}`).toEqual(
        []
      );
    }
  });

  it('and keeps the division operator out of regex mode', () => {
    // If `a / b` opened a regex, the scanner would blank the rest of the file
    // and the whole guard would pass vacuously.
    const stripped = strippedOf(
      'const ratio = total / count; const m = module;'
    );
    expect(stripped).toContain('total / count');
    expect(offences(stripped)).toEqual(['`import.meta`']);
  });

  it('and keeps the entry-point guard on the ESM form', () => {
    // Named explicitly: the generic scan would also pass on a file that
    // simply dropped the guard, and then `pcl-lsp` would start nothing.
    const server = strippedOf(
      readFileSync(join(LSP_DIR, 'server.ts'), 'utf-8')
    );

    expect(server).toContain('import.meta.url');
    expect(server).toContain('pathToFileURL');
    expect(server).toContain('new PCLLanguageServer()');
  });
});

describe('every bare specifier src/lsp imports resolves under Node ESM', () => {
  let specifiers: Map<string, string[]>;

  beforeAll(async () => {
    const files = await sourceFilesOf(LSP_DIR);
    specifiers = bareImportsOf(
      files.map((file) => [
        file.slice(LSP_DIR.length + 1),
        readFileSync(file, 'utf-8'),
      ])
    );
  });

  it('found the import graph to check in the first place', () => {
    // A probe over an empty or garbage list passes for nothing.
    const found = [...specifiers.keys()];
    expect(found).toContain('vscode-languageserver/node.js');
    expect(found).toContain('vscode-languageserver-textdocument');
    expect(found).toContain('vscode-uri');
    // Nothing relative, and nothing that is plainly a fragment of prose.
    for (const specifier of found) {
      expect(specifier).not.toContain(' ');
      expect(specifier).not.toContain(NEWLINE);
      expect(specifier.startsWith('.')).toBe(false);
    }
  });

  it('resolves every one of them', () => {
    expect(unresolvableUnderNode([...specifiers.keys()])).toEqual([]);
  }, 60000);

  it('and the probe would have caught the extensionless form', () => {
    // Proof the probe discriminates, rather than passing because `import()` is
    // forgiving. If this ever resolves, the rule above is worthless.
    expect(unresolvableUnderNode(['vscode-languageserver/node'])).toEqual([
      'vscode-languageserver/node -> ERR_MODULE_NOT_FOUND',
    ]);
  }, 60000);

  it('and names the files that import a specifier, not just the specifier', () => {
    // So a failure says which files to fix — 19 of them, last time; 20 since
    // `access-assist.ts` (ADR-015) imports the completion item types too; 21
    // since `semantic-tokens.ts` imports the builder and request param types;
    // 22 since `enum-assist.ts` builds enum member completion items; 23 since
    // `scope-assist.ts` completes the members of a module after `Review::`
    // (ADR-041 D12); 24 since `named-value-assist.ts` completes the names
    // after `${` (ADR-042 D10); 25 since `skill-source-assist.ts` completes
    // the installed skills after `from "` (ADR-053 D6); 27 since
    // `folding-range.ts` and `workspace-symbol.ts` give `foldingRangeProvider`
    // and `workspaceSymbolProvider` their handlers.
    expect(specifiers.get('vscode-languageserver/node.js')).toHaveLength(27);
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'named-value-assist.ts'
    );
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'scope-assist.ts'
    );
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'enum-assist.ts'
    );
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'access-assist.ts'
    );
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'server.ts'
    );
    expect(specifiers.get('vscode-languageserver/node.js')).toContain(
      'semantic-tokens.ts'
    );
  });
});
