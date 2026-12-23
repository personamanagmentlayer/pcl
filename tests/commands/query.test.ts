/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL, the query family (ADR-007, ADR-036)
 *
 * A query language inside a command language is only safe because it is
 * bounded and closed: a static schema, joins along declared relations only, a
 * worst-case row count decided before evaluation, a hard cap on what a query
 * returns, and every construct PQL does not carry refused by name. These tests
 * hold those properties as tightly as they hold the results — refusals first,
 * each asserting where it points.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { vi } from 'vitest';
import { MAX_ROWS, MAX_WORKING_ROWS, parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { RegistryManager } from '../../src/registry/manager';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { ArtifactType } from '../../src/registry/interfaces';
import { renderStatement } from '../../src/commands/pql/render';
import { TABLES } from '../../src/commands/pql/schema';
import { CommandSession } from '../../src/commands/session';
import * as AST from '../../src/ast';
import { parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Auditor {
  intent: "review a diff"
  tone: formal
  skills { "review", "security" }
  tags: ["core"]
}
persona Critic {
  intent: "argue the other side"
  tone: critical
  skills { "review" }
}
persona Writer { intent: "draft" tone: friendly }

team Review { members: [Auditor, Critic] merge: consensus }
team Solo { members: [Writer] merge: consensus }
team Trio { members: [Auditor, Critic, Writer] merge: consensus }
team Pair { members: [Critic, Writer] merge: consensus }

workflow Pipeline { steps: Auditor -> Critic }
`;

function build(
  source = PROGRAM,
  options: Record<string, unknown> = {},
  provider: unknown = new ScriptedProvider({
    script: { '*': Array.from({ length: 30 }, () => ({ content: 'ok' })) },
  })
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({ maxPersonas: 1000, ...options });
  runtime.setDefaultProvider(provider as never);
  runtime.load(parsed.value.program);
  return runtime;
}

type Runtime = ReturnType<typeof build>;

async function run(runtime: Runtime, line: string) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

const rows = (result: { data?: Readonly<Record<string, unknown>> }) =>
  (result.data?.rows ?? []) as Record<string, unknown>[];

const column = (
  result: { data?: Readonly<Record<string, unknown>> },
  name: string
) => rows(result).map((row) => row[name]);

/** A provider that holds every call until released: a run stays in flight. */
function gatedProvider() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = {
    name: 'gated',
    async generateResponse() {
      await gate;
      return { content: 'ok', finishReason: 'stop' as const };
    },
    capabilities: () => ({ streaming: false }),
  };
  return { provider, release: () => release() };
}

/** The query AST a line parses to. */
function query(line: string): AST.PQLStatement {
  const result = parseCommand(line);
  if (!result.ok) {
    throw new Error(result.error.map((e) => e.message).join('; '));
  }
  return (result.value.command as AST.QueryCommand).query!;
}

/** The single diagnostic a line is refused with. */
function refusal(line: string) {
  const result = parseCommand(line);
  expect(result.ok, line).toBe(false);
  if (result.ok) throw new Error('parsed');
  expect(result.error).toHaveLength(1);
  return result.error[0];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSING
// ═══════════════════════════════════════════════════════════════════════════════

describe('PQL parses into the AST the language declares', () => {
  it('reads every clause of a SELECT', () => {
    const statement = query(
      'SELECT p.name, COUNT(*) AS n FROM personas p LEFT JOIN team_members m ON m.persona == p.name ' +
        'WHERE p.active == true AND p.tone != "formal" GROUP BY p.name HAVING COUNT(*) > 1 ' +
        'ORDER BY n DESC, p.name LIMIT 10 OFFSET 2'
    );
    const select = statement.select;

    expect(statement.ctes).toEqual([]);
    expect(select.items).toHaveLength(2);
    expect(select.from.name.name).toBe('personas');
    expect(select.from.alias?.name).toBe('p');
    expect(select.joins[0].type).toBe('left');
    expect(select.joins[0].left.qualifier?.name).toBe('m');
    expect(select.where?.kind).toBe('PQLLogical');
    expect(select.groupBy.map((c) => c.column.name)).toEqual(['name']);
    expect(select.having?.kind).toBe('PQLComparison');
    expect(select.orderBy.map((o) => o.direction)).toEqual(['DESC', 'ASC']);
    expect(select.limit?.value).toBe(10);
    expect(select.offset?.value).toBe(2);
  });

  it('reads a WITH list, a window and an aggregate', () => {
    const statement = query(
      'WITH a AS (SELECT name FROM personas), b AS (SELECT name FROM a) ' +
        'SELECT name, RANK() OVER (PARTITION BY name ORDER BY name DESC) AS r FROM b'
    );
    expect(statement.ctes.map((c) => c.name.name)).toEqual(['a', 'b']);
    const window = (statement.select.items[1] as AST.PQLSelectExpression)
      .expression as AST.PQLWindow;
    expect(window.kind).toBe('PQLWindow');
    expect(window.fn).toBe('RANK');
    expect(window.partitionBy).toHaveLength(1);
    expect(window.orderBy[0].direction).toBe('DESC');
  });

  it('binds AND tighter than OR, and honours parentheses', () => {
    const flat = query(
      'select name from personas where a == 1 or b == 2 and c == 3'
    ).select.where as AST.PQLLogical;
    expect(flat.op).toBe('OR');
    expect((flat.right as AST.PQLLogical).op).toBe('AND');

    const grouped = query(
      'select name from personas where (a == 1 or b == 2) and c == 3'
    ).select.where as AST.PQLLogical;
    expect(grouped.op).toBe('AND');
    expect((grouped.left as AST.PQLLogical).op).toBe('OR');
  });

  it('reads IS NULL, NOT IN, <> and SQL equality', () => {
    const where = query(
      'select name from personas where language is null and model is not null and tone not in ["formal"] and tier <> "fast" and name = "Critic"'
    ).select.where!;
    const text = renderStatement({
      kind: 'PQLStatement',
      ctes: [],
      select: { ...query('select name from personas').select, where },
      span: where.span,
    });
    expect(text).toContain('language IS NULL');
    expect(text).toContain('model IS NOT NULL');
    expect(text).toContain('NOT tone in ["formal"]');
    expect(text).toContain('tier != "fast"');
    expect(text).toContain('name == "Critic"');
  });

  it('accepts the prefixes, any case, and WITH without the family word', () => {
    for (const line of [
      'select * from teams',
      'SELECT * FROM teams',
      '/persona select * from teams',
      '/persona query select * from teams',
      'with t as (select name from teams) select * from t',
      '/persona query with t as (select name from teams) select * from t',
    ]) {
      expect(parseCommand(line).ok, line).toBe(true);
    }
  });

  it('prints a query it re-reads to the same text (fixed point)', () => {
    for (const line of [
      'SELECT * FROM personas',
      'select p.name AS who, m.team from personas p join team_members m on m.persona == p.name where not (p.tone == "formal" or p.active == false) order by who desc limit 5 offset 1',
      'with t as (select team, count(*) as n from team_members group by team having n > 1) select t.team, rank() over (order by t.n desc) as r from t',
      'select name, sum(tokens) over (partition by tone order by name) as s, count(*) over () as c from personas where intent matches "x" and tokens >= -1 and tier is not null',
    ]) {
      const once = renderStatement(query(line));
      expect(renderStatement(query(once)), line).toBe(once);
    }
  });
});

describe('PQL refuses, by name, what it does not carry', () => {
  // [line, message fragment, the text the diagnostic must point at]
  const cases: [string, string, string][] = [
    [
      'with recursive t as (select name from personas) select * from t',
      'WITH RECURSIVE is refused',
      'recursive',
    ],
    ['select * from (select name from personas)', 'sub-query', '('],
    [
      'select name from personas where name in (select name from teams)',
      'sub-query',
      '(select',
    ],
    ['select name from personas where (select 1)', 'sub-query', '(select'],
    [
      'select distinct tone from personas',
      'DISTINCT is not supported',
      'distinct',
    ],
    [
      'select * from personas right join teams on teams.primary == personas.name',
      'RIGHT JOIN',
      'right',
    ],
    [
      'select * from personas full join teams on teams.primary == personas.name',
      'FULL JOIN',
      'full',
    ],
    ['select * from personas cross join teams', 'CROSS JOIN', 'cross'],
    [
      'select * from personas p join team_members m using persona',
      'USING',
      'using',
    ],
    ['select * from personas p join team_members m', 'A JOIN needs ON', ''],
    [
      'select * from personas p join team_members m on m.position < p.tokens',
      'equality only',
      '<',
    ],
    [
      'select * from personas p join team_members m on m.persona == p.name and m.position == 1',
      'one equality',
      'and',
    ],
    [
      'select name from personas union select name from teams',
      'UNION is not supported',
      'union',
    ],
    [
      'select name from personas where intent like "x"',
      'LIKE is not supported',
      'like',
    ],
    [
      'select name from personas where tokens between 1 and 2',
      'BETWEEN is not supported',
      'between',
    ],
    [
      'select name, sum(tokens) over (order by name rows between 1 preceding and current row) from personas',
      'window frame',
      'rows',
    ],
    ['select name, rank() over w from personas', 'named window', 'w'],
    ['select name, row_number() from personas', 'needs OVER', 'from'],
    [
      'select name, rank(name) over () from personas',
      'takes no argument',
      'name)',
    ],
    ['select sum(*) from personas', 'Only COUNT takes *', '*'],
    ['select count(distinct tone) from personas', 'DISTINCT', 'distinct'],
    [
      'select median(tokens) from personas',
      'Unknown function "median"',
      'median',
    ],
    [
      'select name from personas where count(*) > 1',
      'cannot filter rows in WHERE',
      'count',
    ],
    [
      'select name from personas where rank() over () > 1',
      'window function cannot filter',
      'rank',
    ],
    [
      'select tone, count(*), rank() over () from personas group by tone',
      'cannot share one SELECT',
      'rank',
    ],
    ['select name from personas order by 1', 'not a position', '1'],
    ['select name from personas order by count(*)', 'not a function', 'count'],
    [
      'select name from personas order by name nulls last',
      'NULLS FIRST',
      'nulls',
    ],
    [
      `select name from personas limit ${MAX_ROWS + 1}`,
      `above the ${MAX_ROWS}-row cap`,
      String(MAX_ROWS + 1),
    ],
    ['select name from personas limit many', 'whole number', 'many'],
    ['select name tone from personas', 'Expected "," or FROM', 'tone'],
    ['select name', 'A query needs FROM', ''],
    [
      'with t (who) as (select name from personas) select * from t',
      'column list',
      '(',
    ],
    [
      'with t as (with u as (select name from personas) select * from u) select * from t',
      'head of the query',
      'with u',
    ],
    [
      'with t as (select name from personas)',
      'After WITH comes the SELECT',
      '',
    ],
    [
      'select name from personas limit 1 where tone == "formal"',
      'Unexpected "where"',
      'where',
    ],
    [
      'select name from personas where language is "fr"',
      'IS is followed by NULL',
      '"fr"',
    ],
    [
      'select name from personas where tone in [formal, "friendly"]',
      'A list holds values, and "formal" is a bare word',
      'formal',
    ],
    ['select name from personas where tone == +', 'Expected a value', '+'],
    [
      'select name from personas where tone in formal',
      'IN takes a list',
      'formal',
    ],
    [
      'select name from personas where tone == ["formal"]',
      'compared with IN',
      '[',
    ],
    [
      'select name from personas where tone not == "formal"',
      'followed by IN or MATCHES',
      '==',
    ],
    [
      'query run idle select * from personas',
      '"query run" takes no query',
      'select',
    ],
    [
      'query list select * from personas',
      '"query list" takes no query',
      'select',
    ],
    ['query explain idle select * from personas', 'not both', 'select'],
    ['query list idle', '"query list" takes no name', 'idle'],
    [
      `with ${Array.from({ length: 9 }, (_, i) => `c${i} as (select name from personas)`).join(', ')} select * from c0`,
      'at most 8 CTEs',
      'c8',
    ],
    [
      `select * from personas p ${Array.from({ length: 5 }, (_, i) => `join team_members m${i} on m${i}.persona == p.name`).join(' ')}`,
      'at most 4 JOINs',
      'team_members m4',
    ],
  ];

  it.each(cases)('%s', (line, message, at) => {
    const error = refusal(line);
    expect(error.message).toContain(message);
    if (at !== '') {
      expect(line.slice(error.span!.start.offset)).toMatch(
        new RegExp(`^${at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
      );
    }
  });

  it('gives a fix with every refusal that has one', () => {
    for (const line of [
      'with recursive t as (select 1) select * from t',
      'select distinct tone from personas',
      'select * from personas right join teams on teams.primary == personas.name',
      'select name from personas where count(*) > 1',
      `select name from personas limit ${MAX_ROWS + 1}`,
    ]) {
      expect(refusal(line).message, line).toContain('Suggestion:');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ANALYSIS
// ═══════════════════════════════════════════════════════════════════════════════

describe('PQL resolves every name and type before reading a row', () => {
  const cases: [string, string, string][] = [
    ['select * from planets', 'Unknown table "planets"', 'personas, teams'],
    // `runs` is empty here: a typo must not hide behind an empty table.
    ['select colour from runs', 'Unknown column "colour"', 'workflow'],
    ['select x.name from personas p', 'Unknown table or alias "x"', 'p'],
    ['select p.colour from personas p', '"p" has no column "colour"', 'tone'],
    [
      'select name from personas p join team_members m on m.persona == p.name join teams t on t.name == m.team',
      '"name" is ambiguous',
      'p.name or t.name',
    ],
    [
      'select * from personas join personas on personas.name == personas.name',
      'already in this query',
      'alias',
    ],
    [
      'select name, tone as name from personas',
      'Two columns are named "name"',
      'AS',
    ],
    [
      'with personas as (select name from teams) select * from personas',
      'has the name of a table',
      'Rename',
    ],
    [
      'with t as (select name from personas), t as (select name from teams) select * from t',
      'declared twice',
      'own name',
    ],
    [
      'with t as (select name from t) select * from t',
      'reads itself',
      'recursive',
    ],
    [
      'with a as (select name from b), b as (select name from personas) select * from a',
      'declared after',
      'reorder',
    ],
    [
      'with a as (select name from personas) select name from teams',
      'is never read',
      'remove it',
    ],
    [
      'select * from personas group by tone',
      '* cannot be read from a grouped query',
      'aggregates',
    ],
    [
      'with t as (select * from personas p join team_members m on m.persona == p.name) select * from t',
      'names its columns',
      'alias.*',
    ],
    ['select name, count(*) from personas', 'must be in GROUP BY', 'MAX(name)'],
    ['select sum(tone) from personas', 'SUM adds numbers', 'COUNT'],
    ['select max(active) from personas', 'MAX orders numbers or text', 'true'],
    [
      'select name from personas where tokens == "3"',
      '"tokens" is a number, and "3" is a string',
      'without quotes',
    ],
    [
      'select name from personas where active == "true"',
      '"active" is a boolean',
      'true or false',
    ],
    [
      'select name from personas where tone == 3',
      '"tone" is a string, and 3 is a number',
      'Quote',
    ],
    ['select name from personas where active > false', 'has no order', '=='],
    [
      'select name from personas where tokens matches "1"',
      'matches tests text',
      '==',
    ],
    [
      'select name from personas where tokens < null',
      'Nothing is < null',
      'IS NULL',
    ],
    [
      'select name from personas where tone in ["formal", 3]',
      '3 is a number',
      'Quote',
    ],
    ['select name from personas where tone in [null]', 'not null', 'IS NULL'],
    [
      'select tone, count(*) from personas group by tone having tokens > 1',
      'HAVING reads GROUP BY columns',
      'WHERE',
    ],
    [
      'select tone, count(*) from personas group by tone order by name',
      'orders by a GROUP BY column',
      'AS',
    ],
    [
      'select * from personas p join teams t on t.name == p.name',
      'not a declared relation',
      'ON t.primary == p.name',
    ],
    [
      'select * from personas p join workflows w on w.name == p.name',
      'not a declared relation',
      'No declared relation reaches "workflows"',
    ],
    [
      'select * from personas p join team_members m on p.name == p.name',
      'ON must compare "m"',
      'earlier',
    ],
  ];

  it.each(cases)('%s', async (line, message, suggestion) => {
    const runtime = build();
    const result = await run(runtime, line);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain(message);
    expect(result.suggestion).toContain(suggestion);
    // The refusal carries the span of what it refused.
    expect(result.data?.span).toBeDefined();
  });

  it('refuses to save a query that does not resolve', async () => {
    const runtime = build();
    const saved = await run(
      runtime,
      'query save bad select colour from personas'
    );
    expect(saved.ok).toBe(false);
    expect(saved.summary).toContain('Unknown column');
    expect((await run(runtime, 'query list')).summary).toBe(
      'No query is saved'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     COLUMN AGAINST COLUMN (ADR-036 A1)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a condition compares two columns of the same type', () => {
  it('parses a bare word on the right as a column, and a quoted one as text', () => {
    const column = query('select name from personas where tokens < messages')
      .select.where as AST.PQLComparison;
    expect(column.right.kind).toBe('PQLColumnRef');
    expect((column.right as AST.PQLColumnRef).column.name).toBe('messages');

    const qualified = query(
      'select p.name from personas p where p.tokens >= p.messages'
    ).select.where as AST.PQLComparison;
    expect((qualified.right as AST.PQLColumnRef).qualifier?.name).toBe('p');

    const text = query('select name from personas where tone == "formal"')
      .select.where as AST.PQLComparison;
    expect(text.right.kind).toBe('StringLiteral');

    const keyword = query('select name from personas where active == TRUE')
      .select.where as AST.PQLComparison;
    expect(keyword.right.kind).toBe('BooleanLiteral');
  });

  it('compares numbers, text and booleans of one row', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');

    const numbers = await run(
      runtime,
      'select name from personas where activations > tokens'
    );
    expect(column(numbers, 'name')).toEqual(['Auditor']);

    const text = await run(
      runtime,
      'select a.persona as one, b.persona as other from persona_skills a join persona_skills b on b.skill == a.skill where a.persona < b.persona'
    );
    expect(rows(text)).toEqual([{ one: 'Auditor', other: 'Critic' }]);

    const booleans = await run(
      runtime,
      'select count(*) as n from personas where active == verified'
    );
    // Only Auditor is active, and no persona is verified.
    expect(rows(booleans)).toEqual([{ n: 2 }]);

    const matched = await run(
      runtime,
      'select p.name from skills s join persona_skills ps on ps.skill == s.name join personas p on p.name == ps.persona where s.personaNames matches p.name and s.name == "security"'
    );
    expect(column(matched, 'name')).toEqual(['Auditor']);
  });

  it('compares across the sources of a join', async () => {
    const runtime = build();
    const last = await run(
      runtime,
      'select t.name as team, p.name as last from teams t join team_members m on m.team == t.name join personas p on p.name == m.persona where m.position == t.members'
    );
    expect(rows(last)).toEqual([
      { team: 'Review', last: 'Critic' },
      { team: 'Solo', last: 'Writer' },
      { team: 'Trio', last: 'Writer' },
      { team: 'Pair', last: 'Writer' },
    ]);
  });

  it('is unknown when either column is missing', async () => {
    const runtime = build();
    // No team declares a primary: every comparison is unknown, and so is NOT.
    for (const where of [
      'primary == name',
      'primary != name',
      'not (primary == name)',
    ]) {
      const result = await run(
        runtime,
        `select name from teams where ${where}`
      );
      expect(rows(result), where).toEqual([]);
    }
  });

  it('compares an aggregate with an aggregate in HAVING', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select persona, count(*) as n, max(position) as top from team_members group by persona having n == top'
    );
    expect(rows(result)).toEqual([{ persona: 'Writer', n: 3, top: 3 }]);
  });

  it('keeps the cost of a literal comparison: the bound is unchanged', async () => {
    const runtime = build();
    const base =
      'query explain select p.name from personas p join team_members m on m.persona == p.name';
    const plain = await run(runtime, base);
    const compared = await run(runtime, `${base} where m.position < p.tokens`);
    expect(compared.data?.bound).toBe(plain.data?.bound);
    expect(compared.summary).toContain('filter:  m.position < p.tokens');
  });

  it('prints back to the same text', () => {
    const line =
      'SELECT p.name FROM personas p WHERE p.tokens <= p.messages AND NOT p.intent matches p.tone';
    const once = renderStatement(query(line));
    expect(once).toContain('p.tokens <= p.messages');
    expect(renderStatement(query(once))).toBe(once);
  });

  // [line, message, suggestion, code, the text the span starts at]
  const refusals: [string, string, string, string, string][] = [
    [
      'select name from personas where tokens < name',
      '"tokens" is a number and "name" is a string: they cannot be compared',
      'same type',
      'E_TYPE_001',
      'tokens',
    ],
    [
      'select name from personas where active == tone',
      '"active" is a boolean and "tone" is a string',
      'same type',
      'E_TYPE_001',
      'active',
    ],
    [
      'select p.name from personas p join team_members m on m.persona == p.name where m.position == p.name',
      '"m.position" is a number and "p.name" is a string',
      'same type',
      'E_TYPE_001',
      'm.position',
    ],
    [
      'select name from personas where active < verified',
      '"active" is a boolean, which has no order',
      '==',
      'E_TYPE_001',
      'active',
    ],
    [
      'select name from personas where tokens matches messages',
      'matches tests text, and "tokens" is a number',
      '==',
      'E_TYPE_001',
      'tokens',
    ],
    [
      // A bare word is a column: text that names none is refused, with how
      // to write text.
      'select name from personas where tone == formal',
      'Unknown column "formal"',
      'quote it: "formal"',
      'E_TYPE_002',
      'formal',
    ],
    [
      'select name from personas p where p.tone == q.tone',
      'Unknown table or alias "q"',
      'In this SELECT: p',
      'E_TYPE_002',
      'q',
    ],
    [
      'select persona, count(*) as n from team_members group by persona having n > position',
      'HAVING reads GROUP BY columns',
      'WHERE',
      '',
      'position',
    ],
  ];

  it.each(refusals)('%s', async (line, message, suggestion, code, at) => {
    const runtime = build();
    const result = await run(runtime, line);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain(message);
    expect(result.suggestion).toContain(suggestion);
    expect(result.data?.code).toBe(code === '' ? undefined : code);
    const span = result.data?.span as AST.PQLColumnRef['span'];
    expect(line.slice(span.start.offset).startsWith(at), line).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WHERE
// ═══════════════════════════════════════════════════════════════════════════════

describe('WHERE', () => {
  const names = async (runtime: Runtime, where: string) =>
    column(
      await run(runtime, `select name from personas where ${where}`),
      'name'
    );

  it('compares with every operator', async () => {
    const runtime = build();
    expect(await names(runtime, 'tone == "formal"')).toEqual(['Auditor']);
    expect(await names(runtime, 'tone != "formal"')).toEqual([
      'Critic',
      'Writer',
    ]);
    expect(await names(runtime, 'name < "Critic"')).toEqual(['Auditor']);
    expect(await names(runtime, 'name <= "Critic"')).toEqual([
      'Auditor',
      'Critic',
    ]);
    expect(await names(runtime, 'name > "Critic"')).toEqual(['Writer']);
    expect(await names(runtime, 'name >= "Critic"')).toEqual([
      'Critic',
      'Writer',
    ]);
    expect(await names(runtime, 'tone in ["formal", "friendly"]')).toEqual([
      'Auditor',
      'Writer',
    ]);
    expect(await names(runtime, 'tone in ("formal")')).toEqual(['Auditor']);
    expect(await names(runtime, 'tone not in ["formal"]')).toEqual([
      'Critic',
      'Writer',
    ]);
    expect(await names(runtime, 'contracts >= 0 and tokens == 0')).toHaveLength(
      3
    );
    expect(await names(runtime, 'tokens > -1')).toHaveLength(3);
  });

  it('matches a substring, case-insensitively, without a regular expression', async () => {
    const runtime = build();
    expect(await names(runtime, 'intent matches "ARGUE"')).toEqual(['Critic']);
    expect(await names(runtime, 'intent not matches "argue"')).toEqual([
      'Auditor',
      'Writer',
    ]);
    // A pattern is text: `.*` matches nothing here rather than everything.
    expect(await names(runtime, 'intent matches ".*"')).toEqual([]);
  });

  it('reads TRUE, FALSE and NULL in any case, and quoted text as text', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');
    expect(await names(runtime, 'active == TRUE')).toEqual(['Auditor']);
    expect(await names(runtime, 'active == False')).toEqual([
      'Critic',
      'Writer',
    ]);
    expect(await names(runtime, 'language IS NULL')).toHaveLength(3);
    expect(
      (await run(runtime, 'select name from personas where active == "true"'))
        .ok
    ).toBe(false);
  });

  it('compares strictly: no case folding, no coercion', async () => {
    const runtime = build();
    expect(await names(runtime, 'name == "auditor"')).toEqual([]);
    expect(await names(runtime, 'name == "Auditor"')).toEqual(['Auditor']);
  });

  it('applies AND before OR', async () => {
    const runtime = build();
    // (formal AND Critic) OR Writer — not formal AND (Critic OR Writer).
    expect(
      await names(
        runtime,
        'tone == "formal" AND name == "Critic" OR name == "Writer"'
      )
    ).toEqual(['Writer']);
    expect(
      await names(
        runtime,
        'tone == "formal" AND (name == "Critic" OR name == "Writer")'
      )
    ).toEqual([]);
  });

  it('treats a comparison with a missing value as unknown', async () => {
    const runtime = build();
    // Every `language` is null: neither == nor != keeps a row, and NOT of
    // unknown is still unknown.
    expect(await names(runtime, 'language == "fr"')).toEqual([]);
    expect(await names(runtime, 'language != "fr"')).toEqual([]);
    expect(await names(runtime, 'not (language == "fr")')).toEqual([]);
    expect(await names(runtime, 'language is null')).toHaveLength(3);
    expect(await names(runtime, 'language == null')).toHaveLength(3);
    expect(await names(runtime, 'language is not null')).toEqual([]);
    // Unknown OR true is true; unknown AND false is false.
    expect(
      await names(runtime, 'language == "fr" or tone == "formal"')
    ).toEqual(['Auditor']);
    expect(
      await names(runtime, 'not (language == "fr" and tone == "formal")')
    ).toEqual(['Critic', 'Writer']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              ORDER BY, LIMIT, OFFSET
// ═══════════════════════════════════════════════════════════════════════════════

describe('ORDER BY, LIMIT and OFFSET', () => {
  it('orders by several keys, with ties kept in table order', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name, members from teams order by members desc'
    );
    // Review and Pair both have 2 members: declaration order breaks the tie.
    expect(column(result, 'name')).toEqual(['Trio', 'Review', 'Pair', 'Solo']);

    const twoKeys = await run(
      runtime,
      'select name from teams order by members desc, name asc'
    );
    expect(column(twoKeys, 'name')).toEqual(['Trio', 'Pair', 'Review', 'Solo']);
  });

  it('orders text by code unit, never by locale', async () => {
    const runtime = build(`
persona alpha { intent: "x" }
persona Zed { intent: "x" }
`);
    const result = await run(
      runtime,
      'select name from personas order by name'
    );
    // 'Z' (U+005A) precedes 'a' (U+0061); a locale order would say otherwise.
    expect(column(result, 'name')).toEqual(['Zed', 'alpha']);
  });

  it('puts nulls last ascending and first descending', async () => {
    const runtime = build();
    const ascending = await run(
      runtime,
      'select name, primary from teams order by primary asc'
    );
    expect(column(ascending, 'primary').slice(-1)).toEqual([null]);
    const descending = await run(
      runtime,
      'select name, primary from teams order by primary desc'
    );
    expect(column(descending, 'primary')[0]).toBeNull();
  });

  it('orders by an output alias', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name as who from personas order by who desc'
    );
    expect(column(result, 'who')).toEqual(['Writer', 'Critic', 'Auditor']);
  });

  it('pages with LIMIT and OFFSET, and says when there is more', async () => {
    const runtime = build();
    const paged = await run(
      runtime,
      'select name from personas order by name asc limit 1 offset 1'
    );
    expect(column(paged, 'name')).toEqual(['Critic']);
    expect(paged.data?.truncated).toBe(true);
    expect(paged.data?.matched).toBe(3);

    const offsetOnly = await run(runtime, 'select name from personas offset 2');
    expect(column(offsetOnly, 'name')).toEqual(['Writer']);

    const none = await run(runtime, 'select name from personas limit 0');
    expect(rows(none)).toEqual([]);
    expect(none.summary).toContain('No row matches');
  });

  it('is deterministic: the same query reads the same rows in the same order', async () => {
    const runtime = build();
    const line =
      'select m.team, m.persona, row_number() over (partition by m.team) as n from team_members m';
    const first = await run(runtime, line);
    const second = await run(runtime, line);
    expect(rows(second)).toEqual(rows(first));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              GROUP BY, aggregates, HAVING
// ═══════════════════════════════════════════════════════════════════════════════

describe('GROUP BY and aggregates', () => {
  it('folds rows into groups, in order of first appearance', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select persona, count(*) as teams, min(position), max(position), sum(position), avg(position) from team_members group by persona'
    );
    expect(rows(result)).toEqual([
      {
        persona: 'Auditor',
        teams: 2,
        min_position: 1,
        max_position: 1,
        sum_position: 2,
        avg_position: 1,
      },
      {
        persona: 'Critic',
        teams: 3,
        min_position: 1,
        max_position: 2,
        sum_position: 5,
        avg_position: 5 / 3,
      },
      {
        persona: 'Writer',
        teams: 3,
        min_position: 1,
        max_position: 3,
        sum_position: 6,
        avg_position: 2,
      },
    ]);
  });

  it('aggregates the whole table into one row without GROUP BY', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select count(*) as n, count(primary) as led, min(name) as first from teams'
    );
    // COUNT(column) skips nulls: no team declares a primary.
    expect(rows(result)).toEqual([{ n: 4, led: 0, first: 'Pair' }]);
  });

  it('answers one row over no row at all: COUNT is 0, the others are null', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select count(*) as n, sum(step) as s, avg(step) as a, max(id) as m from runs'
    );
    expect(rows(result)).toEqual([{ n: 0, s: null, a: null, m: null }]);
  });

  it('filters groups with HAVING, by alias or by aggregate', async () => {
    const runtime = build();
    const byAlias = await run(
      runtime,
      'select skill, count(*) as users from persona_skills group by skill having users > 1'
    );
    expect(rows(byAlias)).toEqual([{ skill: 'review', users: 2 }]);

    const byCall = await run(
      runtime,
      'select skill from persona_skills group by skill having count(*) == 1 and skill != "review"'
    );
    expect(rows(byCall)).toEqual([{ skill: 'security' }]);
  });

  it('orders groups by an aggregate alias', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select persona, count(*) as n from team_members group by persona order by n desc, persona desc'
    );
    expect(column(result, 'persona')).toEqual(['Writer', 'Critic', 'Auditor']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              JOIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('JOIN along declared relations', () => {
  it('inner-joins a child onto its parent', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select m.team, p.tone from team_members m join personas p on p.name == m.persona where m.team == "Review"'
    );
    expect(rows(result)).toEqual([
      { team: 'Review', tone: 'formal' },
      { team: 'Review', tone: 'critical' },
    ]);
  });

  it('left-joins, keeping the unmatched rows with nulls', async () => {
    const runtime = build();
    const inner = await run(
      runtime,
      'select p.name, s.skill from personas p join persona_skills s on s.persona == p.name'
    );
    expect(column(inner, 'name')).toEqual(['Auditor', 'Auditor', 'Critic']);

    const left = await run(
      runtime,
      'select p.name, s.skill from personas p left join persona_skills s on s.persona == p.name'
    );
    expect(rows(left)).toEqual([
      { name: 'Auditor', skill: 'review' },
      { name: 'Auditor', skill: 'security' },
      { name: 'Critic', skill: 'review' },
      { name: 'Writer', skill: null },
    ]);
  });

  it('chains joins through a relation table', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select t.name, t.merge, p.name as member from teams t join team_members m on m.team == t.name join personas p on p.name == m.persona where p.tone == "formal" order by t.name'
    );
    expect(rows(result)).toEqual([
      { name: 'Review', merge: 'consensus', member: 'Auditor' },
      { name: 'Trio', merge: 'consensus', member: 'Auditor' },
    ]);
  });

  it('joins two children through the parent they share', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select a.persona as one, b.persona as other from persona_skills a join persona_skills b on b.skill == a.skill where a.persona == "Auditor" and b.persona != "Auditor"'
    );
    expect(rows(result)).toEqual([{ one: 'Auditor', other: 'Critic' }]);
  });

  it('expands * over a join with qualified names, and alias.* with plain ones', async () => {
    const runtime = build();
    const star = await run(
      runtime,
      'select * from persona_tags g join personas p on p.name == g.persona'
    );
    expect(star.data?.columns).toContain('g.tag');
    expect(star.data?.columns).toContain('p.tone');

    const one = await run(
      runtime,
      'select g.* from persona_tags g join personas p on p.name == g.persona'
    );
    expect(rows(one)).toEqual([{ persona: 'Auditor', tag: 'core' }]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WITH
// ═══════════════════════════════════════════════════════════════════════════════

describe('WITH (non-recursive CTEs)', () => {
  it('reads a CTE, and a CTE reads the ones before it', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'with sizes as (select team, count(*) as size from team_members group by team), ' +
        'big as (select team from sizes where size >= 2) ' +
        'select * from big order by team'
    );
    expect(column(result, 'team')).toEqual(['Pair', 'Review', 'Trio']);
  });

  it('joins a grouped CTE back onto its parent table', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'with sizes as (select team, count(*) as size from team_members group by team) ' +
        'select t.name, s.size from teams t join sizes s on s.team == t.name where s.size == 2'
    );
    expect(rows(result)).toEqual([
      { name: 'Review', size: 2 },
      { name: 'Pair', size: 2 },
    ]);
  });

  it('filters on a window computed in a CTE — the top member of each team', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'with ranked as (select team, persona, row_number() over (partition by team order by persona desc) as place from team_members) ' +
        'select team, persona from ranked where place == 1 order by team'
    );
    expect(rows(result)).toEqual([
      { team: 'Pair', persona: 'Writer' },
      { team: 'Review', persona: 'Critic' },
      { team: 'Solo', persona: 'Writer' },
      { team: 'Trio', persona: 'Writer' },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WINDOWS
// ═══════════════════════════════════════════════════════════════════════════════

describe('window functions', () => {
  it('numbers and ranks rows, with ties', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name, members, row_number() over (order by members desc) as n, ' +
        'rank() over (order by members desc) as r, dense_rank() over (order by members desc) as d from teams'
    );
    expect(rows(result)).toEqual([
      { name: 'Review', members: 2, n: 2, r: 2, d: 2 },
      { name: 'Solo', members: 1, n: 4, r: 4, d: 3 },
      { name: 'Trio', members: 3, n: 1, r: 1, d: 1 },
      { name: 'Pair', members: 2, n: 3, r: 2, d: 2 },
    ]);
  });

  it('runs a SUM and a COUNT over the frame up to the current row and its ties', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name, sum(members) over (order by members) as running, count(*) over (order by members) as seen from teams order by running, name'
    );
    expect(rows(result)).toEqual([
      { name: 'Solo', running: 1, seen: 1 },
      // Review and Pair tie on 2: both see each other, as SQL's default frame says.
      { name: 'Pair', running: 5, seen: 3 },
      { name: 'Review', running: 5, seen: 3 },
      { name: 'Trio', running: 8, seen: 4 },
    ]);
  });

  it('partitions, and covers the whole partition without ORDER BY', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select team, persona, count(*) over (partition by team) as size, ' +
        'max(position) over (partition by team) as last, avg(position) over (partition by team) as mean, ' +
        'min(persona) over (partition by team) as first, sum(position) over (partition by team order by position) as upto ' +
        'from team_members where team == "Trio"'
    );
    expect(rows(result)).toEqual([
      {
        team: 'Trio',
        persona: 'Auditor',
        size: 3,
        last: 3,
        mean: 2,
        first: 'Auditor',
        upto: 1,
      },
      {
        team: 'Trio',
        persona: 'Critic',
        size: 3,
        last: 3,
        mean: 2,
        first: 'Auditor',
        upto: 3,
      },
      {
        team: 'Trio',
        persona: 'Writer',
        size: 3,
        last: 3,
        mean: 2,
        first: 'Auditor',
        upto: 6,
      },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              BOUNDS
// ═══════════════════════════════════════════════════════════════════════════════

describe('bounds', () => {
  /** `count` personas sharing one skill: a self-join on skill is count². */
  const crowd = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `persona P${index} { intent: "x" skills { "x" } }`
    ).join('\n');

  const SELF_JOIN =
    'select a.persona, b.persona as other from persona_skills a join persona_skills b on b.skill == a.skill';

  it(`refuses, before evaluating, a join whose worst case exceeds ${MAX_WORKING_ROWS} rows`, async () => {
    const runtime = build(crowd(101));
    const result = await run(runtime, `${SELF_JOIN} limit 5`);

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('may produce 10201 rows');
    expect(result.summary).toContain(`${MAX_WORKING_ROWS}-row bound`);
    expect(result.suggestion).toContain('key');
  });

  it('runs the same join at the bound, and refuses an unpaged result above the cap', async () => {
    const runtime = build(crowd(100));

    const paged = await run(runtime, `${SELF_JOIN} limit 5`);
    expect(paged.ok).toBe(true);
    expect(rows(paged)).toHaveLength(5);
    expect(paged.data?.matched).toBe(10_000);

    // Without LIMIT, 10 000 rows are not cut to 500 in silence.
    const unpaged = await run(runtime, SELF_JOIN);
    expect(unpaged.ok).toBe(false);
    expect(unpaged.summary).toContain(`above the ${MAX_ROWS}-row cap`);
    expect(unpaged.suggestion).toContain('LIMIT');
  });

  it('bounds a key join linearly, not as a product', async () => {
    const runtime = build(crowd(150));
    // 150 personas × 150 persona_skills would be 22 500 as a product; along
    // the key it is at most 150.
    const result = await run(
      runtime,
      'query explain select p.name from persona_skills s join personas p on p.name == s.persona'
    );
    expect(result.ok).toBe(true);
    expect(result.data?.refused).toBe(false);
    expect(result.data?.bound).toBe(150);
    expect(result.summary).toContain('key join, no fan-out');
  });

  it('accepts a result of exactly the cap without LIMIT', async () => {
    const runtime = build(crowd(MAX_ROWS));
    const result = await run(runtime, 'select name from personas');
    expect(result.ok).toBe(true);
    expect(rows(result)).toHaveLength(MAX_ROWS);
  });

  it(`refuses a table larger than ${MAX_WORKING_ROWS} rows`, async () => {
    const runtime = build();
    const fake = runtime.getAllPersonas()[0];
    vi.spyOn(runtime, 'getAllPersonas').mockReturnValue(
      Array.from({ length: MAX_WORKING_ROWS + 1 }, () => fake)
    );
    const result = await run(runtime, 'select count(*) from personas');
    expect(result.ok).toBe(false);
    expect(result.summary).toContain(
      `personas holds ${MAX_WORKING_ROWS + 1} rows`
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE TABLES
// ═══════════════════════════════════════════════════════════════════════════════

describe('the tables', () => {
  it('teams, workflows, skills and registries', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const runtime = build(PROGRAM, { verifiers });

    expect(
      rows(
        await run(
          runtime,
          'select name, members, merge from teams where name == "Review"'
        )
      )
    ).toEqual([{ name: 'Review', members: 2, merge: 'consensus' }]);
    expect(
      rows(await run(runtime, 'select name, running from workflows'))
    ).toEqual([{ name: 'Pipeline', running: 0 }]);
    expect(
      rows(
        await run(runtime, 'select name, personas from skills order by name')
      )
    ).toEqual([
      { name: 'review', personas: 2 },
      { name: 'security', personas: 1 },
    ]);
    const registries = rows(
      await run(runtime, 'select name, entries from registries')
    );
    expect(registries).toContainEqual({ name: 'runtime', entries: 1 });
    expect(registries).toContainEqual({ name: 'artifacts', entries: 0 });
  });

  it('teams.primary is the effective lead, and primarySource says where it comes from (ADR-050 D1)', async () => {
    const runtime = build(`
persona Auditor { intent: "a" }
persona Critic { intent: "c" }
team Derived { members: [Auditor, Critic] conflict: Critic > Auditor }
team Listed { members: [Auditor, Critic] }
team Declared { members: [Auditor, Critic] primary: Auditor }
team NoLead { members: [Auditor, Critic] merge: consensus }
`);
    expect(
      rows(
        await run(
          runtime,
          'select name, primary, primarySource from teams order by name'
        )
      )
    ).toEqual([
      { name: 'Declared', primary: 'Auditor', primarySource: 'declared' },
      { name: 'Derived', primary: 'Critic', primarySource: 'conflict' },
      { name: 'Listed', primary: 'Auditor', primarySource: 'members' },
      { name: 'NoLead', primary: null, primarySource: null },
    ]);
  });

  it('sees a persona contract without reading any content', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const runtime = build(
      `
persona Reporter {
  intent: "summarise"
  verify { secrets: "output.no-secrets" }
}
persona Plain { intent: "chat" }
`,
      { verifiers }
    );
    const result = await run(
      runtime,
      'select name from personas where verified == true'
    );
    expect(column(result, 'name')).toEqual(['Reporter']);
  });

  it('runs: the workflow runs in progress', async () => {
    const gated = gatedProvider();
    const runtime = build(PROGRAM, {}, gated.provider);

    const running = runtime.runWorkflow('Pipeline', 'input');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const result = await run(
      runtime,
      'select r.workflow, r.paused, w.declarations from runs r join workflows w on w.name == r.workflow'
    );
    expect(rows(result)).toEqual([
      { workflow: 'Pipeline', paused: false, declarations: expect.any(Number) },
    ]);

    gated.release();
    await running;
    expect(rows(await run(runtime, 'select id from runs'))).toEqual([]);
  });

  it('history and trace: what this session did, without content', async () => {
    const runtime = build();
    await run(runtime, '/persona trace on');
    await run(runtime, '/persona +Auditor');

    const history = await run(
      runtime,
      'select command, ok from history order by seq'
    );
    expect(rows(history)).toContainEqual({
      command: 'activation:activate',
      ok: true,
    });

    const trace = await run(
      runtime,
      'select type from trace where type == "persona:activated"'
    );
    expect(rows(trace)).toEqual([{ type: 'persona:activated' }]);

    const audit = await run(runtime, 'select count(*) as n from audit');
    expect(rows(audit)).toEqual([{ n: 0 }]);
  });

  it('artifacts: the configured registry, metadata only, sorted by id', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    for (const name of ['Second', 'First']) {
      const created = await registry.create({
        type: ArtifactType.PERSONA,
        metadata: { name, version: '1.0.0', tags: ['audit'] },
        source: `persona ${name} { intent: "x" }`,
        stats: { downloads: 0, stars: 0, forks: 0, views: 0 },
        published: false,
        deleted: false,
      } as never);
      expect(created.ok).toBe(true);
    }
    const runtime = build(PROGRAM, { registry });

    const result = await run(
      runtime,
      'select id, name, type, signed, tags from artifacts'
    );
    expect(column(result, 'name').sort()).toEqual(['First', 'Second']);
    const ids = column(result, 'id') as string[];
    expect(ids).toEqual([...ids].sort());
    expect(rows(result)[0]).toMatchObject({
      type: 'persona',
      signed: false,
      tags: 'audit',
    });
    // No source, no payload.
    expect(TABLES.get('artifacts')!.columns.map((c) => c.name)).not.toContain(
      'source'
    );
  });

  it('artifacts: an unreadable registry fails the query closed', async () => {
    const registry = {
      find: async () => ({
        ok: false,
        error: { code: 'CONNECTION_ERROR', message: 'secret dsn' },
      }),
    };
    const runtime = build(PROGRAM, { registry });
    const result = await run(runtime, 'select count(*) from artifacts');
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('CONNECTION_ERROR');
    // The backend's message is not echoed.
    expect(result.summary).not.toContain('secret dsn');
  });

  it(`artifacts: a registry larger than ${MAX_WORKING_ROWS} is refused, not cut`, async () => {
    const registry = {
      find: async (q: { pagination: { limit: number } }) => ({
        ok: true,
        value: Array.from({ length: q.pagination.limit }, (_, i) => ({
          id: String(i),
        })),
      }),
    };
    const runtime = build(PROGRAM, { registry });
    const result = await run(runtime, 'select count(*) from artifacts');
    expect(result.ok).toBe(false);
    expect(result.summary).toContain(`more than ${MAX_WORKING_ROWS} artefacts`);
  });

  it('every table produces exactly its declared columns, with their types', async () => {
    const backend = new MemoryBackend();
    await backend.connect();
    const registry = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
    await registry.create({
      type: ArtifactType.PERSONA,
      metadata: { name: 'A', version: '1.0.0', tags: [] },
      source: 'persona A { intent: "x" }',
      stats: { downloads: 0, stars: 0, forks: 0, views: 0 },
      published: false,
      deleted: false,
    } as never);
    const gated = gatedProvider();
    const runtime = build(PROGRAM, { registry }, gated.provider);
    const session = new CommandSession();
    session.attach((handler) => runtime.on(handler));
    session.tracing = true;
    session.auditing = true;
    await runtime.activate('Auditor');
    session.remember({
      command: 'probe',
      at: new Date().toISOString(),
      ok: true,
      changed: false,
      summary: '',
    });

    const running = runtime.runWorkflow('Pipeline', 'input');
    await new Promise((resolve) => setTimeout(resolve, 10));

    for (const table of TABLES.values()) {
      const read = await table.read({ runtime, session } as never);
      if (!('rows' in read)) throw new Error(`${table.name}: ${read.error}`);
      expect(read.rows.length, table.name).toBeGreaterThan(0);
      for (const row of read.rows) {
        expect(Object.keys(row), table.name).toEqual(
          table.columns.map((c) => c.name)
        );
        for (const declared of table.columns) {
          const value = row[declared.name];
          if (value === null) {
            expect(declared.nullable, `${table.name}.${declared.name}`).toBe(
              true
            );
          } else {
            expect(typeof value, `${table.name}.${declared.name}`).toBe(
              declared.type
            );
          }
        }
      }
      if (table.key !== null) {
        const keys = read.rows.map((row) => row[table.key!]);
        expect(new Set(keys).size, `${table.name}.${table.key} is unique`).toBe(
          keys.length
        );
      }
    }

    gated.release();
    await running;
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     SAVE, RUN, LIST, EXPLAIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('saved queries', () => {
  it('saves one, lists it in its canonical spelling, and runs it by name', async () => {
    const runtime = build();
    const saved = await run(
      runtime,
      'query save idle select name from personas where active == false'
    );
    expect(saved.changed).toBe(true);

    const listed = await run(runtime, 'query list');
    expect(listed.summary).toContain(
      'idle: SELECT name FROM personas WHERE active == false'
    );

    const ran = await run(runtime, 'query run idle');
    expect(rows(ran)).toHaveLength(3);

    const replaced = await run(
      runtime,
      'query save idle with t as (select name from teams) select * from t'
    );
    expect(replaced.summary).toContain('Replaced');
  });

  it('refuses to run one that was never saved', async () => {
    const runtime = build();
    const result = await run(runtime, 'query run nope');
    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('Save one first');
  });

  it('explain names the tables, the plan and the worst case, before evaluating', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'query explain with sizes as (select team, count(*) as n from team_members group by team) select t.name, s.n from teams t join sizes s on s.team == t.name where t.merge == "consensus" limit 2'
    );

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('cte sizes:');
    expect(result.summary).toContain('group:   team');
    expect(result.summary).toContain(
      'join:    INNER cte sizes s along teams.name = team_members.team'
    );
    expect(result.summary).toContain('filter:  t.merge == "consensus"');
    expect(result.summary).toContain('cap:     2 row(s) returned at most');
    expect(result.data?.tables).toEqual({ team_members: 8, teams: 4 });
    expect(result.data?.bound).toBe(2);
  });

  it('explain runs a saved query by name and reports a refused bound', async () => {
    const runtime = build(
      Array.from(
        { length: 101 },
        (_, i) => `persona P${i} { intent: "x" skills { "x" } }`
      ).join('\n')
    );
    await run(
      runtime,
      'query save wide select a.persona from persona_skills a join persona_skills b on b.skill == a.skill limit 1'
    );
    const result = await run(runtime, 'query explain wide');
    expect(result.ok).toBe(true);
    expect(result.data?.refused).toBe(true);
    expect(result.summary).toContain('refused:');
    expect(result.summary).toContain('many-to-many');
  });

  it('explain without a query, or with an unknown name, is refused', async () => {
    const runtime = build();
    expect((await run(runtime, 'query explain')).summary).toBe(
      'explain needs a query'
    );
    expect((await run(runtime, 'query explain nope')).summary).toBe(
      'No query named "nope"'
    );
  });
});
