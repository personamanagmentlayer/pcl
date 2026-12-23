/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL: analysis (ADR-036 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Resolves a parsed query against the closed schema **before any row is
 * read**: every table, CTE, alias and column is resolved, every comparison is
 * type-checked against its literal, every JOIN is checked against a declared
 * relation, and grouping rules are enforced. The result is a plan whose
 * evaluation `execute.ts` performs without making a single further decision.
 *
 * No coercion: `tokens == "3"` is refused, not read as `3`. A column that does
 * not exist is refused even when its table is empty.
 *
 * The plan also records, per JOIN, whether either side of the equality is a
 * unique key. That is what lets `bound.ts` compute a worst-case row count that
 * is linear for key joins instead of a product.
 *
 * @module @pcl/commands/pql/analyze
 */

import type * as AST from '../../ast';
import type { ComparisonOp, Span } from '../../types';
import { ErrorCode } from '../../types';
import {
  joinIdentity,
  RELATIONS,
  TABLES,
  type PQLType,
  type Value,
} from './schema';

// ── plan ─────────────────────────────────────────────────────────────────────

/** Where a column's values come from, when they come from a table column. */
export interface Lineage {
  readonly table: string;
  readonly column: string;
}

export interface OutputColumn {
  readonly name: string;
  readonly type: PQLType;
  readonly nullable: boolean;
  readonly lineage: Lineage | null;
  /** True when no two rows hold the same non-null value. */
  readonly unique: boolean;
}

export interface SourcePlan {
  /** The name the select refers to it by (its alias, or its own name). */
  readonly alias: string;
  readonly kind: 'table' | 'cte';
  /** Table name or CTE name. */
  readonly name: string;
  readonly columns: readonly OutputColumn[];
}

export interface JoinPlan {
  readonly type: 'inner' | 'left';
  readonly source: SourcePlan;
  /** Slot on the rows joined so far. */
  readonly leftSlot: string;
  /** Slot on the joined source. */
  readonly rightSlot: string;
  /** Each left row meets at most one right row. */
  readonly rightUnique: boolean;
  /** Each right row meets at most one left row. */
  readonly leftUnique: boolean;
  /** The relation followed, as written for `explain`. */
  readonly relation: string;
}

export type ConditionPlan =
  | {
      readonly kind: 'and' | 'or';
      readonly left: ConditionPlan;
      readonly right: ConditionPlan;
    }
  | { readonly kind: 'not'; readonly operand: ConditionPlan }
  | {
      readonly kind: 'compare';
      readonly slot: string;
      readonly op: ComparisonOp;
      readonly value: Value | readonly Value[];
    }
  | {
      /** `slot op other`: two columns of one row (ADR-036 A1). */
      readonly kind: 'columns';
      readonly slot: string;
      readonly op: ComparisonOp;
      readonly other: string;
    };

export interface AggregatePlan {
  readonly slot: string;
  readonly fn: AST.PQLAggregateFunction;
  /** Null for `COUNT(*)`. */
  readonly argument: string | null;
}

export interface OrderPlan {
  readonly slot: string;
  readonly descending: boolean;
}

export interface WindowPlan {
  readonly slot: string;
  readonly fn: AST.PQLWindow['fn'];
  readonly argument: string | null;
  readonly partition: readonly string[];
  readonly order: readonly OrderPlan[];
}

export interface SelectPlan {
  readonly from: SourcePlan;
  readonly joins: readonly JoinPlan[];
  readonly where: ConditionPlan | null;
  /** True when rows are folded into groups (GROUP BY or any aggregate). */
  readonly grouped: boolean;
  readonly groupSlots: readonly string[];
  readonly aggregates: readonly AggregatePlan[];
  readonly having: ConditionPlan | null;
  readonly windows: readonly WindowPlan[];
  readonly outputs: readonly (OutputColumn & { readonly slot: string })[];
  readonly order: readonly OrderPlan[];
  readonly limit: number | null;
  readonly offset: number;
}

export interface QueryPlan {
  readonly ctes: readonly {
    readonly name: string;
    readonly plan: SelectPlan;
  }[];
  readonly main: SelectPlan;
}

export interface AnalysisError {
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
  /**
   * `E_TYPE_001` for a type mismatch, `E_TYPE_002` for a name nothing in
   * scope declares; absent for a structural refusal (grouping, relations,
   * CTE order), which no shared code names.
   */
  readonly code?: ErrorCodeValue;
}

export type Analysis =
  | { readonly ok: true; readonly plan: QueryPlan }
  | { readonly ok: false; readonly error: AnalysisError };

class Refusal extends Error {
  constructor(readonly detail: AnalysisError) {
    super(detail.message);
  }
}

function refuse(
  message: string,
  span: Span,
  suggestion: string,
  code?: ErrorCodeValue
): never {
  throw new Refusal({ message, span, suggestion, ...(code ? { code } : {}) });
}

type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

// ── entry point ──────────────────────────────────────────────────────────────

export function analyzePQL(statement: AST.PQLStatement): Analysis {
  try {
    return { ok: true, plan: analyzeStatement(statement) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.detail };
    throw error;
  }
}

function analyzeStatement(statement: AST.PQLStatement): QueryPlan {
  const ctes = new Map<string, readonly OutputColumn[]>();
  const used = new Set<string>();
  const planned: { name: string; plan: SelectPlan }[] = [];
  const declared = statement.ctes.map((cte) => cte.name.name);

  for (const [index, cte] of statement.ctes.entries()) {
    const name = cte.name.name;
    if (TABLES.has(name)) {
      refuse(
        `The CTE "${name}" has the name of a table`,
        cte.name.span,
        `Rename it: a CTE may not hide the table ${name}`
      );
    }
    if (ctes.has(name)) {
      refuse(
        `The CTE "${name}" is declared twice`,
        cte.name.span,
        'Give each CTE its own name'
      );
    }
    const scope: Scope = {
      ctes,
      used,
      self: name,
      later: new Set(declared.slice(index + 1)),
    };
    const plan = analyzeSelect(cte.select, scope, true);
    ctes.set(name, plan.outputs);
    planned.push({ name, plan });
  }

  const main = analyzeSelect(
    statement.select,
    { ctes, used, self: null, later: new Set() },
    false
  );

  for (const cte of statement.ctes) {
    if (!used.has(cte.name.name)) {
      refuse(
        `The CTE "${cte.name.name}" is never read`,
        cte.name.span,
        'Read it in FROM or JOIN, or remove it: every CTE is computed, so an unread one is work for nothing'
      );
    }
  }

  return { ctes: planned, main };
}

interface Scope {
  readonly ctes: ReadonlyMap<string, readonly OutputColumn[]>;
  readonly used: Set<string>;
  /** The CTE being analysed, if any: reading it would be recursion. */
  readonly self: string | null;
  /** CTEs declared after this one: not yet readable. */
  readonly later: ReadonlySet<string>;
}

// ── SELECT ───────────────────────────────────────────────────────────────────

function analyzeSelect(
  select: AST.PQLSelect,
  scope: Scope,
  inCte: boolean
): SelectPlan {
  const { sources, joins, unique } = resolveSources(select, scope);
  const columns = new Columns(sources);
  const where = select.where ? condition(select.where, columns, null) : null;

  const grouped = isGrouped(select);
  const groupSlots = select.groupBy.map((ref) => columns.resolve(ref).slot);
  const groupScope = grouped ? new Set(groupSlots) : null;

  const items = new SelectItems(columns, groupScope, unique, inCte);
  for (const item of select.items) items.add(item);
  const outputs = grouped
    ? groupedUniqueness(items.outputs, groupSlots)
    : items.outputs;

  const having = select.having
    ? condition(select.having, columns, {
        outputs,
        groupScope: groupScope!,
        aggregates: items.aggregates,
      })
    : null;

  return {
    from: sources[0],
    joins,
    where,
    grouped,
    groupSlots,
    aggregates: items.aggregates,
    having,
    windows: items.windows,
    outputs,
    order: select.orderBy.map((key) =>
      orderKey(key, columns, outputs, groupScope)
    ),
    ...pagination(select),
  };
}

/** Rows fold into groups under GROUP BY, HAVING, or any aggregate. */
function isGrouped(select: AST.PQLSelect): boolean {
  return (
    select.groupBy.length > 0 ||
    select.having !== null ||
    select.items.some(
      (item) =>
        item.kind === 'PQLSelectExpression' &&
        item.expression.kind === 'PQLAggregate'
    )
  );
}

function pagination(select: AST.PQLSelect): {
  limit: number | null;
  offset: number;
} {
  return {
    limit: select.limit === null ? null : select.limit.value,
    offset: select.offset === null ? 0 : select.offset.value,
  };
}

/** FROM and every JOIN, with the slots that stay unique after each join. */
function resolveSources(
  select: AST.PQLSelect,
  scope: Scope
): { sources: SourcePlan[]; joins: JoinPlan[]; unique: Set<string> } {
  const sources: SourcePlan[] = [resolveSource(select.from, scope)];
  let unique = uniqueSlots(sources[0]);
  const joins: JoinPlan[] = [];

  for (const join of select.joins) {
    const source = resolveSource(join.source, scope);
    if (sources.some((s) => s.alias === source.alias)) {
      refuse(
        `"${source.alias}" is already in this query`,
        join.source.span,
        `Give one of them an alias: JOIN ${source.name} AS ${source.name.slice(0, 1)}2 ON …`
      );
    }
    const plan = resolveJoin(join, sources, source, unique);
    joins.push(plan);
    // A left row survives once when the right side is unique; a right row
    // survives once when the left side is.
    unique = new Set([
      ...(plan.rightUnique ? unique : []),
      ...(plan.leftUnique ? uniqueSlots(source) : []),
    ]);
    sources.push(source);
  }
  return { sources, joins, unique };
}

/**
 * A grouped query keeps one row per group: a group column is unique when it
 * is the only one, and every column is when there is no GROUP BY at all.
 */
function groupedUniqueness(
  outputs: readonly Output[],
  groupSlots: readonly string[]
): Output[] {
  return outputs.map((output) => ({
    ...output,
    unique:
      groupSlots.length === 0 ||
      (groupSlots.length === 1 && output.slot === groupSlots[0]),
  }));
}

function resolveSource(source: AST.PQLSource, scope: Scope): SourcePlan {
  const name = source.name.name;
  const alias = source.alias?.name ?? name;

  if (name === scope.self) {
    refuse(
      `The CTE "${name}" reads itself, which makes it recursive`,
      source.name.span,
      'A recursive CTE runs until a fixpoint, so its cost cannot be known before it runs (ADR-036). Write each level as its own CTE'
    );
  }
  if (scope.later.has(name)) {
    refuse(
      `The CTE "${name}" is declared after the one reading it`,
      source.name.span,
      'A CTE reads only the tables and the CTEs declared before it; reorder the WITH list'
    );
  }

  const cte = scope.ctes.get(name);
  if (cte) {
    scope.used.add(name);
    return {
      alias,
      kind: 'cte',
      name,
      columns: cte.map((column) => ({ ...column, name: column.name })),
    };
  }

  const table = TABLES.get(name.toLowerCase());
  if (!table) {
    refuse(
      `Unknown table "${name}"`,
      source.name.span,
      `One of: ${[...TABLES.keys()].join(', ')}${scope.ctes.size > 0 ? `, or a CTE: ${[...scope.ctes.keys()].join(', ')}` : ''}`,
      ErrorCode.TYPE_UNKNOWN
    );
  }
  return {
    alias: source.alias?.name ?? table.name,
    kind: 'table',
    name: table.name,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      lineage: { table: table.name, column: column.name },
      unique: column.name === table.key,
    })),
  };
}

