/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL: the grammar (ADR-036)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Reads one query from the command token stream:
 *
 * ```
 * [WITH name AS (select), …] select
 * select := SELECT item, … FROM source
 *           [[INNER | LEFT [OUTER]] JOIN source ON col == col]…
 *           [WHERE cond] [GROUP BY col, …] [HAVING cond]
 *           [ORDER BY col [ASC|DESC], …] [LIMIT n] [OFFSET n]
 * ```
 *
 * This is syntax only: names are resolved by `analyze.ts`. Every construct a
 * SQL user may paste and PQL does not carry — `WITH RECURSIVE`, sub-queries,
 * `DISTINCT`, `RIGHT`/`FULL`/`CROSS JOIN`, `UNION`, `LIKE`, window frames — is
 * refused here by name with the PQL spelling that does the job, never parsed
 * and dropped.
 *
 * A refusal unwinds the descent at once (one query, one diagnostic: the first
 * refusal is the true one), so no production threads a failure value through
 * its callers.
 *
 * @module @pcl/commands/pql/parse
 */

import type * as AST from '../../ast';
import { TokenType, type Token } from '../../lexer';
import type { ComparisonOp, PCLError, Span } from '../../types';
import { ErrorCode } from '../../types';
import { MAX_CTES, MAX_JOINS, MAX_ROWS, TABLES } from './schema';

const AGGREGATES: ReadonlySet<string> = new Set([
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
]);
const RANKING: ReadonlySet<string> = new Set([
  'ROW_NUMBER',
  'RANK',
  'DENSE_RANK',
]);

/**
 * Words that end an item, a source or a condition. A source alias may not be
 * one of them, so `FROM personas WHERE …` never reads `WHERE` as an alias.
 */
const CLAUSE_WORDS: ReadonlySet<string> = new Set([
  'select',
  'from',
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'cross',
  'natural',
  'outer',
  'on',
  'using',
  'group',
  'having',
  'order',
  'limit',
  'offset',
  'union',
  'intersect',
  'except',
  'as',
  'and',
  'or',
  'not',
  'window',
]);

type Refused = readonly [message: string, suggestion: string];

/** Words refused where a JOIN could start. */
const REFUSED_JOINS: Readonly<Record<string, Refused>> = {
  right: [
    'RIGHT JOIN is not supported',
    'Swap the two tables and write LEFT JOIN',
  ],
  full: [
    'FULL JOIN is not supported',
    'Write [INNER | LEFT] JOIN … ON a.x == b.y along a declared relation',
  ],
  cross: [
    'CROSS JOIN is not supported',
    'Write [INNER | LEFT] JOIN … ON a.x == b.y along a declared relation',
  ],
  natural: [
    'NATURAL JOIN is not supported',
    'Write [INNER | LEFT] JOIN … ON a.x == b.y along a declared relation',
  ],
};

/** Words refused after a SELECT's last clause. */
const REFUSED_AFTER_SELECT: Readonly<Record<string, Refused>> = {
  union: [
    'UNION is not supported',
    'Combine the rows with a JOIN, or filter one table with OR',
  ],
  intersect: [
    'INTERSECT is not supported',
    'Combine the rows with a JOIN, or filter one table with OR',
  ],
  except: [
    'EXCEPT is not supported',
    'Filter the rows out with WHERE, or with NOT IN [..]',
  ],
};

/** Words refused where a comparison operator is expected. */
const REFUSED_OPERATORS: Readonly<Record<string, Refused>> = {
  like: [
    'LIKE is not supported',
    'matches tests a case-insensitive substring: intent matches "review"',
  ],
  between: [
    'BETWEEN is not supported',
    'Write both bounds: tokens >= 10 AND tokens <= 20',
  ],
};

/** Words refused inside `OVER (…)` after its ORDER BY. */
const REFUSED_FRAMES: ReadonlySet<string> = new Set([
  'rows',
  'range',
  'groups',
]);

