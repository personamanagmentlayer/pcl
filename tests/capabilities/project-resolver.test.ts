/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Declared name → file, and nothing else (ADR-026 D4, D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The resolver is the only place a declared name becomes a path. These tests
 * pin the four Security Analyst conditions that live here: no `.pcl` string in
 * a path (a non-identifier is refused before the filesystem is asked), the
 * folder comes from the manifest and stays in the project, exactly one file
 * per name (two are returned, never arbitrated), and the real path — symlinks
 * followed — is confined to the folder.
 *
 * Every assertion on a refusal names its `reason` and the actionable part of
 * its message: a test that only checked "it threw" would pass on the wrong
 * refusal.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CapabilityImplementationError,
  createProjectCapabilityResolver,
  implementationKindOf,
  ProjectCapabilityResolver,
  resolveImplementationDir,
} from '../../src/capabilities';
import {
  CAN_SYMLINK,
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

/** The refusal `act` throws, asserted to be a classified one. */
function refusal(act: () => unknown): CapabilityImplementationError {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(CapabilityImplementationError);
    return error as CapabilityImplementationError;
  }
  throw new Error(
    'expected a CapabilityImplementationError, nothing was thrown'
  );
}

function resolverFor(project: { root: string; dir: string }) {
  return new ProjectCapabilityResolver(project.root, project.dir);
}

describe('a declared name resolves to its one file', () => {
  it.each(['.ts', '.js', '.mjs', '.cap.json'])(
    'finds analyze%s and returns its real path',
    (suffix) => {
      const project = makeProject();
      const file = project.write(`analyze${suffix}`, '');

      expect(resolverFor(project).resolve('analyze')).toEqual([
        realpathSync(file),
      ]);
    }
  );

  it('classifies .cap.json as a subprocess and every other suffix as ESM', () => {
    expect(implementationKindOf('/p/capabilities/a.cap.json')).toBe(
      'subprocess'
    );
    expect(implementationKindOf('/p/capabilities/a.ts')).toBe('esm');
    expect(implementationKindOf('/p/capabilities/a.js')).toBe('esm');
    expect(implementationKindOf('/p/capabilities/a.mjs')).toBe('esm');
  });

  it('returns nothing, and lists the four files to create, when none exists', () => {
    const project = makeProject();
    const resolver = resolverFor(project);

    expect(resolver.resolve('analyze')).toEqual([]);
    expect(resolver.candidates('analyze')).toEqual([
      join(project.dir, 'analyze.ts'),
      join(project.dir, 'analyze.js'),
      join(project.dir, 'analyze.mjs'),
      join(project.dir, 'analyze.cap.json'),
    ]);
  });

  it('returns nothing when the folder does not exist at all', () => {
    const project = makeProject();
    const resolver = new ProjectCapabilityResolver(
      project.root,
      join(project.root, 'missing')
    );

    expect(resolver.resolve('analyze')).toEqual([]);
    expect(resolver.implementedNames()).toEqual([]);
  });

  it('returns every file when two implement one name — never picks one', () => {
    const project = makeProject();
    const ts = project.write('analyze.ts', '');
    const json = project.write('analyze.cap.json', '{}');

    expect(resolverFor(project).resolve('analyze')).toEqual([
      realpathSync(ts),
      realpathSync(json),
    ]);
  });

  it('matches the declared name exactly, whatever the filesystem case rules', () => {
    // Windows and macOS compare names case-insensitively. A resolver that
    // asked `existsSync` found `Analyze.mjs` for a declared `analyze` there and
    // not on Linux — the same project passed D5 on one machine and failed on
    // another, and the path it returned carried the declared casing, which is
    // not the file's name.
    const project = makeProject();
    const file = project.write('Analyze.mjs', '');
    const resolver = resolverFor(project);

    expect(resolver.resolve('analyze')).toEqual([]);
    expect(resolver.resolve('Analyze')).toEqual([realpathSync(file)]);
    expect(resolver.implementedNames()).toEqual(['Analyze']);
  });
});

