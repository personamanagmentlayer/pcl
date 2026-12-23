/**
 * Compiles `dependency-triage.pcl` and prints every diagnostic.
 *
 * The same two phases the host runs before it touches a provider, on their own
 * so the file can be checked without a key and without a run:
 *
 *   npx tsx "examples/uses case/dependency-triage/check.ts"
 *
 * Exit code 1 on any error. Warnings are printed and do not fail: the two
 * this file carries (`E_SEMANTIC_014`, one per persona — unbound constraints
 * reaching the system prompt as guidance) are deliberate, and each is
 * explained in a comment next to the `constraints { }` block that raises it.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSource } from '../../../src/loader/index.js';
import { analyze } from '../../../src/semantic/index.js';
import type { PCLError } from '../../../src/types/index.js';

const PCL_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'dependency-triage.pcl'
);

function show(label: string, diagnostics: readonly PCLError[]): void {
  for (const diagnostic of diagnostics) {
    const line = diagnostic.span?.start.line;
    const where = line === undefined ? '' : `:${line}`;
    console.log(`${label} ${diagnostic.code}${where}: ${diagnostic.message}`);
  }
}

const source = readFileSync(PCL_FILE, 'utf8');

const parsed = parseSource(source, { file: PCL_FILE });
if (!parsed.ok) {
  show('parse-error', parsed.error);
  process.exit(1);
}

const analysis = analyze(parsed.value.program, {
  source: PCL_FILE,
});
if (!analysis.ok) {
  show('check-error', analysis.error);
  process.exit(1);
}

show('error', [...parsed.value.errors, ...analysis.value.errors]);
show('warning', [...parsed.value.warnings, ...analysis.value.warnings]);

const errors = parsed.value.errors.length + analysis.value.errors.length;
const warnings = parsed.value.warnings.length + analysis.value.warnings.length;
console.log(
  `\n${parsed.value.program.statements.length} declaration(s), ${errors} error(s), ${warnings} warning(s)`
);
process.exit(errors > 0 ? 1 : 0);
