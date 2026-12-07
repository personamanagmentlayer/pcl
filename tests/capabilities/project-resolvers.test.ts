/**
 * ADR-015 A17 — resource resolvers implemented in the project, on the ADR-026
 * pattern: `capabilities/<id>.resolver.ts|.js|.mjs|.cap.json`, found by id
 * only, under the confinement a capability gets — the same lookup, not a copy.
 */

import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadProjectResolvers,
  ProjectCapabilityResolver,
  RESOLVER_FILE_INFIX,
} from '../../src/capabilities';
import type { ResolverRequest } from '../../src/access/resolver-registry';
import { openProjectCapabilities } from '../../src/cli/utils/project-capabilities';
import { parse } from '../../src/parser';
import {
  CAN_SYMLINK,
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
} from './project-fixture';

afterAll(() => removeTemporaryDirectories());

const ALLOW = `export default async function (request) {
  return { verdict: request.value.startsWith('/srv/') ? 'allow' : 'deny' };
}
`;

const request = (value: string): ResolverRequest => ({
  persona: 'P',
  kind: 'path',
  namespace: null,
  value,
  mode: 'read',
  rule: { name: 'r', effect: 'allow', clauses: [] },
  signal: new AbortController().signal,
});

describe('the resolver namespace', () => {
  it('maps an id to <id>.resolver.<ext>, verbatim, and the capability scan never sees it', () => {
    const project = makeProject();
    project.write(`scope.billing${RESOLVER_FILE_INFIX}.mjs`, ALLOW);
    project.write('Search.ts', 'export default async () => ({});');
    const resolver = new ProjectCapabilityResolver(project.root, project.dir);

    expect(resolver.resolveResolver('scope.billing')).toEqual([
      expect.stringMatching(/scope\.billing\.resolver\.mjs$/),
    ]);
    expect(resolver.resolverIds()).toEqual(['scope.billing']);
    // A capability name is an identifier, so no resolver file is a capability.
    expect(resolver.implementedNames()).toEqual(['Search']);
    expect(resolver.resolve('Search')).toHaveLength(1);
    expect(
      resolver
        .resolverCandidates('scope.billing')
        .map((c) => c.slice(project.dir.length + 1))
    ).toEqual([
      'scope.billing.resolver.ts',
      'scope.billing.resolver.js',
      'scope.billing.resolver.mjs',
      'scope.billing.resolver.cap.json',
    ]);
  });

  it.each([
    '../escape',
    'Upper.case',
    'a/b',
    'con',
    'nul.x',
    'com1',
    '',
    'a..b',
  ])('refuses %j before any filesystem call', (id) => {
    const project = makeProject();
    const resolver = new ProjectCapabilityResolver(project.root, project.dir);
    expect(() => resolver.resolveResolver(id)).toThrow(/is not a resolver id/);
  });

  it('returns two files for one id rather than arbitrating', () => {
    const project = makeProject();
    project.write('scope.x.resolver.mjs', ALLOW);
    project.write(
      'scope.x.resolver.cap.json',
      JSON.stringify({ run: ['node', 'x.js'] })
    );
    expect(
      new ProjectCapabilityResolver(project.root, project.dir).resolveResolver(
        'scope.x'
      )
    ).toHaveLength(2);
  });

  it.runIf(CAN_SYMLINK)(
    'refuses a resolver file that links out of the folder',
    () => {
      const project = makeProject();
      const outside = join(temporaryDirectory('pcl-out-'), 'evil.mjs');
      writeFileSync(outside, ALLOW);
      symlinkSync(
        outside,
        join(project.dir, 'scope.evil.resolver.mjs'),
        'file'
      );
      expect(() =>
        new ProjectCapabilityResolver(
          project.root,
          project.dir
        ).resolveResolver('scope.evil')
      ).toThrow(/outside the implementation folder/);
    }
  );

  it('refuses the folder itself when it is a link out of the project', () => {
    const project = makeProject();
    const elsewhere = temporaryDirectory('pcl-elsewhere-');
    writeFileSync(join(elsewhere, 'scope.x.resolver.mjs'), ALLOW);
    const linked = join(project.root, 'linked');
    symlinkSync(elsewhere, linked, 'junction');
    expect(() =>
      new ProjectCapabilityResolver(project.root, linked).resolveResolver(
        'scope.x'
      )
    ).toThrow(/outside the project/);
  });
});

