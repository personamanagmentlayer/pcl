/**
 * ═══════════════════════════════════════════════════════════════════════════
 * `pcl-lsp` with no arguments speaks stdio (ADR-034)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Measured 2026-10-17, `node dist/lsp/server.js` with no argument:
 *
 * ```
 * Error: Connection input stream is not set. Use arguments of createConnection
 * or set command line parameters: '--node-ipc', '--stdio' or '--socket={number}'
 * ```
 *
 * followed by a stack trace. That is the first thing a newcomer sees when an
 * editor's `cmd` is `{ "pcl-lsp" }` — which is how most editors' documentation
 * writes a server command, and how the JetBrains and Emacs integrations of
 * this repository would be written by hand. The message is the library's, and
 * it names a flag the user did not know they needed.
 *
 * Every editor integration in `extensions/` passes `--stdio` explicitly, but a
 * server that crashes unless told the one transport editors use is a trap
 * rather than a requirement. With no transport flag the server now speaks
 * stdio; an explicit flag still wins.
 *
 * The test drives the real entry point in a child process, because the
 * defect is in what the process does at start-up: an in-process call would
 * rewrite `console` for the whole test worker.
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const SERVER = resolve(ROOT, 'src/lsp/server.ts');

/** One LSP message, framed the way the protocol frames it. */
function frame(message: unknown): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

interface Outcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly answered: boolean;
}

/** Start the server with `args`, send `initialize`, and wait for the answer. */
function initialize(args: string[]): Promise<Outcome> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [TSX, SERVER, ...args], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (answered: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      done({ stdout, stderr, answered });
    };

    const timer = setTimeout(() => finish(false), 40_000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.includes('"id":1') && stdout.includes('"capabilities"')) {
        finish(true);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('exit', () => finish(false));

    child.stdin.write(
      frame({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { processId: null, rootUri: null, capabilities: {} },
      })
    );
  });
}

describe('pcl-lsp transport selection', () => {
  it('answers initialize over stdio when started with no arguments', async () => {
    const outcome = await initialize([]);

    expect(outcome.stderr).not.toContain('Connection input stream is not set');
    expect(outcome.answered).toBe(true);
    expect(outcome.stdout).toContain('"completionProvider"');
  }, 60_000);

  it('still answers over stdio when --stdio is given', async () => {
    const outcome = await initialize(['--stdio']);

    expect(outcome.answered).toBe(true);
    expect(outcome.stdout).toContain('"definitionProvider"');
  }, 60_000);
});
