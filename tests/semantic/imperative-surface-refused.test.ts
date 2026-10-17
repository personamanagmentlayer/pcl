/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the imperative surface is refused, at every site it can be written
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-025 D2. `try`/`catch`, `match`, `if` and `for` statements, functions,
 * assignments, ternaries, index access and `let` all parsed, were consumed by
 * nothing, and the file reported `✓ Check passed`. Each is now refused by the
 * analyzer — not the parser — so the diagnostic carries the construct's exact
 * span.
 *
 * The table is organised by **site**, not by construct, because the defect
 * this replaces was a refusal at one site out of several: every construct was
 * probed at every place the grammar accepts it (top level, block, module,
 * `export`, the four declaration bodies, property values and every nesting of
 * them, decorator arguments, constraint values, enum initializers, `typeof`
 * types, and the three workflow condition positions). Each row asserts the
 * code **and** the exact source text the span covers.
 *
 * Two persona-body rows are regressions of their own: in a persona, team or
 * skill body a keyword was read as a property name, so `let y = 1` became two
 * properties (`let` and `y`) and `break` became one, accepted in silence.
 */

import { parse } from '../../src/parser';
import { desugarCapabilities } from '../../src/compose/capability-desugar';
import { analyze } from '../../src/semantic';
import { ErrorCode, type PCLError } from '../../src/types';

const REFUSED = ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED;
const VARIABLE = ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER;

const PERSONA = 'persona A { intent: "x" }\n';

/** A `fn` body full of what this file refuses everywhere else. */
const FN_BODY = '\n  let z = 1\n  if (x) { return z }\n';

function analysisOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(
    parsed.value.errors.map((error) => error.message),
    'the parser accepts the construct; refusing it is the analyzer’s job'
  ).toEqual([]);

  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const spanText = (source: string, error: PCLError): string =>
  source.slice(error.span!.start.offset, error.span!.end.offset);

const refusals = (errors: readonly PCLError[]) =>
  errors.filter((e) => e.code === REFUSED || e.code === VARIABLE);

/** [site, source, code, exact text under the span, construct named] */
type Row = readonly [string, string, string, string, string];

const STATEMENT_SITES: readonly Row[] = [
  ['top level: if', 'if (a) { b() }', REFUSED, 'if (a) { b() }', "'if'"],
  [
    'top level: try/catch/finally',
    'try { a() } catch (e: Error) { b() } finally { c() }',
    REFUSED,
    'try { a() } catch (e: Error) { b() } finally { c() }',
    "'try/catch'",
  ],
  ['top level: throw', 'throw failure', REFUSED, 'throw failure', "'throw'"],
  ['top level: return', 'return 1', REFUSED, 'return 1', "'return'"],
  [
    'top level: match statement',
    'match x { 1 => a, _ => b }',
    REFUSED,
    'match x { 1 => a, _ => b }',
    "'match'",
  ],
  [
    'top level: for … in',
    'for i in xs { a() }',
    REFUSED,
    'for i in xs { a() }',
    "'for … in'",
  ],
  [
    'top level: for … of',
    'for i of xs { a() }',
    REFUSED,
    'for i of xs { a() }',
    "'for … of'",
  ],
  [
    'top level: C-style for',
    'for (let i = 0; i < 3; i++) { a() }',
    REFUSED,
    'for (let i = 0; i < 3; i++) { a() }',
    "'for'",
  ],
  [
    'top level: while',
    'while (x) { a() }',
    REFUSED,
    'while (x) { a() }',
    "'while'",
  ],
  ['top level: loop', 'loop { a() }', REFUSED, 'loop { a() }', "'loop { }'"],
  ['top level: break', 'break', REFUSED, 'break', "'break'"],
  ['top level: continue', 'continue', REFUSED, 'continue', "'continue'"],
  ['top level: let', 'let x = 1', VARIABLE, 'let x = 1', "'let'"],
  ['top level: var', 'var x = 1', VARIABLE, 'var x = 1', "'var'"],
  ['top level: const', 'const x = 1', VARIABLE, 'const x = 1', "'const'"],
  ['top level: assignment', 'x = 1', REFUSED, 'x = 1', "'assignment'"],
  ['top level: increment', 'x++', REFUSED, 'x++', "'++'"],
  ['top level: bare expression', 'f(1)', REFUSED, 'f(1)', "'bare expression'"],
  [
    'a statement-level block, refused whole',
    '{ if (a) { b() } }',
    REFUSED,
    '{ if (a) { b() } }',
    "'{ } block'",
  ],
  [
    'a block holding a persona (invisible to the runtime)',
    '{ persona A { intent: "x" } }',
    REFUSED,
    '{ persona A { intent: "x" } }',
    "'{ } block'",
  ],
  ['inside a module', 'module m { let x = 1 }', VARIABLE, 'let x = 1', "'let'"],
  [
    'inside a module: if',
    'module m { if (a) { b() } }',
    REFUSED,
    'if (a) { b() }',
    "'if'",
  ],
  ['behind export: let', 'export let x = 1', VARIABLE, 'let x = 1', "'let'"],
  [
    'behind export: try',
    'export try { a() } catch (e) { b() }',
    REFUSED,
    'try { a() } catch (e) { b() }',
    "'try/catch'",
  ],
  [
    'export of a bare name (exported nothing, silently)',
    `${PERSONA}export A`,
    REFUSED,
    'export A',
    "'export A'",
  ],
];

