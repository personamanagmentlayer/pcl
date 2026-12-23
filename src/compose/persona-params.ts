/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Persona parameters: class, variants, instance keys (ADR-043)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A `param` is a choice among the members of an `enum`, made per call. Where
 * it is **read** decides what it is (D4, the user's decision of 2026-12-08):
 *
 * - read in an identity site — `intent`, `tone`, `depth`, `verbosity`,
 *   `output_format` — it is an **identity** parameter: each combination of
 *   identity members is a variant, a prompt of its own, run by an instance of
 *   its own with its own memory, session and cache partition;
 * - read only as a bound capability argument (`fn f(x: E = p)`) it is a
 *   **function** parameter: one instance, the member varying per call.
 *
 * One reading, shared by the analyzer, the runtime, every target and
 * `explain`: the class is computed on the effective persona (inheritance
 * done), from the fold's own traces — transitive through persona constants —
 * and the bound fields of its effective capabilities. Nothing re-derives it.
 *
 * The bound of D6 is decided here too: the variant count is the product of
 * the identity enums' sizes, and the total size of every variant's identity
 * text is computed by arithmetic from `1 + k` folds (`k` identity parameters,
 * at most six under a bound of 64) — the size of a site is affine in the
 * length of each parameter's value — before any variant is materialised.
 *
 * @module pcl/compose/persona-params
 */

import type * as AST from '../ast';
import {
  IDENTITY_STYLE_PROPERTIES,
  PERSONA_VARIANT_LIMITS,
  isIdentityProperty,
  isIdentityTextProperty,
} from '../types';
import {
  namedValueTrace,
  paramOfUse,
  type EffectiveParam,
  type ParamMember,
} from './named-values';
import {
  resolveEffectivePersona,
  type EffectivePersona,
} from './persona-inheritance';
import type { CapabilityLookups } from './capability-identity';
import { readCarriedType } from './capability-type';

export type ParamClass = 'identity' | 'function' | 'unread';

/** Where a parameter is read. */
export type ParamSite =
  | {
      readonly kind: 'identity';
      readonly property: string;
      /**
       * A text the prompt carries (`intent`), or a closed-vocabulary word
       * each variant must fold to (`tone`, `depth`, …).
       */
      readonly text: boolean;
    }
  | {
      readonly kind: 'bound';
      readonly capability: string;
      readonly field: string;
    };

/** One open parameter of an effective persona, classified. */
export interface ClassifiedParam {
  readonly param: EffectiveParam;
  readonly class: ParamClass;
  /** Every site that reads it, identity sites first, in member order. */
  readonly sites: readonly ParamSite[];
  /** The site that decided the class; null when nothing reads it. */
  readonly decidedBy: ParamSite | null;
}

/** What a persona's parameters make of it: its variants and its instances. */
export interface PersonaParamSpace {
  readonly persona: string;
  /** Every open parameter, sorted by name. */
  readonly open: readonly ClassifiedParam[];
  /** The identity parameters, sorted by name: the axes of the variants. */
  readonly identity: readonly ClassifiedParam[];
  /** The function parameters, sorted by name: bound per call. */
  readonly function: readonly ClassifiedParam[];
  /** The product of the identity enums' sizes; 1 with none. */
  readonly variantCount: number;
}

/** `language (intent)`, `region (search.region)` — a site as a reader writes it. */
export function describeSite(site: ParamSite): string {
  return site.kind === 'identity'
    ? site.property
    : `${site.capability}(${site.field})`;
}

/** The open parameters an effective persona's identity texts read, by name. */
function identityReads(effective: EffectivePersona): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    if (!isIdentityProperty(property.name.name)) continue;
    const trace =
      property.initializer === null
        ? undefined
        : namedValueTrace(property.initializer);
    for (const use of trace?.uses ?? []) {
      const param = paramOfUse(use);
      if (param === null) continue;
      const list = reads.get(param.id.name) ?? [];
      if (!list.includes(property.name.name)) list.push(property.name.name);
      reads.set(param.id.name, list);
    }
  }
  return reads;
}

/** Every bound input field of the persona's effective capabilities. */
export function boundFields(effective: EffectivePersona): readonly {
  readonly capability: string;
  readonly field: AST.CapabilityField;
  readonly bound: AST.Identifier;
}[] {
  const out: {
    capability: string;
    field: AST.CapabilityField;
    bound: AST.Identifier;
  }[] = [];
  for (const capability of effective.capabilities) {
    for (const field of capability.declaration?.input?.fields ?? []) {
      if (field.bound !== null) {
        out.push({ capability: capability.tool, field, bound: field.bound });
      }
    }
  }
  return out;
}

