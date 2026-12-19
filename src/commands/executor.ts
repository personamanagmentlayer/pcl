/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Executing a command (ADR-007)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One executor, three entry points (ADR-007 D2): `Runtime.execute` is the
 * programmatic API, and `pcl repl` and `pcl <command>` are thin wrappers over
 * it, so a surface cannot acquire behaviour of its own.
 *
 * Every command returns a {@link CommandResult} saying **what changed**. A
 * command that changed nothing says so rather than reporting success — silence
 * is how a session drifts from what its operator believes it did.
 *
 * What a command may never do (ADR-007 D7): change a persona's `verify`,
 * `on_violation` or `on_stream`. A contract is declared in a file and altered
 * by editing that file, so a session cannot quietly ungovern a persona. Nor
 * may it grant a capability: `security allowlist add` is refused for the same
 * reason, and says so.
 *
 * @module @pcl/commands/executor
 */

import type * as AST from '../ast';
import type { Runtime, TeamInstance } from '../runtime';
import type { EvalHost } from '../eval/harness';
import {
  DEPTH_BY_LEVEL,
  MERGE_MODE_SET,
  OUTPUT_FORMAT_SET,
  SPAWN_LIMITS,
  TONE_SET,
  VERBOSITY_BY_LEVEL,
  CONTEXT_SIZE_VALUES,
  languageName,
} from '../runtime/cognitive';
import type { ContextSize, MergeMode, OutputFormat, Tone } from '../types';
import { executeDebug } from './families/debug';
import { executeEvent, executeObservability } from './families/observability';
import { executeQuery } from './families/query';
import {
  executeModule,
  executeRegistry,
  executeTest,
} from './families/ecosystem';
import { executeSecurity } from './families/security';
import { executeState } from './families/state';
import { executeTeam, executeWorkflow } from './families/orchestration';
import { commandTargets, type CommandTargets } from './lock-scope';
import { identifierOf } from './parse';
import { done, failed, noop, type CommandResult } from './result';
import { CommandSession } from './session';

export type { CommandResult } from './result';
export { SPAWN_LIMITS } from '../runtime/cognitive';

/**
 * Everything a family needs: the runtime it drives and the session state it
 * accumulates. Passed rather than reached for, so a family module cannot grow
 * its own connection to either.
 */
export interface CommandContext {
  readonly runtime: Runtime;
  readonly session: CommandSession;
  /**
   * The proofs the session's host gave its runtime — signatures, trusted
   * keys, the audit log — handed to an eval replay (`/persona test`), so a
   * `risk: critical` case needs exactly what a real run needs (ADR-012 A1).
   * Read through the runtime's own channel, never from a command line.
   */
  readonly replayHost: () => EvalHost;
}

/** What the runtime that builds an executor hands it besides itself. */
export interface CommandExecutorOptions {
  /** See {@link CommandContext.replayHost}; none by default. */
  readonly replayHost?: () => EvalHost;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXECUTOR
// ═══════════════════════════════════════════════════════════════════════════════

export class CommandExecutor {
  private readonly session = new CommandSession();
  private readonly context: CommandContext;

  constructor(
    private readonly runtime: Runtime,
    options: CommandExecutorOptions = {}
  ) {
    this.context = {
      runtime,
      session: this.session,
      replayHost: options.replayHost ?? (() => ({})),
    };
    this.session.attach((handler) => runtime.on(handler));
  }

  /**
   * Every persona and team the statement would change, aliases resolved — what
   * `Runtime.execute` checks against the locks before dispatching anything
   * (ADR-016 D2).
   */
  targetsOf(statement: AST.CommandStatement): CommandTargets {
    return commandTargets(statement.command, {
      resolve: (name) => this.resolve(name),
      activePersonas: () =>
        this.runtime.getActivePersonas().map((p) => p.getState().name),
      allPersonas: () =>
        this.runtime.getAllPersonas().map((p) => p.getState().name),
      allTeams: () => this.runtime.getAllTeams().map((t) => t.getState().name),
      snapshotPersonas: (kind, name) => {
        const id =
          kind === 'session' ? this.session.sessions.get(name)?.id : name;
        const stored =
          id === undefined
            ? undefined
            : this.session.snapshots.loadSnapshot(id);
        return stored ? stored.personas.map((p) => p.state.name) : null;
      },
    });
  }