const OPERATORS: Partial<Record<TokenType, ComparisonOp>> = {
  [TokenType.EQ_EQ]: '==',
  [TokenType.EQ_EQ_EQ]: '==',
  // SQL writes equality with one `=`; a query is the one place an operator
  // pastes SQL, and there is no assignment here for `=` to be confused with.
  [TokenType.EQ]: '==',
  [TokenType.BANG_EQ]: '!=',
  [TokenType.BANG_EQ_EQ]: '!=',
  [TokenType.LT]: '<',
  [TokenType.LT_EQ]: '<=',
  [TokenType.GT]: '>',
  [TokenType.GT_EQ]: '>=',
};

const EQUALITY: ReadonlySet<TokenType> = new Set([
  TokenType.EQ_EQ,
  TokenType.EQ,
  TokenType.EQ_EQ_EQ,
]);

const CLAUSE_ORDER =
  'Clauses come in this order: WITH, SELECT, FROM, JOIN, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT, OFFSET';

export interface PQLParseResult {
  readonly statement: AST.PQLStatement | null;
  /** Index of the first token after the query. */
  readonly next: number;
  readonly errors: readonly PCLError[];
}

/** Reads one PQL query starting at `start`, which must be `SELECT` or `WITH`. */
export function parsePQL(
  tokens: readonly Token[],
  start: number
): PQLParseResult {
  const parser = new PQLParser(tokens, start);
  try {
    const statement = parser.statement();
    return { statement, next: parser.position, errors: [] };
  } catch (error) {
    if (!(error instanceof ParseRefusal)) throw error;
    return { statement: null, next: parser.position, errors: [error.error] };
  }
}

class ParseRefusal extends Error {
  constructor(readonly error: PCLError) {
    super(error.message);
  }
}

class PQLParser {
  constructor(
    private readonly tokens: readonly Token[],
    public position: number
  ) {}

  statement(): AST.PQLStatement {
    const start = this.peek().span;
    const ctes = this.is('with') ? this.withList() : [];
    const select = this.select();
    if (!this.atEnd()) {
      this.fail(
        `Unexpected "${this.peek().value}" in the query`,
        this.peek().span,
        CLAUSE_ORDER
      );
    }
    return { kind: 'PQLStatement', ctes, select, span: this.spanFrom(start) };
  }

  // ── WITH ─────────────────────────────────────────────────────────────────

  private withList(): AST.PQLCommonTableExpression[] {
    this.advance();
    if (this.is('recursive')) {
      this.fail(
        'WITH RECURSIVE is refused: a recursive CTE runs until a fixpoint, so its cost cannot be known before it runs',
        this.peek().span,
        'Write each level as its own CTE, or JOIN the relation tables (team_members, persona_skills, persona_tags)'
      );
    }

    const ctes = this.list(() => this.cte());
    if (ctes.length > MAX_CTES) {
      this.fail(
        `A query declares at most ${MAX_CTES} CTEs`,
        ctes[MAX_CTES].span,
        'Fold two of them into one SELECT'
      );
    }
    if (!this.is('select')) {
      this.fail(
        'After WITH comes the SELECT that reads it',
        this.peek().span,
        'e.g. WITH busy AS (SELECT … ) SELECT * FROM busy'
      );
    }
    return ctes;
  }

  private cte(): AST.PQLCommonTableExpression {
    const start = this.peek().span;
    const name = this.identifier('WITH needs a name, e.g. WITH busy AS (…)');

    if (this.check(TokenType.LPAREN)) {
      this.fail(
        'A CTE column list is not supported',
        this.peek().span,
        `Name the columns inside its SELECT with AS: WITH ${name.name} AS (SELECT name AS who FROM personas)`
      );
    }
    this.expectWord(
      'as',
      `Expected AS after "${name.name}"`,
      `WITH ${name.name} AS (SELECT …)`
    );
    this.expect(TokenType.LPAREN, 'A CTE body is a SELECT in parentheses');
    if (this.is('with')) {
      this.fail(
        'WITH goes at the head of the query, not inside a CTE',
        this.peek().span,
        'Declare every CTE in the one WITH, separated by commas; a later one may read an earlier one'
      );
    }
    const select = this.select();
    this.expect(
      TokenType.RPAREN,
      `Expected ")" to close the CTE "${name.name}"`
    );

    return {
      kind: 'PQLCommonTableExpression',
      name,
      select,
      span: this.spanFrom(start),
    };
  }

