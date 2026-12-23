/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a comparison constraint, judged at a persona's effective value
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `constraints { max_tokens <= 8000 }` has two owners and one meaning:
 *
 * - written in a persona, it bounds a value the persona itself declares;
 * - written in a skill, it is a **precondition** the skill places on every
 *   persona that composes it (ADR-046 D1) — the skill declares no setting.
 *
 * Both are judged here, at the persona's **effective** value: after `extends`,
 * after the named-value fold (ADR-042), and for the variant or agent the
 * resolution was asked for (ADR-043, ADR-044) — `resolveEffectivePersona`
 * already did all three. The analyzer, `Runtime.load`, a hot swap, a
 * `configure`, a snapshot restore and the targets read this one module, so a
 * guarantee checked at compile time cannot fall at swap time (ADR-046 D7).
 *
 * @module @pcl/compose/setting-comparisons
 */

import type * as AST from '../ast';
import {
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  OUTPUT_FORMATS,
  PERSONA_PROPERTY_ALIASES,
  canonicalPersonaProperty,
  TONES,
  VERBOSITY_LEVELS,
  type ComparisonOp,
} from '../types';
import { namedValueTrace, slotOfUse } from './named-values';
import type { EffectivePersona } from './persona-inheritance';

/** A literal value the compiler can fold. */
export type ConstantValue = number | string | boolean;

/**
 * Operators decided at compile time. `matches` is excluded on purpose:
 * evaluating an author's regular expression inside the compiler or the
 * language server would expose them to ReDoS. `in` needs a collection.
 */
export type VerifiableOperator = '==' | '!=' | '<' | '<=' | '>' | '>=';

const VERIFIABLE_OPERATORS: ReadonlySet<ComparisonOp> = new Set<ComparisonOp>([
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
]);

export function isVerifiableOperator(
  operator: ComparisonOp
): operator is VerifiableOperator {
  return VERIFIABLE_OPERATORS.has(operator);
}

