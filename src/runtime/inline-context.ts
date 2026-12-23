/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inline workflow analysed in the runtime's context (ADR-080 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `workflow A -> B` and `workflow A -> B as X` build a workflow from a
 * command. `Runtime.saveWorkflow` and `runWorkflow(declaration)` require a
 * declaration `analyze()` accepted (ADR-080 D2), and a command's workflow
 * cannot be analysed alone: its steps name what the runtime holds. It is
 * analysed in the runtime's context instead — the programs the runtime
 * loaded, **as `analyze()` accepted them** (their origins: before values were
 * folded and `fn` desugared), with the swaps and saves since, and the new
 * declaration — with every resolution replayed from the journals of those
 * analyses: no file is read (D6).
 *
 * This module holds the pure parts: the bounds a command is held to before
 * any analysis (B1), the approval rule, and the synthetic program.
 *
 * @module pcl/runtime/inline-context
 */

import type * as AST from '../ast';
import { workflowChildExpressions } from '../ast';
import { workflowApprovalSteps } from '../compose/approval-decider';
import type { AnalysisOrigin } from '../compose/analysed';

/** The bounds of an inline workflow, checked before any analysis (B1, B2). */
export const INLINE_WORKFLOW_LIMITS = Object.freeze({
  /** Nodes of the step expression. */
  maxNodes: 64,
  /** Depth of the step expression. */
  maxDepth: 8,
  /** Characters of the name `as X`. */
  maxName: 64,
  /** Inline workflows a runtime keeps, without eviction. */
  maxSaved: 64,
});

/** The step expression of a workflow declaration, or null when it has none. */
function stepsOf(decl: AST.WorkflowDeclaration): AST.WorkflowExpression | null {
  for (const member of decl.body.members) {
    if (member.kind === 'WorkflowStepsDeclaration') {
      return (member as AST.WorkflowStepsDeclaration).steps;
    }
  }
  return null;
}

/**
 * Why an inline workflow is refused before any analysis, or null (B1): its
 * step expression past 64 nodes or 8 levels, its name past 64 characters, an
 * approval step with no timeout of its own. Counted with a stop: an
 * expression is never walked past the bound. Fixed words, no step copied.
 */
export function inlineBoundsRefusal(
  decl: AST.WorkflowDeclaration
): string | null {
  if (decl.id.name.length > INLINE_WORKFLOW_LIMITS.maxName) {
    return `the name of an inline workflow is at most ${INLINE_WORKFLOW_LIMITS.maxName} characters`;
  }
  const steps = stepsOf(decl);
  if (steps === null) return 'an inline workflow has steps';
  let nodes = 0;
  let deep = false;
  const walk = (expr: AST.WorkflowExpression, depth: number): void => {
    if (nodes > INLINE_WORKFLOW_LIMITS.maxNodes || deep) return;
    nodes += 1;
    if (depth > INLINE_WORKFLOW_LIMITS.maxDepth) {
      deep = true;
      return;
    }
    for (const child of workflowChildExpressions(expr)) walk(child, depth + 1);
  };
  walk(steps, 1);
  if (nodes > INLINE_WORKFLOW_LIMITS.maxNodes) {
    return `an inline workflow's steps are at most ${INLINE_WORKFLOW_LIMITS.maxNodes} nodes`;
  }
  if (deep) {
    return `an inline workflow's steps nest at most ${INLINE_WORKFLOW_LIMITS.maxDepth} levels`;
  }
  // Each context approval was checked against its own program's default; an
  // inline one has no program, so it carries its own timeout (D6).
  if (workflowApprovalSteps(decl).some((step) => step.within === null)) {
    return 'an approval in an inline workflow names its own timeout: approval("…", 30m)';
  }
  return null;
}

/** The name a top-level statement declares, for "a later one replaces it". */
function declaredName(statement: AST.Statement): string | null {
  if (statement.kind === 'ExportDeclaration') {
    const inner = (statement as AST.ExportDeclaration).declaration;
    return inner === null ? null : declaredName(inner);
  }
  const id = (statement as { readonly id?: { readonly name?: unknown } }).id;
  return typeof id?.name === 'string' ? id.name : null;
}

/** What the runtime holds, as the context of an analysis. */
export interface InlineContext {
  /** The origins of every program the runtime loaded, in load order. */
  readonly origins: readonly AnalysisOrigin[];
  /**
   * Top-level declarations a swap or a save replaced since, by name, in
   * their accepted form — or added, for a saved workflow no program declares.
   */
  readonly overrides: ReadonlyMap<string, AST.Statement>;
  /** Top-level names the runtime no longer holds (an unloaded team, a deleted workflow). */
  readonly removed: ReadonlySet<string>;
}

