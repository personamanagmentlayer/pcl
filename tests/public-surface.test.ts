/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Nothing is exported from `src/types` without a consumer
 *
 * `src/types/index.ts` is the module `src/index.ts` re-exports wholesale, so
 * anything declared there is public. On 2026-09-30 it held 143 exports of which
 * **96 were imported nowhere**: a complete runtime state model, a second entity
 * model competing with `src/ast`, duplicates of the registry, pack and provider
 * subsystems, a second `Option` idiom, and six unused type utilities. Two of
 * those names silently shadowed live runtime types on the package entry point.
 *
 * This test is the reason that cannot happen again quietly. It reads the module
 * and every importer, so it cannot drift the way a hand-kept list would.
 *
 * Adding a type here means adding its consumer in the same change. If a type is
 * genuinely for consumers only, put it in `INTERNAL_ONLY` below **with its
 * reason** — the list is reviewed, not a dumping ground.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const TYPES = join(ROOT, 'src', 'types', 'index.ts');

/**
 * Exports with no `import` of their own, deliberately.
 *
 * `DurationUnit` is the parameter type of `durationToMs`, which is exported and
 * used: the type is consumed by that signature rather than by an import.
 */
const INTERNAL_ONLY = new Set(['DurationUnit']);

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path));
    } else if (/\.(ts|mts|tsx)$/.test(entry)) {
      found.push(path);
    }
  }
  return found;
}

const DECLARATION =
  /^export (?:declare )?(?:abstract )?(?:interface|type|const|class|enum|function) ([A-Za-z_$][\w$]*)/gm;

const exported = [
  ...new Set(
    [...readFileSync(TYPES, 'utf8').matchAll(DECLARATION)].map((m) => m[1])
  ),
];

/**
 * True when `specifier`, written inside `from`, resolves to `src/types`.
 *
 * Resolved rather than pattern-matched: a first attempt matched any specifier
 * ending in `types`, so `./types.js` inside `src/runtime/cache/` counted as an
 * import of this module and three dead exports looked alive.
 */
function resolvesToTypes(specifier: string, from: string): boolean {
  if (!specifier.startsWith('.')) return false;
  const base = resolve(dirname(from), specifier.replace(/\.js$/, ''));
  return (
    base === join(ROOT, 'src', 'types') || base === TYPES.replace(/\.ts$/, '')
  );
}

/** Every name any other module asks `src/types` for. */
const imported = new Set<string>();
for (const path of [
  ...filesUnder(join(ROOT, 'src')),
  ...filesUnder(join(ROOT, 'tests')),
]) {
  if (path === TYPES) continue;
  const text = readFileSync(path, 'utf8');

  for (const clause of text.matchAll(
    /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']*)'/gs
  )) {
    if (!resolvesToTypes(clause[2], path)) continue;
    for (const piece of clause[1].split(',')) {
      const name = piece
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0];
      if (name) imported.add(name.trim());
    }
  }

  // `import * as T from '…/types'` followed by `T.Name`.
  for (const namespaced of text.matchAll(
    /import\s+\*\s+as\s+(\w+)\s+from\s*'([^']*)'/g
  )) {
    if (!resolvesToTypes(namespaced[2], path)) continue;
    for (const use of text.matchAll(
      new RegExp(`\\b${namespaced[1]}\\.(\\w+)`, 'g')
    )) {
      imported.add(use[1]);
    }
  }
}

describe('src/types exports nothing unconsumed', () => {
  it('found the module and its importers', () => {
    // Guards against the regexes silently matching nothing, which would make
    // every assertion below vacuously true.
    expect(exported.length).toBeGreaterThan(20);
    expect(imported.size).toBeGreaterThan(20);
  });

  it('has a consumer for each export', () => {
    const orphans = exported
      .filter((name) => !imported.has(name) && !INTERNAL_ONLY.has(name))
      .sort();

    expect(
      orphans,
      `exported from src/types and imported nowhere: ${orphans.join(', ')}.\n` +
        `Add the consumer in the same change, delete the export, or add it to ` +
        `INTERNAL_ONLY with the reason it has no importer.`
    ).toEqual([]);
  });

  it('keeps INTERNAL_ONLY honest', () => {
    // An entry that has since acquired an importer, or was deleted, must leave
    // the list rather than sit there explaining nothing.
    for (const name of INTERNAL_ONLY) {
      expect(
        exported,
        `${name} is in INTERNAL_ONLY but is not exported`
      ).toContain(name);
      expect(
        imported.has(name),
        `${name} now has an importer: remove it from INTERNAL_ONLY`
      ).toBe(false);
    }
  });
});

describe('src/types declares no name another module also declares', () => {
  // `PersonaState`, `WorkflowState` and the `PersonaInstance` interface each
  // shadowed a live runtime declaration of the same name. The entry point's
  // explicit re-exports now win, but two declarations of one name is the
  // condition that made the shadowing possible.
  const declarations = new Map<string, string[]>();
  for (const path of filesUnder(join(ROOT, 'src'))) {
    const rel = relative(ROOT, path).split(sep).join('/');
    for (const match of readFileSync(path, 'utf8').matchAll(DECLARATION)) {
      const places = declarations.get(match[1]) ?? [];
      places.push(rel);
      declarations.set(match[1], places);
    }
  }

  it('shares no exported name with another module', () => {
    const collisions = exported
      .filter((name) => {
        const places = declarations.get(name) ?? [];
        return places.some((place) => place !== 'src/types/index.ts');
      })
      .map(
        (name) =>
          `${name} (also in ${declarations
            .get(name)!
            .filter((p) => p !== 'src/types/index.ts')
            .join(', ')})`
      )
      .sort();

    expect(
      collisions,
      `declared in src/types and elsewhere: ${collisions.join('; ')}.\n` +
        `Two declarations of one name is how the entry point came to export ` +
        `the wrong one. Keep the declaration in the module that produces the ` +
        `value, and import it here if this module needs it.`
    ).toEqual([]);
  });
});
