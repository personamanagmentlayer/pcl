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
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Files that do not compile today, with why. They are aspirational manifests
 * written before the current grammar — `#` comments, `persona "Quoted"`,
 * `key = value`, and blocks the language has no notion of (`compliance`,
 * `capabilities`, tool permissions). Converting them is a language question,
 * not a syntax fix: see ADR-004.
 */
const LEGACY: Readonly<Record<string, string>> = {
  'examples/personas/cloud-security-architect.pcl':
    'pre-grammar dialect; declares compliance and tool-permission blocks PCL has no notion of',
  'examples/personas/data-platform-engineer.pcl':
    'pre-grammar dialect; same governance blocks',
  'examples/personas/devops-sre-engineer.pcl':
    'pre-grammar dialect; same governance blocks',
  'examples/personas/enterprise-integration-specialist.pcl':
    'pre-grammar dialect; same governance blocks',
  'examples/personas/fullstack-developer.pcl':
    'pre-grammar dialect; same governance blocks',
  'examples/workflows/advanced-operators.pcl':
    'references undeclared types and personas, and an unsupported fibonacci backoff',
};

function compiles(file: string): { ok: boolean; firstError: string } {
  const source = readFileSync(resolve(ROOT, file), 'utf8');

  const parsed = parse(source);
  if (!parsed.ok) return { ok: false, firstError: 'parse() returned Err' };
  if (parsed.value.errors.length > 0) {
    return { ok: false, firstError: parsed.value.errors[0].message };
  }

  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) return { ok: false, firstError: 'analyze() returned Err' };
  if (analysis.value.errors.length > 0) {
    return { ok: false, firstError: analysis.value.errors[0].message };
  }

  return { ok: true, firstError: '' };
}

const files = globSync('examples/**/*.pcl', { cwd: ROOT })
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
