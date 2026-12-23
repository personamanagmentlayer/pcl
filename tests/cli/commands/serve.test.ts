/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — pcl serve (ADR-033)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `src/mcp` and `src/http` were written and tested, and nothing started them.
 * These cases start them the way a user does.
 *
 * `serve mcp` is driven twice: in-process through injected streams (fast,
 * every branch), and once as a real child process speaking JSON-RPC over its
 * own stdin and stdout — the only way to prove that stdout carries protocol
 * frames and nothing else, which is what an MCP client depends on.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  SERVE_EXIT,
  serveHttpCommand,
  serveMcpCommand,
} from '../../../src/cli/commands/serve';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
// Loaded here, at collection, though nothing below names it: `serve http`
// imports it lazily, and that cold load (Express, Swagger UI, the
// OpenTelemetry SDK — 5 to 7 s measured on an idle machine) otherwise ran
// inside the test's own time budget, which is what timed out under full-suite
// load. The lazy import then finds the module already loaded.
import '../../../src/http/server';
import { MCP_VERSION } from '../../../src/mcp/types/mcp';
import { MemoryBackend } from '../../../src/registry/backends/memory';

/** A shareable backend by configuration, served from memory (ADR-056). */
const SERVED_REGISTRY = {
  getBackendConfig: () => ({ type: 'sqlite' as const, path: 'unused.db' }),
  createBackend: async () => new MemoryBackend(),
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const PROGRAM = `
persona Writer { intent: "Write" }
persona Critic { intent: "Critique" }
workflow Draft {
  steps: Writer -> Critic
}
`;

let dir: string;
let stderr: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-serve-'));
  stderr = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, content: string): string {
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
}

/** A client end of an in-process `serve mcp`. */
function session() {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Record<string, unknown>[] = [];
  let buffer = '';
  output.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      frames.push(JSON.parse(buffer.slice(0, newline)));
      buffer = buffer.slice(newline + 1);
    }
  });
  const send = (message: unknown) =>
    input.write(`${JSON.stringify(message)}\n`);
  const answer = async (id: unknown) => {
    await vi.waitFor(() =>
      expect(frames.find((f) => f.id === id)).toBeDefined()
    );
    return frames.find((f) => f.id === id)!;
  };
  return { input, output, frames, send, answer };
}

const initialize = (id: number) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion: MCP_VERSION,
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  },
});

