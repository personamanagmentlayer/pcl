/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Five forms the grammar once accepted and nothing consumed (ADR-039)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Decorators, type parameters on anything but a `type` alias, a persona
 * declared inside a persona, the `#Name` persona literal and the
 * `skills { @lib::x }` reference each parsed, compiled clean, and changed
 * nothing: no target emitted them, the runtime applied none of them, and a
 * misspelt hook placed before a member vanished as a "decorator".
 *
 * One rule set, three consumers. The parser refuses what it alone can see (a
 * nested persona, `#Name`, `@lib::x` and a decorator with nothing to carry it)
 * with the messages below; the analyzer reports everything this walker finds;
 * and `Runtime.load` and every target ask the same walker before doing
 * anything, so an AST built by hand, or one that skipped `analyze()`, fails
 * closed rather than being emitted or run with the form silently dropped.
 *
 * The walk is structural, like the imperative-surface search: a decorator is a
 * `Decorator` node wherever the grammar lets one be written — a declaration, a
 * member, a parameter, a `fn` — so no list of sites can fall behind it.
 *
 * @module pcl/compose/refused-forms
 */

import {
  ErrorCode,
  HOOK_TYPES,
  SLOT_LIMITS,
  SLOT_SHAPES,
  type Span,
} from '../types';
import { nearestName } from '../utils/nearest-name';
import { isSkillReferenceText } from '../ast';

export type RefusedFormKind =
  | 'decorator'
  | 'type-parameters'
  | 'type-arguments'
  | 'nested-persona'
  | 'persona-literal'
  | 'skill-reference'
  // `skills { "@org/x" }` (ADR-053 D8): a typed node, kept by a document
  // reader, so analysis goes on past it.
  | 'skill-reference-text'
  // `skills: [PythonBasics]` (ADR-081 D2): a bare item that is no skill name.
  | 'skill-bare-name'
  | 'interface-member'
  | 'qualified-module'
  | 'const-form'
  | 'param-form'
  | 'slot-form';

/** One refused form: a diagnostic's code, words and place. */
export interface RefusedForm {
  readonly kind: RefusedFormKind;
  readonly code: (typeof ErrorCode)[keyof typeof ErrorCode];
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
}

// ─────────────────────────────────────────────────────────────────────────────
//                              The five refusals
// ─────────────────────────────────────────────────────────────────────────────

/** `@name` — E_SEMANTIC_124. A name near a hook is pointed at the hook. */
export function decoratorRefusal(name: string, span: Span): RefusedForm {
  const hook = nearestName(name, HOOK_TYPES);
  let suggestion: string;
  if (hook === name) {
    suggestion =
      `@${hook}(...) is a hook, and a hook is a member of its own — write it alone ` +
      `inside a persona, team or workflow body: @${hook}(capability). It never annotates a declaration`;
  } else if (hook !== null) {
    suggestion = `did you mean @${hook}(...)? A hook is a member of its own: @${hook}(capability)`;
  } else {
    suggestion =
      `Remove @${name}. What it would say belongs in a property the runtime reads, ` +
      'or in a // comment if it is for the reader';
  }
  return {
    kind: 'decorator',
    code: ErrorCode.SEMANTIC_DECORATOR_REFUSED,
    message: `\`@${name}\` is not part of PCL: a declaration carries no annotations`,
    suggestion,
    span,
  };
}

/** `persona A<T>` — E_SEMANTIC_125. `what` names the declaration kind. */
export function typeParametersRefusal(
  what: string,
  parameters: readonly string[],
  span: Span
): RefusedForm {
  return {
    kind: 'type-parameters',
    code: ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED,
    message: `${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what} has no type parameters: nothing instantiates them`,
    suggestion:
      `Remove <${parameters.join(', ')}>. A \`type\` alias is the only generic form ` +
      'in PCL: type Box<T> = { item: T }',
    span,
  };
}

/** `extends A<String>` — E_SEMANTIC_125, the same condition seen from the use. */
export function typeArgumentsRefusal(
  name: string,
  written: string,
  span: Span
): RefusedForm {
  return {
    kind: 'type-arguments',
    code: ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED,
    message: `'${name}' is not generic — remove <${written}>`,
    suggestion:
      `Write ${name} alone. A persona, a skill, an interface and a capability take ` +
      'no type arguments; only a `type` alias does',
    span,
  };
}

