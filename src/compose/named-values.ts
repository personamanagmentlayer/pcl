/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Named values folded into the literals they name (ADR-042)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A constant (`const Company = "Acme"`), an enum member (`Channel.Email`,
 * `Review::Channel.Email`) and a template (`` `Help ${Company}` ``) are names
 * for literals. Every consumer past the analyzer — the runtime, the five
 * targets, the condition evaluator — reads the literal this pass writes in
 * their place, and none of them knows the spelling. One fold, two callers:
 *
 * - **load** (`resolveNamedValues`, from `programAsLoaded` and `Runtime.load`):
 *   a site that names nothing throws, its code in the message — a program
 *   nobody analysed fails where it is loaded, never where a value is read;
 * - **analysis** (`analyzeNamedValues`, from the analyzer): every refusal is
 *   returned with its code and span, and a refused site is left as a
 *   placeholder the analyzer knows not to report twice.
 *
 * Resolution is the analyzer's, through `compose/scope` (ADR-041 D3), behind
 * a {@link NameResolver} the analyzer extends with what its imports bind.
 *
 * **Persona constants bind late** (D4). A name read in a persona body
 * resolves first among the persona's constants — its own and those it
 * inherits — then lexically. A member that read one is folded here with the
 * persona's own constants, and linked to its source: `resolveEffectivePersona`
 * re-folds an inherited one with the inheritor's constants
 * ({@link effectiveNamedValues}), so `PythonReviewer` inherits an intent that
 * says Python. Which names bind late is fixed where the member is written: a
 * name the writing persona resolved lexically stays lexical in every
 * descendant, so a child that adds a constant captures nothing.
 *
 * **Bounded** (D6). A constant that cites others is an alias, and aliases
 * amplify: the size of a value is summed from the sizes of its parts before
 * any string is built, a chain deeper than `NAMED_VALUE_LIMITS` is refused
 * before the recursion grows, and a cycle is refused where it closes. Every
 * constant is folded once per binding (memoized): linear in the result.
 *
 * Pure but for one module-level `WeakMap` keyed by the folded AST, which a
 * collected AST releases.
 *
 * @module pcl/compose/named-values
 */

import type * as AST from '../ast';
import {
  enumMemberValue,
  literalExpressionOf,
  unfoldedNamedValue,
} from '../ast';
import { expressionToSource } from '../loader/expression-source';
import { isAralDiscriminator, isAralSection } from '../semantic/aral-persona';
import {
  CONDITION_VALUE_NAMES,
  ErrorCode,
  IDENTITY_TEXT_PROPERTIES,
  NAMED_VALUE_LIMITS,
  PROMPT_TEXT_LIMITS,
  bareWordVocabulary,
  identitySitesText,
  isIdentityProperty,
  isIdentityTextProperty,
  type ErrorCodeType,
  type Span,
} from '../types';
import { derivedProgram } from './analysed';
import { slotHoleText, slotSpec, type SlotSpec } from './slot-shape';
import {
  bareNameHint,
  describePathRefusal,
  indexProgramScopes,
  resolveDeclarationName,
  type DeclarationScope,
  type ProgramScopes,
  type ScopedNode,
} from './scope';

// ─────────────────────────────────────────────────────────────────────────────
//                                 Contracts
// ─────────────────────────────────────────────────────────────────────────────

/** One refusal of the fold, as the analyzer reports it. */
export interface NamedValueProblem {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
}

/** A named value a fold read, with where it is declared. */
export interface NamedValueUse {
  /** The name as written at the reference. */
  readonly name: string;
  /** Its canonical key, or `Persona.name` for a persona constant. */
  readonly key: string;
  /** The persona declaring it, for a persona constant; null otherwise. */
  readonly from: string | null;
  readonly declaration: AST.ConstDeclaration | AST.EnumDeclaration;
  /** The value it folded to, where it was read. */
  readonly value: AST.Expression;
}

/** What a folded node was folded from, for `pcl explain` and the LSP. */
export interface NamedValueTrace {
  /** The expression as written. */
  readonly source: AST.Expression;
  /** Every named value it read, transitively, each once. */
  readonly uses: readonly NamedValueUse[];
}

/** Where a name is written, opaque to the fold: the resolver's own scope. */
export type NameSite = object;

export type NameResolution =
  | {
      readonly kind: 'const';
      readonly key: string;
      readonly declaration: AST.ConstDeclaration;
      /** Where the constant's own value resolves its names. */
      readonly site: NameSite;
    }
  | {
      readonly kind: 'enum';
      readonly key: string;
      readonly declaration: AST.EnumDeclaration;
    }
  /** A declaration that holds no value: a persona, a team, a type, a module. */
  | { readonly kind: 'other'; readonly key: string; readonly what: string }
  /** A path refused past its head (E_SEMANTIC_137). */
  | {
      readonly kind: 'refused';
      readonly code: ErrorCodeType;
      readonly message: string;
      readonly suggestion: string;
    }
  | { readonly kind: 'unknown'; readonly hint: string | null };

/**
 * How names resolve for a fold. The program's own scopes answer
 * ({@link programNameResolver}); the analyzer wraps them with what its
 * imports bind (ADR-037).
 */
export interface NameResolver {
  resolve(segments: readonly string[], site: NameSite): NameResolution;
  /** The persona `persona` extends, from where it is declared, with its site. */
  parent(
    persona: AST.PersonaDeclaration,
    site: NameSite
  ): {
    readonly declaration: AST.PersonaDeclaration;
    readonly site: NameSite;
    readonly resolver: NameResolver;
  } | null;
}

/** One constant of a program, for `E_SEMANTIC_064`. */
export interface DeclaredConstant {
  /** The declaration as written. */
  readonly declaration: AST.ConstDeclaration;
  readonly key: string;
  /** The persona it is a parameter of, or null for a file or module constant. */
  readonly persona: AST.PersonaDeclaration | null;
  /** Exported — itself, or the persona it belongs to. */
  readonly exported: boolean;
}

export interface NamedValueAnalysis {
  /** The program with every resolvable site folded. */
  readonly program: AST.Program;
  readonly problems: readonly NamedValueProblem[];
  /** Spans of sites refused and left as a placeholder (one diagnostic each). */
  readonly refusedSpans: ReadonlySet<string>;
  /**
   * Constants some site read, transitively, as written — or named where the
   * read was refused: refused once, never also reported unread.
   */
  readonly used: ReadonlySet<AST.ConstDeclaration>;
  /**
   * Parameters some site named (ADR-043), the refused reads included, for the
   * same reason: a parameter read where it may not be is E_SEMANTIC_150, and
   * not also E_SEMANTIC_064.
   */
  readonly usedParams: ReadonlySet<AST.ParamDeclaration>;
  /**
   * Slots some site named (ADR-044), refused reads included: a slot read
   * where it may not be is E_SEMANTIC_155, and not also E_SEMANTIC_064.
   */
  readonly usedSlots: ReadonlySet<AST.SlotDeclaration>;
  readonly constants: readonly DeclaredConstant[];
  /** Each folded value site, by `spanKey`, with what it was folded from. */
  readonly sites: ReadonlyMap<string, NamedValueTrace>;
}

type Mode = 'load' | 'analysis';

/** `"Review::Channel"` for a path's segments. */
function written(segments: readonly string[]): string {
  return segments.join('::');
}

export function spanKey(span: Span): string {
  return `${span.start.offset}:${span.end.offset}`;
}

// ─────────────────────────────────────────────────────────────────────────────
//                     The program's own scopes as a resolver
// ─────────────────────────────────────────────────────────────────────────────

const KIND_WORDS: Readonly<Record<string, string>> = {
  PersonaDeclaration: 'a persona',
  TeamDeclaration: 'a team',
  WorkflowDeclaration: 'a workflow',
  SkillDeclaration: 'a skill',
  TypeDeclaration: 'a type',
  InterfaceDeclaration: 'an interface',
  ModuleDeclaration: 'a module',
  CapabilityDeclaration: 'a capability',
  RouterDeclaration: 'a router',
  ExperimentDeclaration: 'an experiment',
  StateMachineDeclaration: 'a state machine',
  FunctionDeclaration: 'a capability',
};

/** What a declaration of `kind` is, in a sentence: "a persona". */
export function declarationKindWord(kind: string): string {
  return KIND_WORDS[kind] ?? 'a declaration';
}

/**
 * Names resolved in one program by ADR-041 D3, from the scope they are
 * written in. A site is a scope of {@link indexProgramScopes}.
 */
export function programNameResolver(scopes: ProgramScopes): NameResolver {
  const resolver: NameResolver = {
    resolve(segments, site) {
      const from = site as DeclarationScope<ScopedNode>;
      const resolved = resolveDeclarationName(from, segments);
      if (!resolved.ok) {
        if (resolved.reason === 'unknown-head') {
          return {
            kind: 'unknown',
            hint:
              segments.length === 1
                ? bareNameHint(from, segments[0] ?? '')
                : null,
          };
        }
        const diagnostic = describePathRefusal(resolved);
        return diagnostic === null
          ? { kind: 'unknown', hint: null }
          : { kind: 'refused', ...diagnostic };
      }
      const declaration = resolved.entry.declaration;
      if (declaration.kind === 'ConstDeclaration') {
        return {
          kind: 'const',
          key: resolved.key,
          declaration: declaration as AST.ConstDeclaration,
          site: scopes.scopeOf(declaration) ?? resolved.holder,
        };
      }
      if (declaration.kind === 'EnumDeclaration') {
        return {
          kind: 'enum',
          key: resolved.key,
          declaration: declaration as AST.EnumDeclaration,
        };
      }
      return {
        kind: 'other',
        key: resolved.key,
        what: declarationKindWord(declaration.kind),
      };
    },
    parent(persona, site) {
      if (persona.extends == null) return null;
      const segments = persona.extends.typeName.parts.map((part) => part.name);
      const resolved = resolveDeclarationName(
        site as DeclarationScope<ScopedNode>,
        segments
      );
      if (
        !resolved.ok ||
        resolved.entry.declaration.kind !== 'PersonaDeclaration'
      ) {
        return null;
      }
      const declaration = resolved.entry.declaration as AST.PersonaDeclaration;
      return {
        declaration,
        site: scopes.scopeOf(declaration) ?? resolved.holder,
        resolver,
      };
    },
  };
  return resolver;
}

// ─────────────────────────────────────────────────────────────────────────────
//                       Late binding of persona constants
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A persona member as written, and where its names resolve: what an
 * inheritor needs to fold it again with its own constants (D4).
 */
interface LateBinding {
  readonly source: AST.PersonaMember;
  readonly owner: string;
  readonly site: NameSite;
  readonly resolver: NameResolver;
  /** The persona-constant names visible where the member is written. */
  readonly visible: ReadonlySet<string>;
  readonly mode: Mode;
}

/**
 * Folded persona member → its binding. Every persona constant has one, and
 * every property that read a persona constant.
 */
const LATE = new WeakMap<object, LateBinding>();

/** Folded node → what it was folded from. */
const TRACES = new WeakMap<object, NamedValueTrace>();

/** What `node` was folded from, or undefined when it was written as is. */
export function namedValueTrace(node: object): NamedValueTrace | undefined {
  return TRACES.get(node);
}

/**
 * A folded workflow condition as a document writes it: each enum member the
 * fold made its name goes back to the member it was (`Channel.Sms`). That is
 * the one spelling a condition compares an enum with (ADR-043 D7, F-U4) — a
 * name written as a string is refused — so a re-read document names the
 * member, as its source did, and re-folds to the same condition.
 */
export function conditionAsWritten(expr: AST.Expression): AST.Expression {
  const trace = TRACES.get(expr);
  if (
    trace !== undefined &&
    expr.kind === 'StringLiteral' &&
    trace.source.kind === 'MemberExpression' &&
    trace.source.property.name === expr.value
  ) {
    return trace.source;
  }
  switch (expr.kind) {
    case 'BinaryExpression': {
      const left = conditionAsWritten(expr.left);
      const right = conditionAsWritten(expr.right);
      return left === expr.left && right === expr.right
        ? expr
        : { ...expr, left, right };
    }
    case 'UnaryExpression': {
      const argument = conditionAsWritten(expr.argument);
      return argument === expr.argument ? expr : { ...expr, argument };
    }
    case 'ParenthesizedExpression': {
      const expression = conditionAsWritten(expr.expression);
      return expression === expr.expression ? expr : { ...expr, expression };
    }
    case 'ArrayExpression': {
      let changed = false;
      const elements = expr.elements.map((element) => {
        if (element === null || element.kind === 'SpreadElement')
          return element;
        const next = conditionAsWritten(element);
        if (next !== element) changed = true;
        return next;
      });
      return changed ? { ...expr, elements } : expr;
    }
    case 'CallExpression': {
      let changed = false;
      const args = expr.arguments.map((argument) => {
        if (argument.kind === 'SpreadElement') return argument;
        const next = conditionAsWritten(argument);
        if (next !== argument) changed = true;
        return next;
      });
      return changed ? { ...expr, arguments: args } : expr;
    }
    default:
      return expr;
  }
}

