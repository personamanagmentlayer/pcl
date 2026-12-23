/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The team and workflow families (ADR-007 D4, ROADMAP 7.7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Teams are formed, reshaped and unloaded through `Runtime`; workflow runs are
 * started, held, released and cancelled through the `WorkflowExecutor` that is
 * already running them.
 *
 * `run` is the one command that spends money, so it is the one that refuses
 * loudest: a workflow with no provider, an unknown name, or a run that would
 * exceed the concurrency bound fails before any invocation.
 *
 * @module @pcl/commands/families/orchestration
 */

import { dirname } from 'node:path';
import type * as AST from '../../ast';
import {
  implementationsFrom,
  projectAnalysisOptions,
} from '../../capabilities/analysis-resolver';
import { programAsLoaded } from '../../compose/loaded-program';
import { parseSource } from '../../loader';
import { expressionToSource } from '../../loader/expression-source';
import { RUNTIME_INTERNALS } from '../../runtime/internal';
import { describeTeamLead } from '../../runtime/team-lead';
import { analyze } from '../../semantic';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';
import { confine } from './paths';
import { readSourceText } from '../../loader/project-file';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TEAM
// ═══════════════════════════════════════════════════════════════════════════════

export function executeTeam(
  context: CommandContext,
  command: AST.TeamCommand
): CommandResult | Promise<CommandResult> {
  const { runtime } = context;
  const name = command.target?.name ?? null;

  switch (command.subKind) {
    case 'list': {
      const teams = runtime.getAllTeams().map((team) => {
        const state = team.getState();
        return {
          name: state.name,
          members: state.members.map((m) => m.name),
          merge: state.config.mergeMode,
        };
      });
      return noop(
        teams.length === 0
          ? 'No team is loaded'
          : teams
              .map(
                (team) =>
                  `${team.name}: ${team.members.join(', ')} (merge ${team.merge})`
              )
              .join('\n'),
        { teams }
      );
    }

    case 'show': {
      const team = runtime.getTeam(name!);
      if (!team) return unknownTeam(context, name!);
      const state = team.getState();
      const quorum = state.config.quorum;
      return noop(
        [
          `${state.name}`,
          `  members:  ${state.members.map((m) => m.name).join(', ')}`,
          `  primary:  ${describeTeamLead({ name: state.primary?.name ?? null, source: state.primarySource }) ?? '(none)'}`,
          `  merge:    ${state.config.mergeMode}${state.config.mergeStrategy ? `(${state.config.mergeStrategy})` : ''}`,
          `  quorum:   ${quorum ? `${quorum.required}/${quorum.total}` : '(all members)'}`,
          `  conflict: ${state.config.conflictOrder.join(' > ') || '(none)'}`,
          `  topic:    ${state.config.topic ?? '(none)'}`,
          `  delegate: ${
            Object.entries(state.config.delegates)
              .map(([subject, persona]) => `${subject}→${persona}`)
              .join(', ') || '(none)'
          }`,
          `  requests: ${state.stats.requestsProcessed}`,
        ].join('\n'),
        {
          team: state.name,
          members: state.members.map((m) => m.name),
          merge: state.config.mergeMode,
          primary: state.primary?.name ?? null,
          primarySource: state.primarySource,
        }
      );
    }

    case 'load': {
      const loaded = runtime.activateTeam(name!);
      if (!loaded.ok) return unknownTeam(context, name!);
      const members = loaded.value.getState().members.map((m) => m.name);
      return done(`Activated ${name}: ${members.join(', ')}`, {
        team: name,
        members,
      });
    }

    case 'unload':
      return runtime.unloadTeam(name!)
        ? done(`Unloaded ${name}`, { team: name })
        : unknownTeam(context, name!);

    case 'delete':
      // Same operation as `unload`, named as an operator thinks of it. Kept
      // distinct in the summary so a transcript says which was typed.
      return runtime.unloadTeam(name!)
        ? done(`Deleted ${name}`, { team: name })
        : unknownTeam(context, name!);

    case 'create':
    case 'edit':
      return upsertTeam(context, command);

    case 'handover':
      return handoverTeam(context, command);
  }
}

/**
 * `team handover Review -> Audit Auditor=Reviewer` (ADR-016 D7): the members
 * kept, moved, dropped and started, each move with its rights delta.
 */
async function handoverTeam(
  context: CommandContext,
  command: AST.TeamCommand
): Promise<CommandResult> {
  const from = command.target!.name;
  const [destination, ...pairs] = command.options;
  const map: Record<string, string> = {};
  for (const pair of pairs) {
    const value = pair.value;
    if (value === null || value.kind !== 'StringLiteral') {
      return failed(
        `"${pair.name.name}" needs the member of the other team it maps to`,
        'e.g. /persona team handover Review -> Audit Auditor=Reviewer'
      );
    }
    map[pair.name.name] = (value as AST.StringLiteral).value;
  }

  const handed = await context.runtime.handoverTeam(
    from,
    destination!.name.name,
    {
      map,
    }
  );
  if (!handed.ok) return failed(handed.error.message);

  const { kept, moved, dropped, started } = handed.value;
  const lines = [
    `Handed team ${from} over to ${handed.value.to}: ${kept.length} kept, ${moved.length} moved, ${dropped.length} dropped, ${started.length} started empty`,
    ...(kept.length > 0 ? [`  kept: ${kept.join(', ')}`] : []),
    ...moved.map(
      (member) =>
        `  moved: ${member.from} -> ${member.to}` +
        (member.rights.gained.length > 0
          ? `; gained ${member.rights.gained.join('; ')}`
          : '') +
        (member.rights.lost.length > 0
          ? `; lost ${member.rights.lost.join('; ')}`
          : '') +
        (member.rights.undecided.length > 0
          ? `; undecided ${member.rights.undecided.join('; ')}`
          : '')
    ),
    ...(dropped.length > 0
      ? [`  dropped (memory discarded): ${dropped.join(', ')}`]
      : []),
    ...(started.length > 0 ? [`  started empty: ${started.join(', ')}`] : []),
  ];
  return done(lines.join('\n'), {
    handoverId: handed.value.handoverId,
    from,
    to: handed.value.to,
    kept,
    moved: moved.map((member) => ({
      from: member.from,
      to: member.to,
      rights: member.rights,
    })),
    dropped,
    started,
  });
}

/**
 * `team create R [A, B] merge=consensus` and `team edit R merge=debate`.
 *
 * The parser produced a real {@link AST.TeamBody}; what the command can write
 * (`merge`, `primary`, `quorum`, `conflict`) is read here with the loader's
 * meaning. Not every clause a file may declare: `retry`, `timeout` and every
 * other key are refused by the command parser ("Unknown team setting")
 * before they reach this reader (ADR-050 D2.8), so nothing is silently
 * dropped.
 *
 * `edit` changes what it names. A lead that was *declared* stays declared
 * while it is still a member; a derived one (ADR-050 D1) is derived again
 * from the new members and order.
 */
function upsertTeam(
  context: CommandContext,
  command: AST.TeamCommand
): CommandResult {
  const { runtime } = context;
  const name = command.target!.name;
  const existing = runtime.getTeam(name);

  if (command.subKind === 'create' && existing) {
    return failed(
      `Team "${name}" already exists`,
      `Change it with /persona team edit ${name} …, or unload it first`
    );
  }
  if (command.subKind === 'edit' && !existing) {
    return unknownTeam(context, name);
  }

  const settings = readTeamBody(command.body!);
  if ('error' in settings) return settings.error;

  const members =
    settings.members ?? existing?.getState().members.map((m) => m.name) ?? [];

  if (members.length === 0) {
    return failed(
      `"${name}" needs members`,
      'e.g. /persona team create Review [Auditor, Critic] merge=consensus'
    );
  }

  if (settings.quorum && settings.quorum.required > members.length) {
    return failed(
      `Quorum ${settings.quorum.required} cannot be met by ${members.length} member(s)`,
      `Members: ${members.join(', ')}`
    );
  }

  // An edit that does not name a lead keeps the declared one, as it keeps
  // every other setting it does not name: passing nothing used to replace
  // it with the first member.
  const kept = existing?.getState();
  const primary =
    settings.primary ??
    (kept?.primarySource === 'declared' &&
    kept.primary !== null &&
    members.includes(kept.primary.name)
      ? kept.primary.name
      : undefined);

  const composed = runtime.composeTeam(
    name,
    members,
    {
      ...(settings.mergeMode ? { mergeMode: settings.mergeMode } : {}),
      ...(settings.quorum ? { quorum: settings.quorum } : {}),
      ...(settings.conflictOrder
        ? { conflictOrder: settings.conflictOrder }
        : {}),
      ...(settings.delegates ? { delegates: settings.delegates } : {}),
    },
    primary
  );
  if (!composed.ok) return failed(composed.error.message);

  const state = composed.value.getState();
  return done(
    `${command.subKind === 'create' ? 'Created' : 'Updated'} ${name}: ${members.join(', ')} (merge ${state.config.mergeMode})`,
    {
      team: name,
      members,
      merge: state.config.mergeMode,
      primary: state.primary?.name ?? null,
      primarySource: state.primarySource,
    }
  );
}

interface TeamSettings {
  readonly members?: string[];
  readonly mergeMode?: AST.TeamMergeDeclaration['mode']['mode'];
  readonly primary?: string;
  readonly quorum?: { required: number; total: number };
  readonly conflictOrder?: string[];
  /** Subject → member, from a `delegate { }` block (ROADMAP 9.4). */
  readonly delegates?: Record<string, string>;
}

function readTeamBody(
  body: AST.TeamBody
): TeamSettings | { error: CommandResult } {
  const settings: {
    members?: string[];
    mergeMode?: AST.TeamMergeDeclaration['mode']['mode'];
    primary?: string;
    quorum?: { required: number; total: number };
    conflictOrder?: string[];
    delegates?: Record<string, string>;
  } = {};

  for (const member of body.members) {
    switch (member.kind) {
      case 'TeamMembersDeclaration':
        settings.members = member.members.map(personaName);
        break;
      case 'TeamMergeDeclaration':
        if (member.mode.kind === 'SimpleMergeMode') {
          settings.mergeMode = member.mode.mode;
        }
        break;
      case 'TeamPrimaryDeclaration':
        settings.primary = personaName(member.primary);
        break;
      case 'TeamQuorumDeclaration':
        settings.quorum = {
          required: member.required.value,
          total: member.total.value,
        };
        break;
      case 'TeamConflictDeclaration':
        settings.conflictOrder = member.order.map(personaName);
        break;
      case 'TeamDelegateDeclaration':
        settings.delegates = Object.fromEntries(
          member.entries.map((entry) => [
            entry.topic.kind === 'Identifier'
              ? entry.topic.name
              : entry.topic.value,
            personaName(entry.member),
          ])
        );
        break;
      default:
        break;
    }
  }

  return settings;
}

function personaName(reference: AST.PersonaReference): string {
  const ref = reference.ref;
  if (ref.type === 'id') return ref.id.name;
  if (ref.type === 'spawn') return ref.persona.name;
  return ref.path.parts.map((part) => part.name).join('::');
}

function unknownTeam(context: CommandContext, name: string): CommandResult {
  const names = context.runtime.getAllTeams().map((t) => t.getState().name);
  return failed(
    `Unknown team: ${name}`,
    names.length > 0 ? `Loaded teams: ${names.join(', ')}` : 'No team is loaded'
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              WORKFLOW
// ═══════════════════════════════════════════════════════════════════════════════

export async function executeWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'list':
      return listWorkflows(context);
    case 'graph':
      return showWorkflow(context, command);
    case 'run':
      return runWorkflow(context, command);
    case 'pause':
    case 'resume':
    case 'cancel':
      return holdRun(context, command);
    case 'status':
      return runStatus(context, command);
    case 'save':
      // With a pipeline it is the same registration `inline … as N` performs;
      // without one there is nothing to save, and it says how to write it.
      return command.saveAs !== null && command.target !== null
        ? inlineWorkflow(context, command)
        : failed(
            'workflow save needs a pipeline',
            'Write it: /persona workflow save Review = Auditor -> Critic, or /persona workflow Auditor -> Critic as Review'
          );
    case 'delete': {
      const name = targetName(command)!;
      return context.runtime.deleteWorkflow(name)
        ? done(`Deleted workflow ${name}`, { workflow: name })
        : noop(`No workflow named ${name}`, { workflow: name });
    }
    case 'export':
      return exportWorkflow(context, command);
    case 'import':
      return importWorkflow(context, command);
    case 'inline':
      return inlineWorkflow(context, command);
  }
}

function listWorkflows(context: CommandContext): CommandResult {
  const names = context.runtime.getWorkflowNames();
  const running = [...context.runtime.getRunningWorkflows().keys()];

  return noop(
    names.length === 0
      ? 'No workflow is loaded'
      : `${names.length} workflow(s): ${names.join(', ')}` +
          (running.length > 0 ? `; running: ${running.join(', ')}` : ''),
    { workflows: names, running }
  );
}

/**
 * `workflow show W` and `workflow graph W` — the declared pipeline, drawn.
 *
 * The graph is the AST, indented: a rendering that cannot disagree with what
 * the executor will do, because it is the same tree the executor walks.
 */
function showWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): CommandResult {
  const name = targetName(command);
  if (name === null) {
    return failed(
      '"workflow graph" needs a name',
      'e.g. /persona workflow graph Review'
    );
  }

  const declaration = context.runtime.getWorkflow(name);
  if (!declaration) return unknownWorkflow(context, name);

  const steps = declaration.body.members.find(
    (member) => member.kind === 'WorkflowStepsDeclaration'
  );

  const graph =
    steps && steps.kind === 'WorkflowStepsDeclaration'
      ? drawWorkflow(steps.steps, 0)
      : '(no steps)';

  return noop(`${name}\n${graph}`, { workflow: name, graph });
}

