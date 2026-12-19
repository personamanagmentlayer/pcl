/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl run --checkpoints` / `pcl run --resume` (ADR-055)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime's checkpoint/resume mechanism (ADR-055) was built and tested
 * against `createRuntime` directly; no CLI entry point ever opened a
 * checkpoint store, so `pcl run --checkpoints` and `pcl run --resume` were
 * declared and inert. This drives the real `pcl` binary, as a real operator
 * would: a three-step workflow is run against a real local HTTP server (the
 * same one an Ollama server would be), the process is SIGKILLed mid-step —
 * no graceful shutdown, no `finally`, the way a crash actually happens — and
 * a second, independent process resumes it with `--resume <runId>`.
 *
 * The property under test is never "the flag was accepted": it is what the
 * fake model server actually received. Two processes, one server, one call
 * count per step — if the resumed run re-ran a completed step, the server
 * would see a second request for it, and the assertions below would fail.
 */

import { type ChildProcessByStdio, spawn, spawnSync } from 'node:child_process';
import type { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');

const TIMEOUT = 60_000;

const PROGRAM = `
persona Collect { intent: "collect the facts" }
persona Analyse { intent: "analyse them" }
persona Report { intent: "write the final report" }

workflow Pipeline {
  steps: Collect -> Analyse -> Report
}
`;

/** Counts of the Ollama chat requests this fake server actually received, by step. */
interface Calls {
  collect: number;
  analyse: number;
  report: number;
}

/**
 * A fake Ollama server, good enough for `OllamaProvider.generateResponse`
 * (non-streaming `POST /api/chat`, `response.json()` read as-is): it answers
 * Collect and Analyse at once, and holds the *first* Report request open
 * forever — exactly the moment a real crash would happen, mid-call, after
 * the two previous steps are durably checkpointed.
 */
function fakeOllamaServer(): {
  readonly server: Server;
  readonly port: Promise<number>;
  readonly calls: Calls;
  /** Resolves the first time the server receives a Report request. */
  readonly firstReportRequest: Promise<void>;
} {
  const calls: Calls = { collect: 0, analyse: 0, report: 0 };
  let resolveFirstReport: () => void;
  const firstReportRequest = new Promise<void>((resolveIt) => {
    resolveFirstReport = resolveIt;
  });

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body: { messages?: { role: string; content: string }[] } =
        JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const system =
        body.messages?.find((m) => m.role === 'system')?.content ?? '';

      if (system.includes('collect the facts')) {
        calls.collect += 1;
        respond(res, 'FACTS');
        return;
      }
      if (system.includes('analyse them')) {
        calls.analyse += 1;
        respond(res, 'ANALYSIS of FACTS');
        return;
      }
      if (system.includes('write the final report')) {
        calls.report += 1;
        if (calls.report === 1) {
          // Never respond: the process that sent this request is about to be
          // SIGKILLed while it is still waiting on exactly this call.
          resolveFirstReport();
          return;
        }
        respond(res, 'REPORT DONE');
        return;
      }
      res.writeHead(500).end('unrecognised request');
    });
  });

  const port = new Promise<number>((resolveIt) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('fake Ollama server did not bind to a port');
      }
      resolveIt(address.port);
    });
  });

  return { server, port, calls, firstReportRequest };
}

function respond(
  res: import('node:http').ServerResponse,
  content: string
): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      model: 'llama2',
      created_at: new Date().toISOString(),
      message: { role: 'assistant', content },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 1,
      eval_count: 1,
    })
  );
}

/**
 * Hard-kills `child` and everything under it — a real crash, not a graceful
 * shutdown. `child.kill('SIGKILL')` alone is not enough on Windows: `tsx`
 * spawns its own loader subprocess, which Node's `kill()` never reaches
 * (Windows has no signal propagation to children; `taskkill` needs `/T` for
 * that), so the actual script keeps running, the model call stays open, and
 * the checkpoint's lease is never released. `taskkill /T /F` kills the whole
 * tree; everywhere else, `SIGKILL` already does.
 */
function hardKill(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    return;
  }
  child.kill('SIGKILL');
}

/** Spawns `pcl run` and resolves with its output and exit code once it exits. */
function runPcl(
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }
): {
  child: ChildProcessByStdio<null, Readable, Readable>;
  done: Promise<{ output: string; stdout: string; code: number | null }>;
} {
  const child = spawn(process.execPath, [TSX, CLI, 'run', ...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
    stdout += chunk.toString('utf8');
  });
  child.stderr.on(
    'data',
    (chunk: Buffer) => (output += chunk.toString('utf8'))
  );
  const done = new Promise<{
    output: string;
    stdout: string;
    code: number | null;
  }>((resolveIt) => {
    child.on('close', (code) => resolveIt({ output, stdout, code }));
  });
  return { child, done };
}

describe('pcl run --checkpoints / --resume (ADR-055)', () => {
  let workspace: string;
  let server: Server;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'pcl-run-checkpoints-'));
    // Marks the workspace as a PCL project: `--checkpoints` refuses to open a
    // store outside one.
    mkdirSync(join(workspace, '.pcl'));
    writeFileSync(join(workspace, 'pipeline.pcl'), PROGRAM, 'utf8');
  });

  afterEach(() => {
    server?.close();
    rmSync(workspace, { recursive: true, force: true });
  });

  it(
    'a hard-killed run resumes from its checkpoint without re-calling the model for its completed steps',
    async () => {
      const fake = fakeOllamaServer();
      server = fake.server;
      const port = await fake.port;

      // Real key, shared by both processes: a resuming process cannot
      // decrypt a checkpoint it did not write the key for, and this proves
      // the key path works, not merely that the flag is accepted.
      const checkpointKey = randomBytes(32).toString('base64');
      const env = {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        OPENAI_API_KEY: '',
        OLLAMA_BASE_URL: `http://127.0.0.1:${port}`,
        PCL_CHECKPOINT_KEY: checkpointKey,
        NO_COLOR: '1',
      };

      const first = runPcl(
        [
          'pipeline.pcl',
          '--provider',
          'ollama',
          '--input',
          'start',
          '--checkpoints',
        ],
        { cwd: workspace, env }
      );

      // Collect and Analyse have each answered once, and the process is now
      // blocked on Report's model call — the checkpoint's `started` record
      // for Report is durably on disk before this resolves (ADR-055: written
      // before the call it guards).
      await fake.firstReportRequest;
      expect(fake.calls.collect).toBe(1);
      expect(fake.calls.analyse).toBe(1);
      expect(fake.calls.report).toBe(1);

      // No graceful shutdown: this is what a crash is.
      hardKill(first.child);
      const firstResult = await first.done;
      expect(firstResult.code).not.toBe(0);

      const checkpointFiles = readdirSync(
        join(workspace, '.pcl', 'checkpoints')
      ).filter((name) => name.endsWith('.checkpoint.jsonl'));
      expect(checkpointFiles).toHaveLength(1);
      const runId = checkpointFiles[0]!.replace(/\.checkpoint\.jsonl$/, '');

      // A second, independent process: `--resume` alone, no --workflow,
      // --input or --checkpoints — the run's header carries the first two,
      // and --resume implies the third.
      const second = runPcl(
        ['pipeline.pcl', '--provider', 'ollama', '--resume', runId, '--json'],
        { cwd: workspace, env }
      );
      const secondResult = await second.done;

      expect(secondResult.code).toBe(0);
      // The proof: Collect and Analyse were never called again, and Report
      // was called exactly one more time (the resume's own live call).
      expect(fake.calls.collect).toBe(1);
      expect(fake.calls.analyse).toBe(1);
      expect(fake.calls.report).toBe(2);

      const parsed = JSON.parse(secondResult.stdout) as {
        status: string;
        output: string;
        workflow: string;
      };
      expect(parsed.status).toBe('completed');
      expect(parsed.workflow).toBe('Pipeline');
      expect(parsed.output).toBe('REPORT DONE');

      // The run completed: its checkpoint is erased, not left to accumulate
      // every input and output of a run nobody will resume again.
      expect(
        readdirSync(join(workspace, '.pcl', 'checkpoints')).filter((name) =>
          name.endsWith('.checkpoint.jsonl')
        )
      ).toHaveLength(0);
    },
    TIMEOUT
  );

  it(
    'without PCL_CHECKPOINT_KEY, warns that this process generated its own key and a later process cannot read it',
    async () => {
      const fake = fakeOllamaServer();
      server = fake.server;
      const port = await fake.port;

      const env = {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        OPENAI_API_KEY: '',
        OLLAMA_BASE_URL: `http://127.0.0.1:${port}`,
        PCL_CHECKPOINT_KEY: '',
        NO_COLOR: '1',
      };

      const run = runPcl(
        [
          'pipeline.pcl',
          '--provider',
          'ollama',
          '--input',
          'start',
          '--checkpoints',
        ],
        { cwd: workspace, env }
      );
      await fake.firstReportRequest;
      hardKill(run.child);
      const result = await run.done;

      expect(result.output).toContain('PCL_CHECKPOINT_KEY is not set');
      expect(result.output).toContain('generated for this process');
    },
    TIMEOUT
  );

  it(
    '--resume refuses to be combined with --workflow, --input or --input-file',
    async () => {
      const result = await runPcl(
        [
          'pipeline.pcl',
          '--resume',
          'some-run-id',
          '--workflow',
          'Pipeline',
          '--input',
          'x',
        ],
        { cwd: workspace, env: { ...process.env, NO_COLOR: '1' } }
      ).done;

      expect(result.code).toBe(2);
      expect(result.output).toContain('--resume cannot be combined with');
      expect(result.output).toContain('--workflow');
      expect(result.output).toContain('--input');
    },
    TIMEOUT
  );

  it(
    '--checkpoints outside any PCL project is refused by name, not by a silent no-op',
    async () => {
      const outside = mkdtempSync(join(tmpdir(), 'pcl-no-project-'));
      try {
        writeFileSync(join(outside, 'pipeline.pcl'), PROGRAM, 'utf8');
        const result = await runPcl(
          [
            'pipeline.pcl',
            '--provider',
            'ollama',
            '--input',
            'start',
            '--checkpoints',
          ],
          { cwd: outside, env: { ...process.env, NO_COLOR: '1' } }
        ).done;

        expect(result.code).toBe(2);
        expect(result.output).toContain('checkpoints need a PCL project');
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
    TIMEOUT
  );
});
