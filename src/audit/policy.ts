/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What the audit log records (ADR-029 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The ARAL section `audit: { auditability: { audit_level, record_tool_calls } }`
 * is **applied**: it decides which events of a persona are journalled.
 *
 * | `audit_level` | journalled |
 * | --- | --- |
 * | `none` | nothing the persona declares asks for an entry |
 * | `standard` | the governance events: capability calls (unless `record_tool_calls: false`), access decisions, lock refusals, handovers, contract failures, approval decisions, gates, hooks, custom merges, commands, persona lifecycle, the variant a parameterised persona answers as and a refused argument (ADR-043), the target a router selects, workflow start and end, every memory write, erasure and publication to `share { }` (ADR-083) |
 * | `full` | every runtime event except `error`, model invocations included |
 *
 * An agent's instantiation, a refused one and its retirement (ADR-044) are
 * journalled whatever the declared or host level — `none` included.
 *
 * The host sets a floor (`createAuditLog({ level })`, `standard` by default);
 * a persona's declaration can only **raise** it — the strictest of the two
 * applies — so a file cannot switch off the audit its host requires. An event
 * with no persona (a workflow, a command) follows the host's level.
 *
 * @module @pcl/audit/policy
 */

export const AUDIT_LEVELS = ['none', 'standard', 'full'] as const;
export type AuditLevel = (typeof AUDIT_LEVELS)[number];

export interface AuditPolicy {
  readonly level: AuditLevel;
  /** Capability calls are journalled (intent and outcome). */
  readonly recordToolCalls: boolean;
}

/** What a persona that declares nothing asks for. */
export const NO_DECLARED_AUDIT: AuditPolicy = {
  level: 'none',
  recordToolCalls: false,
};

/** Every event `standard` journals; `full` journals every event but `error`. */
export const STANDARD_EVENTS: ReadonlySet<string> = new Set([
  // ADR-067 C8: who handed a request to whom, and why — at standard.
  'persona:escalation',
  'persona:capability',
  'persona:access',
  'persona:lock-refused',
  // ADR-080 D3: a host vouched for a program analyze() never saw.
  'runtime:load-unanalysed',
  // ADR-080 B4: a command analysed or saved an inline workflow.
  'workflow:inline',
  'persona:handover',
  'team:handover',
  'persona:contract-failed',
  // Every outcome — a refusal, a timeout, a bypass — with who decided it: the
  // approval's own `intent` entry exists only for a yes (ADR-031 D3, D4).
  'approval:decided',
  'workflow:gate',
  'hook:invoked',
  'team:custom-merge',
  'command:executed',
  'command:failed',
  'persona:activated',
  'persona:deactivated',
  'persona:swapped',
  // Which variant answered, and a selection outside the declared set
  // (ADR-043 D9) — the second a security signal.
  'persona:variant-selected',
  'persona:args-refused',
  // Which images (by digest) left for which vendor (ADR-063): a data flow
  // out of the host, recorded like the capability calls are.
  'persona:images',
  // An agent's creation, a refused instantiation and a retirement (ADR-044
  // D9) — journalled under the strictest policy whatever the level, by the
  // runtime; listed here so `standard` names every event it records.
  'persona:instantiated',
  'persona:slot-refused',
  'persona:retired',
  // Which target a router chose, under the target's policy (ADR-043 D9):
  // a routed request whose answerer is unlogged was measured on 2026-12-08.
  'router:selected',
  // Every transition a declared state machine takes, with its action's
  // digests, and how the run ended (ADR-052 D8).
  'state_machine:transition',
  'state_machine:completed',
  'state_machine:failed',
  'workflow:started',
  'workflow:completed',
  'workflow:failed',
  // Every write to a persona's memory, an erasure and a publication to
  // `share { }` (ADR-083): counters and identifiers only, never a key or a
  // value — an erasure that leaves no trace is unaccountable.
  'persona:memory-written',
  'persona:memory-managed',
  'knowledge:shared',
  'session:forgotten',
]);

/**
 * Never journalled: an `error` event carries an exception message, which can
 * quote content the rest of the log is careful never to hold.
 */
const NEVER: ReadonlySet<string> = new Set(['error']);

const RANK: Readonly<Record<AuditLevel, number>> = {
  none: 0,
  standard: 1,
  full: 2,
};

/** The stricter of two policies: the higher level, and tool calls if either. */
export function strictest(a: AuditPolicy, b: AuditPolicy): AuditPolicy {
  return {
    level: RANK[a.level] >= RANK[b.level] ? a.level : b.level,
    recordToolCalls: a.recordToolCalls || b.recordToolCalls,
  };
}

/** True when `policy` asks for an entry for an event of `type`. */
export function records(policy: AuditPolicy, type: string): boolean {
  if (NEVER.has(type) || policy.level === 'none') return false;
  if (type === 'persona:capability') return policy.recordToolCalls;
  return policy.level === 'full' || STANDARD_EVENTS.has(type);
}

/** True when `a` is at least as strict as `b`. */
export function atLeast(a: AuditPolicy, b: AuditPolicy): boolean {
  return (
    RANK[a.level] >= RANK[b.level] && (a.recordToolCalls || !b.recordToolCalls)
  );
}
