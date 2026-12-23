/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL: bound and evaluation (ADR-036 D4, D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two steps, in this order, for every query:
 *
 * 1. **Bound.** The tables a query names are read (each a snapshot of state that
 *    already exists), then the worst-case size of every intermediate result —
 *    each CTE, each JOIN — is computed from those sizes and the plan alone. Any
 *    step above {@link MAX_WORKING_ROWS} refuses the whole query before it is
 *    evaluated. A key join is linear; only a join with no unique side is a
 *    product, and that is where the bound bites.
 *
 * 2. **Evaluation**, in SQL's logical order: FROM and JOIN (hash joins, linear
 *    in their inputs), WHERE (three-valued: a comparison with a missing value
 *    is unknown and keeps no row), GROUP BY and aggregates, HAVING, window
 *    functions, ORDER BY, OFFSET and LIMIT, projection.
 *
 * Determinism: without ORDER BY, rows come in table order (declaration order;
 * a join keeps the left order, then the right order within a match; groups come
 * in order of first appearance). Every sort is stable, so ties keep that order,
 * and text compares by code unit, never by locale.
 *
 * @module @pcl/commands/pql/execute
 */

import type { CommandContext } from '../executor';
import type { ComparisonOp } from '../../types';
import type {
  AggregatePlan,
  ConditionPlan,
  JoinPlan,
  OrderPlan,
  QueryPlan,
  SelectPlan,
  SourcePlan,
  WindowPlan,
} from './analyze';
import {
  MAX_ROWS,
  MAX_WORKING_ROWS,
  TABLES,
  type Row,
  type Value,
} from './schema';

type Working = Record<string, Value>;

export interface QueryOutput {
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
  /** Rows the query matched before OFFSET and LIMIT. */
  readonly matched: number;
}

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string; readonly suggestion: string };

/** One step of the worst-case bound, as `explain` prints it. */
export interface BoundStep {
  readonly step: string;
  readonly rows: number;
}

// ── reading the tables ───────────────────────────────────────────────────────

/** Every base table the plan names, read once each. */
export async function readTables(
  context: CommandContext,
  plan: QueryPlan
): Promise<Outcome<ReadonlyMap<string, readonly Row[]>>> {
  const names = new Set<string>();
  for (const select of [...plan.ctes.map((c) => c.plan), plan.main]) {
    for (const source of [select.from, ...select.joins.map((j) => j.source)]) {
      if (source.kind === 'table') names.add(source.name);
    }
  }

  const tables = new Map<string, readonly Row[]>();
  for (const name of [...names].sort()) {
    const read = await TABLES.get(name)!.read(context);
    if ('error' in read) {
      return { ok: false, error: read.error, suggestion: read.suggestion };
    }
    if (read.rows.length > MAX_WORKING_ROWS) {
      return {
        ok: false,
        error: `${name} holds ${read.rows.length} rows; PQL reads at most ${MAX_WORKING_ROWS} from one table`,
        suggestion:
          'Narrow the runtime state the query reads, or use the family command for that table',
      };
    }
    tables.set(name, read.rows);
  }
  return { ok: true, value: tables };
}

// ── bound ────────────────────────────────────────────────────────────────────

/**
 * The worst-case row count of every step, computed before evaluation. Refuses
 * when a step exceeds {@link MAX_WORKING_ROWS}.
 */
export function boundOf(
  plan: QueryPlan,
  tables: ReadonlyMap<string, readonly Row[]>
): Outcome<readonly BoundStep[]> {
  const steps: BoundStep[] = [];
  const cteBounds = new Map<string, number>();
  const sizeOf = (source: SourcePlan): number =>
    source.kind === 'table'
      ? tables.get(source.name)!.length
      : cteBounds.get(source.name)!;

  for (const cte of plan.ctes) {
    const rows = selectBound(cte.plan, cte.name, sizeOf, steps);
    if (typeof rows === 'string') return refusedBound(rows);
    cteBounds.set(cte.name, rows);
    steps.push({ step: `${cte.name}: result`, rows });
  }
  const rows = selectBound(plan.main, 'query', sizeOf, steps);
  if (typeof rows === 'string') return refusedBound(rows);
  steps.push({ step: 'query: result', rows: Math.min(rows, MAX_ROWS) });

  return { ok: true, value: steps };
}

