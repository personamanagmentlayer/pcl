/**
 * The encrypted JSON-file registry format (ADR-058).
 *
 * Format 1 derived its key with scrypt over the constant salt `'salt'` and cut
 * its IV from a UUID — 122 random bits of a 128-bit field, version nibbles
 * included. Format 2 stores a random scrypt salt, a fresh record salt and a
 * fresh 96-bit IV with each write, and authenticates its header.
 */

import { createCipheriv, randomUUID, scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JSONFileBackend } from '../../../src/registry/backends/json-file';
import { RegistryCipher } from '../../../src/registry/backends/json-encryption';
import { ArtifactType } from '../../../src/registry/interfaces';

const KEY = 'correct horse battery staple';

function draft(name: string) {
  return {
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [] },
    source: `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    published: false,
    deleted: false,
  };
}

/** What format 1 wrote: IV (16, from a UUID) | tag | ciphertext, key scrypt(k, 'salt'). */
function legacyEncrypt(plaintext: string, passphrase: string): Buffer {
  const key = scryptSync(passphrase, 'salt', 32);
  const iv = Buffer.from(randomUUID().replace(/-/g, '').slice(0, 32), 'hex');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

describe('JSON-file registry encryption', () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-json-crypto-'));
    filePath = join(dir, 'registry.enc');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes format 2 with a random salt and a fresh IV on every write', async () => {
    const backend = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: KEY,
    });
    await backend.connect();
    await backend.create(draft('Alpha'));
    const first = readFileSync(filePath);
    await backend.create(draft('Beta'));
    const second = readFileSync(filePath);

    expect(first.subarray(0, 6).toString('ascii')).toBe('PCLENC');
    expect(first[6]).toBe(2);
    expect([first[7], first[8], first[9]]).toEqual([17, 8, 1]);

    const scryptSalt = (b: Buffer) => b.subarray(10, 26).toString('hex');
    const recordSalt = (b: Buffer) => b.subarray(26, 42).toString('hex');
    const iv = (b: Buffer) => b.subarray(42, 54).toString('hex');
    expect(scryptSalt(first)).not.toBe(Buffer.from('salt').toString('hex'));
    expect(recordSalt(first)).not.toBe(recordSalt(second));
    expect(iv(first)).not.toBe(iv(second));
    expect(first.includes(Buffer.from('Alpha'))).toBe(false);

    await backend.disconnect();
    const reader = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: KEY,
    });
    expect((await reader.connect()).ok).toBe(true);
    const found = await reader.find({});
    expect(found.ok && found.value.map((a) => a.metadata.name).sort()).toEqual([
      'Alpha',
      'Beta',
    ]);
  });

  it('gives two files encrypted with one key two different scrypt salts', async () => {
    const other = join(dir, 'other.enc');
    for (const path of [filePath, other]) {
      const backend = new JSONFileBackend({
        filePath: path,
        encrypt: true,
        encryptionKey: KEY,
      });
      await backend.connect();
      await backend.disconnect();
    }
    expect(readFileSync(filePath).subarray(10, 26)).not.toEqual(
      readFileSync(other).subarray(10, 26)
    );
  });

  it('reads a format 1 file and rewrites it in format 2 on connect', async () => {
    const stored = {
      artifacts: {
        a1: {
          ...draft('Legacy'),
          id: 'a1',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
      versions: {},
      lastModified: '2026-01-01T00:00:00.000Z',
    };
    writeFileSync(filePath, legacyEncrypt(JSON.stringify(stored), KEY));
    expect(RegistryCipher.formatOf(readFileSync(filePath))).toBe(1);

    const backend = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: KEY,
    });
    expect((await backend.connect()).ok).toBe(true);
    const read = await backend.read('a1');
    expect(read.ok && read.value?.metadata.name).toBe('Legacy');
    expect(RegistryCipher.formatOf(readFileSync(filePath))).toBe(2);
  });

  it('leaves a format 1 file untouched when the key is wrong', async () => {
    const legacy = legacyEncrypt(JSON.stringify({ artifacts: {} }), KEY);
    writeFileSync(filePath, legacy);
    const backend = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: 'not the key',
    });
    const connected = await backend.connect();
    expect(connected.ok).toBe(false);
    if (!connected.ok) {
      expect(connected.error.code).toBe('CONNECTION_ERROR');
      expect(connected.error.message).toContain('wrong encryption key');
      expect(connected.error.message).not.toContain('not the key');
    }
    expect(readFileSync(filePath)).toEqual(legacy);
  });

  it('refuses a file whose header was altered to weaken the key derivation', async () => {
    const backend = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: KEY,
    });
    await backend.connect();
    await backend.create(draft('Alpha'));
    await backend.disconnect();

    const tampered = readFileSync(filePath);
    tampered[7] = 15;
    writeFileSync(filePath, tampered);
    const reader = new JSONFileBackend({
      filePath,
      encrypt: true,
      encryptionKey: KEY,
    });
    const connected = await reader.connect();
    expect(connected.ok).toBe(false);
  });

  it('refuses a cost parameter below the accepted range before deriving anything', () => {
    const cipher = new RegistryCipher(KEY);
    const sealed = cipher.encrypt(Buffer.from('{}'));
    sealed[7] = 10;
    expect(() => new RegistryCipher(KEY).decrypt(sealed)).toThrow(
      /unsupported/
    );
  });
});
