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

import { instanceForCommand, personaReferenceName } from '../target';
import type * as AST from '../../ast';
import { formatBytes, getProfiler } from '../../observability/profiler';
import { SESSION_LIMITS } from '../session';
import type { CommandContext } from '../executor';
import { done, failed, noop, type CommandResult } from '../result';
import { describeAccessSurface } from '../../access/prompt';
import { describeCache, durationText } from '../../compose/session-settings';
import { readExperiment, shareText } from '../../compose/experiment';
import { routerTargets } from '../../runtime/router';
import {
  attachmentPath,
  comparableSetting,
  configuredViolation,
  describeComparison,
  type ComparisonConstraint,
} from '../../compose/setting-comparisons';
import { describeDecider, type ApprovalPolicy } from '../../compose/approval';
import type { RetrievalSettings } from '../../compose/retrieval';
import { describePersonaMeta } from '../../compose/persona-meta';
import type { PersonaSessionSettings } from '../../runtime/session/binding';
import type { CapabilityProvenance, PersonaInstance } from '../../runtime';
import { CAPABILITY_IMPLEMENTATION_DIR, SLOT_LIMITS } from '../../types';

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

/** `own`, `parent P`, `interface I`, and `redefines K` for an override. */
function provenanceText(entry: CapabilityProvenance): string {
  const origin =
    entry.from.kind === 'own' ? 'own' : `${entry.from.kind} ${entry.from.name}`;
  return entry.replaces.length > 0
    ? `${origin}, redefines ${entry.replaces.join(', ')}`
    : origin;
}

/** Where a project implements a key, if it does: segments are folders. */
function implementationFile(key: string): string {
  return `${CAPABILITY_IMPLEMENTATION_DIR}/${key.split('::').join('/')}.*`;
}

/** One line per tool whose implementation is not its own name, or whose origin is not the persona. */
function capabilityProvenanceLines(
  implementations: readonly ({ readonly tool: string } & CapabilityProvenance)[]
): string[] {
  const told = implementations.filter(
    (entry) => entry.key !== entry.tool || entry.from.kind !== 'own'
  );
  if (told.length === 0) return [];
  return [
    '  implemented by:',
    ...told.map(
      (entry) =>
        `    · ${entry.tool} → ${entry.key} (${provenanceText(entry)}) — ${implementationFile(entry.key)} or a host handler of that key`
    ),
  ];
}

/**
 * `explain P` — why this persona behaves the way it does.
 *
 * It states which constraints are **verified** and which are only guidance,
 * because that distinction is the one a reader of a persona most often gets
 * wrong, and the one ADR-005 exists to make visible.
 */
/**
 * What `retrieval { }` does with each message (ADR-066 D6, N18): where the
 * text goes, the bounds, what it costs and what a failure does — the data
 * flow an operator must see without reading the file.
 */
function retrievalLines(
  retrieval: RetrievalSettings | null,
  rounds: number,
  offered: readonly string[]
): string[] {
  if (retrieval === null) return [];
  // A source the model is offered too — a fn written in the persona grants
  // it (ADR-026 D3) — is grounded AND agentic: said, not left to infer.
  const alsoOffered = offered.includes(retrieval.source);
  return [
    `  retrieval:   ${retrieval.source} before each message — at most ${retrieval.limit} passage(s), timeout ${retrieval.timeoutMs / 1000}s — applied` +
      (alsoOffered
        ? `; grounded AND offered to the model, which may call ${retrieval.source} itself (a fn in the persona is a grant)`
        : '; not offered to the model'),
    `  data flow:   the text of every message this persona receives is sent to ${retrieval.source}; in a chain team, that text is the previous member's answer`,
    `  passages:    reach the request as data inside <retrieved>, right before the message — never the system prompt, never remembered`,
    `  cost:        1 retrieval + at most ${rounds + 1} model call(s) per message; a failed retrieval refuses the message, never retried`,
  ];
}

