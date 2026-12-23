/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an owned key is a folder of its owner, and nothing else (ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An interface's `fn` and an override are keyed `Owner::name`, and implemented
 * in `capabilities/<Owner>/<name>.*`. The resolver is the only place a key
 * becomes a path, so the same rules hold one level down: each segment is an
 * identifier and not a device name before the disk is asked, the owner's folder
 * is an exact entry whose real path stays in the folder, and two files for one
 * key are returned rather than arbitrated.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CapabilityImplementationError,
  createSubprocessCapability,
  DEFAULT_MAX_OUTPUT_BYTES,
  loadProjectCapabilities,
  ProjectCapabilityResolver,
  readSubprocessDescriptor,
} from '../../src/capabilities';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import {
  CAN_SYMLINK,
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
  type Project,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

function resolverFor(project: Project): ProjectCapabilityResolver {
  return new ProjectCapabilityResolver(project.root, project.dir);
}

/** `capabilities/<owner>/<file>`, created with its folder. */
function writeOwned(
  project: Project,
  owner: string,
  file: string,
  content: string
): string {
  mkdirSync(join(project.dir, owner), { recursive: true });
  const path = join(project.dir, owner, file);
  writeFileSync(path, content);
  return path;
}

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

describe("an owned key resolves in its owner's folder (T16)", () => {
  it('finds Searchable::search at capabilities/Searchable/search.ts', () => {
    const project = makeProject();
    const file = writeOwned(project, 'Searchable', 'search.ts', '');
    expect(resolverFor(project).resolve('Searchable::search')).toEqual([
      realpathSync(file),
    ]);
    expect(resolverFor(project).candidates('Searchable::search')).toContain(
      join(project.dir, 'Searchable', 'search.ts')
    );
  });

  it('does not answer for the bare name, nor the bare name for the owned key', () => {
    const project = makeProject();
    project.write('search.ts', '');
    expect(resolverFor(project).resolve('Searchable::search')).toEqual([]);
    writeOwned(project, 'Searchable', 'search.ts', '');
    expect(resolverFor(project).resolve('search')).toHaveLength(1);
  });

  it('reports a .ts and a .cap.json for one key, never arbitrating', () => {
    const project = makeProject();
    writeOwned(project, 'Searchable', 'search.ts', '');
    writeOwned(project, 'Searchable', 'search.cap.json', '{}');
    expect(resolverFor(project).resolve('Searchable::search')).toHaveLength(2);
  });

  it('matches the owner folder exactly: `searchable` is not `Searchable`', () => {
    const project = makeProject();
    writeOwned(project, 'searchable', 'search.ts', '');
    expect(resolverFor(project).resolve('Searchable::search')).toEqual([]);
  });

  it.each([
    ['a path in the owner', '../x::search'],
    ['a path in the name', 'Searchable::../search'],
    ['an empty owner', '::search'],
    ['an empty module segment', 'A::::search'],
    ['a path in a module segment', 'Tools::..::search'],
  ])('refuses %s before any disk access', (_, key) => {
    const project = makeProject();
    const error = refusal(() => resolverFor(project).resolve(key));
    expect(error.reason).toBe('invalid-name');
    expect(error.message).toContain('is not a capability key');
  });

  it.each(['con::search', 'Searchable::nul', 'LPT1::x'])(
    'refuses the Windows device name in %s',
    (key) => {
      const project = makeProject();
      const error = refusal(() => resolverFor(project).candidates(key));
      expect(error.reason).toBe('invalid-name');
      expect(error.message).toContain('Windows device name');
    }
  );

  it.skipIf(!CAN_SYMLINK)(
    'refuses an owner folder that is a link out of the implementation folder',
    () => {
      const project = makeProject();
      const elsewhere = temporaryDirectory('pcl-owner-elsewhere-');
      writeFileSync(join(elsewhere, 'search.ts'), '');
      symlinkSync(elsewhere, join(project.dir, 'Searchable'), 'junction');

      const error = refusal(() =>
        resolverFor(project).resolve('Searchable::search')
      );
      expect(error.reason).toBe('outside-folder');
      expect(error.message).toContain(
        "an owner's or a module's folder is held inside it"
      );
    }
  );

  it.skipIf(!CAN_SYMLINK)(
    'refuses a file in the owner folder that links out of it',
    () => {
      const project = makeProject();
      const outside = join(project.root, 'elsewhere.ts');
      writeFileSync(outside, '');
      mkdirSync(join(project.dir, 'Searchable'));
      symlinkSync(
        outside,
        join(project.dir, 'Searchable', 'search.ts'),
        'file'
      );

      const error = refusal(() =>
        resolverFor(project).resolve('Searchable::search')
      );
      expect(error.reason).toBe('outside-folder');
    }
  );

  it('keeps the folder scan at the top level: a helper subfolder is not a capability', () => {
    const project = makeProject();
    project.write('alpha.ts', '');
    writeOwned(project, 'lib', 'helpers.ts', 'export const x = 1;');
    expect(resolverFor(project).implementedNames()).toEqual(['alpha']);
  });
});

describe('the loader loads an owned key under that key', () => {
  it('registers the handler of capabilities/Searchable/search.mjs as Searchable::search', async () => {
    const project = makeProject();
    writeOwned(
      project,
      'Searchable',
      'search.mjs',
      'export default async () => ({ hits: ["owned"] });'
    );
    const load = await loadProjectCapabilities({
      resolver: resolverFor(project),
      names: ['Searchable::search'],
      onStderr: () => {},
    });
    expect(load.failures).toEqual([]);
    expect([...load.handlers.keys()]).toEqual(['Searchable::search']);
    expect(
      await load.handlers.get('Searchable::search')!(
        { q: 'x' },
        { persona: 'L' }
      )
    ).toEqual({ hits: ['owned'] });
  });
});

describe('the subprocess request carries the implementation key (T18)', () => {
  it('sends "capability": "Searchable::search", from the implementation root', async () => {
    const project = makeProject();
    project.write(
      'echo.mjs',
      `let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ ok: true, result: { request: JSON.parse(input), cwd: process.cwd() } }));
});`
    );
    const descriptor = writeOwned(
      project,
      'Searchable',
      'search.cap.json',
      JSON.stringify({ run: [process.execPath, 'echo.mjs'] })
    );
    const handler = createSubprocessCapability(
      'Searchable::search',
      readSubprocessDescriptor('Searchable::search', descriptor),
      { cwd: project.dir, onStderr: () => {} }
    );

    const result = (await handler({ q: 'x' }, { persona: 'Librarian' })) as {
      request: unknown;
      cwd: string;
    };
    expect(result.request).toEqual({
      capability: 'Searchable::search',
      arguments: { q: 'x' },
      persona: 'Librarian',
    });
    expect(result.cwd.toLowerCase()).toBe(project.dir.toLowerCase());
    expect(DEFAULT_MAX_OUTPUT_BYTES).toBeGreaterThan(0);
  });
});

describe('a key re-homed by an override says where its file went (T3b)', () => {
  it('names the stale bare file when an override has none of its own', () => {
    const project = makeProject();
    project.write('search.ts', '');
    writeOwned(project, 'Searchable', 'search.ts', '');
    const parsed =
      parse(`interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona A implements Searchable { intent: "x" fn search(q: String) -> { hits: Array<String> } }`);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');

    const analysis = analyze(parsed.value.program, {
      capabilityImplementations: resolverFor(project),
    });
    const errors = analysis.ok ? analysis.value.errors : analysis.error;
    expect(errors.map((error) => error.code)).toEqual([
      ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION,
    ]);
    expect(errors[0]!.message).toContain(
      "'search' in A overrides the 'search' it inherits"
    );
    expect(errors[0]!.message).toContain('capabilities/A/search.ts');
    expect(errors[0]!.message).toContain(
      realpathSync(join(project.dir, 'search.ts'))
    );
    expect(errors[0]!.message).toContain('implements a different capability');
  });
});