  async execute(statement: AST.CommandStatement): Promise<CommandResult> {
    const body = statement.command;

    // The lock, checked before anything runs (ADR-016 D2): a command that
    // would change a locked persona, or a team a locked member seals, is
    // refused whole. The instance guards refuse it too, but only once the
    // personas before it in the command had already changed.
    const locked = this.runtime.lockRefusalFor(
      this.targetsOf(statement),
      `command ${describe(body)}`
    );
    const result =
      locked === null
        ? await this.dispatch(body)
        : failed(
            locked.message,
            'The persona is sealed by its file: only a runtime built from a different file can change it'
          );

    this.session.remember({
      command: describe(body),
      at: new Date().toISOString(),
      ok: result.ok,
      changed: result.changed,
      summary: result.summary,
    });

    return result;
  }

  private async dispatch(body: AST.CommandBody): Promise<CommandResult> {
    switch (body.kind) {
      case 'ActivationCommand':
        return this.activation(body);
      case 'CognitiveCommand':
        return this.cognitive(body);
      case 'ConfigurationCommand':
        return this.configuration(body);
      case 'StateCommand':
        return executeState(this.context, body);
      case 'TeamCommand':
        return executeTeam(this.context, body);
      case 'WorkflowCommand':
        return executeWorkflow(this.context, body);
      case 'EventCommand':
        return executeEvent(this.context, body);
      case 'ObservabilityCommand':
        return executeObservability(this.context, body);
      case 'RegistryCommand':
        return executeRegistry(this.context, body);
      case 'ModuleCommand':
        return executeModule(this.context, body);
      case 'TestCommand':
        return executeTest(this.context, body);
      case 'QueryCommand':
        return executeQuery(this.context, body);
      case 'DebugCommand':
        return executeDebug(this.context, body);
      case 'SecurityCommand':
        return executeSecurity(this.context, body);
      case 'HelpCommand':
        return this.help(body);
    }
  }

  // ── activation ───────────────────────────────────────────────────────────

  private activation(
    command: AST.ActivationCommand
  ): CommandResult | Promise<CommandResult> {
    switch (command.subKind) {
      case 'activate':
        return this.setActive(command, true);
      case 'deactivate':
        return this.setActive(command, false);
      case 'clear':
        return this.clear();
      case 'reset':
        return this.reset();
      case 'spawn':
        return this.spawn(command);
      case 'isolate':
        return this.isolate(command);
      case 'handover':
        return this.handover(command);
    }
  }

  /**
   * `handover A -> B` (ADR-016 D4). The rights delta is printed on every
   * handover, gained first — permitted by decision, and never silent (D6).
   */
  private async handover(
    command: AST.ActivationCommand
  ): Promise<CommandResult> {
    const [from, to] = command.targets.map((t) =>
      this.resolve(identifierOf(t).name)
    );
    const handed = await this.runtime.handover(from!, to!);
    if (!handed.ok) return failed(handed.error.message, this.knownPersonas());

    const { rights } = handed.value;
    const list = (label: string, entries: readonly string[]) =>
      entries.length > 0 ? [`  ${label}: ${entries.join('; ')}`] : [];
    return done(
      [
        `Handed ${from} over to ${to}: ${handed.value.contextKeys} context key(s), ` +
          `${handed.value.factKeys} fact(s) moved; the conversation stays the session's; ` +
          `${from} deactivated, statistics kept on each persona`,
        ...list('rights gained', rights.gained),
        ...list('rights lost', rights.lost),
        ...list('undecided', rights.undecided),
        ...(rights.gained.length === 0 &&
        rights.lost.length === 0 &&
        rights.undecided.length === 0
          ? ['  rights: unchanged']
          : []),
      ].join('\n'),
      {
        handoverId: handed.value.handoverId,
        from,
        to,
        rights,
      }
    );
  }

