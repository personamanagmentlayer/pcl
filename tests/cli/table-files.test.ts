/**
 * The tables a registry artefact carries (ADR-067 D12): what `pcl registry
 * create` puts in `files`, and what `pcl install` accepts from it — each
 * refusal with its code, none quoting a table's text.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertTableFolderInside,
  tableFilePath,
  tableFilesToInstall,
  tableFilesToPublish,
  tableTarget,
} from '../../src/cli/table-files';
import {
  pinnedTableDigest,
  pinnedTableText,
} from '../../src/compose/pinned-table';
import { parse } from '../../src/parser';
import type { TextSourceResolver } from '../../src/semantic';

const PROVENANCE = {
  observations: `sha256:${'0'.repeat(64)}`,
  kept: 0,
  skipped: 0,
  sources: ['run'],
  fitter: 'pcl.fit.v1',
  objective: 'pass-rate',
  minSamples: 1,
} as const;

const TABLE = pinnedTableText({
  format: 'pcl.table.v1',
  kind: 'route',
  subject: 'Lib',
  candidates: ['a', 'b'],
  rows: [{ key: '*', order: ['b', 'a'] }],
  provenance: PROVENANCE,
  evidence: [],
});
const DIGEST = pinnedTableDigest(TABLE);

function program(...paths: string[]) {
  const routes = paths
    .map(
      (path, i) =>
        `persona P${i} {\n  intent: "x"\n  providers { a, b  route: table("${path}", sha256: "${DIGEST}") }\n}\n`
    )
    .join('');
  const parsed = parse(routes);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    throw new Error('fixture does not parse');
  }
  return parsed.value.program;
}

/** A resolver answering `texts[path]`, or the refusal the loader gives. */
function resolver(texts: Record<string, string>): TextSourceResolver {
  return {
    resolve(specifier) {
      const text = texts[specifier];
      return text === undefined
        ? {
            ok: false,
            code: 'E_SEMANTIC_191',
            message: `${specifier} does not exist`,
            suggestion: 'Create it',
          }
        : {
            ok: true,
            text: {
              specifier,
              file: specifier.slice(2),
              text,
              digest: pinnedTableDigest(text),
              relativeLinkLines: [],
            },
          };
    },
  };
}

describe('tableFilePath', () => {
  it.each([
    ['./r.json', 'r.json'],
    ['./policies/r.json', 'policies/r.json'],
    ['./a/../policies/r.json', 'policies/r.json'],
    ['./policies/./r.json', 'policies/r.json'],
  ])('places %s at %s', (specifier, path) => {
    expect(tableFilePath(specifier)).toEqual({ ok: true, path });
  });

  it.each([
    ['../r.json', 'above the folder'],
    ['./a/../../r.json', 'above the folder'],
    ['.\\r.json', 'backslash'],
    ['policies/r.json', 'not a path relative'],
    ['/abs/r.json', 'not a path relative'],
    ['./.hidden/r.json', 'cannot be carried'],
    ['./pcl.json', 'cannot be carried'],
  ])('refuses %s (%s)', (specifier, reason) => {
    const placed = tableFilePath(specifier);
    expect(placed.ok).toBe(false);
    if (!placed.ok) expect(placed.reason).toContain(reason);
  });
});

describe('tableFilesToPublish', () => {
  it('reads each pinned table once per path, in the order written', () => {
    const published = tableFilesToPublish(
      program('./b.json', './a.json', './b.json'),
      resolver({ './a.json': TABLE, './b.json': TABLE })
    );
    expect(published).toEqual({
      ok: true,
      files: [
        { path: 'b.json', text: TABLE },
        { path: 'a.json', text: TABLE },
      ],
    });
  });

  it('gives no files for a program that pins none', () => {
    const parsed = parse('persona P { intent: "x" }\n');
    if (!parsed.ok) throw new Error('no parse');
    expect(tableFilesToPublish(parsed.value.program, resolver({}))).toEqual({
      ok: true,
      files: [],
    });
  });

  it('refuses a table the reader cannot read, with the reader’s code', () => {
    const published = tableFilesToPublish(program('./r.json'), resolver({}));
    expect(published.ok).toBe(false);
    if (!published.ok) {
      expect(published.message).toContain('E_SEMANTIC_191');
      expect(published.message).toContain('table("./r.json")');
    }
  });

  it('refuses a text that is not the pinned one (E_SEMANTIC_193), never quoting it', () => {
    const published = tableFilesToPublish(
      program('./r.json'),
      resolver({ './r.json': TABLE.replace('"b"', '"c"') })
    );
    expect(published.ok).toBe(false);
    if (!published.ok) {
      expect(published.message).toContain('E_SEMANTIC_193');
      expect(published.message).not.toContain('pcl.table.v1');
    }
  });

  it('refuses a pinned text that is not a table of its kind (E_SEMANTIC_194)', () => {
    const text = '{"not":"a table"}\n';
    const parsed = parse(
      `persona P {\n  intent: "x"\n  providers { a, b  route: table("./r.json", sha256: "${pinnedTableDigest(text)}") }\n}\n`
    );
    if (!parsed.ok) throw new Error('no parse');
    const published = tableFilesToPublish(
      parsed.value.program,
      resolver({ './r.json': text })
    );
    expect(published.ok).toBe(false);
    if (!published.ok) expect(published.message).toContain('E_SEMANTIC_194');
  });

  it('refuses a path above the .pcl before reading it (E_SEMANTIC_192)', () => {
    const read = vi.fn();
    const published = tableFilesToPublish(program('../r.json'), {
      resolve: read,
    });
    expect(published.ok).toBe(false);
    if (!published.ok) expect(published.message).toContain('E_SEMANTIC_192');
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses more tables than an artifact carries', () => {
    const paths = Array.from({ length: 17 }, (_, i) => `./t${i}.json`);
    const published = tableFilesToPublish(
      program(...paths),
      resolver(Object.fromEntries(paths.map((path) => [path, TABLE])))
    );
    expect(published.ok).toBe(false);
    if (!published.ok) expect(published.message).toContain('at most 16');
  });
});