/** `persona Outer { persona Inner { } }` — E_SEMANTIC_126. */
export function nestedPersonaRefusal(
  inner: string,
  outer: string | null,
  span: Span
): RefusedForm {
  const where =
    outer === null ? '' : ` (persona ${inner} inside persona ${outer})`;
  return {
    kind: 'nested-persona',
    code: ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED,
    message: `a persona cannot be declared inside another persona${where}`,
    suggestion: `declare it at top level; \`extends ${outer ?? 'Outer'}\` to specialise, a \`team\` to work together`,
    span,
  };
}

/** `#A` — E_SEMANTIC_127, one message in every position. */
export function personaLiteralRefusal(name: string, span: Span): RefusedForm {
  return {
    kind: 'persona-literal',
    code: ErrorCode.SEMANTIC_PERSONA_LITERAL_REFUSED,
    message: `\`#${name}\`: a persona is referenced by its bare name — write ${name}`,
    suggestion: `Write ${name}`,
    span,
  };
}

/** `skills { @lib::review }` — E_SEMANTIC_128. */
export function skillReferenceRefusal(
  parts: readonly string[],
  span: Span
): RefusedForm {
  const name = parts[parts.length - 1] ?? 'skill';
  return {
    kind: 'skill-reference',
    code: ErrorCode.SEMANTIC_SKILL_REFERENCE_REFUSED,
    message: `\`@${parts.join('::')}\` names a skill nothing resolves`,
    suggestion: `import { ${name} } from "./${name}.pcl" then requires(${name}); or write it as prose: "${name}"`,
    span,
  };
}

/**
 * `skills: [PythonBasics]` — E_SEMANTIC_128 (ADR-081 D2): a bare item of the
 * bracket form names a skill by its Agent Skills name, lowercase letters and
 * digits joined by single hyphens. `text` is the item exactly as written
 * (its source span), `spaced` true when its pieces are not contiguous. The
 * correction is the one the case calls for.
 */
export function skillBareNameRefusal(
  text: string,
  spaced: boolean,
  span: Span
): RefusedForm {
  const shown = text.length > 40 ? `${text.slice(0, 40)}…` : text;
  let suggestion: string;
  if (spaced) {
    suggestion =
      'A skill name contains no space: write python-basics, not python - basics — and separate two items with a comma';
  } else if (/^[A-Z][A-Za-z0-9_]*$/.test(text) && /[a-z]/.test(text)) {
    suggestion =
      `A bare item names a skill (lowercase letters and hyphens). To compose the declared skill ${text}, write requires(${text}); ` +
      `for a description, skills { "…" }`;
  } else if (/^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/.test(text)) {
    suggestion = `Write ${text.toLowerCase().replace(/_/g, '-')}: a skill name joins its words with single hyphens`;
  } else if (text.length > 64) {
    suggestion = 'A skill name has at most 64 characters';
  } else {
    suggestion =
      'A skill name is lowercase letters and digits joined by single hyphens (python-basics), at most 64 characters';
  }
  return {
    kind: 'skill-bare-name',
    code: ErrorCode.SEMANTIC_SKILL_REFERENCE_REFUSED,
    message: `\`${shown}\` in skills: [ … ] is not a skill name`,
    suggestion,
    span,
  };
}

/**
 * `skills { "@org/code-review" }` — E_SEMANTIC_128 (ADR-053 D8). The text
 * reached the prompt as written while its author believed a skill had been
 * composed; a SKILL.md is composed by `skill X from "name"` + `requires(X)`.
 */
export function skillReferenceTextRefusal(
  text: string,
  span: Span
): RefusedForm {
  const last = text.trim().split('/').pop() ?? 'skill';
  const name = last.replace(/@.*$/, '') || 'skill';
  const identifier =
    name
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join('') || 'Skill';
  return {
    kind: 'skill-reference-text',
    code: ErrorCode.SEMANTIC_SKILL_REFERENCE_REFUSED,
    message: `"${text}" is spelled like a skill reference, and a skills { } item is prose: nothing would resolve it`,
    suggestion: `Install it (pcl skill install ${text.trim()}), declare skill ${identifier} from "${name}" and compose it with requires(${identifier}); or write an expertise label without the @`,
    span,
  };
}