/** One line per node, indented by depth. */
function drawWorkflow(expr: AST.WorkflowExpression, depth: number): string {
  const pad = '  '.repeat(depth + 1);

  switch (expr.kind) {
    case 'WorkflowPersonaRef': {
      // The parameters the step binds (ADR-043 D7): part of what runs.
      const args = expr.arguments ?? [];
      return args.length === 0
        ? `${pad}${personaName(expr.ref)}`
        : `${pad}${personaName(expr.ref)}(${args.map((arg) => `${arg.name.name}: ${expressionToSource(arg.value)}`).join(', ')})`;
    }
    case 'WorkflowGateExpr':
      return `${pad}gate(${expr.gates.map((g) => g.name).join(', ')})`;
    case 'WorkflowRouteExpr':
      return `${pad}route(${expr.router.name})`;
    case 'WorkflowSequenceExpr':
      return [
        `${pad}sequence`,
        ...expr.steps.map((step) => drawWorkflow(step, depth + 1)),
      ].join('\n');
    case 'WorkflowParallelExpr':
      return [
        `${pad}parallel`,
        ...expr.branches.map((branch) => drawWorkflow(branch, depth + 1)),
      ].join('\n');
    case 'WorkflowConditionalExpr':
      return [
        `${pad}if`,
        drawWorkflow(expr.then, depth + 1),
        ...(expr.else
          ? [`${pad}else`, drawWorkflow(expr.else, depth + 1)]
          : []),
      ].join('\n');
    case 'WorkflowGroupExpr':
      return drawWorkflow(expr.expr, depth);
    default:
      return `${pad}${expr.kind.replace('Workflow', '').replace('Expr', '').toLowerCase()}`;
  }
}