function explain(
  context: CommandContext,
  command: AST.ObservabilityCommand
): CommandResult {
  const name = personaReferenceName(command.targets[0]);
  // A template has no instance of its own (ADR-044): its family is explained.
  if (context.runtime.isTemplate(name)) return explainTemplate(context, name);
  // An experiment is a dispatch, not a persona (ADR-067 D6).
  if (context.runtime.getExperiment(name) !== undefined) {
    return explainExperiment(context, name);
  }
  const persona = instanceForCommand(context.runtime, name);
  if (!persona) return unknownPersona(context, name);

  const state = persona.getState();
  const config = state.config;
  const parameterLines = describeParameters(context, persona);
  const template = context.runtime.agentTemplate(
    persona.getParams()?.persona ?? state.name
  );
  const verified = config.constraints.filter((c) => c.contract !== null);
  const guidance = config.constraints.filter((c) => c.contract === null);
  const capabilities = persona.describeCapabilities();
  // Declared and not offered is the case worth a line of its own: the file says
  // the persona can do it and the model is never shown it (ADR-013 D3).
  const withheld = capabilities.declared.filter(
    (name) => !capabilities.offered.includes(name)
  );

  // A handover no longer copies the conversation (ADR-020 D4/D12, decided
  // 2026-12-07): it moves judgements only, so there is nothing of another
  // persona's history held in `state.memory.shortTerm` to report here. A
  // journal-based provenance line (which persona's lineage this one carries)
  // is deferred to the pass that implements ADR-020 D2.
  const lock = persona.getLock();
  const risk = context.runtime.getRisk(state.name);
  const decidesFor = context.runtime.approvalPinnedBy(state.name);

  const lines = [
    `${state.name} — ${config.intent ? shownText(config.intent) : '(no intent declared)'}`,
    ...(template !== null
      ? [
          `  agent of:    ${template} — its slots fixed when the host instantiated it, its permissions exactly the template's (ADR-044)`,
        ]
      : []),
    ...parameterLines,
    `  active:      ${state.active}`,
    // The level and the autonomous mode (ADR-030): an operator must see that
    // a persona runs without the controls its level requires.
    ...(risk !== null
      ? [
          `  risk:        ${risk.level}${risk.written !== risk.level ? ` (written ${risk.written})` : ''}${risk.because !== null ? ` — ${risk.because}` : ''} — a PCL level, not a legal category`,
        ]
      : []),
    ...(risk?.autonomous
      ? [
          `  autonomous:  ${risk.autonomous.reason} — runs without ${risk.autonomous.waived.length > 0 ? risk.autonomous.waived.join(', ') : 'approval'}${(config.approvals?.entries.length ?? 0) > 0 && risk.autonomous.waived.length > 0 ? '; no decider — human or agent — is asked for the approvals it declares either' : ''}; the host allowed it, and the audit log records each waiver`,
        ]
      : []),
    ...(lock !== null
      ? [
          `  locked:      ${lock.reason ?? '(no reason given)'}${lock.from !== null ? ` [inherited from ${lock.from}]` : ''} — every change is refused; a different file lifts it`,
        ]
      : []),
    // Provenance (ADR-085): each key with what PCL does with it — published
    // or carried — so a date the author wrote never reads as one PCL keeps.
    ...(config.meta
      ? describePersonaMeta(config.meta).map(
          (line, index) => `${index === 0 ? '  meta:' : ''}`.padEnd(15) + line
        )
      : []),
    // Named values (ADR-042 D9): applied — each constant this persona sees
    // and each property folded from one, with what it read.
    ...((config.constants ?? []).length > 0
      ? [
          `  constants:   ${(config.constants ?? [])
            .map(
              (constant) =>
                `${constant.name} = ${constant.value}${constant.from !== null ? ` (from ${constant.from})` : ''}`
            )
            .join(', ')} — applied`,
        ]
      : []),
    ...(config.foldedProperties ?? []).map(
      (folded) =>
        `  ${folded.property}:`.padEnd(15) +
        `${folded.source} ← ${folded.bindings.join(', ')}`
    ),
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
    // Each skill read from a SKILL.md, by the reference written (ADR-081
    // D10): where its text came from — by identity first when the file does
    // not say it (a remote skill's file is its cache, RA2) — and the digest
    // that pins it.
    ...(config.composedSources ?? []).map(composedSourceLine),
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
          // Which code each tool runs and why (ADR-040): an inherited
          // `search` and an override of it are one tool and two files.
          ...capabilityProvenanceLines(capabilities.implementations),
        ]
      : []),
    ...retrievalLines(
      config.retrieval,
      capabilities.rounds,
      capabilities.offered
    ),
    ...accessLines(config.access, capabilities.declared.length > 0),
    ...approvalLines(config.approvals, decidesFor),
    ...sessionLines(persona.sessionSettings()),
    ...confidencePolicyLines(persona.confidencePolicies()),
    ...(verified.length > 0
      ? [
          '  constraints that are checked:',
          ...verified.map(
            (c) =>
              `    ✓ ${shownText(c.text)} (${c.contract})${origin(c.from, config.inheritedFrom, config.composedFrom)}`
          ),
        ]
      : []),
    ...comparisonLines(config.comparisons, config),
    ...(guidance.length > 0
      ? [
          '  constraints that are only instructions to the model:',
          ...guidance.map(
            (c) =>
              `    · ${shownText(c.text)}${origin(c.from, config.inheritedFrom, config.composedFrom)}`
          ),
        ]
      : []),
  ];

  return noop(lines.join('\n'), {
    persona: state.name,
    capabilities: [...capabilities.offered],
    capabilityImplementations: capabilities.implementations.map((entry) => ({
      tool: entry.tool,
      key: entry.key,
      origin: provenanceText(entry),
      file: implementationFile(entry.key),
    })),
    capabilitiesWithheld: withheld,
    capabilityRounds: capabilities.rounds,
    verified: config.verify.map((v) => v.name),
    checkedConstraints: verified.length,
    unverifiedConstraints: guidance.length,
    comparisons: config.comparisons.map((comparison) => ({
      rule: describeComparison(comparison),
      skill: comparison.skill,
      via: comparison.via,
      applied: true,
      holdsNow: configuredViolation([comparison], config) === null,
    })),
    composedFrom: [...config.composedFrom],
    inheritedFrom: [...config.inheritedFrom],
    accessRules: describeAccessSurface(config.access).length,
    requestScope: (config.access?.subjects ?? []).map((s) => s.verifier),
    locked: lock !== null,
    risk: risk?.level ?? null,
    autonomous: risk?.autonomous !== null && risk?.autonomous !== undefined,
    approvals: (config.approvals?.entries ?? []).map((entry) => ({
      kind: entry.kind,
      target: entry.target,
      decider: describeDecider(entry.decider),
      withinMs: entry.withinMs,
      from: entry.from,
    })),
    decidesApprovalsFor: [...decidesFor],
    session: sessionData(persona.sessionSettings()),
  });
}