/**
 * `module a::b { }` — E_SEMANTIC_136 (ADR-041 D7). A segment before the last
 * would be an implicit module whose visibility and reopening nothing states;
 * the fix nests the modules, exporting the inner one.
 */
export function qualifiedModuleRefusal(
  parts: readonly string[],
  span: Span
): RefusedForm {
  const written = parts.join('::');
  const nested = parts
    .slice(1)
    .reduceRight((inner, part) => `export module ${part} { ${inner} }`, '…');
  return {
    kind: 'qualified-module',
    code: ErrorCode.SEMANTIC_QUALIFIED_MODULE_NAME,
    message: `\`module ${written}\`: a module name is one identifier`,
    suggestion: `Nest the modules: module ${parts[0] ?? 'a'} { ${nested} } — its members are then named ${written}::Name`,
    span,
  };
}

/**
 * An interface member with no consumer — E_SEMANTIC_131 (ADR-040 D5). An
 * interface requires properties and contracts and provides `fn`s; an index
 * signature, a bare method and `readonly` are each refused by name, with the
 * form that says what was meant.
 */
export function interfaceMemberRefusal(
  form: 'index-signature' | 'bare-method' | 'readonly',
  iface: string,
  member: string,
  span: Span
): RefusedForm {
  const base = {
    kind: 'interface-member' as const,
    code: ErrorCode.SEMANTIC_INTERFACE_MEMBER_REFUSED,
    span,
  };
  switch (form) {
    case 'index-signature':
      return {
        ...base,
        message: `an index signature in interface ${iface} requires nothing a persona can declare`,
        suggestion:
          'Name each property the interface requires — `tone: String` — or, for a capability, `fn name(arg: Type) -> { field: Type }`',
      };
    case 'bare-method':
      return {
        ...base,
        message: `\`${member}(…)\` in interface ${iface} is a method signature, and PCL has no methods`,
        suggestion: `Write it as \`fn ${member}(arg: Type) -> { field: Type }\`: a capability every implementer inherits, implemented in capabilities/${iface}/${member}.ts`,
      };
    case 'readonly':
      return {
        ...base,
        message: `\`readonly ${member}\` in interface ${iface}: a persona property is never reassigned, so readonly says nothing`,
        suggestion: `Remove readonly: \`${member}: …\` requires the property as it is`,
      };
  }
}

/** Why a `const` is refused by form or by place (ADR-042 D1, D2). */
export type ConstFormReason =
  | 'pattern'
  | 'several'
  | 'no-value'
  | 'misplaced'
  | 'reserved-word';

/**
 * A `const` written in a form a constant does not take, or where none is
 * declared — E_SEMANTIC_146. `where` is the body it sits in, for `misplaced`.
 */
export function constFormRefusal(
  reason: ConstFormReason,
  name: string,
  span: Span,
  where = 'this body'
): RefusedForm {
  const base = {
    kind: 'const-form' as const,
    code: ErrorCode.SEMANTIC_CONSTANT_MISPLACED,
    span,
  };
  switch (reason) {
    case 'pattern':
      return {
        ...base,
        message:
          '`const { … }` / `const [ … ]` destructures, and a constant names one value',
        suggestion:
          'Declare each name as its own constant: const Company = "Acme"',
      };
    case 'several':
      return {
        ...base,
        message: `\`const ${name} = …, …\` declares several constants in one statement`,
        suggestion: 'One name, one value: write one `const` per name',
      };
    case 'no-value':
      return {
        ...base,
        message: `Constant '${name}' has no value`,
        suggestion: `Write its value: const ${name} = "…" — a constant names a literal, fixed at compile time`,
      };
    case 'reserved-word':
      return {
        ...base,
        message: `Constant '${name}' is named by a reserved word, and a reserved word is never read as a value`,
        suggestion: `Name it otherwise — e.g. ${name}Text or ${name.charAt(0).toUpperCase()}${name.slice(1)}Value: a constant is read by its name, bare or in \${…}`,
      };
    case 'misplaced':
      return {
        ...base,
        message: `Constant '${name}' is declared in ${where}, where no constant is declared`,
        suggestion:
          'Declare it at the top of the file, in a module (export it to share it), or in a persona body, where it is a parameter a descendant may redefine',
      };
  }
}

/** Why a `param` is refused by form or by place (ADR-043 D1, D2). */
export type ParamFormReason =
  | 'several'
  | 'no-type'
  | 'default-form'
  | 'override'
  | 'misplaced'
  | 'reserved-word';