/**
 * The open parameters of `effective`, each with its class (D4): identity
 * when an identity site reads it — the stricter rule wins over a bound
 * argument — function when only bound arguments do, unread otherwise.
 */
export function classifyParams(effective: EffectivePersona): PersonaParamSpace {
  const identity = identityReads(effective);
  const bound = new Map<string, ParamSite[]>();
  for (const entry of boundFields(effective)) {
    const list = bound.get(entry.bound.name) ?? [];
    list.push({
      kind: 'bound',
      capability: entry.capability,
      field: entry.field.name.name,
    });
    bound.set(entry.bound.name, list);
  }

  const open = effective.params
    .filter((param) => param.fixed === null && param.enumDeclaration !== null)
    .map((param): ClassifiedParam => {
      const sites: ParamSite[] = [
        ...(identity.get(param.name) ?? []).map(
          (property): ParamSite => ({
            kind: 'identity',
            property,
            // `instructions` is `intent` (ADR-048 D1).
            text: isIdentityTextProperty(property),
          })
        ),
        ...(bound.get(param.name) ?? []),
      ];
      const first = sites[0] ?? null;
      return {
        param,
        class:
          first === null
            ? 'unread'
            : first.kind === 'identity'
              ? 'identity'
              : 'function',
        sites,
        decidedBy: first,
      };
    })
    .sort((a, b) => compareNames(a.param.name, b.param.name));

  const identityParams = open.filter((entry) => entry.class === 'identity');
  return {
    persona: effective.name,
    open,
    identity: identityParams,
    function: open.filter((entry) => entry.class === 'function'),
    variantCount: identityParams.reduce(
      (product, entry) => product * entry.param.members.length,
      1
    ),
  };
}

/** Code-unit order: the same in every locale and every process. */
function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * `Reviewer[language=Python,rigor=Audit]` — identity parameters only, sorted
 * by name, members by **name** (never their values). The persona's own name
 * when it has no identity parameter (D4).
 */
export function instanceKey(
  persona: string,
  space: PersonaParamSpace,
  binding: ReadonlyMap<string, string>
): string {
  if (space.identity.length === 0) return persona;
  const parts = space.identity.map(
    (entry) => `${entry.param.name}=${binding.get(entry.param.name) ?? ''}`
  );
  return `${persona}[${parts.join(',')}]`;
}

/**
 * Every combination of the identity parameters' members, in a fixed order:
 * parameters by name, members in declaration order. Empty bindings for a
 * persona with no identity parameter — one variant, the persona itself.
 */
export function* variantBindings(
  space: PersonaParamSpace
): Generator<ReadonlyMap<string, string>> {
  const axes = space.identity;
  if (axes.length === 0) {
    yield new Map();
    return;
  }
  const indexes = axes.map(() => 0);
  for (;;) {
    yield new Map(
      axes.map((entry, at) => [
        entry.param.name,
        entry.param.members[indexes[at]!]!.name,
      ])
    );
    let axis = axes.length - 1;
    while (axis >= 0) {
      indexes[axis]! += 1;
      if (indexes[axis]! < axes[axis]!.param.members.length) break;
      indexes[axis] = 0;
      axis -= 1;
    }
    if (axis < 0) return;
  }
}

/**
 * The binding of every open parameter that has a default, or null when one
 * has none: what a context that cannot name members — a team member — runs.
 */
export function defaultBinding(
  space: PersonaParamSpace
): ReadonlyMap<string, string> | null {
  const binding = new Map<string, string>();
  for (const entry of space.open) {
    if (entry.param.default === null) return null;
    binding.set(entry.param.name, entry.param.default);
  }
  return binding;
}

// ─────────────────────────────────────────────────────────────────────────────
//                         The bound of D6, by arithmetic
// ─────────────────────────────────────────────────────────────────────────────

/** The length a member's value folds to in a text: its string, or its source. */
function memberLength(member: ParamMember): number {
  return member.value === null ? 0 : String(member.value).length;
}

/** The size of every identity text of one resolution. */
function identitySize(effective: EffectivePersona): number {
  let size = 0;
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    if (!isIdentityProperty(property.name.name)) continue;
    const value = property.initializer;
    if (value?.kind === 'StringLiteral') size += value.value.length;
    else if (value?.kind === 'Identifier') size += value.name.length;
  }
  return size;
}

/** Why a persona's variants are refused (E_SEMANTIC_151), or null. */
export type VariantLimitBreach =
  | {
      readonly kind: 'count';
      readonly count: number;
      /** `Language (3) × Rigor (2) × Tone (12)`. */
      readonly product: string;
    }
  | { readonly kind: 'size'; readonly size: number };