const BODY_SITES: readonly Row[] = [
  [
    'persona body: let (was two silent properties)',
    'persona A { intent: "x"\n let y = 1 }',
    VARIABLE,
    'let y = 1',
    "'let'",
  ],
  [
    'persona body: const with a type',
    'persona A { intent: "x"\n const y: String = "a" }',
    VARIABLE,
    'const y: String = "a"',
    "'const'",
  ],
  [
    'persona body: break (was a silent property)',
    'persona A { intent: "x"\n break }',
    REFUSED,
    'break',
    "'break'",
  ],
  [
    'persona body: if',
    'persona A { intent: "x"\n if (a) { b() } }',
    REFUSED,
    'if (a) { b() }',
    "'if'",
  ],
  [
    'persona body: try',
    'persona A { intent: "x"\n try { a() } catch (e) { b() } }',
    REFUSED,
    'try { a() } catch (e) { b() }',
    "'try/catch'",
  ],
  [
    'persona body: return',
    'persona A { intent: "x"\n return 1 }',
    REFUSED,
    'return 1',
    "'return'",
  ],
  [
    'nested persona body',
    'persona A { intent: "x"\n persona B { let y = 1 } }',
    VARIABLE,
    'let y = 1',
    "'let'",
  ],
  [
    'team body',
    `${PERSONA}team T { members: [A]\n let y = 1 }`,
    VARIABLE,
    'let y = 1',
    "'let'",
  ],
  [
    'skill body',
    'skill S { instructions: "x"\n let y = 1 }',
    VARIABLE,
    'let y = 1',
    "'let'",
  ],
  [
    'workflow body (was a parse error)',
    `${PERSONA}workflow W { steps: A\n let y = 1 }`,
    VARIABLE,
    'let y = 1',
    "'let'",
  ],
];

