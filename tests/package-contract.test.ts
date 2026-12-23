/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * The packaging contract: every advertised entry point is one the build emits
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `package.json` promises things in three places — `exports`, `bin` and
 * `files` — and the `build` script decides what actually exists. Nothing tied
 * the two together, and they drifted until **seven of the thirteen declared
 * subpaths did not resolve at all**: `@pcl/sdk/parser`, `/semantic`,
 * `/runtime`, `/codegen`, `/ast`, `/lexer` and `/types` each failed with
 * `ERR_MODULE_NOT_FOUND` from a real `npm install` of this package, because
 * the entries that produce them lived only in a second script, `build:all`,
 * that the published artefact never came from. `dist/parser/`, `dist/runtime/`
 * and `dist/semantic/` existed and were empty.
 *
 * It was worse than one broken artefact. `release.yml` built with `build:all`
 * and packed that as the GitHub tarball, while `npm publish` fired
 * `prepublishOnly` → `build` with `--clean` and overwrote it. One tag shipped
 * two different packages: the npm one missing the seven compiler phases, the
 * GitHub one missing `lsp/server`, `http/server`, `providers`, `eval`,
 * `observability`, `verifiers` and `transactions` — and the `pcl-lsp` binary
 * with them, since `post-build-lsp.mjs` runs only in `build`.
 *
 * Two entry lists that must stay equal to one `exports` map is the mechanism
 * that produced this, so `build:all` is gone and this test is what replaces
 * the convention. It is the packaging analogue of
 * `tests/public-surface.test.ts`: that one guards what the source declares,
 * this one guards what the package delivers.
 *
 * These assertions read `package.json` only — they never require `dist/` to be
 * present, so the suite stays runnable on a clean checkout. What they prove is
 * that every promise has a *producer* in the build command; whether that
 * command last ran is a CI concern, asserted in `tests/build/`.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = join(__dirname, '..');