/** One persona constant in an effective persona's table. */
interface PersonaEntry {
  readonly name: string;
  /**
   * The declaration as written — for a parameter, the constant it stands
   * for under the table's binding: `const language = Language.Python`.
   */
  readonly declaration: AST.ConstDeclaration;
  /** The persona declaring it. */
  readonly from: string;
  readonly site: NameSite;
  readonly resolver: NameResolver | null;
  readonly visible: ReadonlySet<string>;
  /** The parameter this entry is (ADR-043), as written; null for a constant. */
  readonly param: AST.ParamDeclaration | null;
  /** The slot this entry is (ADR-044), as written; null otherwise. */
  readonly slot: AST.SlotDeclaration | null;
  /**
   * A parameter whose enum could not be resolved: refused once where it is
   * declared, and read nowhere as a value (its reads are not reported again).
   */
  readonly refused: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
//                     Persona parameters (ADR-043 D1, D5)
// ─────────────────────────────────────────────────────────────────────────────

/** Synthetic constant → the parameter it stands for. */
const PARAM_OF = new WeakMap<AST.ConstDeclaration, AST.ParamDeclaration>();

/**
 * Parameter → its constant per member, so one binding is one object: a
 * trace, a `used` set and a memo keyed by declaration see the same one.
 */
const PARAM_CONSTANTS = new WeakMap<
  AST.ParamDeclaration,
  Map<string, AST.ConstDeclaration>
>();

/** The parameter a folded use stands for, or null for a constant or member. */
export function paramOfUse(use: NamedValueUse): AST.ParamDeclaration | null {
  return use.declaration.kind === 'ConstDeclaration'
    ? (PARAM_OF.get(use.declaration) ?? null)
    : null;
}

/** `Language` / `Review::Language` — the segments a parameter's type names. */
export function paramTypeSegments(
  param: AST.ParamDeclaration
): readonly string[] | null {
  return param.type.kind === 'TypeReference' &&
    param.type.typeArguments.length === 0
    ? param.type.typeName.parts.map((part) => part.name)
    : null;
}

/** The member a default names — `Language.TypeScript` → `TypeScript`. */
export function defaultMemberName(param: AST.ParamDeclaration): string | null {
  return param.default?.kind === 'MemberExpression'
    ? param.default.property.name
    : null;
}

/**
 * `const language = Language.Python` for `param language: Language` bound to
 * `Python`: the constant a parameter is under one binding, read by the fold
 * as any persona constant is.
 */
function paramConstant(
  param: AST.ParamDeclaration,
  member: string
): AST.ConstDeclaration {
  let byMember = PARAM_CONSTANTS.get(param);
  if (byMember === undefined) {
    byMember = new Map();
    PARAM_CONSTANTS.set(param, byMember);
  }
  const existing = byMember.get(member);
  if (existing !== undefined) return existing;
  const segments = paramTypeSegments(param) ?? [];
  const span = param.default?.span ?? param.type.span;
  const parts = segments.map(
    (name): AST.Identifier => ({ kind: 'Identifier', name, span })
  );
  const object: AST.Identifier | AST.QualifiedIdentifier =
    parts.length === 1
      ? parts[0]!
      : { kind: 'QualifiedIdentifier', parts, span };
  const constant: AST.ConstDeclaration = {
    kind: 'ConstDeclaration',
    modifiers: [],
    id: param.id,
    type: param.type,
    value: {
      kind: 'MemberExpression',
      object,
      property: { kind: 'Identifier', name: member, span },
      optional: false,
      span,
    },
    source: null,
    span: param.span,
  };
  PARAM_OF.set(constant, param);
  byMember.set(member, constant);
  return constant;
}

// ─────────────────────────────────────────────────────────────────────────────
//                        Template slots (ADR-044 D1, D7)
// ─────────────────────────────────────────────────────────────────────────────

/** Synthetic constant → the slot it stands for. */
const SLOT_OF = new WeakMap<AST.ConstDeclaration, AST.SlotDeclaration>();

/** Slot → the constant its hole folds to, so a family is one object. */
const SLOT_HOLES = new WeakMap<AST.SlotDeclaration, AST.ConstDeclaration>();

/** The slot a folded use stands for, or null for anything else. */
export function slotOfUse(use: NamedValueUse): AST.SlotDeclaration | null {
  return use.declaration.kind === 'ConstDeclaration'
    ? (SLOT_OF.get(use.declaration) ?? null)
    : null;
}

/**
 * The constant a slot is under one binding: `const customer = "Acme Corp"`
 * for an agent (the host's value, validated by `runtime/slot-values` before
 * it reaches here), or the typed hole of the template's family —
 * `⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩` — when no agent is bound. The
 * family is what a target emits and what the analyzer checks; a template is
 * never run under it.
 */
function slotConstant(
  slot: AST.SlotDeclaration,
  value: string | undefined
): AST.ConstDeclaration {
  if (value === undefined) {
    const hole = SLOT_HOLES.get(slot);
    if (hole !== undefined) return hole;
  }
  const text = value ?? slotHoleText(slot);
  const constant: AST.ConstDeclaration = {
    kind: 'ConstDeclaration',
    modifiers: [],
    id: slot.id,
    type: null,
    value: {
      kind: 'StringLiteral',
      value: text,
      raw: JSON.stringify(text),
      span: slot.span,
    },
    source: null,
    span: slot.span,
  };
  SLOT_OF.set(constant, slot);
  if (value === undefined) SLOT_HOLES.set(slot, constant);
  return constant;
}

/**
 * A slot entry folded: its literal, and the use that says a slot was read —
 * the trace every restriction of D4 reads. The size of a hole is its bound,
 * not the length of its placeholder text: what the family bounds is the
 * value an agent will hold (D7).
 */
function foldedSlot(entry: PersonaEntry): Folded {
  const slot = entry.slot!;
  const value = constantValue(entry.declaration);
  const hole = SLOT_HOLES.get(slot) === entry.declaration;
  const bound = slotSpec(slot)?.max ?? 0;
  return {
    value,
    size: hole ? Math.max(literalSize(value), bound) : literalSize(value),
    uses: [
      {
        name: entry.name,
        key: `${entry.from}.${entry.name}`,
        from: entry.from,
        declaration: entry.declaration,
        value,
      },
    ],
    late: true,
    depth: 1,
  };
}

/** A slot's table entry under one binding: its value, or its hole. */
function slotEntry(
  slot: AST.SlotDeclaration,
  from: string,
  site: NameSite,
  visible: ReadonlySet<string>,
  value: string | undefined
): PersonaEntry {
  return {
    name: slot.id.name,
    declaration: slotConstant(slot, value),
    from,
    site,
    // A literal folds to itself: no resolver is needed to read it.
    resolver: null,
    visible,
    param: null,
    slot,
    refused: false,
  };
}

/** What a parameter's type resolves to where it is declared. */
type ParamEnum =
  | {
      readonly ok: true;
      readonly key: string;
      readonly enum: AST.EnumDeclaration;
    }
  | {
      readonly ok: false;
      readonly code: ErrorCodeType;
      readonly message: string;
      readonly suggestion: string;
      /** Already refused by the parser (a type that is no reference). */
      readonly reported: boolean;
    };

function resolveParamEnum(
  param: AST.ParamDeclaration,
  resolver: NameResolver,
  site: NameSite
): ParamEnum {
  const segments = paramTypeSegments(param);
  const name = param.id.name;
  const notAnEnum = (what: string, reported = false): ParamEnum => ({
    ok: false,
    code: ErrorCode.SEMANTIC_PARAM_NOT_AN_ENUM,
    message: `Parameter '${name}' is typed ${what}, which is not an enum`,
    suggestion: `declare \`enum E { … }\` of the allowed values: a parameter chooses among declared values — enum E { A = "a", B = "b" } then param ${name}: E`,
    reported,
  });
  if (segments === null) {
    // A union, a literal, a shape: the parser refused it by its form. A
    // generic reference names no enum either, and the parser let it by.
    return param.type.kind === 'TypeReference'
      ? notAnEnum('with a generic type')
      : notAnEnum('with a type', true);
  }
  const found = resolver.resolve(segments, site);
  switch (found.kind) {
    case 'enum':
      return { ok: true, key: found.key, enum: found.declaration };
    case 'unknown':
      if (segments.length === 1 && isBuiltinTypeName(segments[0]!)) {
        return notAnEnum(segments[0]!);
      }
      return {
        ok: false,
        code: ErrorCode.TYPE_UNKNOWN,
        message: `Parameter '${name}' is typed '${written(segments)}', which names nothing visible here`,
        suggestion:
          found.hint ??
          `Declare the enum it chooses among — enum ${segments[segments.length - 1] ?? 'E'} { … } — or import it`,
        reported: false,
      };
    case 'refused':
      return {
        ok: false,
        code: found.code,
        message: found.message,
        suggestion: found.suggestion,
        reported: false,
      };
    case 'const':
      return notAnEnum(`'${written(segments)}', a constant`);
    case 'other':
      return segments.length === 1 && isBuiltinTypeName(segments[0]!)
        ? notAnEnum(`'${segments[0]!}'`)
        : notAnEnum(`'${written(segments)}', ${found.what}`);
  }
}

/** Names a type reference can carry that no declaration supplies. */
function isBuiltinTypeName(name: string): boolean {
  return [
    'String',
    'Int',
    'Integer',
    'Float',
    'Number',
    'Bool',
    'Boolean',
    'Duration',
    'Any',
    'Null',
    'Array',
    'Map',
  ].includes(name);
}

/** The persona constants one effective persona sees, nearest declaration winning. */
class PersonaTable {
  readonly entries = new Map<string, PersonaEntry>();
  readonly memo = new Map<PersonaEntry, Folded | null>();
  constructor(readonly persona: string) {}
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  The fold
// ─────────────────────────────────────────────────────────────────────────────

/** A constant value: a literal, or a list or mapping of them. */
interface Folded {
  readonly value: AST.Expression;
  /** Its size in UTF-16 units, as a prompt or a document would carry it. */
  readonly size: number;
  readonly uses: readonly NamedValueUse[];
  readonly late: boolean;
  /**
   * The longest chain of constants it was reached through — a property of
   * the value, not of the order the fold met the constants in, so the bound
   * holds however the file is arranged.
   */
  readonly depth: number;
}

/** A value site after the fold: constants replaced, the rest as written. */
interface Rewritten {
  readonly expression: AST.Expression;
  readonly uses: readonly NamedValueUse[];
  readonly late: boolean;
}

interface Env {
  readonly site: NameSite;
  readonly resolver: NameResolver;
  readonly table: PersonaTable | null;
  readonly visible: ReadonlySet<string>;
  /**
   * Where a persona constant may be read (D4.3): the value of a property, or
   * of another persona constant. Null when it may; otherwise what the site
   * is, for E_SEMANTIC_147.
   */
  readonly personaRefusal: string | null;
  /**
   * Inside a workflow condition (`when:`, an `if` step, a loop bound): an
   * enum member folds to its name, the data a run carries (F-U4).
   */
  readonly condition?: boolean;
}

/** A value refused in load mode: the program was never analysed. */
class NamedValueRefusal extends Error {}

/**
 * The value a constant names. A `const X from "…"` receives the file's text
 * from `expandTextSources` before any fold (ADR-066 D1); one that reaches a
 * fold without it was never read — an AST handed to a runtime past the
 * loader — and is refused here, never folded as an empty text.
 */
export function constantValue(
  declaration: AST.ConstDeclaration
): AST.Expression {
  if (declaration.value !== null) return declaration.value;
  throw new NamedValueRefusal(
    `${ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED}: const ${declaration.id.name} reads "${declaration.source?.specifier.value ?? ''}", and nothing read it. ` +
      'Load the program with loadProgramFile(), or compile(source, { textSources }): a file is read by the loader, never by the fold'
  );
}

const NOTHING: readonly NamedValueUse[] = [];

function mergeUses(
  ...lists: readonly (readonly NamedValueUse[])[]
): readonly NamedValueUse[] {
  const nonEmpty = lists.filter((list) => list.length > 0);
  if (nonEmpty.length === 0) return NOTHING;
  if (nonEmpty.length === 1) return nonEmpty[0]!;
  const seen = new Set<object>();
  const out: NamedValueUse[] = [];
  for (const list of nonEmpty) {
    for (const use of list) {
      if (seen.has(use.declaration)) continue;
      seen.add(use.declaration);
      out.push(use);
    }
  }
  return out;
}

function literalSize(literal: AST.Expression): number {
  switch (literal.kind) {
    case 'StringLiteral':
      return literal.value.length;
    case 'NumberLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'DurationLiteral':
      return expressionToSource(literal).length;
    default:
      return 0;
  }
}

function withSpan<T extends AST.Expression>(value: T, span: Span): T {
  return value.span === span ? value : { ...value, span };
}

function isScalar(value: AST.Expression): boolean {
  return (
    value.kind === 'StringLiteral' ||
    value.kind === 'NumberLiteral' ||
    value.kind === 'BooleanLiteral' ||
    value.kind === 'DurationLiteral'
  );
}

/** The text a scalar interpolates as: a string's value, any other's source. */
function interpolationText(value: AST.Expression): string {
  return value.kind === 'StringLiteral'
    ? value.value
    : expressionToSource(value);
}

/** A placeholder for a refused template: its source, so analysis goes on. */
function templatePlaceholder(template: AST.TemplateLiteral): AST.StringLiteral {
  let text: string;
  try {
    text = expressionToSource(template).slice(1, -1);
  } catch {
    text = template.quasis.map((quasi) => quasi.value).join('');
  }
  return {
    kind: 'StringLiteral',
    value: text,
    raw: JSON.stringify(text),
    span: template.span,
  };
}

class Folder {
  readonly problems: NamedValueProblem[] = [];
  readonly refusedSpans = new Set<string>();
  readonly used = new Set<AST.ConstDeclaration>();
  readonly usedParams = new Set<AST.ParamDeclaration>();
  readonly usedSlots = new Set<AST.SlotDeclaration>();
  readonly sites = new Map<string, NamedValueTrace>();
  private readonly memo = new Map<AST.ConstDeclaration, Folded | null>();
  /** The constants being folded, outermost first: a cycle, a depth. */
  private readonly stack: AST.ConstDeclaration[] = [];