function uniqueSlots(source: SourcePlan): Set<string> {
  return new Set(
    source.columns
      .filter((column) => column.unique)
      .map((column) => slotOf(source, column.name))
  );
}

function slotOf(source: SourcePlan, column: string): string {
  return `${source.alias}.${column}`;
}

// ── JOIN ─────────────────────────────────────────────────────────────────────

function resolveJoin(
  join: AST.PQLJoin,
  before: readonly SourcePlan[],
  source: SourcePlan,
  unique: ReadonlySet<string>
): JoinPlan {
  const scope = new Columns([...before, source]);
  const a = scope.resolve(join.left);
  const b = scope.resolve(join.right);

  const aIsNew = a.source === source;
  const bIsNew = b.source === source;
  if (aIsNew === bIsNew) {
    refuse(
      `ON must compare "${source.alias}" with a table joined before it`,
      join.span,
      `e.g. JOIN ${source.name} ${source.alias} ON ${source.alias}.<column> == <earlier>.<column>`
    );
  }
  const right = aIsNew ? a : b;
  const left = aIsNew ? b : a;

  const relation = relationBetween(left.column, right.column);
  if (relation === null) {
    refuse(
      `${left.label} and ${right.label} are not a declared relation`,
      join.span,
      suggestJoin(before, source)
    );
  }

  return {
    type: join.type,
    source,
    leftSlot: left.slot,
    rightSlot: right.slot,
    rightUnique: right.column.unique,
    leftUnique: unique.has(left.slot),
    relation,
  };
}

