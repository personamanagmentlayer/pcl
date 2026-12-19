/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The error vocabulary is closed in both directions
 *
 * Two failures this guards, both found in the codebase on 2026-09-30:
 *
 *   1. **Declared and never emitted.** 23 codes — the whole `E_RUNTIME_*`,
 *      `E_REGISTRY_*`, `E_WORKFLOW_*`, `E_VALIDATION_*` and `E_SECURITY_*`
 *      families — were declared, and some were documented in
 *      `docs/reference/ERROR-CODES.md`, while nothing in `src/` ever produced
 *      them. A documented code nothing emits is a promise to a reader who will
 *      write a handler that never runs.
 *
 *   2. **Emitted and never declared.** Twelve operational codes were produced
 *      by the registry backends and the transaction layer without being in the
 *      vocabulary, so `ERROR-CODES.md` could not describe them and
 *      `PCLError.code` had to stay an open `string`.
 *
 * The test reads the source rather than a list kept by hand: a list would drift
 * exactly the way the two vocabularies drifted.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ErrorCode } from '../src/types';

const SRC = join(import.meta.dirname, '..', 'src');

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (entry.endsWith('.ts')) {
      found.push(path);
    }
  }
  return found;
}

const FILES = sourceFiles(SRC).map((path) => ({
  path,
  text: readFileSync(path, 'utf8'),
}));

/** The declaration itself, which of course mentions every code. */
const VOCABULARY_FILE = join(SRC, 'types', 'index.ts');

/** Files whose `code:` fields are an HTTP response envelope, not a PCLError. */
const HTTP_ENVELOPE = join(SRC, 'http');

describe('every declared error code is emitted by something', () => {
  const emitted = FILES.filter((f) => f.path !== VOCABULARY_FILE);

  it.each(Object.entries(ErrorCode))(
    '%s (%s) is produced somewhere in src/',
    (name, code) => {
      const used = emitted.some(
        (file) =>
          file.text.includes(`ErrorCode.${name}`) ||
          file.text.includes(`'${code}'`)
      );

      expect(
        used,
        `ErrorCode.${name} = '${code}' is declared but nothing in src/ emits it. ` +
          `Emit it where that error occurs, or remove it from the vocabulary — ` +
          `a declared code nothing produces is a handler nobody can trigger.`
      ).toBe(true);
    }
  );
});

describe('every error code emitted is declared', () => {
  const declared = new Set<string>(Object.values(ErrorCode));

  /**
   * `code: 'SOMETHING'` in a PCLError, and the first argument of a backend's
   * `failure('SOMETHING', …)` helper — where the SQL and MongoDB backends
   * build theirs — excluding the HTTP envelope.
   */
  const literals = FILES.filter(
    (file) =>
      file.path !== VOCABULARY_FILE && !file.path.startsWith(HTTP_ENVELOPE)
  ).flatMap((file) =>
    [
      ...file.text.matchAll(/\bcode: '([A-Z][A-Z0-9_]+)'/g),
      ...file.text.matchAll(/\bfailure\(\s*'([A-Z][A-Z0-9_]+)'/g),
    ].map((match) => ({
      code: match[1],
      path: file.path,
    }))
  );

  it('found error codes to check', () => {
    // If this ever reports zero, the pattern above stopped matching and the
    // suite below is vacuously green.
    expect(literals.length).toBeGreaterThan(50);
  });

  it('declares each of them', () => {
    const undeclared = [
      ...new Set(
        literals.filter((l) => !declared.has(l.code)).map((l) => l.code)
      ),
    ].sort();

    expect(
      undeclared,
      `emitted but absent from ErrorCode: ${undeclared.join(', ')}. ` +
        `Add them, so PCLError.code stays a closed union and ERROR-CODES.md ` +
        `can describe them.`
    ).toEqual([]);
  });
});

describe('the workflow vocabulary is closed too', () => {
  // A third vocabulary exists, and it is the live one for thrown failures:
  // `WorkflowError` subclasses carry `WorkflowErrorCode`. It is guarded here
  // rather than merged into `ErrorCode` because the carriers differ — one is a
  // `PCLError` value, the other a thrown `Error` — but the same rule applies:
  // declared and never thrown is a handler nobody can trigger.
  const ERRORS_FILE = join(SRC, 'runtime', 'workflow', 'errors.ts');
  const source = readFileSync(ERRORS_FILE, 'utf8');

  const declared = [...source.matchAll(/^\s*\|\s*'([A-Z_]+)'/gm)].map(
    (match) => match[1]
  );

  it('declares the codes this test expects to find', () => {
    expect(declared.length).toBeGreaterThan(5);
  });

  it.each(declared)('%s is assigned by a WorkflowError subclass', (code) => {
    expect(source).toContain(`readonly code = '${code}' as const;`);
  });

  it('never reuses a name the PCLError vocabulary already takes', () => {
    // `WORKFLOW_TIMEOUT` used to be both `E_WORKFLOW_001` here and
    // `'WORKFLOW_TIMEOUT'` there: one condition, two spellings, neither
    // checked.
    const overlap = declared.filter((code) =>
      (Object.values(ErrorCode) as string[]).includes(code)
    );

    expect(
      overlap,
      `these codes exist in both vocabularies: ${overlap.join(', ')}. ` +
        `Keep one spelling per condition.`
    ).toEqual([]);
  });
});

describe('the two kinds of code keep their shapes', () => {
  it('uses E_<AREA>_<NNN> for diagnostics and SCREAMING_SNAKE for operations', () => {
    const malformed = Object.entries(ErrorCode).filter(
      ([, code]) => !/^(E_[A-Z]+_\d{3}|[A-Z][A-Z0-9_]+)$/.test(code)
    );

    expect(malformed).toEqual([]);
  });

  it('never gives one code two names', () => {
    const codes = Object.values(ErrorCode);

    expect(codes.length).toBe(new Set(codes).size);
  });
});
