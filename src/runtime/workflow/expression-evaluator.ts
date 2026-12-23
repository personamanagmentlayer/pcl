/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Workflow Condition Evaluator
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Evaluates `when`, `if` and loop conditions by walking the AST — no `eval`,
 * no `Function`, no access to anything but the values the executor provides
 * (`input`, `result`, `iteration`).
 *
 * It fails closed: an unsupported expression, operator, function or an
 * unknown identifier throws {@link WorkflowConfigurationError}. The previous
 * evaluator returned `false` with a console warning, which silently skipped
 * branches and turned `until` loops into loops that ran to the global cap.
 *
 * Member access reads own properties only, so `__proto__` or `constructor`
 * cannot reach prototypes.
 *
 * @module @pcl/runtime/workflow/expression-evaluator
 */

import type * as AST from '../../ast';
import { unfoldedNamedValue } from '../../ast';
import { CONDITION_FUNCTION_NAMES } from '../../types';
import { WorkflowConfigurationError } from './errors';

export type ConditionContext = Readonly<Record<string, unknown>>;

type ConditionFunction = (typeof CONDITION_FUNCTION_NAMES)[number];

/**
 * Keyed by the closed list `src/types` declares — the list a constant may
 * not be named after (ADR-042 D3) — so a function added here and not there,
 * or the reverse, does not compile.
 */
const FUNCTIONS: Readonly<
  Record<ConditionFunction, (args: unknown[]) => unknown>
> = {
  length: ([value]) =>
    typeof value === 'string' || Array.isArray(value) ? value.length : 0,
  isEmpty: ([value]) =>
    value === null ||
    value === undefined ||
    ((typeof value === 'string' || Array.isArray(value)) && value.length === 0),
  isNull: ([value]) => value === null || value === undefined,
  isDefined: ([value]) => value !== null && value !== undefined,
};

export class ExpressionEvaluator {
  evaluateCondition(
    expr: AST.Expression,
    context: ConditionContext,
    position: string
  ): boolean {
    return Boolean(this.evaluate(expr, context, position));
  }

  evaluate(
    expr: AST.Expression,
    context: ConditionContext,
    position = 'condition'
  ): unknown {
    switch (expr.kind) {
      case 'BooleanLiteral':
        return (expr as AST.BooleanLiteral).value;
      case 'NumberLiteral':
        return (expr as AST.NumberLiteral).value;
      case 'StringLiteral':
        return (expr as AST.StringLiteral).value;
      case 'NullLiteral':
        return null;

      case 'ParenthesizedExpression':
        return this.evaluate(
          (expr as AST.ParenthesizedExpression).expression,
          context,
          position
        );

      case 'Identifier': {
        const name = (expr as AST.Identifier).name;
        if (!Object.prototype.hasOwnProperty.call(context, name)) {
          throw new WorkflowConfigurationError(
            `'${name}' is not available in a ${position} condition; available: ${Object.keys(context).join(', ')}`
          );
        }
        return context[name];
      }

      case 'BinaryExpression':
        return this.evaluateBinary(
          expr as AST.BinaryExpression,
          context,
          position
        );

      case 'UnaryExpression': {
        const unary = expr as AST.UnaryExpression;
        const operand = this.evaluate(unary.argument, context, position);
        switch (unary.operator) {
          case '!':
            return !operand;
          case '-':
            return -(operand as number);
          case '+':
            return +(operand as number);
          default:
            throw unsupported(`operator '${unary.operator}'`, position);
        }
      }

      // Folded by `Runtime.load` into the literal each names (ADR-042 D5): one
      // reaching here was never folded, and is refused rather than read.
      case 'TemplateLiteral':
      case 'PathExpression':
        throw new WorkflowConfigurationError(
          unfoldedNamedValue(`${expr.kind} in a ${position} condition`).message
        );

      case 'MemberExpression': {
        const member = expr as AST.MemberExpression;
        // `Runtime.load` replaces `Review::Channel.Email` by its literal
        // (ADR-041 A5): a path reaching here was never resolved.
        if (member.object.kind === 'QualifiedIdentifier') {
          throw new WorkflowConfigurationError(
            `Unresolved path '${member.object.parts.map((part) => part.name).join('::')}.${member.property.name}' in a ${position} condition: the program was not loaded through resolveNamedValues`
          );
        }
        const object = this.evaluate(member.object, context, position);
        if (object === null || object === undefined) return null;
        const property = member.property.name;
        const target = typeof object === 'object' ? object : Object(object);
        return Object.prototype.hasOwnProperty.call(target, property)
          ? (target as Record<string, unknown>)[property]
          : undefined;
      }

      case 'CallExpression': {
        const call = expr as AST.CallExpression;
        const name =
          call.callee.kind === 'Identifier'
            ? (call.callee as AST.Identifier).name
            : null;
        const fn =
          name !== null && Object.prototype.hasOwnProperty.call(FUNCTIONS, name)
            ? FUNCTIONS[name as ConditionFunction]
            : null;
        if (!fn) {
          throw unsupported(
            `function call${name ? ` '${name}'` : ''}`,
            position
          );
        }
        return fn(
          call.arguments.map((arg) => this.evaluate(arg, context, position))
        );
      }

      default:
        throw unsupported(`expression ${expr.kind}`, position);
    }
  }

  private evaluateBinary(
    expr: AST.BinaryExpression,
    context: ConditionContext,
    position: string
  ): unknown {
    // Short-circuit like the source language suggests.
    if (expr.operator === '&&') {
      return (
        Boolean(this.evaluate(expr.left, context, position)) &&
        Boolean(this.evaluate(expr.right, context, position))
      );
    }
    if (expr.operator === '||') {
      return (
        Boolean(this.evaluate(expr.left, context, position)) ||
        Boolean(this.evaluate(expr.right, context, position))
      );
    }

    const left = this.evaluate(expr.left, context, position);
    const right = this.evaluate(expr.right, context, position);

    switch (expr.operator) {
      case '==':
        return left === right;
      case '!=':
        return left !== right;
      case '<':
        return (left as number) < (right as number);
      case '<=':
        return (left as number) <= (right as number);
      case '>':
        return (left as number) > (right as number);
      case '>=':
        return (left as number) >= (right as number);
      case '+':
        return (left as number) + (right as number);
      case '-':
        return (left as number) - (right as number);
      case '*':
        return (left as number) * (right as number);
      case '/':
        return (left as number) / (right as number);
      case '%':
        return (left as number) % (right as number);
      default:
        throw unsupported(`operator '${expr.operator}'`, position);
    }
  }
}

function unsupported(
  what: string,
  position: string
): WorkflowConfigurationError {
  return new WorkflowConfigurationError(
    `Unsupported ${what} in a ${position} condition`
  );
}
