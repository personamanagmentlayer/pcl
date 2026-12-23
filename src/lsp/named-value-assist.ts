/**
 * PCL Language Server — named values (ADR-042 D10)
 *
 * What an editor shows of a constant: on hover its type, the value it folds
 * to (shortened for display) and where it is declared — for a persona
 * constant, its value in the persona under the cursor, redefinitions
 * included; on a template, the text it folds to in that persona. After `${`
 * it offers the constants and enums visible there — a persona's constants
 * first inside its body — and after `${Review::` the module's exports
 * (`moduleMemberCompletions`, ADR-041 D12). Definition, references and rename
 * read the constant sites of `scope-assist`.
 *
 * Values are folded by `compose/named-values` in analysis mode, the fold the
 * analyzer runs: the editor shows what the runtime will read, and a refused
 * site shows nothing rather than a guess.
 *
 * A persona parameter (ADR-043) is shown the same way: on hover its enum, its
 * members, its default and its class as `compose/persona-params` decides it —
 * identity (a variant per member, each with its own memory) or function
 * (bound to a capability argument, one shared instance) — or the member a
 * descendant fixed it to. After `param p: E = ` the members of E are offered;
 * in a workflow step `Reviewer(` the parameters it leaves open, and after
 * `language: ` the members of that parameter's enum.
 */

import {
  CompletionItem,
  CompletionItemKind,
} from 'vscode-languageserver/node.js';

import type * as AST from '../ast';
import {
  desugarCapabilities,
  lookupsFromProgram,
} from '../compose/capability-desugar';
import {
  analyzeNamedValues,
  namedValueTrace,
  type EffectiveParam,
} from '../compose/named-values';
import {
  resolveEffectivePersona,
  type EffectivePersona,
} from '../compose/persona-inheritance';
import { classifyParams, describeSite } from '../compose/persona-params';
import {
  canonicalDeclarations,
  indexProgramScopes,
  resolveDeclarationName,
  type DeclarationScope,
  type ScopedNode,
} from '../compose/scope';
import { slotSpec, slotTypeText } from '../compose/slot-shape';
import { expressionToSource } from '../loader/expression-source';
import { SLOT_LIMITS, SLOT_SHAPES, type Span } from '../types';
import {
  nameSites,
  personaNames,
  scopeAtOffset,
  siteAt,
  stepPersona,
} from './scope-assist';

/** A value shown on hover: long templates are cut, never the page. */
const DISPLAY_LIMIT = 160;

function shown(source: string): string {
  return source.length > DISPLAY_LIMIT
    ? `${source.slice(0, DISPLAY_LIMIT)}…`
    : source;
}

function contains(span: Span, offset: number): boolean {
  return offset >= span.start.offset && offset <= span.end.offset;
}

/** The innermost persona whose body holds `offset`, in `statements`. */
function personaAt(
  statements: readonly AST.Statement[],
  offset: number
): AST.PersonaDeclaration | null {
  for (const statement of statements) {
    if (!contains(statement.span, offset)) continue;
    if (statement.kind === 'PersonaDeclaration') return statement;
    if (statement.kind === 'ModuleDeclaration') {
      return personaAt(statement.body, offset);
    }
    if (statement.kind === 'ExportDeclaration' && statement.declaration) {
      return personaAt([statement.declaration], offset);
    }
  }
  return null;
}

/**
 * The folded program, as the analyzer folds it — `fn` desugared first, as the
 * analyzer does, so a bound argument is seen — or null when it cannot be.
 */
function folded(program: AST.Program): AST.Program | null {
  try {
    const desugared = desugarCapabilities(
      program,
      undefined,
      lookupsFromProgram(program)
    ).program;
    return analyzeNamedValues(desugared).program;
  } catch {
    return null;
  }
}

/**
 * Hover on a constant — its declaration or a read — or inside a template:
 * the value, its type and its origin. Null for anything else.
 */
export function namedValueHover(
  program: AST.Program | undefined,
  offset: number
): string | null {
  if (!program) return null;
  const site = siteAt(program, offset);
  if (site?.declaration.kind === 'ConstDeclaration') {
    return constantHover(program, site.declaration, offset);
  }
  if (site?.declaration.kind === 'ParamDeclaration') {
    return paramHover(program, site.declaration, offset);
  }
  if (site?.declaration.kind === 'SlotDeclaration') {
    return slotHover(program, site.declaration);
  }
  return templateHover(program, offset);
}

