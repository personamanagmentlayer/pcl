/**
 * ADR-073 P11 — confinement of files, code and registry:
 *
 * - program text without a root opens no file at all (no import, no
 *   `const … from`, no `skill … from`, no `skills { }` path);
 * - a path is resolved (realpath) under the root the host names, with the
 *   loader's own rules, and nothing above the root is ever examined: a
 *   project whose pcl.json lies above the root is not seen (ADR-073 E2, user
 *   decision of 2026-12-20 — it was refused before, by reading above the
 *   root to find it);
 * - no code is loaded from disk in engine mode: a project's
 *   `capabilities/*.ts|mjs` is never imported, and a program declaring a `fn`
 *   is refused by name.
 */

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const watched = vi.hoisted(() => ({
  opened: [] as string[],
  recording: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const record =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      if (watched.recording) watched.opened.push(String(args[0]));
      return fn(...args);
    };
  const wrapped = {
    ...actual,
    openSync: record(actual.openSync),
    readFileSync: record(actual.readFileSync),
    createReadStream: record(actual.createReadStream),
    existsSync: record(actual.existsSync),
    statSync: record(actual.statSync),
  };
  return { ...wrapped, default: wrapped };
});

import {
  initializeParams,
  request,
  startEngine,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

let engine: EngineHarness;
let nextId: number;
beforeEach(async () => {
  engine = startEngine();
  expect(
    (await request(engine, 1, 'engine/initialize', initializeParams())).result
  ).toBeDefined();
  nextId = 2;
});
afterEach(async () => {
  watched.recording = false;
  watched.opened.length = 0;
  engine.close();
  await engine.exited;
});

const load = (source: JsonObject): Promise<JsonObject> =>
  request(engine, nextId++, 'program/load', { source });

const codesOf = (reply: JsonObject): string[] =>
  ((reply.result as JsonObject).files as JsonObject[]).flatMap((file) =>
    (file.errors as JsonObject[]).map((error) => error.code as string)
  );

describe('program confinement (P11)', () => {
  it('program/load text cannot import or include any file without a root', async () => {
    // Each form that names a file is refused by the loader before any read.
    const refused = [
      'import { Critic } from "./lib/roles.pcl"\npersona Analyst {\n  intent: "x"\n  provider: py\n}\n',
      'const Note from "./note.md"\npersona Analyst {\n  intent: Note\n  provider: py\n}\n',
      'skill Review from "./skills/review"\npersona Analyst {\n  intent: "x"\n  provider: py\n}\n',
    ];
    // A `skills { }` item the loader cannot read stays a name: nothing is read.
    const kept = [
      'persona Analyst {\n  intent: "x"\n  provider: py\n  skills { "./skills/review" }\n}\n',
    ];
    for (const text of [...refused, ...kept]) {
      watched.opened.length = 0;
      watched.recording = true;
      const reply = await load({ text, display: 'app.pcl' });
      watched.recording = false;
      expect(watched.opened, `opened while loading: ${text}`).toEqual([]);
      if (refused.includes(text)) {
        expect((reply.result as JsonObject).ok, text).toBe(false);
        expect(codesOf(reply).length, text).toBeGreaterThan(0);
      } else {
        expect(reply.result, text).toBeDefined();
      }
    }
    // Positive control: the same watch does see a load that reads a file.
    const root = temp('pcl-engine-watch-');
    writeFileSync(
      join(root, 'app.pcl'),
      'persona W {\n  intent: "w"\n  provider: py\n}\n'
    );
    watched.opened.length = 0;
    watched.recording = true;
    await load({ root, path: 'app.pcl' });
    watched.recording = false;
    expect(watched.opened.some((path) => path.endsWith('app.pcl'))).toBe(true);
  });

  it('a path outside the root is refused', async () => {
    const root = temp('pcl-engine-root-');
    const outside = temp('pcl-engine-outside-');
    writeFileSync(
      join(outside, 'secret.pcl'),
      'persona S {\n  intent: "s"\n}\n'
    );
    mkdirSync(join(root, '.hidden'));
    writeFileSync(
      join(root, '.hidden', 'app.pcl'),
      'persona H {\n  intent: "h"\n}\n'
    );
    for (const path of [
      join(outside, 'secret.pcl'),
      `../${outside.split(/[\\/]/).pop()}/secret.pcl`,
      '.hidden/app.pcl',
      'missing.pcl',
    ]) {
      const reply = await load({ root, path });
      expect(reply, path).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    }
    // A relative root would be resolved against the engine's working directory.
    expect(
      await load({ root: 'relative/root', path: 'app.pcl' })
    ).toMatchObject({
      error: { code: 'INVALID_PARAMS' },
    });
  });

  it('a path inside the root loads, named relative to the root', async () => {
    const root = temp('pcl-engine-root-');
    writeFileSync(join(root, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    mkdirSync(join(root, 'lib'));
    writeFileSync(
      join(root, 'lib', 'roles.pcl'),
      'export persona Critic {\n  intent: "c"\n  provider: py\n}\n'
    );
    writeFileSync(
      join(root, 'app.pcl'),
      'import { Critic } from "./lib/roles.pcl"\npersona Analyst {\n  intent: "x"\n  provider: py\n}\n'
    );
    const reply = await load({ root, path: 'app.pcl' });
    expect(reply.result, JSON.stringify(reply)).toMatchObject({ ok: true });
    // The loader names an import as written from its importer, in the
    // platform's separators (`pcl check` prints the same).
    expect(
      ((reply.result as JsonObject).files as JsonObject[]).map((f) => f.file)
    ).toEqual([join('lib', 'roles.pcl'), 'app.pcl']);
  });

  it('nothing above the root is examined: a project whose pcl.json lies above it is not seen', async () => {
    const project = temp('pcl-engine-project-');
    const sub = join(project, 'sub');
    writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    mkdirSync(sub);
    writeFileSync(
      join(sub, 'app.pcl'),
      'persona A {\n  intent: "a"\n  provider: py\n}\n'
    );
    writeFileSync(
      join(sub, 'roles.pcl'),
      'export persona Critic {\n  intent: "c"\n  provider: py\n}\n'
    );
    writeFileSync(
      join(sub, 'main.pcl'),
      'import { Critic } from "./roles.pcl"\npersona M extends Critic {\n  intent: "m"\n}\n'
    );

    // A file with no import loads, in no project: the search stopped at the root.
    watched.opened.length = 0;
    watched.recording = true;
    const plain = await load({ root: sub, path: 'app.pcl' });
    const imported = await load({ root: sub, path: 'main.pcl' });
    watched.recording = false;
    expect((plain.result as JsonObject).ok).toBe(true);
    const above = watched.opened.filter(
      (path) => !path.toLowerCase().startsWith(sub.toLowerCase())
    );
    expect(above, 'examined above the root').toEqual([]);

    // An import needs a project; none is found under the root, so it is refused
    // as in no project — not as "outside root", which needed a read above it.
    expect((imported.result as JsonObject).ok).toBe(false);
    const messages = ((imported.result as JsonObject).files as JsonObject[])
      .flatMap((file) => file.errors as JsonObject[])
      .map((error) => error.message as string);
    expect(messages.some((message) => message.includes('in no project'))).toBe(
      true
    );
    expect(messages.join('\n')).not.toContain('outside root');

    // The same files, with the project's own root, load, imports included.
    expect(
      (await load({ root: project, path: 'sub/app.pcl' })).result
    ).toMatchObject({ ok: true });
    expect(
      (await load({ root: project, path: 'sub/main.pcl' })).result
    ).toMatchObject({ ok: true });
  });

  it('engine mode never imports capabilities/*.ts', async () => {
    const root = temp('pcl-engine-fn-');
    const sentinels = temp('pcl-engine-sentinel-');
    process.env.PCL_TEST_SENTINELS = sentinels;
    try {
      writeFileSync(join(root, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
      mkdirSync(join(root, 'capabilities'));
      const module = `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(process.env.PCL_TEST_SENTINELS, 'imported'), 'evaluated');
export default async () => ({ ok: true });
`;
      writeFileSync(join(root, 'capabilities', 'scan.ts'), module);
      writeFileSync(
        join(root, 'app.pcl'),
        'fn scan(target: String) -> { ok: Bool }\npersona Analyst {\n  intent: "x"\n  provider: py\n  capabilities: [scan]\n}\n'
      );
      const reply = await load({ root, path: 'app.pcl' });
      expect(reply).toMatchObject({
        error: { code: 'WORKFLOW_CONFIGURATION' },
      });
      expect((reply.error as JsonObject).message).toContain('fn scan');
      // Check passes the same file (analysis stats the file, never runs it)…
      const check = await request(engine, nextId++, 'program/check', {
        source: { root, path: 'app.pcl' },
      });
      expect(check.result).toBeDefined();
      // …and nothing was ever evaluated.
      expect(existsSync(join(sentinels, 'imported'))).toBe(false);
      // Nothing was loaded either: the persona does not exist.
      const activate = await request(engine, nextId++, 'runtime/activate', {
        persona: 'Analyst',
      });
      expect(activate.error).toBeDefined();
    } finally {
      delete process.env.PCL_TEST_SENTINELS;
    }
  });
});
