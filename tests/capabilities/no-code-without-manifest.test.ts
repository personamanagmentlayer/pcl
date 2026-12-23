/**
 * Security Analyst condition 4 on the pcl.json rule for `fn` (ADR-066 R3,
 * extended 2026-12-18): under a root marked only by a `.pcl/` folder, no code
 * of its `capabilities/` folder is ever evaluated — neither a `fn`
 * implementation nor a resource resolver — by analysis (`pcl check`, the
 * LSP), by the load `pcl run`, a session and the REPL perform, or by a real
 * `pcl run`. Each module writes a sentinel file when evaluated; the positive
 * control shows the same fixture does run its code once a pcl.json is there.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { loadProgramFile } from '../../src/loader/program-loader';
import {
  loadDeclaredCapabilities,
  openProjectCapabilities,
} from '../../src/cli/utils/project-capabilities';
import type { CapabilityHandler } from '../../src/runtime/capabilities';

const SOURCE =
  'fn x(target: String) -> { ok: Bool }\npersona P { intent: "i"  capabilities: [x] }\n';

const MODULE = (name: string) => `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(process.env.PCL_TEST_SENTINELS, '${name}'), 'evaluated');
export default async () => ({ ok: true });
`;

let dir: string;
let sentinels: string;
const sentinel = (name: string) => existsSync(join(sentinels, name));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-no-code-'));
  sentinels = mkdtempSync(join(tmpdir(), 'pcl-sentinels-'));
  process.env.PCL_TEST_SENTINELS = sentinels;
  mkdirSync(join(dir, '.pcl'));
  mkdirSync(join(dir, 'capabilities'));
  writeFileSync(join(dir, 'capabilities', 'x.mjs'), MODULE('fn'));
  writeFileSync(
    join(dir, 'capabilities', 'probe.resolver.mjs'),
    MODULE('resolver')
  );
  writeFileSync(join(dir, 'main.pcl'), SOURCE);
});

afterEach(() => {
  delete process.env.PCL_TEST_SENTINELS;
  rmSync(dir, { recursive: true, force: true });
  rmSync(sentinels, { recursive: true, force: true });
});

const log = () => {};

describe('no code runs under a root marked only by .pcl/', () => {
  it('analysis (pcl check, the LSP, the REPL’s first step) refuses the fn and evaluates nothing', () => {
    const loaded = loadProgramFile(join(dir, 'main.pcl'), SOURCE);
    expect(
      loaded.files.flatMap((file) => file.errors).map((error) => error.code)
    ).toEqual(['E_SEMANTIC_061']);
    expect(sentinel('fn')).toBe(false);
    expect(sentinel('resolver')).toBe(false);
  });

  it('the load run, a session and the REPL perform finds and evaluates nothing', async () => {
    const loaded = loadProgramFile(join(dir, 'main.pcl'), SOURCE);
    // pcl run and a session: openProjectCapabilities, with and without a program.
    const withProgram = await openProjectCapabilities({
      from: dir,
      program: loaded.program,
      log,
    });
    const folderOnly = await openProjectCapabilities({ from: dir, log });
    for (const result of [withProgram, folderOnly]) {
      expect('error' in result).toBe(false);
      if (!('error' in result)) expect(result.capabilities.size).toBe(0);
    }
    // The REPL: loadDeclaredCapabilities into its map.
    const into = new Map<string, CapabilityHandler>();
    expect(
      await loadDeclaredCapabilities({
        from: dir,
        program: loaded.program,
        into,
        log,
      })
    ).toBeNull();
    expect(into.size).toBe(0);
    expect(sentinel('fn')).toBe(false);
    expect(sentinel('resolver')).toBe(false);
  });

  it('a real pcl run exits in error, having evaluated nothing', () => {
    const cli = resolve(__dirname, '../../src/cli/index.ts');
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', cli, 'run', join(dir, 'main.pcl'), '--input', 'x'],
      {
        // tsx resolves from the repository; the file and its project are in dir.
        cwd: resolve(__dirname, '../..'),
        env: { ...process.env, PCL_TEST_SENTINELS: sentinels },
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(run.status).not.toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain('E_SEMANTIC_061');
    expect(sentinel('fn')).toBe(false);
    expect(sentinel('resolver')).toBe(false);
  }, 150_000);

  it('positive control: with a pcl.json, the same folder’s code is evaluated', async () => {
    writeFileSync(join(dir, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    const loaded = loadProgramFile(join(dir, 'main.pcl'), SOURCE);
    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
    const opened = await openProjectCapabilities({
      from: dir,
      program: loaded.program,
      log,
    });
    expect('error' in opened).toBe(false);
    await openProjectCapabilities({ from: dir, log });
    expect(sentinel('fn')).toBe(true);
    expect(sentinel('resolver')).toBe(true);
  });
});