/**
 * The comparisons the persona runs under (ADR-046 D8): its own, its
 * ancestors', and each skill's precondition on it, with the skill and the
 * path that attached it. Applied: the persona was built only because each
 * held, and no `configure`, carried session setting or restore may break one.
 * None reaches the prompt — a precondition is not model guidance.
 */
/**
 * One `composed from` line of `explain` (ADR-081 D10, RA2): the identity read
 * first when the file does not say it — `x → applied: composed from
 * @acme/skills/x@1.2.0 (.pcl/skills/<sha256>.md, sha256 1a2b…)` — and the
 * file alone when it does.
 */
function composedSourceLine(source: {
  readonly specifier: string;
  readonly file: string;
  readonly digest: string | null;
  readonly skillProvenance?: string;
}): string {
  const digest =
    source.digest !== null ? `sha256 ${source.digest.slice(0, 12)}…` : null;
  const identity = source.skillProvenance;
  if (identity !== undefined && identity !== source.file) {
    return `    ${source.specifier} → applied: composed from ${identity} (${[source.file, digest].filter((part) => part !== null).join(', ')})`;
  }
  return `    ${source.specifier} → applied: composed from ${source.file}${digest !== null ? ` (${digest})` : ''}`;
}

function comparisonLines(
  comparisons: readonly ComparisonConstraint[],
  config: object
): string[] {
  if (comparisons.length === 0) return [];
  const values = config as Readonly<Record<string, unknown>>;
  return [
    '  compared at load and at every change:',
    ...comparisons.map((comparison) => {
      const key = comparableSetting(comparison.field)?.configKey;
      const now =
        key === undefined
          ? ''
          : `; now ${typeof values[key] === 'string' ? JSON.stringify(values[key]) : String(values[key])}`;
      const source =
        comparison.skill === null
          ? attachmentPath(comparison)
          : `precondition of the ${comparison.skill} skill, through ${attachmentPath(comparison)}`;
      const holds =
        key === undefined || configuredViolation([comparison], values) === null;
      return holds
        ? `    ✓ ${describeComparison(comparison)} — ${source} — applied${now}`
        : `    ⚠ ${describeComparison(comparison)} — ${source} — the declared value is not a constant and was not verified (E_SEMANTIC_014); enforced on every value set at run time${now}`;
    }),
  ];
}