/** The relation two columns stand on, or null when they do not join. */
function relationBetween(a: OutputColumn, b: OutputColumn): string | null {
  if (a.lineage === null || b.lineage === null) return null;
  const left = joinIdentity(a.lineage.table, a.lineage.column);
  const right = joinIdentity(b.lineage.table, b.lineage.column);
  if (left !== right) return null;
  return `${a.lineage.table}.${a.lineage.column} = ${b.lineage.table}.${b.lineage.column} (by ${left})`;
}

function suggestJoin(
  before: readonly SourcePlan[],
  source: SourcePlan
): string {
  const options: string[] = [];
  for (const earlier of before) {
    for (const l of earlier.columns) {
      for (const r of source.columns) {
        if (relationBetween(l, r) !== null) {
          options.push(
            `ON ${source.alias}.${r.name} == ${earlier.alias}.${l.name}`
          );
        }
      }
    }
  }
  if (options.length > 0) return `Join along: ${options.join(' | ')}`;
  return `No declared relation reaches "${source.name}" from the tables before it. Declared: ${RELATIONS.map(
    (r) =>
      `${r.child.table}.${r.child.column} -> ${r.parent.table}.${r.parent.column}`
  ).join(', ')}`;
}

// ── column resolution ────────────────────────────────────────────────────────

