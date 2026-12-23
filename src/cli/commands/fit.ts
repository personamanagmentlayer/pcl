/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl fit`, `pcl table diff`, `pcl experiment report` (ADR-067)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Learning offline, reviewing what was learned, reading an experiment. Each
 * reads observations through `readObservationFile` (no link followed, bounded,
 * every unused line counted) and refuses rather than guesses.
 *
 * Exit codes: 0 done; 1 the fit or the report could not be made from the
 * data (too few samples, an undeclared candidate); 2 an invalid invocation or
 * an unreadable file.
 *
 * @module @pcl/cli/commands/fit
 */

import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import {
  pinnedTableDigest,
  pinnedTableText,
  type PinnedTable,
} from '../../compose/pinned-table';
import {
  experimentReport,
  renderExperimentReport,
} from '../../eval/experiment-report';
import { FitError, fitCalibration, fitRoute, fitWeights } from '../../eval/fit';
import {
  ObservationFileError,
  SKIP_REASONS,
  readObservationFile,
  type ObservationRead,
} from '../../eval/observations-reader';
import {
  TableDiffError,
  diffTables,
  readTableText,
} from '../../eval/table-diff';
import { canonicalJsonBytes } from '../../security/signature';
import { color } from '../utils/colors';

/** `--min-samples` when none is given. */
export const DEFAULT_MIN_SAMPLES = 30;
/** `--floor` when none is given and no earlier table sets one: 5%. */
export const DEFAULT_FLOOR_BP = 500;

export type FitKind = 'route' | 'weights' | 'calibration';

export interface FitOptions {
  readonly observations: string;
  readonly kind: FitKind;
  readonly subject: string;
  readonly out: string;
  readonly candidates?: string;
  readonly members?: string;
  readonly minSamples?: number;
  readonly floor?: string;
  readonly includeEval?: boolean;
  readonly force?: boolean;
}

function fail(message: string, code: number): number {
  console.error(color('red', `Error: ${message}`));
  return code;
}

function names(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
}

/** `5%`, `2.5%` or a whole number of basis points; null when unreadable. */
export function parseFloor(text: string): number | null {
  const percentForm = /^(\d{1,3})(?:\.(\d{1,2}))?%$/.exec(text);
  if (percentForm) {
    const bp =
      Number(percentForm[1]) * 100 +
      Number((percentForm[2] ?? '').padEnd(2, '0'));
    return bp >= 1 && bp <= 10_000 ? bp : null;
  }
  if (/^\d{1,5}$/.test(text)) {
    const bp = Number(text);
    return bp >= 1 && bp <= 10_000 ? bp : null;
  }
  return null;
}

function printRead(read: ObservationRead): void {
  const reasons = SKIP_REASONS.filter((r) => read.skippedBy[r] > 0)
    .map((r) => `${r}: ${read.skippedBy[r]}`)
    .join(', ');
  console.log(
    `${read.kept} observation(s) used, ${read.skipped} skipped${reasons ? ` (${reasons})` : ''} — ${read.digest}`
  );
}

/** The floor an existing weights table at `out` sets, or null. */
function earlierFloor(out: string): number | null {
  try {
    const text = readFileSync(out, 'utf8');
    const table = readTableText(text, out);
    return table.kind === 'weights' ? table.floorBp : null;
  } catch {
    return null;
  }
}

export function fitCommand(options: FitOptions): number {
  const out = resolve(options.out);
  if (existsSync(out)) {
    if (lstatSync(out).isSymbolicLink()) {
      return fail(
        `${options.out} is a symbolic link: write the table to a file of its own`,
        2
      );
    }
    if (options.force !== true) {
      return fail(
        `${options.out} exists: a table is pinned by its digest, and replacing it is a decision — pass --force, then review it with pcl table diff`,
        2
      );
    }
  }
  const minSamples = options.minSamples ?? DEFAULT_MIN_SAMPLES;

  let floorBp = DEFAULT_FLOOR_BP;
  if (options.kind === 'weights') {
    const earlier = existsSync(out) ? earlierFloor(out) : null;
    if (options.floor !== undefined) {
      const parsed = parseFloor(options.floor);
      if (parsed === null) {
        return fail(
          `--floor "${options.floor}" is neither a percentage with at most two decimals (5%, 2.5%) nor basis points from 1 to 10000`,
          2
        );
      }
      if (earlier !== null && parsed < earlier) {
        return fail(
          `--floor ${options.floor} is below the floor of the table it replaces (${earlier} basis points): a refit never lowers the weight a member is guaranteed. Keep the floor, or write a new table under another name and review it`,
          2
        );
      }
      floorBp = parsed;
    } else if (earlier !== null) {
      floorBp = earlier;
    }
  } else if (options.floor !== undefined) {
    return fail('--floor applies to --kind weights only', 2);
  }
  if (options.kind !== 'route' && options.candidates !== undefined) {
    return fail('--candidates applies to --kind route only', 2);
  }
  if (options.kind !== 'weights' && options.members !== undefined) {
    return fail('--members applies to --kind weights only', 2);
  }

  let read: ObservationRead;
  try {
    read = readObservationFile(resolve(options.observations), {
      kind:
        options.kind === 'route'
          ? 'route'
          : options.kind === 'weights'
            ? 'member'
            : 'confidence',
      subject: options.subject,
      includeEval: options.includeEval === true,
    });
  } catch (error) {
    if (error instanceof ObservationFileError) return fail(error.message, 2);
    throw error;
  }
  printRead(read);

  let table: PinnedTable;
  try {
    if (options.kind === 'route') {
      const candidates = names(options.candidates);
      if (candidates.length === 0) {
        return fail(
          '--kind route needs --candidates, the providers in the order the persona declares them',
          2
        );
      }
      table = fitRoute({
        read,
        subject: options.subject,
        candidates,
        minSamples,
      });
    } else if (options.kind === 'weights') {
      const members = names(options.members);
      if (members.length === 0) {
        return fail(
          '--kind weights needs --members, the members in the order the team declares them',
          2
        );
      }
      table = fitWeights({
        read,
        subject: options.subject,
        members,
        minSamples,
        floorBp,
      });
    } else {
      const result = fitCalibration({
        read,
        subject: options.subject,
        minSamples,
      });
      for (const omitted of result.omitted) {
        console.log(
          color(
            'yellow',
            `  ${omitted.provider}: ${omitted.n} observation(s), fewer than ${minSamples} — not calibrated`
          )
        );
      }
      table = result.table;
    }
  } catch (error) {
    if (error instanceof FitError) return fail(error.message, 1);
    throw error;
  }

  const text = pinnedTableText(table);
  writeFileSync(out, text, { encoding: 'utf8', flag: 'w' });
  const digest = pinnedTableDigest(text);
  const shown = relative(process.cwd(), out).split(sep).join('/');
  const specifier = shown.startsWith('.') ? shown : `./${shown}`;
  console.log(
    `${color('green', '✓')} ${options.kind} table for ${options.subject} written to ${shown}`
  );
  console.log(`  sha256: ${digest}`);
  console.log(`  pin it: table("${specifier}", sha256: "${digest}")`);
  console.log(
    '  The path is relative to this directory: write it relative to the .pcl that pins it.'
  );
  return 0;
}

export function tableDiffCommand(before: string, after: string): number {
  const read = (path: string): string | number => {
    try {
      if (lstatSync(path).isSymbolicLink()) {
        return fail(
          `${path} is a symbolic link: compare the table files themselves`,
          2
        );
      }
      return readFileSync(path, 'utf8');
    } catch {
      return fail(
        `${path} cannot be read: it does not exist or is not accessible`,
        2
      );
    }
  };
  const a = read(resolve(before));
  if (typeof a === 'number') return a;
  const b = read(resolve(after));
  if (typeof b === 'number') return b;
  try {
    const lines = diffTables(readTableText(a, before), readTableText(b, after));
    console.log(
      lines.length === 0
        ? 'The tables decide the same way, on the same data.'
        : lines.join('\n')
    );
    return 0;
  } catch (error) {
    if (error instanceof TableDiffError) return fail(error.message, 2);
    throw error;
  }
}

export interface ExperimentReportOptions {
  readonly observations: string;
  readonly experiment: string;
  readonly minSamples?: number;
  readonly includeEval?: boolean;
  readonly json?: boolean;
}

export function experimentReportCommand(
  options: ExperimentReportOptions
): number {
  let read: ObservationRead;
  try {
    read = readObservationFile(resolve(options.observations), {
      kind: 'arm',
      subject: options.experiment,
      includeEval: options.includeEval === true,
    });
  } catch (error) {
    if (error instanceof ObservationFileError) return fail(error.message, 2);
    throw error;
  }
  const report = experimentReport(
    read,
    options.experiment,
    options.minSamples ?? DEFAULT_MIN_SAMPLES
  );
  if (options.json) {
    console.log(canonicalJsonBytes(report).toString('utf8'));
  } else {
    process.stdout.write(renderExperimentReport(report));
  }
  return 0;
}