/** One SELECT's worst case, or the reason it exceeds the bound. */
function selectBound(
  select: SelectPlan,
  label: string,
  sizeOf: (source: SourcePlan) => number,
  steps: BoundStep[]
): number | string {
  let rows = sizeOf(select.from);
  steps.push({ step: `${label}: FROM ${describe(select.from)}`, rows });

  for (const join of select.joins) {
    rows = joinBound(rows, sizeOf(join.source), join);
    steps.push({
      step: `${label}: ${join.type.toUpperCase()} JOIN ${describe(join.source)}`,
      rows,
    });
    if (rows > MAX_WORKING_ROWS) {
      return `${label}: the JOIN with ${describe(join.source)} may produce ${rows} rows`;
    }
  }

  if (select.grouped && select.groupSlots.length === 0) rows = 1;
  rows = Math.max(0, rows - select.offset);
  return select.limit === null ? rows : Math.min(rows, select.limit);
}

/**
 * Rows after a join, at most: a unique right side cannot multiply the left;
 * a unique left side bounds an inner join by the right (a left join adds the
 * unmatched left rows); with neither, it is the product.
 */
function joinBound(left: number, right: number, join: JoinPlan): number {
  if (join.rightUnique) return left;
  if (join.leftUnique) return join.type === 'inner' ? right : left + right;
  return left * (join.type === 'left' ? Math.max(1, right) : right);
}

function refusedBound(reason: string): Outcome<never> {
  return {
    ok: false,
    error: `${reason}, above the ${MAX_WORKING_ROWS}-row bound`,
    suggestion:
      'Join along a key (a declared relation onto its parent table keeps the row count), or filter a side in a CTE first',
  };
}

function describe(source: SourcePlan): string {
  return source.alias === source.name
    ? source.name
    : `${source.name} ${source.alias}`;
}

// ── evaluation ───────────────────────────────────────────────────────────────

export function evaluate(
  plan: QueryPlan,
  tables: ReadonlyMap<string, readonly Row[]>
): QueryOutput {
  const ctes = new Map<string, readonly Row[]>();
  for (const cte of plan.ctes) {
    ctes.set(cte.name, evaluateSelect(cte.plan, tables, ctes).rows);
  }
  return evaluateSelect(plan.main, tables, ctes);
}

function evaluateSelect(
  select: SelectPlan,
  tables: ReadonlyMap<string, readonly Row[]>,
  ctes: ReadonlyMap<string, readonly Row[]>
): QueryOutput {
  const rowsOf = (source: SourcePlan): readonly Row[] =>
    (source.kind === 'table' ? tables : ctes).get(source.name)!;

  let rows: Working[] = rowsOf(select.from).map((row) =>
    prefixed(select.from, row)
  );

  for (const join of select.joins) {
    rows = hashJoin(
      rows,
      rowsOf(join.source),
      join.source,
      join.type,
      join.leftSlot,
      join.rightSlot
    );
  }

  if (select.where) {
    const where = select.where;
    rows = rows.filter((row) => test(where, row) === true);
  }

  if (select.grouped) {
    rows = group(rows, select.groupSlots, select.aggregates);
    if (select.having) {
      const having = select.having;
      rows = rows.filter((row) => test(having, row) === true);
    }
  }

  for (const window of select.windows) applyWindow(rows, window);

  if (select.order.length > 0) rows = sortRows(rows, select.order);

  const matched = rows.length;
  const page = rows.slice(
    select.offset,
    select.limit === null ? undefined : select.offset + select.limit
  );

  return {
    columns: select.outputs.map((output) => output.name),
    rows: page.map((row) =>
      Object.fromEntries(
        select.outputs.map((output) => [output.name, row[output.slot] ?? null])
      )
    ),
    matched,
  };
}

function prefixed(source: SourcePlan, row: Row): Working {
  const working: Working = {};
  for (const column of source.columns) {
    working[`${source.alias}.${column.name}`] = row[column.name] ?? null;
  }
  return working;
}

/**
 * An equi-join through a hash of the right side: linear in both inputs. A
 * null key matches nothing, as in SQL.
 */