/**
 * A `param` written in a form a parameter does not take, or outside a
 * persona body — E_SEMANTIC_152. `where` is the body it sits in, for
 * `misplaced`.
 */
export function paramFormRefusal(
  reason: ParamFormReason,
  name: string,
  span: Span,
  where = 'this body'
): RefusedForm {
  const base = {
    kind: 'param-form' as const,
    code: ErrorCode.SEMANTIC_PARAM_MISPLACED,
    span,
  };
  const shape = 'one name, one enum, one optional member';
  switch (reason) {
    case 'several':
      return {
        ...base,
        message: `\`param ${name}, …\` declares several parameters in one member`,
        suggestion: `A parameter is ${shape}: write one \`param\` per name`,
      };
    case 'no-type':
      return {
        ...base,
        message: `Parameter '${name}' has no type`,
        suggestion: `A parameter is ${shape}: param ${name}: E = E.Member, with enum E { … } the values it chooses among`,
      };
    case 'default-form':
      return {
        ...base,
        message: `The default of parameter '${name}' is not a member of its enum`,
        suggestion: `A parameter is ${shape}: write the default as a member reference — param ${name}: E = E.Member — or none, and every call names one`,
      };
    case 'override':
      return {
        ...base,
        message: `\`override param ${name}\`: a parameter is never redeclared`,
        suggestion: `To fix an inherited parameter, write a constant of its name and enum — const ${name} = E.Member; a descendant narrows a choice, it never reopens one`,
      };
    case 'reserved-word':
      return {
        ...base,
        message: `Parameter '${name}' is named by a reserved word, and a reserved word is never read as a value`,
        suggestion: `Name it otherwise — e.g. ${name}Choice: a parameter is read by its name, bare or in \${…}`,
      };
    case 'misplaced':
      return {
        ...base,
        message: `Parameter '${name}' is declared in ${where}, where no parameter is declared`,
        suggestion:
          'Declare it in a persona body: a parameter chooses, per call, among the members of an enum what that persona says. A team, a workflow, a skill, an interface, a router or a file has no prompt of its own to vary',
      };
  }
}

/** Why a `slot` is refused by form or by place (ADR-044 D1, D2). */
export type SlotFormReason =
  | 'several'
  | 'no-type'
  | 'default'
  | 'override'
  | 'misplaced'
  | 'reserved-word';

/**
 * A `slot` written in a form a slot does not take, or outside a persona
 * body — E_SEMANTIC_154. `where` is the body it sits in, for `misplaced`.
 */
export function slotFormRefusal(
  reason: SlotFormReason,
  name: string,
  span: Span,
  where = 'this body'
): RefusedForm {
  const base = {
    kind: 'slot-form' as const,
    code: ErrorCode.SEMANTIC_SLOT_MISPLACED,
    span,
  };
  const shape = `slot ${name || 'name'}: Name(max: 48)`;
  switch (reason) {
    case 'several':
      return {
        ...base,
        message: `\`slot ${name}, …\` declares several slots in one member`,
        suggestion: `A slot is one name, one shape, one bound: write one \`slot\` per name — ${shape}`,
      };
    case 'no-type':
      return {
        ...base,
        message: `Slot '${name}' has no shape`,
        suggestion: `Give it a shape and a bound: ${shape}, or slot ${name || 'name'}: Identifier(max: 32)`,
      };
    case 'default':
      return {
        ...base,
        message: `Slot '${name}' has a default value`,
        suggestion: `A slot is filled by the host at instantiation, never in the file: remove the value — ${shape}. A text every agent shares is written in the intent itself`,
      };
    case 'override':
      return {
        ...base,
        message: `\`override slot ${name}\`: a slot is never redeclared`,
        suggestion:
          'An inherited slot is inherited as it is: a descendant of a template is a template, and its agents fill the slot',
      };
    case 'reserved-word':
      return {
        ...base,
        message: `Slot '${name}' is named by a reserved word, and a reserved word is never read as a value`,
        suggestion: `Name it otherwise — e.g. ${name}Name: a slot is read by its name in \${…}`,
      };
    case 'misplaced':
      return {
        ...base,
        message: `Slot '${name}' is declared in ${where}, where no slot is declared`,
        suggestion:
          'Declare it in a persona body: a slot is a hole in what one persona says, filled by the host when it creates a named agent from it. A team, a workflow, a skill, an interface, a router or a file has no identity text to fill',
      };
  }
}