  private setActive(
    command: AST.ActivationCommand,
    active: boolean
  ): CommandResult {
    const verb = active ? 'activate' : 'deactivate';
    const names = command.targets.map((t) =>
      this.resolve(identifierOf(t).name)
    );

    const unknown = names.filter((n) => !this.runtime.hasPersona(n));
    if (unknown.length > 0) {
      return failed(
        `Unknown persona${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`,
        this.knownPersonas()
      );
    }

    // All or nothing: half of a multi-persona activation applied is a state
    // nobody asked for and nobody can reason about. A persona with identity
    // parameters is every one of its variants (ADR-043 D4).
    const changed: string[] = [];
    for (const name of names) {
      for (const persona of this.runtime.getPersonaInstances(name)) {
        if (persona.getState().active === active) continue;
        if (active) persona.activate();
        else persona.deactivate();
        changed.push(persona.getState().name);
      }
    }

    if (changed.length === 0) {
      return noop(
        `${names.join(', ')} ${names.length > 1 ? 'were' : 'was'} already ${active ? 'active' : 'inactive'}`,
        { personas: names }
      );
    }

    return done(`${verb}d ${changed.join(', ')}`, { personas: changed });
  }

  private clear(): CommandResult {
    const active = this.runtime.getActivePersonas();
    if (active.length === 0) return noop('No persona was active');

    const names = active.map((p) => p.getState().name);
    for (const persona of active) persona.deactivate();

    return done(`Deactivated ${names.join(', ')}`, { personas: names });
  }

  private reset(): CommandResult {
    const personas = this.runtime.getAllPersonas().length;
    const teams = this.runtime.getAllTeams().length;
    if (personas === 0 && teams === 0) return noop('The runtime was empty');

    this.runtime.reset();
    return done(
      `Reset the runtime: ${personas} persona(s) and ${teams} team(s) unloaded`,
      { personas, teams }
    );
  }

  /**
   * `spawn 3xAuditor` — several instances of one persona, each with its own
   * memory (ROADMAP 7.3).
   *
   * `spawn 1xAuditor` is the way back: one instance is the declared one, so
   * asking for one removes the extras. There is no `despawn` keyword to learn,
   * and the count means the same thing in both directions.
   */
  private spawn(command: AST.ActivationCommand): CommandResult {
    const count = command.count?.value ?? 0;
    const name = command.targets[0]
      ? this.resolve(identifierOf(command.targets[0]).name)
      : '';

    if (
      !Number.isInteger(count) ||
      count < SPAWN_LIMITS.min ||
      count > SPAWN_LIMITS.max
    ) {
      return failed(
        `Invalid spawn count ${count}`,
        `Between ${SPAWN_LIMITS.min} and ${SPAWN_LIMITS.max}: each instance costs a full invocation`
      );
    }
    // A persona with parameters is known, and the runtime refuses to spawn
    // it with its own reason (ADR-043): it is not reported as unknown.
    if (!this.runtime.hasPersona(name)) {
      return failed(`Unknown persona: ${name}`, this.knownPersonas());
    }

    if (count === 1) {
      const removed = this.runtime.despawn(name);
      if (!removed.ok) return failed(removed.error.message);
      return removed.value === 0
        ? noop(`${name} already had a single instance`, { persona: name })
        : done(`Removed ${removed.value} extra instance(s) of ${name}`, {
            persona: name,
            removed: removed.value,
          });
    }

    const spawned = this.runtime.spawn(name, count);
    if (!spawned.ok) return failed(spawned.error.message);

    if (spawned.value.length === 0) {
      return noop(`${name} already had ${count} instance(s)`, {
        persona: name,
        instances: Object.keys(this.runtime.getInstances()).filter(
          (key) => key === name || key.startsWith(`${name}#`)
        ),
      });
    }

    return done(
      `Spawned ${spawned.value.length} extra instance(s) of ${name}: ${spawned.value.join(', ')}`,
      { persona: name, instances: spawned.value, total: count }
    );
  }

