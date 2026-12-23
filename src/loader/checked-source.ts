/**
 * Parses and analyses source brought in from outside, the way `pcl check`
 * judges it: what fails here is never published or loaded.
 *
 * One path for every consumer that takes a PCL document from someone else —
 * the session's `registry add` and `registry install`, and `pcl registry
 * create`. The CLI command used to stop at the parser, so it published files
 * that `pcl check` refuses (an unknown reference, a broken contract).
 *
 * @module @pcl/loader/checked-source
 */

import type * as AST from '../ast';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../capabilities/analysis-resolver';
import { programAsLoaded } from '../compose/loaded-program';
import { analyze, type TextSourceResolver } from '../semantic';
import { parseSource } from './index';

export type CheckedSource =
  | {
      readonly ok: true;
      /** As parsed: `export` wrappers kept, so the published declaration is known. */
      readonly parsed: AST.Program;
      /** As loaded: `fn` rewritten, `export` unwrapped (ADR-026, ADR-035). */
      readonly loaded: AST.Program;
    }
  | {
      readonly ok: false;
      readonly stage: 'parse' | 'check';
      /** Every diagnostic, each already a sentence. */
      readonly diagnostics: readonly string[];
    };

/**
 * `projectDir` is the directory whose project implements this source's `fn`,
 * or null for source with no project around it — a registry artefact. Null
 * means nothing is implemented, so its `fn` declarations are refused
 * (ADR-026 D5).
 */
export function checkSource(
  source: string,
  file: string,
  projectDir: string | null,
  /**
   * The reader of the files the source names (ADR-066, ADR-067), handed to
   * the analyzer. Without one, every such reference is refused — the reading
   * of a source with no project around it.
   */
  textSources?: TextSourceResolver
): CheckedSource {
  const parsed = parseSource(source, { file });
  if (!parsed.ok) {
    return {
      ok: false,
      stage: 'parse',
      diagnostics: parsed.error.map((error) => error.message),
    };
  }
  if (parsed.value.errors.length > 0) {
    return {
      ok: false,
      stage: 'parse',
      diagnostics: parsed.value.errors.map((error) => error.message),
    };
  }

  const implementations =
    projectDir === null
      ? { ok: true as const }
      : implementationsFrom(projectDir);
  if (!implementations.ok) {
    return { ok: false, stage: 'check', diagnostics: [implementations.error] };
  }
  const analysis = analyze(parsed.value.program, {
    source: file,
    ...projectAnalysisOptions(implementations),
    ...(textSources !== undefined && { textSources }),
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) {
    return {
      ok: false,
      stage: 'check',
      diagnostics: errors.map((error) => error.message),
    };
  }

  return {
    ok: true,
    parsed: parsed.value.program,
    loaded: programAsLoaded(parsed.value.program),
  };
}