  constructor(readonly mode: Mode) {}

  report(
    code: ErrorCodeType,
    message: string,
    suggestion: string,
    span: Span
  ): void {
    if (this.mode === 'load') {
      throw new NamedValueRefusal(`${code}: ${message}. ${suggestion}`);
    }
    this.refusedSpans.add(spanKey(span));
    this.problems.push({ code, message, suggestion, span });
  }

  /**
   * A construct the analyzer refuses with its own code (ADR-025 D2): in
   * analysis it is not refused twice — its span is only marked — and a load
   * refuses it like any value that is not constant.
   */
  refusedElsewhere(expr: AST.Expression): null {
    if (this.mode === 'load') {
      return this.notConstantLoad(expr);
    }
    this.refusedSpans.add(spanKey(expr.span));
    return null;
  }

  private notConstantLoad(expr: AST.Expression): null {
    throw new NamedValueRefusal(
      `${ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT}: ${expr.kind} is not a constant value`
    );
  }

  /**
   * A name resolved to `entry` at a read that is refused: it is read, and
   * reported once — never also as unread (E_SEMANTIC_064).
   */
  private markNamed(entry: PersonaEntry): void {
    if (entry.param !== null) this.usedParams.add(entry.param);
    else if (entry.slot !== null) this.usedSlots.add(entry.slot);
    else this.used.add(entry.declaration);
  }

  private namedUnlessFolded(
    entry: PersonaEntry,
    folded: Folded | null
  ): Folded | null {
    if (folded === null) this.markNamed(entry);
    return folded;
  }

  markUsed(uses: readonly NamedValueUse[]): void {
    for (const use of uses) {
      const param = paramOfUse(use);
      const slot = slotOfUse(use);
      if (param !== null) this.usedParams.add(param);
      else if (slot !== null) this.usedSlots.add(slot);
      else if (use.declaration.kind === 'ConstDeclaration') {
        this.used.add(use.declaration);
      }
    }
  }

  // ── Names ────────────────────────────────────────────────────────────────

  /** A name at a reference: a persona constant first (D4), then lexical. */
  private lookup(
    segments: readonly string[],
    env: Env
  ):
    | NameResolution
    | { readonly kind: 'persona'; readonly entry: PersonaEntry } {
    const name = segments[0] ?? '';
    if (segments.length === 1 && env.table !== null && env.visible.has(name)) {
      const entry = env.table.entries.get(name);
      if (entry !== undefined) return { kind: 'persona', entry };
    }
    return env.resolver.resolve(segments, env.site);
  }

  /** A persona constant's value in `table`, folded once. */
  foldPersonaEntry(
    entry: PersonaEntry,
    table: PersonaTable,
    span: Span
  ): Folded | null {
    if (entry.refused) {
      // Refused once, where the parameter is declared (E_SEMANTIC_149, or
      // its type naming nothing): a read is not reported again.
      if (this.mode === 'load') {
        throw new NamedValueRefusal(
          `${ErrorCode.SEMANTIC_PARAM_NOT_AN_ENUM}: parameter '${entry.name}' of ${entry.from} chooses among no enum`
        );
      }
      this.refusedSpans.add(spanKey(span));
      return null;
    }
    if (table.memo.has(entry)) return table.memo.get(entry)!;
    if (entry.slot !== null) {
      const folded = foldedSlot(entry);
      table.memo.set(entry, folded);
      return folded;
    }
    if (entry.resolver === null) {
      // A persona nobody folded (an AST built past the loader): a literal is
      // its own value, anything else cannot be read here.
      const value = constantValue(entry.declaration);
      const folded = isConstantLiteral(value)
        ? {
            value,
            size: literalSize(value),
            uses: NOTHING,
            late: true,
            depth: 1,
          }
        : null;
      table.memo.set(entry, folded);
      return folded;
    }
    const folded = this.guarded(entry.declaration, span, () =>
      this.foldConstant(constantValue(entry.declaration), {
        site: entry.site,
        resolver: entry.resolver!,
        table,
        visible: entry.visible,
        personaRefusal: null,
      })
    );
    const result =
      folded === null || !this.withinDepth(folded, entry.declaration, span)
        ? null
        : {
            ...folded,
            uses: mergeUses(
              [
                {
                  name: entry.name,
                  key: `${entry.from}.${entry.name}`,
                  from: entry.from,
                  declaration: entry.declaration,
                  value: folded.value,
                },
              ],
              folded.uses
            ),
            late: true,
            depth: folded.depth + 1,
          };
    table.memo.set(entry, result);
    return result;
  }

  /** A file or module constant's value, folded once. */
  foldLexical(
    declaration: AST.ConstDeclaration,
    site: NameSite,
    resolver: NameResolver,
    key: string,
    span: Span
  ): Folded | null {
    if (this.memo.has(declaration)) return this.memo.get(declaration)!;
    const folded = this.guarded(declaration, span, () =>
      this.foldConstant(constantValue(declaration), {
        site,
        resolver,
        table: null,
        visible: EMPTY,
        personaRefusal: 'a file or module constant',
      })
    );
    const result =
      folded === null || !this.withinDepth(folded, declaration, span)
        ? null
        : {
            ...folded,
            uses: mergeUses(
              [
                {
                  name: declaration.id.name,
                  key,
                  from: null,
                  declaration,
                  value: folded.value,
                },
              ],
              folded.uses
            ),
            depth: folded.depth + 1,
          };
    this.memo.set(declaration, result);
    return result;
  }

  /**
   * E_SEMANTIC_144 when reading `declaration` would make a chain longer than
   * the bound — counted on the value, so it does not depend on which
   * constant of the chain the fold met first.
   */
  private withinDepth(
    folded: Folded,
    declaration: AST.ConstDeclaration,
    span: Span
  ): boolean {
    if (folded.depth + 1 <= NAMED_VALUE_LIMITS.maxReferenceDepth) return true;
    this.report(
      ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
      `Constant '${declaration.id.name}' is reached through a chain of ${folded.depth + 1} constants, deeper than ${NAMED_VALUE_LIMITS.maxReferenceDepth}`,
      `Write one of the constants in the chain as a literal; a chain of references is bounded at ${NAMED_VALUE_LIMITS.maxReferenceDepth}`,
      span
    );
    return false;
  }

  /** Cycle and depth around one constant's fold (D6). */
  private guarded(
    declaration: AST.ConstDeclaration,
    span: Span,
    fold: () => Folded | null
  ): Folded | null {
    const at = this.stack.indexOf(declaration);
    if (at >= 0) {
      // Listed from its first declaration in the file, whichever constant
      // the fold entered it by: one cycle, one diagnostic.
      const found = this.stack.slice(at);
      const first = [...found].sort(
        (a, b) => a.span.start.offset - b.span.start.offset
      )[0]!;
      const start = found.indexOf(first);
      const cycle = [...found.slice(start), ...found.slice(0, start)];
      this.report(
        ErrorCode.SEMANTIC_CONSTANT_CYCLE,
        `Constant '${first.id.name}' reads itself: ${[...cycle, first].map((entry) => entry.id.name).join(' → ')}`,
        'A constant names a value fixed before anything runs, so no chain of constants may come back to where it started. Write one of them as a literal',
        first.id.span
      );
      for (const member of cycle) this.memo.set(member, null);
      return null;
    }
    if (this.stack.length >= NAMED_VALUE_LIMITS.maxReferenceDepth) {
      this.report(
        ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
        `Constant '${declaration.id.name}' is reached through ${this.stack.length} constants, deeper than ${NAMED_VALUE_LIMITS.maxReferenceDepth}: ${this.stack.map((entry) => entry.id.name).join(' → ')}`,
        `Write one of the constants in the chain as a literal; a chain of references is bounded at ${NAMED_VALUE_LIMITS.maxReferenceDepth}`,
        span
      );
      return null;
    }
    this.stack.push(declaration);
    try {
      return fold();
    } finally {
      this.stack.pop();
    }
  }

  // ── Constant expressions ─────────────────────────────────────────────────

  /**
   * A constant expression (D1): a literal, a template, a constant, an enum
   * member, or a list or mapping of them. Anything else is E_SEMANTIC_145.
   */
  foldConstant(expr: AST.Expression, env: Env): Folded | null {
    switch (expr.kind) {
      case 'StringLiteral':
      case 'NumberLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral':
      case 'DurationLiteral':
        return {
          value: expr,
          size: literalSize(expr),
          uses: NOTHING,
          late: false,
          depth: 0,
        };
      case 'UnaryExpression':
        // `-1` is a number as written, not an operation.
        if (
          expr.operator === '-' &&
          expr.prefix &&
          expr.argument.kind === 'NumberLiteral'
        ) {
          const value: AST.NumberLiteral = {
            kind: 'NumberLiteral',
            value: -expr.argument.value,
            raw: `-${expr.argument.raw}`,
            span: expr.span,
          };
          return {
            value,
            size: value.raw.length,
            uses: NOTHING,
            late: false,
            depth: 0,
          };
        }
        return this.notConstant(expr, 'an operator');
      case 'TemplateLiteral':
        return this.foldTemplate(expr, env);
      case 'Identifier':
        return this.foldName([expr.name], expr.span, env, 'value');
      case 'PathExpression':
        return this.foldName(
          expr.path.parts.map((part) => part.name),
          expr.span,
          env,
          'value'
        );
      case 'MemberExpression':
        return this.foldMember(expr, env, 'value');
      case 'ArrayExpression':
        return this.foldList(expr, env);
      case 'ObjectExpression':
        return this.foldMapping(expr, env);
      case 'BinaryExpression':
      case 'ParenthesizedExpression':
        return this.notConstant(expr, 'an operator');
      case 'CallExpression':
        return this.notConstant(expr, 'a call');
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'IndexExpression':
      case 'ConditionalExpression':
      case 'AssignmentExpression':
      case 'MatchExpression':
      case 'IfExpression':
      case 'CommandExpression':
      case 'SpreadElement':
        return this.refusedElsewhere(expr);
    }
  }

  private notConstant(expr: AST.Expression, what: string): null {
    this.report(
      ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT,
      `A constant's value is ${what}: a constant names a literal, fixed at compile time`,
      'Write the literal itself — a string, a number, a boolean, a duration, a template, another constant or an enum member, or a list or mapping of them. A computation lives in the project, declared with fn (ADR-026)',
      expr.span
    );
    return null;
  }

  private foldList(expr: AST.ArrayExpression, env: Env): Folded | null {
    const values: AST.Expression[] = [];
    let size = expr.elements.length;
    let uses: readonly NamedValueUse[] = NOTHING;
    let late = false;
    let depth = 0;
    for (const element of expr.elements) {
      if (element === null || element.kind === 'SpreadElement') {
        return this.notConstant(expr, 'a list with a hole or a spread');
      }
      const folded = this.foldConstant(element, env);
      if (folded === null) return null;
      size += folded.size;
      uses = mergeUses(uses, folded.uses);
      late ||= folded.late;
      depth = Math.max(depth, folded.depth);
      values.push(folded.value);
    }
    if (!this.withinSize(size, expr.span)) return null;
    return {
      value: { kind: 'ArrayExpression', elements: values, span: expr.span },
      size,
      uses,
      late,
      depth,
    };
  }

  private foldMapping(expr: AST.ObjectExpression, env: Env): Folded | null {
    const properties: AST.ObjectProperty[] = [];
    let size = 0;
    let uses: readonly NamedValueUse[] = NOTHING;
    let late = false;
    let depth = 0;
    for (const property of expr.properties) {
      if (property.kind !== 'ObjectKeyValueProperty') {
        return this.notConstant(expr, 'a mapping with a computed entry');
      }
      const folded = this.foldConstant(property.value, env);
      if (folded === null) return null;
      const key = property.key;
      size +=
        folded.size +
        (key.kind === 'Identifier'
          ? key.name.length
          : key.kind === 'StringLiteral'
            ? key.value.length
            : String(key.value).length);
      uses = mergeUses(uses, folded.uses);
      late ||= folded.late;
      depth = Math.max(depth, folded.depth);
      properties.push({ ...property, value: folded.value });
    }
    if (!this.withinSize(size, expr.span)) return null;
    return {
      value: { kind: 'ObjectExpression', properties, span: expr.span },
      size,
      uses,
      late,
      depth,
    };
  }

  /**
   * The text this fold has folded so far, summed over every template it
   * builds and every value site a constant reaches (ADR-066 D4): a constant
   * read at forty sites is forty copies in what the program sends, and a
   * template is counted before it is built, so no bound is checked after
   * the memory is spent.
   */
  private programTotal = 0;
  private programBreached = false;

  /**
   * E_SEMANTIC_144 when the program's folded total exceeds its bound —
   * reported once, at the site that crosses it; every later site is refused
   * without a second diagnostic.
   */
  withinProgram(size: number, span: Span): boolean {
    if (this.programBreached) return false;
    this.programTotal += size;
    if (this.programTotal <= PROMPT_TEXT_LIMITS.maxProgramFoldedLength) {
      return true;
    }
    this.programBreached = true;
    this.report(
      ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
      `The values this program folds add up to ${this.programTotal} characters, beyond the bound of ${PROMPT_TEXT_LIMITS.maxProgramFoldedLength}`,
      'A constant is copied wherever it is read: read a long text once, or shorten it',
      span
    );
    return false;
  }

  /** E_SEMANTIC_144 when `size` exceeds the bound; computed before building. */
  private withinSize(size: number, span: Span): boolean {
    if (size <= NAMED_VALUE_LIMITS.maxFoldedLength) return true;
    this.report(
      ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
      `This value folds to ${size} characters, beyond the bound of ${NAMED_VALUE_LIMITS.maxFoldedLength}`,
      'A constant that cites others repeats them: shorten the text, or stop citing the same constant several times over',
      span
    );
    return false;
  }

