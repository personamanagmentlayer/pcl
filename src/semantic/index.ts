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
  unreadableAppliedKeys,
  isAralDiscriminator,
  isAralSection,
} from './aral-persona';
import {
  checkImplementedInterfaces,
  describeCapabilityProblem,
  effectiveProperty,
  effectiveProviders,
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
  desugarCapabilities,
  lookupsFromProgram,
  type FnProblem,
} from '../compose/capability-desugar';
import {
  implementationKey,
  type CapabilityLookups,
} from '../compose/capability-identity';
import { hookPayloadMismatch, hookPayloadSignature } from '../compose/hooks';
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
import { readMergeArguments } from '../compose/merge-arguments';
import {
  approvalProblemCode,
  approvalStepProblems,
  describeDecider,
  ownApproval,
} from '../compose/approval';
import {
  DECIDER_ONLY_FIX,
  deciderOnlyViolations,
  selfDesignation,
  sharedModel,
} from '../compose/approval-decider';
import {
  readSessionSettings,
  SHARE_KNOWLEDGE_TOOL,
  wideningOf,
} from '../compose/session-settings';
import {
  findImperativeConstructs,
  isRefusedImperative,
} from './imperative-surface';
import {
  findRefusedForms,
  type RefusedFormKind,
} from '../compose/refused-forms';
import { nearestName } from '../utils/nearest-name';
import { checkPersonaAccess, type GrantedCapability } from './access';
import { accessPolicyFromDeclaration } from '../access/from-ast';
import { kindsGoverned } from '../access/governed';
import { isResourceTypeName, resourceTypeProblem } from '../access/shape';
import type {
  CapabilityImplementationResolver,
  ComparisonOp,
  ErrorCodeType,
  PCLError,
  Result,
  Span,
} from '../types';
import {
  CAPABILITY_IMPLEMENTATION_DIR,
  CAPABILITY_ROUND_LIMITS,
  CAPABILITY_SCALAR_TYPES,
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
  PERSONA_REGENERATE_LIMITS,
  PERSONA_TIERS,
  TONES,
  VERBOSITY_LEVELS,
  SUPPORTED_BACKOFF_STRATEGIES,
  VERIFIER_ID_PATTERN,
  WORKFLOW_ESCALATION_LIMITS,
  WORKFLOW_ITERATION_LIMITS,
  WORKFLOW_RETRY_LIMITS,
  WORKFLOW_STEP_MERGE_MODES,
  WORKFLOW_PROPERTY_NAMES,
  HOOK_ENTITIES,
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
  readonly value: any; // Evaluated value
  readonly valueExpr: AST.Expression; // Original expression
  readonly span: Span;
}

/** A literal value the analyzer can fold at compile time. */
type ConstantValue = number | string | boolean;

/** One end of the admissible interval of a numerically constrained field. */
interface RangeLimit {
  readonly value: number;
  readonly inclusive: boolean;
  readonly text: string;
}

/**
 * Operators the analyzer evaluates at compile time. `matches` is excluded on
 * purpose: evaluating an author-supplied regular expression inside the
 * compiler or the language server would expose them to ReDoS. `in` needs a
 * collection value and is not folded either.
 */
const STATICALLY_VERIFIABLE_OPERATORS: ReadonlySet<ComparisonOp> =
  new Set<ComparisonOp>(['==', '!=', '<', '<=', '>', '>=']);

/**
 * Evaluates `declared <operator> bound`. Returns undefined when the operands
 * cannot be compared, so the caller treats the constraint as unverified.
 */
function evaluateConstraint(
  declared: ConstantValue,
  operator: ComparisonOp,
  bound: ConstantValue
): boolean | undefined {
  if (operator === '==') return declared === bound;
  if (operator === '!=') return declared !== bound;
  if (typeof declared !== 'number' || typeof bound !== 'number') {
    return undefined;
  }
  switch (operator) {
    case '<':
      return declared < bound;
    case '<=':
      return declared <= bound;
    case '>':
      return declared > bound;
    case '>=':
      return declared >= bound;
    default:
      return undefined;
  }
}

function formatConstant(value: ConstantValue): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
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
    readonly members: readonly (PersonaType | TeamType)[],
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
  isAssignableTo(other: Type): boolean {
    return other instanceof NullType || other instanceof AnyType;
  }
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
  team: (name: string, members: (PersonaType | TeamType)[]) =>
    new TeamType(name, members),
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
} as const;

