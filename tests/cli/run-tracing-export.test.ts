/**
 * `pcl run` with tracing on exports its spans before the process exits.
 *
 * The CLI used to initialise telemetry with tracing hard-disabled, and its
 * exit path called `process.exit` straight away: even a host that turned
 * tracing on would lose the last batch — every span of a short command.
 * Measured against a real child process, a fake Ollama and a fake OTLP
 * receiver on one loopback server.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

const received: string[] = [];
/** The bodies of the metric exports, as text: OTLP protobuf carries names as UTF-8. */
const metricBodies: string[] = [];
let server: Server;
let base: string;
let file: string;

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push(`${req.method} ${req.url}`);
      if (req.url === '/v1/metrics') {
        metricBodies.push(Buffer.concat(chunks).toString('latin1'));
      }
      if (req.url === '/api/chat') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            model: 'llama3',
            message: { role: 'assistant', content: 'ok' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 10,
            eval_count: 2,
          })
        );
        return;
      }
      res.end();
    });
  });
  await new Promise<void>((done) =>
    server.listen(0, '127.0.0.1', () => done())
  );
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'pcl-run-tracing-'));
  file = join(dir, 'flow.pcl');
  writeFileSync(
    file,
    'persona Echo { intent: "Answer" }\nworkflow Flow {\n  steps: Echo\n}\n'
  );
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

function run(
  tracing: 'true' | 'false',
  metrics: 'true' | 'false' = 'false'
): Promise<number> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, 'run', file, '--provider', 'ollama', '--model', 'llama3'],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          TELEMETRY_ENABLED: 'true',
          TRACING_ENABLED: tracing,
          TRACING_ENDPOINT: `${base}/v1/traces`,
          METRICS_ENABLED: metrics,
          METRICS_ENDPOINT: `${base}/v1/metrics`,
          // Where an unset signal used to go: a leak would be seen here.
          OTEL_EXPORTER_OTLP_ENDPOINT: base,
          OLLAMA_BASE_URL: base,
        },
        maxBuffer: 8 * 1024 * 1024,
      },
      (error) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done(code);
      }
    );
  });
}

describe('pcl run and telemetry', () => {
  it(
    'exports the run\x27s spans before exiting, and nothing but spans',
    async () => {
      received.length = 0;
      expect(await run('true')).toBe(0);
      expect(received).toContain('POST /v1/traces');
      expect(
        received.filter(
          (line) => line !== 'POST /v1/traces' && line !== 'POST /api/chat'
        )
      ).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'pushes the pcl_* metrics of the run over OTLP before exiting, with METRICS_ENABLED=true',
    async () => {
      received.length = 0;
      metricBodies.length = 0;
      expect(await run('false', 'true')).toBe(0);
      // Pushed, never a listener: a command that lasts seconds is scraped by
      // nobody, and the export at shutdown is what carries its numbers.
      expect(received).toContain('POST /v1/metrics');
      const pushed = metricBodies.join('');
      expect(pushed).toContain('pcl_persona_messages_total');
      expect(pushed).toContain('pcl_workflow_executions_total');
      expect(pushed).toContain('pcl_provider_requests_total');
      expect(
        received.filter(
          (line) => line !== 'POST /v1/metrics' && line !== 'POST /api/chat'
        )
      ).toEqual([]);
    },
    TIMEOUT
  );

  it(
    'exports nothing with tracing and metrics off',
    async () => {
      received.length = 0;
      expect(await run('false')).toBe(0);
      expect(received).toEqual(['POST /api/chat']);
    },
    TIMEOUT
  );
});