/**
 * The variant count and total folded size of `decl` against
 * {@link PERSONA_VARIANT_LIMITS} — the size computed from `1 + k` folds, the
 * representative and one per identity parameter, never from the variants.
 */
export function variantLimitBreach(
  decl: AST.PersonaDeclaration,
  lookups: CapabilityLookups,
  space: PersonaParamSpace
): VariantLimitBreach | null {
  if (space.variantCount > PERSONA_VARIANT_LIMITS.maxVariants) {
    return {
      kind: 'count',
      count: space.variantCount,
      product: space.identity
        .map(
          (entry) =>
            `${entry.param.enumKey ?? entry.param.name} (${entry.param.members.length})`
        )
        .join(' × '),
    };
  }
  if (space.identity.length === 0) return null;

  const representative = new Map(
    space.identity.map((entry) => [
      entry.param.name,
      entry.param.members[0]!.name,
    ])
  );
  const base = identitySize(
    resolveEffectivePersona(decl, lookups, representative)
  );
  let total = space.variantCount * base;
  for (const entry of space.identity) {
    const members = entry.param.members;
    const first = memberLength(members[0]!);
    const other = members.find((member) => memberLength(member) !== first);
    // Every member the same length: the parameter moves no size.
    if (other === undefined) continue;
    const probe = new Map(representative);
    probe.set(entry.param.name, other.name);
    const moved = identitySize(resolveEffectivePersona(decl, lookups, probe));
    // How many times the parameter's value is read across the identity
    // texts, through constants included: the slope of an affine size.
    const reads = (moved - base) / (memberLength(other) - first);
    const spread = members.reduce(
      (sum, member) => sum + (memberLength(member) - first),
      0
    );
    total += reads * spread * (space.variantCount / members.length);
  }
  return total > PERSONA_VARIANT_LIMITS.maxTotalFoldedLength
    ? { kind: 'size', size: total }
    : null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                        Bound arguments (ADR-043 D3)
// ─────────────────────────────────────────────────────────────────────────────

/** Why a bound capability argument cannot be bound (E_SEMANTIC_153). */
export type BoundArgumentProblemKind =
  | 'outside-persona'
  | 'unknown-parameter'
  | 'optional'
  | 'governed'
  | 'type'
  /** The bound names a template slot (ADR-044 D4, E_SEMANTIC_155). */
  | 'slot';

export interface BoundArgumentProblem {
  readonly kind: BoundArgumentProblemKind;
  readonly capability: string;
  readonly field: AST.CapabilityField;
  readonly bound: AST.Identifier;
  /** Where the persona grants the capability, when it does by name. */
  readonly reference: AST.TypeReference | null;
  /** The persona whose `fn` declares it; null outside a persona. */
  readonly owner: string | null;
  readonly message: string;
  readonly suggestion: string;
}

/**
 * Every bound argument of `effective`'s capabilities that cannot be bound:
 * declared outside a persona, naming no parameter, optional, typed with a
 * governed type, or typed with other values than the parameter's enum. One
 * reading for the analyzer, which reports each with its span, and the
 * runtime, which refuses the load on the first.
 */
export function boundArgumentProblems(
  effective: EffectivePersona
): readonly BoundArgumentProblem[] {
  const out: BoundArgumentProblem[] = [];
  for (const capability of effective.capabilities) {
    const declaration = capability.declaration;
    if (declaration === null) continue;
    out.push(
      ...capabilityBoundProblems(
        effective,
        capability.tool,
        declaration,
        capability.reference
      )
    );
  }
  return out;
}

/**
 * The bound arguments of one capability `effective` invokes that cannot be
 * bound — by the model through a grant, or by the runtime through a
 * `retrieval { }` source (ADR-066 D6), which is held to the same rules.
 */
export function capabilityBoundProblems(
  effective: EffectivePersona,
  tool: string,
  declaration: AST.CapabilityDeclaration,
  reference: AST.TypeReference | null
): BoundArgumentProblem[] {
  const out: BoundArgumentProblem[] = [];
  for (const field of declaration.input?.fields ?? []) {
    const bound = field.bound;
    if (bound === null) continue;
    const problem = boundArgumentProblem(
      effective,
      tool,
      declaration,
      field,
      bound
    );
    if (problem !== null) {
      out.push({
        capability: tool,
        field,
        bound,
        reference,
        owner:
          declaration.origin.kind === 'persona'
            ? declaration.origin.name.name
            : null,
        ...problem,
      });
    }
  }
  return out;
}

function boundArgumentProblem(
  effective: EffectivePersona,
  tool: string,
  declaration: AST.CapabilityDeclaration,
  field: AST.CapabilityField,
  bound: AST.Identifier
): {
  readonly kind: BoundArgumentProblemKind;
  readonly message: string;
  readonly suggestion: string;
} | null {
  const where = `${tool}(${field.name.name} = ${bound.name})`;
  if (declaration.origin.kind !== 'persona') {
    return {
      kind: 'outside-persona',
      message: `${where} binds a parameter, and ${declaration.origin.kind === 'file' ? 'a capability declared at the top of a file' : `the fn of interface ${declaration.origin.name.name}`} belongs to no persona whose parameter it could read`,
      suggestion:
        'Declare the fn in the persona whose parameter it binds: persona P { param region: Region = Region.Eu  fn search(q: String, region: Region = region) -> { … } }',
    };
  }
  const param = effective.params.find(
    (candidate) => candidate.name === bound.name
  );
  if (
    param === undefined &&
    effective.slots.some((slot) => slot.name === bound.name)
  ) {
    return {
      kind: 'slot',
      message: `${where} binds slot '${bound.name}': a host value may shape what an agent says, never what it may do`,
      suggestion: `Every agent of a template calls ${tool} alike: read the slot in intent only, and let the model produce the argument — ${field.name.name}: …`,
    };
  }
  if (param === undefined) {
    const declared = effective.params.map((candidate) => candidate.name);
    return {
      kind: 'unknown-parameter',
      message: `${where}: ${effective.name} has no parameter '${bound.name}'`,
      suggestion:
        declared.length > 0
          ? `Bind the argument to a parameter of ${effective.name} (${declared.join(', ')}), or declare one: param ${bound.name}: E`
          : `Declare the parameter it binds — param ${bound.name}: E = E.Member — in ${effective.name}`,
    };
  }
  // Refused where it is declared (E_SEMANTIC_149): nothing more to say.
  if (param.enumDeclaration === null) return null;
  if (field.optional) {
    return {
      kind: 'optional',
      message: `${where}: a bound argument is always supplied, and '${field.name.name}' is declared optional`,
      suggestion: `Remove the "?": ${field.name.name}: ${param.enumKey} = ${bound.name}`,
    };
  }
  const reading = readCarriedType(field.type);
  const carried = reading.ok ? reading.type : null;
  if (carried?.kind === 'resource') {
    return {
      kind: 'governed',
      message: `${where} binds '${field.name.name}', a ${carried.source}: a governed argument is decided by the access policy, never fixed by a variant`,
      suggestion: `bind only an enum-typed argument — ${field.name.name}: ${param.enumKey} = ${bound.name} — and let the model produce the ${carried.source}`,
    };
  }
  // The argument carries a member's name, as every enum-typed field does on
  // the wire (ADR-043 D7, F-U4): the same enum is the same set of names.
  const names = param.members.map((member) => member.name);
  const same =
    carried?.kind === 'literals' &&
    carried.values.length === names.length &&
    carried.values.every(
      (value) => typeof value === 'string' && names.includes(value)
    );
  if (same) return null;
  return {
    kind: 'type',
    message: `${where} binds '${field.name.name}', and parameter '${bound.name}' chooses among ${param.enumKey}: the argument must be typed ${param.enumKey}`,
    suggestion: `bind only an enum-typed argument: ${field.name.name}: ${param.enumKey} = ${bound.name}`,
  };
}

/**
 * What a signed manifest states of a persona's parameters (ADR-043 D10):
 * each parameter's enum, default and class, and the number of variants —
 * null for a persona with none, so a manifest without parameters is the one
 * it always was. Deterministic: parameters by name.
 */
export function parameterManifest(effective: EffectivePersona): {
  readonly parameters: readonly {
    readonly name: string;
    readonly enum: string | null;
    readonly default: string | null;
    readonly class: ParamClass | 'fixed';
    readonly fixed: string | null;
  }[];
  readonly variants: number;
} | null {
  if (effective.params.length === 0) return null;
  const space = classifyParams(effective);
  const classOf = new Map(
    space.open.map((entry) => [entry.param.name, entry.class])
  );
  return {
    parameters: [...effective.params]
      .sort((a, b) => compareNames(a.name, b.name))
      .map((param) => ({
        name: param.name,
        enum: param.enumKey,
        default: param.default,
        class:
          param.fixed === null
            ? (classOf.get(param.name) ?? 'unread')
            : 'fixed',
        fixed: param.fixed?.member ?? null,
      })),
    variants: space.variantCount,
  };
}

/** True for a style property: its folded value must be a vocabulary word. */
export function isStyleProperty(name: string): boolean {
  return (IDENTITY_STYLE_PROPERTIES as readonly string[]).includes(name);
}