/**
 * `workflow run W with "input"`.
 *
 * Awaited: a command that returned before its run finished would report a
 * status nobody can act on, and `CommandResult.changed` would be a guess.
 */
async function runWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): Promise<CommandResult> {
  const name = targetName(command)!;
  if (!context.runtime.getWorkflow(name)) {
    return unknownWorkflow(context, name);
  }

  const input = optionValue(command, 'input') ?? '';
  const started = Date.now();
  const result = await context.runtime.runWorkflow(name, input);
  const durationMs = Date.now() - started;

  if (!result.ok) {
    return failed(
      `Workflow ${name} failed after ${durationMs}ms: ${result.error.message}`,
      'Turn on tracing to see the steps: /persona trace on'
    );
  }

  return done(`Workflow ${name} completed in ${durationMs}ms`, {
    workflow: name,
    durationMs,
    output: result.value,
  });
}

/** `workflow pause|resume|cancel [run]`. */
function holdRun(
  context: CommandContext,
  command: AST.WorkflowCommand
): CommandResult {
  const key = targetName(command);
  const runs = context.runtime.getRunningWorkflows();

  if (runs.size === 0) {
    return failed(
      'No workflow is running',
      'Start one: /persona workflow run Review with "…"'
    );
  }

  const selected = selectRuns(runs, key);
  if ('error' in selected) return selected.error;

  const acted: string[] = [];
  for (const [id, executor] of selected.runs) {
    const changed =
      command.subKind === 'pause'
        ? executor.pause()
        : command.subKind === 'resume'
          ? executor.resume()
          : (executor.abort(), true);
    if (changed) acted.push(id);
  }

  if (acted.length === 0) {
    return noop(
      command.subKind === 'pause'
        ? 'Every selected run was already paused or finishing'
        : 'No selected run was paused',
      { runs: [...selected.runs.keys()] }
    );
  }

  return done(`${command.subKind}d ${acted.join(', ')}`, { runs: acted });
}

