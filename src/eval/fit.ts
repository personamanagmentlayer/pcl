/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl fit`: a table learned from observations, the same on every machine
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-067 D3, D11, R5. Learning is a compilation: the same observations, in
 * any order, give the same table, byte for byte. So the arithmetic is fixed
 * point on `BigInt` only — no `Math.sqrt` (ECMA-262 does not require it to be
 * correctly rounded), no `exp`, `log`, `pow`, no `localeCompare`, no `Intl` —
 * and every order is by UTF-16 code unit, then by declaration.
 *
 * What a score is, said plainly: the lower bound of the 95% Wilson interval
 * of the **pass rate** — the share of answers that arrived and passed the
 * persona's contract. Not a quality: nothing in PCL measures one.
 *
 * Nothing is invented for a cell without data: a topic whose candidates did
 * not all reach `minSamples` gets no row (the `*` row answers it), a `*` row
 * without enough data keeps the declared order, a member without enough data
 * refuses the fit, a provider without enough data is not calibrated.
 *
 * @module @pcl/eval/fit
 */

import {
  PINNED_TABLE_FORMAT,
  PINNED_TABLE_LIMITS,
  type CalibrationTable,
  type RouteTable,
  type TableEvidence,
  type TableProvenance,
  type WeightsTable,
} from '../compose/pinned-table';
import type {
  ConfidenceObservation,
  MemberObservation,
  RouteObservation,
} from '../observability/observations';
import type { ObservationRead } from './observations-reader';

export const FITTER = 'pcl.fit.v1';

/** A fit that cannot be made from what it was given. Names, never content. */
export class FitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FitError';
  }
}

/** Code-unit order: the same on every machine, whatever its locale. */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
//                         WILSON, IN FIXED POINT
// ─────────────────────────────────────────────────────────────────────────────

/** Fixed-point scale: twelve decimal digits. */
const SCALE = 10n ** 12n;

/** ⌊√v⌋ for v ≥ 0, by Newton's iteration on integers. */
export function integerSqrt(v: bigint): bigint {
  if (v < 0n) throw new RangeError('square root of a negative number');
  if (v < 2n) return v;
  let x = 1n << (BigInt(v.toString(2).length) / 2n + 1n);
  for (;;) {
    const y = (x + v / x) / 2n;
    if (y >= x) return x;
    x = y;
  }
}

/**
 * Lower bound of the 95% Wilson score interval of `pass` out of `n`, in whole
 * basis points rounded down; 0 for no observation. z is 1.96, written as the
 * rational 196/100, so z² = 3.8416 is exact.
 *
 *   lower = (p̂ + z²/2n − z·√(p̂(1−p̂)/n + z²/4n²)) / (1 + z²/n)
 *         = (s + z²/2 − z·√(s(n−s)/n + z²/4)) / (n + z²)
 */
export function wilsonLowerBp(pass: number, n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError('n is a whole number');
  }
  if (!Number.isSafeInteger(pass) || pass < 0 || pass > n) {
    throw new RangeError('pass is a whole number from 0 to n');
  }
  if (n === 0) return 0;
  const s = BigInt(pass);
  const total = BigInt(n);
  const halfZ2 = (19_208n * SCALE) / 10_000n;
  const quarterZ2Squared = (9_604n * SCALE * SCALE) / 10_000n;
  const variance = (s * (total - s) * SCALE * SCALE) / total + quarterZ2Squared;
  const zRoot = (196n * integerSqrt(variance)) / 100n;
  const numerator = s * SCALE + halfZ2 - zRoot;
  if (numerator <= 0n) return 0;
  const denominator = total * SCALE + (38_416n * SCALE) / 10_000n;
  return Number((numerator * 10_000n) / denominator);
}

/** Upper bound of the same interval, in basis points: 10 000 − lower(fail, n). */
export function wilsonUpperBp(pass: number, n: number): number {
  return n === 0 ? 10_000 : 10_000 - wilsonLowerBp(n - pass, n);
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  SHARED
// ─────────────────────────────────────────────────────────────────────────────

interface Cell {
  n: number;
  pass: number;
}

function provenanceOf(
  read: ObservationRead,
  objective: TableProvenance['objective'],
  minSamples: number
): TableProvenance {
  return {
    observations: read.digest,
    kept: read.kept,
    skipped: read.skipped,
    sources: [...read.sources],
    fitter: FITTER,
    objective,
    minSamples,
  };
}

function checkMinSamples(minSamples: number): void {
  if (!Number.isSafeInteger(minSamples) || minSamples < 1) {
    throw new FitError('--min-samples is a whole number from 1');
  }
}

function checkDeclared(
  names: readonly string[],
  what: string,
  max: number
): void {
  if (names.length === 0) throw new FitError(`no ${what} declared`);
  if (names.length > max) {
    throw new FitError(
      `at most ${max} ${what}, and ${names.length} are declared`
    );
  }
  if (new Set(names).size !== names.length) {
    throw new FitError(`a ${what.replace(/s$/, '')} is declared twice`);
  }
}

function count(cells: Map<string, Cell>, name: string, passed: boolean): void {
  const cell = cells.get(name) ?? { n: 0, pass: 0 };
  cell.n++;
  if (passed) cell.pass++;
  cells.set(name, cell);
}

function evidence(
  key: string,
  candidate: string,
  cell: Cell | undefined
): TableEvidence {
  const n = cell?.n ?? 0;
  const pass = cell?.pass ?? 0;
  return { key, candidate, n, pass, lowerBp: wilsonLowerBp(pass, n) };
}

/** Candidates ranked by score, then by declaration. */
function ranked(
  declared: readonly string[],
  cells: Map<string, Cell>
): string[] {
  return declared
    .map((name, index) => ({
      name,
      index,
      score: wilsonLowerBp(cells.get(name)?.pass ?? 0, cells.get(name)?.n ?? 0),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.name);
}

function enough(
  declared: readonly string[],
  cells: Map<string, Cell>,
  minSamples: number
): boolean {
  return declared.every((name) => (cells.get(name)?.n ?? 0) >= minSamples);
}

function noData(read: ObservationRead, subject: string): void {
  if (read.kept === 0) {
    throw new FitError(
      `no observation of "${subject}" was kept (${read.skipped} line(s) skipped): nothing to fit`
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  ROUTE
// ─────────────────────────────────────────────────────────────────────────────

export interface RouteFit {
  readonly read: ObservationRead;
  readonly subject: string;
  /** The providers, in the order the persona declares them. */
  readonly candidates: readonly string[];
  readonly minSamples: number;
}

/** A route table: one order per topic its data supports, `*` for the rest. */
export function fitRoute(fit: RouteFit): RouteTable {
  const { read, subject, candidates, minSamples } = fit;
  checkMinSamples(minSamples);
  checkDeclared(candidates, 'candidates', PINNED_TABLE_LIMITS.candidates);
  noData(read, subject);

  const pooled = new Map<string, Cell>();
  const byKey = new Map<string, Map<string, Cell>>();
  for (const observation of read.observations as readonly RouteObservation[]) {
    if (!candidates.includes(observation.candidate)) {
      throw new FitError(
        `"${observation.candidate}" answered for "${subject}" and is not among the candidates (${candidates.join(', ')}): declare it, or fit the persona's current providers only`
      );
    }
    const passed = observation.outcome === 'pass';
    count(pooled, observation.candidate, passed);
    if (observation.key !== undefined && observation.key !== '*') {
      const key = observation.key.normalize('NFC').toLowerCase();
      const cells = byKey.get(key) ?? new Map<string, Cell>();
      count(cells, observation.candidate, passed);
      byKey.set(key, cells);
    }
  }

  const keys = [...byKey.keys()].sort(byCodeUnit);
  if (keys.length > PINNED_TABLE_LIMITS.rows - 1) {
    throw new FitError(
      `the observations name ${keys.length} topics, and a table holds at most ${PINNED_TABLE_LIMITS.rows - 1} besides "*": fit a narrower set of observations`
    );
  }

  const rows: { key: string; order: string[] }[] = [
    {
      key: '*',
      order: enough(candidates, pooled, minSamples)
        ? ranked(candidates, pooled)
        : [...candidates],
    },
  ];
  const cells: TableEvidence[] = candidates.map((c) =>
    evidence('*', c, pooled.get(c))
  );
  for (const key of keys) {
    const keyed = byKey.get(key)!;
    if (enough(candidates, keyed, minSamples)) {
      rows.push({ key, order: ranked(candidates, keyed) });
    }
    for (const c of candidates) cells.push(evidence(key, c, keyed.get(c)));
  }

  return {
    format: PINNED_TABLE_FORMAT,
    kind: 'route',
    subject,
    candidates: [...candidates],
    rows,
    provenance: provenanceOf(read, 'pass-rate', minSamples),
    evidence: sortedEvidence(cells),
  };
}

