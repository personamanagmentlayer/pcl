/**
 * PCL Language Server — names as the scope rule resolves them (ADR-041 D12)
 *
 * Definition, hover, references, rename and completion after `Review::` read
 * the file's names through the one resolver every other consumer uses
 * (`compose/scope`), never by matching words: `Critic` inside module Review
 * and a top-level `Critic` are two declarations, and `Review::Critic` names
 * the first from anywhere. Each **site** is one identifier of the source — a
 * declaration's name or one segment of a reference — with the declaration it
 * designates; references and rename are the sites that designate one
 * declaration.
 *
 * A constant (ADR-042 D10) is a site where it is declared and wherever a
 * value reads it — bare, by path, inside `${…}`. A persona constant and every
 * redefinition of it down the inheritance chain designate one declaration,
 * the furthest ancestor's: renaming it renames the redefinitions and their
 * reads. A persona parameter (ADR-043) is one of those names: its sites are
 * its declaration, its reads in identity texts, the `fn` arguments bound to
 * it, the constant a descendant fixes it with, and the argument names of the
 * workflow steps that bind it.
 */

import {
  CompletionItem,
  CompletionItemKind,
} from 'vscode-languageserver/node.js';

import type * as AST from '../ast';
import type { Span } from '../types';
import {
  declaredName,
  exportsOf,
  indexProgramScopes,
  isWithin,
  lookupBare,
  resolveDeclarationName,
  type DeclarationScope,
  type ProgramScopes,
  type ScopeEntry,
  type ScopedNode,
} from '../compose/scope';

/**
 * What a site designates: a declaration of a scope, a persona parameter or a
 * template slot (ADR-044).
 */
export type SiteDeclaration =
  | ScopedNode
  | AST.ParamDeclaration
  | AST.SlotDeclaration;

/** One identifier of the file and what it designates. */
export interface NameSite {
  readonly span: Span;
  readonly name: string;
  readonly declaration: SiteDeclaration;
  /** True for the declaration's own name, false for a reference to it. */
  readonly declares: boolean;
}

type Scope = DeclarationScope<ScopedNode>;

/** The declarations whose `id` is their name in a scope. */
const NAMED_DECLARATIONS: ReadonlySet<string> = new Set([
  'PersonaDeclaration',
  'TeamDeclaration',
  'WorkflowDeclaration',
  'SkillDeclaration',
  'TypeDeclaration',
  'InterfaceDeclaration',
  'EnumDeclaration',
  'RouterDeclaration',
  'ExperimentDeclaration',
  'StateMachineDeclaration',
  'ModuleDeclaration',
  'ConstDeclaration',
]);

/** A persona's own names: its constants, its parameters and its slots. */
export type PersonaName =
  | AST.ConstDeclaration
  | AST.ParamDeclaration
  | AST.SlotDeclaration;

/** Persona names by name, each as the declaration its family shares. */
type PersonaNames = ReadonlyMap<string, PersonaName>;

/**
 * The constants and parameters a persona sees — its ancestors' and its own —
 * each mapped to the **furthest** ancestor's declaration of that name: a
 * redefinition is the same name given another value, and the constant that
 * fixes a parameter is that parameter.
 */
export function personaNames(
  persona: AST.PersonaDeclaration,
  scopes: ProgramScopes
): PersonaNames {
  const chain: AST.PersonaDeclaration[] = [persona];
  const seen = new Set<AST.PersonaDeclaration>(chain);
  for (let current = persona; current.extends != null; ) {
    const from = scopes.scopeOf(current) ?? scopes.file;
    const resolved = resolveDeclarationName(
      from,
      current.extends.typeName.parts.map((part) => part.name)
    );
    const parent = resolved.ok ? resolved.entry.declaration : null;
    if (parent?.kind !== 'PersonaDeclaration' || seen.has(parent)) break;
    seen.add(parent);
    chain.push(parent);
    current = parent;
  }
  const roots = new Map<string, PersonaName>();
  for (const level of chain.reverse()) {
    for (const member of level.body.members) {
      if (
        (member.kind === 'ConstDeclaration' ||
          member.kind === 'ParamDeclaration' ||
          member.kind === 'SlotDeclaration') &&
        !roots.has(member.id.name)
      ) {
        roots.set(member.id.name, member);
      }
    }
  }
  return roots;
}

