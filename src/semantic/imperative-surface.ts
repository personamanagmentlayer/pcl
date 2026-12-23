/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The imperative surface the grammar parses and the language refuses
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-025 D2. The grammar accepts `try`/`catch`, `match`, `if` and `for` as
 * statements, functions, assignments, ternaries and `let` — and nothing
 * consumes any of them. They parsed, were discarded, and the file reported
 * `✓ Check passed`. Each is now refused **here**, in the analyzer, not in the
 * parser: the parser keeps producing the node so the refusal carries its exact
 * span and the LSP can underline it (ADR-025, option A rejected).
 *
 * The search is structural rather than a list of sites: it visits every node
 * of the program, so a refused construct is found wherever the grammar lets it
 * be written — top level, a block, a module, an `export`, a persona or team
 * body, a property value, a decorator argument, a workflow condition, a call
 * argument. A list of sites would be the partial fix this module exists to
 * avoid: a refusal that held at four of six reachable sites.
 *
 * A bare expression written as a statement (`foo()` on its own line) is the
 * same defect under another node — parsed, evaluated by nothing — and is
 * refused with them.
 *
 * It reports the **outermost** refused construct and does not descend into it:
 * an `if` whose body holds a `let` is one refusal, because removing the `if`
 * removes the `let`. Two exceptions are not searched, each refused elsewhere —
 * a command (`E_SEMANTIC_026`, ADR-007) and a `fn` body, which the `fn` rewrite
 * reports whole as `E_SEMANTIC_060` (ADR-026).
 *
 * What stays accepted: the five expressions the workflow evaluator applies —
 * binary, call, member, unary and parenthesized
 * (`src/runtime/workflow/expression-evaluator.ts`) — with literals,
 * identifiers, arrays, objects and templates as values. `await`, `yield`, `++`
 * and `--` are spelled as unary operators, and are refused like the constructs
 * they are.
 *
 * @module @pcl/semantic/imperative-surface
 */

import type * as AST from '../ast';
import type { Span } from '../types';
import { CAPABILITY_IMPLEMENTATION_DIR } from '../types';

/** Which of the two ADR-025 diagnostics a refused construct receives. */
export type ImperativeRefusalKind = 'construct' | 'variable';

/** One refused construct, with what replaces it. */
export interface ImperativeRefusal {
  readonly kind: ImperativeRefusalKind;
  /** How the author wrote it: `try`, `let`, `a ? b : c`, `arrow function`. */
  readonly construct: string;
  /** Why nothing can consume it. */
  readonly reason: string;
  /** The declarative form that says what the author meant. */
  readonly replacement: string;
  readonly span: Span;
}

const FAILURE =
  'failure handling in PCL is declared, not programmed: the runtime applies it and its worst case is known before a run';
const FAILURE_FIX =
  'Declare it on the workflow: `retry { max_attempts: 3 }`, `fallback: Persona`, or `on_failure: fail` / `on_failure: escalate(Persona, 2)` (ADR-003)';

const STEP =
  'a PCL file declares; it has no execution step that could run a statement, so it would be parsed and discarded';
const STEP_FIX =
  'Choose with a workflow `when:` or an `if <condition> then A else B` step, and repeat with `A <->(N) B` or `loop A times N` — the bounded forms whose worst case the compiler knows (ADR-002)';

const FUNCTION = 'a function is a computation, and a PCL file carries no code';
const FUNCTION_FIX = `Declare its signature with \`fn name(arg: Type) -> { field: Type }\` and implement it in ${CAPABILITY_IMPLEMENTATION_DIR}/<name>.ts: the host runs it, and the runtime validates its arguments and its result (ADR-026)`;

const MUTATION = 'nothing can change once declared in a declarative file';
const MUTATION_FIX = 'Write the value once, where it is used: `name: value`';

const CHOICE =
  'nothing evaluates a conditional value: a property is read as written, and the workflow evaluator does not apply one';
const CHOICE_FIX =
  'Write the value itself. A choice that depends on the input is a workflow `if <condition> then A else B` step, or a `router` that picks the persona (ADR-018)';

const ASYNC =
  'a PCL file runs nothing, so it has nothing to wait for or to suspend; every invocation is mediated by the runtime';
const ASYNC_FIX = `Declare the operation as a capability (\`fn name(arg: Type) -> { field: Type }\`, implemented in ${CAPABILITY_IMPLEMENTATION_DIR}/<name>.ts) and grant it with \`capabilities: [name]\`: the runtime invokes it`;

interface Reason {
  readonly construct: string;
  readonly reason: string;
  readonly replacement: string;
}

