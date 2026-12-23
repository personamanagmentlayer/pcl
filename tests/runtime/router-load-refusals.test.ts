/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a router rule nothing may dispatch on is never loaded (ADR-076 C1–C5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * F1 (ADR-076 security review): a parse error inside a router rule made the
 * recovery drop the predicate and keep `route:`. A rule with no predicate
 * matches every request, `loadRouter` checked only the fallback, and so a
 * host that called `parse()` then `Runtime.load()` without reading
 * `value.errors` routed **every** request to the broken rule:
 *
 *   router R { rules: [ { confidence_threshold: 0.8, route: A } ] fallback: B }
 *   parse → E_PARSE_001; load → accepted; route('R', {}) → A, rule 0.
 *
 * Three guards close it, each held here by the test that falls without it:
 *
 * - C1 — the parser marks a declaration it read past an error, and
 *   `Runtime.load` refuses a marked declaration (as do the targets);
 * - C2 — `loadRouter` re-checks, by the reading the analyzer applies
 *   (`compose/router-rules`), a rule with no predicate, an unknown field, a
 *   value that is no word or string, an empty list, a priority outside the
 *   vocabulary — for a `.pcl`, a document and a hand-built AST;
 * - C3 — `load` refuses a team carrying a property (`config { }`).
 *
 * And the messages copy nothing written in a value (C5, C6).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { tokenize } from '../../src/lexer';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import {
  routerRuleMatches,
  validateRequestMetadata,
} from '../../src/runtime/router';
import { analyze } from '../../src/semantic';
import { analysedProgram } from '../helpers/analysed';

/**
 * The defence in depth of load under test: an AST nobody analysed, loaded
 * because the host says it analysed it (ADR-080 D3). Every re-check of load
 * still applies; only the analysis mark is waived.
 */
const BY_HOST = { analysed: 'by-host' } as const;

const PERSONAS =
  'persona A { intent: "a" }\npersona B { intent: "b" }\npersona C { intent: "c" }\n';

/** What `parse()` returned, read or not — the host this guards ignores errors. */
function parsedProgram(source: string): AST.Program {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value.program;
}

function parseErrorCodes(source: string): string[] {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value.errors.map((e) => e.code);
}

/** Loads without analysis; returns the refusal's message, or null. */
function loadRefusal(program: AST.Program): string | null {
  const runtime = createRuntime({});
  try {
    runtime.load(program, BY_HOST);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const router = (rules: string): string =>
  PERSONAS + `router R { rules: [ ${rules} ] fallback: B }`;

// ─────────────────────────────────────────────────────────────────────────────
//  Test 1 — parse alone, then load: refused, and nothing routes to the rule
// ─────────────────────────────────────────────────────────────────────────────

describe('a rule carrying 0.8, { a: 1 } or x > 1, parsed and loaded without analysis', () => {
  it.each([
    ['confidence_threshold: 0.8', 'E_SEMANTIC_051'],
    ['topic: 0.8', 'E_SEMANTIC_051'],
    ['topic: { a: 1 }', 'E_SEMANTIC_051'],
    ['topic: x > 1', 'E_SEMANTIC_051'],
  ])(
    '`%s` is refused by load (C2), and route() never selects A',
    (predicate, code) => {
      const source = router(`{ ${predicate}, route: A }`);
      // The parser reads each without error now: the analyzer's to name.
      expect(parseErrorCodes(source)).toEqual([]);
      const runtime = createRuntime({});
      expect(() => runtime.load(parsedProgram(source), BY_HOST)).toThrow(code);
      const decision = runtime.route('R', {});
      expect(decision.ok).toBe(false);
    }
  );

  it('`{ x > 1, route: A }` is a parse error, and load refuses the marked router (C1)', () => {
    const source = router('{ x > 1, route: A }');
    expect(parseErrorCodes(source)).toEqual(['E_PARSE_001']);
    const runtime = createRuntime({});
    expect(() => runtime.load(parsedProgram(source), BY_HOST)).toThrow(
      /Runtime\.load refuses a program the reader resumed past an error \(ADR-076 C1\)[\s\S]*RouterDeclaration at 4:1/
    );
    expect(runtime.route('R', {}).ok).toBe(false);
  });

  it('refuses the whole program before anything is installed', () => {
    const runtime = createRuntime({});
    expect(() =>
      runtime.load(parsedProgram(router('{ topic: 0.8, route: A }')), BY_HOST)
    ).toThrow();
    expect(runtime.hasPersona('A')).toBe(false);
    expect(runtime.hasPersona('B')).toBe(false);
  });

  it('refuses a faulty router inside a module, before anything is installed', () => {
    const runtime = createRuntime({});
    expect(() =>
      runtime.load(
        parsedProgram(
          PERSONAS +
            'module M { router S { rules: [ { topic: 0.8, route: A } ] fallback: B } }'
        ),
        BY_HOST
      )
    ).toThrow('Router "M::S" rule 1 gives a routing field a value');
    expect(runtime.hasPersona('A')).toBe(false);
  });

  it('refuses a marked workflow handed to saveWorkflow, not only to load', () => {
    const program = parsedProgram(PERSONAS + 'workflow W { steps: [A, B] }');
    const workflow = program.statements.find(
      (s) => s.kind === 'WorkflowDeclaration'
    ) as AST.WorkflowDeclaration;
    expect(workflow.recovered).toBe(true);
    expect(() => createRuntime({}).saveWorkflow(workflow)).toThrow(
      /Runtime\.saveWorkflow refuses a program the reader resumed past an error \(ADR-076 C1\)/
    );
  });

  it('names the marked declaration, not the program, when one carries the mark', () => {
    const runtime = createRuntime({});
    let message = '';
    try {
      runtime.load(parsedProgram(router('{ x > 1, route: A }')), BY_HOST);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('RouterDeclaration at 4:1');
    expect(message).not.toContain('Program at');
  });

  it('refuses a marked declaration in every target too: no document of it is written', () => {
    const program = parsedProgram(router('{ x > 1, route: A }'));
    expect(() => generateJSON(program)).toThrow(/ADR-076 C1/);
    expect(() => generateYAML(program)).toThrow(/ADR-076 C1/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 2 — a hand-built AST
// ─────────────────────────────────────────────────────────────────────────────

/** A clean program, its router's first rule rewritten by `edit`. */
function handBuilt(
  edit: (rule: { -readonly [K in keyof AST.RouterRule]: unknown }) => void
): AST.Program {
  const program = structuredClone(
    parsedProgram(router('{ topic: "billing", route: A }'))
  );
  const decl = program.statements.find(
    (s) => s.kind === 'RouterDeclaration'
  ) as AST.RouterDeclaration;
  edit(decl.rules[0] as never);
  return program;
}

const predicate = (field: string, values: unknown[]): unknown => ({
  kind: 'RouterPredicate',
  field: { kind: 'Identifier', name: field, span: null },
  values: values.map((value) => ({ kind: 'RouterPredicateValue', value })),
});

describe('loadRouter refuses a hand-built rule the analyzer would refuse (C2)', () => {
  it.each([
    [
      'no predicate',
      (rule: Record<string, unknown>) => (rule.predicates = []),
      'Router "R" rule 1 has no predicate, so it would match every request (E_SEMANTIC_049)',
    ],
    [
      'an unknown field',
      (rule: Record<string, unknown>) =>
        (rule.predicates = [predicate('complexity', ['high'])]),
      'Router "R" rule 1 constrains a field the router does not read (E_SEMANTIC_051)',
    ],
    [
      'an empty list',
      (rule: Record<string, unknown>) =>
        (rule.predicates = [predicate('topic', [])]),
      'Router "R" rule 1 constrains a field with no value, so it matches nothing (E_SEMANTIC_049)',
    ],
    [
      'a number where text belongs',
      (rule: Record<string, unknown>) =>
        (rule.predicates = [predicate('topic', [0.8])]),
      'Router "R" rule 1 gives a routing field a value that is not a word or a string (E_SEMANTIC_051)',
    ],
    [
      'a priority outside the vocabulary',
      (rule: Record<string, unknown>) =>
        (rule.predicates = [predicate('priority', ['critical'])]),
      'Router "R" rule 1 constrains priority with a value outside low, normal, high, urgent (E_SEMANTIC_051)',
    ],
    [
      'no target',
      (rule: Record<string, unknown>) => (rule.route = null),
      'Router "R" rule 1 names no target (E_SEMANTIC_049)',
    ],
  ])('%s', (_label, edit, message) => {
    expect(loadRefusal(handBuilt(edit))).toContain(message);
  });

  it('loads the untouched program, so each refusal above is the edit’s', () => {
    expect(loadRefusal(handBuilt(() => undefined))).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 3 — a document, read by parseSource and loaded without analysis
// ─────────────────────────────────────────────────────────────────────────────

const doc = (when: string): string =>
  `{"personas":{"A":{"intent":"a"},"B":{"intent":"b"}},` +
  `"routers":{"R":{"rules":[{"when":${when},"route":"A"}],"fallback":"B"}}}`;

function readDocument(source: string) {
  const result = parseSource(source, { file: 'program.json' });
  if (!result.ok) throw new Error('parseSource() is expected to return Ok');
  return result.value;
}

describe('a router document read by parseSource, then loaded', () => {
  it('with an unknown key in `when` — no reader error — is refused by load (C2)', () => {
    const read = readDocument(doc('{"confidence_threshold":["0.8"]}'));
    expect(read.errors).toEqual([]);
    expect(loadRefusal(read.program)).toContain(
      'Router "R" rule 1 constrains a field the router does not read (E_SEMANTIC_051)'
    );
  });

  it('with a number in `when` is refused: kept by nature, the router marked (C1, C4)', () => {
    const read = readDocument(doc('{"topic":[0.8]}'));
    expect(read.errors.map((e) => e.message)).toEqual([
      '"rules[0].when.topic" values must be strings',
    ]);
    const decl = read.program.statements.find(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration;
    expect(decl.recovered).toBe(true);
    expect(decl.rules[0]!.predicates[0]!.unroutable).toEqual([
      expect.objectContaining({ nature: 'number' }),
    ]);
    expect(loadRefusal(read.program)).toMatch(/ADR-076 C1/);
  });

  it('a clean router document carries no mark and loads', () => {
    const read = readDocument(doc('{"topic":["billing"]}'));
    expect(read.errors).toEqual([]);
    expect(loadRefusal(read.program)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 4 — `topic: 0.8`, `tags: 3`, `priority: 3`: E_SEMANTIC_051, and no export
// ─────────────────────────────────────────────────────────────────────────────

describe('a value of the wrong nature is never exported as text (C4)', () => {
  it.each(['topic: 0.8', 'tags: 3', 'priority: 3'])(
    '`%s`: E_SEMANTIC_051, and neither JSON nor YAML writes it',
    (written) => {
      const program = parsedProgram(router(`{ ${written}, route: A }`));
      const analysis = analyze(program);
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      expect(analysis.value.errors.map((e) => e.code)).toEqual([
        'E_SEMANTIC_051',
      ]);
      // Writing "0.8" would read back as the topic "0.8" — valid. Refused.
      for (const emit of [generateJSON, generateYAML]) {
        expect(() => emit(program)).toThrow(
          'holds a rule value that is not a word or a string (E_SEMANTIC_051)'
        );
      }
    }
  );

  it('the same router with words exports and reads back as valid', () => {
    const program = parsedProgram(router('{ topic: "billing", route: A }'));
    const read = readDocument(generateJSON(program));
    expect(read.errors).toEqual([]);
    expect(loadRefusal(read.program)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 5 — a team's config { }
// ─────────────────────────────────────────────────────────────────────────────

describe('a team carrying config { quorum: 2/3 } (C3)', () => {
  const source =
    PERSONAS +
    'team T { members: [A, B] merge: consensus config { quorum: 2/3 } }';

  it('is E_SEMANTIC_139 at analysis', () => {
    const analysis = analyze(parsedProgram(source));
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.code)).toEqual([
      'E_SEMANTIC_139',
    ]);
  });

  it('is refused by load without analysis, before anything is installed', () => {
    expect(parseErrorCodes(source)).toEqual([]);
    const runtime = createRuntime({});
    expect(() => runtime.load(parsedProgram(source), BY_HOST)).toThrow(
      'Team "T" carries a property, and a team has none: nothing would apply it (E_SEMANTIC_139)'
    );
    expect(runtime.hasPersona('A')).toBe(false);
  });

  it('loads once the setting is the clause it stands for', () => {
    expect(
      loadRefusal(
        parsedProgram(
          PERSONAS + 'team T { members: [A, B] merge: consensus quorum: 2/2 }'
        )
      )
    ).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 6 — nothing written in a value reaches a message
// ─────────────────────────────────────────────────────────────────────────────

/** Every message and suggestion `source` produces, from every phase. */
function everyMessage(source: string): string {
  const out: string[] = [];
  const lexed = tokenize(source);
  if (!lexed.ok) {
    out.push(...lexed.error.map((e) => e.message));
    return out.join('\n');
  }
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  out.push(...result.value.errors.map((e) => e.message));
  const analysis = analyze(result.value.program);
  if (analysis.ok) {
    out.push(...analysis.value.errors.map((e) => e.message));
    out.push(...analysis.value.warnings.map((e) => e.message));
  }
  out.push(loadRefusal(result.value.program) ?? '');
  return out.join('\n');
}

describe('a marker value never reaches a message or a suggestion (C5, C6)', () => {
  it.each([
    [
      'condition',
      router('{ condition: "MARKER_COND_7741", route: A }'),
      'MARKER_COND_7741',
    ],
    [
      'priority, a word',
      router('{ priority: MARKER_PRIO_9923, route: A }'),
      'MARKER_PRIO_9923',
    ],
    ['priority, a number', router('{ priority: 99231, route: A }'), '99231'],
    [
      'topic, a mapping',
      router('{ topic: { MARKER_MAP_3301: 1 }, route: A }'),
      'MARKER_MAP_3301',
    ],
    [
      'a raw string',
      PERSONAS + 'persona E { intent: r"C:\\MARKER_RAW_8812" }',
      'MARKER_RAW_8812',
    ],
    [
      'an unknown escape',
      PERSONAS + 'persona E { intent: "C:\\qMARKER_ESC_6610" }',
      'MARKER_ESC_6610',
    ],
    ['a hex escape', PERSONAS + 'persona E { intent: "\\xZQ" }', 'ZQ'],
    ['a unicode escape', PERSONAS + 'persona E { intent: "\\uWXYZ" }', 'WXYZ'],
    [
      'a request priority',
      PERSONAS +
        'workflow W { request { priority: MARKER_REQ_5150 } steps: A }',
      'MARKER_REQ_5150',
    ],
  ])('%s', (_label, source, marker) => {
    const messages = everyMessage(source);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages).not.toContain(marker);
  });

  it('a request key handed to the runtime is not copied either', () => {
    expect(() =>
      validateRequestMetadata({ MARKER_KEY_4410: 'x' }, 'Runtime.route')
    ).toThrow(/carries a key that is not a request field/);
    try {
      validateRequestMetadata({ MARKER_KEY_4410: 'x' }, 'Runtime.route');
    } catch (error) {
      expect((error as Error).message).not.toContain('MARKER_KEY_4410');
    }
  });

  it('a hand-built field name is not copied by load', () => {
    const refusal = loadRefusal(
      handBuilt(
        (rule) => (rule.predicates = [predicate('MARKER_FIELD_5520', ['x'])])
      )
    );
    expect(refusal).toContain('E_SEMANTIC_051');
    expect(refusal).not.toContain('MARKER_FIELD_5520');
  });
});

describe('the matcher never matches a value kept by its nature', () => {
  it('a rule whose topic lists "x" and a number does not match the topic "x"', () => {
    const rule = structuredClone(
      (
        parsedProgram(
          router('{ topic: ["x", 0.8], route: A }')
        ).statements.find(
          (s) => s.kind === 'RouterDeclaration'
        ) as AST.RouterDeclaration
      ).rules[0]!
    );
    expect(rule.predicates[0]!.values.map((v) => v.value)).toEqual(['x']);
    // Behind `load`, which refuses the rule first: one rule-level guard
    // more, so an unroutable value can never widen what a rule accepts.
    expect(routerRuleMatches(rule, { topic: 'x' })).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 7 — the skip of a value stops at the rule's own `}`
// ─────────────────────────────────────────────────────────────────────────────

describe('a value the router cannot hold is passed over to the end of its rule, no further', () => {
  it('keeps the next rule and the fallback whole', () => {
    const program = parsedProgram(
      PERSONAS +
        'router R { rules: [ { topic: { a: 1, b: [2, { c: 3 }] }, route: A }, { tags: ["x"], route: C } ] fallback: B }'
    );
    const decl = program.statements.find(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration;
    expect(decl.recovered).toBeUndefined();
    expect(decl.rules).toHaveLength(2);
    const [first, second] = decl.rules;
    expect(first!.route).not.toBeNull();
    expect(first!.predicates[0]!.unroutable).toEqual([
      expect.objectContaining({ nature: 'mapping' }),
    ]);
    expect(
      second!.predicates.map((p) => [
        p.field.name,
        p.values.map((v) => v.value),
      ])
    ).toEqual([['tags', ['x']]]);
    expect(second!.route).toMatchObject({
      ref: { type: 'id', id: { name: 'C' } },
    });
    expect(decl.fallback).toMatchObject({
      ref: { type: 'id', id: { name: 'B' } },
    });
  });

  it('stops a value inside a list at the list’s "]"', () => {
    const program = parsedProgram(
      router('{ tags: [1, "x"], route: A }, { topic: "y", route: C }')
    );
    const decl = program.statements.find(
      (s) => s.kind === 'RouterDeclaration'
    ) as AST.RouterDeclaration;
    expect(decl.rules).toHaveLength(2);
    const tags = decl.rules[0]!.predicates[0]!;
    expect(tags.values.map((v) => v.value)).toEqual(['x']);
    expect(tags.unroutable).toEqual([
      expect.objectContaining({ nature: 'number' }),
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Test 8 — a router accepted before routes exactly as before
// ─────────────────────────────────────────────────────────────────────────────

describe('an accepted router decides as it did', () => {
  const source =
    PERSONAS +
    `router Support {
  rules: [
    { priority: urgent, tags: ["incident"], route: C },
    { topic: ["billing", "invoices"], route: A },
    { tags: ["vip", "a, b"], route: C },
  ]
  fallback: B
}`;

  it('analyzes clean and loads', () => {
    const analysis = analyze(parsedProgram(source));
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors).toEqual([]);
    expect(loadRefusal(parsedProgram(source))).toBeNull();
  });

  it.each([
    [{ priority: 'urgent', tags: ['incident'] }, 'C', 0],
    [{ topic: 'Billing' }, 'A', 1],
    [{ topic: 'invoices', priority: 'low' }, 'A', 1],
    [{ tags: ['a, b'] }, 'C', 2],
    [{ priority: 'urgent' }, 'B', null],
    [{}, 'B', null],
  ] as const)('%o → %s (rule %s)', (metadata, target, rule) => {
    const runtime = createRuntime({});
    // An accepted program, loaded the ordinary way (ADR-080).
    runtime.load(analysedProgram(source));
    const decision = runtime.route('Support', metadata as never);
    if (!decision.ok) throw decision.error;
    expect([decision.value.target, decision.value.rule]).toEqual([
      target,
      rule,
    ]);
  });
});