/**
 * The statements of the runtime's context, as their analyses accepted them:
 * each origin's in load order, imports left out (the merged closure the
 * runtime holds, D6); a later declaration of a top-level name replaces an
 * earlier one, as a later load does; then the overrides; then what was
 * removed is left out. Each statement is a copy: an analysis of the context
 * marks nothing the runtime holds.
 */
export function contextStatements(
  context: InlineContext,
  without: ReadonlySet<string> = new Set()
): AST.Statement[] {
  const named = new Map<string, AST.Statement>();
  const unnamed: AST.Statement[] = [];
  for (const origin of context.origins) {
    for (const statement of origin.program.statements) {
      if (statement.kind === 'ImportDeclaration') continue;
      const name = declaredName(statement);
      if (name === null) unnamed.push(statement);
      else {
        named.delete(name);
        named.set(name, statement);
      }
    }
  }
  for (const [name, statement] of context.overrides) {
    named.delete(name);
    named.set(name, statement);
  }
  const kept: AST.Statement[] = [...unnamed];
  for (const [name, statement] of named) {
    if (context.removed.has(name) || without.has(name)) continue;
    kept.push(statement);
  }
  return kept.map((statement) => structuredClone(statement));
}

/**
 * The synthetic program an analysis in context runs on: the context's
 * statements, and the new declaration — the very object that will be stored
 * and run, so the mark `analyze()` puts on it is the mark that is checked.
 */
export function syntheticProgram(
  statements: readonly AST.Statement[],
  declaration: AST.WorkflowDeclaration | null
): AST.Program {
  return {
    kind: 'Program',
    statements:
      declaration === null ? [...statements] : [...statements, declaration],
    comments: [],
    span: declaration?.span ?? {
      start: { line: 1, column: 1, offset: 0 },
      end: { line: 1, column: 1, offset: 0 },
    },
  };
}

/**
 * Every span object of a declaration's nodes. An analysis reports an error
 * on the span of the node it judged: an error whose span is not one of these
 * fell on another declaration, whose content the refusal does not repeat
 * (I4). Identity, not position: a command's line and a file's line can share
 * offsets, never span objects — an error with a copied span counts as
 * another declaration's, the closed side.
 */
export function ownSpans(
  declaration: AST.WorkflowDeclaration
): ReadonlySet<object> {
  const spans = new Set<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'span' && value !== null && typeof value === 'object')
        spans.add(value);
      else visit(value);
    }
  };
  visit(declaration);
  return spans;
}

/**
 * Every name a declaration's steps could reach — each string under a `name`
 * key of its subtree. An over-approximation, on purpose: a name counted that
 * the steps do not depend on only makes a workflow stale sooner (I1).
 */
export function namesReached(
  declaration: AST.WorkflowDeclaration
): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'name' && typeof value === 'string') names.add(value);
      else if (key !== 'span') visit(value);
    }
  };
  visit(declaration.body);
  return names;
}

/**
 * Which saved inline workflows a change of the workflow `changed` makes
 * stale (I1): those whose steps reach it, directly or through another inline
 * workflow — a fixed point over at most {@link INLINE_WORKFLOW_LIMITS}
 * `maxSaved` declarations.
 */
export function inlineDependents(
  inline: ReadonlyMap<string, AST.WorkflowDeclaration>,
  changed: string
): ReadonlySet<string> {
  const reached = new Map(
    [...inline].map(([name, decl]) => [name, namesReached(decl)])
  );
  const affected = new Set<string>([changed]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, names] of reached) {
      if (affected.has(name)) continue;
      if ([...names].some((reachedName) => affected.has(reachedName))) {
        affected.add(name);
        grew = true;
      }
    }
  }
  return affected;
}

/** The top-level origin form of `name` among `origins`, or null. */
export function originStatement(
  origins: readonly AnalysisOrigin[],
  name: string,
  kind: AST.Statement['kind']
): AST.Statement | null {
  let found: AST.Statement | null = null;
  for (const origin of origins) {
    for (const statement of origin.program.statements) {
      const inner =
        statement.kind === 'ExportDeclaration'
          ? (statement as AST.ExportDeclaration).declaration
          : statement;
      if (
        inner !== null &&
        inner.kind === kind &&
        declaredName(inner) === name
      ) {
        found = inner;
      }
    }
  }
  return found;
}