const SITES = new WeakMap<AST.Program, readonly NameSite[]>();

/** Every site of a program, in source order of discovery. Memoized per AST. */
export function nameSites(program: AST.Program): readonly NameSite[] {
  const known = SITES.get(program);
  if (known) return known;
  const scopes = indexProgramScopes(program.statements);
  const sites: NameSite[] = [];

  const resolvePath = (
    parts: readonly AST.Identifier[],
    scope: Scope,
    composition: boolean
  ): void => {
    let unit = null as Scope | null;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      // A composition `A :: B` names each operand from where it is written.
      const entry: ScopeEntry<ScopedNode> | null =
        index === 0 || composition
          ? (lookupBare(scope, part.name)?.entry ?? null)
          : (unit?.own(part.name) ?? null);
      if (entry === null) return;
      sites.push({
        span: part.span,
        name: part.name,
        declaration: entry.declaration,
        declares: false,
      });
      unit = entry.module;
      if (unit === null && !composition) return;
    }
  };

  const reference = (identifier: AST.Identifier, scope: Scope): void => {
    if (!identifier.name.includes('::')) {
      resolvePath([identifier], scope, false);
      return;
    }
    // `route(Review::R)`, a weights key, `agent(Review::P)`: one Identifier
    // whose name is the path. Its first and last segments sit at the two
    // ends of its span; a middle one's place is not kept, and gets no site.
    const segments = identifier.name.split('::');
    const { start, end } = identifier.span;
    const head = segments[0]!;
    const last = segments[segments.length - 1]!;
    const spanAt = (
      from: number,
      length: number,
      line: number,
      column: number
    ): Span => ({
      ...identifier.span,
      start: { line, column, offset: from },
      end: { line, column: column + length, offset: from + length },
    });
    const parts: AST.Identifier[] = segments.map((name, index) => ({
      kind: 'Identifier',
      name,
      span:
        index === 0
          ? spanAt(start.offset, head.length, start.line, start.column)
          : index === segments.length - 1
            ? spanAt(
                end.offset - last.length,
                last.length,
                end.line,
                end.column - last.length
              )
            : { ...identifier.span, start: end, end },
    }));
    const before = sites.length;
    resolvePath(parts, scope, false);
    // Middle segments have no place of their own: their sites are dropped.
    for (let index = sites.length - 1; index >= before; index -= 1) {
      const site = sites[index]!;
      if (site.span.start.offset === site.span.end.offset)
        sites.splice(index, 1);
    }
  };

  const constant = (
    identifier: AST.Identifier,
    scope: Scope,
    persona: PersonaNames | null
  ): void => {
    const own = persona?.get(identifier.name);
    const declaration =
      own ?? lookupBare(scope, identifier.name)?.entry.declaration;
    if (
      declaration?.kind !== 'ConstDeclaration' &&
      declaration?.kind !== 'ParamDeclaration' &&
      declaration?.kind !== 'SlotDeclaration'
    ) {
      return;
    }
    sites.push({
      span: identifier.span,
      name: identifier.name,
      declaration,
      declares: false,
    });
  };

  /** A value: the constants it reads, bare, by path or in a template. */
  const value = (
    node: AST.Expression,
    scope: Scope,
    persona: PersonaNames | null
  ): void => {
    switch (node.kind) {
      case 'Identifier':
        constant(node, scope, persona);
        return;
      case 'PathExpression':
        resolvePath(node.path.parts, scope, false);
        return;
      case 'TemplateLiteral':
        for (const part of node.expressions) value(part, scope, persona);
        return;
      case 'MemberExpression':
        if (node.object.kind === 'QualifiedIdentifier') {
          resolvePath(node.object.parts, scope, false);
        } else {
          value(node.object, scope, persona);
        }
        return;
      case 'ArrayExpression':
        for (const element of node.elements) {
          if (element !== null && element.kind !== 'SpreadElement') {
            value(element, scope, persona);
          }
        }
        return;
      case 'ObjectExpression':
        for (const property of node.properties) {
          if (property.kind === 'ObjectKeyValueProperty') {
            value(property.value, scope, persona);
          }
        }
        return;
      case 'BinaryExpression':
        value(node.left, scope, persona);
        value(node.right, scope, persona);
        return;
      case 'UnaryExpression':
        value(node.argument, scope, persona);
        return;
      case 'ParenthesizedExpression':
        value(node.expression, scope, persona);
        return;
      case 'CallExpression':
        for (const argument of node.arguments) value(argument, scope, persona);
        return;
      default:
        return;
    }
  };

  /** A persona's body: its constants and their reads resolve first in it. */
  const personaBody = (persona: AST.PersonaDeclaration, scope: Scope): void => {
    const constants = personaNames(persona, scopes);
    visit([persona.extends, persona.implements, persona.requires], scope);
    for (const member of persona.body.members) {
      switch (member.kind) {
        case 'ParamDeclaration':
          sites.push({
            span: member.id.span,
            name: member.id.name,
            declaration: constants.get(member.id.name) ?? member,
            declares: true,
          });
          visit(member.type, scope);
          if (member.default !== null) visit(member.default, scope);
          break;
        case 'SlotDeclaration':
          // A slot (ADR-044): its name a declaration of the persona's, so a
          // rename reaches every `${slot}` its descendants read.
          sites.push({
            span: member.id.span,
            name: member.id.name,
            declaration: constants.get(member.id.name) ?? member,
            declares: true,
          });
          break;
        case 'MethodDeclaration':
          // `fn f(x: E = p)`: the argument bound to parameter p.
          for (const parameter of member.parameters) {
            if (parameter.initializer?.kind === 'Identifier') {
              constant(parameter.initializer, scope, constants);
            }
          }
          visit(member, scope);
          break;
        case 'ConstDeclaration':
          sites.push({
            span: member.id.span,
            name: member.id.name,
            declaration: constants.get(member.id.name) ?? member,
            declares: true,
          });
          // `const X from "…"` reads a file, not a name (ADR-066 D1).
          if (member.value !== null) value(member.value, scope, constants);
          if (member.type !== null) visit(member.type, scope);
          break;
        case 'PropertyDeclaration':
          // `provider:` names a host key, never a constant (ADR-023).
          if (member.initializer !== null && member.name.name !== 'provider') {
            value(member.initializer, scope, constants);
          }
          if (member.type !== null) visit(member.type, scope);
          break;
        default:
          visit(member, scope);
      }
    }
  };

  /** `Reviewer(language: …)`: each argument names a parameter of the step's persona. */
  const stepArguments = (step: AST.WorkflowPersonaRef, scope: Scope): void => {
    if (step.arguments.length === 0) return;
    const persona = stepPersona(step, scope);
    if (persona === null) return;
    const names = personaNames(persona, scopes);
    for (const argument of step.arguments) {
      const declaration = names.get(argument.name.name);
      if (declaration?.kind !== 'ParamDeclaration') continue;
      sites.push({
        span: argument.name.span,
        name: argument.name.name,
        declaration,
        declares: false,
      });
    }
  };

  const visit = (node: unknown, scope: Scope): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, scope);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const kind = (node as { kind?: unknown }).kind;

    if (typeof kind === 'string' && NAMED_DECLARATIONS.has(kind)) {
      const declaration = node as ScopedNode & { readonly id: AST.Identifier };
      if (declaration.id?.kind === 'Identifier') {
        sites.push({
          span: declaration.id.span,
          name: declaration.id.name,
          declaration,
          declares: true,
        });
      }
      if (kind === 'ModuleDeclaration') {
        const unit = declaration as unknown as AST.ModuleDeclaration;
        visit(unit.body, scopes.moduleScope(unit) ?? scope);
        return;
      }
    }

    switch (kind) {
      case 'Decorator':
      case 'RefSkill':
        return;
      case 'PersonaDeclaration':
        personaBody(node as AST.PersonaDeclaration, scope);
        return;
      case 'ConstDeclaration': {
        const declaration = node as AST.ConstDeclaration;
        if (declaration.value !== null) value(declaration.value, scope, null);
        if (declaration.type !== null) visit(declaration.type, scope);
        return;
      }
      case 'PropertyDeclaration': {
        const property = node as AST.PropertyDeclaration;
        if (property.initializer !== null) {
          value(property.initializer, scope, null);
        }
        if (property.type !== null) visit(property.type, scope);
        return;
      }
      case 'PathExpression':
      case 'TemplateLiteral':
        value(node as AST.Expression, scope, null);
        return;
      case 'ExprConstraint':
        value((node as { value: AST.Expression }).value, scope, null);
        return;
      case 'TemplateConstraint':
        value((node as AST.TemplateConstraint).template, scope, null);
        return;
      case 'WorkflowConditionDeclaration':
      case 'WorkflowConditionalExpr':
      case 'WorkflowLoopExpr':
      case 'MergeArgument':
        for (const [key, child] of Object.entries(node)) {
          if (key === 'span' || typeof child !== 'object' || child === null) {
            continue;
          }
          if (key === 'condition' || key === 'iterable' || key === 'value') {
            value(child as AST.Expression, scope, null);
          } else {
            visit(child, scope);
          }
        }
        return;
      case 'TypeReference': {
        const reference = node as AST.TypeReference;
        resolvePath(reference.typeName.parts, scope, false);
        visit(reference.typeArguments, scope);
        return;
      }
      // `Review::Channel.Email`: the module and the enum, as in a type (A8).
      case 'MemberExpression': {
        const member = node as AST.MemberExpression;
        if (member.object.kind === 'QualifiedIdentifier') {
          resolvePath(member.object.parts, scope, false);
          return;
        }
        break;
      }
      case 'WorkflowPersonaRef': {
        const step = node as AST.WorkflowPersonaRef;
        stepArguments(step, scope);
        const ref = step.ref.ref;
        if (ref.type === 'qualified') {
          const head = lookupBare(scope, ref.path.parts[0]!.name);
          resolvePath(
            ref.path.parts,
            scope,
            head !== null && head.entry.module === null
          );
          return;
        }
        break;
      }
      case 'PersonaReference': {
        const ref = (node as AST.PersonaReference).ref;
        if (ref.type === 'qualified') resolvePath(ref.path.parts, scope, false);
        else if (ref.type === 'id') reference(ref.id, scope);
        else reference(ref.persona, scope);
        return;
      }
      case 'WorkflowComposeExpr':
        for (const operand of (node as AST.WorkflowComposeExpr).workflows) {
          if (operand.kind === 'Identifier') reference(operand, scope);
          else visit(operand, scope);
        }
        return;
      case 'WorkflowRouteExpr':
        reference((node as AST.WorkflowRouteExpr).router, scope);
        return;
      case 'TeamWeightEntry':
        reference((node as AST.TeamWeightEntry).member, scope);
        return;
      case 'ApprovalAgent':
        reference((node as AST.ApprovalAgent).persona, scope);
        return;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'span' || key === 'comments' || key === 'id') continue;
      visit(value, scope);
    }
  };

  visit(program.statements, scopes.file);
  SITES.set(program, sites);
  return sites;
}