interface Resolved {
  readonly source: SourcePlan;
  readonly column: OutputColumn;
  readonly slot: string;
  readonly label: string;
}

class Columns {
  constructor(private readonly sources: readonly SourcePlan[]) {}

  resolve(ref: AST.PQLColumnRef): Resolved {
    const name = ref.column.name;

    if (ref.qualifier) {
      const qualifier = ref.qualifier.name;
      const source = this.sources.find((s) => s.alias === qualifier);
      if (!source) {
        refuse(
          `Unknown table or alias "${qualifier}"`,
          ref.qualifier.span,
          `In this SELECT: ${this.sources.map((s) => s.alias).join(', ')}`,
          ErrorCode.TYPE_UNKNOWN
        );
      }
      const column = source.columns.find((c) => c.name === name);
      if (!column) {
        refuse(
          `"${qualifier}" has no column "${name}"`,
          ref.column.span,
          `${qualifier} has: ${source.columns.map((c) => c.name).join(', ')}`,
          ErrorCode.TYPE_UNKNOWN
        );
      }
      return this.resolved(source, column);
    }

    const matches = this.sources.flatMap((source) =>
      source.columns
        .filter((column) => column.name === name)
        .map((column) => ({ source, column }))
    );
    if (matches.length === 0) {
      refuse(
        `Unknown column "${name}"`,
        ref.column.span,
        `Available: ${this.available()}`,
        ErrorCode.TYPE_UNKNOWN
      );
    }
    if (matches.length > 1) {
      refuse(
        `"${name}" is ambiguous`,
        ref.column.span,
        `Qualify it: ${matches.map((m) => `${m.source.alias}.${name}`).join(' or ')}`
      );
    }
    return this.resolved(matches[0].source, matches[0].column);
  }

