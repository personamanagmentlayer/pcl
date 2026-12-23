/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Command: pcl eval
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Runs an evaluation suite offline (scripted providers and verifiers) and
 * reports outcomes, invocations, tokens and cost.
 *
 * Exit codes: 0 all cases pass, 1 at least one case fails, 2 invalid suite.
 */

import { runEvalSuite } from '../../eval/harness';
import { EvalSuiteError, loadEvalSuite } from '../../eval/suite';
import { openCliAudit } from '../utils/cli-audit';
import { color } from '../utils/colors';
import { openSignatureTrust } from '../utils/signature-trust';
import { ObservationRecorder } from '../../observability/observation-recorder';
import { openObservationsFile } from './observations-file';
import { join } from 'node:path';
import { prepareRemoteSkills, type RemoteSkillFlags } from './remote-skills';

export interface EvalOptions {
  /** Print the full report as JSON on stdout. */
  readonly json?: boolean;
  /**
   * The proofs a real run's host would give, read as `pcl run` reads them
   * (`openSignatureTrust`): a `risk: critical` case loads only with them.
   */
  readonly signatures?: readonly string[];
  readonly trustedSigners?: readonly string[];
  readonly requireHybrid?: boolean;
  /** The sealed audit log every case writes (`--audit`), as for `pcl run`. */
  readonly audit?: string;
  /**
   * `--observations <file>`: appends a `pcl.observation.v1` line per
   * verified outcome of every case, `source: "eval"` (ADR-067 D2).
   */
  readonly observations?: string;
  /** `--offline`, `--locked`: the remote-skill step, once per case's program (ADR-081 D8). */
  readonly remoteSkills?: RemoteSkillFlags;
}

export async function evalCommand(
  file: string,
  options: EvalOptions = {}
): Promise<number> {
  let suite;
  try {
    suite = await loadEvalSuite(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      color(
        'red',
        error instanceof EvalSuiteError ? message : `Error: ${message}`
      )
    );
    return 2;
  }

  const cwd = process.cwd();
  const signed = openSignatureTrust(options, cwd);
  if ('error' in signed) {
    console.error(color('red', `Error: ${signed.error}`));
    return 2;
  }
  const audit =
    options.audit !== undefined ? openCliAudit(options.audit, cwd) : null;
  if (audit !== null && 'error' in audit) {
    console.error(color('red', `Error: ${audit.error}`));
    return 2;
  }

  const observations =
    options.observations !== undefined
      ? openObservationsFile(options.observations, cwd)
      : null;
  if (observations !== null && 'error' in observations) {
    console.error(color('red', `Error: ${observations.error}`));
    return 2;
  }
  const recorder =
    observations === null
      ? null
      : new ObservationRecorder(observations.sink, 'eval');

  // Each case's program, in its project, before any case runs (ADR-081 D8).
  // A remote skill's signers are its project's (pcl.json skillSources), never
  // --trusted-signer, which stays the run's for persona signatures.
  for (const evalCase of suite.cases) {
    if (evalCase.projectDir === undefined) continue;
    const ready = await prepareRemoteSkills(
      join(evalCase.projectDir, '(eval case)'),
      options.remoteSkills ?? {},
      evalCase.source
    );
    if (!ready) return 2;
  }

  const report = await runEvalSuite(suite, {
    runtime: {
      ...(signed.trust ?? {}),
      ...(audit !== null ? { audit: audit.audit } : {}),
    },
    ...(recorder !== null && { observe: recorder.record }),
  });

  // Observations with a hole in them bias every table fitted from them.
  const unrecorded = recorder?.failed() ?? null;
  if (unrecorded !== null) {
    console.error(
      color(
        'red',
        `Error: --observations ${options.observations}: a line could not be written (${unrecorded.message}); the observations of this suite are incomplete`
      )
    );
    return 2;
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return report.failed > 0 ? 1 : 0;
  }

  for (const result of report.cases) {
    const { metrics } = result;
    const cost =
      metrics.costUsd === null ? 'cost unknown' : `$${metrics.costUsd}`;
    const summary = `${metrics.status}, ${metrics.invocations} invocation(s), ${metrics.tokens.total} tokens (${metrics.tokens.cacheRead} cached), ${cost}`;
    if (result.passed) {
      console.log(`${color('green', '✓')} ${result.name} — ${summary}`);
    } else {
      console.log(`${color('red', '✗')} ${result.name} — ${summary}`);
      for (const failure of result.failures) {
        console.log(`    ${color('red', failure)}`);
      }
    }
  }

  const totalCost =
    report.totals.costUsd === null ? 'unknown' : `$${report.totals.costUsd}`;
  const line = `${report.passed}/${report.total} passed — ${report.totals.invocations} invocations, ${report.totals.tokens.total} tokens, cost ${totalCost}`;
  console.log(report.failed > 0 ? color('red', line) : color('green', line));
  return report.failed > 0 ? 1 : 0;
}
