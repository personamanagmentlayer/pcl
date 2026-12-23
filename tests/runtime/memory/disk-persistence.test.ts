/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — judgements at rest: confined, encrypted, fail closed, erasable
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D8, decision D16 of 2026-10-18. `DiskMemoryPersistence` is what
 * `memory { store: disk(retain: …) }` writes through. Each rule it carries
 * exists because its absence is a way personal data leaks or outlives its
 * purpose; each is asserted here against a real temporary directory:
 *
 *   - the directory's **real** path lies inside the root — a link out of the
 *     project is refused;
 *   - AES-256-GCM with the persona as additional authenticated data, a key the
 *     host gives, never a silent fallback to plaintext;
 *   - a file that does not decrypt, parse or match is an error naming it —
 *     never an empty memory that the next save would write over;
 *   - a write replaces the file whole or not at all.
 *
 * File modes (`0700`/`0600`) are asserted only where the filesystem has them:
 * Windows maps them to the read-only bit, and the ADR says so.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DiskMemoryPersistence,
  memoryKeyFrom,
} from '../../../src/runtime/memory/disk-persistence';
import type { MemoryEntry } from '../../../src/runtime/memory/types';

const KEY = Buffer.alloc(32, 5);
const T0 = Date.UTC(2026, 9, 18, 12, 0, 0);

function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'm1',
    personaId: 'Analyst',
    timestamp: T0,
    type: 'fact',
    content: 'the client prefers Tuesday calls',
    metadata: { slot: 'facts', key: 'calls' },
    importance: 0.5,
    accessCount: 0,
    lastAccessed: T0,
    tags: [],
    ...overrides,
  };
}

let root: string;
let directory: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-disk-memory-'));
  directory = join(root, '.pcl', 'memory');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function open(
  overrides: Partial<{
    key: Buffer | null;
    plaintext: boolean;
    directory: string;
  }> = {}
): DiskMemoryPersistence {
  return new DiskMemoryPersistence({
    directory,
    root,
    key: KEY,
    plaintext: false,
    ...overrides,
  });
}

const fileOf = (persona: string) => join(directory, `${persona}.memory.json`);

describe('memoryKeyFrom', () => {
  it('reads 32 base64 bytes', () => {
    expect(memoryKeyFrom(KEY.toString('base64'))).toEqual(KEY);
    expect(memoryKeyFrom(`  ${KEY.toString('base64')}\n`)).toEqual(KEY);
  });

  it.each([undefined, '', '   '])('is null when absent (%j)', (text) => {
    expect(memoryKeyFrom(text)).toBeNull();
  });

  it('refuses a key of the wrong length, saying how long it was', () => {
    expect(() => memoryKeyFrom(Buffer.alloc(16).toString('base64'))).toThrow(
      'PCL_MEMORY_KEY must be 32 bytes, base64-encoded (got 16 bytes)'
    );
  });
});