  /**
   * A name read as a value — bare, a path, inside a constant or a template.
   * `where` words the refusal: in a template a non-value is E_SEMANTIC_141,
   * elsewhere E_SEMANTIC_145.
   */
  private foldName(
    segments: readonly string[],
    span: Span,
    env: Env,
    where: 'value' | 'template'
  ): Folded | null {
    const name = written(segments);
    const found = this.lookup(segments, env);
    const notAValue = (what: string, suggestion: string): null => {
      this.report(
        where === 'template'
          ? ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME
          : ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT,
        `'${name}' is ${what}, not a value`,
        suggestion,
        span
      );
      return null;
    };
    switch (found.kind) {
      case 'persona':
        if (env.personaRefusal !== null && found.entry.slot !== null) {
          this.markNamed(found.entry);
          this.report(
            ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY,
            `Slot '${name}' is read in ${env.personaRefusal}: a host value may shape what an agent says, never what it may do`,
            `Read a slot in ${IDENTITY_TEXT_PROPERTIES.join(' or ')} only — intent: \`… \${${name}} …\`. A constraint, a policy or a setting is the same for every agent of a template`,
            span
          );
          return null;
        }
        if (env.personaRefusal !== null && found.entry.param !== null) {
          this.markNamed(found.entry);
          this.report(
            ErrorCode.SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY,
            `Parameter '${name}' is read in ${env.personaRefusal}: a runtime choice may change what a persona says, never what it may do`,
            `Read a parameter in ${identitySitesText()}, or bind it to a capability argument — fn f(x: E = ` +
              name +
              '). A constraint, a policy or a setting is the same for every variant',
            span
          );
          return null;
        }
        if (env.personaRefusal !== null) {
          this.markNamed(found.entry);
          this.report(
            ErrorCode.SEMANTIC_PERSONA_CONSTANT_OUT_OF_PROPERTY,
            `Persona constant '${name}' is read in ${env.personaRefusal}: a persona constant is read only in the value of a property`,
            'Declare it at the top of the file or in a module: a child may redefine a persona constant, and an inherited constraint must not change under it',
            span
          );
          return null;
        }
        return this.namedUnlessFolded(
          found.entry,
          this.foldPersonaEntry(found.entry, env.table!, span)
        );
      case 'const': {
        const folded = this.foldLexical(
          found.declaration,
          found.site,
          env.resolver,
          found.key,
          span
        );
        // Read where its value is refused: refused once, not also unread.
        // A folded read is marked by its consumer, transitively (markUsed).
        if (folded === null) this.used.add(found.declaration);
        return folded;
      }
      case 'enum':
        return notAValue(
          'an enum',
          `Name one of its members: ${name}.${found.declaration.members[0]?.name.name ?? 'Member'}`
        );
      case 'other':
        return notAValue(
          found.what,
          where === 'template'
            ? `A template substitutes a constant or an enum member. Declare const X = "…" and write \${X}`
            : 'A constant names a literal; a declaration is named where a reference is expected (members:, extends, a step), never as a value'
        );
      case 'refused':
        this.report(found.code, found.message, found.suggestion, span);
        return null;
      case 'unknown': {
        if (
          segments.length === 1 &&
          (CONDITION_VALUE_NAMES as readonly string[]).includes(name)
        ) {
          this.report(
            where === 'template'
              ? ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME
              : ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT,
            `'${name}' is a runtime value: a ${where === 'template' ? 'template' : 'constant'} is folded at compile time, and a run's values never enter a prompt's text — a host's value enters only through a template slot, at instantiation (ADR-044)`,
            'A value known only at run time is read by a workflow condition (when:, if, a loop bound), never folded into a prompt',
            span
          );
          return null;
        }
        this.report(
          ErrorCode.TYPE_UNKNOWN,
          `'${name}' names no constant or enum member visible here`,
          found.hint ??
            `Declare it — const ${segments[segments.length - 1] ?? name} = "…" — or quote the text: "${name}"`,
          span
        );
        return null;
      }
    }
  }

  /** `Channel.Email`, `Review::Channel.Email` — or a member read into a constant. */
  private foldMember(
    expr: AST.MemberExpression,
    env: Env,
    where: 'value' | 'template'
  ): Folded | null {
    const object = expr.object;
    const segments =
      object.kind === 'QualifiedIdentifier'
        ? object.parts.map((part) => part.name)
        : object.kind === 'Identifier'
          ? [object.name]
          : null;
    if (segments === null || expr.optional) {
      return this.notConstantOrSubstitution(expr, where);
    }
    const found = this.lookup(segments, env);
    const name = written(segments);
    if (found.kind === 'enum') {
      const member = found.declaration.members.find(
        (candidate) => candidate.name.name === expr.property.name
      );
      if (member === undefined) {
        this.report(
          ErrorCode.TYPE_MISSING_PROPERTY,
          `Enum ${found.key} has no member '${expr.property.name}'`,
          `Its members: ${found.declaration.members.map((entry) => entry.name.name).join(', ')}`,
          expr.property.span
        );
        return null;
      }
      const value = enumMemberValue(member);
      if (value === null) {
        this.report(
          ErrorCode.SEMANTIC_ENUM_VALUE_NOT_LITERAL,
          `'${name}.${expr.property.name}': the member's value is not a string, integer or boolean literal`,
          'Give the member a literal value',
          expr.span
        );
        return null;
      }
      // In a workflow condition a member is compared with what a run carries:
      // its name (ADR-043 D7, F-U4). Everywhere else — a setting, a text —
      // it folds to its value, as ADR-042 has it.
      const literal = literalExpressionOf(
        env.condition === true ? member.name.name : value,
        expr.span
      );
      return {
        value: literal,
        size: literalSize(literal),
        uses: [
          {
            name: `${name}.${expr.property.name}`,
            key: `${found.key}.${expr.property.name}`,
            from: null,
            declaration: found.declaration,
            value: literal,
          },
        ],
        late: false,
        depth: 0,
      };
    }
    if (found.kind === 'const' || found.kind === 'persona') {
      // Named, if not read as written: refused once, not also as unread.
      if (found.kind === 'const') this.used.add(found.declaration);
      else this.markNamed(found.entry);
      this.report(
        ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME,
        `'${name}.${expr.property.name}' reads into constant '${name}': a constant is read whole`,
        `Declare the part you need as its own constant — const ${expr.property.name} = … — and read that`,
        expr.span
      );
      return null;
    }
    if (found.kind === 'refused') {
      this.report(found.code, found.message, found.suggestion, expr.span);
      return null;
    }
    if (found.kind === 'unknown') {
      if (
        segments.length === 1 &&
        (CONDITION_VALUE_NAMES as readonly string[]).includes(name)
      ) {
        return this.foldName(segments, object.span, env, where);
      }
      // A path names an enum member or nothing (ADR-041 A5); a bare head
      // that names nothing is not a member read either.
      if (segments.length > 1 || where === 'template') {
        this.report(
          ErrorCode.TYPE_UNKNOWN,
          `'${name}.${expr.property.name}': no declaration named '${segments[0] ?? name}' is visible where the value is written`,
          found.hint ??
            'Name an enum member — Channel.Email or Review::Channel.Email — declared or imported here',
          expr.span
        );
        return null;
      }
    }
    if (found.kind === 'other' && segments.length > 1) {
      this.report(
        ErrorCode.TYPE_MISSING_PROPERTY,
        `'${name}.${expr.property.name}': '${found.key}' is ${found.what}, not an enum — a path in a value names an enum member or a constant`,
        `Name a member of an enum, e.g. ${name.split('::')[0] ?? name}::Channel.Email`,
        expr.span
      );
      return null;
    }
    return this.notConstantOrSubstitution(expr, where);
  }

  private notConstantOrSubstitution(
    expr: AST.Expression,
    where: 'value' | 'template'
  ): null {
    if (where === 'value') return this.notConstant(expr, 'a member read');
    return this.notASubstitution(expr);
  }

  // ── Templates ────────────────────────────────────────────────────────────

  private notASubstitution(expr: AST.Expression): null {
    const what =
      expr.kind === 'TemplateLiteral'
        ? 'a nested template'
        : expr.kind === 'StringLiteral' ||
            expr.kind === 'NumberLiteral' ||
            expr.kind === 'BooleanLiteral' ||
            expr.kind === 'NullLiteral' ||
            expr.kind === 'DurationLiteral'
          ? 'a literal'
          : expr.kind === 'CallExpression'
            ? 'a call'
            : expr.kind === 'MemberExpression'
              ? 'a member read'
              : 'an expression';
    this.report(
      ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME,
      `\${…} holds ${what}: a template substitutes a name, never computes`,
      expr.kind === 'StringLiteral'
        ? 'Write the text itself, outside the ${…}'
        : "Declare const X = … and write ${X} — or ${Enum.Member}. A template is folded at compile time; a run's values never enter a prompt's text — a host's value enters only through a template slot (ADR-044)",
      expr.span
    );
    return null;
  }

  /** `` `…${Name}…` `` as one string; every size summed before it is built. */
  foldTemplate(template: AST.TemplateLiteral, env: Env): Folded | null {
    const texts: string[] = [];
    let size = 0;
    let uses: readonly NamedValueUse[] = NOTHING;
    let late = false;
    let depth = 0;
    let refused = false;
    for (const quasi of template.quasis) size += quasi.value.length;

    for (const expr of template.expressions) {
      let folded: Folded | null;
      switch (expr.kind) {
        case 'Identifier':
          folded = this.foldName([expr.name], expr.span, env, 'template');
          break;
        case 'PathExpression':
          folded = this.foldName(
            expr.path.parts.map((part) => part.name),
            expr.span,
            env,
            'template'
          );
          break;
        case 'MemberExpression':
          folded = this.foldMember(expr, env, 'template');
          break;
        case 'FunctionExpression':
        case 'ArrowFunctionExpression':
        case 'IndexExpression':
        case 'ConditionalExpression':
        case 'AssignmentExpression':
        case 'MatchExpression':
        case 'IfExpression':
        case 'CommandExpression':
        case 'SpreadElement':
          folded = this.refusedElsewhere(expr);
          break;
        default:
          folded = this.notASubstitution(expr);
      }
      if (folded === null) {
        refused = true;
        texts.push('');
        continue;
      }
      if (!isScalar(folded.value)) {
        // Read, if not interpolated: refused once, not also as unread.
        this.markUsed(folded.uses);
        this.report(
          ErrorCode.SEMANTIC_TEMPLATE_VALUE_NOT_SCALAR,
          `\${…} reads ${folded.value.kind === 'NullLiteral' ? 'null' : folded.value.kind === 'ArrayExpression' ? 'a list' : 'a mapping'}, which has no single text`,
          'Interpolate one element: declare it as its own constant',
          expr.span
        );
        refused = true;
        texts.push('');
        continue;
      }
      const text = interpolationText(folded.value);
      // A slot's hole counts as its bound, every other value as its text.
      size += Math.max(text.length, folded.size);
      uses = mergeUses(uses, folded.uses);
      late ||= folded.late;
      depth = Math.max(depth, folded.depth);
      texts.push(text);
    }
    // Refused for one part: the parts that folded were read all the same,
    // and are not reported unread on top of the refusal.
    if (
      refused ||
      !this.withinSize(size, template.span) ||
      !this.withinProgram(size, template.span)
    ) {
      this.markUsed(uses);
      return null;
    }

    let value = '';
    template.quasis.forEach((quasi, index) => {
      value += quasi.value;
      if (index < texts.length) value += texts[index];
    });
    const literal: AST.StringLiteral = {
      kind: 'StringLiteral',
      value,
      raw: JSON.stringify(value),
      span: template.span,
    };
    return { value: literal, size, uses, late, depth };
  }

  // ── Value sites ──────────────────────────────────────────────────────────

