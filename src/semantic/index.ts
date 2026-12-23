/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Analyzer (Type Checker, Symbol Table, Scope Management)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * @packageDocumentation
 * @module @pcl/semantic
 * @version 1.0.0
 */

import * as AST from '../ast';
import {
  ARAL_ENUMS,
  ARAL_PERSONA_SECTIONS,
  ARAL_REQUIRED_METADATA,
  aralKeyStatus,
  auditDeclarationProblems,
  extractAralEnforcement,
  fragmentToolRefusal,
  unreadableAppliedKeys,
  isAralDiscriminator,
  isAralSection,
} from './aral-persona';
import {
  checkImplementedInterfaces,
  describeCapabilityProblem,
  effectiveProperty,
  effectiveProviders,
  ownContractNames,
  interfacePropertyNames,
  isCapabilityInheritanceProblem,
  isEnsemble,
  ownLock,
  providerPropertyName,
  resolveEffectivePersona,
  resolveInterfaceCapabilities,
  unboundInheritedContracts,
  type EffectiveCapability,
  type EffectivePersona,
} from '../compose/persona-inheritance';
import {
  admitsList,
  iterableSource,
  iterableType,
  loopsFedByWorkflowInput,
  unwrap as unwrapInputType,
} from './loop-iterable';
import { checkInput, inputTypeSource } from '../compose/input-type';
import {
  frontmatterProperty,
  readFrontmatterExpression,
} from '../compose/skill-frontmatter';
import {
  LOAD_SKILL_FILE_TOOL,
  LOAD_SKILL_TOOL,
  SKILL_TOOL_NAMES,
} from '../compose/skill-tools';
import {
  desugarCapabilities,
  inputTypeReader,
  type InputTypeReading,
  lookupsFromProgram,
  type FnProblem,
} from '../compose/capability-desugar';
import {
  nestedResourcePaths,
  pathSource,
  readCarriedType,
  type UncarriedPart,
} from '../compose/capability-type';
import {
  implementationKey,
  runKey,
  type CapabilityLookups,
} from '../compose/capability-identity';
import {
  hookPayloadMismatch,
  hookPayloadSignature,
  payloadMismatch,
  payloadSignature,
} from '../compose/hooks';
import {
  admitsEveryText,
  analyzeStateMachine,
  transitionKey,
} from '../compose/state-machine';
import {
  boundArgumentProblems,
  classifyParams,
  defaultBinding,
  instanceKey,
  variantBindings,
  variantLimitBreach,
  type PersonaParamSpace,
} from '../compose/persona-params';
import {
  COMPARABLE_SETTINGS,
  canonicalField,
  comparableSetting,
  constantValueOf,
  describeComparison,
  attachmentPath,
  effectiveValueOf,
  formatConstant,
  isVerifiableOperator,
  judgeComparison,
  ownComparisonOf,
  preconditionOf,
  preconditionProblem,
  type ComparisonConstraint,
  type ComparisonOutcome,
  type ConstantValue,
} from '../compose/setting-comparisons';
import {
  analyzeNamedValues,
  constantValue,
  declarationKindWord,
  namedValueTrace,
  paramOfUse,
  slotOfUse,
  spanKey as namedValueSpanKey,
  type NameResolution,
  type NameResolver,
  type NameSite,
  type NamedValueAnalysis,
  type NamedValueTrace,
  type NamedValueUse,
  type EffectiveSlot,
} from '../compose/named-values';
import {
  REQUIREMENT_FIX,
  highestRisk,
  ownAutonomy,
  ownRisk,
  riskDeclarations,
  riskRank,
  unmetRequirements,
  ungatedWrites,
} from '../compose/risk';
import {
  isPinnedDigest,
  pinnedTableMismatch,
  readPinnedTable,
  routeWord,
  type PinnedTable,
  type PinnedTableKind,
} from '../compose/pinned-table';
import {
  composedContract,
  effectiveProviderNames,
  escalationProblems,
  thresholdBasisPoints,
} from '../compose/confidence-policy';
import {
  analysisOrigin,
  derivedProgram,
  markAnalysed,
  recordingOptions,
} from '../compose/analysed';
import { readExperiment } from '../compose/experiment';
import { readMergeArguments } from '../compose/merge-arguments';
import {
  routerPredicateFault,
  routerRuleShapeFaults,
  type RouterPredicateFault,
} from '../compose/router-rules';
import {
  approvalProblemCode,
  approvalStepProblems,
  describeDecider,
  ownApproval,
  unusedApprovalDefaults,
} from '../compose/approval';
import {
  DECIDER_ONLY_FIX,
  deciderOnlyViolations,
  selfDesignation,
  sharedModel,
} from '../compose/approval-decider';
import {
  MEMORY_TOOL_NAMES,
  offeredMemoryTools,
  readSessionSettings,
  SHARE_KNOWLEDGE_TOOL,
  wideningOf,
} from '../compose/session-settings';
import { expandTextSources } from '../compose/text-sources';
import {
  composeSkillItems,
  writtenSkillReference,
} from '../compose/skill-sources';
import { findSecrets } from '../verifiers/no-secrets';
import { readRetrieval, retrievalShapeProblems } from '../compose/retrieval';
import { readPersonaMeta } from '../compose/persona-meta';
import {
  findImperativeConstructs,
  imperativeRefusalText,
  isRefusedImperative,
} from './imperative-surface';
import {
  findRefusedForms,
  type RefusedFormKind,
} from '../compose/refused-forms';
import { nearestName } from '../utils/nearest-name';
import { expressionToSource } from '../loader/expression-source';
import {
  bareNameHint,
  describePathRefusal,
  lookupBare,
  lookupBareEnum,
  modulePathsDeclaring,
  qualifiedCompositionParts,
  resolveDeclarationName,
  resolveEnumPath,
  resolveReference,
  type DeclarationResolution,
  type DeclarationScope,
  type EnumPathResolution,
} from '../compose/scope';

/**
 * Where a name met while following an imported declaration resolves: the
 * scope of the file that declared it (ADR-037 D6), as a fold site.
 */
class ForeignSite implements NameSite {
  constructor(readonly scope: DeclarationScope<Symbol>) {}
}

/**
 * Persona keys whose bare word is read by a rule of its own: a closed
 * vocabulary (`tone`, `depth`, `verbosity`, `context`, `output_format`,
 * `tier`), a host key (`provider`, ADR-023), or a value whose own check
 * refuses a word (`lock`, `autonomous`, `prompt_cache`, the round bound).
 * Every other key refuses a bare word that names no constant (ADR-042 D3).
 */
const PERSONA_WORD_KEYS: ReadonlySet<string> = new Set([
  'tone',
  'depth',
  'verbosity',
  'context',
  'output_format',
  'outputFormat',
  'tier',
  'provider',
  // A bare word is not a model id: E_SEMANTIC_161 names the fix (ADR-048).
  'model',
  'lock',
  'autonomous',
  'prompt_cache',
  'max_capability_rounds',
  'maxCapabilityRounds',
]);

/** How a position reads a path (ADR-041 D3, D6; ADR-040; A5 for a value). */
type PathContext = 'reference' | 'capability' | 'step' | 'value';

const isEnumSymbol = (symbol: Symbol): boolean => symbol.kind === 'enum';

/** "a persona", "an interface" — what a symbol is, for a sentence. */
function describeSymbolKind(symbol: Symbol): string {
  return `${/^[aeiou]/.test(symbol.kind) ? 'an' : 'a'} ${symbol.kind}`;
}
import { checkPersonaAccess, type GrantedCapability } from './access';
import { accessPolicyFromDeclaration } from '../access/from-ast';
import { kindsGoverned } from '../access/governed';
import { resourceTypeProblem } from '../access/shape';
import type {
  CapabilityImplementationResolver,
  ComparisonOp,
  ErrorCodeType,
  PCLError,
  Result,
  Span,
} from '../types';
import {
  BUILT_IN_GENERIC_TYPE_NAMES,
  CAPABILITY_IMPLEMENTATION_DIR,
  CAPABILITY_ROUND_LIMITS,
  COLLECTION_TYPE_LIMITS,
  CAPABILITY_SCALAR_TYPES,
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  durationToMs,
  ErrorCode,
  MERGE_MODES,
  MESSAGE_PRIORITIES,
  Ok,
  PROVIDER_ORDERS,
  PROVIDER_QUORUM_LIMITS,
  PROVIDER_ROUTES,
  PROVIDER_SOURCE_LIMITS,
  PROVIDER_VOTE_OPTION_LIMITS,
  PROVIDER_WEIGHT_EPSILON,
  OUTPUT_FORMATS,
  PCLError as createError,
  MODEL_ID_MAX_LENGTH,
  MODEL_ID_PATTERN,
  canonicalPersonaProperty,
  PERSONA_PROPERTY_ALIASES,
  PERSONA_PUBLISHED_PROPERTIES,
  AUTHOR_EMAIL_PATTERN,
  PERSONA_META_CARRIED_KEYS,
  PERSONA_META_KEYS,
  PERSONA_REGENERATE_LIMITS,
  PERSONA_SETTING_PROPERTIES,
  PERSONA_TIERS,
  PERSONA_VARIANT_LIMITS,
  PROMPT_TEXT_LIMITS,
  ON_DEMAND_SKILL_LIMITS,
  SKILL_MEMBERS,
  identitySitesText,
  isIdentityProperty,
  TEAM_CLAUSES,
  TONES,
  VERBOSITY_LEVELS,
  SUPPORTED_BACKOFF_STRATEGIES,
  VERIFIER_ID_PATTERN,
  WORKFLOW_ESCALATION_LIMITS,
  WORKFLOW_ITERATION_LIMITS,
  RETRY_LIMITS,
  WORKFLOW_STEP_MERGE_MODES,
  WORKFLOW_PROPERTY_NAMES,
  HOOK_ENTITIES,
  STATE_MACHINE_TRANSITION_PAYLOAD,
  HOOKS_SILENT_WHEN_LOCKED,
  PROHIBITED_RISK_SPELLINGS,
  RISK_SPELLINGS,
  riskAtLeast,
  type RiskLevel,
  type HookEntityKind,
  type HookType,
  WORKFLOW_TIMEOUT_LIMITS_MS,
} from '../types';

/** Workflow members that may appear at most once, with their source label. */
const SINGLETON_WORKFLOW_MEMBERS: Partial<Record<string, string>> = {
  WorkflowInputDeclaration: 'input',
  WorkflowOutputDeclaration: 'output',
  WorkflowStepsDeclaration: 'steps',
  WorkflowTimeoutDeclaration: 'timeout',
  WorkflowRetryDeclaration: 'retry',
  WorkflowFallbackDeclaration: 'fallback',
  WorkflowConditionDeclaration: 'when',
  WorkflowGatesDeclaration: 'gates',
  WorkflowOnFailureDeclaration: 'on_failure',
  WorkflowRequestDeclaration: 'request',
  WorkflowImagesDeclaration: 'images',
};

/** Operators the runtime condition evaluator implements. */
const RUNTIME_BINARY_OPERATORS: ReadonlySet<string> = new Set([
  '&&',
  '||',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%',
]);
const RUNTIME_UNARY_OPERATORS: ReadonlySet<string> = new Set(['!', '-', '+']);

/** Why a part of a nested capability shape is refused, and the fix. */
const UNCARRIED_REASON: Readonly<
  Record<
    UncarriedPart['reason'],
    { readonly nested: string; readonly fix?: string }
  >
> = {
  type: { nested: 'has a type a tool schema cannot carry' },
  'member-kind': {
    nested: 'contains a method or an index signature',
    fix: 'A nested shape declares named fields only — name: Type — because a tool schema validates named fields',
  },
  'quoted-name': {
    nested: 'contains a quoted field name',
    fix: 'Name the field with an identifier: it is a key the model writes and the handler reads',
  },
  readonly: {
    nested: 'is marked readonly',
    fix: 'Remove readonly: a capability shape describes the JSON a model or a host produces, and the keyword would change nothing the runtime checks',
  },
  duplicate: {
    nested: 'is declared twice',
    fix: 'Two fields of one name have two types and one slot',
  },
  'array-arity': {
    nested: 'is an Array without exactly one item type',
    fix: 'Write Array<T> with one carried item type: Array<String>, Array<{ name: String }>',
  },
  // Reached only when the type resolution finds no rule broken: the form is
  // still not one a tool schema carries, and that is what is said.
  collection: {
    nested:
      'is an Option, Map, Set, Tuple or Result a tool schema cannot carry',
    fix: 'Option<T> of a type that admits no null, Map<String | string literals | enum, V>, Set of String, Int, Bool or literals, Tuple of 2 to 16 carried types, Result<T, E>',
  },
};

/** What a capability field may be typed with (ADR-013 D2, amendments A1, ADR-072 D2). */
const CARRIED_VOCABULARY_HINT = `A model produces JSON: a field carries ${CAPABILITY_SCALAR_TYPES.join(', ')}, a set of literals ("fast" | "deep"), a resource type (an argument only), Array<T> of a carried type, an object { name: T, … } of carried fields, Option<T>, Map<K, V>, Set<T>, Tuple<A, B, …> or Result<T, E> of carried types, or a \`type\` / \`enum\` resolving to one`;

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPE SYSTEM
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Base type interface
 */
export interface Type {
  readonly kind: TypeKind;
  toString(): string;
  equals(other: Type): boolean;
  isAssignableTo(other: Type): boolean;
}

export type TypeKind =
  | 'primitive'
  | 'literal'
  | 'array'
  | 'tuple'
  | 'object'
  | 'function'
  | 'union'
  | 'intersection'
  | 'typevar'
  | 'persona'
  | 'team'
  | 'workflow'
  | 'skill'
  | 'unknown'
  | 'never'
  | 'any'
  | 'void'
  | 'null';

/**
 * Primitive types: String, Int, Float, Bool
 */
export class PrimitiveType implements Type {
  readonly kind = 'primitive' as const;

  constructor(readonly name: 'String' | 'Int' | 'Float' | 'Bool') {}

  toString(): string {
    return this.name;
  }

  equals(other: Type): boolean {
    return other instanceof PrimitiveType && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof UnknownType) return true;
    // Check if assignable to any member of a union
    if (other instanceof UnionType) {
      return other.members.some((m) => this.isAssignableTo(m));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((m) => this.isAssignableTo(m));
    }
    // Allow Int → Float widening
    if (
      this.name === 'Int' &&
      other instanceof PrimitiveType &&
      other.name === 'Float'
    ) {
      return true;
    }
    return this.equals(other);
  }
}

/**
 * Literal types: "hello", 42, true
 */
export class LiteralType implements Type {
  readonly kind = 'literal' as const;

  constructor(
    readonly value: string | number | boolean,
    readonly baseType: PrimitiveType
  ) {}

  toString(): string {
    if (typeof this.value === 'string') return `"${this.value}"`;
    return String(this.value);
  }

  equals(other: Type): boolean {
    // Strict: `"1"` and `1` are two literals, as they are two JSON values.
    return other instanceof LiteralType && other.value === this.value;
  }

  /**
   * A literal is assignable to its base type, to itself, and to a union that
   * admits it. The reverse never holds: a `String` is not assignable to
   * `"a" | "b"`, because nothing says which of the two it is.
   */
  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (this.equals(other)) return true;
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    return this.baseType.isAssignableTo(other);
  }
}

/**
 * Array type: Array<T> or T[]
 */
export class ArrayType implements Type {
  readonly kind = 'array' as const;

  constructor(readonly elementType: Type) {}

  toString(): string {
    return `Array<${this.elementType.toString()}>`;
  }

  equals(other: Type): boolean {
    return (
      other instanceof ArrayType && this.elementType.equals(other.elementType)
    );
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    // A composite is assignable to a union when it is assignable to one of its
    // members: `Array<String>` passes where `String | Array<Any>` is expected.
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    // An array is a set only when it is one already: nothing proves its
    // items distinct (ADR-072 D4).
    if (other instanceof SetType && !(this instanceof SetType)) return false;
    if (other instanceof ArrayType) {
      return this.elementType.isAssignableTo(other.elementType);
    }
    return false;
  }
}

/**
 * Tuple type: [String, Int, Bool]
 */
export class TupleType implements Type {
  readonly kind = 'tuple' as const;

  constructor(readonly elements: readonly Type[]) {}

  toString(): string {
    return `[${this.elements.map((e) => e.toString()).join(', ')}]`;
  }

  equals(other: Type): boolean {
    if (!(other instanceof TupleType)) return false;
    if (this.elements.length !== other.elements.length) return false;
    return this.elements.every((e, i) => e.equals(other.elements[i]));
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    if (other instanceof TupleType) {
      if (this.elements.length !== other.elements.length) return false;
      return this.elements.every((e, i) => e.isAssignableTo(other.elements[i]));
    }
    if (other instanceof SetType) return false;
    if (other instanceof ArrayType) {
      return this.elements.every((e) => e.isAssignableTo(other.elementType));
    }
    return false;
  }
}

/**
 * Object type: { foo: String, bar: Int }
 */
export interface ObjectTypeMember {
  readonly name: string;
  readonly type: Type;
  readonly optional: boolean;
  readonly readonly: boolean;
}

export class ObjectType implements Type {
  readonly kind = 'object' as const;

  constructor(
    readonly members: Map<string, ObjectTypeMember>,
    readonly indexSignature?: { key: Type; value: Type }
  ) {}

  toString(): string {
    const props = Array.from(this.members.values())
      .map(
        (m) =>
          `${m.readonly ? 'readonly ' : ''}${m.name}${m.optional ? '?' : ''}: ${m.type.toString()}`
      )
      .join(', ');
    return `{ ${props} }`;
  }

  equals(other: Type): boolean {
    if (!(other instanceof ObjectType)) return false;
    if (this.members.size !== other.members.size) return false;

    for (const [name, member] of this.members) {
      const otherMember = other.members.get(name);
      if (!otherMember) return false;
      if (!member.type.equals(otherMember.type)) return false;
      if (member.optional !== otherMember.optional) return false;
    }

    return true;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    if (!(other instanceof ObjectType)) return false;

    // Check that all required members in other exist in this
    for (const [name, otherMember] of other.members) {
      const thisMember = this.members.get(name);
      if (!thisMember) {
        if (!otherMember.optional) return false;
        continue;
      }
      if (!thisMember.type.isAssignableTo(otherMember.type)) return false;
    }

    // Every other key of a value of this type holds the index's value type:
    // `{ a: Int }` is a `Map<String, Int>`, `{ a: String }` is not.
    const index = other.indexSignature;
    if (index !== undefined) {
      for (const [name, member] of this.members) {
        if (other.members.has(name)) continue;
        if (!member.type.isAssignableTo(index.value)) return false;
      }
      if (
        this.indexSignature !== undefined &&
        !this.indexSignature.value.isAssignableTo(index.value)
      ) {
        return false;
      }
    }

    return true;
  }

  getMember(name: string): ObjectTypeMember | undefined {
    return this.members.get(name);
  }
}

/**
 * Function type: (a: String, b: Int) -> Bool
 */
export interface FunctionParameter {
  readonly name: string;
  readonly type: Type;
  readonly optional: boolean;
  readonly rest: boolean;
}

export class FunctionType implements Type {
  readonly kind = 'function' as const;

  constructor(
    readonly parameters: readonly FunctionParameter[],
    readonly returnType: Type,
    readonly typeParameters: readonly TypeVariable[] = []
  ) {}

  toString(): string {
    const params = this.parameters
      .map(
        (p) =>
          `${p.rest ? '...' : ''}${p.name}${p.optional ? '?' : ''}: ${p.type.toString()}`
      )
      .join(', ');
    const typeParams =
      this.typeParameters.length > 0
        ? `<${this.typeParameters.map((t) => t.toString()).join(', ')}>`
        : '';
    return `${typeParams}(${params}) -> ${this.returnType.toString()}`;
  }

  equals(other: Type): boolean {
    if (!(other instanceof FunctionType)) return false;
    if (this.parameters.length !== other.parameters.length) return false;
    if (!this.returnType.equals(other.returnType)) return false;
    return this.parameters.every((p, i) =>
      p.type.equals(other.parameters[i].type)
    );
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    // A value of an intersection is a value of every member of it.
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    if (!(other instanceof FunctionType)) return false;

    // Contravariant parameters
    if (this.parameters.length < other.parameters.length) return false;
    for (let i = 0; i < other.parameters.length; i++) {
      if (!other.parameters[i].type.isAssignableTo(this.parameters[i].type)) {
        return false;
      }
    }

    // Covariant return
    return this.returnType.isAssignableTo(other.returnType);
  }
}

/**
 * Union type: A | B | C
 */
export class UnionType implements Type {
  readonly kind = 'union' as const;

  constructor(readonly members: readonly Type[]) {}

  toString(): string {
    return this.members.map((m) => m.toString()).join(' | ');
  }

  equals(other: Type): boolean {
    if (!(other instanceof UnionType)) return false;
    if (this.members.length !== other.members.length) return false;
    return this.members.every((m) => other.members.some((o) => m.equals(o)));
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof UnionType) {
      return this.members.every((m) =>
        other.members.some((o) => m.isAssignableTo(o))
      );
    }
    return this.members.every((m) => m.isAssignableTo(other));
  }

  static create(types: Type[]): Type {
    // Flatten nested unions
    const flattened: Type[] = [];
    for (const t of types) {
      if (t instanceof UnionType) {
        flattened.push(...t.members);
      } else {
        flattened.push(t);
      }
    }

    // Remove duplicates
    const unique = flattened.filter(
      (t, i) => !flattened.slice(0, i).some((prev) => prev.equals(t))
    );

    if (unique.length === 0) return new NeverType();
    if (unique.length === 1) return unique[0];
    return new UnionType(unique);
  }
}

/**
 * Intersection type: A & B & C
 */
export class IntersectionType implements Type {
  readonly kind = 'intersection' as const;

  constructor(readonly members: readonly Type[]) {}

  toString(): string {
    return this.members.map((m) => m.toString()).join(' & ');
  }

  equals(other: Type): boolean {
    if (!(other instanceof IntersectionType)) return false;
    if (this.members.length !== other.members.length) return false;
    return this.members.every((m) => other.members.some((o) => m.equals(o)));
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof IntersectionType) {
      return other.members.every((o) =>
        this.members.some((m) => m.isAssignableTo(o))
      );
    }
    return this.members.some((m) => m.isAssignableTo(other));
  }

  static create(types: Type[]): Type {
    // Flatten nested intersections
    const flattened: Type[] = [];
    for (const t of types) {
      if (t instanceof IntersectionType) {
        flattened.push(...t.members);
      } else {
        flattened.push(t);
      }
    }

    // Remove duplicates
    const unique = flattened.filter(
      (t, i) => !flattened.slice(0, i).some((prev) => prev.equals(t))
    );

    if (unique.length === 0) return new UnknownType();
    if (unique.length === 1) return unique[0];
    return new IntersectionType(unique);
  }
}

/**
 * Type variable: T, U, K extends keyof T
 */
export class TypeVariable implements Type {
  readonly kind = 'typevar' as const;

  constructor(
    readonly name: string,
    readonly constraint?: Type,
    readonly defaultType?: Type
  ) {}

  toString(): string {
    let result = this.name;
    if (this.constraint) {
      result += ` extends ${this.constraint.toString()}`;
    }
    if (this.defaultType) {
      result += ` = ${this.defaultType.toString()}`;
    }
    return result;
  }

  equals(other: Type): boolean {
    return other instanceof TypeVariable && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (this.equals(other)) return true;
    if (this.constraint) return this.constraint.isAssignableTo(other);
    return false;
  }
}

/**
 * Persona type
 */
/**
 * Represents a constraint expression in a persona
 */
export interface ConstraintExpression {
  readonly field: string;
  readonly operator: ComparisonOp;
  /** The bound as written; folded where the check needs its value. */
  readonly valueExpr: AST.Expression;
  readonly span: Span;
}

/** One end of the admissible interval of a numerically constrained field. */
interface RangeLimit {
  readonly value: number;
  readonly inclusive: boolean;
  readonly text: string;
}

/** Keeps the more restrictive of two limits on the same side of a range. */
function tighterLimit(
  current: RangeLimit | undefined,
  candidate: RangeLimit,
  side: 'lower' | 'upper'
): RangeLimit {
  if (!current) return candidate;
  if (candidate.value === current.value) {
    return candidate.inclusive ? current : candidate;
  }
  const candidateIsTighter =
    side === 'lower'
      ? candidate.value > current.value
      : candidate.value < current.value;
  return candidateIsTighter ? candidate : current;
}

export class PersonaType implements Type {
  readonly kind = 'persona' as const;

  constructor(
    readonly name: string,
    readonly intent: string,
    readonly skills: readonly string[],
    readonly constraints: readonly string[],
    readonly exprConstraints: readonly ConstraintExpression[],
    readonly parent?: PersonaType
  ) {}

  toString(): string {
    return `persona ${this.name}`;
  }

  equals(other: Type): boolean {
    return other instanceof PersonaType && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof PersonaType) {
      // Check if this extends other
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      let current: PersonaType | undefined = this;
      while (current) {
        if (current.name === other.name) return true;
        current = current.parent;
      }
    }
    return false;
  }
}

/**
 * Team type
 */
export class TeamType implements Type {
  readonly kind = 'team' as const;

  constructor(
    readonly name: string,
    readonly members: readonly PersonaType[],
    readonly primary?: PersonaType
  ) {}

  toString(): string {
    return `team ${this.name}`;
  }

  equals(other: Type): boolean {
    return other instanceof TeamType && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    return this.equals(other);
  }
}

/**
 * Workflow type
 */
export class WorkflowType implements Type {
  readonly kind = 'workflow' as const;

  constructor(
    readonly name: string,
    readonly inputType: Type,
    readonly outputType: Type
  ) {}

  toString(): string {
    return `workflow ${this.name}<${this.inputType.toString()}, ${this.outputType.toString()}>`;
  }

  equals(other: Type): boolean {
    return other instanceof WorkflowType && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof WorkflowType) {
      return (
        this.inputType.isAssignableTo(other.inputType) &&
        this.outputType.isAssignableTo(other.outputType)
      );
    }
    return false;
  }
}

/**
 * Skill type
 */
export class SkillType implements Type {
  readonly kind = 'skill' as const;

  constructor(
    readonly name: string,
    readonly items: readonly string[]
  ) {}

  toString(): string {
    return `skill ${this.name}`;
  }

  equals(other: Type): boolean {
    return other instanceof SkillType && other.name === this.name;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    return this.equals(other);
  }
}

/**
 * Special types
 */
export class AnyType implements Type {
  readonly kind = 'any' as const;
  toString(): string {
    return 'Any';
  }
  equals(other: Type): boolean {
    return other instanceof AnyType;
  }
  isAssignableTo(_other: Type): boolean {
    return true;
  }
}

export class UnknownType implements Type {
  readonly kind = 'unknown' as const;
  toString(): string {
    return 'Unknown';
  }
  equals(other: Type): boolean {
    return other instanceof UnknownType;
  }
  isAssignableTo(other: Type): boolean {
    return other instanceof AnyType || other instanceof UnknownType;
  }
}

export class NeverType implements Type {
  readonly kind = 'never' as const;
  toString(): string {
    return 'Never';
  }
  equals(other: Type): boolean {
    return other instanceof NeverType;
  }
  isAssignableTo(_other: Type): boolean {
    return true;
  }
}

export class VoidType implements Type {
  readonly kind = 'void' as const;
  toString(): string {
    return 'Void';
  }
  equals(other: Type): boolean {
    return other instanceof VoidType;
  }
  isAssignableTo(other: Type): boolean {
    return other instanceof VoidType || other instanceof AnyType;
  }
}

export class NullType implements Type {
  readonly kind = 'null' as const;
  toString(): string {
    return 'null';
  }
  equals(other: Type): boolean {
    return other instanceof NullType;
  }
  /**
   * `null` is a value of `Null`, `Any`, `Unknown`, and of a union that admits
   * it — `Option<T>` is one (ADR-072). Nothing else: a `String` is never null.
   */
  isAssignableTo(other: Type): boolean {
    if (
      other instanceof NullType ||
      other instanceof AnyType ||
      other instanceof UnknownType
    ) {
      return true;
    }
    if (other instanceof UnionType) {
      return other.members.some((member) => this.isAssignableTo(member));
    }
    if (other instanceof IntersectionType) {
      return other.members.every((member) => this.isAssignableTo(member));
    }
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE FIVE BUILT-IN GENERIC TYPES (ADR-072)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Each is defined by its expansion, so every check that reads a union, an
// object or an array reads it unchanged; the class keeps what was written,
// for a message and for the targets (D4).

/**
 * An `enum`: the union of its members' values, as a value written in the
 * file folds to (ADR-042), and its member **names**, which is what a run
 * carries on the wire (ADR-043 D7, F-U4) — so a condition can refuse a
 * string compared with it rather than a member.
 */
export class EnumType extends UnionType {
  constructor(
    readonly enumName: string,
    readonly names: readonly string[],
    values: readonly Type[]
  ) {
    super(values);
  }

  override toString(): string {
    return this.enumName;
  }
}

/** `Option<T>`: a `T`, or `null` — the only spelling of nullability. */
export class OptionType extends UnionType {
  constructor(readonly inner: Type) {
    super([inner, new NullType()]);
  }

  override toString(): string {
    return `Option<${this.inner.toString()}>`;
  }
}

/** `Result<T, E>`: `{ ok: true, value: T } | { ok: false, error: E }`. */
export class ResultType extends UnionType {
  constructor(
    readonly value: Type,
    readonly error: Type
  ) {
    const branch = (ok: boolean, field: string, type: Type): ObjectType =>
      new ObjectType(
        new Map<string, ObjectTypeMember>([
          [
            'ok',
            {
              name: 'ok',
              type: new LiteralType(ok, new PrimitiveType('Bool')),
              optional: false,
              readonly: false,
            },
          ],
          [field, { name: field, type, optional: false, readonly: false }],
        ])
      );
    super([branch(true, 'value', value), branch(false, 'error', error)]);
  }

  override toString(): string {
    return `Result<${this.value.toString()}, ${this.error.toString()}>`;
  }
}

/** The string literals a key type admits, or null when it admits any string. */
function stringKeysOf(key: Type): readonly string[] | null {
  // An enum key is its member names (ADR-043 D7, F-U4).
  if (key instanceof EnumType) return key.names;
  if (key instanceof LiteralType && typeof key.value === 'string') {
    return [key.value];
  }
  if (key instanceof UnionType && !(key instanceof OptionType)) {
    const keys: string[] = [];
    for (const member of key.members) {
      const own = stringKeysOf(member);
      if (own === null) return null;
      keys.push(...own);
    }
    return keys;
  }
  return null;
}

/**
 * `Map<K, V>`: an object whose every key is a `K` and every value a `V`. A
 * `String` key admits any key; literal keys are each optional, and
 * no other key is admitted.
 */
export class MapType extends ObjectType {
  constructor(
    readonly key: Type,
    readonly value: Type
  ) {
    const literals = stringKeysOf(key);
    const members = new Map<string, ObjectTypeMember>();
    for (const name of literals ?? []) {
      members.set(name, { name, type: value, optional: true, readonly: false });
    }
    super(members, literals === null ? { key, value } : undefined);
  }

  override toString(): string {
    return `Map<${this.key.toString()}, ${this.value.toString()}>`;
  }
}

/**
 * `Set<T>`: an `Array<T>` whose items are distinct. Assignable to
 * `Array<T>`, never the reverse: nothing proves an array's items distinct.
 */
export class SetType extends ArrayType {
  override toString(): string {
    return `Set<${this.elementType.toString()}>`;
  }
}

/** Type arguments each of the five takes; `Tuple` takes 2 to 16. */
const COLLECTION_ARITY = {
  Option: 1,
  Set: 1,
  Map: 2,
  Result: 2,
  Tuple: 2,
} as const;

/** The spelling a wrong arity is shown, as the fix. */
const COLLECTION_FORMS: Readonly<
  Record<keyof typeof COLLECTION_ARITY, string>
> = {
  Option: 'Write Option<T>: one type, which a value may be or be null instead',
  Set: 'Write Set<T>: one element type',
  Map: 'Write Map<K, V>: a key type and a value type',
  Result: 'Result<T, E> — the error type is written',
  Tuple: 'Write Tuple<A, B, …>: two to sixteen element types',
};

/**
 * A value written out as JSON — literals, `null`, lists and objects of them
 * — as the JSON it is; `ok: false` for anything else (a template, a call, a
 * reference), which is checked by its inferred type instead.
 */
function jsonOfLiteral(
  expr: AST.Expression,
  /**
   * The name an enum member written here stands for, or null: on the wire a
   * member is its name (ADR-043 D7, F-U4), as a run would carry it.
   */
  memberName: (expr: AST.MemberExpression) => string | null = () => null
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const no = { ok: false } as const;
  const json = (inner: AST.Expression) => jsonOfLiteral(inner, memberName);
  switch (expr.kind) {
    case 'MemberExpression': {
      const name = memberName(expr);
      return name === null ? no : { ok: true, value: name };
    }
    case 'StringLiteral':
    case 'NumberLiteral':
    case 'BooleanLiteral':
      return { ok: true, value: expr.value };
    case 'NullLiteral':
      return { ok: true, value: null };
    case 'ParenthesizedExpression':
      return json(expr.expression);
    case 'UnaryExpression':
      return expr.operator === '-' && expr.argument.kind === 'NumberLiteral'
        ? { ok: true, value: -expr.argument.value }
        : no;
    case 'ArrayExpression': {
      const items: unknown[] = [];
      for (const element of expr.elements) {
        if (element === null || element.kind === 'SpreadElement') return no;
        const item = json(element);
        if (!item.ok) return no;
        items.push(item.value);
      }
      return { ok: true, value: items };
    }
    case 'ObjectExpression': {
      const object: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >;
      for (const property of expr.properties) {
        if (property.kind !== 'ObjectKeyValueProperty') return no;
        const key =
          property.key.kind === 'Identifier'
            ? property.key.name
            : String(property.key.value);
        const field = json(property.value);
        if (!field.ok) return no;
        object[key] = field.value;
      }
      return { ok: true, value: object };
    }
    default:
      return no;
  }
}

/**
 * A type for a message: the name as written when one was (`Lang`, an enum),
 * followed by what it denotes when that differs — never only the expansion.
 */
function writtenType(node: AST.TypeNode, type: Type): string {
  const written = AST.typeToSource(node);
  if (node.kind !== 'TypeReference' || node.typeArguments.length > 0) {
    return written;
  }
  const denotes = type.toString();
  return denotes === written ? written : `${written} (${denotes})`;
}

/**
 * A value typed `String` — alone, or in a union such as `Option<String>` —
 * which may carry any text. Never `Any`/`Unknown`, nor an enum.
 */
function isStringTyped(type: Type): boolean {
  if (type instanceof PrimitiveType) return type.name === 'String';
  if (type instanceof UnionType && !(type instanceof EnumType)) {
    return type.members.some(
      (member) => member instanceof PrimitiveType && member.name === 'String'
    );
  }
  return false;
}

/** True when `null` is already a value of `type` (E_SEMANTIC_213). */
function admitsNull(type: Type): boolean {
  return new NullType().isAssignableTo(type);
}

/** `String`, string literals, or a type parameter bound to one. */
function isStringKeyType(type: Type): boolean {
  if (type instanceof PrimitiveType) return type.name === 'String';
  if (type instanceof TypeVariable) {
    return type.constraint !== undefined && isStringKeyType(type.constraint);
  }
  return stringKeysOf(type) !== null;
}

/**
 * A type whose values compare as JSON scalars: `String`, `Int`, `Bool`,
 * literals, enums and unions of those. `Float` is not — two floats equal
 * once printed may not be equal once read.
 */
function isComparableElementType(type: Type): boolean {
  if (type instanceof PrimitiveType) return type.name !== 'Float';
  if (type instanceof LiteralType) return true;
  if (type instanceof TypeVariable) {
    return (
      type.constraint !== undefined && isComparableElementType(type.constraint)
    );
  }
  if (type instanceof UnionType && !(type instanceof OptionType)) {
    return (
      !(type instanceof ResultType) &&
      type.members.every((member) => isComparableElementType(member))
    );
  }
  return false;
}

/** The types a type is written with, one level down. */
function childTypes(type: Type): readonly Type[] {
  if (type instanceof OptionType) return [type.inner];
  if (type instanceof ResultType) return [type.value, type.error];
  if (type instanceof MapType) return [type.key, type.value];
  if (type instanceof ArrayType) return [type.elementType];
  if (type instanceof TupleType) return type.elements;
  if (type instanceof UnionType || type instanceof IntersectionType) {
    return type.members;
  }
  if (type instanceof ObjectType) {
    return [...type.members.values()].map((member) => member.type);
  }
  return [];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              BUILT-IN TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export const BuiltinTypes = {
  String: new PrimitiveType('String'),
  Int: new PrimitiveType('Int'),
  Float: new PrimitiveType('Float'),
  Bool: new PrimitiveType('Bool'),
  Any: new AnyType(),
  Unknown: new UnknownType(),
  Never: new NeverType(),
  Void: new VoidType(),
  Null: new NullType(),
} as const;

/** `"a"` → `"a"` of String, `3` → of Int, `2.5` → of Float, `true` → of Bool. */
function literalTypeOf(value: AST.LiteralTypeValue): LiteralType {
  if (typeof value === 'string') {
    return new LiteralType(value, BuiltinTypes.String);
  }
  if (typeof value === 'boolean') {
    return new LiteralType(value, BuiltinTypes.Bool);
  }
  return new LiteralType(
    value,
    Number.isInteger(value) ? BuiltinTypes.Int : BuiltinTypes.Float
  );
}

function parameter(name: string, type: Type): FunctionParameter {
  return { name, type, optional: false, rest: false };
}

/**
 * The built-in functions of a runtime condition, with the signatures the
 * evaluator implements (`src/runtime/workflow/expression-evaluator.ts`).
 *
 * The signatures are what make a call checkable: `length` of anything but a
 * string or an array evaluates to 0 there, so `length(input.count) > 2` would
 * be a condition that is silently never true. The analyzer refuses it instead
 * (`E_TYPE_003`), and refuses a wrong argument count (`E_SEMANTIC_103`).
 */
const RUNTIME_CONDITION_SIGNATURES: ReadonlyMap<string, FunctionType> = new Map(
  [
    [
      'length',
      new FunctionType(
        [
          parameter(
            'value',
            UnionType.create([
              BuiltinTypes.String,
              new ArrayType(BuiltinTypes.Any),
            ])
          ),
        ],
        BuiltinTypes.Int
      ),
    ],
    [
      'isEmpty',
      new FunctionType(
        [parameter('value', BuiltinTypes.Any)],
        BuiltinTypes.Bool
      ),
    ],
    [
      'isNull',
      new FunctionType(
        [parameter('value', BuiltinTypes.Any)],
        BuiltinTypes.Bool
      ),
    ],
    [
      'isDefined',
      new FunctionType(
        [parameter('value', BuiltinTypes.Any)],
        BuiltinTypes.Bool
      ),
    ],
  ]
);

/** Built-in functions available in runtime conditions. */
const RUNTIME_CONDITION_FUNCTIONS: ReadonlySet<string> = new Set(
  RUNTIME_CONDITION_SIGNATURES.keys()
);

/**
 * Replaces the type parameters of a generic `type` alias by its arguments.
 *
 * Instantiation is structural: `Box<String>` becomes `{ value: String }`, the
 * type every consumer already understands, rather than a wrapper each would
 * have to unwrap. A variable with no binding is kept — it belongs to an
 * enclosing alias still being declared.
 */
function substituteTypeVariables(
  type: Type,
  bindings: ReadonlyMap<string, Type>
): Type {
  const substitute = (t: Type): Type => substituteTypeVariables(t, bindings);
  if (type instanceof TypeVariable) return bindings.get(type.name) ?? type;
  // The five keep their spelling through substitution (ADR-072 D4, D7).
  if (type instanceof OptionType) return new OptionType(substitute(type.inner));
  if (type instanceof ResultType) {
    return new ResultType(substitute(type.value), substitute(type.error));
  }
  if (type instanceof MapType) {
    return new MapType(substitute(type.key), substitute(type.value));
  }
  if (type instanceof SetType) return new SetType(substitute(type.elementType));
  if (type instanceof ArrayType) {
    return new ArrayType(substitute(type.elementType));
  }
  if (type instanceof TupleType) {
    return new TupleType(type.elements.map(substitute));
  }
  if (type instanceof UnionType) {
    return UnionType.create(type.members.map(substitute));
  }
  if (type instanceof IntersectionType) {
    return IntersectionType.create(type.members.map(substitute));
  }
  if (type instanceof ObjectType) {
    const members = new Map<string, ObjectTypeMember>();
    for (const [name, member] of type.members) {
      members.set(name, { ...member, type: substitute(member.type) });
    }
    const index = type.indexSignature;
    return new ObjectType(
      members,
      index && { key: substitute(index.key), value: substitute(index.value) }
    );
  }
  if (type instanceof FunctionType) {
    return new FunctionType(
      type.parameters.map((p) => ({ ...p, type: substitute(p.type) })),
      substitute(type.returnType),
      type.typeParameters
    );
  }
  return type;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES NAMESPACE
// ═══════════════════════════════════════════════════════════════════════════════

export const Types = {
  // Primitive types
  String: BuiltinTypes.String,
  Int: BuiltinTypes.Int,
  Float: BuiltinTypes.Float,
  Bool: BuiltinTypes.Bool,
  Any: BuiltinTypes.Any,
  Unknown: BuiltinTypes.Unknown,
  Never: BuiltinTypes.Never,
  Void: BuiltinTypes.Void,
  Null: BuiltinTypes.Null,

  // Factory methods
  array: (elementType: Type) => new ArrayType(elementType),
  tuple: (elements: Type[]) => new TupleType(elements),
  union: (members: Type[]) => new UnionType(members),
  intersection: (members: Type[]) => new IntersectionType(members),
  literal: (value: string | number | boolean) => {
    let baseType: PrimitiveType;
    if (typeof value === 'string') {
      baseType = Types.String;
    } else if (typeof value === 'boolean') {
      baseType = Types.Bool;
    } else if (Number.isInteger(value)) {
      baseType = Types.Int;
    } else {
      baseType = Types.Float;
    }
    return new LiteralType(value, baseType);
  },
  object: (members: ObjectType['members']) => new ObjectType(members),
  function: (params: FunctionType['parameters'], returnType: Type) =>
    new FunctionType(params, returnType),
  typeVariable: (name: string, constraint?: Type) =>
    new TypeVariable(name, constraint),
  persona: (
    name: string,
    intent: string,
    skills: string[],
    constraints: string[],
    exprConstraints: ConstraintExpression[] = []
  ) => new PersonaType(name, intent, skills, constraints, exprConstraints),
  team: (name: string, members: PersonaType[]) => new TeamType(name, members),
  workflow: (name: string, input: Type, output: Type) =>
    new WorkflowType(name, input, output),
  skill: (name: string, items: string[]) => new SkillType(name, items),
} as const;

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPE CHECKER
// ═══════════════════════════════════════════════════════════════════════════════

export class TypeChecker {
  /**
   * Check if two types are structurally equal
   */
  isEqual(a: Type, b: Type): boolean {
    return a.equals(b);
  }

  /**
   * Check if type 'a' is assignable to type 'b'
   */
  isAssignableTo(a: Type, b: Type): boolean {
    return a.isAssignableTo(b);
  }

  /**
   * Get the common type of two types (for type inference)
   */
  getCommonType(types: Type[]): Type {
    if (types.length === 0) return Types.Never;
    if (types.length === 1) return types[0];

    // If all types are equal, return that type
    const first = types[0];
    if (types.every((t) => t.equals(first))) return first;

    // Try to find a type that all others can be assigned to
    for (const candidate of types) {
      if (types.every((t) => t.isAssignableTo(candidate))) {
        return candidate;
      }
    }

    // For numeric types, prefer Float
    const allNumeric = types.every(
      (t) =>
        t instanceof PrimitiveType && (t.name === 'Int' || t.name === 'Float')
    );
    if (allNumeric) {
      return Types.Float;
    }

    // Otherwise create a union
    return UnionType.create(types);
  }

  /**
   * Widen a literal type to its base type
   */
  widenType(type: Type): Type {
    if (type instanceof LiteralType) {
      return type.baseType;
    }
    if (type instanceof SetType) {
      return new SetType(this.widenType(type.elementType));
    }
    if (type instanceof ArrayType) {
      return new ArrayType(this.widenType(type.elementType));
    }
    if (type instanceof TupleType) {
      return new TupleType(type.elements.map((e) => this.widenType(e)));
    }
    if (type instanceof UnionType) {
      const widened = type.members.map((m) => this.widenType(m));
      // Deduplicate
      const unique: Type[] = [];
      for (const t of widened) {
        if (!unique.some((u) => u.equals(t))) {
          unique.push(t);
        }
      }
      return unique.length === 1 ? unique[0] : new UnionType(unique);
    }
    return type;
  }
}

/** Widens a constant's literal type to what a reference to it has. */
const CONSTANT_TYPES = new TypeChecker();

// ═══════════════════════════════════════════════════════════════════════════════
//                              SYMBOL TABLE
// ═══════════════════════════════════════════════════════════════════════════════

export const SymbolKind = {
  Variable: 'variable',
  Function: 'function',
  Parameter: 'parameter',
  Type: 'type',
  Interface: 'interface',
  Enum: 'enum',
  Persona: 'persona',
  Team: 'team',
  Workflow: 'workflow',
  Skill: 'skill',
  Module: 'module',
  /** A `capability` declaration (ADR-013 D1): a shape, never an implementation. */
  Capability: 'capability',
  /** A `const` (ADR-042): a name for a value fixed at compile time. */
  Constant: 'constant',
} as const;

export type SymbolKind = (typeof SymbolKind)[keyof typeof SymbolKind];

const PATH_REACHABLE_KINDS: ReadonlySet<SymbolKind> = new Set([
  SymbolKind.Persona,
  SymbolKind.Interface,
  SymbolKind.Capability,
  SymbolKind.Module,
]);

export interface Symbol {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly type: Type;
  readonly declaration?: AST.ASTNode | null;
  readonly span?: Span;
  readonly scope?: Scope;
  readonly flags?: number;
  readonly exported?: boolean;
  readonly mutable?: boolean;
}

export class Scope {
  symbols = new Map<string, Symbol>();
  types = new Map<string, Type>();
  declaration?: AST.ASTNode;
  /**
   * The module path this scope opens — `['Review']` for `module Review` —
   * or null when it opens none (a file, a persona body). What a canonical
   * key is built from (ADR-041 D3).
   */
  modulePath: readonly string[] | null = null;

  constructor(
    public kind: string,
    public parent: Scope | null
  ) {}

  hasLocal(name: string): boolean {
    return this.symbols.has(name);
  }

  /**
   * A bare name walks the enclosing scopes; a path `Review::Critic` resolves
   * through the shared resolver (ADR-041 D4), visibility included. A path
   * that does not resolve is undefined here: the analyzer reports why
   * (E_SEMANTIC_137) where the path is written.
   */
  lookup(name: string): Symbol | undefined {
    if (name.includes('::')) return lookupReference(this, name);
    return this.symbols.get(name) || this.parent?.lookup(name);
  }

  /**
   * `binding` is true for a name an `import` binds: the declaration belongs
   * to the scope of the file that declared it, not to the importer's.
   */
  /**
   * Bumped by every definition here. A result derived from bare-name lookups
   * stays valid while every scope of the chain it was computed from keeps its
   * generation: a module or alias collected lazily during the check pass can
   * shadow an outer name.
   */
  generation = 0;

  /**
   * Bumped by every definition, in any scope, of a kind a path (`A::B`) can
   * reach a persona, an interface or a capability through.
   */
  static declarationGeneration = 0;

  define(symbol: Symbol, binding = false): void {
    this.generation++;
    if (PATH_REACHABLE_KINDS.has(symbol.kind)) Scope.declarationGeneration++;
    this.symbols.set(symbol.name, symbol);
    if (symbol.declaration && !binding) {
      DECLARED_IN.set(symbol.declaration, this);
    }
  }

  defineType(name: string, type: Type): void {
    this.types.set(name, type);
  }

  lookupType(name: string): Type | undefined {
    return this.types.get(name) || this.parent?.lookupType(name);
  }
}

export class SymbolTable {
  private currentScope: Scope;
  private globalScope: Scope;

  constructor() {
    // Create global scope
    this.globalScope = new Scope('Global', null);
    this.currentScope = this.globalScope;

    // Add built-in types to global scope
    this.globalScope.types.set('String', BuiltinTypes.String);
    this.globalScope.types.set('Int', BuiltinTypes.Int);
    this.globalScope.types.set('Float', BuiltinTypes.Float);
    this.globalScope.types.set('Bool', BuiltinTypes.Bool);
    this.globalScope.types.set('Any', BuiltinTypes.Any);
    this.globalScope.types.set('Unknown', BuiltinTypes.Unknown);
    this.globalScope.types.set('Never', BuiltinTypes.Never);
    this.globalScope.types.set('Void', BuiltinTypes.Void);
    this.globalScope.types.set('null', BuiltinTypes.Null);

    // Also add built-in types as symbols for convenience
    const builtInTypes = [
      { name: 'String', type: BuiltinTypes.String },
      { name: 'Int', type: BuiltinTypes.Int },
      { name: 'Float', type: BuiltinTypes.Float },
      { name: 'Bool', type: BuiltinTypes.Bool },
      { name: 'Any', type: BuiltinTypes.Any },
      { name: 'Unknown', type: BuiltinTypes.Unknown },
      { name: 'Never', type: BuiltinTypes.Never },
      { name: 'Void', type: BuiltinTypes.Void },
      { name: 'null', type: BuiltinTypes.Null },
    ];
    for (const { name, type } of builtInTypes) {
      this.globalScope.symbols.set(name, {
        name,
        kind: SymbolKind.Type,
        type,
        declaration: null,
        span: {
          start: { line: 0, column: 0, offset: 0 },
          end: { line: 0, column: 0, offset: 0 },
          source: '',
        },
        scope: this.globalScope,
      });
    }
  }

  getCurrentScope(): Scope {
    return this.currentScope;
  }

  getGlobalScope(): Scope {
    return this.globalScope;
  }

  enterScope(kind: string, declaration?: AST.ASTNode | null): Scope {
    const newScope = new Scope(kind, this.currentScope);
    if (declaration) {
      newScope.declaration = declaration;
    }
    this.currentScope = newScope;
    return newScope;
  }

  exitScope(): Scope {
    if (this.currentScope.parent) {
      this.currentScope = this.currentScope.parent;
    }
    return this.currentScope;
  }

  define(symbol: Symbol): void {
    this.currentScope.define(symbol);
  }

  defineType(name: string, type: Type): void {
    this.currentScope.types.set(name, type);
  }

  lookup(name: string): Symbol | undefined {
    return this.currentScope.lookup(name);
  }

  lookupType(name: string): Type | undefined {
    let scope: Scope | null = this.currentScope;
    while (scope) {
      const type = scope.types.get(name);
      if (type) return type;
      scope = scope.parent;
    }
    return undefined;
  }

  lookupLocal(name: string): Symbol | undefined {
    return this.currentScope.symbols.get(name);
  }

  has(name: string): boolean {
    return this.lookup(name) !== undefined;
  }

  hasLocal(name: string): boolean {
    return this.currentScope.symbols.has(name);
  }

  getAllSymbols(): Map<string, Symbol> {
    const all = new Map<string, Symbol>();
    let scope: Scope | null = this.currentScope;
    while (scope) {
      for (const [name, symbol] of scope.symbols) {
        if (!all.has(name)) {
          all.set(name, symbol);
        }
      }
      scope = scope.parent;
    }
    return all;
  }

  getExportedSymbols(): Symbol[] {
    return Array.from(this.globalScope.symbols.values()).filter(
      (s) => s.exported
    );
  }
}

/**
 * A reference a position keeps as one `Identifier` whose name is a path
 * (`route(Review::R)`), as the path it is: every segment spans the whole
 * reference, which is the only place the source gives.
 */
function asPath(identifier: AST.Identifier): AST.QualifiedIdentifier {
  return {
    kind: 'QualifiedIdentifier',
    parts: identifier.name
      .split('::')
      .map((name) => ({ kind: 'Identifier', name, span: identifier.span })),
    span: identifier.span,
  };
}

/** A span as a set key: where it starts and ends in its source. */
function spanKey(span: Span): string {
  const { start, end } = span;
  return `${start.line}:${start.column}:${start.offset}-${end.line}:${end.column}:${end.offset}`;
}

/**
 * The scope each declaration was defined in — across analyzers, so that an
 * imported declaration is resolved where its own file declared it.
 */
const DECLARED_IN = new WeakMap<object, Scope>();

/**
 * The `allowed-tools` each `skill X from "…"` read, across analyzers: an
 * importer composing it has no resolver for the declaring file's project.
 */
const SOURCED_SKILL_TOOLS = new WeakMap<
  AST.SkillDeclaration,
  readonly string[]
>();
/** The length of the text a `skill X from` read, for the prompt bound (ADR-066 D4). */
const SOURCED_SKILL_LENGTH = new WeakMap<AST.SkillDeclaration, number>();

/**
 * What an `on_demand` skill read from a SKILL.md may serve, in UTF-8 bytes
 * (its text and its listed files) and the files it lists: read off the
 * resolution, so a persona's worst case is known at compile time
 * (ADR-053 A3-R1 D6).
 */
const ON_DEMAND_SOURCED = new WeakMap<
  AST.SkillDeclaration,
  { readonly bytes: number; readonly files: number }
>();

/** The analyzer scope a declaration was defined in, if any. */
export function scopeOfDeclaration(declaration: object): Scope | undefined {
  return DECLARED_IN.get(declaration);
}

const DECLARATION_SCOPES = new WeakMap<Scope, DeclarationScope<Symbol>>();

/**
 * An analyzer scope as the shared resolver reads it (ADR-041 D4): its own
 * symbols, its parent, and — for a module symbol — the scope the module
 * opened, carried on the symbol so an imported module is entered in the file
 * that declared it. Cached per scope: `isWithin` compares scopes by identity.
 */
export function declarationScopeOf(scope: Scope): DeclarationScope<Symbol> {
  const known = DECLARATION_SCOPES.get(scope);
  if (known) return known;
  let path: readonly string[] = [];
  for (let s: Scope | null = scope; s !== null; s = s.parent) {
    if (s.modulePath !== null) {
      path = s.modulePath;
      break;
    }
  }
  const view: DeclarationScope<Symbol> = {
    parent: scope.parent === null ? null : declarationScopeOf(scope.parent),
    path,
    own: (name) => {
      const symbol = scope.symbols.get(name);
      if (!symbol) return undefined;
      return {
        name,
        declaration: symbol,
        exported: symbol.exported === true,
        module:
          symbol.kind === SymbolKind.Module && symbol.scope
            ? declarationScopeOf(symbol.scope)
            : null,
      };
    },
    names: () =>
      [...scope.symbols.values()]
        .filter((symbol) => symbol.declaration)
        .map((symbol) => symbol.name),
  };
  DECLARATION_SCOPES.set(scope, view);
  return view;
}

/**
 * The run key of a capability this analyzer — or the one that analysed the
 * file it was imported from — declared: the module path of the scope it was
 * defined in, then its implementation key. Null for one no analyzer defined.
 */
function analyzedRunKey(decl: AST.CapabilityDeclaration): string | null {
  const scope = scopeOfDeclaration(decl);
  return scope === undefined
    ? null
    : runKey(declarationScopeOf(scope).path, decl);
}

/** A skill's name under the modules that enclose it: `M::Careful`. */
function analyzedSkillPath(decl: AST.SkillDeclaration): string {
  const scope = scopeOfDeclaration(decl);
  const path = scope === undefined ? [] : declarationScopeOf(scope).path;
  return [...path, decl.id.name].join('::');
}

/** `Review::Critic` or an owned capability key, looked up from `scope`. */
function lookupReference(scope: Scope, name: string): Symbol | undefined {
  const resolved = resolveReference(declarationScopeOf(scope), name);
  return resolved.ok ? resolved.entry.declaration : undefined;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SEMANTIC ANALYZER
// ═══════════════════════════════════════════════════════════════════════════════

export interface AnalyzerOptions {
  /**
   * File path or identifier the program came from. Travels on every
   * diagnostic as `details.file`; it is never rendered here.
   */
  source?: string;
  strict?: boolean;
  /**
   * What this project implements, for the `fn` existence check (ADR-026 D5).
   *
   * Injected, so analysis stays a pure function of its input and a semantic
   * test needs no filesystem. **Absent means nothing is implemented**: a
   * `.pcl` that arrived from a registry or an HTTP body has no project around
   * it, and its `fn` declarations are refused rather than assumed fulfilled.
   */
  capabilityImplementations?: CapabilityImplementationResolver;
  /**
   * Resource resolver ids the embedding host will register at run time
   * (ADR-015 A17). The CLI registers none, so it passes none. With a project
   * resolver injected, an id that is neither built in, in the project, nor
   * listed here is refused (`E_SEMANTIC_108`); listed and also built in or in
   * the project is a collision (`E_SEMANTIC_109`).
   */
  hostResolverIds?: readonly string[];
  /**
   * The project's approval timeout (`pcl.json` → `approval.within`, ADR-031
   * D29), in milliseconds. `null`: the project is known and declares none, so
   * an approval with no timeout of its own is refused here (`E_SEMANTIC_117`).
   * **Absent: the project is unknown** (an HTTP body, a library call) and the
   * runtime refuses it at load instead — never a timeout PCL invents.
   */
  approvalDefaultWithinMs?: number | null;
  /**
   * Resolves an `import` to the file it names (ADR-037), already analysed.
   *
   * Injected like `capabilityImplementations`, and for the same reason.
   * **Absent means nothing can be imported**: a program with no file around
   * it — an HTTP body, a registry artefact — refuses its `import` rather than
   * binding names to nothing.
   */
  imports?: ImportResolver;
  /**
   * Reads the SKILL.md a `skill X from "…"` names (ADR-053 D3).
   *
   * Injected like `imports`, and for the same reason: analysis stays a pure
   * function of its input, and the host does the reading. **Absent means
   * nothing can be read**: a program with no project around it refuses the
   * reference (`E_SEMANTIC_165`) rather than composing an empty fragment.
   */
  skillSources?: SkillSourceResolver;
  /**
   * Reads the text a `const X from "./x.md"` names (ADR-066 D3). Injected
   * like `skillSources`; **absent means nothing can be read**, and every such
   * constant is refused (`E_SEMANTIC_186`) — a signed, published, installed
   * or checked artefact has no project to read it from.
   */
  textSources?: TextSourceResolver;
}

/** What a `const X from "…"` resolved to, as the host read it (ADR-066 D3). */
export interface ResolvedTextSource {
  /** The reference as written. */
  readonly specifier: string;
  /** The file read, relative to the project root, `/`-separated. */
  readonly file: string;
  /** The normalized text: UTF-8, no BOM, `\n` line endings. */
  readonly text: string;
  /** SHA-256 of `text`, hex. */
  readonly digest: string;
  /** Lines of relative Markdown links, which are not followed (D5). */
  readonly relativeLinkLines: readonly number[];
}

export type TextSourceResolution =
  | { readonly ok: true; readonly text: ResolvedTextSource }
  | {
      readonly ok: false;
      readonly code: ErrorCodeType;
      readonly message: string;
      readonly suggestion: string;
    };

/**
 * What a reference reads a project file as: `text` for `const X from "…"`
 * (ADR-066, `.md`/`.txt`), `table` for a pinned `table("…", sha256: "…")`
 * (ADR-067 D1, `.json`) — one channel, two forms, two sets of codes.
 */
export type TextReferenceKind = 'text' | 'table';

export interface TextSourceResolver {
  /**
   * The file `specifier` names, from the file being analysed, read `as`.
   * `from` is the file of the declaration that names it — what an analysis
   * of several files' declarations together keys a reading by (ADR-080 D6);
   * a reader bound to one file may ignore it.
   */
  resolve(
    specifier: string,
    as?: TextReferenceKind,
    from?: string
  ): TextSourceResolution;
}

/** What a `skill X from "…"` resolved to, as the host read it (ADR-053 D4). */
export interface ResolvedSkillSource {
  /** The reference as written. */
  readonly specifier: string;
  /**
   * The file read, relative to the project root, with `/` separators —
   * `stdlib/<category>/<name>/SKILL.md` for the standard library (ADR-053 A2).
   */
  readonly file: string;
  /** The frontmatter `name`. */
  readonly name: string;
  readonly description: string;
  /** The Markdown body, composed as the fragment's instructions. */
  readonly instructions: string;
  /** `allowed-tools`, as the fragment's tools (held to ADR-009 D5). */
  readonly tools: readonly string[];
  /**
   * What the SKILL.md declares that PCL carries and does not apply, one
   * sentence each — reported as `E_SEMANTIC_168` warnings.
   */
  readonly notApplied: readonly string[];
  /**
   * Tier 3 of an `on_demand` skill (ADR-053 A3): the files of its directory,
   * read and confined at load. Absent for a skill composed immediately.
   */
  readonly bundled?: readonly AST.BundledSkillFile[];
  /**
   * SHA-256 of the canonical text read (BOM removed, CRLF → LF): with
   * `provenance`, the identity two compositions of one skill share
   * (ADR-081 D9), and what `pcl explain` prints.
   */
  readonly digest: string;
  /**
   * What was read, as the skill a `skills: [ … ]` reference desugars to is
   * named (ADR-081 D3): `.claude/skills/x/SKILL.md`,
   * `stdlib/<category>/<name>`, `@org/package/name@1.2.0`. No identifier is
   * spelled so: it never collides with a declared name.
   */
  readonly provenance: string;
  /**
   * What the resolution found worth saying and not refusing — a project
   * skill hiding a standard library one (`E_SEMANTIC_224`). Reported as
   * warnings where the reference is written.
   */
  readonly warnings?: readonly {
    readonly code: ErrorCodeType;
    readonly message: string;
    readonly suggestion: string;
  }[];
}

export type SkillSourceResolution =
  | { readonly ok: true; readonly skill: ResolvedSkillSource }
  | {
      readonly ok: false;
      readonly code: ErrorCodeType;
      readonly message: string;
      readonly suggestion: string;
    };

export interface SkillSourceResolver {
  /**
   * The SKILL.md `specifier` names, from the file being analysed; with
   * `onDemand`, its directory's files too (ADR-053 A3 D5).
   */
  resolve(
    specifier: string,
    options?: {
      readonly onDemand?: boolean;
      /** The file of the declaration naming it (ADR-080 D6), as for texts. */
      readonly from?: string;
    }
  ): SkillSourceResolution;
}

/** A file an `import` resolved to, as its own analysis left it (ADR-037). */
export interface ImportedFile {
  /** How diagnostics name it — relative to the entry, as written. */
  readonly display: string;
  /** Its top-level symbols, imported ones included: what it may hand out. */
  readonly scope: Scope;
  /** The top-level names it exports (D5). */
  readonly exports: ReadonlySet<string>;
  /**
   * Every top-level symbol of the file **and** of everything it imports,
   * transitively, by name. Unambiguous, because a loaded program has one
   * namespace (D7). What a declaration from that file names is resolved here
   * (D6), never in the importer's scope.
   */
  readonly closure: ReadonlyMap<string, Symbol>;
  /** True when the file has errors of its own (D4). */
  readonly failed: boolean;
}

export type ImportResolution =
  | { readonly ok: true; readonly file: ImportedFile }
  | {
      readonly ok: false;
      readonly code: ErrorCodeType;
      readonly message: string;
      readonly suggestion: string;
    };

export interface ImportResolver {
  /** The file `specifier` names, from the file being analysed. */
  resolve(specifier: string): ImportResolution;
}

export interface AnalysisResult {
  symbols: SymbolTable;
  errors: PCLError[];
  warnings: PCLError[];
}

/** A literal whose type needs no scope: a sibling property may name it. */
function isLiteralNode(node: AST.Expression): boolean {
  return (
    node.kind === 'StringLiteral' ||
    node.kind === 'NumberLiteral' ||
    node.kind === 'BooleanLiteral' ||
    node.kind === 'NullLiteral'
  );
}

/**
 * Semantic Analyzer
 *
 * Performs:
 * - Symbol table building
 * - Type checking
 * - Reference resolution
 * - Scope management
 * - Refusal of the imperative surface the grammar parses (ADR-025 D2)
 */
/** Plain `key: value` entries of an object literal, keyed by name. */
/**
 * Persona declarations of one statement list, by name, for `extends` resolution.
 *
 * Only this list: a module's personas inherit within the module, because that
 * is the scope `extends` resolves against.
 */
/** Why an import specifier is not resolved (ADR-037 D1), or null. */
function importFormRefusal(
  spec: AST.ImportSpecifier
): { message: string; suggestion: string } | null {
  const one =
    'Write import { Name } from "./file.pcl" — one namespace is loaded, so a name is imported as itself';
  if (spec.kind === 'ImportDefaultSpecifier') {
    return {
      message: `A PCL file has no default export: 'import ${spec.local.name} from' imports nothing`,
      suggestion: one,
    };
  }
  if (spec.kind === 'ImportNamespaceSpecifier') {
    return {
      message: `'import * as ${spec.local.name}' is not resolved: a loaded program has one namespace`,
      suggestion: one,
    };
  }
  const named = spec as AST.ImportNamedSpecifier;
  if (named.typeOnly) {
    return {
      message: `'import type' has no meaning in PCL: an imported name is its declaration`,
      suggestion: one,
    };
  }
  if (named.imported.name !== named.local.name) {
    return {
      message: `'${named.imported.name} as ${named.local.name}' renames an import, and PCL has one namespace`,
      suggestion: `Import ${named.imported.name} under its own name, or rename the declaration in its file`,
    };
  }
  return null;
}

/** Why an `export` form is not resolved (ADR-037 D1), or null. */
function exportFormRefusal(
  decl: AST.ExportDeclaration
): { message: string; span: Span; suggestion: string } | null {
  if (decl.source) {
    return {
      message: `A re-export from "${decl.source.value}" is not resolved`,
      span: decl.span,
      suggestion:
        'Import the names here, then export { … } them, or let the files that need them import from the source file',
    };
  }
  if (decl.default) {
    return {
      message: 'A PCL file has no default export',
      span: decl.span,
      suggestion: 'Export the declaration by name: export persona P { … }',
    };
  }
  for (const spec of decl.specifiers) {
    if (spec.exported && spec.exported.name !== spec.local.name) {
      return {
        message: `'${spec.local.name} as ${spec.exported.name}' renames an export, and PCL has one namespace`,
        span: spec.span,
        suggestion: `Export ${spec.local.name} under its own name`,
      };
    }
  }
  return null;
}

/**
 * The `type` aliases a statement list declares, by name — the first of each,
 * so a duplicate is still reported where it stands (`E_SEMANTIC_104`).
 */
/** Every name a statement list declares, modules and exports included. */
function declaredNamesOf(statements: readonly AST.Statement[]): Set<string> {
  const names = new Set<string>();
  const walk = (list: readonly AST.Statement[]): void => {
    for (const statement of list) {
      if (statement.kind === 'ExportDeclaration') {
        const inner = (statement as AST.ExportDeclaration).declaration;
        if (inner) walk([inner]);
        continue;
      }
      if (statement.kind === 'ModuleDeclaration') {
        walk((statement as AST.ModuleDeclaration).body);
        continue;
      }
      const id = (statement as { readonly id?: unknown }).id;
      if (
        typeof id === 'object' &&
        id !== null &&
        (id as AST.ASTNode).kind === 'Identifier'
      ) {
        names.add((id as AST.Identifier).name);
      }
    }
  };
  walk(statements);
  return names;
}

/** The declarations of one statement list a reference may collect ahead. */
interface PendingDeclarations {
  readonly scope: Scope;
  readonly aliases: ReadonlyMap<string, AST.TypeDeclaration>;
  readonly modules: ReadonlyMap<string, AST.ModuleDeclaration>;
  readonly personas: ReadonlyMap<string, AST.PersonaDeclaration>;
}

/**
 * What a statement list declares, the first of each name per kind — a later
 * one is the duplicate its own collection reports. `export persona P` is P
 * (ADR-035): it is found exactly as an unexported one is.
 */
function indexDeclarations(
  scope: Scope,
  statements: readonly AST.Statement[]
): PendingDeclarations {
  const aliases = new Map<string, AST.TypeDeclaration>();
  const modules = new Map<string, AST.ModuleDeclaration>();
  const personas = new Map<string, AST.PersonaDeclaration>();
  const keep = <T extends { readonly id: AST.Identifier }>(
    index: Map<string, T>,
    decl: T
  ): void => {
    if (!index.has(decl.id.name)) index.set(decl.id.name, decl);
  };
  for (const statement of statements) {
    const stmt =
      statement.kind === 'ExportDeclaration'
        ? ((statement as AST.ExportDeclaration).declaration ?? statement)
        : statement;
    switch (stmt.kind) {
      case 'TypeDeclaration':
        keep(aliases, stmt as AST.TypeDeclaration);
        break;
      case 'ModuleDeclaration':
        keep(modules, stmt as AST.ModuleDeclaration);
        break;
      case 'PersonaDeclaration':
        keep(personas, stmt as AST.PersonaDeclaration);
        break;
    }
  }
  return { scope, aliases, modules, personas };
}

function objectFields(
  object: AST.ObjectExpression
): Map<string, AST.Expression> {
  const fields = new Map<string, AST.Expression>();
  for (const property of object.properties) {
    if (property.kind !== 'ObjectKeyValueProperty') continue;
    const key = property.key;
    const name =
      key.kind === 'Identifier'
        ? (key as AST.Identifier).name
        : key.kind === 'StringLiteral'
          ? (key as AST.StringLiteral).value
          : null;
    if (name !== null) fields.set(name, property.value);
  }
  return fields;
}

/**
 * Persona properties the runtime applies (`Runtime.load`), under both
 * spellings of the three that have two. Blocks — `skills`, `constraints`,
 * `tags` — are members, not properties, and are handled apart.
 */
const PERSONA_RUNTIME_PROPERTIES: ReadonlySet<string> = new Set([
  ...PERSONA_SETTING_PROPERTIES,
  ...Object.keys(PERSONA_PROPERTY_ALIASES),
]);

/** Persona properties `pcl registry create` publishes as artifact metadata. */
const PERSONA_REGISTRY_PROPERTIES: ReadonlySet<string> = new Set(
  PERSONA_PUBLISHED_PROPERTIES
);

/** A name some part of PCL reads, whatever the persona implements. */
function isPersonaVocabulary(name: string): boolean {
  return (
    PERSONA_RUNTIME_PROPERTIES.has(name) ||
    PERSONA_REGISTRY_PROPERTIES.has(name) ||
    isAralSection(name) ||
    isAralDiscriminator(name)
  );
}

/**
 * The words that open a persona's structural members, as the parser reads
 * them. Offered by the did-you-mean of `E_SEMANTIC_138`: a member written with
 * the wrong punctuation (`verify: …`, `skill: [...]`) is parsed as a property.
 */
const PERSONA_MEMBER_KEYWORDS: readonly string[] = [
  'skills',
  'constraints',
  'tags',
  'verify',
  'on_violation',
  'on_stream',
  'capabilities',
  'providers',
  'access',
  'approval',
  'memory',
  'share',
  'retrieval',
  'cache',
  'risk',
];

/** The applied spelling of each ADR-020 session setting, as a fix. */
const PERSONA_SESSION_SETTING_FORMS: Readonly<
  Record<'memory' | 'share' | 'retrieval' | 'cache', string>
> = {
  retrieval:
    'Write a block: retrieval { source: searchDocs  limit: 5 } — it reads source (a declared capability), limit and timeout (ADR-066)',
  memory:
    'Write a block: memory { see: session  dedupe: exact } — it reads see, exclude, dedupe, prioritize, compress, threads, store and manage',
  share:
    'Write a block: share { publish: [incidents]  receive: [incidents] } — it reads publish, receive, limit and retain',
  cache: 'Write the call: cache: exact(ttl: 10m) — a ttl from 1s to 24h',
};

/** Each `TEAM_CLAUSES` entry by the node the parser builds for it. */
const TEAM_CLAUSE_OF_KIND: Readonly<
  Partial<Record<string, (typeof TEAM_CLAUSES)[number]>>
> = {
  TeamMembersDeclaration: 'members',
  TeamPrimaryDeclaration: 'primary',
  TeamMergeDeclaration: 'merge',
  TeamQuorumDeclaration: 'quorum',
  TeamConflictDeclaration: 'conflict',
  TeamDelegateDeclaration: 'delegate',
  TeamWeightsDeclaration: 'weights',
  // `weights: table(…)` is the same clause (ADR-067 D5): the two together
  // are `weights` declared twice.
  TeamWeightsTableDeclaration: 'weights',
  TeamTopicDeclaration: 'topic',
  TeamTimeoutDeclaration: 'timeout',
  TeamRetryDeclaration: 'retry',
};

/**
 * The merge modes under which `TeamInstance.mergeResponses` never consults the
 * declared `conflict:` order, each with what the mode does instead — the text
 * of the `E_SEMANTIC_081` error. Read from the runtime, not assumed:
 * `preferByConflict`/`resolveConflict` are called by `primary`, `majority`,
 * `weighted`, `vote`, `dissent`, `compare` and `roundrobin`, and by none of
 * these. `primary:` itself is read by `mergePrimary` alone, so it is inert
 * under every mode but `primary`. `tests/semantic/inert-lead-clauses.test.ts`
 * holds this table against the runtime's behaviour, mode by mode.
 */
const MERGE_WITHOUT_CONFLICT_ORDER: ReadonlyMap<string, string> = new Map([
  ['consensus', 'combines every answer into one, with no winner to pick'],
  ['append', 'concatenates every answer, with no winner to pick'],
  [
    'debate',
    'presents every position, ordered by members:, never by conflict:',
  ],
  ['chain', 'returns the last link of the chain, run in members: order'],
  [
    'random',
    'draws the winner from the answers themselves, keyed by the round',
  ],
  [
    'custom',
    'hands the answers to the strategy, which is never given the conflict order',
  ],
]);

/**
 * The binding the unbound-constraint warning (`E_SEMANTIC_014`) proposes, built
 * from a contract this persona declares **and the rule its verifier decides** —
 * a sentence bound to a contract whose verifier cannot decide it would be the
 * manufactured guarantee ADR-005 refuses. The two reference verifiers have a
 * known rule; a host verifier's rule is named by its id, never invented.
 */
function constraintBindingExample(
  contracts: ReadonlyMap<string, AST.PersonaVerifyBinding>
): string {
  const entries = [...contracts.entries()];
  const boundTo = (verifier: string): string | undefined =>
    entries.find(([, binding]) => binding.verifier.value === verifier)?.[0];

  const secrets = boundTo('output.no-secrets');
  if (secrets !== undefined) return `"Never reveal a credential" -> ${secrets}`;
  const tools = boundTo('output.tool-allowlist');
  if (tools !== undefined)
    return `"Announce no tool outside the allowlist" -> ${tools}`;
  const first = entries[0];
  if (first !== undefined)
    return `"<the rule '${first[1].verifier.value}' decides>" -> ${first[0]}`;
  return `"Never reveal a credential" -> secrets, with verify { secrets: "output.no-secrets" }`;
}

/**
 * True when a team or workflow body declares at least one retry — the only
 * condition under which `@onRetry` can fire (ADR-050 D2.6). An invalid count
 * already has its own `E_SEMANTIC_019`; only a count of 1 or more counts here.
 */
function declaresRetry(members: readonly AST.ASTNode[]): boolean {
  return members.some((member) => {
    if (
      member.kind !== 'TeamRetryDeclaration' &&
      member.kind !== 'WorkflowRetryDeclaration'
    ) {
      return false;
    }
    const { config } = member as
      | AST.TeamRetryDeclaration
      | AST.WorkflowRetryDeclaration;
    const count = config.kind === 'NumberLiteral' ? config : config.count;
    return count.value >= 1;
  });
}

const TEAM_RETRY_NEAR_MISS =
  "retry: 2 — retries of one member before the quorum; providers { retries } is the persona's provider chain, and a workflow's retry: replays the whole step";

/** Team property spellings older documents taught, and the clause each meant. */
/**
 * The fix for an unknown merge mode (`E_SEMANTIC_007`). The vocabulary is
 * lower-case, and `merge: Consensus` is the likeliest mistake: when the
 * lower-case form is a mode, it is named (ADR-076 D3).
 */
function unknownMergeModeFix(given: string): string {
  const lowered = given.toLowerCase();
  return (MERGE_MODES as readonly string[]).includes(lowered)
    ? `Modes are lower-case: \`merge: ${lowered}\``
    : `Write one of: ${MERGE_MODES.join(', ')}`;
}

/**
 * Router fields the older documentation taught (ADR-076 D2), refused with
 * why a router cannot read them: it decides before any model call.
 */
const ROUTER_FIELD_NEAR_MISSES: ReadonlySet<string> = new Set([
  'condition',
  'confidence_threshold',
]);

/** A value's nature, in words — never the value (ADR-076 C5). */
const ROUTER_NATURE_WORDS: Readonly<Record<AST.RouterValueNature, string>> = {
  number: 'a number',
  boolean: 'a boolean',
  null: 'null',
  mapping: 'a mapping',
  list: 'a nested list',
  expression: 'an expression',
};

const TEAM_PROPERTY_NEAR_MISSES: Readonly<Record<string, string>> = {
  personas: 'members: [A, B]',
  member: 'members: [A, B]',
  coordinator: 'primary: A',
  lead: 'primary: A',
  mergeMode: 'merge: debate',
  merge_mode: 'merge: debate',
  strategy: 'merge: debate',
  weights: 'a block: weights { A: 0.6  B: 0.4 }',
  conflictOrder: 'conflict: A > B',
  delegates: 'a block: delegate { subject: Member }',
  rounds: 'merge: debate(rounds: 3)',
  config: 'each setting as its own clause at the top of the team body',
  // ADR-050 D2.4: the three levels of retry are easy to confuse.
  retries: TEAM_RETRY_NEAR_MISS,
  max_retries: TEAM_RETRY_NEAR_MISS,
  retry_count: TEAM_RETRY_NEAR_MISS,
};

/**
 * Each `SKILL_MEMBERS` entry by the node the parser builds for it, but
 * `description` (a property) and `constraints { }`, which may repeat.
 */
const SKILL_MEMBER_OF_KIND: Readonly<
  Partial<Record<string, (typeof SKILL_MEMBERS)[number]>>
> = {
  SkillInstructionsDeclaration: 'instructions',
  SkillItemsDeclaration: 'items',
  SkillCategoryDeclaration: 'category',
  SkillToolsDeclaration: 'tools',
  SkillDependenciesDeclaration: 'dependencies',
  SkillExamplesDeclaration: 'examples',
  PersonaVerifyDeclaration: 'verify',
};

/** Skill property names that are metadata a SKILL.md carries and a `.pcl` skill does not. */
/** Frontmatter keys that change how Claude Code runs a skill, and that PCL does not apply. */
const FRONTMATTER_NOT_APPLIED = [
  'model',
  'context',
  'agent',
  'conflicts',
  'extra',
] as const;

const SKILL_MD_ONLY_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'version',
  'author',
  'license',
  'compatibility',
  'complexity',
  'conflicts',
  'metadata',
  'model',
  'context',
  'agent',
  'hooks',
]);

/**
 * Tool names of the capabilities a persona grants, inherited ones included —
 * what `approval { }`, `access { }` and hooks name (ADR-040).
 */
function effectiveCapabilityNames(effective: EffectivePersona): string[] {
  return effective.capabilities.map((capability) => capability.tool);
}

/**
 * The effective persona's property for the setting `name`, under either
 * spelling, with the ancestor that declared it (null for the persona's own).
 */
function effectivePropertyEntry(
  effective: EffectivePersona,
  name: string
): {
  readonly property: AST.PropertyDeclaration;
  readonly from: string | null;
} | null {
  for (const entry of effective.members) {
    if (entry.member.kind !== 'PropertyDeclaration') continue;
    const property = entry.member as AST.PropertyDeclaration;
    if (canonicalPersonaProperty(property.name.name) === name) {
      return { property, from: entry.from };
    }
  }
  return null;
}

/**
 * A persona's own property declaration under any of `names`, or null — under
 * either spelling of a setting that has two (ADR-048 D1).
 */
function personaProperty(
  decl: AST.PersonaDeclaration,
  names: readonly string[]
): AST.PropertyDeclaration | null {
  for (const member of decl.body.members) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const property = member as AST.PropertyDeclaration;
    const name = property.name.name;
    if (names.includes(name) || names.includes(canonicalPersonaProperty(name)))
      return property;
  }
  return null;
}

/**
 * The words that open a workflow's structural members, as the parser reads
 * them (`parseWorkflowMember`). Offered by the did-you-mean of
 * `E_SEMANTIC_105`, because a member written with the wrong punctuation is
 * parsed as a property.
 */
const WORKFLOW_MEMBER_KEYWORDS: readonly string[] = [
  'input',
  'output',
  'steps',
  'timeout',
  'retry',
  'fallback',
  'when',
  'gates',
  'request',
  'on_failure',
];

/**
 * Refused forms whose node the AST's types no longer admit (ADR-039): the
 * parser drops them, so only an AST built by hand carries one, and no pass
 * after the refusal may read it.
 */
const UNTYPED_FORMS: ReadonlySet<RefusedFormKind> = new Set([
  'nested-persona',
  'persona-literal',
  'skill-reference',
]);

/** Why each team-only merge mode cannot merge workflow step outputs. */
const STEP_MERGE_REFUSAL: Partial<Record<string, string>> = {
  primary:
    'it keeps the primary member’s answer, and a parallel block has no primary',
  majority:
    'it keeps the most confident answer, and a step output carries no confidence',
  weighted: 'it weighs members, and a step output has no weight',
  dissent: 'it needs a declared conflict order to choose the lead answer',
  roundrobin: 'it rotates by request count, which a step does not have',
  chain: 'a chain is sequential — write A -> B',
  debate: 'a debate is rounds of exchange — write A <->(N) B',
};

/** The three request fields a router reads (ADR-018 D2, ADR-019 D1). */
const REQUEST_FIELDS: ReadonlySet<string> = new Set([
  'topic',
  'tags',
  'priority',
]);

/** `priority: high`, `topic: "billing"`, `tags: ["a"]` — as a reader wrote it. */
function requestFieldSource(entry: AST.WorkflowRequestField): string {
  const quoted = (value: string) =>
    entry.field.name === 'priority' ? value : JSON.stringify(value);
  const values = entry.values.map((v) => quoted(v.value));
  return `${entry.field.name}: ${entry.list ? `[${values.join(', ')}]` : values.join(', ')}`;
}

/**
 * Names a workflow expression invokes **directly**: a persona reference (and,
 * for a qualified one, each segment, since `A :: B` between bare names lexes
 * as `A::B`), or a `::` operand written as a bare name.
 */
function stepNamesOf(expr: AST.WorkflowExpression): string[] {
  if (expr.kind === 'WorkflowPersonaRef') {
    const ref = expr.ref.ref;
    if (ref.type === 'id') return [ref.id.name];
    if (ref.type === 'spawn') return [ref.persona.name];
    const parts = ref.path.parts.map((part) => part.name);
    return [parts.join('::'), ...parts];
  }
  if (expr.kind === 'WorkflowComposeExpr') {
    return expr.workflows.flatMap((operand) =>
      operand.kind === 'Identifier' ? [operand.name] : []
    );
  }
  return [];
}

/**
 * A rule's constraints, normalised: `null` means "does not constrain it".
 *
 * The runtime requires **every** predicate of a rule, a field written twice
 * included. For `topic` and `priority` two predicates are one: the values
 * both accept, an intersection. For `tags` they are not — "one of `x`" and
 * "one of `y`" is no single list — so each predicate is kept as its own
 * clause, and the rule needs one tag from each.
 */
interface RouterRuleShape {
  readonly topic: ReadonlySet<string> | null;
  readonly priority: ReadonlySet<string> | null;
  readonly tags: readonly ReadonlySet<string>[] | null;
}

/**
 * True when every request `b` matches, `a` matches too — so `b` is dead.
 *
 * Within a field, a list means *any of* for all three (ADR-018 D3 as amended):
 * `topic` and `priority` hold **one** value that must be one of those listed,
 * and `tags` is a **set** that must carry **at least one** of those listed.
 *
 * Per single-valued field, `a` subsumes `b` when `a` does not constrain the
 * field at all, or when every value `b` accepts is one `a` accepts.
 *
 * For tags, each of `a`'s clauses must be implied by `b`: some clause of `b`
 * is a subset of it. That is exact. If it holds, a request matching `b`
 * carries a tag of that clause, which is a tag of `a`'s. If no clause of `b`
 * fits inside `a`'s clause, picking from each of `b`'s clauses a tag outside
 * it gives a request `b` matches and `a` does not. With one clause each, it
 * reads: a rule listing **more** tags matches more requests.
 */
function subsumesRouterRule(a: RouterRuleShape, b: RouterRuleShape): boolean {
  const subset = (
    narrow: ReadonlySet<string>,
    wide: ReadonlySet<string>
  ): boolean => {
    for (const value of narrow) if (!wide.has(value)) return false;
    return true;
  };

  const anyOf = (
    wide: ReadonlySet<string> | null,
    narrow: ReadonlySet<string> | null
  ): boolean => {
    if (wide === null) return true;
    if (narrow === null) return false;
    return subset(narrow, wide);
  };

  const tagClauses = (
    wide: readonly ReadonlySet<string>[] | null,
    narrow: readonly ReadonlySet<string>[] | null
  ): boolean => {
    if (wide === null) return true;
    if (narrow === null) return false;
    return wide.every((clause) =>
      narrow.some((candidate) => subset(candidate, clause))
    );
  };

  return (
    anyOf(a.topic, b.topic) &&
    anyOf(a.priority, b.priority) &&
    tagClauses(a.tags, b.tags)
  );
}

/** What one descendant contributes to an ancestor's `access { }` check. */
interface DescendantGrant {
  readonly persona: AST.PersonaDeclaration;
  readonly capabilities: readonly AST.CapabilityDeclaration[];
  readonly subject: boolean;
}

export class SemanticAnalyzer {
  private symbolTable: SymbolTable;
  private globalScope: Scope;
  private currentScope: Scope;
  private errors: PCLError[] = [];
  private warnings: PCLError[] = [];
  /** Findings already reported, so one finding is never pushed twice. */
  private readonly reported = new Set<string>();
  /**
   * Each module's scope, kept from collection for the check pass. A module was
   * collected in its own scope and then never checked at all: a team inside
   * one named a member nobody declared and passed (ADR-035).
   */
  private readonly moduleScopes = new Map<AST.ModuleDeclaration, Scope>();
  /**
   * Spans of references already refused for their path (E_SEMANTIC_137):
   * the position that wrote one would otherwise report the same name again
   * as unknown, under its own code — one mistake, two diagnostics.
   */
  private readonly refusedPathSpans = new Set<string>();
  /**
   * Spans of value sites the named-value fold refused (ADR-042): the site
   * stays as written, and no later position reports it again.
   */
  private readonly refusedValueSpans = new Set<string>();
  /** Spans of imperative constructs already refused (ADR-025 D2). */
  private readonly imperativeSpans = new Set<string>();
  /** The fold of this program's named values, for E_SEMANTIC_064 and notes. */
  private namedValues: NamedValueAnalysis | null = null;
  /** Constants read by a descendant's re-fold (`resolveEffectivePersona`). */
  private readonly constantsRead = new Set<AST.ConstDeclaration>();
  /** Parameters some persona's identity text or bound argument reads (ADR-043). */
  private readonly paramsRead = new Set<AST.ParamDeclaration>();
  /** Every persona's own parameters, for E_SEMANTIC_064. */
  private readonly ownParams: {
    readonly persona: AST.PersonaDeclaration;
    readonly param: AST.ParamDeclaration;
  }[] = [];
  /** Every persona's own slots, for E_SEMANTIC_064 (ADR-044). */
  private readonly ownSlots: {
    readonly persona: AST.PersonaDeclaration;
    readonly slot: AST.SlotDeclaration;
  }[] = [];
  /** Each persona's first slot, own or inherited: a template (ADR-044). */
  private readonly templateSlots = new WeakMap<
    AST.PersonaDeclaration,
    EffectiveSlot | null
  >();
  /** The enums the analysed file declares itself, for a span in this file. */
  private localEnums: ReadonlySet<AST.EnumDeclaration> = new Set();
  /**
   * What each workflow's `input:` — or, asked for, its `output:` — denotes
   * for the run's check (ADR-043 D7): the reader the runtime loads with.
   */
  private workflowInput: (
    workflow: AST.WorkflowDeclaration,
    member?: 'input' | 'output'
  ) => InputTypeReading | null = () => null;
  /** A type as written, read as the input type a value is checked against. */
  private inputTypeOf: (
    type: AST.TypeNode,
    owner: object
  ) => InputTypeReading | null = () => null;
  /** The personas the analysed file exports (E_SEMANTIC_064 spares them). */
  private exportedPersonas: ReadonlySet<AST.PersonaDeclaration> = new Set();
  /**
   * Values whose bare words are held to ADR-042 D3 once every position has
   * spoken (`refuseFreeWordSites`): a position's own refusal is the more
   * precise one, and a property refused as unknown is not refused twice.
   */
  private readonly freeWordSites: {
    readonly value: AST.Expression;
    readonly key: string;
    readonly property: AST.PropertyDeclaration;
  }[] = [];
  /** Properties refused by name (E_SEMANTIC_105, 138): their value is moot. */
  private readonly unknownProperties = new WeakSet<AST.PropertyDeclaration>();
  private readonly source: string; // Source file path
  private readonly strict: boolean;
  /** What this project implements, for `fn` (ADR-026 D5). Never read twice. */
  private readonly capabilityImplementations?: CapabilityImplementationResolver;
  /** Resolver ids a host promises to register (ADR-015 A17). */
  private readonly hostResolverIds: readonly string[];
  private readonly approvalDefaultWithinMs: number | null | undefined;

  /** Names the file's `import`s bind, resolved or not (see checkPropertyTypes). */
  private importedNames: ReadonlySet<string> = new Set();
  /** The scope a runtime condition is written in, for its enum references. */
  private conditionOuterScope: Scope | null = null;
  /** True while declarations are collected: not every module is named yet. */
  private collecting = false;
  /** `Review::Channel.Email` met while collecting (ADR-041 A5). */
  private readonly deferredValuePaths: {
    readonly expr: AST.MemberExpression;
    readonly path: AST.QualifiedIdentifier;
    readonly scope: Scope;
    readonly inCondition: boolean;
  }[] = [];

  /**
   * Personas already collected in this pass, so one collected ahead of its
   * statement is collected once. Marked before its parent is resolved: an
   * inheritance cycle meets a marked, undefined persona and stops there.
   */
  private readonly collectedPersonas = new WeakSet<AST.PersonaDeclaration>();

  /**
   * What `access { }` governs below each ancestor, built once per scope and
   * symbol generation: rebuilding it for every persona made analysis
   * quadratic in the number of personas.
   */
  private descendantIndex: {
    scope: Scope;
    stamp: readonly number[];
    byAncestor: Map<string, DescendantGrant[]>;
  } | null = null;

  /** Resolves `import` (ADR-037); absent, every import is refused. */
  private readonly imports?: ImportResolver;
  /** Reads `skill X from "…"` (ADR-053); absent, every one is refused. */
  private readonly skillSources?: SkillSourceResolver;
  private readonly textSources?: TextSourceResolver;
  /**
   * The closures of the files imported, merged: one namespace (ADR-037 D7),
   * so a name means one declaration. Consulted only by `followingLookup`.
   */
  private readonly foreignClosure = new Map<string, Symbol>();
  /** Capability fields the alias resolution already refused, reported once. */
  private readonly reportedShapeFields = new Set<AST.CapabilityField>();
  /**
   * Every name the analysed program declares, at any depth, whatever its
   * order: a shape field naming one that is not a field type is "not carried"
   * (E_SEMANTIC_043), one naming nothing is an unknown type (E_TYPE_002).
   */
  private declaredNames: ReadonlySet<string> = new Set();
  /** Declarations that came in through an `import`. */
  private readonly foreignDeclarations = new WeakSet<AST.ASTNode>();
  /** `import`s collected before `fn` is rewritten (ADR-040 phase 1). */
  private readonly collectedImports = new WeakSet<AST.ImportDeclaration>();
  /** The rewritten program's own declarations, for its interfaces' `fn`s. */
  private programLookups: CapabilityLookups | null = null;

  /**
   * The type parameters of each generic `type` alias, in declaration order.
   * The alias's symbol carries its body with those parameters free; a
   * reference instantiates it (`instantiateGenericAlias`).
   */
  /**
   * The declarations of each statement list being collected — the file's,
   * then a module's — innermost last, with the scope each is declared in.
   *
   * A declaration may name one written further down (`type A = B` before
   * `type B = String`, `team T { members: [P] }` before `persona P`): line
   * order is not a rule anyone can predict, so a reference to a name not yet
   * collected collects it first, in its own scope (ADR-009, ADR-010 D3).
   * `aliasesBeingResolved` is the chain of aliases whose bodies are being
   * resolved; meeting one of them again is a cycle (`E_SEMANTIC_107`), which
   * is how resolution terminates instead of recursing.
   */
  private pendingDeclarations: PendingDeclarations[] = [];
  private readonly collectedAliases = new WeakSet<AST.TypeDeclaration>();
  private readonly aliasesBeingResolved: AST.TypeDeclaration[] = [];
  /** Enums collected ahead of the statements that may name them. */
  private readonly collectedEnums = new WeakSet<AST.EnumDeclaration>();

  private readonly genericAliasParameters = new WeakMap<
    AST.TypeDeclaration,
    readonly TypeVariable[]
  >();

  constructor(options: AnalyzerOptions = {}) {
    this.source = options.source ?? '<anonymous>';
    this.strict = options.strict ?? false;
    this.capabilityImplementations = options.capabilityImplementations;
    this.hostResolverIds = options.hostResolverIds ?? [];
    this.approvalDefaultWithinMs = options.approvalDefaultWithinMs;
    this.imports = options.imports;
    this.skillSources = options.skillSources;
    this.textSources = options.textSources;
    this.symbolTable = new SymbolTable();
    this.globalScope = this.symbolTable.getGlobalScope();
    this.currentScope = this.globalScope;
  }

  /**
   * Analyze a program
   */
  analyze(written: AST.Program): Result<AnalysisResult, PCLError[]> {
    // `const X from "./x.md"` receives its text before anything reads a
    // value (ADR-066 D1): every check below sees the text as a literal, so a
    // file can pass nothing a literal written in its place would not.
    // A `skills { }` item spelled like a path is composed as the skill it
    // names (ADR-053 A2), so every check below holds it to what a declared
    // `skill X from` + `requires(X)` is held to; one nothing reads is said.
    const program = this.composeSkillPaths(this.readTextSources(written));
    // ADR-066 Q1: a secret written in a literal would be sent to the provider.
    // Scanned as written — before files are read and values folded — so the
    // text of a file (checked by its loader) and a constant read in several
    // places are each reported once.
    this.refuseSecretsInLiterals(written);

    // Imports before anything else: whether a persona's `fn` overrides depends
    // on what it inherits, and an imported parent or interface is part of that
    // (ADR-040 phase 1, ADR-037 D6).
    for (const statement of program.statements) {
      if (statement.kind !== 'ImportDeclaration') continue;
      const declaration = statement as AST.ImportDeclaration;
      this.collectImport(declaration);
      this.collectedImports.add(declaration);
    }

    // Zeroth pass: `fn` becomes a capability, once, for every consumer
    // (ADR-026 D2). Everything after this line sees capabilities only, which
    // is why no collection or checking branch knows the `fn` spelling.
    const desugared = this.desugarFunctions(program);

    // The imperative surface is refused before anything reads it, so no
    // later pass infers a type for — or cascades a diagnostic out of — code
    // nothing will run (ADR-025 D2).
    this.refuseImperativeSurface(desugared);
    this.refuseInertModifiers(program.statements);
    if (this.refuseInertForms(program)) {
      // A node the AST's types no longer admit: every later pass trusts those
      // types, so analysis stops at the refusal rather than crash past it.
      return Ok({
        symbols: this.symbolTable,
        errors: this.errors,
        warnings: this.warnings,
      });
    }

    // Named values are folded before anything reads a value (ADR-042 D3):
    // every check below sees the literal a constant or a template names, so
    // a constant can pass nothing a literal written in its place would not.
    const folded = this.foldNamedValues(desugared);
    this.localEnums = collectEnums(folded.statements);
    this.exportedPersonas = collectExportedPersonas(folded.statements);

    // First pass: collect declarations
    this.collecting = true;
    try {
      this.collectDeclarations(folded);
    } finally {
      this.collecting = false;
    }

    // Every path is resolved where it is written, before any position
    // reports on the name it designates (ADR-041 D3).
    this.checkPathReferences(folded);
    this.typeDeferredValuePaths();

    // Second pass: resolve types and check
    this.checkProgram(folded);

    // Third pass: workflow composition cycles, over the edges every
    // workflow's steps recorded in the second pass. A cycle of teams needs a
    // team member that is a team, refused where it is written (E_SEMANTIC_232).
    this.detectWorkflowCompositionCycles();

    // Last: a bare word no position took, and a constant nothing read, once
    // every position has spoken and every persona's re-fold is known.
    this.refuseFreeWordSites();
    this.refuseUnreadConstants();
    this.refuseUnreadParams();
    this.refuseUnreadSlots();

    // Always return Ok with errors and warnings arrays
    // The caller can decide whether to treat errors as fatal
    return Ok({
      symbols: this.symbolTable,
      errors: this.errors,
      warnings: this.warnings,
    });
  }

  /**
   * Rewrites `fn` into capabilities and reports what could not be rewritten.
   *
   * The rewrite itself lives in `src/compose/capability-desugar.ts`, shared
   * with the runtime and the targets (ADR-026 D2); this method only turns its
   * findings into diagnostics, so deduplication, origin and suggestions stay
   * where every other diagnostic gets them.
   */
  private desugarFunctions(program: AST.Program): AST.Program {
    const { program: desugared, problems } = desugarCapabilities(
      program,
      this.capabilityImplementations,
      this.desugarLookups(program),
      (name, from) => this.importedTypeAlias(name, from)
    );
    for (const problem of problems) this.reportFnProblem(problem);
    this.programLookups = lookupsFromProgram(desugared);
    this.declaredNames = declaredNamesOf(desugared.statements);
    const reader = inputTypeReader(desugared.statements, (name, from) =>
      this.importedTypeAlias(name, from)
    );
    this.workflowInput = reader.workflow;
    this.inputTypeOf = reader.node;
    return desugared;
  }

  /**
   * An imported `type` or `enum`, for a capability shape that names one: read
   * in this file's scope for a field or a local alias, in the imported file's
   * closure for an imported alias's own body — never a name its file hides
   * (ADR-037 D6).
   */
  private importedTypeAlias(
    name: string,
    from: AST.TypeDeclaration | null
  ): AST.TypeDeclaration | AST.EnumDeclaration | null {
    const symbol = this.lookupFrom(from, name);
    const declaration = symbol?.declaration;
    if (!declaration || !this.foreignDeclarations.has(declaration)) return null;
    return declaration.kind === 'TypeDeclaration' ||
      declaration.kind === 'EnumDeclaration'
      ? (declaration as AST.TypeDeclaration | AST.EnumDeclaration)
      : null;
  }

  /**
   * What phase 1 of ADR-040 sees while `fn` is rewritten: the file's own
   * declarations as written, and what its `import`s bring in — an imported
   * parent or interface is part of what a persona inherits, so an override of
   * one is keyed as an override (ADR-037 D6).
   */
  private desugarLookups(program: AST.Program): CapabilityLookups {
    const local = lookupsFromProgram(program);
    const bound = <T extends AST.ASTNode>(
      name: string,
      from: AST.ASTNode,
      kind: string
    ): T | null => {
      const symbol = this.lookupFrom(from, name);
      const declaration = symbol?.declaration;
      return declaration?.kind === kind ? (declaration as T) : null;
    };
    const foreign = (from: AST.ASTNode): boolean => this.isForeign(from);
    return {
      persona: (name, from) =>
        (foreign(from) ? null : local.persona(name, from)) ??
        bound<AST.PersonaDeclaration>(name, from, 'PersonaDeclaration'),
      interface: (name, from) =>
        (foreign(from) ? null : local.interface(name, from)) ??
        bound<AST.InterfaceDeclaration>(name, from, 'InterfaceDeclaration'),
      interfaceCapabilities: (decl) => this.interfaceCapabilitiesOf(decl),
      capability: (key, from) =>
        (foreign(from) ? null : local.capability(key, from)) ??
        bound<AST.CapabilityDeclaration>(key, from, 'CapabilityDeclaration'),
      capabilityKey: (decl) =>
        local.capabilityKey(decl) ?? analyzedRunKey(decl),
      skillKey: (written, from) => this.requiredSkillKey(written, from),
    };
  }

  /**
   * The lookups `resolveEffectivePersona` is given once the program is
   * collected: every name resolves in the scope it is written in, an imported
   * declaration's names in its own file's closure (ADR-037 D6).
   */
  private inheritanceLookups(): CapabilityLookups {
    return {
      persona: (name, from) => this.lookupPersonaDeclaration(name, from),
      interface: (name, from) => this.lookupInterfaceDeclaration(name, from),
      interfaceCapabilities: (decl) => this.interfaceCapabilitiesOf(decl),
      capability: (key, from) => {
        const symbol = this.lookupFrom(from, key);
        const declaration = symbol?.declaration;
        return declaration?.kind === 'CapabilityDeclaration'
          ? (declaration as AST.CapabilityDeclaration)
          : null;
      },
      capabilityKey: analyzedRunKey,
      skillKey: (written, from) => this.requiredSkillKey(written, from),
    };
  }

  /**
   * An interface's `fn`s, once desugared: this program's from the rewritten
   * program, an imported interface's from the closure it came with.
   */
  private interfaceCapabilitiesOf(
    decl: AST.InterfaceDeclaration
  ): readonly AST.CapabilityDeclaration[] {
    if (!this.foreignDeclarations.has(decl)) {
      return this.programLookups?.interfaceCapabilities(decl) ?? [];
    }
    const found: AST.CapabilityDeclaration[] = [];
    for (const symbol of this.foreignClosure.values()) {
      if (symbol.declaration?.kind !== 'CapabilityDeclaration') continue;
      const capability = symbol.declaration as AST.CapabilityDeclaration;
      const origin = capability.origin;
      if (origin.kind === 'interface' && origin.name.name === decl.id.name) {
        found.push(capability);
      }
    }
    return found;
  }

  /** The interface `name` designates, as `from` names it (ADR-037 D6). */
  private lookupInterfaceDeclaration(
    name: string,
    from: AST.PersonaDeclaration | AST.InterfaceDeclaration
  ): AST.InterfaceDeclaration | null {
    const symbol = this.lookupFrom(from, name);
    if (symbol?.kind !== 'interface') return null;
    const declaration = symbol.declaration;
    return declaration?.kind === 'InterfaceDeclaration'
      ? (declaration as AST.InterfaceDeclaration)
      : null;
  }

  /**
   * `override` where nothing is redefined (`E_SEMANTIC_133`): the fix depends
   * on where the `fn` is written, and for a persona on what it does inherit.
   */
  private reportOverrideWithoutInherited(
    problem: Extract<FnProblem, { kind: 'override-without-inherited' }>,
    where: (key: string) => string
  ): void {
    const { name, owner } = problem;
    if (owner.kind === 'persona') {
      const inherits =
        problem.inherited.length > 0
          ? `; it inherits ${problem.inherited.map((tool) => `'${tool}'`).join(', ')}`
          : '; it inherits no capability at all';
      this.error(
        `'${name}' in ${owner.name} is marked override, and ${owner.name} inherits no '${name}' to redefine${inherits}`,
        problem.span,
        ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
        `If '${name}' redefines an inherited capability, correct the name or add the \`extends\` / \`implements\` that provides it; if it is a new capability of ${owner.name}, remove 'override' — its implementation is then ${where(name)}`
      );
      return;
    }
    if (owner.kind === 'interface') {
      this.error(
        `'${name}' in interface ${owner.name} is marked override, and an interface fn never redefines: it provides ${owner.name}::${name} to every implementer`,
        problem.span,
        ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
        `Remove 'override'. A redefinition is written in a persona, as its own fn of the inherited name; two interfaces providing one tool conflict on the implementer (E_SEMANTIC_129)`
      );
      return;
    }
    this.error(
      `'${name}' is marked override, and a top-level fn inherits nothing to redefine`,
      problem.span,
      ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
      `Remove 'override': a top-level fn declares a capability. A redefinition is a persona's own fn of a name it inherits from its parent or an interface`
    );
  }

  /**
   * An alias in a capability shape that does not resolve to a field type.
   *
   * One resolution serves both spellings; the code follows the spelling the
   * author wrote — `E_SEMANTIC_065` for a `fn` signature, `E_SEMANTIC_043`
   * for an `input { }` / `output { }` block — and the field is remembered so
   * the shape check does not refuse it a second time.
   */
  private reportAliasProblem(
    problem: Extract<
      FnProblem,
      { kind: 'type-cycle' | 'alias-outside-vocabulary' }
    >
  ): void {
    if (problem.field) this.reportedShapeFields.add(problem.field);
    const code =
      problem.spelling === 'fn'
        ? ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE
        : ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE;
    const where =
      problem.spelling === 'fn' || problem.field === null
        ? `"${problem.name}"`
        : `Capability "${problem.name}" field "${problem.field.name.name}"`;
    // `l.tag.color`: the exact place in a nested shape, from the field.
    const nested =
      problem.path.length === 0 || problem.field === null
        ? null
        : pathSource([problem.field.name.name, ...problem.path]);
    const at = nested === null ? '' : ` at "${nested}"`;

    if (problem.kind === 'type-cycle') {
      this.error(
        `${where} names type "${problem.alias}"${at}, which refers to itself`,
        problem.span,
        code,
        'A shape is a JSON schema of fixed depth, so an alias cycle has no expansion — a recursive shape such as type Node = { next: Node } included'
      );
      return;
    }
    if (problem.generic !== null) {
      this.error(
        `${where} names "${problem.alias}"${at}, which is ${problem.resolved}: "${problem.generic}" is a generic type, and a tool schema has no type parameters`,
        problem.span,
        code,
        `Declare the shape without parameters — type ${problem.generic}Of = { … } with the concrete field types — and name that ${problem.spelling === 'fn' ? 'in the signature' : 'in the field'}`
      );
      return;
    }
    // The alias is named as the author wrote it; when it stands for a shape,
    // the refused part inside it is named by its full path.
    this.error(
      nested === null
        ? `${where} names "${problem.alias}", which is ${problem.resolved} — a type a tool schema cannot carry`
        : `${where} names "${problem.alias}", and "${nested}" is ${problem.resolved} — a type a tool schema cannot carry`,
      problem.span,
      code,
      CARRIED_VOCABULARY_HINT
    );
  }

  /** One `fn` refusal, with the declarative form that replaces it. */
  private reportFnProblem(problem: FnProblem): void {
    // A key's segments are folders: `Searchable::search` is implemented by
    // capabilities/Searchable/search.ts (ADR-040).
    const where = (key: string): string => {
      const path = key.split('::').join('/');
      return (
        `${CAPABILITY_IMPLEMENTATION_DIR}/${path}.ts` +
        ` (or .js, .mjs, or ${CAPABILITY_IMPLEMENTATION_DIR}/${path}.cap.json for another language)`
      );
    };

    switch (problem.kind) {
      case 'body':
        this.error(
          `"${problem.name}" declares a body, and a PCL file carries no code`,
          problem.span,
          ErrorCode.SEMANTIC_FN_CARRIES_A_BODY,
          `Keep the signature and move the body to ${where(problem.key)}: a \`fn\` declares what the host runs, and the runtime validates its arguments and its result`
        );
        return;
      case 'modifier':
        this.error(
          `"${problem.name}" carries ${problem.modifier}, which a signature cannot`,
          problem.span,
          ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
          'A capability invocation is asynchronous by construction: remove it, and the signature means the same thing'
        );
        return;
      case 'override-without-inherited':
        this.reportOverrideWithoutInherited(problem, where);
        return;
      case 'missing-return-type':
        this.error(
          `"${problem.name}" declares no return type`,
          problem.span,
          ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
          'Add `-> { field: Type, … }`: without it the result the host returns is validated against nothing, and an unchecked result reaches the prompt as whatever came back'
        );
        return;
      case 'return-type-not-a-shape':
        this.error(
          `"${problem.name}" returns ${problem.described}, which is not a shape`,
          problem.span,
          ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
          'A capability result is validated field by field, so it is a shape: write `-> { field: Type, … }`, or name a `type` that is one'
        );
        return;
      case 'parameter-not-a-field': {
        const reason = {
          pattern: 'a destructured parameter has no field name',
          rest: 'a rest parameter has no fixed fields',
          default:
            'a default value has no meaning: the model produces the arguments',
          untyped: 'an untyped parameter cannot be validated',
        }[problem.reason];
        this.error(
          `"${problem.name}" has a parameter that cannot become a field — ${reason}`,
          problem.span,
          ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
          `Write each argument as \`name: Type\`, with \`?\` for an optional one. ${CARRIED_VOCABULARY_HINT}`
        );
        return;
      }
      case 'type-cycle':
      case 'alias-outside-vocabulary':
        this.reportAliasProblem(problem);
        return;
      case 'field-not-carried':
        this.refuseUncarriedField(problem.name, problem.field);
        return;
      case 'collision':
        this.error(
          `"${problem.name}" is declared twice`,
          problem.span,
          ErrorCode.SEMANTIC_FN_CAPABILITY_COLLISION,
          'One name carries one signature. Two spellings of one name would need a precedence rule, and a silent precedence is a decision nobody wrote'
        );
        return;
      case 'ambiguous-implementation':
        this.error(
          `"${problem.name}" is implemented ${problem.paths.length} times: ${problem.paths.join(', ')}`,
          problem.span,
          ErrorCode.SEMANTIC_FN_CAPABILITY_COLLISION,
          'Keep one file per capability — `pcl run` refuses to load either while both exist. Choosing between them by a precedence rule would make which code runs depend on a convention nobody reads'
        );
        return;
      case 'unresolvable-implementation':
        this.error(
          `"${problem.name}" cannot be looked up in this project: ${problem.reason}`,
          problem.span,
          ErrorCode.SEMANTIC_CAPABILITY_IMPLEMENTATION_UNRESOLVABLE,
          '`pcl run` refuses this lookup at load. Rename the capability to an identifier that is not a Windows device name (CON, PRN, AUX, NUL, COM1…, LPT1…), or replace the link with a file inside the implementation folder'
        );
        return;
      case 'no-implementation': {
        const owned =
          problem.owner === null
            ? ''
            : problem.owner.kind === 'interface'
              ? ` — interface ${problem.owner.name} declares it, so its implementation is ${where(problem.key)}`
              : ` — '${problem.name}' in ${problem.owner.name} overrides the '${problem.name}' it inherits, so its implementation is ${where(problem.key)}`;
        const stale =
          problem.stale.length > 0
            ? `; ${problem.stale.join(', ')} implements a different capability, the bare '${problem.name}'`
            : '';
        this.error(
          `"${problem.key}" has no implementation in this project${owned}${stale}`,
          problem.span,
          ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION,
          problem.candidates.length > 0
            ? `Create one of: ${problem.candidates.join(', ')}. A \`fn\` promises a file in this project, so a signature with nothing behind it is refused here rather than at load`
            : `Create ${where(problem.key)} in a project — the folder holding a pcl.json (a .pcl/ folder alone is not one). Checking from outside a project finds nothing, which is why a \`.pcl\` that declares a \`fn\` is verified inside its project`
        );
        return;
      }
    }
  }

  /**
   * Refuses every imperative construct the grammar parsed (ADR-025 D2).
   *
   * The search lives in `imperative-surface.ts`; this method only turns its
   * findings into diagnostics. Each names the construct, why nothing consumes
   * it, and the declarative form that says what the author meant.
   */
  private refuseImperativeSurface(program: AST.Program): void {
    for (const refusal of findImperativeConstructs(program)) {
      this.error(
        imperativeRefusalText(refusal),
        refusal.span,
        ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
        refusal.replacement
      );
      // Reported once: a persona setting whose value is the refused construct
      // (`model: xs[0]`) does not refuse it again as a value it would not
      // apply (E_SEMANTIC_021, E_SEMANTIC_161) — `checkRuntimePersonaProperty`.
      this.imperativeSpans.add(spanKey(refusal.span));
    }
  }

  /**
   * Refuses the five forms ADR-039 removed: a decorator (`E_SEMANTIC_124`), a
   * type parameter or argument outside a `type` alias (`125`), a nested
   * persona (`126`), `#Name` (`127`) and `skills { @lib::x }` (`128`).
   *
   * The parser already refuses the last three and drops them; they are
   * searched here too because `analyze()` also takes an AST nobody parsed.
   * The search is the one `Runtime.load` and the targets run, so the three
   * consumers cannot disagree on what is refused. Walks the program as
   * written, before `fn` is rewritten, so a span is what the author typed.
   */
  private refuseInertForms(program: AST.Program): boolean {
    let untyped = false;
    for (const form of findRefusedForms(program)) {
      this.error(form.message, form.span, form.code, form.suggestion);
      untyped ||= UNTYPED_FORMS.has(form.kind);
    }
    return untyped;
  }

  /**
   * Refuses a declaration modifier nothing applies (`E_SEMANTIC_106`).
   *
   * Visibility is `export` (ADR-035); `pub` is its older spelling, and marks
   * a symbol exported. `priv` fed only the module-visibility pass that never
   * fired and is gone, so it promised a privacy nothing enforced — and
   * leaving `export` out is already how a declaration is private. `mut`,
   * `static`, `abstract`, `final` and `async` were accepted on a persona or a
   * team and read by nothing. A `fn` refuses its own modifiers as a
   * signature problem (`E_SEMANTIC_065`); only `priv` is reported here for it.
   *
   * Walks the program as written, before `fn` is rewritten, so the span is
   * the modifier the author typed.
   */
  private refuseInertModifiers(statements: readonly AST.Statement[]): void {
    for (const statement of statements) {
      if (statement.kind === 'ExportDeclaration') {
        const inner = (statement as AST.ExportDeclaration).declaration;
        if (inner) this.refuseInertModifiers([inner]);
        continue;
      }
      if (statement.kind === 'ModuleDeclaration') {
        this.refuseInertModifiers((statement as AST.ModuleDeclaration).body);
        continue;
      }
      this.refuseModifiersOn(statement);
    }
  }

  /**
   * One declaration's modifiers, and those of its body's members: a persona,
   * team or skill property, a persona `fn`. Members were
   * not walked, so `priv mut counter: Int = 0` in a persona analyzed clean.
   */
  private refuseModifiersOn(node: AST.ASTNode, inPersona = false): void {
    const body = (node as { body?: { members?: readonly AST.ASTNode[] } }).body;
    for (const member of body?.members ?? []) {
      this.refuseModifiersOn(member, node.kind === 'PersonaDeclaration');
    }

    if (!('modifiers' in node)) return;
    if (node.kind === 'ConstDeclaration') {
      this.refuseConstantModifiers(node as AST.ConstDeclaration, inPersona);
      return;
    }
    const isFn =
      node.kind === 'FunctionDeclaration' || node.kind === 'MethodDeclaration';
    const what = node.kind.replace(/Declaration$/, '').toLowerCase();
    for (const modifier of node.modifiers as readonly AST.Modifier[]) {
      if (modifier.type === 'pub') continue;
      if (modifier.type === 'priv') {
        this.error(
          `'priv' is not a PCL visibility: a declaration is private unless it is exported`,
          modifier.span,
          ErrorCode.SEMANTIC_MODIFIER_REFUSED,
          "Remove 'priv'. Write `export` on what another file may use (ADR-035), and nothing on the rest"
        );
        continue;
      }
      if (isFn) continue;
      this.error(
        `'${modifier.type}' has no meaning on a ${what}: nothing reads it`,
        modifier.span,
        ErrorCode.SEMANTIC_MODIFIER_REFUSED,
        modifier.type === 'override'
          ? `Remove 'override': it marks only a fn that redefines an inherited one (ADR-040), and nothing reads it on a ${what}`
          : `Remove '${modifier.type}'`
      );
    }
  }

  /**
   * A constant's modifiers (ADR-042 D2, D4): `override` marks a persona
   * constant that redefines an inherited one, `pub` exports a file or module
   * constant; each means nothing in the other place, and every other
   * modifier means nothing on a constant.
   */
  private refuseConstantModifiers(
    decl: AST.ConstDeclaration,
    inPersona: boolean
  ): void {
    for (const modifier of decl.modifiers) {
      if (modifier.type === (inPersona ? 'override' : 'pub')) continue;
      const fix =
        modifier.type === 'override'
          ? `Remove 'override': it marks a persona constant that redefines one the persona inherits, and a file or module constant redefines nothing`
          : modifier.type === 'pub'
            ? `Remove 'pub': a persona constant is a parameter of the persona, read in its body and redefined by its descendants — it is never exported`
            : `Remove '${modifier.type}': a constant is never reassigned, so nothing reads it`;
      this.error(
        `'${modifier.type}' has no meaning on ${inPersona ? 'a persona constant' : 'a constant'}`,
        modifier.span,
        ErrorCode.SEMANTIC_MODIFIER_REFUSED,
        fix
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                       Persona parameters (ADR-043)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * A persona's parameters, on its effective persona: every bound argument
   * names a parameter of its enum (E_SEMANTIC_153), the variants stay within
   * their bound (E_SEMANTIC_151), and each variant's identity texts are held
   * to every check a literal there is held to (D6).
   */
  private checkParams(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    for (const param of effective.params) {
      // A parameter refused where it is declared (its enum) is not reported
      // again as unread: nothing could read it.
      if (param.from === null && param.enumDeclaration !== null) {
        this.ownParams.push({ persona: decl, param: param.declaration });
      }
    }
    const space = classifyParams(effective);
    for (const entry of space.open) {
      if (entry.class !== 'unread')
        this.paramsRead.add(entry.param.declaration);
    }
    this.checkBoundArguments(effective);
    if (space.identity.length === 0) return;

    const breach = variantLimitBreach(decl, this.inheritanceLookups(), space);
    if (breach !== null) {
      this.error(
        breach.kind === 'count'
          ? `Persona ${decl.id.name} has ${breach.count} variants — ${breach.product} = ${breach.count} — beyond the bound of ${PERSONA_VARIANT_LIMITS.maxVariants}`
          : `The variants of persona ${decl.id.name} fold to ${breach.size} characters of identity text in total, beyond the bound of ${PERSONA_VARIANT_LIMITS.maxTotalFoldedLength}`,
        decl.id.span,
        ErrorCode.SEMANTIC_PERSONA_VARIANT_LIMIT,
        breach.kind === 'count'
          ? 'Every variant is a prompt and an instance, built at load: fix a parameter in a descendant (const p = E.Member), split the persona, or read a parameter only as a capability argument, which creates no variant'
          : 'Shorten the identity texts or the enum values they read, or fix a parameter in a descendant: every variant is built at load'
      );
      return;
    }
    this.checkVariants(decl, space);
  }

  /** E_SEMANTIC_153 for a bound capability argument that cannot be bound. */
  private checkBoundArguments(effective: EffectivePersona): void {
    for (const problem of boundArgumentProblems(effective)) {
      // A persona naming a capability it does not declare itself is told at
      // its own grant; one declaring it, at the binding.
      const at =
        problem.kind === 'unknown-parameter' &&
        problem.owner !== effective.name &&
        problem.reference !== null
          ? problem.reference.span
          : problem.bound.span;
      this.error(
        problem.message,
        at,
        problem.kind === 'slot'
          ? ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY
          : ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
        problem.suggestion
      );
    }
  }

  /**
   * Each variant's identity texts, checked as the literal each folds to
   * would be (D6). A refusal is reported at the enum member that causes it —
   * `Style.Loud makes the tone of Reviewer[style=Loud] "loud": …` — once.
   */
  private checkVariants(
    decl: AST.PersonaDeclaration,
    space: PersonaParamSpace
  ): void {
    const lookups = this.inheritanceLookups();
    const reported = new Set<string>();
    for (const binding of variantBindings(space)) {
      const variant = resolveEffectivePersona(decl, lookups, binding);
      for (const entry of variant.members) {
        if (entry.member.kind !== 'PropertyDeclaration') continue;
        const property = entry.member as AST.PropertyDeclaration;
        if (!isIdentityProperty(property.name.name)) continue;
        const params = paramsReadBy(property);
        if (params.length === 0) continue;
        const errors = this.errors.length;
        const warnings = this.warnings.length;
        this.checkRuntimePersonaProperty(property);
        const found = [
          ...this.errors.splice(errors).map((d) => ({ d, error: true })),
          ...this.warnings.splice(warnings).map((d) => ({ d, error: false })),
        ];
        for (const { d, error } of found) {
          for (const param of params) {
            const moved = this.atVariantMember(
              decl,
              space,
              binding,
              property,
              param,
              d
            );
            if (moved === null) continue;
            const key = `${d.code}|${moved.span ? spanKeyOf(moved.span) : ''}|${property.name.name}`;
            if (reported.has(key)) continue;
            reported.add(key);
            (error ? this.errors : this.warnings).push(moved);
          }
        }
      }
    }
  }

  /** A variant's diagnostic, moved to the member of `param` it was run with. */
  private atVariantMember(
    decl: AST.PersonaDeclaration,
    space: PersonaParamSpace,
    binding: ReadonlyMap<string, string>,
    property: AST.PropertyDeclaration,
    param: AST.ParamDeclaration,
    found: PCLError
  ): PCLError | null {
    const effective = space.identity.find(
      (entry) => entry.param.name === param.id.name
    )?.param;
    const memberName = binding.get(param.id.name);
    if (effective?.enumDeclaration == null || memberName === undefined) {
      return null;
    }
    const member = effective.enumDeclaration.members.find(
      (candidate) => candidate.name.name === memberName
    );
    const span =
      member !== undefined && this.localEnums.has(effective.enumDeclaration)
        ? member.name.span
        : param.id.span;
    const shown = (() => {
      if (property.initializer === null) return '';
      try {
        return ` ${expressionToSource(property.initializer)}`;
      } catch {
        // A value with no source spelling is described by the message alone.
        return '';
      }
    })();
    return createError(
      found.code as ErrorCodeType,
      `${effective.enumKey}.${memberName} makes the ${property.name.name} of ${instanceKey(decl.id.name, space, binding)}${shown}: ${found.message}`,
      { span, details: found.details }
    );
  }

  /**
   * `E_SEMANTIC_064` for a parameter nothing reads: no identity text and no
   * bound argument of its persona, nor of a persona extending it in this
   * program. A parameter of an exported persona is never reported — a
   * descendant in another file may read it.
   */
  private refuseUnreadParams(): void {
    for (const { persona, param } of this.ownParams) {
      if (
        this.paramsRead.has(param) ||
        this.namedValues?.usedParams.has(param) === true ||
        this.exportedPersonas.has(persona)
      ) {
        continue;
      }
      this.error(
        `Parameter '${persona.id.name}.${param.id.name}' is never read: no identity text (${identitySitesText()}) and no bound capability argument of ${persona.id.name}, nor of a persona that extends it, reads it`,
        param.id.span,
        ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER,
        `Read it — intent: \`… \${${param.id.name}} …\` or fn f(x: E = ${param.id.name}) — or remove it`
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                       Template slots (ADR-044)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * A persona's slots, on its effective persona: a slot in a `critical`
   * persona is refused (E_SEMANTIC_158, D10) — that level signs the exact
   * prompt, and a host value is not in the signed file — and its own slots
   * are kept for E_SEMANTIC_064.
   */
  private checkSlots(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    for (const slot of effective.slots) {
      if (slot.from === null) {
        this.ownSlots.push({ persona: decl, slot: slot.declaration });
      }
    }
    if (effective.slots.length === 0 || effective.risk?.level !== 'critical') {
      return;
    }
    const own = effective.slots.filter((slot) => slot.from === null);
    const sites =
      own.length > 0
        ? own.map((slot) => ({
            span: slot.declaration.id.span,
            what: `slot '${slot.name}'`,
          }))
        : [
            {
              span: decl.extends?.span ?? decl.id.span,
              what: `slot '${effective.slots[0]!.name}', inherited from ${effective.slots[0]!.from ?? decl.id.name}`,
            },
          ];
    for (const site of sites) {
      this.error(
        `Persona ${decl.id.name} runs at risk level critical and declares ${site.what}: a critical persona's prompt is the one its signed file states, and a host value is not in the file`,
        site.span,
        ErrorCode.SEMANTIC_SLOT_IN_CRITICAL,
        "Write the value into the intent: a critical persona's prompt must be in the signed file — one persona per customer, each signed. A template runs at most at risk high"
      );
    }
  }

  /**
   * `E_SEMANTIC_064` for a slot nothing reads (ADR-044 D2): no intent of its
   * persona, nor of a persona extending it in this program, reads it. A slot
   * of an exported persona is never reported — a descendant elsewhere may.
   */
  private refuseUnreadSlots(): void {
    for (const { persona, slot } of this.ownSlots) {
      if (
        this.namedValues?.usedSlots.has(slot) === true ||
        this.exportedPersonas.has(persona)
      ) {
        continue;
      }
      this.error(
        `Slot '${persona.id.name}.${slot.id.name}' is never read: no intent of ${persona.id.name}, nor of a persona that extends it, reads it`,
        slot.id.span,
        ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER,
        `Read it — intent: \`… \${${slot.id.name}} …\` — or remove it: every agent would have to give a value nothing uses`
      );
    }
  }

  /** The first slot of a persona, own or inherited — a template — or null. */
  private templateSlot(
    declaration: AST.PersonaDeclaration
  ): EffectiveSlot | null {
    if (this.templateSlots.has(declaration)) {
      return this.templateSlots.get(declaration)!;
    }
    const slot =
      resolveEffectivePersona(declaration, this.inheritanceLookups())
        .slots[0] ?? null;
    this.templateSlots.set(declaration, slot);
    return slot;
  }

  /**
   * E_SEMANTIC_157 when `declaration` is a template named where the file
   * designates an agent (ADR-044 D2): the host creates agents from a
   * template at run time, and the file cannot name one. True when refused.
   */
  private refuseTemplateAsAgent(
    declaration: unknown,
    name: string,
    span: Span,
    where: string
  ): boolean {
    if (
      typeof declaration !== 'object' ||
      declaration === null ||
      (declaration as { kind?: unknown }).kind !== 'PersonaDeclaration'
    ) {
      return false;
    }
    const slot = this.templateSlot(declaration as AST.PersonaDeclaration);
    if (slot === null) return false;
    this.error(
      `${name} is a template — it ${slot.from === null ? 'declares' : `inherits from ${slot.from}`} slot '${slot.name}' — and ${where}, where only an agent the file declares may be named: the host creates agents from a template at run time`,
      span,
      ErrorCode.SEMANTIC_TEMPLATE_AS_AGENT,
      `The host creates agents from a template: name a declared persona here. A persona with the value written in its intent — persona ${name}Acme { intent: "…" } — is one the file can name`
    );
    return true;
  }

  /**
   * The arguments of a persona step (ADR-043 D7, E_SEMANTIC_153): each names
   * an open parameter once, with a member of its enum or an `input.<field>`
   * the workflow types with that enum.
   */
  private checkStepArguments(expr: AST.WorkflowPersonaRef): void {
    const args = expr.arguments ?? [];
    if (args.length === 0) return;
    const name = this.getPersonaRefName(expr.ref);
    const persona = this.stepPersona(name);
    if (persona === null) {
      this.error(
        `${name}(…) binds parameters, and ${name} is not a persona`,
        args[0]!.span,
        ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
        `Only a persona declares parameters: write ${name} alone`
      );
      return;
    }
    const effective = resolveEffectivePersona(
      persona,
      this.inheritanceLookups()
    );
    const seen = new Set<string>();
    for (const arg of args) {
      const parameter = arg.name.name;
      const refuse = (message: string, suggestion: string, span = arg.span) =>
        this.error(
          message,
          span,
          ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
          suggestion
        );
      if (seen.has(parameter)) {
        refuse(
          `${name}(…) binds '${parameter}' twice`,
          `Bind each parameter once: ${name}(${parameter}: …)`
        );
        continue;
      }
      seen.add(parameter);
      const param = effective.params.find(
        (candidate) => candidate.name === parameter
      );
      const open = effective.params
        .filter((candidate) => candidate.fixed === null)
        .map((candidate) => candidate.name);
      if (param === undefined) {
        refuse(
          `${name} has no parameter '${parameter}'`,
          open.length > 0
            ? `${name}'s parameters: ${open.join(', ')}`
            : `${name} declares no parameter: write ${name} alone`,
          arg.name.span
        );
        continue;
      }
      if (param.fixed !== null) {
        refuse(
          `${name} fixes parameter '${parameter}'${param.fixed.member === null ? '' : ` to ${param.enumKey}.${param.fixed.member}`}: a fixed parameter is no longer a choice`,
          open.length > 0
            ? `Bind one of ${name}'s open parameters (${open.join(', ')}), or step through the persona that declares '${parameter}'`
            : `Write ${name} alone`,
          arg.name.span
        );
        continue;
      }
      if (param.enumDeclaration === null) continue; // refused where declared
      this.checkStepArgumentValue(name, param, arg);
    }
  }

  /**
   * `E_SEMANTIC_043`: a workflow `input:` type no value can be checked
   * against (ADR-043 D7). The run checks its input before step 1 — every
   * field, not only those that feed a parameter — so the type must be one
   * the check carries.
   *
   * `output:` is held to the same rule, read by the same reader: the run
   * checks its result against it after the last step, and `Runtime.load`
   * refuses an output type no value can be checked against — refused here
   * too, so `pcl check` says what a load would.
   */
  private checkWorkflowInputType(
    decl: AST.WorkflowDeclaration,
    member: 'input' | 'output' = 'input'
  ): void {
    const reading = this.workflowInput(decl, member);
    // Reported where it is written already (E_TYPE_002, a parse refusal).
    if (reading === null || reading.ok || reading.reported) return;
    const kind =
      member === 'input'
        ? 'WorkflowInputDeclaration'
        : 'WorkflowOutputDeclaration';
    const declared = decl.body.members.find(
      (
        candidate
      ): candidate is
        | AST.WorkflowInputDeclaration
        | AST.WorkflowOutputDeclaration => candidate.kind === kind
    )!;
    this.error(
      reading.message,
      declared.type.span,
      ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      reading.suggestion
    );
  }

  /** The persona a step name designates, plain or qualified; null otherwise. */
  private stepPersona(name: string): AST.PersonaDeclaration | null {
    const resolved = resolveDeclarationName(
      declarationScopeOf(this.currentScope),
      name.split('::')
    );
    if (!resolved.ok) return null;
    const declaration = resolved.entry.declaration.declaration;
    return declaration?.kind === 'PersonaDeclaration'
      ? (declaration as AST.PersonaDeclaration)
      : null;
  }

  private checkStepArgumentValue(
    persona: string,
    param: EffectivePersona['params'][number],
    arg: AST.WorkflowStepArgument
  ): void {
    const value = arg.value;
    const expected = param.enumKey ?? param.name;
    const refuse = (message: string, suggestion: string) =>
      this.error(
        message,
        value.span,
        ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
        suggestion
      );
    const first = `${expected}.${param.members[0]?.name ?? 'Member'}`;
    if (value.kind === 'MemberExpression' && !value.optional) {
      if (value.object.kind === 'Identifier' && value.object.name === 'input') {
        this.checkStepInputArgument(persona, param, arg, value.property.name);
        return;
      }
      const found = this.enumOfMemberReference(value);
      if (found === param.enumDeclaration) {
        if (
          !param.members.some((member) => member.name === value.property.name)
        ) {
          this.error(
            `Enum ${expected} has no member '${value.property.name}'`,
            value.property.span,
            ErrorCode.TYPE_MISSING_PROPERTY,
            `Its members: ${param.members.map((member) => member.name).join(', ')}`
          );
        }
        return;
      }
      refuse(
        found === null
          ? `${persona}(${arg.name.name}: …) binds a value that is not a member of ${expected}`
          : `${expressionToSource(value)} is a member of ${found.id.name}, and parameter '${arg.name.name}' of ${persona} chooses among ${expected}`,
        `Name a member of ${expected}: ${persona}(${arg.name.name}: ${first})`
      );
      return;
    }
    if (value.kind === 'StringLiteral') {
      const named = param.members.find(
        (member) => member.name === value.value || member.value === value.value
      );
      refuse(
        `"${value.value}" is a string, and a step binds parameter '${arg.name.name}' of ${persona} to a member of ${expected}: a step names a member, never a value`,
        `Name the member: ${persona}(${arg.name.name}: ${named === undefined ? first : `${expected}.${named.name}`})`
      );
      return;
    }
    refuse(
      `${persona}(${arg.name.name}: …) binds a value that is neither a member of ${expected} nor input.<field>`,
      `Name a member — ${persona}(${arg.name.name}: ${first}) — or a field of the workflow's input typed ${expected}`
    );
  }

  /** `input.<field>`: the workflow's input declares the field, typed with the parameter's enum. */
  private checkStepInputArgument(
    persona: string,
    param: EffectivePersona['params'][number],
    arg: AST.WorkflowStepArgument,
    fieldName: string
  ): void {
    const expected = param.enumKey ?? param.name;
    const refuse = (message: string, suggestion: string) =>
      this.error(
        message,
        arg.value.span,
        ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
        suggestion
      );
    const workflow = this.currentWorkflow;
    const declared = workflow?.body.members.find(
      (member): member is AST.WorkflowInputDeclaration =>
        member.kind === 'WorkflowInputDeclaration'
    );
    if (declared === undefined) {
      refuse(
        `input.${fieldName} binds parameter '${arg.name.name}' of ${persona}, and the workflow declares no input type: nothing checks input.${fieldName} against ${expected}`,
        `Declare it: input: { ${fieldName}: ${expected} }`
      );
      return;
    }
    const shape = this.objectTypeOf(declared.type);
    const field = shape?.members.find(
      (member): member is AST.PropertySignature =>
        member.kind === 'PropertySignature' &&
        member.name.kind === 'Identifier' &&
        member.name.name === fieldName
    );
    if (field === undefined) {
      refuse(
        `input.${fieldName} binds parameter '${arg.name.name}' of ${persona}, and the workflow's input declares no field '${fieldName}'`,
        `Declare it: input: { …, ${fieldName}: ${expected} }`
      );
      return;
    }
    const enumDeclaration =
      field.type.kind === 'TypeReference' &&
      field.type.typeArguments.length === 0
        ? this.enumOfTypeName(
            field.type.typeName.parts.map((part) => part.name)
          )
        : null;
    if (enumDeclaration !== param.enumDeclaration || field.optional) {
      refuse(
        field.optional
          ? `input.${fieldName} binds parameter '${arg.name.name}' of ${persona}, and the field is optional: a parameter without default needs a value on every run`
          : `input.${fieldName} is typed ${typeNodeSource(field.type)}, and parameter '${arg.name.name}' of ${persona} chooses among ${expected}`,
        `Type the field ${expected}: input: { ${fieldName}: ${expected} }`
      );
    }
  }

  /** The object type a workflow input denotes, through `type` aliases. */
  private objectTypeOf(type: AST.TypeNode): AST.ObjectType | null {
    let current: AST.TypeNode = type;
    for (let depth = 0; depth < 16; depth += 1) {
      if (current.kind === 'ObjectType') return current as AST.ObjectType;
      if (current.kind !== 'TypeReference') return null;
      const resolved = resolveDeclarationName(
        declarationScopeOf(this.currentScope),
        current.typeName.parts.map((part) => part.name)
      );
      const declaration = resolved.ok
        ? resolved.entry.declaration.declaration
        : null;
      if (declaration?.kind !== 'TypeDeclaration') return null;
      current = (declaration as AST.TypeDeclaration).type;
    }
    return null;
  }

  /** The enum a type name denotes where it is written, or null. */
  private enumOfTypeName(
    segments: readonly string[]
  ): AST.EnumDeclaration | null {
    const resolved = resolveEnumPath(
      declarationScopeOf(this.currentScope),
      segments,
      isEnumSymbol
    );
    return resolved.ok
      ? (resolved.enum.declaration as AST.EnumDeclaration)
      : null;
  }

  /** The enum `E.M` / `M::E.M` reads a member of, or null. */
  private enumOfMemberReference(
    expr: AST.MemberExpression
  ): AST.EnumDeclaration | null {
    if (expr.object.kind === 'Identifier') {
      return this.lookupEnum(expr.object.name);
    }
    if (expr.object.kind === 'QualifiedIdentifier') {
      const resolved = this.resolveValuePath(expr.object);
      return resolved.ok
        ? (resolved.enum.declaration as AST.EnumDeclaration)
        : null;
    }
    return null;
  }

  /**
   * A team runs a parameterised member with its defaults (ADR-043): a team
   * has no call to name members by. A member with a parameter that has no
   * default is refused (E_SEMANTIC_153), never run with a member guessed.
   */
  private checkTeamMemberParams(
    team: string,
    ref: AST.PersonaReference,
    name: string
  ): void {
    const persona = this.stepPersona(name);
    if (persona === null) return;
    const space = classifyParams(
      resolveEffectivePersona(persona, this.inheritanceLookups())
    );
    if (defaultBinding(space) !== null) return;
    const required = space.open
      .filter((entry) => entry.param.default === null)
      .map((entry) => entry.param.name);
    this.error(
      `Team ${team} runs ${name} with its parameters' defaults, and ${required.map((p) => `'${p}'`).join(', ')} ${required.length === 1 ? 'has' : 'have'} none`,
      ref.span,
      ErrorCode.SEMANTIC_PARAM_ARGUMENT_MISMATCH,
      `A team names no member of an enum: give ${required.length === 1 ? 'it' : 'each'} a default (param ${required[0] ?? 'p'}: E = E.Member), or make the member a persona that fixes ${required.length === 1 ? 'it' : 'them'} — persona X extends ${name} { const ${required[0] ?? 'p'} = E.Member }`
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Named values (ADR-042)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Folds every constant, template and constant path of the program, and
   * reports what the fold refuses (`E_SEMANTIC_141`…`148`, `E_TYPE_002`,
   * `E_SEMANTIC_137`, `104`, `130`, `133`). The fold is `compose/named-values`
   * — the one `programAsLoaded` and `Runtime.load` run — given this file's
   * scopes and what its imports bind.
   */
  private foldNamedValues(program: AST.Program): AST.Program {
    const analysis = analyzeNamedValues(program, (own) =>
      this.importAwareResolver(own)
    );
    this.namedValues = analysis;
    for (const problem of analysis.problems) {
      this.error(
        problem.message,
        problem.span,
        problem.code,
        problem.suggestion
      );
    }
    // Reported once: a refused site stays as written, and the positions that
    // read it must not report it a second time under their own code.
    for (const problem of analysis.problems) {
      this.refusedValueSpans.add(spanKey(problem.span));
    }
    for (const key of analysis.refusedSpans) {
      this.refusedValueSpans.add(`nv:${key}`);
    }
    this.programLookups = lookupsFromProgram(analysis.program);
    return analysis.program;
  }

  /**
   * The program's own scopes, then what its imports bind (ADR-037): an
   * imported constant, module or parent persona, resolved in the file that
   * declared it.
   */
  private importAwareResolver(own: NameResolver): NameResolver {
    const sites = new WeakMap<Scope, ForeignSite>();
    const foreign = (scope: Scope): ForeignSite => {
      let site = sites.get(scope);
      if (site === undefined) {
        site = new ForeignSite(declarationScopeOf(scope));
        sites.set(scope, site);
      }
      return site;
    };
    const fromSymbols = (
      segments: readonly string[],
      from: DeclarationScope<Symbol>
    ): NameResolution => {
      const resolved = resolveDeclarationName(from, segments);
      if (!resolved.ok) {
        if (resolved.reason === 'unknown-head') {
          return { kind: 'unknown', hint: null };
        }
        const diagnostic = describePathRefusal(resolved);
        return diagnostic === null
          ? { kind: 'unknown', hint: null }
          : { kind: 'refused', ...diagnostic };
      }
      const declaration = resolved.entry.declaration.declaration;
      if (declaration?.kind === 'ConstDeclaration') {
        const scope = scopeOfDeclaration(declaration);
        return {
          kind: 'const',
          key: resolved.key,
          declaration: declaration as AST.ConstDeclaration,
          site: scope === undefined ? new ForeignSite(from) : foreign(scope),
        };
      }
      if (declaration?.kind === 'EnumDeclaration') {
        return {
          kind: 'enum',
          key: resolved.key,
          declaration: declaration as AST.EnumDeclaration,
        };
      }
      return {
        kind: 'other',
        key: resolved.key,
        what: declarationKindWord(declaration?.kind ?? ''),
      };
    };
    const imports = (): DeclarationScope<Symbol> =>
      declarationScopeOf(this.globalScope);

    const resolver: NameResolver = {
      resolve: (segments, site) => {
        if (site instanceof ForeignSite)
          return fromSymbols(segments, site.scope);
        const found = own.resolve(segments, site);
        if (found.kind !== 'unknown') return found;
        const imported = fromSymbols(segments, imports());
        return imported.kind === 'unknown' ? found : imported;
      },
      parent: (persona, site) => {
        if (!(site instanceof ForeignSite)) {
          const local = own.parent(persona, site);
          if (local !== null) return { ...local, resolver };
        }
        if (persona.extends == null) return null;
        const segments = persona.extends.typeName.parts.map(
          (part) => part.name
        );
        const from = site instanceof ForeignSite ? site.scope : imports();
        const resolved = resolveDeclarationName(from, segments);
        const declaration = resolved.ok
          ? resolved.entry.declaration.declaration
          : null;
        if (declaration?.kind !== 'PersonaDeclaration') return null;
        const scope = scopeOfDeclaration(declaration);
        return {
          declaration: declaration as AST.PersonaDeclaration,
          site: scope === undefined ? new ForeignSite(from) : foreign(scope),
          resolver,
        };
      },
    };
    return resolver;
  }

  /** A file or module constant, in the scope it is declared in (ADR-042 D2). */
  private collectConstant(decl: AST.ConstDeclaration): void {
    const name = decl.id.name;
    if (this.currentScope.hasLocal(name)) {
      const existing = this.currentScope.symbols.get(name);
      this.error(
        `Duplicate declaration: ${name}`,
        decl.id.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        existing?.kind === SymbolKind.Constant
          ? `Rename one of the two constants '${name}': a name in a scope names one value`
          : `'${name}' is already declared here as ${describeSymbolKind(existing!)}: a constant shares the names of its scope, so a reference or a \${…} is never ambiguous. Rename one of the two`
      );
      return;
    }
    this.currentScope.define({
      name,
      kind: SymbolKind.Constant,
      // A value the fold refused stays as written: it is not typed again.
      type: this.isRefusedValueSite(constantValue(decl).span)
        ? BuiltinTypes.Any
        : CONSTANT_TYPES.widenType(
            this.inferExpressionType(constantValue(decl))
          ),
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });
  }

  /**
   * Every `const … from` with its text, through the host's resolver; what
   * cannot be read is reported where it is written (E_SEMANTIC_186–189). A
   * refused one keeps a stand-in text in **this analysis only** — the error
   * already stops every consumer, and an empty value would only cascade.
   */
  private readTextSources(program: AST.Program): AST.Program {
    const expanded = expandTextSources(program, this.textSources);
    for (const problem of expanded.problems) {
      if (problem.severity === 'warning') {
        this.warning(
          problem.message,
          problem.span,
          problem.code,
          problem.suggestion
        );
      } else {
        this.error(
          problem.message,
          problem.span,
          problem.code,
          problem.suggestion
        );
      }
    }
    if (!expanded.any) return expanded.program;
    return withStandInTexts(expanded.program);
  }

  /**
   * `compose/skill-sources`, with the host's resolver: brace paths (a label
   * left is a warning, E_SEMANTIC_201) and bracket references (one not
   * resolved is an error, ADR-081 D2).
   */
  private composeSkillPaths(program: AST.Program): AST.Program {
    const composed = composeSkillItems(program, this.skillSources);
    for (const problem of composed.problems) {
      if (problem.severity === 'error') {
        this.error(
          problem.message,
          problem.span,
          problem.code,
          problem.suggestion
        );
      } else {
        this.warning(
          problem.message,
          problem.span,
          problem.code,
          problem.suggestion
        );
      }
    }
    return composed.program;
  }
  private refuseSecretsInLiterals(program: AST.Program): void {
    const visit = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const record = node as {
        readonly kind?: unknown;
        readonly value?: unknown;
        readonly span?: Span;
      };
      if (
        typeof record.kind === 'string' &&
        SECRET_SCANNED_KINDS.has(record.kind) &&
        typeof record.value === 'string'
      ) {
        const found = findSecrets(record.value)[0];
        if (found !== undefined) {
          this.error(
            `This text holds what looks like a secret (${found.rule})`,
            record.span,
            ErrorCode.SEMANTIC_SECRET_IN_SOURCE,
            'Remove it: a prompt is sent to the model provider, and a system prompt can be disclosed. A credential belongs to the host (an environment variable, a secrets manager), never to a persona'
          );
        }
        return;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'span') continue;
        visit(value);
      }
    };
    visit(program.statements);
  }

  /**
   * `const X: T = …` — the folded value has the declared type (E_TYPE_001).
   *
   * A value written out as JSON — literals, lists, objects — is checked by
   * the verifier a workflow input is (ADR-072 D1): a field the type does not
   * declare, `null` outside `Option`, a repeated `Set` item, a tuple's length
   * are each refused, nothing coerced. Another value is checked by its
   * inferred type.
   *
   * `owner` is the top-level declaration the constant is written in, whose
   * scope its type's names resolve in.
   */
  private checkConstantType(
    decl: AST.ConstDeclaration,
    owner: object = decl
  ): void {
    if (decl.type === null) return;
    const value = constantValue(decl);
    if (this.isRefusedValueSite(value.span)) return;
    const declared = this.resolveTypeNode(decl.type);
    // The value as written: the fold made `Channel.Sms` its value's text,
    // and a constant of an enum type holds the member itself, checked as the
    // name it is on the wire (ADR-043 D7, F-U4).
    const written = namedValueTrace(value)?.source ?? value;
    const json = jsonOfLiteral(written, (member) =>
      this.isEnumMemberReference(member) ? member.property.name : null
    );
    const reading = json.ok ? this.inputTypeOf(decl.type, owner) : null;
    if (json.ok && reading?.ok) {
      const violations = checkInput(reading.type, json.value, decl.id.name);
      if (violations.length === 0) return;
      this.error(
        `Constant '${decl.id.name}' is declared ${writtenType(decl.type, declared)}, and its value does not conform: ${violations.join('; ')}`,
        value.span,
        ErrorCode.TYPE_MISMATCH,
        `Write a value of type ${declared.toString()}, or change the declared type. PCL converts nothing: "3" is not 3, null is a value of Option<T> only, and a field the type does not declare is refused`
      );
      return;
    }
    const actual = this.inferExpressionType(value);
    if (actual.isAssignableTo(declared)) return;
    this.error(
      `Constant '${decl.id.name}' is declared ${declared.toString()}, and its value is ${actual.toString()}`,
      value.span,
      ErrorCode.TYPE_MISMATCH,
      `Write a value of type ${declared.toString()}, or change the declared type. PCL converts nothing: "3" is not 3, and 3.14 is not an Int`
    );
  }

  /**
   * A bare word where no closed vocabulary reads one (ADR-042 D3).
   *
   * Every bare name in a value is a word of that position's closed
   * vocabulary (`tone: formal`), a constant or an enum member, or an error —
   * never free text. A position that took any word as text would change
   * meaning the day a constant of that name is declared anywhere visible;
   * the probe of ADR-042 found sixteen persona keys, the workflow properties
   * and every nested value doing so. The fold already replaced every
   * constant, so a name left here names nothing.
   */
  private refuseFreeWordSites(): void {
    // A "would not be applied" refusal (E_SEMANTIC_021) says less than the
    // free-word one, which names the fix: it is replaced, not kept beside it.
    const spoken = new Set(
      this.errors
        .filter(
          (error) =>
            error.span !== undefined &&
            error.code !== ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED
        )
        .map((error) => spanKey(error.span!))
    );
    for (const site of this.freeWordSites) {
      if (this.unknownProperties.has(site.property)) continue;
      this.refuseFreeWords(site.value, site.key, spoken);
    }
  }

  private refuseFreeWords(
    value: AST.Expression,
    key: string,
    spoken: ReadonlySet<string>
  ): void {
    switch (value.kind) {
      case 'Identifier': {
        const name = value.name;
        const at = spanKey(value.span);
        if (spoken.has(at)) return;
        // The warning a position gives a value it cannot apply says less
        // than the refusal: one diagnostic per value.
        this.warnings = this.warnings.filter(
          (warning) =>
            warning.span === undefined || spanKey(warning.span) !== at
        );
        this.errors = this.errors.filter(
          (error) =>
            error.code !== ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED ||
            error.span === undefined ||
            spanKey(error.span) !== at
        );
        this.error(
          `'${name}' is not a value: no constant or enum member '${name}' is visible here, and '${key}' reads no bare word`,
          value.span,
          ErrorCode.TYPE_UNKNOWN,
          `Quote the text — ${key}: "${name}" — or declare the constant: const ${name} = "…"`,
          { kind: 'unknown-value', name }
        );
        return;
      }
      case 'ArrayExpression':
        for (const element of value.elements) {
          if (element !== null && element.kind !== 'SpreadElement') {
            this.refuseFreeWords(element, key, spoken);
          }
        }
        return;
      case 'ObjectExpression':
        for (const property of value.properties) {
          if (property.kind === 'ObjectKeyValueProperty') {
            this.refuseFreeWords(property.value, key, spoken);
          }
        }
        return;
      default:
        return;
    }
  }

  /**
   * A property a persona inherits and reads with its own constants, checked
   * for this persona (ADR-042 D4.4): the redefinition is what changed the
   * value, so a refusal is reported there, naming the ancestor whose
   * property it rewrites.
   */
  private checkInheritedLateValues(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    for (const constant of effective.constantsRead) {
      this.constantsRead.add(constant);
    }
    const chain = [decl.id.name, ...effective.ancestry];
    for (const entry of effective.members) {
      if (entry.from === null || entry.member.kind !== 'PropertyDeclaration') {
        continue;
      }
      const property = entry.member as AST.PropertyDeclaration;
      const trace =
        property.initializer === null
          ? undefined
          : namedValueTrace(property.initializer);
      if (trace === undefined) continue;
      const ownerAt = chain.indexOf(entry.from);
      const redefinition = trace.uses.find((use) => {
        const at = use.from === null ? -1 : chain.indexOf(use.from);
        return at >= 0 && at < ownerAt;
      });
      if (redefinition === undefined) continue;
      const param = trace.uses.map(paramOfUse).find((found) => found !== null);
      if (param !== undefined && param !== null) {
        // The redefinition made an inherited property read a parameter: a
        // setting stays one for every variant (E_SEMANTIC_150). An identity
        // property is checked per variant instead (D6).
        if (!isIdentityProperty(property.name.name)) {
          this.error(
            `${redefinition.from}'s constant '${redefinition.name}' makes the inherited '${property.name.name}' of ${entry.from} read parameter '${param.id.name}': a runtime choice may change what a persona says, never what it may do`,
            (redefinition.declaration as AST.ConstDeclaration).id.span,
            ErrorCode.SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY,
            `Every variant has the same ${property.name.name}: redefine '${redefinition.name}' with a value that reads no parameter`
          );
        }
        continue;
      }
      this.reportAtRedefinition(redefinition, entry.from, property, () => {
        this.checkRuntimePersonaProperty(property);
        if (property.type !== null) this.checkPropertyTypes([property]);
      });
    }
  }

  /** Runs `check` and moves what it reports to the redefinition that caused it. */
  private reportAtRedefinition(
    use: NamedValueUse,
    owner: string,
    property: AST.PropertyDeclaration,
    check: () => void
  ): void {
    const errors = this.errors.length;
    const warnings = this.warnings.length;
    check();
    const declaration = use.declaration as AST.ConstDeclaration;
    let value = '';
    try {
      value = property.initializer
        ? ` ${expressionToSource(property.initializer)}`
        : '';
    } catch {
      value = '';
    }
    const move = (found: PCLError): PCLError =>
      createError(
        found.code as ErrorCodeType,
        `${use.from}'s constant '${use.name}' makes the inherited '${property.name.name}' of ${owner}${value}: ${found.message}`,
        { span: declaration.id.span, details: found.details }
      );
    this.errors
      .splice(errors)
      .forEach((found) => this.errors.push(move(found)));
    this.warnings
      .splice(warnings)
      .forEach((found) => this.warnings.push(move(found)));
  }

  /**
   * `E_SEMANTIC_064`: a constant nothing reads — a file or module constant
   * that is not exported, a persona constant neither the persona nor a
   * descendant in this program reads. A constant of an exported persona is
   * never reported: a descendant in another file may read it.
   */
  private refuseUnreadConstants(): void {
    const analysis = this.namedValues;
    if (analysis === null) return;
    for (const constant of analysis.constants) {
      if (constant.exported) continue;
      const declaration = constant.declaration;
      if (
        analysis.used.has(declaration) ||
        this.constantsRead.has(declaration)
      ) {
        continue;
      }
      this.error(
        constant.persona === null
          ? `Constant '${constant.key}' is never read: it is not exported, and nothing in its ${constant.key.includes('::') ? 'module' : 'file'} reads it`
          : `Persona constant '${constant.key}' is never read: no property of ${constant.persona.id.name}, nor of a persona that extends it, reads it`,
        declaration.id.span,
        ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER,
        constant.persona === null
          ? `Read it — \${${declaration.id.name}} in a template, or ${declaration.id.name} as a value — export it, or remove it`
          : `Read it in a property of the persona — intent: \`… \${${declaration.id.name}} …\` — or remove it`
      );
    }
  }

  /**
   * What a diagnostic at a folded value adds (ADR-042 D3): the constants it
   * was folded from, so `tone: T` refused for `T = "bogus"` says where the
   * value came from.
   */
  private namedValueNote(span: Span | undefined): string | null {
    if (span === undefined || this.namedValues === null) return null;
    const trace: NamedValueTrace | undefined = this.namedValues.sites.get(
      namedValueSpanKey(span)
    );
    if (trace === undefined || trace.uses.length === 0) return null;
    const names = trace.uses
      .filter((use) => use.declaration.kind === 'ConstDeclaration')
      .map((use) =>
        use.from === null
          ? `constant ${use.key}`
          : `${use.from}'s ${paramOfUse(use) !== null ? 'parameter' : slotOfUse(use) !== null ? 'slot' : 'constant'} ${use.name}`
      );
    return names.length === 0 ? null : `folded from ${names.join(', ')}`;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Declaration Collection
  // ─────────────────────────────────────────────────────────────────────────────

  private collectDeclarations(program: AST.Program): void {
    this.pendingDeclarations.push(
      indexDeclarations(this.currentScope, program.statements)
    );
    this.collectEnumsFirst(program.statements);
    for (const stmt of program.statements) {
      this.collectStatement(stmt);
    }
    this.pendingDeclarations.pop();
  }

  private collectStatement(stmt: AST.Statement): void {
    switch (stmt.kind) {
      case 'PersonaDeclaration':
        this.collectPersona(stmt as AST.PersonaDeclaration);
        break;
      case 'TeamDeclaration':
        this.collectTeam(stmt as AST.TeamDeclaration);
        break;
      case 'WorkflowDeclaration':
        this.collectWorkflow(stmt as AST.WorkflowDeclaration);
        break;
      case 'TypeDeclaration':
        this.collectTypeAlias(stmt as AST.TypeDeclaration);
        break;
      case 'InterfaceDeclaration':
        this.collectInterface(stmt as AST.InterfaceDeclaration);
        break;
      case 'EnumDeclaration':
        this.collectEnum(stmt as AST.EnumDeclaration);
        break;
      case 'SkillDeclaration':
        this.collectSkill(stmt as AST.SkillDeclaration);
        break;
      case 'CapabilityDeclaration':
        this.collectCapability(stmt as AST.CapabilityDeclaration);
        break;
      case 'RouterDeclaration':
        this.collectRouter(stmt as AST.RouterDeclaration);
        break;
      case 'ExperimentDeclaration':
        this.collectExperiment(stmt as AST.ExperimentDeclaration);
        break;
      case 'StateMachineDeclaration':
        this.collectStateMachine(stmt as AST.StateMachineDeclaration);
        break;
      case 'ImportDeclaration':
        if (!this.collectedImports.has(stmt as AST.ImportDeclaration)) {
          this.collectImport(stmt as AST.ImportDeclaration);
        }
        break;
      case 'ExportDeclaration':
        this.collectExport(stmt as AST.ExportDeclaration);
        break;
      case 'ModuleDeclaration':
        this.collectModule(stmt as AST.ModuleDeclaration);
        break;
      case 'ConstDeclaration':
        this.collectConstant(stmt as AST.ConstDeclaration);
        break;
    }
  }

  private collectPersona(decl: AST.PersonaDeclaration): void {
    const name = decl.id.name;

    // A parent is collected on demand by its child, so the same declaration can
    // be reached twice in one pass. Re-collecting it is a no-op; a *different*
    // declaration under the same name is still the duplicate it always was.
    if (this.collectedPersonas.has(decl)) return;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }
    this.collectedPersonas.add(decl);

    // `extends A`: one parent, whose type the child is assignable to
    // (ADR-010 D1). A parent that is unknown or cyclic resolves to undefined
    // here and is **reported** by `checkPersonaInheritance`, where the
    // diagnostic has a code, a span and a suggested fix.
    const parent: PersonaType | undefined =
      decl.extends == null
        ? undefined
        : this.resolveParentPersonaType(
            decl.extends.typeName.parts.map((part) => part.name).join('::')
          );

    // Collect skills and constraints
    const skills: string[] = [];
    const constraints: string[] = [];
    const exprConstraints: ConstraintExpression[] = [];
    let intent = '';

    for (const member of decl.body.members) {
      if (member.kind === 'SkillBlock') {
        // Descriptions only: a reference is desugared into requires(…) (ADR-081 D3).
        skills.push(...AST.skillProseNames(member as AST.SkillBlock));
      } else if (member.kind === 'ConstraintBlock') {
        for (const item of (member as AST.ConstraintBlock).items) {
          const text = AST.constraintText(item);
          if (text !== null) {
            // A bound constraint is still the same sentence in the system
            // prompt; the binding adds a check, it does not replace the words.
            constraints.push(text);
          } else if (item.kind === 'ExprConstraint') {
            // Collect expression constraint metadata
            exprConstraints.push({
              field: item.field.name,
              operator: item.op,
              valueExpr: item.value,
              span: item.span,
            });
          }
        }
      } else if (member.kind === 'PropertyDeclaration') {
        const prop = member as AST.PropertyDeclaration;
        if (
          canonicalPersonaProperty(prop.name.name) === 'intent' &&
          prop.initializer?.kind === 'StringLiteral'
        ) {
          intent = (prop.initializer as AST.StringLiteral).value;
        }

        // Type-check computed values: without this, expressions in persona
        // properties bypass semantic analysis entirely. Bare identifiers are
        // deliberately excluded — in a property position they are enum-like
        // literals (`tone: friendly`), not references to resolve.
        // A member access or a call is a reference too: `helper: nothere.Helper`
        // named nothing and passed. A typed property is checked in full by
        // `checkPropertyDeclaredType`, in the checking pass.
        if (
          prop.initializer &&
          !prop.type &&
          (prop.initializer.kind === 'BinaryExpression' ||
            prop.initializer.kind === 'UnaryExpression' ||
            prop.initializer.kind === 'MemberExpression' ||
            prop.initializer.kind === 'CallExpression')
        ) {
          this.checkExpression(prop.initializer);
        }

        if (
          prop.initializer !== null &&
          prop.type === null &&
          !PERSONA_WORD_KEYS.has(prop.name.name)
        ) {
          this.freeWordSites.push({
            value: prop.initializer,
            key: prop.name.name,
            property: prop,
          });
        }
        // A property that reads a parameter is checked once per variant
        // (ADR-043 D6) — or was refused for reading one (E_SEMANTIC_150);
        // its representative value is never what runs.
        if (!readsParam(prop)) this.checkRuntimePersonaProperty(prop);
      }
    }

    const type = new PersonaType(
      name,
      intent,
      skills,
      constraints,
      exprConstraints,
      parent
    );

    this.currentScope.define({
      name,
      kind: 'persona',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  /**
   * The parent's type, collecting it first when the file declares it later.
   *
   * Returns undefined for a parent that is not declared and for a cycle. Both
   * are refusals, and both are reported by `checkPersonaInheritance` rather
   * than here: collection has no diagnostic vocabulary for them, and a silent
   * `undefined` parent is exactly the inert surface this project keeps finding.
   */
  private resolveParentPersonaType(
    parentName: string
  ): PersonaType | undefined {
    const symbol = this.lookupCollectingAhead(parentName);
    return symbol?.type instanceof PersonaType ? symbol.type : undefined;
  }

  /**
   * The symbol a persona reference names while declarations are collected,
   * collecting the persona first when it is written further down — in its own
   * statement list and scope.
   *
   * The lists are searched innermost first, before the scope chain, so the
   * persona found is the one `lookup` finds once every list is collected: a
   * module's own `P` shadows the file's `P` whichever was collected first.
   * Undefined for a name nothing declares, and for a persona already being
   * collected — an inheritance cycle, reported by `checkPersonaInheritance`,
   * where the diagnostic has a span. Only personas are collected ahead: a
   * team is never a member (E_SEMANTIC_232) nor a parent.
   */
  private lookupCollectingAhead(name: string): Symbol | undefined {
    if (name.includes('::')) {
      return this.currentScope.lookup(name) ?? this.collectPendingModule(name);
    }
    for (let depth = this.pendingDeclarations.length - 1; depth >= 0; depth--) {
      const list = this.pendingDeclarations[depth]!;
      const persona = list.personas.get(name);
      if (!persona) continue;
      if (!this.collectedPersonas.has(persona)) {
        this.collectInList(depth, () => this.collectPersona(persona));
      }
      return list.scope.symbols.get(name);
    }
    return this.currentScope.lookup(name);
  }

  /** Runs a collection in the scope of a pending list, seeing only that list and its outer ones. */
  private collectInList(depth: number, collect: () => void): void {
    const savedScope = this.currentScope;
    const savedLists = this.pendingDeclarations;
    this.currentScope = savedLists[depth]!.scope;
    this.pendingDeclarations = savedLists.slice(0, depth + 1);
    try {
      collect();
    } finally {
      this.currentScope = savedScope;
      this.pendingDeclarations = savedLists;
    }
  }

  /**
   * Persona properties the runtime reads. Anything it cannot apply is
   * reported: a silently ignored `model:` or a non-literal `temperature`
   * would suggest a configuration that never takes effect.
   */
  private checkRuntimePersonaProperty(prop: AST.PropertyDeclaration): void {
    const name = prop.name.name;
    const value = prop.initializer;

    if (!value) {
      this.checkPropertyWithoutValue(prop);
      return;
    }
    if (this.imperativeSpans.has(spanKey(value.span))) return;

    // On the canonical spelling: `instructions` is checked as `intent`,
    // `maxTokens` as `max_tokens` (ADR-048 D1). Messages name what was written.
    switch (canonicalPersonaProperty(name)) {
      case 'tier': {
        const tier =
          value?.kind === 'Identifier' ? (value as AST.Identifier).name : null;
        if (!tier || !(PERSONA_TIERS as readonly string[]).includes(tier)) {
          this.error(
            `Invalid tier${tier ? ` '${tier}'` : ''}: expected one of ${PERSONA_TIERS.join(', ')}`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_INVALID_TIER,
            `Declare the model class the persona needs, e.g. "tier: fast"; the host application maps tiers to concrete models`
          );
        }
        return;
      }
      case 'prompt_cache':
        if (value?.kind !== 'BooleanLiteral') {
          this.error(
            `'prompt_cache' must be true or false`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_TYPE_MISMATCH,
            `Write "prompt_cache: true" to cache the persona's system prompt across calls`
          );
        }
        return;
      // A value the runtime would not apply is an error, never a warning
      // followed by a silent drop (ADR-048 D6): `temperature: 0.1 + 0.1` ran
      // with the default 0.7, measured. The runtime reads a number literal
      // only (`settingNumber`); a constant folds to one before this check.
      case 'temperature': {
        const temperature =
          value?.kind === 'NumberLiteral'
            ? (value as AST.NumberLiteral).value
            : null;
        if (temperature === null) {
          this.error(
            `'temperature' is applied only when it is a number — this value would be dropped and the default used`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write a number such as "temperature: 0.2", or a constant that holds one (const T = 0.2); arithmetic is not evaluated`
          );
        } else if (temperature < 0 || temperature > 2) {
          this.error(
            `Invalid temperature ${temperature}: expected a number between 0 and 2`,
            value!.span,
            ErrorCode.SEMANTIC_TYPE_MISMATCH
          );
        }
        return;
      }
      case 'max_tokens': {
        const maxTokens =
          value?.kind === 'NumberLiteral'
            ? (value as AST.NumberLiteral).value
            : null;
        if (maxTokens === null) {
          this.error(
            `'${name}' is applied only when it is an integer — this value would be dropped and the default used`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write an integer such as "${name}: 4096", or a constant that holds one (const N = 4096); arithmetic is not evaluated`
          );
        } else if (!Number.isInteger(maxTokens) || maxTokens < 1) {
          this.error(
            `Invalid ${name} ${maxTokens}: expected a positive integer`,
            value!.span,
            ErrorCode.SEMANTIC_TYPE_MISMATCH
          );
        }
        return;
      }
      // Severity follows the consequence. `tone`, `depth` and `verbosity` reach
      // the system prompt as written, so an unknown value still has an effect
      // and is most likely a typo: a warning, fatal under --strict. An unknown
      // `output_format` maps to no guidance at all, so it silently does
      // nothing: an error.
      case 'tone':
        this.checkEnumProperty(prop, TONES, 'tone', 'error');
        return;
      case 'depth':
        this.checkEnumProperty(prop, DEPTH_LEVELS, 'depth', 'error');
        return;
      case 'verbosity':
        this.checkEnumProperty(prop, VERBOSITY_LEVELS, 'verbosity', 'error');
        return;
      case 'context':
        this.checkEnumProperty(prop, CONTEXT_SIZES, 'context', 'error');
        return;
      case 'output_format':
        this.checkEnumProperty(prop, OUTPUT_FORMATS, 'output_format', 'error');
        return;
      // `intent` and its second spelling `instructions` (ADR-048 D1). A
      // template or a constant folds to a string before this check.
      case 'intent':
        if (value.kind !== 'StringLiteral') {
          this.error(
            `'${name}' is applied only when it is a string — this value would be dropped from the prompt`,
            value.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write the text inline, e.g. ${name}: "Review a patch for security", or a template that reads constants: ${name}: \`Act as \${ROLE}\``
          );
        }
        return;
      case 'model':
        this.checkModelId(prop, value);
        return;

      // `provider:` **is** applied since ADR-023: it is the one-source case of
      // `providers { }`, desugared in `effectiveProviders` and executed by the
      // same chain. Only the shape of the value is checked here; whether the
      // host registered that key is a load-time refusal, like every other
      // provider name (ADR-011 D2).
      //
      // A value that names no provider was a warning and then dropped — the
      // persona ran on the default provider. It is an error (ADR-048 D6).
      // `provider: ["a", "b"]` lands here: a list is not accepted in this
      // version (ADR-048 D3 is deferred), so the fix names the block.
      case 'provider':
        if (providerPropertyName(prop) === null) {
          this.error(
            `'provider' is applied only when it names one provider — this value would be dropped and the default provider used`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write the host's registry key, e.g. "provider: anthropic" or provider: "azure-openai"; for several providers write a block, providers { anthropic  openai }`
          );
        }
        return;

      // Every other name is checked in the checking pass, where the
      // interfaces it implements are known (`checkPersonaPropertyNames`).
      default:
        return;
    }
  }

  /**
   * `E_SEMANTIC_161` (ADR-048 D2): `model:` is a string known at compile
   * time — a literal, or a constant or template that folds to one — of the
   * form {@link MODEL_ID_PATTERN}, at most {@link MODEL_ID_MAX_LENGTH}
   * characters. Whether the provider serves it is decided at load, by the
   * provider's ownership of the id; only the form is decidable here.
   */
  private checkModelId(
    prop: AST.PropertyDeclaration,
    value: AST.Expression
  ): void {
    const fix = `Write the id the provider documents, e.g. model: "claude-sonnet-4-5"; a class the host maps to a model is tier: deep`;
    if (value.kind !== 'StringLiteral') {
      const written =
        value.kind === 'Identifier' ? ` — ${value.name} is a bare word` : '';
      this.error(
        `'model' is a quoted model id known at compile time${written}`,
        value.span,
        ErrorCode.SEMANTIC_MODEL_ID_MALFORMED,
        value.kind === 'Identifier'
          ? `Quote it — model: "${value.name}" — or read a constant that holds the id. ${fix}`
          : fix
      );
      return;
    }
    const id = value.value;
    if (id.length === 0) {
      this.error(
        `'model' is empty: there is no model to pin`,
        value.span,
        ErrorCode.SEMANTIC_MODEL_ID_MALFORMED,
        `${fix}; or remove model: to run on the provider's default model`
      );
      return;
    }
    if (id.length > MODEL_ID_MAX_LENGTH) {
      this.error(
        `'model' is ${id.length} characters long; a model id is at most ${MODEL_ID_MAX_LENGTH}`,
        value.span,
        ErrorCode.SEMANTIC_MODEL_ID_MALFORMED,
        fix
      );
      return;
    }
    if (!MODEL_ID_PATTERN.test(id)) {
      this.error(
        `'model' is not a model id: it starts with a letter or a digit, then holds only letters, digits and . _ : / @ - (no space, quote or line break)`,
        value.span,
        ErrorCode.SEMANTIC_MODEL_ID_MALFORMED,
        fix
      );
    }
  }

  /**
   * `output_format: ADR` has no initializer: an uppercase identifier in a value
   * position is a type reference, so the property becomes a typed field and the
   * setting never reaches the runtime. Caught here rather than left silent.
   */
  /**
   * A persona property with a type and no value (`model: String`).
   *
   * It was called "a user-defined field supplied by configuration", and
   * nothing supplies or reads one: it passed with no diagnostic at all. It now
   * follows the rule a property with a value follows. A key the runtime or the
   * registry reads gets nothing from a type, so it is refused — the setting
   * would be silently dropped, as `output_format: ADR` would. Any other name
   * is held to the closed vocabulary by `checkPersonaPropertyNames`.
   */
  private checkPropertyWithoutValue(prop: AST.PropertyDeclaration): void {
    if (this.enumValueMistakenForType(prop) !== null) {
      this.checkEnumValueMistakenForType(prop);
      return;
    }

    const name = prop.name.name;
    if (
      PERSONA_RUNTIME_PROPERTIES.has(name) ||
      PERSONA_REGISTRY_PROPERTIES.has(name)
    ) {
      this.error(
        `Property '${name}' has a type and no value: nothing is applied`,
        prop.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `Write \`${name}: value\`. After a colon, a type declares what the property could hold, and '${name}' is read only from a value`
      );
      return;
    }
  }

  private checkEnumValueMistakenForType(prop: AST.PropertyDeclaration): void {
    const written = this.enumValueMistakenForType(prop);
    if (written === null) return;

    this.error(
      `'${prop.name.name}: ${written}' declares a field of type ${written}, not the value ${written}`,
      prop.span,
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      `An uppercase name in a value position is read as a type: quote it — ${prop.name.name}: "${written}"`
    );
  }

  /** The enum value `prop` wrote where a type was parsed, or null. */
  private enumValueMistakenForType(
    prop: AST.PropertyDeclaration
  ): string | null {
    const enums: Readonly<Record<string, readonly string[]>> = {
      tone: TONES,
      depth: DEPTH_LEVELS,
      verbosity: VERBOSITY_LEVELS,
      output_format: OUTPUT_FORMATS,
      outputFormat: OUTPUT_FORMATS,
      tier: PERSONA_TIERS,
      context: CONTEXT_SIZES,
    };
    const allowed = enums[prop.name.name];
    if (!allowed || prop.type?.kind !== 'TypeReference') return null;
    const parts = (prop.type as AST.TypeReference).typeName.parts;
    const written = parts.length === 1 ? parts[0].name : null;
    return written && allowed.includes(written) ? written : null;
  }

  /**
   * A property's declared type is a type, and its value has that type.
   *
   * `y: Int = "nope"` and `helper: Helperzz` passed in a persona, a team and a
   * skill, while the same unknown name in a `type` alias or a workflow `input`
   * was E_TYPE_002: the annotation was never resolved, and the value never
   * compared with it. Run in the checking pass, so a type or persona declared
   * later in the file resolves.
   *
   * Under a declared type the value is an expression checked against it, so a
   * bare name is a reference — to a sibling property (`y: Float = x`), or
   * E_TYPE_002 when nothing declares it. Without one, a bare name stays a word
   * — `tone: friendly` — which is how every enum-valued property is written.
   */
  private checkPropertyTypes(members: readonly AST.ASTNode[]): void {
    const properties = members.filter(
      (member): member is AST.PropertyDeclaration =>
        member.kind === 'PropertyDeclaration'
    );

    // Each property's type, declared or read from a literal, so a sibling can
    // name it. Resolved once: the same annotation is never reported twice.
    const declared = new Map<AST.PropertyDeclaration, Type>();
    const scope = this.createScope(this.currentScope, 'properties');
    for (const prop of properties) {
      let type: Type = BuiltinTypes.Any;
      if (prop.type && this.isCheckableAnnotation(prop)) {
        type = this.resolveTypeNode(prop.type);
        declared.set(prop, type);
      } else if (prop.initializer && isLiteralNode(prop.initializer)) {
        type = this.inferExpressionType(prop.initializer);
      }
      scope.define({
        name: prop.name.name,
        kind: 'variable',
        type,
        declaration: prop,
        span: prop.span,
        exported: false,
        mutable: false,
      });
    }

    const saved = this.currentScope;
    this.currentScope = scope;
    try {
      for (const [prop, type] of declared) {
        this.checkPropertyValue(prop, type);
      }
    } finally {
      this.currentScope = saved;
    }
  }

  /**
   * Whether a property's annotation is a type to resolve: not an enum value
   * mistaken for one (`output_format: ADR`, reported on its own), and not a
   * name an `import` binds, whose failure is already reported at the import.
   */
  private isCheckableAnnotation(prop: AST.PropertyDeclaration): boolean {
    if (this.enumValueMistakenForType(prop) !== null) return false;
    const type = prop.type;
    if (type?.kind !== 'TypeReference') return true;
    const parts = (type as AST.TypeReference).typeName.parts;
    const name = parts.length === 1 ? parts[0]!.name : null;
    return !(
      name !== null &&
      this.importedNames.has(name) &&
      !this.currentScope.lookup(name)
    );
  }

  private checkPropertyValue(prop: AST.PropertyDeclaration, declared: Type) {
    const value = prop.initializer;
    if (!value || isRefusedImperative(value)) return;

    const actual = this.checkExpression(value);
    if (!actual.isAssignableTo(declared)) {
      this.error(
        `'${prop.name.name}' is declared ${declared.toString()}, and its value is ${actual.toString()}`,
        value.span,
        ErrorCode.TYPE_NOT_ASSIGNABLE,
        `Write a value of type ${declared.toString()}, or change the declared type. PCL converts nothing: "3" is not 3, and 3.14 is not an Int`
      );
    }
  }

  /**
   * One of a closed set of identifiers, e.g. `tone: direct`.
   *
   * All four vocabularies report as **errors**. `output_format` already did;
   * `tone`, `depth` and `verbosity` were warnings, and the runtime accepted
   * whatever they said — `tone: nonsense` reached the system prompt verbatim,
   * and an invalid `depth` made the depth instruction **disappear**, because the
   * guidance table has no entry for a value that is not a `Depth`. A closed set
   * that is only a suggestion is not a closed set.
   */
  private checkEnumProperty(
    prop: AST.PropertyDeclaration,
    allowed: readonly string[],
    label: string,
    severity: 'error' | 'warning'
  ): void {
    const value = prop.initializer;
    // Refused with its own code (ADR-025 D2): `tone: a ? b : c` is not also
    // an invalid tone.
    if (value && isRefusedImperative(value)) return;
    const given =
      value?.kind === 'Identifier'
        ? (value as AST.Identifier).name
        : value?.kind === 'StringLiteral'
          ? (value as AST.StringLiteral).value
          : null;

    if (given !== null && allowed.includes(given)) return;

    const report = severity === 'error' ? this.error : this.warning;
    report.call(
      this,
      `Invalid ${label}${given ? ` '${given}'` : ''}: expected one of ${allowed.join(', ')}`,
      value?.span ?? prop.span,
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      `Write one of the accepted values, e.g. ${label}: ${allowed[0]}`
    );
  }

  private collectTeam(decl: AST.TeamDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    // Personas only: a member that is a team is refused by `checkTeam`.
    const members: PersonaType[] = [];
    let primary: PersonaType | undefined;

    for (const member of decl.body.members) {
      if (member.kind === 'TeamMembersDeclaration') {
        const membersDecl = member as AST.TeamMembersDeclaration;
        for (const ref of membersDecl.members) {
          const symbol = this.lookupCollectingAhead(
            this.getPersonaRefName(ref)
          );
          if (symbol?.type instanceof PersonaType) members.push(symbol.type);
        }
      } else if (member.kind === 'TeamPrimaryDeclaration') {
        const primaryDecl = member as AST.TeamPrimaryDeclaration;
        const symbol = this.lookupCollectingAhead(
          this.getPersonaRefName(primaryDecl.primary)
        );
        if (symbol?.type instanceof PersonaType) {
          primary = symbol.type;
        }
      }
    }

    const type = new TeamType(name, members, primary);

    this.currentScope.define({
      name,
      kind: 'team',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectWorkflow(decl: AST.WorkflowDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    let inputType: Type = BuiltinTypes.Any;
    let outputType: Type = BuiltinTypes.Any;

    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowInputDeclaration') {
        inputType = this.resolveTypeNode(
          (member as AST.WorkflowInputDeclaration).type
        );
      } else if (member.kind === 'WorkflowOutputDeclaration') {
        outputType = this.resolveTypeNode(
          (member as AST.WorkflowOutputDeclaration).type
        );
      }
    }

    const type = new WorkflowType(name, inputType, outputType);

    this.currentScope.define({
      name,
      kind: 'workflow',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectTypeAlias(decl: AST.TypeDeclaration): void {
    const name = decl.id.name;

    // Collected earlier, on demand, by a reference that came before it.
    if (this.collectedAliases.has(decl)) return;
    if (this.refuseBuiltInTypeName(decl.id)) return;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate type declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    this.collectedAliases.add(decl);
    this.aliasesBeingResolved.push(decl);
    let type: Type;
    try {
      type =
        decl.typeParameters.length > 0
          ? this.resolveGenericAliasBody(decl)
          : this.resolveTypeNode(decl.type);
    } finally {
      this.aliasesBeingResolved.pop();
    }

    this.currentScope.define({
      name,
      kind: 'type',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  /**
   * Resolves the body of `type Box<T> = …` with `T` in scope, and records the
   * parameters for instantiation. The parameters live in a scope of their
   * own, so they shadow an outer name only inside the body.
   *
   * A parameter's constraint and default are resolved where the parameters
   * before it are already in scope (`type P<A, B = Array<A>>`). A parameter
   * without a default after one with a default is refused: no reference could
   * supply the second while omitting the first, so the default could never
   * apply.
   */
  private resolveGenericAliasBody(decl: AST.TypeDeclaration): Type {
    const previous = this.currentScope;
    this.currentScope = this.createScope(previous, `type ${decl.id.name}`);
    try {
      const parameters: TypeVariable[] = [];
      let defaulted: AST.TypeParameter | null = null;
      for (const param of decl.typeParameters) {
        const name = param.name.name;
        if (this.currentScope.hasLocal(name)) {
          this.error(
            `Duplicate type parameter '${name}' in '${decl.id.name}'`,
            param.span,
            ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
            'Give each type parameter its own name'
          );
          continue;
        }
        if (defaulted && !param.default) {
          this.error(
            `Type parameter '${name}' has no default but follows '${defaulted.name.name}', which has one`,
            param.span,
            ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
            `Move '${name}' before every parameter with a default, or give it a default too`
          );
        }
        if (param.default) defaulted = param;
        const variable = new TypeVariable(
          name,
          param.constraint ? this.resolveTypeNode(param.constraint) : undefined,
          param.default ? this.resolveTypeNode(param.default) : undefined
        );
        parameters.push(variable);
        this.currentScope.define({
          name,
          kind: 'type',
          type: variable,
          declaration: param,
          span: param.span,
          mutable: false,
        });
        this.currentScope.defineType(name, variable);
      }
      this.genericAliasParameters.set(decl, parameters);
      return this.resolveTypeNode(decl.type);
    } finally {
      this.currentScope = previous;
    }
  }

  /**
   * `type Result = …`, `enum Set { … }`: a name the language defines (ADR-072
   * D10). It resolved to the built-in before any declaration, so the
   * declaration was unreachable — accepted, and read by nothing.
   */
  private refuseBuiltInTypeName(id: AST.Identifier): boolean {
    if (!BUILT_IN_GENERIC_TYPE_NAMES.includes(id.name)) return false;
    this.error(
      `'${id.name}' is a built-in type and cannot be declared`,
      id.span,
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
      `Rename it: ${id.name} is a built-in type`
    );
    return true;
  }

  private collectInterface(decl: AST.InterfaceDeclaration): void {
    const name = decl.id.name;
    if (this.refuseBuiltInTypeName(decl.id)) return;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate interface declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    const members = new Map<string, ObjectTypeMember>();

    for (const member of decl.members) {
      if (member.kind === 'PropertySignature') {
        const prop = member as AST.PropertySignature;
        const propName =
          typeof prop.name === 'string'
            ? prop.name
            : prop.name.kind === 'Identifier'
              ? prop.name.name
              : prop.name.value;
        members.set(propName, {
          name: propName,
          type: this.resolveTypeNode(prop.type),
          optional: prop.optional,
          readonly: prop.readonly,
        });
      } else if (member.kind === 'MethodSignature') {
        const method = member as AST.MethodSignature;
        const params: FunctionParameter[] = method.parameters.map((p) => ({
          name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
          type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
          optional: p.optional,
          rest: p.rest,
        }));
        members.set(method.name.name, {
          name: method.name.name,
          type: new FunctionType(
            params,
            this.resolveTypeNode(method.returnType)
          ),
          optional: method.optional,
          readonly: false,
        });
      }
    }

    const type = new ObjectType(members);

    this.currentScope.define({
      name,
      kind: 'interface',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  /**
   * Every enum of a statement list, before anything else in it. An enum names
   * nothing — its members are literals (E_SEMANTIC_134) — so it can always be
   * collected first, and a type, an interface or a workflow `input` naming
   * one declared further down is no longer `E_TYPE_002`, as an alias is not.
   */
  private collectEnumsFirst(statements: readonly AST.Statement[]): void {
    for (const statement of statements) {
      const declaration =
        statement.kind === 'ExportDeclaration'
          ? (statement as AST.ExportDeclaration).declaration
          : statement;
      if (declaration?.kind === 'EnumDeclaration') {
        this.collectEnum(declaration as AST.EnumDeclaration);
      }
    }
  }

  private collectEnum(decl: AST.EnumDeclaration): void {
    const name = decl.id.name;

    if (this.collectedEnums.has(decl)) return;
    this.collectedEnums.add(decl);
    if (this.refuseBuiltInTypeName(decl.id)) return;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate enum declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    if (decl.members.length === 0) {
      this.error(
        `Enum '${name}' declares no member`,
        decl.span,
        ErrorCode.SEMANTIC_EMPTY_ENUM,
        `List the values it admits, e.g. enum ${name} { First, Second }. An enum with no member is a type no value has: every field declared with it would refuse every input`
      );
    }

    const memberTypes = this.enumMemberTypes(decl);
    const type = new EnumType(
      name,
      [...memberTypes.keys()].map((member) => member.name.name),
      [...memberTypes.values()]
    );

    this.currentScope.define({
      name,
      kind: 'enum',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);

    // Each member, as `Enum.Member`: what a qualified reference resolves to.
    // A member named twice was refused; its second spelling defines nothing.
    for (const [member, memberType] of memberTypes) {
      this.currentScope.define({
        name: `${name}.${member.name.name}`,
        kind: 'variable',
        type: memberType,
        declaration: member,
        span: member.span,
        exported: false,
        mutable: false,
      });
    }
  }

  /**
   * Each member's type: the literal of its value. A value that is not a
   * string, integer or boolean literal is refused, never read as the member's
   * name (E_SEMANTIC_134). A member named twice, or two members of one value,
   * are refused at the second (E_SEMANTIC_104), as a union listing one literal
   * twice is: `enum C { A, B = "A" }` made `C.B` the same value as `C.A`, so
   * a condition comparing with one held for the other.
   */
  private enumMemberTypes(
    decl: AST.EnumDeclaration
  ): Map<AST.EnumMember, Type> {
    const name = decl.id.name;
    const memberTypes = new Map<AST.EnumMember, Type>();
    const names = new Set<string>();
    const values = new Map<AST.LiteralTypeValue, string>();
    for (const member of decl.members) {
      const memberName = member.name.name;
      if (names.has(memberName)) {
        this.error(
          `Enum '${name}' declares the member '${memberName}' twice`,
          member.name.span,
          ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
          `Remove one '${memberName}', or rename it: ${name}.${memberName} must name one value`
        );
        continue;
      }
      names.add(memberName);

      const value = AST.enumMemberValue(member);
      if (value === null) {
        // `a = c ? 1 : 2` is refused as imperative (E_SEMANTIC_063), once.
        if (member.initializer && isRefusedImperative(member.initializer)) {
          memberTypes.set(member, BuiltinTypes.Any);
          continue;
        }
        this.error(
          `Enum member '${name}.${memberName}' has a value that is not a string, integer or boolean literal`,
          member.initializer?.span ?? member.span,
          ErrorCode.SEMANTIC_ENUM_VALUE_NOT_LITERAL,
          `Write a literal, e.g. ${memberName} = "${memberName}" or ${memberName} = 1, or no value to use the name itself. An enum value is decided as written: nothing is computed, and a float is not a literal type`
        );
        memberTypes.set(member, BuiltinTypes.Any);
        continue;
      }

      const holder = values.get(value);
      if (holder !== undefined) {
        this.error(
          `Enum '${name}' gives '${memberName}' the value ${AST.literalSetSource([value])}, which '${holder}' already has`,
          member.initializer?.span ?? member.name.span,
          ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
          `Give each member its own value: two members of one value are one member under two names, and a comparison with either holds for both`
        );
      } else {
        values.set(value, memberName);
      }
      memberTypes.set(member, literalTypeOf(value));
    }
    return memberTypes;
  }

  private collectSkill(decl: AST.SkillDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate skill declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    const items: string[] = [];
    for (const member of decl.body.members) {
      if (member.kind === 'SkillItemsDeclaration') {
        for (const item of (member as AST.SkillItemsDeclaration).items) {
          items.push(item.value);
        }
      }
    }

    const type = new SkillType(name, items);

    this.currentScope.define({
      name,
      kind: 'skill',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  /**
   * `import { A, B } from "./lib.pcl"` (ADR-037).
   *
   * Each name is bound to **the symbol of the imported file** — its type and
   * its declaration — so an imported persona is a team member like a local one
   * (D6). What that declaration names in turn resolves in its own file's
   * closure (`followingLookup`), never here.
   */
  private collectImport(decl: AST.ImportDeclaration): void {
    const source = decl.source.value;

    // The form is refused first, and whatever the file: a default, a
    // namespace, a renaming or a type-only import means nothing in PCL
    // wherever it points (ADR-037 D1).
    const named: AST.ImportNamedSpecifier[] = [];
    for (const spec of decl.specifiers) {
      const refused = importFormRefusal(spec);
      if (refused) {
        this.error(
          refused.message,
          spec.span,
          ErrorCode.SEMANTIC_IMPORT_FORM_REFUSED,
          refused.suggestion
        );
        continue;
      }
      named.push(spec as AST.ImportNamedSpecifier);
    }
    // Nothing left to bind: the refusals above are the whole mistake.
    if (named.length === 0 && decl.specifiers.length > 0) return;

    if (!this.imports) {
      this.error(
        `'import' needs a file to resolve "${source}" from, and this program has none`,
        decl.source.span,
        ErrorCode.SEMANTIC_IMPORT_UNRESOLVED,
        'An import names a file of the project it sits in. Check or run the file from its project (pcl check, pcl run); a program sent over HTTP or published to a registry cannot import'
      );
      return;
    }

    const resolution = this.imports.resolve(source);
    if (!resolution.ok) {
      this.error(
        resolution.message,
        decl.source.span,
        resolution.code,
        resolution.suggestion
      );
      return;
    }
    const file = resolution.file;
    if (file.failed) {
      this.error(
        `"${source}" does not compile: its own diagnostics are reported against ${file.display}`,
        decl.source.span,
        ErrorCode.SEMANTIC_IMPORT_FAILED,
        `Fix ${file.display} first; nothing it declares is loaded while it has errors`
      );
    }
    for (const [name, symbol] of file.closure) {
      this.foreignClosure.set(name, symbol);
      if (symbol.declaration) this.foreignDeclarations.add(symbol.declaration);
    }

    for (const spec of named) {
      const name = spec.imported.name;
      const symbol = file.scope.symbols.get(name);
      if (!file.exports.has(name) || !symbol) {
        this.reportNotExported(name, spec.span, file, symbol);
        // A declared but private name is still bound: the refusal above is
        // the mistake, and every use of the name must not repeat it.
        if (symbol?.declaration) {
          this.currentScope.define({ ...symbol, exported: false }, true);
        }
        continue;
      }
      this.currentScope.define({ ...symbol, exported: false }, true);
    }
  }

  private reportNotExported(
    name: string,
    span: Span,
    file: ImportedFile,
    symbol: Symbol | undefined
  ): void {
    const exported = [...file.exports].sort();
    const offer =
      exported.length > 0
        ? `It exports: ${exported.join(', ')}`
        : 'It exports nothing';
    if (symbol?.declaration) {
      this.error(
        `'${name}' is declared in ${file.display} but not exported`,
        span,
        ErrorCode.SEMANTIC_IMPORT_NOT_EXPORTED,
        `Write \`export\` before its declaration in ${file.display} (ADR-035). ${offer}`
      );
      return;
    }
    // A member of a module is not imported by name: the local name would
    // differ from the one it runs under, the renaming ADR-037 D1 refuses
    // (ADR-041 D8). The module is imported, and the member named by path.
    const [inModule] = modulePathsDeclaring(
      declarationScopeOf(file.scope),
      name
    );
    if (inModule !== undefined) {
      const module = inModule.path.slice(0, inModule.path.indexOf('::'));
      const exportedModule = file.exports.has(module);
      this.error(
        `'${name}' is declared in module ${inModule.path.slice(0, inModule.path.lastIndexOf('::'))} of ${file.display}: a module member is not imported by name`,
        span,
        ErrorCode.SEMANTIC_IMPORT_NOT_EXPORTED,
        `Write import { ${module} } from "…" and name it ${inModule.path}` +
          (exportedModule
            ? ''
            : `; module ${module} must be exported first (export module ${module})`) +
          (inModule.exported
            ? ''
            : `; '${name}' must be exported from its module`)
      );
      return;
    }
    this.error(
      `${file.display} declares no '${name}'`,
      span,
      ErrorCode.SEMANTIC_IMPORT_NOT_EXPORTED,
      offer
    );
  }

  /**
   * A name met while following a declaration that is not this file's own: an
   * inherited member, or a declaration an `import` brought in (ADR-037 D6).
   * It is resolved here first, then in the closure of the files imported.
   *
   * A name the file itself writes never comes through here: it is resolved
   * in the file's scope, and only there, which is what keeps a non-exported
   * declaration of another file out of reach. An own ancestor that names
   * something invisible is refused where it is checked itself.
   */
  private followingLookup(name: string): Symbol | undefined {
    return this.currentScope.lookup(name) ?? this.foreignClosure.get(name);
  }

  /**
   * True for a declaration another file declared: imported by name, or a
   * member of a module imported — a module's members are reached through the
   * module, never bound here (ADR-041 D8).
   */
  private isForeign(declaration: object): boolean {
    if (this.foreignDeclarations.has(declaration as AST.ASTNode)) return true;
    let scope = scopeOfDeclaration(declaration) ?? null;
    if (scope === null) return false;
    while (scope.parent !== null) scope = scope.parent;
    return scope !== this.globalScope;
  }

  /**
   * A name written by `from`, resolved where `from` is declared (ADR-041 D3):
   * `requires(Careful)` or `extends Root` written by `M::Base` names M's, for
   * any persona that extends `M::Base`. Another file's declaration falls back
   * to the closure of the files imported (ADR-037 D6, ADR-041 D8); a
   * declaration no scope holds — one a rewrite built — to the current scope.
   */
  private lookupFrom(from: object | null, name: string): Symbol | undefined {
    if (from === null) return this.currentScope.lookup(name);
    const declaredIn = scopeOfDeclaration(from);
    if (!this.isForeign(from)) {
      return (declaredIn ?? this.currentScope).lookup(name);
    }
    return declaredIn?.lookup(name) ?? this.followingLookup(name);
  }

  /**
   * The skill a `requires(...)` entry composes, resolved where its clause is
   * written — the one resolution every check of a composed skill reads.
   */
  private requiredSkill(
    written: string,
    by: AST.PersonaDeclaration
  ): AST.SkillDeclaration | null {
    const symbol = this.lookupFrom(by, written);
    return symbol?.kind === 'skill' &&
      symbol.declaration?.kind === 'SkillDeclaration'
      ? (symbol.declaration as AST.SkillDeclaration)
      : null;
  }

  /**
   * {@link CapabilityLookups.skillKey} for this analysis: the skill's module
   * path and name. Another file's skill also carries its file — two files'
   * top-level `Careful` are two skills.
   */
  private requiredSkillKey(
    written: string,
    by: AST.PersonaDeclaration
  ): string | null {
    const skill = this.requiredSkill(written, by);
    if (skill === null) return null;
    const path = analyzedSkillPath(skill);
    return this.isForeign(skill)
      ? `${skill.span.source ?? ''}\u0000${path}`
      : path;
  }

  private collectExport(decl: AST.ExportDeclaration): void {
    const refused = exportFormRefusal(decl);
    if (refused) {
      this.error(
        refused.message,
        refused.span,
        ErrorCode.SEMANTIC_IMPORT_FORM_REFUSED,
        refused.suggestion
      );
      return;
    }

    if (decl.declaration) {
      this.collectStatement(decl.declaration);
      // Mark as exported
      if ('id' in decl.declaration && decl.declaration.id) {
        const name = (decl.declaration.id as AST.Identifier).name;
        const symbol = this.currentScope.symbols.get(name);
        if (symbol) {
          const exportedSymbol = {
            ...symbol,
            exported: true,
          };
          this.currentScope.define(exportedSymbol);
        }
      }
    }

    // Handle export specifiers (export { foo, bar })
    for (const spec of decl.specifiers) {
      if (spec.kind === 'ExportSpecifier') {
        const named = spec as AST.ExportSpecifier;
        const localName = named.local.name;

        // `export { A }` declares nothing: it names a declaration that must
        // exist in this scope (ADR-035), and makes it importable (ADR-037 D5).
        const symbol = this.currentScope.symbols.get(localName);
        if (!symbol) {
          this.error(
            `Cannot export '${localName}': symbol not found`,
            spec.span,
            ErrorCode.TYPE_UNKNOWN,
            `Declare '${localName}' in this file, or remove it from the export list`,
            { kind: 'unknown-export', name: localName }
          );
          continue;
        }
        this.currentScope.define({ ...symbol, exported: true });
      }
    }
  }

  private collectModule(decl: AST.ModuleDeclaration): void {
    const name = decl.id.name;
    // Collected ahead of its statement when a path named it first.
    if (this.moduleScopes.has(decl)) return;

    // One name, one declaration per scope, a module included (ADR-041 D5): a
    // reopened module would scatter its members and exports, and the runtime
    // kept one copy in silence; a module sharing its name with another
    // declaration makes a path's head — and an ADR-040 key `Name::tool` —
    // mean either. The body is still collected, in a scope of its own, so
    // what is wrong inside it is reported too.
    const clash = this.currentScope.symbols.get(name);
    if (clash) {
      this.error(
        clash.kind === SymbolKind.Module
          ? `Duplicate declaration: module ${name} is declared twice in this scope`
          : `Duplicate declaration: module ${name} shares its name with ${clash.kind} ${name}`,
        decl.id.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        clash.kind === SymbolKind.Module
          ? `A module is not reopened: merge the two bodies into one module ${name} { … }`
          : `Rename the module or the ${clash.kind}: a path ${name}::X must name one thing`
      );
    }

    // Create module scope
    const moduleScope = this.createScope(this.currentScope, name);
    const outerPath = declarationScopeOf(this.currentScope).path;
    moduleScope.modulePath = [...outerPath, name];
    this.moduleScopes.set(decl, moduleScope);
    const savedScope = this.currentScope;
    this.currentScope = moduleScope;

    // Collect module contents. A module's personas inherit within the module:
    // `extends` resolves against the enclosing scope, so the index is the
    // module's own statement list.
    //
    // The module is named before its body is collected, so a path through it
    // (`A::B::Y` written inside `B`) resolves during collection too. It
    // carries the scope it opens: an importer enters the module through its
    // symbol, in the file that declared it.
    if (!clash) {
      savedScope.define({
        name,
        kind: SymbolKind.Module,
        type: BuiltinTypes.Any,
        declaration: decl,
        span: decl.span,
        scope: moduleScope,
        exported: false,
        mutable: false,
      });
    }

    this.pendingDeclarations.push(indexDeclarations(moduleScope, decl.body));
    this.collectEnumsFirst(decl.body);
    for (const stmt of decl.body) {
      if (stmt.kind === 'ImportDeclaration') {
        // `import` is a statement of a file (ADR-041 D8): what a file imports
        // is visible in every module of it, the file scope being their parent.
        this.error(
          `'import' inside module ${name}: an import is written at the top of the file`,
          stmt.span,
          ErrorCode.SEMANTIC_IMPORT_FORM_REFUSED,
          `Move it to the top of the file: the members of module ${name} see every name the file imports`
        );
        continue;
      }
      this.collectStatement(stmt);
    }
    this.pendingDeclarations.pop();

    this.currentScope = savedScope;
  }

  /**
   * Every path a program writes, resolved in the scope it is written in
   * (ADR-041 D3, D4). One that does not resolve past its head is
   * E_SEMANTIC_137, spanning the path up to the segment that names nothing;
   * an unknown head is left to the position, whose code it is.
   *
   * Structural, like the refused-forms walk, so no reference position can be
   * forgotten: a path is a `QualifiedIdentifier` wherever the grammar lets
   * one be written. Two positions read `::` otherwise — a `capabilities:`
   * entry whose head is a persona or an interface is an owned key (ADR-040),
   * and a workflow step whose head is a persona, team or workflow is the
   * composition `A :: B` (D6).
   */
  private checkPathReferences(program: AST.Program): void {
    type Context = PathContext;
    const visit = (node: unknown, scope: Scope, context: Context): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item, scope, context);
        return;
      }
      if (typeof node !== 'object' || node === null) return;
      // A plain object is walked through too: `PersonaReference.ref` is
      // `{ type: 'qualified', path }`, with no kind of its own.
      const kind = (node as { kind?: unknown }).kind;
      switch (kind) {
        case 'ModuleDeclaration': {
          const module = node as AST.ModuleDeclaration;
          visit(module.body, this.moduleScopes.get(module) ?? scope, context);
          return;
        }
        // A decorator and `@lib::x` are refused whole (ADR-039).
        case 'Decorator':
        case 'RefSkill':
          return;
        case 'PersonaCapabilitiesDeclaration':
          visit(
            (node as AST.PersonaCapabilitiesDeclaration).capabilities,
            scope,
            'capability'
          );
          return;
        case 'WorkflowPersonaRef':
          visit((node as AST.WorkflowPersonaRef).ref, scope, 'step');
          return;
        case 'TypeReference': {
          const reference = node as AST.TypeReference;
          visit(reference.typeName, scope, context);
          visit(reference.typeArguments, scope, 'reference');
          return;
        }
        case 'QualifiedIdentifier':
          this.checkPath(node as AST.QualifiedIdentifier, scope, context);
          return;
        // `Review::Channel.Email`: a path in a value (ADR-041 A5).
        case 'MemberExpression': {
          const member = node as AST.MemberExpression;
          if (member.object.kind === 'QualifiedIdentifier') {
            this.checkPath(member.object, scope, 'value');
            return;
          }
          break;
        }
        // A position that keeps the reference as one Identifier, its name the
        // path as written: route(Review::R), a weights key, agent(Review::P).
        case 'WorkflowRouteExpr':
          this.checkPath(
            asPath((node as AST.WorkflowRouteExpr).router),
            scope,
            'reference'
          );
          return;
        case 'TeamWeightEntry':
          this.checkPath(
            asPath((node as AST.TeamWeightEntry).member),
            scope,
            'reference'
          );
          return;
        case 'ApprovalAgent':
          this.checkPath(
            asPath((node as AST.ApprovalAgent).persona),
            scope,
            'reference'
          );
          return;
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'span' || key === 'comments') continue;
        visit(value, scope, context);
      }
    };
    visit(program.statements, this.globalScope, 'reference');
  }

  private checkPath(
    path: AST.QualifiedIdentifier,
    scope: Scope,
    context: PathContext
  ): void {
    if (path.parts.length < 2) return;
    const from = declarationScopeOf(scope);
    const written = path.parts.map((part) => part.name);
    // A value is no owned key (ADR-040): `Critic::search.x` is a path.
    if (context === 'value') {
      this.reportPathRefusal(path, resolveDeclarationName(from, written));
      return;
    }
    if (context === 'step') {
      const head = lookupBare(from, written[0]!);
      if (head !== null && head.entry.module === null) {
        const type = head.entry.declaration.type;
        const composed =
          type instanceof PersonaType ||
          type instanceof TeamType ||
          type instanceof WorkflowType;
        if (composed) return;
      }
    }
    const resolved = resolveReference(from, written.join('::'));
    // A head that is a persona or an interface makes an owned key (ADR-040);
    // one the capability rules do not know is theirs to report.
    if (
      !resolved.ok &&
      context === 'capability' &&
      resolved.reason === 'not-a-module'
    ) {
      return;
    }
    this.reportPathRefusal(path, resolved);
  }

  /** E_SEMANTIC_137 at the path up to the failing segment; nothing when it resolved. */
  private reportPathRefusal(
    path: AST.QualifiedIdentifier,
    resolved: DeclarationResolution<Symbol>
  ): void {
    if (resolved.ok) return;
    const diagnostic = describePathRefusal(resolved);
    if (diagnostic === null) return;
    const failing = path.parts[resolved.segment] ?? path.parts[0]!;
    const span: Span = { ...path.span, end: failing.span.end };
    const refused = new Set([spanKey(path.span), spanKey(span)]);
    for (const key of refused) this.refusedPathSpans.add(key);
    // A position resolved during collection — a workflow's `input` type —
    // may already have reported the name as unknown: that report is the
    // same mistake seen without its cause, and is withdrawn.
    this.errors = this.errors.filter(
      (error) =>
        error.span === undefined ||
        error.code === ErrorCode.SEMANTIC_PATH_UNRESOLVED ||
        !refused.has(spanKey(error.span))
    );
    this.error(
      diagnostic.message,
      span,
      diagnostic.code,
      diagnostic.suggestion
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Checking
  // ─────────────────────────────────────────────────────────────────────────────

  private checkProgram(program: AST.Program): void {
    this.importedNames = new Set(
      program.statements.flatMap((stmt) =>
        stmt.kind === 'ImportDeclaration'
          ? (stmt as AST.ImportDeclaration).specifiers.map((s) => s.local.name)
          : []
      )
    );
    for (const stmt of program.statements) {
      this.checkStatement(stmt);
    }
  }

  private checkStatement(stmt: AST.Statement): void {
    switch (stmt.kind) {
      case 'PersonaDeclaration':
        this.checkPersona(stmt as AST.PersonaDeclaration);
        break;
      case 'TeamDeclaration':
        this.checkTeam(stmt as AST.TeamDeclaration);
        break;
      case 'WorkflowDeclaration':
        this.checkWorkflow(stmt as AST.WorkflowDeclaration);
        break;
      case 'RouterDeclaration':
        this.checkRouter(stmt as AST.RouterDeclaration);
        break;
      case 'ExperimentDeclaration':
        this.checkExperiment(stmt as AST.ExperimentDeclaration);
        break;
      case 'StateMachineDeclaration':
        this.checkStateMachine(stmt as AST.StateMachineDeclaration);
        break;
      case 'SkillDeclaration':
        this.checkSkillMembers(stmt as AST.SkillDeclaration);
        break;
      case 'InterfaceDeclaration':
        this.checkInterface(stmt as AST.InterfaceDeclaration);
        break;
      // `export` is visibility, never a reason to skip a check (ADR-035): an
      // exported team was collected and never checked, so a member nobody
      // declared passed. What it carries is checked as itself.
      case 'ExportDeclaration': {
        const inner = (stmt as AST.ExportDeclaration).declaration;
        if (inner) this.checkStatement(inner);
        break;
      }
      // A module is checked in the scope it was collected in.
      case 'ModuleDeclaration':
        this.checkModule(stmt as AST.ModuleDeclaration);
        break;
      case 'ConstDeclaration':
        this.checkConstantType(stmt as AST.ConstDeclaration);
        break;
      // Variables, control statements, blocks and bare expressions have no
      // arm: each was refused with its span before this pass (ADR-025 D2),
      // and checking inside one would only cascade diagnostics out of code
      // nothing runs. A `fn` has none either: the desugar turned it into a
      // capability before this pass (ADR-026 D2).
      case 'CommandStatement':
        this.checkCommandStatement(stmt as AST.CommandStatement);
        break;
    }
  }

  /**
   * An interface's `extends` clause and the capabilities it provides
   * (ADR-040): an unknown parent (`E_SEMANTIC_036`), a cycle (`032`), a `fn`
   * redefining an inherited one with another shape (`130`) and two parents
   * providing one tool (`129`) — reported here, once, whether or not anything
   * implements the interface.
   */
  private checkInterface(decl: AST.InterfaceDeclaration): void {
    const { problems } = resolveInterfaceCapabilities(
      decl,
      this.inheritanceLookups()
    );
    for (const problem of problems) {
      if (!isCapabilityInheritanceProblem(problem)) continue;
      // A problem of an ancestor interface is reported at that interface —
      // except a cycle, which every interface on it is part of, each at the
      // clause of its own that closes it.
      if (
        problem.owner !== decl.id.name &&
        problem.kind !== 'interface-cycle'
      ) {
        continue;
      }
      const described = describeCapabilityProblem(problem);
      this.error(
        described.message,
        problem.span,
        described.code,
        described.suggestion
      );
    }
  }

  private checkModule(decl: AST.ModuleDeclaration): void {
    const scope = this.moduleScopes.get(decl);
    // Collected before it is checked, always: `analyze` runs the passes in
    // order. A module with no scope would be a broken pass order, and checking
    // it in the wrong scope would resolve its names against the file's.
    if (!scope) {
      throw new Error(
        `Module "${decl.id.name}" was not collected before it was checked`
      );
    }
    const savedScope = this.currentScope;
    this.currentScope = scope;
    try {
      for (const stmt of decl.body) this.checkStatement(stmt);
    } finally {
      this.currentScope = savedScope;
    }
  }

  /**
   * A command in a `.pcl` file is refused (ADR-007 D1).
   *
   * The grammar accepts one — it always has — but a command is an operation on
   * a live runtime, and a file that activated and reconfigured as it loaded
   * would make *loading* an action. That is the property the language exists
   * not to have: `pcl check` can say what a file means precisely because
   * reading it does nothing.
   */
  private checkCommandStatement(stmt: AST.CommandStatement): void {
    this.error(
      'A command cannot appear in a PCL file',
      stmt.span,
      ErrorCode.SEMANTIC_COMMAND_IN_FILE,
      'Commands drive a live runtime: run it with `pcl repl`, `pcl run`, or Runtime.execute(). A file declares; it does not act'
    );
  }

  /**
   * A persona written in the ARAL manifest shape. PCL can express every section
   * but acts on few of them, so the sections it will not honour are listed once
   * — a declaration that changes nothing must never pass unremarked.
   */
  private checkAralManifest(decl: AST.PersonaDeclaration): void {
    const sections = new Map<string, AST.PropertyDeclaration>();
    for (const member of decl.body.members) {
      if (member.kind !== 'PropertyDeclaration') continue;
      const prop = member as AST.PropertyDeclaration;
      if (isAralSection(prop.name.name)) sections.set(prop.name.name, prop);
    }
    if (sections.size === 0) return;

    for (const [name, prop] of sections) {
      this.checkAralSectionShape(name, prop);
    }

    // A key PCL applies, declared in a shape PCL cannot read, would extract to
    // nothing and leave the persona running with no enforcement at all. Fail
    // closed: a governance declaration that cannot be honoured is an error, not
    // a shrug (ADR-005 D8).
    for (const problem of unreadableAppliedKeys(decl)) {
      const headline =
        problem.kind === 'partial'
          ? `Some entries of ARAL '${problem.key}' cannot be read, and would be dropped without enforcement`
          : problem.kind === 'invalid-id'
            ? `ARAL '${problem.key}' contains an id PCL could never enforce`
            : `ARAL '${problem.key}' is declared in a shape PCL cannot read, so it would enforce nothing`;

      this.error(
        headline,
        problem.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `PCL applies this key, so it must be enforceable: write ${problem.expected}`
      );
    }

    // A section is reported key by key, never en bloc (ADR-005 D8): what this
    // *file* gets enforcement for depends on the values it wrote, so the
    // report is built from the extraction the runtime will perform, not from
    // the section names alone.
    const applied = new Set(extractAralEnforcement(decl).appliedKeys);

    // `audit.auditability` decides what the sealed log journals (ADR-029 D6):
    // one that cannot be read is refused, never read as "no audit".
    for (const problem of auditDeclarationProblems(decl)) {
      this.error(
        problem.message,
        problem.span,
        problem.kind === 'malformed'
          ? ErrorCode.SEMANTIC_AUDIT_MALFORMED
          : ErrorCode.SEMANTIC_AUDIT_CONTRADICTION,
        problem.suggestion
      );
    }

    const carried: string[] = [];
    const details: string[] = [];

    for (const [name, prop] of sections) {
      const entry = ARAL_PERSONA_SECTIONS.get(name)!;
      const appliedHere = [...applied]
        .filter((key) => key.startsWith(`${name}.`))
        .sort();

      for (const key of appliedHere) {
        const status = aralKeyStatus(name, key.slice(name.length + 1));
        details.push(`${key} is applied: ${status!.note}`);
      }

      // Only the keys this file declared and that nothing honours make the
      // section carried. A `tools:` section reduced to an enforced allowlist
      // is not "carried", and saying so would be as wrong as the reverse.
      const unhonoured = this.declaredAralKeys(prop).filter(
        (key) =>
          !applied.has(`${name}.${key}`) &&
          ![...applied].some((path) => path.startsWith(`${name}.${key}.`))
      );
      if (entry.status !== 'carried' || unhonoured.length === 0) continue;

      carried.push(name);
      details.push(`${name} (${unhonoured.join(', ')}): ${entry.note}`);
    }

    // A warning is owed only when a declared key is carried and nothing
    // honours it. When every declared key is applied there is nothing to fix,
    // and a warning saying so fired on every valid ARAL persona: noise that
    // trains a reader to ignore this code when it does report a carried
    // section. The per-key notes for applied keys still ride along in the
    // details of a real report, where they qualify what is and is not honoured.
    if (carried.length === 0) return;

    const headline = `${carried.length} ARAL section(s) are carried but not honoured by PCL: ${carried.join(', ')}`;

    this.warning(
      headline,
      decl.id.span,
      ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
      details.join('; ')
    );
  }

  /** Top-level field names a section declares, in source order. */
  private declaredAralKeys(prop: AST.PropertyDeclaration): string[] {
    const value = prop.initializer;
    if (value?.kind !== 'ObjectExpression') return [];

    const keys: string[] = [];
    for (const property of (value as AST.ObjectExpression).properties) {
      if (property.kind !== 'ObjectKeyValueProperty') continue;
      const key = property.key;
      if (key.kind === 'Identifier') keys.push((key as AST.Identifier).name);
      else if (key.kind === 'StringLiteral') {
        keys.push((key as AST.StringLiteral).value);
      }
    }
    return keys;
  }

  /** Required fields and closed vocabularies inside one ARAL section. */
  private checkAralSectionShape(
    section: string,
    prop: AST.PropertyDeclaration
  ): void {
    const value = prop.initializer;
    if (!value) return;

    if (value.kind !== 'ObjectExpression') {
      this.error(
        `ARAL section '${section}' must be an object`,
        value.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `Write it as ${section}: { … }`
      );
      return;
    }

    const fields = objectFields(value as AST.ObjectExpression);

    if (section === 'metadata') {
      for (const required of ARAL_REQUIRED_METADATA) {
        if (!fields.has(required)) {
          this.warning(
            `ARAL metadata is missing '${required}'`,
            value.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `aral.persona.v1 requires id, name and version in metadata`
          );
        }
      }
    }

    for (const [field, entry] of fields) {
      const allowed = ARAL_ENUMS.get(`${section}.${field}`);
      if (!allowed) continue;

      const given =
        entry.kind === 'StringLiteral'
          ? (entry as AST.StringLiteral).value
          : entry.kind === 'Identifier'
            ? (entry as AST.Identifier).name
            : null;
      if (given !== null && allowed.includes(given)) continue;

      this.error(
        `Invalid ${section}.${field}${given ? ` '${given}'` : ''}: expected one of ${allowed.join(', ')}`,
        entry.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `aral.persona.v1 fixes this vocabulary, e.g. ${field}: "${allowed[0]}"`
      );
    }
  }

  /**
   * `persona P requires(A, B)` — every fragment must be a declared skill.
   *
   * Resolved here rather than at load: a `requires` naming something that does
   * not exist would otherwise be a persona quietly composed of nothing, which
   * is the shape of defect this language keeps producing. Inheritance used to
   * be refused in this same place; ADR-010 gave it a semantics instead, and
   * `checkPersonaInheritance` below holds it to the rule that keeps it safe.
   */
  private checkRequiredSkills(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): ReadonlyMap<string, { verifier: string; from: string | null }> {
    // The persona's own bindings are the starting point: composition adds
    // checks, it never replaces them (ADR-009 D4).
    const bound = new Map<string, { verifier: string; from: string | null }>();
    for (const member of decl.body.members) {
      if (member.kind === 'PersonaVerifyDeclaration') {
        for (const binding of (member as AST.PersonaVerifyDeclaration)
          .bindings) {
          bound.set(binding.name.name, {
            verifier: binding.verifier.value,
            from: null,
          });
        }
      }
    }

    const composed = new Set<string>();
    this.refuseSkillsComposedTwice(decl, effective);

    // The **effective** fragments: a parent's `requires(...)` is inherited
    // (ADR-010 D4), so an inherited fragment is resolved and conflict-checked
    // exactly like one the persona names itself. Checking only `decl.requires`
    // would let an inherited fragment reach the runtime unanalysed.
    for (const entry of effective.requires) {
      const fragment = entry.reference;
      const name = fragment.typeName.parts.map((part) => part.name).join('::');
      // An inherited `requires(...)` names a skill where its ancestor wrote
      // it (ADR-041 D3): checked against the skill the runtime composes.
      const symbol = this.lookupFrom(entry.declaredBy, name);

      if (!symbol) {
        this.error(
          `Unknown skill: ${name}`,
          fragment.span,
          ErrorCode.SEMANTIC_UNKNOWN_SKILL,
          `'${decl.id.name}' requires a skill that is not declared. Declare skill ${name} { … }, or remove it from requires(...)`
        );
        continue;
      }
      if (symbol.kind !== 'skill') {
        this.error(
          `${name} is not a skill`,
          fragment.span,
          ErrorCode.SEMANTIC_TYPE_MISMATCH,
          `requires(...) composes skill fragments; ${name} is a ${symbol.kind}`
        );
        continue;
      }

      // `requires(A, A)` composes A once, so its bindings are not compared
      // against themselves. Keyed by the skill: two skills written alike are
      // two compositions.
      const composedKey = entry.key ?? name;
      if (composed.has(composedKey)) continue;
      composed.add(composedKey);

      const declaration = symbol.declaration;
      if (declaration?.kind !== 'SkillDeclaration') continue;
      // Named by its path in a conflict: two skills may be written alike.
      const shown = analyzedSkillPath(declaration as AST.SkillDeclaration);
      this.checkFragmentTools(
        decl,
        effective,
        entry.from === null
          ? fragment.span
          : (decl.extends?.span ?? decl.id.span),
        name,
        declaration as AST.SkillDeclaration,
        entry.from
      );
      this.checkFragmentHooks(
        decl,
        fragment.span,
        name,
        declaration as AST.SkillDeclaration
      );

      for (const member of (declaration as AST.SkillDeclaration).body.members) {
        if (member.kind !== 'PersonaVerifyDeclaration') continue;
        for (const binding of (member as AST.PersonaVerifyDeclaration)
          .bindings) {
          const contract = binding.name.name;
          const existing = bound.get(contract);

          if (existing && existing.verifier !== binding.verifier.value) {
            // Decidable, and therefore refused: two verifiers under one
            // contract name would have to be resolved by declaration order,
            // and whichever lost would be a check that stopped running without
            // anyone editing it (ADR-009 D5).
            this.error(
              `Conflicting fragments: '${decl.id.name}' binds contract '${contract}' twice`,
              fragment.span,
              ErrorCode.SEMANTIC_CONFLICTING_FRAGMENTS,
              `${existing.from === null ? `'${decl.id.name}' itself` : `'${existing.from}'`} binds it to '${existing.verifier}' and '${shown}' binds it to '${binding.verifier.value}'. Rename one contract, or require only one of the two fragments`
            );
          } else if (!existing) {
            bound.set(contract, {
              verifier: binding.verifier.value,
              from: shown,
            });
          }
        }
      }
    }

    return bound;
  }

  /**
   * ADR-081 D9: one skill — the same file and SHA-256 — composed twice into
   * one persona is refused, with both places: `requires(A, A)`, a
   * `skills: [ … ]` reference and a `requires` of the same SKILL.md, a
   * reference repeated, or a child recomposing what an ancestor composes.
   * Before ADR-081 the effective resolution dropped the second silently.
   */
  private refuseSkillsComposedTwice(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const seen = new Map<string, { span: Span; by: string | null }>();
    const visit = (
      reference: AST.TypeReference,
      writtenBy: AST.PersonaDeclaration,
      from: string | null,
      span: Span
    ): void => {
      const name = reference.typeName.parts.map((part) => part.name).join('::');
      // Resolved where the clause is written: an ancestor's `Careful` and the
      // persona's own `Careful` may be two skills (ADR-041 D3).
      const skill = this.requiredSkill(name, writtenBy);
      if (skill === null) return;
      const identity = this.skillIdentity(skill);
      const first = seen.get(identity.key);
      if (first === undefined) {
        seen.set(identity.key, { span, by: from });
        return;
      }
      const where = (by: string | null, at: Span) =>
        by === null
          ? `${at.start.line}:${at.start.column}`
          : `inherited from '${by}'`;
      this.error(
        `Persona "${decl.id.name}" composes ${identity.shown} twice (${where(first.by, first.span)} and ${where(from, span)})`,
        span,
        ErrorCode.SEMANTIC_SKILL_COMPOSED_TWICE,
        first.by === null && from === null
          ? `Remove one of the two: a skill is composed once — from skills: [ … ] or from requires(…), not both`
          : `Remove it from '${decl.id.name}': '${first.by ?? from}' already composes it, and a child inherits what its parent composes (ADR-010)`
      );
    };
    // Inherited first (each name once, as the resolution keeps it), then the
    // persona's own clause as written — repeats included.
    for (const entry of effective.requires) {
      if (entry.from === null) continue;
      visit(
        entry.reference,
        entry.declaredBy,
        entry.from,
        decl.extends?.span ?? decl.id.span
      );
    }
    for (const reference of decl.requires ?? []) {
      visit(reference, decl, null, reference.span);
    }
  }

  /**
   * What makes two compositions one skill (ADR-081 D9): for a skill read
   * from a SKILL.md, the file read and its SHA-256; for one declared in a
   * `.pcl`, its declaration — never the name it was written under.
   */
  private skillIdentity(skill: AST.SkillDeclaration): {
    readonly key: string;
    readonly shown: string;
  } {
    const source = skill.source;
    if (source && this.skillSources && !this.isForeign(skill)) {
      const resolution = this.skillSources.resolve(source.specifier.value, {
        onDemand: skill.onDemand === true,
        from: skill.span.source,
      });
      if (resolution.ok) {
        return {
          key: `file\u0000${resolution.skill.provenance}\u0000${resolution.skill.digest}`,
          shown: resolution.skill.provenance,
        };
      }
    }
    if (source?.file != null) {
      return { key: `file\u0000${source.file}`, shown: source.file };
    }
    const path = analyzedSkillPath(skill);
    return {
      key: `declared\u0000${skill.span.source ?? ''}\u0000${path}`,
      shown: `skill ${path}`,
    };
  }

  /**
   * A skill whose `frontmatter` carries hooks is not composed (ADR-053 D4, as
   * for a SKILL.md): PCL runs no hook, and composing the text without them
   * could remove a guard its author relies on. Declaring it is not refused —
   * a skill kept for `pcl skill export` loses nothing — composing it is.
   */
  private checkFragmentHooks(
    decl: AST.PersonaDeclaration,
    span: Span,
    skillName: string,
    skill: AST.SkillDeclaration
  ): void {
    const property = frontmatterProperty(skill);
    if (property?.initializer == null) return;
    const reading = readFrontmatterExpression(property.initializer);
    if (!reading.ok || reading.value.hooks === undefined) return;
    this.error(
      `'${decl.id.name}' requires skill ${skillName}, whose frontmatter declares hooks, which PCL never runs`,
      span,
      ErrorCode.SEMANTIC_SKILL_SOURCE_INVALID,
      'Composing the skill without them could remove a guard its author relies on. Remove the hooks from the skill this persona requires, or keep the skill out of requires(...)'
    );
  }

  /**
   * A composed fragment never widens the persona's tool policy (ADR-009 D5):
   * decided here, with the predicate `Runtime.load` applies, so `pcl check`
   * refuses what loading would. An inherited fragment is held to the child's
   * policy, and reported on its `extends`.
   */
  private checkFragmentTools(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    span: Span,
    skillName: string,
    skill: AST.SkillDeclaration,
    requiredBy: string | null
  ): void {
    const tools = this.fragmentTools(skill);
    if (tools === null) return;
    const refusal = fragmentToolRefusal(
      effective.enforcement.toolPolicy,
      tools
    );
    if (refusal === null) return;
    const via = requiredBy === null ? '' : ` (inherited from '${requiredBy}')`;
    this.error(
      `Persona "${decl.id.name}" cannot compose "${skillName}"${via}: the fragment declares tool "${refusal.tool}", which the persona's tool policy ${refusal.denied ? 'denies' : 'does not allow'}`,
      span,
      ErrorCode.SEMANTIC_FRAGMENT_TOOL_OUTSIDE_POLICY,
      `Composition never widens a tool policy: allow "${refusal.tool}" in the tools of '${decl.id.name}' if it should have it, or ${
        writtenSkillReference(skill) !== null
          ? `remove ${writtenSkillReference(skill)} from skills: [ … ]`
          : AST.isSkillPathText(skillName)
            ? `remove "${skillName}" from skills { }`
            : `drop ${skillName} from requires(...)`
      } (ADR-009 D5)`
    );
  }

  /**
   * The tools a skill fragment declares, or null when a `from` reference was
   * not read — already refused where it is written (E_SEMANTIC_165/166/167).
   */
  private fragmentTools(skill: AST.SkillDeclaration): readonly string[] | null {
    const source = skill.source;
    if (source && source.file === null) {
      const known = SOURCED_SKILL_TOOLS.get(skill);
      if (known !== undefined) return known;
      if (this.isForeign(skill) || !this.skillSources) return null;
      const resolution = this.skillSources.resolve(source.specifier.value, {
        onDemand: skill.onDemand === true,
        from: skill.span.source,
      });
      return resolution.ok ? resolution.skill.tools : null;
    }
    return skill.body.members.flatMap((member) =>
      member.kind === 'SkillToolsDeclaration'
        ? member.tools.map((tool) => tool.value)
        : []
    );
  }

  private checkPersona(decl: AST.PersonaDeclaration): void {
    // What the persona effectively is, resolved once and shared by every check
    // below (ADR-010 D7). The runtime and the four targets call the same
    // function on the same declaration.
    const effective = resolveEffectivePersona(decl, this.inheritanceLookups());
    this.reportInheritanceProblems(decl, effective);
    this.checkInheritedLateValues(decl, effective);
    for (const member of decl.body.members) {
      if (member.kind === 'ConstDeclaration') {
        this.checkConstantType(member, decl);
      }
    }
    this.checkParams(decl, effective);
    this.checkSlots(decl, effective);

    const bound = this.checkRequiredSkills(decl, effective);
    this.checkSkillPreconditionsOnHost(decl, effective);
    this.checkInheritedContracts(decl, effective, bound);
    this.checkDeclaredInterfaces(decl, effective, bound);
    this.checkAralManifest(decl);
    this.checkPersonaContract(decl, effective);
    this.checkProviders(decl, effective);
    this.checkModelChoice(decl, effective);
    this.checkCapabilities(decl, effective);
    this.checkAccess(decl, effective);
    this.checkLock(decl, effective);
    this.checkApproval(decl, effective);
    this.checkSessionSettings(decl, effective);
    this.checkConfidencePolicies(decl, effective);
    this.checkRetrieval(decl, effective);
    this.checkPersonaMeta(decl);
    this.checkPromptTextSize(decl, effective);
    this.checkOnDemandSkills(decl, effective);
    this.checkHooks(
      'persona',
      decl.id.name,
      effective.members.map((entry) => entry.member),
      () => this.personaCapabilityNames(decl.id.name),
      (name) =>
        effective.capabilities.find((capability) => capability.tool === name)
          ?.declaration ?? this.declaredCapability(name),
      effective.lock !== null
    );
    this.checkRiskDeclarations(decl.body.members);
    this.checkPersonaRisk(decl, effective);

    this.checkPersonaPropertyNames(decl);
    this.checkPropertyTypes(decl.body.members);

    // Validate constraints
    const symbol = this.currentScope.lookup(decl.id.name);
    if (symbol?.type instanceof PersonaType) {
      this.validateConstraints(decl, symbol.type, effective);
    }
  }

  /**
   * `E_SEMANTIC_138`: a persona property outside the closed vocabulary — and
   * `E_SEMANTIC_104`: one declared twice, under one spelling or under both
   * spellings of a setting that has two (`max_tokens` and `maxTokens`).
   *
   * The vocabulary is what something reads: the runtime's settings, the
   * registry's metadata, the ARAL sections and discriminators, and what an
   * interface the persona or an ancestor implements declares. A name outside it
   * compiled with a warning and reached no target — `y: Int = 3` vanished from
   * every export — so it is refused, as a workflow's is (`E_SEMANTIC_105`).
   * Checked here rather than at collection: an interface declared later in the
   * file is known by now.
   */
  private checkPersonaPropertyNames(decl: AST.PersonaDeclaration): void {
    const declaredByInterface = interfacePropertyNames(
      decl,
      (name, from) => this.lookupPersonaDeclaration(name, from),
      (name, from) => this.lookupInterfaceDeclaration(name, from)
    );
    const seen = new Map<string, AST.PropertyDeclaration>();

    for (const member of decl.body.members) {
      if (member.kind !== 'PropertyDeclaration') continue;
      const prop = member as AST.PropertyDeclaration;
      const name = prop.name.name;
      const setting = canonicalPersonaProperty(name);

      const first = seen.get(setting);
      // Two locks have their own refusal, which says what a lock is
      // (E_SEMANTIC_073); a second diagnostic would say less.
      if (first !== undefined && setting !== 'lock') {
        this.reportDuplicatePersonaProperty(decl, prop, first, setting);
        continue;
      }
      seen.set(setting, prop);

      if (prop.optional) {
        this.error(
          `Persona "${decl.id.name}" marks '${name}' optional with '?', and nothing reads the marker`,
          prop.name.span,
          ErrorCode.SEMANTIC_MODIFIER_REFUSED,
          `Remove the '?'. A persona states the properties it has; "optional" is what an interface says of a property its implementers may leave out (label?: String)`
        );
      }

      if (isPersonaVocabulary(name)) continue;
      if (declaredByInterface.has(name)) {
        if (!prop.initializer) {
          this.error(
            `Property '${name}' has a type and no value: the interface that declares it is satisfied by nothing`,
            prop.span,
            ErrorCode.SEMANTIC_TYPE_MISMATCH,
            `Write \`${name}: value\` — an interface declares the type, and the persona states the value`
          );
        }
        continue;
      }
      this.reportUnknownPersonaProperty(decl, prop, declaredByInterface);
    }
  }

  private reportDuplicatePersonaProperty(
    decl: AST.PersonaDeclaration,
    prop: AST.PropertyDeclaration,
    first: AST.PropertyDeclaration,
    setting: string
  ): void {
    const spellings =
      first.name.name === prop.name.name
        ? ''
        : ` — as '${first.name.name}' and as '${prop.name.name}', two spellings of one setting`;
    this.error(
      `Persona "${decl.id.name}" declares '${setting}' twice${spellings}`,
      prop.name.span,
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
      `Keep one declaration. A setting has one value, and two would leave the runtime and an export to pick a different one each`
    );
  }

  private reportUnknownPersonaProperty(
    decl: AST.PersonaDeclaration,
    prop: AST.PropertyDeclaration,
    declaredByInterface: ReadonlySet<string>
  ): void {
    const name = prop.name.name;
    const where = `Persona "${decl.id.name}" declares "${name}"`;
    // Refused by name: what its value holds is not reported a second time.
    this.unknownProperties.add(prop);

    // Names a reader would expect to work, each with its own fix. (`model`
    // left this list with ADR-048: it is a setting the runtime applies.)
    if (
      name === 'memory' ||
      name === 'share' ||
      name === 'retrieval' ||
      name === 'cache'
    ) {
      this.error(
        `${where} as a value; it is applied only in its ${name === 'cache' ? 'call' : 'block'} form`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
        PERSONA_SESSION_SETTING_FORMS[name]
      );
      return;
    }
    // Provenance has one form (ADR-085): the block, whose dates are carried.
    if (name === 'meta') {
      this.error(
        `${where} as a value; it is read only in its block form`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
        `Write a block: meta { author: "…"  created: "2026-12-20" } — it reads ${PERSONA_META_KEYS.join(', ')}`
      );
      return;
    }
    if ((PERSONA_META_CARRIED_KEYS as readonly string[]).includes(name)) {
      this.error(
        `${where} as a property; a lifecycle date is written in meta { }`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
        `Write meta { ${name}: "2026-12-20" } — stated by the author, never computed or updated by PCL`
      );
      return;
    }
    if (PERSONA_MEMBER_KEYWORDS.includes(name)) {
      this.error(
        `${where} as a property; '${name}' is a member with its own form`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
        `Write it in its form — e.g. verify { name: "verifier.id" }, skills { "…" }, tags { … }, providers { … }, access { … }, approval { … }, on_violation: fail, capabilities: [Name] — see the persona grammar in LANGUAGE.md`
      );
      return;
    }

    const nearest = nearestName(name, [
      ...PERSONA_SETTING_PROPERTIES,
      ...Object.keys(PERSONA_PROPERTY_ALIASES),
      ...PERSONA_PUBLISHED_PROPERTIES,
      ...declaredByInterface,
      ...PERSONA_MEMBER_KEYWORDS,
      ...ARAL_PERSONA_SECTIONS.keys(),
    ]);
    this.error(
      `${where}, which nothing reads` +
        (nearest ? ` — did you mean "${nearest}"?` : ''),
      prop.name.span,
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
      `A persona property is a setting the runtime applies (${PERSONA_SETTING_PROPERTIES.join(', ')}), registry metadata (${PERSONA_PUBLISHED_PROPERTIES.join(', ')}), an ARAL section, or one an interface it implements declares. ` +
        `Who wrote it and when goes in meta { } (${PERSONA_META_KEYS.join(', ')}); free-form metadata goes in the ARAL metadata: { … } section, which every document export carries; a label goes in tags { }; a field every implementer must state belongs in an interface the persona implements`
    );
  }

  /**
   * `E_SEMANTIC_140`: a skill property other than `description`, and
   * `E_SEMANTIC_104`: a skill member written twice.
   *
   * A property on a skill compiled in silence. The JSON and YAML targets wrote
   * it — `version: "1.0.0"` became a `version` key — and the skill document
   * reader refused that key on the way back (`E_PARSE_011`), so an export did
   * not re-import; the runtime, the prompt and `pcl skill export` dropped it.
   * Two `instructions:` reached the compiled prompt twice and the executed one
   * once; two `items:` or `verify { }` kept one in every export and both at
   * run time.
   */
  private checkSkillMembers(decl: AST.SkillDeclaration): void {
    if (decl.source) this.checkSkillSource(decl, decl.source);
    const seen = new Set<string>();
    for (const member of decl.body.members) {
      if (
        member.kind === 'PropertyDeclaration' &&
        member.name.name !== 'description' &&
        member.name.name !== 'frontmatter'
      ) {
        this.reportUnknownSkillProperty(decl, member);
        continue;
      }
      const key =
        member.kind === 'PropertyDeclaration'
          ? (member.name.name as 'description' | 'frontmatter')
          : SKILL_MEMBER_OF_KIND[member.kind];
      if (key === undefined) continue;
      if (seen.has(key)) {
        this.error(
          `Skill "${decl.id.name}" declares '${key}' twice`,
          member.kind === 'PropertyDeclaration'
            ? member.name.span
            : member.span,
          ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
          `Keep one${key === 'description' || key === 'instructions' || key === 'category' ? '' : ', with every entry in it'}: the runtime and the exports each kept a different one`
        );
        continue;
      }
      seen.add(key);
      if (member.kind === 'PropertyDeclaration') {
        if (key === 'frontmatter') this.checkSkillFrontmatter(decl, member);
        else this.checkSkillDescription(decl, member);
      }
    }
    this.checkSkillPreconditions(decl);
    if (decl.onDemand === true && decl.source === null) {
      const missing = [
        ...(seen.has('description') ? [] : ['description']),
        ...(seen.has('instructions') ? [] : ['instructions']),
      ];
      if (missing.length > 0) {
        this.error(
          `Skill "${decl.id.name}" is on_demand and declares no ${missing.join(' and no ')}`,
          decl.id.span,
          ErrorCode.SEMANTIC_ON_DEMAND_SKILL_INVALID,
          'An on-demand skill is named in the prompt by its description, and its instructions are what load_skill serves: write description: "…" and instructions: "…" (ADR-053 A3)'
        );
      }
    }
  }

  /**
   * `frontmatter: { … }`: the SKILL.md fields a skill carries for
   * `pcl skill export` and the document targets, and never applies. Plain
   * data over a closed vocabulary (`compose/skill-frontmatter`), so a field
   * that would not read back as written is refused here, not at export.
   */
  private checkSkillFrontmatter(
    decl: AST.SkillDeclaration,
    prop: AST.PropertyDeclaration
  ): void {
    if (prop.optional || prop.type !== null || prop.initializer === null) {
      this.error(
        `Skill "${decl.id.name}" declares frontmatter without a value`,
        prop.name.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        'Write frontmatter: { license: "MIT", author: "…" }'
      );
      return;
    }
    const reading = readFrontmatterExpression(prop.initializer);
    if (reading.ok) {
      // Carried for export, and said so: the same keys a SKILL.md composed
      // with `skill X from` reports (ADR-053 D4).
      for (const key of FRONTMATTER_NOT_APPLIED) {
        if (reading.value[key] === undefined) continue;
        this.warning(
          `skill ${decl.id.name}: frontmatter "${key}" is carried for pcl skill export and not applied`,
          prop.name.span,
          ErrorCode.SEMANTIC_SKILL_SOURCE_NOT_APPLIED,
          key === 'conflicts'
            ? 'PCL cannot read whether two texts contradict (ADR-009 D5): nothing checks it'
            : key === 'extra'
              ? 'Keys PCL has no name for are written back to the SKILL.md, and mean nothing to PCL'
              : 'A persona composing the skill runs on its own model, in its own context'
        );
      }
      return;
    }
    for (const problem of reading.problems) {
      this.error(
        `Skill "${decl.id.name}": ${problem.message}`,
        problem.span ?? prop.name.span,
        problem.kind === 'unknown-key'
          ? ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY
          : ErrorCode.SEMANTIC_TYPE_MISMATCH,
        problem.suggestion
      );
    }
  }

  /**
   * `skill X from "…"` (ADR-053 D3, D4): the host reads the SKILL.md and says
   * what it found; a reference nothing can read is refused here, with its
   * span, never left to compose as an empty fragment. What the SKILL.md
   * declares and PCL does not apply is said (`E_SEMANTIC_168`).
   */
  private checkSkillSource(
    decl: AST.SkillDeclaration,
    source: AST.SkillSource
  ): void {
    const specifier = source.specifier.value;
    if (!this.skillSources) {
      this.error(
        `skill ${decl.id.name} reads "${specifier}", and this program has no project to read it from`,
        source.specifier.span,
        ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
        'A SKILL.md is read from the project the file sits in. Check or run the file from its project (pcl check, pcl run); a program sent over HTTP, published to a registry or signed cannot read one'
      );
      return;
    }
    const resolution = this.skillSources.resolve(specifier, {
      onDemand: decl.onDemand === true,
      from: decl.span.source,
    });
    if (!resolution.ok) {
      this.error(
        resolution.message,
        source.specifier.span,
        resolution.code,
        resolution.suggestion
      );
      return;
    }
    SOURCED_SKILL_TOOLS.set(decl, resolution.skill.tools);
    SOURCED_SKILL_LENGTH.set(decl, resolution.skill.instructions.length);
    if (decl.onDemand === true) {
      const files = resolution.skill.bundled ?? [];
      ON_DEMAND_SOURCED.set(decl, {
        bytes:
          Buffer.byteLength(resolution.skill.instructions, 'utf8') +
          files.reduce((total, file) => total + file.size, 0),
        files: files.length,
      });
    }
    // What the resolution found worth saying (ADR-081 D5: a project skill
    // hiding a standard library one), where the reference is written.
    for (const warning of resolution.skill.warnings ?? []) {
      this.warning(
        warning.message,
        source.specifier.span,
        warning.code,
        warning.suggestion
      );
    }
    for (const note of resolution.skill.notApplied) {
      this.warning(
        `skill ${decl.id.name} (${resolution.skill.file}): ${note}`,
        source.specifier.span,
        ErrorCode.SEMANTIC_SKILL_SOURCE_NOT_APPLIED,
        'Only the SKILL.md text and its allowed-tools are composed (ADR-053 D4)'
      );
    }
  }

  private checkSkillDescription(
    decl: AST.SkillDeclaration,
    prop: AST.PropertyDeclaration
  ): void {
    if (prop.optional) {
      this.error(
        `Skill "${decl.id.name}" marks 'description' optional with '?', and nothing reads the marker`,
        prop.name.span,
        ErrorCode.SEMANTIC_MODIFIER_REFUSED,
        "Remove the '?': a skill states its description, or leaves it out"
      );
    }
    if (prop.initializer?.kind !== 'StringLiteral') {
      this.error(
        `Skill "${decl.id.name}" declares a description that is not a string`,
        prop.initializer?.span ?? prop.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        'Write description: "What the skill adds" — every reader takes the text as written, and nothing else'
      );
    }
  }

  private reportUnknownSkillProperty(
    decl: AST.SkillDeclaration,
    prop: AST.PropertyDeclaration
  ): void {
    const name = prop.name.name;
    const where = `Skill "${decl.id.name}" declares "${name}"`;
    if ((SKILL_MEMBERS as readonly string[]).includes(name)) {
      this.error(
        `${where} as a property; '${name}' is a member with its own form`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY,
        `Write it in its form — instructions: "…", items: ["…"], category: "…", tools: ["…"], dependencies: ["…"], examples: [{ description: "…", code: "…" }], constraints { … }, verify { name: "verifier.id" } — see the skill grammar in LANGUAGE.md`
      );
      return;
    }
    const nearest = nearestName(name, SKILL_MEMBERS);
    this.error(
      `${where}, which nothing reads` +
        (nearest ? ` — did you mean "${nearest}"?` : ''),
      prop.name.span,
      ErrorCode.SEMANTIC_UNKNOWN_SKILL_PROPERTY,
      `A skill is ${SKILL_MEMBERS.filter((member) => member !== 'description' && member !== 'frontmatter').join(', ')}, and two properties, description and frontmatter. ` +
        (SKILL_MD_ONLY_FIELDS.has(name)
          ? `"${name}" is SKILL.md frontmatter: write it inside frontmatter: { ${name}: … }, which pcl skill export carries and PCL never applies`
          : 'A note for a reader is a // comment; prose for the model goes in instructions')
    );
  }

  /**
   * `memory { }`, `share { }`, `cache:` — ADR-020.
   *
   * Read by `readSessionSettings`, the one reading the runtime and the targets
   * share. Errors for what cannot be applied, warnings for a declared layer
   * that costs reproducibility or keeps judgements unencrypted, and a refusal
   * for a child that widens what its parent sees or shares (ADR-010 D5).
   */
  /**
   * `on_low_confidence: escalate(…)` and `calibration: table(…)` (ADR-067
   * D10, D11). Judged where each is written: a declaration inherited as
   * written was judged at its writer.
   */
  private checkConfidencePolicies(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const calibration = decl.body.members.find(
      (m): m is AST.PersonaCalibrationDeclaration =>
        m.kind === 'PersonaCalibrationDeclaration'
    );
    if (calibration !== undefined) {
      // The providers that may stamp a measurement: the effective ones.
      this.pinnedTable(calibration.table, 'calibration', {
        subject: decl.id.name,
        names: effectiveProviderNames(effective),
      });
    }

    // Read on the effective persona (security review C1): an escalation is
    // inherited, and the runtime applies the inherited one — so the rule
    // holds a child to it as much as its writer.
    const inherited = effective.members.find(
      (entry) => entry.member.kind === 'PersonaLowConfidenceDeclaration'
    );
    if (inherited === undefined) return;
    const escalation = inherited.member as AST.PersonaLowConfidenceDeclaration;
    const span = inherited.from === null ? escalation.span : decl.id.span;
    const refuse = (message: string, fix: string): void =>
      this.error(
        `Persona "${decl.id.name}" ${message}`,
        span,
        ErrorCode.SEMANTIC_LOW_CONFIDENCE_INVALID,
        fix
      );
    const usage = 'on_low_confidence: escalate(Senior, below: 0.60)';

    if (inherited.from === null) {
      if (escalation.action.name !== 'escalate') {
        refuse(
          `writes on_low_confidence: ${escalation.action.name}(…), and the one action is escalate`,
          usage
        );
        return;
      }
      if (thresholdBasisPoints(escalation.below.raw) === null) {
        refuse(
          `escalates below ${escalation.below.raw}, and a threshold is written 0.d or 0.dd, above 0 and below 1`,
          'below: 0.60'
        );
      }
    }
    const targetName = escalation.target.name;
    if (targetName === decl.id.name) {
      refuse(
        'escalates to itself: the same persona would answer the same request again',
        'Name another persona, one that answers what this one cannot'
      );
      return;
    }
    // Resolved where the clause is written: an inherited escalation names a
    // persona of its ancestor's file (ADR-041 D3).
    const target = this.lookupPersonaDeclaration(
      targetName,
      inherited.declaredBy
    );
    if (target === null) {
      refuse(
        `escalates to "${targetName}", which is no persona: an escalation hands one request to one persona — never a team, a router or an experiment`,
        usage
      );
      return;
    }
    const targetEffective = resolveEffectivePersona(
      target,
      this.inheritanceLookups()
    );
    for (const problem of escalationProblems(
      { decl, effective, contract: this.composedContractOf(decl, effective) },
      {
        decl: target,
        effective: targetEffective,
        contract: this.composedContractOf(target, targetEffective),
      }
    )) {
      refuse(problem.message, problem.fix);
    }
  }

  /**
   * A persona's composed contract, each fragment resolved where the clause
   * that requires it was written (ADR-041 D3) — the runtime composes the
   * same one (`composeFragments`).
   */
  private composedContractOf(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): ReadonlyMap<string, string> {
    return composedContract(decl, effective, (entry) => {
      const name = entry.reference.typeName.parts
        .map((part) => part.name)
        .join('::');
      const symbol = this.lookupFrom(entry.declaredBy, name);
      if (
        symbol?.kind !== 'skill' ||
        symbol.declaration?.kind !== 'SkillDeclaration'
      ) {
        return null;
      }
      return (symbol.declaration as AST.SkillDeclaration).body.members.flatMap(
        (member) =>
          member.kind === 'PersonaVerifyDeclaration'
            ? (member as AST.PersonaVerifyDeclaration).bindings.map(
                (binding) => ({
                  name: binding.name.name,
                  verifier: binding.verifier.value,
                })
              )
            : []
      );
    });
  }

  private checkSessionSettings(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const own = readSessionSettings(decl.body.members);
    for (const problem of own.problems) {
      const code =
        problem.kind === 'memory'
          ? ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE
          : problem.kind === 'share'
            ? ErrorCode.SEMANTIC_SHARE_NOT_APPLICABLE
            : problem.kind === 'cache'
              ? ErrorCode.SEMANTIC_CACHE_NOT_APPLICABLE
              : problem.kind === 'cache-unsafe'
                ? ErrorCode.SEMANTIC_EQUIVALENT_CACHE_UNSAFE
                : problem.kind === 'nondeterministic'
                  ? ErrorCode.SEMANTIC_NONDETERMINISTIC_MEMORY_LAYER
                  : ErrorCode.SEMANTIC_PLAINTEXT_MEMORY_STORE;
      if (problem.kind === 'nondeterministic' || problem.kind === 'plaintext') {
        this.warning(problem.message, problem.span, code, problem.fix);
      } else {
        this.error(problem.message, problem.span, code, problem.fix);
      }
    }

    const parentName = effective.ancestry[0];
    if (parentName !== undefined) {
      const parent = this.lookupPersonaDeclaration(parentName, decl);
      if (parent !== null) {
        const parentEffective = resolveEffectivePersona(
          parent,
          this.inheritanceLookups()
        );
        const widenings = wideningOf(
          readSessionSettings(parentEffective.members.map((e) => e.member)),
          own
        );
        for (const widening of widenings) {
          const span =
            decl.body.members.find((m) =>
              widening.kind === 'memory'
                ? m.kind === 'PersonaMemoryDeclaration'
                : widening.kind === 'share'
                  ? m.kind === 'PersonaShareDeclaration'
                  : m.kind === 'PersonaCacheDeclaration'
            )?.span ?? decl.span;
          this.error(
            `Persona "${decl.id.name}" ${widening.message} ("${parentName}")`,
            span,
            widening.kind === 'memory'
              ? ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE
              : widening.kind === 'share'
                ? ErrorCode.SEMANTIC_SHARE_NOT_APPLICABLE
                : ErrorCode.SEMANTIC_CACHE_NOT_APPLICABLE,
            widening.kind === 'cache'
              ? 'A child replays at most what its parent does: narrow the cache, or declare the persona without extends'
              : 'A child sees and shares at most what its parent does: narrow the declaration, or declare the persona without extends'
          );
        }
      }
    }

    // An answer replayed for a request that differs in form must not reach a
    // persona whose effects are governed (ADR-067 D8): read on the effective
    // persona, so neither the cache nor the risk escapes by inheritance.
    const effectiveMembers = effective.members.map((entry) => entry.member);
    const effectiveCache = readSessionSettings(effectiveMembers).cache;
    const effectiveRisk = ownRisk(effectiveMembers)?.level ?? null;
    if (
      effectiveCache?.mode === 'equivalent' &&
      effectiveRisk !== null &&
      riskRank(effectiveRisk) >= riskRank('high')
    ) {
      this.error(
        `Persona "${decl.id.name}" runs at risk ${effectiveRisk} and declares cache: equivalent(…): an answer written for a request that differs in form would be replayed by a governed persona`,
        decl.body.members.find((m) => m.kind === 'PersonaCacheDeclaration')
          ?.span ?? decl.span,
        ErrorCode.SEMANTIC_EQUIVALENT_CACHE_UNSAFE,
        'Use cache: exact(ttl: 10m) — the same request only — or no cache'
      );
    }

    const shareMember = decl.body.members.find(
      (m) => m.kind === 'PersonaShareDeclaration'
    );
    if (
      own.share !== null &&
      own.share.publish.length > 0 &&
      shareMember !== undefined &&
      this.currentScope.lookup(SHARE_KNOWLEDGE_TOOL)?.kind === 'capability'
    ) {
      this.error(
        `"${SHARE_KNOWLEDGE_TOOL}" is declared as a capability, and it is the name of the governed tool share { publish } offers`,
        shareMember.span,
        ErrorCode.SEMANTIC_SHARE_NOT_APPLICABLE,
        `Rename the capability: ${SHARE_KNOWLEDGE_TOOL} is reserved for publishing to the shared store (ADR-020 D7)`
      );
    }

    this.checkMemoryManagement(decl, effective, effectiveRisk);
  }

  /**
   * `memory { manage: [...] }` (ADR-020 A1), read on the **effective**
   * persona so neither the right nor the risk escapes by inheritance:
   * refused at risk high and above (A1.2, user decision); the three memory
   * tool names reserved whatever is declared (A1.3); and a tool policy that
   * would refuse every tool the declaration offers is a declaration that
   * grants nothing (A1.3).
   */
  private checkMemoryManagement(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    effectiveRisk: RiskLevel | null
  ): void {
    const memberSpan =
      decl.body.members.find((m) => m.kind === 'PersonaMemoryDeclaration')
        ?.span ?? decl.span;
    const reserved = effective.capabilities.find((capability) =>
      MEMORY_TOOL_NAMES.includes(capability.tool)
    );
    if (reserved !== undefined) {
      this.error(
        `Persona "${decl.id.name}" grants a capability named "${reserved.tool}", a name reserved for the governed memory tools (ADR-020 A1.3)`,
        this.capabilitySourceSpan(decl, reserved),
        ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE,
        'Rename the capability: memory_merge_threads, memory_split_thread and memory_add_priority are reserved whatever the persona declares'
      );
    }
    const memory = readSessionSettings(
      effective.members.map((entry) => entry.member)
    ).memory;
    const offered = offeredMemoryTools(memory);
    if (offered.length === 0) return;
    if (effectiveRisk !== null && riskRank(effectiveRisk) >= riskRank('high')) {
      this.error(
        `Persona "${decl.id.name}" runs at risk ${effectiveRisk} and declares memory { manage: … }: a governed persona does not reshape its own view`,
        memberSpan,
        ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE,
        'Remove manage, or lower the risk level the persona declares (ADR-020 A1.2)'
      );
    }
    // A right whose tool the policy excludes is refused, never silently left
    // out: declaring a right never widens the policy (ADR-053 A3 R1 D7).
    const policy = effective.enforcement.toolPolicy;
    const excluded = policy
      ? offered.filter(
          (tool) =>
            policy.denylist.includes(tool) ||
            (policy.allowlist !== null && !policy.allowlist.includes(tool))
        )
      : [];
    if (excluded.length > 0) {
      this.error(
        `Persona "${decl.id.name}" declares memory { manage: … } and its tool policy excludes ${excluded.join(', ')}`,
        memberSpan,
        ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE,
        'Allow the tool in the tool policy, or remove the right from manage'
      );
    }
  }

  /**
   * `E_SEMANTIC_162` (ADR-048 D2): `tier:` names a model class the host maps
   * to a model, `model:` names the model itself — an effective persona with
   * both says twice which model runs, and nothing in the file says which
   * wins. Read on the effective persona, as `E_SEMANTIC_046` is: a child may
   * repeat its parent's mechanism or say nothing, never switch to the other,
   * because the two keys do not override each other.
   */
  private checkModelChoice(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const tierEntry = effectivePropertyEntry(effective, 'tier');
    const modelEntry = effectivePropertyEntry(effective, 'model');
    if (tierEntry === null || modelEntry === null) return;

    // Point at what this persona wrote: the conflicting line is its own.
    // When both are inherited, the ancestor that holds them is refused in
    // its own right, and this persona is refused at its name.
    const own = [modelEntry, tierEntry].find((entry) => entry.from === null);
    const span = own?.property.name.span ?? decl.id.span;
    const origin = (entry: { from: string | null }): string =>
      entry.from === null ? '' : ` (inherited from "${entry.from}")`;
    this.error(
      `Persona "${decl.id.name}" declares both tier${origin(tierEntry)} and model${origin(modelEntry)} — a tier is a model class the host maps to a model, and model: pins the model itself`,
      span,
      ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT,
      this.modelChoiceFix(tierEntry.from, modelEntry.from)
    );
  }

  /** The fix `E_SEMANTIC_162` suggests, by where each of the two comes from. */
  private modelChoiceFix(
    tierFrom: string | null,
    modelFrom: string | null
  ): string {
    if (tierFrom === null && modelFrom === null) {
      return 'Keep `model:` to pin the id, or `tier:` to let the host map a class — not both';
    }
    if (tierFrom !== null && modelFrom !== null) {
      return `Fix the ancestor that declares them, or redeclare the one the parent chain should keep`;
    }
    const [kept, written] =
      tierFrom !== null ? ['tier:', 'model:'] : ['model:', 'tier:'];
    return `A child keeps its parent's way of choosing the model: restate ${kept} or leave it out, but do not write ${written}. To use ${written} instead, change the parent, or declare this persona without extends`;
  }

  /**
   * `providers { }` refusals (ADR-011 D1, D3, D5, D7).
   *
   * Every one is decidable from the file, so every one is an error rather than
   * a mode guessed for the author. The one thing this check cannot know is
   * whether the host registered a provider by that name — that is resolved at
   * load, fail-closed, exactly as `tier` and a verifier id already are (D2).
   */
  /**
   * A pinned table read against its pin and its site (ADR-067 D1): the pin
   * is a SHA-256 (193), the text is the pinned one (193) and a
   * `pcl.table.v1` of `kind` (194), fitted for this site (195). A table the
   * loader could not read was reported where it was read (191, 192).
   */
  private pinnedTable(
    reference: AST.PinnedTableReference,
    kind: PinnedTableKind,
    site: { readonly subject: string; readonly names: readonly string[] }
  ): PinnedTable | null {
    const path = reference.path.value;
    if (!isPinnedDigest(reference.sha256.value)) {
      this.error(
        `table("${path}") is pinned by "${reference.sha256.value}", which is not a SHA-256`,
        reference.sha256.span,
        ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST,
        'Pin the table with the 64 lowercase hexadecimal digits pcl fit printed'
      );
      return null;
    }
    if (reference.text === null) return null;
    const read = readPinnedTable(reference.text, reference.sha256.value, kind);
    if (!read.ok) {
      this.error(
        `table("${path}"): ${read.message}`,
        read.reason === 'digest' ? reference.sha256.span : reference.path.span,
        read.reason === 'digest'
          ? ErrorCode.SEMANTIC_PINNED_TABLE_DIGEST
          : ErrorCode.SEMANTIC_PINNED_TABLE_INVALID,
        read.reason === 'digest'
          ? 'Review the change with pcl table diff, then pin the digest pcl fit printed — or restore the pinned file'
          : 'Write the table with pcl fit: a pinned table is its output, unedited'
      );
      return null;
    }
    const mismatch = pinnedTableMismatch(read.table, site);
    if (mismatch !== null) {
      this.error(
        `table("${path}"): ${mismatch}`,
        reference.path.span,
        ErrorCode.SEMANTIC_PINNED_TABLE_MISMATCH,
        'Fit the table for this site: pcl fit --subject … with the declared names, then pin it'
      );
      return null;
    }
    return read.table;
  }

  private checkProviders(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    // Read from the effective persona: a `providers` block is inherited, so a
    // persona can be an ensemble without a line of its own saying so.
    const block = effectiveProviders(effective);
    if (!block) return;

    // ── One spelling per arity (ADR-023) ────────────────────────────────────
    //
    // `provider:` names the single source; `providers { }` declares a chain, a
    // route or an ensemble over several. Both at once says where the persona
    // runs twice, and the file does not say which wins — so neither does this
    // compiler. Read from the effective members, because the conflict is just
    // as real when one of the two is inherited.
    const declaredBlock =
      effective.members.find(
        (entry) => entry.member.kind === 'PersonaProvidersDeclaration'
      )?.member ?? null;
    const providerProperty = effectiveProperty(effective, ['provider']);

    if (declaredBlock && providerProperty) {
      this.error(
        `Persona "${decl.id.name}" declares both provider: and providers { }: provider: names the single source a persona runs on, providers { } declares several`,
        providerProperty.span,
        ErrorCode.SEMANTIC_PROVIDER_SPELLING_CONFLICT,
        'Drop `provider:` and name that source inside the block, or drop the block if one source is what you meant'
      );
      return;
    }

    // A bare one-source block is `provider:` written in the grammar meant for
    // several. The behaviour is right, so this is a warning — but leaving two
    // spellings for one meaning is how `provider:` and `providers { }` came to
    // answer the same question differently in the first place.
    if (
      declaredBlock &&
      block.sources.length === 1 &&
      !block.route &&
      !block.fuse &&
      !block.order &&
      !block.retries &&
      !block.quorum &&
      block.sources[0]!.weight === null
    ) {
      this.warning(
        `Persona "${decl.id.name}" declares a providers { } block with one source and no chain, route or fusion`,
        block.span,
        ErrorCode.SEMANTIC_PROVIDERS_SINGLE_SOURCE,
        `Write "provider: ${block.sources[0]!.name.name}" — providers { } is for several sources; keep the block if you are about to add one, or a retries:/order: key`
      );
    }

    // ── Two ways to choose a provider, one persona ───────────────────────────
    //
    // `tier` is a host pairing of `{ model, provider? }`; `providers { }` is a
    // declared chain, route or ensemble. When both are present the block wins
    // the provider and the tier keeps the model, so a route to one vendor used
    // to carry another vendor's model id — measured, with no diagnostic, and
    // the vendor answered with an unknown model three layers down.
    //
    // The runtime now refuses to carry the model across that boundary, but a
    // file that says two contradictory things about where a persona runs must
    // not compile in the first place: the author gets to say which one they
    // meant, rather than discovering which one the resolution order picked.
    const tier = effectiveProperty(effective, ['tier']);
    if (tier) {
      // Name the spelling the author used: `provider:` and `providers { }`
      // reach this check through the same desugaring, and a message about a
      // block the file does not contain sends them looking for it.
      const spelling = declaredBlock ? 'providers { }' : 'provider:';
      this.error(
        `Persona "${decl.id.name}" declares both tier and ${spelling} — a tier is a model class the host maps to a model and a provider, and ${spelling} chooses the provider itself`,
        tier.span,
        ErrorCode.SEMANTIC_PROVIDERS_TIER_CONFLICT,
        `Keep \`${spelling}\` and drop \`tier\` — the source then uses the model the host configured it with; or keep \`tier\` and drop ${declaredBlock ? 'the block' : 'the property'}, mapping the tier with createRuntime({ tierModels })`
      );
      return;
    }

    // ── The mechanism, and the keys that belong to it ────────────────────────
    if (block.route && block.fuse) {
      this.error(
        `Persona "${decl.id.name}" declares both route: ${routeWord(block.route)} and a fusion: routing picks one provider per request, an ensemble calls them all`,
        block.span,
        ErrorCode.SEMANTIC_PROVIDERS_MODE_CONFLICT,
        'Keep `route:` for one answer from the best source, or `fuse:` for one answer fused from all of them — not both'
      );
      return;
    }

    const isEnsembleBlock = block.fuse !== null;
    const isRouting = block.route !== null;

    // A key whose consumer is absent is refused, never ignored: a weight that
    // weighs nothing reads exactly like a weight that works (D3).
    const weighted = block.sources.filter((source) => source.weight !== null);
    if (weighted.length > 0 && !isEnsembleBlock) {
      this.error(
        `Persona "${decl.id.name}" gives provider "${weighted[0]!.name.name}" a weight, and declares no fusion to apply it`,
        weighted[0]!.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        'Weighting is a method of fusion, never of routing: add `fuse: judge(SomePersona)` or `fuse: weighted_vote(option, …)`, or drop the weights'
      );
    }
    if (block.quorum && !isEnsembleBlock) {
      this.error(
        `Persona "${decl.id.name}" declares a quorum with no fusion to reach it`,
        block.quorum.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        'A quorum is the share of weight that must answer before a fusion runs; without `fuse:` nothing counts it'
      );
    }
    if (block.order && (isEnsembleBlock || isRouting)) {
      this.error(
        `Persona "${decl.id.name}" declares order: ${block.order.value.name}, which orders a fallback chain, and ${isEnsembleBlock ? 'an ensemble calls every provider' : 'routing chooses one by rule'}`,
        block.order.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        'Drop `order:` — it has nothing to order here'
      );
    }

    // ── Vocabularies and bounds ─────────────────────────────────────────────
    if (
      block.order &&
      !(PROVIDER_ORDERS as readonly string[]).includes(block.order.value.name)
    ) {
      this.error(
        `Unknown provider order "${block.order.value.name}"`,
        block.order.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        `Expected one of: ${PROVIDER_ORDERS.join(', ')}`
      );
    }
    if (
      block.route &&
      block.route.value.kind === 'Identifier' &&
      !(PROVIDER_ROUTES as readonly string[]).includes(block.route.value.name)
    ) {
      this.error(
        `Unknown provider route "${block.route.value.name}"`,
        block.route.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        `Expected one of: ${PROVIDER_ROUTES.join(', ')}, or a pinned table: route: table("./policies/x.json", sha256: "…")`
      );
    }
    // A pinned route table (ADR-067 D4), judged once, where it is written:
    // against its pin, and against the sources of this block.
    if (block.route?.value.kind === 'PinnedTableReference') {
      const writer =
        effective.members.find((entry) => entry.member === block)?.from ?? null;
      if (writer === null) {
        this.pinnedTable(block.route.value, 'route', {
          subject: decl.id.name,
          names: block.sources.map((source) => source.name.name),
        });
      }
    }

    const names = new Set<string>();
    for (const source of block.sources) {
      if (names.has(source.name.name)) {
        this.error(
          `Provider "${source.name.name}" is declared twice`,
          source.span,
          ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
          'A provider named twice has two weights and one identity; declare it once'
        );
      }
      names.add(source.name.name);
    }

    if (
      block.sources.length < PROVIDER_SOURCE_LIMITS.min ||
      block.sources.length > PROVIDER_SOURCE_LIMITS.max
    ) {
      this.error(
        `Persona "${decl.id.name}" declares ${block.sources.length} provider(s): expected between ${PROVIDER_SOURCE_LIMITS.min} and ${PROVIDER_SOURCE_LIMITS.max}`,
        block.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        'An ensemble calls every provider, so the count is the cost multiplier of every send; beyond this an ensemble is a workflow'
      );
    }

    if (block.retries) {
      const value = block.retries.value;
      if (
        !Number.isInteger(value) ||
        value < RETRY_LIMITS.min ||
        value > RETRY_LIMITS.max
      ) {
        this.error(
          `Invalid retries: ${value}`,
          block.retries.span,
          ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
          `Expected an integer between ${RETRY_LIMITS.min} and ${RETRY_LIMITS.max}, so the worst-case call count of a send stays readable`
        );
      }
    }

    if (block.quorum) {
      const value = block.quorum.value;
      if (
        !Number.isFinite(value) ||
        value < PROVIDER_QUORUM_LIMITS.min ||
        value > PROVIDER_QUORUM_LIMITS.max
      ) {
        this.error(
          `Invalid quorum: ${value}`,
          block.quorum.span,
          ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
          `A quorum is a share of the declared weight, between ${PROVIDER_QUORUM_LIMITS.min} and ${PROVIDER_QUORUM_LIMITS.max}`
        );
      }
    }

    if (!block.fuse) return;

    // ── Fusion ──────────────────────────────────────────────────────────────
    // Weights are the input of a fusion, so they have to add up to something a
    // share can be taken of. Declaring none means equal weights.
    if (weighted.length > 0) {
      if (weighted.length !== block.sources.length) {
        this.error(
          `Persona "${decl.id.name}" weights ${weighted.length} of its ${block.sources.length} providers`,
          block.span,
          ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE,
          'Weight every provider, or none of them — a missing weight has no defensible default once the others are explicit'
        );
      } else {
        const sum = weighted.reduce(
          (total: number, source: AST.PersonaProviderSource) =>
            total + (source.weight?.value ?? 0),
          0
        );
        if (Math.abs(sum - 1) > PROVIDER_WEIGHT_EPSILON) {
          this.error(
            `Provider weights of "${decl.id.name}" sum to ${sum}, not 1`,
            block.span,
            ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE,
            'A weight is a share of the whole, so the shares add up to 1 — otherwise a quorum has no denominator'
          );
        }
        const negative = weighted.find(
          (source) => (source.weight?.value ?? 0) <= 0
        );
        if (negative) {
          this.error(
            `Provider "${negative.name.name}" has weight ${negative.weight?.value}`,
            negative.span,
            ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE,
            'A weight is positive: a source worth nothing is a source to remove'
          );
        }
      }
    }

    if (block.fuse.kind === 'PersonaFusionWeightedVote') {
      this.checkWeightedVote(decl, block.fuse);
      return;
    }

    this.checkFusionJudge(decl, block.fuse);
  }

  /** `weighted_vote(…)`: at least two options, each one distinct (D5). */
  private checkWeightedVote(
    decl: AST.PersonaDeclaration,
    fusion: AST.PersonaFusionWeightedVote
  ): void {
    if (
      fusion.options.length < PROVIDER_VOTE_OPTION_LIMITS.min ||
      fusion.options.length > PROVIDER_VOTE_OPTION_LIMITS.max
    ) {
      this.error(
        `weighted_vote in "${decl.id.name}" declares ${fusion.options.length} option(s)`,
        fusion.span,
        ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE,
        `A tally needs between ${PROVIDER_VOTE_OPTION_LIMITS.min} and ${PROVIDER_VOTE_OPTION_LIMITS.max} comparable answers to count, e.g. weighted_vote(approve, reject)`
      );
    }

    const seen = new Set<string>();
    for (const option of fusion.options) {
      if (seen.has(option.name)) {
        this.error(
          `weighted_vote option "${option.name}" is declared twice`,
          option.span,
          ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE,
          'Two identical options split the same vote between them'
        );
      }
      seen.add(option.name);
    }
  }

  /**
   * `judge(P)`: a declared persona, and never an ensemble (D7).
   *
   * The second refusal is what makes depth exactly two and a cycle impossible
   * by construction — no arc leaves a judge — so the worst-case cost of a send
   * is an exact `N + 1` rather than a bound. It is checked on P's **effective**
   * persona, because P could inherit a `providers` block from a parent and be
   * an ensemble with nothing in its own declaration saying so.
   */
  private checkFusionJudge(
    decl: AST.PersonaDeclaration,
    fusion: AST.PersonaFusionJudge
  ): void {
    const name = fusion.judge.typeName.parts
      .map((part) => part.name)
      .join('::');

    if (name === decl.id.name) {
      this.error(
        `Persona "${decl.id.name}" names itself as its own judge`,
        fusion.span,
        ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE,
        'A judge reconciles the candidates, so it cannot be the persona producing them'
      );
      return;
    }

    // A judge named by an inherited `providers` block is its ancestor's.
    const own = decl.body.members.some(
      (member) => member.kind === 'PersonaProvidersDeclaration'
    );
    const judge = own
      ? this.lookupPersonaDeclaration(name)
      : this.followingPersonaDeclaration(name);
    if (!judge) {
      this.error(
        `Unknown judge "${name}" in persona "${decl.id.name}"`,
        fusion.span,
        ErrorCode.SEMANTIC_PROVIDERS_UNKNOWN_JUDGE,
        'A judge is a persona, never a model id: it produces the text that leaves this persona, so it carries its own contract'
      );
      return;
    }
    if (
      this.refuseTemplateAsAgent(
        judge,
        name,
        fusion.span,
        `persona "${decl.id.name}" names it as its fusion judge`
      )
    ) {
      return;
    }

    const judgeEffective = resolveEffectivePersona(
      judge,
      this.inheritanceLookups()
    );
    if (isEnsemble(judgeEffective)) {
      const inherited = effectiveProviders(judgeEffective);
      const own = judge.body.members.some(
        (member) => member.kind === 'PersonaProvidersDeclaration'
      );
      this.error(
        `Judge "${name}" is itself an ensemble${own ? '' : ', inherited from its parent'}`,
        fusion.span,
        ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE,
        own
          ? `Remove the fusion from "${name}", or judge with a persona that has none: a judge that fuses would need a judge of its own, and the cost of a send would stop being readable`
          : `"${name}" inherits a providers block with a fusion${inherited?.span ? '' : ''}; judge with a persona that does not, or override its providers block`
      );
    }
  }

  /**
   * Registers a `capability` declaration so `capabilities: [...]` can resolve
   * it, and checks the shapes a tool schema has to be built from (ADR-013 D2).
   */
  private collectCapability(decl: AST.CapabilityDeclaration): void {
    // Known by its implementation key: an interface's `search` and an
    // override of it are two capabilities, `Searchable::search` and
    // `Archivist::search`, and a grant names one of them (ADR-040).
    const name = implementationKey(decl);

    // Reserved whatever a persona composes (ADR-053 A3-R1 D7): a declared
    // capability must never stand in for the runtime's skill tools.
    if (SKILL_TOOL_NAMES.includes(decl.id.name)) {
      this.error(
        `"${decl.id.name}" is the name of the governed tool that serves on-demand skills`,
        decl.id.span,
        ErrorCode.SEMANTIC_RESERVED_SKILL_TOOL,
        `Rename the capability: ${SKILL_TOOL_NAMES.join(' and ')} are reserved (ADR-053 A3)`
      );
    }

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate capability declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_MEMBER
      );
      return;
    }

    // No `output` means nothing to validate the host's result against, and
    // D2 makes that validation the check that a capability *has*. Refused
    // rather than treated as "anything goes".
    if (decl.output === null) {
      this.error(
        `Capability "${name}" declares no output shape`,
        decl.span,
        ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
        'Add output { … }: without it the result is unchecked, and an unchecked result reaches the prompt as whatever the host returned'
      );
    }

    if (decl.input) this.checkCapabilityShape(name, decl.input, 'input');
    if (decl.output) this.checkCapabilityShape(name, decl.output, 'output');

    this.currentScope.define({
      name,
      kind: 'capability',
      type: BuiltinTypes.Any,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });
  }

  /**
   * A field whose type the vocabulary does not carry. Every `type` and `enum`
   * alias was followed by the desugar before this point, so a bare name still
   * here names either something that is no field type (`043`) or nothing at
   * all (`E_TYPE_002`) — two different fixes, so two different codes.
   */
  private refuseUncarriedField(
    capability: string,
    field: AST.CapabilityField
  ): void {
    const reading = readCarriedType(field.type);
    if (reading.ok) return;
    if (
      reading.reason === 'collection' &&
      this.reportsCollectionRule(reading.node as AST.TypeNode)
    ) {
      return;
    }
    // The part refused, by its path from the field: `label.color`, not
    // `label`. A nested part is inline — an alias would have been followed
    // or refused as an alias — so its own span is where the fix is.
    const path = pathSource([field.name.name, ...reading.path]);
    const nested = reading.path.length > 0 || reading.node !== field.type;
    const span = nested ? reading.node.span : field.span;

    const name =
      reading.reason === 'type' && reading.node.kind === 'TypeReference'
        ? (reading.node as AST.TypeReference).typeName.parts
            .map((part) => part.name)
            .join('::')
        : null;
    // A built-in type is known: when a tool schema does not carry it, that is
    // what is said (E_SEMANTIC_043), not that it names nothing (ADR-072).
    if (
      name !== null &&
      !BUILT_IN_GENERIC_TYPE_NAMES.includes(name) &&
      !this.declaredNames.has(name) &&
      !this.currentScope.lookup(name) &&
      !this.currentScope.lookupType(name)
    ) {
      this.error(
        `Capability "${capability}" field "${path}" names unknown type "${name}"`,
        reading.node.span,
        ErrorCode.TYPE_UNKNOWN,
        `Declare it — type ${name} = … or enum ${name} { … } — or use ${CAPABILITY_SCALAR_TYPES.join(', ')}, a set of literals, an Array or an object of carried types`,
        { kind: 'unknown-type', name }
      );
      return;
    }
    const why = UNCARRIED_REASON[reading.reason];
    this.error(
      nested
        ? `Capability "${capability}" field "${path}" ${why.nested}`
        : `Capability "${capability}" field "${path}" has a type a tool schema cannot carry`,
      span,
      ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      why.fix ??
        `${CARRIED_VOCABULARY_HINT} — a type that cannot be expressed as a schema cannot be validated`
    );
  }

  /**
   * An Option, Map, Set or Tuple that breaks its own rule (ADR-072) is said
   * by the type resolution, with that rule's code and span — `E_SEMANTIC_210`
   * for a Map key, not "a tool schema cannot carry it". False when the
   * resolution reported nothing, so the caller still refuses the field.
   */
  private reportsCollectionRule(node: AST.TypeNode): boolean {
    const before = this.errors.length;
    this.resolveTypeNode(node);
    return this.errors.length > before;
  }

  /** Fields must be distinct, and each type must fit a tool schema. */
  private checkCapabilityShape(
    capability: string,
    shape: AST.CapabilityShape,
    role: 'input' | 'output'
  ): void {
    const seen = new Set<string>();

    for (const field of shape.fields) {
      if (seen.has(field.name.name)) {
        this.error(
          `Capability "${capability}" declares field "${field.name.name}" twice`,
          field.span,
          ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
          'Two fields of one name have two types and one slot'
        );
      }
      seen.add(field.name.name);

      // Refused by the alias resolution already, with the alias named.
      if (this.reportedShapeFields.has(field)) continue;

      const reading = readCarriedType(field.type);
      if (!reading.ok) {
        this.refuseUncarriedField(capability, field);
        continue;
      }
      const described = reading.type;

      // The access policy governs an argument by its field name (ADR-015
      // D1). A resource inside an object or an array would be offered to the
      // model and reach the handler with no policy deciding it — refused,
      // rather than read as the String it travels as.
      for (const path of nestedResourcePaths(described)) {
        this.error(
          `Capability "${capability}" ${role === 'output' ? 'result ' : ''}field "${pathSource([field.name.name, ...path])}" is a resource type inside a nested shape`,
          field.span,
          ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
          role === 'output'
            ? 'A resource type governs an argument the model produces; a result is data the host returns. Type it String (or Int for a port)'
            : 'The access policy decides an argument by its field name, at the top of the input shape. Declare the resource as an argument of its own, or type the nested field String (or Int for a port) if no policy needs to decide it'
        );
      }

      // A resource type governs an **argument** (ADR-015 D1): it is what the
      // access policy decides before the handler runs. In a result it would
      // decide nothing, so it is refused rather than read as a String.
      if (described.kind === 'resource') {
        if (role === 'output') {
          this.error(
            `Capability "${capability}" result field "${field.name.name}" is typed ${described.name}`,
            field.span,
            ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
            'A resource type governs an argument the model produces; a result is data the host returns. Type it String (or Int for a port)'
          );
          continue;
        }
        const problem = resourceTypeProblem(field.type);
        if (problem !== null) {
          this.error(
            `Capability "${capability}" field "${field.name.name}": ${problem}`,
            field.span,
            ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE
          );
        }
      }
    }
  }

  /**
   * `capabilities: [...]` and `max_capability_rounds` (ADR-013 D3, D4).
   *
   * Every refusal here is decidable from the file. What the analyzer cannot
   * know is whether the **host** registered an implementation: that is resolved
   * at load, fail-closed, exactly as a verifier id and a provider name are.
   */
  private checkCapabilities(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const granted = effective.capabilities;

    const rounds = personaProperty(decl, [
      'max_capability_rounds',
      'maxCapabilityRounds',
    ]);

    // `share { publish }` offers the governed share tool, invoked in the same
    // bounded loop (ADR-020 D7): the bound has a consumer without any
    // `capabilities:`.
    const settings = readSessionSettings(
      effective.members.map((entry) => entry.member)
    );
    const publishes = (settings.share?.publish.length ?? 0) > 0;
    // `memory { manage }` offers the governed memory tools, in the same loop
    // (ADR-020 A1.3).
    const manages = offeredMemoryTools(settings.memory).length > 0;
    // An on-demand skill offers load_skill (ADR-053 A3), in the same loop.
    const loads = this.onDemandSkillsOf(effective).length > 0;

    if (granted.length === 0 && !publishes && !manages && !loads) {
      if (rounds) {
        // A bound on a loop that cannot run reads like a setting that acts.
        this.error(
          `Persona "${decl.id.name}" bounds capability rounds and declares no capability`,
          rounds.span,
          ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
          'Add capabilities: [...] or share { publish: [...] }, or drop max_capability_rounds — it bounds nothing here'
        );
      }
      return;
    }

    if (rounds) {
      const value =
        rounds.initializer?.kind === 'NumberLiteral'
          ? (rounds.initializer as AST.NumberLiteral).value
          : null;
      if (
        value === null ||
        !Number.isInteger(value) ||
        value < CAPABILITY_ROUND_LIMITS.min ||
        value > CAPABILITY_ROUND_LIMITS.max
      ) {
        this.error(
          `Invalid max_capability_rounds on "${decl.id.name}"`,
          rounds.span,
          ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
          `Expected an integer between ${CAPABILITY_ROUND_LIMITS.min} and ${CAPABILITY_ROUND_LIMITS.max}: each round is a model call, so the bound is what keeps the worst-case cost of a send readable`
        );
      }
    }

    // The persona's effective tool policy, which an inherited boundary can only
    // narrow (ADR-010 D5). A capability it refuses is refused here rather than
    // silently never invoked.
    const policy = effective.enforcement.toolPolicy;

    // A name written twice in the persona's own list. An inherited grant
    // restated is not a duplicate: it is the same key, settled in
    // `resolveEffectivePersona` (ADR-040).
    const seen = new Set<string>();
    for (const member of decl.body.members) {
      if (member.kind !== 'PersonaCapabilitiesDeclaration') continue;
      for (const reference of (member as AST.PersonaCapabilitiesDeclaration)
        .capabilities) {
        const name = reference.typeName.parts
          .map((part) => part.name)
          .join('::');
        if (seen.has(name)) {
          this.error(
            `Persona "${decl.id.name}" lists capability "${name}" twice`,
            reference.span,
            ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER
          );
        }
        seen.add(name);
      }
    }

    for (const capability of granted) {
      const span = this.capabilitySourceSpan(decl, capability);
      // An inherited grant that resolves to nothing was refused where it was
      // written, on the ancestor.
      if (capability.declaration === null) {
        if (capability.from.kind === 'own') {
          this.error(
            `Unknown capability "${capability.key}" in persona "${decl.id.name}"`,
            span,
            ErrorCode.SEMANTIC_UNKNOWN_CAPABILITY,
            'Declare it as capability ' +
              capability.key +
              ' { input { … } output { … } } — a capability carries a shape, and the host registers what runs'
          );
        }
        continue;
      }

      // The policy reads the **tool** name, inherited or not (ADR-040): an
      // allowlist of `search` admits `Searchable::search`, a denylist of it
      // refuses the interface's as well as an override.
      const tool = capability.tool;
      if (policy) {
        if (policy.denylist.includes(tool)) {
          this.error(
            `Persona "${decl.id.name}" ${this.grantVerb(capability)} capability "${tool}", which its own tool denylist refuses`,
            span,
            ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
            'A persona that lists a capability it may never use is describing something it cannot do'
          );
        } else if (
          policy.allowlist !== null &&
          !policy.allowlist.includes(tool)
        ) {
          this.error(
            `Persona "${decl.id.name}" ${this.grantVerb(capability)} capability "${tool}", which is outside its tool allowlist`,
            span,
            ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
            `Add "${tool}" to tools.allowlist, or drop it from capabilities — an inherited boundary can only narrow (ADR-010 D5)`
          );
        }
      }
    }
  }

  /**
   * `meta { }` and the persona's registry metadata (ADR-085), E_SEMANTIC_231:
   * the block as read once by `readPersonaMeta`; one key written in one place
   * — `meta { }`, a flat property, or the ARAL `metadata: { }` section — so
   * no reader resolves two values by precedence; and a flat `authorEmail`
   * held to the rule the registry applies, as the block's is. Own members
   * only: `meta { }` is never inherited.
   */
  private checkPersonaMeta(decl: AST.PersonaDeclaration): void {
    const reading = readPersonaMeta(decl.body.members);
    for (const problem of reading.problems) {
      this.error(
        problem.message,
        problem.span,
        ErrorCode.SEMANTIC_METADATA_INVALID,
        problem.fix
      );
    }

    const flat = new Map<string, AST.PropertyDeclaration>();
    const aral = new Map<string, AST.Expression>();
    for (const member of decl.body.members) {
      if (member.kind !== 'PropertyDeclaration') continue;
      const prop = member as AST.PropertyDeclaration;
      if (prop.name.name === 'metadata') {
        if (prop.initializer?.kind === 'ObjectExpression') {
          for (const [field, value] of objectFields(
            prop.initializer as AST.ObjectExpression
          )) {
            aral.set(field, value);
          }
        }
        continue;
      }
      flat.set(prop.name.name, prop);
    }

    const email = flat.get('authorEmail');
    if (email !== undefined) {
      this.checkAuthorEmail(`Persona "${decl.id.name}"`, email);
    }

    for (const entry of reading.block?.entries ?? []) {
      const key = entry.key.name;
      if (!(PERSONA_META_KEYS as readonly string[]).includes(key)) continue;
      const elsewhere = flat.has(key)
        ? `as a property (${key}: …)`
        : aral.has(key)
          ? 'in the ARAL metadata: { … } section'
          : null;
      if (elsewhere === null) continue;
      this.error(
        `Persona "${decl.id.name}" declares "${key}" in meta { } and ${elsewhere}`,
        entry.key.span,
        ErrorCode.SEMANTIC_METADATA_INVALID,
        `Keep one: a key is written in one place, so no reader has to choose between two values — remove it from meta { } or ${flat.has(key) ? `remove the property ${key}:` : 'from metadata: { … }'}`
      );
    }
  }

  /**
   * A flat `authorEmail:` held at compile time to the rule `pcl registry
   * create` applies (ADR-085 D2), the same one `meta { }` is held to: an
   * address the registry would refuse is refused where it is written.
   */
  private checkAuthorEmail(
    owner: string,
    property: AST.PropertyDeclaration
  ): void {
    const value = property.initializer;
    if (value?.kind !== 'StringLiteral') return;
    const text = (value as AST.StringLiteral).value;
    if (AUTHOR_EMAIL_PATTERN.test(text)) return;
    this.error(
      `${owner} declares authorEmail "${text}", which is not an address the registry accepts`,
      value.span,
      ErrorCode.SEMANTIC_METADATA_INVALID,
      'Write authorEmail: "name@example.org" — pcl registry create would refuse this one'
    );
  }

  /**
   * `retrieval { }` (ADR-066 D6): the block as read once by `readRetrieval`,
   * its source resolved in the runtime's order — the persona's own grant of
   * that tool, else the declared capability by that name — then its shape
   * and the **effective** tool policy, which only narrows (ADR-010 D5). An
   * inherited block is judged again in a child, whose policy may be
   * narrower; an unreadable inherited block was reported on its ancestor.
   */
  private checkRetrieval(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const ownBlock = decl.body.members.find(
      (m) => m.kind === 'PersonaRetrievalDeclaration'
    );
    const own = readRetrieval(decl.body.members);
    for (const problem of own.problems) {
      this.error(
        problem.message,
        problem.span,
        ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
        problem.fix
      );
    }
    const settings = readRetrieval(
      effective.members.map((entry) => entry.member)
    ).settings;
    if (settings === null) return;
    const span = ownBlock?.span ?? decl.id.span;
    const where = ownBlock
      ? `Persona "${decl.id.name}" declares retrieval { source: ${settings.source} }`
      : `Persona "${decl.id.name}" inherits retrieval { source: ${settings.source} }`;

    const granted = effective.capabilities.find(
      (capability) =>
        capability.tool === settings.source && capability.declaration !== null
    );
    const declaration =
      granted?.declaration ??
      this.inheritanceLookups().capability(settings.source, decl);
    if (declaration === null || declaration === undefined) {
      this.error(
        `${where}, and no capability of that name is declared`,
        span,
        ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
        `Declare it: fn ${settings.source}(query: String, limit: Int) -> { passages: Array<{ text: String, source?: String }> } — its body lives in capabilities/, or the host registers a handler`
      );
      return;
    }
    for (const problem of retrievalShapeProblems(declaration)) {
      this.error(
        `${where}, and ${problem}`,
        span,
        ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
        `A retrieval source is fn ${settings.source}(query: String, limit: Int) -> { passages: Array<{ text: String, source?: String }> }; any other input field is bound to a persona parameter (field: T = param)`
      );
    }
    const policy = effective.enforcement.toolPolicy;
    if (
      policy !== null &&
      policy !== undefined &&
      (policy.denylist.includes(settings.source) ||
        (policy.allowlist !== null &&
          !policy.allowlist.includes(settings.source)))
    ) {
      this.error(
        `${where}, which its effective tool policy does not permit`,
        span,
        ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
        `Add "${settings.source}" to tools.allowlist (and off the denylist), or drop the retrieval: the runtime never invokes a capability the policy refuses (ADR-013 D3), and an inherited boundary only narrows (ADR-010 D5)`
      );
    }
  }

  /**
   * ADR-066 D4: the text this persona's prompt receives, summed by length
   * from what the fold already holds — every text of its effective members,
   * and the instructions of every skill it composes (a SKILL.md's included).
   * A text read in many places counts at every place: the provider receives
   * every copy. Nothing is joined to measure it.
   */
  private checkPromptTextSize(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    let size = 0;
    for (const entry of effective.members) size += textLength(entry.member);
    for (const require of effective.requires) {
      const name = require.reference.typeName.parts
        .map((part) => part.name)
        .join('::');
      const skill = this.lookupFrom(require.declaredBy, name)?.declaration;
      if (skill?.kind !== 'SkillDeclaration') continue;
      const declaration = skill as AST.SkillDeclaration;
      if (declaration.onDemand === true) continue; // tier 1 only: see checkOnDemandSkills
      size +=
        SOURCED_SKILL_LENGTH.get(declaration) ?? textLength(declaration.body);
    }
    if (size <= PROMPT_TEXT_LIMITS.maxPersonaFoldedLength) return;
    this.error(
      `Persona "${decl.id.name}" would send ${size} characters of text in its prompt, beyond the bound of ${PROMPT_TEXT_LIMITS.maxPersonaFoldedLength}`,
      decl.id.span,
      ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
      'A text is copied wherever it is read: read a long text once — in intent or one constraint — or shorten it, or compose fewer skills'
    );
  }

  /** The on-demand skills a persona composes, its own and inherited, each once. */
  private onDemandSkillsOf(
    effective: EffectivePersona
  ): { readonly name: string; readonly skill: AST.SkillDeclaration }[] {
    const out: { name: string; skill: AST.SkillDeclaration }[] = [];
    const seen = new Set<AST.SkillDeclaration>();
    for (const require of effective.requires) {
      const name = require.reference.typeName.parts
        .map((part) => part.name)
        .join('::');
      const found = this.lookupFrom(require.declaredBy, name)?.declaration;
      if (found?.kind !== 'SkillDeclaration') continue;
      const skill = found as AST.SkillDeclaration;
      if (skill.onDemand !== true || seen.has(skill)) continue;
      seen.add(skill);
      out.push({ name, skill });
    }
    return out;
  }

  /**
   * A persona composing `on_demand` skills (ADR-053 A3): the tools that serve
   * them never widen its tool policy (D7, ADR-009 D5), and what they can
   * serve it in the worst case is bounded at compile time (R1 D6).
   */
  private checkOnDemandSkills(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const skills = this.onDemandSkillsOf(effective);
    if (skills.length === 0) return;
    let bytes = 0;
    let lists = false;
    for (const { skill } of skills) {
      const sourced = ON_DEMAND_SOURCED.get(skill);
      if (sourced !== undefined) {
        bytes += sourced.bytes;
        lists ||= sourced.files > 0;
      } else if (skill.source === null) {
        const text = skill.body.members.find(
          (member): member is AST.SkillInstructionsDeclaration =>
            member.kind === 'SkillInstructionsDeclaration'
        )?.instructions;
        if (text?.kind === 'StringLiteral') {
          bytes += Buffer.byteLength(text.value, 'utf8');
        }
      }
    }
    const tools = lists
      ? [LOAD_SKILL_TOOL, LOAD_SKILL_FILE_TOOL]
      : [LOAD_SKILL_TOOL];
    const refusal = fragmentToolRefusal(
      effective.enforcement.toolPolicy,
      tools
    );
    if (refusal !== null) {
      this.error(
        `Persona "${decl.id.name}" composes on-demand skills (${skills.map((s) => s.name).join(', ')}), served by "${refusal.tool}", which its tool policy ${refusal.denied ? 'denies' : 'does not allow'}`,
        decl.id.span,
        ErrorCode.SEMANTIC_ON_DEMAND_TOOL_REFUSED,
        `Composition never widens a tool policy: allow "${refusal.tool}" in the tools of '${decl.id.name}', or compose the skill without on_demand (ADR-053 A3 D7, ADR-009 D5)`
      );
    }
    if (bytes > ON_DEMAND_SKILL_LIMITS.maxPersonaBytes) {
      this.error(
        `Persona "${decl.id.name}" composes on-demand skills that can serve ${bytes} bytes, beyond the bound of ${ON_DEMAND_SKILL_LIMITS.maxPersonaBytes}`,
        decl.id.span,
        ErrorCode.SEMANTIC_ON_DEMAND_SKILL_INVALID,
        'Compose fewer on-demand skills, or shorten them: what the model may load is bounded before it runs (ADR-053 A3-R1 D6)'
      );
    }
  }

  /** "declares", or how the capability reached the persona. */
  private grantVerb(capability: EffectiveCapability): string {
    switch (capability.from.kind) {
      case 'own':
        return 'declares';
      case 'parent':
        return `inherits from its parent '${capability.from.name}'`;
      case 'interface':
        return `inherits from interface '${capability.from.name}'`;
    }
  }

  /**
   * Where a capability reached the persona, for a diagnostic: its own entry,
   * the `extends` clause, or the `implements` entry naming the interface.
   */
  private capabilitySourceSpan(
    decl: AST.PersonaDeclaration,
    capability: EffectiveCapability
  ): Span {
    switch (capability.from.kind) {
      case 'own':
        return capability.reference?.span ?? decl.id.span;
      case 'parent':
        return decl.extends?.span ?? decl.id.span;
      case 'interface':
        return (
          (decl.implements ?? []).find(
            (reference) =>
              reference.typeName.parts.map((part) => part.name).join('::') ===
              capability.from.name
          )?.span ?? decl.id.span
        );
    }
  }

  /** The declaration a persona name resolves to in the current scope. */
  /**
   * `lock` (ADR-016 D1): a reason string or `true`, once. `lock: false` is
   * refused here when nothing above is locked — it declares the default — and
   * by the inheritance check (`E_SEMANTIC_074`) when something is.
   */
  private checkLock(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const declared = ownLock(decl);
    if (declared === null) return;
    const span = this.lockSpan(decl) ?? decl.span;
    if (declared.state === 'malformed') {
      this.error(
        `Persona "${decl.id.name}" declares a lock that means nothing`,
        span,
        ErrorCode.SEMANTIC_LOCK_MALFORMED,
        'Write lock: "the reason a reader of a refusal needs" (or lock: true), once'
      );
      return;
    }
    if (declared.state === 'unlocked' && effective.lock === null) {
      this.error(
        `Persona "${decl.id.name}" declares lock: false, which is the default`,
        span,
        ErrorCode.SEMANTIC_LOCK_MALFORMED,
        'Remove it: a persona is unlocked unless it, or an ancestor, declares lock'
      );
    }
  }

  /**
   * `approval { }` (ADR-031): the construct (`094`, `118`, `119`), what its
   * entries name against the **effective** persona (`095`), and whether every
   * entry has a timeout somewhere (`117`). Inherited entries were checked on
   * the ancestor; only this persona's own are reported here.
   */
  private checkApproval(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const own = ownApproval(decl);
    if (own === null) return;

    for (const problem of own.problems) {
      this.error(
        problem.message,
        problem.span,
        approvalProblemCode(problem, 'block'),
        problem.fix
      );
    }
    // Valid, and read by nothing: every entry names its own (E_SEMANTIC_164).
    for (const unused of unusedApprovalDefaults(decl)) {
      if (unused.what === 'decider') {
        this.warning(
          `Persona '${decl.id.name}' declares a block decider in approval { } that no entry inherits: every entry names its own decider`,
          unused.span,
          ErrorCode.SEMANTIC_APPROVAL_BLOCK_DEFAULT_UNUSED,
          'A block decider applies only to entries written without one. Remove it, or remove the decider of the entries it should decide'
        );
      } else {
        this.warning(
          `Persona '${decl.id.name}' declares "default within" in approval { } that no entry inherits: every entry has its own "within"`,
          unused.span,
          ErrorCode.SEMANTIC_APPROVAL_BLOCK_DEFAULT_UNUSED,
          'A block "default within" applies only to entries written without "within". Remove it, or remove the "within" of the entries it should time'
        );
      }
    }
    // A `default within` that was written and refused (`094`) is the one
    // diagnostic for it: "no timeout anywhere" would deny what the author wrote.
    const defaultWritten = decl.body.members.some(
      (member) =>
        member.kind === 'PersonaApprovalDeclaration' &&
        member.defaultWithin !== null
    );

    // A retrieval source is invoked by the runtime, so approval governs it
    // as it governs a grant (ADR-066 D6: no way around ADR-031).
    const retrievalSource = readRetrieval(
      effective.members.map((entry) => entry.member)
    ).settings?.source;
    // An on-demand skill offers load_skill and load_skill_file, invoked in
    // the same governed loop: approval may gate them (ADR-053 A3, ADR-031).
    const loadsSkills = this.onDemandSkillsOf(effective).length > 0;
    const granted = [
      ...effectiveCapabilityNames(effective),
      ...(retrievalSource === undefined ? [] : [retrievalSource]),
      ...(loadsSkills ? SKILL_TOOL_NAMES : []),
    ];
    const rules = (effective.access?.kinds ?? []).flatMap((block) =>
      block.rules.filter((rule) => rule.named && rule.effect === 'allow')
    );

    for (const entry of own.policy.entries) {
      if (entry.kind === 'capability' && !granted.includes(entry.target)) {
        this.error(
          `Persona '${decl.id.name}' puts capability ${entry.target} under approval, and does not grant it`,
          entry.span,
          ErrorCode.SEMANTIC_APPROVAL_UNKNOWN_TARGET,
          granted.length > 0
            ? `It grants: ${granted.join(', ')}. Approval gates a capability the persona may invoke`
            : 'Grant it with capabilities: [' +
                entry.target +
                '], or remove the entry'
        );
      }
      if (
        entry.kind === 'rule' &&
        !rules.some((rule) => rule.name === entry.target)
      ) {
        this.error(
          `Persona '${decl.id.name}' puts access rule ${entry.target} under approval, and has no allow rule of that name`,
          entry.span,
          ErrorCode.SEMANTIC_APPROVAL_UNKNOWN_TARGET,
          rules.length > 0
            ? `Named allow rules: ${rules.map((rule) => rule.name).join(', ')}. Name one with "as" in access { }`
            : 'Name the allow rule with "as <name>" in access { }: approval gates a rule by its name'
        );
      }
      if (
        entry.withinMs === null &&
        !defaultWritten &&
        this.approvalDefaultWithinMs === null
      ) {
        this.error(
          `Persona '${decl.id.name}' puts ${entry.kind} ${entry.target} under approval with no timeout anywhere`,
          entry.span,
          ErrorCode.SEMANTIC_APPROVAL_NO_TIMEOUT,
          'Write "within 15m" on the entry, "default within 15m" in the approval block, or "approval": { "within": "15m" } in pcl.json — PCL never chooses how long a decider has'
        );
      }
    }

    // `agent(P)` as written — on the block and on each entry — with its span
    // (ADR-038): who it names, and whether it may decide for this persona.
    for (const member of decl.body.members) {
      if (member.kind !== 'PersonaApprovalDeclaration') continue;
      for (const decider of [
        member.decider,
        ...member.entries.map((e) => e.decider),
      ]) {
        if (decider?.kind !== 'ApprovalAgent') continue;
        this.checkApprovalAgent(decider, decl, effective, null);
      }
    }
  }

  /**
   * `agent(P)` (ADR-038): `P` is a declared persona (`E_SEMANTIC_120`), never
   * the requester, an ancestor, a descendant or a persona step of the same
   * workflow (G1, `121`), and only decides (G2, `122`). One model judging its
   * own request is a warning (Q8, `123`), never a refusal.
   */
  private checkApprovalAgent(
    decider: AST.ApprovalAgent,
    from: AST.PersonaDeclaration | null,
    requester: EffectivePersona | null,
    workflow: AST.WorkflowDeclaration | null
  ): void {
    const name = decider.persona.name;
    const agent = this.lookupPersonaDeclaration(name, from ?? undefined);
    if (agent === null) {
      const symbol = this.currentScope.lookup(name);
      this.error(
        symbol
          ? `agent(${name}) names a ${symbol.kind}, and only a persona decides an approval`
          : `agent(${name}) names no declared persona`,
        decider.persona.span,
        ErrorCode.SEMANTIC_APPROVAL_UNKNOWN_AGENT,
        `Declare persona ${name} { intent: "…" } — a persona that only decides — or name one that is declared`
      );
      return;
    }
    if (
      this.refuseTemplateAsAgent(
        agent,
        name,
        decider.persona.span,
        `agent(${name}) names it to decide an approval`
      )
    ) {
      return;
    }
    const effective = resolveEffectivePersona(agent, this.inheritanceLookups());

    if (requester !== null) {
      const relation = selfDesignation(requester, effective);
      if (relation !== null) {
        this.error(
          relation === 'self'
            ? `Persona '${requester.name}' names itself to approve its own actions`
            : `Persona '${requester.name}' names its ${relation} '${name}' to approve its actions`,
          decider.span,
          ErrorCode.SEMANTIC_APPROVAL_SELF_DESIGNATED,
          'An approving persona is a separate judge (ADR-038 G1): name a persona outside its inheritance chain, or use role("…") or requester'
        );
      }
    }
    if (workflow !== null) {
      const invoked = this.workflowPersonas(workflow) ?? [];
      if (invoked.includes(effective.name)) {
        this.error(
          `Workflow '${workflow.id.name}' names '${name}' to approve a step, and '${name}' runs in the same workflow`,
          decider.span,
          ErrorCode.SEMANTIC_APPROVAL_SELF_DESIGNATED,
          'An approving persona judges a run it takes no part in (ADR-038 G1): name a persona the workflow never invokes, or use role("…") or requester'
        );
      }
    }

    const violations = deciderOnlyViolations(agent, effective);
    if (violations.length > 0) {
      this.error(
        `agent(${name}) names a persona that does more than decide: it declares ${violations.join(', ')}`,
        decider.span,
        ErrorCode.SEMANTIC_APPROVAL_AGENT_NOT_DECIDER_ONLY,
        `An approving persona only decides (ADR-038 G2). Remove from '${name}': ${violations.map((v) => DECIDER_ONLY_FIX[v]).join('; ')} — or declare a separate persona to decide`
      );
    }

    if (requester !== null) {
      const shared = sharedModel(requester, effective);
      if (shared !== null) {
        this.warning(
          `agent(${name}) and '${requester.name}' declare the same ${shared}: one model would judge its own request`,
          decider.span,
          ErrorCode.SEMANTIC_APPROVAL_AGENT_SAME_MODEL,
          `Give '${name}' another provider or tier, so the filter is not the model it filters (ADR-038 Q8) — a warning, never a refusal`
        );
      }
    }
  }

  /** `approval("reason", 30m, <decider>)` in a workflow (ADR-031, ADR-038). */
  private checkApprovalStep(expr: AST.WorkflowApprovalExpr): void {
    for (const problem of approvalStepProblems(expr)) {
      this.error(
        problem.message,
        problem.span,
        approvalProblemCode(problem, 'step'),
        problem.fix
      );
    }
    // A `within` written and refused (`097`) is not "no timeout".
    if (expr.within === null && this.approvalDefaultWithinMs === null) {
      this.error(
        'This approval step has no timeout, and the project declares none',
        expr.span,
        ErrorCode.SEMANTIC_APPROVAL_NO_TIMEOUT,
        'Write approval("…", 30m, role("…")), or "approval": { "within": "30m" } in pcl.json'
      );
    }
    if (expr.decider?.kind === 'ApprovalAgent') {
      this.checkApprovalAgent(expr.decider, null, null, this.currentWorkflow);
    }
  }

  /** Where a persona's own `lock` property was written. */
  private lockSpan(decl: AST.PersonaDeclaration): Span | null {
    const property = decl.body.members.find(
      (member) =>
        member.kind === 'PropertyDeclaration' &&
        (member as AST.PropertyDeclaration).name.name === 'lock'
    );
    return property?.span ?? null;
  }

  /** The span of a persona's ARAL section `name`, or null when undeclared. */
  private aralSectionSpan(
    decl: AST.PersonaDeclaration,
    name: string
  ): Span | null {
    const property = decl.body.members.find(
      (member) =>
        member.kind === 'PropertyDeclaration' &&
        (member as AST.PropertyDeclaration).name.name === name
    );
    return property?.span ?? null;
  }

  /**
   * `access { }` and the resource arguments it governs (ADR-015 D5).
   *
   * The decisions live in `src/access`; this resolves what they need from the
   * scope — the capabilities the persona grants, and the kinds its descendants
   * consume — and reports what comes back.
   */
  private checkAccess(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const granted = this.grantedCapabilities(effective);

    // The kinds a descendant's capabilities consume: an ancestor's block
    // governs its children's arguments, which is how a family's boundary is
    // written once.
    const descendants: AST.CapabilityDeclaration[] = [];
    let descendantSubject = false;
    for (const grant of this.descendantsOf(decl.id.name)) {
      if (grant.persona === decl) continue;
      descendants.push(...grant.capabilities);
      if (grant.subject) descendantSubject = true;
    }

    for (const diagnostic of checkPersonaAccess(
      decl,
      effective,
      granted,
      kindsGoverned(descendants, descendantSubject),
      {
        project: this.capabilityImplementations,
        host: this.hostResolverIds,
      }
    )) {
      this.error(
        diagnostic.message,
        diagnostic.span,
        diagnostic.code,
        diagnostic.suggestion
      );
    }
  }

  /** The capability declarations a persona effectively grants, resolved. */
  private grantedCapabilities(
    effective: EffectivePersona
  ): GrantedCapability[] {
    const declaration = this.lookupPersonaDeclaration(effective.name);
    return effective.capabilities.flatMap((capability) =>
      capability.declaration === null
        ? []
        : [
            {
              span:
                declaration === null
                  ? (capability.reference?.span ?? capability.declaration.span)
                  : this.capabilitySourceSpan(declaration, capability),
              decl: capability.declaration,
            },
          ]
    );
  }

  /**
   * The personas in scope that inherit from `ancestor`, each resolved once
   * per scope and symbol generation, in `personasInScope` order.
   */
  private descendantsOf(ancestor: string): readonly DescendantGrant[] {
    // Taken before resolving: a definition made while resolving leaves the
    // index stale, and the next call rebuilds it.
    const stamp = this.lookupStamp();
    const cached = this.descendantIndex;
    if (
      cached !== null &&
      cached.scope === this.currentScope &&
      cached.stamp.length === stamp.length &&
      cached.stamp.every((value, index) => value === stamp[index])
    ) {
      return cached.byAncestor.get(ancestor) ?? [];
    }
    const byAncestor = new Map<string, DescendantGrant[]>();
    const lookups = this.inheritanceLookups();
    for (const persona of this.personasInScope()) {
      const theirs = resolveEffectivePersona(persona, lookups);
      const grant: DescendantGrant = {
        persona,
        capabilities: this.grantedCapabilities(theirs).map(
          (entry) => entry.decl
        ),
        subject: (theirs.access?.subjects.length ?? 0) > 0,
      };
      for (const name of new Set(theirs.ancestry)) {
        const list = byAncestor.get(name);
        if (list === undefined) byAncestor.set(name, [grant]);
        else list.push(grant);
      }
    }
    this.descendantIndex = { scope: this.currentScope, stamp, byAncestor };
    return byAncestor.get(ancestor) ?? [];
  }

  /**
   * What a name resolved from the current scope depends on: each enclosing
   * scope's generation, and every declaration a path can reach.
   */
  private lookupStamp(): number[] {
    const stamp = [Scope.declarationGeneration];
    for (
      let scope: Scope | null = this.currentScope;
      scope !== null;
      scope = scope.parent
    ) {
      stamp.push(scope.generation);
    }
    return stamp;
  }

  /** Every persona declaration visible from the current scope. */
  private personasInScope(): AST.PersonaDeclaration[] {
    const found = new Set<AST.PersonaDeclaration>();
    for (
      let scope: Scope | null = this.currentScope;
      scope !== null;
      scope = scope.parent
    ) {
      for (const symbol of scope.symbols.values()) {
        if (
          symbol.kind === 'persona' &&
          symbol.declaration?.kind === 'PersonaDeclaration'
        ) {
          found.add(symbol.declaration as AST.PersonaDeclaration);
        }
      }
    }
    return [...found];
  }

  /**
   * Where a persona's own access rule named `name` was written, so a widening
   * is reported on the rule rather than on the `extends` clause.
   */
  private accessRuleSpan(
    decl: AST.PersonaDeclaration,
    name: string | null
  ): Span | null {
    if (name === null) return null;
    for (const member of decl.body.members) {
      if (member.kind !== 'PersonaAccessDeclaration') continue;
      const read = accessPolicyFromDeclaration(
        member as AST.PersonaAccessDeclaration
      );
      for (let b = 0; b < read.policy.kinds.length; b++) {
        const index = read.policy.kinds[b]!.rules.findIndex(
          (rule) => rule.name === name
        );
        if (index >= 0) return read.spanOf({ block: b, rule: index });
      }
    }
    return null;
  }

  private followingPersonaDeclaration(
    name: string
  ): AST.PersonaDeclaration | null {
    const declaration = this.followingLookup(name)?.declaration;
    return declaration?.kind === 'PersonaDeclaration'
      ? (declaration as AST.PersonaDeclaration)
      : null;
  }

  /**
   * The persona `name` designates. `from` is the declaration whose clause
   * names it: when that one came in through an `import`, the name is its own
   * file's, and is resolved in the imported closure (ADR-037 D6).
   */
  private lookupPersonaDeclaration(
    name: string,
    from?: AST.PersonaDeclaration
  ): AST.PersonaDeclaration | null {
    const symbol = this.lookupFrom(from ?? null, name);
    if (symbol?.kind !== 'persona') return null;
    const declaration = symbol.declaration;
    return declaration?.kind === 'PersonaDeclaration'
      ? (declaration as AST.PersonaDeclaration)
      : null;
  }

  /**
   * `extends` refusals: an undeclared parent, a cycle, a widened boundary
   * (ADR-010 D1, D5).
   *
   * Each one is decidable, so each one is an error rather than a resolution
   * chosen for the author. A widened tool policy is **not** quietly intersected:
   * a persona that ran with less than its file permits would be a silent
   * degradation, which is the defect class this language refuses everywhere.
   */
  private reportInheritanceProblems(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    for (const problem of effective.problems) {
      if (isCapabilityInheritanceProblem(problem)) {
        // An interface's own problems are reported once, at the interface
        // (`checkInterface`); an unknown name in `implements` by
        // `checkDeclaredInterfaces`. Only what this persona inherits badly is
        // this persona's.
        if (
          problem.kind === 'unknown-interface' ||
          problem.kind === 'interface-cycle' ||
          problem.owner !== decl.id.name
        ) {
          continue;
        }
        const described = describeCapabilityProblem(problem);
        this.error(
          described.message,
          problem.span,
          described.code,
          described.suggestion
        );
        continue;
      }
      switch (problem.kind) {
        case 'named-value':
          this.error(
            `Persona '${decl.id.name}': ${problem.problem.message}`,
            problem.span,
            problem.problem.code,
            problem.problem.suggestion
          );
          break;
        case 'unknown-parent':
          this.error(
            `Unknown parent persona: ${problem.parent}`,
            problem.span,
            ErrorCode.SEMANTIC_UNKNOWN_PARENT_PERSONA,
            `'${decl.id.name}' extends a persona that is not declared. Declare persona ${problem.parent} { … } in this file or module, or remove the extends clause`,
            { kind: 'unknown-parent', name: problem.parent }
          );
          break;
        case 'cycle':
          this.error(
            `Inheritance cycle: ${problem.chain.join(' extends ')}`,
            problem.span,
            ErrorCode.SEMANTIC_INHERITANCE_CYCLE,
            'A persona cannot inherit from itself, directly or through its ancestors. Break the cycle, or share the common part as a skill both personas require'
          );
          break;
        case 'widened-tool-policy':
          this.error(
            `Persona '${decl.id.name}' allows tool "${problem.tool}", which its ancestor '${problem.parent}' ${problem.reason === 'denied' ? 'denies' : 'does not allow'}`,
            problem.span,
            ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY,
            `Inheritance narrows a boundary, never widens it (ADR-010 D5): allow "${problem.tool}" on '${problem.parent}' if the family should have it, drop it from '${decl.id.name}', or stop extending '${problem.parent}'`
          );
          break;
        case 'relaxed-policy':
          this.error(
            `Persona '${decl.id.name}' relaxes ${problem.key}, which its ancestor '${problem.parent}' forbids`,
            problem.span,
            ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY,
            `A child is governed at least as strictly as its parent (ADR-010 D5): remove the relaxation, or stop extending '${problem.parent}'`
          );
          break;
        case 'relaxed-audit':
          this.error(
            `Persona '${decl.id.name}' declares a weaker audit than its ancestor '${problem.parent}': ${problem.detail}`,
            this.aralSectionSpan(decl, 'audit') ?? problem.span,
            ErrorCode.SEMANTIC_AUDIT_RELAXED,
            `An audit only tightens down the inheritance chain (ADR-029 D6): declare at least the ancestor's level on '${decl.id.name}', remove its audit section to inherit it, or stop extending '${problem.parent}'`
          );
          break;
        case 'lowered-risk':
          this.error(
            `Persona '${decl.id.name}' declares risk ${problem.level}, below its ancestor '${problem.parent}' (${problem.parentLevel})`,
            riskDeclarations(decl.body.members)[0]?.span ?? problem.span,
            ErrorCode.SEMANTIC_RISK_BELOW_COMPOSED,
            `A level composes upward (ADR-030): declare at least risk: ${problem.parentLevel} on '${decl.id.name}', remove its risk to inherit '${problem.parent}''s, or stop extending '${problem.parent}'`
          );
          break;
        case 'relaxed-approval': {
          const relaxed = problem.relaxed;
          this.error(
            relaxed.reason === 'longer'
              ? `Persona '${decl.id.name}' waits longer for approval of ${relaxed.kind} ${relaxed.target} than its ancestor '${relaxed.parent}'`
              : relaxed.reason === 'other-role'
                ? `Persona '${decl.id.name}' names another role to approve ${relaxed.kind} ${relaxed.target} than its ancestor '${relaxed.parent}'`
                : `Persona '${decl.id.name}' names a decider no stricter than ${describeDecider(relaxed.parentDecider)} to approve ${relaxed.kind} ${relaxed.target}, which its ancestor '${relaxed.parent}' requires`,
            relaxed.span,
            ErrorCode.SEMANTIC_APPROVAL_RELAXED,
            relaxed.reason === 'longer'
              ? `An inherited approval only narrows (ADR-031): restate it with a within no longer than '${relaxed.parent}''s, or remove the entry to inherit it`
              : relaxed.reason === 'other-role'
                ? `Who decides is the ancestor's to say (ADR-031): keep role as '${relaxed.parent}' declares it, or remove the entry to inherit it`
                : `A decider only gets stricter down the chain (ADR-038 G8): agent(…) → requester → role("…"). Keep ${describeDecider(relaxed.parentDecider)}, move to a stricter kind, or remove the entry to inherit it`
          );
          break;
        }
        case 'relaxed-lock':
          this.error(
            `Persona '${decl.id.name}' declares lock: false, and its ancestor '${problem.parent}' is locked`,
            this.lockSpan(decl) ?? problem.span,
            ErrorCode.SEMANTIC_LOCK_RELAXED,
            `A lock seals every descendant (ADR-016 D3): remove lock: false — the child stays locked — or stop extending '${problem.parent}'`
          );
          break;
        case 'widened-access-rule': {
          const widened = problem.widened;
          this.error(
            `Persona '${decl.id.name}' widens the ${widened.kind} access of its ancestor '${widened.parent}'` +
              (widened.rule !== null ? `: rule "${widened.rule}"` : '') +
              ` — ${widened.detail}`,
            this.accessRuleSpan(decl, widened.rule) ?? problem.span,
            ErrorCode.SEMANTIC_ACCESS_WIDENED_RULE,
            `An inherited access boundary only narrows (ADR-015 D8): ${
              widened.parentRule !== null
                ? `write the rule inside "${widened.parentRule}" of '${widened.parent}'`
                : `grant it on '${widened.parent}' if the family should have it`
            }, drop it from '${decl.id.name}', or stop extending '${widened.parent}'`
          );
          break;
        }
      }
    }
  }

  /**
   * Every contract an ancestor binds, the child binds too (ADR-010 D2).
   *
   * This is the obligation inheritance rests on. Without it, extending a
   * governed persona would produce an ungoverned one and nothing would say so —
   * the reason ADR-009 D1 removed the construct altogether. The obligation is
   * per **name**, not per block: a child that replaced its parent's secret check
   * with a length check would otherwise compile, and the weakening would be
   * undetectable.
   *
   * A contract bound by a composed fragment satisfies it: composition is
   * monotonic, so the check does run.
   */
  private checkInheritedContracts(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    bound: ReadonlyMap<string, { verifier: string; from: string | null }>
  ): void {
    const missing = unboundInheritedContracts(effective, new Set(bound.keys()));

    for (const contract of missing) {
      this.error(
        `Persona '${decl.id.name}' does not bind contract '${contract.name}', which its parent '${contract.parent}' binds`,
        decl.extends?.span ?? decl.span,
        ErrorCode.SEMANTIC_UNBOUND_INHERITED_CONTRACT,
        `A contract is never inherited, so it must be declared here: add verify { ${contract.name}: "<verifier.id>" } to '${decl.id.name}' — the verifier is yours to choose — or stop extending '${contract.parent}'`
      );
    }
  }

  /**
   * `implements I` — a shape the persona must satisfy, copying nothing
   * (ADR-010 D6).
   *
   * Checked against the **effective** persona, so a property a parent supplies
   * and a contract a fragment binds both satisfy the requirement. An interface
   * requires; it never provides.
   */
  private checkDeclaredInterfaces(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    bound: ReadonlyMap<string, { verifier: string; from: string | null }>
  ): void {
    if ((decl.implements ?? []).length === 0) return;

    const problems = checkImplementedInterfaces(
      decl,
      effective,
      new Set(bound.keys()),
      (name, from) => this.lookupInterfaceDeclaration(name, from)
    );

    for (const problem of problems) {
      switch (problem.kind) {
        case 'unknown-interface':
          this.error(
            `Unknown interface: ${problem.name}`,
            problem.span,
            ErrorCode.SEMANTIC_UNKNOWN_INTERFACE,
            `'${decl.id.name}' implements something that is not a declared interface. Declare interface ${problem.name} { … }, or remove it from the implements clause`
          );
          break;
        case 'missing-property':
          this.error(
            `Persona '${decl.id.name}' does not satisfy interface '${problem.interfaceName}': property '${problem.property}' is missing or has the wrong type`,
            problem.span,
            ErrorCode.SEMANTIC_INTERFACE_NOT_SATISFIED,
            `Declare ${problem.property} on '${decl.id.name}', inherit it from a parent, or drop '${problem.interfaceName}' from the implements clause. An interface requires a declaration; it never provides one (ADR-010 D6)`
          );
          break;
        case 'missing-contract':
          this.error(
            `Persona '${decl.id.name}' does not satisfy interface '${problem.interfaceName}': contract '${problem.contract}' is not bound`,
            problem.span,
            ErrorCode.SEMANTIC_INTERFACE_NOT_SATISFIED,
            `Add verify { ${problem.contract}: "<verifier.id>" } to '${decl.id.name}', or compose a skill that binds it. The interface names the contract; the persona chooses the verifier`
          );
          break;
      }
    }
  }

  /**
   * Validate `verify { }` and `on_violation:` on a persona (ADR-005 D1, D4b).
   *
   * The verifier identifier is checked for shape here; that it is *registered*
   * is checked by the runtime when the persona is loaded, because the host
   * allowlist does not exist at compile time. Both refusals happen before the
   * first invocation.
   */
  private checkPersonaContract(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const contracts = new Map<string, AST.PersonaVerifyBinding>();
    let verifyBlock: AST.PersonaVerifyDeclaration | null = null;
    let onViolation: AST.PersonaOnViolationDeclaration | null = null;
    let onStream: AST.PersonaOnStreamDeclaration | null = null;

    for (const member of decl.body.members) {
      if (member.kind === 'PersonaVerifyDeclaration') {
        const block = member as AST.PersonaVerifyDeclaration;
        if (verifyBlock) {
          this.error(
            `Duplicate verify block in persona '${decl.id.name}'`,
            block.span,
            ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT,
            'Declare every contract in a single verify block'
          );
          continue;
        }
        verifyBlock = block;
      } else if (member.kind === 'PersonaOnViolationDeclaration') {
        const block = member as AST.PersonaOnViolationDeclaration;
        if (onViolation) {
          this.error(
            `Duplicate on_violation in persona '${decl.id.name}'`,
            block.span,
            ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT,
            'Declare a single violation policy'
          );
          continue;
        }
        onViolation = block;
      } else if (member.kind === 'PersonaOnStreamDeclaration') {
        const block = member as AST.PersonaOnStreamDeclaration;
        if (onStream) {
          this.error(
            `Duplicate on_stream in persona '${decl.id.name}'`,
            block.span,
            ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT,
            'Declare a single streaming policy'
          );
          continue;
        }
        onStream = block;
      }
    }

    if (verifyBlock) {
      if (verifyBlock.bindings.length === 0) {
        this.error(
          `Empty verify block in persona '${decl.id.name}'`,
          verifyBlock.span,
          ErrorCode.SEMANTIC_UNKNOWN_GATE,
          'Bind at least one contract, e.g. verify { secrets: "output.no-secrets" }, or remove the block'
        );
      }

      for (const binding of verifyBlock.bindings) {
        const name = binding.name.name;
        if (contracts.has(name)) {
          this.error(
            `Duplicate contract '${name}' in persona '${decl.id.name}'`,
            binding.span,
            ErrorCode.SEMANTIC_DUPLICATE_PERSONA_CONTRACT,
            'Give each contract a distinct name'
          );
          continue;
        }
        contracts.set(name, binding);

        const id = binding.verifier.value;
        if (id.length > 128 || !VERIFIER_ID_PATTERN.test(id)) {
          this.error(
            `Invalid verifier identifier "${id}" for contract '${name}': expected lowercase segments separated by "." or "-"`,
            binding.verifier.span,
            ErrorCode.SEMANTIC_INVALID_VERIFIER_ID,
            'Reference a verifier registered by the host application, e.g. "output.no-secrets". A contract never contains a command or a path'
          );
        }
      }
    }

    this.checkConstraintBindings(decl, contracts, effective);

    if (!onViolation) return;

    // A violation policy with no contract to apply to is declared and inert:
    // nothing would ever consult it (ADR-004 D2, ADR-005 D4b).
    if (!verifyBlock) {
      this.error(
        `Persona '${decl.id.name}' declares on_violation without a verify block: no contract can be violated`,
        onViolation.span,
        ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
        'Add a verify block, e.g. verify { secrets: "output.no-secrets" }, or remove on_violation'
      );
      return;
    }

    if (onViolation.policy.kind !== 'ViolationPolicyRegenerate') return;

    const { min, max } = PERSONA_REGENERATE_LIMITS;
    const attempts = onViolation.policy.attempts;

    if (!attempts) {
      this.error(
        `Unbounded regeneration: "regenerate" requires an explicit number of additional attempts`,
        onViolation.policy.span,
        ErrorCode.SEMANTIC_INVALID_REGENERATE_BOUND,
        `Declare the bound, e.g. regenerate(2). Each attempt re-runs the model, so the bound is what caps the cost`
      );
      return;
    }

    if (
      !Number.isInteger(attempts.value) ||
      attempts.value < min ||
      attempts.value > max
    ) {
      this.error(
        `Invalid regeneration bound ${attempts.raw}: expected an integer between ${min} and ${max}`,
        attempts.span,
        ErrorCode.SEMANTIC_INVALID_REGENERATE_BOUND,
        `A regeneration re-runs the model, multiplying worst-case cost by N + 1; use a small number such as regenerate(2)`
      );
    }
  }

  /**
   * Validate expression constraints in a persona.
   *
   * The runtime never evaluates expression constraints, so the compiler is
   * the only place they can be enforced. A constraint is verified when both
   * the field's declared value and the bound are literals; otherwise it is
   * only type-checked and a warning says that nothing enforces it.
   */
  /**
   * `constraints { "…" -> contract }` — the link that turns prose into a
   * control (ADR-005 D7, ROADMAP 6.5).
   *
   * PCL never infers a check from a sentence: inferring one would manufacture
   * a guarantee nobody wrote. So the only thing to validate here is that the
   * link the author *did* write points at a contract that exists — a binding
   * to a name with no `verify` entry is a check that would silently never run,
   * which is the one outcome ADR-005 refuses everywhere.
   */
  private checkConstraintBindings(
    decl: AST.PersonaDeclaration,
    contracts: ReadonlyMap<string, AST.PersonaVerifyBinding>,
    effective: EffectivePersona
  ): void {
    // A name a parent binds is reported once, by `E_SEMANTIC_033`, which already
    // tells the author to bind it here. Repeating it as an unknown contract
    // would be two errors for one edit.
    const inherited = new Set(
      effective.inheritedContracts.map((contract) => contract.name)
    );
    const unbound: AST.ConstraintItem[] = [];
    let sawBinding = false;

    for (const member of decl.body.members) {
      if (member.kind !== 'ConstraintBlock') continue;

      for (const item of (member as AST.ConstraintBlock).items) {
        if (item.kind === 'StringConstraint') {
          unbound.push(item);
          continue;
        }
        if (item.kind !== 'BoundConstraint') continue;

        sawBinding = true;
        const name = item.contract.name;
        if (contracts.has(name) || inherited.has(name)) continue;

        const known = [...contracts.keys()].sort();
        this.error(
          contracts.size === 0
            ? `Constraint is bound to contract '${name}', but persona '${decl.id.name}' declares no verify block`
            : `Constraint is bound to unknown contract '${name}' in persona '${decl.id.name}'`,
          item.contract.span,
          ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT,
          known.length > 0
            ? `Bind it to one of: ${known.join(', ')}, or drop the arrow to keep the sentence as guidance`
            : `Add the contract with the verifier that decides this sentence, e.g. verify { ${name}: "<verifier id>" } — output.no-secrets and output.tool-allowlist are the reference verifiers, any other is one the host registers — or drop the arrow to keep the sentence as guidance`
        );
      }
    }

    // Reported only when the persona has contracts to bind to, and once for
    // all of them. A persona with no `verify` block has nothing actionable to
    // do about a sentence a verifier could not decide anyway, and a warning it
    // cannot act on is how a project teaches people to ignore warnings. What
    // every persona does get, contract or not, is a system prompt that states
    // which constraints are verified and which are guidance.
    if (unbound.length === 0 || (contracts.size === 0 && !sawBinding)) return;

    this.warning(
      `${unbound.length} constraint(s) of persona '${decl.id.name}' reach the system prompt and are enforced by nothing`,
      unbound[0].span,
      ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
      `Bind a constraint a verifier can decide to the contract that runs it, e.g. ${constraintBindingExample(contracts)}. Leave the rest unbound: they are guidance to the model, and the system prompt says so`
    );
  }

  private validateConstraints(
    decl: AST.PersonaDeclaration,
    personaType: PersonaType,
    effective: EffectivePersona
  ): void {
    const numericBounds: { constraint: ConstraintExpression; bound: number }[] =
      [];

    for (const constraint of personaType.exprConstraints) {
      // 1. The field, on the **effective** persona: one a parent declares is
      // declared (ADR-010 D3). Reading the persona's own members refused
      // `max_tokens <= 8000` under a parent that sets `max_tokens`.
      const fieldType = this.getConstraintFieldType(
        constraint.field,
        effective
      );

      if (!fieldType) {
        this.error(
          `Constraint references unknown field: ${constraint.field}`,
          constraint.span,
          ErrorCode.TYPE_MISSING_PROPERTY,
          `Declare '${constraint.field}' on the persona, or constrain a field it declares`
        );
        continue;
      }

      // A refused value (`max_length <= a ? 1 : 2`) already has its
      // diagnostic (ADR-025 D2); its type is unknowable, so checking the
      // operator against it would only add a second, misleading one.
      if (isRefusedImperative(constraint.valueExpr)) continue;

      // 2. Evaluate constraint value expression. A value that is itself
      // refused (an unknown identifier, a member nothing declares) has its
      // diagnostic; its type is unknowable, so checking the operator against
      // it would add "requires numeric value, got Any" for the same mistake.
      const reportedBefore = this.errors.length;
      const valueType = this.checkExpression(constraint.valueExpr);
      if (this.errors.length > reportedBefore) continue;

      // 3. Check operator compatibility with field type
      const operatorValid = this.validateConstraintOperator(
        constraint.field,
        constraint.operator,
        fieldType,
        valueType,
        constraint.span
      );
      if (!operatorValid) {
        continue;
      }

      // 4. Verify the constraint against the effective value when decidable:
      // after `extends`, after the named-value fold, and once per variant
      // (ADR-046 D3) — the value `Runtime.load` judges it at, by the same
      // function.
      const bound = isVerifiableOperator(constraint.operator)
        ? constantValueOf(constraint.valueExpr)
        : undefined;

      if (typeof bound === 'number') {
        numericBounds.push({ constraint, bound });
      }

      if (bound === undefined) {
        this.reportUnenforcedConstraint(
          `${constraint.field} ${constraint.operator} <expression>`,
          constraint.field,
          constraint.span
        );
        continue;
      }
      this.judgeOwnComparison(
        decl,
        effective,
        {
          field: canonicalField(constraint.field),
          op: constraint.operator as ComparisonConstraint['op'],
          value: bound,
          skill: null,
          via: null,
        },
        constraint.field,
        constraint.span
      );
    }

    this.detectContradictoryConstraints(numericBounds);
    this.checkInheritedComparisons(decl, effective);
  }

  /**
   * E_SEMANTIC_014. `carried` is true when the bound is a literal and the
   * field a setting the runtime applies: the declared value cannot be judged,
   * and every value set at run time is (ADR-046, decision of 2026-12-10).
   */
  private reportUnenforcedConstraint(
    rule: string,
    field: string,
    span: Span,
    carried = false
  ): void {
    this.warning(
      carried
        ? `Constraint '${rule}' cannot be verified at compile time: '${field}' is not declared as a literal, so the value it runs with is unchecked; it is enforced on any value set at run time`
        : `Constraint '${rule}' cannot be verified at compile time and is not enforced at runtime`,
      span,
      ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
      `Give '${field}' a literal value and compare it with a literal (==, !=, <, <=, >, >=) so the compiler can verify it, or write the rule as a string constraint if it is guidance for the model`
    );
  }

  /** A persona's own comparison, judged at each value it runs with. */
  private judgeOwnComparison(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    comparison: ComparisonConstraint,
    written: string,
    span: Span
  ): void {
    const rule = `${written} ${comparison.op} ${formatConstant(comparison.value)}`;
    let unverified = false;
    for (const { outcome, label } of this.comparisonOutcomes(
      decl,
      effective,
      comparison
    )) {
      if (outcome.kind === 'violated') {
        this.error(
          `Constraint '${rule}' is violated: '${written}' is declared as ${formatConstant(outcome.actual)}${label === null ? '' : ` in ${label}`}`,
          span,
          ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION,
          `Change '${written}' to a value that satisfies the constraint, or relax the constraint`
        );
      } else if (outcome.kind !== 'holds') {
        unverified = true;
      }
    }
    if (unverified) {
      this.reportUnenforcedConstraint(
        rule,
        written,
        span,
        comparableSetting(comparison.field) !== null
      );
    }
  }

  /**
   * An ancestor's comparison, judged where the value it bounds changed: at a
   * property this persona redefines. A value the ancestor sees too was
   * judged in the ancestor's own analysis; judging it again here would report
   * one defect once per descendant.
   */
  private checkInheritedComparisons(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    for (const entry of effective.members) {
      if (entry.from === null || entry.member.kind !== 'ConstraintBlock') {
        continue;
      }
      for (const item of (entry.member as AST.ConstraintBlock).items) {
        if (item.kind !== 'ExprConstraint') continue;
        // One the ancestor's analysis found undecidable was reported there.
        const comparison = ownComparisonOf(item, entry.from);
        if (comparison === null) continue;
        const found = effectiveValueOf(effective, comparison.field);
        if (found.property === null || found.from !== null) continue;
        const at = found.property.initializer?.span ?? found.property.span;
        for (const { outcome, label } of this.comparisonOutcomes(
          decl,
          effective,
          comparison
        )) {
          if (outcome.kind === 'violated') {
            this.error(
              `Constraint '${describeComparison(comparison)}' inherited from ${entry.from} is violated: '${item.field.name}' is declared as ${formatConstant(outcome.actual)} in '${decl.id.name}'${label === null ? '' : ` (${label})`}`,
              at,
              ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION,
              `Give '${item.field.name}' a value that satisfies the constraint ${entry.from} declares: a child redefines a value, never the bound its parent placed on it`
            );
          } else if (outcome.kind === 'not-constant') {
            this.reportUnenforcedConstraint(
              describeComparison(comparison),
              item.field.name,
              at,
              comparableSetting(comparison.field) !== null
            );
          }
        }
      }
    }
  }

  /**
   * What `comparison` says of each value the persona runs with: one outcome,
   * or one per variant when the value reads a parameter (ADR-043 D6) — the
   * default resolution folds such a property to a representative nothing
   * runs. A persona past its variant bound is refused already (E_SEMANTIC_151).
   */
  private comparisonOutcomes(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    comparison: ComparisonConstraint
  ): { outcome: ComparisonOutcome; label: string | null }[] {
    const found = effectiveValueOf(effective, comparison.field);
    if (found.property === null || !readsParam(found.property)) {
      return [{ outcome: judgeComparison(comparison, effective), label: null }];
    }
    const lookups = this.inheritanceLookups();
    const space = classifyParams(effective);
    if (space.identity.length === 0) {
      return [{ outcome: judgeComparison(comparison, effective), label: null }];
    }
    if (variantLimitBreach(decl, lookups, space) !== null) return [];
    return [...variantBindings(space)].map((binding) => ({
      outcome: judgeComparison(
        comparison,
        resolveEffectivePersona(decl, lookups, binding)
      ),
      label: instanceKey(decl.id.name, space, binding),
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                 Skill preconditions on their host (ADR-046)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * A skill's comparison is a precondition on every persona that composes it
   * (D1): it names a comparable persona setting (D2), with an operator and a
   * bound the compiler can decide (D5), of the setting's type and vocabulary.
   * Refused here, where it is written, once — not at every persona.
   */
  private checkSkillPreconditions(decl: AST.SkillDeclaration): void {
    for (const member of decl.body.members) {
      if (member.kind !== 'ConstraintBlock') continue;
      for (const item of member.items) {
        if (item.kind !== 'ExprConstraint') continue;
        this.checkSkillPrecondition(decl.id.name, item);
      }
    }
  }

  private checkSkillPrecondition(
    skill: string,
    item: Extract<AST.ConstraintItem, { kind: 'ExprConstraint' }>
  ): void {
    const field = item.field.name;
    if (isRefusedImperative(item.value)) return;
    // A bound that names nothing has its own diagnostic; a second one saying
    // it is not a constant would describe the same mistake.
    const reportedBefore = this.errors.length;
    this.checkExpression(item.value);
    if (this.errors.length > reportedBefore) return;

    const problem = preconditionProblem(item);
    if (problem === null) return;
    const settings = Object.keys(COMPARABLE_SETTINGS).join(', ');
    switch (problem.kind) {
      case 'field':
        this.error(
          `Skill '${skill}' compares '${field}', which is not a persona setting a precondition can bound`,
          item.span,
          ErrorCode.TYPE_MISSING_PROPERTY,
          `A skill's comparison is a precondition on the persona that composes it (ADR-046), so it names a setting that persona declares: ${settings}. A rule for the model is a sentence: "…"`
        );
        return;
      case 'operator':
        this.error(
          `Skill '${skill}': '${field} ${item.op} …' cannot be decided at compile time, so no persona composing the skill could be checked against it`,
          item.span,
          ErrorCode.SEMANTIC_SKILL_PRECONDITION_UNDECIDABLE,
          `Compare with ==, !=, <, <=, > or >=. A pattern or a membership is guidance: write it as a sentence for the model`
        );
        return;
      case 'bound':
        this.error(
          `Skill '${skill}': the bound of '${field} ${item.op} …' is not a compile-time constant, so no persona composing the skill could be checked against it`,
          item.span,
          ErrorCode.SEMANTIC_SKILL_PRECONDITION_UNDECIDABLE,
          `Compare '${field}' with a literal, or with a constant the file declares: ${field} ${item.op} ${field === 'max_tokens' || field === 'maxTokens' ? '8000' : '…'}`
        );
        return;
      case 'type':
        this.error(
          `Skill '${skill}': '${field}' holds ${problem.setting.kind === 'number' ? 'a number' : problem.setting.kind === 'boolean' ? 'true or false' : 'text'}, and '${item.op}' with this bound can never hold for it`,
          item.span,
          ErrorCode.TYPE_MISMATCH,
          problem.setting.kind === 'number'
            ? `Compare against a number literal — "3" is a string, not 3`
            : problem.setting.kind === 'boolean'
              ? `Compare with == true or == false`
              : `'${field}' is compared with == or != against a quoted value, e.g. ${field} == "${problem.setting.vocabulary?.[0] ?? '…'}"`
        );
        return;
      case 'vocabulary':
        this.error(
          `Invalid ${field} '${problem.given}' in the precondition of skill '${skill}': expected one of ${problem.allowed.join(', ')}`,
          item.value.span,
          ErrorCode.SEMANTIC_TYPE_MISMATCH,
          `Write one of the accepted values, e.g. ${field} == "${problem.allowed[0]}"`
        );
        return;
    }
  }

  /**
   * Every precondition of every skill the persona composes, judged at the
   * persona's effective value — independently for each persona and each of
   * its variants (D3), through every path that attaches the skill (D4), and
   * failing closed on a value the file does not state (D5).
   */
  private checkSkillPreconditionsOnHost(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const composed = new Set<string>();
    const reported = new Set<string>();
    for (const entry of effective.requires) {
      const name = entry.reference.typeName.parts
        .map((part) => part.name)
        .join('::');
      const composedKey = entry.key ?? name;
      if (composed.has(composedKey)) continue;
      composed.add(composedKey);
      // An unknown or non-skill name is `checkRequiredSkills`' to report.
      const skill = this.requiredSkill(name, entry.declaredBy);
      if (skill === null) continue;
      // An inherited `requires(...)` is written in the ancestor: the persona
      // being composed is where this one is told.
      const at = entry.from === null ? entry.reference.span : decl.id.span;
      for (const member of skill.body.members) {
        if (member.kind !== 'ConstraintBlock') continue;
        for (const item of member.items) {
          if (item.kind !== 'ExprConstraint') continue;
          // One refused at the skill (D2, D5) is reported there, once.
          // Attributed by the skill's path, as the runtime attributes it.
          const precondition = preconditionOf(item, analyzedSkillPath(skill));
          if (precondition === null) continue;
          this.judgePrecondition(
            decl,
            effective,
            { ...precondition, via: entry.from },
            at,
            reported
          );
        }
      }
    }
  }

  private judgePrecondition(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona,
    precondition: ComparisonConstraint,
    at: Span,
    reported: Set<string>
  ): void {
    const persona = decl.id.name;
    const skill = precondition.skill!;
    const rule = describeComparison(precondition);
    const path = attachmentPath(precondition);
    const field = precondition.field;
    const example = preconditionExample(precondition);
    for (const { outcome, label } of this.comparisonOutcomes(
      decl,
      effective,
      precondition
    )) {
      const who = label === null ? `'${persona}'` : `'${persona}' (${label})`;
      let found: { code: ErrorCodeType; message: string; fix: string };
      switch (outcome.kind) {
        case 'holds':
          continue;
        case 'violated': {
          const source = effectiveValueOf(effective, field);
          const inherited =
            source.property !== null && source.from !== null
              ? ` (inherited from ${source.from})`
              : '';
          found = {
            code: ErrorCode.SEMANTIC_SKILL_PRECONDITION_UNMET,
            message: `Persona ${who} cannot compose skill '${skill}' through ${path}: its precondition '${rule}' is not met — ${field} is ${formatConstant(outcome.actual)}${inherited}`,
            fix: `Set ${field} on '${persona}' to a value that satisfies '${rule}'${example === null ? '' : `, e.g. ${field}: ${example}`}, or stop requiring ${skill}. A skill's precondition is checked for each persona composing it, never relaxed for one`,
          };
          break;
        }
        case 'absent':
          found = {
            code: ErrorCode.SEMANTIC_SKILL_PRECONDITION_UNDECIDABLE,
            message: `Persona ${who} cannot compose skill '${skill}' through ${path}: its precondition '${rule}' needs '${persona}' to declare ${field}, and it declares none`,
            fix: `Declare ${field} with a literal that satisfies '${rule}'${example === null ? '' : `, e.g. ${field}: ${example}`}. The runtime default is not a declaration: a skill asks its guarantee of the file`,
          };
          break;
        case 'not-constant':
          found = {
            code: ErrorCode.SEMANTIC_SKILL_PRECONDITION_UNDECIDABLE,
            message: `Persona ${who} cannot compose skill '${skill}' through ${path}: its precondition '${rule}' cannot be decided, because ${field} is not a compile-time constant`,
            fix: `Declare ${field} with a literal that satisfies '${rule}'${example === null ? '' : `, e.g. ${field}: ${example}`}`,
          };
          break;
      }
      const key = `${found.code}|${found.message}`;
      if (reported.has(key)) continue;
      reported.add(key);
      this.error(found.message, at, found.code, found.fix);
    }
  }

  /**
   * Warn when the numeric bounds declared on one field leave no admissible
   * value, e.g. `max_tokens > 100` together with `max_tokens < 50`.
   */
  private detectContradictoryConstraints(
    bounds: readonly { constraint: ConstraintExpression; bound: number }[]
  ): void {
    const ranges = new Map<
      string,
      { lower?: RangeLimit; upper?: RangeLimit; reported: boolean }
    >();

    for (const { constraint, bound } of bounds) {
      const { field, operator } = constraint;
      let range = ranges.get(field);
      if (!range) {
        range = { reported: false };
        ranges.set(field, range);
      }

      const limit: RangeLimit = {
        value: bound,
        inclusive: operator !== '<' && operator !== '>',
        text: `${field} ${operator} ${formatConstant(bound)}`,
      };
      if (operator === '>' || operator === '>=' || operator === '==') {
        range.lower = tighterLimit(range.lower, limit, 'lower');
      }
      if (operator === '<' || operator === '<=' || operator === '==') {
        range.upper = tighterLimit(range.upper, limit, 'upper');
      }

      const { lower, upper } = range;
      if (
        !range.reported &&
        lower &&
        upper &&
        (lower.value > upper.value ||
          (lower.value === upper.value &&
            !(lower.inclusive && upper.inclusive)))
      ) {
        range.reported = true;
        this.warning(
          `Contradictory constraints on '${field}': no value satisfies both '${lower.text}' and '${upper.text}'`,
          constraint.span,
          ErrorCode.SEMANTIC_CONTRADICTORY_CONSTRAINTS,
          `Remove or relax one of the two constraints`
        );
      }
    }
  }

  /**
   * Get the type of a constraint field from the persona
   */
  private getConstraintFieldType(
    fieldName: string,
    effective: EffectivePersona
  ): Type | null {
    const found = effectiveValueOf(effective, fieldName);
    if (found.property === null) return null;
    const prop = found.property;
    if (prop.type) {
      return this.resolveTypeNode(prop.type);
    }
    if (prop.initializer === null) return BuiltinTypes.Any;
    // An inherited value was checked in its ancestor's analysis: its type is
    // read off the folded constant, so the ancestor's diagnostics are not
    // reported a second time here.
    // An own bare word — `tone: formal` — is a word of its key's vocabulary,
    // judged by that key's own check (ADR-042 D3), never a reference: its
    // type is the value the setting applies.
    if (found.from !== null || prop.initializer.kind === 'Identifier') {
      return found.value === undefined
        ? BuiltinTypes.Any
        : literalTypeOf(found.value);
    }
    return this.checkExpression(prop.initializer);
  }

  /**
   * Validate operator compatibility with types.
   * Returns false when an error was reported.
   */
  private validateConstraintOperator(
    fieldName: string,
    operator: ComparisonOp,
    fieldType: Type,
    valueType: Type,
    span: Span
  ): boolean {
    const numericOps: ComparisonOp[] = ['<', '>', '<=', '>='];
    let valid = true;

    // Validate numeric operators require numeric types for the field
    if (numericOps.includes(operator)) {
      const isFieldNumeric =
        (fieldType instanceof PrimitiveType &&
          (fieldType.name === 'Float' || fieldType.name === 'Int')) ||
        (fieldType instanceof LiteralType &&
          typeof fieldType.value === 'number');

      if (!isFieldNumeric) {
        this.error(
          `Operator '${operator}' cannot be used with field '${fieldName}' of type ${fieldType.toString()}`,
          span,
          ErrorCode.TYPE_MISMATCH,
          `'${operator}' compares numbers: constrain a numeric field, or use == / != on this one`
        );
        valid = false;
      }

      // Also validate the value is numeric
      const isValueNumeric =
        (valueType instanceof PrimitiveType &&
          (valueType.name === 'Float' || valueType.name === 'Int')) ||
        (valueType instanceof LiteralType &&
          typeof valueType.value === 'number');

      if (!isValueNumeric) {
        this.error(
          `Operator '${operator}' requires numeric value, got ${valueType.toString()}`,
          span,
          ErrorCode.TYPE_MISMATCH,
          'Compare against a number literal — "3" is a string, not 3'
        );
        valid = false;
      }
    }

    // Validate 'matches' requires string type
    if (operator === 'matches') {
      const isFieldString =
        (fieldType instanceof PrimitiveType && fieldType.name === 'String') ||
        (fieldType instanceof LiteralType &&
          typeof fieldType.value === 'string');

      if (!isFieldString) {
        this.error(
          `Operator 'matches' cannot be used with field '${fieldName}' of type ${fieldType.toString()}`,
          span,
          ErrorCode.TYPE_MISMATCH,
          "'matches' applies to a String field"
        );
        valid = false;
      }
    }

    // Note: 'in', '==', '!=' are allowed for all types
    return valid;
  }

  /**
   * A router's name is a symbol, so a collision with a persona or a team is
   * caught by the same mechanism that catches any other (`E_SEMANTIC_052`).
   */
  private collectRouter(decl: AST.RouterDeclaration): void {
    const name = decl.id.name;
    if (this.currentScope.hasLocal(name)) {
      this.error(
        `"${name}" is declared twice`,
        decl.id.span,
        ErrorCode.SEMANTIC_ROUTER_DUPLICATE_NAME,
        'A router shares its namespace with personas and teams: rename one of them'
      );
      return;
    }
    this.currentScope.define({
      name,
      type: BuiltinTypes.Any,
      kind: 'variable',
      declaration: decl,
      span: decl.id.span,
    });
  }

  /**
   * The router `written` designates from the current scope — a name or a
   * path `Review::Support` (ADR-041 D3) — or null. A router is a symbol like
   * any declaration, so the scope rule finds it; a side table keyed by its
   * bare name let a module's router and a top-level one stand for each other.
   */
  private routerNamed(written: string): AST.RouterDeclaration | null {
    const declaration = this.currentScope.lookup(written)?.declaration;
    return declaration?.kind === 'RouterDeclaration'
      ? (declaration as AST.RouterDeclaration)
      : null;
  }

  /** The experiment `written` designates from the current scope, or null. */
  private experimentNamed(written: string): AST.ExperimentDeclaration | null {
    const declaration = this.currentScope.lookup(written)?.declaration;
    return declaration?.kind === 'ExperimentDeclaration'
      ? (declaration as AST.ExperimentDeclaration)
      : null;
  }

  /**
   * Every persona or team a `route(…)` through `written` can reach — a
   * router's rules and fallback, an experiment's arms, a router's
   * experiment's arms (ADR-067 D6) — in declaration order. Empty when
   * `written` dispatches nothing.
   */
  private dispatchTargetRefs(written: string): AST.PersonaReference[] {
    const experiment = this.experimentNamed(written);
    if (experiment !== null) return experiment.arms.map((arm) => arm.target);
    const router = this.routerNamed(written);
    if (router === null) return [];
    const direct = [
      ...router.rules.flatMap((rule) => (rule.route ? [rule.route] : [])),
      ...(router.fallback ? [router.fallback] : []),
    ];
    return direct.flatMap((target) => {
      const inner = this.experimentNamed(this.getPersonaRefName(target));
      return inner === null ? [target] : inner.arms.map((arm) => arm.target);
    });
  }

  /**
   * `router` refusals (ADR-018 D4, D5, D6).
   *
   * Every one is decidable from the file, so every one is an error rather
   * than a behaviour discovered at the first unanticipated request. That is
   * the whole reason a predicate is a **set membership** and not an
   * expression: subsumption between two set constraints is decidable, and
   * between two expressions it is not.
   */
  private checkRouter(decl: AST.RouterDeclaration): void {
    const name = decl.id.name;

    // ── shape ──────────────────────────────────────────────────────────
    if (decl.rulesSpans.length > 1) {
      this.error(
        `Router "${name}" declares rules twice; the second would silently win`,
        decl.rulesSpans[1]!,
        ErrorCode.SEMANTIC_ROUTER_MALFORMED,
        'Keep one rules: [ … ] list and merge the entries into it'
      );
    }
    if (decl.fallbackSpans.length > 1) {
      this.error(
        `Router "${name}" declares a fallback twice; the second would silently win`,
        decl.fallbackSpans[1]!,
        ErrorCode.SEMANTIC_ROUTER_MALFORMED,
        'Keep one fallback:'
      );
    }

    if (decl.fallback === null) {
      this.error(
        `Router "${name}" declares no fallback: a request matching no rule would reach nobody`,
        decl.span,
        ErrorCode.SEMANTIC_ROUTER_WITHOUT_FALLBACK,
        'Add fallback: <Persona>, or move the target of the last unconditional rule to it'
      );
    }

    if (decl.rules.length === 0) {
      this.error(
        `Router "${name}" declares no rule, so it always selects its fallback`,
        decl.span,
        ErrorCode.SEMANTIC_ROUTER_MALFORMED,
        'Declare the persona directly instead of routing to it'
      );
    }

    // ── targets ────────────────────────────────────────────────────────
    const checkTarget = (
      reference: AST.PersonaReference | null,
      what: string
    ): void => {
      if (reference === null) return;
      const target = this.getPersonaRefName(reference);
      const symbol = this.currentScope.lookup(target);

      // A router may target an experiment, which targets only personas and
      // teams: depth two at most (ADR-018 D5 as amended by ADR-067 D6).
      if (symbol?.declaration?.kind === 'ExperimentDeclaration') return;

      if (symbol?.declaration?.kind === 'RouterDeclaration') {
        this.error(
          `Router "${name}" ${what} "${target}", which is a router`,
          reference.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET,
          'A router may not route to a router: depth is exactly one, so a cycle is impossible by construction (ADR-018 D5)'
        );
        return;
      }

      if (!symbol) {
        this.error(
          `Router "${name}" ${what} "${target}", which is not a declared persona or team`,
          reference.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET,
          'Declare it, import it, or route to a persona or team of this program'
        );
        return;
      }

      if (symbol.type instanceof PersonaType) {
        this.refuseTemplateAsAgent(
          symbol.declaration,
          target,
          reference.span,
          `router "${name}" ${what} it`
        );
        return;
      }
      if (!(symbol.type instanceof TeamType)) {
        this.error(
          `Router "${name}" ${what} "${target}", which is not a persona or a team`,
          reference.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET,
          'A router selects who answers, not what they may use: a capability, a skill, a tool or a provider is not a target'
        );
      }
    };

    checkTarget(decl.fallback, 'falls back to');

    // ── rules ──────────────────────────────────────────────────────────
    const shapes: Array<RouterRuleShape | null> = [];

    for (const [index, rule] of decl.rules.entries()) {
      checkTarget(rule.route, `routes to`);

      // The reading `Runtime.load` refuses on too (ADR-076 C2).
      const shapeFaults = routerRuleShapeFaults(rule);
      if (shapeFaults.includes('no-target')) {
        this.error(
          `Rule ${index + 1} of router "${name}" names no target`,
          rule.span,
          ErrorCode.SEMANTIC_ROUTER_MALFORMED,
          'Add route: <Persona>'
        );
      }

      if (shapeFaults.includes('no-predicate')) {
        this.error(
          `Rule ${index + 1} of router "${name}" has no predicate, so it matches every request`,
          rule.span,
          ErrorCode.SEMANTIC_ROUTER_MALFORMED,
          'An unconditional rule is a fallback written in the wrong place: move its target to fallback:'
        );
        shapes.push(null);
        continue;
      }

      shapes.push(this.routerRuleShape(name, index, rule));
    }

    // ── reachability (D6) ──────────────────────────────────────────────
    for (let later = 1; later < shapes.length; later++) {
      const b = shapes[later];
      if (!b) continue;
      for (let earlier = 0; earlier < later; earlier++) {
        const a = shapes[earlier];
        if (!a) continue;
        if (!subsumesRouterRule(a, b)) continue;

        this.error(
          `Rule ${later + 1} of router "${name}" can never fire: rule ${earlier + 1} matches every request it matches`,
          decl.rules[later]!.span,
          ErrorCode.SEMANTIC_ROUTER_UNREACHABLE_RULE,
          `Move it before rule ${earlier + 1}, or narrow rule ${earlier + 1}`
        );
        break;
      }
    }

    this.checkRouterSelectsSomething(decl);
  }

  /**
   * `E_SEMANTIC_055`: every rule and the fallback name one target, so the
   * router selects a constant (ADR-019 D6). It decides nothing, and a reader
   * who sees a table assumes it does — the table is noise that reads as
   * policy. Checked only on a well-formed router: a missing fallback or a
   * rule with no target is already refused, and would make "all the same"
   * vacuous.
   */
  private checkRouterSelectsSomething(decl: AST.RouterDeclaration): void {
    if (decl.fallback === null || decl.rules.length === 0) return;
    const fallback = this.getPersonaRefName(decl.fallback);
    for (const rule of decl.rules) {
      if (rule.route === null) return;
      if (this.getPersonaRefName(rule.route) !== fallback) return;
    }
    const name = decl.id.name;
    this.error(
      `Router "${name}" selects "${fallback}" whatever the request: every rule and the fallback name it`,
      // The header, `router Support`: the defect is the router's, not a rule's.
      { ...decl.span, end: decl.id.span.end },
      ErrorCode.SEMANTIC_ROUTER_SINGLE_TARGET,
      `Route to "${fallback}" directly, or give a rule a different target`
    );
  }

  /**
   * An experiment's name is a symbol of its scope, like a router's: a second
   * declaration of the name is E_SEMANTIC_104 (ADR-067 D6).
   */
  private collectExperiment(decl: AST.ExperimentDeclaration): void {
    const name = decl.id.name;
    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate declaration: ${name}`,
        decl.id.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}': an experiment shares the namespace of personas, teams and routers`
      );
      return;
    }
    this.currentScope.define({
      name,
      type: BuiltinTypes.Any,
      kind: 'variable',
      declaration: decl,
      span: decl.id.span,
    });
  }

  /**
   * `experiment` refusals (ADR-067 D6): the shape, read by
   * `compose/experiment` — the reading the runtime applies at load — then
   * what depends on the program around it: each arm targets a declared
   * persona or team, never a router or an experiment, and no two arms target
   * the same one.
   */
  private checkExperiment(decl: AST.ExperimentDeclaration): void {
    const name = decl.id.name;
    for (const problem of readExperiment(decl).problems) {
      this.error(
        problem.message,
        problem.span,
        problem.code,
        problem.suggestion
      );
    }

    const targets = new Map<string, string>();
    for (const arm of decl.arms) {
      if (arm.target.ref.type === 'spawn') continue;
      const target = this.getPersonaRefName(arm.target);
      const symbol = this.currentScope.lookup(target);
      const kind = symbol?.declaration?.kind;
      if (kind === 'RouterDeclaration' || kind === 'ExperimentDeclaration') {
        this.error(
          `Experiment "${name}": the arm "${arm.name.name}" targets "${target}", which is ${kind === 'RouterDeclaration' ? 'a router' : 'an experiment'}`,
          arm.target.span,
          ErrorCode.SEMANTIC_EXPERIMENT_MALFORMED,
          'An arm targets a persona or a team: a router may target an experiment, never the reverse, so dispatch is at most two deep (ADR-018 D5 as amended)'
        );
        continue;
      }
      if (!symbol) {
        this.error(
          `Experiment "${name}": the arm "${arm.name.name}" targets "${target}", which is not a declared persona or team`,
          arm.target.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET,
          'Declare it, import it, or target a persona or team of this program'
        );
        continue;
      }
      if (symbol.type instanceof PersonaType) {
        this.refuseTemplateAsAgent(
          symbol.declaration,
          target,
          arm.target.span,
          `experiment "${name}" targets it`
        );
      } else if (!(symbol.type instanceof TeamType)) {
        this.error(
          `Experiment "${name}": the arm "${arm.name.name}" targets "${target}", which is not a persona or a team`,
          arm.target.span,
          ErrorCode.SEMANTIC_EXPERIMENT_MALFORMED,
          'An experiment compares who answers: a capability, a skill, a workflow or a provider is not an arm'
        );
        continue;
      }
      const earlier = targets.get(target);
      if (earlier !== undefined) {
        this.error(
          `Experiment "${name}": the arms "${earlier}" and "${arm.name.name}" both target "${target}", so they compare nothing`,
          arm.target.span,
          ErrorCode.SEMANTIC_ROUTER_SINGLE_TARGET,
          'Give each arm its own persona or team — a variant is a persona of its own'
        );
        continue;
      }
      targets.set(target, arm.name.name);
    }
  }

  /**
   * A state machine's name is a symbol of its scope, like any declaration's:
   * a second declaration of the name is E_SEMANTIC_104 (ADR-054).
   */
  private collectStateMachine(decl: AST.StateMachineDeclaration): void {
    const name = decl.id.name;
    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate declaration: ${name}`,
        decl.id.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }
    this.currentScope.define({
      name,
      type: BuiltinTypes.Any,
      kind: 'variable',
      declaration: decl,
      span: decl.id.span,
    });
  }

  /**
   * `state_machine` refusals (ADR-054).
   *
   * The graph — shape, states, determinism and totality of the transitions,
   * reachability, a way out, the bound — is decided by `analyzeStateMachine`,
   * the function `Runtime.load` runs too. What depends on the program around
   * the machine is decided here: who each `run:` names (E_SEMANTIC_179), and
   * whether each action's capability exists, takes the transition payload
   * (E_SEMANTIC_182) and is granted to whom the source state runs
   * (E_SEMANTIC_183).
   */
  private checkStateMachine(decl: AST.StateMachineDeclaration): void {
    const name = decl.id.name;
    for (const issue of analyzeStateMachine(decl).issues) {
      this.error(issue.message, issue.span, issue.code, issue.suggestion);
    }

    // ── runners (D2) ───────────────────────────────────────────────────
    const finals = new Set(decl.final.map((state) => state.name));
    const runners = new Map<
      string,
      | { readonly kind: 'persona'; readonly name: string }
      | {
          readonly kind: 'workflow';
          readonly name: string;
          readonly decl: AST.WorkflowDeclaration;
        }
    >();
    const seen = new Set<string>();
    for (const state of decl.states) {
      const stateName = state.name.name;
      if (seen.has(stateName)) continue;
      seen.add(stateName);
      const where = `State "${stateName}" of state machine "${name}"`;

      if (state.run === null) {
        if (!finals.has(stateName)) {
          this.error(
            `${where} runs nothing, and is not final`,
            state.name.span,
            ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
            `Give it run: <Persona or Workflow>, or list ${stateName} in final: [ … ]`
          );
        }
        continue;
      }
      if (state.run.ref.type === 'spawn') {
        this.error(
          `${where} runs ${this.getPersonaRefName(state.run)} several times at once: a state runs one persona or one workflow`,
          state.run.span,
          ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
          'Declare a team of the instances inside a workflow (steps: TheTeam), and run that workflow'
        );
        continue;
      }

      const target = this.getPersonaRefName(state.run);
      const symbol = this.currentScope.lookup(target);
      const declaration = symbol?.declaration;
      if (declaration?.kind === 'PersonaDeclaration') {
        if (
          this.refuseTemplateAsAgent(
            declaration,
            target,
            state.run.span,
            `state "${stateName}" of state machine "${name}" runs it`
          )
        ) {
          continue;
        }
        runners.set(stateName, { kind: 'persona', name: target });
        continue;
      }
      if (declaration?.kind === 'WorkflowDeclaration') {
        const workflow = declaration as AST.WorkflowDeclaration;
        if (state.outcomes !== null) {
          this.error(
            `${where} declares outcomes, and runs workflow "${target}": the outcome instruction would reach the workflow's first step, and the answer would come from its last`,
            state.run.span,
            ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
            'Run a persona in a state that has outcomes — the persona that decides — and keep the workflow in a state of its own'
          );
        }
        // A reading that fails is E_SEMANTIC_043 at the workflow already.
        const reading = this.workflowInput(workflow, 'input');
        if (reading !== null && reading.ok && !admitsEveryText(reading.type)) {
          this.error(
            `${where} runs workflow "${target}", whose input is not text: a state hands its runner the previous state's answer, a string`,
            state.run.span,
            ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
            `Declare input: String in workflow ${target}, or run a workflow that takes text`
          );
        }
        runners.set(stateName, {
          kind: 'workflow',
          name: target,
          decl: workflow,
        });
        continue;
      }
      if (!symbol) {
        this.error(
          `${where} runs "${target}", which is not a declared persona or workflow`,
          state.run.span,
          ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
          'Declare it, import it, or run a persona or a workflow of this program'
        );
        continue;
      }
      this.error(
        `${where} runs "${target}", which is ${declarationKindWord(declaration?.kind ?? '')}, not a persona or a workflow`,
        state.run.span,
        ErrorCode.SEMANTIC_STATE_MACHINE_RUNNER,
        declaration?.kind === 'TeamDeclaration'
          ? `A team runs inside a workflow: declare workflow Run${target} { steps: ${target} } and run that`
          : 'A state runs a persona or a workflow — never a team, a router, a capability, a skill or another machine'
      );
    }

    // ── actions (D6, D7) ───────────────────────────────────────────────
    const signature = payloadSignature(STATE_MACHINE_TRANSITION_PAYLOAD);
    const counted = new Set<string>();
    for (const action of decl.actions) {
      // The call form is refused by the graph check, at its `( … )`.
      if (action.call !== null) continue;
      const pair = transitionKey(action.from.name, action.to.name);
      if (counted.has(pair)) continue;
      counted.add(pair);
      const capability = action.capability.name;
      const declaration = this.declaredCapability(capability);
      if (declaration === null) {
        this.error(
          `on_transition ${action.from.name} -> ${action.to.name}: "${capability}" is not a declared capability or fn`,
          action.capability.span,
          ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
          `Declare fn ${capability}(${signature}) -> { … } and implement it in capabilities/${capability}.ts`
        );
        continue;
      }
      const mismatch = payloadMismatch(
        STATE_MACHINE_TRANSITION_PAYLOAD,
        declaration,
        'transition'
      );
      if (mismatch !== null) {
        this.error(
          `on_transition ${action.from.name} -> ${action.to.name}: "${capability}": ${mismatch}`,
          action.capability.span,
          ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_INVALID,
          `A transition passes (${signature}); declare exactly those inputs`
        );
        continue;
      }
      const runner = runners.get(action.from.name);
      // A source with no runner — final, or one already refused — has its
      // own diagnostic; its rights cannot be asked.
      if (runner === undefined) continue;
      const rights = this.intersectRights(
        runner.kind === 'persona'
          ? [runner.name]
          : this.workflowPersonas(runner.decl)
      );
      if (rights !== null && !rights.has(capability)) {
        this.error(
          `on_transition ${action.from.name} -> ${action.to.name}: ${runner.kind} "${runner.name}", which state "${action.from.name}" runs, does not have "${capability}"`,
          action.capability.span,
          ErrorCode.SEMANTIC_STATE_MACHINE_ACTION_OUTSIDE_RIGHTS,
          runner.kind === 'persona'
            ? `A state machine gains no right: add ${capability} to the capabilities: [...] of ${runner.name}`
            : `A state machine gains no right: ${capability} must be granted to every persona workflow ${runner.name} invokes`
        );
      }
    }
  }

  /** A rule's predicates, validated and normalised for the subsumption test. */
  private routerRuleShape(
    router: string,
    index: number,
    rule: AST.RouterRule
  ): RouterRuleShape | null {
    const shape: {
      topic: Set<string> | null;
      priority: Set<string> | null;
      tags: Set<string>[] | null;
    } = { topic: null, priority: null, tags: null };
    let usable = true;
    // A field written twice is a conjunction at runtime: both must hold.
    const both = (held: Set<string> | null, added: Set<string>): Set<string> =>
      held === null
        ? added
        : new Set([...held].filter((value) => added.has(value)));

    for (const predicate of rule.predicates) {
      const field = predicate.field.name;
      const values = predicate.values.map((v) => v.value);

      // The one reading `Runtime.load` applies too (ADR-076 C2): the field
      // first, then the nature of its values, then whether it has any.
      const fault = routerPredicateFault(predicate);
      if (fault !== null) {
        this.reportRouterPredicateFault(router, index, predicate, fault);
        usable = false;
        continue;
      }

      switch (field) {
        case 'topic':
          // Matched case-insensitively, as `resolveDelegate` already matches
          // an incoming topic: two spellings of one subject are one subject.
          shape.topic = both(
            shape.topic,
            new Set(values.map((v) => v.toLowerCase()))
          );
          break;

        case 'tags':
          shape.tags = [...(shape.tags ?? []), new Set(values)];
          break;

        default:
          // `priority`: its vocabulary is checked by `routerPredicateFault`.
          shape.priority = both(shape.priority, new Set(values));
          break;
      }
    }

    return usable ? shape : null;
  }

  /**
   * One fault `routerPredicateFault` found, named with its span. Every text
   * is fixed: a field is copied only as the identifier it was written as,
   * and no value is ever copied (ADR-076 C5) — the span shows which one.
   */
  private reportRouterPredicateFault(
    router: string,
    index: number,
    predicate: AST.RouterPredicate,
    fault: RouterPredicateFault
  ): void {
    const field = predicate.field.name;
    const rule = `Rule ${index + 1} of router "${router}"`;
    switch (fault) {
      case 'unknown-field':
        this.error(
          `"${field}" is not a routing field`,
          predicate.field.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          ROUTER_FIELD_NEAR_MISSES.has(field)
            ? 'A router decides before any model call: nothing it could read has a complexity or a confidence yet (ADR-018). Route on `topic`, `tags` or `priority`'
            : 'A rule may constrain topic, tags or priority — the fields a request carries and something fills (ADR-018 D2)'
        );
        return;

      case 'unroutable-value': {
        const value = predicate.unroutable?.[0];
        this.error(
          `${rule} gives "${field}" ${value ? ROUTER_NATURE_WORDS[value.nature] : 'a value that is not text'}: a routing field holds words or strings`,
          value?.span ?? predicate.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          field === 'priority'
            ? `Rules are read in order: the order is the priority. A request's priority is one of ${MESSAGE_PRIORITIES.join(', ')}`
            : `Write ${field}: "billing", or a list of them: ${field}: ["billing", "refund"]`
        );
        return;
      }

      case 'no-value':
        this.error(
          `${rule} constrains "${field}" with no value`,
          predicate.span,
          ErrorCode.SEMANTIC_ROUTER_MALFORMED,
          'A predicate with an empty list matches nothing: give it a value or remove it'
        );
        return;

      case 'unknown-priority':
        this.error(
          `${rule} constrains priority with a value that is not a priority`,
          predicate.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          `The vocabulary is ${MESSAGE_PRIORITIES.join(', ')}`
        );
        return;
    }
  }

  /**
   * `primary:` names one of the team's persona members. Membership is the
   * resolved type, not the spelling: `M::P` and `P` written for the same
   * persona are one member, as the runtime resolves both before comparing.
   */
  private checkTeamPrimary(
    decl: AST.TeamDeclaration,
    team: TeamType,
    primaryRef: AST.PersonaReference
  ): void {
    const name = this.getPersonaRefName(primaryRef);
    const symbol = this.currentScope.lookup(name);
    const members = this.teamMemberNames(decl);
    if (!symbol) {
      this.error(
        `Unknown persona: ${name}`,
        primaryRef.span,
        ErrorCode.TYPE_UNKNOWN,
        `Declare a persona named '${name}' and list it in members:, or check for typos`,
        { kind: 'unknown-persona', name }
      );
    } else if (!(symbol.type instanceof PersonaType)) {
      this.error(
        symbol.type instanceof TeamType
          ? `${name} is a team, not a persona: primary: names the persona whose answer leads`
          : `${name} is not a persona: primary: names the persona whose answer leads`,
        primaryRef.span,
        ErrorCode.TYPE_MISMATCH,
        `Name one of the team's persona members as primary: ${members.join(', ')}`
      );
    } else if (!team.members.includes(symbol.type)) {
      this.error(
        `Primary persona ${name} is not a team member`,
        primaryRef.span,
        ErrorCode.SEMANTIC_INVALID_PRIMARY,
        `Add '${name}' to the members list, or choose from available members: ${members.join(', ')}`
      );
    }
  }

  private checkTeam(decl: AST.TeamDeclaration): void {
    const teamSymbol = this.currentScope.lookup(decl.id.name);
    if (!teamSymbol || !(teamSymbol.type instanceof TeamType)) return;

    this.checkHooks(
      'team',
      decl.id.name,
      decl.body.members,
      () => this.intersectRights(this.teamPersonas(decl)),
      (name) => this.declaredCapability(name)
    );
    this.checkRiskDeclarations(decl.body.members);
    this.checkGroupRisk(
      'team',
      decl.id.name,
      decl.body.members,
      this.teamMemberNames(decl)
    );

    // Collect all member names for duplicate detection
    const memberNames = new Set<string>();
    const memberList: string[] = [];
    let quorumDecl: AST.TeamQuorumDeclaration | null = null;
    let conflictDecl: AST.TeamConflictDeclaration | null = null;
    let mergeDecl: AST.TeamMergeDeclaration | null = null;
    const delegateDecls: AST.TeamDelegateDeclaration[] = [];
    const weightsDecls: AST.TeamWeightsDeclaration[] = [];
    let weightsTable: AST.TeamWeightsTableDeclaration | null = null;
    const topicDecls: AST.TeamTopicDeclaration[] = [];
    const timeoutDecls: AST.TeamTimeoutDeclaration[] = [];

    for (const member of decl.body.members) {
      if (member.kind === 'TeamMembersDeclaration') {
        for (const ref of (member as AST.TeamMembersDeclaration).members) {
          const personaName = this.getPersonaRefName(ref);

          // Phase 1.0A: Duplicate member detection
          if (memberNames.has(personaName)) {
            this.error(
              `Duplicate team member '${personaName}'`,
              ref.span,
              ErrorCode.SEMANTIC_DUPLICATE_MEMBER,
              `Remove the duplicate occurrence of '${personaName}' from the members list`
            );
          }
          memberNames.add(personaName);
          memberList.push(personaName);

          // A spawn of zero instances contributes no member to the team
          if (ref.ref.type === 'spawn' && ref.ref.count.value === 0) {
            this.warning(
              `Spawn count is 0: no instance of '${personaName}' will join the team`,
              ref.span,
              ErrorCode.SEMANTIC_UNREACHABLE_CODE,
              `Use a positive count, or remove '${personaName}' from the members list`
            );
          }

          const persona = this.currentScope.lookup(personaName);
          if (
            persona?.type instanceof PersonaType &&
            !this.refuseTemplateAsAgent(
              persona.declaration,
              personaName,
              ref.span,
              `team ${decl.id.name} lists it as a member`
            )
          ) {
            this.checkTeamMemberParams(decl.id.name, ref, personaName);
          }
          if (!persona) {
            this.error(
              `Unknown persona: ${personaName}`,
              ref.span,
              ErrorCode.TYPE_UNKNOWN,
              `Declare a persona or team named '${personaName}' — anywhere in the file — or check for typos`,
              { kind: 'unknown-persona', name: personaName }
            );
          } else if (persona.type instanceof TeamType) {
            this.error(
              `${personaName} is a team, not a persona — nested teams are not supported`,
              ref.span,
              ErrorCode.SEMANTIC_NESTED_TEAM,
              `A team runs personas: list ${personaName}'s members in team ${decl.id.name} instead, or name ${personaName} as its own step in a workflow`
            );
          } else if (!(persona.type instanceof PersonaType)) {
            this.error(
              `${personaName} is not a persona`,
              ref.span,
              ErrorCode.TYPE_MISMATCH,
              `Only personas can be team members`
            );
          }
        }
      } else if (member.kind === 'TeamPrimaryDeclaration') {
        this.checkTeamPrimary(
          decl,
          teamSymbol.type,
          (member as AST.TeamPrimaryDeclaration).primary
        );
      } else if (member.kind === 'TeamMergeDeclaration') {
        mergeDecl = member as AST.TeamMergeDeclaration;
        this.validateTeamMerge(mergeDecl);
      } else if (member.kind === 'TeamWeightsDeclaration') {
        weightsDecls.push(member as AST.TeamWeightsDeclaration);
      } else if (member.kind === 'TeamWeightsTableDeclaration') {
        weightsTable = member;
      } else if (member.kind === 'TeamQuorumDeclaration') {
        quorumDecl = member as AST.TeamQuorumDeclaration;
      } else if (member.kind === 'TeamConflictDeclaration') {
        conflictDecl = member as AST.TeamConflictDeclaration;
      } else if (member.kind === 'TeamDelegateDeclaration') {
        delegateDecls.push(member as AST.TeamDelegateDeclaration);
      } else if (member.kind === 'TeamTopicDeclaration') {
        topicDecls.push(member);
      } else if (member.kind === 'TeamTimeoutDeclaration') {
        timeoutDecls.push(member);
      } else if (member.kind === 'TeamRetryDeclaration') {
        this.checkRetryPolicy(`Team "${decl.id.name}"`, member.config);
      } else if (member.kind === 'PropertyDeclaration') {
        this.reportUnknownTeamProperty(decl, member as AST.PropertyDeclaration);
      }
    }
    this.refuseRepeatedTeamClauses(decl);

    this.validateTeamTopicAndTimeout(topicDecls, timeoutDecls, mergeDecl);

    // Phase 1.0A: Quorum consistency check
    if (quorumDecl) {
      this.validateTeamQuorum(quorumDecl, memberList.length, decl.span);
    }

    // Phase 1.0A: Conflict order completeness check
    if (conflictDecl) {
      this.validateTeamConflict(conflictDecl, memberList, decl.span);
    }

    this.validateTeamDelegates(delegateDecls, memberList);
    if (weightsTable !== null) {
      this.validateTeamWeightsTable(weightsTable, mergeDecl, memberList, decl);
    } else {
      this.validateTeamWeights(weightsDecls, mergeDecl, memberList, decl);
    }
    this.checkInertLeadClauses(decl, mergeDecl);
  }

  /**
   * `primary:` and `conflict:` under a merge that never reads them — refused
   * with `E_SEMANTIC_081`.
   *
   * Under `merge: consensus`, declaring `primary:`/`conflict:`, inverting them
   * or removing them produced byte-identical results: the clauses read exactly
   * like a decision and decide nothing. Refused like its siblings — a `topic:`
   * without `merge: debate` (`E_SEMANTIC_081`) and `weights { }` without
   * `merge: weighted` (`E_SEMANTIC_058`): a key nothing reads is an error, not
   * a note. A session that later switches mode sets the lead itself
   * (`/persona primary=X`, then `/persona merge=primary`), so the file need not
   * carry an inert one.
   */
  private checkInertLeadClauses(
    decl: AST.TeamDeclaration,
    mergeDecl: AST.TeamMergeDeclaration | null
  ): void {
    // No `merge:` is `merge: primary`, which reads both. A configuration
    // block is already refused by `validateTeamMerge`.
    if (mergeDecl === null || mergeDecl.mode.kind === 'MergeConfigNode') return;
    const mode: string = mergeDecl.mode.mode;
    // An unknown mode is already an error; what it reads is not knowable.
    if (mode === 'primary') return;
    if (mode !== 'custom' && !(MERGE_MODES as readonly string[]).includes(mode))
      return;

    for (const member of decl.body.members) {
      if (member.kind === 'TeamPrimaryDeclaration') {
        const lead = this.getPersonaRefName(
          (member as AST.TeamPrimaryDeclaration).primary
        );
        this.error(
          `Team "${decl.id.name}" declares primary: ${lead}, which merge: ${mode} never reads`,
          member.span,
          ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
          `Only merge: primary keeps its lead's answer. Write merge: primary for ${lead} to decide, merge: dissent for ${lead}'s answer to lead the objections (with conflict: ${lead} > …), or remove primary: — under ${mode} it changes no answer`
        );
      } else if (member.kind === 'TeamConflictDeclaration') {
        const instead = MERGE_WITHOUT_CONFLICT_ORDER.get(mode);
        if (instead === undefined) continue;
        this.error(
          `Team "${decl.id.name}" declares a conflict: order, which merge: ${mode} never reads — it ${instead}`,
          member.span,
          ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
          'Remove conflict:, or pick a mode that consults it — primary, majority, weighted and vote break ties with it, dissent picks its lead by it, compare and roundrobin order by it'
        );
      }
    }
  }

  /**
   * `topic:` and `timeout:` — each declared once, each read (ADR-028 D7).
   *
   * Both had a runtime consumer (`TeamConfig.topic`, read by `merge: debate`;
   * `TeamConfig.timeout`, the per-attempt budget of a member and of a custom
   * strategy) and no applied file spelling. The timeout is held to the same
   * bound as a workflow `timeout:` (`E_SEMANTIC_019`), and a topic on a team
   * that does not debate is a key nothing reads, refused like a weight without
   * `merge: weighted` (ADR-024).
   */
  private validateTeamTopicAndTimeout(
    topics: readonly AST.TeamTopicDeclaration[],
    timeouts: readonly AST.TeamTimeoutDeclaration[],
    mergeDecl: AST.TeamMergeDeclaration | null
  ): void {
    const topic = topics[0];
    if (topic) {
      if (topic.topic.value.trim() === '') {
        this.error(
          'A team topic is empty',
          topic.topic.span,
          ErrorCode.SEMANTIC_TYPE_MISMATCH,
          'Name what the team debates, e.g. topic: "the release plan", or remove it'
        );
      }
      const debates =
        mergeDecl !== null &&
        (mergeDecl.mode.kind === 'SimpleMergeMode' ||
          mergeDecl.mode.kind === 'MergeModeWithArguments') &&
        mergeDecl.mode.mode === 'debate';
      if (!debates) {
        this.error(
          'A team topic is read by merge: debate only, and this team does not debate',
          topic.span,
          ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
          'Write merge: debate, or remove the topic — every other mode would carry it and never read it'
        );
      }
    }

    const timeout = timeouts[0];
    if (timeout) {
      const ms = durationToMs(timeout.duration);
      const { min, max } = WORKFLOW_TIMEOUT_LIMITS_MS;
      if (!Number.isFinite(ms) || ms < min || ms > max) {
        this.error(
          `Invalid team timeout ${timeout.duration.value}${timeout.duration.unit}: expected a duration between 1ms and 24h`,
          timeout.duration.span,
          ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
          'Declare the budget of one member attempt, e.g. "timeout: 45s"'
        );
      }
    }
  }

  /**
   * `merge:` names a mode the runtime implements — **fail closed**.
   *
   * The grammar accepts any identifier, so `merge: bogus` reached
   * `mergeResponses`, missed every `case`, and fell through to the `default:`
   * branch, which picks one answer by the declared conflict order. A team that
   * asked for `debate` and silently got "pick one" is the degradation this
   * language exists to refuse, and the same hole swallowed `merge: Debate` —
   * the capitalised spelling the v1.0.0 showcase taught.
   *
   * An error, not a warning: the file names a behaviour and gets a different
   * one. The command surface already refused the same value
   * (`src/commands/executor.ts:514`), so the two halves now agree.
   */
  private validateTeamMerge(decl: AST.TeamMergeDeclaration): void {
    if (decl.mode.kind === 'CustomMergeMode') {
      this.validateCustomMerge(decl.mode);
      return;
    }
    if (decl.mode.kind === 'MergeModeWithArguments') {
      this.refuseMergeArguments(decl.mode);
      return;
    }
    if (decl.mode.kind === 'MergeConfigNode') {
      // Parsed, never validated and never loaded: `Runtime.loadTeam` had no
      // case for it, so `merge: { mode: debate }` merged by `primary`, and
      // `{ mode: bogus }` compiled clean. Refused by ADR-025 D2 — what parses
      // and nothing consumes is refused, not ignored (ADR-028 D7).
      this.error(
        'A merge configuration block is applied by nothing',
        decl.mode.span,
        ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
        'Write each setting at the top of the team body — `merge: debate`, `weights { A: 0.6  B: 0.4 }`, `topic: "…"`, `timeout: 45s` — the block form was never read, and the team merged by primary'
      );
      return;
    }

    const given: string = decl.mode.mode;
    if ((MERGE_MODES as readonly string[]).includes(given)) return;

    this.error(
      `Unknown merge mode '${given}'`,
      decl.mode.span,
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      unknownMergeModeFix(given)
    );
  }

  /**
   * `merge: debate(rounds: 3, consensus: 0.7)` — ADR-028 D12–D14.
   *
   * Read by `readMergeArguments`, the one reading the runtime and the targets
   * share. Only `debate` takes arguments — `rounds` (bounded like any
   * iteration, `E_SEMANTIC_012`) and `consensus` (a share of the team,
   * `E_SEMANTIC_007`). Every other argument is refused with the construct that
   * does what the author meant (`E_SEMANTIC_081`).
   */
  private refuseMergeArguments(mode: AST.MergeModeWithArgumentsNode): void {
    const given: string = mode.mode;
    if (!(MERGE_MODES as readonly string[]).includes(given)) {
      this.error(
        `Unknown merge mode '${given}'`,
        mode.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        unknownMergeModeFix(given)
      );
      return;
    }

    for (const problem of readMergeArguments(mode).problems) {
      this.error(
        problem.message,
        problem.span,
        problem.kind === 'rounds-invalid'
          ? ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND
          : problem.kind === 'consensus-invalid'
            ? ErrorCode.SEMANTIC_TYPE_MISMATCH
            : problem.kind === 'duplicate'
              ? ErrorCode.SEMANTIC_DUPLICATE_MEMBER
              : ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
        problem.fix
      );
    }
  }

  /**
   * `merge: custom(Name)` — one name, one role, one implementation (ADR-028).
   *
   * The strategy is found exactly as a `fn` is (ADR-026 D4, D5): through the
   * injected resolver, by its declared name and nothing else. Absent resolver
   * means no project, so nothing is implemented and the merge is refused — a
   * host that registers strategies by hand and runs the analyzer passes a
   * resolver that answers for them.
   */
  private validateCustomMerge(mode: AST.CustomMergeModeNode): void {
    const strategy = mode.strategy;
    if (strategy === null || mode.argumentCount !== 1) {
      this.error(
        mode.argumentCount > 1
          ? `A custom merge names one strategy, and this one is given ${mode.argumentCount} arguments`
          : strategy === null && mode.argumentCount === 1
            ? 'A custom merge is named by an identifier'
            : 'A custom merge names no strategy',
        mode.span,
        ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
        'Write `merge: custom(Synthesize)` and implement it in capabilities/Synthesize.ts — a strategy takes no arguments in the file, because what it computes lives in the project'
      );
      return;
    }

    const name = strategy.name;
    if (this.currentScope.lookup(name)?.kind === 'capability') {
      this.error(
        `"${name}" is declared as a capability and named as a merge strategy`,
        strategy.span,
        ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
        'One name carries one role: a capability is offered to a model with its declared shape, a merge strategy is called by the team with the members’ answers. Rename one of the two'
      );
      return;
    }

    const where = `${CAPABILITY_IMPLEMENTATION_DIR}/${name}.ts (or .js, .mjs, or ${CAPABILITY_IMPLEMENTATION_DIR}/${name}.cap.json for another language)`;
    const resolver = this.capabilityImplementations;
    if (resolver === undefined) {
      this.error(
        `Merge strategy "${name}" has no implementation: this file is in no project`,
        strategy.span,
        ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
        `Check the file inside a project (a directory with pcl.json) whose ${where} exists — a strategy is computation, so it lives in the project, never in the file`
      );
      return;
    }

    let found: readonly string[];
    try {
      found = resolver.resolve(name);
    } catch (error) {
      this.error(
        `Merge strategy "${name}" cannot be resolved: ${error instanceof Error ? error.message : String(error)}`,
        strategy.span,
        ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION
      );
      return;
    }

    if (found.length === 0) {
      this.error(
        `Merge strategy "${name}" has no implementation in this project`,
        strategy.span,
        ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
        `Create ${where}. Looked for: ${resolver.candidates(name).join(', ')}`
      );
    } else if (found.length > 1) {
      this.error(
        `Merge strategy "${name}" has ${found.length} implementations`,
        strategy.span,
        ErrorCode.SEMANTIC_CUSTOM_MERGE_WITHOUT_IMPLEMENTATION,
        `Keep exactly one of: ${found.join(', ')} — which one wins is not a question PCL answers for you`
      );
    }
  }

  /**
   * `E_SEMANTIC_139`: a property on a team. Its closed vocabulary is **empty**.
   *
   * A team is its clauses (`TEAM_CLAUSES`); no reader — the runtime, the team
   * document reader, any target — consumes a team `PropertyDeclaration`. A body
   * of `personas:`, `coordinator:`, `mergeMode:` and `config:` compiled with
   * warnings, emitted `{"id": "CODE_REVIEW_TEAM"}` and produced a team with no
   * members — the shape the v1.0.0 documentation taught. Refused like a
   * persona's (`E_SEMANTIC_138`), naming the clause that does what was meant.
   */
  private reportUnknownTeamProperty(
    decl: AST.TeamDeclaration,
    prop: AST.PropertyDeclaration
  ): void {
    const name = prop.name.name;
    // `config { … }` or `config: { … }`, as the older documentation taught:
    // the settings it holds are clauses of the body (ADR-076 D3).
    if (name === 'config') {
      this.error(
        `Team "${decl.id.name}" declares "config", which nothing reads`,
        prop.name.span,
        ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
        `A team has no config block: write its clauses directly — ${TEAM_CLAUSES.join(', ')}`
      );
      return;
    }
    // A clause's own name reaches here only when it is not written as the
    // clause — `retry 2`, `readonly timeout: 5s`: name the clause's form
    // rather than suggesting the very word that was written.
    const clause = (TEAM_CLAUSES as readonly string[]).includes(name);
    const fix = Object.hasOwn(TEAM_PROPERTY_NEAR_MISSES, name)
      ? TEAM_PROPERTY_NEAR_MISSES[name]!
      : clause
        ? `the clause as "${name}: …", with nothing before it and a ":" after it`
        : null;
    const nearest =
      fix === null ? nearestName(name, [...TEAM_CLAUSES, 'risk']) : null;
    this.error(
      `Team "${decl.id.name}" declares "${name}", which nothing reads` +
        (nearest ? ` — did you mean "${nearest}"?` : ''),
      prop.name.span,
      ErrorCode.SEMANTIC_UNKNOWN_TEAM_PROPERTY,
      (fix !== null ? `Write ${fix}. ` : '') +
        `A team has no properties: it is ${TEAM_CLAUSES.join(', ')}, its hooks (on …) and its risk. ` +
        'A note for a reader is a // comment; registry metadata belongs on the personas the team names'
    );
  }

  /**
   * A team clause written twice. Every target kept one — the JSON, YAML,
   * TypeScript and Markdown writers the last, the analyzer the union of the
   * member lists — so an export of `members: [A]  members: [B]` lost `A`.
   */
  private refuseRepeatedTeamClauses(decl: AST.TeamDeclaration): void {
    const seen = new Set<string>();
    for (const member of decl.body.members) {
      const clause = TEAM_CLAUSE_OF_KIND[member.kind];
      if (clause === undefined) continue;
      if (seen.has(clause)) {
        this.error(
          `Team "${decl.id.name}" declares ${clause} twice`,
          member.span,
          ErrorCode.SEMANTIC_DUPLICATE_MEMBER,
          `Keep one ${clause}${clause === 'members' || clause === 'delegate' || clause === 'weights' ? ', with every entry in it' : ''}: a second one replaced the first in every export`
        );
      }
      seen.add(clause);
    }
  }

  /**
   * `weights { }` and `merge: weighted` require each other (ADR-024).
   *
   * `TeamConfig.weights` had no file spelling: it was set by a command and
   * nowhere else, so `merge: weighted` declared in a file loaded with an empty
   * map, every member fell back to a weight of 1, and the mode was `majority`
   * wearing another name — with no diagnostic at all.
   *
   * Both directions are errors, for the same reason the provider checks are
   * (ADR-011 D3): a key whose consumer is absent reads exactly like a key that
   * works, and a mode that silently means another mode is worse.
   */
  /**
   * `weights: table(…)` (ADR-067 D5): the same requirement as `weights { }`
   * — `merge: weighted` reads it, and nothing else does — and a table fitted
   * for this team over exactly its members. A replicated member (`3 x P`)
   * has no name of its own a table could weigh.
   */
  private validateTeamWeightsTable(
    declaration: AST.TeamWeightsTableDeclaration,
    mergeDecl: AST.TeamMergeDeclaration | null,
    memberList: readonly string[],
    team: AST.TeamDeclaration
  ): void {
    const weighted =
      mergeDecl !== null &&
      mergeDecl.mode.kind === 'SimpleMergeMode' &&
      mergeDecl.mode.mode === 'weighted';
    if (!weighted) {
      this.error(
        `Team "${team.id.name}" pins weights and declares no merge to apply them`,
        declaration.span,
        ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER,
        'Write `merge: weighted`, or drop the table — only that mode reads these weights'
      );
      return;
    }
    const replicated = team.body.members.some(
      (member) =>
        member.kind === 'TeamMembersDeclaration' &&
        member.members.some((ref) => ref.ref.type === 'spawn')
    );
    if (replicated) {
      this.error(
        `Team "${team.id.name}" pins weights and replicates a member: a pinned table weighs named members, and a replica has no name of its own`,
        declaration.span,
        ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID,
        'Declare the members by name to pin their weights, or weigh them in a weights { } block'
      );
      return;
    }
    this.pinnedTable(declaration.table, 'weights', {
      subject: team.id.name,
      names: memberList,
    });
  }

  private validateTeamWeights(
    declarations: readonly AST.TeamWeightsDeclaration[],
    mergeDecl: AST.TeamMergeDeclaration | null,
    memberList: readonly string[],
    team: AST.TeamDeclaration
  ): void {
    const weighted =
      mergeDecl !== null &&
      mergeDecl.mode.kind === 'SimpleMergeMode' &&
      mergeDecl.mode.mode === 'weighted';

    if (declarations.length === 0) {
      if (weighted) {
        this.error(
          `Team "${team.id.name}" merges by weight and declares no weights`,
          mergeDecl!.span,
          ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER,
          memberList.length > 0
            ? `Add a block, e.g. weights { ${memberList
                .map((name, index) => `${name}: ${index === 0 ? '0.6' : '0.4'}`)
                .slice(0, 2)
                .join(
                  '  '
                )} } — without it every member weighs the same and "weighted" means "majority"`
            : 'Declare the team members, then weight them in a weights { } block'
        );
      }
      return;
    }

    if (!weighted) {
      this.error(
        `Team "${team.id.name}" declares weights and no merge to apply them`,
        declarations[0]!.span,
        ErrorCode.SEMANTIC_TEAM_WEIGHTS_WITHOUT_CONSUMER,
        'Write `merge: weighted`, or drop the block — only that mode reads these weights'
      );
      return;
    }

    const seen = new Set<string>();
    for (const declaration of declarations) {
      for (const entry of declaration.entries) {
        const name = entry.member.name;

        if (seen.has(name)) {
          this.error(
            `Member '${name}' is weighted twice`,
            entry.span,
            ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID,
            'A member carries one weight: keep the entry you meant and remove the other'
          );
          continue;
        }
        seen.add(name);

        if (!memberList.includes(name)) {
          this.error(
            `Weighted persona '${name}' is not a team member`,
            entry.member.span,
            ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID,
            memberList.length > 0
              ? `Weight one of: ${memberList.join(', ')}`
              : "Declare the team's members before weighting them"
          );
        }

        // Strictly positive: a member weighted 0 can never win, which is
        // "remove the member" written in a way nothing says out loud. Not
        // required to sum to 1, unlike provider fusion weights — no quorum
        // counts a share of team weight, so normalising would be a constraint
        // with no consumer.
        const weight = entry.weight.value;
        if (!(weight > 0) || weight > 1) {
          this.error(
            `Invalid weight ${weight} for '${name}': expected a number greater than 0 and at most 1`,
            entry.weight.span,
            ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID,
            'A weight multiplies the confidence of that member; 0 would make it unable ever to win, so remove the member instead'
          );
        }
      }
    }

    // A member the block forgets silently keeps the default of 1, which can
    // outweigh a member the author deliberately weighted down.
    const missing = memberList.filter((name) => !seen.has(name));
    if (missing.length > 0) {
      this.error(
        `Team "${team.id.name}" weights some members and not ${missing.map((name) => `'${name}'`).join(', ')}`,
        declarations[0]!.span,
        ErrorCode.SEMANTIC_TEAM_WEIGHT_INVALID,
        `An unweighted member defaults to 1 and would outweigh every weight below it. Weight all of: ${memberList.join(', ')}`
      );
    }
  }

  /**
   * `delegate { subject: Member }` — the subject is claimed once, and the
   * member is one of the team's own (ROADMAP 9.4).
   *
   * Both refusals exist because the runtime's fallback is deliberately quiet:
   * `resolveDelegate` routes to the whole team when a delegate is not a member,
   * which is right at run time — a member can be swapped out — and wrong for a
   * file, where it would mean a declared delegation that never once applies.
   */
  private validateTeamDelegates(
    declarations: readonly AST.TeamDelegateDeclaration[],
    memberList: readonly string[]
  ): void {
    // Matched case-insensitively, as `TeamInstance.resolveDelegate` matches an
    // incoming topic: `security` and `Security` are one subject, so declaring
    // both is one of them silently losing.
    const claimed = new Map<string, string>();

    for (const declaration of declarations) {
      for (const entry of declaration.entries) {
        const topic =
          entry.topic.kind === 'Identifier'
            ? entry.topic.name
            : entry.topic.value;
        const key = topic.toLowerCase();
        const member = this.getPersonaRefName(entry.member);

        const previous = claimed.get(key);
        if (previous !== undefined) {
          this.error(
            `Subject '${topic}' is delegated twice`,
            entry.span,
            ErrorCode.SEMANTIC_DUPLICATE_DELEGATE,
            `It is already delegated to '${previous}'. A subject has one delegate, so keep the entry you meant and remove the other`
          );
          continue;
        }
        claimed.set(key, member);

        if (!memberList.includes(member)) {
          this.error(
            `Delegate '${member}' is not a team member`,
            entry.member.span,
            ErrorCode.SEMANTIC_DELEGATE_NOT_MEMBER,
            memberList.length > 0
              ? `Add '${member}' to the members list, or delegate '${topic}' to one of: ${memberList.join(', ')}`
              : `Declare the team's members before delegating a subject to one`
          );
        }
      }
    }
  }

  /**
   * Phase 1.0A: Validate quorum does not exceed member count
   */
  private validateTeamQuorum(
    quorumDecl: AST.TeamQuorumDeclaration,
    memberCount: number,
    span: Span
  ): void {
    const required = quorumDecl.required.value;
    const total = quorumDecl.total.value;

    if (required > memberCount) {
      this.error(
        `Quorum ${required}/${total} exceeds member count ${memberCount}`,
        span,
        ErrorCode.SEMANTIC_INVALID_QUORUM,
        `Change quorum to at most ${memberCount}/${total}, or add more team members`
      );
    }

    if (total > memberCount) {
      this.warning(
        `Quorum total ${total} exceeds member count ${memberCount}`,
        span,
        ErrorCode.SEMANTIC_INVALID_QUORUM,
        `Consider changing quorum total to ${memberCount} to match actual team size`
      );
    }

    if (required > total) {
      this.error(
        `Quorum required ${required} cannot exceed total ${total}`,
        span,
        ErrorCode.SEMANTIC_INVALID_QUORUM,
        `Change quorum to ${total}/${total} for unanimity, or reduce the required count`
      );
    }
  }

  /**
   * Phase 1.0A: Validate all members are in conflict resolution order
   */
  private validateTeamConflict(
    conflictDecl: AST.TeamConflictDeclaration,
    memberList: string[],
    span: Span
  ): void {
    const conflictOrder = conflictDecl.order.map((ref) =>
      this.getPersonaRefName(ref)
    );

    const missingFromConflict = memberList.filter(
      (m) => !conflictOrder.includes(m)
    );

    if (missingFromConflict.length > 0) {
      const fullOrder = [...conflictOrder, ...missingFromConflict].join(' > ');
      this.warning(
        `Members not in conflict resolution order: ${missingFromConflict.join(', ')}`,
        span,
        ErrorCode.SEMANTIC_CONFLICT_ORDER,
        `Add all members to conflict order, e.g.: conflict: ${fullOrder}`
      );
    }

    // Also check for personas in conflict order that aren't members
    const notInMembers = conflictOrder.filter((c) => !memberList.includes(c));
    if (notInMembers.length > 0) {
      this.error(
        `Conflict resolution order includes non-members: ${notInMembers.join(', ')}`,
        span,
        ErrorCode.SEMANTIC_CONFLICT_ORDER,
        `Remove ${notInMembers.join(', ')} from conflict order, or add them to the members list`
      );
    }
  }

  /** Gate names declared by the workflow being checked; null outside one. */
  private currentWorkflowGates: Map<string, AST.WorkflowGateBinding> | null =
    null;
  /** Gate names referenced by `gate(...)` steps of the workflow being checked. */
  private usedWorkflowGates = new Set<string>();
  /** The workflow whose steps are being checked; null outside one (ADR-038 G1). */
  private currentWorkflow: AST.WorkflowDeclaration | null = null;
  /**
   * The `loop … for` steps of the workflow being checked whose incoming value
   * is the workflow's declared input (`loopsFedByWorkflowInput`).
   */
  private inputFedLoops: ReadonlySet<AST.WorkflowLoopExpr> = new Set();
  /**
   * The workflows each workflow composes by name (`::`), with the reference
   * that composes it — the graph `detectWorkflowCompositionCycles` walks.
   */
  private readonly workflowCompositions = new Map<
    AST.WorkflowDeclaration,
    { target: AST.WorkflowDeclaration; name: string; span: Span }[]
  >();

  /**
   * The `input` type collected for this declaration, or Any when it declares
   * none — or when its name was taken by an earlier declaration, whose input
   * is not this one's.
   */
  private declaredWorkflowInput(decl: AST.WorkflowDeclaration): Type {
    const symbol = this.currentScope.lookup(decl.id.name);
    return symbol?.declaration === decl && symbol.type instanceof WorkflowType
      ? symbol.type.inputType
      : BuiltinTypes.Any;
  }

  private checkWorkflow(decl: AST.WorkflowDeclaration): void {
    const seen = new Set<string>();
    const gates = new Map<string, AST.WorkflowGateBinding>();
    let steps: AST.WorkflowStepsDeclaration | null = null;
    let request: AST.WorkflowRequestDeclaration | null = null;

    for (const member of decl.body.members) {
      const label = SINGLETON_WORKFLOW_MEMBERS[member.kind];
      if (label) {
        if (seen.has(member.kind)) {
          this.error(
            `Duplicate '${label}' in workflow ${decl.id.name}`,
            member.span,
            ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
            `Keep a single '${label}' declaration`
          );
          continue;
        }
        seen.add(member.kind);
      }

      switch (member.kind) {
        case 'WorkflowStepsDeclaration':
          steps = member;
          break;
        case 'WorkflowGatesDeclaration':
          this.checkGateBindings(member, gates);
          break;
        case 'WorkflowRetryDeclaration':
          this.checkRetryPolicy(`Workflow "${decl.id.name}"`, member.config);
          break;
        case 'WorkflowTimeoutDeclaration':
          this.checkWorkflowTimeout(member);
          break;
        case 'WorkflowFallbackDeclaration':
          this.checkWorkflowStepName(
            this.getPersonaRefName(member.fallback),
            member.fallback.span,
            false
          );
          break;
        case 'WorkflowOnFailureDeclaration':
          this.checkOnFailurePolicy(member);
          break;
        case 'WorkflowConditionDeclaration':
          // Runtime conditions have their own scope (input, result,
          // iteration and built-in functions), not the declaration scope
          // checkExpression resolves names against.
          this.checkRuntimeCondition(
            member.condition,
            ['input'],
            'when',
            this.declaredWorkflowInput(decl)
          );
          break;
        case 'WorkflowRequestDeclaration':
          request = member;
          this.checkRequestFields(member);
          break;
        case 'WorkflowImagesDeclaration':
          this.checkWorkflowImages(decl, member);
          break;
        case 'PropertyDeclaration':
          this.checkWorkflowProperty(decl, member);
          break;
      }
    }

    if (request) this.checkRequestConsumers(decl, request);
    this.checkWorkflowInputType(decl);
    this.checkWorkflowInputType(decl, 'output');
    this.checkHooks(
      'workflow',
      decl.id.name,
      decl.body.members,
      () => this.intersectRights(this.workflowPersonas(decl)),
      (name) => this.declaredCapability(name)
    );
    this.checkRiskDeclarations(decl.body.members);
    this.checkGroupRisk(
      'workflow',
      decl.id.name,
      decl.body.members,
      this.workflowInvokedNames(decl)
    );

    this.currentWorkflowGates = gates;
    this.currentWorkflow = decl;
    this.usedWorkflowGates = new Set();
    this.inputFedLoops = new Set(
      steps ? loopsFedByWorkflowInput(steps.steps) : []
    );
    try {
      if (steps) {
        this.checkWorkflowExpression(steps.steps);
      }
    } finally {
      this.currentWorkflowGates = null;
      this.currentWorkflow = null;
      this.inputFedLoops = new Set();
    }

    for (const [name, binding] of gates) {
      if (!this.usedWorkflowGates.has(name)) {
        this.warning(
          `Gate '${name}' is declared but no gate() step uses it: it verifies nothing`,
          binding.span,
          ErrorCode.SEMANTIC_UNKNOWN_GATE,
          `Add a step such as "gate(${name})" to the workflow steps, or remove the binding`
        );
      }
    }
  }

  /**
   * `images: [ … ]` (ADR-064 A1): each entry names a head the workflow
   * invokes **directly** — a persona or team step, the router of a
   * `route(R)` step, a workflow composed with `::`, the `fallback:` or the
   * escalation persona — written once, never a spawn. A list that designates
   * nothing would silently drop a caller's images: refused. Whether a
   * designated head can see images is the host's providers', known only at
   * run time: the executor checks it before step 1.
   */
  private checkWorkflowImages(
    decl: AST.WorkflowDeclaration,
    member: AST.WorkflowImagesDeclaration
  ): void {
    const name = decl.id.name;
    const code = ErrorCode.SEMANTIC_WORKFLOW_IMAGES_RECIPIENT;
    if (member.recipients.length === 0) {
      this.error(
        `Workflow "${name}" declares images: [] — no step would be handed the run's images, and a caller's images would be dropped`,
        member.span,
        code,
        'Name the steps that read the images, e.g. images: [Describe]; remove images: to hand them to every step'
      );
      return;
    }

    const heads = new Set<string>();
    const routedTargets = new Map<string, string>();
    const deciders = new Set<string>();
    const visit = (expr: AST.WorkflowExpression): void => {
      for (const step of this.invokedHeadsOf(expr)) heads.add(step);
      if (expr.kind === 'WorkflowRouteExpr') {
        heads.add(expr.router.name);
        const targets = this.dispatchTargetRefs(expr.router.name);
        for (const target of targets) {
          routedTargets.set(this.getPersonaRefName(target), expr.router.name);
        }
      }
      if (
        expr.kind === 'WorkflowApprovalExpr' &&
        expr.decider?.kind === 'ApprovalAgent'
      ) {
        deciders.add(expr.decider.persona.name);
      }
      AST.workflowChildExpressions(expr).forEach(visit);
    };
    for (const other of decl.body.members) {
      if (other.kind === 'WorkflowStepsDeclaration') visit(other.steps);
      if (other.kind === 'WorkflowFallbackDeclaration') {
        heads.add(this.getPersonaRefName(other.fallback));
      }
      if (
        other.kind === 'WorkflowOnFailureDeclaration' &&
        other.policy.kind === 'FailurePolicyEscalate'
      ) {
        heads.add(this.getPersonaRefName(other.policy.persona));
      }
    }

    const seen = new Set<string>();
    for (const recipient of member.recipients) {
      const written = this.getPersonaRefName(recipient);
      if (recipient.ref.type === 'spawn') {
        this.error(
          `images: designates "${recipient.ref.count.value}x${written}", a spawn: a designation names what a step invokes`,
          recipient.span,
          code,
          `Write images: [${written}]`
        );
        continue;
      }
      if (seen.has(written)) {
        this.error(
          `images: designates "${written}" twice`,
          recipient.span,
          code,
          `Keep a single ${written}`
        );
        continue;
      }
      seen.add(written);
      if (heads.has(written)) continue;

      const router = routedTargets.get(written);
      const listed = [...heads];
      this.error(
        `images: designates "${written}", which workflow "${name}" does not invoke directly`,
        recipient.span,
        code,
        router !== undefined
          ? `"${written}" is reached only through route(${router}): designate the router, images: [${router}] — every target it can select is then handed the images`
          : deciders.has(written)
            ? `"${written}" decides an approval(...) on the step's text and is never handed images: remove it`
            : listed.length === 0
              ? 'The workflow invokes nothing: declare steps first'
              : `The workflow invokes ${listed
                  .sort()
                  .map((head) => `"${head}"`)
                  .join(', ')}`
      );
    }
  }

  /**
   * The heads one step expression invokes, as the runtime will name them: a
   * persona or team step by its name or path, each operand of a composition
   * — `A :: B` written as a qualified reference whose head is a step
   * included, by the rule `checkNamedStep` and the runtime share.
   */
  private invokedHeadsOf(expr: AST.WorkflowExpression): string[] {
    if (expr.kind === 'WorkflowComposeExpr') {
      return expr.workflows.flatMap((operand) =>
        operand.kind === 'Identifier' ? [operand.name] : []
      );
    }
    if (expr.kind !== 'WorkflowPersonaRef') return [];
    const ref = expr.ref;
    if (ref.ref.type === 'qualified') {
      const head = this.currentScope.lookup(ref.ref.path.parts[0]!.name);
      const parts = qualifiedCompositionParts(
        ref,
        () => head?.kind === SymbolKind.Module,
        () =>
          head?.type instanceof PersonaType ||
          head?.type instanceof TeamType ||
          head?.type instanceof WorkflowType
      );
      if (parts !== null) return [...parts];
    }
    return [this.getPersonaRefName(ref)];
  }

  /**
   * The fields of `request { }`, checked against the router's own vocabulary.
   *
   * `E_SEMANTIC_051` is reused rather than given a twin (ADR-019 D6):
   * `request { complexity: 0.8 }` must say exactly what a router rule that
   * writes `complexity` says. A request carries **one** topic and **one**
   * priority, so a list there is refused: the any-of reading belongs to a
   * rule, which describes a set of requests, not to a request.
   */
  private checkRequestFields(decl: AST.WorkflowRequestDeclaration): void {
    const seen = new Set<string>();
    for (const entry of decl.fields) {
      const field = entry.field.name;
      if (seen.has(field)) {
        this.error(
          `request { } declares "${field}" twice; the second would silently win`,
          entry.span,
          ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
          `Keep a single ${field}:`
        );
        continue;
      }
      seen.add(field);
      this.checkRequestField(entry);
    }
  }

  private checkRequestField(entry: AST.WorkflowRequestField): void {
    const field = entry.field.name;
    const single = !entry.list && entry.values.length === 1;

    switch (field) {
      case 'topic':
        if (!single) {
          this.error(
            `request { topic } holds one value: a request has one subject`,
            entry.span,
            ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
            'Write topic: "billing". A list of topics belongs to a router rule, which describes a set of requests'
          );
        }
        return;

      case 'tags':
        if (entry.values.length === 0) {
          this.error(
            `request { tags: [] } declares no tag`,
            entry.span,
            ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
            'A request with no tag is a request that does not declare tags: remove the field'
          );
        }
        return;

      case 'priority': {
        if (!single) {
          this.error(
            `request { priority } holds one value: a request has one priority`,
            entry.span,
            ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
            `Write one of ${MESSAGE_PRIORITIES.join(', ')}, e.g. priority: high`
          );
          return;
        }
        const value = entry.values[0]!;
        if (!(MESSAGE_PRIORITIES as readonly string[]).includes(value.value)) {
          // The value is not copied: the span shows it (ADR-076 C5).
          this.error(
            'request { priority } holds a value that is not a priority',
            value.span,
            ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
            `The vocabulary is ${MESSAGE_PRIORITIES.join(', ')}`
          );
        }
        return;
      }

      default:
        this.error(
          `"${field}" is not a routing field`,
          entry.field.span,
          ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
          'A request may declare topic, tags or priority — the fields a router reads (ADR-018 D2)'
        );
    }
  }

  /**
   * `E_SEMANTIC_054`: a `request { }` block, or one of its fields, that
   * nothing reads (ADR-019 driver 3).
   *
   * A field is read when a `route(R)` step reachable from this workflow goes
   * through a router whose rules constrain it, or — for `topic` only — when a
   * step reaches a team with a `delegate { }` block, which dispatches on the
   * message topic the run now carries. Reachable includes the workflows this
   * one composes with `::`: they run under this workflow's request.
   */
  private checkRequestConsumers(
    decl: AST.WorkflowDeclaration,
    request: AST.WorkflowRequestDeclaration
  ): void {
    const name = decl.id.name;
    if (request.fields.length === 0) {
      this.error(
        `Workflow "${name}" declares an empty request { }: it sets nothing`,
        request.span,
        ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        'Declare topic, tags or priority, or remove the block'
      );
      return;
    }

    const reads = this.requestFieldsRead(decl, new Set());
    if (reads.fields.size === 0) {
      this.error(
        `Workflow "${name}" declares request { } but no step routes`,
        request.span,
        ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        'Add a route(R) step that reads it, or remove the block'
      );
      return;
    }

    const routers = [...reads.routers];
    const who =
      routers.length === 0
        ? 'no router a step routes through'
        : routers.length === 1
          ? `no rule of router "${routers[0]}"`
          : `no rule of routers ${routers.map((r) => `"${r}"`).join(', ')}`;

    for (const entry of request.fields) {
      const field = entry.field.name;
      if (!REQUEST_FIELDS.has(field) || reads.fields.has(field)) continue;
      this.error(
        `request { ${requestFieldSource(entry)} } is never read: ${who} constrains ${field}`,
        entry.span,
        ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        `Remove the field, or add a ${field} predicate to the router that should read it`
      );
    }
  }

  /**
   * The request fields a workflow's run can read, and the routers that read
   * them. Visits the steps, the workflow `fallback:` and the escalation
   * persona — each is invoked with the run's metadata — and the workflows
   * composed by name, once each.
   */
  private requestFieldsRead(
    decl: AST.WorkflowDeclaration,
    visiting: Set<string>,
    into: { fields: Set<string>; routers: Set<string> } = {
      fields: new Set(),
      routers: new Set(),
    }
  ): { fields: Set<string>; routers: Set<string> } {
    if (visiting.has(decl.id.name)) return into;
    visiting.add(decl.id.name);

    const byName = (name: string): void => {
      const symbol = this.currentScope.lookup(name);
      const declaration = symbol?.declaration;
      if (!declaration) return;
      if (declaration.kind === 'TeamDeclaration') {
        const delegates = (
          declaration as AST.TeamDeclaration
        ).body.members.some(
          (member) => member.kind === 'TeamDelegateDeclaration'
        );
        if (delegates) into.fields.add('topic');
      } else if (declaration.kind === 'WorkflowDeclaration') {
        this.requestFieldsRead(
          declaration as AST.WorkflowDeclaration,
          visiting,
          into
        );
      }
    };

    const byRouter = (router: string): void => {
      // An experiment reads no request field: it assigns by the caller.
      const experiment = this.experimentNamed(router);
      if (experiment !== null) {
        for (const arm of experiment.arms) {
          byName(this.getPersonaRefName(arm.target));
        }
        return;
      }
      const declaration = this.routerNamed(router);
      if (!declaration) return;
      into.routers.add(router);
      for (const rule of declaration.rules) {
        for (const predicate of rule.predicates) {
          if (REQUEST_FIELDS.has(predicate.field.name)) {
            into.fields.add(predicate.field.name);
          }
        }
        if (rule.route) byName(this.getPersonaRefName(rule.route));
      }
      if (declaration.fallback) {
        byName(this.getPersonaRefName(declaration.fallback));
      }
    };

    const visit = (expr: AST.WorkflowExpression): void => {
      for (const name of stepNamesOf(expr)) byName(name);
      if (expr.kind === 'WorkflowRouteExpr') byRouter(expr.router.name);
      AST.workflowChildExpressions(expr).forEach(visit);
    };

    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') visit(member.steps);
      if (member.kind === 'WorkflowFallbackDeclaration') {
        byName(this.getPersonaRefName(member.fallback));
      }
      if (
        member.kind === 'WorkflowOnFailureDeclaration' &&
        member.policy.kind === 'FailurePolicyEscalate'
      ) {
        byName(this.getPersonaRefName(member.policy.persona));
      }
    }
    return into;
  }

  /**
   * The hooks an entity declares (ADR-027): no body (075), only where the hook
   * fires (076), one per type (079), a capability whose input is exactly the
   * hook's payload (077), and within the entity's rights (078).
   *
   * `rights` is computed only when a hook needs it, and null when the entity's
   * rights cannot be known (an unresolved member already has its error).
   */
  private checkHooks(
    kind: HookEntityKind,
    entity: string,
    members: readonly AST.ASTNode[],
    rights: () => ReadonlySet<string> | null,
    /**
     * What a hook's capability name designates for this entity: a persona's
     * own tool first (an inherited `Searchable::search` is its `search`,
     * ADR-040), a group's top-level declaration.
     */
    target: (name: string) => AST.CapabilityDeclaration | null,
    locked = false
  ): void {
    const seen = new Set<string>();
    let granted: ReadonlySet<string> | null | undefined;

    for (const member of members) {
      if (member.kind !== 'HookDeclaration') continue;
      const hook = member as AST.HookDeclaration;
      const at = `@${hook.hookType}`;

      if (hook.body !== null || hook.capability === null) {
        this.error(
          `${at} on ${kind} "${entity}" has a body: code in a .pcl file`,
          hook.body?.span ?? hook.span,
          ErrorCode.SEMANTIC_HOOK_WITH_BODY,
          `A hook names the capability it triggers, and the computation lives in the project: write ${at}(notify) and declare fn notify(${hookPayloadSignature(hook.hookType, kind)}) -> { … }, implemented in capabilities/notify.ts`
        );
        continue;
      }

      if (!HOOK_ENTITIES[hook.hookType].includes(kind)) {
        this.error(
          `${at} never fires on a ${kind}`,
          hook.span,
          ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
          `${at} fires on ${HOOK_ENTITIES[hook.hookType].join(', ')}`
        );
        continue;
      }

      if (hook.hookType === 'onRetry' && !declaresRetry(members)) {
        // ADR-050 D2.6: the event `onRetry` follows exists only when a retry
        // is declared — a workflow's `withRetry` and a team's member
        // collection both stop after the first attempt at a count of 0.
        this.error(
          `${at} never fires on ${kind} "${entity}": it declares no retry`,
          hook.span,
          ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
          `Declare retry: N (N ≥ 1) in the ${kind}, or remove the hook`
        );
        continue;
      }

      if (locked && HOOKS_SILENT_WHEN_LOCKED.includes(hook.hookType)) {
        this.error(
          `${at} never fires on locked persona "${entity}"`,
          hook.span,
          ErrorCode.SEMANTIC_HOOK_NOT_APPLICABLE,
          'A locked persona is active from its installation, and activate, deactivate, spawn and despawn are refused on it: remove the hook, or use @onMessage / @onComplete'
        );
        continue;
      }

      if (seen.has(hook.hookType)) {
        this.error(
          `${kind} "${entity}" declares ${at} twice`,
          hook.span,
          ErrorCode.SEMANTIC_DUPLICATE_HOOK,
          'One hook of a type per entity: name one capability that does both'
        );
        continue;
      }
      seen.add(hook.hookType);

      const name = hook.capability.name;
      const declaration = target(name);
      if (declaration === null) {
        this.error(
          `${at}(${name}): "${name}" is not a declared capability or fn`,
          hook.capability.span,
          ErrorCode.SEMANTIC_HOOK_TARGET_INVALID,
          `Declare fn ${name}(${hookPayloadSignature(hook.hookType, kind)}) -> { … } and implement it in capabilities/${name}.ts`
        );
        continue;
      }

      const mismatch = hookPayloadMismatch(hook.hookType, kind, declaration);
      if (mismatch !== null) {
        this.error(
          `${at}(${name}): ${mismatch}`,
          hook.capability.span,
          ErrorCode.SEMANTIC_HOOK_TARGET_INVALID,
          `${at} on a ${kind} passes (${hookPayloadSignature(hook.hookType, kind)}); declare exactly those inputs`
        );
        continue;
      }

      if (granted === undefined) granted = rights();
      if (granted !== null && !granted.has(name)) {
        this.error(
          `${at}(${name}): ${kind} "${entity}" does not have "${name}"`,
          hook.capability.span,
          ErrorCode.SEMANTIC_HOOK_OUTSIDE_RIGHTS,
          kind === 'persona'
            ? `A hook gains no right: add ${name} to capabilities: [...] (or declare the fn in the persona)`
            : `A hook gains no right: ${name} must be granted to every persona this ${kind} invokes`
        );
      }
    }
  }

  /** A capability declared in scope under `key`, or null. */
  private declaredCapability(key: string): AST.CapabilityDeclaration | null {
    const declaration = this.currentScope.lookup(key)?.declaration;
    return declaration?.kind === 'CapabilityDeclaration'
      ? (declaration as AST.CapabilityDeclaration)
      : null;
  }

  /** The capabilities a persona effectively has (ADR-027 D6), or null. */
  private personaCapabilityNames(name: string): ReadonlySet<string> | null {
    const declaration = this.lookupPersonaDeclaration(name);
    if (!declaration) return null;
    const effective = resolveEffectivePersona(
      declaration,
      this.inheritanceLookups()
    );
    return new Set(effectiveCapabilityNames(effective));
  }

  /**
   * `risk:` members that mean nothing (ADR-030): a second one, a spelling in
   * neither vocabulary (`E_SEMANTIC_090`), `unacceptable` (`E_SEMANTIC_093`),
   * an empty `because`.
   */
  private checkRiskDeclarations(members: readonly AST.ASTNode[]): void {
    riskDeclarations(members).forEach((declared, index) => {
      if (index > 0) {
        this.error(
          'risk is declared twice',
          declared.span,
          ErrorCode.SEMANTIC_RISK_MALFORMED,
          'One level per entity: keep the higher one'
        );
        return;
      }
      const written = declared.written.name;
      if (declared.level === null) {
        if (PROHIBITED_RISK_SPELLINGS.includes(written)) {
          this.error(
            `risk: ${written} names a prohibited practice (EU AI Act art. 5), not a level`,
            declared.written.span,
            ErrorCode.SEMANTIC_RISK_PROHIBITED,
            'A file cannot declare a practice that may not be run: remove the entity, or classify what it does with low, medium, high or critical'
          );
          return;
        }
        this.error(
          `"${written}" is not a risk level`,
          declared.written.span,
          ErrorCode.SEMANTIC_RISK_MALFORMED,
          `Write one of ${Object.keys(RISK_SPELLINGS).join(', ')} — minimal is low and limited is medium`
        );
        return;
      }
      if (declared.because !== null && declared.because.value.trim() === '') {
        this.error(
          'because is empty',
          declared.because.span,
          ErrorCode.SEMANTIC_RISK_MALFORMED,
          'Write the reason a reader of an audit needs, or remove because'
        );
      }
    });
  }

  /**
   * What a persona's level requires (ADR-030 D23), and the `autonomous`
   * waiver (D24). Facts known only at load — an audit log, a verified
   * signature — are the runtime's.
   */
  private checkPersonaRisk(
    decl: AST.PersonaDeclaration,
    effective: EffectivePersona
  ): void {
    const autonomy = ownAutonomy(decl);
    const autonomySpan = decl.body.members.find(
      (member) =>
        member.kind === 'PropertyDeclaration' &&
        (member as AST.PropertyDeclaration).name.name === 'autonomous'
    )?.span;
    const risk = effective.risk;

    if (autonomy?.state === 'malformed') {
      this.error(
        `Persona '${decl.id.name}' declares autonomous without a reason`,
        autonomySpan,
        ErrorCode.SEMANTIC_RISK_MALFORMED,
        'Write autonomous: "why no human approves what this persona does", once'
      );
      return;
    }
    if (risk === null || !riskAtLeast(risk.level, 'high')) {
      if (autonomy !== null) {
        this.error(
          `Persona '${decl.id.name}' is autonomous, and its level requires nothing to waive`,
          autonomySpan,
          ErrorCode.SEMANTIC_RISK_MALFORMED,
          'autonomous waives what risk: high or critical requires: remove it, or declare the level'
        );
      }
      return;
    }

    const ungated = ungatedWrites(
      this.grantedCapabilities(effective).map((entry) => entry.decl),
      effective.access,
      effective.approvals
    );
    const unmet = unmetRequirements(risk.level, {
      because: risk.because !== null,
      approval: ungated.length === 0,
      lock: effective.lock !== null,
      verify: decl.body.members.some(
        (member) => member.kind === 'PersonaVerifyDeclaration'
      ),
      audit: null,
      signature: null,
    });
    const listed = unmet.map((requirement) =>
      requirement === 'approval'
        ? `approval of ${ungated.join(', ')} (${REQUIREMENT_FIX.approval})`
        : `${requirement} (${REQUIREMENT_FIX[requirement]})`
    );
    if (autonomy !== null) {
      // D34: the approvals the file declares are bypassed too — say so.
      const declared = (effective.approvals?.entries.length ?? 0) > 0;
      this.warning(
        `Persona '${decl.id.name}' is autonomous: at risk ${risk.level} it runs without ` +
          (unmet.length > 0
            ? listed.join('; ')
            : 'human approval at run time') +
          (declared && unmet.length > 0
            ? '; no decider — human or agent — is asked for the approvals it declares either'
            : '') +
          '. It loads only where the host passes allowAutonomous, and the audit records each waiver',
        autonomySpan,
        ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
        'Remove autonomous to require these controls again'
      );
      return;
    }
    if (unmet.length > 0) {
      this.error(
        `Persona '${decl.id.name}' is risk ${risk.level} and lacks: ${listed.join('; ')}`,
        riskDeclarations(decl.body.members)[0]?.span ?? decl.id.span,
        ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
        `A level is load-bearing (ADR-030): add what is missing, or lower the level if ${risk.level} overstates what the persona does. ` +
          (risk.level === 'critical'
            ? 'At load the runtime also requires an audit log and a verified signature, which no file can prove'
            : 'At load the runtime also requires an audit log, which no file can prove')
      );
    }
  }

  /**
   * A team or a workflow: at least as risky as what it composes (ADR-030),
   * and `because` written from high up. Its members' own requirements are
   * checked on the members.
   */
  private checkGroupRisk(
    kind: 'team' | 'workflow',
    entity: string,
    members: readonly AST.ASTNode[],
    composed: readonly string[]
  ): void {
    const risk = ownRisk(members);
    if (risk === null) return;
    const at = riskDeclarations(members)[0]!.span;
    const label = kind === 'team' ? 'Team' : 'Workflow';
    let highest: { name: string; level: RiskLevel } | null = null;
    for (const name of composed) {
      const level = this.entityRisk(name, new Set());
      if (
        level !== null &&
        (highest === null || riskRank(level) > riskRank(highest.level))
      ) {
        highest = { name, level };
      }
    }
    if (highest !== null && riskRank(risk.level) < riskRank(highest.level)) {
      this.error(
        `${label} '${entity}' declares risk ${risk.level}, below '${highest.name}' (${highest.level})`,
        at,
        ErrorCode.SEMANTIC_RISK_BELOW_COMPOSED,
        `A ${kind} is at least as risky as what it ${kind === 'team' ? 'composes' : 'invokes'}: declare risk: ${highest.level}, or remove risk`
      );
    }
    if (riskAtLeast(risk.level, 'high') && risk.because === null) {
      this.error(
        `${label} '${entity}' is risk ${risk.level} and lacks: because (${REQUIREMENT_FIX.because})`,
        at,
        ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
        'A level from high up names its reason, for the audit'
      );
    }
  }

  /** The declared level of a persona (effective) or a team, or null. */
  private entityRisk(name: string, visiting: Set<string>): RiskLevel | null {
    if (visiting.has(name)) return null;
    visiting.add(name);
    const declaration = this.currentScope.lookup(name)?.declaration;
    if (declaration?.kind === 'PersonaDeclaration') {
      return (
        resolveEffectivePersona(
          declaration as AST.PersonaDeclaration,
          this.inheritanceLookups()
        ).risk?.level ?? null
      );
    }
    if (declaration?.kind === 'TeamDeclaration') {
      const team = declaration as AST.TeamDeclaration;
      return highestRisk([
        ownRisk(team.body.members)?.level ?? null,
        ...this.teamMemberNames(team).map((member) =>
          this.entityRisk(member, visiting)
        ),
      ]);
    }
    return null;
  }

  /** A team's members, by name, as written. */
  private teamMemberNames(decl: AST.TeamDeclaration): string[] {
    return decl.body.members
      .filter(
        (member): member is AST.TeamMembersDeclaration =>
          member.kind === 'TeamMembersDeclaration'
      )
      .flatMap((member) =>
        member.members.map((ref) => this.getPersonaRefName(ref))
      );
  }

  /** What a workflow invokes: the personas it can reach, and the teams it names. */
  private workflowInvokedNames(decl: AST.WorkflowDeclaration): string[] {
    const names = new Set(this.workflowPersonas(decl) ?? []);
    const visit = (expr: AST.WorkflowExpression): void => {
      stepNamesOf(expr).forEach((name) => names.add(name));
      AST.workflowChildExpressions(expr).forEach(visit);
    };
    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') {
        visit((member as AST.WorkflowStepsDeclaration).steps);
      }
    }
    return [...names];
  }

  /** What every one of these personas has — a group has no right of its own. */
  private intersectRights(
    personas: readonly string[] | null
  ): ReadonlySet<string> | null {
    if (personas === null) return null;
    const sets: ReadonlySet<string>[] = [];
    for (const persona of personas) {
      const names = this.personaCapabilityNames(persona);
      if (names === null) return null;
      sets.push(names);
    }
    const [first, ...rest] = sets;
    if (first === undefined) return new Set();
    return new Set(
      [...first].filter((name) => rest.every((set) => set.has(name)))
    );
  }

  /**
   * The personas a team's members are. A member that is a team is refused
   * (E_SEMANTIC_232) but still flattened, so that one mistake does not set off
   * a second diagnostic about rights.
   */
  private teamPersonas(
    decl: AST.TeamDeclaration,
    visiting: Set<string> = new Set()
  ): string[] | null {
    if (visiting.has(decl.id.name)) return [];
    visiting.add(decl.id.name);
    const personas: string[] = [];
    for (const member of decl.body.members) {
      if (member.kind !== 'TeamMembersDeclaration') continue;
      for (const ref of (member as AST.TeamMembersDeclaration).members) {
        const resolved = this.namedPersonas(
          this.getPersonaRefName(ref),
          visiting
        );
        if (resolved === null) return null;
        personas.push(...resolved);
      }
    }
    return personas;
  }

  /** A persona, or the personas of a team, by name. */
  private namedPersonas(name: string, visiting: Set<string>): string[] | null {
    const declaration = this.currentScope.lookup(name)?.declaration;
    if (declaration?.kind === 'PersonaDeclaration') return [name];
    if (declaration?.kind === 'TeamDeclaration') {
      return this.teamPersonas(declaration as AST.TeamDeclaration, visiting);
    }
    return null;
  }

  /**
   * Every persona a workflow can invoke: its steps, the members of the teams
   * it names, the targets of the routers it routes through, its fallback, its
   * escalation persona, and the same for the workflows it composes.
   */
  private workflowPersonas(
    decl: AST.WorkflowDeclaration,
    visiting: Set<string> = new Set()
  ): string[] | null {
    if (visiting.has(decl.id.name)) return [];
    visiting.add(decl.id.name);
    const names: string[] = [];
    const visit = (expr: AST.WorkflowExpression): void => {
      names.push(...stepNamesOf(expr));
      if (expr.kind === 'WorkflowRouteExpr') {
        for (const target of this.dispatchTargetRefs(expr.router.name)) {
          names.push(this.getPersonaRefName(target));
        }
      }
      AST.workflowChildExpressions(expr).forEach(visit);
    };
    for (const member of decl.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') visit(member.steps);
      if (member.kind === 'WorkflowFallbackDeclaration') {
        names.push(this.getPersonaRefName(member.fallback));
      }
      if (
        member.kind === 'WorkflowOnFailureDeclaration' &&
        member.policy.kind === 'FailurePolicyEscalate'
      ) {
        names.push(this.getPersonaRefName(member.policy.persona));
      }
    }

    const personas: string[] = [];
    for (const name of new Set(names)) {
      const declaration = this.currentScope.lookup(name)?.declaration;
      if (declaration?.kind === 'WorkflowDeclaration') {
        const nested = this.workflowPersonas(
          declaration as AST.WorkflowDeclaration,
          visiting
        );
        if (nested === null) return null;
        personas.push(...nested);
        continue;
      }
      // A qualified part of `A::B` resolves to nothing on its own; the
      // composition's segments are listed separately.
      if (!declaration) continue;
      const resolved = this.namedPersonas(name, new Set());
      if (resolved === null) return null;
      personas.push(...resolved);
    }
    return [...new Set(personas)];
  }

  /**
   * `E_SEMANTIC_105`: a workflow property nothing reads.
   *
   * The vocabulary is closed to what a consumer reads — the registry metadata
   * and the `metadata { }` bag the document round trip carries. A structural
   * member mistyped as a property (`request: …` instead of `request { }`,
   * `on-failure`, `gate`) lands here too, and the did-you-mean names it.
   */
  private checkWorkflowProperty(
    decl: AST.WorkflowDeclaration,
    property: AST.PropertyDeclaration
  ): void {
    const name = property.name.name;
    if (property.initializer !== null && property.type === null) {
      this.freeWordSites.push({
        value: property.initializer,
        key: name,
        property,
      });
    }
    // A type with no value says nothing, and nothing read one: a workflow
    // property, like a persona's (E_SEMANTIC_007), carries a value.
    if (property.initializer === null && property.type !== null) {
      this.error(
        `Property '${name}' of workflow "${decl.id.name}" has a type and no value: nothing reads it`,
        property.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `Write \`${name}: value\` — a workflow property is read from its value (registry metadata, metadata { … })`
      );
    }
    if (name === 'authorEmail') {
      this.checkAuthorEmail(`Workflow "${decl.id.name}"`, property);
    }
    if (WORKFLOW_PROPERTY_NAMES.includes(name)) return;
    this.unknownProperties.add(property);
    const nearest = nearestName(name, [
      ...WORKFLOW_PROPERTY_NAMES,
      ...WORKFLOW_MEMBER_KEYWORDS,
    ]);
    this.error(
      `Workflow "${decl.id.name}" declares "${name}", which nothing reads` +
        (nearest ? ` — did you mean "${nearest}"?` : ''),
      property.name.span,
      ErrorCode.SEMANTIC_UNKNOWN_WORKFLOW_PROPERTY,
      `A workflow property is one of ${WORKFLOW_PROPERTY_NAMES.join(', ')} (free-form data goes in metadata { … }); its members are ${WORKFLOW_MEMBER_KEYWORDS.join(', ')}`
    );
  }

  private checkGateBindings(
    decl: AST.WorkflowGatesDeclaration,
    gates: Map<string, AST.WorkflowGateBinding>
  ): void {
    if (decl.gates.length === 0) {
      this.warning(
        'Empty gates block',
        decl.span,
        ErrorCode.SEMANTIC_UNKNOWN_GATE,
        'Bind at least one gate, e.g. gates { tests: "typescript.test" }'
      );
    }

    for (const binding of decl.gates) {
      const name = binding.name.name;
      if (gates.has(name)) {
        this.error(
          `Duplicate gate '${name}'`,
          binding.span,
          ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
          `Give each gate a distinct name`
        );
        continue;
      }
      gates.set(name, binding);

      const id = binding.verifier.value;
      if (id.length > 128 || !VERIFIER_ID_PATTERN.test(id)) {
        this.error(
          `Invalid verifier identifier "${id}" for gate '${name}': expected lowercase segments separated by "." or "-"`,
          binding.verifier.span,
          ErrorCode.SEMANTIC_INVALID_VERIFIER_ID,
          `Reference a verifier registered by the host application, e.g. "typescript.test". A gate never contains a command or a path`
        );
      }
    }
  }

  /**
   * A `retry:` value — a workflow's (the whole step) or a team's (one
   * member, before the quorum, ADR-050 D2) — against the bounds
   * `resolveRetryPolicy` applies at load (`E_SEMANTIC_019`). `owner` names
   * the declaration in the message: `Team "Review"`, `Workflow "Build"`.
   */
  private checkRetryPolicy(
    owner: string,
    config: AST.NumberLiteral | AST.RetryConfigNode
  ): void {
    const count = config.kind === 'NumberLiteral' ? config : config.count;
    const { min, max } = RETRY_LIMITS;

    if (
      !Number.isInteger(count.value) ||
      count.value < min ||
      count.value > max
    ) {
      this.error(
        `${owner}: invalid retry count ${count.raw}, expected an integer between ${min} and ${max}`,
        count.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Declare how many more attempts, from ${min} to ${max}, e.g. "retry: 2"`
      );
    }

    if (config.kind !== 'RetryConfigNode') return;

    if (
      config.backoff !== null &&
      !(SUPPORTED_BACKOFF_STRATEGIES as readonly string[]).includes(
        config.backoff
      )
    ) {
      this.error(
        `Backoff strategy '${config.backoff}' is not supported by the runtime`,
        config.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Use one of: ${SUPPORTED_BACKOFF_STRATEGIES.join(', ')}`
      );
    }

    const delayMs = config.delay ? durationToMs(config.delay) : null;
    const maxDelayMs = config.maxDelay ? durationToMs(config.maxDelay) : null;
    for (const [label, value, node] of [
      ['delay', delayMs, config.delay],
      ['maxDelay', maxDelayMs, config.maxDelay],
    ] as const) {
      if (
        value !== null &&
        node &&
        (!Number.isFinite(value) ||
          value < 0 ||
          value > WORKFLOW_TIMEOUT_LIMITS_MS.max)
      ) {
        this.error(
          `Invalid retry ${label}: expected a duration between 0 and 24h`,
          node.span,
          ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY
        );
      }
    }
    if (
      delayMs !== null &&
      maxDelayMs !== null &&
      config.maxDelay &&
      maxDelayMs < delayMs
    ) {
      this.error(
        `Retry maxDelay is shorter than delay`,
        config.maxDelay.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Set maxDelay to at least the initial delay`
      );
    }
  }

  private checkWorkflowTimeout(decl: AST.WorkflowTimeoutDeclaration): void {
    const ms = durationToMs(decl.duration);
    const { min, max } = WORKFLOW_TIMEOUT_LIMITS_MS;
    if (!Number.isFinite(ms) || ms < min || ms > max) {
      this.error(
        `Invalid workflow timeout ${decl.duration.value}${decl.duration.unit}: expected a duration between 1ms and 24h`,
        decl.duration.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Declare the maximum duration of a run, e.g. "timeout: 30m"`
      );
    }
  }

  private checkOnFailurePolicy(decl: AST.WorkflowOnFailureDeclaration): void {
    const policy = decl.policy;
    if (policy.kind !== 'FailurePolicyEscalate') return;

    this.checkWorkflowStepName(
      this.getPersonaRefName(policy.persona),
      policy.persona.span,
      false
    );

    const { min, max } = WORKFLOW_ESCALATION_LIMITS;
    if (!policy.maxRounds) {
      this.error(
        `Unbounded escalation: 'escalate' requires a maximum number of rounds`,
        policy.span,
        ErrorCode.SEMANTIC_UNBOUNDED_ITERATION,
        `Declare the bound, e.g. "on_failure: escalate(${this.getPersonaRefName(policy.persona)}, 2)"`
      );
      return;
    }
    const rounds = policy.maxRounds.value;
    if (!Number.isInteger(rounds) || rounds < min || rounds > max) {
      this.error(
        `Invalid escalation bound ${policy.maxRounds.raw}: expected an integer between ${min} and ${max}`,
        policy.maxRounds.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Use a small number of diagnosis rounds, e.g. 2`
      );
    }
  }

  /**
   * Conditions evaluated by the runtime (`when`, `if`, loop conditions) must
   * stay within what its evaluator supports; the runtime refuses anything
   * else, so the compiler reports it first. `allowed` lists the identifiers
   * the runtime provides in that position.
   *
   * A condition that stays within that vocabulary is then **typed**
   * (`typeRuntimeCondition`): `inputType` is what `input` is known to be —
   * the workflow's declared `input` in a `when`, nothing in a step
   * condition, where `input` is whatever the previous step produced.
   */
  private checkRuntimeCondition(
    expr: AST.Expression,
    allowed: readonly string[],
    position: string,
    inputType: Type = BuiltinTypes.Any,
    /** `result` holds the same value as `input` (a `for` iterable). */
    resultIsInput = false
  ): void {
    let reported = false;
    const report = (message: string, span: Span, suggestion: string) => {
      reported = true;
      this.error(
        message,
        span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        suggestion
      );
    };

    // `Review::Channel.Email` (ADR-041 A5): an enum member is a literal by
    // the time the evaluator reads it; a path refused for a segment is
    // E_SEMANTIC_137's alone; any other path names nothing a condition reads.
    const visitPath = (path: AST.QualifiedIdentifier): void => {
      const resolved = this.resolveValuePath(path);
      if (resolved.ok) return;
      const written = path.parts.map((part) => part.name).join('::');
      if (resolved.refusal === null) {
        report(
          `'${written}' is ${describeSymbolKind(resolved.found.declaration)}: a path in a ${position} condition names an enum member`,
          path.span,
          `Name a member of an enum, e.g. Review::Channel.Email`
        );
      } else if (resolved.refusal.reason === 'unknown-head') {
        const head = path.parts[0]!;
        report(
          `'${head.name}' is not available in a ${position} condition`,
          head.span,
          bareNameHint(declarationScopeOf(this.namingScope()), head.name) ??
            `Only ${allowed.map((a) => `'${a}'`).join(', ')} and the enums visible here can be referenced`
        );
      } else {
        reported = true;
      }
    };

    // `Channel.Email` where the nearest `Channel` is a persona (ADR-041 A9):
    // said as what it is, rather than as an unavailable name.
    const shadowingName = (member: AST.MemberExpression): boolean => {
      if (member.object.kind !== 'Identifier') return false;
      const name = member.object.name;
      if (allowed.includes(name)) return false;
      const from = declarationScopeOf(this.namingScope());
      const found = lookupBare(from, name);
      if (found === null) return false;
      const hidden =
        found.holder.parent === null
          ? null
          : lookupBareEnum(found.holder.parent, name, isEnumSymbol);
      report(
        `'${name}' is ${describeSymbolKind(found.entry.declaration)} here (${found.key}): '${name}.${member.property.name}' names no enum member`,
        member.object.span,
        hidden === null
          ? `A bare name names the nearest declaration of that name; only an enum's member is read in a ${position} condition`
          : `A bare name names the nearest declaration: the enum '${name}' declared outside is hidden here by ${found.key}. Rename one of the two`
      );
      return true;
    };

    const visit = (node: AST.Expression): void => {
      // Already refused with its own code (ADR-025 D2); reporting it again as
      // an unsupported condition would give one mistake two diagnostics.
      if (isRefusedImperative(node)) return;

      switch (node.kind) {
        case 'BooleanLiteral':
        case 'NumberLiteral':
        case 'StringLiteral':
        case 'NullLiteral':
          return;
        case 'ParenthesizedExpression':
          visit((node as AST.ParenthesizedExpression).expression);
          return;
        case 'Identifier': {
          const name = (node as AST.Identifier).name;
          if (!allowed.includes(name)) {
            // At the root of a loop bound `M::Max :: B` composes (ADR-041
            // A4), so a module head arrives here alone (ADR-042 D3).
            const head = lookupBare(
              declarationScopeOf(this.namingScope()),
              name
            );
            report(
              `'${name}' is not available in a ${position} condition`,
              node.span,
              head?.entry.module
                ? `'${name}' is a module: at the root of a loop bound, '::' composes. Parenthesize the path — (${name}::Name) — to read a constant or an enum member of it`
                : `Only ${allowed.map((a) => `'${a}'`).join(', ')} can be referenced here`
            );
          }
          return;
        }
        case 'BinaryExpression': {
          const binary = node as AST.BinaryExpression;
          if (!RUNTIME_BINARY_OPERATORS.has(binary.operator)) {
            report(
              `Operator '${binary.operator}' is not supported in a ${position} condition`,
              node.span,
              `Use one of: ${[...RUNTIME_BINARY_OPERATORS].join(' ')}`
            );
          }
          visit(binary.left);
          visit(binary.right);
          return;
        }
        case 'UnaryExpression': {
          const unary = node as AST.UnaryExpression;
          if (!RUNTIME_UNARY_OPERATORS.has(unary.operator)) {
            report(
              `Operator '${unary.operator}' is not supported in a ${position} condition`,
              node.span,
              `Use one of: ${[...RUNTIME_UNARY_OPERATORS].join(' ')}`
            );
          }
          visit(unary.argument);
          return;
        }
        case 'MemberExpression': {
          const member = node as AST.MemberExpression;
          if (member.object.kind === 'QualifiedIdentifier') {
            visitPath(member.object);
            return;
          }
          // `Channel.Email` is a literal by the time the evaluator reads it
          // (compose/named-values); its typing checks the member exists.
          if (this.isEnumMemberReference(member)) return;
          if (shadowingName(member)) return;
          visit(member.object);
          if (member.property.kind !== 'Identifier') visit(member.property);
          return;
        }
        case 'CallExpression': {
          const call = node as AST.CallExpression;
          const callee =
            call.callee.kind === 'Identifier'
              ? (call.callee as AST.Identifier).name
              : null;
          if (callee === null || !RUNTIME_CONDITION_FUNCTIONS.has(callee)) {
            report(
              `Function call is not supported in a ${position} condition`,
              node.span,
              `Use one of: ${[...RUNTIME_CONDITION_FUNCTIONS].join(', ')}`
            );
          }
          for (const arg of call.arguments) visit(arg);
          return;
        }
        default:
          report(
            `${node.kind} is not supported in a ${position} condition`,
            node.span,
            `Use literals, comparisons, logical operators and ${[...RUNTIME_CONDITION_FUNCTIONS].join(', ')}`
          );
      }
    };

    visit(expr);
    // A condition outside the vocabulary already has its diagnostic; typing
    // it would only add a second one for the same mistake.
    if (!reported) {
      this.typeRuntimeCondition(expr, allowed, inputType, resultIsInput);
    }
  }

  /**
   * Types a runtime condition in a scope of its own, holding exactly what the
   * evaluator provides: the values of `allowed`, bound as parameters, and the
   * built-in functions with their signatures. Nothing of the file's scope is
   * visible — the evaluator could not read it either.
   *
   * This is where a member read and a call are checked against declared
   * types: `input.topci` on a declared `input: { topic: String }` reads
   * `undefined` at run time, and `length(42)` evaluates to 0, so each would
   * make a condition that silently never holds (`E_TYPE_004`, `E_TYPE_003`).
   */
  private typeRuntimeCondition(
    expr: AST.Expression,
    allowed: readonly string[],
    inputType: Type,
    resultIsInput = false
  ): void {
    const scope = this.createScope(null, 'condition');
    for (const name of allowed) {
      scope.define({
        name,
        kind: SymbolKind.Parameter,
        type:
          name === 'input' || (resultIsInput && name === 'result')
            ? inputType
            : name === 'iteration'
              ? BuiltinTypes.Int
              : BuiltinTypes.Any,
        mutable: false,
      });
    }
    for (const [name, signature] of RUNTIME_CONDITION_SIGNATURES) {
      scope.define({
        name,
        kind: SymbolKind.Function,
        type: signature,
        mutable: false,
      });
    }

    const previous = this.currentScope;
    this.currentScope = scope;
    this.conditionOuterScope = previous;
    try {
      this.inferExpressionType(expr);
    } finally {
      this.currentScope = previous;
      this.conditionOuterScope = null;
    }
  }

  private checkWorkflowExpression(expr: AST.WorkflowExpression): void {
    switch (expr.kind) {
      case 'WorkflowSequenceExpr': {
        // A `merge(mode)` step merges the block written right before it; the
        // sequence is the only place that can see that neighbour.
        const sequence = (expr as AST.WorkflowSequenceExpr).steps;
        sequence.forEach((step, index) => {
          const previous = sequence[index - 1];
          if (
            step.kind === 'WorkflowMergeExpr' &&
            (previous?.kind === 'WorkflowParallelExpr' ||
              previous?.kind === 'WorkflowAccumulateExpr')
          ) {
            this.mergeStepsAfterABlock.add(step);
          }
          this.checkWorkflowExpression(step);
        });
        break;
      }
      case 'WorkflowParallelExpr': {
        const parallelExpr = expr as AST.WorkflowParallelExpr;

        // Phase 1.0B: Warn if too many parallel branches
        if (parallelExpr.branches.length > 10) {
          this.warning(
            `Too many parallel branches (${parallelExpr.branches.length}). Consider refactoring for maintainability.`,
            expr.span,
            ErrorCode.SEMANTIC_TOO_MANY_BRANCHES,
            `Split into smaller sub-workflows or use sequential processing with -> operator`
          );
        }

        for (const branch of parallelExpr.branches) {
          this.checkWorkflowExpression(branch);
        }
        break;
      }
      case 'WorkflowChoiceExpr':
        for (const branch of (expr as AST.WorkflowChoiceExpr).branches) {
          this.checkWorkflowExpression(branch);
        }
        break;
      case 'WorkflowGroupExpr':
        this.checkWorkflowExpression((expr as AST.WorkflowGroupExpr).expr);
        break;
      case 'WorkflowConditionalExpr': {
        const cond = expr as AST.WorkflowConditionalExpr;
        this.checkRuntimeCondition(cond.condition, ['input', 'result'], 'if');

        // Phase 1.0B: Detect unreachable branches
        const conditionValue = this.evaluateConstantCondition(cond.condition);
        if (conditionValue === true && cond.else) {
          this.warning(
            'Unreachable code: else branch will never execute because condition is always true',
            cond.else.span,
            ErrorCode.SEMANTIC_UNREACHABLE_CODE,
            `Remove the else branch or change the condition to a dynamic expression`
          );
        } else if (conditionValue === false) {
          this.warning(
            'Unreachable code: then branch will never execute because condition is always false',
            cond.then.span,
            ErrorCode.SEMANTIC_UNREACHABLE_CODE,
            `Remove the then branch or change the condition to a dynamic expression`
          );
        }

        this.checkWorkflowExpression(cond.then);
        if (cond.else) this.checkWorkflowExpression(cond.else);
        break;
      }
      case 'WorkflowLoopExpr': {
        const loop = expr as AST.WorkflowLoopExpr;

        // Phase 1.0B: Detect infinite loops
        if (loop.loopType === 'while' && loop.condition) {
          const conditionValue = this.evaluateConstantCondition(loop.condition);
          if (conditionValue === true) {
            this.warning(
              'Potential infinite loop: while condition is always true',
              expr.span,
              ErrorCode.SEMANTIC_INFINITE_LOOP,
              `Use a dynamic condition that can become false, or use 'loop N times' for bounded iteration`
            );
          } else if (conditionValue === false) {
            this.warning(
              'Unreachable code: loop body will never execute because while condition is always false',
              loop.body.span,
              ErrorCode.SEMANTIC_UNREACHABLE_CODE,
              `Remove the loop or use a condition that can be true`
            );
          }
        }

        if (loop.loopType === 'until' && loop.condition) {
          const conditionValue = this.evaluateConstantCondition(loop.condition);
          if (conditionValue === false) {
            this.warning(
              'Potential infinite loop: until condition is always false',
              expr.span,
              ErrorCode.SEMANTIC_INFINITE_LOOP,
              `Use a dynamic condition that can become true, or use 'loop N times' for bounded iteration`
            );
          } else if (conditionValue === true) {
            this.warning(
              'Unreachable code: loop body will never execute because until condition is already true',
              loop.body.span,
              ErrorCode.SEMANTIC_UNREACHABLE_CODE,
              `Remove the loop or use a condition that starts false`
            );
          }
        }

        if (loop.loopType === 'times' && !loop.count) {
          // `loop X` with no suffix: the runtime would run the body up to the
          // global cap, an implicit and invisible bound.
          this.error(
            `Unbounded loop: 'loop' requires 'times N', 'while', 'until' or 'for'`,
            expr.span,
            ErrorCode.SEMANTIC_UNBOUNDED_ITERATION,
            `Declare the number of iterations, e.g. "loop Step times 3"`
          );
        }

        if (loop.loopType === 'times' && loop.count) {
          // `times 0` is not a loop: zero calls, zero effect, the step passing
          // its input through in silence — a configuration mistake, refused
          // like any count outside the shared range. A count above the
          // maximum would be truncated by the runtime's cap.
          const count = loop.count.value;
          if (!this.isValidIterationCount(count)) {
            this.error(
              `Invalid loop count ${loop.count.raw}: expected an integer between ${WORKFLOW_ITERATION_LIMITS.min} and ${WORKFLOW_ITERATION_LIMITS.max}` +
                (count === 0
                  ? ' — a loop that runs zero times never runs its body'
                  : ''),
              loop.count.span,
              ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
              count < WORKFLOW_ITERATION_LIMITS.min
                ? `Remove the loop if the step must not run, or count at least ${WORKFLOW_ITERATION_LIMITS.min}, e.g. "loop Step times 3"`
                : `Use a whole number of iterations no greater than ${WORKFLOW_ITERATION_LIMITS.max}, or split the work into several workflows`
            );
          }
        }

        this.checkWorkflowExpression(loop.body);
        if (loop.condition) {
          this.checkRuntimeCondition(
            loop.condition,
            ['input', 'result', 'iteration'],
            loop.loopType
          );
        }
        if (loop.loopType === 'for' && loop.iterable) {
          this.checkForIterable(loop, loop.iterable);
        }
        break;
      }
      case 'WorkflowAsyncPipeExpr':
        this.checkWorkflowExpression(expr.left);
        this.checkWorkflowExpression(expr.right);
        break;
      case 'WorkflowBidirectionalExpr':
        this.checkIterationBound(expr);
        this.checkWorkflowExpression(expr.left);
        this.checkWorkflowExpression(expr.right);
        break;
      case 'WorkflowAccumulateExpr':
        for (const step of expr.steps) {
          this.checkWorkflowExpression(step);
        }
        break;
      case 'WorkflowComposeExpr':
        // Composition chains workflows as well as personas and teams.
        for (const operand of expr.workflows) {
          if (operand.kind === 'Identifier') {
            this.checkWorkflowStepName(operand.name, operand.span, true);
          } else if (operand.kind === 'WorkflowPersonaRef') {
            this.checkNamedStep(operand, true);
          } else {
            this.checkWorkflowExpression(operand);
          }
        }
        break;
      case 'WorkflowTransformExpr':
        this.checkWorkflowExpression(expr.input);
        this.checkWorkflowExpression(expr.output);
        break;
      case 'WorkflowPersonaRef':
        this.checkNamedStep(expr, false);
        this.checkStepArguments(expr);
        break;
      case 'WorkflowGateExpr':
        for (const gate of expr.gates) {
          this.usedWorkflowGates.add(gate.name);
          if (!this.currentWorkflowGates?.has(gate.name)) {
            this.error(
              `Unknown gate '${gate.name}': it is not declared in the workflow's gates block`,
              gate.span,
              ErrorCode.SEMANTIC_UNKNOWN_GATE,
              `Declare it, e.g. gates { ${gate.name}: "typescript.test" }`
            );
          }
        }
        break;
      case 'WorkflowBreakStmt':
      case 'WorkflowContinueStmt': {
        // The grammar accepts these so the error can be located precisely, but
        // the workflow language is declarative: a step describes what runs, not
        // how control leaves a loop. The runtime has no semantics for them, so
        // rejecting here turns a mid-execution failure into a compile error.
        const keyword =
          expr.kind === 'WorkflowBreakStmt' ? 'break' : 'continue';
        this.error(
          `'${keyword}' has no meaning in a workflow: PCL workflows are declarative and have no imperative loop control`,
          expr.span,
          ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL,
          `State the exit condition instead: 'loop Body until <condition>' stops when the condition holds, 'loop Body while <condition>' runs while it holds, and 'loop Body times N' runs a fixed number of times`
        );
        break;
      }
      case 'WorkflowMergeExpr':
        // A workflow `merge(…)` step merges the block before it with a
        // built-in rule (`WorkflowExecutor.executeMerge`, ADR-019's track); it
        // calls no project code, so a strategy named there would never run —
        // the defect ADR-028 D7 refuses.
        if (expr.mode.kind === 'CustomMergeMode') {
          this.error(
            'A custom merge strategy is applied by a team, not by a workflow step',
            expr.mode.span,
            ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
            'Declare a team with `merge: custom(Name)` and use the team as the step — a workflow merge step applies only a built-in rule (E_SEMANTIC_102 lists which)'
          );
          break;
        }
        if (expr.mode.kind === 'MergeModeWithArguments') {
          // Rounds re-ask members; a step merges outputs that already exist
          // and can ask nobody again. A debate is a team's (ADR-028 D13).
          this.error(
            `merge(${expr.mode.mode}(…)) — a workflow merge step takes no arguments`,
            expr.mode.span,
            ErrorCode.SEMANTIC_MERGE_NOT_APPLICABLE,
            expr.mode.mode === 'debate'
              ? 'Declare a team with merge: debate(rounds: N) and use the team as the step: a step merges outputs that already exist and cannot ask its branches again'
              : `Write merge(${expr.mode.mode})`
          );
          break;
        }
        this.checkMergeStep(expr);
        break;
      case 'WorkflowRouteExpr':
        this.checkRouteStep(expr);
        break;
      case 'WorkflowApprovalExpr':
        this.checkApprovalStep(expr);
        break;
      case 'WorkflowCallExpr':
        // Refused whole by the imperative-surface pass (E_SEMANTIC_063).
        break;
      default: {
        const unhandled: never = expr;
        void unhandled;
      }
    }
  }

  /** Merge steps that follow a parallel or accumulate block in a sequence. */
  private readonly mergeStepsAfterABlock = new WeakSet<AST.WorkflowMergeExpr>();

  /**
   * A workflow `merge(mode)` step: `E_SEMANTIC_102` for a mode it cannot
   * apply, `E_SEMANTIC_101` when nothing precedes it to merge.
   *
   * It merges the outputs of the block before it with the rule a team uses,
   * so it needs such a block — `A || B -> merge(consensus)` — and a mode
   * whose rule reads the answers alone. `primary`, `majority`, `weighted`,
   * `dissent` and `roundrobin` need a primary, a confidence, weights, a
   * conflict order or a request counter a step output does not have; `chain`
   * is `->`, and `debate` is `<->(N)`. Each would otherwise have been applied
   * as "take the first branch", which is what the pass-through this replaces
   * did for every mode.
   */
  private checkMergeStep(expr: AST.WorkflowMergeExpr): void {
    const mode = expr.mode.kind === 'SimpleMergeMode' ? expr.mode.mode : null;
    if (expr.mode.kind === 'MergeConfigNode') {
      this.error(
        `merge(${expr.mode.mode}) with options cannot merge step outputs: weights, a topic and a timeout are a team's`,
        expr.mode.span,
        ErrorCode.SEMANTIC_MERGE_STEP_MODE_NOT_APPLICABLE,
        `Write merge(${expr.mode.mode}) with no options, or declare a team that merges this way and use it as the step`
      );
      return;
    }
    if (mode !== null && !WORKFLOW_STEP_MERGE_MODES.includes(mode)) {
      this.error(
        `merge(${mode}) cannot merge step outputs: ${STEP_MERGE_REFUSAL[mode] ?? 'its rule needs what a step output does not carry'}`,
        expr.mode.span,
        ErrorCode.SEMANTIC_MERGE_STEP_MODE_NOT_APPLICABLE,
        `A workflow step applies ${WORKFLOW_STEP_MERGE_MODES.join(', ')}; for ${mode}, declare a team with merge: ${mode} and use it as the step`
      );
      return;
    }
    if (!this.mergeStepsAfterABlock.has(expr)) {
      this.error(
        `merge(${mode}) has nothing to merge: it must follow a parallel or accumulate block`,
        expr.span,
        ErrorCode.SEMANTIC_MERGE_STEP_WITHOUT_BLOCK,
        `Write it right after the block whose outputs it merges, e.g. (A || B) -> merge(${mode})`
      );
    }
  }

  /**
   * `E_SEMANTIC_053`: `route(R)` takes a router (ADR-019 D3, D6).
   *
   * A persona or a team gets a second sentence, because the fix is not "declare
   * a router" but "write the name directly": routing to one fixed target is a
   * step, not a dispatch. No bound is checked here, deliberately: a routed
   * step runs exactly one target, so its worst case is the maximum over the
   * router's finite target set (D5) and it adds no iteration of its own.
   */
  private checkRouteStep(expr: AST.WorkflowRouteExpr): void {
    const name = expr.router.name;
    if (this.routerNamed(name) !== null) return;
    if (this.experimentNamed(name) !== null) return;

    const type = this.currentScope.lookup(name)?.type;
    const what =
      type instanceof PersonaType
        ? 'a persona'
        : type instanceof TeamType
          ? 'a team'
          : null;
    this.error(
      `route(${name}): "${name}" is not a declared router or experiment.` +
        (what
          ? ` "${name}" is ${what} — write it directly as a step; route() takes a router or an experiment.`
          : ''),
      expr.router.span,
      ErrorCode.SEMANTIC_ROUTE_UNKNOWN_ROUTER,
      what
        ? `Replace route(${name}) with ${name}`
        : `Declare router ${name} { rules: [ … ] fallback: … }, or write the target directly`
    );
  }

  /**
   * The iterable of `loop … for`: within the runtime's vocabulary, typed, and
   * — where the loop's incoming value is the workflow's declared input — a
   * list. There `input` and `result` both hold that input (the executor binds
   * them to one value), so a field the type does not declare is `E_TYPE_004`,
   * as in a `when`; and an iterable whose declared type admits no list is
   * `E_TYPE_001`: every value the run's input check lets through is one the
   * loop refuses, so no input can run the workflow.
   */
  private checkForIterable(
    loop: AST.WorkflowLoopExpr,
    iterable: AST.Expression
  ): void {
    const workflow = this.currentWorkflow;
    if (workflow === null || !this.inputFedLoops.has(loop)) {
      this.checkRuntimeCondition(iterable, ['input', 'result'], 'for');
      return;
    }
    const before = this.errors.length;
    this.checkRuntimeCondition(
      iterable,
      ['input', 'result'],
      'for',
      this.declaredWorkflowInput(workflow),
      true
    );
    // An iterable already refused carries its diagnostic; a second one for
    // the same mistake would only repeat it.
    if (this.errors.length !== before) return;

    const reading = this.workflowInput(workflow);
    if (reading === null || !reading.ok) return;
    const type = iterableType(iterable, reading.type);
    if (type === null || admitsList(type)) return;

    const resolved = unwrapInputType(type);
    const declared =
      resolved !== null && resolved !== type
        ? `${inputTypeSource(type)} (${inputTypeSource(resolved)})`
        : inputTypeSource(type);
    this.error(
      `'loop … for' iterates over a list, but '${iterableSource(iterable)}' is ${declared} by workflow ${workflow.id.name}'s input: no input can run this workflow — a non-list fails the loop, a list fails the input check`,
      iterable.span,
      ErrorCode.TYPE_MISMATCH,
      `Declare the input as a list, e.g. "input: Array<String>", or iterate over a field that holds one, e.g. "input: { items: Array<String> }" with "for item in input.items"`
    );
  }

  /**
   * Checks a persona reference used as a workflow step. `A::B` whose head is
   * a module is a path; whose head is a persona, a team or a workflow, the
   * composition `A :: B` — every segment a composed step (ADR-041 D6, the
   * rule `qualifiedCompositionParts` gives the runtime).
   */
  private checkNamedStep(
    expr: AST.WorkflowPersonaRef,
    allowWorkflow: boolean
  ): void {
    const ref = expr.ref;
    if (ref.ref.type === 'qualified') {
      const head = this.currentScope.lookup(ref.ref.path.parts[0]!.name);
      const parts = qualifiedCompositionParts(
        ref,
        () => head?.kind === SymbolKind.Module,
        () =>
          head?.type instanceof PersonaType ||
          head?.type instanceof TeamType ||
          head?.type instanceof WorkflowType
      );
      if (parts !== null) {
        ref.ref.path.parts.forEach((part) =>
          this.checkWorkflowStepName(part.name, part.span, true)
        );
        return;
      }
    }
    this.checkWorkflowStepName(
      this.getPersonaRefName(ref),
      expr.span,
      allowWorkflow
    );
  }

  /**
   * Resolves a name used as a workflow step. Workflows are accepted only as
   * operands of the composition operator `::`.
   */
  private checkWorkflowStepName(
    name: string,
    span: Span,
    allowWorkflow: boolean
  ): void {
    const symbol = this.currentScope.lookup(name);
    if (!symbol) {
      this.error(
        `Unknown persona: ${name}`,
        span,
        ErrorCode.TYPE_UNKNOWN,
        `Declare '${name}' in this file, or check its spelling`,
        { kind: 'unknown-persona', name }
      );
      return;
    }
    const isStep =
      symbol.type instanceof PersonaType ||
      symbol.type instanceof TeamType ||
      (allowWorkflow && symbol.type instanceof WorkflowType);
    if (
      isStep &&
      this.refuseTemplateAsAgent(
        symbol.declaration,
        name,
        span,
        'a workflow names it as a step, a fallback or an escalation'
      )
    ) {
      return;
    }
    if (!isStep) {
      this.error(
        allowWorkflow
          ? `${name} is not a persona, team or workflow`
          : `${name} is not a persona or team`,
        span,
        ErrorCode.TYPE_MISMATCH,
        allowWorkflow
          ? 'A step names a persona, a team or a workflow'
          : 'A step here names a persona or a team'
      );
      return;
    }
    if (allowWorkflow) this.recordComposition(symbol, name, span);
  }

  /** A workflow composed by name from the workflow being checked: an edge. */
  private recordComposition(symbol: Symbol, name: string, span: Span): void {
    const from = this.currentWorkflow;
    const target = symbol.declaration;
    if (
      from === null ||
      !(symbol.type instanceof WorkflowType) ||
      target?.kind !== 'WorkflowDeclaration'
    ) {
      return;
    }
    const edges = this.workflowCompositions.get(from) ?? [];
    edges.push({ target: target as AST.WorkflowDeclaration, name, span });
    this.workflowCompositions.set(from, edges);
  }

  /**
   * `E_SEMANTIC_004`: a workflow that composes itself, directly or through
   * other workflows (`A :: B` in A, `B :: A`-like in B). The runtime refuses
   * such a run before its first call; the cycle is a property of the file,
   * so it is refused here, once per cycle, at the reference that closes it,
   * with the chain named. One depth-first walk over the composition graph:
   * linear in workflows and references.
   */
  private detectWorkflowCompositionCycles(): void {
    const done = new Set<AST.WorkflowDeclaration>();
    const path: AST.WorkflowDeclaration[] = [];
    /** Each workflow on the current path, with its position in it. */
    const onPath = new Map<AST.WorkflowDeclaration, number>();

    const visit = (workflow: AST.WorkflowDeclaration): void => {
      onPath.set(workflow, path.length);
      path.push(workflow);
      for (const edge of this.workflowCompositions.get(workflow) ?? []) {
        const at = onPath.get(edge.target);
        if (at !== undefined) {
          const chain = [
            ...path.slice(at).map((w) => w.id.name),
            edge.target.id.name,
          ];
          this.error(
            `Workflow composition cycle: ${chain.join(' :: ')}`,
            edge.span,
            ErrorCode.SEMANTIC_CIRCULAR_REFERENCE,
            `A workflow cannot compose itself, directly or through another workflow: the run would be refused before its first step. Remove the reference to ${edge.name} from ${workflow.id.name}, or move the shared steps into a workflow both compose`
          );
        } else if (!done.has(edge.target)) {
          visit(edge.target);
        }
      }
      onPath.delete(workflow);
      path.pop();
      done.add(workflow);
    };

    for (const workflow of this.workflowCompositions.keys()) {
      if (!done.has(workflow)) visit(workflow);
    }
    this.workflowCompositions.clear();
  }

  /**
   * A feedback loop must declare how many rounds it may run: an unbounded
   * `<->` makes cost, latency and termination unpredictable.
   */
  private checkIterationBound(expr: AST.WorkflowBidirectionalExpr): void {
    const { min, max } = WORKFLOW_ITERATION_LIMITS;
    const bound = expr.maxIterations;

    if (!bound) {
      this.error(
        `Unbounded feedback loop: '<->' requires an explicit maximum number of rounds`,
        expr.span,
        ErrorCode.SEMANTIC_UNBOUNDED_ITERATION,
        `Declare the bound on the operator, e.g. "A <->(3) B" (3 was the implicit runtime default)`
      );
      return;
    }

    if (!this.isValidIterationCount(bound.value)) {
      this.error(
        `Invalid iteration bound ${bound.raw} on '<->': expected an integer between ${min} and ${max}`,
        bound.span,
        ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
        `Use a whole number of rounds between ${min} and ${max}, e.g. "A <->(3) B"`
      );
    }
  }

  private isValidIterationCount(value: number): boolean {
    return (
      Number.isInteger(value) &&
      value >= WORKFLOW_ITERATION_LIMITS.min &&
      value <= WORKFLOW_ITERATION_LIMITS.max
    );
  }

  /**
   * Phase 1.0B: Evaluate constant conditions for unreachable code detection
   * Returns true/false if the condition is a constant, or null if it's dynamic
   */
  private evaluateConstantCondition(expr: AST.Expression): boolean | null {
    switch (expr.kind) {
      case 'BooleanLiteral':
        return (expr as AST.BooleanLiteral).value;

      case 'NumberLiteral':
        return (expr as AST.NumberLiteral).value !== 0;

      case 'StringLiteral':
        return (expr as AST.StringLiteral).value.length > 0;

      case 'NullLiteral':
        return false;

      case 'ParenthesizedExpression':
        // Unwrap parenthesized expressions
        return this.evaluateConstantCondition(
          (expr as AST.ParenthesizedExpression).expression
        );

      case 'UnaryExpression': {
        const unary = expr as AST.UnaryExpression;
        if (unary.operator === '!') {
          const argumentValue = this.evaluateConstantCondition(unary.argument);
          return argumentValue !== null ? !argumentValue : null;
        }
        break;
      }

      case 'BinaryExpression': {
        const binary = expr as AST.BinaryExpression;
        const left = this.evaluateConstantCondition(binary.left);
        const right = this.evaluateConstantCondition(binary.right);

        if (left !== null && right !== null) {
          switch (binary.operator) {
            case '&&':
              return left && right;
            case '||':
              return left || right;
            case '==':
              return left === right;
            case '!=':
              return left !== right;
          }
        }
        break;
      }
    }

    // Not a constant condition
    return null;
  }

  private checkExpression(expr: AST.Expression): Type {
    return this.inferExpressionType(expr);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Inference
  // ─────────────────────────────────────────────────────────────────────────────

  private inferExpressionType(expr: AST.Expression): Type {
    // Refused with its span before inference runs (ADR-025 D2). Inferring it
    // would cascade diagnostics out of code nothing will run.
    if (isRefusedImperative(expr)) return BuiltinTypes.Any;

    switch (expr.kind) {
      case 'StringLiteral':
        return new LiteralType(
          (expr as AST.StringLiteral).value,
          BuiltinTypes.String
        );

      case 'NumberLiteral': {
        const num = expr as AST.NumberLiteral;
        const isInt = Number.isInteger(num.value);
        return new LiteralType(
          num.value,
          isInt ? BuiltinTypes.Int : BuiltinTypes.Float
        );
      }

      case 'BooleanLiteral':
        return new LiteralType(
          (expr as AST.BooleanLiteral).value,
          BuiltinTypes.Bool
        );

      // `null` is a value of `Option<T>`, never of `T` (ADR-072 D1).
      case 'NullLiteral':
        return BuiltinTypes.Null;

      case 'Identifier':
        return this.inferIdentifier(expr as AST.Identifier);

      case 'BinaryExpression':
        return this.inferBinaryExpression(expr as AST.BinaryExpression);

      case 'UnaryExpression':
        return this.inferUnaryExpression(expr as AST.UnaryExpression);

      case 'CallExpression':
        return this.inferCallExpression(expr as AST.CallExpression);

      case 'MemberExpression':
        return this.inferMemberExpression(expr as AST.MemberExpression);

      case 'ArrayExpression':
        return this.inferArrayExpression(expr as AST.ArrayExpression);

      case 'ObjectExpression':
        return this.inferObjectExpression(expr as AST.ObjectExpression);

      case 'ParenthesizedExpression':
        return this.inferExpressionType(
          (expr as AST.ParenthesizedExpression).expression
        );

      default:
        return BuiltinTypes.Any;
    }
  }

  private inferIdentifier(id: AST.Identifier): Type {
    const symbol = this.currentScope.lookup(id.name);
    if (!symbol) {
      this.error(
        `Unknown identifier: ${id.name}`,
        id.span,
        ErrorCode.TYPE_UNKNOWN,
        `Declare '${id.name}' in this file, or write the value as a literal`,
        { kind: 'unknown-identifier', name: id.name }
      );
      return BuiltinTypes.Any;
    }

    return symbol.type;
  }

  /**
   * Warn when the right-hand operand of `/` or `%` is a literal zero. Only the
   * constant case is decidable at compile time; dynamic divisors stay a
   * runtime concern.
   */
  private checkConstantZeroDivisor(
    expr: AST.BinaryExpression,
    operation: 'Division' | 'Modulo'
  ): void {
    if (
      expr.right.kind === 'NumberLiteral' &&
      (expr.right as AST.NumberLiteral).value === 0
    ) {
      this.warning(
        `${operation} by zero: this expression is always invalid`,
        expr.span,
        ErrorCode.SEMANTIC_DIVISION_BY_ZERO,
        'Use a non-zero divisor, or guard the expression at runtime'
      );
    }
  }

  /**
   * `E_TYPE_003`: an equality between a value whose type is a literal set and
   * a literal outside it — `input.status == "succes"` against
   * `status: "success" | "failure"`. The literal is not assignable to the
   * value's type, so the comparison never holds (and `!=` always does): a
   * condition decided by a typo.
   *
   * E_TYPE_003 rather than E_TYPE_004: the property exists; it is the
   * compared value that does not fit its type.
   */
  private checkLiteralComparison(
    expr: AST.BinaryExpression,
    leftType: Type,
    rightType: Type
  ): void {
    // `Channel.Email` is a literal, written by its name.
    const isLiteralExpression = (node: AST.Expression) =>
      node.kind === 'StringLiteral' ||
      node.kind === 'NumberLiteral' ||
      node.kind === 'BooleanLiteral' ||
      this.isEnumMemberReference(node);
    const isLiteralSet = (type: Type) =>
      type instanceof LiteralType ||
      (type instanceof UnionType &&
        type.members.every((member) => member instanceof LiteralType));

    for (const [value, valueNode, literal, literalNode] of [
      [leftType, expr.left, rightType, expr.right],
      [rightType, expr.right, leftType, expr.left],
    ] as const) {
      // A constant folds to its value's text, never to a member's name: one
      // compared with an enum-typed value would never hold (F-U4).
      if (
        value instanceof EnumType &&
        literalNode.kind === 'Identifier' &&
        literal instanceof LiteralType &&
        !isLiteralExpression(valueNode)
      ) {
        this.refuseLiteralAgainstEnum(value, literalNode);
        return;
      }
      if (isLiteralExpression(valueNode) || !isLiteralExpression(literalNode)) {
        continue;
      }
      if (
        value instanceof EnumType &&
        !this.isEnumMemberReference(literalNode)
      ) {
        this.refuseLiteralAgainstEnum(value, literalNode);
        return;
      }
      if (!isLiteralSet(value) || literal.isAssignableTo(value)) continue;
      this.error(
        `${literal.toString()} is not assignable to ${value.toString()}: the comparison never holds`,
        literalNode.span,
        ErrorCode.TYPE_NOT_ASSIGNABLE,
        `Compare with one of ${value.toString()}`
      );
      return;
    }
  }

  /**
   * A literal compared with an enum-typed value (ADR-043 D7, F-U4, M2). A run
   * carries a member's name, so the one spelling is the member, `Channel.Sms`
   * — it survives the member's renaming, a string does not. A string that
   * is a member's name is a type mismatch (E_TYPE_001); any other literal —
   * a member's value among them — never holds (E_TYPE_003). The message
   * never repeats the literal.
   */
  private refuseLiteralAgainstEnum(
    type: EnumType,
    literalNode: AST.Expression
  ): void {
    const named =
      literalNode.kind === 'StringLiteral' &&
      type.names.includes((literalNode as AST.StringLiteral).value)
        ? (literalNode as AST.StringLiteral).value
        : null;
    const member = named ?? type.names[0] ?? 'Member';
    if (named !== null) {
      this.error(
        `A string is compared with a ${type.enumName}: a ${type.enumName} is compared with one of its members`,
        literalNode.span,
        ErrorCode.TYPE_MISMATCH,
        `Write ${type.enumName}.${member}: one spelling, which follows the member if it is renamed`
      );
      return;
    }
    this.error(
      `This ${literalNode.kind === 'Identifier' ? 'constant' : 'literal'} is no member of ${type.enumName}: the comparison never holds`,
      literalNode.span,
      ErrorCode.TYPE_NOT_ASSIGNABLE,
      `Compare with a member, e.g. ${type.enumName}.${member}. A run carries the member's name, never its value`
    );
  }

  /**
   * An enum compared with a `String`-typed value (ADR-043 D7, F-U4): a run
   * carries a member's NAME, while a String may carry any text — the
   * member's value among them, which an author reading `Sms = "text"`
   * expects to match and never does. Refused as a type mismatch
   * (E_TYPE_001), symmetric, never repeating a value; the fix types the
   * value by the enum. A literal compared with an enum is M2's, not this.
   * True when it refused.
   */
  private refuseEnumAgainstString(
    expr: AST.BinaryExpression,
    leftType: Type,
    rightType: Type
  ): boolean {
    for (const [enumNode, enumType, stringNode, stringType] of [
      [expr.left, leftType, expr.right, rightType],
      [expr.right, rightType, expr.left, leftType],
    ] as const) {
      const path = this.enumPathOf(enumNode, enumType);
      if (path === null || !isStringTyped(stringType)) continue;
      if (
        stringNode.kind === 'StringLiteral' ||
        stringNode.kind === 'NumberLiteral' ||
        stringNode.kind === 'BooleanLiteral' ||
        this.isEnumMemberReference(stringNode)
      ) {
        continue;
      }
      const declaration =
        stringNode.kind === 'MemberExpression'
          ? `input: { ${stringNode.property.name}: ${path} }`
          : `input: ${path}`;
      this.error(
        `A String value is compared with a ${path}: a run carries the member's name, and a String may carry any text`,
        expr.span,
        ErrorCode.TYPE_MISMATCH,
        `Declare the field as ${path} (${declaration}): a run carries the member's name, and a String field may carry any text`
      );
      return true;
    }
    return false;
  }

  /**
   * The enum a side of a comparison is typed by, as written — `Review::Channel`
   * for the member `Review::Channel.Sms` — or null when it is no enum.
   */
  private enumPathOf(node: AST.Expression, type: Type): string | null {
    if (node.kind === 'MemberExpression' && this.isEnumMemberReference(node)) {
      return node.object.kind === 'QualifiedIdentifier'
        ? node.object.parts.map((part) => part.name).join('::')
        : (node.object as AST.Identifier).name;
    }
    return type instanceof EnumType ? type.enumName : null;
  }

  private inferBinaryExpression(expr: AST.BinaryExpression): Type {
    const leftType = this.inferExpressionType(expr.left);
    const rightType = this.inferExpressionType(expr.right);

    switch (expr.operator) {
      // Arithmetic
      case '+':
        if (
          leftType.isAssignableTo(BuiltinTypes.String) ||
          rightType.isAssignableTo(BuiltinTypes.String)
        ) {
          return BuiltinTypes.String;
        }
        // Return Int if both operands are Int, otherwise Float
        if (
          leftType.isAssignableTo(BuiltinTypes.Int) &&
          rightType.isAssignableTo(BuiltinTypes.Int)
        ) {
          return BuiltinTypes.Int;
        }
        return BuiltinTypes.Float;
      case '%':
        this.checkConstantZeroDivisor(expr, 'Modulo');
        if (
          leftType.isAssignableTo(BuiltinTypes.Int) &&
          rightType.isAssignableTo(BuiltinTypes.Int)
        ) {
          return BuiltinTypes.Int;
        }
        return BuiltinTypes.Float;
      case '-':
      case '*':
      case '**':
        // Return Int if both operands are Int, otherwise Float
        if (
          leftType.isAssignableTo(BuiltinTypes.Int) &&
          rightType.isAssignableTo(BuiltinTypes.Int)
        ) {
          return BuiltinTypes.Int;
        }
        return BuiltinTypes.Float;
      case '/':
        this.checkConstantZeroDivisor(expr, 'Division');
        // Division always returns Float
        return BuiltinTypes.Float;

      // Comparison
      case '==':
      case '!=':
      case '===':
      case '!==':
        if (!this.refuseEnumAgainstString(expr, leftType, rightType)) {
          this.checkLiteralComparison(expr, leftType, rightType);
        }
        return BuiltinTypes.Bool;
      case '<':
      case '>':
      case '<=':
      case '>=':
        return BuiltinTypes.Bool;

      // Logical
      case '&&':
      case '||':
        return UnionType.create([leftType, rightType]);

      case '??':
        return UnionType.create([leftType, rightType]);

      // Bitwise
      case '&':
      case '|':
      case '^':
      case '<<':
      case '>>':
      case '>>>':
        return BuiltinTypes.Int;

      default:
        return BuiltinTypes.Any;
    }
  }

  private inferUnaryExpression(expr: AST.UnaryExpression): Type {
    const argType = this.inferExpressionType(expr.argument);

    switch (expr.operator) {
      case '!':
        return BuiltinTypes.Bool;
      case '-':
      case '+':
        return argType;
      case '~':
        return BuiltinTypes.Int;
      case 'typeof':
        return BuiltinTypes.String;
      default:
        return BuiltinTypes.Any;
    }
  }

  private inferCallExpression(expr: AST.CallExpression): Type {
    const calleeType = this.inferExpressionType(expr.callee);

    if (calleeType instanceof FunctionType) {
      this.checkArgumentCount(expr, calleeType);

      // Check argument types
      for (
        let i = 0;
        i < expr.arguments.length && i < calleeType.parameters.length;
        i++
      ) {
        const argType = this.inferExpressionType(expr.arguments[i]);
        const paramType = calleeType.parameters[i].type;

        if (!argType.isAssignableTo(paramType)) {
          this.error(
            `Argument type '${argType.toString()}' is not assignable to parameter type '${paramType.toString()}'`,
            expr.arguments[i].span,
            ErrorCode.TYPE_NOT_ASSIGNABLE,
            `Pass a ${paramType.toString()}: the signature is ${calleeType.toString()}`
          );
        }
      }

      return calleeType.returnType;
    }

    if (calleeType instanceof PersonaType) {
      // Calling a persona as a function - probably a method call
      return BuiltinTypes.Any;
    }

    return BuiltinTypes.Any;
  }

  /**
   * A call passes exactly as many arguments as the callee declares, optional
   * and rest parameters aside. Too many is refused like too few: the runtime
   * evaluator reads the arguments it knows and drops the others, so
   * `length(a, b)` would silently measure `a` alone.
   */
  private checkArgumentCount(
    expr: AST.CallExpression,
    callee: FunctionType
  ): void {
    const required = callee.parameters.filter(
      (p) => !p.optional && !p.rest
    ).length;
    const maximum = callee.parameters.some((p) => p.rest)
      ? Infinity
      : callee.parameters.length;
    const given = expr.arguments.length;
    if (given >= required && given <= maximum) return;

    const expected =
      required === maximum
        ? `${required}`
        : maximum === Infinity
          ? `at least ${required}`
          : `${required} to ${maximum}`;
    this.error(
      `Expected ${expected} argument${expected === '1' ? '' : 's'}, got ${given}`,
      expr.span,
      ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
      `The signature is ${callee.toString()}`
    );
  }

  /**
   * The enum a bare name denotes where it is written, or null: the nearest
   * declaration of that name when it is an enum (ADR-041 A9), from inside a
   * runtime condition too. `compose/named-values` replaces every
   * `Enum.Member` by its literal before a target or the runtime reads the
   * program, through the same `lookupBareEnum`, so the two cannot disagree.
   */
  private lookupEnum(name: string): AST.EnumDeclaration | null {
    const symbol = lookupBareEnum(
      declarationScopeOf(this.namingScope()),
      name,
      isEnumSymbol
    );
    return symbol === null ? null : (symbol.declaration as AST.EnumDeclaration);
  }

  /**
   * The scope a name written here is resolved in: a runtime condition is
   * typed in a scope holding only what the evaluator provides, but the names
   * it writes — an enum, a path — are those of where it is written.
   */
  private namingScope(): Scope {
    return this.conditionOuterScope ?? this.currentScope;
  }

  /**
   * Whether `E.M` reads a member of an enum `E`, existing or not. A path in a
   * value, `Review::Channel.Email`, can read nothing else (ADR-041 A3).
   */
  private isEnumMemberReference(expr: AST.Expression): boolean {
    if (expr.kind !== 'MemberExpression') return false;
    const member = expr as AST.MemberExpression;
    if (member.object.kind === 'QualifiedIdentifier') return true;
    return (
      !member.optional &&
      member.object.kind === 'Identifier' &&
      this.lookupEnum(member.object.name) !== null
    );
  }

  /** What the path of `Review::Channel.Email` names, from where it is written. */
  private resolveValuePath(
    path: AST.QualifiedIdentifier
  ): EnumPathResolution<Symbol> {
    return resolveEnumPath(
      declarationScopeOf(this.namingScope()),
      path.parts.map((part) => part.name),
      isEnumSymbol
    );
  }

  /**
   * `Review::Channel.Email` typed: the member's literal type, or `Any` after
   * the diagnostic its path earns outside a condition (A10). In a condition
   * `checkRuntimeCondition` has already reported it, and a path refused for
   * its segments is E_SEMANTIC_137's, reported once by `checkPathReferences`.
   */
  private inferPathMember(
    expr: AST.MemberExpression,
    path: AST.QualifiedIdentifier
  ): Type {
    // While declarations are collected, a module written further down is not
    // yet named: the path is typed once they all are.
    if (this.collecting) {
      this.deferredValuePaths.push({
        expr,
        path,
        scope: this.namingScope(),
        inCondition: this.conditionOuterScope !== null,
      });
      return BuiltinTypes.Any;
    }
    const resolved = this.resolveValuePath(path);
    const written = path.parts.map((part) => part.name).join('::');
    if (resolved.ok) {
      return this.enumMemberType(
        resolved.enum.declaration as AST.EnumDeclaration,
        resolved.key,
        expr
      );
    }
    if (this.conditionOuterScope !== null) return BuiltinTypes.Any;
    if (resolved.refusal === null) {
      this.error(
        `'${written}' is ${describeSymbolKind(resolved.found.declaration)}, not an enum: it has no member '${expr.property.name}'`,
        path.span,
        ErrorCode.TYPE_MISSING_PROPERTY,
        'A path in a value names an enum member, e.g. Review::Channel.Email'
      );
    } else if (resolved.refusal.reason === 'unknown-head') {
      const head = path.parts[0]!;
      this.error(
        `Unknown name '${head.name}' in '${written}.${expr.property.name}'`,
        head.span,
        ErrorCode.TYPE_UNKNOWN,
        bareNameHint(declarationScopeOf(this.namingScope()), head.name) ??
          'The head of a path is a module visible where the value is written'
      );
    }
    return BuiltinTypes.Any;
  }

  /** The value paths met while collecting, typed in the scope they were written in. */
  private typeDeferredValuePaths(): void {
    const saved = {
      current: this.currentScope,
      outer: this.conditionOuterScope,
    };
    try {
      for (const entry of this.deferredValuePaths.splice(0)) {
        this.currentScope = entry.scope;
        this.conditionOuterScope = entry.inCondition ? entry.scope : null;
        this.inferPathMember(entry.expr, entry.path);
      }
    } finally {
      this.currentScope = saved.current;
      this.conditionOuterScope = saved.outer;
    }
  }

  /** `Channel.Email`, when `Channel` is an enum: the member's literal type. */
  private inferEnumMember(expr: AST.MemberExpression): Type | null {
    if (expr.object.kind === 'QualifiedIdentifier') {
      return this.inferPathMember(expr, expr.object);
    }
    if (!this.isEnumMemberReference(expr)) return null;
    const enumName = (expr.object as AST.Identifier).name;
    return this.enumMemberType(this.lookupEnum(enumName)!, enumName, expr);
  }

  /** The literal type of `expr.property` in `declaration`, E_TYPE_004 when absent. */
  private enumMemberType(
    declaration: AST.EnumDeclaration,
    enumName: string,
    expr: AST.MemberExpression
  ): Type {
    const memberName = expr.property.name;
    const member = declaration.members.find(
      (candidate) => candidate.name.name === memberName
    );
    const value = member ? AST.enumMemberValue(member) : null;
    if (member === undefined) {
      this.error(
        `Enum '${enumName}' has no member '${memberName}'`,
        expr.property.span,
        ErrorCode.TYPE_MISSING_PROPERTY,
        `Its members are: ${declaration.members.map((m) => m.name.name).join(', ')}`
      );
      return BuiltinTypes.Any;
    }
    // A member without a literal value was refused at its declaration.
    return value === null ? BuiltinTypes.Any : literalTypeOf(value);
  }

  private inferMemberExpression(expr: AST.MemberExpression): Type {
    if (expr.object.kind === 'QualifiedIdentifier') {
      return this.inferPathMember(expr, expr.object);
    }
    const enumMember = this.inferEnumMember(expr);
    if (enumMember !== null) return enumMember;

    const objectType = this.inferExpressionType(expr.object);
    const propertyName = expr.property.name;

    if (objectType instanceof ObjectType) {
      const member = objectType.getMember(propertyName);
      if (member) return member.type;

      if (objectType.indexSignature) {
        return objectType.indexSignature.value;
      }

      const declared = [...objectType.members.keys()];
      this.error(
        `Property '${propertyName}' does not exist on type ${objectType.toString()}`,
        expr.property.span,
        ErrorCode.TYPE_MISSING_PROPERTY,
        declared.length > 0
          ? `The type declares: ${declared.join(', ')}. A missing field reads as undefined at run time, so the condition would never be what it says`
          : 'The type declares no field'
      );
      return BuiltinTypes.Any;
    }

    if (objectType instanceof PersonaType) {
      this.error(
        `Method '${propertyName}' does not exist on persona '${objectType.name}'`,
        expr.property.span,
        ErrorCode.TYPE_MISSING_PROPERTY,
        'A persona is not a value: it has no member to read'
      );
      return BuiltinTypes.Any;
    }

    return BuiltinTypes.Any;
  }

  private inferArrayExpression(expr: AST.ArrayExpression): Type {
    if (expr.elements.length === 0) {
      return new ArrayType(BuiltinTypes.Any);
    }

    const elementTypes: Type[] = [];
    for (const element of expr.elements) {
      if (element === null) continue;
      if (element.kind === 'SpreadElement') {
        const spreadType = this.inferExpressionType(
          (element as AST.SpreadElement).argument
        );
        if (spreadType instanceof ArrayType) {
          elementTypes.push(spreadType.elementType);
        }
      } else {
        elementTypes.push(this.inferExpressionType(element));
      }
    }

    const unionType = UnionType.create(elementTypes);
    return new ArrayType(unionType);
  }

  private inferObjectExpression(expr: AST.ObjectExpression): Type {
    const members = new Map<string, ObjectTypeMember>();

    for (const prop of expr.properties) {
      if (prop.kind === 'ObjectKeyValueProperty') {
        const kvProp = prop as AST.ObjectKeyValueProperty;
        const name =
          kvProp.key.kind === 'Identifier'
            ? kvProp.key.name
            : String(
                kvProp.key.kind === 'StringLiteral'
                  ? kvProp.key.value
                  : kvProp.key.value
              );

        members.set(name, {
          name,
          type: this.inferExpressionType(kvProp.value),
          optional: false,
          readonly: false,
        });
      } else if (prop.kind === 'ObjectShorthandProperty') {
        const shortProp = prop as AST.ObjectShorthandProperty;
        const name = shortProp.key.name;

        members.set(name, {
          name,
          type: this.inferIdentifier(shortProp.key),
          optional: false,
          readonly: false,
        });
      }
      // An object method is refused (ADR-025 D2) and carries no member type.
    }

    return new ObjectType(members);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Resolution
  // ─────────────────────────────────────────────────────────────────────────────

  private resolveTypeNode(node: AST.TypeNode): Type {
    switch (node.kind) {
      case 'TypeReference':
        return this.resolveTypeReference(node as AST.TypeReference);

      case 'UnionType': {
        this.checkDuplicateLiteralMembers(node as AST.UnionType);
        const unionTypes = (node as AST.UnionType).types.map((t) =>
          this.resolveTypeNode(t)
        );
        return UnionType.create(unionTypes);
      }

      case 'IntersectionType': {
        const intersectionTypes = (node as AST.IntersectionType).types.map(
          (t) => this.resolveTypeNode(t)
        );
        return IntersectionType.create(intersectionTypes);
      }

      case 'ArrayType':
        return new ArrayType(
          this.resolveTypeNode((node as AST.ArrayType).elementType)
        );

      case 'TupleType': {
        const elements = (node as AST.TupleType).elements;
        // `[A, B, …]` is held to the bound of `Tuple<A, B, …>`: two spellings
        // of one form, one limit (ADR-072).
        if (elements.length > COLLECTION_TYPE_LIMITS.maxTupleElements) {
          this.reportTupleArity(elements.length, node.span, '[…]');
        }
        return new TupleType(elements.map((e) => this.resolveTypeNode(e)));
      }

      case 'ObjectType': {
        const members = new Map<string, ObjectTypeMember>();
        for (const member of (node as AST.ObjectType).members) {
          if (member.kind === 'PropertySignature') {
            const prop = member as AST.PropertySignature;
            const name =
              typeof prop.name === 'string'
                ? prop.name
                : prop.name.kind === 'Identifier'
                  ? prop.name.name
                  : prop.name.value;
            members.set(name, {
              name,
              type: this.resolveTypeNode(prop.type),
              optional: prop.optional,
              readonly: prop.readonly,
            });
          }
        }
        return new ObjectType(members);
      }

      case 'LiteralType':
        // `2.5` is a Float literal, as it is in a value position.
        return literalTypeOf((node as AST.LiteralType).literal.value);

      case 'ParenthesizedType':
        return this.resolveTypeNode((node as AST.ParenthesizedType).type);

      default: {
        // Exhaustive: a type kind added to the AST without a resolution here
        // fails to compile. The `Any` this used to return is how `keyof`,
        // `typeof` and `infer` read as precise types and checked nothing.
        const unhandled: never = node;
        void unhandled;
        return BuiltinTypes.Any;
      }
    }
  }

  /**
   * `"a" | "b" | "a"` — a literal written twice in one union
   * (`E_SEMANTIC_104`, a member declared twice). It changes nothing — a union
   * is a set — so the second spelling is a mistake the author meant to be a
   * different value, and silently folding it away would hide that.
   */
  private checkDuplicateLiteralMembers(node: AST.UnionType): void {
    const seen = new Set<string>();
    const visit = (type: AST.TypeNode): void => {
      if (type.kind === 'ParenthesizedType') return visit(type.type);
      if (type.kind === 'UnionType') return type.types.forEach(visit);
      if (type.kind !== 'LiteralType') return;
      const value = type.literal.value;
      const key = `${typeof value}:${String(value)}`;
      if (seen.has(key)) {
        const shown = AST.literalSetSource([value]);
        this.error(
          `Union lists the literal ${shown} twice`,
          type.span,
          ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
          `Remove the second ${shown}, or write the value it was meant to be`
        );
      }
      seen.add(key);
    };
    node.types.forEach(visit);
  }

  private resolveTypeReference(ref: AST.TypeReference): Type {
    const name = ref.typeName.parts.map((p) => p.name).join('::');

    if (Object.hasOwn(COLLECTION_ARITY, name)) {
      return this.resolveCollectionType(
        name as keyof typeof COLLECTION_ARITY,
        ref
      );
    }

    // `Array<T>` is the one generic the shape vocabulary carries — the type a
    // capability field, a `fn` signature and a `type` naming one all use
    // (ADR-013 D2, ADR-026 D1).
    if (name === 'Array') {
      if (ref.typeArguments.length !== 1) {
        this.error(
          `Array takes exactly one element type, got ${ref.typeArguments.length}`,
          ref.span,
          ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
          'Write Array<String>, Array<Int>, … — one element type'
        );
        return BuiltinTypes.Any;
      }
      return new ArrayType(this.resolveTypeNode(ref.typeArguments[0]!));
    }

    // A symbol is looked up first, because a type parameter is one: inside
    // `type Box<T>`, `T` must shadow any outer name. A built-in type is a
    // symbol of the global scope too.
    const symbol =
      this.currentScope.lookup(name) ??
      (name.includes('::')
        ? this.collectPendingModule(name)
        : this.collectPendingAlias(name, ref));
    if (symbol === null) return BuiltinTypes.Any;
    const declaration = symbol?.declaration;
    const parameters =
      declaration?.kind === 'TypeDeclaration'
        ? this.genericAliasParameters.get(declaration as AST.TypeDeclaration)
        : undefined;
    if (symbol && parameters) {
      return this.instantiateGenericAlias(name, symbol.type, parameters, ref);
    }

    const type = this.currentScope.lookupType(name) ?? symbol?.type;
    if (!type) {
      this.error(
        `Unknown type: ${name}`,
        ref.typeName.span,
        ErrorCode.TYPE_UNKNOWN,
        'Use String, Int, Float, Bool, Array<T>, Set<T>, Map<K, V>, Tuple<A, B>, Option<T>, Result<T, E>, a union, an object shape, or a type declared in this file',
        { kind: 'unknown-type', name }
      );
      return BuiltinTypes.Any;
    }
    if (ref.typeArguments.length > 0) {
      this.error(
        `'${name}' takes no type arguments, got ${ref.typeArguments.length}`,
        ref.span,
        ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
        `Write ${name} alone, or declare it with type parameters: type ${name}<T> = …`
      );
    }
    return type;
  }

  /**
   * The symbol of an alias declared further down, collected now in its own
   * scope; undefined when no pending alias has that name, and null when the
   * reference closes a cycle — reported here, at the reference.
   *
   * The innermost statement list is searched first, so a module's alias
   * shadows a file-level one of the same name, as its symbol would.
   */
  private collectPendingAlias(
    name: string,
    ref: AST.TypeReference
  ): Symbol | null | undefined {
    for (let i = this.pendingDeclarations.length - 1; i >= 0; i--) {
      const { scope, aliases } = this.pendingDeclarations[i]!;
      const decl = aliases.get(name);
      if (!decl) continue;

      const start = this.aliasesBeingResolved.indexOf(decl);
      if (start >= 0) {
        const chain = [
          ...this.aliasesBeingResolved.slice(start).map((d) => d.id.name),
          name,
        ];
        this.error(
          `Type '${name}' is defined in terms of itself: ${chain.join(' → ')}`,
          ref.typeName.span,
          ErrorCode.SEMANTIC_TYPE_ALIAS_CYCLE,
          'A type has a finite expansion — a shape is a JSON schema of fixed depth. Break the cycle: give the inner field a type of its own instead of the alias'
        );
        return null;
      }
      if (this.collectedAliases.has(decl)) return undefined;

      const previous = this.currentScope;
      this.currentScope = scope;
      try {
        this.collectTypeAlias(decl);
      } finally {
        this.currentScope = previous;
      }
      return this.currentScope.lookup(name);
    }
    return undefined;
  }

  /**
   * `Review::Report` written above `module Review`: the module is collected
   * now, in the scope that declares it, as an alias is (ADR-041 D3). The
   * innermost statement list is searched first, as a bare head resolves.
   * Undefined when no pending module has the head's name, or it was
   * collected already — the path then names nothing, for its position to say.
   */
  private collectPendingModule(path: string): Symbol | undefined {
    const head = path.slice(0, path.indexOf('::'));
    for (let i = this.pendingDeclarations.length - 1; i >= 0; i--) {
      const { scope, modules } = this.pendingDeclarations[i]!;
      const decl = modules.get(head);
      if (!decl) continue;
      if (this.moduleScopes.has(decl)) return undefined;
      const previous = this.currentScope;
      this.currentScope = scope;
      try {
        this.collectModule(decl);
      } finally {
        this.currentScope = previous;
      }
      return this.currentScope.lookup(path);
    }
    return undefined;
  }

  /**
   * `Box<String>` for `type Box<T> = { value: T }`: checks the arity and each
   * argument against its parameter's constraint, then substitutes. Omitted
   * trailing arguments take their defaults.
   */
  /**
   * `Map`, `Set`, `Tuple`, `Option`, `Result` (ADR-072): the arity, then
   * what each admits. A refused argument still resolves, so one mistake is
   * reported once and the rest of the file is checked against the form.
   */
  private resolveCollectionType(
    name: keyof typeof COLLECTION_ARITY,
    ref: AST.TypeReference
  ): Type {
    const nodes = ref.typeArguments;
    const arity = COLLECTION_ARITY[name];
    if (name === 'Tuple') {
      const { minTupleElements: min, maxTupleElements: max } =
        COLLECTION_TYPE_LIMITS;
      if (nodes.length < min || nodes.length > max) {
        this.reportTupleArity(nodes.length, ref.span, 'Tuple');
        return BuiltinTypes.Any;
      }
    } else if (nodes.length !== arity) {
      this.error(
        `${name} takes ${arity === 1 ? 'one type argument' : `${arity} type arguments`}, got ${nodes.length}`,
        ref.span,
        ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
        COLLECTION_FORMS[name]
      );
      return BuiltinTypes.Any;
    }

    const args = nodes.map((node) => this.resolveTypeNode(node));
    nodes.forEach((node, i) => this.refuseAbsentArgument(name, args[i]!, node));

    switch (name) {
      case 'Tuple':
        return new TupleType(args);
      case 'Option':
        if (admitsNull(args[0]!)) {
          this.error(
            `Option<${writtenType(nodes[0]!, args[0]!)}> wraps a type that already admits null`,
            nodes[0]!.span,
            ErrorCode.SEMANTIC_OPTION_OF_NULLABLE,
            'Option<T> once: a value is null or it is not'
          );
        }
        return new OptionType(args[0]!);
      case 'Map':
        // An enum key is its member names, strings whatever the values
        // (ADR-043 D7, F-U4).
        if (!isStringKeyType(args[0]!)) {
          this.error(
            `Map key type ${writtenType(nodes[0]!, args[0]!)} is not a string`,
            nodes[0]!.span,
            ErrorCode.SEMANTIC_MAP_KEY_TYPE,
            'A JSON object key is a string: Map<String, V>, a union of string literals, or an enum (its member names) — for other keys, Array<{ key: K, value: V }>'
          );
        }
        return new MapType(args[0]!, args[1]!);
      case 'Set':
        if (!isComparableElementType(args[0]!)) {
          this.error(
            `Set element type ${writtenType(nodes[0]!, args[0]!)} cannot be compared for uniqueness`,
            nodes[0]!.span,
            ErrorCode.SEMANTIC_SET_ELEMENT_TYPE,
            'Array<T> when duplicates are allowed; a Set holds strings, integers, booleans, literals or enum members'
          );
        }
        return new SetType(args[0]!);
      case 'Result':
        return new ResultType(args[0]!, args[1]!);
    }
  }

  /** `Void` or `Never` given to one of the five (E_SEMANTIC_214). */
  private refuseAbsentArgument(
    name: string,
    argument: Type,
    node: AST.TypeNode
  ): void {
    if (!(argument instanceof VoidType || argument instanceof NeverType)) {
      return;
    }
    this.error(
      `${name} cannot hold ${argument.toString()}: it names the absence of a value`,
      node.span,
      ErrorCode.SEMANTIC_ABSENT_TYPE_ARGUMENT,
      'These name the absence of a value: use ? on the field for an absent key, Option<T> for null'
    );
  }

  /** A tuple outside 2..16 elements, whichever spelling (E_SEMANTIC_212). */
  private reportTupleArity(
    count: number,
    span: Span,
    spelling: 'Tuple' | '[…]'
  ): void {
    const { minTupleElements: min, maxTupleElements: max } =
      COLLECTION_TYPE_LIMITS;
    this.error(
      `A tuple holds ${min} to ${max} elements; this ${spelling === 'Tuple' ? 'Tuple' : 'one'} has ${count}`,
      span,
      ErrorCode.SEMANTIC_TUPLE_ARITY,
      count < min
        ? 'Write the element type alone, or Array<T> for a list of them'
        : 'Use an object type with named fields: past sixteen positions, a name says what each one is'
    );
  }

  /**
   * After substitution, an `Option<T>` or a collection over a type parameter
   * is checked on the argument it was given (ADR-072 D7): a constraint
   * cannot say "admits no null", so `Box<Option<String>>` is refused here.
   */
  private checkSubstitutedCollections(
    body: Type,
    bindings: ReadonlyMap<string, Type>,
    span: Span
  ): void {
    const bound = (type: Type): Type | null =>
      type instanceof TypeVariable ? (bindings.get(type.name) ?? null) : null;
    const visit = (type: Type): void => {
      const parameters: Type[] =
        type instanceof OptionType
          ? [type.inner]
          : type instanceof ResultType
            ? [type.value, type.error]
            : type instanceof MapType
              ? [type.key, type.value]
              : type instanceof SetType
                ? [type.elementType]
                : [];
      for (const parameter of parameters) {
        const given = bound(parameter);
        if (given instanceof VoidType || given instanceof NeverType) {
          this.error(
            `${type.toString()} is given ${given.toString()}, which names the absence of a value`,
            span,
            ErrorCode.SEMANTIC_ABSENT_TYPE_ARGUMENT,
            'These name the absence of a value: use ? on the field for an absent key, Option<T> for null'
          );
        }
      }
      const inner = type instanceof OptionType ? bound(type.inner) : null;
      if (inner !== null && admitsNull(inner)) {
        this.error(
          `Option<${inner.toString()}> wraps a type that already admits null`,
          span,
          ErrorCode.SEMANTIC_OPTION_OF_NULLABLE,
          'Option<T> once: a value is null or it is not'
        );
      }
      for (const child of childTypes(type)) visit(child);
    };
    visit(body);
  }

  private instantiateGenericAlias(
    name: string,
    body: Type,
    parameters: readonly TypeVariable[],
    ref: AST.TypeReference
  ): Type {
    const required = parameters.filter((p) => !p.defaultType).length;
    const given = ref.typeArguments.length;
    if (given < required || given > parameters.length) {
      const expected =
        required === parameters.length
          ? `${required}`
          : `${required} to ${parameters.length}`;
      this.error(
        `'${name}' takes ${expected} type argument${expected === '1' ? '' : 's'}, got ${given}`,
        ref.span,
        ErrorCode.SEMANTIC_WRONG_ARGUMENT_COUNT,
        `Write ${name}<${parameters.map((p) => p.name).join(', ')}>`
      );
      return BuiltinTypes.Any;
    }

    const bindings = new Map<string, Type>();
    parameters.forEach((parameter, i) => {
      const node = ref.typeArguments[i];
      const argument = node
        ? this.resolveTypeNode(node)
        : substituteTypeVariables(parameter.defaultType!, bindings);
      const constraint =
        parameter.constraint &&
        substituteTypeVariables(parameter.constraint, bindings);
      if (node && constraint && !argument.isAssignableTo(constraint)) {
        this.error(
          `Type argument '${argument.toString()}' does not satisfy the constraint '${constraint.toString()}' of '${parameter.name}' in '${name}'`,
          node.span,
          ErrorCode.TYPE_NOT_ASSIGNABLE,
          `Pass a type assignable to ${constraint.toString()}`
        );
      }
      bindings.set(parameter.name, argument);
    });
    this.checkSubstitutedCollections(body, bindings, ref.span);
    return substituteTypeVariables(body, bindings);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Helper Methods
  // ─────────────────────────────────────────────────────────────────────────────

  private getPersonaRefName(ref: AST.PersonaReference): string {
    if (ref.ref.type === 'id') {
      return ref.ref.id.name;
    }
    if (ref.ref.type === 'qualified') {
      return ref.ref.path.parts.map((p) => p.name).join('::');
    }
    if (ref.ref.type === 'spawn') {
      return ref.ref.persona.name;
    }
    return '';
  }

  private hasModifier(
    modifiers: readonly AST.Modifier[],
    type: string
  ): boolean {
    return modifiers.some((m) => m.type === type);
  }

  private createScope(parent: Scope | null, kind: string): Scope {
    return new Scope(kind, parent);
  }

  /**
   * Folds a suggestion into the message, and renders nothing else.
   *
   * This used to build a source excerpt — location line, gutter, caret — into
   * the diagnostic's `message`, whenever the caller had passed `sourceCode`.
   * It was a second renderer, duplicating `formatDiagnostic` in
   * `src/cli/utils/diagnostics.ts`, and the two composed rather than replacing
   * each other: `pcl run` printed every diagnostic **twice**, once in the
   * analyzer's layout and once in the CLI's, because `run` was the command
   * that passed `sourceCode`. `pcl check`, which did not pass it, printed each
   * one once — the same program, two different outputs, decided by an option
   * nobody connected to presentation.
   *
   * It also put terminal layout inside a data field: `compile()` in
   * `src/index.ts` hands its caller `PCLError[]`, so an SDK consumer received
   * a pre-rendered excerpt in `.message` with no way to render it themselves,
   * and `pcl eval`'s failure lists embedded multi-line snippets. A diagnostic
   * carries a message, a code and a span; turning those into text belongs to
   * whoever is displaying them — the CLI renderer or the LSP client — which is
   * why the LSP, the one consumer that never passed `sourceCode`, was the only
   * one getting clean messages.
   *
   * The `\n\nSuggestion: ` spelling is kept: `formatDiagnostic` splits the
   * message on exactly that separator to recover the help line.
   */
  private withSuggestion(message: string, suggestion?: string): string {
    if (suggestion) {
      return `${message}\n\nSuggestion: ${suggestion}`;
    }

    return message;
  }

  /**
   * One finding is reported once.
   *
   * A variable initializer is type-inferred twice — once while collecting
   * declarations (`collectVariable`) and once while checking them
   * (`checkVariableDeclaration`) — so every diagnostic reachable from
   * `inferExpressionType` was pushed twice: `let a = 1 / 0` reported
   * `E_SEMANTIC_010` two times, and `let f = (x) => x` reported the unknown
   * `x` two times. Two diagnostics identical in code, span and message are
   * always the same finding seen twice, never two findings, so the key is the
   * finding itself rather than the pass that produced it. A rule that should
   * fire twice at one span fires with two different messages and is unaffected
   * (a mutual team cycle, for instance, reports each team by name).
   */
  private identity(code: ErrorCodeType, message: string, span?: Span): string {
    const start = span ? span.start.offset : -1;
    const end = span ? span.end.offset : -1;
    return `${code}|${start}|${end}|${message}`;
  }

  /**
   * Where a diagnostic came from, as data rather than as rendered text.
   *
   * `options.source` used to be read only by the excerpt renderer that lived
   * in `withSuggestion`; removing that renderer left the option assigned and
   * never read — an inert option is the defect this change exists to remove,
   * so the file name now travels on every diagnostic instead. A consumer of
   * `compile()` can say *which* file a finding is in without the analyzer
   * having formatted anything, and `pcl eval`, which reports findings from
   * several cases at once, can attribute them.
   */
  private origin(): Record<string, unknown> {
    return { file: this.source };
  }

  /**
   * `code` has no default on purpose. It defaulted to `E_TYPE_001`, so every
   * call that forgot one — an unknown type, a duplicate declaration, an
   * export of nothing — reported "Type Mismatch", and the code stopped
   * saying anything. The compiler now asks each call site to name its code.
   */
  private error(
    message: string,
    span: Span | undefined,
    code: ErrorCodeType,
    suggestion?: string,
    data?: Record<string, unknown>
  ): void {
    // A reference refused for its path is not refused again, as an unknown
    // name, by the position that wrote it (ADR-041 D3).
    if (
      span !== undefined &&
      code !== ErrorCode.SEMANTIC_PATH_UNRESOLVED &&
      this.refusedPathSpans.has(spanKey(span))
    ) {
      return;
    }
    if (this.isRefusedValueSite(span)) return;
    const hint = this.moduleMemberHint(data);
    const note = this.namedValueNote(span);
    const fullMessage = this.withSuggestion(
      note === null ? message : `${message} (${note})`,
      hint === null ? suggestion : suggestion ? `${hint}. ${suggestion}` : hint
    );
    const key = this.identity(code, fullMessage, span);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.errors.push(
      createError(code, fullMessage, {
        span,
        details: { ...this.origin(), ...data },
      })
    );
  }

  /**
   * "write `Review::Critic`" — for an unknown bare name that a module visible
   * from here declares (ADR-041 D3): a bare name never reaches into a module,
   * and the diagnostic says which path does. Null for any other finding.
   */
  private moduleMemberHint(
    data: Record<string, unknown> | undefined
  ): string | null {
    const kind = data?.kind;
    const name = data?.name;
    if (
      typeof kind !== 'string' ||
      !kind.startsWith('unknown-') ||
      kind === 'unknown-export' ||
      typeof name !== 'string'
    ) {
      return null;
    }
    return bareNameHint(declarationScopeOf(this.currentScope), name);
  }

  /** A value site the fold refused: its one diagnostic is already reported. */
  private isRefusedValueSite(span: Span | undefined): boolean {
    return (
      span !== undefined &&
      (this.refusedValueSpans.has(spanKey(span)) ||
        this.refusedValueSpans.has(`nv:${namedValueSpanKey(span)}`))
    );
  }

  private warning(
    message: string,
    span: Span | undefined,
    code: ErrorCodeType,
    suggestion?: string
  ): void {
    if (this.isRefusedValueSite(span)) return;
    const note = this.namedValueNote(span);
    const fullMessage = this.withSuggestion(
      note === null ? message : `${message} (${note})`,
      suggestion
    );
    const key = this.identity(code, fullMessage, span);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.warnings.push(
      createError(code, fullMessage, { span, details: this.origin() })
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create a new symbol table
 */
export function createSymbolTable(): SymbolTable {
  return new SymbolTable();
}

/**
 * Create a new type checker
 */
export function createTypeChecker(): TypeChecker {
  return new TypeChecker();
}

/**
 * Symbol flags for additional metadata
 */
export const SymbolFlags = {
  None: 0,
  Exported: 1 << 0,
  Mutable: 1 << 1,
  Readonly: 1 << 2,
  Optional: 1 << 3,
  Deprecated: 1 << 4,
} as const;

export type SymbolFlags = (typeof SymbolFlags)[keyof typeof SymbolFlags];

/**
 * Scope kinds for symbol table scopes
 */
export const ScopeKind = {
  Global: 'global',
  Module: 'module',
  Function: 'function',
  Block: 'block',
  Loop: 'loop',
  Catch: 'catch',
} as const;

export type ScopeKind = (typeof ScopeKind)[keyof typeof ScopeKind];

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Analyze a PCL program
 */
export function analyze(
  program: AST.Program,
  options?: AnalyzerOptions
): Result<AnalysisResult, PCLError[]> {
  // Every resolution the analysis obtains is journalled (ADR-080 D6): an
  // analysis in the runtime's context replays it and reads no file.
  const recording = recordingOptions(options);
  const analyzer = new SemanticAnalyzer(recording.options);
  const result = analyzer.analyze(program);
  // A program accepted with no error — warnings do not count — is marked,
  // and `Runtime.load` requires the mark (ADR-080 D1, D2). The input is not
  // changed: the mark lives outside it, with its digest, the program as it
  // was given and its journal. A program the reader resumed past an error is
  // never marked (C4).
  if (result.ok && result.value.errors.length === 0) {
    markAnalysed(program, [analysisOrigin(program, recording.seal())]);
  }
  return result;
}

/** The nodes whose `value` is text a prompt receives: a literal, a constraint, a skill, a tag. */
const PROMPT_TEXT_KINDS: ReadonlySet<string> = new Set([
  'StringLiteral',
  'StringConstraint',
  'StringSkill',
  'StringTag',
]);

/** The written texts held to the secrets rules (ADR-066 Q1). */
const SECRET_SCANNED_KINDS: ReadonlySet<string> = new Set([
  'StringLiteral',
  'TemplateElement',
  'StringConstraint',
  'StringSkill',
  'StringTag',
]);

/** The length of every text under `node`, as folded. */
function textLength(node: unknown): number {
  if (typeof node !== 'object' || node === null) return 0;
  if (Array.isArray(node)) {
    let size = 0;
    for (const item of node) size += textLength(item);
    return size;
  }
  const record = node as { readonly kind?: unknown; readonly value?: unknown };
  if (
    typeof record.kind === 'string' &&
    PROMPT_TEXT_KINDS.has(record.kind) &&
    typeof record.value === 'string'
  ) {
    return record.value.length;
  }
  let size = 0;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'span') continue;
    size += textLength(value);
  }
  return size;
}

/**
 * `program` with every unread `const … from` given its own reference as a
 * stand-in text — for the analyzer's own walk only, once its refusal is
 * reported.
 */
function withStandInTexts(program: AST.Program): AST.Program {
  const fill = (decl: AST.ConstDeclaration): AST.ConstDeclaration =>
    decl.value !== null || decl.source === null
      ? decl
      : { ...decl, value: decl.source.specifier };
  const members = (list: readonly AST.PersonaMember[]) =>
    list.map((m) => (m.kind === 'ConstDeclaration' ? fill(m) : m));
  const statement = (node: AST.Statement): AST.Statement => {
    switch (node.kind) {
      case 'ConstDeclaration':
        return fill(node as AST.ConstDeclaration);
      case 'ExportDeclaration': {
        const decl = node as AST.ExportDeclaration;
        return decl.declaration === null
          ? decl
          : { ...decl, declaration: statement(decl.declaration) };
      }
      case 'ModuleDeclaration': {
        const decl = node as AST.ModuleDeclaration;
        return { ...decl, body: decl.body.map(statement) };
      }
      case 'PersonaDeclaration': {
        const decl = node as AST.PersonaDeclaration;
        return {
          ...decl,
          body: { ...decl.body, members: members(decl.body.members) },
        };
      }
      default:
        return node;
    }
  };
  // Stand-in texts the analysis invents for itself: never marked (ADR-080 C3).
  return derivedProgram(program, program.statements.map(statement), {
    covered: false,
  });
}

/** The parameters a folded property reads, as written, each once. */
function paramsReadBy(
  property: AST.PropertyDeclaration
): AST.ParamDeclaration[] {
  const trace =
    property.initializer === null
      ? undefined
      : namedValueTrace(property.initializer);
  const out: AST.ParamDeclaration[] = [];
  for (const use of trace?.uses ?? []) {
    const param = paramOfUse(use);
    if (param !== null && !out.includes(param)) out.push(param);
  }
  return out;
}

/**
 * A value that satisfies a precondition, as a fix writes it — the bound
 * itself where the operator admits it — or null when none is obvious.
 */
function preconditionExample(
  precondition: ComparisonConstraint
): string | null {
  if (
    precondition.op !== '==' &&
    precondition.op !== '<=' &&
    precondition.op !== '>='
  ) {
    return null;
  }
  const value = precondition.value;
  if (typeof value !== 'string') return String(value);
  return COMPARABLE_SETTINGS[precondition.field]?.kind === 'word'
    ? value
    : JSON.stringify(value);
}

/** True when a folded property read a persona parameter (ADR-043). */
function readsParam(property: AST.PropertyDeclaration): boolean {
  return paramsReadBy(property).length > 0;
}

/** Every enum a program declares, modules and exports included. */
function collectEnums(
  statements: readonly AST.Statement[]
): Set<AST.EnumDeclaration> {
  const out = new Set<AST.EnumDeclaration>();
  const walk = (list: readonly AST.Statement[]): void => {
    for (const statement of list) {
      if (statement.kind === 'EnumDeclaration') out.add(statement);
      else if (statement.kind === 'ModuleDeclaration') walk(statement.body);
      else if (
        statement.kind === 'ExportDeclaration' &&
        statement.declaration !== null
      ) {
        walk([statement.declaration]);
      }
    }
  };
  walk(statements);
  return out;
}

/** Personas a program exports — `export persona` or `pub persona`. */
function collectExportedPersonas(
  statements: readonly AST.Statement[]
): Set<AST.PersonaDeclaration> {
  const out = new Set<AST.PersonaDeclaration>();
  const walk = (list: readonly AST.Statement[], exported: boolean): void => {
    for (const statement of list) {
      if (statement.kind === 'PersonaDeclaration') {
        if (
          exported ||
          (statement.modifiers ?? []).some((entry) => entry.type === 'pub')
        ) {
          out.add(statement);
        }
      } else if (statement.kind === 'ModuleDeclaration') {
        walk(statement.body, false);
      } else if (
        statement.kind === 'ExportDeclaration' &&
        statement.declaration !== null
      ) {
        walk([statement.declaration], true);
      }
    }
  };
  walk(statements, false);
  return out;
}

/** A type as source, for a message; its kind when it has no source. */
function typeNodeSource(type: AST.TypeNode): string {
  return type.kind === 'TypeReference'
    ? type.typeName.parts.map((part) => part.name).join('::')
    : type.kind;
}

function spanKeyOf(span: Span): string {
  return `${span.start.offset}:${span.end.offset}`;
}