/** The persona a workflow step names, as the scope rule resolves it. */
export function stepPersona(
  step: AST.WorkflowPersonaRef,
  scope: Scope
): AST.PersonaDeclaration | null {
  const ref = step.ref.ref;
  const path =
    ref.type === 'qualified'
      ? ref.path.parts.map((part) => part.name)
      : (ref.type === 'id' ? ref.id : ref.persona).name.split('::');
  const resolved = resolveDeclarationName(scope, path);
  const declaration = resolved.ok ? resolved.entry.declaration : null;
  return declaration?.kind === 'PersonaDeclaration' ? declaration : null;
}

function contains(span: Span, offset: number): boolean {
  return offset >= span.start.offset && offset <= span.end.offset;
}

/** The site under `offset`, or null. */
export function siteAt(program: AST.Program, offset: number): NameSite | null {
  return nameSites(program).find((site) => contains(site.span, offset)) ?? null;
}

/** Every site designating the declaration the site under `offset` designates. */
export function sitesOfDeclarationAt(
  program: AST.Program,
  offset: number
): readonly NameSite[] {
  const site = siteAt(program, offset);
  if (site === null) return [];
  return nameSites(program).filter(
    (other) => other.declaration === site.declaration
  );
}

/** The site of a declaration's own name. */
export function declarationSite(
  program: AST.Program,
  declaration: SiteDeclaration
): NameSite | null {
  return (
    nameSites(program).find(
      (site) => site.declares && site.declaration === declaration
    ) ?? null
  );
}

