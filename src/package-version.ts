/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the version of this package, read from its manifest
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Several surfaces report a version — `/health/status`, `/health`, `/version`,
 * the telemetry resource, the meter and tracer scopes, the LSP `serverInfo`,
 * the provider adapters — and each had its own answer:
 * `process.env.npm_package_version || '1.0.0'`, or the literal `'1.0.0'`. The
 * environment variable is set only when a process is started through an npm
 * script, so every other launch reported a version this package never had.
 *
 * One source: the manifest this file ships with, found by walking up from the
 * module — one level below the root in `src/`, at the root of `dist/` or one
 * level below once bundled. Only the manifest named `@pcl/sdk` counts, so a
 * host's own `package.json` above an installed copy is never read by mistake.
 * `'unknown'` when none is found: a missing answer is said, not invented.
 *
 * Read on the first call, not at import. It used to run while the module
 * loaded, so importing anything that reports a version — the observability
 * layer, the providers, the runtime through them — read the disk, and a test
 * that mocks a filesystem or path module failed at import time, inside a
 * module it never asked for. The walk uses `URL` arithmetic rather than
 * `node:path` for the same reason: one dependency (`node:fs`), not three.
 *
 * @module @pcl/package-version
 */

import { readFileSync } from 'node:fs';

const PACKAGE_NAME = '@pcl/sdk';

/** Set once a manifest has been read; an unsuccessful read is retried. */
let cached: string | undefined;

function readPackageVersion(): string | undefined {
  let directory = new URL('.', import.meta.url);
  for (let depth = 0; depth < 4; depth++) {
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(new URL('package.json', directory), 'utf8')
      );
      if (typeof parsed === 'object' && parsed !== null) {
        const { name, version } = parsed as {
          name?: unknown;
          version?: unknown;
        };
        if (
          name === PACKAGE_NAME &&
          typeof version === 'string' &&
          version.length > 0
        ) {
          return version;
        }
      }
    } catch {
      // No manifest here, or not one we can read: try the parent.
    }
    directory = new URL('..', directory);
  }
  return undefined;
}

/** The published version of `@pcl/sdk`, or `'unknown'`. */
export function packageVersion(): string {
  cached ??= readPackageVersion();
  return cached ?? 'unknown';
}
