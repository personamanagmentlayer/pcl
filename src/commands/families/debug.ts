/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The debug family (ADR-007 D5/D6, ROADMAP 7.11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `inspect`, `stack`, `watch`, `unwatch` and `eval` read state that already
 * exists. `breakpoint` and `step` refuse, naming what they would need — a step
 * debugger over the runtime is a subsystem, not a command, and ADR-007 D6
 * recorded that as a decision rather than letting the pair parse and do
 * nothing.
 *
 * **`eval` evaluates a PCL expression** against the runtime's state, through
 * the same strict evaluator workflow conditions use — the one that refuses
 * what it does not support instead of returning `false`. No JavaScript is
 * parsed, no function is constructed, and the expression can read only the
 * values assembled in {@link debugContext} (ADR-001, ADR-007 D5).
 *
 * @module @pcl/commands/families/debug
 */

import type * as AST from '../../ast';
import { ExpressionEvaluator } from '../../runtime/workflow/expression-evaluator';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';

export function executeDebug(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  switch (command.subKind) {
    case 'enable':
    case 'disable':
      return toggle(context, command.subKind === 'enable');

    case 'inspect':
      return inspect(context, command);

    case 'stack':
      return stack(context);

    case 'watch':
      return watch(context, command);

    case 'unwatch':
      return unwatch(context, command);

    case 'eval':
      return evaluate(context, command);

    case 'breakpoint':
    case 'step':
      // ADR-007 D6: named, not faked. A breakpoint needs a stepper that can
      // hold *inside* a step and inspect its frame; the runtime can hold
      // between steps (`workflow pause`) and nothing more.
      return failed(
        `"debug ${command.subKind}" is not implemented`,
        'It needs a step debugger over the runtime — holding inside a step, not between two (ADR-007 D6). ' +
          '`/persona workflow pause` holds a run at the next step boundary, and `/persona debug inspect` reads state'
      );
  }
}

function toggle(context: CommandContext, enabled: boolean): CommandResult {
  const { session } = context;
  if (session.debugging === enabled) {
    return noop(`Debugging was already ${enabled ? 'on' : 'off'}`, {
      debugging: enabled,
    });
  }

  session.debugging = enabled;
  if (!enabled) session.debugWatches.clear();

  return done(
    enabled
      ? 'Debugging on; watched expressions are evaluated by /persona debug watch'
      : 'Debugging off; watched expressions were cleared',
    { debugging: enabled }
  );
}

/** `debug inspect X` — a persona, a team or a workflow, whichever `X` names. */
function inspect(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const name = targetName(command);
  const { runtime } = context;

  const persona = runtime.getPersona(name);
  if (persona) {
    const state = persona.getState();
    return noop(
      [
        `persona ${state.name} (${state.active ? 'active' : 'inactive'})`,
        `  memory:   ${state.memory.shortTerm.length} message(s), ${state.memory.context.size} context, ${state.memory.facts.size} fact(s)`,
        `  stats:    ${state.stats.messagesProcessed} processed, ${state.stats.tokensUsed} token(s), ${state.stats.activationCount} activation(s)`,
        `  provider: ${persona.getProvider()?.name ?? '(none)'}`,
        `  contract: ${
          state.config.verify.length === 0
            ? '(none)'
            : state.config.verify.map((v) => v.name).join(', ')
        }`,
      ].join('\n'),
      {
        kind: 'persona',
        name: state.name,
        active: state.active,
        messages: state.memory.shortTerm.length,
        stats: state.stats,
      }
    );
  }

  const team = runtime.getTeam(name);
  if (team) {
    const state = team.getState();
    return noop(
      [
        `team ${state.name}`,
        `  members: ${state.members.map((m) => m.name).join(', ')}`,
        `  merge:   ${state.config.mergeMode}`,
        `  stats:   ${state.stats.requestsProcessed} request(s), ${state.stats.conflictsResolved} conflict(s) resolved`,
      ].join('\n'),
      { kind: 'team', name: state.name, members: state.members.length }
    );
  }

  const workflow = runtime.getWorkflow(name);
  if (workflow) {
    return noop(
      `workflow ${name}: ${workflow.body.members.length} declaration(s)`,
      { kind: 'workflow', name }
    );
  }

  return failed(
    `Nothing named "${name}" is loaded`,
    'inspect reads a persona, a team or a workflow'
  );
}

/** `debug stack` — the runs in progress and the step each is on. */
function stack(context: CommandContext): CommandResult {
  const runs = [...context.runtime.getRunningWorkflows()];

  if (runs.length === 0) {
    return noop('No workflow is running, so there is no stack', { frames: [] });
  }

  const frames = runs.map(([id, executor]) => {
    const state = executor.getState();
    const steps = state?.steps ?? [];
    const current = steps[steps.length - 1];
    return {
      run: id,
      workflow: state?.name ?? '(unknown)',
      status: state?.status ?? 'unknown',
      paused: executor.isPaused(),
      step: current?.name ?? null,
      stepStatus: current?.status ?? null,
      index: state?.currentStep ?? 0,
    };
  });

  return noop(
    frames
      .map((frame) =>
        `${frame.run} (${frame.workflow}) ${frame.status}${frame.paused ? ' paused' : ''} at #${frame.index} ${frame.step ?? ''} ${frame.stepStatus ?? ''}`.trimEnd()
      )
      .join('\n'),
    { frames }
  );
}

/** `debug watch EXPR` — remember an expression and report it now. */
function watch(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const { session } = context;
  const expression = command.target as AST.Expression;
  const label = describeExpression(expression);

  if (
    !session.debugWatches.has(label) &&
    session.debugWatches.size >= SESSION_LIMITS.watches
  ) {
    return failed(
      `A session watches at most ${SESSION_LIMITS.watches} expressions`,
      'Drop one first: /persona debug unwatch <name>'
    );
  }

  const value = evaluateExpression(context, expression);
  if ('error' in value) return value.error;

  session.debugWatches.set(label, expression);
  return done(`Watching ${label} = ${display(value.value)}`, {
    watch: label,
    value: value.value,
  });
}

function unwatch(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const name = targetName(command);
  return context.session.debugWatches.delete(name)
    ? done(`Stopped watching ${name}`, { watch: name })
    : noop(`${name} was not being watched`, {
        watch: name,
        watching: [...context.session.debugWatches.keys()],
      });
}

/** `debug eval EXPR` — a PCL expression, never JavaScript (ADR-007 D5). */
function evaluate(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const expression = command.target as AST.Expression;
  const value = evaluateExpression(context, expression);
  if ('error' in value) return value.error;

  return noop(`${describeExpression(expression)} = ${display(value.value)}`, {
    expression: describeExpression(expression),
    value: value.value,
  });
}

/**
 * Evaluates an expression as a check, for `test assert`.
 *
 * Exported so the test family reads an expression with the same evaluator and
 * the same context `debug eval` uses: one meaning for an expression, whichever
 * command carries it.
 */
export function evaluateForAssertion(
  context: CommandContext,
  expression: AST.Expression
): { value: boolean } | { error: CommandResult } {
  const outcome = evaluateExpression(context, expression);
  return 'error' in outcome ? outcome : { value: Boolean(outcome.value) };
}

function evaluateExpression(
  context: CommandContext,
  expression: AST.Expression
): { value: unknown } | { error: CommandResult } {
  try {
    const evaluator = new ExpressionEvaluator();
    return {
      value: evaluator.evaluate(expression, debugContext(context), 'debug'),
    };
  } catch (error) {
    return {
      error: failed(
        error instanceof Error ? error.message : String(error),
        'A debug expression reads runtime state: personas, teams, workflows, session'
      ),
    };
  }
}

/**
 * Everything a debug expression can read.
 *
 * Plain data, assembled fresh on each evaluation: the evaluator reads own
 * properties only, so nothing here exposes a method, a provider, a persona's
 * memory contents, or a way to reach the runtime.
 */
function debugContext(
  context: CommandContext
): Readonly<Record<string, unknown>> {
  const { runtime, session } = context;
  const personas = runtime.getAllPersonas().map((p) => p.getState());
  const teams = runtime.getAllTeams().map((t) => t.getState());

  return {
    personas: {
      count: personas.length,
      active: personas.filter((p) => p.active).length,
      names: personas.map((p) => p.name),
      tokens: personas.reduce((sum, p) => sum + p.stats.tokensUsed, 0),
      messages: personas.reduce((sum, p) => sum + p.stats.messagesProcessed, 0),
      verified: personas.filter((p) => p.config.verify.length > 0).length,
    },
    teams: {
      count: teams.length,
      names: teams.map((t) => t.name),
      requests: teams.reduce((sum, t) => sum + t.stats.requestsProcessed, 0),
    },
    workflows: {
      count: runtime.getWorkflowNames().length,
      names: runtime.getWorkflowNames(),
      running: runtime.getRunningWorkflows().size,
    },
    session: {
      commands: session.historyEntries.length,
      tracing: session.tracing,
      auditing: session.auditing,
      snapshots: session.snapshots.listSnapshots().length,
      watching: session.watchedEvents.size,
    },
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────

function targetName(command: AST.DebugCommand): string {
  const target = command.target;
  if (target === null) return '';
  if ('name' in target && typeof target.name === 'string') return target.name;
  return '';
}

/** A short label for an expression, used as the watch's name. */
function describeExpression(expression: AST.Expression): string {
  switch (expression.kind) {
    case 'Identifier':
      return expression.name;
    case 'MemberExpression':
      return `${describeExpression(expression.object)}.${expression.property.name}`;
    case 'NumberLiteral':
      return String(expression.value);
    case 'StringLiteral':
      return JSON.stringify(expression.value);
    case 'BooleanLiteral':
      return String(expression.value);
    case 'BinaryExpression':
      return `${describeExpression(expression.left)} ${expression.operator} ${describeExpression(expression.right)}`;
    case 'UnaryExpression':
      return `${expression.operator}${describeExpression(expression.argument)}`;
    case 'ParenthesizedExpression':
      return `(${describeExpression(expression.expression)})`;
    case 'CallExpression':
      return `${describeExpression(expression.callee)}(${expression.arguments
        .map(describeExpression)
        .join(', ')})`;
    default:
      return expression.kind;
  }
}

function display(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(display).join(', ')}]`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
