/**
 * Real directories for the capability tests.
 *
 * The resolver, the loader and the subprocess protocol are all about the
 * filesystem and about processes; a mocked `existsSync` or `spawn` can be made
 * to agree with any theory, so nothing here is mocked.
 */

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Project {
  /** The project root, marked by `pcl.json`. */
  readonly root: string;
  /** `<root>/capabilities`, created. */
  readonly dir: string;
  /** Writes `<dir>/<file>` and returns its path. */
  write(file: string, content: string): string;
}

const created: string[] = [];

/** A fresh temporary directory, removed by `removeTemporaryDirectories`. */
export function temporaryDirectory(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  created.push(path);
  return path;
}

export function removeTemporaryDirectories(): void {
  for (const path of created.splice(0)) {
    // Retried: on Windows a process killed by a bound releases its handle on
    // its working directory a moment after the kill returns.
    rmSync(path, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
}

/** A project with a `pcl.json` (optionally carrying a manifest) and a folder. */
export function makeProject(manifest: Record<string, unknown> = {}): Project {
  const root = temporaryDirectory('pcl-cap-');
  writeFileSync(
    join(root, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0', ...manifest })
  );
  const dir = join(root, 'capabilities');
  mkdirSync(dir);
  return {
    root,
    dir,
    write(file, content) {
      const path = join(dir, file);
      writeFileSync(path, content);
      return path;
    },
  };
}

/**
 * Whether this host lets an unprivileged process create a symbolic link.
 *
 * Probed, not assumed: Windows refuses without Developer Mode or the
 * SeCreateSymbolicLinkPrivilege, and a test that skipped on `win32` would
 * never run on a Windows host that does allow it.
 */
export const CAN_SYMLINK: boolean = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'pcl-symlink-probe-'));
  try {
    writeFileSync(join(probe, 'target'), '');
    symlinkSync(join(probe, 'target'), join(probe, 'link'), 'file');
    mkdirSync(join(probe, 'dir'));
    symlinkSync(join(probe, 'dir'), join(probe, 'dirlink'), 'junction');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();
