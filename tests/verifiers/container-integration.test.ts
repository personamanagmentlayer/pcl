/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Verifier Tests: the container verifier against a real engine
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `verifiers.test.ts` checks the argv this verifier builds and drives it with an
 * injected runner: it proves the flags are right, not that the engine honours
 * them. This suite runs the verifier against a real Docker or Podman daemon and
 * asserts the isolation actually holds — no network, read-only root filesystem,
 * unprivileged user, workspace mounted, timeout enforced and the container
 * cleaned up.
 *
 * Closes the verification gap recorded as roadmap item 1.6.
 *
 * It is opt-in: set `PCL_CONTAINER_TESTS=1` with an engine available (the CI
 * `verifiers` job does). Without it, the suite is skipped rather than silently
 * reporting a pass it never established.
 *
 *   PCL_CONTAINER_TESTS=1 npx vitest run tests/verifiers/container-integration
 *
 * `PCL_CONTAINER_ENGINE` (docker | podman) and `PCL_CONTAINER_TEST_IMAGE`
 * (a tag to pull; its digest is resolved locally) override the defaults.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createContainerVerifier } from '../../src/verifiers';
import { present } from '../helpers/ast';

const run = promisify(execFile);

const ENABLED = process.env.PCL_CONTAINER_TESTS === '1';
const ENGINE = process.env.PCL_CONTAINER_ENGINE ?? 'docker';
const IMAGE_TAG = process.env.PCL_CONTAINER_TEST_IMAGE ?? 'busybox:1.37';

const context = (
  workspace: string,
  overrides: Record<string, unknown> = {}
) => ({
  workflow: 'W',
  runId: 'run-1',
  stepId: 'run-1:1',
  gate: 'tests',
  verifier: 'container.check',
  subject: 'model output; rm -rf / $(whoami)',
  workspace,
  signal: new AbortController().signal,
  ...overrides,
});

async function engineAvailable(): Promise<boolean> {
  try {
    await run(ENGINE, ['version', '--format', '{{.Server.Version}}']);
    return true;
  } catch {
    return false;
  }
}

/** Pulls the tag and returns the digest reference the verifier requires. */
async function pinnedImage(): Promise<string> {
  await run(ENGINE, ['pull', IMAGE_TAG], { maxBuffer: 8 * 1024 * 1024 });
  const { stdout } = await run(ENGINE, [
    'image',
    'inspect',
    IMAGE_TAG,
    '--format',
    '{{index .RepoDigests 0}}',
  ]);
  const reference = stdout.trim();
  if (!/@sha256:[0-9a-f]{64}$/.test(reference)) {
    throw new Error(
      `could not resolve a digest for ${IMAGE_TAG}: "${reference}"`
    );
  }
  return reference;
}

const describeMaybe = ENABLED ? describe : describe.skip;

