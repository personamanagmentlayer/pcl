/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What `loop … for x in e` iterates over, read against a workflow's input
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `loop Step for item in input` runs only over a list: the runtime evaluates
 * the iterable and refuses anything else (`'loop … for' expects a list`). A
 * workflow whose declared `input:` admits no list therefore has no input that
 * can run it — a string fails the loop, a list fails the input check (ADR-043
 * D7) — and the compiler is the only place that can say so before a run.
 *
 * The type read here is the one the run checks its input against
 * (`workflowInputReader`, shared with the runtime), never a second reading of
 * the declaration. Everything is conservative: a position whose value is not
 * provably the workflow's input, or an iterable whose type cannot be followed,
 * is left alone — a refusal here is a proof, not a guess.
 *
 * @module pcl/semantic/loop-iterable
 */

import type * as AST from '../ast';
import type { InputType } from '../compose/input-type';

/** An alias chain this deep is a cycle the analyzer refuses elsewhere. */
const MAX_ALIAS_DEPTH = 64;

/**
 * The `loop … for` expressions whose incoming value is the workflow's own
 * input — the value the run checked against `input:` — in the order they are
 * written. A position reached only through a previous step's output is not
 * one: there `input` is that output, whose type nothing declares.
 *
 * Fed positions follow the executor: the first step of a sequence, every
 * branch of `||`, `|` and an accumulate block, both branches of `if`, a
 * group, the left of `~>`, the left of `<->` (its first round), the first
 * operand of `::`, and the body of a `times`, `while` or `until` loop (its
 * first iteration). The body of a `for` loop receives an element instead.
 */
export function loopsFedByWorkflowInput(
  steps: AST.WorkflowExpression
): AST.WorkflowLoopExpr[] {
  const found: AST.WorkflowLoopExpr[] = [];
  visitFed(steps, found);
  return found;
}

function visitFed(
  expr: AST.WorkflowExpression,
  found: AST.WorkflowLoopExpr[]
): void {
  switch (expr.kind) {
    case 'WorkflowSequenceExpr': {
      const first = expr.steps[0];
      if (first !== undefined) visitFed(first, found);
      return;
    }
    case 'WorkflowParallelExpr':
    case 'WorkflowChoiceExpr':
      for (const branch of expr.branches) visitFed(branch, found);
      return;
    case 'WorkflowAccumulateExpr':
      for (const step of expr.steps) visitFed(step, found);
      return;
    case 'WorkflowConditionalExpr':
      visitFed(expr.then, found);
      if (expr.else) visitFed(expr.else, found);
      return;
    case 'WorkflowGroupExpr':
      visitFed(expr.expr, found);
      return;
    case 'WorkflowAsyncPipeExpr':
    case 'WorkflowBidirectionalExpr':
      visitFed(expr.left, found);
      return;
    case 'WorkflowComposeExpr': {
      const first = expr.workflows[0];
      if (first !== undefined && first.kind !== 'Identifier') {
        visitFed(first, found);
      }
      return;
    }
    case 'WorkflowLoopExpr':
      if (expr.loopType === 'for') found.push(expr);
      else visitFed(expr.body, found);
      return;
    default:
      return;
  }
}

/**
 * The type of `iterable` when it reads the loop's incoming value — `input`,
 * `result` (the same value in a `for` iterable), or a chain of fields of
 * either — or null when that type cannot be followed: another expression (an
 * index, a call), a field the type does not declare (`E_TYPE_004` is that
 * refusal), a union some member of which does not declare it.
 */
export function iterableType(
  iterable: AST.Expression,
  input: InputType
): InputType | null {
  switch (iterable.kind) {
    case 'ParenthesizedExpression':
      return iterableType(iterable.expression, input);
    case 'Identifier':
      return iterable.name === 'input' || iterable.name === 'result'
        ? input
        : null;
    case 'MemberExpression': {
      // A path (`M::Enum.Member`) names a literal, never the incoming value.
      if (iterable.object.kind === 'QualifiedIdentifier') return null;
      const object = iterableType(iterable.object, input);
      return object === null ? null : fieldOf(object, iterable.property.name);
    }
    default:
      return null;
  }
}

/**
 * The iterable as written, for the forms `iterableType` follows: a name, a
 * field chain, parentheses. Anything else is rendered by its kind.
 */
export function iterableSource(iterable: AST.Expression): string {
  switch (iterable.kind) {
    case 'ParenthesizedExpression':
      return `(${iterableSource(iterable.expression)})`;
    case 'Identifier':
      return iterable.name;
    case 'MemberExpression':
      return iterable.object.kind === 'QualifiedIdentifier'
        ? iterable.kind
        : `${iterableSource(iterable.object)}${iterable.optional ? '?.' : '.'}${iterable.property.name}`;
    default:
      return iterable.kind;
  }
}

function fieldOf(type: InputType, name: string): InputType | null {
  const resolved = unwrap(type);
  if (resolved === null) return null;
  switch (resolved.kind) {
    case 'object': {
      const field = resolved.fields.find(
        (candidate) => candidate.name === name
      );
      return field?.type ?? resolved.index;
    }
    case 'union': {
      const members = resolved.members.map((member) => fieldOf(member, name));
      return members.every((member): member is InputType => member !== null)
        ? { kind: 'union', members }
        : null;
    }
    case 'map': {
      // Every key a `Map` admits holds its value type (ADR-072).
      const key = unwrap(resolved.key);
      if (key === null) return null;
      if (key.kind === 'scalar' && key.name === 'String') return resolved.value;
      return key.kind === 'literals' && key.values.includes(name)
        ? resolved.value
        : null;
    }
    case 'result':
      // `ok` is in both branches; `value` and `error` in one only, as a union
      // some member of which does not declare the field.
      return name === 'ok' ? { kind: 'literals', values: [true, false] } : null;
    default:
      // `Option<T>` may be null, which has no field.
      return null;
  }
}

/**
 * Whether some value of `type` is a list — what a `for` iterable must be.
 * `Any` admits one; a union does when one of its members does; an
 * intersection only when each member does, since a value is a value of every
 * member. A scalar, a set of literals and an object admit none.
 */
export function admitsList(type: InputType): boolean {
  const resolved = unwrap(type);
  // An alias chain that never reaches a type is refused where it is written.
  if (resolved === null) return true;
  switch (resolved.kind) {
    case 'any':
    case 'array':
    case 'tuple':
    case 'set':
      return true;
    case 'union':
      return resolved.members.some(admitsList);
    case 'intersection':
      return resolved.members.every(admitsList);
    case 'option':
      return admitsList(resolved.inner);
    case 'never':
    case 'scalar':
    case 'literals':
    case 'enum':
    case 'object':
    case 'map':
    case 'result':
      return false;
    case 'alias':
      return true;
  }
}

/** An alias's target, through any chain of aliases; null past the bound. */
export function unwrap(type: InputType): InputType | null {
  let current = type;
  for (let depth = 0; current.kind === 'alias'; depth += 1) {
    if (depth >= MAX_ALIAS_DEPTH) return null;
    current = current.target();
  }
  return current;
}
