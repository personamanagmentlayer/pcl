/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the CLI's knowledge store: one encrypted file per topic, in the project
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020 D7, D8. `share { }` reads and writes a host's `KnowledgeStore`
 * (decision D1.2 of 2026-10-16); when the host is the CLI (`pcl run`,
 * `pcl session`), this is the store — and it is opened only when a loaded
 * persona declares `share { }` (decision D16: no write without a declaration).
 *
 * The same rules as the memory files (`disk-persistence.ts`): the directory's
 * real path must lie inside the project, files are `0600`, every file is
 * AES-256-GCM encrypted with the topic as additional authenticated data, and
 * a file that does not decrypt is an error naming it. There is no plaintext
 * mode: an entry is written by one persona and read by others, possibly in
 * other sessions, so the key is required.
 *
 * @module @pcl/runtime/memory/file-knowledge-store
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
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { KnowledgeStore, SharedKnowledge } from './knowledge-sharing.js';

const FORMAT = 'pcl.knowledge.v1';
const TOPIC = /^[A-Za-z_][A-Za-z0-9_-]{0,199}$/;

interface FileBody {
  readonly format: typeof FORMAT;
  readonly topic: string;
  readonly nonce: string;
  readonly tag: string;
  readonly data: string;
}

export class FileKnowledgeStore implements KnowledgeStore {
  private readonly requested: string;
  private readonly root: string;
  private readonly key: Buffer;
  /** The confined real directory, once it exists. */
  private confined: string | null = null;

  constructor(options: {
    readonly directory: string;
    readonly root: string;
    readonly key: Buffer | null;
  }) {
    if (options.key === null || options.key.length !== 32) {
      throw new Error(
        'share { } keeps its entries encrypted at rest: set PCL_MEMORY_KEY (32 bytes, base64)'
      );
    }
    this.key = options.key;
    this.requested = options.directory;
    this.root = options.root;
  }

  /**
   * The directory, confined by real path. Created — `0700` — only on the first
   * write: a store nobody writes to leaves no trace (decision D16).
   */
  private directory(create: boolean): string | null {
    if (this.confined !== null) return this.confined;
    if (!existsSync(this.requested)) {
      if (!create) return null;
      mkdirSync(this.requested, { recursive: true, mode: 0o700 });
    }
    const root = realpathSync(this.root);
    const directory = realpathSync(this.requested);
    const rel = relative(root, directory);
    if (
      rel === '' ||
      rel === '..' ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel)
    ) {
      throw new Error(
        `The knowledge directory resolves to ${directory}, outside ${root}: shared knowledge is written inside the project or not at all`
      );
    }
    this.confined = directory;
    return directory;
  }

  async put(entry: SharedKnowledge): Promise<void> {
    const entries = this.read(entry.topic).filter((e) => e.id !== entry.id);
    entries.push(entry);
    this.write(entry.topic, entries);
  }

  async get(id: string): Promise<SharedKnowledge | null> {
    for (const topic of this.topics()) {
      const found = this.read(topic).find((entry) => entry.id === id);
      if (found) return found;
    }
    return null;
  }

  async list(topic: string): Promise<readonly SharedKnowledge[]> {
    return this.read(topic);
  }

  async remove(id: string): Promise<boolean> {
    for (const topic of this.topics()) {
      const entries = this.read(topic);
      const kept = entries.filter((entry) => entry.id !== id);
      if (kept.length !== entries.length) {
        this.write(topic, kept);
        return true;
      }
    }
    return false;
  }

  private topics(): string[] {
    const directory = this.directory(false);
    if (directory === null) return [];
    return readdirSync(directory)
      .filter((file) => file.endsWith('.knowledge.json'))
      .map((file) => file.slice(0, -'.knowledge.json'.length))
      .filter((topic) => TOPIC.test(topic))
      .sort();
  }

  private fileOf(topic: string, directory: string): string {
    if (!TOPIC.test(topic)) {
      throw new Error(`"${topic}" is not a topic a file can be named after`);
    }
    return join(directory, `${topic}.knowledge.json`);
  }

  private read(topic: string): SharedKnowledge[] {
    const directory = this.directory(false);
    if (directory === null) return [];
    const file = this.fileOf(topic, directory);
    if (!existsSync(file)) return [];
    let body: FileBody;
    try {
      body = JSON.parse(readFileSync(file, 'utf8')) as FileBody;
    } catch (error) {
      throw new Error(
        `${file} is not a PCL knowledge file: ${(error as Error).message}`,
        {
          cause: error,
        }
      );
    }
    if (body.format !== FORMAT || body.topic !== topic) {
      throw new Error(`${file} is not the "${topic}" knowledge file`);
    }
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(body.nonce, 'base64')
      );
      decipher.setAAD(Buffer.from(topic, 'utf8'));
      decipher.setAuthTag(Buffer.from(body.tag, 'base64'));
      const text = Buffer.concat([
        decipher.update(Buffer.from(body.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(text) as SharedKnowledge[];
    } catch {
      throw new Error(
        `${file} does not decrypt with the given key: wrong key, or the file was altered`
      );
    }
  }

  private write(topic: string, entries: readonly SharedKnowledge[]): void {
    const file = this.fileOf(topic, this.directory(true)!);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(topic, 'utf8'));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(entries), 'utf8'),
      cipher.final(),
    ]);
    const body: FileBody = {
      format: FORMAT,
      topic,
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(body), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, file);
  }
}