  // ── SELECT ───────────────────────────────────────────────────────────────

  private select(): AST.PQLSelect {
    const start = this.peek().span;
    this.expectWord('select', 'A query starts with SELECT');
    if (this.is('distinct') || this.is('all')) {
      this.fail(
        `${this.peek().value.toUpperCase()} is not supported`,
        this.peek().span,
        'Write GROUP BY on the columns: SELECT tone FROM personas GROUP BY tone'
      );
    }

    const items = this.list(() => this.item());
    this.from();
    const from = this.source();
    const joins = this.joins();
    const where = this.clause('where', () => this.condition('WHERE'));
    const groupBy = this.byClause('group', 'GROUP', () =>
      this.columnRef('GROUP BY needs a column')
    );
    const having = this.clause('having', () => this.condition('HAVING'));
    const orderBy = this.byClause('order', 'ORDER', () => this.orderKey());
    const limit = this.clause('limit', () => this.bound('LIMIT'));
    const offset = this.clause('offset', () => this.bound('OFFSET'));
    this.refuseWord(REFUSED_AFTER_SELECT);

    const select: AST.PQLSelect = {
      kind: 'PQLSelect',
      items,
      from,
      joins,
      where,
      groupBy,
      having,
      orderBy,
      limit,
      offset,
      span: this.spanFrom(start),
    };
    this.refuseWindowWithGrouping(select);
    return select;
  }

  /** `FROM`, or the refusal that says what came instead. */
  private from(): void {
    if (this.is('from')) {
      this.advance();
      return;
    }
    const token = this.peek();
    const word = this.word();
    if (word !== null && !CLAUSE_WORDS.has(word.toLowerCase())) {
      this.fail(
        `Expected "," or FROM, found "${token.value}"`,
        token.span,
        `To name a column write AS: SELECT name AS ${token.value} FROM …`
      );
    }
    this.fail(
      'A query needs FROM',
      token.span,
      `e.g. SELECT * FROM personas — tables: ${[...TABLES.keys()].join(', ')}`
    );
  }

  /** A window computes over rows, grouping folds them: never in one SELECT. */
  private refuseWindowWithGrouping(select: AST.PQLSelect): void {
    const kinds = select.items.map((item) =>
      item.kind === 'PQLSelectExpression' ? item.expression.kind : item.kind
    );
    const window = select.items[kinds.indexOf('PQLWindow')];
    const grouping =
      select.groupBy.length > 0 ||
      select.having !== null ||
      kinds.includes('PQLAggregate');
    if (window !== undefined && grouping) {
      this.fail(
        'A window function and grouping cannot share one SELECT',
        window.span,
        'Group in a CTE, then window over it: WITH t AS (SELECT tone, COUNT(*) AS n FROM personas GROUP BY tone) SELECT tone, RANK() OVER (ORDER BY n DESC) AS place FROM t'
      );
    }
  }

  private item(): AST.PQLSelectItem {
    const start = this.peek().span;
    if (this.match(TokenType.STAR)) {
      return { kind: 'PQLStar', qualifier: null, span: start };
    }
    if (
      this.typeAhead(1) === TokenType.DOT &&
      this.typeAhead(2) === TokenType.STAR
    ) {
      const qualifier = this.identifier(
        'Expected a table or an alias before .*'
      );
      this.advance(); // .
      this.advance(); // *
      return { kind: 'PQLStar', qualifier, span: this.spanFrom(start) };
    }

    const expression =
      this.typeAhead(1) === TokenType.LPAREN
        ? this.call()
        : this.columnRef('SELECT needs a column, a function, or *');
    const alias = this.clause('as', () => this.identifier('AS needs a name'));
    return {
      kind: 'PQLSelectExpression',
      expression,
      alias,
      span: this.spanFrom(start),
    };
  }