describe('a name that is not an identifier never reaches the filesystem', () => {
  it.each([
    ['../secret', 'traversal'],
    ['a/b', 'a forward slash'],
    ['a\\b', 'a backslash'],
    ['', 'the empty string'],
    ['1abc', 'a leading digit'],
    ['a.b', 'a dot'],
    ['a-b', 'a hyphen'],
    ['a b', 'a space'],
  ])('refuses %j (%s) with invalid-name', (name) => {
    const project = makeProject();
    // A real file sits where the traversal would land: had the resolver asked
    // the filesystem, it would have found it and answered something else.
    writeFileSync(join(project.root, 'secret.ts'), '');
    const resolver = resolverFor(project);

    for (const act of [
      () => resolver.resolve(name),
      () => resolver.candidates(name),
    ]) {
      const error = refusal(act);
      expect(error.reason).toBe('invalid-name');
      expect(error.capability).toBe(name);
      expect(error.message).toBe(
        `"${name}" is not a capability key — identifiers joined by :: (name, Owner::name, Module::Owner::name), none of them a Windows device name — ` +
          'so it is not resolved to a file at all: a capability is found by its declared name, never by a path'
      );
    }
  });
});

describe('the folder comes from the manifest and stays in the project', () => {
  it('defaults to <root>/capabilities', () => {
    const project = makeProject();

    expect(resolveImplementationDir(project.root)).toBe(
      join(project.root, 'capabilities')
    );
  });

  it('honours capabilities.dir', () => {
    const project = makeProject({ capabilities: { dir: 'impl/caps' } });
    mkdirSync(join(project.root, 'impl', 'caps'), { recursive: true });
    const file = join(project.root, 'impl', 'caps', 'analyze.mjs');
    writeFileSync(file, '');

    const resolver = createProjectCapabilityResolver(project.root);

    expect(resolver?.dir).toBe(join(project.root, 'impl', 'caps'));
    expect(resolver?.resolve('analyze')).toEqual([realpathSync(file)]);
  });

  it('accepts a folder whose name merely starts with two dots', () => {
    // `..caps` is a sibling-free child of the root, not an escape.
    const project = makeProject({ capabilities: { dir: '..caps' } });

    expect(resolveImplementationDir(project.root)).toBe(
      join(project.root, '..caps')
    );
  });

  it('finds the project from a directory below its root', () => {
    const project = makeProject();
    const deep = join(project.root, 'src', 'a');
    mkdirSync(deep, { recursive: true });

    const resolver = createProjectCapabilityResolver(deep);

    expect(resolver?.root).toBe(project.root);
    expect(resolver?.dir).toBe(project.dir);
  });

  it.each([
    ['../outside', 'points outside the project (../outside)'],
    ['a/../../outside', 'points outside the project (a/../../outside)'],
    ['.', 'points outside the project (.)'],
  ])('refuses capabilities.dir %j', (dir, detail) => {
    const project = makeProject({ capabilities: { dir } });

    const error = refusal(() => resolveImplementationDir(project.root));

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.capability).toBe('(manifest)');
    expect(error.file).toBe(join(project.root, 'pcl.json'));
    expect(error.message).toContain(detail);
    expect(error.message).toContain('implementations live in the project');
  });

  it('refuses an absolute capabilities.dir', () => {
    const absolute = join(temporaryDirectory('pcl-abs-'), 'caps');
    const project = makeProject({ capabilities: { dir: absolute } });

    const error = refusal(() => resolveImplementationDir(project.root));

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.message).toContain(
      `must be relative to the project, got the absolute path ${absolute}`
    );
  });

  it.each([
    ['', '""'],
    ['   ', '"   "'],
    [42, '42'],
    [null, 'null'],
  ])(
    'refuses capabilities.dir %j as not a non-empty relative path',
    (dir, shown) => {
      const project = makeProject({ capabilities: { dir } });

      const error = refusal(() => resolveImplementationDir(project.root));

      expect(error.reason).toBe('invalid-descriptor');
      expect(error.message).toContain(
        `"capabilities.dir" in ${join(project.root, 'pcl.json')} must be a non-empty relative path, got ${shown}`
      );
    }
  );

  it('refuses a pcl.json that is not JSON rather than inventing a folder', () => {
    const root = temporaryDirectory('pcl-badjson-');
    writeFileSync(join(root, 'pcl.json'), '{ not json');

    const error = refusal(() => createProjectCapabilityResolver(root));

    expect(error.reason).toBe('invalid-descriptor');
    expect(error.message).toBe(
      `${join(root, 'pcl.json')} is not valid JSON, so the capability implementation folder cannot be read`
    );
  });

  it('answers null outside any project, so nothing is implemented', () => {
    // tmpdir's ancestors carry no marker on this host except the home
    // directory's `.pcl`, which `findProjectRoot` never counts as a project.
    const loose = temporaryDirectory('pcl-noproject-');

    expect(createProjectCapabilityResolver(loose)).toBeNull();
  });
});

