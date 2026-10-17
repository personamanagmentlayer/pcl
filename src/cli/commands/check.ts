/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl check
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Parses and analyzes a PCL file, reports every diagnostic, and returns a
 * non-zero exit code when the file is invalid.
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { implementationsFrom } from '../../capabilities/analysis-resolver';
import { parseSource } from '../../loader';
import { analyze } from '../../semantic';
import { color } from '../utils/colors';
import { reportDiagnostics } from '../utils/diagnostics';

export interface CheckOptions {
  /** Treat warnings as errors. */
  strict?: boolean;
}

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Runs `pcl check` on one file and returns the process exit code.
 *
 * Semantic analysis is skipped when the file has parse errors: the parser drops
 * invalid declarations, so analyzing the remainder would only add misleading
 * follow-up diagnostics such as unknown references.
 */
export function checkCommand(file: string, options: CheckOptions = {}): number {
  if (!existsSync(file)) {
    console.error(color('red', `Error: File not found: ${file}`));
    return 1;
  }

  const source = readFileSync(file, 'utf-8');
  // The format follows the extension: `.pcl`, `.yaml`, `.yml`, `.json`,
  // `.md` (ADR-006). Everything past this line is format-blind.
  const parsed = parseSource(source, { file });
  if (!parsed.ok) {
    reportDiagnostics({ errors: parsed.error, warnings: [] }, source, file);
    return 1;
  }

  const {
    program,
    errors: parseErrors,
    warnings: parseWarnings,
  } = parsed.value;
  if (parseErrors.length > 0) {
    reportDiagnostics(parsed.value, source, file);
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(parseErrors.length, 'parse error')} (semantic analysis skipped)`
      )
    );
    return 1;
  }

  // A `fn` is checked against the project the file sits in, wherever the
  // command was typed from (ADR-026 D5).
  const implementations = implementationsFrom(dirname(resolve(file)));
  if (!implementations.ok) {
    console.error(color('red', `✗ ${file}: ${implementations.error}`));
    return 1;
  }

  const analysis = analyze(program, {
    source: file,
    capabilityImplementations: implementations.resolver,
  });
  if (!analysis.ok) {
    reportDiagnostics({ errors: analysis.error, warnings: [] }, source, file);
    return 1;
  }

  const errors = analysis.value.errors;
  const warnings = [...parseWarnings, ...analysis.value.warnings];
  reportDiagnostics({ errors, warnings }, source, file);

  if (errors.length > 0) {
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(errors.length, 'error')}, ${plural(warnings.length, 'warning')}`
      )
    );
    return 1;
  }

  if (options.strict && warnings.length > 0) {
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(warnings.length, 'warning')} (--strict treats warnings as errors)`
      )
    );
    return 1;
  }

  const suffix =
    warnings.length > 0
      ? color('yellow', ` (${plural(warnings.length, 'warning')})`)
      : '';
  console.log(`${color('green', `✓ Check passed: ${file}`)}${suffix}`);
  return 0;
}