interface PackageJson {
  readonly name: string;
  readonly exports: Record<string, { import: string; types: string }>;
  readonly bin: Record<string, string>;
  readonly files: readonly string[];
  readonly scripts: Record<string, string>;
  readonly dependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const pkg: PackageJson = JSON.parse(
  readFileSync(join(ROOT, 'package.json'), 'utf-8')
);

/**
 * The source files `npm run build` passes to tsup.
 *
 * Read out of the script rather than duplicated here: a list repeated in a
 * test is a third place to forget, which is the defect this file exists to
 * prevent.
 */
const buildEntries = (): string[] =>
  pkg.scripts.build.match(/src\/[^\s]+\.ts/g) ?? [];

/**
 * tsup names an output after the entry's path below `src/`, so
 * `src/parser/index.ts` becomes `dist/parser/index.js`. Mapping forward from
 * the entries and comparing sets is what makes a missing entry fail here
 * instead of failing on a user's machine.
 */
const outputsOf = (entries: readonly string[]): Set<string> => {
  const outputs = new Set<string>();
  for (const entry of entries) {
    const stem = entry.replace(/^src\//, '').replace(/\.ts$/, '');
    outputs.add(`./dist/${stem}.js`);
    outputs.add(`./dist/${stem}.d.ts`);
  }
  return outputs;
};

describe('the packaging contract', () => {
  const entries = buildEntries();
  const produced = outputsOf(entries);

  it('declares a build script with entries', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it('produces every file the exports map advertises', () => {
    const unproduced: string[] = [];

    for (const [subpath, target] of Object.entries(pkg.exports)) {
      if (!produced.has(target.import)) {
        unproduced.push(`${subpath} -> ${target.import}`);
      }
      if (!produced.has(target.types)) {
        unproduced.push(`${subpath} -> ${target.types} (types)`);
      }
    }

    // Named, not counted: the failure has to say which subpath a consumer's
    // import would break on.
    expect(unproduced).toEqual([]);
  });

  it('produces every file the bin map advertises', () => {
    const unproduced = Object.entries(pkg.bin)
      .filter(([, target]) => !produced.has(target))
      .map(([command, target]) => `${command} -> ${target}`);

    expect(unproduced).toEqual([]);
  });

  it('ships the directories the exports and bin targets live in', () => {
    // Every target is under `dist/`, which `files` must carry or `npm pack`
    // leaves the whole package empty of code.
    expect(pkg.files).toContain('dist');
  });

  /**
   * One build command, so there is nothing to keep in sync.
   *
   * `build:all` was a second tsup entry list. It held the seven compiler-phase
   * entries the exports map needed and `build` lacked, and lacked the seven
   * `build` had — and `release.yml` used it for the GitHub tarball while npm
   * got the other. Any new "build every entry" script recreates exactly that.
   */
  it('keeps a single release build command', () => {
    const releaseScripts = Object.keys(pkg.scripts).filter(
      (name) => name === 'build' || name.startsWith('build:')
    );

    // `build:watch` is a dev convenience and never produces a published
    // artefact, so it is the one sibling allowed.
    expect(releaseScripts.sort()).toEqual(['build', 'build:watch']);
  });

  it('is the script the release workflow actually runs', () => {
    const workflow = readFileSync(
      join(ROOT, '.github/workflows/release.yml'),
      'utf-8'
    );

    expect(workflow).not.toMatch(/npm run build:all/);
    expect(workflow).toMatch(/npm run build\b/);
  });
});

/** Every `.ts` file under `src/`, declarations excluded. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

/** One import a source file makes, as the compiler parses it. */
interface ImportSite {
  readonly specifier: string;
  /** `import()` — loaded when the call runs, never with the module. */
  readonly dynamic: boolean;
  /** `import type` / `export type`: erased, nothing is loaded. */
  readonly typeOnly: boolean;
}

/**
 * The imports of one file, from its syntax tree — never a regular
 * expression, which reads template text and comments as imports and cannot
 * tell `import()` from `import`.
 */
function importsOf(file: string): ImportSite[] {
  const cached = parsed.get(file);
  if (cached !== undefined) return cached;
  const sites = scanImports(file);
  parsed.set(file, sites);
  return sites;
}

/** Each file is parsed once for the whole suite: parsing is the cost. */
const parsed = new Map<string, ImportSite[]>();

function scanImports(file: string): ImportSite[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf-8'),
    ts.ScriptTarget.Latest,
    false
  );
  const sites: ImportSite[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly === true
        : node.isTypeOnly;
      sites.push({
        specifier: node.moduleSpecifier.text,
        dynamic: false,
        typeOnly,
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      sites.push({
        specifier: node.arguments[0].text,
        dynamic: true,
        typeOnly: false,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

const builtins = new Set(builtinModules);

/** The package a bare specifier names, or null for a relative or built-in one. */
function packageOf(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('node:')) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@')
    ? parts.slice(0, 2).join('/')
    : parts[0]!;
  return builtins.has(name) || name === pkg.name ? null : name;
}

/** The source file a relative specifier of `from` names. */
function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier.replace(/\.js$/, ''));
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * The packages loaded with `entry`: its static, non-type imports, followed
 * through every relative module they reach. A dynamic `import()` loads
 * nothing until it runs, and a type-only import loads nothing at all.
 */
function loadedWith(entry: string): Map<string, string> {
  const loaded = new Map<string, string>();
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const site of importsOf(file)) {
      if (site.dynamic || site.typeOnly) continue;
      const name = packageOf(site.specifier);
      if (name !== null) {
        if (!loaded.has(name)) {
          loaded.set(name, relative(ROOT, file).replace(/\\/g, '/'));
        }
        continue;
      }
      const next = resolveRelative(file, site.specifier);
      if (next !== null) pending.push(next);
    }
  }
  return loaded;
}

/**
 * The installed package carries what it loads (2026-12-09).
 *
 * `devDependencies` are not installed for a consumer, and an optional peer
 * dependency is installed only by a host that wants it. Measured by packing
 * the package and installing it with production dependencies only:
 * `@pcl/sdk` failed on `redis`, which the root reached statically through the
 * registry's Redis cache; and `yaml` — imported by codegen, the loader and
 * skills — loaded only because an OpenTelemetry package happened to depend on
 * it.
 */
describe('what a consumer installs', () => {
  const dependencies = new Set(Object.keys(pkg.dependencies));
  const optionalPeers = new Set(
    Object.entries(pkg.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta.optional === true)
      .map(([name]) => name)
  );
  const files = sourceFiles(join(ROOT, 'src'));

  // Parsing every file of `src/` is the whole cost (about 10 s on this host,
  // more under a full parallel run): done once here, with its own budget,
  // rather than inside whichever test happens to run first.
  beforeAll(() => {
    for (const file of files) importsOf(file);
  }, 120_000);

  it('loads with a module only packages every install carries', () => {
    const unmet: string[] = [];
    for (const file of files) {
      for (const site of importsOf(file)) {
        const name = packageOf(site.specifier);
        if (name === null || site.dynamic || site.typeOnly) continue;
        if (!dependencies.has(name)) {
          unmet.push(`${name} (${relative(ROOT, file).replace(/\\/g, '/')})`);
        }
      }
    }
    expect(unmet).toEqual([]);
  });

  it('loads an optional peer dependency only on use, through import()', () => {
    const undeclared: string[] = [];
    for (const file of files) {
      for (const site of importsOf(file)) {
        const name = packageOf(site.specifier);
        if (name === null || !site.dynamic) continue;
        if (!dependencies.has(name) && !optionalPeers.has(name)) {
          undeclared.push(
            `${name} (${relative(ROOT, file).replace(/\\/g, '/')})`
          );
        }
      }
    }
    expect(undeclared).toEqual([]);
  });

  it('declares each registry driver as an optional peer dependency', () => {
    for (const name of [
      'pg',
      'better-sqlite3',
      'redis',
      '@elastic/elasticsearch',
      '@opensearch-project/opensearch',
      'meilisearch',
    ]) {
      expect(optionalPeers.has(name), name).toBe(true);
      expect(dependencies.has(name), name).toBe(false);
    }
  });

  it.each(Object.entries(pkg.exports))(
    '%s loads no optional peer dependency',
    (_subpath, target) => {
      const entry = join(
        ROOT,
        target.import.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts')
      );
      expect(existsSync(entry), entry).toBe(true);
      const peers = [...loadedWith(entry)].filter(([name]) =>
        optionalPeers.has(name)
      );
      expect(peers).toEqual([]);
    }
  );

  it('keeps the network backends out of the package root', () => {
    const root = readFileSync(join(ROOT, 'src/index.ts'), 'utf-8');
    expect(root).not.toMatch(/from '\.\/registry'/);
    expect(root).toContain("from './registry/core'");
  });

  /**
   * The published declarations import these packages' types
   * (`dist/http/index.d.ts`: express, cors; `dist/index.d.ts`: semver), and
   * none ships its own: without its `@types` installed, a strict consumer's
   * build fails on our declarations (TS7016), and one with `skipLibCheck`
   * gets `any` in our public API. Read from the emitted declarations and
   * proved on a packed, production-only install (2026-12-09).
   */
  it.each(['@types/express', '@types/cors', '@types/semver'])(
    'installs %s, whose types the published declarations use',
    (name) => {
      expect(Object.keys(pkg.dependencies)).toContain(name);
    }
  );

  /**
   * `@pcl/sdk/http` (ADR-044 D8), `@pcl/sdk/registry` and `@pcl/sdk/loader` —
   * `createHotReloader` (ADR-008) was reachable from `src/loader/index.ts`
   * and documented in `docs/guides/HOT-RELOAD.md`, but `src/loader/index.ts`
   * was in neither the `build` entry list nor the `exports` map: a host
   * following that guide's `import { createHotReloader } from
   * '@pcl/sdk/loader'` got `ERR_MODULE_NOT_FOUND` from a real install.
   */
  it.each([
    ['./http', 'http'],
    ['./registry', 'registry'],
    ['./loader', 'loader'],
  ])('publishes %s', (subpath, dir) => {
    expect(pkg.exports[subpath]).toEqual({
      import: `./dist/${dir}/index.js`,
      types: `./dist/${dir}/index.d.ts`,
    });
  });
});
