/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what a handover changes (ADR-016, narrowed by ADR-020 D4/D12)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One pure half of `Runtime.handover`, kept apart from the runtime so it is
 * tested on its own and cannot reach a live instance:
 *
 *   - {@link rightsDelta} — what `to` may do that `from` could not, and the
 *     reverse, over the tool policy **and** the ADR-015 access rules (D6). It
 *     reads the one containment relation inheritance narrowing reads
 *     (`ruleContains`), so "B is wider than A" means here exactly what it means
 *     to `E_SEMANTIC_072`. A comparison that relation cannot decide — a
 *     `matches` pattern against anything but itself, two different resolvers —
 *     is `undecided`, never `unchanged`: an unknown delta is not no delta.
 *
 * A handover's other half — moving `context`/`facts` and leaving the
 * conversation to the session journal — lives in `src/runtime/index.ts`
 * (`handoverMemory`) and `src/runtime/session/conversation.ts`
 * (`recordHandover`). `transferredMessage`/`transferredHistoryNotice`, which
 * wrapped a copied message, were removed 2026-12-07 with the mechanism they
 * described — nothing copies a message any more.
 *
 * @module @pcl/runtime/handover
 */

import type { AralToolPolicy } from '../semantic/aral-persona';
import {
  compileClause,
  ruleContains,
  type CompiledRule,
  type Containment,
} from '../access/predicate';
import {
  describeRule,
  kindLabel,
  type AccessKindPolicy,
  type AccessPolicy,
  type AccessRule,
} from '../access/policy';

/** What one side of a handover is allowed: the inputs of {@link rightsDelta}. */
export interface RightsView {
  readonly toolPolicy: AralToolPolicy | null;
  /** Capabilities the persona's model is actually offered. */
  readonly offered: readonly string[];
  readonly access: AccessPolicy | null;
}

/**
 * The rights a handover changes (D6), each entry a line an operator reads:
 * `tool Search`, `path: allow under "/srv/data"`, `request scope verified by
 * scope.check`.
 *
 * `gained` — permitted under `to` and not under `from`; `lost` — the reverse;
 * `unchanged` — `from`'s rights `to` keeps; `undecided` — a comparison the
 * containment relation refuses to decide. Sorted, so two runs of the same
 * handover report the same lists.
 */
