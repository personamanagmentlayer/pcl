/**
 * The dependency manifest an artefact publishes (ADR-077 D1): refused unless
 * every key, name and range is one the resolver can read.
 */

import {
  MAX_MANIFEST_ENTRIES,
  manifestProblems,
  normalizeManifest,
} from '../../src/registry/manifest';

describe('manifestProblems', () => {
  it('accepts dependencies and peerDependencies of readable ranges', () => {
    expect(
      manifestProblems(
        {
          dependencies: { 'code-review': '^1.2.0', Linter: '~2.0.0' },
          peerDependencies: { 'base-persona': '>=1.0.0 <2.0.0' },
        },
        'my-package'
      )
    ).toEqual([]);
    expect(manifestProblems({})).toEqual([]);
  });

  it.each([
    [null, 'The manifest must be an object'],
    [[], 'The manifest must be an object'],
    ['x', 'The manifest must be an object'],
    [
      { devDependencies: {} },
      'The manifest key "devDependencies" is not one of',
    ],
    [
      { dependencies: [] },
      'dependencies must map artifact names to version ranges',
    ],
    [
      { dependencies: { a: 1 } },
      'dependencies["a"] must be a version range string',
    ],
    [{ dependencies: { a: '^' } }, 'Cannot read version range "^"'],
    [{ dependencies: { ' a': '1.0.0' } }, 'which is not an artifact name'],
    [{ dependencies: { '': '1.0.0' } }, 'which is not an artifact name'],
    [{ peerDependencies: { 'a\u0007': '1.0.0' } }, 'holds a control character'],
    [{ dependencies: { ['n'.repeat(256)]: '1.0.0' } }, 'longer than 255'],
  ])('refuses %j', (manifest, problem) => {
    const problems = manifestProblems(manifest);
    expect(problems.join('\n')).toContain(problem);
  });

  it('refuses a dependency on the artifact itself, whatever the case', () => {
    expect(
      manifestProblems(
        { dependencies: { 'My-Package': '1.0.0' } },
        'my-package'
      )
    ).toEqual(['dependencies names the artifact itself ("My-Package")']);
  });

  it(`refuses more than ${MAX_MANIFEST_ENTRIES} entries`, () => {
    const dependencies = Object.fromEntries(
      Array.from({ length: MAX_MANIFEST_ENTRIES + 1 }, (_, i) => [
        `dep-${i}`,
        '1.0.0',
      ])
    );
    expect(manifestProblems({ dependencies })).toEqual([
      `The manifest has ${MAX_MANIFEST_ENTRIES + 1} entries; at most ${MAX_MANIFEST_ENTRIES} are stored`,
    ]);
  });
});

describe('normalizeManifest', () => {
  it('drops empty maps and is undefined when nothing is left', () => {
    expect(normalizeManifest({ dependencies: {}, peerDependencies: {} })).toBe(
      undefined
    );
    expect(
      normalizeManifest({ dependencies: { a: '1.0.0' }, peerDependencies: {} })
    ).toEqual({ dependencies: { a: '1.0.0' } });
  });
});
