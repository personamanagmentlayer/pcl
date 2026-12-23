/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — interface fns across files and saves (ADR-040, ADR-037, ADR-010 A1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two places where what a persona inherits is not in front of the rewrite:
 *
 *   - an interface **imported** from another file: phase 1 has to see it, or
 *     an override of its `fn` is keyed by its bare name and runs nothing of
 *     its own (T10, across ADR-037 imports);
 *   - a **save**: removing an override swaps the handler back to the
 *     interface's, and an interface the save changes reaches every
 *     implementer, or nothing changes (T20).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { declaredCapabilityNames } from '../../src/capabilities/declared-names';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createHotReloader } from '../../src/loader/hot-reload';
import { loadProgramFile } from '../../src/loader/program-loader';
import { createRuntime, type Runtime } from '../../src/runtime';

const SEARCHABLE =
  'export interface Searchable {\n  fn search(q: String) -> { hits: Array<String> }\n}\n';

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-iface-fn-'));
  writeFileSync(
    join(project, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
  for (const owner of ['Searchable', 'Archivist']) {
    mkdirSync(join(project, 'capabilities', owner), { recursive: true });
    writeFileSync(
      join(project, 'capabilities', owner, 'search.mjs'),
      'export default async () => ({ hits: [] });\n'
    );
  }
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('an imported interface counts for phase 1 (T10, ADR-037)', () => {
  it("keys an override of an imported interface fn as the persona's, and the analyzer agrees", () => {
    writeFileSync(join(project, 'lib.pcl'), SEARCHABLE);
    const main = `import { Searchable } from "./lib.pcl"
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: String) -> { hits: Array<String> }
}
persona Librarian implements Searchable { intent: "lend" }
`;
    const path = join(project, 'main.pcl');
    writeFileSync(path, main);

    const loaded = loadProgramFile(path, main);
    expect(
      loaded.files.flatMap((file) =>
        file.errors.map((e) => `${e.code} ${e.message}`)
      )
    ).toEqual([]);
    expect(loaded.ok).toBe(true);
    expect(declaredCapabilityNames(loaded.program)).toEqual([
      'Archivist::search',
      'Searchable::search',
    ]);
  });

  it('refuses a redefinition of an imported interface fn that changes its shape', () => {
    writeFileSync(join(project, 'lib.pcl'), SEARCHABLE);
    const main = `import { Searchable } from "./lib.pcl"
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: Int) -> { hits: Array<String> }
}
`;
    const path = join(project, 'main.pcl');
    writeFileSync(path, main);
    const loaded = loadProgramFile(path, main);
    expect(loaded.entry.errors.map((e) => e.code)).toEqual(['E_SEMANTIC_130']);
  });
});

describe('a save reaches what an override or an interface changes (T20)', () => {
  const ORIGINAL = `${SEARCHABLE}
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: String) -> { hits: Array<String> }
}
persona Librarian implements Searchable { intent: "lend" }
`;

  function start(): { runtime: Runtime; file: string } {
    const file = join(project, 'personas.pcl');
    writeFileSync(file, ORIGINAL);
    const loaded = loadProgramFile(file, ORIGINAL);
    expect(loaded.ok).toBe(true);
    const runtime = createRuntime({
      capabilities: new Map([
        ['Searchable::search', async () => ({ hits: ['interface'] })],
        ['Archivist::search', async () => ({ hits: ['own'] })],
      ]),
    });
    runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
    runtime.load(loaded.program);
    return { runtime, file };
  }

  function reloaderFor(runtime: Runtime, file: string) {
    const refused: string[] = [];
    const reloader = createHotReloader({
      runtime,
      file,
      onRefused: (reason) => refused.push(reason.message),
      debounceMs: 5,
    });
    reloader.stop();
    return { reloader, refused };
  }

  const keyOf = (runtime: Runtime, persona: string): string[] =>
    runtime
      .getPersona(persona)!
      .describeCapabilities()
      .implementations.map((entry) => entry.key);

  it('swaps Archivist back to Searchable::search when its override is removed', async () => {
    const { runtime, file } = start();
    expect(keyOf(runtime, 'Archivist')).toEqual(['Archivist::search']);

    writeFileSync(
      file,
      `${SEARCHABLE}
persona Archivist implements Searchable { intent: "keep" }
persona Librarian implements Searchable { intent: "lend" }
`
    );
    const { reloader, refused } = reloaderFor(runtime, file);
    const outcome = await reloader.reload();

    expect(refused).toEqual([]);
    expect(outcome.ok).toBe(true);
    expect(keyOf(runtime, 'Archivist')).toEqual(['Searchable::search']);
    expect(keyOf(runtime, 'Librarian')).toEqual(['Searchable::search']);
  });

  it('reaches every implementer when the interface stops providing a fn', async () => {
    const { runtime, file } = start();
    writeFileSync(
      file,
      `export interface Searchable { }
persona Archivist implements Searchable { intent: "keep" }
persona Librarian implements Searchable { intent: "lend" }
`
    );
    const { reloader, refused } = reloaderFor(runtime, file);
    const outcome = await reloader.reload();

    expect(refused).toEqual([]);
    expect(outcome.ok).toBe(true);
    expect(keyOf(runtime, 'Archivist')).toEqual([]);
    expect(keyOf(runtime, 'Librarian')).toEqual([]);
  });

  it('refuses a save that adds an interface fn, naming it, and changes nothing', async () => {
    const { runtime, file } = start();
    writeFileSync(
      file,
      `export interface Searchable {
  fn search(q: String) -> { hits: Array<String> }
  fn fetch(id: String) -> { body: String }
}
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: String) -> { hits: Array<String> }
}
persona Librarian implements Searchable { intent: "lend" }
`
    );
    mkdirSync(join(project, 'capabilities', 'Searchable'), { recursive: true });
    writeFileSync(
      join(project, 'capabilities', 'Searchable', 'fetch.mjs'),
      'export default async () => ({ body: "" });\n'
    );
    const { reloader, refused } = reloaderFor(runtime, file);
    const outcome = await reloader.reload();

    expect(outcome.ok).toBe(false);
    expect(refused[0]).toContain('"Searchable::fetch" is new in this file');
    expect(keyOf(runtime, 'Librarian')).toEqual(['Searchable::search']);
  });
});
