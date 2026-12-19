/**
 * An exclusive lock on a file, shared by every process of one host and, by
 * staleness, across hosts on a shared filesystem (ADR-057).
 *
 * The lock is a sibling file created with `O_CREAT | O_EXCL` (`'wx'`), the one
 * primitive that is atomic on both NTFS and POSIX filesystems. It names its
 * holder (pid, host, a random token) and its mtime is refreshed while held, so
 * a waiter can tell a live holder from one that died: a holder is dead when it
 * ran on this host and its pid no longer exists, or when the lock has not been
 * refreshed for `staleMs`.
 *
 * Reentrant within one `FileLock`: a transaction holds it while its own
 * operations take it again.
 *
 * @module @pcl/registry/backends/file-lock
 */

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import type { PCLError, Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';

export interface FileLockOptions {
  /** How long `acquire` waits for another holder, in ms. */
  readonly timeoutMs: number;
  /** A lock not refreshed for this long is abandoned, in ms. */
  readonly staleMs: number;
}

interface LockOwner {
  readonly pid?: unknown;
  readonly host?: unknown;
  readonly token?: unknown;
}

/** Errors on which creating the lock file is retried rather than refused. */
const CONTENDED = new Set(['EEXIST', 'EPERM', 'EBUSY', 'EACCES']);

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) === 'EPERM';
  }
}

function readOwner(path: string): LockOwner | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as LockOwner;
  } catch {
    return null;
  }
}

export class FileLock {
  private readonly token = randomBytes(16).toString('hex');
  private holds = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly path: string,
    private readonly options: FileLockOptions
  ) {}

  get held(): boolean {
    return this.holds > 0;
  }

  async acquire(): Promise<Result<void>> {
    if (this.holds > 0) {
      this.holds++;
      return Ok(undefined);
    }

    const deadline = Date.now() + this.options.timeoutMs;
    let wait = 5;
    let lastError: unknown;
    for (;;) {
      const created = this.tryCreate();
      if (created === true) {
        this.holds = 1;
        this.startHeartbeat();
        return Ok(undefined);
      }
      if (created !== false) {
        return Err(created);
      }
      lastError = this.lastContention;
      if (this.breakIfStale()) continue;
      if (Date.now() >= deadline) {
        return Err({
          code: ErrorCode.LOCK_TIMEOUT,
          message:
            `The registry file is locked by another writer (${this.path}); ` +
            `it was not released within ${this.options.timeoutMs} ms.`,
          cause: lastError instanceof Error ? lastError : undefined,
        });
      }
      await delay(Math.min(wait, Math.max(1, deadline - Date.now())));
      wait = Math.min(wait * 2, 200) * (0.5 + Math.random());
    }
  }

  release(): void {
    if (this.holds === 0) return;
    this.holds--;
    if (this.holds > 0) return;
    this.stopHeartbeat();
    const owner = readOwner(this.path);
    if (owner?.token !== this.token) return;
    try {
      unlinkSync(this.path);
    } catch {
      // Already gone: nothing is left to release.
    }
  }

  private lastContention: unknown;

  /** True when created, false when contended, a refusal otherwise. */
  private tryCreate(): boolean | PCLError {
    let fd: number;
    try {
      fd = openSync(this.path, 'wx');
    } catch (error) {
      if (CONTENDED.has(codeOf(error) ?? '')) {
        this.lastContention = error;
        return false;
      }
      return {
        code: ErrorCode.IO_ERROR,
        message: `Cannot create the registry lock file ${this.path}`,
        cause: error instanceof Error ? error : undefined,
      };
    }
    try {
      writeSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          host: hostname(),
          token: this.token,
          acquiredAt: new Date().toISOString(),
        })
      );
    } finally {
      closeSync(fd);
    }
    return true;
  }

  /**
   * Removes an abandoned lock. The file is first renamed aside — only one
   * waiter can win that rename — and put back with `link` (which refuses to
   * overwrite) if it turns out a new holder replaced it meanwhile.
   */
  private breakIfStale(): boolean {
    let mtimeMs: number;
    try {
      mtimeMs = statSync(this.path).mtimeMs;
    } catch {
      return true;
    }
    const owner = readOwner(this.path);
    const sameHost = owner?.host === hostname();
    const dead =
      sameHost &&
      typeof owner?.pid === 'number' &&
      owner.pid !== process.pid &&
      !processExists(owner.pid);
    const abandoned = Date.now() - mtimeMs > this.options.staleMs;
    if (!dead && !abandoned) return false;

    const aside = `${this.path}.${randomBytes(6).toString('hex')}.stale`;
    try {
      renameSync(this.path, aside);
    } catch {
      return false;
    }
    const moved = readOwner(aside);
    if (moved?.token !== owner?.token) {
      try {
        linkSync(aside, this.path);
      } catch {
        // A third writer took the lock meanwhile; theirs stands.
      }
    }
    try {
      unlinkSync(aside);
    } catch {
      // Left for the next waiter's cleanup; it names no live holder.
    }
    return true;
  }

  private startHeartbeat(): void {
    const every = Math.max(50, Math.floor(this.options.staleMs / 3));
    this.heartbeat = setInterval(() => {
      const now = new Date();
      try {
        utimesSync(this.path, now, now);
      } catch {
        // The next acquire by anyone re-checks; a missing file is not ours.
      }
    }, every);
    this.heartbeat.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}
