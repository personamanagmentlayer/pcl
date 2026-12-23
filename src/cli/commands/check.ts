/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl check
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Parses and analyzes a PCL file, reports every diagnostic, and returns a
 * non-zero exit code when the file is invalid.
 */

import { existsSync } from 'fs';
import { loadProgramFile } from '../../loader/program-loader';
import { color } from '../utils/colors';
import { reportLoadedDiagnostics, strictWarnings } from '../utils/diagnostics';
import { readSourceText } from '../../loader/project-file';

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

  const source = readSourceText(file);
  // The format follows the extension: `.pcl`, `.yaml`, `.yml`, `.json`,
  // `.md` (ADR-006). An `import` is resolved, and the files it names are
  // checked too, each reported against itself (ADR-037). A `fn` is checked
  // against the project the file sits in, wherever the command was typed
  // from (ADR-026 D5).
  const loaded = loadProgramFile(file, source);
  reportLoadedDiagnostics(loaded.files);

  const { entry } = loaded;
  if (!entry.analysed) {
    const parseOnly = entry.errors.every((error) =>
      String(error.code).startsWith('E_PARSE_')
    );
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(entry.errors.length, parseOnly ? 'parse error' : 'error')} (semantic analysis skipped)`
      )
    );
    return 1;
  }

  const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
  const warnings = loaded.files.flatMap((loadedFile) => loadedFile.warnings);

  if (errors.length > 0) {
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(errors.length, 'error')}, ${plural(warnings.length, 'warning')}`
      )
    );
    return 1;
  }

  const escalated = strictWarnings(warnings);
  if (options.strict && escalated.length > 0) {
    console.error(
      color(
        'red',
        `✗ ${file}: ${plural(escalated.length, 'warning')} (--strict treats warnings as errors; E_SEMANTIC_168 is exempt, see --help)`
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