const VALUE_SITES: readonly Row[] = [
  [
    'persona property: ternary',
    `${PERSONA}persona B { tone: a ? b : c }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'persona property: if expression',
    `${PERSONA}persona B { tone: if a then "x" else "y" }`,
    REFUSED,
    'if a then "x" else "y"',
    "'if … then … else'",
  ],
  [
    'persona property: index',
    `${PERSONA}persona B { model: xs[0] }`,
    REFUSED,
    'xs[0]',
    "'index access [ ]'",
  ],
  [
    'persona property: match expression',
    `${PERSONA}persona B { tone: match x { 1 => "a", _ => "b" } }`,
    REFUSED,
    'match x { 1 => "a", _ => "b" }',
    "'match'",
  ],
  [
    'persona property: anonymous function',
    `${PERSONA}persona B { handler: fn (x: String) { return x } }`,
    REFUSED,
    'fn (x: String) { return x }',
    "'anonymous function'",
  ],
  [
    'persona property: arrow function',
    `${PERSONA}persona B { handler = (x) => x }`,
    REFUSED,
    '(x) => x',
    "'arrow function'",
  ],
  [
    'persona property: async arrow function',
    `${PERSONA}persona B { handler: async (x) => x }`,
    REFUSED,
    'async (x) => x',
    "'arrow function'",
  ],
  [
    'persona property: object method',
    `${PERSONA}persona B { cfg = { run(x) { return x } } }`,
    REFUSED,
    'run(x) { return x }',
    "'object method'",
  ],
  [
    'persona property: assignment',
    `${PERSONA}persona B { tone = a = 1 }`,
    REFUSED,
    'a = 1',
    "'assignment'",
  ],
  [
    'persona property: await',
    `${PERSONA}persona B { cfg: await fetch() }`,
    REFUSED,
    'await fetch()',
    "'await'",
  ],
  [
    'persona property: yield',
    `${PERSONA}persona B { cfg: yield value }`,
    REFUSED,
    'yield value',
    "'yield'",
  ],
  [
    'persona property: decrement',
    `${PERSONA}persona B { cfg: x-- }`,
    REFUSED,
    'x--',
    "'--'",
  ],
  [
    'array element',
    `${PERSONA}persona B { list = [a ? b : c] }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'object value',
    `${PERSONA}persona B { cfg: { k: xs[0] } }`,
    REFUSED,
    'xs[0]',
    "'index access [ ]'",
  ],
  [
    'call argument',
    `${PERSONA}persona B { cfg: f(a ? b : c) }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'spread argument',
    `${PERSONA}persona B { cfg: f(...xs[0]) }`,
    REFUSED,
    'xs[0]',
    "'index access [ ]'",
  ],
  [
    'template literal',
    `${PERSONA}persona B { cfg: \`x\${a ? b : c}\` }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'team property',
    `${PERSONA}team T { members: [A]\n strategy: a ? b : c }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'skill property',
    'skill S { instructions: "x"\n level: a ? b : c }',
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'decorator argument',
    '@d(a ? b : c)\npersona A { intent: "x" }',
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'constraint value',
    'persona A { intent: "x"\n max_length: 5\n constraints { max_length <= a ? 1 : 2 } }',
    REFUSED,
    'a ? 1 : 2',
    "'a ? b : c'",
  ],
  [
    'enum initializer',
    'enum E { A = a ? 1 : 2 }',
    REFUSED,
    'a ? 1 : 2',
    "'a ? b : c'",
  ],
  [
    'typeof type',
    'type T = typeof (a ? b : c)',
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
];

/**
 * Workflow conditions are also checked against what the runtime evaluator
 * applies (`E_SEMANTIC_019`). A refused construct must be reported once,
 * under its own code — never a second time as an unsupported condition.
 */
const WORKFLOW_SITES: readonly Row[] = [
  [
    'workflow when: ternary',
    `${PERSONA}workflow W { when: a ? b : c\n steps: A }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'workflow when: index',
    `${PERSONA}workflow W { when: input[0]\n steps: A }`,
    REFUSED,
    'input[0]',
    "'index access [ ]'",
  ],
  [
    'workflow when: await',
    `${PERSONA}workflow W { when: await input\n steps: A }`,
    REFUSED,
    'await input',
    "'await'",
  ],
  [
    'workflow if-step condition',
    `${PERSONA}workflow W { steps: if a ? b : c then A }`,
    REFUSED,
    'a ? b : c',
    "'a ? b : c'",
  ],
  [
    'workflow loop condition',
    `${PERSONA}workflow W { steps: loop A while x = 1 }`,
    REFUSED,
    'x = 1',
    "'assignment'",
  ],
  [
    'workflow call argument',
    `${PERSONA}workflow W { steps: f((x) => x) }`,
    REFUSED,
    '(x) => x',
    "'arrow function'",
  ],
];

describe('ADR-025 D2 — the imperative surface is refused', () => {
  describe.each([
    ['statement positions', STATEMENT_SITES],
    ['declaration bodies', BODY_SITES],
    ['value positions', VALUE_SITES],
    ['workflow positions', WORKFLOW_SITES],
  ] as const)('%s', (_group, rows) => {
    it.each(rows)('%s', (_site, source, code, text, construct) => {
      const { errors } = analysisOf(source);

      const found = refusals(errors);
      expect(found.map((e) => e.code)).toEqual([code]);
      expect(spanText(source, found[0]!)).toBe(text);
      expect(found[0]!.message).toContain(construct);
      // The message carries a replacement, not just a verdict.
      expect(found[0]!.message).toContain('Suggestion:');

      // No cascade out of refused code, and no second report of the same
      // mistake under the workflow-condition code.
      // `Unknown identifier` is reported under E_TYPE_001.
      expect(errors.map((e) => e.code)).not.toContain(ErrorCode.TYPE_MISMATCH);
      expect(errors.map((e) => e.code)).not.toContain(
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY
      );
    });
  });

  describe('each refusal names the declarative form that replaces it', () => {
    it.each([
      ['try { a() } catch (e) { b() }', 'on_failure'],
      ['throw failure', 'fallback: Persona'],
      ['if (a) { b() }', '<->(N)'],
      ['match x { 1 => a }', 'router'],
      [`${PERSONA}persona B { h = (x) => x }`, 'capabilities/<name>.ts'],
      ['x = 1', '`name: value`'],
      [`${PERSONA}persona B { tone: a ? b : c }`, 'router'],
      ['let x = 1', '`type`'],
      [`${PERSONA}export A`, '`export { A }`'],
    ])('%s → %s', (source, replacement) => {
      const { errors } = analysisOf(source);
      expect(refusals(errors)[0]!.message).toContain(replacement);
    });
  });

  it('reports the outermost construct once, not every statement inside it', () => {
    const source =
      'if (a) {\n  let y = 1\n  try { b() } catch (e) { throw e }\n}';
    const { errors } = analysisOf(source);

    expect(errors.map((e) => e.code)).toEqual([REFUSED]);
    expect(spanText(source, errors[0]!)).toBe(source);
  });

  it('reports the precise construct of a bare expression, not "bare expression"', () => {
    const { errors } = analysisOf('count = count + 1');

    expect(errors.map((e) => e.code)).toEqual([REFUSED]);
    expect(errors[0]!.message).toContain("'assignment'");
  });

  /**
   * A `fn` is the desugar's (ADR-026): its body is E_SEMANTIC_060 and nothing
   * else, wherever the `fn` is written. With an implementation present, so
   * that E_SEMANTIC_061 does not fire, the body is the **only** diagnostic.
   */
  it.each([
    ['top level', `fn f(x: String) -> { y: String } {${FN_BODY}}`],
    [
      'in a persona',
      `persona A { intent: "x"\n fn f(x: String) -> { y: String } {${FN_BODY}} }`,
    ],
    [
      'in a nested persona',
      `persona A { intent: "x"\n persona B { intent: "y"\n fn f(x: String) -> { y: String } {${FN_BODY}} } }`,
    ],
    [
      'in a module',
      `module m { fn f(x: String) -> { y: String } {${FN_BODY}} }`,
    ],
    ['behind export', `export fn f(x: String) -> { y: String } {${FN_BODY}}`],
  ])(
    'the desugar leaves no fn %s for a later pass to meet',
    (_site, source) => {
      // The analyzer's `fn` collection and checking branches were deleted on
      // this precondition: after the desugar, no FunctionDeclaration and no
      // MethodDeclaration remains anywhere a later pass can reach.
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const { program } = desugarCapabilities(parsed.value.program);

      const survivors: string[] = [];
      const stack: unknown[] = [program];
      while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
          stack.push(...node);
        } else if (node && typeof node === 'object') {
          const kind = (node as { kind?: unknown }).kind;
          if (kind === 'FunctionDeclaration' || kind === 'MethodDeclaration') {
            survivors.push(kind);
          }
          for (const [key, child] of Object.entries(node)) {
            if (key !== 'span') stack.push(child);
          }
        }
      }
      expect(survivors).toEqual([]);
    }
  );

  it.each([
    ['top level', `fn f(x: String) -> { y: String } {${FN_BODY}}`],
    [
      'in a persona',
      `persona A { intent: "x"\n fn f(x: String) -> { y: String } {${FN_BODY}} }`,
    ],
    [
      'in a nested persona',
      `persona A { intent: "x"\n persona B { intent: "y"\n fn f(x: String) -> { y: String } {${FN_BODY}} } }`,
    ],
    [
      'in a module',
      `module m { fn f(x: String) -> { y: String } {${FN_BODY}} }`,
    ],
    ['behind export', `export fn f(x: String) -> { y: String } {${FN_BODY}}`],
  ])('a fn with a body %s yields exactly E_SEMANTIC_060', (_site, source) => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const analysis = analyze(parsed.value.program, {
      capabilityImplementations: {
        resolve: (name) => [`/p/capabilities/${name}.ts`],
        candidates: (name) => [`/p/capabilities/${name}.ts`],
      },
    });
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');

    expect(analysis.value.errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_FN_CARRIES_A_BODY,
    ]);
  });

  /**
   * A statement keyword followed by `:`, `=` or `?` is a property name, as it
   * always was: the disambiguation that routes `let y` to a declaration must
   * not swallow a manifest key that happens to be spelled like a keyword.
   */
  it.each(['match', 'return', 'loop', 'for'])(
    'still reads `%s:` in a persona body as a property',
    (keyword) => {
      const source = `persona A { intent: "x"\n ${keyword}: "value" }`;
      const { errors } = analysisOf(source);
      expect(refusals(errors)).toEqual([]);
    }
  );
});

describe('ADR-025 D2 — what the workflow evaluator consumes stays accepted', () => {
  /**
   * Binary, call, member, unary and parenthesized expressions are the five the
   * runtime evaluator applies (`src/runtime/workflow/expression-evaluator.ts`).
   * Every one of them, in every condition position, analyzes clean.
   */
  it.each([
    [
      'when',
      'when: !isEmpty(input) && (length(input.items) > 2 - 1 || -input.n < 0)\n steps: A',
    ],
    [
      'if step',
      'steps: if isDefined(result.x) && !(result.score < 1) then A else B',
    ],
    [
      'loop until',
      'steps: loop A until isDefined(result.done) || result.n >= 3',
    ],
    [
      'loop while',
      'steps: loop A while (result.pending == true) && -result.n != 0',
    ],
  ])('in a %s condition', (_position, body) => {
    const source = `${PERSONA}persona B { intent: "y" }\nworkflow W {\n ${body}\n}`;
    const { errors, warnings } = analysisOf(source);

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('accepts them as property values too', () => {
    const { errors } = analysisOf(
      'persona A { intent: "x"\n max_length = (10 * 2) + -1 }'
    );
    expect(refusals(errors)).toEqual([]);
  });
});