describe('pcl serve mcp', () => {
  it('serves a file: initialize, tools/list, a persona call, then stops when stdin closes', async () => {
    const file = write('team.pcl', PROGRAM);
    const client = session();
    const provider = new ScriptedProvider({
      script: { Writer: [{ content: 'a draft' }] },
    });

    const running = serveMcpCommand(
      file,
      {},
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        input: client.input,
        output: client.output,
        stderr: (line) => stderr.push(line),
        createProvider: () => provider,
        version: '9.9.9',
      }
    );

    client.send(initialize(1));
    const init = (await client.answer(1)).result as Record<string, unknown>;
    expect(init.protocolVersion).toBe(MCP_VERSION);
    expect(init.serverInfo).toEqual({ name: 'pcl', version: '9.9.9' });
    expect(init.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
    });

    client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (
      (await client.answer(2)).result as { tools: { name: string }[] }
    ).tools;
    expect(tools.map((t) => t.name)).toContain('persona_execute');

    client.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'persona_execute',
        arguments: { persona: 'Writer', input: 'write' },
      },
    });
    const called = (await client.answer(3)).result as {
      content: { text: string }[];
    };
    expect(called.content[0].text).toBe('a draft');

    // The notification was not answered: every frame is a response to an id.
    expect(client.frames.every((f) => f.id !== undefined)).toBe(true);

    client.input.end();
    await expect(running).resolves.toBe(SERVE_EXIT.OK);
    expect(stderr.join('\n')).toContain('serving');
  });

  it('serves discovery only, and says so, when no provider key is set', async () => {
    const file = write('team.pcl', PROGRAM);
    const client = session();

    const running = serveMcpCommand(
      file,
      {},
      {
        env: {},
        cwd: dir,
        input: client.input,
        output: client.output,
        stderr: (line) => stderr.push(line),
      }
    );

    client.send(initialize(1));
    await client.answer(1);
    client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = (
      (await client.answer(2)).result as { tools: { name: string }[] }
    ).tools.map((t) => t.name);

    expect(names).not.toContain('persona_execute');
    expect(names).toContain('persona_list');
    expect(stderr.join('\n')).toContain('Serving discovery only');

    client.input.end();
    await expect(running).resolves.toBe(SERVE_EXIT.OK);
  });

  it('refuses an explicitly named provider whose key is missing, with exit 2', async () => {
    const file = write('team.pcl', PROGRAM);

    const code = await serveMcpCommand(
      file,
      { provider: 'openai' },
      { env: {}, cwd: dir, stderr: (line) => stderr.push(line) }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('OPENAI_API_KEY');
  });

  it('does not serve a file that does not compile, and writes the diagnostics to stderr only', async () => {
    const file = write('broken.pcl', 'persona {');
    const client = session();

    const code = await serveMcpCommand(
      file,
      {},
      {
        env: {},
        cwd: dir,
        input: client.input,
        output: client.output,
        stderr: (line) => stderr.push(line),
      }
    );

    expect(code).toBe(SERVE_EXIT.FAILED);
    expect(stderr.join('\n')).toMatch(/E_PARSE/);
    expect(client.frames).toEqual([]);
  });

  it('answers exit 2 for a file that does not exist', async () => {
    const code = await serveMcpCommand(
      'missing.pcl',
      {},
      { env: {}, cwd: dir, stderr: (line) => stderr.push(line) }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('File not found');
  });

  it('stops on its abort signal', async () => {
    const file = write('team.pcl', PROGRAM);
    const client = session();
    const controller = new AbortController();

    const running = serveMcpCommand(
      file,
      {},
      {
        env: {},
        cwd: dir,
        input: client.input,
        output: client.output,
        stderr: (line) => stderr.push(line),
        signal: controller.signal,
      }
    );
    client.send(initialize(1));
    await client.answer(1);

    controller.abort();

    await expect(running).resolves.toBe(SERVE_EXIT.OK);
  });

  it('restores console.log once it stops', async () => {
    const file = write('team.pcl', PROGRAM);
    const client = session();
    const before = console.log;

    const running = serveMcpCommand(
      file,
      {},
      {
        env: {},
        cwd: dir,
        input: client.input,
        output: client.output,
        stderr: (line) => stderr.push(line),
      }
    );
    client.send(initialize(1));
    await client.answer(1);
    expect(console.log).not.toBe(before);

    client.input.end();
    await running;

    expect(console.log).toBe(before);
  });
});