function runStatus(
  context: CommandContext,
  command: AST.WorkflowCommand
): CommandResult {
  const key = targetName(command);
  const runs = context.runtime.getRunningWorkflows();

  if (runs.size === 0) return noop('No workflow is running', { runs: [] });

  const selected = selectRuns(runs, key);
  if ('error' in selected) return selected.error;

  const lines: string[] = [];
  const data: Record<string, unknown>[] = [];

  for (const [id, executor] of selected.runs) {
    const state = executor.getState();
    const held = executor.isPaused();
    lines.push(
      `${id}: ${state?.status ?? 'unknown'}${held ? ' (paused)' : ''}, step ${state?.currentStep ?? 0}`
    );
    data.push({
      run: id,
      status: state?.status ?? null,
      paused: held,
      step: state?.currentStep ?? 0,
      steps: state?.steps.length ?? 0,
    });
  }

  return noop(lines.join('\n'), { runs: data });
}

function selectRuns<T>(
  runs: ReadonlyMap<string, T>,
  key: string | null
): { runs: Map<string, T> } | { error: CommandResult } {
  if (key === null) return { runs: new Map(runs) };

  const exact = runs.get(key);
  if (exact !== undefined) return { runs: new Map([[key, exact]]) };

  // `Review` selects every run of that workflow; `Review#2` selects one.
  const matching = [...runs].filter(([id]) => id.split('#')[0] === key);
  if (matching.length === 0) {
    return {
      error: failed(
        `No run named "${key}"`,
        `Running: ${[...runs.keys()].join(', ')}`
      ),
    };
  }
  return { runs: new Map(matching) };
}