export interface RightsDelta {
  readonly gained: readonly string[];
  readonly lost: readonly string[];
  readonly unchanged: readonly string[];
  readonly undecided: readonly string[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              RIGHTS DELTA
// ═══════════════════════════════════════════════════════════════════════════════

class DeltaBuilder {
  private readonly lists = {
    gained: new Set<string>(),
    lost: new Set<string>(),
    unchanged: new Set<string>(),
    undecided: new Set<string>(),
  };

  add(list: keyof DeltaBuilder['lists'], entry: string): void {
    this.lists[list].add(entry);
  }

  build(): RightsDelta {
    const sorted = (set: Set<string>) => [...set].sort();
    // An entry undecided on one side and decided on the other is undecided:
    // the decided half does not make the whole comparison known.
    for (const entry of this.lists.undecided) {
      this.lists.gained.delete(entry);
      this.lists.lost.delete(entry);
      this.lists.unchanged.delete(entry);
    }
    return {
      gained: sorted(this.lists.gained),
      lost: sorted(this.lists.lost),
      unchanged: sorted(this.lists.unchanged),
      undecided: sorted(this.lists.undecided),
    };
  }
}

/**
 * What a handover from `from` to `to` changes. Pure: it reads two declared
 * policies and the two offered-capability lists, nothing live.
 */
export function rightsDelta(from: RightsView, to: RightsView): RightsDelta {
  const delta = new DeltaBuilder();
  toolDelta(from, to, delta);
  accessDelta(from.access, to.access, delta);
  return delta.build();
}

/**
 * Tools, decided exactly over every id either side names: an id is permitted
 * or not, and `permitted(policy, id)` is the very check the
 * `output.tool-allowlist` contract applies. "Any other id" is one more entry:
 * a side with no allowlist permits every id it does not deny.
 */
function toolDelta(
  from: RightsView,
  to: RightsView,
  delta: DeltaBuilder
): void {
  const ids = new Set<string>([
    ...from.offered,
    ...to.offered,
    ...(from.toolPolicy?.allowlist ?? []),
    ...(to.toolPolicy?.allowlist ?? []),
    ...(from.toolPolicy?.denylist ?? []),
    ...(to.toolPolicy?.denylist ?? []),
  ]);

  for (const id of ids) {
    const before = permitted(from.toolPolicy, id);
    const after = permitted(to.toolPolicy, id);
    record(delta, `tool ${id}`, before, after);
  }

  const openBefore = (from.toolPolicy?.allowlist ?? null) === null;
  const openAfter = (to.toolPolicy?.allowlist ?? null) === null;
  record(delta, 'tool (any id no list names)', openBefore, openAfter);
}

function permitted(policy: AralToolPolicy | null, id: string): boolean {
  if (policy === null) return true;
  if (policy.denylist.includes(id)) return false;
  return policy.allowlist === null || policy.allowlist.includes(id);
}

function record(
  delta: DeltaBuilder,
  entry: string,
  before: boolean,
  after: boolean
): void {
  if (before && after) delta.add('unchanged', entry);
  else if (after) delta.add('gained', entry);
  else if (before) delta.add('lost', entry);
}

/**
 * Access rules, per kind (and `resource` namespace). Absence refuses: a policy
 * of null, or a kind with no block, permits no resource of that kind — so a
 * block on one side only is gained or lost whole.
 */
function accessDelta(
  from: AccessPolicy | null,
  to: AccessPolicy | null,
  delta: DeltaBuilder
): void {
  const blocks = new Map<
    string,
    { from: AccessKindPolicy | null; to: AccessKindPolicy | null }
  >();
  for (const block of from?.kinds ?? []) {
    blocks.set(kindLabel(block.kind, block.namespace), {
      from: block,
      to: null,
    });
  }
  for (const block of to?.kinds ?? []) {
    const label = kindLabel(block.kind, block.namespace);
    const entry = blocks.get(label) ?? { from: null, to: null };
    entry.to = block;
    blocks.set(label, entry);
  }

  for (const [label, pair] of blocks)
    blockDelta(label, pair.from, pair.to, delta);

  // A request-stage verifier restricts what may be asked: dropping one widens
  // the persona, adding one narrows it.
  const subjectsBefore = new Set((from?.subjects ?? []).map((s) => s.verifier));
  const subjectsAfter = new Set((to?.subjects ?? []).map((s) => s.verifier));
  for (const verifier of new Set([...subjectsBefore, ...subjectsAfter])) {
    const entry = `request scope verified by ${verifier}`;
    if (subjectsBefore.has(verifier) && subjectsAfter.has(verifier)) {
      delta.add('unchanged', entry);
    } else if (subjectsBefore.has(verifier)) {
      delta.add('gained', `${entry} (dropped)`);
    } else {
      delta.add('lost', `${entry} (added)`);
    }
  }
}

function blockDelta(
  label: string,
  from: AccessKindPolicy | null,
  to: AccessKindPolicy | null,
  delta: DeltaBuilder
): void {
  const line = (rule: AccessRule) => `${label}: ${describeRule(rule)}`;

  if (
    from !== null &&
    to !== null &&
    (from.platform !== to.platform || from.pathCase !== to.pathCase)
  ) {
    // The same rule text is read two ways under two settings: no rule-level
    // comparison is meaningful, so the whole kind is undecided.
    for (const rule of [...from.rules, ...to.rules]) {
      delta.add('undecided', line(rule));
    }
    return;
  }

  const fromRules = from === null ? [] : compileRules(from);
  const toRules = to === null ? [] : compileRules(to);
  const allows = (rules: readonly Compiled[]) =>
    rules.filter((entry) => entry.rule.effect === 'allow');
  const denies = (rules: readonly Compiled[]) =>
    rules.filter((entry) => entry.rule.effect === 'deny');

  // `from`'s allows: kept when some allow of `to` covers them, lost otherwise.
  for (const entry of allows(fromRules)) {
    const kept = coveredBy(entry, allows(toRules));
    if (kept === true) delta.add('unchanged', line(entry.rule));
    else if (kept === 'undecided') delta.add('undecided', line(entry.rule));
    else delta.add('lost', line(entry.rule));
  }
  // `to`'s allows: gained unless some allow of `from` already covered them.
  for (const entry of allows(toRules)) {
    const covered = coveredBy(entry, allows(fromRules));
    if (covered === 'undecided') delta.add('undecided', line(entry.rule));
    else if (covered === false) delta.add('gained', line(entry.rule));
  }
  // A deny `to` no longer carries is a right gained, reported as such even
  // when no allow reaches it yet: over-reporting an escalation is the safe
  // direction, under-reporting one is the defect D6 exists to prevent.
  for (const entry of denies(fromRules)) {
    const still = coveredBy(entry, denies(toRules));
    if (still === true) delta.add('unchanged', line(entry.rule));
    else if (still === 'undecided') delta.add('undecided', line(entry.rule));
    else delta.add('gained', `${line(entry.rule)} (lifted)`);
  }
  for (const entry of denies(toRules)) {
    const already = coveredBy(entry, denies(fromRules));
    if (already === 'undecided') delta.add('undecided', line(entry.rule));
    else if (already === false)
      delta.add('lost', `${line(entry.rule)} (added)`);
  }
}

/** A rule compiled for comparison, or null when one of its clauses cannot be. */
interface Compiled {
  readonly rule: AccessRule;
  readonly compiled: CompiledRule | null;
}

function compileRules(block: AccessKindPolicy): Compiled[] {
  return block.rules.map((rule) => {
    const clauses = [];
    for (const clause of rule.clauses) {
      const result = compileClause(block, clause);
      if (!result.ok) return { rule, compiled: null };
      clauses.push(result.clause);
    }
    return { rule, compiled: { rule, clauses } };
  });
}

/**
 * Whether some rule of `candidates` covers `entry`'s whole region, with a
 * resolver at least as strict: a covering rule that delegates to a resolver
 * only covers a rule delegating to the same one.
 */
function coveredBy(
  entry: Compiled,
  candidates: readonly Compiled[]
): Containment {
  if (entry.compiled === null)
    return candidates.length === 0 ? false : 'undecided';
  let best: Containment = false;
  for (const candidate of candidates) {
    if (candidate.compiled === null) {
      best = 'undecided';
      continue;
    }
    let result = ruleContains(candidate.compiled, entry.compiled);
    if (
      result !== false &&
      candidate.rule.resolver !== null &&
      candidate.rule.resolver !== entry.rule.resolver
    ) {
      // Two different resolvers, or one dropped: what each admits is the
      // host's to say, and PCL does not guess it.
      result = entry.rule.resolver === null ? false : 'undecided';
    }
    if (result === true) return true;
    if (result === 'undecided') best = 'undecided';
  }
  return best;
}