/** `declared <op> bound`, or undefined when the operands cannot be ordered. */
export function evaluateComparison(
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

export function formatConstant(value: ConstantValue): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

/** Longest word a runtime refusal repeats of a value it refused. */
const SHOWN_WORD_LIMIT = 64;

/**
 * A refused value as a runtime refusal shows it. A number, a boolean and a
 * vocabulary word are shown; a text (`intent`) never is — it may hold what an
 * operator typed or a template slot's host value (ADR-044 D9), and a refusal
 * is read by whoever reads the error and the log. Only its length is given.
 */
export function shownValue(value: unknown, field: string): string {
  if (typeof value !== 'string') return String(value);
  if (comparableSetting(field)?.kind !== 'word') {
    return `a text of ${value.length} characters`;
  }
  return value.length <= SHOWN_WORD_LIMIT
    ? JSON.stringify(value)
    : `${JSON.stringify(value.slice(0, SHOWN_WORD_LIMIT))}… (${value.length} characters)`;
}

/**
 * A literal, folded through parentheses and a sign: a bound, or the value of
 * a property that is not a setting. A setting's value is read as the runtime
 * applies it instead ({@link appliedSettingValue}).
 */
export function constantValueOf(
  expression: AST.Expression
): ConstantValue | undefined {
  switch (expression.kind) {
    case 'NumberLiteral':
    case 'StringLiteral':
    case 'BooleanLiteral':
      return expression.value;
    case 'ParenthesizedExpression':
      return constantValueOf(expression.expression);
    case 'UnaryExpression': {
      const argument = constantValueOf(expression.argument);
      const operator: string = expression.operator;
      if (typeof argument === 'number' && operator === '-') return -argument;
      if (typeof argument === 'number' && operator === '+') return argument;
      if (typeof argument === 'boolean' && operator === '!') return !argument;
      return undefined;
    }
    default:
      return undefined;
  }
}

/** What a comparable setting holds, and where the runtime keeps it. */
export interface ComparableSetting {
  readonly kind: 'number' | 'boolean' | 'word' | 'text';
  /** The `PersonaConfig` key the runtime applies the setting under. */
  readonly configKey: string;
  /** The closed vocabulary of a word setting; null for any other. */
  readonly vocabulary: readonly string[] | null;
}

/**
 * The persona settings a comparison can bound (ADR-046 D2): every setting of
 * `PERSONA_SETTING_PROPERTIES` that holds one comparable value the runtime
 * applies. `provider`, `lock` and `autonomous` are not among them: the first
 * is a host registry key the host may rebind (`setPersonaProvider`) without
 * the file, so a bound on it would be checked at load and never again; the
 * other two hold a human reason, not a setting.
 */
export const COMPARABLE_SETTINGS: Readonly<Record<string, ComparableSetting>> =
  {
    intent: {
      kind: 'text',
      configKey: 'intent',
      vocabulary: null,
    },
    tone: { kind: 'word', configKey: 'tone', vocabulary: TONES },
    depth: {
      kind: 'word',
      configKey: 'depth',
      vocabulary: DEPTH_LEVELS,
    },
    verbosity: {
      kind: 'word',
      configKey: 'verbosity',
      vocabulary: VERBOSITY_LEVELS,
    },
    output_format: {
      kind: 'word',
      configKey: 'outputFormat',
      vocabulary: OUTPUT_FORMATS,
    },
    context: {
      kind: 'word',
      configKey: 'contextSize',
      vocabulary: CONTEXT_SIZES,
    },
    temperature: {
      kind: 'number',
      configKey: 'temperature',
      vocabulary: null,
    },
    max_tokens: {
      kind: 'number',
      configKey: 'maxTokens',
      vocabulary: null,
    },
    max_capability_rounds: {
      kind: 'number',
      configKey: 'capabilityRounds',
      vocabulary: null,
    },
    prompt_cache: {
      kind: 'boolean',
      configKey: 'promptCache',
      vocabulary: null,
    },
  };

/** A vocabulary word as the runtime applies it: bare or quoted. */
export function settingWord(expression: AST.Expression | null): string | null {
  if (expression?.kind === 'Identifier') return expression.name;
  if (expression?.kind === 'StringLiteral') return expression.value;
  return null;
}

/** A numeric setting as the runtime applies it: a number literal only. */
export function settingNumber(
  expression: AST.Expression | null
): number | null {
  return expression?.kind === 'NumberLiteral' ? expression.value : null;
}

/**
 * The value the runtime applies for a setting written as `expression`, or
 * undefined when it applies none — read exactly as `applyProperty` reads it,
 * so a comparison is never judged on a value the persona does not run with
 * (`max_tokens: (4000)` is applied as nothing, and judged as nothing).
 */
export function appliedSettingValue(
  setting: ComparableSetting,
  expression: AST.Expression
): ConstantValue | undefined {
  switch (setting.kind) {
    case 'number':
      return settingNumber(expression) ?? undefined;
    case 'boolean':
      return expression.kind === 'BooleanLiteral'
        ? expression.value
        : undefined;
    case 'text':
      return expression.kind === 'StringLiteral' ? expression.value : undefined;
    case 'word':
      return settingWord(expression) ?? undefined;
  }
}

/**
 * The canonical spelling of a field (`maxTokens` is `max_tokens`), by the one
 * canonicalisation of persona properties (ADR-048 D1).
 */
export function canonicalField(field: string): string {
  return canonicalPersonaProperty(field);
}

export function comparableSetting(field: string): ComparableSetting | null {
  const canonical = canonicalField(field);
  return Object.hasOwn(COMPARABLE_SETTINGS, canonical)
    ? COMPARABLE_SETTINGS[canonical]!
    : null;
}

/** Every spelling a persona may declare `field` under. */
function spellingsOf(field: string): readonly string[] {
  const canonical = canonicalField(field);
  return [
    canonical,
    ...Object.keys(PERSONA_PROPERTY_ALIASES).filter(
      (alias) => PERSONA_PROPERTY_ALIASES[alias] === canonical
    ),
  ];
}

/**
 * One comparison a persona runs under: its own, an ancestor's, or a skill's
 * precondition on it. Plain data, so a persona state stays serialisable.
 */
export interface ComparisonConstraint {
  /** Canonical spelling (`max_tokens`, never `maxTokens`). */
  readonly field: string;
  readonly op: VerifiableOperator;
  readonly value: ConstantValue;
  /** The skill that places it on its host (ADR-046), or null for a persona's own. */
  readonly skill: string | null;
  /**
   * The ancestor whose declaration attached it — its `constraints { }` or its
   * `requires(...)` — or null for the persona itself (ADR-046 D4).
   */
  readonly via: string | null;
}

/** Why a skill's comparison cannot be a precondition (ADR-046 D2, D5). */
export type PreconditionProblem =
  | { readonly kind: 'field' }
  | { readonly kind: 'operator' }
  | { readonly kind: 'bound' }
  | {
      readonly kind: 'type';
      readonly setting: ComparableSetting;
    }
  | {
      readonly kind: 'vocabulary';
      readonly given: string;
      readonly allowed: readonly string[];
    };

type ExprConstraint = Extract<AST.ConstraintItem, { kind: 'ExprConstraint' }>;

/** The problem of a skill's comparison, or null when it is a precondition. */
export function preconditionProblem(
  item: ExprConstraint
): PreconditionProblem | null {
  const setting = comparableSetting(item.field.name);
  if (setting === null) return { kind: 'field' };
  if (!isVerifiableOperator(item.op)) return { kind: 'operator' };
  const bound = constantValueOf(item.value);
  if (bound === undefined) return { kind: 'bound' };
  return valueProblem(setting, item.op, bound);
}

function valueProblem(
  setting: ComparableSetting,
  op: VerifiableOperator,
  bound: ConstantValue
): PreconditionProblem | null {
  const ordering = op !== '==' && op !== '!=';
  const expected =
    setting.kind === 'number'
      ? 'number'
      : setting.kind === 'boolean'
        ? 'boolean'
        : 'string';
  if (typeof bound !== expected || (ordering && setting.kind !== 'number')) {
    return { kind: 'type', setting };
  }
  if (
    setting.vocabulary !== null &&
    !setting.vocabulary.includes(bound as string)
  ) {
    return {
      kind: 'vocabulary',
      given: bound as string,
      allowed: setting.vocabulary,
    };
  }
  return null;
}

/** A skill's comparison as the precondition it places, or null when refused. */
export function preconditionOf(
  item: ExprConstraint,
  skill: string
): ComparisonConstraint | null {
  if (preconditionProblem(item) !== null) return null;
  return {
    field: canonicalField(item.field.name),
    op: item.op as VerifiableOperator,
    value: constantValueOf(item.value)!,
    skill,
    via: null,
  };
}

/**
 * A persona's own comparison, when it can be judged — a verifiable operator
 * and a constant bound. One that cannot is the analyzer's E_SEMANTIC_014
 * warning, and is not carried: it is enforced by nothing, and says so.
 */
export function ownComparisonOf(
  item: ExprConstraint,
  via: string | null
): ComparisonConstraint | null {
  if (!isVerifiableOperator(item.op)) return null;
  const bound = constantValueOf(item.value);
  if (bound === undefined) return null;
  return {
    field: canonicalField(item.field.name),
    op: item.op,
    value: bound,
    skill: null,
    via,
  };
}

/** What a comparison says of one effective persona. */
export type ComparisonOutcome =
  | { readonly kind: 'holds'; readonly actual: ConstantValue }
  | {
      readonly kind: 'violated';
      readonly actual: ConstantValue;
      readonly property: AST.PropertyDeclaration;
    }
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'not-constant';
      readonly property: AST.PropertyDeclaration;
    };