describeMaybe('createContainerVerifier against a real engine', () => {
  let image: string;
  let workspace: string;
  let available = false;

  beforeAll(async () => {
    available = await engineAvailable();
    if (!available) return;
    image = await pinnedImage();
    workspace = await mkdtemp(join(tmpdir(), 'pcl-container-'));
    await writeFile(join(workspace, 'subject.txt'), 'the work under review\n');
  }, 300_000);

  const verifier = (command: string[], extra: Record<string, unknown> = {}) =>
    createContainerVerifier({
      id: 'container.check',
      image,
      command,
      timeoutMs: 60_000,
      engine: ENGINE,
      ...extra,
    });

  const skipUnlessAvailable = () => {
    if (!available) {
      throw new Error(
        `PCL_CONTAINER_TESTS=1 but no ${ENGINE} daemon answered: start one or unset the variable`
      );
    }
  };

  it('passes on exit code 0 and records the image it ran', async () => {
    skipUnlessAvailable();
    const result = await verifier(['true']).run(context(workspace));

    expect(result.status).toBe('pass');
    expect(result.evidence).toMatchObject({ engine: ENGINE, image });
  }, 120_000);

  it('fails on a non-zero exit code', async () => {
    skipUnlessAvailable();
    const result = await verifier(['false']).run(context(workspace));

    expect(result.status).toBe('fail');
  }, 120_000);

  it('mounts the workspace read-only at the mount path', async () => {
    skipUnlessAvailable();
    const readable = await verifier(['cat', '/workspace/subject.txt']).run(
      context(workspace)
    );
    expect(readable.status).toBe('pass');
    expect(readable.summary).toContain('the work under review');

    const writable = await verifier([
      'touch',
      '/workspace/written-by-the-gate',
    ]).run(context(workspace));
    expect(writable.status).toBe('fail');
    // The mount refuses the write, not the uid: an unprivileged user writing to
    // a writable mount would be told "Permission denied" instead.
    expect(writable.summary).toContain('Read-only file system');
  }, 180_000);

  it('gives the check no network interface but loopback', async () => {
    skipUnlessAvailable();
    // Asserting the namespace rather than reachability: a host that cannot
    // reach the internet anyway would make a "the request failed" assertion
    // pass whether or not --network=none was applied. On the default network
    // this same command also lists eth0.
    const result = await verifier(['ip', '-o', 'link']).run(context(workspace));

    expect(result.status).toBe('pass');
    expect(result.summary).toContain('lo');
    expect(result.summary).not.toContain('eth0');
  }, 120_000);

  it('reports an unreachable network, not a timeout, on a connect', async () => {
    skipUnlessAvailable();
    // An IP literal keeps DNS out of it. ENETUNREACH comes from the empty
    // namespace; a firewalled host with a network would time out instead.
    const result = await verifier([
      'wget',
      '-T',
      '3',
      '-O',
      '-',
      'http://1.1.1.1/',
    ]).run(context(workspace));

    expect(result.status).toBe('fail');
    expect(result.summary).toContain('Network is unreachable');
  }, 120_000);

  it('runs with a read-only root filesystem', async () => {
    skipUnlessAvailable();
    const result = await verifier(['touch', '/root-test']).run(
      context(workspace)
    );

    expect(result.status).toBe('fail');
    // Same distinction as the workspace: without --read-only this uid is told
    // "Permission denied", so the wording is what proves the flag took effect.
    expect(result.summary).toContain('Read-only file system');
  }, 120_000);

  it('still offers a writable tmpfs', async () => {
    skipUnlessAvailable();
    const result = await verifier(['touch', '/tmp/scratch']).run(
      context(workspace)
    );

    expect(result.status).toBe('pass');
  }, 120_000);

  it('runs as the unprivileged user it declares', async () => {
    skipUnlessAvailable();
    const result = await verifier(['id', '-u']).run(context(workspace));

    expect(result.status).toBe('pass');
    expect(present(result.summary, 'the verifier summary').trim()).toBe(
      '65534'
    );
  }, 120_000);

  it('stops a check that overruns its timeout and leaves no container behind', async () => {
    skipUnlessAvailable();
    const result = await verifier(['sleep', '120'], {
      timeoutMs: 3_000,
    }).run(context(workspace));

    expect(result.status).toBe('error');
    expect(result.summary).toMatch(/timed out/i);

    const { stdout } = await run(ENGINE, [
      'ps',
      '--filter',
      'name=pcl-verify-',
      '--format',
      '{{.Names}}',
    ]);
    expect(stdout.trim()).toBe('');
  }, 180_000);

  it('truncates output beyond the cap instead of buffering it', async () => {
    skipUnlessAvailable();
    const result = await verifier(['sh', '-c', 'yes pcl | head -c 200000'], {
      maxOutputBytes: 4_096,
    }).run(context(workspace));

    expect(result.status).toBe('error');
    expect(result.summary).toContain('exceeded 4096 bytes');
    expect(present(result.summary, 'the verifier summary').length).toBeLessThan(
      200_000
    );
  }, 120_000);

  it('refuses an image that is not pinned by digest', () => {
    expect(() =>
      createContainerVerifier({
        id: 'container.check',
        image: IMAGE_TAG,
        command: ['true'],
        engine: ENGINE,
      })
    ).toThrow(/pinned by digest/);
  });
});
