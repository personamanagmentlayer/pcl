/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — An expression as the PCL source that parses back to it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A document carries what a plain value cannot — a workflow condition, a
 * persona property typed by an interface or valued by an enum member, a
 * constant, a template (ADR-042 D8) — as PCL source, read back through the
 * parser (ADR-006 D6). This is the one printer: the fold also interpolates a
 * number or a duration as the text it prints here (ADR-042 D5).
 *
 * It refuses what it cannot print, and never approximates. The copy that lived
 * in the codegen module wrote `<ObjectExpression>` for a kind it did not know:
 * a document that re-read as a parse error at best, as a different value at
 * worst.
 *
 * Parentheses are printed where the AST has them: the parser keeps them as
 * nodes, so the source re-reads as the same tree.
 *
 * @module @pcl/loader/expression-source
 */

import type * as AST from '../ast';

/** The PCL source of `expression`; throws for a form with no source spelling. */
export function expressionToSource(expression: AST.Expression): string {
  switch (expression.kind) {
    case 'StringLiteral':
      // Every escape `JSON.stringify` writes is a PCL escape, and a
      // double-quoted PCL string does not interpolate.
      return JSON.stringify(expression.value);
    case 'NumberLiteral':
      return expression.raw !== '' ? expression.raw : String(expression.value);
    case 'BooleanLiteral':
      return String(expression.value);
    case 'NullLiteral':
      return 'null';
    case 'DurationLiteral':
      return `${expression.value}${expression.unit}`;
    case 'Identifier':
      return expression.name;
    case 'ParenthesizedExpression':
      return `(${expressionToSource(expression.expression)})`;
    case 'UnaryExpression':
      return unaryToSource(expression);
    case 'BinaryExpression':
      return `${expressionToSource(expression.left)} ${expression.operator} ${expressionToSource(expression.right)}`;
    case 'MemberExpression':
      // `Review::Channel.Email` travels as written (ADR-041 A7 as amended by
      // ADR-042 D8): a document carries the reference, not the literal.
      if (expression.object.kind === 'QualifiedIdentifier') {
        return `${pathToSource(expression.object)}.${expression.property.name}`;
      }
      return `${expressionToSource(expression.object)}${expression.optional ? '?.' : '.'}${expression.property.name}`;
    case 'PathExpression':
      return pathToSource(expression.path);
    case 'TemplateLiteral':
      return `\`${templateBodyToSource(expression)}\``;
    case 'CallExpression':
      return callToSource(expression);
    case 'ArrayExpression':
      return `[${expression.elements.map(elementToSource).join(', ')}]`;
    case 'ObjectExpression':
      return `{ ${expression.properties.map(propertyToSource).join(', ')} }`;
    default:
      throw new Error(noSourceForm(expression.kind));
  }
}

function pathToSource(path: AST.QualifiedIdentifier): string {
  return path.parts.map((part) => part.name).join('::');
}

/**
 * A template's body — what lies between its backquotes — as PCL source: the
 * text escaped so it lexes back to itself, each substitution as `${name}`.
 * The `{ template: "…" }` spelling of a document carries exactly this.
 */
export function templateBodyToSource(template: AST.TemplateLiteral): string {
  let out = '';
  template.quasis.forEach((quasi, index) => {
    out += escapeTemplateText(quasi.value);
    const expression = template.expressions[index];
    if (expression !== undefined) {
      out += `\${${expressionToSource(expression)}}`;
    }
  });
  return out;
}

/** Template text escaped so the lexer reads it back unchanged. */
function escapeTemplateText(text: string): string {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '\\' || char === '`') {
      out += '\\' + char;
    } else if (char === '$' && text[index + 1] === '{') {
      out += '\\$';
    } else {
      const code = char.charCodeAt(0);
      out +=
        code < 0x20 && char !== '\n' && char !== '\t'
          ? '\\u{' + code.toString(16) + '}'
          : char;
    }
  }
  return out;
}

function unaryToSource(expression: AST.UnaryExpression): string {
  if (!expression.prefix || !['+', '-', '!'].includes(expression.operator)) {
    throw new Error(noSourceForm(`UnaryExpression '${expression.operator}'`));
  }
  return `${expression.operator}${expressionToSource(expression.argument)}`;
}

function callToSource(expression: AST.CallExpression): string {
  if (expression.typeArguments.length > 0 || expression.optional) {
    throw new Error(noSourceForm('CallExpression with type arguments'));
  }
  return `${expressionToSource(expression.callee)}(${expression.arguments
    .map(expressionToSource)
    .join(', ')})`;
}

function elementToSource(
  element: AST.Expression | AST.SpreadElement | null
): string {
  if (element === null || element.kind === 'SpreadElement') {
    throw new Error(noSourceForm('array hole or spread'));
  }
  return expressionToSource(element);
}

function propertyToSource(property: AST.ObjectProperty): string {
  if (property.kind !== 'ObjectKeyValueProperty') {
    throw new Error(noSourceForm(property.kind));
  }
  const key = property.key;
  const name =
    key.kind === 'Identifier'
      ? key.name
      : key.kind === 'StringLiteral'
        ? JSON.stringify(key.value)
        : key.raw;
  return `${name}: ${expressionToSource(property.value)}`;
}

function noSourceForm(kind: string): string {
  return `${kind} has no document form: only literals, names, member access, calls, operators, lists and mappings are written as PCL source`;
}
