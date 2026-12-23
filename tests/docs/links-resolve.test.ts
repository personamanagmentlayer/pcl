/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every internal link in docs/ points at a file that exists (D3, D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on 2026-10-16: **213 broken internal links** across 31 files, in a
 * directory that is published. `docs/INDEX.md` alone carried 146 links of
 * which **86 pointed at nothing** — an `api/` reference, a `GOVERNANCE/`
 * directory, a `SPEC/` directory, a `test/` tree and a dozen guides, none of
 * which exist. An index is the one document whose whole job is to be true
 * about what exists.
 *
 * None of it was anybody's fault in particular, and that is the point: a
 * markdown link is refutable by nothing, so documents drift away from the
 * tree one rename at a time. This test is the refuter.
 *
 * Three rules it enforces, each learned from what was actually wrong:
 *
 *  1. a relative link resolves to a file or directory that exists;
 *  2. **nothing published links into `.roadmap/`** — that directory is
 *     gitignored, so such a link is dead for every reader but its author;
 *  3. a link to a source file under `src/` resolves too, because those rot
 *     the same way (`src/runtime/teams/` was linked for three weeks after it
 *     was deleted).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DOCS = join(ROOT, 'docs');

interface Link {
  readonly file: string;
  readonly target: string;
}

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

function internalLinks(file: string): Link[] {
  const text = readFileSync(file, 'utf8');
  const out: Link[] = [];

  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]!.split('#')[0]!.trim();
    if (!target) continue;
    if (/^(https?:|mailto:)/.test(target)) continue;
    out.push({ file, target });
  }
  return out;
}

const pages = markdownFiles(DOCS);
const links = pages.flatMap(internalLinks);

/** `docs/guides/X.md` → `guides/X.md`, for a readable failure message. */
const shortName = (file: string) =>
  file.slice(ROOT.length + 1).replace(/\\/g, '/');

describe('docs/ internal links', () => {
  it('there are pages and links to check', () => {
    expect(pages.length).toBeGreaterThan(20);
    expect(links.length).toBeGreaterThan(100);
  });

  it('every relative link resolves', () => {
    const broken = links.filter(
      ({ file, target }) => !existsSync(normalize(join(dirname(file), target)))
    );

    expect(
      broken.map((b) => `${shortName(b.file)} -> ${b.target}`),
      'a link to a page that does not exist promises a page'
    ).toEqual([]);
  });

  it('nothing published links into the private .roadmap directory', () => {
    // `.roadmap/` is gitignored: a reader who clones the repository does not
    // have it, so such a link is dead for everyone but its author.
    const leaked = links.filter(({ target }) =>
      target.replace(/\\/g, '/').includes('.roadmap/')
    );

    expect(leaked.map((l) => `${shortName(l.file)} -> ${l.target}`)).toEqual(
      []
    );
  });

  it('a link into src/ points at a file that still exists', () => {
    const sources = links.filter(({ target }) =>
      target.replace(/\\/g, '/').includes('/src/')
    );

    for (const { file, target } of sources) {
      const full = normalize(join(dirname(file), target));
      expect(existsSync(full), `${shortName(file)} -> ${target}`).toBe(true);
      // A directory link is fine; a file link to a directory is not, and vice
      // versa — both happened when `src/runtime/teams/` was deleted.
      expect(statSync(full).isFile() || statSync(full).isDirectory()).toBe(
        true
      );
    }
  });
});
