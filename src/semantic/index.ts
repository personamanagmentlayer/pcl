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
  extractAralEnforcement,
  unreadableAppliedKeys,
  isAralDiscriminator,
  isAralSection,
} from './aral-persona';
import {
  checkImplementedInterfaces,
  effectiveProperty,
  effectiveProviders,
  isEnsemble,
  providerPropertyName,
  resolveEffectivePersona,
  unboundInheritedContracts,
  type EffectivePersona,
} from '../compose/persona-inheritance';
import type {
  ComparisonOp,
  ErrorCodeType,
  PCLError,
  Result,
  Span,
} from '../types';
import {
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
/** Built-in functions available in runtime conditions. */
const RUNTIME_CONDITION_FUNCTIONS: ReadonlySet<string> = new Set([
  'length',
  'isEmpty',
  'isNull',
  'isDefined',
]);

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
  | 'generic'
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
    return other instanceof LiteralType && other.value === this.value;
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (this.equals(other)) return true;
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
 * Generic type: Container<T>
 */
export class GenericType implements Type {
  readonly kind = 'generic' as const;

  constructor(
    readonly base: Type,
    readonly typeArguments: readonly Type[]
  ) {}

  toString(): string {
    return `${this.base.toString()}<${this.typeArguments.map((a) => a.toString()).join(', ')}>`;
  }

  equals(other: Type): boolean {
    if (!(other instanceof GenericType)) return false;
    if (!this.base.equals(other.base)) return false;
    if (this.typeArguments.length !== other.typeArguments.length) return false;
    return this.typeArguments.every((a, i) => a.equals(other.typeArguments[i]));
  }

  isAssignableTo(other: Type): boolean {
    if (other instanceof AnyType) return true;
    if (other instanceof GenericType) {
      if (!this.base.equals(other.base)) return false;
      // Invariant type arguments for now
      return this.typeArguments.every((a, i) =>
        a.equals(other.typeArguments[i])
      );
    }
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
    readonly methods: Map<string, FunctionType>,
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

  getMethod(name: string): FunctionType | undefined {
    const method = this.methods.get(name);
    if (method) return method;
    return this.parent?.getMethod(name);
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
  generic: (base: Type, args: Type[]) => new GenericType(base, args),
  persona: (
    name: string,
    intent: string,
    skills: string[],
    constraints: string[],
    exprConstraints: ConstraintExpression[] = [],
    methods: Map<string, FunctionType> = new Map()
  ) =>
    new PersonaType(
      name,
      intent,
      skills,
      constraints,
      exprConstraints,
      methods
    ),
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
  readonly visibility?: 'pub' | 'priv'; // Public or private visibility
  readonly module?: string; // Module path where symbol is defined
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
  modulePath?: string; // Path to the module being analyzed
}

export interface AnalysisResult {
  symbols: SymbolTable;
  errors: PCLError[];
  warnings: PCLError[];
}

/**
 * Module information for tracking imports, exports, and dependencies
 */
export interface ModuleInfo {
  path: string; // Module file path
  exports: Map<string, Symbol>; // Exported symbols
  imports: Map<string, Symbol>; // Imported symbols
  dependencies: Set<string>; // Imported module paths
}

/**
 * Type narrowing context for control flow analysis
 */
export interface NarrowingContext {
  // Map of variable names to their narrowed types in current context
  narrowedTypes: Map<string, Type>;
  // Parent context for nested scopes
  parent: NarrowingContext | null;
}

/**
 * Semantic Analyzer
 *
 * Performs:
 * - Symbol table building
 * - Type checking
 * - Reference resolution
 * - Scope management
 * - Type narrowing and control flow analysis
 */
/** Plain `key: value` entries of an object literal, keyed by name. */
/**
 * Persona declarations of one statement list, by name, for `extends` resolution.
 *
 * Only this list: a module's personas inherit within the module, because that
 * is the scope `extends` resolves against.
 */
function indexPersonas(
  statements: readonly AST.Statement[]
): ReadonlyMap<string, AST.PersonaDeclaration> {
  const index = new Map<string, AST.PersonaDeclaration>();
  for (const stmt of statements) {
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
]);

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
  if (type.kind !== 'TypeReference') return null;
  const reference = type as AST.TypeReference;
  const name = reference.typeName.parts.map((part) => part.name).join('::');
  const scalars = CAPABILITY_SCALAR_TYPES as readonly string[];

  if (scalars.includes(name)) {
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

  private symbolTable: SymbolTable;
  private globalScope: Scope;
  private currentScope: Scope;
  private errors: PCLError[] = [];
  private warnings: PCLError[] = [];
  /** Findings already reported, so one finding is never pushed twice. */
  private readonly reported = new Set<string>();
  private readonly source: string; // Source file path
  private readonly strict: boolean;

  // Module visibility tracking
  private currentModule: ModuleInfo | null = null;
  private modules: Map<string, ModuleInfo> = new Map();

  // Type inference context
  private typeVariables: Map<string, Type> = new Map();
  private returnType: Type | null = null;

  // Type narrowing context for control flow analysis
  private narrowingContext: NarrowingContext | null = null;

  // Enclosing `for`/`while` statements, so `break` and `continue` outside one
  // are rejected instead of parsing into a statement nothing can execute.
  private loopDepth = 0;

  // Fields the persona being collected constrains (`constraints { style == … }`).
  // Such a property is the reference value the analyzer verifies against, so it
  // is read even though the runtime never applies it.
  private constrainedFields: ReadonlySet<string> = new Set();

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

  constructor(options: AnalyzerOptions = {}) {
    this.source = options.source ?? '<anonymous>';
    this.strict = options.strict ?? false;
    this.symbolTable = new SymbolTable();
    this.globalScope = this.symbolTable.getGlobalScope();
    this.currentScope = this.globalScope;

    // Initialize module context if path provided
    if (options.modulePath) {
      this.currentModule = {
        path: options.modulePath,
        exports: new Map(),
        imports: new Map(),
        dependencies: new Set(),
      };
      this.modules.set(options.modulePath, this.currentModule);
    }
  }

  /**
   * Analyze a program
   */
  analyze(program: AST.Program): Result<AnalysisResult, PCLError[]> {
    // First pass: collect declarations
    this.collectDeclarations(program);

    // Second pass: resolve types and check
    this.checkProgram(program);

    // Third pass: detect circular team references (must be after all teams are checked)
    this.detectAllCircularReferences(program);

    // Fourth pass: validate exports
    this.validateExports();

    // Always return Ok with errors and warnings arrays
    // The caller can decide whether to treat errors as fatal
    return Ok({
      symbols: this.symbolTable,
      errors: this.errors,
      warnings: this.warnings,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Declaration Collection
  // ─────────────────────────────────────────────────────────────────────────────

  private collectDeclarations(program: AST.Program): void {
    const previous = this.pendingPersonas;
    this.pendingPersonas = indexPersonas(program.statements);
    for (const stmt of program.statements) {
      this.collectStatement(stmt);
    }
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
      case 'FunctionDeclaration':
        this.collectFunction(stmt as AST.FunctionDeclaration);
        break;
      case 'VariableDeclaration':
        this.collectVariables(stmt as AST.VariableDeclaration);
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
        this.collectImport(stmt as AST.ImportDeclaration);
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
      this.error(`Duplicate declaration: ${name}`, decl.span);
      return;
    }
    this.collectedPersonas.add(decl);

    // Collect methods
    const methods = new Map<string, FunctionType>();
    for (const member of decl.body.members) {
      if (member.kind === 'MethodDeclaration') {
        const method = member as AST.MethodDeclaration;
        methods.set(method.name.name, this.methodToFunctionType(method));
      }
    }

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
          if (item.kind === 'StringSkill') {
            skills.push(item.value);
          }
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
        if (
          prop.initializer &&
          (prop.initializer.kind === 'BinaryExpression' ||
            prop.initializer.kind === 'UnaryExpression')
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
      methods,
      parent
    );

    this.currentScope.define({
      name,
      kind: 'persona',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      visibility: this.getVisibility(decl.modifiers),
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

    // A typed field without a value (`model: String`) is a user-defined field
    // supplied by configuration, not a setting the runtime reads — except when
    // the "type" is in fact an uppercase enum value: `output_format: ADR`
    // parses as a type reference, so the setting would be silently dropped.
    if (!value) {
      this.checkEnumValueMistakenForType(prop);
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

      default:
        this.checkUnreadPersonaProperty(prop);
    }
  }

  /**
   * `output_format: ADR` has no initializer: an uppercase identifier in a value
   * position is a type reference, so the property becomes a typed field and the
   * setting never reaches the runtime. Caught here rather than left silent.
   */
  private checkEnumValueMistakenForType(prop: AST.PropertyDeclaration): void {
    const enums: Readonly<Record<string, readonly string[]>> = {
      tone: TONES,
      depth: DEPTH_LEVELS,
      verbosity: VERBOSITY_LEVELS,
      output_format: OUTPUT_FORMATS,
      outputFormat: OUTPUT_FORMATS,
      tier: PERSONA_TIERS,
    };
    const allowed = enums[prop.name.name];
    if (!allowed || !prop.type) return;

    if (prop.type.kind !== 'TypeReference') return;
    const parts = (prop.type as AST.TypeReference).typeName.parts;
    const written = parts.length === 1 ? parts[0].name : null;
    if (!written || !allowed.includes(written)) return;

    this.error(
      `'${prop.name.name}: ${written}' declares a field of type ${written}, not the value ${written}`,
      prop.span,
      ErrorCode.SEMANTIC_TYPE_MISMATCH,
      `An uppercase name in a value position is read as a type: quote it — ${prop.name.name}: "${written}"`
    );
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
      this.error(`Duplicate declaration: ${name}`, decl.span);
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
      visibility: this.getVisibility(decl.modifiers),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectWorkflow(decl: AST.WorkflowDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate declaration: ${name}`, decl.span);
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
      visibility: this.getVisibility(decl.modifiers),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectTypeAlias(decl: AST.TypeDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate type declaration: ${name}`, decl.span);
      return;
    }

    const type = this.resolveTypeNode(decl.type);

    this.currentScope.define({
      name,
      kind: 'type',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      visibility: this.getVisibility(decl.modifiers),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectInterface(decl: AST.InterfaceDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate interface declaration: ${name}`, decl.span);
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
      visibility: this.getVisibility(decl.modifiers),
      mutable: false,
    });

    this.currentScope.defineType(name, type);
  }

  private collectEnum(decl: AST.EnumDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate enum declaration: ${name}`, decl.span);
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
      visibility: this.getVisibility(decl.modifiers),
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

  private collectFunction(decl: AST.FunctionDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate function declaration: ${name}`, decl.span);
      return;
    }

    const type = this.functionToType(decl);

    this.currentScope.define({
      name,
      kind: 'function',
      type,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      mutable: false,
    });
  }

  private collectVariables(decl: AST.VariableDeclaration): void {
    for (const declarator of decl.declarations) {
      if (declarator.id.kind === 'Identifier') {
        const name = declarator.id.name;

        if (this.currentScope.hasLocal(name)) {
          this.error(
            `Duplicate variable declaration: ${name}`,
            declarator.span
          );
          continue;
        }

        let type: Type;
        if (declarator.type) {
          type = this.resolveTypeNode(declarator.type);
        } else if (declarator.init) {
          type = this.inferExpressionType(declarator.init);
        } else {
          type = BuiltinTypes.Any;
        }

        this.currentScope.define({
          name,
          kind: 'variable',
          type,
          declaration: declarator,
          span: declarator.span,
          exported: false,
          mutable: decl.declarationKind !== 'const',
        });
      }
    }
  }

  private collectSkill(decl: AST.SkillDeclaration): void {
    const name = decl.id.name;

    if (this.currentScope.hasLocal(name)) {
      this.error(`Duplicate skill declaration: ${name}`, decl.span);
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

  private collectImport(decl: AST.ImportDeclaration): void {
    // Track module dependency
    if (this.currentModule) {
      this.currentModule.dependencies.add(decl.source.value);
    }

    // For now, just create placeholder symbols
    // Full implementation would resolve the module and validate access
    for (const spec of decl.specifiers) {
      let symbol: Symbol;

      if (spec.kind === 'ImportNamedSpecifier') {
        const named = spec as AST.ImportNamedSpecifier;
        symbol = {
          name: named.local.name,
          kind: 'variable',
          type: BuiltinTypes.Any,
          declaration: spec,
          span: spec.span,
          exported: false,
          mutable: false,
          visibility: 'pub', // Imported symbols are accessible in current module
          module: decl.source.value, // Track source module
        };
        this.currentScope.define(symbol);
      } else if (spec.kind === 'ImportDefaultSpecifier') {
        const def = spec as AST.ImportDefaultSpecifier;
        symbol = {
          name: def.local.name,
          kind: 'variable',
          type: BuiltinTypes.Any,
          declaration: spec,
          span: spec.span,
          exported: false,
          mutable: false,
          visibility: 'pub',
          module: decl.source.value,
        };
        this.currentScope.define(symbol);
      } else if (spec.kind === 'ImportNamespaceSpecifier') {
        const ns = spec as AST.ImportNamespaceSpecifier;
        symbol = {
          name: ns.local.name,
          kind: 'module',
          type: BuiltinTypes.Any,
          declaration: spec,
          span: spec.span,
          exported: false,
          mutable: false,
          visibility: 'pub',
          module: decl.source.value,
        };
        this.currentScope.define(symbol);
      }

      // Track imported symbol
      if (this.currentModule && symbol!) {
        this.currentModule.imports.set(symbol.name, symbol);
      }
    }
  }

  private collectExport(decl: AST.ExportDeclaration): void {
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

          // Track in module exports
          if (this.currentModule) {
            this.currentModule.exports.set(name, exportedSymbol);
          }
        }
      }
    }

    // Handle export specifiers (export { foo, bar })
    for (const spec of decl.specifiers) {
      if (spec.kind === 'ExportSpecifier') {
        const named = spec as AST.ExportSpecifier;
        const localName = named.local.name;
        const exportedName = named.exported ? named.exported.name : localName;

        const symbol = this.currentScope.lookup(localName);
        if (symbol) {
          const exportedSymbol = {
            ...symbol,
            name: exportedName,
            exported: true,
          };

          // Track in module exports
          if (this.currentModule) {
            this.currentModule.exports.set(exportedName, exportedSymbol);
          }
        } else {
          this.error(
            `Cannot export '${localName}': symbol not found`,
            spec.span
          );
        }
      }
    }
  }

  private collectModule(decl: AST.ModuleDeclaration): void {
    const name = decl.id.parts.map((p) => p.name).join('::');

    // Create module scope
    const moduleScope = this.createScope(this.currentScope, name);
    const savedScope = this.currentScope;
    this.currentScope = moduleScope;

    // Collect module contents. A module's personas inherit within the module:
    // `extends` resolves against the enclosing scope, so the index is the
    // module's own statement list.
    const previousPending = this.pendingPersonas;
    this.pendingPersonas = indexPersonas(decl.body);
    for (const stmt of decl.body) {
      this.collectStatement(stmt);
    }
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
      case 'FunctionDeclaration':
        this.checkFunction(stmt as AST.FunctionDeclaration);
        break;
      case 'VariableDeclaration':
        this.checkVariableDeclaration(stmt as AST.VariableDeclaration);
        break;
      case 'IfStatement':
        this.checkIfStatement(stmt as AST.IfStatement);
        break;
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        this.checkForStatement(stmt as any);
        break;
      case 'WhileStatement':
        this.checkWhileStatement(stmt as AST.WhileStatement);
        break;
      case 'TryStatement':
        this.checkTryStatement(stmt as AST.TryStatement);
        break;
      case 'ReturnStatement':
        this.checkReturnStatement(stmt as AST.ReturnStatement);
        break;
      case 'ExpressionStatement':
        this.checkExpression((stmt as AST.ExpressionStatement).expression);
        break;
      case 'BlockStatement':
        this.checkBlock(stmt as AST.BlockStatement);
        break;
      case 'BreakStatement':
      case 'ContinueStatement':
        this.checkLoopControl(stmt);
        break;
      case 'CommandStatement':
        this.checkCommandStatement(stmt as AST.CommandStatement);
        break;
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
   * `break` and `continue` only mean something inside a `for` or `while` body.
   * Anywhere else — at the top level of a file, or in a function body with no
   * loop — nothing can execute them, so the file is reported as invalid rather
   * than compiled into a statement that silently does nothing.
   */
  private checkLoopControl(
    stmt: AST.BreakStatement | AST.ContinueStatement
  ): void {
    const keyword = stmt.kind === 'BreakStatement' ? 'break' : 'continue';

    if (this.loopDepth === 0) {
      this.error(
        `'${keyword}' is outside a loop`,
        stmt.span,
        ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL,
        `Put it inside a 'for' or 'while' body, or remove it. A workflow step uses 'loop Body until <condition>' instead`
      );
      return;
    }

    if (stmt.label) {
      this.error(
        `Labelled '${keyword}' is not supported`,
        stmt.span,
        ErrorCode.SEMANTIC_UNSUPPORTED_LOOP_CONTROL,
        `Remove the label '${stmt.label.name}': ${keyword} applies to the innermost enclosing loop`
      );
    }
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
      const symbol = this.currentScope.lookup(name);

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
    const effective = resolveEffectivePersona(decl, (name) =>
      this.lookupPersonaDeclaration(name)
    );
    this.reportInheritanceProblems(decl, effective);

    const bound = this.checkRequiredSkills(decl, effective);
    this.checkInheritedContracts(decl, effective, bound);
    this.checkDeclaredInterfaces(decl, effective, bound);
    this.checkAralManifest(decl);
    this.checkPersonaContract(decl, effective);
    this.checkProviders(decl, effective);
    this.checkCapabilities(decl, effective);

    // Check methods
    for (const member of decl.body.members) {
      if (member.kind === 'MethodDeclaration') {
        this.checkMethod(member as AST.MethodDeclaration);
      }
    }

    // Validate constraints
    const symbol = this.currentScope.lookup(decl.id.name);
    if (symbol?.type instanceof PersonaType) {
      this.validateConstraints(decl, symbol.type);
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

    const judge = this.lookupPersonaDeclaration(name);
    if (!judge) {
      this.error(
        `Unknown judge "${name}" in persona "${decl.id.name}"`,
        fusion.span,
        ErrorCode.SEMANTIC_PROVIDERS_UNKNOWN_JUDGE,
        'A judge is a persona, never a model id: it produces the text that leaves this persona, so it carries its own contract'
      );
      return;
    }

    const judgeEffective = resolveEffectivePersona(judge, (parent) =>
      this.lookupPersonaDeclaration(parent)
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
    const name = decl.id.name;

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

    for (const shape of [decl.input, decl.output]) {
      if (shape) this.checkCapabilityShape(name, shape);
    }

    this.currentScope.define({
      name,
      kind: 'capability',
      type: BuiltinTypes.Any,
      declaration: decl,
      span: decl.span,
      exported: this.hasModifier(decl.modifiers, 'pub'),
      visibility: this.getVisibility(decl.modifiers),
      mutable: false,
    });
  }

  /** Fields must be distinct, and each type must fit a tool schema. */
  private checkCapabilityShape(
    capability: string,
    shape: AST.CapabilityShape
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
          `Expected ${CAPABILITY_SCALAR_TYPES.join(', ')}, or an Array of one of them — a model produces JSON, and a type that cannot be expressed as a schema cannot be validated`
        );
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
    const declared: AST.TypeReference[] = [];
    for (const entry of effective.members) {
      if (entry.member.kind === 'PersonaCapabilitiesDeclaration') {
        declared.push(
          ...(entry.member as AST.PersonaCapabilitiesDeclaration).capabilities
        );
      }
    }

    const rounds = personaProperty(decl, [
      'max_capability_rounds',
      'maxCapabilityRounds',
    ]);

    if (declared.length === 0) {
      if (rounds) {
        // A bound on a loop that cannot run reads like a setting that acts.
        this.error(
          `Persona "${decl.id.name}" bounds capability rounds and declares no capability`,
          rounds.span,
          ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
          'Add capabilities: [...], or drop max_capability_rounds — it bounds nothing here'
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
    const seen = new Set<string>();

    for (const reference of declared) {
      const name = reference.typeName.parts.map((part) => part.name).join('::');

      if (seen.has(name)) {
        this.error(
          `Persona "${decl.id.name}" lists capability "${name}" twice`,
          reference.span,
          ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER
        );
      }
      seen.add(name);

      const symbol = this.currentScope.lookup(name);
      if (symbol?.kind !== 'capability') {
        this.error(
          `Unknown capability "${name}" in persona "${decl.id.name}"`,
          reference.span,
          ErrorCode.SEMANTIC_UNKNOWN_CAPABILITY,
          'Declare it as capability ' +
            name +
            ' { input { … } output { … } } — a capability carries a shape, and the host registers what runs'
        );
        continue;
      }

      if (policy) {
        if (policy.denylist.includes(name)) {
          this.error(
            `Persona "${decl.id.name}" declares capability "${name}", which its own tool denylist refuses`,
            reference.span,
            ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
            'A persona that lists a capability it may never use is describing something it cannot do'
          );
        } else if (
          policy.allowlist !== null &&
          !policy.allowlist.includes(name)
        ) {
          this.error(
            `Persona "${decl.id.name}" declares capability "${name}", which is outside its tool allowlist`,
            reference.span,
            ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
            `Add "${name}" to tools.allowlist, or drop it from capabilities — an inherited boundary can only narrow (ADR-010 D5)`
          );
        }
      }
    }
  }

  /** The declaration a persona name resolves to in the current scope. */
  private lookupPersonaDeclaration(
    name: string
  ): AST.PersonaDeclaration | null {
    const symbol = this.currentScope.lookup(name);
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
      (name) => {
        const symbol = this.currentScope.lookup(name);
        if (symbol?.kind !== 'interface') return null;
        const declaration = symbol.declaration;
        return declaration?.kind === 'InterfaceDeclaration'
          ? (declaration as AST.InterfaceDeclaration)
          : null;
      }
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
          constraint.span
        );
        continue;
      }

      // 2. Evaluate constraint value expression
      const valueType = this.checkExpression(constraint.valueExpr);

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

    // Check if field exists as a method
    if (personaType.methods.has(fieldName)) {
      return personaType.methods.get(fieldName)!;
    }

    // Check parent persona if exists
    if (personaType.parent) {
      if (personaType.parent.methods.has(fieldName)) {
        return personaType.parent.methods.get(fieldName)!;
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
          span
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
          span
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
          span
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

    // Collect all member names for duplicate detection
    const memberNames = new Set<string>();
    const memberList: string[] = [];
    let quorumDecl: AST.TeamQuorumDeclaration | null = null;
    let conflictDecl: AST.TeamConflictDeclaration | null = null;
    let mergeDecl: AST.TeamMergeDeclaration | null = null;
    const delegateDecls: AST.TeamDelegateDeclaration[] = [];
    const weightsDecls: AST.TeamWeightsDeclaration[] = [];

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
              `Define the persona '${personaName}' before using it in the team, or check for typos`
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
            `Define the persona '${personaName}' before setting it as primary`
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
      } else if (member.kind === 'PropertyDeclaration') {
        this.checkUnreadTeamProperty(member as AST.PropertyDeclaration);
      }
    }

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
    // `merge: debate(rounds: 3)` is a configured mode with its own node and
    // its own checks; only the bare form is a vocabulary question.
    if (decl.mode.kind !== 'SimpleMergeMode') return;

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
        : 'A team reads members, primary, merge, weights { }, quorum, conflict and delegate { }. Remove it, or keep it knowingly as documentation'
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

  private checkWorkflow(decl: AST.WorkflowDeclaration): void {
    const seen = new Set<string>();
    const gates = new Map<string, AST.WorkflowGateBinding>();
    let steps: AST.WorkflowStepsDeclaration | null = null;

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
          this.checkRuntimeCondition(member.condition, ['input'], 'when');
          break;
      }
    }

    this.currentWorkflowGates = gates;
    this.usedWorkflowGates = new Set();
    try {
      if (steps) {
        this.checkWorkflowExpression(steps.steps);
      }
    } finally {
      this.currentWorkflowGates = null;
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
   */
  private checkRuntimeCondition(
    expr: AST.Expression,
    allowed: readonly string[],
    position: string
  ): void {
    const report = (message: string, span: Span, suggestion: string) =>
      this.error(
        message,
        span,
        ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY,
        suggestion
      );

    const visit = (node: AST.Expression): void => {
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
  }

  private checkWorkflowExpression(expr: AST.WorkflowExpression): void {
    switch (expr.kind) {
      case 'WorkflowSequenceExpr':
        for (const step of (expr as AST.WorkflowSequenceExpr).steps) {
          this.checkWorkflowExpression(step);
        }
        break;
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
      case 'WorkflowCallExpr':
      case 'WorkflowMergeExpr':
        // No semantic rules for these constructs yet.
        break;
      default: {
        const unhandled: never = expr;
        void unhandled;
      }
    }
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
      this.error(`Unknown persona: ${name}`, span);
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
        span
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

  private checkFunction(decl: AST.FunctionDeclaration): void {
    if (!decl.body) return;

    // Enter function scope
    const funcScope = this.createScope(this.currentScope, 'Function');
    funcScope.declaration = decl;
    const savedScope = this.currentScope;
    this.currentScope = funcScope;

    // Add parameters to function scope
    for (const param of decl.parameters) {
      if (param.name.kind === 'Identifier') {
        const paramType = param.type
          ? this.resolveTypeNode(param.type)
          : BuiltinTypes.Any;

        this.currentScope.define({
          name: param.name.name,
          kind: 'parameter',
          type: paramType,
          declaration: param,
          span: param.span,
          exported: false,
          mutable: true,
        });
      }
    }

    // Set return type for checking return statements
    const savedReturnType = this.returnType;
    this.returnType = decl.returnType
      ? this.resolveTypeNode(decl.returnType)
      : BuiltinTypes.Void;

    // Check body. A loop outside the function does not enclose its statements,
    // so `break` inside it needs a loop of its own.
    const savedLoopDepth = this.loopDepth;
    this.loopDepth = 0;
    this.checkBlock(decl.body);
    this.loopDepth = savedLoopDepth;

    this.returnType = savedReturnType;
    this.currentScope = savedScope;
  }

  private checkMethod(decl: AST.MethodDeclaration): void {
    if (!decl.body) return;

    // Enter method scope
    const methodScope = this.createScope(this.currentScope, decl.name.name);
    const savedScope = this.currentScope;
    this.currentScope = methodScope;

    // Add parameters
    for (const param of decl.parameters) {
      if (param.name.kind === 'Identifier') {
        const paramType = param.type
          ? this.resolveTypeNode(param.type)
          : BuiltinTypes.Any;

        this.currentScope.define({
          name: param.name.name,
          kind: 'parameter',
          type: paramType,
          declaration: param,
          span: param.span,
          exported: false,
          mutable: true,
        });
      }
    }

    // Set return type
    const savedReturnType = this.returnType;
    this.returnType = decl.returnType
      ? this.resolveTypeNode(decl.returnType)
      : BuiltinTypes.Void;

    // Check body
    this.checkBlock(decl.body);

    this.returnType = savedReturnType;
    this.currentScope = savedScope;
  }

  private checkVariableDeclaration(decl: AST.VariableDeclaration): void {
    for (const declarator of decl.declarations) {
      if (declarator.init) {
        const initType = this.checkExpression(declarator.init);

        if (declarator.type) {
          const declaredType = this.resolveTypeNode(declarator.type);
          if (!initType.isAssignableTo(declaredType)) {
            this.error(
              `Type '${initType.toString()}' is not assignable to type '${declaredType.toString()}'`,
              declarator.span,
              ErrorCode.TYPE_NOT_ASSIGNABLE
            );
          }
        }
      } else if (decl.declarationKind === 'const') {
        this.error('const declaration must be initialized', declarator.span);
      }
    }
  }

  private checkIfStatement(stmt: AST.IfStatement): void {
    const testType = this.checkExpression(stmt.test);
    if (!testType.isAssignableTo(BuiltinTypes.Bool) && this.strict) {
      this.warning(
        `Condition should be a boolean, got '${testType.toString()}'`,
        stmt.test.span
      );
    }

    // Create narrowing context for then branch
    const savedContext = this.narrowingContext;
    this.narrowingContext = this.createNarrowingContext(savedContext);

    // Apply type narrowing based on test expression
    this.applyTypeNarrowing(stmt.test, true);

    // Check then branch with narrowed types
    this.checkBlock(stmt.consequent);

    // Restore context
    this.narrowingContext = savedContext;

    // Handle else branch
    if (stmt.alternate) {
      // Create narrowing context for else branch
      this.narrowingContext = this.createNarrowingContext(savedContext);

      // Apply negated narrowing (opposite of test)
      this.applyTypeNarrowing(stmt.test, false);

      if (stmt.alternate.kind === 'IfStatement') {
        this.checkIfStatement(stmt.alternate as AST.IfStatement);
      } else {
        this.checkBlock(stmt.alternate as AST.BlockStatement);
      }

      // Restore context
      this.narrowingContext = savedContext;
    }
  }

  private checkForStatement(
    stmt: AST.ForStatement | AST.ForInStatement | AST.ForOfStatement
  ): void {
    const loopScope = this.createScope(this.currentScope, 'for');
    const savedScope = this.currentScope;
    this.currentScope = loopScope;

    if (stmt.kind === 'ForInStatement' || stmt.kind === 'ForOfStatement') {
      const leftNode = stmt.left;
      if (leftNode.kind === 'Identifier') {
        this.currentScope.define({
          name: leftNode.name,
          kind: 'variable',
          type: BuiltinTypes.Any,
          span: leftNode.span,
          exported: false,
          mutable: true,
        });
      }
      this.checkExpression(stmt.right);
    } else if (stmt.kind === 'ForStatement') {
      if (stmt.init) {
        if (stmt.init.kind === 'VariableDeclaration') {
          this.checkVariableDeclaration(stmt.init);
        } else {
          this.checkExpression(stmt.init);
        }
      }
      if (stmt.test) {
        const testType = this.checkExpression(stmt.test);
        if (!testType.isAssignableTo(BuiltinTypes.Bool) && this.strict) {
          this.warning(`For condition should be boolean`, stmt.test.span);
        }
      }
      if (stmt.update) {
        this.checkExpression(stmt.update);
      }
    }

    this.checkLoopBody(stmt.body);
    this.currentScope = savedScope;
  }

  private checkWhileStatement(stmt: AST.WhileStatement): void {
    const testType = this.checkExpression(stmt.test);
    if (!testType.isAssignableTo(BuiltinTypes.Bool) && this.strict) {
      this.warning(`While condition should be boolean`, stmt.test.span);
    }

    this.checkLoopBody(stmt.body);
  }

  /** Checks a loop body with `break` and `continue` in scope. */
  private checkLoopBody(body: AST.BlockStatement): void {
    this.loopDepth++;
    try {
      this.checkBlock(body);
    } finally {
      this.loopDepth--;
    }
  }

  private checkTryStatement(stmt: AST.TryStatement): void {
    this.checkBlock(stmt.block);

    for (const handler of stmt.handlers) {
      const catchScope = this.createScope(this.currentScope, 'catch');
      const savedScope = this.currentScope;
      this.currentScope = catchScope;

      if (handler.param && handler.param.kind === 'Identifier') {
        const paramType = handler.type
          ? this.resolveTypeNode(handler.type)
          : BuiltinTypes.Any;

        this.currentScope.define({
          name: handler.param.name,
          kind: 'variable',
          type: paramType,
          span: handler.param.span,
          exported: false,
          mutable: false,
        });
      }

      this.checkBlock(handler.body);
      this.currentScope = savedScope;
    }

    if (stmt.finalizer) {
      this.checkBlock(stmt.finalizer);
    }
  }

  private checkReturnStatement(stmt: AST.ReturnStatement): void {
    if (stmt.argument) {
      const returnedType = this.checkExpression(stmt.argument);

      if (this.returnType && !returnedType.isAssignableTo(this.returnType)) {
        this.error(
          `Type '${returnedType.toString()}' is not assignable to return type '${this.returnType.toString()}'`,
          stmt.span,
          ErrorCode.TYPE_NOT_ASSIGNABLE
        );
      }
    } else if (
      this.returnType &&
      !BuiltinTypes.Void.isAssignableTo(this.returnType)
    ) {
      this.error('Missing return value', stmt.span);
    }
  }

  private checkBlock(block: AST.BlockStatement): void {
    const blockScope = this.createScope(this.currentScope, 'block');
    const savedScope = this.currentScope;
    this.currentScope = blockScope;

    for (const stmt of block.statements) {
      this.checkStatement(stmt);
    }

    this.currentScope = savedScope;
  }

  private checkExpression(expr: AST.Expression): Type {
    return this.inferExpressionType(expr);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Inference
  // ─────────────────────────────────────────────────────────────────────────────

  private inferExpressionType(expr: AST.Expression): Type {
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

      case 'IndexExpression':
        return this.inferIndexExpression(expr as AST.IndexExpression);

      case 'ArrayExpression':
        return this.inferArrayExpression(expr as AST.ArrayExpression);

      case 'ObjectExpression':
        return this.inferObjectExpression(expr as AST.ObjectExpression);

      case 'ArrowFunctionExpression':
        return this.inferArrowFunction(expr as AST.ArrowFunctionExpression);

      case 'FunctionExpression':
        return this.inferFunctionExpression(expr as AST.FunctionExpression);

      case 'ConditionalExpression':
        return this.inferConditionalExpression(
          expr as AST.ConditionalExpression
        );

      case 'AssignmentExpression':
        return this.inferAssignmentExpression(expr as AST.AssignmentExpression);

      case 'MatchExpression':
        return this.inferMatchExpression(expr as AST.MatchExpression);

      case 'AwaitExpression':
        return this.inferExpressionType((expr as AST.AwaitExpression).argument);

      case 'ParenthesizedExpression':
        return this.inferExpressionType(
          (expr as AST.ParenthesizedExpression).expression
        );

      default:
        return BuiltinTypes.Any;
    }
  }

  private inferIdentifier(id: AST.Identifier): Type {
    // Check for narrowed type first (from control flow analysis)
    const narrowedType = this.getNarrowedType(id.name);
    if (narrowedType) {
      return narrowedType;
    }

    // Fall back to symbol lookup
    const symbol = this.currentScope.lookup(id.name);
    if (!symbol) {
      this.error(`Unknown identifier: ${id.name}`, id.span);
      return BuiltinTypes.Any;
    }

    // Check module visibility
    this.checkSymbolAccess(symbol, id.span);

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
      case '++':
      case '--':
        return argType;
      case 'typeof':
        return BuiltinTypes.String;
      default:
        return BuiltinTypes.Any;
    }
  }

  private inferCallExpression(expr: AST.CallExpression): Type {
    const calleeType = this.inferExpressionType(expr.callee);

    if (calleeType instanceof FunctionType) {
      // Check argument count
      const requiredParams = calleeType.parameters.filter(
        (p) => !p.optional && !p.rest
      ).length;
      if (expr.arguments.length < requiredParams) {
        this.error(
          `Expected ${requiredParams} arguments, got ${expr.arguments.length}`,
          expr.span
        );
      }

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
            ErrorCode.TYPE_NOT_ASSIGNABLE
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

  private inferMemberExpression(expr: AST.MemberExpression): Type {
    const objectType = this.inferExpressionType(expr.object);
    const propertyName = expr.property.name;

    if (objectType instanceof ObjectType) {
      const member = objectType.getMember(propertyName);
      if (member) return member.type;

      if (objectType.indexSignature) {
        return objectType.indexSignature.value;
      }

      this.error(
        `Property '${propertyName}' does not exist on type`,
        expr.span,
        ErrorCode.TYPE_MISSING_PROPERTY
      );
      return BuiltinTypes.Any;
    }

    if (objectType instanceof PersonaType) {
      const method = objectType.getMethod(propertyName);
      if (method) return method;

      this.error(
        `Method '${propertyName}' does not exist on persona '${objectType.name}'`,
        expr.span
      );
      return BuiltinTypes.Any;
    }

    return BuiltinTypes.Any;
  }

  private inferIndexExpression(expr: AST.IndexExpression): Type {
    const objectType = this.inferExpressionType(expr.object);
    const indexType = this.inferExpressionType(expr.index);

    if (objectType instanceof ArrayType) {
      return objectType.elementType;
    }

    if (objectType instanceof TupleType) {
      if (
        indexType instanceof LiteralType &&
        typeof indexType.value === 'number'
      ) {
        const idx = indexType.value;
        if (idx >= 0 && idx < objectType.elements.length) {
          return objectType.elements[idx];
        }
      }
      return UnionType.create([...objectType.elements]);
    }

    if (objectType instanceof ObjectType && objectType.indexSignature) {
      return objectType.indexSignature.value;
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
      } else if (prop.kind === 'ObjectMethodProperty') {
        const methodProp = prop as AST.ObjectMethodProperty;
        const name =
          methodProp.key.kind === 'Identifier'
            ? methodProp.key.name
            : String(methodProp.key.value);
        const params: FunctionParameter[] = methodProp.parameters.map((p) => ({
          name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
          type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
          optional: p.optional,
          rest: p.rest,
        }));

        members.set(name, {
          name,
          type: new FunctionType(params, BuiltinTypes.Any),
          optional: false,
          readonly: false,
        });
      }
    }

    return new ObjectType(members);
  }

  private inferArrowFunction(expr: AST.ArrowFunctionExpression): Type {
    const params: FunctionParameter[] = expr.parameters.map((p) => ({
      name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
      type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
      optional: p.optional,
      rest: p.rest,
    }));

    let returnType: Type;
    if (expr.returnType) {
      returnType = this.resolveTypeNode(expr.returnType);
    } else if (expr.body.kind !== 'BlockStatement') {
      // Infer from expression body
      returnType = this.inferExpressionType(expr.body as AST.Expression);
    } else {
      returnType = BuiltinTypes.Void;
    }

    return new FunctionType(params, returnType);
  }

  private inferFunctionExpression(expr: AST.FunctionExpression): Type {
    const params: FunctionParameter[] = expr.parameters.map((p) => ({
      name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
      type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
      optional: p.optional,
      rest: p.rest,
    }));

    const returnType = expr.returnType
      ? this.resolveTypeNode(expr.returnType)
      : BuiltinTypes.Void;

    const typeVars = expr.typeParameters.map(
      (tp) =>
        new TypeVariable(
          tp.name.name,
          tp.constraint ? this.resolveTypeNode(tp.constraint) : undefined,
          tp.default ? this.resolveTypeNode(tp.default) : undefined
        )
    );

    return new FunctionType(params, returnType, typeVars);
  }

  private inferConditionalExpression(expr: AST.ConditionalExpression): Type {
    this.checkExpression(expr.test);
    const consequentType = this.inferExpressionType(expr.consequent);
    const alternateType = this.inferExpressionType(expr.alternate);

    return UnionType.create([consequentType, alternateType]);
  }

  private inferAssignmentExpression(expr: AST.AssignmentExpression): Type {
    const leftType =
      expr.left.kind === 'Identifier'
        ? this.inferExpressionType(expr.left as AST.Identifier)
        : BuiltinTypes.Unknown;
    const rightType = this.inferExpressionType(expr.right);

    if (!rightType.isAssignableTo(leftType)) {
      this.error(
        `Type '${rightType.toString()}' is not assignable to type '${leftType.toString()}'`,
        expr.span,
        ErrorCode.TYPE_NOT_ASSIGNABLE
      );
    }

    // Check mutability
    if (expr.left.kind === 'Identifier') {
      const symbol = this.currentScope.lookup(
        (expr.left as AST.Identifier).name
      );
      if (symbol && !symbol.mutable) {
        this.error(
          `Cannot assign to immutable variable '${symbol.name}'`,
          expr.span
        );
      }
    }

    return rightType;
  }

  private inferMatchExpression(expr: AST.MatchExpression): Type {
    this.checkExpression(expr.discriminant);

    const caseTypes: Type[] = [];
    for (const c of expr.cases) {
      if (c.consequent.kind === 'BlockStatement') {
        caseTypes.push(BuiltinTypes.Void);
      } else {
        caseTypes.push(
          this.inferExpressionType(c.consequent as AST.Expression)
        );
      }
    }

    return UnionType.create(caseTypes);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Resolution
  // ─────────────────────────────────────────────────────────────────────────────

  private resolveTypeNode(node: AST.TypeNode): Type {
    switch (node.kind) {
      case 'TypeReference':
        return this.resolveTypeReference(node as AST.TypeReference);

      case 'UnionType': {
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

      case 'FunctionType': {
        const funcNode = node as AST.FunctionType;
        const params: FunctionParameter[] = funcNode.parameters.map((p) => ({
          name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
          type: this.resolveTypeNode(p.type),
          optional: false,
          rest: false,
        }));
        return new FunctionType(
          params,
          this.resolveTypeNode(funcNode.returnType)
        );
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

      default:
        return BuiltinTypes.Any;
    }
  }

  private resolveTypeReference(ref: AST.TypeReference): Type {
    const name = ref.typeName.parts.map((p) => p.name).join('::');

    // Check built-in types
    const builtin = this.currentScope.lookupType(name);
    if (builtin) {
      if (ref.typeArguments.length > 0) {
        const args = ref.typeArguments.map((a) => this.resolveTypeNode(a));
        return new GenericType(builtin, args);
      }
      return builtin;
    }

    // Check declared types
    const symbol = this.currentScope.lookup(name);
    if (symbol) {
      if (ref.typeArguments.length > 0) {
        const args = ref.typeArguments.map((a) => this.resolveTypeNode(a));
        return new GenericType(symbol.type, args);
      }
      return symbol.type;
    }

    this.error(`Unknown type: ${name}`, ref.span);
    return BuiltinTypes.Any;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Helper Methods
  // ─────────────────────────────────────────────────────────────────────────────

  private functionToType(decl: AST.FunctionDeclaration): FunctionType {
    const params: FunctionParameter[] = decl.parameters.map((p) => ({
      name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
      type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
      optional: p.optional,
      rest: p.rest,
    }));

    const returnType = decl.returnType
      ? this.resolveTypeNode(decl.returnType)
      : BuiltinTypes.Void;

    const typeVars = decl.typeParameters.map(
      (tp) =>
        new TypeVariable(
          tp.name.name,
          tp.constraint ? this.resolveTypeNode(tp.constraint) : undefined,
          tp.default ? this.resolveTypeNode(tp.default) : undefined
        )
    );

    return new FunctionType(params, returnType, typeVars);
  }

  private methodToFunctionType(decl: AST.MethodDeclaration): FunctionType {
    const params: FunctionParameter[] = decl.parameters.map((p) => ({
      name: p.name && p.name.kind === 'Identifier' ? p.name.name : '',
      type: p.type ? this.resolveTypeNode(p.type) : BuiltinTypes.Any,
      optional: p.optional,
      rest: p.rest,
    }));

    const returnType = decl.returnType
      ? this.resolveTypeNode(decl.returnType)
      : BuiltinTypes.Void;

    const typeVars = decl.typeParameters.map(
      (tp) =>
        new TypeVariable(
          tp.name.name,
          tp.constraint ? this.resolveTypeNode(tp.constraint) : undefined,
          tp.default ? this.resolveTypeNode(tp.default) : undefined
        )
    );

    return new FunctionType(params, returnType, typeVars);
  }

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

  /**
   * Extract visibility from modifiers
   */
  private getVisibility(modifiers: readonly AST.Modifier[]): 'pub' | 'priv' {
    if (this.hasModifier(modifiers, 'pub')) return 'pub';
    if (this.hasModifier(modifiers, 'priv')) return 'priv';
    return 'priv'; // Default to private
  }

  /**
   * Create a symbol with visibility and module information
   */
  private createSymbol(
    name: string,
    kind: SymbolKind,
    type: Type,
    declaration: AST.ASTNode | null,
    span: Span,
    options: {
      exported?: boolean;
      mutable?: boolean;
      modifiers?: readonly AST.Modifier[];
    } = {}
  ): Symbol {
    return {
      name,
      kind,
      type,
      declaration,
      span,
      scope: this.currentScope,
      exported: options.exported ?? false,
      mutable: options.mutable ?? false,
      visibility: options.modifiers
        ? this.getVisibility(options.modifiers)
        : 'priv',
      module: this.currentModule?.path,
    };
  }

  /**
   * Validate exported symbols
   */
  private validateExports(): void {
    if (!this.currentModule) return;

    for (const [name, symbol] of this.currentModule.exports) {
      // Verify symbol exists in scope
      const found = this.globalScope.lookup(name);
      if (!found) {
        this.error(`Exported symbol '${name}' is not defined`, symbol.span);
        continue;
      }

      // Warn if exporting a private symbol
      if (found.visibility === 'priv') {
        this.warning(
          `Exporting private symbol '${name}'. Consider marking it as 'pub'`,
          symbol.span
        );
      }
    }
  }

  /**
   * Check if a symbol can be accessed from the current module
   */
  private checkSymbolAccess(symbol: Symbol, accessSpan?: Span): boolean {
    // No module tracking - allow all access (backward compatibility)
    if (!this.currentModule || !symbol.module) {
      return true;
    }

    // Symbol is public or explicitly exported - allow access
    if (symbol.visibility === 'pub' || symbol.exported) {
      return true;
    }

    // Symbol is in same module - allow access
    if (symbol.module === this.currentModule.path) {
      return true;
    }

    // Private symbol accessed from different module - error
    if (accessSpan) {
      this.error(
        `Cannot access private symbol '${symbol.name}' from module '${symbol.module}'`,
        accessSpan
      );
    }
    return false;
  }

  /**
   * Convert typeof string to actual type
   */
  private typeFromTypeofString(typeString: string): Type | null {
    switch (typeString) {
      case 'string':
        return BuiltinTypes.String;
      case 'number':
        return BuiltinTypes.Float;
      case 'boolean':
        return BuiltinTypes.Bool;
      case 'object':
        return BuiltinTypes.Any; // Could be more specific
      case 'function':
        return new FunctionType([], BuiltinTypes.Any);
      default:
        return null;
    }
  }

  /**
   * Narrow type based on typeof check
   * Handles: typeof x === "string", typeof x === "number", etc.
   */
  private narrowTypeByTypeofCheck(
    expr: AST.BinaryExpression,
    trueBranch: boolean
  ): void {
    // Handle: typeof x === "string"
    if (expr.operator === '===' || expr.operator === '==') {
      const { left, right } = expr;

      // Check if left is typeof expression and right is string literal
      if (
        left.kind === 'UnaryExpression' &&
        (left as AST.UnaryExpression).operator === 'typeof' &&
        right.kind === 'StringLiteral'
      ) {
        const varExpr = (left as AST.UnaryExpression).argument;
        if (varExpr.kind === 'Identifier') {
          const typeString = (right as AST.StringLiteral).value;
          const narrowedType = this.typeFromTypeofString(typeString);

          if (trueBranch && narrowedType) {
            this.setNarrowedType(
              (varExpr as AST.Identifier).name,
              narrowedType
            );
          }
        }
      }

      // Also handle reverse: "string" === typeof x
      if (
        left.kind === 'StringLiteral' &&
        right.kind === 'UnaryExpression' &&
        (right as AST.UnaryExpression).operator === 'typeof'
      ) {
        const varExpr = (right as AST.UnaryExpression).argument;
        if (varExpr.kind === 'Identifier') {
          const typeString = (left as AST.StringLiteral).value;
          const narrowedType = this.typeFromTypeofString(typeString);

          if (trueBranch && narrowedType) {
            this.setNarrowedType(
              (varExpr as AST.Identifier).name,
              narrowedType
            );
          }
        }
      }
    }
  }

  /**
   * Narrow type based on null/undefined check
   * Handles: x !== null, x != null, x === null, etc.
   */
  private narrowTypeByNullCheck(
    expr: AST.BinaryExpression,
    trueBranch: boolean
  ): void {
    const { left, right, operator } = expr;

    // Check for x !== null or x != null
    if (
      (operator === '!==' || operator === '!=') &&
      left.kind === 'Identifier' &&
      right.kind === 'NullLiteral'
    ) {
      if (trueBranch) {
        // In true branch, remove null from union type
        const symbol = this.currentScope.lookup((left as AST.Identifier).name);
        if (symbol && symbol.type instanceof UnionType) {
          const nonNullTypes = symbol.type.members.filter(
            (t: Type) => t !== BuiltinTypes.Null && t.toString() !== 'null'
          );
          if (nonNullTypes.length > 0) {
            const narrowed =
              nonNullTypes.length === 1
                ? nonNullTypes[0]
                : new UnionType(nonNullTypes);
            this.setNarrowedType((left as AST.Identifier).name, narrowed);
          }
        }
      }
    }

    // Check for x === null
    if (
      (operator === '===' || operator === '==') &&
      left.kind === 'Identifier' &&
      right.kind === 'NullLiteral'
    ) {
      if (trueBranch) {
        // In true branch, narrow to null type
        this.setNarrowedType((left as AST.Identifier).name, BuiltinTypes.Null);
      }
    }
  }

  /**
   * Apply type narrowing based on an expression
   */
  private applyTypeNarrowing(expr: AST.Expression, truthy: boolean): void {
    switch (expr.kind) {
      case 'BinaryExpression': {
        const binExpr = expr as AST.BinaryExpression;
        this.narrowTypeByTypeofCheck(binExpr, truthy);
        this.narrowTypeByNullCheck(binExpr, truthy);
        break;
      }

      case 'UnaryExpression': {
        // Handle negation - flip truthiness
        const unExpr = expr as AST.UnaryExpression;
        if (unExpr.operator === '!') {
          this.applyTypeNarrowing(unExpr.argument, !truthy);
        }
        break;
      }

      // Could add more narrowing patterns here:
      // - Identifier (truthiness narrowing)
      // - Member expressions
      // - Call expressions (custom type guards)
    }
  }

  /**
   * Create a new narrowing context for control flow analysis
   */
  private createNarrowingContext(
    parent: NarrowingContext | null
  ): NarrowingContext {
    return {
      narrowedTypes: new Map(),
      parent,
    };
  }

  /**
   * Get narrowed type for a variable in current context
   */
  private getNarrowedType(name: string): Type | undefined {
    let ctx = this.narrowingContext;
    while (ctx) {
      const narrowed = ctx.narrowedTypes.get(name);
      if (narrowed) return narrowed;
      ctx = ctx.parent;
    }
    return undefined;
  }

  /**
   * Set narrowed type for a variable in current context
   */
  private setNarrowedType(name: string, type: Type): void {
    if (this.narrowingContext) {
      this.narrowingContext.narrowedTypes.set(name, type);
    }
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

  private error(
    message: string,
    span?: Span,
    code: ErrorCodeType = ErrorCode.TYPE_MISMATCH,
    suggestion?: string
  ): void {
    const fullMessage = this.withSuggestion(message, suggestion);
    const key = this.identity(code, fullMessage, span);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.errors.push(
      createError(code, fullMessage, { span, details: this.origin() })
    );
  }

  private warning(
    message: string,
    span?: Span,
    code: ErrorCodeType = ErrorCode.TYPE_MISMATCH,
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