  /**
   * A value position (D3): each constant, path and template replaced by its
   * literal, everything else as written — a vocabulary word, a runtime read
   * in a condition. An enum member is replaced in load mode; the analyzer
   * types it where it is written.
   */
  rewriteValue(expr: AST.Expression, env: Env): Rewritten {
    switch (expr.kind) {
      case 'Identifier': {
        const found = this.lookup([expr.name], env);
        if (found.kind !== 'persona' && found.kind !== 'const') {
          return { expression: expr, uses: NOTHING, late: false };
        }
        return this.constantAt(
          this.foldName([expr.name], expr.span, env, 'value'),
          expr
        );
      }
      case 'PathExpression':
        return this.constantAt(this.foldPath(expr, env), expr);
      case 'TemplateLiteral': {
        const folded = this.foldTemplate(expr, env);
        if (folded === null) {
          return {
            expression: templatePlaceholder(expr),
            uses: NOTHING,
            late: false,
          };
        }
        return this.constantAt(folded, expr);
      }
      case 'MemberExpression':
        return this.rewriteMember(expr, env);
      case 'ArrayExpression': {
        let uses: readonly NamedValueUse[] = NOTHING;
        let late = false;
        let changed = false;
        const elements = expr.elements.map((element) => {
          if (element === null || element.kind === 'SpreadElement') {
            return element;
          }
          const next = this.rewriteValue(element, env);
          uses = mergeUses(uses, next.uses);
          late ||= next.late;
          if (next.expression !== element) changed = true;
          return next.expression;
        });
        return {
          expression: changed ? { ...expr, elements } : expr,
          uses,
          late,
        };
      }
      case 'ObjectExpression': {
        let uses: readonly NamedValueUse[] = NOTHING;
        let late = false;
        let changed = false;
        const properties = expr.properties.map((property) => {
          if (property.kind !== 'ObjectKeyValueProperty') return property;
          const next = this.rewriteValue(property.value, env);
          uses = mergeUses(uses, next.uses);
          late ||= next.late;
          if (next.expression === property.value) return property;
          changed = true;
          return { ...property, value: next.expression };
        });
        return {
          expression: changed ? { ...expr, properties } : expr,
          uses,
          late,
        };
      }
      case 'BinaryExpression': {
        const left = this.rewriteValue(expr.left, env);
        const right = this.rewriteValue(expr.right, env);
        return {
          expression:
            left.expression === expr.left && right.expression === expr.right
              ? expr
              : { ...expr, left: left.expression, right: right.expression },
          uses: mergeUses(left.uses, right.uses),
          late: left.late || right.late,
        };
      }
      case 'UnaryExpression': {
        const argument = this.rewriteValue(expr.argument, env);
        return {
          expression:
            argument.expression === expr.argument
              ? expr
              : { ...expr, argument: argument.expression },
          uses: argument.uses,
          late: argument.late,
        };
      }
      case 'ParenthesizedExpression': {
        const inner = this.rewriteValue(expr.expression, env);
        return {
          expression:
            inner.expression === expr.expression
              ? expr
              : { ...expr, expression: inner.expression },
          uses: inner.uses,
          late: inner.late,
        };
      }
      case 'CallExpression': {
        // The callee is a function name of the condition vocabulary, never a
        // value: only the arguments are read.
        let uses: readonly NamedValueUse[] = NOTHING;
        let late = false;
        let changed = false;
        const args = expr.arguments.map((argument) => {
          const next = this.rewriteValue(argument, env);
          uses = mergeUses(uses, next.uses);
          late ||= next.late;
          if (next.expression !== argument) changed = true;
          return next.expression;
        });
        return {
          expression: changed ? { ...expr, arguments: args } : expr,
          uses,
          late,
        };
      }
      // A literal is its own value; the rest are refused by the analyzer with
      // their own codes (ADR-025 D2), and nothing in them is read as a value.
      case 'StringLiteral':
      case 'NumberLiteral':
      case 'BooleanLiteral':
      case 'NullLiteral':
      case 'DurationLiteral':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'IndexExpression':
      case 'ConditionalExpression':
      case 'AssignmentExpression':
      case 'MatchExpression':
      case 'IfExpression':
      case 'CommandExpression':
      case 'SpreadElement':
        return { expression: expr, uses: NOTHING, late: false };
    }
  }

  private foldPath(expr: AST.PathExpression, env: Env): Folded | null {
    const segments = expr.path.parts.map((part) => part.name);
    const found = this.lookup(segments, env);
    if (found.kind === 'enum' || found.kind === 'other') {
      const what = found.kind === 'enum' ? 'an enum' : found.what;
      this.report(
        ErrorCode.TYPE_MISSING_PROPERTY,
        `'${written(segments)}' is ${what}, not a constant: a path in a value names a constant or an enum member`,
        found.kind === 'enum'
          ? `Name one of its members: ${written(segments)}.${found.declaration.members[0]?.name.name ?? 'Member'}`
          : 'Name a constant the module exports, e.g. Brand::Company',
        expr.span
      );
      return null;
    }
    return this.foldName(segments, expr.span, env, 'value');
  }

  /** A folded constant at a value site, with the site's span and trace. */
  private constantAt(folded: Folded | null, site: AST.Expression): Rewritten {
    if (folded === null || !this.withinProgram(folded.size, site.span)) {
      // Analysis only (load mode threw): the site stays as written, refused
      // once; a template became its source text above.
      return { expression: site, uses: NOTHING, late: false };
    }
    const expression = withSpan(folded.value, site.span);
    const trace = { source: site, uses: folded.uses };
    TRACES.set(expression, trace);
    this.sites.set(spanKey(site.span), trace);
    return { expression, uses: folded.uses, late: folded.late };
  }