/**
 * What waits for a decision, and who decides it (ADR-031, ADR-038) — an agent
 * named as what it is, a filter, never as human oversight — and, for a
 * persona some `agent(P)` names, whom it decides for.
 */
function approvalLines(
  approvals: ApprovalPolicy | null,
  decidesFor: readonly string[]
): string[] {
  const lines: string[] = [];
  for (const entry of approvals?.entries ?? []) {
    const who =
      entry.decider?.kind === 'agent'
        ? `${describeDecider(entry.decider)} — another persona decides: a filter, not human oversight`
        : entry.decider?.kind === 'requester'
          ? 'requester — the person driving the session confirms'
          : entry.decider?.kind === 'role'
            ? `${describeDecider(entry.decider)} — a human holding the role`
            : '(no decider — refused at load)';
    lines.push(
      `  approval:    ${entry.kind} ${entry.target} — ${who}, within ${entry.withinMs !== null ? `${entry.withinMs / 1000}s` : 'the project default'}${entry.from !== null ? ` [inherited from ${entry.from}]` : ''}`
    );
  }
  if (decidesFor.length > 0) {
    lines.push(
      `  decides:     approvals for ${decidesFor.join(', ')} — one call per request with no history, a closed verdict or a refusal; pinned, so it cannot be swapped or handed over`
    );
  }
  return lines;
}

/**
 * What a persona sees of the session, what reshapes it, what it shares and
 * caches (ADR-020) — every declared layer named, and the ones that cost
 * reproducibility or fabricate text said to (decision D14 of 2026-10-18).
 */
/** `on_low_confidence` and `calibration` (ADR-067 D10, D11), as explain says them. */
function confidencePolicyLines(
  policies: ReturnType<PersonaInstance['confidencePolicies']>
): string[] {
  return [
    ...(policies.escalation !== null
      ? [
          `  on low confidence: escalate to ${policies.escalation.target} below ${(policies.escalation.thresholdBp / 10_000).toFixed(2)} — measured or calibrated only; an estimate decides nothing; the draft is never returned`,
        ]
      : []),
    ...(policies.calibration !== null
      ? [
          `  calibration: ${policies.calibration.path} — measured confidence only, pinned`,
        ]
      : []),
  ];
}

