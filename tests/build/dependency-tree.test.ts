/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Build Tests: dependency tree analysis
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `checkDependencyConflicts`, `validateDependencyTree` and
 * `calculateInstallOrder` are the parts of the resolver that reason about a
 * tree rather than talk to a registry, and the parts a wrong answer from which
 * is silent: a missed conflict installs two versions, a wrong order installs a
 * package before what it needs.
 *
 * The resolving side is no longer a stub — it answered '1.0.0' for every range
 * until 2026-10-01 — so it is exercised here too, against a `VersionSource` the
 * test supplies. `tests/build/semver-range.test.ts` covers the arithmetic.
 */

import type { PCLPackage } from '../../src/build/package-format';
import {
  calculateInstallOrder,
  resolveDependencies,
  checkDependencyConflicts,
  validateDependencyTree,
  type DependencyNode,
  type DependencyTree,
} from '../../src/build/dependency-resolver';

function node(
  name: string,
  version: string,
  dependencies: DependencyNode[] = [],
  devDependencies: DependencyNode[] = []
): DependencyNode {
  return {
    name,
    version,
    versionSpec: version,
    resolved: `https://registry.example/${name}/-/${name}-${version}.tgz`,
    dependencies: new Map(dependencies.map((d) => [d.name, d])),
    devDependencies: new Map(devDependencies.map((d) => [d.name, d])),
  };
}

function tree(root: DependencyNode): DependencyTree {
  const flattened = new Map<string, DependencyNode>();
  const walk = (current: DependencyNode) => {
    for (const dep of [
      ...current.dependencies.values(),
      ...current.devDependencies.values(),
    ]) {
      if (!flattened.has(dep.name)) {
        flattened.set(dep.name, dep);
        walk(dep);
      }
    }
  };
  walk(root);
  return { root, flattened, unknownManifests: [], manifestsUnread: false };
}

describe('checkDependencyConflicts', () => {
  it('reports nothing when every package appears at one version', () => {
    const shared = node('shared', '1.2.0');
    const subject = tree(
      node('app', '1.0.0', [node('left', '1.0.0', [shared]), shared])
    );

    expect(checkDependencyConflicts(subject)).toEqual([]);
  });

  it('reports a package required at two versions', () => {
    const subject = tree(
      node('app', '1.0.0', [
        node('left', '1.0.0', [node('shared', '1.2.0')]),
        node('right', '1.0.0', [node('shared', '2.0.0')]),
      ])
    );

    const conflicts = checkDependencyConflicts(subject);

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].package).toBe('shared');
    expect(conflicts[0].versions.sort()).toEqual(['1.2.0', '2.0.0']);
  });

  it('sees a conflict between a dependency and a dev dependency', () => {
    const subject = tree(
      node('app', '1.0.0', [node('shared', '1.0.0')], [node('shared', '3.0.0')])
    );

    expect(checkDependencyConflicts(subject)).toEqual([
      { package: 'shared', versions: ['1.0.0', '3.0.0'] },
    ]);
  });

  it('reports every conflicting package, not just the first', () => {
    const subject = tree(
      node('app', '1.0.0', [
        node('left', '1.0.0', [node('a', '1.0.0'), node('b', '1.0.0')]),
        node('right', '1.0.0', [node('a', '2.0.0'), node('b', '2.0.0')]),
      ])
    );

    expect(
      checkDependencyConflicts(subject)
        .map((c) => c.package)
        .sort()
    ).toEqual(['a', 'b']);
  });

  it('handles a package with no dependencies at all', () => {
    expect(checkDependencyConflicts(tree(node('app', '1.0.0')))).toEqual([]);
  });
});

