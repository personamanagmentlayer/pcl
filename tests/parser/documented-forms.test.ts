/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — documented forms that do not exist name the form that does (ADR-076)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An audit of the documentation against the parser found six families of
 * constructions the older documents taught and the compiler refused with
 * "Expected identifier" or "Unexpected token: KEYWORD". Nothing is built for
 * them (ADR-076 "Décision"): each already has a form that compiles, or a
 * refusal already decided. What changed is the refusal — it now names the
 * form that works, at the place it was written, in fixed words that copy
 * nothing the file holds (C5, C6).
 *
 * Every test asserts the exact code, the span and the suggestion. A form
 * the parser refuses is also marked `recovered` on its declaration, which is
 * what `Runtime.load` refuses (C1) — held in `tests/runtime/router-load-refusals`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { tokenize } from '../../src/lexer';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const PERSONAS =
  'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C { intent: "c" }\n';

interface Diagnostic {
  readonly code: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly suggestion: string | null;
}

/** `{ code, line, column, message, suggestion }` of a diagnostic. */
function described(error: PCLError): Diagnostic {
  const [message, suggestion] = error.message.split('\n\nSuggestion: ');
  return {
    code: error.code,
    line: error.span!.start.line,
    column: error.span!.start.column,
    message: message!,
    suggestion: suggestion ?? null,
  };
}

/** Line and column of the `nth` occurrence of `needle` in `source`. */
function at(
  source: string,
  needle: string,
  nth = 0
): { line: number; column: number } {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`"${needle}" is not in the source`);
  }
  const before = source.slice(0, index).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
}

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function parseErrors(source: string): Diagnostic[] {
  return parsed(source).errors.map(described);
}