/** The innermost module scope holding `offset`, or the file scope. */
export function scopeAtOffset(
  scopes: ProgramScopes,
  program: AST.Program,
  offset: number
): Scope {
  let scope: Scope = scopes.file;
  const descend = (statements: readonly AST.Statement[]): void => {
    for (const statement of statements) {
      if (statement.kind !== 'ModuleDeclaration') continue;
      if (!contains(statement.span, offset)) continue;
      const unit = statement as AST.ModuleDeclaration;
      scope = scopes.moduleScope(unit) ?? scope;
      descend(unit.body);
    }
  };
  descend(program.statements);
  return scope;
}

const MEMBER_KINDS: Readonly<Record<string, CompletionItemKind>> = {
  PersonaDeclaration: CompletionItemKind.Class,
  TeamDeclaration: CompletionItemKind.Struct,
  WorkflowDeclaration: CompletionItemKind.Function,
  RouterDeclaration: CompletionItemKind.Function,
  ExperimentDeclaration: CompletionItemKind.Function,
  StateMachineDeclaration: CompletionItemKind.Function,
  SkillDeclaration: CompletionItemKind.Module,
  TypeDeclaration: CompletionItemKind.TypeParameter,
  InterfaceDeclaration: CompletionItemKind.Interface,
  EnumDeclaration: CompletionItemKind.Enum,
  CapabilityDeclaration: CompletionItemKind.Method,
  ModuleDeclaration: CompletionItemKind.Module,
};