  /** Every column, as `*` or `alias.*` expands it. */
  star(qualifier: AST.Identifier | null): Resolved[] {
    if (qualifier === null) {
      return this.sources.flatMap((source) =>
        source.columns.map((column) => this.resolved(source, column))
      );
    }
    const source = this.sources.find((s) => s.alias === qualifier.name);
    if (!source) {
      refuse(
        `Unknown table or alias "${qualifier.name}"`,
        qualifier.span,
        `In this SELECT: ${this.sources.map((s) => s.alias).join(', ')}`,
        ErrorCode.TYPE_UNKNOWN
      );
    }
    return source.columns.map((column) => this.resolved(source, column));
  }

  get joined(): boolean {
    return this.sources.length > 1;
  }

  private resolved(source: SourcePlan, column: OutputColumn): Resolved {
    return {
      source,
      column,
      slot: slotOf(source, column.name),
      label: this.joined ? `${source.alias}.${column.name}` : column.name,
    };
  }

  private available(): string {
    return this.joined
      ? this.sources
          .flatMap((s) => s.columns.map((c) => `${s.alias}.${c.name}`))
          .join(', ')
      : this.sources[0].columns.map((c) => c.name).join(', ');
  }
}

// ── SELECT items ─────────────────────────────────────────────────────────────

type Output = OutputColumn & { readonly slot: string };

/** The output columns of one SELECT, and the aggregates and windows they need. */
class SelectItems {
  readonly outputs: Output[] = [];
  readonly aggregates: AggregatePlan[] = [];
  readonly windows: WindowPlan[] = [];
  private readonly names = new Set<string>();

  constructor(
    private readonly columns: Columns,
    private readonly groupScope: ReadonlySet<string> | null,
    private readonly unique: ReadonlySet<string>,
    private readonly inCte: boolean
  ) {}

  add(item: AST.PQLSelectItem): void {
    if (item.kind === 'PQLStar') {
      this.star(item);
      return;
    }
    const alias = item.alias?.name ?? null;
    const expression = item.expression;
    switch (expression.kind) {
      case 'PQLColumnRef':
        return this.push(this.column(expression, alias), item.span);
      case 'PQLAggregate':
        return this.push(
          {
            ...aggregate(expression, this.columns, this.aggregates),
            name: alias ?? defaultName(expression),
          },
          item.span
        );
      case 'PQLWindow':
        return this.push(this.window(expression, alias), item.span);
    }
  }

  private star(item: AST.PQLStar): void {
    if (this.groupScope !== null) {
      refuse(
        '* cannot be read from a grouped query',
        item.span,
        'Name the GROUP BY columns and the aggregates'
      );
    }
    // Over a JOIN, `*` names columns `alias.column`, which a CTE could not be
    // read by.
    const qualified = item.qualifier === null && this.columns.joined;
    if (qualified && this.inCte) {
      refuse(
        'A CTE over a JOIN names its columns: * would repeat names',
        item.span,
        'Write alias.* for one side, or list the columns with AS'
      );
    }
    for (const resolved of this.columns.star(item.qualifier)) {
      this.push(
        {
          ...resolved.column,
          name: qualified ? resolved.label : resolved.column.name,
          unique: this.unique.has(resolved.slot),
          slot: resolved.slot,
        },
        item.span
      );
    }
  }

