/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `eval/run`: an offline replay of a suite read under a root
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The harness `pcl eval` runs (`runEvalSuite`), with the proofs and the audit
 * log the session was opened with — a replay gets no exemption from what a
 * level requires. The suite file is confined like a program path (P11): real
 * path under the named root, no hidden or third-party folder, and its project
 * — where an inline case's `fn` would be looked for — inside the root. Case
 * files are already confined to the suite's directory by the harness itself.
 *
 * @module @pcl/engine/methods/eval
 */

import { dirname, resolve } from 'node:path';
import { runEvalSuite } from '../../eval/harness';
import { EvalSuiteError, loadEvalSuite } from '../../eval/suite';
import {
  confinedPath,
  locationRefusal,
  projectRelative,
} from '../../loader/project-file';
import { ObservationRecorder } from '../../observability/observation-recorder';
import { EngineRequestError } from '../errors';
import { toJson, type Json } from '../json';
import type { Session } from './initialize';
import { realRoot } from './program';

function refuse(message: string): never {
  throw new EngineRequestError('INVALID_PARAMS', message);
}

export async function evalRun(
  session: Session,
  params: { readonly root: string; readonly path: string },
  observe: ((line: string) => void) | null
): Promise<Json> {
  const root = realRoot(params.root);
  const shown = `"${params.path}"`;
  const confined = confinedPath(root, resolve(root, params.path), shown);
  if (!confined.ok) refuse(`${confined.message}. ${confined.suggestion}`);
  const located = locationRefusal(
    root,
    projectRelative(root, confined.real),
    shown
  );
  if (located !== null) refuse(`${located.message}. ${located.suggestion}`);

  let suite;
  try {
    suite = await loadEvalSuite(confined.real);
  } catch (error) {
    if (error instanceof EvalSuiteError) refuse(error.message);
    throw error;
  }

  const recorder =
    observe === null
      ? null
      : new ObservationRecorder({ write: (line) => observe(line) }, 'eval');
  const report = await runEvalSuite(suite, {
    runtime: {
      ...session.trust,
      ...(session.audit !== undefined && { audit: session.audit }),
    },
    ...(recorder !== null && { observe: recorder.record }),
  });
  return toJson(report, '/report');
}
