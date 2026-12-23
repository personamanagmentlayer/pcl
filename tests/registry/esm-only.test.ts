/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — No CommonJS `require` in the registry
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The package is `"type": "module"` and ships ESM, where `require` is simply not
 * defined. Two call sites in this module used it anyway:
 *
 * - `json-file.ts`, in `getFileSize()`, called `require('fs').statSync` while
 *   the module already imported from `node:fs` — a `ReferenceError` in the built
 *   output.
 * - `file-backend.ts`, in `listFiles()`, called `require('fs').readdirSync`
 *   inside a `try` whose `catch` returns `[]`, so once built it would not even
 *   throw: `listPersonas`, `search` and `getStats` would quietly report an empty
 *   registry.
 *
 * Neither was caught by a test, and neither could be: Vite's transform resolves
 * `require` under Vitest, so the suite runs code the published package cannot.
 * A read of the source is the only check available without building, which is
 * why this is a static assertion rather than a behavioural one — and it is the
 * second kind of failure that makes it worth having, since a bare `catch`
 * turns the error into silence.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const REGISTRY = join(import.meta.dirname, '..', '..', 'src', 'registry');

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path));
    } else if (entry.endsWith('.ts')) {
      found.push(path);
    }
  }
  return found;
}

/**
 * A call to `require(...)`.
 *
 * Deliberately not matched inside strings or comments — `require('x')` written
 * in a doc comment, as this file's own header does, is prose. The pattern asks
 * for a call in code position: not preceded by a quote, a backtick, or the `*`
 * of a comment continuation line.
 */
const REQUIRE_CALL = /(^|[^.\w'"`*])require\s*\(/;

describe('src/registry ships ESM only', () => {
  const files = filesUnder(REGISTRY);

  it('reads more than a couple of files, so an empty sweep cannot pass', () => {
    // A guard that walks the wrong directory finds nothing and reports success.
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files.map((f) => [f.slice(REGISTRY.length + 1), f] as const))(
    '%s calls no require()',
    (_name, path) => {
      const offending = readFileSync(path, 'utf8')
        .split('\n')
        .map((line, index) => [index + 1, line] as const)
        .filter(([, line]) => {
          const code = line.trimStart();
          // Skip comment lines; the pattern already excludes `*` continuations,
          // and `//` lines are prose too.
          if (
            code.startsWith('//') ||
            code.startsWith('*') ||
            code.startsWith('/*')
          ) {
            return false;
          }
          return REQUIRE_CALL.test(line);
        })
        .map(([lineNumber, line]) => `${lineNumber}: ${line.trim()}`);

      expect(offending).toEqual([]);
    }
  );
});