/**
 * A slot's shape and bound as written (ADR-044 D3), judged — E_SEMANTIC_156
 * for each: a shape outside {@link SLOT_SHAPES} (`String` included), a bound
 * absent, not a whole number, or outside 1…`SLOT_LIMITS.maxLength`. Read on
 * the node's shape alone, so a hand-built slot is judged as a parsed one.
 */
function slotShapeRefusals(node: {
  readonly id?: unknown;
  readonly shape?: unknown;
  readonly max?: unknown;
  readonly span: Span;
}): RefusedForm[] {
  const found: RefusedForm[] = [];
  const name = nameOf(node.id).join('::');
  const shape = isNode(node.shape) ? nameOf(node.shape).join('::') : '';
  const shapeSpan = isNode(node.shape) ? node.shape.span : node.span;
  const base = {
    kind: 'slot-form' as const,
    code: ErrorCode.SEMANTIC_SLOT_SHAPE,
  };
  if (!(SLOT_SHAPES as readonly string[]).includes(shape)) {
    found.push({
      ...base,
      message:
        shape === ''
          ? `Slot '${name}' is typed with a form that is not a shape`
          : shape === 'String'
            ? `Slot '${name}' is typed String, and a slot is never free text`
            : `Slot '${name}' has shape '${shape}', which is not a slot shape`,
      suggestion: `A slot takes one of ${SLOT_SHAPES.join(', ')}: Name for a customer or brand (letters, digits, single spaces, . - ' & ,), Identifier for a code ([A-Za-z0-9_-]) — slot ${name || 'name'}: Name(max: 48)`,
      span: shapeSpan,
    });
  }
  const max = node.max;
  const limit = SLOT_LIMITS.maxLength;
  const fix = `Bound it in characters, from 1 to ${limit}: ${shape || 'Name'}(max: 48)`;
  if (!isNode(max)) {
    found.push({
      ...base,
      message: `Slot '${name}' has no bound: a slot value's length is decided at compile time`,
      suggestion: fix,
      span: shapeSpan,
    });
  } else if (
    max.kind !== 'NumberLiteral' ||
    typeof max.value !== 'number' ||
    !Number.isInteger(max.value)
  ) {
    found.push({
      ...base,
      message: `The bound of slot '${name}' is not a whole number of characters`,
      suggestion: fix,
      span: max.span,
    });
  } else if (max.value < 1 || max.value > limit) {
    found.push({
      ...base,
      message: `The bound of slot '${name}' is ${max.value}, outside 1…${limit}`,
      suggestion: fix,
      span: max.span,
    });
  }
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
//                              The walk
// ─────────────────────────────────────────────────────────────────────────────

/** The declarations that cannot be generic, and the word a diagnostic uses. */
const NOT_GENERIC: Readonly<Record<string, string>> = {
  PersonaDeclaration: 'persona',
  TeamDeclaration: 'team',
  WorkflowDeclaration: 'workflow',
  SkillDeclaration: 'skill',
  InterfaceDeclaration: 'interface',
  FunctionDeclaration: 'fn',
  MethodDeclaration: 'fn',
};

/**
 * A persona whose parent node is a persona body is nested. Only that position:
 * a persona inside a `{ }` block statement is refused whole with its block
 * (E_SEMANTIC_063), and reporting it again here would be a cascade.
 */
const PERSONA_BODY = 'PersonaBody';

/**
 * The node kinds that hold a `const` (ADR-042 D2): a file, a module (an
 * `export` around either) and a persona body. A `ConstDeclaration` anywhere
 * else exists only in an AST built by hand.
 */
const CONST_HOLDERS: ReadonlySet<string> = new Set([
  'Program',
  'ModuleDeclaration',
  'ExportDeclaration',
  PERSONA_BODY,
]);

interface Node {
  readonly kind: string;
  readonly span: Span;
  readonly [key: string]: unknown;
}

function isNode(value: unknown): value is Node {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

/** `QualifiedIdentifier` or `Identifier` as written. */
function nameOf(value: unknown): readonly string[] {
  if (!isNode(value)) return [];
  if (value.kind === 'Identifier') return [String(value.name)];
  if (value.kind === 'QualifiedIdentifier' && Array.isArray(value.parts)) {
    return value.parts.flatMap(nameOf);
  }
  return [];
}

/** A type argument as an author would have written it, for the message. */
function typeText(type: unknown): string {
  if (!isNode(type)) return '…';
  if (type.kind === 'TypeReference') {
    const name = nameOf(type.typeName).join('::');
    const args = Array.isArray(type.typeArguments) ? type.typeArguments : [];
    return args.length === 0
      ? name
      : `${name}<${args.map(typeText).join(', ')}>`;
  }
  return '…';
}

/** The type references whose arguments ADR-039 D2 refuses, per node kind. */
function namedReferences(node: Node): readonly unknown[] {
  switch (node.kind) {
    case 'PersonaDeclaration':
      return [
        node.extends,
        ...asArray(node.implements),
        ...asArray(node.requires),
      ];
    case 'InterfaceDeclaration':
      return asArray(node.extends);
    case 'PersonaCapabilitiesDeclaration':
      return asArray(node.capabilities);
    case 'PersonaFusionJudge':
      return [node.judge];
    default:
      return [];
  }
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function spanFrom(first: Span, last: Span): Span {
  return { ...first, end: last.end };
}

/** A member of an interface body, refused by form (ADR-040 D5), or none. */
function interfaceMemberRefusalOf(
  node: Node,
  iface: string
): RefusedForm | null {
  const member = nameOf(node.name).join('::');
  if (node.kind === 'IndexSignature') {
    return interfaceMemberRefusal('index-signature', iface, '', node.span);
  }
  if (node.kind === 'MethodSignature') {
    return interfaceMemberRefusal('bare-method', iface, member, node.span);
  }
  if (node.kind === 'PropertySignature' && node.readonly === true) {
    const name =
      isNode(node.name) && node.name.kind === 'StringLiteral'
        ? String(node.name.value)
        : member;
    return interfaceMemberRefusal('readonly', iface, name, node.span);
  }
  return null;
}

/** The `const` form a hand-built `VariableDeclaration` holds. */
function constFormOf(node: Node): RefusedForm {
  const declarators = asArray(node.declarations).filter(isNode);
  const first = declarators[0];
  const name = first === undefined ? '' : nameOf(first.id).join('::');
  if (declarators.length > 1)
    return constFormRefusal('several', name, node.span);
  if (
    first !== undefined &&
    isNode(first.id) &&
    first.id.kind !== 'Identifier'
  ) {
    return constFormRefusal('pattern', name, node.span);
  }
  return constFormRefusal('no-value', name, node.span);
}

/** "a team body", "a workflow body" — the holder a misplaced `const` sits in. */
function describeHolder(parent: string): string {
  const word = parent
    .replace(/(Body|Declaration|Statement|Expr)$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return word === '' ? 'this position' : `a ${word} body`;
}

/** The refusals one node carries by itself, before its children are visited. */
function refusalsOf(
  node: Node,
  parent: string,
  persona: string | null,
  iface: string | null
): RefusedForm[] {
  const found: RefusedForm[] = [];

  // Only a member of an interface **body**: the same nodes in an object type
  // (`{ a: String }`) are a type, checked by the type rules.
  if (parent === 'InterfaceDeclaration' && iface !== null) {
    const refused = interfaceMemberRefusalOf(node, iface);
    if (refused !== null) found.push(refused);
  }

  if (node.kind === 'Decorator') {
    found.push(decoratorRefusal(nameOf(node.name).join('::'), node.span));
  } else if (node.kind === 'PersonaLiteralExpression') {
    found.push(personaLiteralRefusal(nameOf(node.id).join('::'), node.span));
  } else if (node.kind === 'RefSkill') {
    found.push(skillReferenceRefusal(nameOf(node.ref), node.span));
  } else if (
    node.kind === 'StringSkill' &&
    isSkillReferenceText((node as unknown as { value: string }).value)
  ) {
    found.push(
      skillReferenceTextRefusal(
        (node as unknown as { value: string }).value,
        node.span
      )
    );
  } else if (node.kind === 'PersonaDeclaration' && parent === PERSONA_BODY) {
    found.push(
      nestedPersonaRefusal(nameOf(node.id).join('::'), persona, node.span)
    );
  } else if (
    node.kind === 'VariableDeclaration' &&
    node.declarationKind === 'const'
  ) {
    // The parser builds a `ConstDeclaration` for every `const`; the old
    // node with `const` exists only in an AST built by hand, carrying the
    // forms the new one cannot hold (ADR-042 D1).
    found.push(constFormOf(node));
  } else if (node.kind === 'ParamDeclaration' && parent !== PERSONA_BODY) {
    found.push(
      paramFormRefusal(
        'misplaced',
        nameOf(node.id).join('::'),
        node.span,
        describeHolder(parent)
      )
    );
  } else if (node.kind === 'SlotDeclaration') {
    found.push(
      ...(parent === PERSONA_BODY
        ? slotShapeRefusals(node)
        : [
            slotFormRefusal(
              'misplaced',
              nameOf(node.id).join('::'),
              node.span,
              describeHolder(parent)
            ),
          ])
    );
  } else if (node.kind === 'ConstDeclaration' && !CONST_HOLDERS.has(parent)) {
    found.push(
      constFormRefusal(
        'misplaced',
        nameOf(node.id).join('::'),
        node.span,
        describeHolder(parent)
      )
    );
  } else if (node.kind === 'ModuleDeclaration') {
    // The type admits an Identifier only; an AST built by hand may still
    // carry a qualified id, or an Identifier whose name holds `::`.
    const parts = nameOf(node.id).flatMap((part) => part.split('::'));
    if (parts.length > 1 && isNode(node.id)) {
      found.push(qualifiedModuleRefusal(parts, node.id.span));
    }
  }

  const what = NOT_GENERIC[node.kind];
  const parameters = asArray(node.typeParameters).filter(isNode);
  if (what !== undefined && parameters.length > 0) {
    found.push(
      typeParametersRefusal(
        what,
        parameters.map((parameter) => nameOf(parameter.name).join('')),
        spanFrom(parameters[0]!.span, parameters[parameters.length - 1]!.span)
      )
    );
  }

  for (const reference of namedReferences(node)) {
    if (!isNode(reference) || reference.kind !== 'TypeReference') continue;
    const args = asArray(reference.typeArguments).filter(isNode);
    if (args.length === 0) continue;
    found.push(
      typeArgumentsRefusal(
        nameOf(reference.typeName).join('::'),
        args.map(typeText).join(', '),
        reference.span
      )
    );
  }

  return found;
}

/**
 * Every refused form under `root`, in source order of discovery.
 *
 * `root` is typed `unknown` on purpose: the point of the walk is to catch a
 * form in an AST the type system no longer admits — one built by hand, or
 * read past the parser — so it trusts nothing but `kind` and the shape.
 */
export function findRefusedForms(root: unknown): RefusedForm[] {
  const found: RefusedForm[] = [];
  // A node is judged at every *position* it occupies, not once: one object
  // shared as a top-level persona and as another persona's member is legal
  // at the first and nested at the second. A position is the parent kind and
  // the enclosing persona — all `refusalsOf` reads — so a node is visited at
  // most once per distinct position, which also ends a cycle.
  const visited = new WeakMap<object, Set<string>>();

  const firstVisit = (value: object, position: string): boolean => {
    const positions = visited.get(value) ?? new Set<string>();
    if (positions.has(position)) return false;
    positions.add(position);
    visited.set(value, positions);
    return true;
  };

  const visit = (
    value: unknown,
    parent: string,
    persona: string | null,
    iface: string | null
  ): void => {
    if (typeof value !== 'object' || value === null) return;
    const position = `${parent}\u0000${persona ?? ''}\u0000${iface ?? ''}`;
    if (!firstVisit(value, position)) return;

    if (Array.isArray(value)) {
      // By index, not by iterator: an iterator can be replaced on an array
      // built by hand, and would then hide its elements.
      for (let index = 0; index < value.length; index += 1) {
        visit(value[index], parent, persona, iface);
      }
      return;
    }
    if (!isNode(value)) return;

    found.push(...refusalsOf(value, parent, persona, iface));

    const enclosing =
      value.kind === 'PersonaDeclaration'
        ? nameOf(value.id).join('::')
        : persona;
    const enclosingInterface =
      value.kind === 'InterfaceDeclaration'
        ? nameOf(value.id).join('::')
        : iface;
    // Every own string key, enumerable or not: `Object.entries` skips a
    // non-enumerable `decorators` or `members`, which a consumer reading the
    // property by name would still see. The parent passed down is the node
    // kind holding the child, so a member of `body.members` is seen with
    // `PersonaBody` as its parent.
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || key === 'span' || key === 'comments') {
        continue;
      }
      // An interface's members are seen with the interface as their parent;
      // its `extends` and `typeParameters` are clauses, not members (ADR-040).
      const holder =
        value.kind === 'InterfaceDeclaration' && key !== 'members'
          ? 'InterfaceClause'
          : value.kind;
      visit(
        (value as Record<string, unknown>)[key],
        holder,
        enclosing,
        enclosingInterface
      );
    }
  };

  visit(root, '', null, null);
  return found;
}

/**
 * The refusal a consumer past the analyzer throws: each form with its code
 * and place, and where the full diagnostics are.
 */
export function refusedFormsMessage(
  consumer: string,
  forms: readonly RefusedForm[]
): string {
  const lines = forms.map(
    (form) =>
      `${form.code} at ${form.span.start.line}:${form.span.start.column} — ${form.message}`
  );
  return (
    `${consumer} refuses a program carrying ${forms.length === 1 ? 'a form' : `${forms.length} forms`} ` +
    `PCL does not accept, which analyze() reports (ADR-039):\n  ${lines.join('\n  ')}\n` +
    'Run `pcl check` on the file for the full diagnostics.'
  );
}

/** Something a reader marked as read past an error (ADR-076 C1). */
interface RecoveredStatement {
  /** The node's kind: `Program`, or the declaration's. */
  readonly kind: string;
  /** Null for a hand-built node that carries none. */
  readonly span: Span | null;
}

/**
 * Everything of `root` marked `recovered` — a program, a declaration or a
 * list of either. A statement carries the mark when an error fell inside it;
 * the program carries it when the read reported any error, including one
 * that took its statement away with it. Only statements and programs carry
 * the mark, so only they are visited: the program's statements, a module
 * body and what an `export` wraps. Linear in the statements.
 *
 * A marked program whose statements carry no mark is reported as itself:
 * the error left no declaration behind to name.
 */
function findRecoveredStatements(root: unknown): RecoveredStatement[] {
  const found: RecoveredStatement[] = [];
  const marked: RecoveredStatement[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as {
      readonly kind?: unknown;
      readonly recovered?: unknown;
      readonly span?: Span;
      readonly statements?: unknown;
      readonly body?: unknown;
      readonly declaration?: unknown;
    };
    if (typeof node.kind !== 'string') return;
    if (node.kind === 'Program') {
      if (node.recovered === true) {
        marked.push({ kind: node.kind, span: node.span ?? null });
      }
      visit(node.statements);
      return;
    }
    if (node.recovered === true) {
      found.push({ kind: node.kind, span: node.span ?? null });
      return;
    }
    if (node.kind === 'ModuleDeclaration') visit(node.body);
    else if (node.kind === 'ExportDeclaration') visit(node.declaration);
  };
  visit(root);
  return found.length > 0 ? found : marked;
}

/**
 * The refusal of what was read past an error, in fixed words: each node's
 * kind and place — no name, no text of the source (ADR-076 C5).
 */
function recoveredStatementsMessage(
  consumer: string,
  statements: readonly RecoveredStatement[]
): string {
  const lines = statements.map((statement) =>
    statement.span === null
      ? statement.kind
      : `${statement.kind} at ${statement.span.start.line}:${statement.span.start.column}`
  );
  return (
    `${consumer} refuses a program the reader resumed past an error (ADR-076 C1): ` +
    'what it holds is the part that parsed, not what the file wrote.\n' +
    `  ${lines.join('\n  ')}\n` +
    'Fix the errors parse() returned — `pcl check` lists them — and load the file again.'
  );
}

/**
 * Throws `refusedFormsMessage` when `root` carries a refused form, then
 * `recoveredStatementsMessage` when it carries a statement read past an
 * error. The forms first: a nested persona is both, and its own refusal
 * names the fix.
 */
export function assertNoRefusedForms(
  root: unknown,
  consumer: string,
  fail: (message: string) => Error = (message) => new Error(message)
): void {
  const forms = findRefusedForms(root);
  if (forms.length > 0) throw fail(refusedFormsMessage(consumer, forms));
  const recovered = findRecoveredStatements(root);
  if (recovered.length > 0) {
    throw fail(recoveredStatementsMessage(consumer, recovered));
  }
}
