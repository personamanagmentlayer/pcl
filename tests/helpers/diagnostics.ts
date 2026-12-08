/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Test helpers — a parse or an analysis is judged by its diagnostics, not `ok`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parse()`, `parseSource()` and `analyze()` return `Ok` **with** their
 * diagnostics (`parseProgram()` answers `Err` when there is any): `ok` is false only when the lexer gave up, and
 * `analyze` never returns `Err`. A test asserting `expect(result.ok).toBe(true)`
 * therefore passed on input the parser refused — 250 tests did exactly that,
 * and 76 of them were "should parse X" tests on syntax that produced errors.
 *
 * These helpers make the diagnostics the thing asserted:
 *
 *   - `diagnosticsOf(result)` renders every error as `{ code, at, message }`,
 *     so a refusal test compares the exact code, position and actionable text;
 *   - `cleanParse` / `cleanAnalysis` assert that there are none and return the
 *     value, so a success test cannot pass on a program that was refused;
 *   - `renderSteps` prints a workflow expression fully parenthesised, so an
 *     operator test asserts the tree the parser built — precedence included —
 *     rather than the fact that it built one.
 *
 * `tests/vacuous-ok.test.ts` keeps the `.ok`-only pattern from coming back.
 *
 * @module tests/helpers/diagnostics
 */

import type * as AST from '../../src/ast';
import { parse, type ParseResult, type ParserOptions } from '../../src/parser';
import {
  analyze,
  type AnalysisResult,
  type AnalyzerOptions,
} from '../../src/semantic';
import type { PCLError, Result } from '../../src/types';

/** One diagnostic, as a test compares it. */
export interface Diagnostic {
  readonly code: string;
  /** `line:column` of the span's start, 1-based; `?` when there is no span. */
  readonly at: string;
  /** The first line of the message — the part that says what is wrong. */
  readonly message: string;
}

function render(error: PCLError): Diagnostic {
  const start = error.span?.start;
  return {
    code: error.code,
    at: start ? `${start.line}:${start.column}` : '?',
    message: error.message.split('\n')[0]!,
  };
}

/**
 * Every error a parse or an analysis produced, in order.
 *
 * An `Err` (the lexer gave up) is rendered the same way, so a refusal test
 * does not need to know which layer refused.
 */
export function diagnosticsOf(
  result: Result<{ readonly errors: readonly PCLError[] }, PCLError[]>
): Diagnostic[] {
  return result.ok ? result.value.errors.map(render) : result.error.map(render);
}

/** Every warning a parse or an analysis produced, in order. */
export function warningsOf(
  result: Result<{ readonly warnings: readonly PCLError[] }, PCLError[]>
): Diagnostic[] {
  return result.ok ? result.value.warnings.map(render) : [];
}

/** Parses `source`, asserts it produced no error, and returns the value. */
export function cleanParse(
  source: string,
  options?: ParserOptions
): ParseResult {
  const result = parse(source, options);
  expect(diagnosticsOf(result)).toEqual([]);
  if (!result.ok) throw new Error('unreachable: diagnostics were empty');
  return result.value;
}

/** Analyzes `program`, asserts it produced no error, and returns the value. */
export function cleanAnalysis(
  program: AST.Program,
  options?: AnalyzerOptions
): AnalysisResult {
  const result = analyze(program, options);
  expect(diagnosticsOf(result)).toEqual([]);
  if (!result.ok) throw new Error('unreachable: diagnostics were empty');
  return result.value;
}

/** Parses and analyzes `source`, asserting neither produced an error. */
export function cleanCompile(
  source: string,
  options?: AnalyzerOptions
): { readonly parsed: ParseResult; readonly analysis: AnalysisResult } {
  const parsed = cleanParse(source);
  return { parsed, analysis: cleanAnalysis(parsed.program, options) };
}

/** The diagnostics of parsing then analyzing `source`, by phase. */
export function compileDiagnostics(source: string): {
  readonly parse: Diagnostic[];
  readonly analyze: Diagnostic[];
} {
  const parsed = parse(source);
  if (!parsed.ok) return { parse: diagnosticsOf(parsed), analyze: [] };
  return {
    parse: diagnosticsOf(parsed),
    analyze: diagnosticsOf(analyze(parsed.value.program)),
  };
}

/**
 * Everything parsing then analyzing `source` reported: parse errors, analysis
 * errors and analysis warnings, each in order.
 */
export function compileReport(source: string): {
  readonly parse: Diagnostic[];
  readonly errors: Diagnostic[];
  readonly warnings: Diagnostic[];
} {
  const parsed = parse(source);
  if (!parsed.ok) {
    return { parse: diagnosticsOf(parsed), errors: [], warnings: [] };
  }
  const analysis = analyze(parsed.value.program);
  return {
    parse: diagnosticsOf(parsed),
    errors: diagnosticsOf(analysis),
    warnings: warningsOf(analysis),
  };
}

/** A runtime-condition or property expression, fully parenthesised. */
export function renderExpression(expression: AST.Expression): string {
  switch (expression.kind) {
    case 'Identifier':
      return expression.name;
    case 'NumberLiteral':
      return expression.raw;
    case 'StringLiteral':
      return JSON.stringify(expression.value);
    case 'BooleanLiteral':
      return String(expression.value);
    case 'NullLiteral':
      return 'null';
    case 'DurationLiteral':
      return `${expression.value}${expression.unit}`;
    case 'BinaryExpression':
      return `(${renderExpression(expression.left)} ${expression.operator} ${renderExpression(expression.right)})`;
    case 'UnaryExpression':
      return `${expression.operator}${renderExpression(expression.argument)}`;
    case 'MemberExpression':
      return `${
        expression.object.kind === 'QualifiedIdentifier'
          ? expression.object.parts.map((part) => part.name).join('::')
          : renderExpression(expression.object)
      }.${expression.property.name}`;
    case 'CallExpression':
      return `${renderExpression(expression.callee)}(${expression.arguments.map(renderExpression).join(', ')})`;
    case 'ParenthesizedExpression':
      return renderExpression(expression.expression);
    case 'ArrayExpression':
      return `[${expression.elements.map((element) => (element ? renderExpression(element as AST.Expression) : '')).join(', ')}]`;
    default:
      return `<${expression.kind}>`;
  }
}

function renderReference(reference: AST.PersonaReference): string {
  const ref = reference.ref;
  if (ref.type === 'id') return ref.id.name;
  if (ref.type === 'qualified')
    return ref.path.parts.map((p) => p.name).join('::');
  return `${ref.count.raw}x${ref.persona.name}`;
}

/**
 * A workflow `steps:` expression, fully parenthesised.
 *
 * Every binary combinator is wrapped, so `A -> B | C` renders as the tree the
 * parser built — `((A -> B) | C)` or `(A -> (B | C))` — and a precedence test
 * compares that, not a node count.
 */
export function renderSteps(expression: AST.WorkflowExpression): string {
  switch (expression.kind) {
    case 'WorkflowPersonaRef':
      return renderReference(expression.ref);
    case 'WorkflowSequenceExpr':
      return `(${expression.steps.map(renderSteps).join(' -> ')})`;
    case 'WorkflowParallelExpr':
      return `(${expression.branches.map(renderSteps).join(' || ')})`;
    case 'WorkflowChoiceExpr':
      return `(${expression.branches.map(renderSteps).join(' | ')})`;
    case 'WorkflowTransformExpr':
      return `transform(${renderSteps(expression.input)} => ${renderSteps(expression.output)})`;
    case 'WorkflowGroupExpr':
      return `group(${renderSteps(expression.expr)})`;
    case 'WorkflowConditionalExpr':
      return `if ${renderExpression(expression.condition)} then ${renderSteps(expression.then)}${expression.else ? ` else ${renderSteps(expression.else)}` : ''}`;
    case 'WorkflowLoopExpr': {
      const bound =
        expression.loopType === 'times'
          ? `times ${expression.count?.raw ?? '?'}`
          : expression.loopType === 'for'
            ? `for ${expression.variable?.name ?? '?'} in ${expression.iterable ? renderExpression(expression.iterable) : '?'}`
            : `${expression.loopType} ${expression.condition ? renderExpression(expression.condition) : '?'}`;
      return `loop(${renderSteps(expression.body)} ${bound})`;
    }
    case 'WorkflowCallExpr':
      return `${expression.callee.name}(${expression.arguments.map(renderExpression).join(', ')})`;
    case 'WorkflowMergeExpr':
      return `merge(${expression.mode.kind === 'SimpleMergeMode' ? expression.mode.mode : expression.mode.kind})`;
    case 'WorkflowAsyncPipeExpr':
      return `(${renderSteps(expression.left)} ~> ${renderSteps(expression.right)})`;
    case 'WorkflowBidirectionalExpr':
      return `(${renderSteps(expression.left)} <->${expression.maxIterations ? `(${expression.maxIterations.raw})` : ''} ${renderSteps(expression.right)})`;
    case 'WorkflowAccumulateExpr':
      return `(${expression.steps.map(renderSteps).join(' >>> ')})`;
    case 'WorkflowComposeExpr':
      return `(${expression.workflows
        .map((item) =>
          item.kind === 'Identifier' ? item.name : renderSteps(item)
        )
        .join(' :: ')})`;
    case 'WorkflowBreakStmt':
      return expression.label ? `break ${expression.label.name}` : 'break';
    case 'WorkflowContinueStmt':
      return expression.label
        ? `continue ${expression.label.name}`
        : 'continue';
    case 'WorkflowGateExpr':
      return `gate(${expression.gates.map((gate) => gate.name).join(', ')})`;
    case 'WorkflowRouteExpr':
      return `route(${expression.router.name})`;
    case 'WorkflowApprovalExpr': {
      const parts = [`"${expression.reason.value}"`];
      if (expression.within)
        parts.push(`${expression.within.value}${expression.within.unit}`);
      if (expression.decider?.kind === 'ApprovalRole')
        parts.push(`role("${expression.decider.value.value}")`);
      if (expression.decider?.kind === 'ApprovalAgent')
        parts.push(`agent(${expression.decider.persona.name})`);
      if (expression.decider?.kind === 'ApprovalRequester')
        parts.push('requester');
      return `approval(${parts.join(', ')})`;
    }
  }
}
