/**
 * What a persona effectively is, once its parent and its interfaces are taken
 * into account (ADR-010).
 *
 * One resolution, shared by the semantic analyzer, the runtime and the four
 * generation targets (ADR-010 D7). Three merge implementations would be three
 * sets of rules, and the one that gets forgotten is always a target — which is
 * exactly how `pcl gen --target prompt` came to omit composed fragments while
 * the runtime included them.
 *
 * Pure: every lookup is a function the caller supplies. No I/O, no scope, no
 * runtime state, so the analyzer and the runtime cannot disagree about what a
 * declaration means.
 */

import type * as AST from '../ast';
import { accessPolicyFromDeclaration } from '../access/from-ast';
import { narrowAccessPolicy, type WidenedAccess } from '../access/narrow';
import type { AccessPolicy } from '../access/policy';
import { atLeast, strictest } from '../audit/policy';
import {
  extractAralEnforcement,
  type AralConstraint,
  type AralEnforcement,
  type AralToolPolicy,
} from '../semantic/aral-persona';
import {
  ErrorCode,
  canonicalPersonaProperty,
  type ErrorCodeType,
  type RiskLevel,
  type Span,
} from '../types';
import { ownRisk, riskRank, type DeclaredRisk } from './risk';
import {
  effectiveNamedValues,
  type EffectiveConstant,
  type EffectiveParam,
  type EffectiveSlot,
  type NamedValueProblem,
} from './named-values';
import {
  narrowApproval,
  ownApproval,
  type ApprovalPolicy,
  type RelaxedApproval,
} from './approval';
import {
  capabilityRunKey,
  describeSignature,
  implementationKey,
  shapeDifference,
  toolNameOf,
  type CapabilityLookups,
  type ShapeDifference,
} from './capability-identity';

/**
 * Resolves a persona name to its declaration, or null when none is declared.
 *
 * `from` is the declaration whose `extends` names it. A loaded program has one
 * namespace, so the runtime and the targets ignore it; the analyzer needs it,
 * because a declaration that came in through an `import` names things of its
 * own file, which the importing file cannot see (ADR-037 D6).
 */
export type PersonaLookup = (
  name: string,
  from: AST.PersonaDeclaration
) => AST.PersonaDeclaration | null;

/**
 * Resolves an interface name to its declaration (ADR-010 D6). `from` is the
 * persona whose `implements`, or the interface whose `extends`, names it — the
 * same reason `PersonaLookup` carries one (ADR-037 D6).
 */
export type InterfaceLookup = (
  name: string,
  from: AST.PersonaDeclaration | AST.InterfaceDeclaration
) => AST.InterfaceDeclaration | null;

/** Where an effective capability came from (ADR-040). */
export interface CapabilitySource {
  readonly kind: 'own' | 'parent' | 'interface';
  /** The persona itself, its parent, or the interface it names. */
  readonly name: string;
}

/**
 * One capability a persona may invoke, after inheritance (ADR-040).
 *
 * `tool` is what the model, the tool policy, `access`, `approval` and the audit
 * read; `key` is which implementation runs — the run key (`runKey`), whose
 * enclosing modules and owner precede the tool: `Tools::lookup` for a
 * module's capability, `Searchable::search` for an interface's `fn`,
 * `M::P::search` for an override declared in module M.
 */
export interface EffectiveCapability {
  readonly tool: string;
  readonly key: string;
  /** The `capabilities: [...]` entry that granted it, or null for an interface's `fn`. */
  readonly reference: AST.TypeReference | null;
  /** The declaration it resolves to, or null when nothing declares it. */
  readonly declaration: AST.CapabilityDeclaration | null;
  readonly from: CapabilitySource;
  /** The persona's own `fn` replacing one it inherits. */
  readonly redefines: boolean;
  /** The keys it replaces, when it redefines — for `explain` and hover. */
  readonly replaces: readonly string[];
}

/**
 * A member of the effective persona, with where it came from.
 *
 * `from` is null for the persona's own members and the parent's name for an
 * inherited one. Attribution is not decoration: `explain` and `security audit`
 * state where each control comes from, and an inherited constraint whose origin
 * is unknown would make both report a control they cannot source (ADR-010 D3).
 */
export interface EffectiveMember {
  readonly member: AST.PersonaMember;
  readonly from: string | null;
  /** The persona whose body wrote it: where a name it holds resolves (ADR-041 D3). */
  readonly declaredBy: AST.PersonaDeclaration;
}

/** One `requires(...)` entry of the effective persona, with its origin. */
export interface EffectiveRequire {
  readonly reference: AST.TypeReference;
  readonly from: string | null;
  /** The persona whose clause wrote it: where its name resolves (ADR-041 D3). */
  readonly declaredBy: AST.PersonaDeclaration;
  /**
   * The key of the skill it composes, resolved from `declaredBy`
   * ({@link CapabilityLookups.skillKey}), or null when nothing there declares
   * it — which the analyzer refuses and the runtime fails closed on.
   */
  readonly key: string | null;
}

/**
 * The effective `requires(...)` of `levels`, furthest ancestor first, each
 * skill once (D4). Keyed by the skill each entry designates where it is
 * written, never by its spelling: an ancestor's `Careful` in `module M` and
 * the child's top-level `Careful` are two skills, both composed.
 */
