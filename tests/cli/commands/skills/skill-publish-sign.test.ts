/**
 * `pcl skill publish --sign` (ADR-081, reinforced signatures) — the gap the
 * ADR left open: nothing produced a skill signature, so a project that
 * requires one (`skillSources.registry.signers`) could pin a skill but never
 * create the artefact the policy would accept.
 *
 * Through the real CLI over a real JSON-file registry:
 *   - `--sign` with no `--signer`, and `--signer` with no key, are usage
 *     refusals before anything is sent to the registry;
 *   - a key of the wrong algorithm is refused, naming the mismatch;
 *   - a correct `--signer`/`--key-ed25519` writes a `pcl.signature.v1`
 *     signature onto the published version, covering exactly
 *     `@org/package/name@version` and the canonical SHA-256 of the
 *     published text — the same shape and the same digest function
 *     (`canonicalSkillDigest`) the load-time policy (`signatureCovering`,
 *     `signatureFailure`, `src/loader/skill-signature.ts`) verifies against;
 *   - that exact signature is accepted by `signatureCovering` +
 *     `signatureFailure` against the signer's public key, and refused
 *     against another key or another version — proving the command's output
 *     is what the consumer the ADR already shipped actually checks.
 */

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KeyObject } from 'node:crypto';

import { JSONFileBackend } from '../../../../src/registry/backends/json-file';
import { RegistryManager } from '../../../../src/registry/manager';
import { canonicalSkillDigest } from '../../../../src/loader/skill-source';
import { skillVersionIdentity } from '../../../../src/loader/skill-signature';
import {
  signatureCovering,
  signatureFailure,
} from '../../../../src/loader/skill-signature';
import { generateSigningKey } from '../../../../src/security/signature';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 240_000;

interface Run {
  readonly code: number;
  readonly out: string;
}

function cli(dir: string, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd: dir, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, out: stdout + stderr });
      }
    );
  });
}

function skillText(version: string): string {
  return [
    '---',
    'name: signed-skill',
    'description: A skill signed at publish time',
    `version: ${version}`,
    '---',
    '',
    '# Signed Skill',
    '',
    'Body.',
    '',
  ].join('\n');
}

function pem(key: KeyObject): string {
  return key.export({ type: 'pkcs8', format: 'pem' }).toString();
}

async function project(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-skill-sign-'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  const init = await cli(
    dir,
    'registry',
    'init',
    '--backend',
    'json-file',
    '--db',
    'registry.json',
    '--scope',
    'local'
  );
  expect(init.code, init.out).toBe(0);
  return dir;
}

interface Store {
  readonly backend: JSONFileBackend;
  readonly registry: RegistryManager;
}

/**
 * The registry the CLI just wrote to, opened directly: `readBySlug` and
 * `getVersion` are `RegistryManager`'s (`IRegistry`), not the backend's own
 * `IBackend` surface, which only reads by id.
 */
async function store(dir: string): Promise<Store> {
  const backend = new JSONFileBackend({ filePath: join(dir, 'registry.json') });
  const connected = await backend.connect();
  if (!connected.ok) throw new Error(connected.error.message);
  const registry = new RegistryManager({
    backend,
    principal: { id: 'test-reader' },
  });
  return { backend, registry };
}