  private rewriteMember(expr: AST.MemberExpression, env: Env): Rewritten {
    const object = expr.object;
    if (object.kind === 'QualifiedIdentifier') {
      // `Review::Channel.Email`. The analyzer types it where it is written
      // (ADR-041 A5); a load folds it, and refuses one that names nothing.
      if (this.mode === 'analysis') {
        return { expression: expr, uses: NOTHING, late: false };
      }
      return this.constantAt(this.foldMember(expr, env, 'value'), expr);
    }
    if (object.kind === 'Identifier' && !expr.optional) {
      const found = this.lookup([object.name], env);
      if (found.kind === 'const' || found.kind === 'persona') {
        this.foldMember(expr, env, 'value');
        return { expression: expr, uses: NOTHING, late: false };
      }
      if (found.kind === 'enum') {
        // A bare `Channel.Email` whose member does not exist is left as
        // written: the analyzer refuses it, and `x.y` may be a runtime read.
        if (this.mode === 'analysis') {
          return { expression: expr, uses: NOTHING, late: false };
        }
        const member = found.declaration.members.find(
          (candidate) => candidate.name.name === expr.property.name
        );
        const value = member === undefined ? null : enumMemberValue(member);
        if (value === null) {
          return { expression: expr, uses: NOTHING, late: false };
        }
        return this.constantAt(this.foldMember(expr, env, 'value'), expr);
      }
      return { expression: expr, uses: NOTHING, late: false };
    }
    const inner = this.rewriteValue(object, env);
    return {
      expression:
        inner.expression === object
          ? expr
          : { ...expr, object: inner.expression },
      uses: inner.uses,
      late: inner.late,
    };
  }
}

const EMPTY: ReadonlySet<string> = new Set();

function isConstantLiteral(value: AST.Expression): boolean {
  switch (value.kind) {
    case 'StringLiteral':
    case 'NumberLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'DurationLiteral':
      return true;
    case 'ArrayExpression':
      return value.elements.every(
        (element) =>
          element !== null &&
          element.kind !== 'SpreadElement' &&
          isConstantLiteral(element)
      );
    case 'ObjectExpression':
      return value.properties.every(
        (property) =>
          property.kind === 'ObjectKeyValueProperty' &&
          isConstantLiteral(property.value)
      );
    default:
      return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//                              The program walk
// ─────────────────────────────────────────────────────────────────────────────

/** Persona members whose expressions are read as a property's value. */
function personaRefusalFor(property: AST.PropertyDeclaration): string | null {
  const name = property.name.name;
  return isAralSection(name) || isAralDiscriminator(name)
    ? `ARAL section '${name}'`
    : null;
}

class ProgramFold {
  readonly constants: DeclaredConstant[] = [];

  constructor(
    readonly folder: Folder,
    readonly scopes: ProgramScopes,
    readonly resolver: NameResolver
  ) {}

  statements(
    statements: readonly AST.Statement[],
    site: NameSite
  ): readonly AST.Statement[] {
    let changed = false;
    const out = statements.map((statement) => {
      const next = this.statement(statement, site, false);
      if (next !== statement) changed = true;
      return next;
    });
    return changed ? out : statements;
  }

  private statement(
    statement: AST.Statement,
    site: NameSite,
    exported: boolean
  ): AST.Statement {
    switch (statement.kind) {
      case 'ConstDeclaration':
        return this.constant(statement, site, exported);
      case 'ExportDeclaration': {
        const inner = statement.declaration;
        if (inner === null) return statement;
        const next = this.statement(inner, site, true);
        return next === inner ? statement : { ...statement, declaration: next };
      }
      case 'ModuleDeclaration': {
        const inner = this.scopes.moduleScope(statement) ?? site;
        const body = this.statements(statement.body, inner);
        return body === statement.body ? statement : { ...statement, body };
      }
      case 'PersonaDeclaration':
        return this.persona(statement, site, exported);
      case 'EnumDeclaration':
        // An enum's own members are literals: nothing in them to resolve.
        return statement;
      default:
        return this.node(statement, this.lexicalEnv(site)) as AST.Statement;
    }
  }

  lexicalEnv(site: NameSite, personaRefusal = 'this position'): Env {
    return {
      site,
      resolver: this.resolver,
      table: null,
      visible: EMPTY,
      personaRefusal,
    };
  }

  /** A file or module constant, its value folded. */
  private constant(
    declaration: AST.ConstDeclaration,
    site: NameSite,
    exported: boolean
  ): AST.ConstDeclaration {
    const key = this.scopes.keyOf(declaration) ?? declaration.id.name;
    this.constants.push({
      declaration,
      key,
      persona: null,
      exported:
        exported ||
        (declaration.modifiers ?? []).some((entry) => entry.type === 'pub'),
    });
    this.refuseVocabularyName(declaration);
    const folded = this.folder.foldLexical(
      declaration,
      site,
      this.resolver,
      key,
      declaration.span
    );
    if (folded === null) return declaration;
    const value = folded.value;
    TRACES.set(value, {
      source: constantValue(declaration),
      uses: folded.uses,
    });
    return value === declaration.value
      ? declaration
      : { ...declaration, value };
  }

  /** E_SEMANTIC_148: a constant or parameter named like a bare word. */
  refuseVocabularyName(declaration: NamedMember): void {
    const vocabulary = bareWordVocabulary(declaration.id.name);
    if (vocabulary === null) return;
    this.folder.report(
      ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD,
      `${declaration.kind === 'ParamDeclaration' ? 'Parameter' : declaration.kind === 'SlotDeclaration' ? 'Slot' : 'Constant'} '${declaration.id.name}' is named like a word of the ${vocabulary} vocabulary`,
      `\`${declaration.id.name}\` is read bare as that word wherever it is written, so a constant of that name would change what those positions mean. Name it otherwise, e.g. ${declaration.id.name}Text`,
      declaration.id.span
    );
  }

  // ── Personas ─────────────────────────────────────────────────────────────

  private persona(
    decl: AST.PersonaDeclaration,
    site: NameSite,
    exported: boolean
  ): AST.PersonaDeclaration {
    const built = buildPersonaTable(decl, site, this.resolver, this.folder);
    const personaExported =
      exported || (decl.modifiers ?? []).some((entry) => entry.type === 'pub');

    let changed = false;
    const members = decl.body.members.map((member) => {
      const next = this.personaMember(
        member,
        decl,
        site,
        built,
        personaExported
      );
      if (next !== member) changed = true;
      return next;
    });
    return changed ? { ...decl, body: { ...decl.body, members } } : decl;
  }

  private personaMember(
    member: AST.PersonaMember,
    decl: AST.PersonaDeclaration,
    site: NameSite,
    built: BuiltTable,
    personaExported: boolean
  ): AST.PersonaMember {
    const { table, own } = built;
    if (member.kind === 'SlotDeclaration') {
      // Linked like a parameter (ADR-044 D1): an agent's fold reads it from
      // its source, with the host's value in its place.
      this.refuseVocabularyName(member);
      const next: AST.SlotDeclaration = { ...member };
      LATE.set(next, {
        source: member,
        owner: decl.id.name,
        site,
        resolver: this.resolver,
        visible: built.visible,
        mode: this.folder.mode,
      });
      return next;
    }
    if (member.kind === 'ParamDeclaration') {
      // Linked like a persona constant (ADR-043 D1): a descendant and a
      // variant read it from its source, where its enum resolves. A copy, so
      // each fold run keeps its own link.
      this.refuseVocabularyName(member);
      const next: AST.ParamDeclaration = { ...member };
      LATE.set(next, {
        source: member,
        owner: decl.id.name,
        site,
        resolver: this.resolver,
        visible: built.visible,
        mode: this.folder.mode,
      });
      return next;
    }
    if (member.kind === 'ConstDeclaration') {
      this.constants.push({
        declaration: member,
        key: `${decl.id.name}.${member.id.name}`,
        persona: decl,
        exported: personaExported,
      });
      this.refuseVocabularyName(member);
      const entry = own.get(member);
      if (entry === undefined) return member;
      const folded = this.folder.foldPersonaEntry(entry, table, member.span);
      const next: AST.ConstDeclaration =
        folded === null ? member : { ...member, value: folded.value };
      if (folded !== null) {
        TRACES.set(folded.value, {
          source: constantValue(member),
          uses: folded.uses,
        });
      }
      LATE.set(next, {
        source: member,
        owner: decl.id.name,
        site,
        resolver: this.resolver,
        visible: entry.visible,
        mode: this.folder.mode,
      });
      return next;
    }

    const env: Env = {
      site,
      resolver: this.resolver,
      table,
      visible: built.visible,
      personaRefusal: 'this position',
    };
    if (member.kind === 'PropertyDeclaration') {
      if (member.initializer === null) return member;
      const propertyEnv = { ...env, personaRefusal: personaRefusalFor(member) };
      if (member.name.name === 'provider') {
        this.refuseProviderConstant(member.initializer, propertyEnv);
        return member;
      }
      const rewritten = this.folder.rewriteValue(
        member.initializer,
        propertyEnv
      );
      this.folder.markUsed(rewritten.uses);
      refuseParamReads(this.folder, member, rewritten.uses);
      refuseSlotReads(this.folder, member, rewritten.uses);
      if (rewritten.expression === member.initializer) return member;
      const next: AST.PropertyDeclaration = {
        ...member,
        initializer: rewritten.expression,
      };
      if (rewritten.late) {
        LATE.set(next, {
          source: member,
          owner: decl.id.name,
          site,
          resolver: this.resolver,
          visible: built.visible,
          mode: this.folder.mode,
        });
      }
      return next;
    }
    if (member.kind === 'ConstraintBlock') {
      return this.node(member, {
        ...env,
        personaRefusal: 'a constraint',
      }) as AST.PersonaMember;
    }
    return this.node(member, env) as AST.PersonaMember;
  }

  /**
   * `provider: anthropic` names a host key, the one-source case of
   * `providers { anthropic }` (ADR-023): a reference, never a value, so no
   * constant is read there. A bare key that is also a visible constant would
   * read as one and is refused rather than guessed (E_SEMANTIC_148).
   */
  private refuseProviderConstant(value: AST.Expression, env: Env): void {
    if (value.kind !== 'Identifier') {
      const rewritten = this.folder.rewriteValue(value, env);
      this.folder.markUsed(rewritten.uses);
      return;
    }
    const entry =
      env.table !== null && env.visible.has(value.name)
        ? env.table.entries.get(value.name)
        : undefined;
    if (entry?.slot != null) {
      this.folder.usedSlots.add(entry.slot);
      this.folder.report(
        ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY,
        `Slot '${value.name}' is read in provider: a host value may shape what an agent says, never what it may do`,
        'Every agent of a template has the same provider: name the host key itself — provider: anthropic',
        value.span
      );
      return;
    }
    if (entry?.param != null) {
      this.folder.report(
        ErrorCode.SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY,
        `Parameter '${value.name}' is read in provider: a runtime choice may change what a persona says, never what it may do`,
        'Every variant of a persona has the same provider: name the host key itself — provider: anthropic',
        value.span
      );
      return;
    }
    const found =
      entry !== undefined
        ? 'persona'
        : env.resolver.resolve([value.name], env.site).kind;
    if (found !== 'const' && found !== 'persona') return;
    this.folder.report(
      ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD,
      `'${value.name}' after provider: is a host provider key, and a constant of that name is visible here`,
      `provider: names the host's registry key, never a value. Write the key quoted — provider: "${value.name}" — or rename the constant`,
      value.span
    );
  }

  // ── Every other node ─────────────────────────────────────────────────────

  /**
   * Structural, so a value position is reached wherever it sits: a property,
   * a constraint, a condition, a merge argument, a skill's instructions. A
   * name is never folded where it names a declaration — only the slots
   * below hold values.
   */
  node(node: unknown, env: Env): unknown {
    if (Array.isArray(node)) {
      let changed = false;
      const out = node.map((item) => {
        const next = this.node(item, env);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? out : node;
    }
    if (typeof node !== 'object' || node === null) return node;
    const kind = (node as { kind?: unknown }).kind;

    switch (kind) {
      case 'PropertyDeclaration': {
        const property = node as AST.PropertyDeclaration;
        return this.slot(property, 'initializer', property.initializer, env);
      }
      case 'WorkflowConditionDeclaration':
      case 'WorkflowConditionalExpr':
      case 'WorkflowLoopExpr':
        return this.slots(node as Record<string, unknown>, {
          ...env,
          condition: true,
        });
      case 'MergeArgument':
        return this.slots(node as Record<string, unknown>, env);
      case 'ConstraintBlock': {
        const block = node as AST.ConstraintBlock;
        let changed = false;
        const items = block.items.map((item) => {
          const next = this.constraint(item, env);
          if (next !== item) changed = true;
          return next;
        });
        return changed ? { ...block, items } : block;
      }
      case 'SkillInstructionsDeclaration': {
        const declaration = node as AST.SkillInstructionsDeclaration;
        if (declaration.instructions.kind !== 'TemplateLiteral') return node;
        const folded = this.folder.foldTemplate(declaration.instructions, {
          ...env,
          personaRefusal: "a skill's instructions",
        });
        const instructions =
          folded === null
            ? templatePlaceholder(declaration.instructions)
            : (folded.value as AST.StringLiteral);
        if (folded !== null) {
          this.folder.markUsed(folded.uses);
          TRACES.set(instructions, {
            source: declaration.instructions,
            uses: folded.uses,
          });
        }
        return { ...declaration, instructions };
      }
      case 'ConstDeclaration':
        // Anywhere but a file, a module or a persona body (D2): the parser
        // refuses it, and `findRefusedForms` refuses one built by hand.
        return node;
      case 'PersonaDeclaration':
        return this.persona(node as AST.PersonaDeclaration, env.site, false);
      case 'MemberExpression':
        // Outside a value slot only an enum member is read, as before.
        return this.folder.mode === 'load'
          ? this.folder.rewriteValue(node as AST.MemberExpression, env)
              .expression
          : node;
      case 'EnumDeclaration':
        return node;
      case 'ExperimentDeclaration': {
        // `seed:` is a value: a string, or a constant naming one (ADR-067
        // D6) — folded like any other, so the runtime reads the literal.
        const experiment = node as AST.ExperimentDeclaration;
        return this.slot(experiment, 'seed', experiment.seed, env);
      }
      case 'WorkflowStepArgument':
        // A step binds a parameter by a member's **name** (ADR-043 D5, D7):
        // folding `Rigor.Audit` to its value would lose the choice the step
        // makes. The runtime reads the member it names, checked against the
        // parameter's enum.
        return node;
    }

    let copy: Record<string, unknown> | null = null;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'span' || typeof value !== 'object' || value === null) {
        continue;
      }
      const next = this.node(value, env);
      if (next === value) continue;
      copy ??= { ...(node as Record<string, unknown>) };
      copy[key] = next;
    }
    return copy ?? node;
  }

  /** Each expression-valued field of a condition or merge argument. */
  private slots(node: Record<string, unknown>, env: Env): unknown {
    let copy: Record<string, unknown> | null = null;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'span' || typeof value !== 'object' || value === null) {
        continue;
      }
      const next = EXPRESSION_SLOTS.has(key)
        ? this.value(value as AST.Expression, env)
        : this.node(value, env);
      if (next === value) continue;
      copy ??= { ...node };
      copy[key] = next;
    }
    return copy ?? node;
  }

  private slot<T extends object>(
    node: T,
    key: keyof T & string,
    value: AST.Expression | null,
    env: Env
  ): T {
    if (value === null) return node;
    const next = this.value(value, env);
    return next === value ? node : { ...node, [key]: next };
  }

  private value(expr: AST.Expression, env: Env): AST.Expression {
    const rewritten = this.folder.rewriteValue(expr, env);
    this.folder.markUsed(rewritten.uses);
    return rewritten.expression;
  }

  private constraint(item: AST.ConstraintItem, env: Env): AST.ConstraintItem {
    switch (item.kind) {
      case 'StringConstraint':
      case 'BoundConstraint':
        return item;
      case 'ExprConstraint': {
        const value = this.value(item.value, env);
        return value === item.value ? item : { ...item, value };
      }
      case 'TemplateConstraint': {
        const folded = this.folder.foldTemplate(item.template, env);
        const text =
          folded === null
            ? templatePlaceholder(item.template).value
            : (folded.value as AST.StringLiteral).value;
        if (folded !== null) this.folder.markUsed(folded.uses);
        const out: AST.ConstraintItem =
          item.contract === null
            ? { kind: 'StringConstraint', value: text, span: item.span }
            : {
                kind: 'BoundConstraint',
                value: text,
                contract: item.contract,
                span: item.span,
              };
        TRACES.set(out, {
          source: item.template,
          uses: folded?.uses ?? NOTHING,
        });
        return out;
      }
    }
  }
}

/**
 * E_SEMANTIC_150 for every parameter a non-identity property reads, directly
 * or through a persona constant (ADR-043 D3): the trace's uses are
 * transitive, so a constant that reads a parameter carries its restriction.
 */
function refuseParamReads(
  folder: Folder,
  property: AST.PropertyDeclaration,
  uses: readonly NamedValueUse[]
): void {
  const name = property.name.name;
  if (isIdentityProperty(name) || property.initializer === null) return;
  const seen = new Set<AST.ParamDeclaration>();
  const constants = uses.filter(
    (other) =>
      other.declaration.kind === 'ConstDeclaration' &&
      paramOfUse(other) === null &&
      slotOfUse(other) === null &&
      other.from !== null
  );
  for (const use of uses) {
    const param = paramOfUse(use);
    if (param === null || seen.has(param)) continue;
    seen.add(param);
    const direct = mentionsName(property.initializer, param.id.name);
    const through = direct
      ? ''
      : constants.length === 1
        ? ` through constant '${constants[0]!.name}'`
        : ' through a persona constant';
    folder.usedParams.add(param);
    folder.report(
      ErrorCode.SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY,
      `Parameter '${param.id.name}' is read in '${name}'${through}: a runtime choice may change what a persona says, never what it may do`,
      `Every variant of a persona has the same ${name}. Read a parameter in ${identitySitesText()}, or bind it to a capability argument — fn f(x: E = ${param.id.name})`,
      property.initializer.span
    );
  }
}

/**
 * E_SEMANTIC_155 for every slot a property other than an identity **text**
 * reads, directly or through a persona constant (ADR-044 D4): a style word
 * is a closed vocabulary, and an open host value is never one of its words.
 */
function refuseSlotReads(
  folder: Folder,
  property: AST.PropertyDeclaration,
  uses: readonly NamedValueUse[]
): void {
  const name = property.name.name;
  if (isIdentityTextProperty(name) || property.initializer === null) {
    return;
  }
  const seen = new Set<AST.SlotDeclaration>();
  const constants = uses.filter(
    (other) =>
      other.declaration.kind === 'ConstDeclaration' &&
      paramOfUse(other) === null &&
      slotOfUse(other) === null &&
      other.from !== null
  );
  for (const use of uses) {
    const slot = slotOfUse(use);
    if (slot === null || seen.has(slot)) continue;
    seen.add(slot);
    const through = mentionsName(property.initializer, slot.id.name)
      ? ''
      : constants.length === 1
        ? ` through constant '${constants[0]!.name}'`
        : ' through a persona constant';
    folder.usedSlots.add(slot);
    folder.report(
      ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY,
      `Slot '${slot.id.name}' is read in '${name}'${through}: a host value may shape what an agent says, never what it may do`,
      isIdentityProperty(name)
        ? `'${name}' takes a word of a closed vocabulary, and a host value is open text. Read the slot in ${IDENTITY_TEXT_PROPERTIES.join(' or ')} only — intent: \`… \${${slot.id.name}} …\``
        : `Every agent of a template has the same ${name}. Read the slot in ${IDENTITY_TEXT_PROPERTIES.join(' or ')} only — intent: \`… \${${slot.id.name}} …\``,
      property.initializer.span
    );
  }
}

/** True when `name` is read bare somewhere in `expression` as written. */
function mentionsName(expression: AST.Expression, name: string): boolean {
  switch (expression.kind) {
    case 'Identifier':
      return expression.name === name;
    case 'TemplateLiteral':
      return expression.expressions.some((part) => mentionsName(part, name));
    case 'ArrayExpression':
      return expression.elements.some(
        (element) =>
          element !== null &&
          element.kind !== 'SpreadElement' &&
          mentionsName(element, name)
      );
    case 'ObjectExpression':
      return expression.properties.some(
        (property) =>
          property.kind === 'ObjectKeyValueProperty' &&
          mentionsName(property.value, name)
      );
    default:
      return false;
  }
}

/** The fields of a condition or a merge argument that hold a value. */
const EXPRESSION_SLOTS: ReadonlySet<string> = new Set([
  'condition',
  'iterable',
  'value',
]);

// ─────────────────────────────────────────────────────────────────────────────
//                      A persona's table of constants
// ─────────────────────────────────────────────────────────────────────────────

interface BuiltTable {
  readonly table: PersonaTable;
  /** The persona's own constants, each with its entry. */
  readonly own: ReadonlyMap<AST.ConstDeclaration, PersonaEntry>;
  /** Every persona-constant name visible in the persona's body. */
  readonly visible: ReadonlySet<string>;
}

/** One level of a persona's ancestry, furthest first. */
interface Level {
  readonly decl: AST.PersonaDeclaration;
  readonly site: NameSite | null;
  readonly resolver: NameResolver | null;
}

/** The constants `member` declares, as written: its binding's source, or itself. */
function sourceOf(member: AST.ConstDeclaration): {
  readonly declaration: AST.ConstDeclaration;
  readonly binding: LateBinding | undefined;
} {
  const binding = LATE.get(member);
  return {
    declaration:
      binding !== undefined && binding.source.kind === 'ConstDeclaration'
        ? binding.source
        : member,
    binding,
  };
}

/** The value kind a constant's type is compared on (E_SEMANTIC_130). */
function constantKind(
  declaration: AST.ConstDeclaration,
  value: AST.Expression | null
): string | null {
  if (declaration.type !== null) {
    try {
      return typeSource(declaration.type);
    } catch {
      return null;
    }
  }
  switch (value?.kind) {
    case 'StringLiteral':
      return 'String';
    case 'NumberLiteral':
      return Number.isInteger(value.value) ? 'Int' : 'Float';
    case 'BooleanLiteral':
      return 'Bool';
    case 'DurationLiteral':
      return 'Duration';
    case 'ArrayExpression':
      return 'a list';
    case 'ObjectExpression':
      return 'a mapping';
    case 'NullLiteral':
      return 'null';
    default:
      return null;
  }
}

function typeSource(type: AST.TypeNode): string {
  if (type.kind === 'TypeReference' && type.typeArguments.length === 0) {
    return type.typeName.parts.map((part) => part.name).join('::');
  }
  return type.kind;
}

/** A member the persona table holds: a constant, a parameter or a slot. */
type NamedMember =
  | AST.ConstDeclaration
  | AST.ParamDeclaration
  | AST.SlotDeclaration;

function isNamedMember(member: AST.PersonaMember): member is NamedMember {
  return (
    member.kind === 'ConstDeclaration' ||
    member.kind === 'ParamDeclaration' ||
    member.kind === 'SlotDeclaration'
  );
}

function describeNamed(member: NamedMember): string {
  return member.kind === 'ParamDeclaration'
    ? 'parameter'
    : member.kind === 'SlotDeclaration'
      ? 'slot'
      : 'constant';
}

/** What an entry is, in the words of a diagnostic. */
function describeEntry(entry: PersonaEntry): string {
  return entry.slot !== null
    ? 'slot'
    : entry.param !== null
      ? 'parameter'
      : 'constant';
}

/** A constant or parameter as written: its binding's source, or itself. */
function namedSourceOf(member: NamedMember): {
  readonly declaration: NamedMember;
  readonly binding: LateBinding | undefined;
} {
  const binding = LATE.get(member);
  return {
    declaration:
      binding !== undefined && binding.source.kind === member.kind
        ? (binding.source as NamedMember)
        : member,
    binding,
  };
}

/**
 * A parameter's table entry under one binding (ADR-043 D1): the constant it
 * stands for — the bound member, else its default, else the enum's first
 * member as the representative a fold needs (a persona with an open
 * parameter is never run under it: every variant is folded with its own
 * member). `report` checks the declaration itself — its enum, its default —
 * once, where it is written; every other table resolves it silently.
 */
function paramEntry(
  param: AST.ParamDeclaration,
  from: string,
  site: NameSite,
  resolver: NameResolver | null,
  visible: ReadonlySet<string>,
  options: {
    readonly report: Folder | null;
    readonly member: string | undefined;
  }
): PersonaEntry {
  const refused: PersonaEntry = {
    name: param.id.name,
    declaration: paramConstant(param, ''),
    from,
    site,
    resolver,
    visible,
    param,
    slot: null,
    refused: true,
  };
  if (resolver === null) return refused;
  const resolved = resolveParamEnum(param, resolver, site);
  if (!resolved.ok) {
    if (options.report !== null && !resolved.reported) {
      options.report.report(
        resolved.code,
        resolved.message,
        resolved.suggestion,
        param.type.span
      );
    }
    return refused;
  }
  const names = resolved.enum.members.map((member) => member.name.name);
  const written = defaultMemberName(param);
  if (options.report !== null && param.default?.kind === 'MemberExpression') {
    refuseUnfittingDefault(options.report, param, resolved, resolver, site);
  }
  const chosen =
    options.member ??
    (written !== null && names.includes(written) ? written : names[0]);
  // An enum with no member (E_SEMANTIC_135) offers nothing to choose.
  if (chosen === undefined) return refused;
  return {
    name: param.id.name,
    declaration: paramConstant(param, chosen),
    from,
    site,
    resolver,
    visible,
    param,
    slot: null,
    refused: false,
  };
}

/** `E_TYPE_001` / `E_TYPE_004`: a default that is no member of the enum. */
function refuseUnfittingDefault(
  folder: Folder,
  param: AST.ParamDeclaration,
  resolved: Extract<ParamEnum, { ok: true }>,
  resolver: NameResolver,
  site: NameSite
): void {
  const value = param.default as AST.MemberExpression;
  const object = value.object;
  const segments =
    object.kind === 'QualifiedIdentifier'
      ? object.parts.map((part) => part.name)
      : object.kind === 'Identifier'
        ? [object.name]
        : [];
  const found = resolver.resolve(segments, site);
  const member = value.property.name;
  if (found.kind !== 'enum' || found.declaration !== resolved.enum) {
    folder.report(
      ErrorCode.TYPE_MISMATCH,
      `The default of parameter '${param.id.name}' is ${written(segments)}.${member}, and the parameter chooses among ${resolved.key}`,
      `Write a member of ${resolved.key}: ${resolved.key}.${resolved.enum.members[0]?.name.name ?? 'Member'}`,
      value.span
    );
    return;
  }
  if (!resolved.enum.members.some((entry) => entry.name.name === member)) {
    folder.report(
      ErrorCode.TYPE_MISSING_PROPERTY,
      `Enum ${resolved.key} has no member '${member}'`,
      `Its members: ${resolved.enum.members.map((entry) => entry.name.name).join(', ')}`,
      value.property.span
    );
  }
}

/**
 * `E_SEMANTIC_130`: a constant that fixes an inherited parameter (ADR-043
 * D2) with anything but a member of the parameter's enum — a narrowing
 * keeps the parameter's type, and never makes it a free text.
 */
function refuseUnfittingFix(
  folder: Folder,
  decl: AST.PersonaDeclaration,
  entry: PersonaEntry,
  previous: PersonaEntry
): void {
  const param = previous.param!;
  const value = constantValue(entry.declaration);
  const expected =
    previous.resolver === null
      ? null
      : resolveParamEnum(param, previous.resolver, previous.site);
  if (expected === null || !expected.ok) return;
  const segments =
    value.kind === 'MemberExpression' && !value.optional
      ? value.object.kind === 'QualifiedIdentifier'
        ? value.object.parts.map((part) => part.name)
        : value.object.kind === 'Identifier'
          ? [value.object.name]
          : null
      : null;
  const found =
    segments === null || entry.resolver === null
      ? null
      : entry.resolver.resolve(segments, entry.site);
  const member = value.kind === 'MemberExpression' ? value.property.name : '';
  if (
    found?.kind === 'enum' &&
    found.declaration === expected.enum &&
    expected.enum.members.some((candidate) => candidate.name.name === member)
  ) {
    return;
  }
  let shown: string;
  try {
    shown = expressionToSource(value);
  } catch {
    shown = value.kind;
  }
  folder.report(
    ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
    `${decl.id.name} fixes parameter '${entry.name}' with ${shown}, and ${previous.from} declares it a choice among ${expected.key}`,
    `Fix it with a member of ${expected.key} — const ${entry.name} = ${expected.key}.${expected.enum.members[0]?.name.name ?? 'Member'}: a descendant narrows a choice to one of its members, never to another value`,
    entry.declaration.id.span
  );
}

/**
 * The constants `decl` sees: its ancestors', furthest first, then its own,
 * a nearer declaration replacing a further one of the same name. Refuses an
 * `override` with nothing to redefine (E_SEMANTIC_133), a redefinition of
 * another type (E_SEMANTIC_130) and a name declared twice (E_SEMANTIC_104),
 * and folds every entry, so a cycle closed by a redefinition is refused here.
 */
function buildPersonaTable(
  decl: AST.PersonaDeclaration,
  site: NameSite,
  resolver: NameResolver,
  folder: Folder
): BuiltTable {
  const chain: Level[] = [];
  const seen = new Set<AST.PersonaDeclaration>([decl]);
  let current: {
    decl: AST.PersonaDeclaration;
    site: NameSite;
    resolver: NameResolver;
  } = {
    decl,
    site,
    resolver,
  };
  // The ancestry is walked here as `resolveEffectivePersona` walks it; an
  // unknown parent or a cycle is that resolution's to refuse (E_SEMANTIC_031,
  // 032), so the walk simply stops.
  for (;;) {
    const parent = current.resolver.parent(current.decl, current.site);
    if (parent === null || seen.has(parent.declaration)) break;
    seen.add(parent.declaration);
    chain.push({
      decl: parent.declaration,
      site: parent.site,
      resolver: parent.resolver,
    });
    current = {
      decl: parent.declaration,
      site: parent.site,
      resolver: parent.resolver,
    };
  }
  const levels: Level[] = [...chain.reverse(), { decl, site, resolver }];
  const table = new PersonaTable(decl.id.name);
  const own = new Map<AST.ConstDeclaration, PersonaEntry>();
  const inherited = new Map<string, PersonaEntry>();
  const visible = new Set<string>();

  for (const level of levels) {
    const isOwn = level.decl === decl;
    const members = level.decl.body.members.filter(isNamedMember);
    for (const member of members) visible.add(member.id.name);
    const levelVisible = new Set(visible);
    const declaredHere = new Map<string, NamedMember>();

    for (const member of members) {
      const { declaration, binding } = namedSourceOf(member);
      const name = declaration.id.name;
      const twice = declaredHere.get(name);
      if (isOwn && twice !== undefined) {
        folder.report(
          ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
          twice.kind === declaration.kind
            ? `Persona ${decl.id.name} declares ${describeNamed(declaration)} '${name}' twice`
            : `Persona ${decl.id.name} declares '${name}' as a ${describeNamed(twice)} and as a ${describeNamed(declaration)}`,
          twice.kind === declaration.kind
            ? `Remove one of the two: a ${describeNamed(declaration)} names one value`
            : "Rename one of the two: a persona's constants, parameters and slots share one set of names",
          declaration.id.span
        );
        continue;
      }
      declaredHere.set(name, declaration);
      const entrySite = binding?.site ?? level.site ?? site;
      const entryResolver = binding?.resolver ?? level.resolver;
      const entryVisible = binding?.visible ?? levelVisible;
      const overridden = isOwn ? table.entries.get(name) : undefined;

      if (overridden?.slot != null || declaration.kind === 'SlotDeclaration') {
        // A slot is filled by the host (ADR-044 D2): a descendant neither
        // fixes it with a constant — that is an ordinary persona with the
        // value in its intent — nor redeclares it, and a slot never takes a
        // name the ancestry already gives.
        if (overridden !== undefined) {
          folder.report(
            ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
            overridden.slot !== null
              ? `${decl.id.name} declares '${name}' as a ${describeNamed(declaration)}, and ${overridden.from} declares it a slot the host fills`
              : `${decl.id.name} declares '${name}' as a slot, and ${overridden.from} declares it as a ${describeEntry(overridden)}`,
            overridden.slot !== null
              ? declaration.kind === 'ConstDeclaration'
                ? `A descendant of a template is a template: its agents fill '${name}'. For one fixed value, write it in the intent of a persona that does not extend the template`
                : `Write nothing: '${name}' is inherited, and the agents of ${decl.id.name} fill it`
              : `Name the slot otherwise: '${name}' is already the ${describeEntry(overridden)} of ${overridden.from}`,
            declaration.id.span
          );
          continue;
        }
        table.entries.set(
          name,
          slotEntry(
            declaration as AST.SlotDeclaration,
            level.decl.id.name,
            entrySite,
            entryVisible,
            undefined
          )
        );
        continue;
      }

      if (declaration.kind === 'ParamDeclaration') {
        if (overridden !== undefined) {
          // A descendant narrows a choice and never reopens one (ADR-043 D2):
          // it fixes an inherited parameter with a constant, and redeclares
          // neither a parameter nor a constant as a new choice.
          folder.report(
            ErrorCode.SEMANTIC_DUPLICATE_DECLARATION,
            `${decl.id.name} redeclares '${name}' as a parameter, and ${overridden.from} declares it as a ${overridden.param === null ? 'constant' : 'parameter'}`,
            overridden.param === null
              ? `A descendant changes an inherited constant's value with const ${name} = …, and never turns it into a choice`
              : `To fix the inherited parameter, write const ${name} = E.Member with a member of its enum; to keep it open, write nothing — it is inherited`,
            declaration.id.span
          );
          continue;
        }
        table.entries.set(
          name,
          paramEntry(
            declaration,
            level.decl.id.name,
            entrySite,
            entryResolver,
            entryVisible,
            { report: isOwn ? folder : null, member: undefined }
          )
        );
        continue;
      }

      const entry: PersonaEntry = {
        name,
        declaration,
        from: level.decl.id.name,
        site: entrySite,
        resolver: entryResolver,
        visible: entryVisible,
        param: null,
        slot: null,
        refused: false,
      };
      if (isOwn) {
        own.set(declaration, entry);
        const marked = (declaration.modifiers ?? []).some(
          (modifier) => modifier.type === 'override'
        );
        if (overridden === undefined && marked) {
          folder.report(
            ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED,
            `'override const ${name}' redefines nothing: no ancestor of ${decl.id.name} declares a constant or a parameter '${name}'`,
            "Remove 'override' — a new constant needs no marker — or name the inherited constant or parameter it was meant to redefine",
            (declaration.modifiers ?? []).find(
              (modifier) => modifier.type === 'override'
            )!.span
          );
        }
        if (overridden !== undefined) inherited.set(name, overridden);
      }
      table.entries.set(name, entry);
    }
  }

  // Every entry folded with this persona's table: a cycle a redefinition
  // closes exists in this table only.
  for (const entry of table.entries.values()) {
    folder.foldPersonaEntry(entry, table, entry.declaration.span);
  }
  for (const [name, previous] of inherited) {
    const entry = table.entries.get(name)!;
    if (previous.param !== null) {
      refuseUnfittingFix(folder, decl, entry, previous);
      continue;
    }
    const mine = constantKind(
      entry.declaration,
      table.memo.get(entry)?.value ?? null
    );
    const theirs = constantKind(
      previous.declaration,
      writtenKindValue(constantValue(previous.declaration))
    );
    if (mine !== null && theirs !== null && mine !== theirs) {
      folder.report(
        ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
        `${decl.id.name} redefines constant '${name}' as ${mine}, and ${previous.from} declares it ${theirs}`,
        `Keep the inherited type: a descendant changes a constant's value, never what kind of value it is`,
        entry.declaration.id.span
      );
    }
  }

  return { table, own, visible };
}

/**
 * What an inherited constant is written as, for comparing kinds: a literal is
 * itself and a template is a string; a name decides nothing on its own.
 */
function writtenKindValue(value: AST.Expression): AST.Expression | null {
  if (isConstantLiteral(value)) return value;
  if (value.kind === 'TemplateLiteral') {
    return { kind: 'StringLiteral', value: '', raw: '""', span: value.span };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  Entry points
// ─────────────────────────────────────────────────────────────────────────────

function run(
  program: AST.Program,
  mode: Mode,
  wrap?: (resolver: NameResolver) => NameResolver
): { readonly fold: ProgramFold; readonly program: AST.Program } {
  const scopes = indexProgramScopes(program.statements);
  const own = programNameResolver(scopes);
  const resolver = wrap ? wrap(own) : own;
  const fold = new ProgramFold(new Folder(mode), scopes, resolver);
  const statements = fold.statements(program.statements, scopes.file);
  return {
    fold,
    program:
      // Each value folded to the literal the analysis checked it names.
      statements === program.statements
        ? program
        : derivedProgram(program, statements),
  };
}

/**
 * The program a runtime loads and a target emits: every constant, constant
 * path, template and enum member replaced by its literal; every persona's
 * members folded with its own constants and linked for its descendants.
 *
 * Throws on a value the analyzer refuses — a cycle, a value beyond the
 * bound, a name that names nothing, a template that is not a substitution —
 * its code in the message: a program that skipped analysis fails here, at
 * load, rather than where a value is read.
 */
export function resolveNamedValues(program: AST.Program): AST.Program {
  try {
    return run(program, 'load').program;
  } catch (error) {
    if (error instanceof NamedValueRefusal) {
      throw new Error(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * The analyzer's fold: the same walk, every refusal returned with its code
 * and span instead of thrown. `wrap` extends the program's scopes with what
 * its imports bind.
 */
export function analyzeNamedValues(
  program: AST.Program,
  wrap?: (resolver: NameResolver) => NameResolver
): NamedValueAnalysis {
  const { fold, program: folded } = run(program, 'analysis', wrap);
  return {
    program: folded,
    problems: fold.folder.problems,
    refusedSpans: fold.folder.refusedSpans,
    used: fold.folder.used,
    usedParams: fold.folder.usedParams,
    usedSlots: fold.folder.usedSlots,
    constants: fold.constants,
    sites: fold.folder.sites,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//                 Effective constants (for resolveEffectivePersona)
// ─────────────────────────────────────────────────────────────────────────────

/** One constant of an effective persona (ADR-042 D4). */
export interface EffectiveConstant {
  readonly name: string;
  /** Its value for this persona, folded; null when it could not be. */
  readonly value: AST.Expression | null;
  /** The ancestor declaring it, or null for the persona's own. */
  readonly from: string | null;
  /** The declaration as written. */
  readonly declaration: AST.ConstDeclaration;
}

/** One member of a parameter's enum: the name a caller gives, the value read. */
export interface ParamMember {
  readonly name: string;
  readonly value: AST.LiteralTypeValue | null;
}

/** One parameter of an effective persona (ADR-043 D1, D2). */
export interface EffectiveParam {
  readonly name: string;
  /** The declaration as written. */
  readonly declaration: AST.ParamDeclaration;
  /** The ancestor declaring it, or null for the persona's own. */
  readonly from: string | null;
  /** The enum's canonical key; null when it does not resolve (refused). */
  readonly enumKey: string | null;
  readonly enumDeclaration: AST.EnumDeclaration | null;
  /** The enum's members, in declaration order. */
  readonly members: readonly ParamMember[];
  /** The default's member name, or null for a required parameter. */
  readonly default: string | null;
  /**
   * The member a descendant (or the persona itself) fixed it to with a
   * constant, and who did — null while the parameter is open.
   */
  readonly fixed: {
    readonly member: string | null;
    readonly by: string | null;
  } | null;
  /** The member this table bound an open parameter to; null when fixed. */
  readonly bound: string | null;
}

/** One slot of an effective persona (ADR-044 D1, D2). */
export interface EffectiveSlot {
  readonly name: string;
  /** The declaration as written. */
  readonly declaration: AST.SlotDeclaration;
  /** The ancestor declaring it, or null for the persona's own. */
  readonly from: string | null;
  /** Its shape and bound; null when refused (E_SEMANTIC_156). */
  readonly spec: SlotSpec | null;
  /** The agent's value in this resolution; null in the template's family. */
  readonly value: string | null;
}

export interface EffectiveNamedValues {
  readonly constants: readonly EffectiveConstant[];
  /** Every parameter the ancestry declares, open or fixed (ADR-043). */
  readonly params: readonly EffectiveParam[];
  /** Every slot the ancestry declares (ADR-044): a template when non-empty. */
  readonly slots: readonly EffectiveSlot[];
  /** An inherited member, folded again with this persona's constants. */
  refold(member: AST.PersonaMember): AST.PersonaMember;
  /** What the folds refused (analysis); a load throws instead. */
  readonly problems: readonly NamedValueProblem[];
  /** Constants these folds read, as written (for E_SEMANTIC_064). */
  readonly used: ReadonlySet<AST.ConstDeclaration>;
}

/** A parameter's enum members, each with the literal it folds to. */
function paramMembers(declaration: AST.EnumDeclaration): ParamMember[] {
  return declaration.members.map((member) => ({
    name: member.name.name,
    value: enumMemberValue(member),
  }));
}

/**
 * The constants of the persona whose ancestry is `levels` (furthest first,
 * the persona last), and the re-fold of an inherited member with them.
 *
 * A member that read no persona constant has no binding and is returned as
 * is; one that did is folded from its source, its persona-constant names
 * looked up in this table — restricted to the names visible where it was
 * written, so a constant a descendant adds captures nothing.
 *
 * `bindings` names, per open parameter, the member a variant chooses
 * (ADR-043 D4): its table folds every parameter read with that member's
 * value. Without it, an open parameter folds with its default, or its enum's
 * first member — a representative, never what a variant is run under.
 *
 * `slots` names, per slot, the value an agent was instantiated with
 * (ADR-044 D5, validated by `runtime/slot-values` before it gets here):
 * given, every slot of the ancestry must have one and no other key may
 * appear, or the fold throws — an agent's prompt never keeps a hole. Without
 * it, each slot folds to its typed hole: the template's family (D7).
 */
export function effectiveNamedValues(
  levels: readonly {
    readonly decl: AST.PersonaDeclaration;
    readonly from: string | null;
  }[],
  persona: string,
  bindings?: ReadonlyMap<string, string>,
  slots?: ReadonlyMap<string, string>
): EffectiveNamedValues {
  const table = new PersonaTable(persona);
  let mode: Mode = 'load';
  const fromOf = new Map<PersonaEntry, string | null>();
  /** Each parameter, by name, as the nearest level declaring it. */
  const declaredParams = new Map<
    string,
    { readonly entry: PersonaEntry; readonly from: string | null }
  >();
  /** Each slot, by name, as the level declaring it (D2: never redeclared). */
  const declaredSlots = new Map<
    string,
    { readonly entry: PersonaEntry; readonly from: string | null }
  >();
  /** A descendant's name over an inherited slot (E_SEMANTIC_104). */
  const shadowed: string[] = [];
  for (const level of levels) {
    // A name declared twice in one body is refused at the second
    // (E_SEMANTIC_104): the first stands, as in the program fold.
    const declaredHere = new Set<string>();
    for (const member of level.decl.body.members) {
      if (!isNamedMember(member)) continue;
      const { declaration, binding } = namedSourceOf(member);
      if (binding !== undefined) mode = binding.mode;
      const name = declaration.id.name;
      if (declaredHere.has(name)) continue;
      declaredHere.add(name);
      if (
        declaredSlots.has(name) ||
        (declaration.kind === 'SlotDeclaration' && table.entries.has(name))
      ) {
        // Refused where it is written (E_SEMANTIC_104): the inherited entry
        // stands, and a load refuses below.
        shadowed.push(`${level.decl.id.name}.${name}`);
        continue;
      }
      if (declaration.kind === 'SlotDeclaration') {
        const entry = slotEntry(
          declaration,
          level.decl.id.name,
          binding?.site ?? level.decl,
          binding?.visible ?? EMPTY,
          slots?.get(name)
        );
        table.entries.set(name, entry);
        fromOf.set(entry, level.from);
        declaredSlots.set(name, { entry, from: level.from });
        continue;
      }
      if (declaration.kind === 'ParamDeclaration') {
        // Redeclaring an inherited name as a parameter is refused where it
        // is written (E_SEMANTIC_104); the inherited entry stands.
        if (table.entries.has(name)) continue;
        const entry = paramEntry(
          declaration,
          level.decl.id.name,
          binding?.site ?? level.decl,
          binding?.resolver ?? null,
          binding?.visible ?? EMPTY,
          { report: null, member: bindings?.get(name) }
        );
        table.entries.set(name, entry);
        fromOf.set(entry, level.from);
        declaredParams.set(name, { entry, from: level.from });
        continue;
      }
      const entry: PersonaEntry = {
        name,
        declaration:
          binding === undefined
            ? (member as AST.ConstDeclaration)
            : declaration,
        from: level.decl.id.name,
        site: binding?.site ?? level.decl,
        resolver: binding?.resolver ?? null,
        visible: binding?.visible ?? EMPTY,
        param: null,
        slot: null,
        refused: false,
      };
      table.entries.set(name, entry);
      fromOf.set(entry, level.from);
    }
  }
  const folder = new Folder(mode);

  const guard = <T>(fold: () => T): T => {
    try {
      return fold();
    } catch (error) {
      if (error instanceof NamedValueRefusal) {
        throw new Error(`Persona ${persona}: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  };

  // A load refuses what analysis reports where it is written: a name over an
  // inherited slot, an agent's value for no slot, a slot an agent left empty.
  if (mode === 'load' && shadowed.length > 0) {
    throw new Error(
      `Persona ${persona}: ${ErrorCode.SEMANTIC_DUPLICATE_DECLARATION}: ${shadowed.join(', ')} redeclares an inherited slot, which the host fills (ADR-044 D2)`
    );
  }
  if (slots !== undefined) {
    const unknown = [...slots.keys()].filter((key) => !declaredSlots.has(key));
    const missing = [...declaredSlots.keys()].filter((key) => !slots.has(key));
    if (unknown.length > 0 || missing.length > 0) {
      throw new Error(
        `Persona ${persona}: an agent binds ${unknown.length > 0 ? `no slot named ${unknown.map((key) => `'${key}'`).join(', ')}` : `no value to ${missing.map((key) => `'${key}'`).join(', ')}`} — every slot of a template takes exactly one host value (ADR-044 D5)`
      );
    }
  }

  const constants = guard(() =>
    [...table.entries.values()]
      .filter((entry) => entry.param === null && entry.slot === null)
      .map((entry) => {
        const folded = folder.foldPersonaEntry(
          entry,
          table,
          entry.declaration.span
        );
        return {
          name: entry.name,
          value: folded?.value ?? null,
          from: fromOf.get(entry) ?? null,
          declaration: entry.declaration,
        };
      })
  );

  const params = [...declaredParams.values()].map(({ entry, from }) => {
    const param = entry.param!;
    const resolved =
      entry.resolver === null
        ? null
        : resolveParamEnum(param, entry.resolver, entry.site);
    const enumDeclaration = resolved?.ok === true ? resolved.enum : null;
    const current = table.entries.get(entry.name)!;
    const fixedBy =
      current === entry
        ? null
        : {
            member: (() => {
              const value = constantValue(current.declaration);
              return value.kind === 'MemberExpression'
                ? value.property.name
                : null;
            })(),
            by: fromOf.get(current) ?? null,
          };
    const boundMember =
      fixedBy === null && !entry.refused
        ? (entry.declaration.value as AST.MemberExpression).property.name
        : null;
    return {
      name: entry.name,
      declaration: param,
      from,
      enumKey: resolved?.ok === true ? resolved.key : null,
      enumDeclaration,
      members: enumDeclaration === null ? [] : paramMembers(enumDeclaration),
      default: defaultMemberName(param),
      fixed: fixedBy,
      bound: boundMember,
    } satisfies EffectiveParam;
  });

  const effectiveSlots = [...declaredSlots.values()].map(
    ({ entry, from }): EffectiveSlot => ({
      name: entry.name,
      declaration: entry.slot!,
      from,
      spec: slotSpec(entry.slot!),
      value: slots?.get(entry.name) ?? null,
    })
  );

  return {
    constants,
    params,
    slots: effectiveSlots,
    problems: folder.problems,
    used: folder.used,
    refold(member) {
      const binding = LATE.get(member);
      if (binding === undefined || member.kind !== 'PropertyDeclaration') {
        return member;
      }
      const source = binding.source as AST.PropertyDeclaration;
      if (source.initializer === null) return member;
      const env: Env = {
        site: binding.site,
        resolver: binding.resolver,
        table,
        visible: binding.visible,
        personaRefusal: null,
      };
      const rewritten = guard(() =>
        folder.rewriteValue(source.initializer!, env)
      );
      folder.markUsed(rewritten.uses);
      // The whole value's trace, whatever its shape: a list that read a
      // persona constant is attributed as a template is.
      if (!TRACES.has(rewritten.expression)) {
        TRACES.set(rewritten.expression, {
          source: source.initializer,
          uses: rewritten.uses,
        });
      }
      return { ...member, initializer: rewritten.expression };
    },
  };
}

/** True when an inherited `member` reads a persona constant (late-bound). */
export function isLateBound(member: object): boolean {
  const binding = LATE.get(member);
  return binding !== undefined && binding.source.kind !== 'ConstDeclaration';
}

/**
 * Throws when a value consumer meets a form only the fold may hold — the
 * exhaustive guard of `expressionToPlain`, the evaluator, `typeScriptValue`
 * (D5). Never a filter that would let it drop out of a prompt.
 */
export function assertFoldedExpression(
  expression: AST.Expression,
  where: string
): void {
  if (
    expression.kind === 'TemplateLiteral' ||
    expression.kind === 'PathExpression'
  ) {
    throw unfoldedNamedValue(`${expression.kind} in ${where}`);
  }
}