describe('pcl serve mcp, as a real process', () => {
  it('speaks JSON-RPC on stdout and nothing else, and exits 0 when stdin closes', async () => {
    const file = write('team.pcl', PROGRAM);
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test' };
    delete env.ANTHROPIC_API_KEY;
    delete env.OPENAI_API_KEY;

    const child = spawn(
      process.execPath,
      [
        resolve(ROOT, 'node_modules/tsx/dist/cli.mjs'),
        resolve(ROOT, 'src/cli/index.ts'),
        'serve',
        'mcp',
        file,
      ],
      { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    let stdout = '';
    let childStderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on(
      'data',
      (chunk: Buffer) => (childStderr += chunk.toString())
    );
    const exited = new Promise<number | null>((resolveExit) =>
      child.on('exit', (code) => resolveExit(code))
    );

    child.stdin.write(`${JSON.stringify(initialize(1))}\n`);
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'persona_list', arguments: {} } })}\n`
    );
    child.stdin.write('not json\n');

    await vi.waitFor(
      () => expect(stdout.split('\n').filter(Boolean)).toHaveLength(3),
      { timeout: 60_000, interval: 100 }
    );
    child.stdin.end();

    expect(await exited).toBe(0);

    // Every line of stdout is a JSON-RPC frame — no banner, no log line.
    const frames = stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(frames.every((f) => f.jsonrpc === '2.0')).toBe(true);
    // Answers arrive in the order they complete, not the order they were
    // asked: matched by id.
    const byId = (id: unknown) => frames.find((f) => f.id === id)!;
    expect(
      (byId(1).result as { protocolVersion: string }).protocolVersion
    ).toBe(MCP_VERSION);
    expect(
      (byId(2).result as { content: { text: string }[] }).content[0].text
    ).toContain('- Writer');
    expect((byId(null).error as { code: number }).code).toBe(-32700);
    // What a human should read went to stderr.
    expect(childStderr).toContain('serving');
  }, 120_000);
});

describe('pcl serve http', () => {
  it.each([['abc'], ['80abc'], ['-1'], ['65536'], ['1.5'], ['']])(
    'refuses --port %p with exit 2, before starting anything',
    async (port) => {
      const errors: string[] = [];
      const spy = vi.spyOn(console, 'error').mockImplementation((line) => {
        errors.push(String(line));
      });
      try {
        expect(await serveHttpCommand({ port })).toBe(SERVE_EXIT.USAGE);
        expect(errors.join('\n')).toContain('--port must be a whole number');
      } finally {
        spy.mockRestore();
      }
    }
  );

  it('refuses an empty --host with exit 2', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await serveHttpCommand({ host: ' ' })).toBe(SERVE_EXIT.USAGE);
    } finally {
      spy.mockRestore();
    }
  });

  describe('the registry it serves (ADR-056)', () => {
    it.each([
      ['memory', { type: 'memory' }, 'lives in one process'],
      [
        'json-file without autoSave',
        { type: 'json-file', filePath: '/tmp/registry.json', autoSave: false },
        'holds the file lock for as long as it is open',
      ],
    ] as const)(
      'refuses a %s backend with exit 2, before opening it',
      async (_label, config, why) => {
        const lines: string[] = [];
        const createBackend = vi.fn();
        const code = await serveHttpCommand(
          { backend: 'local' },
          {
            stderr: (line) => lines.push(line),
            getBackendConfig: (name) => {
              expect(name).toBe('local');
              return config;
            },
            createBackend,
          }
        );

        expect(code).toBe(SERVE_EXIT.USAGE);
        const block = lines.join('\n');
        expect(block).toContain(
          `registry backend "local" is a ${config.type} backend a running server cannot share`
        );
        expect(block).toContain(why);
        expect(block).toContain('--backend <name>');
        expect(createBackend).not.toHaveBeenCalled();
      }
    );

    it('opens the default JSON-file backend: its writes take a lock shared with the CLI', async () => {
      const lines: string[] = [];
      const createBackend = vi.fn(async () => {
        const backend = new MemoryBackend();
        // Refused at connect so the command stops before listening: what is
        // asserted is that the configuration was accepted and opened.
        vi.spyOn(backend, 'connect').mockResolvedValue({
          ok: false,
          error: { code: 'CONNECTION_ERROR', message: 'probe stop' },
        });
        return backend;
      });
      const code = await serveHttpCommand(
        {},
        {
          stderr: (line) => lines.push(line),
          getBackendConfig: () => ({
            type: 'json-file',
            filePath: '/tmp/registry.json',
          }),
          createBackend,
        }
      );

      expect(createBackend).toHaveBeenCalledTimes(1);
      expect(code).toBe(SERVE_EXIT.FAILED);
      expect(lines.join('\n')).not.toContain('cannot share');
    });

    it('refuses a backend name nothing configures, with exit 2', async () => {
      const lines: string[] = [];
      const code = await serveHttpCommand(
        { backend: 'nope' },
        { stderr: (line) => lines.push(line), getBackendConfig: () => null }
      );

      expect(code).toBe(SERVE_EXIT.USAGE);
      expect(lines.join('\n')).toContain(
        'registry backend "nope" is not configured'
      );
    });

    it('fails with exit 1, naming the cause, when the backend does not connect', async () => {
      const lines: string[] = [];
      const backend = new MemoryBackend();
      vi.spyOn(backend, 'connect').mockResolvedValue({
        ok: false,
        error: { code: 'CONNECTION_ERROR', message: 'database is locked' },
      });
      const code = await serveHttpCommand(
        {},
        {
          stderr: (line) => lines.push(line),
          getBackendConfig: () => ({ type: 'sqlite', path: 'unused.db' }),
          createBackend: async () => backend,
        }
      );

      expect(code).toBe(SERVE_EXIT.FAILED);
      // ADR-081 R7.1: the cause is named by its backend, never by what the
      // driver said.
      expect(lines.join('\n')).toContain(
        'the default registry backend could not be opened: The registry backend (default) is unreachable: it did not connect'
      );
      expect(lines.join('\n')).not.toContain('database is locked');
    });
  });

  it(
    'starts on the requested port and stops on its signal',
    { timeout: 60_000 },
    async () => {
      const controller = new AbortController();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      // Telemetry is not under test here, and it starts the OpenTelemetry SDK
      // and a metrics listener on the fixed port 9464 that every test process
      // of a full run competes for.
      const telemetry = process.env.TELEMETRY_ENABLED;
      process.env.TELEMETRY_ENABLED = 'false';
      try {
        // Port 0: the system picks one, so nothing races another process.
        let exited: number | null = null;
        const running = serveHttpCommand(
          { port: '0', host: '127.0.0.1' },
          { signal: controller.signal, ...SERVED_REGISTRY }
        ).then((code) => {
          exited = code;
          return code;
        });
        await vi.waitFor(
          () => {
            // A start that failed says so at once, with its exit code and
            // what it printed, instead of waiting out the timeout.
            if (exited !== null) {
              throw new Error(
                `serve http exited with ${exited} before listening: ${error.mock.calls.map((c) => String(c[0])).join(' | ')}`
              );
            }
            expect(
              log.mock.calls.some((call) =>
                String(call[0]).includes('PCL HTTP Registry Server Started')
              )
            ).toBe(true);
          },
          { timeout: 30_000, interval: 50 }
        );
        const banner = String(
          log.mock.calls.find((call) =>
            String(call[0]).includes('Server Started')
          )![0]
        );
        expect(banner).toMatch(/http:\/\/127\.0\.0\.1:\d+/);

        controller.abort();
        await expect(running).resolves.toBe(SERVE_EXIT.OK);
      } finally {
        if (telemetry === undefined) delete process.env.TELEMETRY_ENABLED;
        else process.env.TELEMETRY_ENABLED = telemetry;
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
      }
    }
  );
});

describe('pcl registry init --password (CWE-214)', () => {
  it('is refused with exit 2, naming the safe way, without echoing the value', async () => {
    const child = spawn(
      process.execPath,
      [
        resolve(ROOT, 'node_modules/tsx/dist/cli.mjs'),
        resolve(ROOT, 'src/cli/index.ts'),
        'registry',
        'init',
        '--backend',
        'postgres',
        '--host',
        'localhost',
        '--database',
        'pcl',
        '--password',
        'hunter2-on-the-command-line',
      ],
      { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c.toString()));
    child.stderr.on('data', (c: Buffer) => (output += c.toString()));
    const code = await new Promise<number | null>((r) => child.on('exit', r));

    expect(code).toBe(2);
    expect(output).toContain('PCL_REGISTRY_PASSWORD');
    expect(output).not.toContain('hunter2-on-the-command-line');
  }, 120_000);
});
