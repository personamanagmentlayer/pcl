/**
 * The one rule for what an artefact's files may be (ADR-067 D12,
 * `src/registry/files.ts`): positive and closed, bounded, and never quoting
 * a file's text in a refusal.
 */

import {
  ARTIFACT_FILE_LIMITS,
  artifactFilePathProblem,
  artifactFilesProblem,
  artifactFilesUpdateProblem,
  sameArtifactFiles,
  storedArtifactFiles,
  storedArtifactFilesJson,
} from '../../src/registry/files';

const ok = (path: string) => [{ path, text: '{}\n' }];

describe('artifactFilePathProblem', () => {
  it.each([
    'x.json',
    'policies/route.json',
    'a/b/c/d/e/f/g/h.json',
    'Policies_2026/route-v1.table.json',
  ])('accepts %s', (path) => {
    expect(artifactFilePathProblem(path)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['not a string', 42],
    ['with ./', './x.json'],
    ['with ..', 'a/../x.json'],
    ['starting with ..', '../x.json'],
    ['absolute', '/x.json'],
    ['a drive', 'C:/x.json'],
    ['a backslash', 'a\\x.json'],
    ['hidden', '.cache/x.json'],
    ['an empty segment', 'a//x.json'],
    ['a trailing dot', 'a./x.json'],
    ['a space', 'a b.json'],
    ['a Windows device', 'nul.json'],
    ['a Windows device folder', 'com1/x.json'],
    ['third-party code', 'node_modules/x.json'],
    ['installed packages', 'PCL_MODULES/x.json'],
    ['another extension', 'x.yaml'],
    ['an upper-case extension', 'x.JSON'],
    ['the package manifest', 'PCL.json'],
    ['too many segments', 'a/b/c/d/e/f/g/h/i.json'],
    ['too long', `${'a'.repeat(ARTIFACT_FILE_LIMITS.pathLength)}.json`],
  ])('refuses a path %s', (_label, path) => {
    expect(artifactFilePathProblem(path)).not.toBeNull();
  });
});

describe('artifactFilesProblem', () => {
  it('accepts up to the bounds', () => {
    const files = Array.from(
      { length: ARTIFACT_FILE_LIMITS.files },
      (_, i) => ({
        path: `t${i}.json`,
        text: 'x'.repeat(Math.floor(ARTIFACT_FILE_LIMITS.totalBytes / 16)),
      })
    );
    expect(artifactFilesProblem(files)).toBeNull();
    expect(
      artifactFilesProblem([
        { path: 'x.json', text: 'x'.repeat(ARTIFACT_FILE_LIMITS.bytes) },
      ])
    ).toBeNull();
  });

  it.each([
    ['not a list', { path: 'x.json', text: '' }],
    ['an empty list', []],
    [
      'one file too many',
      Array.from({ length: ARTIFACT_FILE_LIMITS.files + 1 }, (_, i) => ({
        path: `t${i}.json`,
        text: '{}',
      })),
    ],
    ['an entry that is not an object', ['x.json']],
    ['an entry that is a list', [['x.json', '{}']]],
    ['a missing text', [{ path: 'x.json' }]],
    ['an extra field', [{ path: 'x.json', text: '{}', extra: 1 }]],
    ['a text that is not a string', [{ path: 'x.json', text: 7 }]],
    ['a bad path', [{ path: '../x.json', text: '{}' }]],
    [
      'a duplicate',
      [
        { path: 'x.json', text: '{}' },
        { path: 'X.json', text: '{}' },
      ],
    ],
    [
      'a file above 256 KiB',
      [{ path: 'x.json', text: 'x'.repeat(ARTIFACT_FILE_LIMITS.bytes + 1) }],
    ],
    [
      'a multi-byte text above 256 KiB as UTF-8',
      // 2 bytes per character: under the bound in characters, over it in bytes.
      [
        {
          path: 'x.json',
          text: 'é'.repeat(ARTIFACT_FILE_LIMITS.bytes / 2 + 1),
        },
      ],
    ],
    [
      'more than 1 MiB together',
      Array.from({ length: 5 }, (_, i) => ({
        path: `t${i}.json`,
        text: 'x'.repeat(ARTIFACT_FILE_LIMITS.bytes),
      })),
    ],
    [
      'an unpaired high surrogate',
      [{ path: 'x.json', text: `a${String.fromCharCode(0xd800)}b` }],
    ],
    [
      'an unpaired low surrogate',
      [{ path: 'x.json', text: `a${String.fromCharCode(0xdc00)}` }],
    ],
    [
      'a control character',
      [{ path: 'x.json', text: `a${String.fromCharCode(0x1b)}[2J` }],
    ],
    ['a C1 control', [{ path: 'x.json', text: String.fromCharCode(0x85) }]],
  ])('refuses %s', (_label, files) => {
    expect(artifactFilesProblem(files)).not.toBeNull();
  });

  it('accepts a paired surrogate, tab and line breaks', () => {
    expect(
      artifactFilesProblem([
        {
          path: 'x.json',
          text: `{"e":"${String.fromCodePoint(0x1f600)}"}\t\r\n`,
        },
      ])
    ).toBeNull();
  });

  it('names a refused file by its path, never by its text', () => {
    const text = `secret-${String.fromCharCode(0)}`;
    const problem = artifactFilesProblem([{ path: 'policies/x.json', text }]);
    expect(problem).toContain('policies/x.json');
    expect(problem).not.toContain('secret');
  });

  it('does not quote a refused path', () => {
    const problem = artifactFilesProblem([
      { path: '../../etc/passwd.json', text: '{}' },
    ]);
    expect(problem).toContain('files[0].path');
    expect(problem).not.toContain('passwd');
  });
});

describe('updates, comparison and stored values', () => {
  it('lets an update leave (undefined) or remove (null) the files', () => {
    expect(artifactFilesUpdateProblem(undefined)).toBeNull();
    expect(artifactFilesUpdateProblem(null)).toBeNull();
    expect(artifactFilesUpdateProblem([])).not.toBeNull();
    expect(artifactFilesUpdateProblem(ok('x.json'))).toBeNull();
  });

  it('compares path and text, in order', () => {
    const a = [
      { path: 'a.json', text: '1' },
      { path: 'b.json', text: '2' },
    ];
    expect(sameArtifactFiles(undefined, undefined)).toBe(true);
    expect(sameArtifactFiles(a, undefined)).toBe(false);
    expect(sameArtifactFiles(undefined, a)).toBe(false);
    expect(sameArtifactFiles(a, [...a])).toBe(true);
    expect(sameArtifactFiles(a, [a[1], a[0]])).toBe(false);
    expect(sameArtifactFiles(a, [a[0], { path: 'b.json', text: '3' }])).toBe(
      false
    );
    expect(sameArtifactFiles(a, [a[0], { path: 'c.json', text: '2' }])).toBe(
      false
    );
    expect(sameArtifactFiles(a, [a[0]])).toBe(false);
  });

  it('reads a stored value back, absent as undefined, malformed as a throw', () => {
    expect(storedArtifactFiles(null)).toBeUndefined();
    expect(storedArtifactFiles(undefined)).toBeUndefined();
    expect(storedArtifactFiles(ok('x.json'))).toEqual(ok('x.json'));
    expect(() => storedArtifactFiles([])).toThrow(/stored files are refused/);
    expect(storedArtifactFilesJson(null)).toBeUndefined();
    expect(storedArtifactFilesJson(JSON.stringify(ok('x.json')))).toEqual(
      ok('x.json')
    );
    expect(() => storedArtifactFilesJson('{not json')).toThrow(/not JSON/);
    expect(() =>
      storedArtifactFilesJson(JSON.stringify([{ path: '/x.json', text: '' }]))
    ).toThrow(/refused/);
  });
});