function hashJoin(
  left: readonly Working[],
  right: readonly Row[],
  source: SourcePlan,
  type: 'inner' | 'left',
  leftSlot: string,
  rightSlot: string
): Working[] {
  const index = new Map<Value, Working[]>();
  for (const row of right) {
    const working = prefixed(source, row);
    const key = working[rightSlot];
    if (key === null) continue;
    const bucket = index.get(key);
    if (bucket) bucket.push(working);
    else index.set(key, [working]);
  }

  const empty = prefixed(source, {});
  const joined: Working[] = [];
  for (const row of left) {
    const key = row[leftSlot];
    const matches = key === null ? undefined : index.get(key);
    if (matches) {
      for (const match of matches) joined.push({ ...row, ...match });
    } else if (type === 'left') {
      joined.push({ ...row, ...empty });
    }
  }
  return joined;
}

// ── conditions: three-valued ─────────────────────────────────────────────────

/** True, false, or null for unknown. Only `true` keeps a row. */
function test(condition: ConditionPlan, row: Working): boolean | null {
  switch (condition.kind) {
    case 'and':
      return kleene(condition, row, false);
    case 'or':
      return kleene(condition, row, true);
    case 'not': {
      const operand = test(condition.operand, row);
      return operand === null ? null : !operand;
    }
    case 'compare':
      return compareCondition(condition, row[condition.slot] ?? null);
    case 'columns':
      return compareColumns(condition, row);
  }
}

/**
 * AND and OR over three values: `decisive` (false for AND, true for OR)
 * settles the result on either side; otherwise unknown wins over its opposite.
 */
function kleene(
  condition: Extract<ConditionPlan, { kind: 'and' | 'or' }>,
  row: Working,
  decisive: boolean
): boolean | null {
  const left = test(condition.left, row);
  if (left === decisive) return decisive;
  const right = test(condition.right, row);
  if (right === decisive) return decisive;
  return left === null || right === null ? null : !decisive;
}

type Comparator = (value: Exclude<Value, null>, right: unknown) => boolean;

const COMPARATORS: Readonly<Record<ComparisonOp, Comparator>> = {
  '==': (value, right) => value === right,
  '!=': (value, right) => value !== right,
  '<': (value, right) => compareValues(value, right as Value) < 0,
  '<=': (value, right) => compareValues(value, right as Value) <= 0,
  '>': (value, right) => compareValues(value, right as Value) > 0,
  '>=': (value, right) => compareValues(value, right as Value) >= 0,
  in: (value, right) => (right as readonly Value[]).includes(value),
  // Substring, case-insensitive. Deliberately not a regular expression: a
  // pattern from a command line is an unbounded amount of backtracking.
  matches: (value, right) =>
    String(value).toLowerCase().includes(String(right).toLowerCase()),
};

function compareCondition(
  condition: Extract<ConditionPlan, { kind: 'compare' }>,
  value: Value
): boolean | null {
  const { op, value: right } = condition;
  // `== null` / `IS NULL` is the one comparison a missing value answers.
  if (right === null) return op === '==' ? value === null : value !== null;
  if (value === null) return null;
  return COMPARATORS[op](value, right);
}

/** Two columns of the row: unknown when either is missing, as in SQL. */
function compareColumns(
  condition: Extract<ConditionPlan, { kind: 'columns' }>,
  row: Working
): boolean | null {
  const value = row[condition.slot] ?? null;
  const other = row[condition.other] ?? null;
  if (value === null || other === null) return null;
  return COMPARATORS[condition.op](value, other);
}

/**
 * Total order on values of one type: numbers numerically, text by code unit
 * (never by locale, which would make a result depend on the host), false
 * before true. Null sorts after every value.
 */
function compareValues(a: Value, b: Value): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number') return a - (b as number);
  return String(a) < String(b) ? -1 : 1;
}

/** Ascending puts nulls last; descending, being the reverse, puts them first. */
function sortRows(
  rows: readonly Working[],
  order: readonly OrderPlan[]
): Working[] {
  return [...rows].sort((x, y) => compareBy(x, y, order));
}

function compareBy(
  x: Working,
  y: Working,
  order: readonly OrderPlan[]
): number {
  for (const key of order) {
    const comparison = compareValues(x[key.slot] ?? null, y[key.slot] ?? null);
    if (comparison !== 0) return key.descending ? -comparison : comparison;
  }
  return 0;
}

// ── GROUP BY and aggregates ──────────────────────────────────────────────────