/**
 * A template slot (ADR-044): its shape, bound and word cap, who fills it,
 * and what a value can and cannot do — read from its declaration, which a
 * descendant never changes.
 */
function slotHover(
  program: AST.Program,
  declaration: AST.SlotDeclaration
): string {
  const spec = slotSpec(declaration);
  const persona = personaAt(program.statements, declaration.span.start.offset);
  const head = `**slot ${declaration.id.name}**: ${spec === null ? `${declaration.shape.name || '?'} — refused (E_SEMANTIC_156)` : slotTypeText(spec)} \`(template slot)\``;
  if (spec === null) return head;
  const words =
    spec.shape === 'Name'
      ? `letters, marks and digits in at most ${SLOT_LIMITS.maxNameWords} words, single spaces and . - ' & , between them`
      : 'A–Z, a–z, 0–9, _ and -';
  return `${head}\n\nFilled by the host once per agent — runtime.instantiate(${JSON.stringify(persona?.id.name ?? 'Template')}, agent, { ${declaration.id.name}: … }) — and never in the file: ${persona?.id.name ?? 'the persona'} is a template. At most ${spec.max} characters after NFC, ${words}; a control or invisible character is refused, never cleaned.\n\nRead in intent only. A value shapes what an agent says, never what it may do — bounded, not injection-proof.`;
}

/** The effective persona `persona` folds to, as the analyzer resolves it. */
function effectiveOf(
  after: AST.Program,
  persona: AST.PersonaDeclaration
): EffectivePersona | null {
  const target = personaAt(after.statements, persona.span.start.offset);
  return target === null
    ? null
    : resolveEffectivePersona(target, lookupsFromProgram(after));
}

/** How many members a hover lists before it says how many more there are. */
const MEMBER_LIMIT = 12;

function memberLines(param: EffectiveParam): string {
  const enumName = param.enumKey ?? '?';
  const listed = param.members.slice(0, MEMBER_LIMIT).map((member) => {
    const value =
      member.value === null ? '' : ` = ${JSON.stringify(member.value)}`;
    const mark = member.name === param.default ? ' (default)' : '';
    return `- \`${enumName}.${member.name}\`${value}${mark}`;
  });
  const more = param.members.length - listed.length;
  return `${listed.join('\n')}${more > 0 ? `\n- … ${more} more` : ''}`;
}

/**
 * A persona parameter, in the persona under the cursor — or, outside every
 * persona (a workflow step), in the persona that declares it.
 */
function paramHover(
  program: AST.Program,
  declaration: AST.ParamDeclaration,
  offset: number
): string | null {
  const after = folded(program);
  if (after === null) return null;
  const persona =
    personaAt(program.statements, offset) ??
    personaAt(program.statements, declaration.span.start.offset);
  if (persona === null) return null;
  const effective = effectiveOf(after, persona);
  const param = effective?.params.find(
    (entry) => entry.name === declaration.id.name
  );
  if (effective == null || param === undefined) return null;
  const head = `**param ${param.name}**: ${typeText(declaration.type)} \`(persona parameter)\``;
  if (param.fixed !== null) {
    return `${head}\n\nIn ${persona.id.name}: fixed to \`${param.enumKey ?? '?'}.${param.fixed.member ?? '?'}\` by ${param.fixed.by ?? persona.id.name} — a caller cannot choose it.`;
  }
  const space = classifyParams(effective);
  const classified = space.open.find(
    (entry) => entry.param.name === param.name
  );
  const origin = param.from === null ? '' : ` Declared by ${param.from}.`;
  const sites = classified?.sites.map(describeSite).join(', ') ?? '';
  const role =
    classified?.class === 'identity'
      ? `Identity parameter, read by ${sites}: each member is a variant of ${persona.id.name} with its own prompt and its own memory (${space.variantCount} variant${space.variantCount === 1 ? '' : 's'}).`
      : classified?.class === 'function'
        ? `Function parameter, bound to ${sites}: withheld from the model and supplied per call; every call shares one instance.`
        : 'Read nowhere — E_SEMANTIC_064.';
  const required =
    param.default === null ? ' Required: every call names a member.' : '';
  return `${head}\n\n${role}${required}${origin}\n\n${memberLines(param)}`;
}

