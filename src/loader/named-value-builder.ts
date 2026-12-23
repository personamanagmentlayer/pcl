/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Named values in a document (ADR-042 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A JSON or YAML document carries a program **before** its named values are
 * folded: that a value comes from a constant is data, and a document that no
 * longer said so would describe another program. Two spellings, read here and
 * written by `./writer`:
 *
 * - `constants: { Company: '"Acme"', Rounds: 'Int = 3' }` — at the root, in a
 *   module entry and in a persona entry, each value the PCL source after the
 *   colon (`[override] [Type =] value`), exactly as `properties:` carries a
 *   property. A plain string cannot serve: `"Company"` would be ambiguous
 *   between the text and the reference;
 * - `{ template: "Review ${Lang} code" }` — a constraint, a skill's
 *   instructions or description: the template's body, PCL escapes included.
 *   A plain string stays text, `${` and all.
 *
 * Every source is read through the parser and never evaluated; the analyzer
 * then holds the declaration to the rules a `.pcl` file is held to.
 *
 * @module @pcl/loader/named-value-builder
 */

import type * as AST from '../ast';
import { parse } from '../parser';
import { ErrorCode, type PCLError, type Span } from '../types';
import type { DocValue } from './document';
import { respan } from './workflow-builder';

/** The property `name: <text>` of a throwaway persona, as the parser reads it. */
function sourceProperty(text: string): AST.PropertyDeclaration | null {
  const parsed = parse(`persona __Document {\n__value: ${text}\n}`);
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'PersonaDeclaration') return null;
  const [member, ...others] = only.body.members;
  if (others.length > 0 || member?.kind !== 'PropertyDeclaration') return null;
  if (member.name.name !== '__value' || member.modifiers.length > 0) {
    return null;
  }
  return member;
}

/**
 * True for a constant expression's **form** (ADR-042 D1): a literal, a
 * negative number, a template, a name, a path, a member read (an enum
 * member), or a list or mapping of them. Whether a name names a constant is
 * the analyzer's to decide; an operator or a call is refused here.
 */
export function isConstantForm(expression: AST.Expression): boolean {
  switch (expression.kind) {
    case 'StringLiteral':
    case 'NumberLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'DurationLiteral':
    case 'TemplateLiteral':
    case 'Identifier':
    case 'PathExpression':
      return true;
    case 'UnaryExpression':
      return (
        expression.operator === '-' &&
        expression.argument.kind === 'NumberLiteral'
      );
    case 'MemberExpression':
      return (
        !expression.optional &&
        (expression.object.kind === 'Identifier' ||
          expression.object.kind === 'QualifiedIdentifier')
      );
    case 'ArrayExpression':
      return expression.elements.every(
        (element) =>
          element !== null &&
          element.kind !== 'SpreadElement' &&
          isConstantForm(element)
      );
    case 'ObjectExpression':
      return expression.properties.every(
        (property) =>
          property.kind === 'ObjectKeyValueProperty' &&
          isConstantForm(property.value)
      );
    default:
      return false;
  }
}

/** `[override] [Type =] value` as a constant named `name`, or null. */
export function constantFromSource(
  name: string,
  source: string,
  span: Span,
  nameSpan: Span
): AST.ConstDeclaration | null {
  const text = source.trim();
  const marked = /^override\s/.test(text);
  const rest = marked ? text.slice('override'.length).trim() : text;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || rest === '') return null;
  const modifiers: AST.Modifier[] = marked
    ? [{ kind: 'Modifier', type: 'override', span }]
    : [];
  const fromFile = textSourceConstant(rest, span);
  if (fromFile !== undefined) {
    if (fromFile === null) return null;
    return {
      kind: 'ConstDeclaration',
      modifiers,
      id: { kind: 'Identifier', name, span: nameSpan },
      type: fromFile.type,
      value: null,
      source: fromFile.source,
      span,
    };
  }
  const property = sourceProperty(rest);
  if (property === null || property.initializer === null) return null;
  if (!isConstantForm(property.initializer)) return null;
  return {
    kind: 'ConstDeclaration',
    modifiers,
    id: { kind: 'Identifier', name, span: nameSpan },
    type: property.type === null ? null : respan(property.type, span),
    value: respan(property.initializer, span),
    source: null,
    span,
  };
}

/**
 * `[Type] from "./x.md"` (ADR-066 D1) as the parser's own `const` rule reads
 * it — undefined when `text` is not that spelling, null when it is and the
 * parser refuses it. The file is not read here: the loader resolves it from
 * the document's project, exactly as for a `.pcl`.
 */
