/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PQL, the query family (ADR-007, ROADMAP 7.10)
 *
 * A query language inside a command language is only safe because it is
 * bounded: five tables, no join, no expression, and a hard cap on the rows a
 * query can return whatever it asks for. These tests hold those bounds as
 * tightly as they hold the results.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { MAX_ROWS, parseCommand } from '../../src/commands';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import * as AST from '../../src/ast';

const PROGRAM = `
persona Auditor {
  intent: "review a diff"
  tone: formal
  skills: ["review", "security"]
  tags: ["core"]
}
persona Critic {
  intent: "argue the other side"
  tone: critical
  skills: ["review"]
}
persona Writer { intent: "draft" tone: friendly }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}

workflow Pipeline { steps: Auditor -> Critic }
`;

function build(source = PROGRAM, verifiers?: VerifierRegistry) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime(verifiers ? { verifiers } : {});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 30 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program);
  return runtime;
}

async function run(runtime: ReturnType<typeof build>, line: string) {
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

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSING
// ═══════════════════════════════════════════════════════════════════════════════

describe('PQL parses into the AST the language declared', () => {
  it('reads a full statement', () => {
    const result = parseCommand(
      'SELECT name, tone FROM personas WHERE active == true AND tone != formal ORDER BY name DESC LIMIT 10 OFFSET 2'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const command = result.value.command as AST.QueryCommand;
    expect(command.subKind).toBe('select');

    const query = command.query!;
    expect(query.table).toBe('personas');
    expect((query.columns as AST.Identifier[]).map((c) => c.name)).toEqual([
      'name',
      'tone',
    ]);
    expect(query.where?.op).toBe('==');
    expect(query.where?.next?.logic).toBe('AND');
    expect(query.orderBy[0].direction).toBe('DESC');
    expect(query.limit?.value).toBe(10);
    expect(query.offset?.value).toBe(2);
  });

  it('accepts * and the query prefix', () => {
    for (const line of [
      'select * from teams',
      '/persona select * from teams',
      '/persona query select * from teams',
    ]) {
      const result = parseCommand(line);
      expect(result.ok, line).toBe(true);
    }
  });

  it('refuses a table it does not have', () => {
    const result = parseCommand('select * from planets');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error[0].message).toContain('Unknown table');
      expect(result.error[0].message).toContain('personas');
    }
  });

  it('refuses a statement missing FROM', () => {
    const result = parseCommand('select name');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error[0].message).toContain('needs FROM');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              SELECT
// ═══════════════════════════════════════════════════════════════════════════════

describe('select', () => {
  it('reads the live runtime', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');

    const result = await run(runtime, 'select name, active from personas');
    expect(result.ok).toBe(true);
    expect(rows(result)).toHaveLength(3);
    expect(rows(result)[0]).toEqual({ name: 'Auditor', active: true });
  });

  it('filters', async () => {
    const runtime = build();
    await run(runtime, '/persona +Auditor');

    const result = await run(
      runtime,
      'select name from personas where active == true'
    );
    expect(rows(result).map((row) => row.name)).toEqual(['Auditor']);
  });

  it('combines filters with AND and OR', async () => {
    const runtime = build();

    const and = await run(
      runtime,
      'select name from personas where tone == formal AND name == Auditor'
    );
    expect(rows(and)).toHaveLength(1);

    const or = await run(
      runtime,
      'select name from personas where tone == formal OR tone == critical'
    );
    expect(
      rows(or)
        .map((row) => row.name)
        .sort()
    ).toEqual(['Auditor', 'Critic']);
  });

  it('matches substrings without running a regular expression', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name from personas where intent matches "argue"'
    );

    // A pattern from a command line is an unbounded amount of backtracking;
    // `matches` is deliberately a substring test.
    expect(rows(result).map((row) => row.name)).toEqual(['Critic']);
  });

  it('tests membership in a list', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name from personas where tone in ["formal", "friendly"]'
    );

    expect(
      rows(result)
        .map((row) => row.name)
        .sort()
    ).toEqual(['Auditor', 'Writer']);
  });

  it('orders and pages', async () => {
    const runtime = build();

    const ordered = await run(
      runtime,
      'select name from personas order by name desc'
    );
    expect(rows(ordered).map((row) => row.name)).toEqual([
      'Writer',
      'Critic',
      'Auditor',
    ]);

    const paged = await run(
      runtime,
      'select name from personas order by name asc limit 1 offset 1'
    );
    expect(rows(paged).map((row) => row.name)).toEqual(['Critic']);
    expect(paged.data?.truncated).toBe(true);
  });

  it('refuses a column the table does not have', async () => {
    const runtime = build();
    const result = await run(runtime, 'select colour from personas');

    // Answering an empty result would hide the typo.
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown column');
    expect(result.suggestion).toContain('name');
  });

  it('refuses a filter on a column the table does not have', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name from personas where colour == red'
    );

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Unknown column');
  });

  it('never returns more than the hard cap, whatever LIMIT says', async () => {
    const many = Array.from(
      { length: 40 },
      (_, index) => `persona P${index} { intent: "x" }`
    ).join('\n');
    const runtime = build(many);

    const result = await run(
      runtime,
      `select name from personas limit ${MAX_ROWS + 500}`
    );
    expect(rows(result).length).toBeLessThanOrEqual(MAX_ROWS);
    expect(rows(result)).toHaveLength(40);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE OTHER TABLES
// ═══════════════════════════════════════════════════════════════════════════════

describe('the five tables', () => {
  it('teams', async () => {
    const runtime = build();
    const result = await run(runtime, 'select name, members, merge from teams');

    expect(rows(result)[0]).toEqual({
      name: 'Review',
      members: 2,
      merge: 'consensus',
    });
  });

  it('workflows', async () => {
    const runtime = build();
    const result = await run(runtime, 'select name, running from workflows');

    expect(rows(result)[0]).toMatchObject({ name: 'Pipeline', running: 0 });
  });

  it('skills, as the inverse index of the personas that declare them', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'select name, personas from skills order by name asc'
    );

    expect(rows(result)).toEqual([
      { name: 'review', personas: 2 },
      { name: 'security', personas: 1 },
    ]);
  });

  it('registries reports what the host actually configured', async () => {
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);
    const runtime = build(PROGRAM, verifiers);
    const result = await run(runtime, 'select name, entries from registries');

    expect(rows(result)).toContainEqual({ name: 'runtime', entries: 1 });
    expect(rows(result)).toContainEqual({ name: 'artifacts', entries: 0 });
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
      verifiers
    );

    const result = await run(
      runtime,
      'select name from personas where verified == true'
    );
    expect(rows(result).map((row) => row.name)).toEqual(['Reporter']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     SAVE, RUN, LIST, EXPLAIN
// ═══════════════════════════════════════════════════════════════════════════════

describe('saved queries', () => {
  it('saves one and runs it by name', async () => {
    const runtime = build();
    const saved = await run(
      runtime,
      'query save idle select name from personas where active == false'
    );
    expect(saved.changed).toBe(true);

    const listed = await run(runtime, 'query list');
    expect(listed.summary).toContain('idle: SELECT name FROM personas');

    const ran = await run(runtime, 'query run idle');
    expect(rows(ran)).toHaveLength(3);
  });

  it('refuses to run one that was never saved', async () => {
    const runtime = build();
    const result = await run(runtime, 'query run nope');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('Save one first');
  });

  it('explain says what a query would read, before it reads it', async () => {
    const runtime = build();
    const result = await run(
      runtime,
      'query explain select * from personas limit 2'
    );

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('table:   personas (3 row(s) available)');
    expect(result.summary).toContain('bound:   2 row(s) at most');
    expect(result.data?.available).toBe(3);
  });

  it('explain names the default cap when no LIMIT is written', async () => {
    const runtime = build();
    const result = await run(runtime, 'query explain select * from personas');

    expect(result.summary).toContain(`${MAX_ROWS} row(s) at most`);
    expect(result.summary).toContain('the default cap');
  });
});