  /** `COUNT(*)`, `SUM(tokens)`, `RANK() OVER (…)`, `SUM(x) OVER (…)`. */
  private call(): AST.PQLAggregate | AST.PQLWindow {
    const start = this.peek().span;
    const nameToken = this.advance();
    const fn = nameToken.value.toUpperCase();
    this.advance(); // (

    if (RANKING.has(fn)) return this.ranking(fn as AST.PQLWindow['fn'], start);
    if (!AGGREGATES.has(fn)) {
      this.fail(
        `Unknown function "${nameToken.value}"`,
        nameToken.span,
        'Aggregates: COUNT, SUM, AVG, MIN, MAX. Window functions: ROW_NUMBER, RANK, DENSE_RANK, and the aggregates with OVER (…)'
      );
    }

    const aggregate = fn as AST.PQLAggregateFunction;
    const argument = this.aggregateArgument(aggregate);
    this.expect(TokenType.RPAREN, `${fn} takes one argument; expected ")"`);
    if (this.is('over')) return this.over(aggregate, argument, start);
    return {
      kind: 'PQLAggregate',
      fn: aggregate,
      argument,
      span: this.spanFrom(start),
    };
  }

  private ranking(fn: AST.PQLWindow['fn'], start: Span): AST.PQLWindow {
    this.expect(TokenType.RPAREN, `${fn}() takes no argument`);
    if (!this.is('over')) {
      this.fail(
        `${fn}() needs OVER (…)`,
        this.peek().span,
        `e.g. ${fn}() OVER (PARTITION BY tone ORDER BY tokens DESC)`
      );
    }
    return this.over(fn, null, start);
  }

  /** `*` for COUNT, a column for every aggregate; null stands for `*`. */
  private aggregateArgument(
    fn: AST.PQLAggregateFunction
  ): AST.PQLColumnRef | null {
    if (this.check(TokenType.STAR)) {
      if (fn !== 'COUNT') {
        this.fail(
          `Only COUNT takes *; ${fn} takes a column`,
          this.peek().span,
          `e.g. ${fn}(tokens)`
        );
      }
      this.advance();
      return null;
    }
    if (this.is('distinct')) {
      this.fail(
        `${fn}(DISTINCT …) is not supported`,
        this.peek().span,
        'Group first in a CTE, then count the groups: WITH t AS (SELECT tone FROM personas GROUP BY tone) SELECT COUNT(*) FROM t'
      );
    }
    return this.columnRef(`${fn} needs a column`);
  }

  private over(
    fn: AST.PQLWindow['fn'],
    argument: AST.PQLColumnRef | null,
    start: Span
  ): AST.PQLWindow {
    this.advance(); // OVER
    this.expect(
      TokenType.LPAREN,
      'OVER takes its window in parentheses; a named window is not supported',
      'e.g. OVER (PARTITION BY tone ORDER BY tokens)'
    );
    const partitionBy = this.byClause('partition', 'PARTITION', () =>
      this.columnRef('PARTITION BY needs a column')
    );
    const orderBy = this.byClause('order', 'ORDER', () => this.orderKey());
    if (REFUSED_FRAMES.has(this.word()?.toLowerCase() ?? '')) {
      this.fail(
        'A window frame is not supported',
        this.peek().span,
        'With ORDER BY the frame is fixed: from the first row of the partition to the current row and its ties. Without ORDER BY it is the whole partition'
      );
    }
    this.expect(
      TokenType.RPAREN,
      'Expected ")" to close OVER (…)',
      'A window holds PARTITION BY and ORDER BY, in that order'
    );
    return {
      kind: 'PQLWindow',
      fn,
      argument,
      partitionBy,
      orderBy,
      span: this.spanFrom(start),
    };
  }

  // ── FROM and JOIN ────────────────────────────────────────────────────────

  private source(): AST.PQLSource {
    const start = this.peek().span;
    if (this.check(TokenType.LPAREN)) this.subqueryRefused();
    const name = this.identifier(
      `Expected a table — one of: ${[...TABLES.keys()].join(', ')}, or a CTE`
    );

    let alias: AST.Identifier | null = null;
    if (this.is('as')) {
      this.advance();
      alias = this.identifier('AS needs a name');
    } else if (!CLAUSE_WORDS.has(this.word()?.toLowerCase() ?? 'as')) {
      alias = this.identifier('Expected an alias');
    }
    return { kind: 'PQLSource', name, alias, span: this.spanFrom(start) };
  }

