/**
 * Compiles `assistant.pcl` and prints every diagnostic.
 *
 * The same two phases the host runs before it touches a provider, on their own
 * so the file can be checked without a key and without a run:
 *
 *   npx tsx "examples/uses case/ai-agent-assistant/check.ts"
 *
 * Reads the file as committed, exactly as `tests/examples/examples-compile.test.ts`
 * does for every shipped example — `access { path { } }` names the fixed
 * literal `/srv/project`, never this checkout's real path (`host/project.ts`),
 * so nothing here needs rewriting before `parseSource` sees it. `agent.ts` is
 * the one script that rewrites that literal, because it is the one script
 * that actually touches disk.
 *
 * Exit code 1 on any error. This file currently carries no warnings: neither
 * persona declares a `verify { }` block any more (the scope check moved to
 * `access { subject: … }`, ADR-015 D7), and `E_SEMANTIC_014` ("constraints
 * reach the system prompt and are enforced by nothing") is reported only when
 * a persona has a contract to bind a constraint to in the first place
 * (`src/semantic/index.ts`, `checkConstraintBindings`) — measured by running
 * this file, 2026-12-17.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSource } from '../../../src/loader/index.js';
import { analyze } from '../../../src/semantic/index.js';
import type { PCLError } from '../../../src/types/index.js';

const PCL_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'assistant.pcl'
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
