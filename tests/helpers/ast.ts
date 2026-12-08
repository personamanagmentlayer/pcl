/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — reaching into a parsed program without losing the check
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A `Program.statements` entry is a `Statement` union. Tests went straight to
 * `statement.body.members`, which compiled only because `tsconfig.json`
 * excluded `tests/`: the access was unchecked, and a parser change that made
 * the first statement something else would have produced `undefined is not an
 * object` instead of a readable failure.
 *
 * These helpers assert the node kind and return it narrowed, so a wrong kind
 * fails with the kind it actually got.
 *
 * @module tests/helpers/ast
 */

import type * as AST from '../../src/ast';
import type { ParseResult } from '../../src/parser';
import type { Result, Span } from '../../src/types';
import { expectOk } from './result';

/**
 * The program of a successful parse — one that reported no error.
 *
 * `parse()` returns `Ok` with its errors, so checking `ok` alone accepted a
 * program the parser had refused, and every structural assertion that
 * followed ran on whatever error recovery left behind. The errors are
 * compared whole, so a failure shows the code, position and message.
 */
export function programOf(result: Result<ParseResult, unknown>): AST.Program {
  const value = expectOk(result as Result<ParseResult, never>, 'parse');
  expect(
    value.errors.map((error) => ({
      code: error.code,
      at: error.span
        ? `${error.span.start.line}:${error.span.start.column}`
        : '?',
      message: error.message.split('\n')[0],
    }))
  ).toEqual([]);
  return value.program;
}

/**
 * Asserts a node is of one kind of its union and returns it narrowed.
 *
 * Replaces the pair tests wrote — `expect(node.kind).toBe('X')` and then a
 * property of `X` off the union — which reported `undefined is not an object`
 * instead of the kind the parser actually produced.
 */
export function asKind<
  N extends { readonly kind: string },
  K extends N['kind'],
>(node: N, kind: K, what = 'node'): Extract<N, { readonly kind: K }> {
  if (node.kind !== kind) {
    throw new Error(`Expected ${what} to be a ${kind}, got ${node.kind}`);
  }
  return node as Extract<N, { readonly kind: K }>;
}

