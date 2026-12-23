/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading and writing `pcl-lock.json`, one way for every writer
 * (ADR-077 D5, ADR-081 R4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two writers share the lock — `pcl install` (dependencies) and the remote
 * skill step (`skills`) — and each used to rebuild what it knew and write it
 * through a fixed `pcl-lock.json.tmp`: the install dropped the `skills`
 * section, and two writers at once wrote one temporary file and clobbered
 * each other. Here:
 *
 * - a read that finds the file and cannot parse it, or finds a malformed
 *   `skills` entry, is a **refusal**, never "no lock" (R4.5);
 * - a write is a read-modify-write under an exclusive `pcl-lock.json.lock`
 *   (`open(…, 'wx')`), through a temporary file whose name is unique, renamed
 *   over the lock (R4.7). The modification receives the current lock, so a
 *   section another writer owns is kept by construction.
 *
 * @module @pcl/build/lock-file
 */

import { randomBytes } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { rename, rm, stat, writeFile } from 'fs/promises';
import { join } from 'path';
import type { PCLLockFile } from './package-format';
import { readSkillLockSection } from './skill-sources';

export const LOCK_FILE = 'pcl-lock.json';

/** The format version a new `pcl-lock.json` records — the file's, not the package's. */
export const LOCK_FORMAT_VERSION = '1.0.0';

/** What a new lock records as `packageVersion` when `pcl.json` declares none. */
export const UNDECLARED_PACKAGE_VERSION = '0.0.0';

/** How long a writer waits for another to release the lock before refusing. */
export const LOCK_WAIT_MS = 10_000;

export type LockReading =
  | { readonly ok: true; readonly lock: PCLLockFile | null }
  | { readonly ok: false; readonly message: string };

/**
 * The lock as `text` holds it: null text is no lock; text that is not JSON,
 * not an object, or carries a malformed `skills` section is refused.
 */
export function parseLockText(text: string | null): LockReading {
  if (text === null) return { ok: true, lock: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      message:
        'pcl-lock.json exists and is not valid JSON: run "pcl install --update" to regenerate it, or restore it from version control',
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'pcl-lock.json is not a JSON object' };
  }
  const skills = readSkillLockSection((parsed as PCLLockFile).skills);
  if (!skills.ok) return { ok: false, message: skills.message };
  return { ok: true, lock: parsed as PCLLockFile };
}

/** The lock of the project at `root`, read synchronously (the resolver's read, D4). */
export function readLockFileSync(root: string): LockReading {
  let text: string | null;
  try {
    text = readFileSync(join(root, LOCK_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') text = null;
    else {
      return { ok: false, message: 'pcl-lock.json exists and cannot be read' };
    }
  }
  return parseLockText(text);
}

/** The lock at `path`, read inside the exclusive lock (a short, bounded file). */
function readLockFile(path: string): LockReading {
  let text: string | null;
  try {
    text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') text = null;
    else {
      return { ok: false, message: 'pcl-lock.json exists and cannot be read' };
    }
  }
  return parseLockText(text);
}

/** Thrown when the lock cannot be written: the message says why, and what to do. */
export class LockFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockFileError';
  }
}

/**
 * Reads the lock at `root`, hands it to `update`, and writes what `update`
 * returns — all under the exclusive `pcl-lock.json.lock`. `update` returning
 * null writes nothing. A lock that cannot be read is refused before `update`
 * runs, unless `onUnreadable` decides otherwise (only `pcl install --update`,
 * which regenerates the dependency sections, passes one).
 */
export async function updateLockFile(
  root: string,
  update: (
    current: PCLLockFile | null
  ) => PCLLockFile | null | Promise<PCLLockFile | null>,
  options: {
    readonly onUnreadable?: (message: string) => PCLLockFile | null;
    readonly waitMs?: number;
  } = {}
): Promise<void> {
  const path = join(root, LOCK_FILE);
  const release = await acquire(`${path}.lock`, options.waitMs ?? LOCK_WAIT_MS);
  try {
    const read = readLockFile(path);
    let current: PCLLockFile | null;
    if (read.ok) current = read.lock;
    else if (options.onUnreadable !== undefined) {
      current = options.onUnreadable(read.message);
    } else {
      throw new LockFileError(read.message);
    }
    const next = await update(current);
    if (next === null) return;
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  } finally {
    await release();
  }
}

/** Takes `lockPath` exclusively, waiting up to `waitMs` for another writer. */
async function acquire(
  lockPath: string,
  waitMs: number
): Promise<() => Promise<void>> {
  const deadline = Date.now() + waitMs;
  let delay = 20;
  for (;;) {
    try {
      // `wx`: created by this writer, or refused because another holds it.
      await writeFile(lockPath, `${process.pid}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      return async () => {
        await rm(lockPath, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (Date.now() >= deadline) {
      let age = '';
      try {
        age = ` (held for ${Math.round((Date.now() - (await stat(lockPath)).mtimeMs) / 1000)} s)`;
      } catch {
        // released meanwhile: the next attempt would have taken it
      }
      throw new LockFileError(
        `pcl-lock.json is being written by another pcl command${age}: nothing was written. ` +
          `Run the command again once it is done; if no pcl command is running, delete pcl-lock.json.lock`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 250);
  }
}