  /**
   * `isolate ID` — focus mode: this persona active, every other one not.
   *
   * The keyword existed in the lexer and the AST with no semantics at all.
   * This is the semantics: a reversible narrowing of what is active,
   * expressible in terms the runtime already has.
   */
  private isolate(command: AST.ActivationCommand): CommandResult {
    const names = command.targets.map((t) =>
      this.resolve(identifierOf(t).name)
    );
    const unknown = names.filter((n) => !this.runtime.hasPersona(n));
    if (unknown.length > 0) {
      return failed(
        `Unknown persona: ${unknown.join(', ')}`,
        this.knownPersonas()
      );
    }

    const kept = names.flatMap((name) =>
      this.runtime.getPersonaInstances(name)
    );
    const keep = new Set(kept);
    const deactivated: string[] = [];

    for (const persona of this.runtime.getActivePersonas()) {
      if (keep.has(persona)) continue;
      persona.deactivate();
      deactivated.push(persona.getState().name);
    }

    const activated: string[] = [];
    for (const persona of kept) {
      if (persona.getState().active) continue;
      persona.activate();
      activated.push(persona.getState().name);
    }

    if (deactivated.length === 0 && activated.length === 0) {
      return noop(`${names.join(', ')} was already the only active persona`);
    }

    return done(
      `Isolated ${names.join(', ')}${deactivated.length > 0 ? `; deactivated ${deactivated.join(', ')}` : ''}`,
      { isolated: names, deactivated }
    );
  }

  // ── cognitive ────────────────────────────────────────────────────────────

  /**
   * `depth=4`, `tone=formal`, `lang=fr`, `context=compact`, … applied to every
   * active persona.
   *
   * With no active persona the command changes nothing and says so, rather
   * than succeeding silently against an empty set.
   */
  private cognitive(command: AST.CognitiveCommand): CommandResult {
    const active = this.runtime.getActivePersonas();
    if (active.length === 0) {
      return noop('No persona is active, so nothing was configured', {
        setting: command.subKind,
      });
    }

    const resolved = this.cognitiveValue(command);
    if ('error' in resolved) return resolved.error;

    // Asked of every persona before any changes (ADR-046 D7): a value one of
    // them refuses — a constraint of its file, a skill's precondition on it —
    // refuses the command whole, rather than after the others changed.
    for (const persona of active) {
      const refused = persona.comparisonRefusal({
        [resolved.key]: resolved.value,
      });
      if (refused !== null) {
        return failed(
          refused.message,
          "The bound is the file's, and only a different file lifts it: choose a value that satisfies it"
        );
      }
    }

    const names: string[] = [];
    for (const persona of active) {
      persona.configure({ [resolved.key]: resolved.value });
      names.push(persona.getState().name);
    }

    return done(
      `${command.subKind}: ${String(resolved.value)} for ${names.join(', ')}`,
      { setting: command.subKind, value: resolved.value, personas: names }
    );
  }