/** Every node kind refused whatever its operator, with its explanation. */
const REFUSED_KINDS: Readonly<Partial<Record<string, Reason>>> = {
  TryStatement: {
    construct: 'try/catch',
    reason: FAILURE,
    replacement: FAILURE_FIX,
  },
  ThrowStatement: {
    construct: 'throw',
    reason: FAILURE,
    replacement: FAILURE_FIX,
  },
  IfStatement: { construct: 'if', reason: STEP, replacement: STEP_FIX },
  ForStatement: { construct: 'for', reason: STEP, replacement: STEP_FIX },
  ForInStatement: {
    construct: 'for … in',
    reason: STEP,
    replacement: STEP_FIX,
  },
  ForOfStatement: {
    construct: 'for … of',
    reason: STEP,
    replacement: STEP_FIX,
  },
  WhileStatement: { construct: 'while', reason: STEP, replacement: STEP_FIX },
  LoopStatement: { construct: 'loop { }', reason: STEP, replacement: STEP_FIX },
  BreakStatement: { construct: 'break', reason: STEP, replacement: STEP_FIX },
  ContinueStatement: {
    construct: 'continue',
    reason: STEP,
    replacement: STEP_FIX,
  },
  ReturnStatement: {
    construct: 'return',
    reason: STEP,
    replacement:
      'A persona states its output with `output:` on a workflow, and a capability returns from its implementation file, not from PCL',
  },
  MatchStatement: {
    construct: 'match',
    reason: 'nothing evaluates a match',
    replacement:
      'To pick a persona from the request, declare a `router` (ADR-018); to pick a value, write the value',
  },
  MatchExpression: {
    construct: 'match',
    reason: 'nothing evaluates a match',
    replacement:
      'To pick a persona from the request, declare a `router` (ADR-018); to pick a value, write the value',
  },
  IfExpression: {
    construct: 'if … then … else',
    reason: CHOICE,
    replacement: CHOICE_FIX,
  },
  ConditionalExpression: {
    construct: 'a ? b : c',
    reason: CHOICE,
    replacement: CHOICE_FIX,
  },
  IndexExpression: {
    construct: 'index access [ ]',
    reason:
      'nothing evaluates an index: the workflow evaluator does not apply one, so a condition holding it would fail at run time',
    replacement:
      'Read a field with member access (`input.field`), or test the whole value with length(…), isEmpty(…), isNull(…) or isDefined(…)',
  },
  FunctionExpression: {
    construct: 'anonymous function',
    reason: FUNCTION,
    replacement: FUNCTION_FIX,
  },
  ArrowFunctionExpression: {
    construct: 'arrow function',
    reason: FUNCTION,
    replacement: FUNCTION_FIX,
  },
  ObjectMethodProperty: {
    construct: 'object method',
    reason: FUNCTION,
    replacement: FUNCTION_FIX,
  },
  // Reached only in statement position: every other block is the body of a
  // construct refused whole above it, or of a `fn`, which is not searched.
  BlockStatement: {
    construct: '{ } block',
    reason:
      'nothing reads what a block holds: a declaration inside one is invisible to the runtime and to every target',
    replacement:
      'Write the declarations at the top level of the file, or inside a `module`',
  },
  AssignmentExpression: {
    construct: 'assignment',
    reason: MUTATION,
    replacement: MUTATION_FIX,
  },
  // `steps: A -> Name(x)`. Analysed clean, then thrown by the executor as "not
  // supported by the runtime": the refusal belongs here, before any run.
  WorkflowCallExpr: {
    construct: 'call step Name(…)',
    reason:
      'a workflow step names a persona, a team, a router or a declared workflow, and nothing runs a call',
    replacement: `Name the persona or team itself as the step (\`A -> B\`), chain a declared workflow with \`::\`, or declare the computation as a capability (\`fn name(arg: Type) -> { field: Type }\`, implemented in ${CAPABILITY_IMPLEMENTATION_DIR}/<name>.ts) and grant it to the persona that needs it with \`capabilities: [name]\``,
  },
};

/** Unary operators that are not computations but statements in disguise. */
const REFUSED_UNARY: Readonly<Partial<Record<string, Reason>>> = {
  '++': { construct: '++', reason: MUTATION, replacement: MUTATION_FIX },
  '--': { construct: '--', reason: MUTATION, replacement: MUTATION_FIX },
  await: { construct: 'await', reason: ASYNC, replacement: ASYNC_FIX },
  yield: { construct: 'yield', reason: ASYNC, replacement: ASYNC_FIX },
};

/**
 * Kinds this search leaves to the diagnostic that already refuses them whole:
 * a command statement (ADR-007 D1, E_SEMANTIC_026).
 */
const REFUSED_ELSEWHERE: ReadonlySet<string> = new Set(['CommandStatement']);

const VARIABLE_REASON =
  'PCL holds no state: a declaration reads a name fixed at compile time, never one that changes';
const VARIABLE_FIX =
  'Write `const Name = …`: PCL names a value, it never reassigns one (ADR-042). Read it as `${Name}` in a template, or as `Name` where a value is written';