export type SymbolKind = (typeof SymbolKind)[keyof typeof SymbolKind];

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

  constructor(
    public kind: string,
    public parent: Scope | null
  ) {}

  hasLocal(name: string): boolean {
    return this.symbols.has(name);
  }

  lookup(name: string): Symbol | undefined {
    return this.symbols.get(name) || this.parent?.lookup(name);
  }

  define(symbol: Symbol): void {
    this.symbols.set(symbol.name, symbol);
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
    this.currentScope.symbols.set(symbol.name, symbol);
  }

  defineType(name: string, type: Type): void {
    this.currentScope.types.set(name, type);
  }

  lookup(name: string): Symbol | undefined {
    let scope: Scope | null = this.currentScope;
    while (scope) {
      const symbol = scope.symbols.get(name);
      if (symbol) return symbol;
      scope = scope.parent;
    }
    return undefined;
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
function indexAliases(
  statements: readonly AST.Statement[]
): ReadonlyMap<string, AST.TypeDeclaration> {
  const index = new Map<string, AST.TypeDeclaration>();
  for (const statement of statements) {
    const stmt =
      statement.kind === 'ExportDeclaration'
        ? ((statement as AST.ExportDeclaration).declaration ?? statement)
        : statement;
    if (stmt.kind !== 'TypeDeclaration') continue;
    const decl = stmt as AST.TypeDeclaration;
    if (!index.has(decl.id.name)) index.set(decl.id.name, decl);
  }
  return index;
}

function indexPersonas(
  statements: readonly AST.Statement[]
): ReadonlyMap<string, AST.PersonaDeclaration> {
  const index = new Map<string, AST.PersonaDeclaration>();
  for (const statement of statements) {
    // `export persona P` is P, visible (ADR-035): a child must find it as its
    // parent exactly as it finds an unexported one.
    const stmt =
      statement.kind === 'ExportDeclaration'
        ? ((statement as AST.ExportDeclaration).declaration ?? statement)
        : statement;
    if (stmt.kind !== 'PersonaDeclaration') continue;
    const decl = stmt as AST.PersonaDeclaration;
    if (!index.has(decl.id.name)) index.set(decl.id.name, decl);
  }
  return index;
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
 * Persona properties the runtime applies (`Runtime.load`). Blocks — `skills`,
 * `constraints`, `tags` — are members, not properties, and are handled apart.
 */
const PERSONA_RUNTIME_PROPERTIES: ReadonlySet<string> = new Set([
  'intent',
  'tone',
  'depth',
  'verbosity',
  'output_format',
  'outputFormat',
  'temperature',
  'max_tokens',
  'maxTokens',
  'tier',
  'prompt_cache',
  // ADR-013 D4: read by the invocation loop, so it is applied like the rest.
  'max_capability_rounds',
  'maxCapabilityRounds',
  // ADR-016 D1: the seal, enforced by every mutation path of the runtime.
  'lock',
  // ADR-030 D24: one of the two keys of the autonomous mode, read at load.
  'autonomous',
]);

/** The applied spelling of each ADR-020 session setting, as a fix. */
const PERSONA_SESSION_SETTING_FORMS: Readonly<
  Record<'memory' | 'share' | 'cache', string>
> = {
  memory:
    'Write a block: memory { see: session  dedupe: exact } — it reads see, exclude, dedupe, prioritize, compress, threads and store',
  share:
    'Write a block: share { publish: [incidents]  receive: [incidents] } — it reads publish, receive, limit and retain',
  cache: 'Write the call: cache: exact(ttl: 10m) — a ttl from 1s to 24h',
};

/**
 * Tool names of the capabilities a persona grants, inherited ones included —
 * what `approval { }`, `access { }` and hooks name (ADR-040).
 */
function effectiveCapabilityNames(effective: EffectivePersona): string[] {
  return effective.capabilities.map((capability) => capability.tool);
}

/** Persona properties `pcl registry create` publishes as artifact metadata. */
const PERSONA_PUBLISHED_PROPERTIES: ReadonlySet<string> = new Set([
  'name',
  'version',
  'description',
  'author',
  'authorEmail',
  'organization',
  'license',
  'slug',
]);

/**
 * The schema type a capability field declares, or null when a tool schema
 * cannot carry it (ADR-013 D2).
 *
 * A model produces JSON, so the set is what JSON can express and a provider can
 * validate: the scalars, and an array of them. Anything else — a persona type,
 * a function, a map with a non-string key — is refused by name rather than
 * approximated, because a shape that is "mostly" checked is a check that
 * silently does not happen.
 */
function describeCapabilityType(
  type: AST.TypeNode
): { readonly schema: string; readonly items?: string } | null {
  // A literal set — `"draft" | "final"`, `1 | 2`, `true` — is a JSON
  // `enum` / `const`: a schema carries it, and the runtime checks membership.
  const literals = AST.literalValuesOf(type);
  if (literals !== null) return { schema: AST.literalSetSource(literals) };
  if (type.kind !== 'TypeReference') return null;
  const reference = type as AST.TypeReference;
  const name = reference.typeName.parts.map((part) => part.name).join('::');
  const scalars = CAPABILITY_SCALAR_TYPES as readonly string[];

  if (scalars.includes(name)) {
    return { schema: name };
  }

  // A resource type is carried as a string (a number for `Port`) and decided
  // by the persona's access policy before the handler runs (ADR-015 D1). Its
  // own spelling — `Path<read>`, `Resource<K>` — is checked where the field is.
  if (isResourceTypeName(name)) {
    return { schema: name };
  }

  if (name === 'Array') {
    const [item] = reference.typeArguments ?? [];
    if (!item || item.kind !== 'TypeReference') return null;
    const itemName = (item as AST.TypeReference).typeName.parts
      .map((part) => part.name)
      .join('::');
    return scalars.includes(itemName)
      ? { schema: 'Array', items: itemName }
      : null;
  }

  return null;
}

/** A persona's own property declaration under any of `names`, or null. */
function personaProperty(
  decl: AST.PersonaDeclaration,
  names: readonly string[]
): AST.PropertyDeclaration | null {
  for (const member of decl.body.members) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const property = member as AST.PropertyDeclaration;
    if (names.includes(property.name.name)) return property;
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

/** A rule's constraints, normalised: `null` means "does not constrain it". */
interface RouterRuleShape {
  readonly topic: ReadonlySet<string> | null;
  readonly priority: ReadonlySet<string> | null;
  readonly tags: ReadonlySet<string> | null;
}

/**
 * True when every request `b` matches, `a` matches too — so `b` is dead.
 *
 * The three fields read differently, and each reading is the one that is not
 * a trap (ADR-018 D3):
 *
 * - `topic` and `priority` hold **one** value, so a list means *any of*.
 *   `a` subsumes `b` when `a` does not constrain the field at all, or when
 *   every value `b` accepts is one `a` accepts.
 * - `tags` is a **set**, so a list means *all of*. A rule requiring fewer
 *   tags matches more messages, so `a` subsumes `b` when `a`'s required tags
 *   are a subset of `b`'s.
 */
function subsumesRouterRule(a: RouterRuleShape, b: RouterRuleShape): boolean {
  const anyOf = (
    wide: ReadonlySet<string> | null,
    narrow: ReadonlySet<string> | null
  ): boolean => {
    if (wide === null) return true;
    if (narrow === null) return false;
    for (const value of narrow) if (!wide.has(value)) return false;
    return true;
  };

  const allOf = (
    wide: ReadonlySet<string> | null,
    narrow: ReadonlySet<string> | null
  ): boolean => {
    if (wide === null) return true;
    if (narrow === null) return false;
    for (const tag of wide) if (!narrow.has(tag)) return false;
    return true;
  };

  return (
    anyOf(a.topic, b.topic) &&
    anyOf(a.priority, b.priority) &&
    allOf(a.tags, b.tags)
  );
}

export class SemanticAnalyzer {
  /**
   * Router names, so a target can be told from a router before the symbol
   * table says anything else about it — `route: SomeRouter` has its own
   * sentence, because "not a persona or a team" would not explain why.
   */
  private readonly routerNames = new Set<string>();
  /**
   * Router declarations by name, so a `route(R)` step can tell which request
   * fields its router reads (`E_SEMANTIC_054`) without a second lookup path.
   */
  private readonly routerDeclarations = new Map<
    string,
    AST.RouterDeclaration
  >();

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
  private readonly source: string; // Source file path
  private readonly strict: boolean;
  /** What this project implements, for `fn` (ADR-026 D5). Never read twice. */
  private readonly capabilityImplementations?: CapabilityImplementationResolver;
  /** Resolver ids a host promises to register (ADR-015 A17). */
  private readonly hostResolverIds: readonly string[];
  private readonly approvalDefaultWithinMs: number | null | undefined;

  // Fields the persona being collected constrains (`constraints { style == … }`).
  // Such a property is the reference value the analyzer verifies against, so it
  // is read even though the runtime never applies it.
  private constrainedFields: ReadonlySet<string> = new Set();

  /** Names the file's `import`s bind, resolved or not (see checkPropertyTypes). */
  private importedNames: ReadonlySet<string> = new Set();

  /**
   * Persona declarations of the statement list being collected, by name.
   *
   * `extends` must resolve whatever the declaration order in the file is: a
   * forward reference that failed only because of line order would be a rule
   * nobody can predict — the same reason skill fragments are collected in a
   * pass of their own (ADR-009, ADR-010 D3).
   */
  private pendingPersonas: ReadonlyMap<string, AST.PersonaDeclaration> =
    new Map();

  /** Personas already collected in this pass, so a parent is collected once. */
  private readonly collectedPersonas = new WeakSet<AST.PersonaDeclaration>();

  /** Guards the on-demand parent collection against an inheritance cycle. */
  private readonly personasBeingCollected = new Set<string>();

  /** Resolves `import` (ADR-037); absent, every import is refused. */
  private readonly imports?: ImportResolver;
  /**
   * The closures of the files imported, merged: one namespace (ADR-037 D7),
   * so a name means one declaration. Consulted only by `followingLookup`.
   */
  private readonly foreignClosure = new Map<string, Symbol>();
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
   * The `type` aliases of each statement list being collected — the file's,
   * then a module's — innermost last, with the scope each is declared in.
   *
   * An alias may name one declared further down (`type A = B` before
   * `type B = String`): line order is not a rule anyone can predict, so a
   * reference to a name not yet collected collects it first, in its own
   * scope. `aliasesBeingResolved` is the chain of aliases whose bodies are
   * being resolved; meeting one of them again is a cycle (`E_SEMANTIC_107`),
   * which is how resolution terminates instead of recursing.
   */
  private pendingAliases: {
    readonly scope: Scope;
    readonly aliases: ReadonlyMap<string, AST.TypeDeclaration>;
  }[] = [];
  private readonly collectedAliases = new WeakSet<AST.TypeDeclaration>();
  private readonly aliasesBeingResolved: AST.TypeDeclaration[] = [];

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
    this.symbolTable = new SymbolTable();
    this.globalScope = this.symbolTable.getGlobalScope();
    this.currentScope = this.globalScope;
  }

  /**
   * Analyze a program
   */
  analyze(program: AST.Program): Result<AnalysisResult, PCLError[]> {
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

    // First pass: collect declarations
    this.collectDeclarations(desugared);

    // Second pass: resolve types and check
    this.checkProgram(desugared);

    // Third pass: detect circular team references (must be after all teams are checked)
    this.detectAllCircularReferences(desugared);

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
      this.desugarLookups(program)
    );
    for (const problem of problems) this.reportFnProblem(problem);
    this.programLookups = lookupsFromProgram(desugared);
    return desugared;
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
      const symbol = this.foreignDeclarations.has(from)
        ? this.followingLookup(name)
        : this.currentScope.lookup(name);
      const declaration = symbol?.declaration;
      return declaration?.kind === kind ? (declaration as T) : null;
    };
    const foreign = (from: AST.ASTNode): boolean =>
      this.foreignDeclarations.has(from);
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
        const symbol = this.foreignDeclarations.has(from)
          ? this.followingLookup(key)
          : this.currentScope.lookup(key);
        const declaration = symbol?.declaration;
        return declaration?.kind === 'CapabilityDeclaration'
          ? (declaration as AST.CapabilityDeclaration)
          : null;
      },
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
    const symbol = this.foreignDeclarations.has(from)
      ? this.followingLookup(name)
      : this.currentScope.lookup(name);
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
          `Write each argument as \`name: Type\`, with \`?\` for an optional one. Types a shape carries: ${CAPABILITY_SCALAR_TYPES.join(', ')}, or an Array of one of them`
        );
        return;
      }
      case 'type-cycle':
        this.error(
          `"${problem.name}" names type "${problem.alias}", which refers to itself`,
          problem.span,
          ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
          'A shape is a JSON schema of fixed depth, so an alias cycle has no expansion'
        );
        return;
      case 'alias-outside-vocabulary':
        if (problem.generic !== null) {
          this.error(
            `"${problem.name}" names "${problem.alias}", which is ${problem.resolved}: "${problem.generic}" is a generic type, and a tool schema has no type parameters`,
            problem.span,
            ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
            `Declare the shape without parameters — type ${problem.generic}Of = { … } with the concrete field types — and name that in the signature`
          );
          return;
        }
        this.error(
          `"${problem.name}" names "${problem.alias}", which is ${problem.resolved} — a type a tool schema cannot carry`,
          problem.span,
          ErrorCode.SEMANTIC_FN_SIGNATURE_NOT_A_SHAPE,
          `A model produces JSON: a shape carries ${CAPABILITY_SCALAR_TYPES.join(', ')}, an Array of one of them, or a \`type\` resolving to one`
        );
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
          'Keep one file per capability. Choosing between them by a precedence rule would make which code runs depend on a convention nobody reads'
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
            : `Create ${where(problem.key)}. Checking from outside a project finds nothing, which is why a \`.pcl\` that declares a \`fn\` is verified inside its project`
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
      if (refusal.kind === 'variable') {
        this.error(
          `'${refusal.construct}' declares a variable, and ${refusal.reason}`,
          refusal.span,
          ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER,
          refusal.replacement
        );
      } else {
        this.error(
          `'${refusal.construct}' is not part of PCL: ${refusal.reason}`,
          refusal.span,
          ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
          refusal.replacement
        );
      }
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
  private refuseModifiersOn(node: AST.ASTNode): void {
    const body = (node as { body?: { members?: readonly AST.ASTNode[] } }).body;
    for (const member of body?.members ?? []) this.refuseModifiersOn(member);

    if (!('modifiers' in node)) return;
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

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Declaration Collection
  // ─────────────────────────────────────────────────────────────────────────────

  private collectDeclarations(program: AST.Program): void {
    const previous = this.pendingPersonas;
    this.pendingPersonas = indexPersonas(program.statements);
    this.pendingAliases.push({
      scope: this.currentScope,
      aliases: indexAliases(program.statements),
    });
    for (const stmt of program.statements) {
      this.collectStatement(stmt);
    }
    this.pendingAliases.pop();
    this.pendingPersonas = previous;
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
            decl.extends.typeName.parts.map((part) => part.name).join('::'),
            name
          );

    // Collect skills and constraints
    const skills: string[] = [];
    const constraints: string[] = [];
    const exprConstraints: ConstraintExpression[] = [];
    let intent = '';

    // Which fields the constraints talk about, before any property is checked:
    // a constrained property is read by the analyzer even when the runtime
    // ignores it, so it must not be reported as unread.
    const constrained = new Set<string>();
    for (const member of decl.body.members) {
      if (member.kind !== 'ConstraintBlock') continue;
      for (const item of (member as AST.ConstraintBlock).items) {
        if (item.kind === 'ExprConstraint') constrained.add(item.field.name);
      }
    }
    const previousConstrainedFields = this.constrainedFields;
    this.constrainedFields = constrained;

    for (const member of decl.body.members) {
      if (member.kind === 'SkillBlock') {
        for (const item of (member as AST.SkillBlock).items) {
          skills.push(AST.skillItemName(item));
        }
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
              value: null, // Will be evaluated during validation
              valueExpr: item.value,
              span: item.span,
            });
          }
        }
      } else if (member.kind === 'PropertyDeclaration') {
        const prop = member as AST.PropertyDeclaration;
        if (
          prop.name.name === 'intent' &&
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

        this.checkRuntimePersonaProperty(prop);
      }
    }

    this.constrainedFields = previousConstrainedFields;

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
    parentName: string,
    childName: string
  ): PersonaType | undefined {
    const existing = this.currentScope.lookup(parentName);
    if (existing?.type instanceof PersonaType) return existing.type;

    const pending = this.pendingPersonas.get(parentName);
    if (!pending || this.personasBeingCollected.has(parentName)) {
      return undefined;
    }

    this.personasBeingCollected.add(childName);
    try {
      this.collectPersona(pending);
    } finally {
      this.personasBeingCollected.delete(childName);
    }

    const collected = this.currentScope.lookup(parentName);
    return collected?.type instanceof PersonaType ? collected.type : undefined;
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

    switch (name) {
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
      case 'temperature': {
        const temperature =
          value?.kind === 'NumberLiteral'
            ? (value as AST.NumberLiteral).value
            : null;
        if (temperature === null) {
          this.warning(
            `'temperature' is applied only when it is a number literal`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write a literal such as "temperature: 0.2"`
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
      case 'max_tokens':
      case 'maxTokens': {
        const maxTokens =
          value?.kind === 'NumberLiteral'
            ? (value as AST.NumberLiteral).value
            : null;
        if (maxTokens === null) {
          this.warning(
            `'${name}' is applied only when it is an integer literal`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write a literal such as "${name}: 4096"`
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
      case 'output_format':
      case 'outputFormat':
        this.checkEnumProperty(prop, OUTPUT_FORMATS, 'output_format', 'error');
        return;
      case 'intent':
        if (value.kind !== 'StringLiteral') {
          this.warning(
            `'intent' is applied only when it is a string literal`,
            value.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write the intent inline, e.g. intent: "Review a patch for security"`
          );
        }
        return;

      // `provider:` **is** applied since ADR-023: it is the one-source case of
      // `providers { }`, desugared in `effectiveProviders` and executed by the
      // same chain. Only the shape of the value is checked here; whether the
      // host registered that key is a load-time refusal, like every other
      // provider name (ADR-011 D2).
      case 'provider':
        if (providerPropertyName(prop) === null) {
          this.warning(
            `'provider' is applied only when it names a provider`,
            value?.span ?? prop.span,
            ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
            `Write the host's registry key, e.g. "provider: anthropic" or provider: "azure-openai"; for several providers use a providers { } block`
          );
        }
        return;

      // `model:` stays unapplied, and that is a decision rather than a gap: a
      // model id in a file pins a persona to one vendor's catalogue, while
      // `tier` names a model **class** the host maps. ADR-011's tier mapping
      // is the supported spelling.
      case 'model':
        this.warning(
          `'model' is not applied by the runtime: the host maps a model class to a concrete model`,
          prop.span,
          ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
          `Declare the model class instead, e.g. "tier: deep", and map tiers with createRuntime({ tierModels }); to choose the provider, write "provider: anthropic"`
        );
        return;

      // `memory { }`, `share { }` and `cache: exact(…)` are applied (ADR-020),
      // but the parser routes them on the brace or the call: written as a plain
      // value they become a property nothing reads, so the fix names the form.
      case 'memory':
      case 'share':
      case 'cache':
        this.warning(
          `'${name}' is applied only in its ${name === 'cache' ? 'call' : 'block'} form; written as a value, nothing reads it`,
          prop.span,
          ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
          PERSONA_SESSION_SETTING_FORMS[name]
        );
        return;

      default:
        this.checkUnreadPersonaProperty(prop);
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
   * would be silently dropped, as `output_format: ADR` would; any other key is
   * reported as not read (E_SEMANTIC_021).
   */
  private checkPropertyWithoutValue(prop: AST.PropertyDeclaration): void {
    if (this.enumValueMistakenForType(prop) !== null) {
      this.checkEnumValueMistakenForType(prop);
      return;
    }

    const name = prop.name.name;
    if (
      PERSONA_RUNTIME_PROPERTIES.has(name) ||
      PERSONA_PUBLISHED_PROPERTIES.has(name)
    ) {
      this.error(
        `Property '${name}' has a type and no value: nothing is applied`,
        prop.span,
        ErrorCode.SEMANTIC_TYPE_MISMATCH,
        `Write \`${name}: value\`. After a colon, a type declares what the property could hold, and '${name}' is read only from a value`
      );
      return;
    }

    this.checkUnreadPersonaProperty(prop);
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

  /**
   * A persona property nothing reads. The grammar accepts any name, so without
   * this an ARAL-style manifest — `seniority`, `autonomy_profile`, whole
   * governance blocks — compiles green while the runtime applies none of it.
   * A warning rather than an error: a file may legitimately carry fields for a
   * host that reads the AST itself, and `--strict` turns it into a failure.
   */
  private checkUnreadPersonaProperty(prop: AST.PropertyDeclaration): void {
    const name = prop.name.name;
    if (
      PERSONA_RUNTIME_PROPERTIES.has(name) ||
      PERSONA_PUBLISHED_PROPERTIES.has(name) ||
      this.constrainedFields.has(name) ||
      isAralSection(name) ||
      isAralDiscriminator(name)
    ) {
      // An ARAL manifest section is a declaration, not a stray property. It is
      // validated below and summarised once per persona, rather than reported
      // property by property.
      return;
    }

    this.warning(
      `'${name}' is not read by the runtime or published to the registry`,
      prop.span,
      ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
      `The runtime applies intent, tone, depth, verbosity, output_format, temperature, max_tokens, tier and prompt_cache, plus the skills, constraints and tags blocks; the registry publishes name, version, description, author, authorEmail, organization, license and slug. Remove it, or keep it knowingly as documentation`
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

    // Collect members
    const members: (PersonaType | TeamType)[] = [];
    let primary: PersonaType | undefined;

    for (const member of decl.body.members) {
      if (member.kind === 'TeamMembersDeclaration') {
        const membersDecl = member as AST.TeamMembersDeclaration;
        for (const ref of membersDecl.members) {
          const personaName = this.getPersonaRefName(ref);
          const symbol = this.currentScope.lookup(personaName);
          if (
            symbol?.type instanceof PersonaType ||
            symbol?.type instanceof TeamType
          ) {
            members.push(symbol.type);
          }
        }
      } else if (member.kind === 'TeamPrimaryDeclaration') {
        const primaryDecl = member as AST.TeamPrimaryDeclaration;
        const personaName = this.getPersonaRefName(primaryDecl.primary);
        const symbol = this.currentScope.lookup(personaName);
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

  private collectInterface(decl: AST.InterfaceDeclaration): void {
    const name = decl.id.name;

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

  private collectEnum(decl: AST.EnumDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(
        `Duplicate enum declaration: ${name}`,
        decl.span,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
        `Rename one of the two declarations of '${name}'`
      );
      return;
    }

    // Create a union of literal types for the enum
    const memberTypes: Type[] = decl.members.map((member) => {
      if (member.initializer) {
        const initType = this.inferExpressionType(member.initializer);
        if (initType instanceof LiteralType) {
          return initType;
        }
        return new LiteralType(member.name.name, BuiltinTypes.String);
      }
      return new LiteralType(member.name.name, BuiltinTypes.String);
    });

    const type = UnionType.create(memberTypes);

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

    // Also add each enum member
    for (const member of decl.members) {
      const memberName = `${name}.${member.name.name}`;
      let memberType: Type;

      if (member.initializer) {
        memberType = this.inferExpressionType(member.initializer);
      } else {
        memberType = new LiteralType(member.name.name, BuiltinTypes.String);
      }

      this.currentScope.define({
        name: memberName,
        kind: 'variable',
        type: memberType,
        declaration: member,
        span: member.span,
        exported: false,
        mutable: false,
      });
    }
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
          this.currentScope.define({ ...symbol, exported: false });
        }
        continue;
      }
      this.currentScope.define({ ...symbol, exported: false });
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
    const name = decl.id.parts.map((p) => p.name).join('::');

    // Create module scope
    const moduleScope = this.createScope(this.currentScope, name);
    this.moduleScopes.set(decl, moduleScope);
    const savedScope = this.currentScope;
    this.currentScope = moduleScope;

    // Collect module contents. A module's personas inherit within the module:
    // `extends` resolves against the enclosing scope, so the index is the
    // module's own statement list.
    const previousPending = this.pendingPersonas;
    this.pendingPersonas = indexPersonas(decl.body);
    this.pendingAliases.push({
      scope: moduleScope,
      aliases: indexAliases(decl.body),
    });
    for (const stmt of decl.body) {
      this.collectStatement(stmt);
    }
    this.pendingAliases.pop();
    this.pendingPersonas = previousPending;

    this.currentScope = savedScope;

    // Add module symbol
    this.currentScope.define({
      name,
      kind: 'module',
      type: BuiltinTypes.Any, // Module type would be more complex
      declaration: decl,
      span: decl.span,
      exported: false,
      mutable: false,
    });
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
      case 'SkillDeclaration':
        this.checkPropertyTypes((stmt as AST.SkillDeclaration).body.members);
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
        `Module "${decl.id.parts.map((p) => p.name).join('::')}" was not collected before it was checked`
      );
    }
    const savedScope = this.currentScope;
    const savedPending = this.pendingPersonas;
    this.currentScope = scope;
    this.pendingPersonas = indexPersonas(decl.body);
    try {
      for (const stmt of decl.body) this.checkStatement(stmt);
    } finally {
      this.currentScope = savedScope;
      this.pendingPersonas = savedPending;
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

    if (details.length === 0) return;

    const headline =
      carried.length > 0
        ? `${carried.length} ARAL section(s) are carried but not honoured by PCL: ${carried.join(', ')}`
        : 'Every ARAL section this persona declares is honoured by PCL';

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

    // The **effective** fragments: a parent's `requires(...)` is inherited
    // (ADR-010 D4), so an inherited fragment is resolved and conflict-checked
    // exactly like one the persona names itself. Checking only `decl.requires`
    // would let an inherited fragment reach the runtime unanalysed.
    for (const entry of effective.requires) {
      const fragment = entry.reference;
      const name = fragment.typeName.parts.map((part) => part.name).join('::');
      // An inherited `requires(...)` names a skill of its ancestor's file.
      const symbol =
        entry.from === null
          ? this.currentScope.lookup(name)
          : this.followingLookup(name);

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
      // against themselves.
      if (composed.has(name)) continue;
      composed.add(name);

      const declaration = symbol.declaration;
      if (declaration?.kind !== 'SkillDeclaration') continue;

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
              `${existing.from === null ? `'${decl.id.name}' itself` : `'${existing.from}'`} binds it to '${existing.verifier}' and '${name}' binds it to '${binding.verifier.value}'. Rename one contract, or require only one of the two fragments`
            );
          } else if (!existing) {
            bound.set(contract, {
              verifier: binding.verifier.value,
              from: name,
            });
          }
        }
      }
    }

    return bound;
  }

  private checkPersona(decl: AST.PersonaDeclaration): void {
    // What the persona effectively is, resolved once and shared by every check
    // below (ADR-010 D7). The runtime and the four targets call the same
    // function on the same declaration.
    const effective = resolveEffectivePersona(decl, this.inheritanceLookups());
    this.reportInheritanceProblems(decl, effective);

    const bound = this.checkRequiredSkills(decl, effective);
    this.checkInheritedContracts(decl, effective, bound);
    this.checkDeclaredInterfaces(decl, effective, bound);
    this.checkAralManifest(decl);
    this.checkPersonaContract(decl, effective);
    this.checkProviders(decl, effective);
    this.checkCapabilities(decl, effective);
    this.checkAccess(decl, effective);
    this.checkLock(decl, effective);
    this.checkApproval(decl, effective);
    this.checkSessionSettings(decl, effective);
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

    this.checkPropertyTypes(decl.body.members);

    // Validate constraints
    const symbol = this.currentScope.lookup(decl.id.name);
    if (symbol?.type instanceof PersonaType) {
      this.validateConstraints(decl, symbol.type);
    }
  }

  /**
   * `memory { }`, `share { }`, `cache:` — ADR-020.
   *
   * Read by `readSessionSettings`, the one reading the runtime and the targets
   * share. Errors for what cannot be applied, warnings for a declared layer
   * that costs reproducibility or keeps judgements unencrypted, and a refusal
   * for a child that widens what its parent sees or shares (ADR-010 D5).
   */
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
                : m.kind === 'PersonaShareDeclaration'
            )?.span ?? decl.span;
          this.error(
            `Persona "${decl.id.name}" ${widening.message} ("${parentName}")`,
            span,
            widening.kind === 'memory'
              ? ErrorCode.SEMANTIC_MEMORY_NOT_APPLICABLE
              : ErrorCode.SEMANTIC_SHARE_NOT_APPLICABLE,
            'A child sees and shares at most what its parent does: narrow the declaration, or declare the persona without extends'
          );
        }
      }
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
  }

  /**
   * `providers { }` refusals (ADR-011 D1, D3, D5, D7).
   *
   * Every one is decidable from the file, so every one is an error rather than
   * a mode guessed for the author. The one thing this check cannot know is
   * whether the host registered a provider by that name — that is resolved at
   * load, fail-closed, exactly as `tier` and a verifier id already are (D2).
   */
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
        `Persona "${decl.id.name}" declares both route: ${block.route.value.name} and a fusion: routing picks one provider per request, an ensemble calls them all`,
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
      !(PROVIDER_ROUTES as readonly string[]).includes(block.route.value.name)
    ) {
      this.error(
        `Unknown provider route "${block.route.value.name}"`,
        block.route.span,
        ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        `Expected one of: ${PROVIDER_ROUTES.join(', ')}`
      );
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
        value < WORKFLOW_RETRY_LIMITS.min ||
        value > WORKFLOW_RETRY_LIMITS.max
      ) {
        this.error(
          `Invalid retries: ${value}`,
          block.retries.span,
          ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
          `Expected an integer between ${WORKFLOW_RETRY_LIMITS.min} and ${WORKFLOW_RETRY_LIMITS.max}, so the worst-case call count of a send stays readable`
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

      const described = describeCapabilityType(field.type);
      if (described === null) {
        this.error(
          `Capability "${capability}" field "${field.name.name}" has a type a tool schema cannot carry`,
          field.span,
          ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
          `Expected ${CAPABILITY_SCALAR_TYPES.join(', ')}, an Array of one of them, or a set of literals ("fast" | "deep") — a model produces JSON, and a type that cannot be expressed as a schema cannot be validated`
        );
        continue;
      }

      // A resource type governs an **argument** (ADR-015 D1): it is what the
      // access policy decides before the handler runs. In a result it would
      // decide nothing, so it is refused rather than read as a String.
      if (isResourceTypeName(described.schema)) {
        if (role === 'output') {
          this.error(
            `Capability "${capability}" result field "${field.name.name}" is typed ${described.schema}`,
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
    const publishes =
      (readSessionSettings(effective.members.map((entry) => entry.member)).share
        ?.publish.length ?? 0) > 0;

    if (granted.length === 0 && !publishes) {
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
    // A `default within` that was written and refused (`094`) is the one
    // diagnostic for it: "no timeout anywhere" would deny what the author wrote.
    const defaultWritten = decl.body.members.some(
      (member) =>
        member.kind === 'PersonaApprovalDeclaration' &&
        member.defaultWithin !== null
    );

    const granted = effectiveCapabilityNames(effective);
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
    for (const persona of this.personasInScope()) {
      if (persona === decl) continue;
      const theirs = resolveEffectivePersona(
        persona,
        this.inheritanceLookups()
      );
      if (!theirs.ancestry.includes(decl.id.name)) continue;
      descendants.push(
        ...this.grantedCapabilities(theirs).map((entry) => entry.decl)
      );
      if ((theirs.access?.subjects.length ?? 0) > 0) descendantSubject = true;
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

  /** Every persona declaration visible from the current scope. */
  private personasInScope(): AST.PersonaDeclaration[] {
    const found: AST.PersonaDeclaration[] = [];
    for (
      let scope: Scope | null = this.currentScope;
      scope !== null;
      scope = scope.parent
    ) {
      for (const symbol of scope.symbols.values()) {
        if (
          symbol.kind === 'persona' &&
          symbol.declaration?.kind === 'PersonaDeclaration' &&
          !found.includes(symbol.declaration as AST.PersonaDeclaration)
        ) {
          found.push(symbol.declaration as AST.PersonaDeclaration);
        }
      }
    }
    return found;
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
    const symbol =
      from && this.foreignDeclarations.has(from)
        ? this.followingLookup(name)
        : this.currentScope.lookup(name);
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
        case 'unknown-parent':
          this.error(
            `Unknown parent persona: ${problem.parent}`,
            problem.span,
            ErrorCode.SEMANTIC_UNKNOWN_PARENT_PERSONA,
            `'${decl.id.name}' extends a persona that is not declared. Declare persona ${problem.parent} { … } in this file or module, or remove the extends clause`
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
            : `Add the contract, e.g. verify { ${name}: "output.no-secrets" }, or drop the arrow to keep the sentence as guidance`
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
      `Bind a constraint a verifier can decide with an arrow, e.g. "no credential in the answer" -> ${[...contracts.keys()][0] ?? 'secrets'}. Leave the rest unbound: they are guidance to the model, and the system prompt says so`
    );
  }

  private validateConstraints(
    decl: AST.PersonaDeclaration,
    personaType: PersonaType
  ): void {
    const numericBounds: { constraint: ConstraintExpression; bound: number }[] =
      [];

    for (const constraint of personaType.exprConstraints) {
      // 1. Validate field exists and get its type
      const fieldType = this.getConstraintFieldType(
        constraint.field,
        personaType,
        decl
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

      // 4. Verify the constraint against the declared value when decidable
      const bound = STATICALLY_VERIFIABLE_OPERATORS.has(constraint.operator)
        ? this.evaluateConstantValue(constraint.valueExpr)
        : undefined;

      if (typeof bound === 'number') {
        numericBounds.push({ constraint, bound });
      }

      const declared = this.getConstantFieldValue(constraint.field, decl);
      const holds =
        bound === undefined || declared === undefined
          ? undefined
          : evaluateConstraint(declared, constraint.operator, bound);

      const rule = `${constraint.field} ${constraint.operator} ${
        bound === undefined ? '<expression>' : formatConstant(bound)
      }`;

      if (holds === false) {
        this.error(
          `Constraint '${rule}' is violated: '${constraint.field}' is declared as ${formatConstant(declared!)}`,
          constraint.span,
          ErrorCode.SEMANTIC_CONSTRAINT_VIOLATION,
          `Change '${constraint.field}' to a value that satisfies the constraint, or relax the constraint`
        );
      } else if (holds === undefined) {
        this.warning(
          `Constraint '${rule}' cannot be verified at compile time and is not enforced at runtime`,
          constraint.span,
          ErrorCode.SEMANTIC_CONSTRAINT_NOT_ENFORCED,
          `Give '${constraint.field}' a literal value and compare it with a literal (==, !=, <, <=, >, >=) so the compiler can verify it, or write the rule as a string constraint if it is guidance for the model`
        );
      }
    }

    this.detectContradictoryConstraints(numericBounds);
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

  /** Literal value of a persona property, or undefined when not a literal. */
  private getConstantFieldValue(
    fieldName: string,
    decl: AST.PersonaDeclaration
  ): ConstantValue | undefined {
    for (const member of decl.body.members) {
      if (member.kind === 'PropertyDeclaration') {
        const prop = member as AST.PropertyDeclaration;
        if (prop.name.name === fieldName) {
          return prop.initializer
            ? this.evaluateConstantValue(prop.initializer)
            : undefined;
        }
      }
    }
    return undefined;
  }

  /** Folds literal expressions; returns undefined for anything dynamic. */
  private evaluateConstantValue(
    expr: AST.Expression
  ): ConstantValue | undefined {
    switch (expr.kind) {
      case 'NumberLiteral':
        return (expr as AST.NumberLiteral).value;
      case 'StringLiteral':
        return (expr as AST.StringLiteral).value;
      case 'BooleanLiteral':
        return (expr as AST.BooleanLiteral).value;
      case 'ParenthesizedExpression':
        return this.evaluateConstantValue(
          (expr as AST.ParenthesizedExpression).expression
        );
      case 'UnaryExpression': {
        const unary = expr as AST.UnaryExpression;
        const operator: string = unary.operator;
        const argument = this.evaluateConstantValue(unary.argument);
        if (typeof argument === 'number' && operator === '-') return -argument;
        if (typeof argument === 'number' && operator === '+') return argument;
        if (typeof argument === 'boolean' && operator === '!') return !argument;
        return undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * Get the type of a constraint field from the persona
   */
  private getConstraintFieldType(
    fieldName: string,
    personaType: PersonaType,
    decl: AST.PersonaDeclaration
  ): Type | null {
    // Check if field exists as a property in the declaration
    for (const member of decl.body.members) {
      if (member.kind === 'PropertyDeclaration') {
        const prop = member as AST.PropertyDeclaration;
        if (prop.name.name === fieldName) {
          // Get the type of the property
          if (prop.type) {
            return this.resolveTypeNode(prop.type);
          }
          // If no type annotation, try to infer from initializer
          if (prop.initializer) {
            return this.checkExpression(prop.initializer);
          }
          return BuiltinTypes.Any;
        }
      }
    }

    // Field not found
    return null;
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
    this.routerNames.add(name);
    this.routerDeclarations.set(name, decl);
    this.currentScope.define({
      name,
      type: BuiltinTypes.Any,
      kind: 'variable',
      declaration: decl,
      span: decl.id.span,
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

      if (this.routerNames.has(target)) {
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

      if (
        !(symbol.type instanceof PersonaType) &&
        !(symbol.type instanceof TeamType)
      ) {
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

      if (rule.route === null) {
        this.error(
          `Rule ${index + 1} of router "${name}" names no target`,
          rule.span,
          ErrorCode.SEMANTIC_ROUTER_MALFORMED,
          'Add route: <Persona>'
        );
      }

      if (rule.predicates.length === 0) {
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

  /** A rule's predicates, validated and normalised for the subsumption test. */
  private routerRuleShape(
    router: string,
    index: number,
    rule: AST.RouterRule
  ): RouterRuleShape | null {
    const shape: {
      topic: Set<string> | null;
      priority: Set<string> | null;
      tags: Set<string> | null;
    } = { topic: null, priority: null, tags: null };
    let usable = true;

    for (const predicate of rule.predicates) {
      const field = predicate.field.name;
      const values = predicate.values.map((v) => v.value);

      if (values.length === 0) {
        this.error(
          `Rule ${index + 1} of router "${router}" constrains "${field}" with no value`,
          predicate.span,
          ErrorCode.SEMANTIC_ROUTER_MALFORMED,
          'A predicate with an empty list matches nothing: give it a value or remove it'
        );
        usable = false;
        continue;
      }

      switch (field) {
        case 'topic':
          // Matched case-insensitively, as `resolveDelegate` already matches
          // an incoming topic: two spellings of one subject are one subject.
          shape.topic = new Set(values.map((v) => v.toLowerCase()));
          break;

        case 'tags':
          shape.tags = new Set(values);
          break;

        case 'priority': {
          const unknown = values.filter(
            (v) => !(MESSAGE_PRIORITIES as readonly string[]).includes(v)
          );
          if (unknown.length > 0) {
            this.error(
              `"${unknown[0]}" is not a priority`,
              predicate.span,
              ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
              `The vocabulary is ${MESSAGE_PRIORITIES.join(', ')}`
            );
            usable = false;
            break;
          }
          shape.priority = new Set(values);
          break;
        }

        default:
          this.error(
            `"${field}" is not a routing field`,
            predicate.field.span,
            ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
            'A rule may constrain topic, tags or priority — the fields a request carries and something fills (ADR-018 D2)'
          );
          usable = false;
      }
    }

    return usable ? shape : null;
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
          if (!persona) {
            this.error(
              `Unknown persona: ${personaName}`,
              ref.span,
              ErrorCode.TYPE_UNKNOWN,
              `Define the persona '${personaName}' before using it in the team, or check for typos`,
              { kind: 'unknown-persona', name: personaName }
            );
          } else if (
            !(persona.type instanceof PersonaType) &&
            !(persona.type instanceof TeamType)
          ) {
            this.error(
              `${personaName} is not a persona or team`,
              ref.span,
              ErrorCode.TYPE_MISMATCH,
              `Only personas and teams can be team members`
            );
          }
        }
      } else if (member.kind === 'TeamPrimaryDeclaration') {
        const primaryRef = (member as AST.TeamPrimaryDeclaration).primary;
        const personaName = this.getPersonaRefName(primaryRef);
        const persona = this.currentScope.lookup(personaName);
        if (!persona) {
          this.error(
            `Unknown persona: ${personaName}`,
            primaryRef.span,
            ErrorCode.TYPE_UNKNOWN,
            `Define the persona '${personaName}' before setting it as primary`,
            { kind: 'unknown-persona', name: personaName }
          );
        } else if (
          !teamSymbol.type.members.some((m) => m.name === personaName)
        ) {
          const availableMembers = memberList.join(', ');
          this.error(
            `Primary persona ${personaName} is not a team member`,
            primaryRef.span,
            ErrorCode.SEMANTIC_INVALID_PRIMARY,
            `Add '${personaName}' to the members list, or choose from available members: ${availableMembers}`
          );
        }
      } else if (member.kind === 'TeamMergeDeclaration') {
        mergeDecl = member as AST.TeamMergeDeclaration;
        this.validateTeamMerge(mergeDecl);
      } else if (member.kind === 'TeamWeightsDeclaration') {
        weightsDecls.push(member as AST.TeamWeightsDeclaration);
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
      } else if (member.kind === 'PropertyDeclaration') {
        this.checkUnreadTeamProperty(member as AST.PropertyDeclaration);
      }
    }
    this.checkPropertyTypes(decl.body.members);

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
    this.validateTeamWeights(weightsDecls, mergeDecl, memberList, decl);

    // Note: Circular reference detection is done in a separate pass
    // after all teams are collected (see detectAllCircularReferences)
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
    for (const extra of [...topics.slice(1), ...timeouts.slice(1)]) {
      this.error(
        `A team declares ${extra.kind === 'TeamTopicDeclaration' ? 'topic' : 'timeout'} twice`,
        extra.span,
        ErrorCode.SEMANTIC_DUPLICATE_MEMBER,
        'Keep the one you meant: a second declaration would silently replace the first'
      );
    }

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

    // The vocabulary is lower-case. `Debate` is the single most likely
    // mistake, so name the fix rather than only the list.
    const lowered = given.toLowerCase();
    const suggestion = (MERGE_MODES as readonly string[]).includes(lowered)
      ? `Write "merge: ${lowered}" — merge modes are lower-case`
      : `Write one of: ${MERGE_MODES.join(', ')}`;

    this.error(
      `Unknown merge mode '${given}'`,
      decl.mode.span,
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      suggestion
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
        `Write one of: ${MERGE_MODES.join(', ')}`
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
   * A team property nothing reads.
   *
   * The team loader handles **no** `PropertyDeclaration` at all: a body of
   * `personas:`, `coordinator:`, `mergeMode:`, `weights:` and `config:`
   * compiled clean, emitted `{"id": "CODE_REVIEW_TEAM"}` and produced a team
   * with no members — six declarations, zero diagnostics. That is the exact
   * shape the v1.0.0 documentation taught, so the silence was not theoretical.
   *
   * A warning rather than an error, like its persona counterpart: a file may
   * legitimately carry fields for a host that reads the AST itself, and
   * `--strict` turns it into a failure. The message names the spelling that
   * works, because every one of those five keys *has* one.
   */
  private checkUnreadTeamProperty(prop: AST.PropertyDeclaration): void {
    const name = prop.name.name;

    /** The near-miss spellings, and what to write instead. */
    const instead: Readonly<Record<string, string>> = {
      personas: 'members: [A, B]',
      member: 'members: [A, B]',
      coordinator: 'primary: A',
      lead: 'primary: A',
      mergeMode: 'merge: debate',
      merge_mode: 'merge: debate',
      strategy: 'merge: debate',
      weights: 'a weights { A: 0.6  B: 0.4 } block',
      conflictOrder: 'conflict: A > B',
      delegates: 'a delegate { subject: Member } block',
      rounds: 'nothing — a debate has no declarable round count',
      config: 'the keys themselves, at the top level of the team body',
    };

    const fix = instead[name];
    this.warning(
      `'${name}' is not read by the runtime on a team`,
      prop.span,
      ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED,
      fix
        ? `Write ${fix}`
        : 'A team reads members, primary, merge, weights { }, quorum, conflict, delegate { }, topic and timeout. Remove it, or keep it knowingly as documentation'
    );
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

  /**
   * Phase 1.0A: Detect circular team references (team-in-team cycles)
   */
  private detectCircularTeamReferences(
    teamName: string,
    visited: Set<string>,
    span: Span
  ): boolean {
    if (visited.has(teamName)) {
      this.error(
        `Circular team reference detected: ${Array.from(visited).join(' -> ')} -> ${teamName}`,
        span,
        ErrorCode.SEMANTIC_CIRCULAR_REFERENCE,
        'A team cannot contain itself, directly or through another team'
      );
      return true;
    }

    visited.add(teamName);
    const teamSymbol = this.currentScope.lookup(teamName);

    if (!teamSymbol || !(teamSymbol.type instanceof TeamType)) {
      visited.delete(teamName);
      return false;
    }

    // Get the AST declaration to check all member names (including forward references)
    const teamDecl = teamSymbol.declaration as AST.TeamDeclaration | undefined;
    if (!teamDecl) {
      visited.delete(teamName);
      return false;
    }

    // Check if any team members are themselves teams
    for (const member of teamDecl.body.members) {
      if (member.kind === 'TeamMembersDeclaration') {
        const membersDecl = member as AST.TeamMembersDeclaration;
        for (const ref of membersDecl.members) {
          const memberName = this.getPersonaRefName(ref);
          const memberSymbol = this.currentScope.lookup(memberName);

          // Only check if the member is a team (not a persona)
          if (memberSymbol?.type instanceof TeamType) {
            if (this.detectCircularTeamReferences(memberName, visited, span)) {
              return true;
            }
          }
        }
      }
    }

    visited.delete(teamName); // Backtrack for other paths
    return false;
  }

  /**
   * Phase 1.0A: Detect circular references in all teams (separate pass)
   */
  private detectAllCircularReferences(program: AST.Program): void {
    for (const stmt of program.statements) {
      if (stmt.kind === 'TeamDeclaration') {
        const teamDecl = stmt as AST.TeamDeclaration;
        this.detectCircularTeamReferences(
          teamDecl.id.name,
          new Set(),
          teamDecl.span
        );
      }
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
          this.checkRetryPolicy(member);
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
        case 'PropertyDeclaration':
          this.checkWorkflowProperty(decl, member);
          break;
      }
    }

    if (request) this.checkRequestConsumers(decl, request);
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
    try {
      if (steps) {
        this.checkWorkflowExpression(steps.steps);
      }
    } finally {
      this.currentWorkflowGates = null;
      this.currentWorkflow = null;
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
          this.error(
            `"${value.value}" is not a priority`,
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
      const declaration = this.routerDeclarations.get(router);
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
        `A level is load-bearing (ADR-030): add what is missing, or lower the level if ${risk.level} overstates what the persona does`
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

  /** The personas a team's members are, teams of teams flattened. */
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
        const router = this.routerDeclarations.get(expr.router.name);
        for (const rule of router?.rules ?? []) {
          if (rule.route) names.push(this.getPersonaRefName(rule.route));
        }
        if (router?.fallback) {
          names.push(this.getPersonaRefName(router.fallback));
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
    if (WORKFLOW_PROPERTY_NAMES.includes(name)) return;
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

  private checkRetryPolicy(decl: AST.WorkflowRetryDeclaration): void {
    const count =
      decl.config.kind === 'NumberLiteral' ? decl.config : decl.config.count;
    const { min, max } = WORKFLOW_RETRY_LIMITS;

    if (
      !Number.isInteger(count.value) ||
      count.value < min ||
      count.value > max
    ) {
      this.error(
        `Invalid retry count ${count.raw}: expected an integer between ${min} and ${max}`,
        count.span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        `Retries repeat failed model calls; use a small number such as "retry: 2"`
      );
    }

    if (decl.config.kind !== 'RetryConfigNode') return;
    const config = decl.config;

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
    inputType: Type = BuiltinTypes.Any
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
            report(
              `'${name}' is not available in a ${position} condition`,
              node.span,
              `Only ${allowed.map((a) => `'${a}'`).join(', ')} can be referenced here`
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
    if (!reported) this.typeRuntimeCondition(expr, allowed, inputType);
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
    inputType: Type
  ): void {
    const scope = this.createScope(null, 'condition');
    for (const name of allowed) {
      scope.define({
        name,
        kind: SymbolKind.Parameter,
        type:
          name === 'input'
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
    try {
      this.inferExpressionType(expr);
    } finally {
      this.currentScope = previous;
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
          // Check if count is a literal 0
          if (
            loop.count.kind === 'NumberLiteral' &&
            (loop.count as AST.NumberLiteral).value === 0
          ) {
            this.warning(
              'Unreachable code: loop will never execute (count is 0)',
              loop.body.span,
              ErrorCode.SEMANTIC_UNREACHABLE_CODE,
              `Remove the loop or change count to a positive number`
            );
          } else if (!this.isValidIterationCount(loop.count.value)) {
            // The runtime caps every loop at the shared maximum; a larger
            // count would be truncated silently.
            this.error(
              `Invalid loop count ${loop.count.raw}: expected an integer between ${WORKFLOW_ITERATION_LIMITS.min} and ${WORKFLOW_ITERATION_LIMITS.max}`,
              loop.count.span,
              ErrorCode.SEMANTIC_INVALID_ITERATION_BOUND,
              `Use a whole number of iterations no greater than ${WORKFLOW_ITERATION_LIMITS.max}, or split the work into several workflows`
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
          this.checkRuntimeCondition(loop.iterable, ['input', 'result'], 'for');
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
    if (this.routerNames.has(name)) return;

    const type = this.currentScope.lookup(name)?.type;
    const what =
      type instanceof PersonaType
        ? 'a persona'
        : type instanceof TeamType
          ? 'a team'
          : null;
    this.error(
      `route(${name}): "${name}" is not a declared router.` +
        (what
          ? ` "${name}" is ${what} — write it directly as a step; route() takes a router.`
          : ''),
      expr.router.span,
      ErrorCode.SEMANTIC_ROUTE_UNKNOWN_ROUTER,
      what
        ? `Replace route(${name}) with ${name}`
        : `Declare router ${name} { rules: [ … ] fallback: … }, or write the target directly`
    );
  }

  /**
   * Checks a persona reference used as a workflow step. A qualified reference
   * whose joined name is unknown and whose first segment is a step is the
   * composition `A :: B` between bare names (same rule as the runtime, see
   * `qualifiedCompositionParts`): every segment is then a composed step.
   */
  private checkNamedStep(
    expr: AST.WorkflowPersonaRef,
    allowWorkflow: boolean
  ): void {
    const ref = expr.ref;
    if (ref.ref.type === 'qualified') {
      const parts = ref.ref.path.parts.map((part) => part.name);
      const isStep = (name: string) => {
        const type = this.currentScope.lookup(name)?.type;
        return (
          type instanceof PersonaType ||
          type instanceof TeamType ||
          type instanceof WorkflowType
        );
      };
      if (parts.length > 1 && !isStep(parts.join('::')) && isStep(parts[0])) {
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
    }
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

      case 'NullLiteral':
        return BuiltinTypes.Any;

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
    const isLiteralExpression = (node: AST.Expression) =>
      node.kind === 'StringLiteral' ||
      node.kind === 'NumberLiteral' ||
      node.kind === 'BooleanLiteral';
    const isLiteralSet = (type: Type) =>
      type instanceof LiteralType ||
      (type instanceof UnionType &&
        type.members.every((member) => member instanceof LiteralType));

    for (const [value, valueNode, literal, literalNode] of [
      [leftType, expr.left, rightType, expr.right],
      [rightType, expr.right, leftType, expr.left],
    ] as const) {
      if (isLiteralExpression(valueNode) || !isLiteralExpression(literalNode)) {
        continue;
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
        this.checkLiteralComparison(expr, leftType, rightType);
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

  private inferMemberExpression(expr: AST.MemberExpression): Type {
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

      case 'TupleType':
        return new TupleType(
          (node as AST.TupleType).elements.map((e) => this.resolveTypeNode(e))
        );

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

      case 'LiteralType': {
        const lit = node as AST.LiteralType;
        if (lit.literal.kind === 'StringLiteral') {
          return new LiteralType(lit.literal.value, BuiltinTypes.String);
        } else if (lit.literal.kind === 'NumberLiteral') {
          return new LiteralType(lit.literal.value, BuiltinTypes.Int);
        } else if (lit.literal.kind === 'BooleanLiteral') {
          return new LiteralType(lit.literal.value, BuiltinTypes.Bool);
        }
        return BuiltinTypes.Any;
      }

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
      this.currentScope.lookup(name) ?? this.collectPendingAlias(name, ref);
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
        'Use String, Int, Float, Bool, Array<T>, a union, an object shape, or a type declared in this file. Map, Set, Tuple, Option and Result are reserved words, not types',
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
    for (let i = this.pendingAliases.length - 1; i >= 0; i--) {
      const { scope, aliases } = this.pendingAliases[i]!;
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
   * `Box<String>` for `type Box<T> = { value: T }`: checks the arity and each
   * argument against its parameter's constraint, then substitutes. Omitted
   * trailing arguments take their defaults.
   */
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
    const fullMessage = this.withSuggestion(message, suggestion);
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

  private warning(
    message: string,
    span: Span | undefined,
    code: ErrorCodeType,
    suggestion?: string
  ): void {
    const fullMessage = this.withSuggestion(message, suggestion);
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
  const analyzer = new SemanticAnalyzer(options);
  return analyzer.analyze(program);
}