function constantHover(
  program: AST.Program,
  declaration: AST.ConstDeclaration,
  offset: number
): string | null {
  const after = folded(program);
  if (after === null) return null;
  const type =
    declaration.type === null ? '' : `: ${typeText(declaration.type)}`;
  const persona = personaAt(program.statements, offset);
  const owner =
    persona !== null &&
    persona.body.members.includes(declaration as AST.PersonaMember)
      ? persona
      : null;
  const within =
    persona !== null &&
    personaNames(persona, indexProgramScopes(program.statements)).get(
      declaration.id.name
    ) === declaration
      ? persona
      : owner;

  if (within !== null) {
    // A persona constant: its value in the persona under the cursor.
    const target = personaAt(after.statements, within.span.start.offset);
    if (target === null) return null;
    const effective = resolveEffectivePersona(
      target,
      lookupsFromProgram(after)
    );
    const constant = effective.constants.find(
      (entry) => entry.name === declaration.id.name
    );
    if (constant === undefined || constant.value === null) return null;
    const origin =
      constant.from === null
        ? `declared by ${target.id.name}`
        : `declared by ${constant.from}, inherited by ${target.id.name}`;
    return `**const ${declaration.id.name}**${type} \`(persona constant)\`\n\nIn ${target.id.name}: \`${shown(expressionToSource(constant.value))}\` — ${origin}. A descendant may redefine it.`;
  }

  const scopes = indexProgramScopes(program.statements);
  const key = scopes.keyOf(declaration) ?? declaration.id.name;
  const after_ = canonicalDeclarations(
    indexProgramScopes(after.statements)
  ).find((entry) => entry.key === key)?.declaration;
  if (after_?.kind !== 'ConstDeclaration') return null;
  if (after_.source !== null) return textSourceHover(key, type, after_);
  if (after_.value === null) return null;
  const written = namedValueTrace(after_.value);
  return `**const ${key}**${type}\n\n= \`${shown(expressionToSource(after_.value))}\`${
    written !== undefined && written.uses.length > 0
      ? `\n\nWritten \`${shown(expressionToSource(written.source))}\``
      : ''
  }`;
}

/**
 * `const X from "./x.md"` (ADR-066 D7): the file read, its length and its
 * digest — never its text, which may be 256 KiB and is a click away.
 */
function textSourceHover(
  key: string,
  type: string,
  declaration: AST.ConstDeclaration
): string {
  const source = declaration.source!;
  const head = `**const ${key}**${type} \`from ${JSON.stringify(source.specifier.value)}\``;
  if (source.file === null || declaration.value?.kind !== 'StringLiteral') {
    return `${head}\n\nNot read: see the diagnostic on the reference.`;
  }
  return `${head}\n\nThe text of \`${source.file}\` — ${declaration.value.value.length} characters, SHA-256 \`${(source.digest ?? '').slice(0, 12)}…\`. Read once when the program loads; an author's text, so it reaches the prompt as an instruction.`;
}

/** What a constant completion shows: its value, or the file it reads. */
function constantDetail(declaration: AST.ConstDeclaration): string {
  if (declaration.source !== null) {
    return `from ${JSON.stringify(declaration.source.specifier.value)}`;
  }
  return shown(safeSource(declaration.value!));
}

