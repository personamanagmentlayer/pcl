/**
 * PCL — the numbers of `on_low_confidence` and `calibration` (ADR-067 D10,
 * D11), read once for the analyzer, the runtime, the recorder and `pcl fit`.
 *
 * A confidence is compared in **basis points**, integers: a threshold is
 * read from the text the author wrote (`0.60` is 6 000, exactly), and a
 * measured confidence is converted by one function, everywhere — so the
 * escalation, the calibration, the observation and the fit cannot disagree
 * on which side of a threshold an answer fell.
 *
 * @module @pcl/compose/confidence-policy
 */

import type * as AST from '../ast';
import { atLeast } from '../audit/policy';
import type { EffectivePersona, EffectiveRequire } from './persona-inheritance';
import { effectiveProperty, effectiveProviders } from './persona-inheritance';
import { riskRank } from './risk';
import { readSessionSettings, wideningOf } from './session-settings';

/**
 * The threshold `raw` writes, in basis points — or null when it is not
 * written `0.d` or `0.dd`, inside ]0, 1[. Read from the text, never from a
 * float: `0.60` is 6 000, `0.05` is 500.
 */
export function thresholdBasisPoints(raw: string): number | null {
  const match = /^0\.([0-9]{1,2})$/.exec(raw);
  if (match === null) return null;
  const bp = Number(match[1]!.padEnd(2, '0')) * 100;
  return bp > 0 ? bp : null;
}

/**
 * A confidence in [0, 1] in basis points, rounded down: an answer exactly at
 * a threshold's edge falls below it rather than above — the side that
 * escalates.
 */
export function confidenceBasisPoints(value: number): number {
  return Math.floor(value * 10_000);
}

/**
 * What `on_low_confidence` and `calibration` do, in words — the one
 * description the Markdown target and `pcl explain` print (ADR-067 D10,
 * D11), so the two cannot disagree.
 */
export function describeConfidencePolicies(
  effective: EffectivePersona
): string[] {
  const lines: string[] = [];
  for (const { member, from } of effective.members) {
    if (member.kind === 'PersonaLowConfidenceDeclaration') {
      lines.push(
        `Escalates to ${member.target.name} when an answer's measured or calibrated confidence is below ${member.below.raw}: ${member.target.name} answers the original request; the draft is neither returned, shown to ${member.target.name} nor kept. An estimated confidence decides nothing.${from !== null ? ` (from ${from})` : ''}`
      );
    }
    if (member.kind === 'PersonaCalibrationDeclaration') {
      lines.push(
        `Calibrates measured confidence by ${member.table.path.value} (SHA-256 ${member.table.sha256.value}), fitted offline; estimates and overrides are never calibrated.${from !== null ? ` (from ${from})` : ''}`
      );
    }
  }
  return lines;
}

/** The providers a persona runs on, effective: `providers { }` or `provider:`. */
export function effectiveProviderNames(
  effective: EffectivePersona
): readonly string[] {
  const block = effectiveProviders(effective);
  if (block) return block.sources.map((source) => source.name.name);
  const single = effectiveProperty(effective, ['provider'])?.initializer;
  if (single?.kind === 'Identifier') return [(single as AST.Identifier).name];
  if (single?.kind === 'StringLiteral') {
    return [(single as AST.StringLiteral).value];
  }
  return [];
}

/** One side of an escalation: the declaration and its effective persona. */
export interface EscalationSide {
  readonly decl: AST.PersonaDeclaration;
  readonly effective: EffectivePersona;
  /** Its composed contract, from `composedContract`. */
  readonly contract: ReadonlyMap<string, string>;
}

/** Why an escalation from `origin` to `target` is refused (E_SEMANTIC_199). */
export interface EscalationProblem {
  readonly message: string;
  readonly fix: string;
}

/**
 * Every reason the escalation `origin` declares — or inherits — may not run
 * (ADR-067 D10, security review of 2026-12-18, C1–C6). One rule, applied by
 * the analyzer to every persona whose effective members escalate, and by the
 * runtime at load, at every swap and before every send: a low confidence can
 * be provoked by the input, so the target may answer with no more rights and
 * no weaker controls than the origin, and an escalation is one step.
 *
 * Messages name the target; the origin is named by the caller.
 */
