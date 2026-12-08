/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The project's folder becomes the runtime's handler map (ADR-026 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three properties:
 *
 *   - failures are **collected**, each classified, so an author with three
 *     broken files reads three messages in one run;
 *   - given the names a program declares, nothing else is **imported** —
 *     proved by a module whose import has a visible side effect;
 *   - the union with the host's handlers refuses a collision instead of
 *     choosing a winner.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  CapabilityImplementationError,
  loadProjectCapabilities,
  ProjectCapabilityResolver,
  unionCapabilities,
} from '../../src/capabilities';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  makeProject,
  removeTemporaryDirectories,
  type Project,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

const CONTEXT = { persona: 'SEC' } as const;

/** A module that answers its own name, and records that it was imported. */
function sideEffectModule(name: string): string {
  return `import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
writeFileSync(fileURLToPath(new URL('imported-${name}.txt', import.meta.url)), '1');
export default async () => ({ from: '${name}' });
`;
}

function load(project: Project, names?: readonly string[]) {
  return loadProjectCapabilities({
    resolver: new ProjectCapabilityResolver(project.root, project.dir),
    onStderr: () => undefined,
    ...(names === undefined ? {} : { names }),
  });
}

describe('loadProjectCapabilities', () => {
  it('loads every top-level implementation when no names are given', async () => {
    const project = makeProject();
    project.write('alpha.mjs', sideEffectModule('alpha'));
    project.write('beta.mjs', sideEffectModule('beta'));

    const result = await load(project);

    expect(result.failures).toEqual([]);
    expect([...result.handlers.keys()]).toEqual(['alpha', 'beta']);
    await expect(result.handlers.get('beta')!({}, CONTEXT)).resolves.toEqual({
      from: 'beta',
    });
  });

  it('given declared names, imports only those — nothing undeclared runs', async () => {
    const project = makeProject();
    project.write('alpha.mjs', sideEffectModule('alpha'));
    project.write('undeclared.mjs', sideEffectModule('undeclared'));

    const result = await load(project, ['alpha']);

    expect(result.failures).toEqual([]);
    expect([...result.handlers.keys()]).toEqual(['alpha']);
    expect(existsSync(join(project.dir, 'imported-alpha.txt'))).toBe(true);
    expect(existsSync(join(project.dir, 'imported-undeclared.txt'))).toBe(
      false
    );
  });

  it('a declared name with no file is skipped, not reported twice (D5 is the analyzer’s)', async () => {
    const project = makeProject();

    const result = await load(project, ['hostImplemented']);

    expect(result.failures).toEqual([]);
    expect(result.handlers.size).toBe(0);
  });

  it('loads a .cap.json as a subprocess handler running in the folder', async () => {
    const project = makeProject();
    // In a subfolder: every top-level .mjs of the folder is an implementation
    // by its placement, and a helper script there would be loaded as one.
    mkdirSync(join(project.dir, 'bin'));
    project.write(
      join('bin', 'impl.mjs'),
      `let i = ''; process.stdin.on('data', (c) => { i += c; });
process.stdin.on('end', () => { process.stderr.write('hello stderr'); process.stdout.write(JSON.stringify({ ok: true, result: JSON.parse(i) })); });`
    );
    project.write(
      'analyze.cap.json',
      JSON.stringify({
        run: [process.execPath, join('bin', 'impl.mjs')],
        timeoutMs: 10_000,
      })
    );
    const logged: unknown[] = [];

    const result = await loadProjectCapabilities({
      resolver: new ProjectCapabilityResolver(project.root, project.dir),
      onStderr: (event) => logged.push(event),
    });

    expect(result.failures).toEqual([]);
    await expect(
      result.handlers.get('analyze')!({ target: 't' }, CONTEXT)
    ).resolves.toEqual({
      capability: 'analyze',
      arguments: { target: 't' },
      persona: 'SEC',
    });
    expect(logged).toEqual([
      { capability: 'analyze', persona: 'SEC', text: 'hello stderr' },
    ]);
  });

  it('collects every failure, each classified, and still loads the good ones', async () => {
    const project = makeProject();
    project.write('good.mjs', 'export default async () => 1;');
    const noDefault = project.write('nodefault.mjs', 'export const x = 1;');
    project.write('twice.mjs', 'export default async () => 1;');
    project.write('twice.cap.json', '{"run":["x"]}');
    const badDescriptor = project.write(
      'badjson.cap.json',
      '{"run":"python3 x.py"}'
    );

    const result = await load(project);

    expect([...result.handlers.keys()]).toEqual(['good']);
    expect(result.failures.map((f) => [f.capability, f.reason])).toEqual([
      ['badjson', 'invalid-descriptor'],
      ['nodefault', 'no-default-export'],
      ['twice', 'ambiguous'],
    ]);
    const byName = new Map(result.failures.map((f) => [f.capability, f]));
    expect(byName.get('nodefault')!.message).toContain(noDefault);
    expect(byName.get('badjson')!.message).toContain(badDescriptor);
    expect(byName.get('twice')!.message).toMatch(
      /^"twice" has 2 implementations — .*twice\.mjs, .*twice\.cap\.json\. Exactly one file implements one name; which of these wins is not a question this resolves for you$/
    );
  });

  it('reports a name that is not an identifier as invalid-name', async () => {
    const project = makeProject();

    const result = await load(project, ['../escape']);

    expect(result.handlers.size).toBe(0);
    expect(result.failures).toEqual([
      {
        capability: '../escape',
        reason: 'invalid-name',
        message:
          '"../escape" is not a capability key — identifiers joined by :: (name, Owner::name, Module::Owner::name), none of them a Windows device name — ' +
          'so it is not resolved to a file at all: a capability is found by its declared name, never by a path',
      },
    ]);
  });

  it('deduplicates and sorts declared names, so two runs agree', async () => {
    const project = makeProject();
    project.write('b.mjs', 'export default async () => 1;');
    project.write('a.mjs', 'export default async () => 1;');

    const result = await load(project, ['b', 'a', 'b']);

    expect([...result.handlers.keys()]).toEqual(['a', 'b']);
  });
});

describe('unionCapabilities', () => {
  const handler: CapabilityHandler = async () => 'h';

  it('merges disjoint project and host handlers', () => {
    const project = new Map([['analyze', handler]]);
    const host = new Map([['search', handler]]);

    expect([...unionCapabilities(project, host).keys()]).toEqual([
      'analyze',
      'search',
    ]);
  });

  it('refuses a name implemented by both, naming it, instead of picking one', () => {
    const project = new Map([
      ['analyze', handler],
      ['scan', handler],
    ]);
    const host = new Map([
      ['scan', handler],
      ['analyze', handler],
      ['search', handler],
    ]);

    let thrown: unknown;
    try {
      unionCapabilities(project, host);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CapabilityImplementationError);
    const error = thrown as CapabilityImplementationError;
    expect(error.reason).toBe('ambiguous');
    expect(error.capability).toBe('scan');
    expect(error.message).toBe(
      '"scan", "analyze" are implemented both in this project and by the host that passed a handler in. ' +
        'Remove one of the two: silently preferring either would run code the other author was not looking at'
    );
  });

  it('uses the singular for one collision', () => {
    const error = (() => {
      try {
        unionCapabilities(new Map([['a', handler]]), new Map([['a', handler]]));
      } catch (caught) {
        return caught as CapabilityImplementationError;
      }
      throw new Error('expected a collision refusal');
    })();

    expect(error.message.startsWith('"a" is implemented both')).toBe(true);
  });
});