  private joins(): AST.PQLJoin[] {
    const joins: AST.PQLJoin[] = [];
    for (let type = this.joinType(); type !== null; type = this.joinType()) {
      const join = this.join(type);
      joins.push(join);
      if (joins.length > MAX_JOINS) {
        this.fail(
          `A SELECT chains at most ${MAX_JOINS} JOINs`,
          join.span,
          'Split the query with WITH'
        );
      }
    }
    return joins;
  }

  /** The join keyword run, consumed; null when no JOIN follows. */
  private joinType(): 'inner' | 'left' | null {
    this.refuseWord(REFUSED_JOINS);
    const word = this.word()?.toLowerCase();
    if (word === 'join') {
      this.advance();
      return 'inner';
    }
    if (word !== 'inner' && word !== 'left') return null;
    this.advance();
    if (word === 'left' && this.is('outer')) this.advance();
    this.expectWord('join', 'Expected JOIN');
    return word;
  }

  private join(type: 'inner' | 'left'): AST.PQLJoin {
    const start = this.peek().span;
    const source = this.source();
    if (this.is('using')) {
      this.fail(
        'JOIN … USING is not supported',
        this.peek().span,
        'Write the equality: JOIN team_members m ON m.persona == p.name'
      );
    }
    this.expectWord(
      'on',
      'A JOIN needs ON',
      'e.g. JOIN team_members m ON m.persona == p.name'
    );

    const left = this.columnRef('ON needs a column');
    if (!EQUALITY.has(this.peek().type)) {
      this.fail(
        'A JOIN matches on equality only',
        this.peek().span,
        'Write ON a.x == b.y, and filter the rest in WHERE'
      );
    }
    this.advance();
    const right = this.columnRef('ON compares two columns');
    if (this.is('and') || this.is('or')) {
      this.fail(
        'A JOIN condition is one equality',
        this.peek().span,
        'Filter the rest in WHERE'
      );
    }
    return {
      kind: 'PQLJoin',
      type,
      source,
      left,
      right,
      span: this.spanFrom(start),
    };
  }

  // ── conditions ───────────────────────────────────────────────────────────

  /** `OR` binds looser than `AND`, which binds looser than `NOT`. */
  private condition(clause: Clause): AST.PQLCondition {
    return this.logical('or', 'OR', () =>
      this.logical('and', 'AND', () => this.negation(clause))
    );
  }

  private logical(
    word: string,
    op: 'AND' | 'OR',
    operand: () => AST.PQLCondition
  ): AST.PQLCondition {
    const start = this.peek().span;
    let left = operand();
    while (this.is(word)) {
      this.advance();
      left = {
        kind: 'PQLLogical',
        op,
        left,
        right: operand(),
        span: this.spanFrom(start),
      };
    }
    return left;
  }

  private negation(clause: Clause): AST.PQLCondition {
    const start = this.peek().span;
    if (this.is('not')) {
      this.advance();
      return {
        kind: 'PQLNot',
        operand: this.negation(clause),
        span: this.spanFrom(start),
      };
    }
    if (!this.check(TokenType.LPAREN)) return this.comparison(clause);

    if (this.isAhead(1, 'select')) this.subqueryRefused();
    this.advance();
    const inner = this.condition(clause);
    this.expect(TokenType.RPAREN, 'Expected ")"');
    return inner;
  }

  private comparison(clause: Clause): AST.PQLComparison | AST.PQLNot {
    const start = this.peek().span;
    const left =
      this.typeAhead(1) === TokenType.LPAREN
        ? this.conditionCall(clause)
        : this.columnRef(`${clause} needs a column`);

    if (this.is('is')) return this.nullTest(left, start);

    // `x NOT IN [...]`, `x NOT MATCHES "…"`
    const negated = this.is('not');
    if (negated) {
      this.advance();
      if (!this.is('in') && !this.is('matches')) {
        this.fail(
          'NOT here is followed by IN or MATCHES',
          this.peek().span,
          'Put NOT before the whole condition: NOT (tone == "formal")'
        );
      }
    }

    const op = this.operator(clause);
    const right = this.value(op === 'in');
    const comparison: AST.PQLComparison = {
      kind: 'PQLComparison',
      left,
      op,
      right,
      span: this.spanFrom(start),
    };
    return negated
      ? { kind: 'PQLNot', operand: comparison, span: comparison.span }
      : comparison;
  }