  private cognitiveValue(
    command: AST.CognitiveCommand
  ): { key: string; value: unknown } | { error: CommandResult } {
    const raw = command.value;
    const text =
      raw.kind === 'NumberLiteral'
        ? raw.value
        : raw.kind === 'StringLiteral'
          ? raw.value
          : raw.name;

    switch (command.subKind) {
      case 'depth':
        return this.level('depth', text, DEPTH_BY_LEVEL);
      case 'verbosity':
        return this.level('verbosity', text, VERBOSITY_BY_LEVEL);

      case 'tone':
        return typeof text === 'string' && TONE_SET.has(text as Tone)
          ? { key: 'tone', value: text }
          : {
              error: failed(
                `Unknown tone "${String(text)}"`,
                `One of: ${[...TONE_SET].join(', ')}`
              ),
            };

      case 'output':
        return typeof text === 'string' &&
          OUTPUT_FORMAT_SET.has(text as OutputFormat)
          ? { key: 'outputFormat', value: text }
          : {
              error: failed(
                `Unknown output format "${String(text)}"`,
                `One of: ${[...OUTPUT_FORMAT_SET].join(', ')}`
              ),
            };

      case 'lang': {
        // Validated by whether the tag can be named: the setting's only effect
        // is an instruction naming the language, so a tag nobody can name has
        // no effect and must not be accepted (ROADMAP 7.4).
        const name = typeof text === 'string' ? languageName(text) : null;
        return name === null
          ? {
              error: failed(
                `Unknown language tag "${String(text)}"`,
                'Write a BCP-47 tag, e.g. lang=fr, lang=pt-BR, lang=ja'
              ),
            }
          : { key: 'language', value: text };
      }

      case 'context':
        return typeof text === 'string' &&
          CONTEXT_SIZE_VALUES.has(text as ContextSize)
          ? { key: 'contextSize', value: text }
          : {
              error: failed(
                `Unknown context size "${String(text)}"`,
                `One of: ${[...CONTEXT_SIZE_VALUES].join(', ')}`
              ),
            };
    }
  }

  /** `depth=4` (1-based, as documented) or `depth=thorough`. */
  private level(
    key: 'depth' | 'verbosity',
    text: string | number,
    words: readonly string[]
  ): { key: string; value: unknown } | { error: CommandResult } {
    if (typeof text === 'number') {
      if (!Number.isInteger(text) || text < 1 || text > words.length) {
        return {
          error: failed(
            `${key} must be between 1 and ${words.length}`,
            `1 is ${words[0]}, ${words.length} is ${words[words.length - 1]}`
          ),
        };
      }
      return { key, value: words[text - 1] };
    }

    if (!words.includes(text)) {
      return {
        error: failed(
          `Unknown ${key} "${text}"`,
          `One of: ${words.join(', ')}, or 1 to ${words.length}`
        ),
      };
    }
    return { key, value: text };
  }

  // ── configuration ────────────────────────────────────────────────────────

