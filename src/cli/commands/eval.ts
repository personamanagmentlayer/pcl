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
import { color } from '../utils/colors';

export interface EvalOptions {
  /** Print the full report as JSON on stdout. */
  readonly json?: boolean;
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

  const report = await runEvalSuite(suite);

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