  /** An aggregate filters groups in HAVING; nothing else calls in a condition. */
  private conditionCall(clause: Clause): AST.PQLAggregate {
    const call = this.call();
    if (call.kind === 'PQLWindow') {
      this.fail(
        `A window function cannot filter rows in ${clause}`,
        call.span,
        'Compute it in a CTE and filter the CTE: WITH r AS (SELECT name, RANK() OVER (ORDER BY tokens DESC) AS place FROM personas) SELECT * FROM r WHERE place <= 3'
      );
    }
    if (clause === 'WHERE') {
      this.fail(
        'An aggregate cannot filter rows in WHERE: rows are filtered before they are grouped',
        call.span,
        'Filter groups with HAVING: … GROUP BY tone HAVING COUNT(*) > 1'
      );
    }
    return call;
  }

  /** `x IS NULL` / `x IS NOT NULL`, read as `== null` / `!= null`. */
  private nullTest(
    left: AST.PQLComparison['left'],
    start: Span
  ): AST.PQLComparison {
    this.advance(); // IS
    const negated = this.is('not');
    if (negated) this.advance();
    if (!this.is('null')) {
      this.fail(
        'IS is followed by NULL or NOT NULL',
        this.peek().span,
        'Compare a value with ==: active == true'
      );
    }
    const token = this.advance();
    return {
      kind: 'PQLComparison',
      left,
      op: negated ? '!=' : '==',
      right: { kind: 'NullLiteral', span: token.span },
      span: this.spanFrom(start),
    };
  }

  private operator(clause: Clause): ComparisonOp {
    this.refuseWord(REFUSED_OPERATORS);
    const word = this.word()?.toLowerCase();
    if (word === 'in' || word === 'matches') {
      this.advance();
      return word;
    }
    // `<>` lexes as `<` then `>`.
    if (this.check(TokenType.LT) && this.typeAhead(1) === TokenType.GT) {
      this.advance();
      this.advance();
      return '!=';
    }
    const operator = OPERATORS[this.peek().type];
    if (operator === undefined) {
      this.fail(
        `${clause} needs a comparison`,
        this.peek().span,
        'One of: ==, !=, <, <=, >, >=, in [..], matches, IS [NOT] NULL'
      );
    }
    this.advance();
    return operator;
  }

  /**
   * The right side of a comparison: a literal, a list after `IN`, or a column.
   *
   * A bare word is a **column**, as in SQL; text is quoted. `true`, `false`
   * and `null` are the only bare literals, in any case. There is no reading in
   * which one spelling could be either: `tone == formal` compares two columns,
   * `tone == "formal"` compares with text.
   */
  private value(list: boolean): AST.Expression | AST.PQLColumnRef {
    const token = this.peek();
    const isList =
      token.type === TokenType.LBRACKET || token.type === TokenType.LPAREN;
    if (list !== isList) {
      this.fail(
        list ? 'IN takes a list' : 'A list is compared with IN',
        token.span,
        'e.g. tone in ["formal", "friendly"]'
      );
    }
    if (isList) return this.listLiteral();
    const keyword = this.keywordLiteral();
    if (keyword !== null) return keyword;
    if (this.word() !== null) {
      return this.columnRef('Expected a column or a value');
    }
    return this.literal();
  }

  /** `[a, b]` or `(a, b)`: literals only, a bare word inside is refused. */
  private listLiteral(): AST.ArrayExpression {
    const open = this.peek();
    if (open.type === TokenType.LPAREN && this.isAhead(1, 'select')) {
      this.subqueryRefused();
    }
    const close =
      open.type === TokenType.LBRACKET ? TokenType.RBRACKET : TokenType.RPAREN;
    this.advance();
    const elements = this.check(close)
      ? []
      : this.list(() => this.keywordLiteral() ?? this.literal());
    this.expect(
      close,
      `Expected "${close === TokenType.RBRACKET ? ']' : ')'}" to close the list`
    );
    return {
      kind: 'ArrayExpression',
      elements,
      span: this.spanFrom(open.span),
    };
  }