describe('tableFilesToInstall', () => {
  const carried = [{ path: 'r.json', text: TABLE }];

  it('accepts exactly the pinned tables, with their pinned text', () => {
    expect(
      tableFilesToInstall('lib@1.0.0', program('./r.json'), carried)
    ).toEqual({ ok: true, files: carried });
  });

  it('accepts a program pinning nothing and carrying nothing', () => {
    const parsed = parse('persona P { intent: "x" }\n');
    if (!parsed.ok) throw new Error('no parse');
    expect(
      tableFilesToInstall('lib@1.0.0', parsed.value.program, undefined)
    ).toEqual({ ok: true, files: [] });
  });

  it('refuses every file when the source does not parse', () => {
    const refused = tableFilesToInstall('lib@1.0.0', null, carried);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('"r.json"');
  });

  it('refuses a missing table (E_SEMANTIC_191)', () => {
    const refused = tableFilesToInstall(
      'lib@1.0.0',
      program('./r.json'),
      undefined
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.message).toContain('E_SEMANTIC_191');
      expect(refused.message).toContain('"lib@1.0.0"');
    }
  });

  it('refuses a table carried under another case (paths are exact)', () => {
    const refused = tableFilesToInstall('lib@1.0.0', program('./r.json'), [
      { path: 'R.json', text: TABLE },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('E_SEMANTIC_191');
  });

  it('refuses an altered text (E_SEMANTIC_193), naming both digests only', () => {
    const altered = TABLE.replace('"b","a"', '"a","b"');
    const refused = tableFilesToInstall('lib@1.0.0', program('./r.json'), [
      { path: 'r.json', text: altered },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.message).toContain('E_SEMANTIC_193');
      expect(refused.message).toContain(DIGEST);
      expect(refused.message).toContain(pinnedTableDigest(altered));
      // Says which side is wrong: the file served, not the pin.
      expect(refused.message).toContain('the file the registry serves has');
      expect(refused.message).toContain('Nothing was installed');
      expect(refused.message).not.toContain('pcl.table.v1');
    }
  });

  it('refuses a pinned text that is not a table (E_SEMANTIC_194)', () => {
    const text = '{"not":"a table"}\n';
    const parsed = parse(
      `persona P {\n  intent: "x"\n  providers { a, b  route: table("./r.json", sha256: "${pinnedTableDigest(text)}") }\n}\n`
    );
    if (!parsed.ok) throw new Error('no parse');
    const refused = tableFilesToInstall('lib@1.0.0', parsed.value.program, [
      { path: 'r.json', text },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('E_SEMANTIC_194');
  });

  it('refuses a file nothing pins', () => {
    const refused = tableFilesToInstall('lib@1.0.0', program('./r.json'), [
      ...carried,
      { path: 'extra.json', text: TABLE },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('"extra.json"');
  });

  it('refuses files the registry should not have stored', () => {
    const refused = tableFilesToInstall('lib@1.0.0', program('./r.json'), [
      { path: '../r.json', text: TABLE },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.message).toContain('should not have stored');
    }
  });

  it('refuses a pin above the package (E_SEMANTIC_192)', () => {
    const refused = tableFilesToInstall(
      'lib@1.0.0',
      program('../r.json'),
      carried
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('E_SEMANTIC_192');
  });
});

describe('where a carried file is written', () => {
  const pkg = resolve('pcl_modules', 'lib');

  it('places a file under its package folder', () => {
    expect(tableTarget(pkg, 'policies/r.json', 'lib@1.0.0')).toBe(
      join(pkg, 'policies', 'r.json')
    );
  });

  it.each(['../escape.json', '../../x.json', '', '.', 'a/../..'])(
    'refuses %j, which is not under the package folder (E_SEMANTIC_192)',
    (path) => {
      expect(() => tableTarget(pkg, path, 'lib@1.0.0')).toThrow(
        /E_SEMANTIC_192.*leaves its package folder/
      );
    }
  );

  it('refuses an absolute path', () => {
    expect(() =>
      tableTarget(pkg, resolve(pkg, '..', 'x.json'), 'lib@1.0.0')
    ).toThrow(/E_SEMANTIC_192/);
  });

  it('refuses a folder that a link carries outside the package', () => {
    const root = mkdtempSync(join(tmpdir(), 'pcl-table-link-'));
    try {
      const inside = join(root, 'pkg');
      const outside = join(root, 'outside');
      mkdirSync(inside);
      mkdirSync(outside);
      // A junction: Windows creates one without privileges.
      symlinkSync(outside, join(inside, 'policies'), 'junction');
      mkdirSync(join(inside, 'real'));
      expect(() =>
        assertTableFolderInside(
          inside,
          join(inside, 'real'),
          'real/r.json',
          'lib@1.0.0'
        )
      ).not.toThrow();
      expect(() =>
        assertTableFolderInside(
          inside,
          join(inside, 'policies'),
          'policies/r.json',
          'lib@1.0.0'
        )
      ).toThrow(/E_SEMANTIC_192.*resolves outside its package folder/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