function group(
  rows: readonly Working[],
  slots: readonly string[],
  aggregates: readonly AggregatePlan[]
): Working[] {
  const groups = bucket(rows, slots);
  // Aggregates over no row at all still answer one row: COUNT(*) is 0.
  if (slots.length === 0 && groups.size === 0) groups.set('[]', []);

  return [...groups.values()].map((members) => {
    const result: Working = {};
    for (const slot of slots) result[slot] = members[0][slot] ?? null;
    for (const aggregate of aggregates) {
      const accumulator = new Accumulator(aggregate.argument);
      for (const member of members) accumulator.add(member);
      result[aggregate.slot] = accumulator.value(aggregate.fn);
    }
    return result;
  });
}

// ── window functions ─────────────────────────────────────────────────────────

/**
 * Writes the window's value into each row, in place. With ORDER BY, an
 * aggregate runs from the first row of the partition to the current row and
 * its ties (SQL's default frame); without, it covers the whole partition.
 */
function applyWindow(rows: readonly Working[], window: WindowPlan): void {
  for (const members of bucket(rows, window.partition).values()) {
    const ordered = sortRows(members, window.order);
    const running = new Accumulator(window.argument);
    let denseRank = 0;
    for (let start = 0; start < ordered.length; ) {
      const end = peerEnd(ordered, start, window.order);
      denseRank++;
      for (let index = start; index < end; index++) running.add(ordered[index]);
      for (let index = start; index < end; index++) {
        ordered[index][window.slot] =
          rankValue(window.fn, index, start, denseRank) ??
          running.value(window.fn as AggregatePlan['fn']);
      }
      start = end;
    }
  }
}

/**
 * One past the last row that ties with `ordered[start]` on every key: its
 * peer group. Without ORDER BY every row ties, so the frame is the whole
 * partition.
 */
function peerEnd(
  ordered: readonly Working[],
  start: number,
  order: readonly OrderPlan[]
): number {
  let end = start + 1;
  while (
    end < ordered.length &&
    compareBy(ordered[start], ordered[end], order) === 0
  ) {
    end++;
  }
  return end;
}

/** The value of a ranking function, or null for an aggregate window. */
function rankValue(
  fn: WindowPlan['fn'],
  index: number,
  peerStart: number,
  denseRank: number
): number | null {
  switch (fn) {
    case 'ROW_NUMBER':
      return index + 1;
    case 'RANK':
      return peerStart + 1;
    case 'DENSE_RANK':
      return denseRank;
    default:
      return null;
  }
}

/** Rows bucketed by their values in `slots`, buckets in order of first appearance. */
function bucket(
  rows: readonly Working[],
  slots: readonly string[]
): Map<string, Working[]> {
  const buckets = new Map<string, Working[]>();
  for (const row of rows) {
    const key = JSON.stringify(slots.map((slot) => row[slot] ?? null));
    const members = buckets.get(key);
    if (members) members.push(row);
    else buckets.set(key, [row]);
  }
  return buckets;
}

/**
 * The one implementation of the aggregates, fed one row at a time: GROUP BY
 * feeds it a group, a running window feeds it its partition row by row, which
 * keeps the window linear rather than a fold per row. Nulls are skipped, and
 * an aggregate over no value is null — except COUNT, which is 0.
 */
class Accumulator {
  private rows = 0;
  private count = 0;
  private sum = 0;
  private min: Value = null;
  private max: Value = null;

  constructor(private readonly argument: string | null) {}

  add(row: Working): void {
    this.rows++;
    if (this.argument === null) return;
    const value = row[this.argument] ?? null;
    if (value === null) return;
    this.count++;
    if (typeof value === 'number') this.sum += value;
    if (this.min === null || compareValues(value, this.min) < 0)
      this.min = value;
    if (this.max === null || compareValues(value, this.max) > 0)
      this.max = value;
  }

  value(fn: AggregatePlan['fn']): Value {
    if (this.argument === null) return this.rows;
    switch (fn) {
      case 'COUNT':
        return this.count;
      case 'SUM':
        return this.count === 0 ? null : this.sum;
      case 'AVG':
        return this.count === 0 ? null : this.sum / this.count;
      case 'MIN':
        return this.min;
      case 'MAX':
        return this.max;
    }
  }
}