/** Asserts an optional value is present and returns it non-null. */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${what} to be present, got ${String(value)}`);
  }
  return value;
}

/**
 * The span a fixture node carries.
 *
 * Every AST node declares one, and a node built without it fails anything that
 * reports a position — which is every diagnostic. Hand-written literal trees
 * omitted it silently while `tests/` was not type-checked.
 */
export const FIXTURE_SPAN: Span = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

/** `name` as an identifier node. */
export function identifier(name: string): AST.Identifier {
  return { kind: 'Identifier', name, span: FIXTURE_SPAN };
}

/** `name` as a persona reference. */
export function personaRef(name: string): AST.PersonaReference {
  return {
    kind: 'PersonaReference',
    ref: { type: 'id', id: identifier(name) },
    span: FIXTURE_SPAN,
  };
}

/** `name` as a workflow step that invokes a persona. */
export function stepRef(name: string): AST.WorkflowPersonaRef {
  return {
    kind: 'WorkflowPersonaRef',
    arguments: [],
    ref: personaRef(name),
    span: FIXTURE_SPAN,
  };
}

/** A `steps:` expression running `personas` under one combinator. */
export function stepsExpression(
  kind: 'WorkflowSequenceExpr' | 'WorkflowParallelExpr' | 'WorkflowChoiceExpr',
  personas: readonly string[]
): AST.WorkflowExpression {
  const steps = personas.map((persona) => stepRef(persona));

  if (kind === 'WorkflowParallelExpr') {
    return { kind, branches: steps, sync: true, span: FIXTURE_SPAN };
  }
  if (kind === 'WorkflowChoiceExpr') {
    return { kind, branches: steps, span: FIXTURE_SPAN };
  }
  return { kind, steps, span: FIXTURE_SPAN };
}

/**
 * A workflow declaration whose `steps:` is `steps`.
 *
 * The combinator is a parameter rather than assumed: a first version of this
 * helper rewrote three parallel workflows and three choices as sequences, and
 * five tests failed — the fixture's shape is the thing under test.
 */
export function workflowWith(
  name: string,
  steps: AST.WorkflowExpression,
  extraMembers: readonly AST.WorkflowMember[] = []
): AST.WorkflowDeclaration {
  return {
    kind: 'WorkflowDeclaration',
    decorators: [],
    modifiers: [],
    id: identifier(name),
    typeParameters: [],
    body: {
      kind: 'WorkflowBody',
      members: [
        { kind: 'WorkflowStepsDeclaration', steps, span: FIXTURE_SPAN },
        ...extraMembers,
      ],
      span: FIXTURE_SPAN,
    },
    span: FIXTURE_SPAN,
  };
}

/** Statement `index`, asserted to be of kind `kind`. */
export function statementOf<K extends AST.Statement['kind']>(
  result: Result<ParseResult, unknown>,
  kind: K,
  index = 0
): Extract<AST.Statement, { kind: K }> {
  const statements = programOf(result).statements;
  const statement = statements[index];

  if (statement === undefined) {
    throw new Error(
      `Expected a statement at index ${index}, but the program has ${statements.length}`
    );
  }
  if (statement.kind !== kind) {
    throw new Error(
      `Expected statement ${index} to be a ${kind}, got ${statement.kind}`
    );
  }
  return statement as Extract<AST.Statement, { kind: K }>;
}

/** Shorthands for the three declarations tests reach for most. */
export function personaOf(
  result: Result<ParseResult, unknown>,
  index = 0
): AST.PersonaDeclaration {
  return statementOf(result, 'PersonaDeclaration', index);
}

export function teamOf(
  result: Result<ParseResult, unknown>,
  index = 0
): AST.TeamDeclaration {
  return statementOf(result, 'TeamDeclaration', index);
}

export function workflowOf(
  result: Result<ParseResult, unknown>,
  index = 0
): AST.WorkflowDeclaration {
  return statementOf(result, 'WorkflowDeclaration', index);
}

/** The member of `workflow` whose kind is `kind`, asserted to be present. */
export function memberOf<K extends AST.WorkflowMember['kind']>(
  workflow: AST.WorkflowDeclaration,
  kind: K
): Extract<AST.WorkflowMember, { kind: K }> {
  const member = workflow.body.members.find((m) => m.kind === kind);

  if (member === undefined) {
    const present = workflow.body.members.map((m) => m.kind).join(', ');
    throw new Error(
      `Expected ${workflow.id.name} to declare a ${kind}; it declares ${present || 'nothing'}`
    );
  }
  return member as Extract<AST.WorkflowMember, { kind: K }>;
}

/**
 * The `steps:` expression of a workflow, optionally asserted to be of one kind.
 *
 * With a `kind`, it replaces the pair a test used to write — check `.kind`,
 * then read `.left` off the union — which type-checked nowhere and reported
 * `undefined` rather than the kind actually parsed.
 */
export function stepsOf(
  workflow: AST.WorkflowDeclaration
): AST.WorkflowExpression;
export function stepsOf<K extends AST.WorkflowExpression['kind']>(
  workflow: AST.WorkflowDeclaration,
  kind: K
): Extract<AST.WorkflowExpression, { kind: K }>;
export function stepsOf(
  workflow: AST.WorkflowDeclaration,
  kind?: AST.WorkflowExpression['kind']
): AST.WorkflowExpression {
  const steps = memberOf(workflow, 'WorkflowStepsDeclaration').steps;

  if (kind !== undefined && steps.kind !== kind) {
    throw new Error(
      `Expected the steps of ${workflow.id.name} to be a ${kind}, got ${steps.kind}`
    );
  }
  return steps;
}
