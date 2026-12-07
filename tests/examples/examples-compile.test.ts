/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Examples: every file under examples/ must compile, or be listed as legacy
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Examples are the first thing a reader copies, and six of the eight in this
 * repository did not compile — some in a syntax the grammar has never accepted.
 * Nothing checked them, so nothing said so.
 *
 * A file passes `pcl check` or it is named in LEGACY with the reason. The list
 * is asserted to be exact: a legacy file that starts compiling fails this suite
 * until it is removed from the list, so the debt can only shrink.
 */

import { readFileSync } from 'node:fs';
import { globSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { implementationsFrom } from '../../src/capabilities/analysis-resolver';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Files that do not compile today, with why.
 *
 * **Empty, and it stays empty.** The six entries that lived here were
 * aspirational manifests written before the current grammar — `#` comments,
 * `persona "Quoted"`, `key = value`, and `governance { }` / `compliance { }`
 * blocks PCL never had a notion of — plus a workflow showcase naming 26 types
 * and 70 personas that did not exist. They were rewritten in the constructs the
 * language applies: an ARAL manifest section where the key is honoured,
 * `tools.allowlist` / `tools.denylist`, a `verify { }` contract with constraints
 * bound by the arrow, `requires(...)`, `extends`, declared `capabilities: [...]`
 * with `max_capability_rounds`, gates and bounded failure policies.
 *
 * Adding an entry here is adding a shipped example that does not compile. It
 * needs the real reason — which construct is missing and why the example cannot
 * be written without teaching something false — not a plan to fix it later.
 */
const LEGACY: Readonly<Record<string, string>> = {};

function compiles(file: string): { ok: boolean; firstError: string } {
  const source = readFileSync(resolve(ROOT, file), 'utf8');

  // Through the multi-format front end (ADR-006): a YAML or Markdown example is
  // held to exactly the same bar as a `.pcl` one, or the formats would ship
  // with examples nothing checks.
  const parsed = parseSource(source, { file });
  if (!parsed.ok)
    return { ok: false, firstError: 'parseSource() returned Err' };
  if (parsed.value.errors.length > 0) {
    return { ok: false, firstError: parsed.value.errors[0].message };
  }

  // A `fn` is checked against the project its file sits in (ADR-026 D5), as
  // `pcl check` does: an example that declares one ships with its pcl.json and
  // its capabilities/ folder, and is held to the same bar from its own directory.
  const implementations = implementationsFrom(dirname(resolve(ROOT, file)));
  if (!implementations.ok)
    return { ok: false, firstError: implementations.error };

  const analysis = analyze(parsed.value.program, {
    source: file,
    capabilityImplementations: implementations.resolver,
  });
  if (!analysis.ok) return { ok: false, firstError: 'analyze() returned Err' };
  if (analysis.value.errors.length > 0) {
    return { ok: false, firstError: analysis.value.errors[0].message };
  }

  return { ok: true, firstError: '' };
}

// `.pcl` anywhere under examples/; the document formats only under
// examples/personas/, where persona definitions live. The alternative — "a .md
// with frontmatter is a persona" — would let a *broken* persona document slip
// past this guard by losing its frontmatter, which is the failure this file
// exists to catch.
const files = [
  ...globSync('examples/**/*.pcl', { cwd: ROOT }),
  ...globSync('examples/personas/**/*.{yaml,yml,json,md}', {
    cwd: ROOT,
  }).filter((f) => !/README\.md$/i.test(f)),
]
  .map((f) => relative('', f).split('\\').join('/'))
  .sort();

describe('examples', () => {
  it('finds the example files', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  const current = files.filter((f) => !(f in LEGACY));

  it.each(current)('%s compiles', (file) => {
    const { ok, firstError } = compiles(file);
    expect(ok, `${file}: ${firstError}`).toBe(true);
  });

  it('lists only files that really are broken', () => {
    const fixed = Object.keys(LEGACY).filter((file) => compiles(file).ok);

    expect(
      fixed,
      `these now compile — remove them from LEGACY: ${fixed.join(', ')}`
    ).toEqual([]);
  });

  it('lists only files that exist', () => {
    const missing = Object.keys(LEGACY).filter((file) => !files.includes(file));

    expect(
      missing,
      `LEGACY names files that are gone: ${missing.join(', ')}`
    ).toEqual([]);
  });

  it('gives a reason for every legacy file', () => {
    for (const [file, reason] of Object.entries(LEGACY)) {
      expect(reason.length, `${file} has no reason`).toBeGreaterThan(20);
    }
  });
});