  /**
   * Team configuration and composition.
   *
   * `compose`, `chain` and `parallel` may create a team; everything else
   * configures one that exists, and with none loaded the command fails rather
   * than appearing to configure nothing.
   */
  private configuration(command: AST.ConfigurationCommand): CommandResult {
    if (
      command.subKind === 'compose' ||
      command.subKind === 'chain' ||
      command.subKind === 'parallel'
    ) {
      return this.composition(command);
    }

    const teams = this.runtime.getAllTeams();
    if (teams.length === 0) {
      return failed(
        `"${command.subKind}" configures a team, and no team is loaded`,
        'Declare a team in the file and load it first, or compose one: /persona compose Auditor,Critic'
      );
    }
    if (teams.length > 1) {
      // Applying to all of them would be a guess about which one the operator
      // meant, and a guess that mutates is worse than a refusal.
      return failed(
        `${teams.length} teams are loaded, so "${command.subKind}" is ambiguous`,
        `Name the team: /persona team edit <name> ${command.subKind}=… — loaded: ${teams
          .map((t) => t.getState().name)
          .join(', ')}`
      );
    }

    const team = teams[0];
    const value = command.value;
    const text =
      value && 'name' in value
        ? (value as AST.Identifier).name
        : value && value.kind === 'StringLiteral'
          ? (value as AST.StringLiteral).value
          : null;

    switch (command.subKind) {
      case 'primary': {
        if (text === null) return failed('primary needs a persona');
        const written = this.resolve(text);
        if (!this.runtime.hasPersona(written)) {
          return failed(`Unknown persona: ${written}`, this.knownPersonas());
        }
        const name = this.memberName(team, written) ?? written;
        if (!team.getState().members.some((m) => m.name === name)) {
          return failed(
            `${name} is not a member of ${team.getState().name}`,
            `Members: ${team
              .getState()
              .members.map((m) => m.name)
              .join(', ')}`
          );
        }
        team.setMembers(
          team.getState().members.map((m) => this.runtime.getPersona(m.name)!),
          name
        );
        const mode = team.getState().config.mergeMode;
        return done(
          `primary: ${name}` +
            (mode === 'primary'
              ? ''
              : `, which only decides under merge: primary (this team merges by ${mode})`),
          { team: team.getState().name, primary: name, merge: mode }
        );
      }

      case 'merge': {
        // `custom(Name)` selects project code to run, and which code runs is
        // declared in the file, never chosen by a command (ADR-028 D9).
        if (text !== null && /^custom\b/.test(text)) {
          return failed(
            'A custom merge is declared in a file, never selected by a command',
            `Declare merge: custom(Name) in the team, or pick one of: ${[...MERGE_MODE_SET].join(', ')}`
          );
        }
        if (text === null || !MERGE_MODE_SET.has(text as MergeMode)) {
          return failed(
            `Unknown merge mode "${text ?? ''}"`,
            `One of: ${[...MERGE_MODE_SET].join(', ')}`
          );
        }
        team.configure({ mergeMode: text as MergeMode });
        return done(`merge: ${text}`, {
          team: team.getState().name,
          merge: text,
        });
      }

      case 'topic': {
        if (text === null) return failed('topic needs a value');
        team.configure({ topic: text });
        return done(`topic: ${text}`, {
          team: team.getState().name,
          topic: text,
        });
      }

      case 'weights': {
        const weights = new Map<string, number>();
        for (const option of command.options) {
          const written = this.resolve(option.name.name);
          if (!this.runtime.hasPersona(written)) {
            return failed(`Unknown persona: ${written}`, this.knownPersonas());
          }
          const name = this.memberName(team, written) ?? written;
          const literal = option.value;
          weights.set(
            name,
            literal && literal.kind === 'NumberLiteral'
              ? (literal as AST.NumberLiteral).value
              : 1
          );
        }
        if (weights.size === 0) {
          return failed('weights needs at least one persona');
        }
        team.configure({ weights });
        return done(
          `weights: ${[...weights].map(([n, w]) => `${n}=${w}`).join(', ')}`,
          { team: team.getState().name, weights: Object.fromEntries(weights) }
        );
      }

      case 'delegate': {
        const members = new Set(team.getState().members.map((m) => m.name));
        const delegates: Record<string, string> = {
          ...team.getState().config.delegates,
        };

        for (const option of command.options) {
          const written = this.resolve(
            option.value && 'name' in option.value
              ? (option.value as AST.Identifier).name
              : ''
          );
          const persona = this.memberName(team, written) ?? written;
          // A delegate that is not a member would route work outside the team,
          // which is an escalation wearing the word "delegate".
          if (!members.has(persona)) {
            return failed(
              `${persona || '(none)'} is not a member of ${team.getState().name}`,
              `Members: ${[...members].join(', ')}`
            );
          }
          delegates[option.name.name] = persona;
        }

        if (Object.keys(delegates).length === 0) {
          return failed('delegate needs at least one subject=persona pair');
        }
        team.configure({ delegates });
        return done(
          `delegate: ${Object.entries(delegates)
            .map(([subject, persona]) => `${subject}→${persona}`)
            .join(', ')}`,
          { team: team.getState().name, delegates }
        );
      }

      case 'quorum': {
        const parsed = parseQuorum(text);
        if (!parsed) {
          return failed(
            `Invalid quorum "${text ?? ''}"`,
            'Write N/M, e.g. quorum=2/3, or a bare count'
          );
        }
        const size = team.getState().members.length;
        if (parsed.required > size) {
          return failed(
            `Quorum ${parsed.required} cannot be met by ${size} member(s)`,
            `Team ${team.getState().name} has ${size} member(s)`
          );
        }
        team.configure({ quorum: parsed });
        return done(`quorum: ${text}`, {
          team: team.getState().name,
          quorum: parsed,
        });
      }

      case 'conflict': {
        const order = (text ?? '')
          .split('>')
          .filter(Boolean)
          .map((name) => this.resolve(name));
        const unknown = order.filter((n) => !this.runtime.hasPersona(n));
        if (order.length < 2) {
          return failed(
            'conflict needs an order of at least two personas',
            'e.g. conflict=Auditor>Critic'
          );
        }
        if (unknown.length > 0) {
          return failed(
            `Unknown persona: ${unknown.join(', ')}`,
            this.knownPersonas()
          );
        }
        const members = order.map(
          (name) => this.memberName(team, name) ?? name
        );
        team.configure({ conflictOrder: members });
        return done(`conflict: ${members.join(' > ')}`, {
          team: team.getState().name,
          order: members,
        });
      }

      // `compose`, `chain` and `parallel` were routed away above.
      default:
        return failed(`"${command.subKind}" is not a configuration command`);
    }
  }

