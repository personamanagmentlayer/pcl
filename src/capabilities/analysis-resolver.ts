/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What the analyzer is told this project implements
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D5: a `fn` without an implementation in the project is a compile
 * error. The analyzer cannot look at the disk itself — it stays a pure function
 * of its input — so every surface that analyses a file **from** a place
 * (`pcl check`, `pcl build`, `pcl run`, the REPL, the LSP, hot reload,
 * `pcl eval`) asks this one function, and they cannot drift into two answers.
 *
 * Three outcomes, kept apart on purpose:
 *
 * - a resolver — the file sits in a project, and the analyzer asks it;
 * - no resolver — the file sits in no project, so **nothing** is implemented
 *   and every `fn` is refused with `E_SEMANTIC_061`, which is the fail-closed
 *   reading ADR-026 D5 names;
 * - an error — the project's manifest names a folder that cannot be used.
 *   Folding that into "nothing implemented" would report a missing file to an
 *   author whose real defect is in `pcl.json`, so it is returned as itself.
 *
 * @module @pcl/capabilities/analysis-resolver
 */

import type { CapabilityImplementationResolver } from '../types';
import { createProjectCapabilityResolver } from './project-resolver';

/** What the analyzer may be told about a file's project. */
export type AnalysisImplementations =
  | {
      readonly ok: true;
      /** Absent outside a project: nothing is implemented (ADR-026 D5). */
      readonly resolver?: CapabilityImplementationResolver;
    }
  | { readonly ok: false; readonly error: string };

/**
 * The implementations visible from `directory` — the directory of the file
 * being analysed, never the shell's working directory: a `.pcl` belongs to the
 * project it sits in, wherever the command was typed.
 */
export function implementationsFrom(
  directory: string
): AnalysisImplementations {
  try {
    const resolver = createProjectCapabilityResolver(directory);
    return resolver === null ? { ok: true } : { ok: true, resolver };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
