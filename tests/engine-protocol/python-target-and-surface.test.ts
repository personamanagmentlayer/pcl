/**
 * ADR-073 D5 amended and D4 amended J, through the engine:
 *
 * - `program/generate` writes the `python` target only with the module name it
 *   needs, and only for a program that names its file (the module's entry);
 * - `program/load` given the `surface` of a generated module refuses a program
 *   whose type surface is another: a stale module is refused, not trusted.
 */

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parse } from '../../src/parser';
import {
  readTypeSurface,
  typeSurfaceDigest,
} from '../../src/compose/type-surface';
import {
  initializeParams,
  request,
  startEngine,
  type EngineHarness,
  type JsonObject,
} from './support/engine-harness';

const PROGRAM =
  'capability Search {\n  input { query: String }\n  output { total: Int }\n}\n' +
  'persona Analyst {\n  intent: "x"\n  provider: py\n  capabilities: [Search]\n}\n';
// Loaded without a capability handler: its type surface is a workflow's input.
const LOADABLE =
  'persona Analyst {\n  intent: "x"\n  provider: py\n}\n' +
  'workflow Count {\n  input: { n: Int }\n  steps: Analyst\n}\n';
const CHANGED = LOADABLE.replace('n: Int', 'n: String');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const project = (text: string): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pcl-engine-py-')));
  dirs.push(root);
  writeFileSync(join(root, 'app.pcl'), text);
  return root;
};

const digestOf = (text: string): string => {
  const parsed = parse(text);
  expect(parsed.ok && parsed.value.errors).toEqual([]);
  if (!parsed.ok) throw new Error('unparsable fixture');
  return typeSurfaceDigest(readTypeSurface(parsed.value.program));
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
  engine.close();
  await engine.exited;
});

const call = (method: string, params: JsonObject): Promise<JsonObject> =>
  request(engine, nextId++, method, params);

describe('program/generate, target python', () => {
  it('needs module, and refuses module for any other target', async () => {
    const root = project(PROGRAM);
    const source = { root, path: 'app.pcl' };
    const missing = await call('program/generate', {
      source,
      target: 'python',
    });
    expect(missing).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect((missing.error as JsonObject).message).toContain('needs module');

    const stray = await call('program/generate', {
      source,
      target: 'json',
      module: 'app',
    });
    expect(stray).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect((stray.error as JsonObject).message).toContain('target python only');
  });

  it('refuses a text that names no file, and a module that is a keyword', async () => {
    const rootless = await call('program/generate', {
      source: { text: PROGRAM, display: 'app.pcl' },
      target: 'python',
      module: 'app',
    });
    expect(rootless).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect((rootless.error as JsonObject).message).toContain('names its file');

    const keyword = await call('program/generate', {
      source: { root: project(PROGRAM), path: 'app.pcl' },
      target: 'python',
      module: 'class',
    });
    expect(keyword).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
    expect((keyword.error as JsonObject).message).toContain('Python keyword');
  });

  it('writes the module with its entry and the surface the engine computes', async () => {
    const reply = await call('program/generate', {
      source: { root: project(PROGRAM), path: 'app.pcl' },
      target: 'python',
      module: 'app_types',
    });
    const text = (reply.result as JsonObject).text as string;
    expect(text).toContain('# Module: app_types');
    expect(text).toContain('    entry="app.pcl",');
    expect(text).toContain(`    surface="${digestOf(PROGRAM)}",`);
    expect(text).toContain('class SearchHandler(Protocol):');
  });
});

describe("program/load with a generated module's surface (D4 amended J)", () => {
  it('loads the program the module was generated from', async () => {
    const reply = await call('program/load', {
      source: { root: project(LOADABLE), path: 'app.pcl' },
      surface: digestOf(LOADABLE),
    });
    expect(reply.error).toBeUndefined();
    expect((reply.result as JsonObject).ok).toBe(true);
  });

  it('refuses a program whose types changed since the module was generated', async () => {
    const reply = await call('program/load', {
      source: { root: project(CHANGED), path: 'app.pcl' },
      surface: digestOf(LOADABLE),
    });
    expect(reply).toMatchObject({ error: { code: 'WORKFLOW_CONFIGURATION' } });
    expect((reply.error as JsonObject).message).toContain(
      'describes another program: its type surface'
    );
    expect(digestOf(CHANGED)).not.toBe(digestOf(LOADABLE));
    // Control: the same changed program loads when no surface is given.
    const unchecked = await call('program/load', {
      source: { root: project(CHANGED), path: 'app.pcl' },
    });
    expect((unchecked.result as JsonObject).ok).toBe(true);
  });

  it('refuses a surface that is not a sha256 digest, by the schema', async () => {
    const reply = await call('program/load', {
      source: { root: project(LOADABLE), path: 'app.pcl' },
      surface: 'not-a-digest',
    });
    expect(reply).toMatchObject({ error: { code: 'INVALID_PARAMS' } });
  });
});