  /**
   * `compose A,B`, `chain A>B>C`, `parallel A,B` — form or reshape a team.
   *
   * `chain` also sets the merge mode, because a chain is an execution shape,
   * not only a membership: the members run in order and each reads the
   * previous answer. `parallel` states the shape it already had — concurrent
   * members — and appends their answers, which is the only merge that keeps
   * every one of them.
   */
  private composition(command: AST.ConfigurationCommand): CommandResult {
    const kind = command.subKind as 'compose' | 'chain' | 'parallel';
    const members = command.options.map((option) =>
      this.resolve(option.name.name)
    );
    if (members.length === 0) {
      return failed(
        `"${kind}" needs personas`,
        kind === 'chain'
          ? 'e.g. /persona chain Auditor>Critic'
          : `e.g. /persona ${kind} Auditor,Critic`
      );
    }

    const declaredName =
      command.value && 'name' in command.value
        ? (command.value as AST.Identifier).name
        : null;
    const name = declaredName ?? defaultTeamName(kind);

    const mergeMode: MergeMode | undefined =
      kind === 'chain' ? 'chain' : kind === 'parallel' ? 'append' : undefined;

    const composed = this.runtime.composeTeam(
      name,
      members,
      mergeMode ? { mergeMode } : {}
    );
    if (!composed.ok) {
      return failed(composed.error.message, this.knownPersonas());
    }

    const shape =
      kind === 'chain'
        ? `${members.join(' → ')}, each reading the previous answer`
        : kind === 'parallel'
          ? `${members.join(', ')} concurrently, answers appended`
          : members.join(', ');

    return done(`Team ${name}: ${shape}`, {
      team: name,
      members,
      ...(mergeMode ? { merge: mergeMode } : {}),
    });
  }

  // ── help ─────────────────────────────────────────────────────────────────