/** The E_SEMANTIC_063 words for a refusal, whichever phase found it. */
export function imperativeRefusalText(refusal: ImperativeRefusal): string {
  return refusal.kind === 'variable'
    ? `'${refusal.construct}' declares a reassignable variable, and ${refusal.reason}`
    : `'${refusal.construct}' is not part of PCL: ${refusal.reason}`;
}

/**
 * A word that opens no statement the grammar keeps — an `else` with no `if`
 * before it, a `switch (…) { … }` — refused by the parser, the only phase
 * that sees it, with the words the analyzer gives an `if`.
 */
export function orphanControlRefusal(
  word: 'else' | 'switch',
  span: Span
): ImperativeRefusal {
  return {
    kind: 'construct',
    construct: word,
    reason: STEP,
    replacement: STEP_FIX,
    span,
  };
}

/**
 * The refusal a node receives, or null when the node is accepted.
 */
function imperativeRefusal(node: {
  readonly kind: string;
  readonly span: Span;
}): ImperativeRefusal | null {
  if (node.kind === 'VariableDeclaration') {
    const declaration = node as AST.VariableDeclaration;
    // `const` is a `ConstDeclaration` once parsed; the old node carrying
    // `const` exists only in an AST built by hand, and `findRefusedForms`
    // refuses its form (E_SEMANTIC_146).
    if (declaration.declarationKind === 'const') return null;
    return {
      kind: 'variable',
      construct: declaration.declarationKind,
      reason: VARIABLE_REASON,
      replacement: VARIABLE_FIX,
      span: node.span,
    };
  }

  const reason = reasonFor(node);
  return reason ? { kind: 'construct', ...reason, span: node.span } : null;
}

/**
 * A bare expression in statement position: `foo()` or `1 / 0` on a line of
 * its own. Nothing evaluates it. When the expression is itself refused — an
 * assignment, `x++` — that more precise refusal is the one reported.
 */
const BARE_EXPRESSION: Reason = {
  construct: 'bare expression',
  reason: 'nothing evaluates an expression written as a statement',
  replacement:
    'Put the value in the declaration that uses it (`name: value`), or remove the line',
};

/**
 * `export Name`: the grammar reads the name as an expression statement, so the
 * line exported nothing — and said nothing. It is the bare-expression defect,
 * written where an author has a clear intent, so it gets its own words.
 */
function exportOfAName(node: AST.ExportDeclaration): Reason | undefined {
  const inner = node.declaration;
  if (inner?.kind !== 'ExpressionStatement') return undefined;
  const expression = (inner as AST.ExpressionStatement).expression;
  if (expression.kind !== 'Identifier') return undefined;
  const name = (expression as AST.Identifier).name;
  return {
    construct: `export ${name}`,
    reason:
      'a name after `export` is read as an expression, so the line exports nothing',
    replacement: `Write \`export { ${name} }\`, or export the declaration itself: \`export persona ${name} { … }\``,
  };
}

function reasonFor(node: { readonly kind: string }): Reason | undefined {
  switch (node.kind) {
    case 'UnaryExpression':
      return REFUSED_UNARY[(node as AST.UnaryExpression).operator];
    case 'ExportDeclaration':
      return exportOfAName(node as AST.ExportDeclaration);
    case 'ExpressionStatement':
      return reasonFor((node as AST.ExpressionStatement).expression)
        ? undefined
        : BARE_EXPRESSION;
    default:
      return REFUSED_KINDS[node.kind];
  }
}

/**
 * True when {@link findImperativeConstructs} refuses this node, without
 * building the refusal: inference asks it of every expression it visits.
 */
export function isRefusedImperative(node: { readonly kind: string }): boolean {
  return node.kind === 'VariableDeclaration' || reasonFor(node) !== undefined;
}

/**
 * Declarations whose `body` is the `fn` rewrite's to refuse, as
 * `E_SEMANTIC_060` (ADR-026): searching it too would report one body twice.
 */
const BODY_REFUSED_ELSEWHERE: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'MethodDeclaration',
]);

function isNode(value: unknown): value is AST.ASTNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

/**
 * Every outermost refused construct of a program, in source order.
 *
 * Iterative with an explicit stack, so a deeply nested file cannot overflow
 * the call stack; linear in the size of the tree, and keeps nothing once it
 * returns.
 */
export function findImperativeConstructs(
  program: AST.Program
): ImperativeRefusal[] {
  const found: ImperativeRefusal[] = [];
  const stack: unknown[] = [program];

  while (stack.length > 0) {
    const value = stack.pop();

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      continue;
    }
    if (!isNode(value)) continue;
    if (REFUSED_ELSEWHERE.has(value.kind)) continue;

    const refusal = imperativeRefusal(value);
    if (refusal) {
      found.push(refusal);
      continue;
    }

    const skipBody = BODY_REFUSED_ELSEWHERE.has(value.kind);
    const children = Object.entries(value).filter(
      ([key, child]) =>
        key !== 'span' &&
        !(skipBody && key === 'body') &&
        typeof child === 'object' &&
        child !== null
    );
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]![1]);
  }

  return found;
}