export function escalationProblems(
  origin: EscalationSide,
  target: EscalationSide
): EscalationProblem[] {
  const problems: EscalationProblem[] = [];
  const t = target.decl.id.name;
  const refuse = (message: string, fix: string) =>
    problems.push({ message, fix });

  if (target.decl === origin.decl || t === origin.effective.name) {
    refuse(
      'escalates to itself: the same persona would answer the same request again',
      'Name another persona, one that answers what this one cannot'
    );
    return problems;
  }
  if (
    target.effective.members.some(
      (entry) => entry.member.kind === 'PersonaLowConfidenceDeclaration'
    )
  ) {
    refuse(
      `escalates to "${t}", which escalates in turn: an escalation is one step, never a chain or a cycle`,
      `Remove on_low_confidence from "${t}", or escalate to a persona without one`
    );
  }
  if (target.effective.params.length > 0 || target.effective.slots.length > 0) {
    refuse(
      `escalates to "${t}", a persona with parameters or slots, which one name does not call`,
      'Name a persona with neither, its own or inherited'
    );
  }

  // The composed contract (own block plus every effective fragment): the
  // same names, bound to the same verifiers. A name bound to another
  // verifier would hold the replacing answer to another check.
  for (const [name, verifier] of origin.contract) {
    const theirs = target.contract.get(name);
    if (theirs === undefined) {
      refuse(
        `escalates to "${t}", which does not bind its contract "${name}": the answer that replaces this persona's would be held to less`,
        `Bind ${name}: "${verifier}" in "${t}"`
      );
    } else if (theirs !== verifier) {
      refuse(
        `escalates to "${t}", which binds its contract "${name}" to "${theirs}" instead of "${verifier}"`,
        `Bind ${name}: "${verifier}" in "${t}"`
      );
    }
  }

  // No rights on either side: a draft's effects cannot be undone, and the
  // target is reached by an input that chose to look unsure.
  if (origin.effective.capabilities.map((c) => c.tool).length > 0) {
    refuse(
      'escalates and holds capabilities: the effects a draft requested cannot be undone, and a confidence measured after tool rounds speaks of the last turn only',
      'Escalate from a persona without capabilities, or drop on_low_confidence'
    );
  }
  const theirCapabilities = target.effective.capabilities.map((c) => c.tool);
  if (theirCapabilities.length > 0) {
    refuse(
      `escalates to "${t}", which holds ${theirCapabilities.map((n) => `"${n}"`).join(', ')}: a low confidence is provoked by the input, and the escalation would be a path to rights`,
      `Escalate to a persona without capabilities`
    );
  }
  const has = (side: EscalationSide, kind: AST.PersonaMember['kind']) =>
    side.effective.members.some((entry) => entry.member.kind === kind);
  if (has(target, 'HookDeclaration')) {
    refuse(
      `escalates to "${t}", which declares hooks: they would run effects for a request the origin never let run them`,
      `Escalate to a persona without hooks`
    );
  }
  const theirRetrieval = target.effective.members.find(
    (entry) => entry.member.kind === 'PersonaRetrievalDeclaration'
  );
  if (theirRetrieval !== undefined) {
    const ours = origin.effective.members.find(
      (entry) => entry.member.kind === 'PersonaRetrievalDeclaration'
    );
    if (
      ours === undefined ||
      shapeOf(ours.member) !== shapeOf(theirRetrieval.member)
    ) {
      refuse(
        `escalates to "${t}", which retrieves from a source this persona does not: the escalation would reach another corpus`,
        `Give "${t}" this persona's retrieval { }, or none`
      );
    }
  }
  const originSettings = readSessionSettings(
    origin.effective.members.map((entry) => entry.member)
  );
  const targetSettings = readSessionSettings(
    target.effective.members.map((entry) => entry.member)
  );
  if ((targetSettings.share?.publish.length ?? 0) > 0) {
    refuse(
      `escalates to "${t}", which publishes to share { }: the escalation would write where this persona does not`,
      `Escalate to a persona that publishes nothing`
    );
  }
  const ourReceive = originSettings.share?.receive ?? [];
  const theirExtraReceive = (targetSettings.share?.receive ?? []).filter(
    (topic) => !ourReceive.includes(topic)
  );
  if (theirExtraReceive.length > 0) {
    refuse(
      `escalates to "${t}", which receives ${theirExtraReceive.map((topic) => `"${topic}"`).join(', ')} from share { } and this persona does not: the escalation would read what this persona's answer may not`,
      `Give "${t}" a share { receive } within this persona's`
    );
  }
  for (const widening of wideningOf(originSettings, targetSettings)) {
    // Publish and receive are each refused above, with their own message.
    if (widening.kind === 'share') continue;
    refuse(
      `escalates to "${t}", whose ${widening.kind} ${widening.message.replace(/its parent/g, 'this persona')}`,
      `Give "${t}" a ${widening.kind} within this persona's`
    );
  }
  const widened = toolPolicyWidening(
    origin.effective.enforcement.toolPolicy,
    target.effective.enforcement.toolPolicy
  );
  if (widened !== null) {
    refuse(
      `escalates to "${t}", whose tool policy ${widened}: the escalation would be a path to more tools`,
      `Give "${t}" a tool policy within this persona's`
    );
  }

  // Controls at least as strict: audit, risk, lock.
  const ourAudit = origin.effective.enforcement.audit;
  const theirAudit = target.effective.enforcement.audit;
  if (
    ourAudit !== null &&
    (theirAudit === null || !atLeast(theirAudit, ourAudit))
  ) {
    refuse(
      `escalates to "${t}", whose audit is weaker than this persona's: its answer would be journalled less`,
      `Give "${t}" an audit at least as strict`
    );
  }
  const ourRisk = origin.effective.risk;
  const theirRisk = target.effective.risk;
  if (
    ourRisk !== null &&
    (theirRisk === null || riskRank(theirRisk.level) < riskRank(ourRisk.level))
  ) {
    refuse(
      `escalates to "${t}", which runs at a lower risk than ${ourRisk.level}: it would answer without the requirements this persona runs under`,
      `Declare risk: ${ourRisk.written} (or higher) on "${t}"`
    );
  }
  if (origin.effective.lock !== null && target.effective.lock === null) {
    refuse(
      `escalates to "${t}", which is not locked while this persona is: a swap could change the persona that answers for a sealed one`,
      `Lock "${t}" too`
    );
  }
  return problems;
}