describe('validateDependencyTree', () => {
  it('accepts an acyclic tree', () => {
    const subject = tree(
      node('app', '1.0.0', [node('left', '1.0.0', [node('leaf', '1.0.0')])])
    );

    expect(validateDependencyTree(subject)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('accepts the same package reached twice by different paths', () => {
    const shared = node('shared', '1.0.0');
    const subject = tree(
      node('app', '1.0.0', [
        node('left', '1.0.0', [shared]),
        node('right', '1.0.0', [shared]),
      ])
    );

    expect(validateDependencyTree(subject).valid).toBe(true);
  });

  it('reports a cycle and the path that closes it', () => {
    const loop = node('loop', '1.0.0');
    loop.dependencies.set('loop', loop);
    const subject = tree(node('app', '1.0.0', [loop]));

    const result = validateDependencyTree(subject);

    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain('Circular dependency');
    expect(result.errors[0]).toContain('loop@1.0.0');
  });

  it('reports a cycle through an intermediate package', () => {
    const a = node('a', '1.0.0');
    const b = node('b', '1.0.0', [a]);
    a.dependencies.set('b', b);
    const subject = tree(node('app', '1.0.0', [a]));

    const result = validateDependencyTree(subject);

    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toContain('a@1.0.0');
  });

  it('follows dev dependencies too', () => {
    const dev = node('dev', '1.0.0');
    dev.devDependencies.set('dev', dev);
    const subject = tree(node('app', '1.0.0', [], [dev]));

    expect(validateDependencyTree(subject).valid).toBe(false);
  });
});

describe('calculateInstallOrder', () => {
  it('installs a dependency before the package that needs it', () => {
    const subject = tree(
      node('app', '1.0.0', [node('left', '1.0.0', [node('leaf', '1.0.0')])])
    );

    const order = calculateInstallOrder(subject);

    expect(order.indexOf('leaf@1.0.0')).toBeLessThan(
      order.indexOf('left@1.0.0')
    );
    expect(order.at(-1)).toBe('app@1.0.0');
  });

  it('lists a shared dependency once', () => {
    const shared = node('shared', '1.0.0');
    const subject = tree(
      node('app', '1.0.0', [
        node('left', '1.0.0', [shared]),
        node('right', '1.0.0', [shared]),
      ])
    );

    const order = calculateInstallOrder(subject);

    expect(order.filter((entry) => entry === 'shared@1.0.0')).toHaveLength(1);
  });

  it('includes dev dependencies', () => {
    const subject = tree(node('app', '1.0.0', [], [node('tooling', '2.0.0')]));

    expect(calculateInstallOrder(subject)).toContain('tooling@2.0.0');
  });

  it('returns the package itself when it has no dependencies', () => {
    expect(calculateInstallOrder(tree(node('app', '1.0.0')))).toEqual([
      'app@1.0.0',
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESOLUTION
// ═══════════════════════════════════════════════════════════════════════════════

/** A version source over a fixed published set. */
function source(published: Readonly<Record<string, readonly string[]>>) {
  return {
    versions: (name: string) => Promise.resolve(published[name] ?? []),
  };
}

function pkg(dependencies: Record<string, string>): PCLPackage {
  return {
    name: 'root',
    version: '1.0.0',
    dependencies,
  } as PCLPackage;
}

describe('resolveDependencies', () => {
  it('resolves a range to the highest published version', async () => {
    const tree = await resolveDependencies(pkg({ auditor: '^1.0.0' }), {
      source: source({ auditor: ['1.0.0', '1.4.2', '2.0.0'] }),
    });

    expect(tree.root.dependencies.get('auditor')?.version).toBe('1.4.2');
  });

  it('records the version spec alongside what it resolved to', async () => {
    const tree = await resolveDependencies(pkg({ auditor: 'latest' }), {
      source: source({ auditor: ['1.0.0', '2.3.4'] }),
    });

    const node = tree.root.dependencies.get('auditor');
    expect(node?.versionSpec).toBe('latest');
    expect(node?.version).toBe('2.3.4');
  });

  it('refuses a dependency the source does not publish', async () => {
    // It used to return '1.0.0' here, and the CLI printed that as a success.
    await expect(
      resolveDependencies(pkg({ ghost: '^1.0.0' }), { source: source({}) })
    ).rejects.toThrow(/No version of "ghost" is published/);
  });

  it('names the versions that do exist when none satisfies the range', async () => {
    await expect(
      resolveDependencies(pkg({ auditor: '^3.0.0' }), {
        source: source({ auditor: ['1.0.0', '2.0.0'] }),
      })
    ).rejects.toThrow(/Available: 1\.0\.0, 2\.0\.0/);
  });

  it('labels where a version came from instead of a fictional tarball URL', async () => {
    const tree = await resolveDependencies(pkg({ auditor: '1.0.0' }), {
      source: source({ auditor: ['1.0.0'] }),
      registry: 'local',
    });

    expect(tree.root.dependencies.get('auditor')?.resolved).toBe(
      'local:auditor@1.0.0'
    );
  });

  it('flattens the resolved packages, one entry per name', async () => {
    // Keyed by name, not `name@version`: the flat map is the install layout,
    // where a name appears once. The root is not part of it.
    const tree = await resolveDependencies(
      pkg({ auditor: '^1.0.0', critic: 'latest' }),
      { source: source({ auditor: ['1.2.0'], critic: ['0.9.0'] }) }
    );

    expect([...tree.flattened.keys()].sort()).toEqual(['auditor', 'critic']);
    expect(tree.flattened.get('auditor')?.version).toBe('1.2.0');
    expect(tree.flattened.get('critic')?.version).toBe('0.9.0');
  });

  it('skips dev dependencies under --production', async () => {
    const manifest = {
      name: 'root',
      version: '1.0.0',
      dependencies: { auditor: '1.0.0' },
      devDependencies: { critic: '1.0.0' },
    } as PCLPackage;

    const tree = await resolveDependencies(manifest, {
      source: source({ auditor: ['1.0.0'], critic: ['1.0.0'] }),
      production: true,
    });

    expect(tree.root.devDependencies.size).toBe(0);
    expect(tree.root.dependencies.size).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     TRANSITIVE RESOLUTION (ADR-077 D5)
// ═══════════════════════════════════════════════════════════════════════════════

/** A version source whose versions declare manifests, keyed `name@version`. */
function manifested(
  published: Readonly<Record<string, readonly string[]>>,
  manifests: Readonly<
    Record<
      string,
      {
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      } | null
    >
  >
) {
  return {
    versions: (name: string) => Promise.resolve(published[name] ?? []),
    manifestOf: (name: string, version: string) =>
      Promise.resolve(
        `${name}@${version}` in manifests
          ? manifests[`${name}@${version}`]!
          : {}
      ),
  };
}

describe('resolveDependencies across published manifests', () => {
  it('resolves what a dependency needs, and installs it once', async () => {
    const tree = await resolveDependencies(pkg({ a: '^1.0.0', b: '^1.0.0' }), {
      source: manifested(
        { a: ['1.0.0'], b: ['1.0.0'], shared: ['1.2.0', '1.5.0'] },
        {
          'a@1.0.0': { dependencies: { shared: '^1.0.0' } },
          'b@1.0.0': { dependencies: { shared: '>=1.2.0' } },
        }
      ),
    });

    expect([...tree.flattened.keys()].sort()).toEqual(['a', 'b', 'shared']);
    // b's range accepts the version a's already chose: no second resolution.
    expect(tree.flattened.get('shared')?.version).toBe('1.5.0');
    expect(tree.unknownManifests).toEqual([]);
  });

  it('refuses a cycle even when the ranges differ', async () => {
    await expect(
      resolveDependencies(pkg({ a: '^1.0.0' }), {
        source: manifested(
          { a: ['1.0.0'], b: ['1.0.0'] },
          {
            'a@1.0.0': { dependencies: { b: '^1.0.0' } },
            'b@1.0.0': { dependencies: { a: '~1.0.0' } },
          }
        ),
      })
    ).rejects.toThrow('Circular dependency: a -> b -> a');
  });

  it('refuses a dependency that leads back to the project itself', async () => {
    await expect(
      resolveDependencies(pkg({ a: '^1.0.0' }), {
        source: manifested(
          { a: ['1.0.0'], root: ['1.0.0'] },
          { 'a@1.0.0': { dependencies: { Root: '^1.0.0' } } }
        ),
      })
    ).rejects.toThrow('Circular dependency: root -> a -> Root');
  });

  it('refuses two requirements of one name no version satisfies', async () => {
    await expect(
      resolveDependencies(pkg({ a: '^1.0.0', b: '^1.0.0' }), {
        source: manifested(
          { a: ['1.0.0'], b: ['1.0.0'], shared: ['1.0.0', '2.0.0'] },
          {
            'a@1.0.0': { dependencies: { shared: '^1.0.0' } },
            'b@1.0.0': { dependencies: { shared: '^2.0.0' } },
          }
        ),
      })
    ).rejects.toThrow(
      '"shared" is required at ^2.0.0 by b, but a already needs shared@1.0.0'
    );
  });

  it('refuses a peer the project does not install, and one it installs out of range', async () => {
    const published = { plugin: ['1.0.0'], host: ['1.0.0', '2.0.0'] };
    const manifests = {
      'plugin@1.0.0': { peerDependencies: { host: '^2.0.0' } },
    };
    await expect(
      resolveDependencies(pkg({ plugin: '1.0.0' }), {
        source: manifested(published, manifests),
      })
    ).rejects.toThrow(
      'plugin needs the peer host@^2.0.0, which nothing in this project installs'
    );
    await expect(
      resolveDependencies(pkg({ host: '1.0.0', plugin: '1.0.0' }), {
        source: manifested(published, manifests),
      })
    ).rejects.toThrow(
      'plugin needs the peer host@^2.0.0, and this project installs host@1.0.0'
    );
    const satisfied = await resolveDependencies(
      pkg({ host: '^2.0.0', plugin: '1.0.0' }),
      { source: manifested(published, manifests) }
    );
    expect(satisfied.flattened.get('host')?.version).toBe('2.0.0');
  });

  it('lists a version whose manifest is unknown instead of treating it as empty', async () => {
    const tree = await resolveDependencies(pkg({ old: '1.0.0' }), {
      source: manifested({ old: ['1.0.0'] }, { 'old@1.0.0': null }),
    });
    expect(tree.unknownManifests).toEqual(['old@1.0.0']);
  });
});
