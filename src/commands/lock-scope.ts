/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What a command would change, for the lock to refuse (ADR-016 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `Runtime.execute` refuses a command that would change a locked persona, or a
 * team a locked member seals, **before** the command runs: the instance-level
 * guards would refuse it too, but halfway through a command that touches five
 * personas, after the first four had changed. Two checks, because a single
 * one is a single point of failure — and this one is the atomic one.
 *
 * The classification is a closed switch over every command family and every
 * sub-command, with a `never` default: a family added to the grammar does not
 * compile until someone decides here what it changes. A command whose targets
 * cannot be known without running it — an import reads a file — is counted as
 * touching every loaded persona, which refuses it whenever one is locked:
 * fail closed, and said so in the refusal.
 *
 * Nothing here changes anything; it reads names.
 *
 * @module @pcl/commands/lock-scope
 */

import type * as AST from '../ast';
import { identifierOf } from './parse';

/** What a command would change, by name. */
export interface CommandTargets {
  readonly personas: readonly string[];
  readonly teams: readonly string[];
}

/** What the classification reads: names, never instances. */
export interface CommandTargetView {
  /** An alias resolved to the persona name it stands for. */
  resolve(name: string): string;
  activePersonas(): readonly string[];
  allPersonas(): readonly string[];
  allTeams(): readonly string[];
  /** Personas a stored snapshot or session holds, or null when unknown. */
  snapshotPersonas(
    kind: 'snapshot' | 'session',
    name: string
  ): readonly string[] | null;
}

const NONE: CommandTargets = { personas: [], teams: [] };

const personas = (names: readonly string[]): CommandTargets => ({
  personas: names,
  teams: [],
});

const teams = (names: readonly string[]): CommandTargets => ({
  personas: [],
  teams: names,
});

/** Every persona and team a command would change. */
export function commandTargets(
  body: AST.CommandBody,
  view: CommandTargetView
): CommandTargets {
  switch (body.kind) {
    case 'ActivationCommand':
      return activationTargets(body, view);

    case 'CognitiveCommand':
      // Applied to every active persona.
      return personas(view.activePersonas());

    case 'ConfigurationCommand':
      return configurationTargets(body, view);

    case 'TeamCommand': {
      const sub = body.subKind;
      switch (sub) {
        case 'unload':
        case 'delete':
        case 'edit':
        case 'handover':
          return teams(body.target !== null ? [body.target.name] : []);
        // `load` activates the members not already active, and a locked
        // member is active from its installation: nothing about it changes.
        // `create` forms a new team, refusing a name collision first.
        case 'load':
        case 'create':
        case 'list':
        case 'show':
          return NONE;
      }
      return unreachable(sub);
    }

    case 'StateCommand':
      return stateTargets(body, view);

    case 'TestCommand': {
      const sub = body.subKind;
      switch (sub) {
        case 'mock': {
          // Replaces the persona's provider.
          const name = testTarget(body);
          return personas(name !== null ? [view.resolve(name)] : []);
        }
        case 'run':
        case 'benchmark':
        case 'report':
        case 'coverage':
        case 'create':
        case 'assert':
        case 'watch':
          return NONE;
      }
      return unreachable(sub);
    }

    // Registry and module: loading a program goes through `Runtime.load`,
    // which refuses a re-declared locked persona or sealed team before
    // anything moves; the other sub-commands read, or change session state no
    // persona owns. Workflow, event, observability, query, debug: runs, saved
    // queries, breakpoints, watches, markers, audits — none changes a
    // persona's frame, and a run *invokes* personas, which is what a locked
    // persona exists to do. Security: `allowlist add` is refused for every
    // persona already (ADR-007 D7); the rest read.
    case 'RegistryCommand':
    case 'ModuleCommand':
    case 'WorkflowCommand':
    case 'EventCommand':
    case 'ObservabilityCommand':
    case 'QueryCommand':
    case 'DebugCommand':
    case 'SecurityCommand':
    case 'HelpCommand':
      return NONE;
  }
  return unreachable(body);
}

function activationTargets(
  body: AST.ActivationCommand,
  view: CommandTargetView
): CommandTargets {
  const named = body.targets.map((target) =>
    view.resolve(identifierOf(target).name)
  );
  switch (body.subKind) {
    case 'activate':
    case 'deactivate':
    case 'spawn':
      return personas(named);
    case 'handover':
      // The source is what a handover leaves; the runtime refuses a locked
      // one again, by name, with its own error.
      return personas(named.slice(0, 1));
    case 'clear':
      return personas(view.activePersonas());
    case 'reset':
      return personas(view.allPersonas());
    case 'isolate': {
      // Exactly the personas whose state would change: every active one not
      // kept, and every kept one not active.
      const active = new Set(view.activePersonas());
      const kept = new Set(named);
      return personas([
        ...[...active].filter((name) => !kept.has(name)),
        ...named.filter((name) => !active.has(name)),
      ]);
    }
  }
  return unreachable(body.subKind);
}

function configurationTargets(
  body: AST.ConfigurationCommand,
  view: CommandTargetView
): CommandTargets {
  switch (body.subKind) {
    case 'compose':
    case 'chain':
    case 'parallel': {
      // Reshapes the team of that name when it exists; forms one otherwise.
      const declared =
        body.value !== null && 'name' in body.value
          ? (body.value as AST.Identifier).name
          : body.subKind === 'compose'
            ? 'Composed'
            : body.subKind === 'chain'
              ? 'Chain'
              : 'Parallel';
      return teams(view.allTeams().includes(declared) ? [declared] : []);
    }
    case 'primary':
    case 'merge':
    case 'weights':
    case 'quorum':
    case 'conflict':
    case 'topic':
    case 'delegate': {
      // Configures the single loaded team; with none or several the command
      // refuses on its own.
      const loaded = view.allTeams();
      return teams(loaded.length === 1 ? loaded : []);
    }
  }
  return unreachable(body.subKind);
}

function stateTargets(
  body: AST.StateCommand,
  view: CommandTargetView
): CommandTargets {
  const name =
    body.target === null
      ? null
      : body.target.kind === 'Identifier'
        ? body.target.name
        : body.target.value;

  switch (body.subKind) {
    case 'snapshot':
    case 'session': {
      if (body.action !== 'load' || name === null) return NONE;
      // The personas the stored snapshot holds, which are the ones a restore
      // writes; unknown, every loaded persona.
      return personas(
        view.snapshotPersonas(body.subKind, name) ?? view.allPersonas()
      );
    }
    case 'import':
      // Which personas an import restores is known only once the file is
      // read: every loaded persona, so a locked one refuses it.
      return personas(view.allPersonas());
    case 'status':
    case 'export':
    case 'convert':
    case 'pack':
    case 'template':
      return NONE;
  }
  return unreachable(body.subKind);
}

function testTarget(command: AST.TestCommand): string | null {
  const target = command.target;
  if (target === null) return null;
  if (target.kind === 'Identifier') return target.name;
  if (target.kind === 'StringLiteral') return target.value;
  if (target.kind === 'PersonaReference') return identifierOf(target).name;
  return null;
}

function unreachable(value: never): CommandTargets {
  throw new Error(`Unclassified command: ${JSON.stringify(value)}`);
}
