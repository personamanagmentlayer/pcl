/**
 * ADR-073 P5 — fd 1 carries protocol frames and nothing else, and the engine
 * exits when its stdin closes. A real child process runs `src/engine/main.ts`
 * (through `tsx`), with a preload that writes through every console method
 * and `process.stdout.write` once the guard is in place: every line of the
 * child's stdout must be a schema-valid engine frame, and every marker must
 * reach stderr instead.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateEngineFrame } from '../../src/engine/protocol/validate';
import { initializeParams } from './support/engine-harness';

const ROOT = resolve(__dirname, '../..');
const TSX = join(ROOT, 'node_modules', 'tsx', 'package.json');
const MAIN = join(ROOT, 'src', 'engine', 'main.ts');
const SUPPORT = join(__dirname, 'support');

const MARKERS = [
  'LEAK-console.log',
  'LEAK-console.info',
  'LEAK-console.debug',
  'LEAK-console.dir',
  'LEAK-console.table',
  'LEAK-console.trace',
  'LEAK-console.group',
  'LEAK-console.count',
  'LEAK-process.stdout.write',
  'LEAK-buffer-write',
  'LEAK-callback-write',
];

interface Child {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly exit: Promise<number | null>;
}

function spawnEngine(preloads: readonly string[]): Child {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      ...preloads.flatMap((preload) => ['--import', pathToUrl(preload)]),
      MAIN,
    ],
    { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  );
  let out = '';
  let err = '';
  child.stdout
    .setEncoding('utf8')
    .on('data', (chunk: string) => (out += chunk));
  child.stderr
    .setEncoding('utf8')
    .on('data', (chunk: string) => (err += chunk));
  const exit = new Promise<number | null>((done) =>
    child.on('exit', (code) => done(code))
  );
  return { child, stdout: () => out, stderr: () => err, exit };
}

function pathToUrl(path: string): string {
  return new URL(`file:///${path.replace(/\\/g, '/').replace(/^\/+/, '')}`)
    .href;
}

async function waitFor(
  predicate: () => boolean,
  ms: number,
  what: string
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe('fd 1 is reserved for protocol frames (P5)', () => {
  it('tsx is installed for the child-process tests', () => {
    expect(existsSync(TSX)).toBe(true);
  });

  it('nothing but protocol frames reaches fd 1 when code calls console.log, console.dir and process.stdout.write', async () => {
    const engine = spawnEngine([join(SUPPORT, 'stdout-probe.mjs')]);
    engine.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'engine/initialize', params: initializeParams() })}\n`
    );
    await waitFor(
      () =>
        engine.stdout().includes('"id":1') &&
        MARKERS.every((m) => engine.stderr().includes(m)),
      150_000,
      'the initialize reply and every marker on stderr'
    );
    engine.child.stdin.end();
    expect(await engine.exit).toBe(0);

    const lines = engine.stdout().split('\n');
    expect(lines.pop()).toBe(''); // the last frame ends with a newline
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const frame: unknown = JSON.parse(line);
      expect(validateEngineFrame(frame).ok, line).toBe(true);
    }
    const reply = JSON.parse(lines[0]!) as {
      result: { engine: { digest: string; node: string; version: string } };
    };
    expect(reply.result.engine.node).toBe(process.version);
    expect(reply.result.engine.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const marker of MARKERS) {
      expect(engine.stdout()).not.toContain(marker);
      expect(engine.stderr()).toContain(marker);
    }
  }, 240_000);

  it('exits on stdin EOF', async () => {
    const engine = spawnEngine([]);
    engine.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'engine/initialize', params: initializeParams() })}\n`
    );
    await waitFor(
      () => engine.stdout().includes('"id":1'),
      150_000,
      'the initialize reply'
    );
    engine.child.stdin.end();
    const started = Date.now();
    expect(await engine.exit).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 240_000);

  it('a line that is not a frame is a protocol violation: counted, then the engine exits non-zero', async () => {
    const engine = spawnEngine([]);
    engine.child.stdin.write('this is not json\n');
    const code = await engine.exit;
    expect(code).toBe(2);
    const lines = engine.stdout().trim().split('\n');
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        jsonrpc: '2.0',
        method: 'log',
        params: { level: 'error', reason: 'protocol-violation', count: 1 },
      },
    ]);
  }, 240_000);
});