function effectiveRequires(
  levels: readonly {
    readonly decl: AST.PersonaDeclaration;
    readonly from: string | null;
  }[],
  lookups: CapabilityLookups
): EffectiveRequire[] {
  const requires: EffectiveRequire[] = [];
  const seen = new Set<string>();
  levels.forEach((level, index) => {
    for (const reference of level.decl.requires ?? []) {
      const name = referenceName(reference);
      const key = lookups.skillKey(name, level.decl);
      // An unresolved name is kept once per clause, so each is reported.
      const identity = key ?? `\u0000${index}\u0000${name}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      requires.push({
        reference,
        from: level.from,
        declaredBy: level.decl,
        key,
      });
    }
  });
  return requires;
}

/** A contract name an ancestor binds, which the child must bind too (D2). */
export interface InheritedContract {
  readonly name: string;
  /** The ancestor whose own `verify { }` block binds it. */
  readonly parent: string;
}

export type InheritanceProblem =
  /** `extends X` where X is not a declared persona (`E_SEMANTIC_031`). */
  | {
      readonly kind: 'unknown-parent';
      readonly parent: string;
      readonly span: Span;
    }
  /** `A extends B extends A`, or `A extends A` (`E_SEMANTIC_032`). */
  | {
      readonly kind: 'cycle';
      readonly chain: readonly string[];
      readonly span: Span;
    }
  /**
   * A tool the child's own policy permits and an ancestor's does not
   * (`E_SEMANTIC_034`). Refused rather than intersected: running a persona with
   * less than it declared is the silent degradation this language refuses.
   */
  | {
      readonly kind: 'widened-tool-policy';
      readonly tool: string;
      readonly parent: string;
      readonly reason: 'denied' | 'outside-allowlist';
      readonly span: Span;
    }
  /** An ancestor forbids credential exposure and the child allows it (034). */
  | {
      readonly kind: 'relaxed-policy';
      readonly key: string;
      readonly parent: string;
      readonly span: Span;
    }
  /**
   * The child declares a weaker audit than an ancestor (ADR-029 D6,
   * `E_SEMANTIC_089`). Refused, never strengthened in silence: the file would
   * read as journalling less than it does.
   */
  | {
      readonly kind: 'relaxed-audit';
      readonly parent: string;
      readonly detail: string;
      readonly span: Span;
    }
  /**
   * A child's access rule reaches beyond its ancestor's (ADR-015 D8,
   * `E_SEMANTIC_072`). Refused, never intersected, for the reason a widened
   * tool policy is.
   */
  /**
   * The child declares a lower risk level than an ancestor (ADR-030,
   * `E_SEMANTIC_092`): a level composes upward only.
   */
  | {
      readonly kind: 'lowered-risk';
      readonly parent: string;
      readonly parentLevel: RiskLevel;
      readonly level: RiskLevel;
      readonly span: Span;
    }
  | {
      /**
       * A child relaxing an inherited approval (ADR-031, `E_SEMANTIC_096`): a
       * longer wait or another role. Refused, never obeyed.
       */
      readonly kind: 'relaxed-approval';
      readonly relaxed: RelaxedApproval;
      readonly span: Span;
    }
  | {
      readonly kind: 'relaxed-lock';
      /** The ancestor whose `lock` the persona declares away. */
      readonly parent: string;
      readonly span: Span;
    }
  | {
      readonly kind: 'widened-access-rule';
      readonly widened: WidenedAccess;
      readonly span: Span;
    }
  /**
   * Two implementations reach one tool name and nothing chooses between them
   * (ADR-040 D4, `E_SEMANTIC_129`). `owner` is the persona or interface
   * that inherits both.
   */
  | {
      readonly kind: 'capability-conflict';
      readonly owner: string;
      readonly tool: string;
      readonly sources: readonly {
        readonly via: string;
        readonly key: string;
      }[];
      readonly span: Span;
    }
  /**
   * A `fn` redefining an inherited one with another shape (ADR-040 D3,
   * `E_SEMANTIC_130`) — the one thing that tells an override from a clash,
   * since an override carries no marker.
   */
  | {
      readonly kind: 'redefinition-shape';
      readonly owner: string;
      readonly tool: string;
      readonly inheritedKey: string;
      readonly via: string;
      readonly own: string;
      readonly inherited: string;
      readonly difference: ShapeDifference;
      readonly span: Span;
    }
  /** `implements X` or `interface I extends X` naming no interface (`E_SEMANTIC_036`). */
  | {
      readonly kind: 'unknown-interface';
      readonly owner: string;
      readonly name: string;
      readonly span: Span;
    }
  /** `interface A extends B` / `B extends A` (`E_SEMANTIC_032`). */
  | {
      readonly kind: 'interface-cycle';
      readonly owner: string;
      readonly chain: readonly string[];
      readonly span: Span;
    }
  /**
   * `capabilities: [Searchable::search]` written by a persona that does not
   * inherit that key (`E_SEMANTIC_042`): an owned key is granted by
   * `implements` or `extends`, never by naming it.
   */
  | {
      readonly kind: 'unowned-capability';
      readonly owner: string;
      readonly key: string;
      readonly declaredBy: string;
      readonly span: Span;
    }
  /**
   * A persona constant the persona's own redefinitions make unfoldable
   * (ADR-042 D4, D6): a cycle a redefinition closes, a value past the bound.
   * Carries the fold's own code (`E_SEMANTIC_143`, `144`, …).
   */
  | {
      readonly kind: 'named-value';
      readonly problem: NamedValueProblem;
      readonly span: Span;
    };

/** What a persona is, after inheritance. Contracts are never inherited (D2). */
export interface EffectivePersona {
  readonly name: string;
  /** Ancestors, nearest parent first. Empty for a persona with no `extends`. */
  readonly ancestry: readonly string[];
  /**
   * The declarations `ancestry` names, in its order: the ones this resolution
   * merged. A signature digests these (ADR-012 D1) — re-resolving the names
   * from another scope could find a different persona of the same name.
   */
  readonly ancestors: readonly AST.PersonaDeclaration[];
  /**
   * Effective members: the ancestors' merged under the persona's own, with
   * `verify`, `on_violation` and `on_stream` taken **only** from the persona
   * itself (ADR-010 D2).
   */
  readonly members: readonly EffectiveMember[];
  /** Fragments to compose: the ancestors' union the persona's own (D4). */
  readonly requires: readonly EffectiveRequire[];
  /** Contract names an ancestor binds; the persona must bind each one (D2). */
  readonly inheritedContracts: readonly InheritedContract[];
  /** ARAL enforcement, merged so that an inherited boundary narrows (D5). */
  readonly enforcement: AralEnforcement;
  /**
   * The access policy the persona runs under, narrowed across its ancestry
   * (ADR-015 D8), or null when nothing in the chain declares `access { }`.
   *
   * The `access { }` member itself is **not** among `members` for an
   * ancestor: it is not unioned or overridden like a block, it is narrowed,
   * and this field is that narrowing. Every consumer reads it here.
   */
  readonly access: AccessPolicy | null;
  /**
   * The seal the persona runs under (ADR-016 D1, D3), or null. A lock anywhere
   * in the ancestry seals every descendant: the seal is part of the frame, and
   * a boundary only narrows. `from` names the persona that declared it.
   */
  readonly lock: PersonaLock | null;
  /**
   * The risk level the persona runs under (ADR-030), its own or the nearest
   * ancestor's, or null when the chain declares none (no requirement, D25).
   */
  readonly risk: DeclaredRisk | null;
  /**
   * What the persona may not do without a human's decision (ADR-031), its own
   * and its ancestors', narrowed — or null when nothing in the chain declares
   * `approval { }`. Like `access`, the block reaches a child through this
   * field and never as an inherited member.
   */
  readonly approvals: ApprovalPolicy | null;
  /**
   * What the persona may invoke (ADR-040): its own grants in declaration
   * order, then its parent's, then each interface's in clause order — the
   * order the model is offered tools in, stable across runs. The
   * `capabilities: [...]` member is not among `members`: this is its one
   * reading, so no consumer can count a grant twice or miss an inherited one.
   */
  readonly capabilities: readonly EffectiveCapability[];
  /**
   * The persona's constants (ADR-042 D4): its ancestors' and its own, the
   * nearest declaration of a name winning, each folded with this persona's
   * constants. The `const` members are read here and never as members.
   */
  readonly constants: readonly EffectiveConstant[];
  /**
   * The persona's parameters (ADR-043 D1, D2): its ancestors' and its own,
   * open or fixed by a constant of a nearer level. The `param` members are
   * read here and never as members.
   */
  readonly params: readonly EffectiveParam[];
  /**
   * The member each open parameter is bound to in this resolution: the
   * variant's when one was asked for, else the default or the
   * representative — never what a variant runs under unless asked.
   */
  readonly variant: ReadonlyMap<string, string> | null;
  /**
   * The persona's slots (ADR-044 D1, D2): its ancestors' and its own. A
   * persona with one is a template — never run itself, only as the agents
   * the host instantiates from it. The `slot` members are read here and
   * never as members.
   */
  readonly slots: readonly EffectiveSlot[];
  /**
   * The agent this resolution folds (ADR-044 D5): each slot's host value.
   * Null for the template's family, where each slot folds to its hole.
   */
  readonly agent: ReadonlyMap<string, string> | null;
  /** Constants the folds of this persona read, as written (E_SEMANTIC_064). */
  readonly constantsRead: ReadonlySet<AST.ConstDeclaration>;
  readonly problems: readonly InheritanceProblem[];
}

/**
 * Members a child never inherits: the contract is the child's own, always
 * (ADR-010 D2). `on_violation` and `on_stream` go with it — their defaults are
 * fail-closed, so a child that omits them is governed more strictly, never
 * less.
 */
const CONTRACT_MEMBER_KINDS: ReadonlySet<AST.PersonaMember['kind']> = new Set([
  'PersonaVerifyDeclaration',
  'PersonaOnViolationDeclaration',
  'PersonaOnStreamDeclaration',
  // Not a contract, but not inherited as a member either: an ancestor's access
  // reaches the child through `narrowAccessPolicy`, as `EffectivePersona.access`.
  'PersonaAccessDeclaration',
  // The same for approval (ADR-031): through `narrowApproval`, as
  // `EffectivePersona.approvals`.
  'PersonaApprovalDeclaration',
  // Not a contract either: provenance (ADR-085 D6). A parent's author,
  // licence and dates describe the parent's file, never the child's.
  'PersonaMetaDeclaration',
]);

/**
 * Members read through a field of their own rather than as members, the
 * persona's own included: `capabilities: [...]` becomes
 * `EffectivePersona.capabilities` (ADR-040).
 */
const RESOLVED_MEMBER_KINDS: ReadonlySet<AST.PersonaMember['kind']> = new Set([
  'PersonaCapabilitiesDeclaration',
  // `const` becomes `EffectivePersona.constants` (ADR-042 D4).
  'ConstDeclaration',
  // `param` becomes `EffectivePersona.params` (ADR-043 D1).
  'ParamDeclaration',
  // `slot` becomes `EffectivePersona.slots` (ADR-044 D1).
  'SlotDeclaration',
]);

/** `autonomous: …` — a member never inherited (ADR-030 D24). */
function isAutonomyMember(member: AST.PersonaMember): boolean {
  return (
    member.kind === 'PropertyDeclaration' &&
    (member as AST.PropertyDeclaration).name.name === 'autonomous'
  );
}

/** A persona's seal: the declared reason, and who declared it (ADR-016). */
export interface PersonaLock {
  /** `lock: "…"`, or null for a bare `lock: true`. */
  readonly reason: string | null;
  /** The ancestor that declared it, or null for the persona's own. */
  readonly from: string | null;
}

/**
 * What one persona's own `lock` property says: sealed with a reason (or none),
 * explicitly unsealed (`lock: false`), a value that means nothing, or absent.
 *
 * `malformed` is the analyzer's to report (`E_SEMANTIC_073`); for an AST that
 * skipped it, the runtime reads a malformed lock as **sealed** — the
 * fail-closed reading of a lock nobody can parse.
 */
export function ownLock(
  decl: AST.PersonaDeclaration
):
  | { readonly state: 'locked'; readonly reason: string | null }
  | { readonly state: 'unlocked' }
  | { readonly state: 'malformed' }
  | null {
  const declared = decl.body.members.filter(
    (member): member is AST.PropertyDeclaration =>
      member.kind === 'PropertyDeclaration' &&
      (member as AST.PropertyDeclaration).name.name === 'lock'
  );
  if (declared.length === 0) return null;
  if (declared.length > 1) return { state: 'malformed' };
  const value = declared[0]!.initializer;
  if (value?.kind === 'StringLiteral') {
    const reason = (value as AST.StringLiteral).value.trim();
    return reason === '' ? { state: 'malformed' } : { state: 'locked', reason };
  }
  if (value?.kind === 'BooleanLiteral') {
    return (value as AST.BooleanLiteral).value
      ? { state: 'locked', reason: null }
      : { state: 'unlocked' };
  }
  return { state: 'malformed' };
}

/**
 * The access policy one persona declares itself, or null.
 *
 * Problems in the declaration are the analyzer's to report with spans; here
 * only the policy is read, so a malformed rule is simply absent from what
 * narrowing compares (and the runtime refuses the persona at load).
 */
export function ownAccessPolicy(
  decl: AST.PersonaDeclaration,
  from: string | null = null
): AccessPolicy | null {
  const member = decl.body.members.find(
    (entry) => entry.kind === 'PersonaAccessDeclaration'
  );
  return member
    ? accessPolicyFromDeclaration(member as AST.PersonaAccessDeclaration, from)
        .policy
    : null;
}

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/** A `requires(...)` entry's skill name as written, `Pack::Careful` included. */
export function requireName(entry: EffectiveRequire): string {
  return referenceName(entry.reference);
}

function memberKey(member: AST.PersonaMember): string | null {
  switch (member.kind) {
    case 'PropertyDeclaration': {
      // Keyed by the setting, not the spelling: a child's `maxTokens`
      // overrides its parent's `max_tokens` (ADR-010 D3). Keyed by spelling,
      // both survived and the runtime applied whichever came last.
      // `instructions` overrides `intent` the same way (ADR-048 D1).
      const name = (member as AST.PropertyDeclaration).name.name;
      return `property:${canonicalPersonaProperty(name)}`;
    }
    case 'MethodDeclaration':
      return `method:${(member as AST.MethodDeclaration).name.name}`;
    case 'HookDeclaration':
      return `hook:${(member as AST.HookDeclaration).hookType}`;
    case 'RiskDeclaration':
      // One level per persona: the nearest declaration wins whole, and a
      // child below its ancestor is refused (ADR-030, `E_SEMANTIC_092`).
      return 'risk';
    case 'PersonaProvidersDeclaration':
      // A `providers { }` block **overrides**, like a scalar, and never unions
      // (ADR-011 with ADR-010 D3). A persona has one set of providers: two
      // blocks in the effective member list would be a persona declaring two
      // mechanisms, which `E_SEMANTIC_037` exists to refuse — and merging them
      // would mean merging weights and modes, which describes nothing. Keyed on
      // a constant, so the nearest declaration wins whole.
      return 'providers';
    case 'PersonaMemoryDeclaration':
    case 'PersonaShareDeclaration':
    case 'PersonaCacheDeclaration':
      // One view, one sharing scope, one cache per persona (ADR-020): the
      // nearest declaration wins whole, and the analyzer refuses a child
      // whose declaration **widens** its parent's (`E_SEMANTIC_082`/`083`) —
      // a boundary only narrows (ADR-010 D5).
      return member.kind;
    case 'PersonaCalibrationDeclaration':
    case 'PersonaLowConfidenceDeclaration':
      // One calibration, one escalation per persona (ADR-067 D10, D11): the
      // nearest declaration wins whole — a table is inherited as written,
      // and a child replaces it entire, never merges or deletes it.
      return member.kind;
    case 'PersonaRetrievalDeclaration':
      // One retrieval per persona (ADR-066 D6): a child's block replaces its
      // parent's whole, and its source is held to the child's effective tool
      // policy, which never widens.
      return member.kind;
    case 'PersonaMetaDeclaration':
      // The persona's own only (ADR-085 D6, never inherited): keyed so a
      // second block is not unioned — `readPersonaMeta` refuses it.
      return member.kind;
    default:
      // Blocks (`skills`, `tags`, `constraints`) are unioned, not replaced, so
      // they have no identity to override (D3).
      return null;
  }
}

/**
 * The `providers { }` block a persona effectively has, inherited or its own.
 *
 * Read from the effective member list rather than from the declaration, because
 * a `providers` block is inherited (ADR-010 D3): a judge that extends an
 * ensemble persona **is** an ensemble, with no line of its own declaration
 * saying so, and `E_SEMANTIC_041` has to see that.
 */
export function effectiveProviders(
  effective: EffectivePersona
): AST.PersonaProvidersDeclaration | null {
  const found = effective.members.find(
    (entry) => entry.member.kind === 'PersonaProvidersDeclaration'
  );
  if (found) return found.member as AST.PersonaProvidersDeclaration;

  // `provider: X` **is** the one-source case of the same mechanism (ADR-023),
  // so it is desugared here and nowhere else: the analyzer's refusals, the
  // runtime's chain, inheritance and every target then see one shape. A second
  // resolution path for the single-provider case is exactly what ADR-011
  // forbade — one way to invoke, or the guarantees hold on only one of them.
  return singleProviderBlock(effectiveProperty(effective, ['provider']));
}

/**
 * The block `provider: X` means, or null when it means nothing yet.
 *
 * Null for an absent property **and** for a value that is not a name: the
 * analyzer reports that one (`E_SEMANTIC_021`), and synthesising a source
 * called `undefined` would turn a reportable mistake into a load-time crash
 * about a provider the host never registered.
 *
 * The synthesised node carries the property's own span, so a refusal points at
 * the line the author wrote rather than at a node that exists nowhere.
 */
export function singleProviderBlock(
  property: AST.PropertyDeclaration | null
): AST.PersonaProvidersDeclaration | null {
  const name = providerPropertyName(property);
  if (property === null || name === null) return null;

  return {
    kind: 'PersonaProvidersDeclaration',
    span: property.span,
    sources: [
      {
        kind: 'PersonaProviderSource',
        span: property.initializer?.span ?? property.span,
        name: {
          kind: 'Identifier',
          span: property.initializer?.span ?? property.span,
          name,
        },
        // A single source has nothing to weigh, order, route or fuse: every
        // one of those keys is refused on a one-source block by the checks
        // that already exist, and none of them is invented here.
        weight: null,
      },
    ],
    order: null,
    retries: null,
    route: null,
    fuse: null,
    quorum: null,
  };
}

/**
 * The host registry key `provider:` names, in either spelling.
 *
 * Both are accepted on purpose. `provider: anthropic` matches the sources of
 * `providers { }`, which are identifiers; `provider: "azure-openai"` reaches a
 * host key that is not identifier-shaped, and a host chooses its own keys.
 */
export function providerPropertyName(
  property: AST.PropertyDeclaration | null
): string | null {
  const value = property?.initializer;
  if (!value) return null;
  if (value.kind === 'StringLiteral') {
    const text = (value as AST.StringLiteral).value.trim();
    return text.length > 0 ? text : null;
  }
  if (value.kind === 'Identifier') return (value as AST.Identifier).name;
  return null;
}

/** True when the persona calls every provider it declares and fuses them. */
export function isEnsemble(effective: EffectivePersona): boolean {
  return effectiveProviders(effective)?.fuse != null;
}

/**
 * A scalar property of the effective persona, by any of its spellings.
 *
 * Reads the resolved members rather than the declaration's own, so a property a
 * parent set is found: a child that declares `providers { }` while inheriting
 * `tier` is the same conflict as one that declares both itself, and a check
 * that only looked at the child would miss half the cases.
 */
export function effectiveProperty(
  effective: EffectivePersona,
  names: readonly string[]
): AST.PropertyDeclaration | null {
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    const name = property.name.name;
    // Under either spelling of a setting that has two (ADR-048 D1).
    if (names.includes(name) || names.includes(canonicalPersonaProperty(name)))
      return property;
  }
  return null;
}

/** The contract names a persona's own `verify { }` block binds. */
export function ownContractNames(
  decl: AST.PersonaDeclaration
): readonly string[] {
  const names: string[] = [];
  for (const member of decl.body.members) {
    if (member.kind !== 'PersonaVerifyDeclaration') continue;
    for (const binding of (member as AST.PersonaVerifyDeclaration).bindings) {
      if (!names.includes(binding.name.name)) names.push(binding.name.name);
    }
  }
  return names;
}

/**
 * Walks `extends` from a persona to its furthest ancestor.
 *
 * Returns the chain nearest-first, and a problem when the chain cannot be
 * walked: a parent that is not declared, or a cycle. Both are decidable, so
 * both are refused rather than resolved by giving up quietly on one branch.
 */
function resolveAncestry(
  decl: AST.PersonaDeclaration,
  lookup: PersonaLookup
): {
  readonly chain: readonly AST.PersonaDeclaration[];
  readonly problems: readonly InheritanceProblem[];
} {
  const chain: AST.PersonaDeclaration[] = [];
  const problems: InheritanceProblem[] = [];
  const seen = new Set<string>([decl.id.name]);
  const visited = [decl.id.name];

  let current = decl;
  // `== null` on purpose: a hand-built AST — a document loader, a host, a test —
  // may omit the clause rather than set it to null, and "no parent" is the same
  // fact either way. Everything else about inheritance is strict.
  while (current.extends != null) {
    const name = referenceName(current.extends);

    if (seen.has(name)) {
      problems.push({
        kind: 'cycle',
        chain: [...visited, name],
        span: current.extends.span,
      });
      break;
    }

    const parent = lookup(name, current);
    if (!parent) {
      problems.push({
        kind: 'unknown-parent',
        parent: name,
        span: current.extends.span,
      });
      break;
    }

    seen.add(name);
    visited.push(name);
    chain.push(parent);
    current = parent;
  }

  return { chain, problems };
}

function narrowToolPolicy(
  child: AralToolPolicy | null,
  parent: AralToolPolicy | null,
  parentName: string,
  span: Span,
  problems: InheritanceProblem[]
): AralToolPolicy | null {
  if (!parent) return child;
  if (!child) return parent;

  // A tool the child permits and the parent does not is refused, never
  // silently removed from the child's list (ADR-010 D5).
  for (const tool of child.allowlist ?? []) {
    if (parent.denylist.includes(tool)) {
      problems.push({
        kind: 'widened-tool-policy',
        tool,
        parent: parentName,
        reason: 'denied',
        span,
      });
    } else if (parent.allowlist !== null && !parent.allowlist.includes(tool)) {
      problems.push({
        kind: 'widened-tool-policy',
        tool,
        parent: parentName,
        reason: 'outside-allowlist',
        span,
      });
    }
  }

  const denylist = [...new Set([...parent.denylist, ...child.denylist])];
  const allowlist =
    child.allowlist === null
      ? parent.allowlist
      : parent.allowlist === null
        ? child.allowlist
        : child.allowlist.filter((tool) => parent.allowlist?.includes(tool));

  return { allowlist, denylist };
}

function mergeConstraints(
  parent: readonly AralConstraint[],
  child: readonly AralConstraint[]
): readonly AralConstraint[] {
  // Union, not override: a child cannot drop a prohibited behaviour its parent
  // declared. Identity is text plus kind, so re-stating a parent's constraint
  // does not duplicate a prompt line.
  const merged = [...parent];
  for (const constraint of child) {
    if (
      !merged.some(
        (existing) =>
          existing.text === constraint.text && existing.kind === constraint.kind
      )
    ) {
      merged.push(constraint);
    }
  }
  return merged;
}

/**
 * Merges an ancestor's ARAL enforcement under a child's, narrowing only
 * (ADR-010 D5).
 *
 * Boundaries: denylists union, allowlists intersect, a forbidden exposure stays
 * forbidden. A child that tries to widen one is refused by a problem — PCL
 * never runs a persona with less than its file claims.
 */
function narrowEnforcement(
  child: AralEnforcement,
  parent: AralEnforcement,
  parentName: string,
  span: Span,
  problems: InheritanceProblem[]
): AralEnforcement {
  // Only a child that *declares* the relaxation is refused. A child silent on
  // the subject inherits the prohibition, which is the narrowing direction.
  if (parent.forbidCredentialExposure && child.relaxesCredentialExposure) {
    problems.push({
      kind: 'relaxed-policy',
      key: 'policies.privacy_policies.credential_exposure',
      parent: parentName,
      span,
    });
  }

  // An audit only tightens down the chain (ADR-029 D6). A child silent on it
  // inherits the ancestor's; one that declares less is refused.
  if (
    child.audit !== null &&
    parent.audit !== null &&
    !atLeast(child.audit, parent.audit)
  ) {
    problems.push({
      kind: 'relaxed-audit',
      parent: parentName,
      detail:
        `audit_level "${child.audit.level}"${child.audit.recordToolCalls ? '' : ' without tool calls'}` +
        ` under "${parent.audit.level}"${parent.audit.recordToolCalls ? ' with tool calls' : ''}`,
      span,
    });
  }

  return {
    audit:
      child.audit === null
        ? parent.audit
        : parent.audit === null
          ? child.audit
          : strictest(child.audit, parent.audit),
    toolPolicy: narrowToolPolicy(
      child.toolPolicy,
      parent.toolPolicy,
      parentName,
      span,
      problems
    ),
    forbidCredentialExposure:
      parent.forbidCredentialExposure || child.forbidCredentialExposure,
    relaxesCredentialExposure:
      // Only when nothing in the chain forbids it: a prohibition anywhere above
      // stands, and the merged enforcement must not report otherwise.
      !parent.forbidCredentialExposure &&
      !child.forbidCredentialExposure &&
      (parent.relaxesCredentialExposure || child.relaxesCredentialExposure),
    constraints: mergeConstraints(parent.constraints, child.constraints),
    appliedKeys: [...new Set([...parent.appliedKeys, ...child.appliedKeys])],
  };
}

/**
 * Resolves what a persona effectively is (ADR-010 D3).
 *
 * The merge, member by member:
 *
 * - scalar properties — the child's declaration wins, the parent supplies what
 *   the child omits;
 * - `skills`, `tags`, `constraints` — union, each inherited item attributed;
 * - `requires(...)` — union (D4);
 * - ARAL sections — narrowed, never widened (D5);
 * - methods and hooks — union by name, the child's replaces the parent's;
 * - capabilities — own, parent's, interfaces', a redefinition replacing
 *   what it redefines (ADR-040), in `capabilities`;
 * - `verify`, `on_violation`, `on_stream` — **the child's own, only** (D2).
 *
 * @param lookups the parent, the interfaces and the capabilities the persona
 *   names. Required: an interface nobody can resolve would silently grant
 *   nothing, and an override nobody can compare would run unchecked.
 */
export function resolveEffectivePersona(
  decl: AST.PersonaDeclaration,
  lookups: CapabilityLookups,
  /**
   * One variant (ADR-043 D4): the member each open parameter is bound to.
   * Every member that read a parameter — the persona's own included — is
   * folded again with it.
   */
  variant?: ReadonlyMap<string, string>,
  /**
   * One agent of a template (ADR-044 D5): each slot's host value, already
   * validated by `runtime/slot-values`. Every member that read a slot is
   * folded again with it; a slot left without a value, or a value for no
   * slot, throws — an agent never runs with a hole.
   */
  agent?: ReadonlyMap<string, string>
): EffectivePersona {
  const { chain, problems: ancestryProblems } = resolveAncestry(
    decl,
    lookups.persona
  );
  const problems: InheritanceProblem[] = [...ancestryProblems];
  const capabilities = resolveEffectiveCapabilities(decl, lookups, problems);
  // The persona's constants, and an inherited member that read one folded
  // again with them (ADR-042 D4): `PythonReviewer` inherits the intent of
  // `Reviewer` with its own `language`.
  const named = effectiveNamedValues(
    [
      ...[...chain].reverse().map((ancestor) => ({
        decl: ancestor,
        from: ancestor.id.name as string | null,
      })),
      { decl, from: null },
    ],
    decl.id.name,
    variant,
    agent
  );
  // Without a variant or an agent, the persona's own members are the program
  // fold's; under one, every late-bound member is folded with its values.
  const refoldOwn = (member: AST.PersonaMember): AST.PersonaMember =>
    variant === undefined && agent === undefined
      ? member
      : named.refold(member);
  for (const problem of named.problems) {
    problems.push({ kind: 'named-value', problem, span: problem.span });
  }

  if (chain.length === 0) {
    return {
      name: decl.id.name,
      ancestry: [],
      ancestors: [],
      members: decl.body.members
        .filter((member) => !RESOLVED_MEMBER_KINDS.has(member.kind))
        .map((member) => ({
          member: refoldOwn(member),
          from: null,
          declaredBy: decl,
        })),
      requires: effectiveRequires([{ decl, from: null }], lookups),
      inheritedContracts: [],
      enforcement: extractAralEnforcement(decl),
      access: ownAccessPolicy(decl),
      lock: lockOf(ownLock(decl), null),
      risk: ownRisk(decl.body.members),
      approvals: ownApproval(decl)?.policy ?? null,
      capabilities,
      constants: named.constants,
      params: named.params,
      variant: variant ?? null,
      slots: named.slots,
      agent: agent ?? null,
      constantsRead: named.used,
      problems,
    };
  }

  // Furthest ancestor first, so a nearer declaration overrides a further one
  // and the child overrides them all.
  const levels: readonly {
    decl: AST.PersonaDeclaration;
    from: string | null;
  }[] = [
    ...[...chain].reverse().map((ancestor) => ({
      decl: ancestor,
      from: ancestor.id.name as string | null,
    })),
    { decl, from: null },
  ];

  const keyed = new Map<string, EffectiveMember>();
  const unioned: EffectiveMember[] = [];
  const requires = effectiveRequires(levels, lookups);
  const inheritedContracts: InheritedContract[] = [];

  let enforcement: AralEnforcement | null = null;
  let access: AccessPolicy | null = null;
  let accessSeen = false;
  let lock: PersonaLock | null = null;
  let risk: DeclaredRisk | null = null;
  let approvals: ApprovalPolicy | null = null;
  /** The level whose boundary the next one narrows: the furthest ancestor first. */
  let boundaryOwner = decl.id.name;

  for (const level of levels) {
    const own = level.from === null;

    for (const written of level.decl.body.members) {
      if (RESOLVED_MEMBER_KINDS.has(written.kind)) continue;
      if (!own && CONTRACT_MEMBER_KINDS.has(written.kind)) continue;
      // `autonomous` is one of two keys, turned by the persona that runs —
      // never inherited (ADR-030 D24).
      if (!own && isAutonomyMember(written)) continue;
      // An inherited member that read a persona constant reads this
      // persona's; one that read none is returned as it is.
      const member = own ? refoldOwn(written) : named.refold(written);

      const key = memberKey(member);
      if (key === null) {
        unioned.push({ member, from: level.from, declaredBy: level.decl });
      } else {
        keyed.set(key, { member, from: level.from, declaredBy: level.decl });
      }
    }

    if (!own) {
      for (const name of ownContractNames(level.decl)) {
        if (!inheritedContracts.some((entry) => entry.name === name)) {
          inheritedContracts.push({ name, parent: level.decl.id.name });
        }
      }
    }

    const levelEnforcement = extractAralEnforcement(level.decl);
    enforcement =
      enforcement === null
        ? levelEnforcement
        : narrowEnforcement(
            levelEnforcement,
            enforcement,
            // The level that contributed the boundary being narrowed — the
            // previous one, never this one: naming the persona that *tries* to
            // widen as the owner of the boundary made the message say a persona
            // was its own ancestor.
            boundaryOwner,
            // Reported where the author reads it: the child's extends clause.
            decl.extends?.span ?? decl.span,
            problems
          );
    // Access narrows exactly as the tool policy does, furthest ancestor
    // first, each level against the merge of everything above it (ADR-015 D8).
    const levelAccess = ownAccessPolicy(level.decl, level.from);
    if (!accessSeen) {
      access = levelAccess;
      accessSeen = true;
    } else {
      const narrowed = narrowAccessPolicy(levelAccess, access, boundaryOwner);
      for (const widened of narrowed.problems) {
        problems.push({
          kind: 'widened-access-rule',
          widened,
          span: decl.extends?.span ?? decl.span,
        });
      }
      access = narrowed.policy;
    }

    // The seal (ADR-016 D3): once an ancestor locks, every level below is
    // locked, and a level that declares `lock: false` is refused rather than
    // obeyed. A level may restate the lock with its own reason.
    const levelLock = ownLock(level.decl);
    if (levelLock?.state === 'unlocked' && lock !== null) {
      problems.push({
        kind: 'relaxed-lock',
        parent: lock.from ?? boundaryOwner,
        span: decl.extends?.span ?? decl.span,
      });
    } else if (levelLock !== null && levelLock.state !== 'unlocked') {
      lock = lockOf(levelLock, level.from);
    }

    // The level composes upward (ADR-030): a level below the accumulated
    // one is refused, never raised in silence.
    const levelRisk = ownRisk(level.decl.body.members, level.from);
    if (
      levelRisk !== null &&
      risk !== null &&
      riskRank(levelRisk.level) < riskRank(risk.level)
    ) {
      problems.push({
        kind: 'lowered-risk',
        parent: risk.from ?? boundaryOwner,
        parentLevel: risk.level,
        level: levelRisk.level,
        span: decl.extends?.span ?? decl.span,
      });
    } else if (levelRisk !== null) {
      risk = levelRisk;
    }

    // Approval narrows (ADR-031): the union of every level's entries, a level
    // restating one only to shorten its wait, never to change who decides.
    const narrowedApproval = narrowApproval(
      ownApproval(level.decl)?.policy ?? null,
      approvals,
      boundaryOwner
    );
    for (const relaxed of narrowedApproval.problems) {
      problems.push({
        kind: 'relaxed-approval',
        relaxed,
        span: decl.extends?.span ?? decl.span,
      });
    }
    approvals = narrowedApproval.policy;

    boundaryOwner = level.from ?? decl.id.name;
  }

  // Keyed members keep the order their names were first declared in, so a
  // generated artefact does not reshuffle a file on an unrelated edit.
  const ordered: EffectiveMember[] = [];
  const emitted = new Set<string>();
  for (const level of levels) {
    for (const member of level.decl.body.members) {
      const key = memberKey(member);
      if (key === null || emitted.has(key)) continue;
      const resolved = keyed.get(key);
      if (!resolved) continue;
      emitted.add(key);
      ordered.push(resolved);
    }
  }

  return {
    name: decl.id.name,
    ancestry: chain.map((ancestor) => ancestor.id.name),
    ancestors: chain,
    members: [...ordered, ...unioned],
    requires,
    inheritedContracts,
    enforcement: enforcement ?? extractAralEnforcement(decl),
    access,
    lock,
    risk,
    approvals,
    capabilities,
    constants: named.constants,
    params: named.params,
    variant: variant ?? null,
    slots: named.slots,
    agent: agent ?? null,
    constantsRead: named.used,
    problems,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                   Inherited capabilities (ADR-040, phase 2)
// ─────────────────────────────────────────────────────────────────────────────

/** A capability one source offers, before the inheritor decides. */
interface Candidate {
  readonly capability: EffectiveCapability;
  /** The parent or interface it reaches the inheritor through. */
  readonly via: string;
}

/** Candidates by tool name, insertion-ordered, each list deduplicated by key. */
class CandidateTable {
  readonly byTool = new Map<string, Candidate[]>();

  add(candidate: Candidate): void {
    const tool = candidate.capability.tool;
    const list = this.byTool.get(tool) ?? [];
    // A diamond reaches one key twice: the same implementation, not a choice.
    if (
      list.some((entry) => entry.capability.key === candidate.capability.key)
    ) {
      return;
    }
    list.push(candidate);
    this.byTool.set(tool, list);
  }

  of(tool: string): readonly Candidate[] {
    return this.byTool.get(tool) ?? [];
  }
}

/** Distinct implementation keys among candidates. */
function distinctKeys(candidates: readonly Candidate[]): number {
  return new Set(candidates.map((entry) => entry.capability.key)).size;
}

/**
 * Checks a redefinition against everything it redefines: one shape, or the
 * first difference refused (ADR-040 D3).
 */
function checkRedefinition(
  owner: string,
  own: AST.CapabilityDeclaration | null,
  candidates: readonly Candidate[],
  span: Span,
  problems: InheritanceProblem[]
): void {
  if (own === null) return;
  for (const candidate of candidates) {
    const inherited = candidate.capability.declaration;
    if (inherited === null) continue;
    const difference = shapeDifference(own, inherited);
    if (difference === null) continue;
    problems.push({
      kind: 'redefinition-shape',
      owner,
      tool: candidate.capability.tool,
      inheritedKey: candidate.capability.key,
      via: candidate.via,
      own: describeSignature(own),
      inherited: describeSignature(inherited),
      difference,
      span,
    });
  }
}

/**
 * What every inherited tool resolves to when the inheritor declares nothing
 * of that name: the one key, or a refused conflict (ADR-040 D4).
 */
function settleInherited(
  owner: string,
  table: CandidateTable,
  result: Map<string, EffectiveCapability>,
  span: Span,
  problems: InheritanceProblem[]
): void {
  for (const [tool, candidates] of table.byTool) {
    if (result.has(tool)) continue;
    if (distinctKeys(candidates) > 1) {
      problems.push({
        kind: 'capability-conflict',
        owner,
        tool,
        sources: candidates.map((entry) => ({
          via: entry.via,
          key: entry.capability.key,
        })),
        span,
      });
      continue;
    }
    result.set(tool, candidates[0]!.capability);
  }
}

/**
 * The capabilities an interface provides: its own `fn`s and those it inherits
 * through `extends`, resolved once per interface per resolution.
 */
function resolveInterfaceFns(
  decl: AST.InterfaceDeclaration,
  lookups: CapabilityLookups,
  sink: InheritanceProblem[],
  memo: InterfaceMemo,
  visiting: readonly string[]
): readonly EffectiveCapability[] {
  // A cached interface replays its problems: one resolved first for a parent
  // must still fail its other implementers closed.
  const cached = memo.get(decl);
  if (cached) {
    sink.push(...cached.problems);
    return cached.capabilities;
  }
  const name = decl.id.name;
  const problems: InheritanceProblem[] = [];
  // Placed before the walk: a cycle back to this interface reads it as empty
  // rather than recursing, and the cycle is reported where it closes.
  memo.set(decl, { capabilities: [], problems: [] });

  const table = new CandidateTable();
  for (const reference of decl.extends ?? []) {
    const parentName = referenceName(reference);
    if (parentName === name || visiting.includes(parentName)) {
      problems.push({
        kind: 'interface-cycle',
        owner: name,
        chain: [...visiting, name, parentName],
        span: reference.span,
      });
      continue;
    }
    const parent = lookups.interface(parentName, decl);
    if (!parent) {
      problems.push({
        kind: 'unknown-interface',
        owner: name,
        name: parentName,
        span: reference.span,
      });
      continue;
    }
    for (const capability of resolveInterfaceFns(
      parent,
      lookups,
      problems,
      memo,
      [...visiting, name]
    )) {
      table.add({ capability, via: parent.id.name });
    }
  }

  const result = new Map<string, EffectiveCapability>();
  for (const own of lookups.interfaceCapabilities(decl)) {
    const tool = own.id.name;
    const candidates = table.of(tool);
    checkRedefinition(name, own, candidates, own.span, problems);
    result.set(tool, {
      tool,
      key: capabilityRunKey(own, lookups),
      reference: null,
      declaration: own,
      from: { kind: 'interface', name },
      redefines: candidates.length > 0,
      replaces: candidates.map((entry) => entry.capability.key),
    });
  }
  settleInherited(name, table, result, decl.span, problems);

  const resolved = [...result.values()];
  memo.set(decl, { capabilities: resolved, problems });
  sink.push(...problems);
  return resolved;
}

/** Each interface resolved once per resolution, with what was wrong in it. */
type InterfaceMemo = Map<
  AST.InterfaceDeclaration,
  {
    readonly capabilities: readonly EffectiveCapability[];
    readonly problems: readonly InheritanceProblem[];
  }
>;

/**
 * Every capability an interface provides, with what is wrong in its
 * `extends` clause — what the analyzer reports once per interface, whether
 * or not anything implements it.
 */
export function resolveInterfaceCapabilities(
  decl: AST.InterfaceDeclaration,
  lookups: CapabilityLookups
): {
  readonly capabilities: readonly EffectiveCapability[];
  readonly problems: readonly InheritanceProblem[];
} {
  const problems: InheritanceProblem[] = [];
  const capabilities = resolveInterfaceFns(
    decl,
    lookups,
    problems,
    new Map(),
    []
  );
  return { capabilities, problems };
}

/** The inheritance problems ADR-040 adds, which the three consumers word alike. */
export type CapabilityInheritanceProblem = Extract<
  InheritanceProblem,
  {
    kind:
      | 'capability-conflict'
      | 'redefinition-shape'
      | 'unknown-interface'
      | 'interface-cycle'
      | 'unowned-capability';
  }
>;

export function isCapabilityInheritanceProblem(
  problem: InheritanceProblem
): problem is CapabilityInheritanceProblem {
  return (
    problem.kind === 'capability-conflict' ||
    problem.kind === 'redefinition-shape' ||
    problem.kind === 'unknown-interface' ||
    problem.kind === 'interface-cycle' ||
    problem.kind === 'unowned-capability'
  );
}

const DIFFERENCE_WORDS: Readonly<Record<ShapeDifference['reason'], string>> = {
  removed: 'drops',
  added: 'adds',
  type: 'changes the type of',
  optionality: 'changes whether it requires',
};

/**
 * One ADR-040 problem as a diagnostic: its code, what is wrong and the fix.
 * The analyzer reports it with its span; the runtime and the targets refuse
 * with the same words, so a program refused at load says what `pcl check`
 * says.
 */
export function describeCapabilityProblem(
  problem: CapabilityInheritanceProblem
): {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
} {
  switch (problem.kind) {
    case 'capability-conflict': {
      const sources = problem.sources
        .map((source) =>
          source.via === problem.owner
            ? `its own grant (${source.key})`
            : `${source.via} (${source.key})`
        )
        .join(' and from ');
      return {
        code: ErrorCode.SEMANTIC_INHERITED_CAPABILITY_CONFLICT,
        message: `"${problem.owner}" inherits "${problem.tool}" from ${sources}`,
        suggestion: `Declare fn ${problem.tool}(...) in ${problem.owner} with the shared signature to provide one implementation, or drop one source. Two implementations of one tool are never chosen between in silence`,
      };
    }
    case 'redefinition-shape':
      return {
        code: ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
        message:
          `"${problem.tool}" in ${problem.owner} redefines ${problem.inheritedKey} (from ${problem.via}) and ` +
          `${DIFFERENCE_WORDS[problem.difference.reason]} ${problem.difference.side} field "${problem.difference.field}": ` +
          `${problem.own} is not ${problem.inherited}`,
        suggestion:
          'A fn redefining an inherited one replaces its implementation, never its shape: restate the inherited signature exactly — or rename it if it is a different capability',
      };
    case 'unknown-interface':
      return {
        code: ErrorCode.SEMANTIC_UNKNOWN_INTERFACE,
        message: `Unknown interface: ${problem.name}`,
        suggestion: `'${problem.owner}' names something that is not a declared interface. Declare interface ${problem.name} { … }, import it, or remove it from the clause`,
      };
    case 'interface-cycle':
      return {
        code: ErrorCode.SEMANTIC_INHERITANCE_CYCLE,
        message: `Interface cycle: ${problem.chain.join(' extends ')}`,
        suggestion:
          'An interface cannot extend itself, directly or through others. Break the cycle: move what both need into a third interface they both extend',
      };
    case 'unowned-capability':
      return {
        code: ErrorCode.SEMANTIC_UNKNOWN_CAPABILITY,
        message: `"${problem.owner}" grants ${problem.key}, which it does not inherit`,
        suggestion: `${problem.key} belongs to ${problem.declaredBy}: implement ${problem.declaredBy} (or extend it) to inherit it — an owned capability is inherited, never granted by naming it`,
      };
  }
}

/** The capabilities a persona effectively has (ADR-040, phase 2). */
function resolveEffectiveCapabilities(
  decl: AST.PersonaDeclaration,
  lookups: CapabilityLookups,
  problems: InheritanceProblem[]
): readonly EffectiveCapability[] {
  return capabilitiesOf(decl, lookups, problems, new Map(), new Set());
}

function capabilitiesOf(
  decl: AST.PersonaDeclaration,
  lookups: CapabilityLookups,
  problems: InheritanceProblem[],
  memo: InterfaceMemo,
  visiting: ReadonlySet<AST.PersonaDeclaration>
): readonly EffectiveCapability[] {
  const owner = decl.id.name;
  // An inheritance cycle is reported by the ancestry walk; here it ends.
  if (visiting.has(decl)) return [];
  const inside = new Set(visiting).add(decl);

  const table = new CandidateTable();
  if (decl.extends != null) {
    const parent = lookups.persona(referenceName(decl.extends), decl);
    if (parent) {
      // A parent's problems are its own, reported where it is declared.
      for (const capability of capabilitiesOf(
        parent,
        lookups,
        [],
        memo,
        inside
      )) {
        table.add({
          capability: {
            ...capability,
            from: { kind: 'parent', name: parent.id.name },
          },
          via: parent.id.name,
        });
      }
    }
  }
  for (const reference of decl.implements ?? []) {
    const name = referenceName(reference);
    const found = lookups.interface(name, decl);
    if (!found) {
      problems.push({
        kind: 'unknown-interface',
        owner,
        name,
        span: reference.span,
      });
      continue;
    }
    for (const capability of resolveInterfaceFns(
      found,
      lookups,
      problems,
      memo,
      []
    )) {
      table.add({
        capability: { ...capability, from: { kind: 'interface', name } },
        via: name,
      });
    }
  }

  const result = new Map<string, EffectiveCapability>();
  for (const member of decl.body.members) {
    if (member.kind !== 'PersonaCapabilitiesDeclaration') continue;
    for (const reference of (member as AST.PersonaCapabilitiesDeclaration)
      .capabilities) {
      grantOwn(decl, reference, lookups, table, result, problems);
    }
  }
  settleInherited(
    owner,
    table,
    result,
    decl.extends?.span ?? decl.id.span,
    problems
  );
  return [...result.values()];
}

/** One entry of a persona's own `capabilities: [...]`, own `fn`s included. */
function grantOwn(
  decl: AST.PersonaDeclaration,
  reference: AST.TypeReference,
  lookups: CapabilityLookups,
  table: CandidateTable,
  result: Map<string, EffectiveCapability>,
  problems: InheritanceProblem[]
): void {
  const owner = decl.id.name;
  const written = referenceName(reference);
  const declaration = lookups.capability(written, decl);
  const origin = declaration?.origin ?? { kind: 'file' as const };
  // An owned key — an interface's `fn`, an override — is `Owner::name`.
  const owned =
    declaration !== null &&
    implementationKey(declaration) !== declaration.id.name;
  // What runs is the declaration's run key, never the spelling it was granted
  // under: `lookup` granted inside `module Tools` is `Tools::lookup`, and a
  // second module's `lookup` is another handler. An unresolved name keeps its
  // spelling, which is refused where it is reported.
  const key =
    declaration === null ? written : capabilityRunKey(declaration, lookups);
  const tool = toolNameOf(key);
  const candidates = table.of(tool);
  const inheritsKey = candidates.some((entry) => entry.capability.key === key);
  const ownFn = origin.kind === 'persona' && origin.name.name === owner;

  if (ownFn) {
    // An own `fn` resolves every inherited one of its name — if it keeps the
    // shape of each; a conflict it settles is not a conflict.
    checkRedefinition(owner, declaration, candidates, reference.span, problems);
  } else if (owned && !inheritsKey && origin.kind !== 'file') {
    problems.push({
      kind: 'unowned-capability',
      owner,
      key,
      declaredBy: origin.name.name,
      span: reference.span,
    });
    return;
  } else if (candidates.length > 0 && !inheritsKey) {
    problems.push({
      kind: 'capability-conflict',
      owner,
      tool,
      sources: [
        { via: owner, key },
        ...candidates.map((entry) => ({
          via: entry.via,
          key: entry.capability.key,
        })),
      ],
      span: reference.span,
    });
    return;
  }

  if (result.has(tool)) return;
  result.set(tool, {
    tool,
    key,
    reference,
    declaration,
    from: { kind: 'own', name: owner },
    redefines: ownFn && candidates.length > 0,
    replaces: ownFn ? candidates.map((entry) => entry.capability.key) : [],
  });
}

function lockOf(
  declared: ReturnType<typeof ownLock>,
  from: string | null
): PersonaLock | null {
  if (declared === null || declared.state === 'unlocked') return null;
  return {
    reason: declared.state === 'locked' ? declared.reason : null,
    from,
  };
}

/**
 * Contract names an ancestor binds and the persona does not (ADR-010 D2).
 *
 * `bound` is the persona's **effective** binding set: its own `verify` entries
 * plus whatever its fragments bind. A contract satisfied by a composed fragment
 * satisfies the obligation — composition is monotonic, so the check does run.
 */
export function unboundInheritedContracts(
  effective: EffectivePersona,
  bound: ReadonlySet<string>
): readonly InheritedContract[] {
  return effective.inheritedContracts.filter(
    (contract) => !bound.has(contract.name)
  );
}

/** What an `implements` clause asks of a persona, and did not get (D6). */
export type InterfaceProblem =
  | {
      readonly kind: 'unknown-interface';
      readonly name: string;
      readonly span: Span;
    }
  | {
      readonly kind: 'missing-property';
      readonly interfaceName: string;
      readonly property: string;
      readonly span: Span;
    }
  | {
      readonly kind: 'missing-contract';
      readonly interfaceName: string;
      readonly contract: string;
      readonly span: Span;
    };

function literalMatchesPrimitive(
  type: AST.TypeNode,
  initializer: AST.Expression | null
): boolean {
  if (type.kind !== 'TypeReference' || initializer === null) return true;
  const name = (type as AST.TypeReference).typeName.parts
    .map((part) => part.name)
    .join('::');
  switch (name) {
    case 'String':
      return (
        initializer.kind === 'StringLiteral' ||
        // `tone: rigorous` is an identifier in the grammar and a string to a
        // reader; an interface asking for String is satisfied by either.
        initializer.kind === 'Identifier'
      );
    case 'Int':
    case 'Float':
    case 'Number':
      return initializer.kind === 'NumberLiteral';
    case 'Bool':
    case 'Boolean':
      return initializer.kind === 'BooleanLiteral';
    default:
      // A named type (`Tone`, a user type) is checked by the type system where
      // it can be; an interface never re-decides a closed vocabulary.
      return true;
  }
}

/**
 * Checks a persona against the interfaces it declares (ADR-010 D6).
 *
 * Run against the **effective** shape, so a property a parent supplies and a
 * contract a fragment binds both satisfy the requirement — and against what
 * every interface it extends requires too. The interfaces' `fn`s are not
 * requirements: they are provided, through `EffectivePersona.capabilities`
 * (ADR-040).
 */
export function checkImplementedInterfaces(
  decl: AST.PersonaDeclaration,
  effective: EffectivePersona,
  bound: ReadonlySet<string>,
  lookup: InterfaceLookup
): readonly InterfaceProblem[] {
  if ((decl.implements ?? []).length === 0) return [];

  const problems: InterfaceProblem[] = [];

  const properties = new Map<string, AST.PropertyDeclaration>();
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    properties.set(property.name.name, property);
  }

  for (const reference of decl.implements ?? []) {
    const name = referenceName(reference);
    const declaration = lookup(name, decl);
    if (!declaration) {
      problems.push({ kind: 'unknown-interface', name, span: reference.span });
      continue;
    }

    // What `I extends J` requires is what J requires too: an implementer
    // satisfies the whole chain, attributed to the interface that asks.
    // Unknown names and cycles in the chain are reported at the interface.
    for (const { owner, member } of requirementsOf(declaration, lookup)) {
      checkRequirement(
        owner,
        member,
        reference.span,
        properties,
        bound,
        problems
      );
    }
  }

  return problems;
}

/**
 * Property names the interfaces of `decl` and of each of its ancestors
 * declare, through every interface `extends` — optional ones included.
 *
 * What makes a property outside the settings vocabulary a declared one
 * (`E_SEMANTIC_138`): an interface asking for `score: Int` is the declaration,
 * and the persona's `score: 3` its value. A cycle in either chain is reported
 * where it is declared; here it only stops the walk.
 */
export function interfacePropertyNames(
  decl: AST.PersonaDeclaration,
  persona: PersonaLookup,
  lookup: InterfaceLookup
): ReadonlySet<string> {
  const names = new Set<string>();
  const seen = new Set<AST.PersonaDeclaration>();
  let current: AST.PersonaDeclaration | null = decl;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    for (const reference of current.implements ?? []) {
      const declaration = lookup(referenceName(reference), current);
      if (!declaration) continue;
      for (const { member } of requirementsOf(declaration, lookup)) {
        if (member.kind !== 'PropertySignature') continue;
        names.add(
          member.name.kind === 'Identifier'
            ? member.name.name
            : member.name.value
        );
      }
    }
    current = current.extends
      ? persona(referenceName(current.extends), current)
      : null;
  }
  return names;
}

/** Every member an interface and its ancestors require, each with its owner. */
function requirementsOf(
  root: AST.InterfaceDeclaration,
  lookup: InterfaceLookup
): { readonly owner: string; readonly member: AST.InterfaceMember }[] {
  const found: { owner: string; member: AST.InterfaceMember }[] = [];
  const seen = new Set<AST.InterfaceDeclaration>();
  const pending = [root];
  while (pending.length > 0) {
    const next = pending.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const member of next.members) {
      found.push({ owner: next.id.name, member });
    }
    for (const reference of next.extends ?? []) {
      const parent = lookup(referenceName(reference), next);
      if (parent) pending.push(parent);
    }
  }
  return found;
}

function checkRequirement(
  name: string,
  member: AST.InterfaceMember,
  span: Span,
  properties: ReadonlyMap<string, AST.PropertyDeclaration>,
  bound: ReadonlySet<string>,
  problems: InterfaceProblem[]
): void {
  if (member.kind === 'PropertySignature') {
    if (member.optional) return;
    const propertyName =
      member.name.kind === 'Identifier' ? member.name.name : member.name.value;
    const declared = properties.get(propertyName);
    if (
      !declared ||
      !literalMatchesPrimitive(member.type, declared.initializer)
    ) {
      problems.push({
        kind: 'missing-property',
        interfaceName: name,
        property: propertyName,
        span,
      });
    }
    return;
  }

  if (member.kind === 'InterfaceContractDeclaration') {
    for (const contract of member.contracts) {
      if (!bound.has(contract.name)) {
        problems.push({
          kind: 'missing-contract',
          interfaceName: name,
          contract: contract.name,
          span,
        });
      }
    }
  }
}
