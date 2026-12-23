/**
 * `@pcl/sdk/skills` is a real package subpath, and every name
 * docs/skills/SKILL_RUNTIME.md imports from it is exported there.
 *
 * The page once taught `import … from './src/skills'` because the subpath did
 * not exist; this keeps the promise, the package map and the barrel equal.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as skills from '../../src/skills';

const ROOT = join(import.meta.dirname, '..', '..');

describe('@pcl/sdk/skills', () => {
  it('is advertised by package.json and built by the one build command', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.exports['./skills']).toEqual({
      import: './dist/skills/index.js',
      types: './dist/skills/index.d.ts',
    });
    expect(pkg.scripts.build).toMatch(/\bsrc\/skills\/index\.ts\b/);
  });

  it('exports every value SKILL_RUNTIME.md imports from it', () => {
    const page = readFileSync(
      join(ROOT, 'docs', 'skills', 'SKILL_RUNTIME.md'),
      'utf8'
    );
    const imports = [...page.matchAll(/import \{([^}]+)\} from '([^']+)'/g)];
    expect(imports.length).toBeGreaterThan(0);
    for (const [, names, from] of imports) {
      expect(from).toBe('@pcl/sdk/skills');
      for (const name of names!.split(',').map((n) => n.trim())) {
        expect(skills, name).toHaveProperty(name);
      }
    }
  });

  it('round-trips a SKILL.md through the exported loader', () => {
    const text = [
      '---',
      'name: subpath-check',
      'description: Loaded through the public barrel',
      '---',
      '',
      'Body.',
      '',
    ].join('\n');
    const skill = skills.parseSkillMd(text);
    expect(skills.parseSkillMd(skills.toSkillMd(skill))).toEqual(skill);
    expect(new skills.SkillCompiler().compile(skill).success).toBe(true);
  });
});
