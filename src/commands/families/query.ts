/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL, the query family (ADR-007 D4, ADR-036)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `SELECT`, `query save | run | list | explain` over the live runtime, the
 * command session and the configured registry.
 *
 * Every query goes through the same three steps, each able to refuse it:
 *
 * 1. **analysis** (`pql/analyze.ts`) against the closed schema — before any
 *    row is read, so a typo is refused even on an empty table;
 * 2. **bound** (`pql/execute.ts`) — the worst-case size of every intermediate
 *    result, computed from the table sizes before evaluation, refused above
 *    {@link MAX_WORKING_ROWS};
 * 3. **evaluation**, whose result is refused above {@link MAX_ROWS} rows unless
 *    `LIMIT` pages it.
 *
 * Rows carry no prompt, no response and no memory content: a persona's row has
 * counts, not conversations.
 *
 * @module @pcl/commands/families/query
 */

import type * as AST from '../../ast';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';
import {
  analyzePQL,
  type AnalysisError,
  type JoinPlan,
  type QueryPlan,
  type SelectPlan,
  type SourcePlan,
} from '../pql/analyze';
import { boundOf, evaluate, readTables } from '../pql/execute';
import { renderColumn, renderCondition, renderStatement } from '../pql/render';
import { MAX_ROWS, MAX_WORKING_ROWS } from '../pql/schema';

export { MAX_ROWS, MAX_WORKING_ROWS };

export async function executeQuery(
  context: CommandContext,
  command: AST.QueryCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'select':
      return select(context, command.query!);

    case 'save':
      return save(context, command.name!.name, command.query!);

    case 'run': {
      const name = command.name!.name;
      const saved = context.session.savedQueries.get(name);
      if (!saved) {
        return failed(
          `No query named "${name}"`,
          context.session.savedQueries.size === 0
            ? 'Save one first: /persona query save <name> SELECT …'
            : `Saved: ${[...context.session.savedQueries.keys()].join(', ')}`
        );
      }
      return select(context, saved);
    }

    case 'list':
      return noop(
        context.session.savedQueries.size === 0
          ? 'No query is saved'
          : [...context.session.savedQueries]
              .map(([name, query]) => `${name}: ${renderStatement(query)}`)
              .join('\n'),
        { queries: [...context.session.savedQueries.keys()] }
      );

    case 'explain':
      return explain(context, command);
  }
}

/** A query that does not analyse is refused at save time, not at run time. */
function save(
  context: CommandContext,
  name: string,
  query: AST.PQLStatement
): CommandResult {
  const analysis = analyzePQL(query);
  if (!analysis.ok) return refused(analysis.error);

  const { savedQueries } = context.session;
  if (!savedQueries.has(name) && savedQueries.size >= SESSION_LIMITS.queries) {
    return failed(
      `A session holds at most ${SESSION_LIMITS.queries} saved queries`
    );
  }
  const replaced = savedQueries.has(name);
  savedQueries.set(name, query);
  return done(`${replaced ? 'Replaced' : 'Saved'} query "${name}"`, {
    query: name,
    replaced,
  });
}

async function select(
  context: CommandContext,
  query: AST.PQLStatement
): Promise<CommandResult> {
  const analysis = analyzePQL(query);
  if (!analysis.ok) return refused(analysis.error);
  const plan = analysis.plan;

  const tables = await readTables(context, plan);
  if (!tables.ok) return failed(tables.error, tables.suggestion);

  const bound = boundOf(plan, tables.value);
  if (!bound.ok) return failed(bound.error, bound.suggestion);

  const output = evaluate(plan, tables.value);
  const { columns, rows, matched } = output;

  // Without LIMIT, more than the cap is refused rather than cut: a result that
  // silently stopped at row 500 would read as the whole answer.
  if (plan.main.limit === null && rows.length > MAX_ROWS) {
    return failed(
      `The query matched ${matched} rows, above the ${MAX_ROWS}-row cap`,
      `Page it: … LIMIT ${MAX_ROWS} OFFSET ${plan.main.offset}, or narrow it with WHERE`
    );
  }

  const truncated = matched > plan.main.offset + rows.length;
  const source = describeSource(plan.main.from);

  return noop(
    rows.length === 0
      ? `No row matches (${matched} matched; ${source})`
      : [
          columns.join(' | '),
          ...rows.map((row) =>
            columns.map((column) => format(row[column])).join(' | ')
          ),
          `${rows.length} row(s)${truncated ? ` of ${matched}; page with OFFSET` : ''}`,
        ].join('\n'),
    {
      table: plan.main.from.name,
      columns,
      rows,
      matched,
      truncated,
    }
  );
}