/**
 * The contract a persona answers under (ADR-009 D4, ADR-010 D2): its own
 * `verify { }` block, then each effective `requires(...)` fragment's — a
 * fragment adds a name, never replaces one. `fragmentBindings` resolves a
 * fragment where its clause was written; null for one that resolves to
 * nothing, which the persona's own check refuses.
 */
export function composedContract(
  decl: AST.PersonaDeclaration,
  effective: EffectivePersona,
  fragmentBindings: (
    entry: EffectiveRequire
  ) => Iterable<{ readonly name: string; readonly verifier: string }> | null
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const member of decl.body.members) {
    if (member.kind !== 'PersonaVerifyDeclaration') continue;
    for (const binding of member.bindings) {
      out.set(binding.name.name, binding.verifier.value);
    }
  }
  for (const entry of effective.requires) {
    for (const binding of fragmentBindings(entry) ?? []) {
      if (!out.has(binding.name)) out.set(binding.name, binding.verifier);
    }
  }
  return out;
}

/** A member's shape without positions, to compare two declarations. */
function shapeOf(node: unknown): string {
  return JSON.stringify(node, (key, value) =>
    key === 'span' ? undefined : value
  );
}

/**
 * How `target`'s tool policy permits more than `origin`'s, or null: every
 * tool the origin denies stays denied, and an origin's allowlist bounds the
 * target's.
 */
export function toolPolicyWidening(
  origin: {
    readonly allowlist: readonly string[] | null;
    readonly denylist: readonly string[];
  } | null,
  target: {
    readonly allowlist: readonly string[] | null;
    readonly denylist: readonly string[];
  } | null
): string | null {
  if (origin === null) return null;
  const undenied = origin.denylist.filter(
    (tool) => !(target?.denylist ?? []).includes(tool)
  );
  if (undenied.length > 0) {
    return `does not deny ${undenied.map((t) => `"${t}"`).join(', ')}`;
  }
  if (origin.allowlist !== null) {
    if (target === null || target.allowlist === null) {
      return 'allows every tool where this persona allows a list';
    }
    const beyond = target.allowlist.filter(
      (tool) => !origin.allowlist!.includes(tool)
    );
    if (beyond.length > 0) {
      return `allows ${beyond.map((t) => `"${t}"`).join(', ')}`;
    }
  }
  return null;
}
