/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the error-code reference documents every code, and only real ones (D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `ERROR-CODES.md` called itself "a comprehensive reference for **all** error
 * and warning codes". Measured on 2026-10-16 it was wrong in both directions
 * at once:
 *
 *  - **14 codes the compiler emits were undocumented** — every document-loader
 *    code (`E_PARSE_007`…`014`), the lexer's string errors, `E_TYPE_003`,
 *    `E_TYPE_004`, `E_SEMANTIC_010`, and `E_PARSE_015`, which is exactly what
 *    a user gets for writing a lifecycle hook;
 *  - **5 documented codes were emitted by nothing** — `E_RUNTIME_001`,
 *    `E_RUNTIME_002`, `E_WORKFLOW_001`, `E_WORKFLOW_002`, `E_VALIDATION_001`.
 *    They were not even in the `ErrorCode` map. **Three of the six families
 *    the page announced were entirely phantom.**
 *
 * The page could say that because nothing compared it with the code. This is
 * that comparison, and it runs on every suite.
 *
 * A code that is **reserved** by an accepted ADR and not yet implemented is
 * allowed to be undocumented: it does not exist yet. That exemption is
 * deliberately narrow and lists the numbers, so it cannot quietly grow.
 */

import { readFileSync } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { ErrorCode } from '../../src/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PAGE = join(ROOT, 'docs/reference/ERROR-CODES.md');
const SRC = join(ROOT, 'src');

/**
 * Codes an accepted ADR has reserved and nobody has implemented.
 *
 * `053`…`055` belong to ADR-019, whose workflow metadata channel is not
 * built. They are listed in the diagnostic-code register of the roadmap, and
 * taking one by accident is how ADR-023 and ADR-024 first shipped with
 * colliding numbers.
 *
 * ADR-018's `047`…`052` left this list the day the router shipped: a
 * reserved code that is now emitted must be documented like any other, and
 * the test below would otherwise excuse it.
 */
const RESERVED = new Set([
  // ADR-018's six became live when the router shipped; the three below are
  // ADR-019's, and the workflow metadata channel is not built.
  'E_SEMANTIC_053',
  'E_SEMANTIC_054',
  'E_SEMANTIC_055',
]);

/** `E_<AREA>_NNN` codes only: the operational ones carry no span. */
const DIAGNOSTIC = /^E_[A-Z]+_\d+$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

const page = readFileSync(PAGE, 'utf8');
const documented = new Set(
  [...page.matchAll(/^### (E_[A-Z]+_\d+)/gm)].map((m) => m[1]!)
);

/** name → code, for the diagnostic half of the ErrorCode map. */
const declared = new Map<string, string>();
for (const [name, code] of Object.entries(ErrorCode)) {
  if (typeof code === 'string' && DIAGNOSTIC.test(code)) {
    declared.set(name, code);
  }
}

const corpus = sourceFiles(SRC)
  .filter(
    (f) =>
      f.replace(/\\/g, '/') !== join(SRC, 'types/index.ts').replace(/\\/g, '/')
  )
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');

const emitted = new Set(
  [...declared.entries()]
    .filter(
      ([name, code]) =>
        corpus.includes(`ErrorCode.${name}`) || corpus.includes(`'${code}'`)
    )
    .map(([, code]) => code)
);

describe('docs/reference/ERROR-CODES.md', () => {
  it('finds codes to compare', () => {
    expect(declared.size).toBeGreaterThan(50);
    expect(documented.size).toBeGreaterThan(50);
  });

  it('documents every code the compiler can emit', () => {
    const missing = [...emitted].filter((code) => !documented.has(code)).sort();
    expect(missing, 'a code a user can receive and cannot look up').toEqual([]);
  });

  it('documents no code that nothing emits', () => {
    const phantom = [...documented].filter((code) => !emitted.has(code)).sort();
    expect(
      phantom,
      'a documented code nothing produces promises a diagnostic that never arrives'
    ).toEqual([]);
  });

  it('every declared diagnostic code is reachable', () => {
    const inert = [...declared.values()]
      .filter((code) => !emitted.has(code) && !RESERVED.has(code))
      .sort();
    expect(
      inert,
      'a code in the ErrorCode map that nothing raises is declared-inert surface'
    ).toEqual([]);
  });

  it('no reserved code has been taken', () => {
    // ADR-018 and ADR-019 own these. If one becomes emitted without leaving
    // this list, two features are sharing a number.
    const taken = [...RESERVED].filter((code) => emitted.has(code)).sort();
    expect(
      taken,
      'reserved by an accepted ADR — see the diagnostic-code register in the roadmap'
    ).toEqual([]);
  });
});