function textSourceConstant(
  text: string,
  span: Span
):
  | { readonly type: AST.TypeNode | null; readonly source: AST.TextSource }
  | null
  | undefined {
  const match = /^(?:(.+?)\s+)?from\s+("(?:[^"\\]|\\.)*")$/s.exec(text);
  if (match === null) return undefined;
  const type = match[1];
  const parsed = parse(
    `const __Document${type === undefined ? '' : `: ${type}`} from ${match[2]}`
  );
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'ConstDeclaration') return null;
  if (only.source === null) return null;
  return {
    type: only.type === null ? null : respan(only.type, span),
    source: respan(only.source, span),
  };
}

/**
 * `language: { type: Language, default: Language.TypeScript }` as the
 * parameter a `.pcl` declares (ADR-043 D11), or null. Read by the parser's
 * own `param` rule inside a fixed wrapper, so every form it refuses — no
 * type, a default that is no member reference, a literal union — is refused
 * for a document too, never accepted by a second reader.
 */
export function paramFromSource(
  name: string,
  type: string,
  defaultSource: string | null,
  span: Span,
  nameSpan: Span
): AST.ParamDeclaration | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || type.trim() === '') return null;
  const parsed = parse(
    `persona __Document {
param ${name}: ${type.trim()}${defaultSource === null ? '' : ` = ${defaultSource.trim()}`}
}`
  );
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'PersonaDeclaration') return null;
  const [member, ...others] = only.body.members;
  if (others.length > 0 || member?.kind !== 'ParamDeclaration') return null;
  return {
    kind: 'ParamDeclaration',
    id: { kind: 'Identifier', name, span: nameSpan },
    type: respan(member.type, span),
    default: member.default === null ? null : respan(member.default, span),
    span,
  };
}

/**
 * A persona document's `params:` (ADR-043 D11): each entry `{ type, default? }`,
 * read into the node the grammar produces so the analyzer holds a document's
 * parameter to the rules a `.pcl`'s is held to.
 */
export function readParams(
  value: DocValue,
  errors: PCLError[]
): AST.ParamDeclaration[] {
  const example =
    'params: { language: { type: Language, default: Language.TypeScript }, rigor: { type: Rigor } }';
  if (value.kind !== 'map') {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"params" must map a parameter's name to its type and default

Suggestion: ${example}`,
      span: value.span,
    });
    return [];
  }
  const out: AST.ParamDeclaration[] = [];
  for (const item of value.entries) {
    const entry = item.value;
    const fields =
      entry.kind === 'map'
        ? new Map(entry.entries.map((field) => [field.key, field.value]))
        : null;
    const text = (key: string): string | null | undefined => {
      const found = fields?.get(key);
      if (found === undefined) return undefined;
      return found.kind === 'scalar' && typeof found.value === 'string'
        ? found.value
        : null;
    };
    const type = text('type');
    const fallback = text('default');
    const unknown =
      entry.kind === 'map'
        ? entry.entries.find(
            (field) => !['type', 'default'].includes(field.key)
          )
        : undefined;
    const declaration =
      fields === null ||
      unknown !== undefined ||
      typeof type !== 'string' ||
      fallback === null
        ? null
        : paramFromSource(
            item.key,
            type,
            fallback ?? null,
            entry.span,
            item.keySpan
          );
    if (declaration === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"params.${item.key}" is not a parameter: { type: <enum>, default?: <member> }${unknown === undefined ? '' : ` — "${unknown.key}" is not one of its fields`}

Suggestion: ${example}`,
        span: entry.span,
      });
      continue;
    }
    out.push(declaration);
  }
  return out;
}

/**
 * `customer: { shape: Name, max: 48 }` as the slot a `.pcl` declares
 * (ADR-044 D12), or null. Read by the parser's own `slot` rule inside a fixed
 * wrapper, so a document's slot is the node a `.pcl` produces and the
 * analyzer judges its shape and bound by the same rule (E_SEMANTIC_156).
 */
function slotFromDocument(
  name: string,
  shape: string,
  max: number,
  span: Span,
  nameSpan: Span
): AST.SlotDeclaration | null {
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(shape) ||
    !Number.isFinite(max)
  ) {
    return null;
  }
  const parsed = parse(
    `persona __Document {
slot ${name}: ${shape}(max: ${String(max)})
}`
  );
  if (!parsed.ok || parsed.value.errors.length > 0) return null;
  const [only, ...rest] = parsed.value.program.statements;
  if (rest.length > 0 || only?.kind !== 'PersonaDeclaration') return null;
  const [member, ...others] = only.body.members;
  if (others.length > 0 || member?.kind !== 'SlotDeclaration') return null;
  return {
    kind: 'SlotDeclaration',
    id: { kind: 'Identifier', name, span: nameSpan },
    shape: { ...member.shape, span },
    max: member.max === null ? null : respan(member.max, span),
    span,
  };
}