  /** A quoted string or a number; a bare word here is refused. */
  private literal(): AST.Expression {
    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      return {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    }
    if (token.type === TokenType.MINUS || isNumber(token)) {
      return this.numberLiteral();
    }
    return this.fail(
      this.word() === null
        ? 'Expected a value'
        : `A list holds values, and "${token.value}" is a bare word`,
      token.span,
      `Quote text: "${token.value}"`
    );
  }

  /** `3`, `1.5`, `-1`. */
  private numberLiteral(): AST.NumberLiteral {
    const start = this.peek().span;
    const negative = this.match(TokenType.MINUS);
    const token = this.peek();
    if (!isNumber(token)) this.fail('Expected a number after "-"', start);
    this.advance();
    const raw = negative ? `-${token.value}` : token.value;
    return {
      kind: 'NumberLiteral',
      value: Number(raw),
      raw,
      span: this.spanFrom(start),
    };
  }

  /** `true`, `false`, `null` in any case, as in SQL; null when not one. */
  private keywordLiteral(): AST.Expression | null {
    const token = this.peek();
    const lowered = this.word()?.toLowerCase();
    if (lowered === 'true' || lowered === 'false') {
      this.advance();
      return {
        kind: 'BooleanLiteral',
        value: lowered === 'true',
        span: token.span,
      };
    }
    if (lowered !== 'null') return null;
    this.advance();
    return { kind: 'NullLiteral', span: token.span };
  }

  // ── ORDER BY, LIMIT, OFFSET ──────────────────────────────────────────────

  private orderKey(): AST.PQLOrderBy {
    const start = this.peek().span;
    if (isNumber(this.peek())) {
      this.fail(
        'ORDER BY takes a column name, not a position',
        this.peek().span,
        'Name the column, or give it an alias with AS and order by that'
      );
    }
    if (this.typeAhead(1) === TokenType.LPAREN) {
      this.fail(
        'ORDER BY takes a column name, not a function',
        this.peek().span,
        'Name the function with AS in SELECT and order by that name: SELECT COUNT(*) AS n … ORDER BY n DESC'
      );
    }
    const key = this.columnRef('ORDER BY needs a column');
    const direction =
      this.is('asc') || this.is('desc')
        ? (this.advance().value.toUpperCase() as 'ASC' | 'DESC')
        : 'ASC';
    if (this.is('nulls')) {
      this.fail(
        'NULLS FIRST / NULLS LAST is not supported',
        this.peek().span,
        'The placement is fixed: ascending puts nulls last, descending puts them first'
      );
    }
    return { kind: 'PQLOrderBy', key, direction, span: this.spanFrom(start) };
  }

  /** The number after `LIMIT` or `OFFSET`; a LIMIT above the cap is refused. */
  private bound(keyword: 'LIMIT' | 'OFFSET'): AST.NumberLiteral {
    const token = this.peek();
    if (token.type !== TokenType.NUMBER_INT) {
      this.fail(`${keyword} needs a whole number`, token.span);
    }
    this.advance();
    const value = Number(token.value);
    if (keyword === 'LIMIT' && value > MAX_ROWS) {
      this.fail(
        `LIMIT ${token.value} is above the ${MAX_ROWS}-row cap`,
        token.span,
        `A query returns at most ${MAX_ROWS} rows; page with LIMIT ${MAX_ROWS} OFFSET ${MAX_ROWS}, …`
      );
    }
    return { kind: 'NumberLiteral', value, raw: token.value, span: token.span };
  }

  // ── combinators ──────────────────────────────────────────────────────────

  /** `parse` when the clause word is present (consumed), else null. */
  private clause<T>(word: string, parse: () => T): T | null {
    if (!this.is(word)) return null;
    this.advance();
    return parse();
  }

  /** `HEAD BY a, b, …` when `word` is present, else an empty list. */
  private byClause<T>(word: string, head: string, element: () => T): T[] {
    if (!this.is(word)) return [];
    this.advance();
    this.expectWord('by', `${head} needs BY`);
    return this.list(element);
  }

  /** One or more `element`, separated by commas. */
  private list<T>(element: () => T): T[] {
    const elements = [element()];
    while (this.match(TokenType.COMMA)) elements.push(element());
    return elements;
  }