function sessionLines(settings: PersonaSessionSettings | null): string[] {
  if (settings === null) return [];
  const { memory, share, cache } = settings;
  const layers: string[] = [];
  if (memory.threads !== null) layers.push('threads by topic');
  if (memory.dedupe !== null) {
    layers.push(
      memory.dedupe.kind === 'exact'
        ? 'dedupe exact'
        : `dedupe similar(${memory.dedupe.threshold}) — not reproducible`
    );
  }
  if (memory.compress !== null) {
    layers.push(
      `compress at ${memory.compress.at} of the window, keeping ${memory.compress.keep} — a FABRICATED summary, marked as such`
    );
  }
  if (memory.prioritize !== null) {
    layers.push(
      memory.prioritize.kind === 'keywords'
        ? `keep by keywords ${memory.prioritize.keywords.map((k) => JSON.stringify(k)).join(', ')}`
        : 'keep by recency on the wall clock — not reproducible'
    );
  }
  return [
    `  sees:        ${
      memory.see === 'own'
        ? 'its own exchanges'
        : `the whole session${memory.exclude.length > 0 ? `, except ${memory.exclude.join(', ')}` : ''} — other personas' entries as data`
    }`,
    ...(layers.length > 0 ? [`  memory:      ${layers.join('; ')}`] : []),
    ...(memory.store !== null
      ? [
          `  kept:        judgements on disk for ${durationText(memory.store.retain)}, ${memory.store.plaintext ? 'UNENCRYPTED' : 'AES-256-GCM'} — erasable with forget`,
        ]
      : []),
    ...(share !== null
      ? [
          `  shares:      ${share.publish.length > 0 ? `publishes ${share.publish.join(', ')}` : 'publishes nothing'}; ${
            share.receive.length > 0
              ? `receives ${share.receive.join(', ')} (at most ${share.limit}${share.retain ? `, ${durationText(share.retain)} old` : ''})`
              : 'receives nothing'
          }`,
        ]
      : []),
    ...(cache !== null
      ? [
          `  cache:       ${describeCache(cache)}, ${durationText(cache.ttl)} — a hit is announced, never counted as a model call`,
        ]
      : []),
  ];
}

function sessionData(settings: PersonaSessionSettings | null): unknown {
  if (settings === null) return null;
  return {
    see: settings.memory.see,
    exclude: [...settings.memory.exclude],
    layers: {
      threads: settings.memory.threads,
      dedupe: settings.memory.dedupe,
      compress: settings.memory.compress,
      prioritize: settings.memory.prioritize,
    },
    store:
      settings.memory.store === null
        ? null
        : {
            retain: durationText(settings.memory.store.retain),
            encrypted: !settings.memory.store.plaintext,
          },
    share: settings.share,
    cache:
      settings.cache === null
        ? null
        : {
            mode: settings.cache.mode,
            ttl: durationText(settings.cache.ttl),
            ...(settings.cache.equivalence !== null && {
              fold: [...settings.cache.equivalence.fold],
              ignore: [...settings.cache.equivalence.ignore],
              synonyms: settings.cache.equivalence.synonyms.map((g) => [...g]),
            }),
          },
  };
}

/**
 * The effective access surface as a table (ADR-015 — the UI/UX and DevX
 * conditions of its approval): kind, rule, effect, mode, predicate, resolver,
 * origin, denies first because they are decided first. Without it no author
 * knows what they granted, least of all through inheritance.
 *
 * A persona with capabilities and no access is said to refuse every resource
 * argument — absence is not permission, and `explain` must not read as though
 * it were.
 */
function accessLines(
  access: PersonaAccess,
  hasCapabilities: boolean
): string[] {
  const rows = describeAccessSurface(access);
  const lines: string[] = [];

  if (rows.length === 0 && hasCapabilities) {
    lines.push(
      '  access:      (none declared — every resource-typed argument is refused)'
    );
  }
  if (rows.length > 0) {
    const header = [
      'kind',
      'rule',
      'effect',
      'mode',
      'predicate',
      'resolver',
      'origin',
    ];
    const table = rows.map((row) => [
      row.kind,
      row.rule,
      row.effect,
      row.mode,
      row.predicate,
      row.resolver,
      row.origin,
    ]);
    const widths = header.map((title, column) =>
      Math.max(title.length, ...table.map((cells) => cells[column]!.length))
    );
    const render = (cells: readonly string[]) =>
      `    ${cells
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join('  ')
        .trimEnd()}`;
    lines.push(
      '  access (decided before a capability runs; denies first, default deny):'
    );
    lines.push(render(header));
    lines.push(render(widths.map((width) => '-'.repeat(width))));
    for (const cells of table) lines.push(render(cells));
  }
  for (const subject of access?.subjects ?? []) {
    const scope =
      access?.kinds.find((block) => block.kind === 'topic')?.vocabulary ?? [];
    lines.push(
      `  request scope: verified by ${subject.verifier} before any provider call${scope.length > 0 ? ` (${scope.join(', ')})` : ''}${subject.from !== null ? ` [inherited from ${subject.from}]` : ''}`
    );
  }
  return lines;
}

type PersonaAccess = Parameters<typeof describeAccessSurface>[0];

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
  const left = instanceForCommand(context.runtime, leftName);
  const right = instanceForCommand(context.runtime, rightName);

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

/**
 * `explain E` for an experiment (ADR-067 D6): its arms and their shares, how
 * a caller is assigned, and every router that can select it — each of which
 * refuses a call without a caller whenever it does. Never a caller's arm:
 * no caller is part of the program.
 */
function explainExperiment(
  context: CommandContext,
  name: string
): CommandResult {
  const declaration = context.runtime.getExperiment(name)!;
  const plan = readExperiment(declaration).plan;
  const routers = context.runtime
    .getRouterNames()
    .filter((router) =>
      routerTargets(context.runtime.getRouter(router)!).includes(name)
    );
  const arms = plan?.arms ?? [];
  const lines = [
    `${name} — experiment — applied`,
    `  assign by:   the authenticated caller — SHA-256 of name, seed and caller; the same caller always gets the same arm`,
    `  seed:        ${plan === null ? '(refused)' : JSON.stringify(plan.seed)} — changing it reassigns everyone`,
    ...arms.map(
      (arm) =>
        `  arm:         ${arm.name} → ${personaReferenceName(arm.target)} ${shareText(arm.bp)}`
    ),
    '  no caller:   refused before any model is called — never a default arm',
    ...routers.map(
      (router) =>
        `  routed by:   ${router} — refuses a call without a caller whenever it selects ${name}`
    ),
    '  confers:     nothing — each arm runs with its own contract, tools and capabilities',
  ];
  return noop(lines.join('\n'), {
    experiment: name,
    seed: plan?.seed ?? null,
    arms: arms.map((arm) => ({
      name: arm.name,
      target: personaReferenceName(arm.target),
      share: shareText(arm.bp),
    })),
    routedBy: routers,
  });
}

/**
 * `explain T` for a template (ADR-044 D7, D12): applied — its family, each
 * slot with its shape and bound, and what is decided at compile time and
 * what is not. No agent's value is shown: none is part of the program.
 */
function explainTemplate(context: CommandContext, name: string): CommandResult {
  const template = context.runtime.getTemplate(name)!;
  const risk = context.runtime.getRisk(name);
  const lines = [
    `${name} — template, instantiated by the host — applied`,
    `  family:      ${template.family ?? '(no intent declared)'}`,
    ...template.slots.map(
      (slot) =>
        `  slot:        ${slot.name}: ${slot.shape}, ≤ ${slot.max} chars${slot.shape === 'Name' ? `, ≤ ${SLOT_LIMITS.maxNameWords} words` : ''} — filled once per agent, never in the file`
    ),
    ...(risk !== null
      ? [`  risk:        ${risk.level} — every agent of it runs at this level`]
      : []),
    '  decided at compile time: the shape and length bound of every prompt of the family, and every permission — tools, capabilities, access, approvals, contract, risk, provider — the same for every agent',
    "  not decided at compile time: the exact words the host places in each hole. A value cannot widen an agent's permissions; it can steer the model within them — bounded, not injection-proof (ADR-044 D7)",
  ];
  return noop(lines.join('\n'), {
    template: name,
    slots: template.slots,
    family: template.family,
  });
}

/** How many variant keys `explain` lists before it says how many more. */
const VARIANT_DISPLAY_LIMIT = 8;

/**
 * A persona's parameters (ADR-043), as `explain` states them: each open one
 * with its class, enum, members and default; the member each fixed one was
 * given; this instance's variant; how many variants there are.
 */
function describeParameters(
  context: CommandContext,
  persona: PersonaInstance
): string[] {
  const own = persona.getParams();
  if (own === null) return [];
  const params = context.runtime.getPersonaParameters(own.persona);
  const lines: string[] = [];
  for (const spec of params?.parameters ?? []) {
    const members = [...spec.members.keys()].join(' | ');
    const chosen = own.identity.get(spec.name);
    lines.push(
      `  param:       ${spec.name}: ${spec.type} (${spec.class}) — ${members}${
        spec.default === null ? ', required' : `, default ${spec.default}`
      }${chosen === undefined ? '' : `; this variant: ${chosen}`}${
        spec.class === 'function'
          ? ' — bound per call, withheld from the model'
          : ''
      }`
    );
  }
  for (const [parameter, member] of own.fixed) {
    lines.push(
      `  param:       ${parameter} fixed to ${member} — a caller cannot choose it`
    );
  }
  if (params !== null && params.instances.length > 1) {
    const shown = params.instances.slice(0, VARIANT_DISPLAY_LIMIT);
    const more = params.instances.length - shown.length;
    lines.push(
      `  variants:    ${params.instances.length}, each with its own memory — ${shown.join(', ')}${more > 0 ? `, … ${more} more` : ''}`
    );
  }
  return lines;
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

/** The longest prompt text `explain` prints whole (ADR-066 D7). */
const EXPLAIN_TEXT_CHARS = 200;

/**
 * A prompt text as `explain` shows it: whole when short, else its first
 * characters and its length — a text read from a file may be 256 KiB, and
 * `explain` says where it comes from on the constants line.
 */
function shownText(text: string): string {
  if (text.length <= EXPLAIN_TEXT_CHARS) return text;
  return `${text.slice(0, EXPLAIN_TEXT_CHARS).replace(/\s+\S*$/, '')}… (${text.length} characters)`;
}
