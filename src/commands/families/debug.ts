/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The debug family (ADR-007 D5/D6, ROADMAP 7.11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `inspect`, `stack`, `watch`, `unwatch` and `eval` read state that already
 * exists. `breakpoint` and `step` hold a run and advance it one step at a time.
 *
 * ADR-007 D6 refused those two, on the grounds that a step debugger is a
 * subsystem rather than a command. That was true when the ADR was written:
 * `workflow pause`/`resume` (ROADMAP 7.7) has since built the subsystem, and
 * what was left is the part a command can carry — a set of step names to hold
 * at, and a single-step release. The **granularity** is the honest limit: a
 * breakpoint stops *before a step*, never inside one, because stopping inside
 * means suspending a provider call already in flight and paying for an answer
 * nobody waits for (ADR-007 A9).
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
import { workflowChildExpressions } from '../../ast';
import { routerTargets } from '../../runtime/router';
import { ExpressionEvaluator } from '../../runtime/workflow/expression-evaluator';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';
import { instanceForCommand } from '../target';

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
      return breakpoint(context, command);

    case 'step':
      return step(context);
  }
}

function toggle(context: CommandContext, enabled: boolean): CommandResult {
  const { session, runtime } = context;
  if (session.debugging === enabled) {
    return noop(`Debugging was already ${enabled ? 'on' : 'off'}`, {
      debugging: enabled,
    });
  }

  session.debugging = enabled;
  let cleared = 0;
  if (!enabled) {
    session.debugWatches.clear();
    // A breakpoint that survived `debug disable` would hold a run nobody is
    // debugging any more, which reads as a hang rather than as a breakpoint.
    cleared = runtime.clearBreakpoints();
    session.breakpoints.clear();
  }

  return done(
    enabled
      ? 'Debugging on; arm a breakpoint with /persona debug breakpoint <step>'
      : `Debugging off; watched expressions and ${cleared} breakpoint(s) cleared`,
    { debugging: enabled, breakpointsCleared: cleared }
  );
}

/**
 * `debug breakpoint <step>` arms, `remove <step>` disarms, `list` lists.
 *
 * A breakpoint names a **step** — a persona, a team or a gate as the workflow
 * names it — because a step is what the executor can stop between. It applies
 * to the run in progress and to every later one: an operator arms one to catch
 * what happens next, not what has already gone past.
 */
function breakpoint(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const { runtime, session } = context;
  const name = targetName(command);

  switch (command.action) {
    case 'add': {
      if (
        !session.breakpoints.has(name) &&
        session.breakpoints.size >= SESSION_LIMITS.watches
      ) {
        return failed(
          `A session holds at most ${SESSION_LIMITS.watches} breakpoints`,
          'Drop one: /persona debug breakpoint remove <step>'
        );
      }

      // Refused rather than armed on a name nothing will ever reach: a
      // breakpoint that silently never fires is indistinguishable from a
      // debugger that does not work.
      const known = stepNames(context);
      if (known.size > 0 && !known.has(name)) {
        return failed(
          `No step named "${name}" in any loaded workflow`,
          `Steps: ${[...known].sort().join(', ')}`
        );
      }

      if (!runtime.addBreakpoint(name)) {
        return noop(`Already holding at ${name}`, { breakpoint: name });
      }
      session.breakpoints.add(name);
      return done(`Holding at ${name} before it runs`, {
        breakpoint: name,
        breakpoints: runtime.getBreakpoints(),
      });
    }

    case 'remove': {
      if (name === '') {
        const count = runtime.clearBreakpoints();
        session.breakpoints.clear();
        return count === 0
          ? noop('No breakpoint was armed')
          : done(`Cleared ${count} breakpoint(s)`, { cleared: count });
      }
      session.breakpoints.delete(name);
      return runtime.removeBreakpoint(name)
        ? done(`No longer holding at ${name}`, {
            breakpoints: runtime.getBreakpoints(),
          })
        : noop(`No breakpoint at ${name}`, {
            breakpoints: runtime.getBreakpoints(),
          });
    }

    default: {
      const armed = runtime.getBreakpoints();
      return noop(
        armed.length === 0
          ? 'No breakpoint is armed'
          : `Holding at: ${armed.join(', ')}`,
        { breakpoints: armed }
      );
    }
  }
}

/**
 * `debug step` — let every held run advance exactly one step, then hold again.
 *
 * Refused when nothing is held: stepping a run that is not stopped would do
 * nothing, and reporting success for it would be worse than refusing.
 */
function step(context: CommandContext): CommandResult {
  const held = [...context.runtime.getRunningWorkflows()].filter(
    ([, executor]) => executor.isPaused()
  );

  if (held.length === 0) {
    return failed(
      'No run is held, so there is nothing to step',
      'Hold one first: /persona debug breakpoint <step>, or /persona workflow pause'
    );
  }

  const stepped = held
    .filter(([, executor]) => executor.step())
    .map(([id]) => id);

  return stepped.length === 0
    ? noop('No held run could be stepped', { runs: held.map(([id]) => id) })
    : done(`Stepped ${stepped.join(', ')}`, { runs: stepped });
}

/** Every step name the loaded workflows mention, for validating a breakpoint. */
function stepNames(context: CommandContext): Set<string> {
  const names = new Set<string>();

  // Every expression kind, through the AST's one exhaustive child walker: the
  // switch this replaced stopped at five kinds, so a step inside `<->`, `|`,
  // `~>` or `>>>` was refused as a breakpoint the run would have honoured.
  const walk = (expr: AST.WorkflowExpression): void => {
    if (expr.kind === 'WorkflowPersonaRef') {
      const ref = expr.ref.ref;
      names.add(
        ref.type === 'id'
          ? ref.id.name
          : ref.type === 'spawn'
            ? ref.persona.name
            : ref.path.parts.map((part) => part.name).join('::')
      );
    } else if (expr.kind === 'WorkflowGateExpr') {
      for (const gate of expr.gates) names.add(gate.name);
    } else if (expr.kind === 'WorkflowRouteExpr') {
      // A routed step holds at a breakpoint on its router or on the target
      // it selects (ADR-019): both are names the operator can see in a trace.
      names.add(expr.router.name);
      const table = context.runtime.getRouter(expr.router.name);
      if (table) routerTargets(table).forEach((target) => names.add(target));
    }
    workflowChildExpressions(expr).forEach(walk);
  };

  for (const workflow of context.runtime.getWorkflowNames()) {
    const declaration = context.runtime.getWorkflow(workflow);
    if (!declaration) continue;
    for (const member of declaration.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') walk(member.steps);
    }
  }

  return names;
}

/** `debug inspect X` — a persona, a team or a workflow, whichever `X` names. */
function inspect(
  context: CommandContext,
  command: AST.DebugCommand
): CommandResult {
  const name = targetName(command);
  const { runtime } = context;

  const persona = instanceForCommand(runtime, name);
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
        `  merge:   ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''}`,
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
      heldBy: executor.pauseReason(),
      step: current?.name ?? null,
      stepStatus: current?.status ?? null,
      index: state?.currentStep ?? 0,
    };
  });

  return noop(
    frames
      .map((frame) =>
        `${frame.run} (${frame.workflow}) ${frame.status}${frame.paused ? ` held by ${frame.heldBy}` : ''} at #${frame.index} ${frame.step ?? ''} ${frame.stepStatus ?? ''}`.trimEnd()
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
      return `${
        expression.object.kind === 'QualifiedIdentifier'
          ? expression.object.parts.map((part) => part.name).join('::')
          : describeExpression(expression.object)
      }.${expression.property.name}`;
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