/**
 * `query explain` — what a query would read and the most it could produce,
 * before it is evaluated. The tables are read to know their sizes; nothing is
 * joined, filtered or grouped.
 */
async function explain(
  context: CommandContext,
  command: AST.QueryCommand
): Promise<CommandResult> {
  const query = explained(context, command);
  if ('ok' in query) return query;

  const analysis = analyzePQL(query);
  if (!analysis.ok) return refused(analysis.error);
  const plan = analysis.plan;

  const tables = await readTables(context, plan);
  if (!tables.ok) return failed(tables.error, tables.suggestion);

  const bound = boundOf(plan, tables.value);
  const limit = plan.main.limit ?? MAX_ROWS;
  const lines = [
    renderStatement(query),
    ...describePlan(query, plan),
    ...(bound.ok
      ? [
          '  bound:',
          ...bound.value.map(
            (step) => `    ${step.step} — at most ${step.rows} row(s)`
          ),
        ]
      : [`  refused: ${bound.error}`]),
    `  cap:     ${limit} row(s) returned at most${plan.main.limit === null ? ` (no LIMIT: more than ${MAX_ROWS} matches is refused)` : ''}`,
  ];

  return noop(lines.join('\n'), {
    tables: Object.fromEntries(
      [...tables.value].map(([name, rows]) => [name, rows.length])
    ),
    bound: bound.ok ? bound.value[bound.value.length - 1].rows : null,
    limit,
    refused: !bound.ok,
  });
}

/** The query `explain` is about: the one written, or the one saved by name. */
function explained(
  context: CommandContext,
  command: AST.QueryCommand
): AST.PQLStatement | CommandResult {
  if (command.query) return command.query;
  if (command.name === null) {
    return failed(
      'explain needs a query',
      'e.g. /persona query explain SELECT * FROM personas, or /persona query explain <saved name>'
    );
  }
  return (
    context.session.savedQueries.get(command.name.name) ??
    failed(
      `No query named "${command.name.name}"`,
      'Save it first: /persona query save <name> SELECT …'
    )
  );
}

function describePlan(query: AST.PQLStatement, plan: QueryPlan): string[] {
  return [
    ...plan.ctes.flatMap((cte, index) =>
      describeSelect(`cte ${cte.name}`, cte.plan, query.ctes[index].select)
    ),
    ...describeSelect('query', plan.main, query.select),
  ];
}

function describeSelect(
  label: string,
  select: SelectPlan,
  ast: AST.PQLSelect
): string[] {
  return [
    `  ${label}:`,
    `    from:    ${describeSource(select.from)}`,
    ...select.joins.map(
      (join) =>
        `    join:    ${join.type.toUpperCase()} ${describeSource(join.source)} along ${join.relation} — ${fanOut(join)}`
    ),
    `    filter:  ${ast.where ? renderCondition(ast.where) : '(none)'}`,
    ...(select.grouped ? [`    group:   ${describeGroup(ast)}`] : []),
    ...(select.windows.length > 0
      ? [`    windows: ${select.windows.length}`]
      : []),
    `    columns: ${select.outputs.map((o) => o.name).join(', ')}`,
  ];
}

function fanOut(join: JoinPlan): string {
  if (join.rightUnique) return 'key join, no fan-out';
  return join.leftUnique ? 'one-to-many' : 'many-to-many';
}

function describeGroup(ast: AST.PQLSelect): string {
  const keys =
    ast.groupBy.length > 0
      ? ast.groupBy.map(renderColumn).join(', ')
      : '(one group)';
  return ast.having ? `${keys} having ${renderCondition(ast.having)}` : keys;
}

function describeSource(source: SourcePlan): string {
  const name = `${source.kind === 'cte' ? 'cte ' : ''}${source.name}`;
  return source.alias === source.name ? name : `${name} ${source.alias}`;
}

/** An analysis refusal, with the span of what it refused. */
function refused(error: AnalysisError): CommandResult {
  return {
    ...failed(error.message, error.suggestion),
    data: { span: error.span, ...(error.code ? { code: error.code } : {}) },
  };
}

function format(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}
