/**
 * Reference verifiers: process execution without a shell, and isolated
 * container runs.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runVerifier } from '../../src/runtime/gates';
import {
  buildContainerRunArgs,
  createContainerVerifier,
  createProcessVerifier,
  type ProcessRunRequest,
  type ProcessRunResult,
} from '../../src/verifiers';

const context = (overrides: Record<string, unknown> = {}) => ({
  workflow: 'W',
  runId: 'run-1',
  stepId: 'run-1:1',
  gate: 'tests',
  verifier: 'node.check',
  subject: 'model output; rm -rf / $(whoami)',
  signal: new AbortController().signal,
  ...overrides,
});

const node = (script: string, extra: Record<string, unknown> = {}) =>
  createProcessVerifier({
    id: 'node.check',
    command: process.execPath,
    args: ['-e', script],
    timeoutMs: 10_000,
    ...extra,
  });

describe('createProcessVerifier', () => {
  it('passes on exit code 0 and reports evidence', async () => {
    const result = await node('console.log("all green")').run(context());
    expect(result.status).toBe('pass');
    expect(result.summary).toContain('all green');
    expect(result.evidence).toMatchObject({
      exitCode: 0,
      outputBytes: expect.any(Number),
    });
  });

  it('fails on a non-zero exit code', async () => {
    const result = await node(
      'console.error("2 failing"); process.exit(3)'
    ).run(context());
    expect(result.status).toBe('fail');
    expect(result.summary).toContain('Exit code 3');
    expect(result.summary).toContain('2 failing');
  });

  it('never interprets the subject as a command, even on stdin', async () => {
    const verifier = node(
      'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{console.log(JSON.stringify(d))})',
      { passSubjectOnStdin: true }
    );
    const result = await verifier.run(context());
    expect(result.status).toBe('pass');
    expect(result.summary).toContain('model output; rm -rf / $(whoami)');
  });

  it('does not leak host environment variables', async () => {
    process.env.PCL_TEST_SECRET = 'top-secret';
    try {
      const result = await node(
        'console.log(process.env.PCL_TEST_SECRET ?? "absent")'
      ).run(context());
      expect(result.summary).toContain('absent');
      expect(result.summary).not.toContain('top-secret');
    } finally {
      delete process.env.PCL_TEST_SECRET;
    }
  });

  it('stops a process that exceeds its timeout', async () => {
    const verifier = node('setInterval(() => {}, 1000)', { timeoutMs: 200 });
    const started = Date.now();
    const result = await verifier.run(context());
    expect(result.status).toBe('error');
    expect(result.summary).toContain('timed out');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stops a process that exceeds its output limit', async () => {
    const verifier = node(
      'process.stdout.write("x".repeat(100000)); setInterval(()=>{},1000)',
      {
        maxOutputBytes: 1_000,
      }
    );
    const result = await verifier.run(context());
    expect(result.status).toBe('error');
    expect(result.summary).toContain('exceeded 1000 bytes');
  });

  it('reports a command that cannot start', async () => {
    const verifier = createProcessVerifier({
      id: 'missing.tool',
      command: join(tmpdir(), 'definitely-not-a-binary-pcl'),
    });
    const result = await verifier.run(context());
    expect(result.status).toBe('error');
    expect(result.summary).toContain('Cannot start');
  });

  it('requires a workspace when configured to run in it', async () => {
    const verifier = node('console.log(process.cwd())', { cwd: 'workspace' });
    expect((await verifier.run(context())).status).toBe('error');

    const workspace = await mkdtemp(join(tmpdir(), 'pcl-ws-'));
    try {
      const result = await verifier.run(context({ workspace }));
      expect(result.status).toBe('pass');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('works through runVerifier with evidence digests', async () => {
    const outcome = await runVerifier(
      node('process.exit(0)'),
      context(),
      new AbortController().signal
    );
    expect(outcome.status).toBe('pass');
    expect(outcome.evidenceDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ['an invalid id', { id: 'Bad Id', command: 'node' }],
    ['a batch file', { id: 'x', command: 'npm.cmd' }],
    ['an option-like command', { id: 'x', command: '--help' }],
    ['a zero timeout', { id: 'x', command: 'node', timeoutMs: 0 }],
  ])('rejects %s at creation', (_, options) => {
    expect(() => createProcessVerifier(options as never)).toThrow();
  });
});

describe('createContainerVerifier', () => {
  const digest = `registry.example/node@sha256:${'a'.repeat(64)}`;

  it('builds an isolated, network-less, read-only run', () => {
    const args = buildContainerRunArgs({
      name: 'pcl-verify-1',
      image: digest,
      command: ['npm', 'test'],
      workspace: '/tmp/ws',
      mountPath: '/workspace',
      memory: '1g',
      cpus: '1',
      pidsLimit: 256,
      user: '65534:65534',
      tmpfsSize: '256m',
    });

    expect(args).toEqual(
      expect.arrayContaining([
        '--rm',
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        'type=bind,source=/tmp/ws,target=/workspace,readonly',
      ])
    );
    expect(args.slice(-3)).toEqual([digest, 'npm', 'test']);
  });

  it('requires images pinned by digest', () => {
    expect(() =>
      createContainerVerifier({
        id: 'ts.test',
        image: 'node:22',
        command: ['npm', 'test'],
      })
    ).toThrow(/pinned by digest/);
    expect(() =>
      createContainerVerifier({
        id: 'ts.test',
        image: 'node:22',
        command: ['npm', 'test'],
        allowUnpinnedImage: true,
      })
    ).not.toThrow();
  });

  it.each([
    ['an option-like image', { image: '--privileged' }],
    ['a relative mount path', { mountPath: 'workspace' }],
    ['a non-numeric user', { user: 'root' }],
    ['an empty command', { command: [] }],
  ])('rejects %s', (_, override) => {
    expect(() =>
      createContainerVerifier({
        id: 'ts.test',
        image: digest,
        command: ['npm', 'test'],
        ...override,
      } as never)
    ).toThrow();
  });

  it('runs through the engine and kills the container when stopped', async () => {
    const requests: ProcessRunRequest[] = [];
    const runner = async (
      request: ProcessRunRequest
    ): Promise<ProcessRunResult> => {
      requests.push(request);
      return {
        exitCode: 1,
        output: 'FAIL signup.test.ts',
        outputBytes: 19,
        outputSha256: 'b'.repeat(64),
        timedOut: false,
        aborted: false,
        outputLimitExceeded: false,
        spawnError: null,
        durationMs: 5,
      };
    };
    const verifier = createContainerVerifier({
      id: 'ts.test',
      image: digest,
      command: ['npm', 'test'],
      engine: 'podman',
      runner,
    });

    const result = await verifier.run(context({ workspace: '/tmp/ws' }));
    expect(result.status).toBe('fail');
    expect(requests[0].command).toBe('podman');
    expect(requests[0].args[0]).toBe('run');
    expect(requests[0].onStop).toBeTypeOf('function');
    expect(Object.keys(requests[0].env)).not.toContain('PCL_TEST_SECRET');
  });

  it('refuses to run without a workspace', async () => {
    const verifier = createContainerVerifier({
      id: 'ts.test',
      image: digest,
      command: ['true'],
    });
    expect((await verifier.run(context())).status).toBe('error');
  });
});
