/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — who leads a team under `merge: primary` (ADR-050 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One pure function, read by the runtime (`TeamInstance`, at construction, at
 * every `setMembers` and every `configure`) and by the Markdown target, so the
 * document and the run cannot name two different leads for one file.
 *
 * The rule, in order:
 *
 * 1. a declared `primary:` leads, whatever the merge mode;
 * 2. otherwise, under `merge: primary`, the first entry of the `conflict:`
 *    order that is a current member;
 * 3. otherwise, under `merge: primary`, the first listed member — the
 *    documented last resort: declaration order, never arrival order;
 * 4. otherwise there is no lead: no other mode consults one.
 *
 * The function does not validate a declared name: a `primary:` that is not a
 * member is refused by its callers (`TeamInstance` fails closed with
 * `WorkflowConfigurationError`, the analyzer with its own code) before it is
 * asked. It is deterministic by construction — its only inputs are names and
 * their declared order.
 *
 * @module @pcl/runtime/team-lead
 */

/** Where a team's lead comes from; `null` when the team has none. */
export type TeamLeadSource = 'declared' | 'conflict' | 'members';

export interface TeamLead {
  /** The member that leads, by name; null when no lead applies. */
  readonly name: string | null;
  readonly source: TeamLeadSource | null;
}

/**
 * The lead of a team whose members are `members` (in declared order).
 *
 * @param declared the `primary:` the team declares, or null
 * @param mergeMode the team's merge mode; only `primary` derives a lead
 * @param conflictOrder the declared `conflict: A > B` precedence
 */
export function teamLead(
  members: readonly string[],
  declared: string | null,
  mergeMode: string,
  conflictOrder: readonly string[]
): TeamLead {
  if (declared !== null) return { name: declared, source: 'declared' };
  if (mergeMode !== 'primary') return { name: null, source: null };

  const current = new Set(members);
  const fromConflict = conflictOrder.find((name) => current.has(name));
  if (fromConflict !== undefined) {
    return { name: fromConflict, source: 'conflict' };
  }

  const first = members[0];
  return first === undefined
    ? { name: null, source: null }
    : { name: first, source: 'members' };
}

const PROVENANCE: Readonly<Record<TeamLeadSource, string>> = {
  declared: 'declared',
  conflict: 'from the conflict order',
  members: 'first listed member',
};

/**
 * A lead as an operator reads it — `Beta (from the conflict order)` — so a
 * status never shows a derived lead as if it had been declared. `null` when
 * the team has none.
 */
export function describeTeamLead(lead: TeamLead): string | null {
  if (lead.name === null || lead.source === null) return null;
  return `${lead.name} (${PROVENANCE[lead.source]})`;
}