describe('implementedNames lists what the folder holds', () => {
  it('top-level files with a known suffix and an identifier base name, sorted', () => {
    const project = makeProject();
    project.write('zeta.cap.json', '{}');
    project.write('alpha.ts', '');
    project.write('alpha.mjs', '');
    project.write('my-helper.ts', ''); // no declaration can name it
    project.write('README.md', '');
    mkdirSync(join(project.dir, 'lib'));
    writeFileSync(join(project.dir, 'lib', 'shared.ts'), '');

    expect(resolverFor(project).implementedNames()).toEqual(['alpha', 'zeta']);
  });
});

describe('D7: the real path stays inside the folder', () => {
  it.skipIf(!CAN_SYMLINK)(
    'refuses a file symlink that leaves the folder',
    () => {
      const project = makeProject();
      const outside = join(project.root, 'elsewhere.mjs');
      writeFileSync(outside, 'export default async () => 1;');
      const link = join(project.dir, 'analyze.mjs');
      symlinkSync(outside, link, 'file');

      const error = refusal(() => resolverFor(project).resolve('analyze'));

      expect(error.reason).toBe('outside-folder');
      expect(error.capability).toBe('analyze');
      expect(error.file).toBe(link);
      expect(error.message).toContain(
        `"analyze" resolves to ${realpathSync(outside)}, which is outside the implementation folder ${realpathSync(project.dir)}`
      );
      expect(error.message).toContain('a link out of the folder is refused');
    }
  );

  it.skipIf(!CAN_SYMLINK)(
    'accepts a symlink that stays inside the folder',
    () => {
      const project = makeProject();
      mkdirSync(join(project.dir, 'lib'));
      const target = join(project.dir, 'lib', 'analyze.mjs');
      writeFileSync(target, 'export default async () => 1;');
      symlinkSync(target, join(project.dir, 'analyze.mjs'), 'file');

      expect(resolverFor(project).resolve('analyze')).toEqual([
        realpathSync(target),
      ]);
    }
  );

  it.skipIf(!CAN_SYMLINK)(
    'refuses a folder that is itself a link out of the project',
    () => {
      // The manifest check is lexical: `capabilities` passes it. Without a check
      // on the real folder, a link would make the whole folder a door out.
      const project = makeProject();
      const elsewhere = temporaryDirectory('pcl-elsewhere-');
      writeFileSync(
        join(elsewhere, 'analyze.mjs'),
        'export default async () => 1;'
      );
      const linked = join(project.root, 'linked');
      symlinkSync(elsewhere, linked, 'junction');
      const resolver = new ProjectCapabilityResolver(project.root, linked);

      const error = refusal(() => resolver.resolve('analyze'));

      expect(error.reason).toBe('outside-folder');
      expect(error.capability).toBe('analyze');
      expect(error.message).toContain(
        `the implementation folder ${linked} resolves to ${realpathSync(elsewhere)}, which is outside the project ${realpathSync(project.root)}`
      );
    }
  );
});
