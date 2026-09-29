/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL, the query family (ADR-007 D4, ROADMAP 7.10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `SELECT … FROM personas | teams | workflows | skills | registries` over the
 * live runtime and the configured registry.
 *
 * Bounded by construction, which is the whole reason a query language is safe
 * to have here (ADR-002):
 *
 * - five tables, each a flat projection of state that already exists;
 * - no join, no sub-query, no expression evaluation — a `WHERE` clause is a
 *   chain of comparisons against a column, and nothing else;
 * - every result is capped at {@link MAX_ROWS} rows whether or not the query
 *   says `LIMIT`, so a query cannot be a way to print an unbounded amount.
 *
 * Rows carry no prompt, no response and no memory content: a persona's row has
 * counts, not conversations.
 *
 * @module @pcl/commands/families/query
 */

import type * as AST from '../../ast';
import type { ComparisonOp } from '../../types';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';

/** Rows a query returns at most, `LIMIT` or no `LIMIT`. */
export const MAX_ROWS = 500;

type Row = Readonly<Record<string, unknown>>;

export async function executeQuery(
  context: CommandContext,
  command: AST.QueryCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'select':
      return select(context, command.query!);

    case 'save': {
      const name = command.name!.name;
      if (
        !context.session.savedQueries.has(name) &&
        context.session.savedQueries.size >= SESSION_LIMITS.queries
      ) {
        return failed(
          `A session holds at most ${SESSION_LIMITS.queries} saved queries`
        );
      }
      const replaced = context.session.savedQueries.has(name);
      context.session.savedQueries.set(name, command.query!);
      return done(`${replaced ? 'Replaced' : 'Saved'} query "${name}"`, {
        query: name,
        replaced,
      });
    }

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
              .map(([name, query]) => `${name}: ${render(query)}`)
              .join('\n'),
        { queries: [...context.session.savedQueries.keys()] }
      );

    case 'explain':
      return explain(context, command);
  }
}

/**
 * `query explain` — what a query would read, before it reads it.
 *
 * It names the table, the rows available, the filters and the bound that will
 * apply, so an operator can see that a query is cheap without running it.
 */
function explain(
  context: CommandContext,
  command: AST.QueryCommand
): CommandResult {
  const query =
    command.query ??
    (command.name ? context.session.savedQueries.get(command.name.name) : null);

  if (!query) {
    return failed(
      'explain needs a query',
      'e.g. /persona query explain SELECT * FROM personas, or /persona query explain <saved name>'
    );
  }

  const rows = tableRows(context, query.table);
  const effective = Math.min(query.limit?.value ?? MAX_ROWS, MAX_ROWS);

  return noop(
    [
      render(query),
      `  table:   ${query.table} (${rows.length} row(s) available)`,
      `  columns: ${query.columns === '*' ? columnsOf(rows).join(', ') || '(none)' : query.columns.map((c) => c.name).join(', ')}`,
      `  filter:  ${query.where ? renderCondition(query.where) : '(none)'}`,
      `  order:   ${query.orderBy.map((o) => `${o.column.name} ${o.direction}`).join(', ') || '(none)'}`,
      `  bound:   ${effective} row(s) at most${query.limit ? '' : ` (the default cap; PQL never returns more than ${MAX_ROWS})`}`,
    ].join('\n'),
    {
      table: query.table,
      available: rows.length,
      limit: effective,
    }
  );
}

function select(
  context: CommandContext,
  query: AST.PQLStatement
): CommandResult {
  const rows = tableRows(context, query.table);
  const available = columnsOf(rows);

  // A column the table does not have is a typo, and answering an empty result
  // would hide it. Refused with the spelling that exists.
  const requested =
    query.columns === '*' ? available : query.columns.map((c) => c.name);
  const unknownColumns = requested.filter(
    (column) => !available.includes(column)
  );
  if (unknownColumns.length > 0 && rows.length > 0) {
    return failed(
      `Unknown column${unknownColumns.length > 1 ? 's' : ''}: ${unknownColumns.join(', ')}`,
      `${query.table} has: ${available.join(', ')}`
    );
  }

  let matched = rows;
  if (query.where) {
    const filtered = applyCondition(rows, query.where, available);
    if ('error' in filtered) return filtered.error;
    matched = filtered.rows;
  }

  for (const order of [...query.orderBy].reverse()) {
    const column = order.column.name;
    if (!available.includes(column) && rows.length > 0) {
      return failed(
        `Cannot order by "${column}"`,
        `${query.table} has: ${available.join(', ')}`
      );
    }
    matched = [...matched].sort((a, b) => {
      const comparison = compare(a[column], b[column]);
      return order.direction === 'DESC' ? -comparison : comparison;
    });
  }

  const offset = query.offset?.value ?? 0;
  const limit = Math.min(query.limit?.value ?? MAX_ROWS, MAX_ROWS);
  const page = matched.slice(offset, offset + limit);
  const projected = page.map((row) =>
    Object.fromEntries(requested.map((column) => [column, row[column]]))
  );

  const truncated = matched.length > offset + page.length;

  return noop(
    projected.length === 0
      ? `No row matches (${matched.length} of ${rows.length} ${query.table} after the filter)`
      : [
          requested.join(' | '),
          ...projected.map((row) =>
            requested.map((column) => format(row[column])).join(' | ')
          ),
          `${projected.length} row(s)${truncated ? ` of ${matched.length}; raise LIMIT to see more, up to ${MAX_ROWS}` : ''}`,
        ].join('\n'),
    {
      table: query.table,
      rows: projected,
      matched: matched.length,
      available: rows.length,
      truncated,
    }
  );
}

