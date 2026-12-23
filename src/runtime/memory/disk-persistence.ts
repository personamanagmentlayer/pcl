/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — judgements at rest: confined, restricted, encrypted, erasable
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D8, decision D16 of 2026-10-18: PCL may write a persona's
 * judgements to disk, **off by default**, and only when the persona declares
 * `memory { store: disk(retain: …) }`. Everything this file does exists
 * because its absence is a way personal data leaks or outlives its purpose:
 *
 *   - **Confined.** The directory is given by the host (the CLI passes
 *     `<project>/.pcl/memory`), and its **real** path — links followed — must
 *     lie inside the root it was resolved against (the ADR-026 D7 rule). A
 *     persona name is a single path segment, checked before any file call.
 *   - **Restricted.** Directory `0700`, files `0600`. Windows maps these
 *     modes to the read-only bit only; there the user profile's ACL is the
 *     boundary, and the ADR says so.
 *   - **Encrypted** with AES-256-GCM unless the declaration says `plaintext`:
 *     a fresh 96-bit nonce per write, the persona name as additional
 *     authenticated data (a file renamed to another persona fails to open),
 *     the key from the host (`PCL_MEMORY_KEY` read by the CLI, never by the
 *     library, never hard-coded). A missing key with no `plaintext` refuses.
 *   - **Fail closed.** A file that does not decrypt, does not parse or carries
 *     another format is an error naming the file — never an empty memory, which
 *     would silently overwrite it on the next save.
 *   - **Erasable.** `remove` deletes the file (GDPR art. 17).
 *   - **One file, one persona.** On a case-insensitive filesystem (Windows,
 *     macOS) `Analyst` and `analyst` name the same file: a file found only by
 *     case folding belongs to the other persona, so `load` and `save` refuse
 *     and `remove` leaves it — erasing one persona never deletes another's.
 *
 * @module @pcl/runtime/memory/disk-persistence
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import type { MemoryEntry } from './types.js';

/** What `MemoryStorage` persists through. Synchronous, like its callers. */
export interface MemoryPersistence {
  load(persona: string): MemoryEntry[];
  save(persona: string, entries: readonly MemoryEntry[]): void;
  remove(persona: string): boolean;
}

export interface DiskPersistenceOptions {
  /** Absolute directory the files live in. Created `0700` if absent. */
  readonly directory: string;
  /** The root `directory` must stay inside, real paths compared. */
  readonly root: string;
  /** 32-byte AES-256-GCM key, or null. */
  readonly key: Buffer | null;
  /** Write unencrypted: only when the declaration says `plaintext`. */
  readonly plaintext: boolean;
}

const FORMAT = 'pcl.memory.v1';
const NAME = /^[A-Za-z_][A-Za-z0-9_:.#-]{0,199}$/;

interface FileBody {
  readonly format: typeof FORMAT;
  readonly persona: string;
  readonly alg: 'AES-256-GCM' | 'none';
  readonly nonce?: string;
  readonly tag?: string;
  readonly data: string;
}

/** Reads `PCL_MEMORY_KEY`-shaped text: 32 bytes, base64. Null when absent. */
export function memoryKeyFrom(text: string | undefined): Buffer | null {
  if (text === undefined || text.trim() === '') return null;
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) {
    throw new Error(
      `PCL_MEMORY_KEY must be 32 bytes, base64-encoded (got ${key.length} bytes)`
    );
  }
  return key;
}

export class DiskMemoryPersistence implements MemoryPersistence {
  private readonly directory: string;

  constructor(private readonly options: DiskPersistenceOptions) {
    if (!isAbsolute(options.directory) || !isAbsolute(options.root)) {
      throw new Error(
        'The memory directory and its root must be absolute paths'
      );
    }
    if (options.key !== null && options.key.length !== 32) {
      throw new Error('The memory key must be 32 bytes (AES-256-GCM)');
    }
    if (options.key === null && !options.plaintext) {
      throw new Error(
        'store: disk(…) is encrypted at rest and no key was given: set PCL_MEMORY_KEY (32 bytes, base64), ' +
          'or declare store: disk(retain: …, plaintext) to keep judgements unencrypted knowingly'
      );
    }
    if (!existsSync(options.directory)) {
      mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    }
    const realRoot = realpathSync(options.root);
    const realDirectory = realpathSync(options.directory);
    if (!inside(realRoot, realDirectory)) {
      throw new Error(
        `The memory directory ${options.directory} resolves to ${realDirectory}, outside ${realRoot}: ` +
          'judgements are written inside the project or not at all'
      );
    }
    this.directory = realDirectory;
  }