  private help(command: AST.HelpCommand): CommandResult {
    const topic = command.topic;
    const name = topic && 'name' in topic ? topic.name : null;

    const lines: Readonly<Record<string, string>> = {
      activation:
        'activation    +ID  -ID  clear  reset  isolate ID  spawn 3xID (spawn 1xID undoes it)  handover A -> B',
      cognitive:
        'cognitive     depth=1-5  verbosity=1-5  tone=WORD  output=FORMAT  lang=fr  context=SIZE',
      configuration:
        'configuration primary=ID  merge=MODE  weights A=1,B=2  quorum=N/M  conflict=A>B  topic=X  delegate s=ID  compose A,B  chain A>B  parallel A,B',
      team: 'team          team list|show N|load N|unload N|delete N|create N [A,B] merge=M|edit N merge=M|handover N -> M [A=B]',
      workflow:
        'workflow      workflow list|show N|graph N|run N with "x"|pause|resume|cancel|status|save N|delete N|export N|import "p"  — or an inline pipeline: workflow A -> B as N',
      state:
        'state         status  snapshot save|load|list|delete N  session save|load|list|delete N  export "p"  import "p"  convert P to yaml  pack  template persona',
      event: 'event         event emit N|on N|off N|list|watch N|unwatch N',
      observability:
        'observability trace on|off  audit on|off  metrics [reset]  profile  history [N]  explain P  diff A B',
      registry:
        'registry      registry list|show N|search "q"|add N|remove N|sync|auth|publish N|install N|update N|remote',
      module:
        'module        module list|create N|import "p" as NS|export N|deps|namespace [N]|alias A=B',
      test: 'test          test run "suite"|create N|assert EXPR|mock N|coverage|benchmark "suite"|report|watch "suite"',
      query:
        'query         [WITH t AS (…)] SELECT … FROM table [JOIN … ON a == b] [WHERE …] [GROUP BY … [HAVING …]] [ORDER BY …] [LIMIT n] [OFFSET n]  •  query save N …|run N|list|explain  •  tables: personas teams team_members workflows runs skills persona_skills persona_tags registries artifacts trace audit history',
      debug:
        'debug         debug enable|disable|inspect P|stack|watch EXPR|unwatch N|eval EXPR|breakpoint [S|remove S|list]|step',
      security:
        'security      security audit|scan [P]|allowlist list  (sign/verify refuse: persona identity is phase 11)',
      help: 'help          help [topic] — this list, or one line of it',
    };

    if (name === null) {
      return noop(Object.values(lines).join('\n'), {
        topics: Object.keys(lines),
      });
    }

    const line = lines[name.toLowerCase()];
    return line
      ? noop(line, { topic: name })
      : failed(
          `No help for "${name}"`,
          `Topics: ${Object.keys(lines).join(', ')}`
        );
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** A declared alias resolves to what it names; anything else is itself. */
  private resolve(name: string): string {
    return this.session.aliases.get(name) ?? name;
  }

  /**
   * The member of `team` a command names: the member of that name, or the
   * variant a persona with parameters runs as in the team (ADR-043 D4).
   */
  private memberName(team: TeamInstance, written: string): string | null {
    for (const member of team.getState().members) {
      if (member.name === written) return member.name;
      if (
        this.runtime.getPersona(member.name)?.getParams()?.persona === written
      ) {
        return member.name;
      }
    }
    return null;
  }

  private knownPersonas(): string {
    const names = this.runtime.getAllPersonas().map((p) => p.getState().name);
    return names.length > 0
      ? `Loaded personas: ${names.sort().join(', ')}`
      : 'No persona is loaded';
  }
}

/** `2/3` or `2` → the members that must answer, and the total expected. */
function parseQuorum(
  text: string | null
): { required: number; total: number } | null {
  if (text === null) return null;
  const fraction = /^(\d+)\/(\d+)$/.exec(text);
  if (fraction) {
    const [, numerator, denominator] = fraction;
    const n = Number(numerator);
    const m = Number(denominator);
    return n >= 1 && n <= m ? { required: n, total: m } : null;
  }
  const bare = /^\d+$/.test(text) ? Number(text) : null;
  return bare !== null && bare >= 1 ? { required: bare, total: bare } : null;
}

/** The team an unnamed composition forms, one per shape. */
function defaultTeamName(kind: 'compose' | 'chain' | 'parallel'): string {
  return kind === 'compose'
    ? 'Composed'
    : kind === 'chain'
      ? 'Chain'
      : 'Parallel';
}

/** What the history records for one command. */
function describe(body: AST.CommandBody): string {
  const sub = 'subKind' in body ? `:${String(body.subKind)}` : '';
  return `${body.kind.replace('Command', '').toLowerCase()}${sub}`;
}
