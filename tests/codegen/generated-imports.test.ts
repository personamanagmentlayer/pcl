/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A generated artefact must be buildable
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The TypeScript target emitted `import … from '@pcl/runtime'`, a package that
 * does not exist: this repository ships **one** package, `@pcl/sdk`, with
 * subpaths (ADR-021). The twenty-package `@pcl/*` family was planned in the
 * January 2025 roadmap and never published, and the import was a fossil of it.
 *
 * The consequence was total rather than cosmetic — every `pcl gen --target ts`
 * artefact failed to resolve its only import, so nothing generated ever
 * compiled. No test caught it because the target was checked on the code it
 * emits, never on whether that code resolves.
 *
 * This test closes that gap the only way that stays true as the package
 * evolves: it reads the specifier out of the generated source and confronts it
 * with the `exports` map of `package.json`. A renamed package, a dropped
 * subpath or a second fossil creeping back all fail here.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { generate } from '../../src/codegen';
import { parse } from '../../src/parser';

const ROOT = join(__dirname, '..', '..');

interface PackageJson {
  readonly name: string;
  readonly exports: Readonly<Record<string, unknown>>;
}

const pkg = JSON.parse(
  readFileSync(join(ROOT, 'package.json'), 'utf8')
) as PackageJson;

function generatedTypeScript(): string {
  const parsed = parse('persona Assistant {\n  intent: "help"\n}\n');
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  return generate(parsed.value.program, { target: 'typescript' });
}

/** Every bare module specifier the generated file imports from. */
function importedModules(code: string): readonly string[] {
  return [...code.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]!);
}

describe('the TypeScript target imports a module that exists', () => {
  it('imports only specifiers the package declares', () => {
    const modules = importedModules(generatedTypeScript());
    expect(modules.length).toBeGreaterThan(0);

    for (const specifier of modules) {
      // A relative import is the artefact's own business.
      if (specifier.startsWith('.')) continue;

      expect(specifier.startsWith(`${pkg.name}`), specifier).toBe(true);

      const subpath = specifier.slice(pkg.name.length);
      const key = subpath === '' ? '.' : `.${subpath}`;
      // The real assertion: `@pcl/sdk/runtime` resolves only because
      // `exports` declares "./runtime". `@pcl/runtime` resolved nowhere.
      expect(Object.keys(pkg.exports), `${specifier} -> ${key}`).toContain(key);
    }
  });

  it('names no package from the abandoned @pcl/* family', () => {
    const code = generatedTypeScript();
    // `@pcl/sdk` is the package; `@pcl/<anything else>` is a fossil of the
    // twenty-package plan and will not install.
    const foreign = [...code.matchAll(/@pcl\/[a-z-]+/g)]
      .map((match) => match[0])
      .filter((name) => name !== pkg.name);
    expect(foreign).toEqual([]);
  });
});
