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
import {
  extractAralEnforcement,
  type AralConstraint,
  type AralEnforcement,
  type AralToolPolicy,
} from '../semantic/aral-persona';
import type { Span } from '../types';

/** Resolves a persona name to its declaration, or null when none is declared. */
export type PersonaLookup = (name: string) => AST.PersonaDeclaration | null;

/** Resolves an interface name to its declaration (ADR-010 D6). */
export type InterfaceLookup = (name: string) => AST.InterfaceDeclaration | null;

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
}

/** One `requires(...)` entry of the effective persona, with its origin. */
export interface EffectiveRequire {
  readonly reference: AST.TypeReference;
  readonly from: string | null;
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
    };

/** What a persona is, after inheritance. Contracts are never inherited (D2). */
export interface EffectivePersona {
  readonly name: string;
  /** Ancestors, nearest parent first. Empty for a persona with no `extends`. */
  readonly ancestry: readonly string[];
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
]);

function referenceName(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

function memberKey(member: AST.PersonaMember): string | null {
  switch (member.kind) {
    case 'PropertyDeclaration':
      return `property:${(member as AST.PropertyDeclaration).name.name}`;
    case 'MethodDeclaration':
      return `method:${(member as AST.MethodDeclaration).name.name}`;
    case 'HookDeclaration':
      return `hook:${(member as AST.HookDeclaration).hookType}`;
    case 'PersonaProvidersDeclaration':
      // A `providers { }` block **overrides**, like a scalar, and never unions
      // (ADR-011 with ADR-010 D3). A persona has one set of providers: two
      // blocks in the effective member list would be a persona declaring two
      // mechanisms, which `E_SEMANTIC_037` exists to refuse — and merging them
      // would mean merging weights and modes, which describes nothing. Keyed on
      // a constant, so the nearest declaration wins whole.
      return 'providers';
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
    if (names.includes(property.name.name)) return property;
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

    const parent = lookup(name);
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

  return {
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
 * - `verify`, `on_violation`, `on_stream` — **the child's own, only** (D2).
 */
export function resolveEffectivePersona(
  decl: AST.PersonaDeclaration,
  lookup: PersonaLookup
): EffectivePersona {
  const { chain, problems: ancestryProblems } = resolveAncestry(decl, lookup);
  const problems: InheritanceProblem[] = [...ancestryProblems];

  if (chain.length === 0) {
    return {
      name: decl.id.name,
      ancestry: [],
      members: decl.body.members.map((member) => ({ member, from: null })),
      requires: (decl.requires ?? []).map((reference) => ({
        reference,
        from: null,
      })),
      inheritedContracts: [],
      enforcement: extractAralEnforcement(decl),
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
  const requires: EffectiveRequire[] = [];
  const requiredNames = new Set<string>();
  const inheritedContracts: InheritedContract[] = [];

  let enforcement: AralEnforcement | null = null;
  /** The level whose boundary the next one narrows: the furthest ancestor first. */
  let boundaryOwner = decl.id.name;

  for (const level of levels) {
    const own = level.from === null;

    for (const member of level.decl.body.members) {
      if (!own && CONTRACT_MEMBER_KINDS.has(member.kind)) continue;
      // A nested persona is its own declaration, not a member to inherit.
      if (!own && member.kind === 'PersonaDeclaration') continue;

      const key = memberKey(member);
      if (key === null) {
        unioned.push({ member, from: level.from });
      } else {
        keyed.set(key, { member, from: level.from });
      }
    }

    for (const reference of level.decl.requires ?? []) {
      const name = referenceName(reference);
      if (requiredNames.has(name)) continue;
      requiredNames.add(name);
      requires.push({ reference, from: level.from });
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
    members: [...ordered, ...unioned],
    requires,
    inheritedContracts,
    enforcement: enforcement ?? extractAralEnforcement(decl),
    problems,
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
 * contract a fragment binds both satisfy the requirement. `implements` copies
 * nothing: it can only report what is missing.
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
    const declaration = lookup(name);
    if (!declaration) {
      problems.push({ kind: 'unknown-interface', name, span: reference.span });
      continue;
    }

    for (const member of declaration.members) {
      if (member.kind === 'PropertySignature') {
        const signature = member as AST.PropertySignature;
        if (signature.optional) continue;
        const propertyName =
          signature.name.kind === 'Identifier'
            ? (signature.name as AST.Identifier).name
            : (signature.name as AST.StringLiteral).value;
        const declared = properties.get(propertyName);
        if (
          !declared ||
          !literalMatchesPrimitive(signature.type, declared.initializer)
        ) {
          problems.push({
            kind: 'missing-property',
            interfaceName: name,
            property: propertyName,
            span: reference.span,
          });
        }
        continue;
      }

      if (member.kind === 'InterfaceContractDeclaration') {
        for (const contract of (member as AST.InterfaceContractDeclaration)
          .contracts) {
          if (!bound.has(contract.name)) {
            problems.push({
              kind: 'missing-contract',
              interfaceName: name,
              contract: contract.name,
              span: reference.span,
            });
          }
        }
      }
    }
  }

  return problems;
}