function sortedEvidence(cells: TableEvidence[]): TableEvidence[] {
  return cells.sort(
    (a, b) => byCodeUnit(a.key, b.key) || byCodeUnit(a.candidate, b.candidate)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                                 WEIGHTS
// ─────────────────────────────────────────────────────────────────────────────

export interface WeightsFit {
  readonly read: ObservationRead;
  /** The team. */
  readonly subject: string;
  /** The members, in the order the team declares them. */
  readonly members: readonly string[];
  readonly minSamples: number;
  /** No member falls below this, in basis points. */
  readonly floorBp: number;
}

/**
 * Splits `total` in proportion to `shares` by the largest remainder; equal
 * remainders go by declaration order, and a zero total of shares splits
 * equally. The parts sum to `total` exactly.
 */
export function largestRemainder(
  total: number,
  shares: readonly bigint[]
): number[] {
  const sum = shares.reduce((a, b) => a + b, 0n);
  const weights = sum === 0n ? shares.map(() => 1n) : [...shares];
  const weightSum = sum === 0n ? BigInt(shares.length) : sum;
  const t = BigInt(total);
  const parts = weights.map((w) => (t * w) / weightSum);
  const remainders = weights.map((w) => (t * w) % weightSum);
  let left = total - parts.reduce((a, b) => a + Number(b), 0);
  const order = remainders
    .map((r, index) => ({ r, index }))
    .sort((a, b) => (a.r === b.r ? a.index - b.index : a.r > b.r ? -1 : 1));
  for (const { index } of order) {
    if (left === 0) break;
    parts[index] = parts[index]! + 1n;
    left--;
  }
  return parts.map(Number);
}

/**
 * Team weights from each member's **own** outcome — never from being picked
 * by the fusion, which the weights themselves decide.
 */
export function fitWeights(fit: WeightsFit): WeightsTable {
  const { read, subject, members, minSamples, floorBp } = fit;
  checkMinSamples(minSamples);
  checkDeclared(members, 'members', PINNED_TABLE_LIMITS.members);
  if (!Number.isSafeInteger(floorBp) || floorBp < 1) {
    throw new FitError(
      'the floor is at least 1 basis point: a weight of zero would silence a member'
    );
  }
  if (members.length * floorBp > 10_000) {
    throw new FitError(
      `${members.length} members at a floor of ${floorBp} basis points need ${members.length * floorBp}, more than 10 000: lower the floor`
    );
  }
  noData(read, subject);

  const cells = new Map<string, Cell>();
  for (const observation of read.observations as readonly MemberObservation[]) {
    if (!members.includes(observation.candidate)) {
      throw new FitError(
        `"${observation.candidate}" is observed in "${subject}" and is not among the members (${members.join(', ')})`
      );
    }
    count(cells, observation.candidate, observation.outcome === 'pass');
  }
  for (const member of members) {
    const n = cells.get(member)?.n ?? 0;
    if (n < minSamples) {
      throw new FitError(
        `member "${member}" has ${n} observation(s), and a weight is fitted from at least ${minSamples}: record more runs, or lower --min-samples knowingly`
      );
    }
  }

  const lower = members.map((m) =>
    BigInt(wilsonLowerBp(cells.get(m)!.pass, cells.get(m)!.n))
  );
  const above = largestRemainder(10_000 - members.length * floorBp, lower);
  return {
    format: PINNED_TABLE_FORMAT,
    kind: 'weights',
    subject,
    members: [...members],
    floorBp,
    weights: members.map((member, i) => ({ member, bp: floorBp + above[i]! })),
    provenance: provenanceOf(read, 'pass-rate', minSamples),
    evidence: sortedEvidence(
      members.map((m) => evidence('*', m, cells.get(m)))
    ),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                               CALIBRATION
// ─────────────────────────────────────────────────────────────────────────────

export interface CalibrationFit {
  readonly read: ObservationRead;
  /** The persona. */
  readonly subject: string;
  readonly minSamples: number;
}

export interface CalibrationResult {
  readonly table: CalibrationTable;
  /** Providers with fewer than `minSamples` observations: not calibrated. */
  readonly omitted: readonly {
    readonly provider: string;
    readonly n: number;
  }[];
}

interface Block {
  upToBp: number;
  n: number;
  pass: number;
}

/** mean(a) > mean(b), by cross product: never a floating division. */
function meanAbove(a: Block, b: Block): boolean {
  return BigInt(a.pass) * BigInt(b.n) > BigInt(b.pass) * BigInt(a.n);
}

function merged(a: Block, b: Block): Block {
  return { upToBp: b.upToBp, n: a.n + b.n, pass: a.pass + b.pass };
}

/**
 * A monotone step function per provider, by isotonic regression (pool
 * adjacent violators) over 100-basis-point buckets of measured confidence.
 */
export function fitCalibration(fit: CalibrationFit): CalibrationResult {
  const { read, subject, minSamples } = fit;
  checkMinSamples(minSamples);
  noData(read, subject);

  const buckets = new Map<string, Map<number, Cell>>();
  for (const observation of read.observations as readonly ConfidenceObservation[]) {
    const bucket = Math.floor(observation.confidenceBp / 100);
    const cells = buckets.get(observation.provider) ?? new Map<number, Cell>();
    const cell = cells.get(bucket) ?? { n: 0, pass: 0 };
    cell.n++;
    if (observation.outcome === 'pass') cell.pass++;
    cells.set(bucket, cell);
    buckets.set(observation.provider, cells);
  }

  const providers: CalibrationTable['providers'][number][] = [];
  const omitted: { provider: string; n: number }[] = [];
  const cells: TableEvidence[] = [];
  for (const provider of [...buckets.keys()].sort(byCodeUnit)) {
    const byBucket = buckets.get(provider)!;
    const total = [...byBucket.values()].reduce(
      (sum, cell) => ({ n: sum.n + cell.n, pass: sum.pass + cell.pass }),
      { n: 0, pass: 0 }
    );
    if (total.n < minSamples) {
      omitted.push({ provider, n: total.n });
      continue;
    }
    if (providers.length >= PINNED_TABLE_LIMITS.providers) {
      throw new FitError(
        `more than ${PINNED_TABLE_LIMITS.providers} providers reach --min-samples, and a table calibrates at most ${PINNED_TABLE_LIMITS.providers}`
      );
    }
    const blocks: Block[] = [];
    for (const bucket of [...byBucket.keys()].sort((a, b) => a - b)) {
      const cell = byBucket.get(bucket)!;
      blocks.push({ upToBp: Math.min(10_000, bucket * 100 + 99), ...cell });
      while (
        blocks.length >= 2 &&
        meanAbove(blocks[blocks.length - 2]!, blocks[blocks.length - 1]!)
      ) {
        const last = blocks.pop()!;
        blocks.push(merged(blocks.pop()!, last));
      }
    }
    while (blocks.length > PINNED_TABLE_LIMITS.steps) {
      let at = 0;
      for (let i = 1; i < blocks.length - 1; i++) {
        if (
          blocks[i]!.n + blocks[i + 1]!.n <
          blocks[at]!.n + blocks[at + 1]!.n
        ) {
          at = i;
        }
      }
      blocks.splice(at, 2, merged(blocks[at]!, blocks[at + 1]!));
    }
    blocks[blocks.length - 1]!.upToBp = 10_000;
    providers.push({
      provider,
      steps: blocks.map((block) => ({
        upToBp: block.upToBp,
        valueBp: Math.floor((block.pass * 10_000) / block.n),
      })),
    });
    cells.push(evidence('*', provider, total));
  }
  if (providers.length === 0) {
    throw new FitError(
      `no provider of "${subject}" has ${minSamples} confidence observation(s) (${omitted.map((o) => `${o.provider}: ${o.n}`).join(', ')}): nothing to calibrate`
    );
  }

  return {
    table: {
      format: PINNED_TABLE_FORMAT,
      kind: 'calibration',
      subject,
      providers,
      provenance: provenanceOf(read, 'calibration', minSamples),
      evidence: sortedEvidence(cells),
    },
    omitted,
  };
}
