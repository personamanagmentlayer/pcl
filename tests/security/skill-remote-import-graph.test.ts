/**
 * ADR-081 R2.3 — the only module that fetches a skill is reachable from a
 * typed command only.
 *
 * `src/loader/skill-remote.ts` is imported from `src/cli/commands/**` alone,
 * and nothing `src/index.ts` exports reaches it: the library API, the LSP,
 * the engine, the HTTP server, hot reload and `compile()` have no path to
 * the network for a skill. Read from the import statements of the sources,
 * transitively — a list kept by hand would drift.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const SRC = resolve(import.meta.dirname, '..', '..', 'src');
const REMOTE = join(SRC, 'loader', 'skill-remote.ts');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** Relative specifiers of `import … from`, `export … from` and `import(…)`. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g,
    /\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
    /^\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/gm,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) found.push(match[1]!);
  }
  return found
    .map((specifier) => {
      const base = resolve(dirname(file), specifier.replace(/\.js$/, ''));
      for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
        if (candidate.endsWith('.ts') && existsSync(candidate))
          return candidate;
      }
      return null;
    })
    .filter((path): path is string => path !== null);
}

const ALL = sources(SRC);
const GRAPH = new Map(ALL.map((file) => [file, importsOf(file)]));
const rel = (file: string) => relative(SRC, file).split(sep).join('/');

function reachableFrom(start: string): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    for (const next of GRAPH.get(queue.shift()!) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

describe('R2 — skill-remote is reachable from typed commands only', () => {
  it('exists, and the graph sees its importers', () => {
    expect(existsSync(REMOTE)).toBe(true);
    expect(ALL.length).toBeGreaterThan(200);
  });

  it('is imported only by modules under src/cli/commands/', () => {
    const importers = ALL.filter((file) =>
      GRAPH.get(file)!.includes(REMOTE)
    ).map(rel);
    expect(importers.length).toBeGreaterThan(0);
    expect(
      importers.filter((file) => !file.startsWith('cli/commands/'))
    ).toEqual([]);
  });

  it.each([
    'index.ts',
    'loader/program-loader.ts',
    'loader/hot-reload.ts',
    'lsp/server.ts',
    'engine/methods/program.ts',
    'http/server.ts',
  ])('is not reachable from %s', (entry) => {
    const start = join(SRC, ...entry.split('/'));
    expect(existsSync(start), entry).toBe(true);
    const reached = reachableFrom(start);
    expect(reached.has(REMOTE), `${entry} reaches loader/skill-remote.ts`).toBe(
      false
    );
  });

  it('is not named by src/index.ts', () => {
    expect(readFileSync(join(SRC, 'index.ts'), 'utf8')).not.toMatch(
      /skill-remote/
    );
  });
});