/** The analyzer's diagnostics of a source the parser reads without error. */
function analysis(source: string): Diagnostic[] {
  const value = parsed(source);
  expect(value.errors.map((e) => e.message)).toEqual([]);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  const result = analyze(value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map(described);
}

function statement<K extends AST.Statement['kind']>(
  program: AST.Program,
  kind: K
): Extract<AST.Statement, { kind: K }> {
  const found = program.statements.find((s) => s.kind === kind);
  if (!found) throw new Error(`no ${kind}`);
  return found as Extract<AST.Statement, { kind: K }>;
}

// ─────────────────────────────────────────────────────────────────────────────
//  D1 — steps: an expression, never a list
// ─────────────────────────────────────────────────────────────────────────────

describe('D1: a workflow’s steps are an expression after `steps:`', () => {
  it('refuses `steps: [ … ]`, at the "[", naming `->` and `( || )`', () => {
    const source =
      PERSONAS + 'workflow W { steps: [A, (B || C), merge(consensus)] }';
    expect(parseErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        ...at(source, '['),
        message: `\`steps\` is an expression of steps, not a list at ${at(source, '[').line}:${at(source, '[').column}`,
        suggestion:
          'Write `steps: A -> (B || C) -> merge(consensus)` — `->` runs in order, `( || )` in parallel',
      },
    ]);
  });

  it('refuses a chain written without `steps:`, at its first name', () => {
    const source = PERSONAS + 'workflow W { A -> B -> C }';
    const place = at(source, 'A -> B');
    expect(parseErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        ...place,
        message: `A workflow's steps go after \`steps:\` at ${place.line}:${place.column}`,
        suggestion: 'Write `steps: A -> B -> C`',
      },
    ]);
  });

  it('leaves `steps: A -> (B || C) -> merge(consensus)` as it was: no diagnostic', () => {
    expect(
      analysis(
        PERSONAS + 'workflow W { steps: A -> (B || C) -> merge(consensus) }'
      )
    ).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  D2 — the router reads metadata only
// ─────────────────────────────────────────────────────────────────────────────

const router = (rule: string, rest = ''): string =>
  PERSONAS + `router R { rules: [ ${rule} ] ${rest}fallback: B }`;

const DECIDES_BEFORE =
  'A router decides before any model call: nothing it could read has a complexity or a confidence yet (ADR-018). Route on `topic`, `tags` or `priority`';

describe('D2: a router rule reads any key, and the analyzer names it', () => {
  it.each([
    ['condition', '{ condition: "complexity > 0.8", route: A }'],
    ['confidence_threshold', '{ confidence_threshold: 0.8, route: A }'],
  ])(
    '`%s` parses, and is E_SEMANTIC_051 at the key, saying why',
    (field, rule) => {
      const source = router(rule);
      expect(analysis(source)).toEqual([
        {
          code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          ...at(source, field),
          message: `"${field}" is not a routing field`,
          suggestion: DECIDES_BEFORE,
        },
      ]);
    }
  );

  it('names the unknown field before the missing value (C4: field first)', () => {
    const source = router('{ confidence_threshold: [], route: A }');
    expect(analysis(source).map((d) => d.code)).toEqual([
      ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
    ]);
  });

  it.each([
    ['topic: 0.8', 'topic', '0.8', 'a number'],
    ['tags: 3', 'tags', '3', 'a number'],
    ['topic: true', 'topic', 'true', 'a boolean'],
    ['topic: { a: 1 }', 'topic', '{ a: 1 }', 'a mapping'],
    ['tags: [["x"]]', 'tags', '["x"]', 'a nested list'],
    ['topic: x > 1', 'topic', 'x > 1', 'an expression'],
  ])(
    '`%s` keeps its nature and is E_SEMANTIC_051 at the value',
    (written, field, value, nature) => {
      const source = router(`{ ${written}, route: A }`);
      const place = at(source, value);
      expect(analysis(source)).toEqual([
        {
          code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          ...place,
          message: `Rule 1 of router "R" gives "${field}" ${nature}: a routing field holds words or strings`,
          suggestion: `Write ${field}: "billing", or a list of them: ${field}: ["billing", "refund"]`,
        },
      ]);
    }
  );

  it('`priority: 3` says the order is the priority', () => {
    const source = router('{ priority: 3, route: A }');
    expect(analysis(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
        ...at(source, '3'),
        message:
          'Rule 1 of router "R" gives "priority" a number: a routing field holds words or strings',
        suggestion:
          "Rules are read in order: the order is the priority. A request's priority is one of low, normal, high, urgent",
      },
    ]);
  });

  it('never converts a number into the text it prints as', () => {
    const rule = statement(
      parsed(router('{ topic: 0.8, route: A }')).program,
      'RouterDeclaration'
    ).rules[0]!;
    expect(rule.predicates[0]!.values).toEqual([]);
    expect(rule.predicates[0]!.unroutable).toEqual([
      expect.objectContaining({
        kind: 'RouterUnroutableValue',
        nature: 'number',
      }),
    ]);
    expect(JSON.stringify(rule)).not.toContain('"0.8"');
  });

  it('refuses `fallback_chain` in a router body, at the key, naming the two places a chain lives', () => {
    const source = router(
      '{ topic: "x", route: A }',
      'fallback_chain: [B, C] '
    );
    const place = at(source, 'fallback_chain');
    expect(parseErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        ...place,
        message: `\`fallback_chain\` is not a router member at ${place.line}:${place.column}`,
        suggestion:
          "A router names one `fallback:`. A chain of backups is a workflow's `fallback:`, or `providers { }` for models",
      },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  D3 — a team is its clauses
// ─────────────────────────────────────────────────────────────────────────────

describe('D3: config { }, quorum N and capitalised modes', () => {
  it('passes `config { }` over, keeps it as the property, and the analyzer names it (E_SEMANTIC_139)', () => {
    const source =
      PERSONAS +
      'team T { members: [A, B] config { quorum: 2/3 } merge: consensus }';
    const value = parsed(source);
    expect(value.errors).toEqual([]);
    const team = statement(value.program, 'TeamDeclaration');
    // The rest of the body is still read: the clause after the block is there.
    expect(team.body.members.map((m) => m.kind)).toEqual([
      'TeamMembersDeclaration',
      'PropertyDeclaration',
      'TeamMergeDeclaration',
    ]);
    expect(analysis(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
        ...at(source, 'config'),
        message: 'Team "T" declares "config", which nothing reads',
        suggestion:
          'A team has no config block: write its clauses directly — members, primary, merge, quorum, conflict, delegate, weights, topic, timeout, retry',
      },
    ]);
  });

  it.each([
    // `quorum 2` stops at the count, where ":" was expected.
    ['quorum 2', '2 }', '`quorum` takes ":" and a share of the team'],
    // `quorum: 2` stops at the "}" after the count, where "/" was expected.
    ['quorum: 2', '}\n', '`quorum` is a share of the team, not a count'],
  ])(
    'refuses `%s` where it stops, naming `quorum: 2/3`',
    (written, stop, message) => {
      const source = PERSONAS + `team T { members: [A, B] ${written} }\n`;
      const where = at(source, stop, stop === '}\n' ? 3 : 0);
      expect(parseErrors(source)).toEqual([
        {
          code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
          ...where,
          message: `${message} at ${where.line}:${where.column}`,
          suggestion: 'quorum is required/total: `quorum: 2/3`',
        },
      ]);
    }
  );

  it.each([
    ['merge: Consensus', 'consensus'],
    ['merge: Debate(rounds: 2)', 'debate'],
  ])(
    'keeps E_SEMANTIC_007 for `%s`, naming the lower-case mode',
    (written, mode) => {
      const source = PERSONAS + `team T { members: [A, B] ${written} }`;
      const found = analysis(source).filter(
        (d) => d.code === ErrorCode.SEMANTIC_TYPE_MISMATCH
      );
      expect(found).toEqual([
        expect.objectContaining({
          message: expect.stringMatching(/^Unknown merge mode /),
          suggestion: `Modes are lower-case: \`merge: ${mode}\``,
        }),
      ]);
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
//  D4 — no raw strings
// ─────────────────────────────────────────────────────────────────────────────

const KEEP_BACKSLASHES =
  'Escape a backslash as \\\\, or keep a backslash-heavy text in a file: `const X from "./x.md"` reads it verbatim';

/** `tokenize()`'s refusals, described. */
function lexErrors(source: string): Diagnostic[] {
  const result = tokenize(source);
  if (result.ok) return [];
  return result.error.map(described);
}

describe('D4: `r"…"` is refused, and names the two ways to keep a backslash', () => {
  it('refuses `r"C:\\path"` once, spanning `r` and the string, without copying it', () => {
    const source = 'persona E { intent: r"C:\\path\\docs" }';
    const errors = lexErrors(source);
    expect(errors).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_ESCAPE,
        ...at(source, 'r"'),
        message: 'PCL has no raw strings',
        suggestion: KEEP_BACKSLASHES,
      },
    ]);
    const result = tokenize(source);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.error[0]!.span!.end.offset).toBe(source.indexOf(' }'));
  });

  it('reads `r "x"` — `r` apart from the string — as a name and a string, not a raw string (C6)', () => {
    expect(lexErrors('persona E { intent: r "x" }')).toEqual([]);
  });

  it('gives an unknown escape the same two ways, at the backslash, naming no character of the string', () => {
    const source = 'persona E { intent: "C:\\path" }';
    expect(lexErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_ESCAPE,
        ...at(source, '\\p'),
        message:
          'Unknown escape sequence. Valid escapes are \\n \\t \\r \\0 \\b \\f \\v \\\\ \\\' \\" \\` \\$ \\xHH \\uHHHH \\u{H…}',
        suggestion: KEEP_BACKSLASHES,
      },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  D5 — `context` is a setting
// ─────────────────────────────────────────────────────────────────────────────

describe('D5: `context` at the head of a statement', () => {
  it('is refused at the word, naming the setting, memory { } and share { }', () => {
    const source = PERSONAS + 'context Session { x: 1 }';
    const place = at(source, 'context');
    expect(parseErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        ...place,
        message: `\`context\` is a persona setting, not a declaration at ${place.line}:${place.column}`,
        suggestion:
          'Write `context: standard` in the persona; what a persona sees of a session is `memory { }`, what it shares `share { }`',
      },
    ]);
  });

  it('leaves `context: standard` in a persona as it was', () => {
    expect(analysis('persona P { intent: "p" context: standard }')).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  D6 — no mixins
// ─────────────────────────────────────────────────────────────────────────────

describe('D6: `with` in a persona header', () => {
  it.each([
    'persona D extends A with B { intent: "d" }',
    'persona D with B { intent: "d" }',
    'persona D extends A implements I with B { intent: "d" }',
  ])('`%s` is refused at `with`', (declaration) => {
    const source = PERSONAS + 'interface I { intent: String }\n' + declaration;
    const place = at(source, 'with');
    expect(parseErrors(source)).toEqual([
      {
        code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
        ...place,
        message: `PCL has no mixins at ${place.line}:${place.column}`,
        suggestion:
          'Compose skill fragments with `requires(A, B)`, check a shape with `implements I`; `extends` takes one parent (ADR-010)',
      },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  C1 — a declaration read past an error is marked
// ─────────────────────────────────────────────────────────────────────────────

describe('C1: the parser marks a declaration it read past an error', () => {
  it('marks the router whose rule lost its predicate, and nothing else', () => {
    const program = parsed(router('{ x > 1, route: A }')).program;
    expect(
      program.statements.map((s) => [s.kind, s.recovered === true])
    ).toEqual([
      ['PersonaDeclaration', false],
      ['PersonaDeclaration', false],
      ['PersonaDeclaration', false],
      ['RouterDeclaration', true],
    ]);
  });

  it('carries the mark onto what `export` wraps, and onto a module holding it', () => {
    const program = parsed(
      PERSONAS +
        'export router R { rules: [ { x > 1, route: A } ] fallback: B }\n' +
        'module M { router S { rules: [ { y > 2, route: A } ] fallback: B } }'
    ).program;
    const exported = statement(program, 'ExportDeclaration');
    expect(exported.recovered).toBe(true);
    expect(exported.declaration!.recovered).toBe(true);
    const module = statement(program, 'ModuleDeclaration');
    expect(module.recovered).toBe(true);
    expect(module.body[0]!.recovered).toBe(true);
  });

  it('writes no mark on a clean parse: the key is absent, not false', () => {
    const program = parsed(router('{ topic: "x", route: A }')).program;
    for (const s of program.statements) expect('recovered' in s).toBe(false);
  });
});