// ── tables ───────────────────────────────────────────────────────────────────

function tableRows(
  context: CommandContext,
  table: AST.PQLStatement['table']
): Row[] {
  const { runtime, session } = context;

  switch (table) {
    case 'personas':
      return runtime.getAllPersonas().map((persona) => {
        const state = persona.getState();
        return {
          name: state.name,
          active: state.active,
          intent: state.config.intent,
          tone: state.config.tone,
          depth: state.config.depth,
          verbosity: state.config.verbosity,
          output: state.config.outputFormat,
          language: state.config.language,
          context: state.config.contextSize,
          tier: state.config.tier,
          model: state.config.model,
          verified: state.config.verify.length > 0,
          contracts: state.config.verify.length,
          constraints: state.config.constraints.length,
          skills: state.config.skills.join(','),
          tags: state.config.tags.join(','),
          messages: state.stats.messagesProcessed,
          tokens: state.stats.tokensUsed,
          activations: state.stats.activationCount,
          provider: persona.getProvider()?.name ?? null,
        };
      });

    case 'teams':
      return runtime.getAllTeams().map((team) => {
        const state = team.getState();
        return {
          name: state.name,
          members: state.members.length,
          memberNames: state.members.map((m) => m.name).join(','),
          primary: state.primary?.name ?? null,
          merge: state.config.mergeMode,
          quorum: state.config.quorum
            ? `${state.config.quorum.required}/${state.config.quorum.total}`
            : null,
          topic: state.config.topic,
          requests: state.stats.requestsProcessed,
          conflicts: state.stats.conflictsResolved,
        };
      });

    case 'workflows': {
      const running = new Map<string, number>();
      for (const key of runtime.getRunningWorkflows().keys()) {
        const name = key.split('#')[0];
        running.set(name, (running.get(name) ?? 0) + 1);
      }
      return runtime.getWorkflowNames().map((name) => {
        const declaration = runtime.getWorkflow(name);
        return {
          name,
          declarations: declaration?.body.members.length ?? 0,
          running: running.get(name) ?? 0,
        };
      });
    }

    case 'skills': {
      // A skill is declared by the personas that use it; the table is the
      // inverse index, which is what "which personas have this skill" needs.
      const skills = new Map<string, string[]>();
      for (const persona of runtime.getAllPersonas()) {
        const state = persona.getState();
        for (const skill of state.config.skills) {
          const users = skills.get(skill) ?? [];
          users.push(state.name);
          skills.set(skill, users);
        }
      }
      return [...skills].map(([name, personas]) => ({
        name,
        personas: personas.length,
        personaNames: personas.join(','),
      }));
    }

    case 'registries':
      return [
        {
          name: 'runtime',
          kind: 'verifiers',
          entries: runtime.getVerifierIds().length,
          ids: runtime.getVerifierIds().join(','),
        },
        {
          name: 'artifacts',
          kind: 'registry',
          entries: runtime.getRegistry() ? 1 : 0,
          ids: runtime.getRegistry() ? 'configured' : 'not configured',
        },
        {
          name: 'session',
          kind: 'snapshots',
          entries: session.snapshots.listSnapshots().length,
          ids: session.snapshots.listSnapshots().join(','),
        },
      ];
  }
}

function columnsOf(rows: readonly Row[]): string[] {
  return rows.length === 0 ? [] : Object.keys(rows[0]);
}

// ── filtering ────────────────────────────────────────────────────────────────