/** The persona's effective value of `field`, as the runtime applies it. */
export function effectiveValueOf(
  effective: EffectivePersona,
  field: string
):
  | { readonly property: null }
  | {
      readonly property: AST.PropertyDeclaration;
      /** The ancestor it is inherited from, or null for the persona's own. */
      readonly from: string | null;
      readonly value: ConstantValue | undefined;
    } {
  const spellings = spellingsOf(field);
  const entry = effective.members.find(
    (candidate) =>
      candidate.member.kind === 'PropertyDeclaration' &&
      spellings.includes(candidate.member.name.name)
  );
  if (entry === undefined) return { property: null };
  const property = entry.member as AST.PropertyDeclaration;
  const setting = comparableSetting(field);
  return {
    property,
    from: entry.from,
    value:
      property.initializer === null || readsHole(effective, property)
        ? undefined
        : setting !== null
          ? appliedSettingValue(setting, property.initializer)
          : constantValueOf(property.initializer),
  };
}

/**
 * True for a template's property that reads a slot, resolved as the family
 * (ADR-044): its text holds the hole, not a value. Only an agent's
 * resolution, with the host's values folded in, has one.
 */
function readsHole(
  effective: EffectivePersona,
  property: AST.PropertyDeclaration
): boolean {
  if (effective.agent !== null || property.initializer === null) return false;
  const trace = namedValueTrace(property.initializer);
  return trace?.uses.some((use) => slotOfUse(use) !== null) ?? false;
}

/**
 * Judges one comparison at the persona's effective value. Operands that
 * cannot be ordered are a violation: a check that cannot run is refused, not
 * passed (fail closed).
 */
