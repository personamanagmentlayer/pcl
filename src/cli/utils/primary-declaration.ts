/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The declaration a persona document is "about"
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A file may declare helper skills, capabilities or interfaces alongside the
 * thing it actually publishes — `examples/personas/fullstack-developer.pcl`
 * declares a `capability RunTests` and a `skill ChangeDiscipline` before its
 * `persona`. Two consumers used to take whichever declaration the parser
 * produced *first* instead of the one the file is about: `pcl registry
 * create` published the skill as the artifact, and the REPL's `.examples`
 * showed the capability's `description:` for the persona's. Both bugs were
 * the same root cause, so they share this one search.
 *
 * @module @pcl/cli/utils/primary-declaration
 */

import { programAsLoaded } from '../../compose/loaded-program';
import type * as AST from '../../ast';

/**
 * The declaration kinds a file may publish as its artifact, in priority
 * order. A persona always outranks a team, which outranks a workflow, which
 * outranks a skill — never "whichever came first in the source".
 */
export const DECLARATION_PRIORITY: readonly string[] = [
  'PersonaDeclaration',
  'TeamDeclaration',
  'WorkflowDeclaration',
  'SkillDeclaration',
];

/**
 * The declaration a program is "about": the first statement of the
 * highest-priority kind present, per {@link DECLARATION_PRIORITY}. `null`
 * when the program declares none of them (a file of only capabilities,
 * interfaces or comments).
 */
export function primaryDeclaration(program: AST.Program): AST.Statement | null {
  // What a file exports is what it publishes (ADR-035): a team must declare
  // the personas it is made of, so without this a team or a workflow was
  // never the artifact — its own members always outranked it.
  const exported = new Set(
    program.statements.flatMap((statement) => {
      if (statement.kind !== 'ExportDeclaration') return [];
      const declaration = (statement as AST.ExportDeclaration).declaration;
      return declaration === null ? [] : [declarationKey(declaration)];
    })
  );
  const loaded = programAsLoaded(program).statements;
  const statements =
    exported.size > 0
      ? loaded.filter((s) => exported.has(declarationKey(s)))
      : loaded;
  for (const kind of DECLARATION_PRIORITY) {
    const found = statements.find((s) => s.kind === kind);
    if (found) return found;
  }
  return null;
}

/** A declaration's kind and name, the same before and after loading. */
function declarationKey(statement: AST.Statement): string {
  const id = (statement as unknown as { id?: { name?: unknown } }).id;
  return `${statement.kind}:${typeof id?.name === 'string' ? id.name : ''}`;
}

/** A declaration's body members, read structurally so every declaration kind
 * (which differ in their TypeScript type) can be walked the same way. */
function membersOf(
  declaration: AST.Statement
): readonly { readonly kind: string }[] {
  const body = (declaration as unknown as { body?: { members?: unknown } })
    .body;
  return Array.isArray(body?.members)
    ? (body.members as readonly { readonly kind: string }[])
    : [];
}

/** An `ObjectKeyValueProperty`'s key, whichever literal form the parser kept. */
function objectKeyName(
  key: AST.Identifier | AST.StringLiteral | AST.NumberLiteral
): string {
  return key.kind === 'Identifier' ? key.name : String(key.value);
}

/** A string out of a property initializer. Only a literal carries a value
 * worth publishing; anything computed is ignored rather than guessed at. */
function literalString(
  expression: AST.Expression | null | undefined
): string | undefined {
  if (!expression) return undefined;
  if (expression.kind === 'StringLiteral') {
    return (expression as AST.StringLiteral).value;
  }
  return undefined;
}

/**
 * The declaration's own `description`: a flat `description: "…"` property on
 * its body, or — for a persona written in ARAL manifest shape — the nested
 * `metadata.description`. Never a member's own `description` (a `capability`
 * or `skill` the declaration composes has one of its own, and it is not
 * this declaration's).
 */
export function declaredDescription(
  declaration: AST.Statement
): string | undefined {
  let fromMetadataBlock: string | undefined;

  for (const member of membersOf(declaration)) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const property = member as unknown as AST.PropertyDeclaration;
    const key = property.name.name;

    if (key === 'description') {
      const value = literalString(property.initializer);
      if (value !== undefined) return value;
    }

    if (
      key === 'metadata' &&
      property.initializer?.kind === 'ObjectExpression'
    ) {
      for (const prop of (property.initializer as AST.ObjectExpression)
        .properties) {
        if (prop.kind !== 'ObjectKeyValueProperty') continue;
        if (objectKeyName(prop.key) !== 'description') continue;
        const value = literalString(prop.value);
        if (value !== undefined) fromMetadataBlock = value;
      }
    }
  }

  return fromMetadataBlock;
}

/**
 * The declaration's display name: a flat `name: "…"` property (personas
 * only) or its ARAL `metadata.name`, falling back to the identifier the
 * document was declared with.
 */
export function declaredName(declaration: AST.Statement): string | undefined {
  let fromMetadataBlock: string | undefined;

  for (const member of membersOf(declaration)) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const property = member as unknown as AST.PropertyDeclaration;
    const key = property.name.name;

    if (key === 'name') {
      const value = literalString(property.initializer);
      if (value !== undefined) return value;
    }

    if (
      key === 'metadata' &&
      property.initializer?.kind === 'ObjectExpression'
    ) {
      for (const prop of (property.initializer as AST.ObjectExpression)
        .properties) {
        if (prop.kind !== 'ObjectKeyValueProperty') continue;
        if (objectKeyName(prop.key) !== 'name') continue;
        const value = literalString(prop.value);
        if (value !== undefined) fromMetadataBlock = value;
      }
    }
  }

  if (fromMetadataBlock !== undefined) return fromMetadataBlock;
  const id = (declaration as unknown as { id?: AST.Identifier }).id;
  return id?.name;
}