  private column(expression: AST.PQLColumnRef, alias: string | null): Output {
    const resolved = this.columns.resolve(expression);
    if (this.groupScope !== null && !this.groupScope.has(resolved.slot)) {
      refuse(
        `"${resolved.label}" must be in GROUP BY or inside an aggregate`,
        expression.span,
        `Add it to GROUP BY, or aggregate it: MAX(${resolved.column.name})`
      );
    }
    return {
      ...resolved.column,
      name: alias ?? resolved.column.name,
      unique: this.unique.has(resolved.slot),
      slot: resolved.slot,
    };
  }

  private window(expression: AST.PQLWindow, alias: string | null): Output {
    const slot = `#w${this.windows.length}`;
    const argument = expression.argument
      ? this.columns.resolve(expression.argument)
      : null;
    this.windows.push({
      slot,
      fn: expression.fn,
      argument: argument?.slot ?? null,
      partition: expression.partitionBy.map(
        (ref) => this.columns.resolve(ref).slot
      ),
      order: expression.orderBy.map((key) => ({
        slot: this.columns.resolve(key.key).slot,
        descending: key.direction === 'DESC',
      })),
    });
    return {
      name: alias ?? defaultName(expression),
      slot,
      ...windowType(expression, argument),
      lineage: null,
      unique: false,
    };
  }

  private push(output: Output, span: Span): void {
    if (this.names.has(output.name)) {
      refuse(
        `Two columns are named "${output.name}"`,
        span,
        'Name one of them with AS'
      );
    }
    this.names.add(output.name);
    this.outputs.push(output);
  }
}

function defaultName(expression: AST.PQLAggregate | AST.PQLWindow): string {
  const fn = expression.fn.toLowerCase();
  return expression.argument ? `${fn}_${expression.argument.column.name}` : fn;
}

/** Registers an aggregate (once per spelling) and returns its typed column. */
function aggregate(
  expression: AST.PQLAggregate,
  columns: Columns,
  aggregates: AggregatePlan[]
): Output {
  const argument = expression.argument
    ? columns.resolve(expression.argument)
    : null;
  const type = aggregateType(expression.fn, argument, expression.span);

  const existing = aggregates.find(
    (a) => a.fn === expression.fn && a.argument === (argument?.slot ?? null)
  );
  const slot = existing?.slot ?? `#a${aggregates.length}`;
  if (!existing) {
    aggregates.push({
      slot,
      fn: expression.fn,
      argument: argument?.slot ?? null,
    });
  }
  return { name: '', slot, ...type, lineage: null, unique: false };
}

function aggregateType(
  fn: AST.PQLAggregateFunction,
  argument: Resolved | null,
  span: Span
): { type: PQLType; nullable: boolean } {
  if (fn === 'COUNT') return { type: 'number', nullable: false };

  const column = argument!.column;
  if ((fn === 'SUM' || fn === 'AVG') && column.type !== 'number') {
    refuse(
      `${fn} adds numbers, and "${argument!.label}" is a ${column.type}`,
      span,
      'COUNT counts any column; MIN and MAX order numbers and text',
      ErrorCode.TYPE_MISMATCH
    );
  }
  if ((fn === 'MIN' || fn === 'MAX') && column.type === 'boolean') {
    refuse(
      `${fn} orders numbers or text, and "${argument!.label}" is a boolean`,
      span,
      `Count the true ones instead: … WHERE ${column.name} == true … COUNT(*)`,
      ErrorCode.TYPE_MISMATCH
    );
  }
  // An aggregate over no non-null value is null, whatever its input.
  return { type: fn === 'AVG' ? 'number' : column.type, nullable: true };
}

function windowType(
  expression: AST.PQLWindow,
  argument: Resolved | null
): { type: PQLType; nullable: boolean } {
  if (
    expression.fn === 'ROW_NUMBER' ||
    expression.fn === 'RANK' ||
    expression.fn === 'DENSE_RANK'
  ) {
    return { type: 'number', nullable: false };
  }
  return aggregateType(expression.fn, argument, expression.span);
}

// ── ORDER BY ─────────────────────────────────────────────────────────────────