function applyCondition(
  rows: readonly Row[],
  condition: AST.PQLCondition,
  available: readonly string[]
): { rows: Row[] } | { error: CommandResult } {
  const column = condition.left.name;
  if (rows.length > 0 && !available.includes(column)) {
    return {
      error: failed(
        `Unknown column: ${column}`,
        `Available: ${available.join(', ')}`
      ),
    };
  }

  const right = literal(condition.right);
  if ('error' in right) return { error: right.error };

  let matched = rows.filter((row) =>
    matches(row[column], condition.op, right.value)
  );

  if (condition.next) {
    const rest = applyCondition(
      condition.next.logic === 'AND' ? matched : rows,
      condition.next.condition,
      available
    );
    if ('error' in rest) return rest;

    matched =
      condition.next.logic === 'AND'
        ? rest.rows
        : // OR: the union, keeping the table's order and no duplicate row.
          rows.filter(
            (row) => matched.includes(row) || rest.rows.includes(row)
          );
  }

  return { rows: matched };
}

function matches(value: unknown, op: ComparisonOp, right: unknown): boolean {
  switch (op) {
    case '==':
      return looseEquals(value, right);
    case '!=':
      return !looseEquals(value, right);
    case '<':
      return compare(value, right) < 0;
    case '<=':
      return compare(value, right) <= 0;
    case '>':
      return compare(value, right) > 0;
    case '>=':
      return compare(value, right) >= 0;

    case 'in':
      // `tags in ["a","b"]` and, for a comma-joined column, membership.
      if (Array.isArray(right)) {
        return right.some((element) => looseEquals(value, element));
      }
      return typeof right === 'string' && typeof value === 'string'
        ? right.split(',').includes(value)
        : false;

    case 'matches':
      // Substring, case-insensitive. Deliberately not a regular expression: a
      // pattern from a command line is an unbounded amount of backtracking.
      return (
        typeof value === 'string' &&
        typeof right === 'string' &&
        value.toLowerCase().includes(right.toLowerCase())
      );
  }
}

/**
 * `active == true` must match whether the column holds a boolean or the word.
 * Comparisons come from a command line, where everything looks like text.
 */
function looseEquals(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || left === undefined) {
    return right === null || right === 'null' || right === '(none)';
  }
  return String(left).toLowerCase() === String(right).toLowerCase();
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    return Number(left) - Number(right);
  }
  const a = left === null || left === undefined ? '' : String(left);
  const b = right === null || right === undefined ? '' : String(right);
  return a.localeCompare(b);
}

function literal(
  expression: AST.Expression
): { value: unknown } | { error: CommandResult } {
  switch (expression.kind) {
    case 'StringLiteral':
      return { value: expression.value };
    case 'NumberLiteral':
      return { value: expression.value };
    case 'BooleanLiteral':
      return { value: expression.value };
    case 'NullLiteral':
      return { value: null };
    case 'ArrayExpression': {
      const values: unknown[] = [];
      for (const element of expression.elements) {
        if (element === null || element.kind === 'SpreadElement') {
          return {
            error: failed('A query list holds literal values only'),
          };
        }
        const inner = literal(element);
        if ('error' in inner) return inner;
        values.push(inner.value);
      }
      return { value: values };
    }
    default:
      return {
        error: failed(
          `A query compares against a literal, not ${expression.kind}`,
          'Write a string, a number, true, false, null, or a list of them'
        ),
      };
  }
}

// ── rendering ────────────────────────────────────────────────────────────────

function render(query: AST.PQLStatement): string {
  const columns =
    query.columns === '*' ? '*' : query.columns.map((c) => c.name).join(', ');
  return (
    `SELECT ${columns} FROM ${query.table}` +
    (query.where ? ` WHERE ${renderCondition(query.where)}` : '') +
    (query.orderBy.length > 0
      ? ` ORDER BY ${query.orderBy.map((o) => `${o.column.name} ${o.direction}`).join(', ')}`
      : '') +
    (query.limit ? ` LIMIT ${query.limit.value}` : '') +
    (query.offset ? ` OFFSET ${query.offset.value}` : '')
  );
}

function renderCondition(condition: AST.PQLCondition): string {
  const right = literal(condition.right);
  const value = 'error' in right ? '?' : format(right.value);
  const head = `${condition.left.name} ${condition.op} ${value}`;
  return condition.next
    ? `${head} ${condition.next.logic} ${renderCondition(condition.next.condition)}`
    : head;
}

function format(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return `[${value.map(format).join(', ')}]`;
  return String(value);
}
