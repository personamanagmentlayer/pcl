/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The event and observability families (ADR-007 D4, ROADMAP 7.8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `trace`, `audit`, `metrics`, `profile`, `history`, `explain` and `diff` read
 * the session's event record and the runtime's own state; `event` subscribes to
 * event types and counts them.
 *
 * What a command may not do here is **supply a handler**: running code that
 * arrived as text is exactly what ADR-001 refuses, so `event on NAME` records
 * occurrences and the parser refuses a handler expression by name.
 *
 * Everything read here is content-free. The trace stores
 * `describeRuntimeEvent` summaries — identifiers, statuses, counts, durations —
 * never a prompt, a response or a persona's memory.
 *
 * @module @pcl/commands/families/observability
 */

import { personaReferenceName } from '../target';
import type * as AST from '../../ast';
import { formatBytes, getProfiler } from '../../observability/profiler';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';

/** Event types a session may watch: the runtime's own, and session events. */
const KNOWN_EVENT_PREFIXES = [
  'persona:',
  'team:',
  'workflow:',
  'command:',
  'session:',
] as const;

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENT
// ═══════════════════════════════════════════════════════════════════════════════

export function executeEvent(
  context: CommandContext,
  command: AST.EventCommand
): CommandResult {
  const { session } = context;
  const name = command.event?.name ?? null;

  switch (command.subKind) {
    case 'emit': {
      // A command cannot forge a runtime event: the union is closed, and a
      // fake `workflow:completed` in the record would be worse than no event
      // at all. What it can do is mark the stream — `session:marker`, carrying
      // the label the operator chose — so a transcript can be cut into phases.
      if (isEventName(name!)) {
        return failed(
          `"${name}" is a runtime event, and a command may not emit one`,
          'Emit a marker instead: /persona event emit checkpoint — it is recorded as session:marker'
        );
      }
      session.emittedEvents.set(
        name!,
        (session.emittedEvents.get(name!) ?? 0) + 1
      );
      context.runtime.emitMarker(name!);
      return done(`Emitted marker "${name}"`, {
        marker: name,
        event: 'session:marker',
      });
    }

    case 'on':
    case 'watch': {
      if (name === null) {
        return noop(
          session.watchedEvents.size === 0
            ? 'No event is being watched'
            : `Watching: ${[...session.watchedEvents.keys()].join(', ')}`,
          { watched: [...session.watchedEvents.keys()] }
        );
      }
      if (!isEventName(name)) return unknownEvent(name);
      if (session.watchedEvents.has(name)) {
        return noop(`Already watching ${name}`, { event: name });
      }
      if (session.watchedEvents.size >= SESSION_LIMITS.watches) {
        return failed(
          `A session watches at most ${SESSION_LIMITS.watches} event types`,
          'Stop one first: /persona event off <name>'
        );
      }
      session.watchedEvents.set(name, 0);
      return done(`Watching ${name}`, { event: name });
    }

    case 'off':
    case 'unwatch': {
      if (name === null) {
        const count = session.watchedEvents.size;
        if (count === 0) return noop('No event was being watched');
        session.watchedEvents.clear();
        return done(`Stopped watching ${count} event type(s)`, {
          stopped: count,
        });
      }
      return session.watchedEvents.delete(name)
        ? done(`Stopped watching ${name}`, { event: name })
        : noop(`${name} was not being watched`, { event: name });
    }

    case 'list': {
      const watched = [...session.watchedEvents].map(([event, count]) => ({
        event,
        seen: count,
      }));
      const emitted = [...session.emittedEvents].map(([event, count]) => ({
        event,
        emitted: count,
      }));

      const lines = [
        watched.length === 0
          ? 'Watching: (nothing)'
          : `Watching: ${watched.map((w) => `${w.event} (${w.seen} seen)`).join(', ')}`,
        emitted.length === 0
          ? 'Emitted: (nothing)'
          : `Emitted: ${emitted.map((e) => `${e.event} ×${e.emitted}`).join(', ')}`,
      ];

      return noop(lines.join('\n'), { watched, emitted });
    }
  }
}

function isEventName(name: string): boolean {
  return KNOWN_EVENT_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function unknownEvent(name: string): CommandResult {
  return failed(
    `"${name}" does not look like a runtime event`,
    `Event names are prefixed: ${KNOWN_EVENT_PREFIXES.join(', ')} — e.g. workflow:completed`
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              OBSERVABILITY
// ═══════════════════════════════════════════════════════════════════════════════

export async function executeObservability(
  context: CommandContext,
  command: AST.ObservabilityCommand
): Promise<CommandResult> {
  switch (command.subKind) {
    case 'trace':
      return toggleTrace(context, command);
    case 'audit':
      return toggleAudit(context, command);
    case 'history':
      return history(context, command);
    case 'metrics':
      return metrics(context, command);
    case 'profile':
      return profile();
    case 'explain':
      return explain(context, command);
    case 'diff':
      return diff(context, command);
  }
}

function toggleTrace(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const { session } = context;
  const wanted = booleanValue(command);

  if (wanted === null) {
    const entries = session.traceEntries;
    if (!session.tracing && entries.length === 0) {
      return noop('Tracing is off', { tracing: false, entries: 0 });
    }
    const shown = entries.slice(-20);
    return noop(
      [
        `Tracing is ${session.tracing ? 'on' : 'off'}, ${entries.length} entry(ies) recorded` +
          (entries.length > shown.length ? `, last ${shown.length} shown` : ''),
        ...shown.map(
          (entry) => `  ${entry.at} ${entry.level} ${entry.message}`
        ),
      ].join('\n'),
      { tracing: session.tracing, entries: entries.length, recent: shown }
    );
  }

  if (session.tracing === wanted) {
    return noop(`Tracing was already ${wanted ? 'on' : 'off'}`, {
      tracing: wanted,
    });
  }

  session.tracing = wanted;
  if (!wanted) session.clearTrace();

  return done(
    wanted
      ? `Tracing on; the last ${SESSION_LIMITS.trace} events are kept, without any content`
      : 'Tracing off; the recorded entries were discarded',
    { tracing: wanted }
  );
}

function toggleAudit(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const { session } = context;
  const wanted = booleanValue(command);

  if (wanted === null) {
    const entries = session.auditEntries;
    return noop(
      [
        `Audit is ${session.auditing ? 'on' : 'off'}, ${entries.length} record(s)`,
        ...entries
          .slice(-20)
          .map((entry) => `  ${entry.at} ${entry.type} ${entry.message}`),
      ].join('\n'),
      { auditing: session.auditing, records: entries.length }
    );
  }

  if (session.auditing === wanted) {
    return noop(`Audit was already ${wanted ? 'on' : 'off'}`, {
      auditing: wanted,
    });
  }

  session.auditing = wanted;
  return done(
    wanted
      ? 'Audit on; decisions and failures are recorded, without any content'
      : 'Audit off; the records are kept and readable with /persona audit',
    { auditing: wanted }
  );
}

function history(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const entries = context.session.historyEntries;
  const limit =
    command.value && command.value.kind === 'NumberLiteral'
      ? Math.max(1, Math.min(command.value.value, SESSION_LIMITS.history))
      : 20;

  // The `history` command itself is recorded after it runs, so it never shows
  // itself — a listing that always ended with "history" would be noise.
  const shown = entries.slice(-limit);

  return noop(
    shown.length === 0
      ? 'No command has been run in this session'
      : shown
          .map(
            (entry) =>
              `${entry.at} ${entry.ok ? (entry.changed ? '±' : '=') : '✗'} ${entry.command}: ${entry.summary.split('\n')[0]}`
          )
          .join('\n'),
    { history: shown, total: entries.length }
  );
}

/**
 * Counters taken from the runtime's own state rather than from a parallel
 * collector: persona statistics are updated by every invocation, so they cannot
 * disagree with what happened.
 */
function metrics(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const { runtime, session } = context;

  if (
    command.value &&
    command.value.kind === 'Identifier' &&
    command.value.name === 'reset'
  ) {
    const watched = [...session.watchedEvents.keys()];
    for (const event of watched) session.watchedEvents.set(event, 0);
    session.clearTrace();
    return done('Reset the session counters and the trace buffer', {
      watched: watched.length,
    });
  }

  const personas = runtime.getAllPersonas().map((persona) => {
    const state = persona.getState();
    return {
      name: state.name,
      active: state.active,
      messages: state.stats.messagesProcessed,
      tokens: state.stats.tokensUsed,
      activations: state.stats.activationCount,
      averageMs: Math.round(state.stats.averageResponseTime),
    };
  });

  const teams = runtime.getAllTeams().map((team) => {
    const state = team.getState();
    return {
      name: state.name,
      requests: state.stats.requestsProcessed,
      consensus: state.stats.consensusReached,
      conflicts: state.stats.conflictsResolved,
    };
  });

  const totals = personas.reduce(
    (sum, persona) => ({
      messages: sum.messages + persona.messages,
      tokens: sum.tokens + persona.tokens,
    }),
    { messages: 0, tokens: 0 }
  );

  const lines = [
    `${personas.length} persona(s): ${totals.messages} message(s), ${totals.tokens} token(s)`,
    ...personas.map(
      (persona) =>
        `  ${persona.name}: ${persona.messages} message(s), ${persona.tokens} token(s), ${persona.averageMs}ms average`
    ),
    ...(teams.length > 0
      ? [
          `${teams.length} team(s):`,
          ...teams.map(
            (team) =>
              `  ${team.name}: ${team.requests} request(s), ${team.consensus} consensus, ${team.conflicts} conflict(s) resolved`
          ),
        ]
      : []),
    `commands: ${context.session.historyEntries.length} in this session`,
  ];

  return noop(lines.join('\n'), { personas, teams, totals });
}

/** Process-level numbers, from the profiler the runtime already ships. */
async function profile(): Promise<CommandResult> {
  const stats = await getProfiler().getRuntimeStats();

  return noop(
    [
      `heap      ${formatBytes(stats.heapUsed)} of ${formatBytes(stats.heapTotal)}`,
      `rss       ${formatBytes(stats.rss)}`,
      `event loop lag ${stats.eventLoopLag}ms`,
      `handles   ${stats.activeHandles} active, ${stats.activeRequests} request(s)`,
      `uptime    ${Math.round(stats.uptime)}s`,
    ].join('\n'),
    { ...stats }
  );
}

/**
 * `explain P` — why this persona behaves the way it does.
 *
 * It states which constraints are **verified** and which are only guidance,
 * because that distinction is the one a reader of a persona most often gets
 * wrong, and the one ADR-005 exists to make visible.
 */
function explain(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const name = personaReferenceName(command.targets[0]);
  const persona = context.runtime.getPersona(name);
  if (!persona) return unknownPersona(context, name);

  const state = persona.getState();
  const config = state.config;
  const verified = config.constraints.filter((c) => c.contract !== null);
  const guidance = config.constraints.filter((c) => c.contract === null);
  const capabilities = persona.describeCapabilities();
  // Declared and not offered is the case worth a line of its own: the file says
  // the persona can do it and the model is never shown it (ADR-013 D3).
  const withheld = capabilities.declared.filter(
    (name) => !capabilities.offered.includes(name)
  );

  const lines = [
    `${state.name} — ${config.intent || '(no intent declared)'}`,
    `  active:      ${state.active}`,
    `  tone/depth:  ${config.tone} / ${config.depth}, verbosity ${config.verbosity}`,
    `  output:      ${config.outputFormat}${config.language ? `, in ${config.language}` : ''}`,
    `  context:     ${config.contextSize}, ${state.memory.shortTerm.length} message(s) held`,
    `  model:       ${config.model ?? (config.tier ? `tier ${config.tier}` : '(provider default)')}`,
    `  verified:    ${
      config.verify.length === 0
        ? '(nothing — this persona has no contract)'
        : config.verify
            .map(
              (v) =>
                `${v.name} → ${v.verifier}${origin(v.from, config.inheritedFrom, config.composedFrom)}`
            )
            .join(', ')
    }`,
    ...(config.inheritedFrom.length > 0
      ? [`  inherits from: ${config.inheritedFrom.join(' → ')}`]
      : []),
    // Composition is reported, not inferred from a longer constraint list: a
    // persona is governed by what its fragments carry, and an operator reading
    // `explain` has to be able to go and read them (ADR-009 D4).
    ...(config.composedFrom.length > 0
      ? [`  composed of: ${config.composedFrom.join(', ')}`]
      : []),
    ...(config.fragmentInstructions.length > 0
      ? [
          '  instructions from fragments:',
          ...config.fragmentInstructions.map(
            (i) => `    · ${i.from}: ${i.text}`
          ),
        ]
      : []),
    `  on violation:${config.onViolation.kind === 'fail' ? ' fail' : ` regenerate(${config.onViolation.attempts})`}`,
    ...(capabilities.declared.length > 0
      ? [
          `  can invoke:  ${
            capabilities.offered.length === 0
              ? '(nothing — every declared capability is withheld by the tool policy)'
              : capabilities.offered.join(', ')
          }, over at most ${capabilities.rounds} round(s)`,
          ...(withheld.length > 0
            ? [
                `  withheld:    ${withheld.join(', ')} — declared, and not offered to the model`,
              ]
            : []),
        ]
      : []),
    ...(verified.length > 0
      ? [
          '  constraints that are checked:',
          ...verified.map(
            (c) =>
              `    ✓ ${c.text} (${c.contract})${origin(c.from, config.inheritedFrom, config.composedFrom)}`
          ),
        ]
      : []),
    ...(guidance.length > 0
      ? [
          '  constraints that are only instructions to the model:',
          ...guidance.map(
            (c) =>
              `    · ${c.text}${origin(c.from, config.inheritedFrom, config.composedFrom)}`
          ),
        ]
      : []),
  ];

  return noop(lines.join('\n'), {
    persona: state.name,
    capabilities: [...capabilities.offered],
    capabilitiesWithheld: withheld,
    capabilityRounds: capabilities.rounds,
    verified: config.verify.map((v) => v.name),
    checkedConstraints: verified.length,
    unverifiedConstraints: guidance.length,
    composedFrom: [...config.composedFrom],
    inheritedFrom: [...config.inheritedFrom],
  });
}

/**
 * ` [from X]`, or nothing when the persona declared the item itself.
 *
 * Says **how** X contributed when it can: a parent and a fragment put a
 * constraint in the same list by different rules — a parent's can be overridden,
 * a fragment's cannot be removed — and an operator deciding what to edit needs
 * to know which (ADR-010 D3).
 */
function origin(
  from: string | null | undefined,
  inherited: readonly string[] = [],
  composed: readonly string[] = []
): string {
  if (from === null || from === undefined) return '';
  if (inherited.includes(from)) return ` [inherited from ${from}]`;
  if (composed.includes(from)) return ` [from the ${from} skill]`;
  return ` [from ${from}]`;
}

/** `diff A B` — what differs between two personas' effective configuration. */
function diff(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const [leftName, rightName] = command.targets.map((entry) =>
    personaReferenceName(entry)
  );
  const left = context.runtime.getPersona(leftName);
  const right = context.runtime.getPersona(rightName);

  if (!left) return unknownPersona(context, leftName);
  if (!right) return unknownPersona(context, rightName);

  const a = left.getState().config;
  const b = right.getState().config;

  const fields: [string, unknown, unknown][] = [
    ['intent', a.intent, b.intent],
    ['tone', a.tone, b.tone],
    ['depth', a.depth, b.depth],
    ['verbosity', a.verbosity, b.verbosity],
    ['outputFormat', a.outputFormat, b.outputFormat],
    ['language', a.language, b.language],
    ['contextSize', a.contextSize, b.contextSize],
    ['tier', a.tier, b.tier],
    ['model', a.model, b.model],
    ['temperature', a.temperature, b.temperature],
    ['maxTokens', a.maxTokens, b.maxTokens],
    ['promptCache', a.promptCache, b.promptCache],
    ['onStream', a.onStream, b.onStream],
    ['onViolation', a.onViolation.kind, b.onViolation.kind],
    [
      'verify',
      a.verify.map((v) => `${v.name}→${v.verifier}`).join(','),
      b.verify.map((v) => `${v.name}→${v.verifier}`).join(','),
    ],
    ['skills', a.skills.join(','), b.skills.join(',')],
    ['tags', a.tags.join(','), b.tags.join(',')],
    ['constraints', a.constraints.length, b.constraints.length],
  ];

  const differences = fields.filter(([, x, y]) => x !== y);

  if (differences.length === 0) {
    return noop(
      `${leftName} and ${rightName} have the same effective configuration`,
      { left: leftName, right: rightName, differences: [] }
    );
  }

  return noop(
    [
      `${leftName} vs ${rightName}: ${differences.length} difference(s)`,
      ...differences.map(
        ([field, x, y]) => `  ${field}: ${display(x)} | ${display(y)}`
      ),
    ].join('\n'),
    {
      left: leftName,
      right: rightName,
      differences: differences.map(([field, x, y]) => ({
        field,
        left: x,
        right: y,
      })),
    }
  );
}

function display(value: unknown): string {
  if (value === null || value === undefined) return '(none)';
  if (value === '') return '(empty)';
  return String(value);
}

// ── helpers ──────────────────────────────────────────────────────────────────

function booleanValue(command: AST.ObservabilityCommand): boolean | null {
  const value = command.value;
  if (value && value.kind === 'BooleanLiteral') return value.value;
  return null;
}

function unknownPersona(context: CommandContext, name: string): CommandResult {
  const names = context.runtime
    .getAllPersonas()
    .map((p) => p.getState().name)
    .sort();
  return failed(
    `Unknown persona: ${name}`,
    names.length > 0
      ? `Loaded personas: ${names.join(', ')}`
      : 'No persona is loaded'
  );
}