/**
 * After `Review::` (or `A::B::`): what that module offers from the cursor —
 * its exports, or every member when the cursor is inside it (ADR-041 D12).
 * Null when the text before the cursor does not end in a module path.
 */
export function moduleMemberCompletions(
  program: AST.Program | undefined,
  textBeforeCursor: string,
  offset: number
): CompletionItem[] | null {
  if (!program) return null;
  const match = /(?:^|[^\w:])((?:[A-Za-z_]\w*::)+)\w*$/.exec(textBeforeCursor);
  if (!match) return null;
  const path = match[1]!.slice(0, -2).split('::');
  const scopes = indexProgramScopes(program.statements);
  const from = scopeAtOffset(scopes, program, offset);

  const head = lookupBare(from, path[0]!);
  let unit = head?.entry.module ?? null;
  for (const segment of path.slice(1)) {
    if (unit === null) return null;
    const entry = unit.own(segment);
    if (!entry || (!entry.exported && !isWithin(from, unit))) return null;
    unit = entry.module;
  }
  if (unit === null) return null;

  const inside = isWithin(from, unit);
  const names = inside ? unit.names() : exportsOf(unit);
  const target = unit;
  return names.map((name) => {
    const declaration = target.own(name)!.declaration;
    return {
      label: name,
      kind: MEMBER_KINDS[declaration.kind] ?? CompletionItemKind.Reference,
      detail: `${[...target.path, name].join('::')} — ${declaration.kind
        .replace(/Declaration$/, '')
        .toLowerCase()}${inside && !target.own(name)!.exported ? ' (not exported)' : ''}`,
    };
  });
}

/** Hover text for the declaration a site designates: its run name and visibility. */
export function scopeHover(
  program: AST.Program,
  offset: number
): string | null {
  const site = siteAt(program, offset);
  // A persona parameter and a slot are described by `namedValueHover`.
  if (
    site === null ||
    site.declaration.kind === 'ParamDeclaration' ||
    site.declaration.kind === 'SlotDeclaration'
  ) {
    return null;
  }
  const scopes = indexProgramScopes(program.statements);
  const key = scopes.keyOf(site.declaration) ?? declaredName(site.declaration);
  if (key === null || key === undefined) return null;
  const holder = scopes.scopeOf(site.declaration);
  // A top-level declaration keeps the symbol hover it always had: only what
  // a module changes — a module, a member of one — is described here.
  if (
    (holder === undefined || holder.path.length === 0) &&
    site.declaration.kind !== 'ModuleDeclaration'
  ) {
    return null;
  }
  const kind = site.declaration.kind.replace(/Declaration$/, '').toLowerCase();
  const visibility =
    holder === undefined || holder.path.length === 0
      ? ''
      : holder.own(declaredName(site.declaration) ?? '')?.exported
        ? `\n\nExported by module ${holder.path.join('::')}`
        : `\n\nNot exported: named from inside module ${holder.path.join('::')} only`;
  return `**${key}** \`(${kind})\`${visibility}`;
}