/**
 * A persona document's `slots:` (ADR-044 D12): each entry `{ shape, max }`.
 * An entry of another form is refused with its place
 * (`PARSE_INVALID_FIELD_TYPE`); a shape or bound the language refuses is
 * read as written and refused by the analyzer, as in a `.pcl`.
 */
export function readSlots(
  value: DocValue,
  errors: PCLError[]
): AST.SlotDeclaration[] {
  const example = 'slots: { customer: { shape: Name, max: 48 } }';
  if (value.kind !== 'map') {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"slots" must map a slot's name to its shape and bound

Suggestion: ${example}`,
      span: value.span,
    });
    return [];
  }
  const out: AST.SlotDeclaration[] = [];
  for (const item of value.entries) {
    const entry = item.value;
    const fields =
      entry.kind === 'map'
        ? new Map(entry.entries.map((field) => [field.key, field.value]))
        : null;
    const shape = fields?.get('shape');
    const max = fields?.get('max');
    const unknown =
      entry.kind === 'map'
        ? entry.entries.find((field) => !['shape', 'max'].includes(field.key))
        : undefined;
    const declaration =
      unknown === undefined &&
      shape?.kind === 'scalar' &&
      typeof shape.value === 'string' &&
      max?.kind === 'scalar' &&
      typeof max.value === 'number'
        ? slotFromDocument(
            item.key,
            shape.value,
            max.value,
            entry.span,
            item.keySpan
          )
        : null;
    if (declaration === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"slots.${item.key}" is not a slot: { shape: Name | Identifier, max: <1 to 64> }${unknown === undefined ? '' : ` — "${unknown.key}" is not one of its fields`}

Suggestion: ${example}`,
        span: entry.span,
      });
      continue;
    }
    out.push(declaration);
  }
  return out;
}

/** A template's body — between its backquotes — as a template, or null. */
export function templateFromBody(
  body: string,
  span: Span
): AST.TemplateLiteral | null {
  const property = sourceProperty(`\`${body}\``);
  const template = property?.initializer;
  if (template?.kind !== 'TemplateLiteral' || property?.type !== null) {
    return null;
  }
  return respan(template, span);
}

/**
 * `constants:` — a mapping of name to PCL source — as declarations, each
 * refused one reported with its place (`PARSE_INVALID_FIELD_TYPE`).
 */
export function readConstants(
  value: DocValue,
  label: string,
  errors: PCLError[]
): AST.ConstDeclaration[] {
  if (value.kind !== 'map') {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"${label}" must map a constant's name to its PCL source\n\nSuggestion: ${label}: { Company: '"Acme"', Rounds: 'Int = 3' }`,
      span: value.span,
    });
    return [];
  }
  const out: AST.ConstDeclaration[] = [];
  for (const item of value.entries) {
    const source =
      item.value.kind === 'scalar' && typeof item.value.value === 'string'
        ? item.value.value
        : null;
    const declaration =
      source === null
        ? null
        : constantFromSource(item.key, source, item.value.span, item.keySpan);
    if (declaration === null) {
      errors.push({
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: `"${label}.${item.key}" is not a constant's PCL source\n\nSuggestion: Write the value as PCL source in a string — '"Acme"', 'Int = 3', '\`Welcome to \${Company}\`' — a literal, a template, a constant, an enum member, or a list or mapping of them; never an operator or a call`,
        span: item.value.span,
      });
      continue;
    }
    out.push(declaration);
  }
  return out;
}

/**
 * `{ template: "…" }` as a template, or null when `value` is not that
 * spelling. `errors` receives the refusal of a body that does not read.
 */
export function readTemplate(
  value: DocValue,
  label: string,
  errors: PCLError[]
): AST.TemplateLiteral | null {
  if (value.kind !== 'map') return null;
  const [entry, ...rest] = value.entries;
  if (entry?.key !== 'template' || rest.length > 0) return null;
  const body =
    entry.value.kind === 'scalar' && typeof entry.value.value === 'string'
      ? entry.value.value
      : null;
  const template = body === null ? null : templateFromBody(body, value.span);
  if (template === null) {
    errors.push({
      code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
      message: `"${label}.template" is not a template's body\n\nSuggestion: Write the text between the backquotes, PCL escapes included: { template: "Review \${Lang} code" }`,
      span: entry.value.span,
    });
  }
  return template;
}