  load(persona: string): MemoryEntry[] {
    const file = this.ownFile(persona);
    if (file === null) return [];
    let body: FileBody;
    try {
      body = JSON.parse(readFileSync(file, 'utf8')) as FileBody;
    } catch (error) {
      throw new Error(
        `${file} is not a PCL memory file: ${(error as Error).message}`,
        { cause: error }
      );
    }
    if (body.format !== FORMAT || body.persona !== persona) {
      throw new Error(
        `${file} is not ${persona}'s memory (format or persona mismatch)`
      );
    }
    let text: string;
    if (body.alg === 'none') {
      if (!this.options.plaintext) {
        throw new Error(
          `${file} is unencrypted and the declaration does not say plaintext: refusing to read it as if it were protected`
        );
      }
      text = body.data;
    } else {
      if (this.options.key === null) {
        throw new Error(
          `${file} is encrypted and no key was given (PCL_MEMORY_KEY)`
        );
      }
      try {
        const decipher = createDecipheriv(
          'aes-256-gcm',
          this.options.key,
          Buffer.from(body.nonce ?? '', 'base64')
        );
        decipher.setAAD(Buffer.from(persona, 'utf8'));
        decipher.setAuthTag(Buffer.from(body.tag ?? '', 'base64'));
        text = Buffer.concat([
          decipher.update(Buffer.from(body.data, 'base64')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw new Error(
          `${file} does not decrypt with the given key: wrong key, or the file was altered`
        );
      }
    }
    const entries = JSON.parse(text) as unknown;
    if (!Array.isArray(entries)) {
      throw new Error(`${file} does not hold a list of memory entries`);
    }
    return entries as MemoryEntry[];
  }

  save(persona: string, entries: readonly MemoryEntry[]): void {
    const file = this.ownFile(persona) ?? this.fileOf(persona);
    const text = JSON.stringify(entries);
    let body: FileBody;
    if (this.options.key !== null && !this.options.plaintext) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', this.options.key, nonce);
      cipher.setAAD(Buffer.from(persona, 'utf8'));
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      body = {
        format: FORMAT,
        persona,
        alg: 'AES-256-GCM',
        nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: data.toString('base64'),
      };
    } else {
      body = { format: FORMAT, persona, alg: 'none', data: text };
    }
    // Written beside, then renamed: a crash mid-write leaves the old file, never
    // half a new one.
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(body), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, file);
  }

  remove(persona: string): boolean {
    const file = this.fileOf(persona);
    if (!existsSync(file) || !this.namedExactly(file)) return false;
    rmSync(file, { force: true });
    return true;
  }

  /**
   * The persona's file when it exists, null when it does not. A file that
   * exists only by case folding is another persona's: refused, never read
   * nor overwritten.
   */
  private ownFile(persona: string): string | null {
    const file = this.fileOf(persona);
    if (!existsSync(file)) return null;
    if (!this.namedExactly(file)) {
      throw new Error(
        `The memory file of "${persona}" would be another persona's on this filesystem (names differing only by case): ` +
          'rename one of the two personas to keep both memories'
      );
    }
    return file;
  }

  private namedExactly(file: string): boolean {
    return readdirSync(this.directory).includes(basename(file));
  }

  private fileOf(persona: string): string {
    if (!NAME.test(persona) || persona.includes('..')) {
      throw new Error(
        `"${persona}" is not a persona name a memory file can be named after`
      );
    }
    // `::` (a module persona) is not a valid file character everywhere.
    return join(this.directory, `${persona.replaceAll(':', '~')}.memory.json`);
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}