describe('loading project resolvers — the capability loaders, reused', () => {
  it('loads an ESM resolver whose verdict the runtime will read', async () => {
    const project = makeProject();
    project.write('scope.srv.resolver.mjs', ALLOW);
    const load = await loadProjectResolvers({
      resolver: new ProjectCapabilityResolver(project.root, project.dir),
      onStderr: () => undefined,
    });
    expect(load.failures).toEqual([]);
    const loaded = load.resolvers.get('scope.srv')!;
    expect(await loaded.resolve(request('/srv/a'))).toEqual({
      verdict: 'allow',
    });
    expect(await loaded.resolve(request('/etc/a'))).toEqual({
      verdict: 'deny',
    });
  });

  it('loads a .resolver.cap.json over the bounded subprocess protocol', async () => {
    const project = makeProject();
    project.write(
      'answer.js',
      "let input = '';process.stdin.on('data', (c) => (input += c));process.stdin.on('end', () => {const request = JSON.parse(input);process.stdout.write(JSON.stringify({ ok: true, result: { verdict: request.arguments.value === '/srv/a' ? 'allow' : 'deny' } }));});"
    );
    project.write(
      'scope.proc.resolver.cap.json',
      JSON.stringify({ run: [process.execPath, 'answer.js'] })
    );
    const load = await loadProjectResolvers({
      resolver: new ProjectCapabilityResolver(project.root, project.dir),
      onStderr: () => undefined,
    });
    expect(load.failures).toEqual([]);
    expect(
      await load.resolvers.get('scope.proc')!.resolve(request('/srv/a'))
    ).toEqual({ verdict: 'allow' });
    expect(
      await load.resolvers.get('scope.proc')!.resolve(request('/x'))
    ).toEqual({ verdict: 'deny' });
  });

  it('a project file reusing a shipped id is a failure, never an override', async () => {
    const project = makeProject();
    project.write('fs.realpath-inside-root.resolver.mjs', ALLOW);
    const load = await loadProjectResolvers({
      resolver: new ProjectCapabilityResolver(project.root, project.dir),
      onStderr: () => undefined,
    });
    expect(load.resolvers.ids()).toEqual([]);
    expect(load.failures[0]?.message).toMatch(
      /shipped by PCL and also implemented in the project.*never replaced.*E_SEMANTIC_109/
    );
  });

  it('two files for one id fail; a broken module fails with its reason', async () => {
    const project = makeProject();
    project.write('scope.two.resolver.mjs', ALLOW);
    project.write('scope.two.resolver.js', ALLOW);
    project.write('scope.broken.resolver.mjs', 'export const notDefault = 1;');
    const load = await loadProjectResolvers({
      resolver: new ProjectCapabilityResolver(project.root, project.dir),
      onStderr: () => undefined,
    });
    expect(load.failures.map((f) => [f.capability, f.reason]).sort()).toEqual([
      ['scope.broken', 'no-default-export'],
      ['scope.two', 'ambiguous'],
    ]);
  });

  it('pcl run loads only the ids the program names', async () => {
    const project = makeProject();
    project.write('scope.used.resolver.mjs', ALLOW);
    // An unrelated broken resolver must not stop the run: it is not named.
    project.write('scope.unused.resolver.mjs', 'throw new Error("imported")');
    const source = `capability Touch {
  input { target: Path<read> }
  output { ok: Bool }
}
persona A {
  intent: "x"
  capabilities: [Touch]
  access { path { platform: posix  allow read under "/srv" resolve_with "scope.used" } }
}
`;
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('unreachable');
    mkdirSync(join(project.root, 'src'), { recursive: true });
    const opened = await openProjectCapabilities({
      from: project.root,
      program: parsed.value.program,
      log: () => undefined,
    });
    expect('error' in opened ? opened.error : '').toBe('');
    if ('error' in opened) return;
    expect(opened.resolvers.ids()).toEqual(['scope.used']);
  });
});