function orderKey(
  key: AST.PQLOrderBy,
  columns: Columns,
  outputs: readonly Output[],
  groupScope: ReadonlySet<string> | null
): OrderPlan {
  const descending = key.direction === 'DESC';

  // An output name — an alias, or a projected column — wins, as in SQL.
  if (key.key.qualifier === null) {
    const output = outputs.find((o) => o.name === key.key.column.name);
    if (output) return { slot: output.slot, descending };
  }

  const resolved = columns.resolve(key.key);
  if (groupScope !== null && !groupScope.has(resolved.slot)) {
    refuse(
      `A grouped query orders by a GROUP BY column or an output name, and "${resolved.label}" is neither`,
      key.span,
      'Name the aggregate with AS and order by that name'
    );
  }
  return { slot: resolved.slot, descending };
}

// ── conditions ───────────────────────────────────────────────────────────────

interface HavingScope {
  readonly outputs: readonly Output[];
  readonly groupScope: ReadonlySet<string>;
  readonly aggregates: AggregatePlan[];
}

function condition(
  node: AST.PQLCondition,
  columns: Columns,
  having: HavingScope | null
): ConditionPlan {
  switch (node.kind) {
    case 'PQLLogical':
      return {
        kind: node.op === 'AND' ? 'and' : 'or',
        left: condition(node.left, columns, having),
        right: condition(node.right, columns, having),
      };
    case 'PQLNot':
      return { kind: 'not', operand: condition(node.operand, columns, having) };
    case 'PQLComparison':
      return comparison(node, columns, having);
  }
}

function comparison(
  node: AST.PQLComparison,
  columns: Columns,
  having: HavingScope | null
): ConditionPlan {
  const operand = conditionOperand(node.left, columns, having);
  if (node.right.kind === 'PQLColumnRef') {
    return columnComparison(node, operand, node.right, columns, having);
  }
  const value = literal(node.right);

  if (value === null) {
    if (node.op !== '==' && node.op !== '!=') {
      refuse(
        `Nothing is ${node.op} null`,
        node.span,
        'Test for a missing value with IS NULL or IS NOT NULL'
      );
    }
  } else if (Array.isArray(value)) {
    // The parser admits a list after IN only, and IN only before a list.
    const elements = (node.right as AST.ArrayExpression).elements;
    value.forEach((element, index) =>
      expectType(element, operand, elements[index]!.span)
    );
  } else {
    expectOperator(node, operand);
    expectType(value, operand, node.right.span);
  }
  return { kind: 'compare', slot: operand.slot, op: node.op, value };
}

/**
 * `a op b` over two columns of the same row: one comparison per row, so the
 * cost is that of a literal comparison. The two types must be the same —
 * `tokens < name` is refused, never coerced.
 */
function columnComparison(
  node: AST.PQLComparison,
  operand: Operand,
  right: AST.PQLColumnRef,
  columns: Columns,
  having: HavingScope | null
): ConditionPlan {
  const other = rightColumn(right, columns, having);
  expectOperator(node, operand);
  if (other.type !== operand.type) {
    refuse(
      `"${operand.label}" is a ${operand.type} and "${other.label}" is a ${other.type}: they cannot be compared`,
      node.span,
      'Compare two columns of the same type; to compare with text, quote it',
      ErrorCode.TYPE_MISMATCH
    );
  }
  return {
    kind: 'columns',
    slot: operand.slot,
    op: node.op,
    other: other.slot,
  };
}

/**
 * The column on the right of a comparison. A bare word that names no column
 * was most likely meant as text, so the refusal says how to write text.
 */
function rightColumn(
  right: AST.PQLColumnRef,
  columns: Columns,
  having: HavingScope | null
): Operand {
  try {
    return conditionOperand(right, columns, having);
  } catch (error) {
    if (
      !(error instanceof Refusal) ||
      error.detail.code !== ErrorCode.TYPE_UNKNOWN ||
      right.qualifier !== null
    ) {
      throw error;
    }
    return refuse(
      error.detail.message,
      error.detail.span,
      `${error.detail.suggestion}. A bare word is a column; to compare with text, quote it: "${right.column.name}"`,
      ErrorCode.TYPE_UNKNOWN
    );
  }
}