/** Inside a template: the text it folds to where it is written. */
function templateHover(program: AST.Program, offset: number): string | null {
  const after = folded(program);
  if (after === null) return null;
  let found: AST.StringLiteral | null = null;
  const visit = (node: unknown): void => {
    if (found !== null || typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const value = node as { kind?: unknown; span?: Span };
    if (
      value.kind === 'StringLiteral' &&
      value.span !== undefined &&
      contains(value.span, offset)
    ) {
      const trace = namedValueTrace(node);
      if (trace?.source.kind === 'TemplateLiteral') {
        found = node as AST.StringLiteral;
        return;
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'span') visit(child);
    }
  };
  visit(after.statements);
  if (found === null) return null;
  return `**Template** — folds to:\n\n\`\`\`\n${shown((found as AST.StringLiteral).value)}\n\`\`\``;
}

function typeText(type: AST.TypeNode): string {
  return type.kind === 'TypeReference'
    ? type.typeName.parts.map((part) => part.name).join('::')
    : type.kind;
}

/**
 * After `${` with no name yet, or a partial one: the constants and enums
 * visible from the cursor — a persona's own and inherited constants first
 * inside its body. Null when the cursor is not in a substitution.
 */
export function templateCompletions(
  program: AST.Program | undefined,
  textBeforeCursor: string,
  offset: number
): CompletionItem[] | null {
  if (!program || !/\$\{\s*\w*$/.test(textBeforeCursor)) return null;
  const scopes = indexProgramScopes(program.statements);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  const persona = personaAt(program.statements, offset);
  if (persona !== null) {
    for (const [name, declaration] of personaNames(persona, scopes)) {
      seen.add(name);
      items.push(
        declaration.kind === 'ParamDeclaration'
          ? {
              label: name,
              kind: CompletionItemKind.Variable,
              detail: `persona parameter — ${typeText(declaration.type)}`,
            }
          : declaration.kind === 'SlotDeclaration'
            ? {
                label: name,
                kind: CompletionItemKind.Variable,
                detail: `template slot — ${declaration.shape.name}, filled by the host`,
              }
            : {
                label: name,
                kind: CompletionItemKind.Constant,
                detail: `persona constant — ${constantDetail(declaration)}`,
              }
      );
    }
  }
  for (
    let scope: DeclarationScope<ScopedNode> | null = scopeAtOffset(
      scopes,
      program,
      offset
    );
    scope !== null;
    scope = scope.parent
  ) {
    for (const name of scope.names()) {
      if (seen.has(name)) continue;
      const declaration = scope.own(name)!.declaration;
      if (declaration.kind === 'ConstDeclaration') {
        seen.add(name);
        items.push({
          label: name,
          kind: CompletionItemKind.Constant,
          detail: `const — ${constantDetail(declaration)}`,
        });
      } else if (declaration.kind === 'EnumDeclaration') {
        seen.add(name);
        items.push({
          label: name,
          kind: CompletionItemKind.Enum,
          detail: 'enum — write Name.Member',
        });
      }
    }
  }
  return items;
}

function safeSource(value: AST.Expression): string {
  try {
    return expressionToSource(value);
  } catch {
    return value.kind;
  }
}

/**
 * Every constant site — declaration and read — as a semantic token: a
 * `variable` that is `readonly`, `declaration` where it is declared.
 */
export function constantTokenSites(program: AST.Program): readonly {
  readonly span: Span;
  readonly length: number;
  readonly declares: boolean;
}[] {
  return nameSites(program)
    .filter((site) => site.declaration.kind === 'ConstDeclaration')
    .map((site) => ({
      span: site.span,
      length: site.name.length,
      declares: site.declares,
    }));
}

/**
 * Every persona parameter site — its declaration, its reads, a bound `fn`
 * argument, the constant that fixes it, a step's argument name — and every
 * template slot site (ADR-044), as a semantic token: a `parameter`,
 * `declaration` where it is declared.
 */
export function parameterTokenSites(program: AST.Program): readonly {
  readonly span: Span;
  readonly length: number;
  readonly declares: boolean;
}[] {
  return nameSites(program)
    .filter(
      (site) =>
        site.declaration.kind === 'ParamDeclaration' ||
        site.declaration.kind === 'SlotDeclaration'
    )
    .map((site) => ({
      span: site.span,
      length: site.name.length,
      declares: site.declares,
    }));
}

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
/** `slot customer: ` with an optional partial shape (ADR-044). */
const SLOT_SHAPE = new RegExp(`\\bslot\\s+${IDENT}\\s*:\\s*(?:${IDENT})?$`);

/**
 * After `slot name: `: the slot shapes (ADR-044 D3), each with a bound to
 * fill in. Never `String`: a slot is never free text. Null anywhere else.
 */
export function slotCompletions(
  textBeforeCursor: string
): CompletionItem[] | null {
  if (!SLOT_SHAPE.test(textBeforeCursor)) return null;
  return SLOT_SHAPES.map((shape) => ({
    label: shape,
    kind: CompletionItemKind.TypeParameter,
    insertText: `${shape}(max: ${shape === 'Name' ? 48 : 32})`,
    detail:
      shape === 'Name'
        ? `letters, digits, single spaces, . - ' & , — at most ${SLOT_LIMITS.maxNameWords} words`
        : '[A-Za-z0-9_-] — a code',
    documentation: `A slot's bound is a whole number of characters from 1 to ${SLOT_LIMITS.maxLength}.`,
  }));
}
const PATH = `${IDENT}(?:::${IDENT})*`;
/** `param language: Language = ` with an optional partial member. */
const PARAM_DEFAULT = new RegExp(
  `\\bparam\\s+${IDENT}\\s*:\\s*(${PATH})\\s*=\\s*(?:${IDENT})?$`
);
/** `Reviewer(language: Language.Go, ` — a step's open argument list. */
const STEP_NAMES = new RegExp(
  `(${PATH})\\(\\s*((?:${IDENT}\\s*:\\s*[A-Za-z0-9_.:]+\\s*,\\s*)*)(?:${IDENT})?$`
);
/** `Reviewer(rigor: ` — a step argument's value. */
const STEP_VALUE = new RegExp(
  `(${PATH})\\(\\s*(?:${IDENT}\\s*:\\s*[A-Za-z0-9_.:]+\\s*,\\s*)*(${IDENT})\\s*:\\s*(?:${IDENT})?$`
);

function memberItems(
  enumWritten: string,
  members: readonly { readonly name: string; readonly value: string | null }[]
): CompletionItem[] {
  return members.map((member) => ({
    label: `${enumWritten}.${member.name}`,
    kind: CompletionItemKind.EnumMember,
    detail: member.value === null ? 'member' : `= ${member.value}`,
  }));
}

/**
 * Persona parameters (ADR-043): after `param p: E = ` the members of E; in a
 * workflow step `Reviewer(` the parameters it leaves open; after `name: ` in
 * one, the members of that parameter's enum. Null anywhere else.
 */
export function paramCompletions(
  program: AST.Program | undefined,
  textBeforeCursor: string,
  offset: number
): CompletionItem[] | null {
  if (!program) return null;
  const scopes = indexProgramScopes(program.statements);
  const scope = scopeAtOffset(scopes, program, offset);

  const defaulted = PARAM_DEFAULT.exec(textBeforeCursor);
  if (defaulted !== null) {
    const written = defaulted[1]!;
    const resolved = resolveDeclarationName(scope, written.split('::'));
    const declaration = resolved.ok ? resolved.entry.declaration : null;
    if (declaration?.kind !== 'EnumDeclaration') return null;
    return memberItems(
      written,
      declaration.members.map((member) => ({
        name: member.name.name,
        value:
          member.initializer === null ? null : safeSource(member.initializer),
      }))
    );
  }

  const value = STEP_VALUE.exec(textBeforeCursor);
  const names = value === null ? STEP_NAMES.exec(textBeforeCursor) : null;
  const match = value ?? names;
  if (match === null) return null;
  const persona = stepPersona(
    {
      kind: 'WorkflowPersonaRef',
      ref: {
        kind: 'PersonaReference',
        ref: {
          type: 'id',
          id: { kind: 'Identifier', name: match[1]!, span: program.span },
        },
        span: program.span,
      },
      arguments: [],
      span: program.span,
    } as AST.WorkflowPersonaRef,
    scope
  );
  if (persona === null) return null;
  const after = folded(program);
  const effective = after === null ? null : effectiveOf(after, persona);
  if (effective == null) return null;
  const open = effective.params.filter((param) => param.fixed === null);
  if (open.length === 0) return null;

  if (value !== null) {
    const param = open.find((entry) => entry.name === value[2]);
    if (param === undefined || param.enumKey === null) return null;
    return memberItems(
      param.enumKey,
      param.members.map((member) => ({
        name: member.name,
        value: member.value === null ? null : JSON.stringify(member.value),
      }))
    );
  }
  const bound = new Set(
    [...(names![2] ?? '').matchAll(new RegExp(`(${IDENT})\\s*:`, 'g'))].map(
      (found) => found[1]
    )
  );
  return open
    .filter((param) => !bound.has(param.name))
    .map((param) => ({
      label: param.name,
      kind: CompletionItemKind.Variable,
      insertText: `${param.name}: `,
      detail: `${param.enumKey ?? '?'}${param.default === null ? ' — required' : ` — default ${param.enumKey ?? '?'}.${param.default}`}`,
    }));
}