export function judgeComparison(
  constraint: ComparisonConstraint,
  effective: EffectivePersona
): ComparisonOutcome {
  const found = effectiveValueOf(effective, constraint.field);
  if (found.property === null) return { kind: 'absent' };
  if (found.value === undefined) {
    return { kind: 'not-constant', property: found.property };
  }
  return evaluateComparison(found.value, constraint.op, constraint.value) ===
    true
    ? { kind: 'holds', actual: found.value }
    : { kind: 'violated', actual: found.value, property: found.property };
}

export function describeComparison(constraint: ComparisonConstraint): string {
  return `${constraint.field} ${constraint.op} ${formatConstant(constraint.value)}`;
}

/**
 * How the comparison reached the persona (ADR-046 D4): `requires(Bounded)`,
 * `requires(Bounded) inherited from Base`, `its own constraints`,
 * `constraints inherited from Base`.
 */
export function attachmentPath(constraint: ComparisonConstraint): string {
  if (constraint.skill !== null) {
    return constraint.via === null
      ? `requires(${constraint.skill})`
      : `requires(${constraint.skill}) inherited from ${constraint.via}`;
  }
  return constraint.via === null
    ? 'its own constraints'
    : `constraints inherited from ${constraint.via}`;
}

/**
 * The refusal of a load, a swap or a target build, with its code — or null
 * when the outcome lets the persona run.
 *
 * A precondition fails closed on a value the file does not state (ADR-046
 * D5). A persona's own comparison on a value that is not a constant is the
 * analyzer's warning, and is not refused here either.
 */
export function comparisonRefusal(
  persona: string,
  constraint: ComparisonConstraint,
  outcome: ComparisonOutcome
): string | null {
  const rule = describeComparison(constraint);
  const path = attachmentPath(constraint);
  switch (outcome.kind) {
    case 'holds':
      return null;
    case 'violated':
      return constraint.skill !== null
        ? `Persona "${persona}" cannot compose skill "${constraint.skill}" through ${path}: its precondition ${rule} is not met — ${constraint.field} is ${shownValue(outcome.actual, constraint.field)}. ` +
            `Set ${constraint.field} on "${persona}" to a value that satisfies it, or stop requiring "${constraint.skill}" (E_SEMANTIC_159).`
        : `Persona "${persona}": constraint ${rule} (${path}) is violated — ${constraint.field} is ${shownValue(outcome.actual, constraint.field)}. ` +
            `Change ${constraint.field} or relax the constraint (E_SEMANTIC_013).`;
    case 'absent':
      return constraint.skill !== null
        ? `Persona "${persona}" cannot compose skill "${constraint.skill}" through ${path}: its precondition ${rule} needs "${persona}" to declare ${constraint.field}, and it declares none — the runtime default is not a declaration. ` +
            `Declare ${constraint.field} with a literal that satisfies ${rule} (E_SEMANTIC_160).`
        : `Persona "${persona}": constraint ${rule} (${path}) names ${constraint.field}, which the persona does not declare. ` +
            `Declare ${constraint.field}, or constrain a field it declares (E_TYPE_004).`;
    case 'not-constant':
      return constraint.skill !== null
        ? `Persona "${persona}" cannot compose skill "${constraint.skill}" through ${path}: its precondition ${rule} cannot be decided, because ${constraint.field} on "${persona}" is not a compile-time constant. ` +
            `Declare ${constraint.field} with a literal that satisfies ${rule} (E_SEMANTIC_160).`
        : null;
  }
}

/**
 * The first comparison a set of values about to be applied breaks — a
 * `configure`, a carried session setting, a snapshot restore — keyed by
 * `PersonaConfig` key. Only the keys present are judged: the others were
 * judged when the persona was built. A value set to nothing is a violation:
 * the comparison was asked of a value, and none would be left.
 */
export function configuredViolation(
  comparisons: readonly ComparisonConstraint[],
  applied: object
): {
  readonly constraint: ComparisonConstraint;
  readonly actual: unknown;
} | null {
  const values = applied as Readonly<Record<string, unknown>>;
  for (const constraint of comparisons) {
    const setting = comparableSetting(constraint.field);
    if (setting === null || !Object.hasOwn(values, setting.configKey)) continue;
    const actual = values[setting.configKey];
    const holds =
      (typeof actual === 'number' && Number.isFinite(actual)) ||
      typeof actual === 'string' ||
      typeof actual === 'boolean'
        ? evaluateComparison(actual, constraint.op, constraint.value) === true
        : false;
    if (!holds) return { constraint, actual };
  }
  return null;
}