/** `workflow export W` — the declaration as JSON, through the codegen writer. */
function exportWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): CommandResult {
  const name = targetName(command);
  if (name === null) {
    return failed(
      'workflow export needs a name',
      'e.g. /persona workflow export Review'
    );
  }

  const declaration = context.runtime.getWorkflow(name);
  if (!declaration) return unknownWorkflow(context, name);

  const text = JSON.stringify(declaration, replacer, 2);
  return noop(`${name} as JSON:\n\n${text}`, { workflow: name, text });
}

function replacer(key: string, value: unknown): unknown {
  return key === 'span' ? undefined : value;
}

/**
 * `workflow import "flows.pcl"` — loads the workflows a file declares.
 *
 * The file goes through `parseSource` and `analyze`, so an imported workflow is
 * held to exactly the checks `pcl check` applies. Importing something that
 * would not compile is refused, not loaded and discovered at run time.
 */
async function importWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): Promise<CommandResult> {
  const file = targetName(command)!;
  const path = confine(file);
  if (!path.ok) {
    return failed(
      'Refusing to read outside the working directory',
      path.reason
    );
  }

  let text: string;
  try {
    text = readSourceText(path.path);
  } catch (error) {
    return failed(
      `Could not read "${file}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const parsed = parseSource(text, { file: path.path });
  if (!parsed.ok) {
    return failed(`"${file}" does not parse`, parsed.error[0]?.message);
  }
  if (parsed.value.errors.length > 0) {
    return failed(`"${file}" does not parse`, parsed.value.errors[0]?.message);
  }

  const implementations = implementationsFrom(dirname(path.path));
  if (!implementations.ok) {
    return failed(`"${file}" does not check`, implementations.error);
  }
  const analysis = analyze(parsed.value.program, {
    source: path.path,
    ...projectAnalysisOptions(implementations),
  });
  const errors = analysis.ok ? analysis.value.errors : analysis.error;
  if (errors.length > 0) {
    return failed(`"${file}" does not check`, errors[0]?.message);
  }

  const declarations = programAsLoaded(parsed.value.program).statements.filter(
    (statement): statement is AST.WorkflowDeclaration =>
      statement.kind === 'WorkflowDeclaration'
  );

  if (declarations.length === 0) {
    return noop(`"${file}" declares no workflow`, { path: file, imported: [] });
  }

  // A command — perhaps a model's — never replaces a workflow a loaded
  // program declares, nor takes a persona's, a team's or a router's name
  // (ADR-080 I4): checked for every workflow before any is saved.
  const internals = RUNTIME_INTERNALS.get(context.runtime);
  if (internals === undefined) {
    return failed('This runtime does not accept workflows from a command');
  }
  for (const declaration of declarations) {
    const refusal = internals.saveNameRefusal(declaration.id.name);
    if (refusal !== null) return failed(`"${file}" is not imported`, refusal);
  }

  const imported: string[] = [];
  const replaced: string[] = [];
  for (const declaration of declarations) {
    const outcome = context.runtime.saveWorkflow(declaration);
    (outcome.replaced ? replaced : imported).push(declaration.id.name);
  }

  return done(
    `Imported ${[...imported, ...replaced].join(', ')} from ${file}` +
      (replaced.length > 0 ? ` (replaced ${replaced.join(', ')})` : ''),
    { path: file, imported, replaced }
  );
}

/**
 * `workflow Auditor -> Critic [as Review]` — an ad-hoc pipeline.
 *
 * Without `as`, it runs once and is not kept: an unnamed pipeline is a
 * question, not a program. With `as`, it is registered like a declared one and
 * `workflow run` finds it afterwards.
 */
async function inlineWorkflow(
  context: CommandContext,
  command: AST.WorkflowCommand
): Promise<CommandResult> {
  const steps = command.target as AST.WorkflowExpression;
  const name = command.saveAs?.name ?? '__inline';

  const declaration: AST.WorkflowDeclaration = {
    kind: 'WorkflowDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name, span: command.span },
    typeParameters: [],
    body: {
      kind: 'WorkflowBody',
      members: [
        { kind: 'WorkflowStepsDeclaration', steps, span: command.span },
      ],
      span: command.span,
    },
    span: command.span,
  };

  // Analysed in the runtime's context before it runs or is kept (ADR-080
  // D6): the declarations the runtime holds, as their analyses accepted
  // them, and this one — no file read, no exception made.
  const internals = RUNTIME_INTERNALS.get(context.runtime);
  if (internals === undefined) {
    return failed('This runtime does not accept workflows from a command');
  }
  const analysed = internals.analyseInContext(declaration, {
    save: command.saveAs !== null,
  });
  if (!analysed.ok) {
    return failed('The inline workflow is refused', analysed.error.message);
  }

  if (command.saveAs) {
    const outcome = internals.saveInlineWorkflow(declaration);
    if (!outcome.ok) {
      return failed('The inline workflow is not saved', outcome.error.message);
    }
    return done(
      `${outcome.value.replaced ? 'Replaced' : 'Saved'} workflow ${name}`,
      {
        workflow: name,
        replaced: outcome.value.replaced,
      }
    );
  }

  const started = Date.now();
  const result = await context.runtime.runWorkflow(declaration, '');
  const durationMs = Date.now() - started;

  return result.ok
    ? done(`Inline pipeline completed in ${durationMs}ms`, {
        durationMs,
        output: result.value,
      })
    : failed(
        `Inline pipeline failed after ${durationMs}ms: ${result.error.message}`,
        'Name it to keep it: /persona workflow A -> B as Review'
      );
}

// ── helpers ──────────────────────────────────────────────────────────────────

function targetName(command: AST.WorkflowCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  if (target.kind === 'Identifier') return target.name;
  if (target.kind === 'StringLiteral') return target.value;
  return null;
}

function optionValue(
  command: AST.WorkflowCommand,
  name: string
): string | null {
  const option = command.options.find((entry) => entry.name.name === name);
  const value = option?.value;
  if (!value) return null;
  if (value.kind === 'StringLiteral') return value.value;
  if (value.kind === 'NumberLiteral') return String(value.value);
  return null;
}

function unknownWorkflow(context: CommandContext, name: string): CommandResult {
  const names = context.runtime.getWorkflowNames();
  return failed(
    `Unknown workflow: ${name}`,
    names.length > 0
      ? `Loaded workflows: ${names.join(', ')}`
      : 'No workflow is loaded'
  );
}
