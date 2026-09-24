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
 * The fetching side of this module (`resolveDependencies` and below) is still a
 * stub that answers '1.0.0' for every range, so it is deliberately left
 * untested: pinning a placeholder would only make it harder to replace.
 */

import {
  calculateInstallOrder,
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
  return { root, flattened };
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
