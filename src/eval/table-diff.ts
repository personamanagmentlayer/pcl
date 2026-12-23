/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl table diff`: what changing a pin changes, with the data behind it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D3, C14. A reviewer who adopts a new table changes one digest in a
 * `.pcl`; a digest says nothing. This says what the new table decides
 * differently — per topic, member or provider — next to the counts and bounds
 * that explain it, so the change is reviewed rather than waved through.
 *
 * Both tables are read by `readPinnedTable` against the digest of their own
 * text: a table that is not canonical or not of the closed shape is refused
 * here exactly as at load.
 *
 * @module @pcl/eval/table-diff
 */

import {
  PINNED_TABLE_KINDS,
  pinnedTableDigest,
  readPinnedTable,
  type PinnedTable,
  type PinnedTableKind,
  type TableEvidence,
} from '../compose/pinned-table';
import { byCodeUnit } from './fit';
import { percent } from './experiment-report';

/** A table that cannot be compared. Never quotes the table. */
export class TableDiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TableDiffError';
  }
}

/** Reads a table text as the table it is, whatever its kind. */
export function readTableText(text: string, shown: string): PinnedTable {
  let kind: unknown;
  try {
    kind = (JSON.parse(text) as { kind?: unknown })?.kind;
  } catch {
    throw new TableDiffError(`${shown} is not JSON`);
  }
  if (!(PINNED_TABLE_KINDS as readonly unknown[]).includes(kind)) {
    throw new TableDiffError(
      `${shown} is not a pcl.table.v1 table (its kind is not ${PINNED_TABLE_KINDS.join(', ')})`
    );
  }
  const read = readPinnedTable(
    text,
    pinnedTableDigest(text),
    kind as PinnedTableKind
  );
  if (!read.ok) throw new TableDiffError(`${shown}: ${read.message}`);
  return read.table;
}

function cell(e: TableEvidence | undefined): string {
  return e === undefined
    ? 'no data'
    : `n ${e.n}, pass ${e.pass}, lower ${percent(e.lowerBp)}`;
}

function evidenceLines(
  before: readonly TableEvidence[],
  after: readonly TableEvidence[]
): string[] {
  const key = (e: TableEvidence) => `${e.key}\u0000${e.candidate}`;
  const old = new Map(before.map((e) => [key(e), e]));
  const now = new Map(after.map((e) => [key(e), e]));
  const lines: string[] = [];
  for (const k of [...new Set([...old.keys(), ...now.keys()])].sort(
    byCodeUnit
  )) {
    const a = old.get(k);
    const b = now.get(k);
    if (
      a !== undefined &&
      b !== undefined &&
      a.n === b.n &&
      a.pass === b.pass &&
      a.lowerBp === b.lowerBp
    ) {
      continue;
    }
    const [topic, candidate] = k.split('\u0000');
    lines.push(`    ${topic} / ${candidate}: ${cell(a)} → ${cell(b)}`);
  }
  return lines;
}

/** The differences between two tables of one kind, as lines of text. */
export function diffTables(before: PinnedTable, after: PinnedTable): string[] {
  if (before.kind !== after.kind) {
    throw new TableDiffError(
      `the tables are of different kinds (${before.kind}, ${after.kind}): there is nothing to compare`
    );
  }
  const lines: string[] = [];
  if (before.subject !== after.subject) {
    lines.push(`subject: ${before.subject} → ${after.subject}`);
  }
  if (before.provenance.observations !== after.provenance.observations) {
    lines.push(
      `observations: ${before.provenance.observations} (${before.provenance.kept} kept) → ${after.provenance.observations} (${after.provenance.kept} kept)`
    );
  }

  if (before.kind === 'route' && after.kind === 'route') {
    if (before.candidates.join(',') !== after.candidates.join(',')) {
      lines.push(
        `candidates: ${before.candidates.join(', ')} → ${after.candidates.join(', ')}`
      );
    }
    const old = new Map(before.rows.map((r) => [r.key, r.order]));
    const now = new Map(after.rows.map((r) => [r.key, r.order]));
    for (const key of [...new Set([...old.keys(), ...now.keys()])].sort(
      byCodeUnit
    )) {
      const a = old.get(key);
      const b = now.get(key);
      const show = (o: readonly string[] | undefined) =>
        o === undefined ? '(no row: answered by *)' : o.join(' > ');
      if (show(a) !== show(b))
        lines.push(`route ${key}: ${show(a)} → ${show(b)}`);
    }
  } else if (before.kind === 'weights' && after.kind === 'weights') {
    if (before.floorBp !== after.floorBp) {
      lines.push(
        `floor: ${percent(before.floorBp)} → ${percent(after.floorBp)}`
      );
    }
    const old = new Map(before.weights.map((w) => [w.member, w.bp]));
    const now = new Map(after.weights.map((w) => [w.member, w.bp]));
    for (const member of [...new Set([...old.keys(), ...now.keys()])].sort(
      byCodeUnit
    )) {
      const a = old.get(member);
      const b = now.get(member);
      if (a !== b) {
        lines.push(
          `weight ${member}: ${a === undefined ? 'absent' : percent(a)} → ${b === undefined ? 'absent' : percent(b)}`
        );
      }
    }
  } else if (before.kind === 'calibration' && after.kind === 'calibration') {
    const steps = (
      s: readonly { upToBp: number; valueBp: number }[] | undefined
    ) =>
      s === undefined
        ? 'not calibrated'
        : s.map((x) => `≤${percent(x.upToBp)}:${percent(x.valueBp)}`).join(' ');
    const old = new Map(before.providers.map((p) => [p.provider, p.steps]));
    const now = new Map(after.providers.map((p) => [p.provider, p.steps]));
    for (const provider of [...new Set([...old.keys(), ...now.keys()])].sort(
      byCodeUnit
    )) {
      const a = steps(old.get(provider));
      const b = steps(now.get(provider));
      if (a !== b) lines.push(`calibration ${provider}: ${a} → ${b}`);
    }
  }

  const evidence = evidenceLines(before.evidence, after.evidence);
  if (evidence.length > 0) lines.push('  evidence:', ...evidence);
  return lines;
}
