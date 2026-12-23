/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What the analyzer is told a file's project implements (ADR-026 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three outcomes, kept apart: a resolver, no resolver (no project — every `fn`
 * is refused), and a manifest error returned as itself rather than folded into
 * "nothing implemented", which would point the author at a missing file when
 * the defect is in `pcl.json`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { realpathSync } from 'node:fs';
import { join } from 'node:path';

import { implementationsFrom } from '../../src/capabilities';
import {
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

describe('implementationsFrom', () => {
  it('inside a project, hands the analyzer a resolver over its folder', () => {
    const project = makeProject();
    const file = project.write('analyze.mjs', 'export default async () => 1;');

    const found = implementationsFrom(project.root);

    if (!found.ok) throw new Error(`unexpected error: ${found.error}`);
    expect(found.resolver?.resolve('analyze')).toEqual([realpathSync(file)]);
    expect(found.resolver?.candidates('scan')).toEqual([
      join(project.dir, 'scan.ts'),
      join(project.dir, 'scan.js'),
      join(project.dir, 'scan.mjs'),
      join(project.dir, 'scan.cap.json'),
    ]);
  });

  it('outside any project, hands it no resolver: nothing is implemented', () => {
    const found = implementationsFrom(temporaryDirectory('pcl-noproject-'));

    expect(found).toEqual({ ok: true });
  });

  it('returns a manifest defect as an error, not as "nothing implemented"', () => {
    const project = makeProject({ capabilities: { dir: '/abs' } });

    const found = implementationsFrom(project.root);

    expect(found).toEqual({
      ok: false,
      error: `"capabilities.dir" in ${join(project.root, 'pcl.json')} must be relative to the project, got the absolute path /abs`,
    });
  });

  it('returns a capabilities.dir that climbs out of the project as an error', () => {
    const project = makeProject({ capabilities: { dir: '../elsewhere' } });

    const found = implementationsFrom(project.root);

    expect(found).toEqual({
      ok: false,
      error:
        `"capabilities.dir" in ${join(project.root, 'pcl.json')} points outside the project (../elsewhere); ` +
        'implementations live in the project, so the folder must too',
    });
  });
});
