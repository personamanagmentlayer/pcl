/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — docs/INDEX.md is produced by scripts/generate-docs-index.mjs
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `docs/INDEX.md` used to claim to be "generated from the files that exist"
 * while nothing in the repository ever generated it: it was edited once and
 * left to drift, the same way the 213-broken-link version it replaced did —
 * `docs/registry/TEST-RESULTS.md` was deleted and the index still linked it,
 * and `guides/AUDIT-LOG.md` / `guides/EXECUTE-ROUTE.md` existed, were linked
 * from other pages, and never appeared in it.
 *
 * This test runs the generator in `--check` mode (the same command
 * `npm run docs:verify` runs) and fails if the committed file and the
 * generator's own output disagree, so a doc added or removed without
 * re-running the generator is caught here rather than by a reader finding a
 * dead or missing link.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GENERATOR = join(ROOT, 'scripts', 'generate-docs-index.mjs');
const INDEX_PATH = join(ROOT, 'docs', 'INDEX.md');

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

describe('docs/INDEX.md is generated, not hand-maintained', () => {
  it('matches what scripts/generate-docs-index.mjs produces right now', () => {
    // A non-zero exit means the committed file and the generator's current
    // output differ; the message on stderr names the fix.
    expect(() =>
      execFileSync('node', [GENERATOR, '--check'], { cwd: ROOT })
    ).not.toThrow();
  });

  it('lists every markdown file under docs/, including guides nothing else linked from the index', () => {
    const content = readFileSync(INDEX_PATH, 'utf8');
    const files = markdownFiles(join(ROOT, 'docs')).filter(
      (file) => file !== INDEX_PATH && file !== join(ROOT, 'docs', 'README.md')
    );

    const missing = files.filter((file) => {
      const relPath = file
        .slice(join(ROOT, 'docs').length + 1)
        .replace(/\\/g, '/');
      return !content.includes(`(${relPath})`);
    });

    expect(missing).toEqual([]);
  });
});