describe('pcl skill publish --sign', () => {
  it(
    '--sign with no --signer, and --signer with no key, refuse before anything is sent',
    async () => {
      const dir = await project();
      writeFileSync(join(dir, 'signed-skill.md'), skillText('1.0.0'));
      const keys = generateSigningKey('ed25519');
      writeFileSync(join(dir, 'signer.key'), pem(keys.privateKey));

      const noSigner = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public',
        '--key-ed25519',
        'signer.key'
      );
      expect(noSigner.code).toBe(1);
      expect(noSigner.out).toContain('--signer is required');

      const noKey = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public',
        '--signer',
        'mine-release'
      );
      expect(noKey.code).toBe(1);
      expect(noKey.out).toContain('no signing key');

      const { backend, registry } = await store(dir);
      const absent = await registry.readBySlug('@mine/kit/signed-skill');
      expect(absent.ok && absent.value).toBeNull();
      await backend.disconnect();
    },
    TIMEOUT
  );

  it(
    'refuses a key of the wrong algorithm, naming the mismatch',
    async () => {
      const dir = await project();
      writeFileSync(join(dir, 'signed-skill.md'), skillText('1.0.0'));
      const keys = generateSigningKey('ed25519');
      writeFileSync(join(dir, 'signer.key'), pem(keys.privateKey));

      const wrongFlag = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public',
        '--signer',
        'mine-release',
        '--key-ml-dsa-65',
        'signer.key'
      );
      expect(wrongFlag.code).toBe(1);
      expect(wrongFlag.out).toContain('is a ed25519 key');
      expect(wrongFlag.out).toContain(
        '--key-ml-dsa-65 takes a ml-dsa-65 private key'
      );
    },
    TIMEOUT
  );

  it(
    'writes a signature the load-time policy (signatureCovering + signatureFailure) accepts, and only for this version and this signer',
    async () => {
      const dir = await project();
      writeFileSync(join(dir, 'signed-skill.md'), skillText('1.0.0'));
      const keys = generateSigningKey('ed25519');
      const intruder = generateSigningKey('ed25519');
      writeFileSync(join(dir, 'signer.key'), pem(keys.privateKey));

      const published = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public',
        '--signer',
        'mine-release',
        '--key-ed25519',
        'signer.key'
      );
      expect(published.code, published.out).toBe(0);
      expect(published.out).toContain('Signed: ed25519 by mine-release');

      const { backend, registry } = await store(dir);
      const artifact = await registry.readBySlug('@mine/kit/signed-skill');
      expect(artifact.ok).toBe(true);
      if (!artifact.ok || artifact.value === null) throw new Error('not found');
      const version = await registry.getVersion(artifact.value.id, '1.0.0');
      expect(version.ok).toBe(true);
      if (!version.ok || version.value === null)
        throw new Error('version not found');
      const signature = version.value.signature;
      expect(signature).toBeDefined();
      await backend.disconnect();

      const text = skillText('1.0.0');
      const digest = canonicalSkillDigest(text);
      const identity = skillVersionIdentity('@mine/kit/signed-skill', '1.0.0');

      // Covers exactly this slug, this version and this text's digest.
      const covering = signatureCovering(
        signature,
        '@mine/kit/signed-skill',
        '1.0.0',
        digest
      );
      expect(covering.ok).toBe(true);
      if (!covering.ok) throw new Error(covering.reason);

      // Verifies against the signer's own public key.
      const okAgainstOwnKey = signatureFailure(covering.signature, [
        { signer: 'mine-release', keys: { ed25519: keys.publicKey } },
      ]);
      expect(okAgainstOwnKey).toBeNull();

      // Refused against another key: not the signer that produced it.
      const refusedAgainstOtherKey = signatureFailure(covering.signature, [
        { signer: 'mine-release', keys: { ed25519: intruder.publicKey } },
      ]);
      expect(refusedAgainstOtherKey).not.toBeNull();

      // Refused against an untrusted signer label.
      const refusedUntrustedLabel = signatureFailure(covering.signature, [
        { signer: 'someone-else', keys: { ed25519: keys.publicKey } },
      ]);
      expect(refusedUntrustedLabel).not.toBeNull();

      // Does not cover another version, or tampered text.
      const otherVersion = signatureCovering(
        signature,
        '@mine/kit/signed-skill',
        '1.1.0',
        digest
      );
      expect(otherVersion.ok).toBe(false);
      const otherDigest = signatureCovering(
        signature,
        '@mine/kit/signed-skill',
        '1.0.0',
        canonicalSkillDigest(`${text}\ntampered\n`)
      );
      expect(otherDigest.ok).toBe(false);

      // Sanity: the identity string the signature carries is the one the
      // policy derives from the slug and the version (never a second format).
      expect(
        covering.signature.manifest.components.some(
          (c) => c.name === identity && c.digest === digest
        )
      ).toBe(true);
    },
    TIMEOUT
  );

  it(
    'signs a version added to an already-published skill (update path), not only the first create',
    async () => {
      const dir = await project();
      writeFileSync(join(dir, 'signed-skill.md'), skillText('1.0.0'));
      const keys = generateSigningKey('ed25519');
      writeFileSync(join(dir, 'signer.key'), pem(keys.privateKey));

      const first = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public'
      );
      expect(first.code, first.out).toBe(0);
      expect(first.out).not.toContain('Signed:');

      writeFileSync(join(dir, 'signed-skill.md'), skillText('1.1.0'));
      const second = await cli(
        dir,
        'skill',
        'publish',
        'signed-skill.md',
        '--package',
        '@mine/kit',
        '--public',
        '--signer',
        'mine-release',
        '--key-ed25519',
        'signer.key'
      );
      expect(second.code, second.out).toBe(0);
      expect(second.out).toContain('Signed: ed25519 by mine-release');

      const { backend, registry } = await store(dir);
      const artifact = await registry.readBySlug('@mine/kit/signed-skill');
      if (!artifact.ok || artifact.value === null) throw new Error('not found');

      // The first version, recorded unsigned, keeps no signature (ADR-081:
      // a version's signature is frozen with it, never retrofitted).
      const v1 = await registry.getVersion(artifact.value.id, '1.0.0');
      expect(v1.ok && v1.value?.signature).toBeUndefined();

      const v11 = await registry.getVersion(artifact.value.id, '1.1.0');
      expect(v11.ok).toBe(true);
      if (!v11.ok || v11.value === null) throw new Error('version not found');
      const digest = canonicalSkillDigest(skillText('1.1.0'));
      const covering = signatureCovering(
        v11.value.signature,
        '@mine/kit/signed-skill',
        '1.1.0',
        digest
      );
      expect(covering.ok).toBe(true);
      await backend.disconnect();
    },
    TIMEOUT
  );
});