describe('opening', () => {
  it('refuses relative paths', () => {
    expect(() => open({ directory: '.pcl/memory' })).toThrow(
      'The memory directory and its root must be absolute paths'
    );
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => open({ key: Buffer.alloc(31) })).toThrow(
      'The memory key must be 32 bytes (AES-256-GCM)'
    );
  });

  it('refuses no key unless the declaration says plaintext, creating nothing', () => {
    expect(() => open({ key: null })).toThrow(
      'store: disk(…) is encrypted at rest and no key was given'
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it('creates the directory, restricted where the filesystem allows', () => {
    open();

    expect(statSync(directory).isDirectory()).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
  });

  it('refuses a directory outside the root', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pcl-outside-'));
    try {
      expect(() => open({ directory: outside })).toThrow(
        'judgements are written inside the project or not at all'
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses the root itself', () => {
    expect(() => open({ directory: root })).toThrow('outside');
  });

  it('refuses a directory inside the root that links out of it', () => {
    const outside = mkdtempSync(join(tmpdir(), 'pcl-outside-'));
    try {
      const link = join(root, 'link');
      // A junction needs no privilege on Windows; elsewhere it is a symlink.
      symlinkSync(outside, link, 'junction');

      expect(() => open({ directory: join(link, 'memory') })).toThrow(
        'judgements are written inside the project or not at all'
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('encrypted', () => {
  it('round-trips entries', () => {
    open().save('Analyst', [entry(), entry({ id: 'm2' })]);

    expect(open().load('Analyst')).toEqual([entry(), entry({ id: 'm2' })]);
  });

  it('loads nothing for a persona with no file', () => {
    expect(open().load('Analyst')).toEqual([]);
  });

  it('keeps no plaintext on disk, under a fresh nonce each write', () => {
    const persistence = open();
    persistence.save('Analyst', [entry()]);
    const first = JSON.parse(readFileSync(fileOf('Analyst'), 'utf8'));
    persistence.save('Analyst', [entry()]);
    const second = JSON.parse(readFileSync(fileOf('Analyst'), 'utf8'));

    expect(JSON.stringify(first)).not.toContain('Tuesday');
    expect(first).toMatchObject({
      format: 'pcl.memory.v1',
      persona: 'Analyst',
      alg: 'AES-256-GCM',
    });
    expect(first.nonce).not.toBe(second.nonce);
  });

  it('writes the file restricted where the filesystem allows, and no temporary file stays', () => {
    open().save('Analyst', [entry()]);

    expect(readdirSync(directory)).toEqual(['Analyst.memory.json']);
    if (process.platform !== 'win32') {
      expect(statSync(fileOf('Analyst')).mode & 0o777).toBe(0o600);
    }
  });

  it('fails closed on a wrong key', () => {
    open().save('Analyst', [entry()]);

    expect(() => open({ key: Buffer.alloc(32, 6) }).load('Analyst')).toThrow(
      'does not decrypt with the given key: wrong key, or the file was altered'
    );
  });

  it('fails closed on an altered ciphertext', () => {
    open().save('Analyst', [entry()]);
    const body = JSON.parse(readFileSync(fileOf('Analyst'), 'utf8'));
    const data = Buffer.from(body.data, 'base64');
    data[data.length - 1] ^= 1;
    writeFileSync(
      fileOf('Analyst'),
      JSON.stringify({ ...body, data: data.toString('base64') })
    );

    expect(() => open().load('Analyst')).toThrow('does not decrypt');
  });

  it('refuses a file renamed to another persona, even with its header rewritten', () => {
    open().save('Analyst', [entry()]);
    const body = JSON.parse(readFileSync(fileOf('Analyst'), 'utf8'));
    writeFileSync(
      fileOf('Critic'),
      JSON.stringify({ ...body, persona: 'Critic' })
    );

    // The persona is authenticated data: the header alone cannot move a memory.
    expect(() => open().load('Critic')).toThrow('does not decrypt');
  });

  it('refuses a file renamed to another persona as it stands', () => {
    open().save('Analyst', [entry()]);
    renameSync(fileOf('Analyst'), fileOf('Critic'));

    expect(() => open().load('Critic')).toThrow(
      "is not Critic's memory (format or persona mismatch)"
    );
  });

  it('refuses an encrypted file when no key is given in plaintext mode', () => {
    open().save('Analyst', [entry()]);

    expect(() => open({ key: null, plaintext: true }).load('Analyst')).toThrow(
      'is encrypted and no key was given (PCL_MEMORY_KEY)'
    );
  });
});

describe('plaintext, only when declared', () => {
  it('round-trips unencrypted entries', () => {
    const persistence = open({ key: null, plaintext: true });
    persistence.save('Analyst', [entry()]);

    expect(JSON.parse(readFileSync(fileOf('Analyst'), 'utf8'))).toMatchObject({
      alg: 'none',
    });
    expect(persistence.load('Analyst')).toEqual([entry()]);
  });

  it('writes plaintext when declared even if a key exists', () => {
    open({ plaintext: true }).save('Analyst', [entry()]);

    expect(readFileSync(fileOf('Analyst'), 'utf8')).toContain('Tuesday');
  });

  it('refuses to read an unencrypted file as if it were protected', () => {
    open({ key: null, plaintext: true }).save('Analyst', [entry()]);

    expect(() => open().load('Analyst')).toThrow(
      'is unencrypted and the declaration does not say plaintext'
    );
  });
});

describe('malformed files', () => {
  beforeEach(() => {
    mkdirSync(directory, { recursive: true });
  });

  it('names a file that is not JSON', () => {
    writeFileSync(fileOf('Analyst'), '{not json');

    expect(() => open().load('Analyst')).toThrow(
      `${fileOf('Analyst')} is not a PCL memory file`
    );
  });

  it('refuses another format', () => {
    writeFileSync(
      fileOf('Analyst'),
      JSON.stringify({
        format: 'other',
        persona: 'Analyst',
        alg: 'none',
        data: '[]',
      })
    );

    expect(() => open({ plaintext: true }).load('Analyst')).toThrow(
      'format or persona mismatch'
    );
  });

  it('refuses a body that is not a list of entries', () => {
    writeFileSync(
      fileOf('Analyst'),
      JSON.stringify({
        format: 'pcl.memory.v1',
        persona: 'Analyst',
        alg: 'none',
        data: '{}',
      })
    );

    expect(() => open({ plaintext: true }).load('Analyst')).toThrow(
      'does not hold a list of memory entries'
    );
  });
});

describe('remove', () => {
  it('deletes the file and says so', () => {
    const persistence = open();
    persistence.save('Analyst', [entry()]);

    expect(persistence.remove('Analyst')).toBe(true);
    expect(readdirSync(directory)).toEqual([]);
  });

  it('answers false when there is no file', () => {
    expect(open().remove('Analyst')).toBe(false);
  });

  it('refuses a name that is not a single segment', () => {
    expect(() => open().remove('../Analyst')).toThrow('is not a persona name');
  });
});
