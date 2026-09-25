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
 * by editing that file, so a session cannot quietly ungovern a persona.
 *
 * @module @pcl/commands/executor
 */

import type * as AST from '../ast';
import { identifierOf } from './parse';

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESULT
// ═══════════════════════════════════════════════════════════════════════════════

export interface CommandResult {
  readonly ok: boolean;
  /** One line, in the operator's terms, naming what happened. */
  readonly summary: string;
  /** False when the command was valid but the runtime is as it was. */
  readonly changed: boolean;
  readonly data?: Readonly<Record<string, unknown>>;
  /** Present when `ok` is false: why, and what to do instead. */
  readonly suggestion?: string;
}

function done(
  summary: string,
  data?: Readonly<Record<string, unknown>>
): CommandResult {
  return { ok: true, summary, changed: true, ...(data ? { data } : {}) };
}

function noop(
  summary: string,
  data?: Readonly<Record<string, unknown>>
): CommandResult {
  return { ok: true, summary, changed: false, ...(data ? { data } : {}) };
}

function failed(summary: string, suggestion?: string): CommandResult {
  return {
    ok: false,
    summary,
    changed: false,
    ...(suggestion ? { suggestion } : {}),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              THE RUNTIME IT DRIVES
// ═══════════════════════════════════════════════════════════════════════════════

/** A persona, as the executor needs it. */
export interface CommandPersona {
  getState(): { readonly name: string; readonly active: boolean };
  activate(): void;
  deactivate(): void;
  configure(config: Record<string, unknown>): void;
}

/** A team, as the executor needs it. */
export interface CommandTeam {
  getState(): { readonly name: string };
  configure(config: Record<string, unknown>): void;
}

/**
 * The slice of `Runtime` a command touches.
 *
 * Declared here rather than imported so the runtime keeps depending on the
 * commands and not the reverse; `Runtime` satisfies it structurally.
 */
export interface CommandRuntime {
  getPersona(name: string): CommandPersona | undefined;
  getTeam(name: string): CommandTeam | undefined;
  getAllPersonas(): CommandPersona[];
  getAllTeams(): CommandTeam[];
  getActivePersonas(): CommandPersona[];
  reset(): void;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              COGNITIVE VOCABULARY
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * `depth=N` and `verbosity=N` are documented as numbers; the runtime uses
 * words. The mapping is fixed here so a number and a word mean the same thing.
 */
const DEPTH_BY_LEVEL: readonly string[] = [
  'shallow',
  'standard',
  'detailed',
  'thorough',
  'exhaustive',
];

const VERBOSITY_BY_LEVEL: readonly string[] = [
  'minimal',
  'concise',
  'normal',
  'detailed',
  'verbose',
];

const TONES = new Set([
  'formal',
  'casual',
  'technical',
  'creative',
  'balanced',
  'rigorous',
  'direct',
  'socratic',
  'academic',
  'professional',
]);

const OUTPUT_FORMATS = new Set([
  'prose',
  'markdown',
  'json',
  'yaml',
  'code',
  'table',
  'RFC',
  'PRD',
  'ADR',
  'C4',
  'mermaid',
  'plantuml',
  'openapi',
  'executive',
  'structured',
]);

const MERGE_MODES = new Set([
  'primary',
  'consensus',
  'majority',
  'dissent',
  'compare',
  'append',
  'weighted',
  'debate',
  'chain',
  'parallel',
]);

/** Upper bound on `spawn N`, for the reason ADR-002 bounds every iteration. */
export const SPAWN_LIMITS = { min: 1, max: 10 } as const;

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXECUTOR
// ═══════════════════════════════════════════════════════════════════════════════

export class CommandExecutor {
  constructor(private readonly runtime: CommandRuntime) {}

  execute(statement: AST.CommandStatement): CommandResult {
    const body = statement.command;

    switch (body.kind) {
      case 'ActivationCommand':
        return this.activation(body);
      case 'CognitiveCommand':
        return this.cognitive(body);
      case 'ConfigurationCommand':
        return this.configuration(body);
      case 'StateCommand':
        return this.state(body);
      case 'HelpCommand':
        return this.help(body);
      default:
        // Unreachable while the parser refuses unimplemented families by name
        // (ADR-007 D3); a hand-built AST reaches it, and fails closed.
        return failed(
          `The ${body.kind} family has no executor`,
          'It is refused at parse time; this AST was built by hand'
        );
    }
  }

  // ── activation ───────────────────────────────────────────────────────────

  private activation(command: AST.ActivationCommand): CommandResult {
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
    }
  }

  private setActive(
    command: AST.ActivationCommand,
    active: boolean
  ): CommandResult {
    const verb = active ? 'activate' : 'deactivate';
    const names = command.targets.map((t) => identifierOf(t).name);

    const unknown = names.filter((n) => !this.runtime.getPersona(n));
    if (unknown.length > 0) {
      return failed(
        `Unknown persona${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`,
        this.knownPersonas()
      );
    }

    // All or nothing: half of a multi-persona activation applied is a state
    // nobody asked for and nobody can reason about.
    const changed: string[] = [];
    for (const name of names) {
      const persona = this.runtime.getPersona(name)!;
      if (persona.getState().active === active) continue;
      if (active) persona.activate();
      else persona.deactivate();
      changed.push(name);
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
   * `spawn 3xAuditor` — several instances of one persona.
   *
   * Refused rather than approximated: `Runtime` holds one instance per name,
   * so spawning would need `PersonaCompositionState.spawned`/`instances` to be
   * consumed, which nothing does yet. Returning "spawned 3" while creating one
   * would be a lie the event stream would repeat.
   */
  private spawn(command: AST.ActivationCommand): CommandResult {
    const count = command.count?.value ?? 0;
    const name = command.targets[0]
      ? identifierOf(command.targets[0]).name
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
    if (!this.runtime.getPersona(name)) {
      return failed(`Unknown persona: ${name}`, this.knownPersonas());
    }

    return failed(
      `spawn is not implemented: the runtime holds one instance per persona`,
      'It needs PersonaCompositionState.spawned and .instances to be consumed (roadmap 7.3). Until then /persona +' +
        name +
        ' activates the single instance'
    );
  }

  /**
   * `isolate ID` — focus mode: this persona active, every other one not.
   *
   * The keyword existed in the lexer and the AST with no semantics at all
   * (roadmap 7.5). This is the semantics: a reversible narrowing of what is
   * active, expressible in terms the runtime already has.
   */
  private isolate(command: AST.ActivationCommand): CommandResult {
    const names = command.targets.map((t) => identifierOf(t).name);
    const unknown = names.filter((n) => !this.runtime.getPersona(n));
    if (unknown.length > 0) {
      return failed(
        `Unknown persona: ${unknown.join(', ')}`,
        this.knownPersonas()
      );
    }

    const keep = new Set(names);
    const deactivated: string[] = [];

    for (const persona of this.runtime.getActivePersonas()) {
      const name = persona.getState().name;
      if (keep.has(name)) continue;
      persona.deactivate();
      deactivated.push(name);
    }

    const activated: string[] = [];
    for (const name of names) {
      const persona = this.runtime.getPersona(name)!;
      if (persona.getState().active) continue;
      persona.activate();
      activated.push(name);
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
   * `depth=4`, `tone=formal`, … applied to every active persona.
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
        return typeof text === 'string' && TONES.has(text)
          ? { key: 'tone', value: text }
          : {
              error: failed(
                `Unknown tone "${String(text)}"`,
                `One of: ${[...TONES].join(', ')}`
              ),
            };
      case 'output':
        return typeof text === 'string' && OUTPUT_FORMATS.has(text)
          ? { key: 'outputFormat', value: text }
          : {
              error: failed(
                `Unknown output format "${String(text)}"`,
                `One of: ${[...OUTPUT_FORMATS].join(', ')}`
              ),
            };
      case 'lang':
      case 'context':
        return {
          error: failed(
            `"${command.subKind}" has no runtime effect`,
            'The runtime has no language or context setting on a persona; declare the intent in the file instead. Removing the keyword is roadmap 7.4'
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
   * Team configuration. Every sub-command needs a team, and with none loaded
   * the command fails rather than appearing to configure nothing.
   */
  private configuration(command: AST.ConfigurationCommand): CommandResult {
    const teams = this.runtime.getAllTeams();
    if (teams.length === 0) {
      return failed(
        `"${command.subKind}" configures a team, and no team is loaded`,
        'Declare a team in the file and load it first'
      );
    }
    if (teams.length > 1) {
      // Applying to all of them would be a guess about which one the operator
      // meant, and a guess that mutates is worse than a refusal.
      return failed(
        `${teams.length} teams are loaded, so "${command.subKind}" is ambiguous`,
        `Name the team: ${teams.map((t) => t.getState().name).join(', ')}`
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
        if (!this.runtime.getPersona(text)) {
          return failed(`Unknown persona: ${text}`, this.knownPersonas());
        }
        team.configure({ primary: text });
        return done(`primary: ${text}`, {
          team: team.getState().name,
          primary: text,
        });
      }

      case 'merge': {
        if (text === null || !MERGE_MODES.has(text)) {
          return failed(
            `Unknown merge mode "${text ?? ''}"`,
            `One of: ${[...MERGE_MODES].join(', ')}`
          );
        }
        team.configure({ mergeMode: text });
        return done(`merge: ${text}`, {
          team: team.getState().name,
          merge: text,
        });
      }

      case 'weights': {
        const weights: Record<string, number> = {};
        for (const option of command.options) {
          const name = option.name.name;
          if (!this.runtime.getPersona(name)) {
            return failed(`Unknown persona: ${name}`, this.knownPersonas());
          }
          const literal = option.value;
          weights[name] =
            literal && literal.kind === 'NumberLiteral'
              ? (literal as AST.NumberLiteral).value
              : 1;
        }
        if (Object.keys(weights).length === 0) {
          return failed('weights needs at least one persona');
        }
        team.configure({ weights });
        return done(
          `weights: ${Object.entries(weights)
            .map(([n, w]) => `${n}=${w}`)
            .join(', ')}`,
          { team: team.getState().name, weights }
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
        team.configure({ quorum: parsed });
        return done(`quorum: ${text}`, {
          team: team.getState().name,
          quorum: parsed,
        });
      }

      case 'conflict': {
        const order = (text ?? '').split('>').filter(Boolean);
        if (order.length < 2) {
          return failed(
            'conflict needs an order of at least two personas',
            'e.g. conflict=Auditor>Critic'
          );
        }
        const unknown = order.filter((n) => !this.runtime.getPersona(n));
        if (unknown.length > 0) {
          return failed(
            `Unknown persona: ${unknown.join(', ')}`,
            this.knownPersonas()
          );
        }
        team.configure({ conflictOrder: order });
        return done(`conflict: ${order.join(' > ')}`, {
          team: team.getState().name,
          order,
        });
      }

      default:
        return failed(
          `"${command.subKind}" is not implemented`,
          'Composition commands (delegate, compose, chain, parallel, topic) are roadmap 7.5'
        );
    }
  }

  // ── state ────────────────────────────────────────────────────────────────

  /**
   * Snapshots and sessions are bound to `SnapshotManager`/`RestoreManager` in
   * roadmap 7.6. Until that wiring lands, these refuse by name rather than
   * pretending to save anything — a snapshot that silently did not exist is
   * the worst possible failure for this family.
   */
  private state(command: AST.StateCommand): CommandResult {
    if (command.subKind === 'status') {
      const personas = this.runtime.getAllPersonas();
      const active = this.runtime
        .getActivePersonas()
        .map((p) => p.getState().name);
      const teams = this.runtime.getAllTeams().map((t) => t.getState().name);

      return noop(
        `${personas.length} persona(s), ${active.length} active${active.length > 0 ? ` (${active.join(', ')})` : ''}; ${teams.length} team(s)`,
        {
          personas: personas.map((p) => p.getState().name),
          active,
          teams,
        }
      );
    }

    return failed(
      `"${command.subKind}" is not wired yet`,
      'Snapshots and sessions are bound to SnapshotManager in roadmap 7.6. /persona status works today'
    );
  }

  // ── help ─────────────────────────────────────────────────────────────────

  private help(command: AST.HelpCommand): CommandResult {
    const topic = command.topic;
    const name = topic && 'name' in topic ? topic.name : null;

    const lines = [
      'Activation    /persona +ID   -ID   clear   reset   isolate ID',
      'Cognitive     /persona depth=1-5   verbosity=1-5   tone=WORD   output=FORMAT',
      'Configuration /persona primary=ID   merge=MODE   weights A=1,B=2   quorum=N/M   conflict=A>B>C',
      'State         /persona status',
    ];

    if (name === null) {
      return noop(lines.join('\n'), {
        topics: ['activation', 'cognitive', 'configuration', 'state'],
      });
    }

    const line = lines.find((l) =>
      l.toLowerCase().startsWith(name.toLowerCase())
    );
    return line
      ? noop(line, { topic: name })
      : failed(
          `No help for "${name}"`,
          'Topics: activation, cognitive, configuration, state'
        );
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private knownPersonas(): string {
    const names = this.runtime.getAllPersonas().map((p) => p.getState().name);
    return names.length > 0
      ? `Loaded personas: ${names.sort().join(', ')}`
      : 'No persona is loaded';
  }
}

/** `2/3` or `2` → the number of members that must answer. */
function parseQuorum(text: string | null): number | null {
  if (text === null) return null;
  const fraction = /^(\d+)\/(\d+)$/.exec(text);
  if (fraction) {
    const [, numerator, denominator] = fraction;
    const n = Number(numerator);
    const m = Number(denominator);
    return n >= 1 && n <= m ? n : null;
  }
  const bare = /^\d+$/.test(text) ? Number(text) : null;
  return bare !== null && bare >= 1 ? bare : null;
}