  // ── primitives ───────────────────────────────────────────────────────────

  private columnRef(message: string): AST.PQLColumnRef {
    const start = this.peek().span;
    const first = this.identifier(message);
    if (
      !this.check(TokenType.DOT) ||
      wordOf(this.tokens[this.position + 1]) === null
    ) {
      return {
        kind: 'PQLColumnRef',
        qualifier: null,
        column: first,
        span: first.span,
      };
    }
    this.advance();
    const column = this.identifier(message);
    return {
      kind: 'PQLColumnRef',
      qualifier: first,
      column,
      span: this.spanFrom(start),
    };
  }

  private identifier(message: string): AST.Identifier {
    const token = this.peek();
    const word = this.word();
    if (word === null) this.fail(message, token.span);
    this.advance();
    return { kind: 'Identifier', name: word, span: token.span };
  }

  /** Refuses the current word when `refused` names it. */
  private refuseWord(refused: Readonly<Record<string, Refused>>): void {
    const word = this.word()?.toLowerCase();
    if (word !== undefined && Object.hasOwn(refused, word)) {
      const [message, suggestion] = refused[word];
      this.fail(message, this.peek().span, suggestion);
    }
  }

  private subqueryRefused(): never {
    return this.fail(
      'A sub-query is not supported',
      this.peek().span,
      'Name it with WITH and read it by name: WITH busy AS (SELECT …) SELECT … FROM busy'
    );
  }

  private expect(type: TokenType, message: string, suggestion?: string): void {
    if (!this.match(type)) this.fail(message, this.peek().span, suggestion);
  }

  private expectWord(word: string, message: string, suggestion?: string): void {
    if (!this.is(word)) this.fail(message, this.peek().span, suggestion);
    this.advance();
  }

  private atEnd(): boolean {
    const type = this.peek().type;
    return (
      type === TokenType.EOF ||
      type === TokenType.NEWLINE ||
      type === TokenType.SEMICOLON
    );
  }

  /** The current token read as a bare word. */
  private word(): string | null {
    return wordOf(this.peek());
  }

  /** Case-insensitive keyword test on the current token. */
  private is(keyword: string): boolean {
    return this.word()?.toLowerCase() === keyword;
  }

  private isAhead(offset: number, keyword: string): boolean {
    return (
      wordOf(this.tokens[this.position + offset])?.toLowerCase() === keyword
    );
  }

  private typeAhead(offset: number): TokenType | undefined {
    return this.tokens[this.position + offset]?.type;
  }

  private peek(): Token {
    return this.tokens[Math.min(this.position, this.tokens.length - 1)];
  }

  private advance(): Token {
    const token = this.peek();
    if (this.position < this.tokens.length - 1) this.position++;
    return token;
  }

  private check(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private match(type: TokenType): boolean {
    if (!this.check(type)) return false;
    this.advance();
    return true;
  }

  private spanFrom(start: Span): Span {
    const end = this.tokens[Math.max(0, this.position - 1)]?.span ?? start;
    return {
      start: start.start,
      end: end.end,
      ...(start.source ? { source: start.source } : {}),
    };
  }

  /** Refuses the query: the descent unwinds to {@link parsePQL}. */
  private fail(message: string, span: Span, suggestion?: string): never {
    throw new ParseRefusal({
      code: ErrorCode.PARSE_INVALID_COMMAND,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  }
}

type Clause = 'WHERE' | 'HAVING';

function isNumber(token: Token): boolean {
  return (
    token.type === TokenType.NUMBER_INT || token.type === TokenType.NUMBER_FLOAT
  );
}

/**
 * A token read as a bare word, the way the command parser reads one: many PQL
 * words (`from`, `with`, `as`) are lexer keywords, and `null`/`true` are words
 * too.
 */
function wordOf(token: Token | undefined): string | null {
  if (
    token !== undefined &&
    (token.type === TokenType.IDENTIFIER ||
      token.type === TokenType.KEYWORD ||
      token.type === TokenType.PERSONA_ID ||
      token.type === TokenType.BOOLEAN ||
      token.type === TokenType.NULL)
  ) {
    return token.value;
  }
  return null;
}
