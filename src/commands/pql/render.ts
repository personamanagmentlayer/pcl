/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL: printing a query back
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The canonical spelling of a parsed query, for `query list` and `query
 * explain`. Parsing what this prints yields the same AST (a fixed point the
 * tests hold), so a saved query reads back as what will run.
 *
 * @module @pcl/commands/pql/render
 */

import type * as AST from '../../ast';

export function renderStatement(statement: AST.PQLStatement): string {
  const ctes =
    statement.ctes.length === 0
      ? ''
      : `WITH ${statement.ctes
          .map((cte) => `${cte.name.name} AS (${renderSelect(cte.select)})`)
          .join(', ')} `;
  return ctes + renderSelect(statement.select);
}

export function renderSelect(select: AST.PQLSelect): string {
  const parts = [
    `SELECT ${select.items.map(renderItem).join(', ')}`,
    `FROM ${renderSource(select.from)}`,
    ...select.joins.map(
      (join) =>
        `${join.type === 'left' ? 'LEFT JOIN' : 'JOIN'} ${renderSource(join.source)} ON ${renderColumn(join.left)} == ${renderColumn(join.right)}`
    ),
  ];
  if (select.where) parts.push(`WHERE ${renderCondition(select.where)}`);
  if (select.groupBy.length > 0) {
    parts.push(`GROUP BY ${select.groupBy.map(renderColumn).join(', ')}`);
  }
  if (select.having) parts.push(`HAVING ${renderCondition(select.having)}`);
  if (select.orderBy.length > 0) {
    parts.push(`ORDER BY ${select.orderBy.map(renderOrder).join(', ')}`);
  }
  if (select.limit) parts.push(`LIMIT ${select.limit.value}`);
  if (select.offset) parts.push(`OFFSET ${select.offset.value}`);
  return parts.join(' ');
}

function renderItem(item: AST.PQLSelectItem): string {
  if (item.kind === 'PQLStar') {
    return item.qualifier ? `${item.qualifier.name}.*` : '*';
  }
  const expression = renderExpression(item.expression);
  return item.alias ? `${expression} AS ${item.alias.name}` : expression;
}

function renderExpression(
  expression: AST.PQLSelectExpression['expression']
): string {
  switch (expression.kind) {
    case 'PQLColumnRef':
      return renderColumn(expression);
    case 'PQLAggregate':
      return `${expression.fn}(${expression.argument ? renderColumn(expression.argument) : '*'})`;
    case 'PQLWindow': {
      const argument =
        expression.argument === null
          ? expression.fn === 'COUNT'
            ? '*'
            : ''
          : renderColumn(expression.argument);
      const window = [
        expression.partitionBy.length > 0
          ? `PARTITION BY ${expression.partitionBy.map(renderColumn).join(', ')}`
          : '',
        expression.orderBy.length > 0
          ? `ORDER BY ${expression.orderBy.map(renderOrder).join(', ')}`
          : '',
      ]
        .filter((part) => part !== '')
        .join(' ');
      return `${expression.fn}(${argument}) OVER (${window})`;
    }
  }
}

function renderSource(source: AST.PQLSource): string {
  return source.alias
    ? `${source.name.name} ${source.alias.name}`
    : source.name.name;
}

export function renderColumn(ref: AST.PQLColumnRef): string {
  return ref.qualifier
    ? `${ref.qualifier.name}.${ref.column.name}`
    : ref.column.name;
}

function renderOrder(order: AST.PQLOrderBy): string {
  return `${renderColumn(order.key)} ${order.direction}`;
}

export function renderCondition(condition: AST.PQLCondition): string {
  switch (condition.kind) {
    case 'PQLLogical':
      return `${renderOperand(condition.left, condition.op)} ${condition.op} ${renderOperand(condition.right, condition.op)}`;
    case 'PQLNot':
      return `NOT ${renderOperand(condition.operand, 'NOT')}`;
    case 'PQLComparison': {
      const left =
        condition.left.kind === 'PQLAggregate'
          ? renderExpression(condition.left)
          : renderColumn(condition.left);
      if (condition.right.kind === 'NullLiteral') {
        return `${left} IS ${condition.op === '!=' ? 'NOT ' : ''}NULL`;
      }
      const right =
        condition.right.kind === 'PQLColumnRef'
          ? renderColumn(condition.right)
          : renderLiteral(condition.right);
      return `${left} ${condition.op} ${right}`;
    }
  }
}

/** Parenthesises a child whose operator binds looser than its parent's. */
function renderOperand(
  child: AST.PQLCondition,
  parent: 'AND' | 'OR' | 'NOT'
): string {
  const text = renderCondition(child);
  if (child.kind !== 'PQLLogical') return text;
  if (parent === 'OR' && child.op === 'OR') return text;
  if (parent === 'AND' && child.op === 'AND') return text;
  return `(${text})`;
}

function renderLiteral(expression: AST.Expression): string {
  switch (expression.kind) {
    case 'StringLiteral':
      return JSON.stringify(expression.value);
    case 'NumberLiteral':
      return String(expression.value);
    case 'BooleanLiteral':
      return String(expression.value);
    case 'NullLiteral':
      return 'null';
    case 'ArrayExpression':
      return `[${expression.elements
        .map((element) => (element === null ? 'null' : renderLiteral(element)))
        .join(', ')}]`;
    default:
      return expression.kind;
  }
}
