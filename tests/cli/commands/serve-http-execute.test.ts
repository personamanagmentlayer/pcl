/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl serve http --program` (ADR-049)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The command line of the execution route: every route option needs
 * `--program`; `--program` needs the list, both budgets and the audit log,
 * and names everything missing in one block (exit 2) before any server is
 * built. Given all of it, the server mounts the route and runs a call.
 */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseDuration,
  SERVE_EXIT,
  serveHttpCommand,
} from '../../../src/cli/commands/serve';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
// Loaded at collection: `serve http` imports it lazily, and its cold load
// would otherwise run inside a test's own time budget.
import '../../../src/http/server';
import { EXECUTOR_ENV, OPERATOR_ENV } from '../../../src/http/utils/operator';
import { MemoryBackend } from '../../../src/registry/backends/memory';
import { metrics } from '@opentelemetry/api';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';

class TestReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

const PROGRAM = `
persona Reviewer { intent: "Review" }
`;

let dir: string;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-serve-execute-'));
  lines = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const stderr = (line: string) => lines.push(line);

describe('pcl serve http, the execution route options', () => {
  it('refuses a route option without --program, naming it, with exit 2', async () => {
    const code = await serveHttpCommand(
      { allow: ['persona:Reviewer'], serverTokenBudget: 10 },
      { stderr, env: {}, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain(
      '--allow, --server-token-budget configure the execution route, which --program <file> mounts'
    );
  });

  it('names everything --program is missing in one block, with exit 2', async () => {
    writeFileSync(join(dir, 'team.pcl'), PROGRAM);

    const code = await serveHttpCommand(
      { program: 'team.pcl', allow: ['robot:Reviewer'], timeout: 'soon' },
      { stderr, env: {}, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    const block = lines.join('\n');
    expect(block).toContain('expected <persona|team|workflow>:<name>');
    expect(block).toContain('--server-token-budget <tokens> is required');
    expect(block).toContain('--invocation-token-budget <tokens> is required');
    expect(block).toContain(
      '--timeout "soon": expected <n>ms, <n>s, <n>m or <n>h'
    );
    expect(block).toContain('--audit <dir> is required');
  });

  it('requires PCL_AUDIT_SALT with --audit, never echoing a value', async () => {
    writeFileSync(join(dir, 'team.pcl'), PROGRAM);

    const code = await serveHttpCommand(
      {
        program: 'team.pcl',
        allow: ['persona:Reviewer'],
        serverTokenBudget: 1000,
        invocationTokenBudget: 100,
        audit: 'audit',
      },
      { stderr, env: { ANTHROPIC_API_KEY: 'k' }, cwd: dir }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain('PCL_AUDIT_SALT must be set');
  });

  it('refuses a provider key it does not have', async () => {
    writeFileSync(join(dir, 'team.pcl'), PROGRAM);

    const code = await serveHttpCommand(
      {
        program: 'team.pcl',
        allow: ['persona:Reviewer'],
        serverTokenBudget: 1000,
        invocationTokenBudget: 100,
        audit: 'audit',
      },
      {
        stderr,
        env: { PCL_AUDIT_SALT: 'a-salt-of-at-least-sixteen-bytes' },
        cwd: dir,
      }
    );

    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(lines.join('\n')).toContain('No AI provider configured');
  });

  it(
    'mounts the route and runs a call when everything is given',
    { timeout: 60_000 },
    async () => {
      writeFileSync(join(dir, 'team.pcl'), PROGRAM);
      const controller = new AbortController();
      const saved = new Map<string, string | undefined>();
      const env: Record<string, string> = {
        JWT_SECRET: 'a-cli-test-secret-not-the-published-one',
        TELEMETRY_ENABLED: 'false',
        [EXECUTOR_ENV.username]: 'cliexecutor',
        [EXECUTOR_ENV.email]: 'cliexecutor@example.com',
        [EXECUTOR_ENV.password]: 'SecurePass123',
        [OPERATOR_ENV.username]: 'clioperator',
        [OPERATOR_ENV.email]: 'clioperator@example.com',
        [OPERATOR_ENV.password]: 'SecurePass456',
      };
      // The server reads its accounts and secret from process.env.
      for (const [key, value] of Object.entries(env)) {
        saved.set(key, process.env[key]);
        process.env[key] = value;
      }
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      // Read back what the shared provider bulkhead reported.
      const reader = new TestReader();
      const meterProvider = new MeterProvider({ readers: [reader] });
      metrics.setGlobalMeterProvider(meterProvider);
      try {
        const provider = new ScriptedProvider({
          script: { Reviewer: [{ content: 'looks good' }] },
        });
        let exited: number | null = null;
        const running = serveHttpCommand(
          {
            port: '0',
            program: 'team.pcl',
            allow: ['persona:Reviewer'],
            serverTokenBudget: 100_000,
            invocationTokenBudget: 50_000,
            audit: 'audit',
            timeout: '30s',
            maxConcurrentProviderCalls: 1,
          },
          {
            signal: controller.signal,
            stderr,
            env: {
              ANTHROPIC_API_KEY: 'test-key',
              PCL_AUDIT_SALT: 'a-salt-of-at-least-sixteen-bytes',
            },
            cwd: dir,
            createProvider: () => provider,
            getBackendConfig: () => ({ type: 'sqlite', path: 'unused.db' }),
            createBackend: async () => new MemoryBackend(),
          }
        ).then((code) => (exited = code));

        let base = '';
        await vi.waitFor(
          () => {
            if (exited !== null) {
              throw new Error(
                `serve http exited with ${exited}: ${error.mock.calls.map((c) => String(c[0])).join(' | ')} ${lines.join(' | ')}`
              );
            }
            const banner = log.mock.calls
              .map((call) => String(call[0]))
              .find((text) => text.includes('Server Started'));
            expect(banner).toBeDefined();
            expect(banner).toContain(
              'Execute:      POST /api/v1/execute, mounted'
            );
            base = /Server:\s+(http:\/\/\S+)/.exec(banner!)![1]!;
          },
          { timeout: 30_000, interval: 50 }
        );

        const login = await fetch(`${base}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'cliexecutor',
            password: 'SecurePass123',
          }),
        }).then((r) => r.json() as Promise<{ data: { token: string } }>);
        const answer = await fetch(`${base}/api/v1/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${login.data.token}`,
          },
          body: JSON.stringify({
            kind: 'persona',
            target: 'Reviewer',
            input: 'review this',
          }),
        });

        expect(answer.status).toBe(200);
        expect(
          ((await answer.json()) as { data: { output: string } }).data.output
        ).toBe('looks good');
        // The call was journalled where --audit said.
        expect(readdirSync(join(dir, 'audit')).length).toBeGreaterThan(0);

        // Its provider call took a slot of the one bulkhead the command
        // built (--max-concurrent-provider-calls), bridged to pcl_scheduler_*.
        const { resourceMetrics } = await reader.collect();
        const completed = resourceMetrics.scopeMetrics
          .flatMap((scope) => scope.metrics)
          .filter((m) => m.descriptor.name === 'pcl_scheduler_completed_total')
          .flatMap((m) => m.dataPoints.map((p) => p.value as number))
          .reduce((a, b) => a + b, 0);
        expect(completed).toBe(1);

        // And recorded where the operator reads costs: the command built one
        // registry and handed it to the route's runtimes and to /costs.
        const operator = await fetch(`${base}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: 'clioperator',
            password: 'SecurePass456',
          }),
        }).then((r) => r.json() as Promise<{ data: { token: string } }>);
        const costs = await fetch(`${base}/api/v1/costs`, {
          headers: { Authorization: `Bearer ${operator.data.token}` },
        });
        expect(costs.status).toBe(200);
        const summary = (
          (await costs.json()) as {
            data: {
              summary: {
                global: {
                  requestCount: number;
                  totalTokens: number;
                  byPersona: Record<string, { requests: number }>;
                };
              };
            };
          }
        ).data.summary.global;
        expect(summary.requestCount).toBe(1);
        expect(summary.totalTokens).toBeGreaterThan(0);
        expect(summary.byPersona['Reviewer']?.requests).toBe(1);

        controller.abort();
        await expect(running).resolves.toBe(SERVE_EXIT.OK);
      } finally {
        controller.abort();
        metrics.disable();
        await meterProvider.shutdown();
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  );
});

describe('parseDuration', () => {
  it.each([
    ['250ms', 250],
    ['30s', 30_000],
    ['5m', 300_000],
    ['2h', 7_200_000],
  ])('reads %s as %d ms', (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });

  it.each(['', '0s', '1.5s', '10', '-1s', '1d', 's'])('refuses %p', (text) => {
    expect(parseDuration(text)).toBeNull();
  });
});