const ORDERED: ReadonlySet<ComparisonOp> = new Set(['<', '<=', '>', '>=']);

/** `matches` reads text; `<`, `>`… need an order, which booleans lack. */
function expectOperator(node: AST.PQLComparison, operand: Operand): void {
  if (node.op === 'matches' && operand.type !== 'string') {
    refuse(
      `matches tests text, and "${operand.label}" is a ${operand.type}`,
      node.span,
      'Compare it with ==, <, >, …',
      ErrorCode.TYPE_MISMATCH
    );
  }
  if (ORDERED.has(node.op) && operand.type === 'boolean') {
    refuse(
      `"${operand.label}" is a boolean, which has no order`,
      node.span,
      `Compare it with == or !=: ${operand.label} == true`,
      ErrorCode.TYPE_MISMATCH
    );
  }
}

interface Operand {
  readonly slot: string;
  readonly type: PQLType;
  readonly label: string;
}

function conditionOperand(
  left: AST.PQLComparison['left'],
  columns: Columns,
  having: HavingScope | null
): Operand {
  if (left.kind === 'PQLAggregate') {
    // The parser admits an aggregate in HAVING only.
    const output = aggregate(left, columns, having!.aggregates);
    return {
      slot: output.slot,
      type: output.type,
      label: defaultName(left).toUpperCase(),
    };
  }
  return having === null
    ? operandOf(columns.resolve(left))
    : havingOperand(left, columns, having);
}

/** HAVING reads an output name first, then a GROUP BY column. */
function havingOperand(
  left: AST.PQLColumnRef,
  columns: Columns,
  having: HavingScope
): Operand {
  const output =
    left.qualifier === null
      ? having.outputs.find((o) => o.name === left.column.name)
      : undefined;
  if (output) {
    return { slot: output.slot, type: output.type, label: output.name };
  }

  const resolved = columns.resolve(left);
  if (!having.groupScope.has(resolved.slot)) {
    refuse(
      `HAVING reads GROUP BY columns, output names and aggregates, and "${resolved.label}" is none of them`,
      left.span,
      'Filter rows before grouping with WHERE'
    );
  }
  return operandOf(resolved);
}

function operandOf(resolved: Resolved): Operand {
  return {
    slot: resolved.slot,
    type: resolved.column.type,
    label: resolved.label,
  };
}

function literal(expression: AST.Expression): Value | Value[] {
  switch (expression.kind) {
    case 'StringLiteral':
    case 'NumberLiteral':
    case 'BooleanLiteral':
      return expression.value;
    case 'NullLiteral':
      return null;
    case 'ArrayExpression':
      return expression.elements.map((element) => {
        const value = element === null ? null : literal(element);
        if (value === null || Array.isArray(value)) {
          refuse(
            'A list holds values, not null and not lists',
            element?.span ?? expression.span,
            'Test for a missing value with IS NULL'
          );
        }
        return value;
      });
    default:
      // The PQL parser produces only the literal kinds above.
      return refuse(
        `A condition compares against a literal, not ${expression.kind}`,
        expression.span,
        'Write a string, a number, true, false, null, or a list of them'
      );
  }
}

/** `"3"` is not `3`: a literal must already have the column's type. */
function expectType(value: Value, operand: Operand, span: Span): void {
  const actual = typeof value as PQLType;
  if (actual === operand.type) return;
  refuse(
    `"${operand.label}" is a ${operand.type}, and ${JSON.stringify(value)} is a ${actual}`,
    span,
    FIX_BY_TYPE[operand.type],
    ErrorCode.TYPE_MISMATCH
  );
}

const FIX_BY_TYPE: Readonly<Record<PQLType, string>> = {
  number: 'Write the number without quotes',
  boolean: 'Write true or false without quotes',
  string: 'Quote the text: "…"',
};
