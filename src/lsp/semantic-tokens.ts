/**
 * PCL Language Server — semantic tokens
 *
 * A TextMate grammar classifies a word from its surrounding punctuation
 * alone, so it cannot tell a persona name from a risk level from a decider
 * keyword: `role`, `agent`, `Reviewer` and `critical` are all just bare
 * words to it. This provider reads the real AST the compiler built and
 * classifies exactly the handful of places where that ambiguity matters:
 *
 *   - the declared name of a persona, team, workflow, skill or interface,
 *     and every place that name is referenced back (`extends`, `implements`,
 *     `requires`, team membership, a fusion judge, a workflow step);
 *   - an `enum`'s name and members, `Channel.Email`, `Review::Channel.Email`
 *     and a type naming an enum — each as the scope rule resolves it from
 *     where it is written (ADR-041 A8), never by matching a name;
 *   - a `risk: <level>` declaration's level word;
 *   - an approval decider's keyword (`role`, `agent`, `requester` — ADR-038);
 *   - a lifecycle hook's `@onX` name (ADR-027).
 *
 * Everything else is left to the grammar: this is additive classification,
 * not a second syntax highlighter.
 */

import {
  Range,
  SemanticTokens,
  SemanticTokensBuilder,
  SemanticTokensDelta,
} from 'vscode-languageserver/node.js';

import type {
  ApprovalAgent,
  EnumDeclaration,
  HookDeclaration,
  Identifier,
  InterfaceDeclaration,
  MemberExpression,
  ModuleDeclaration,
  PersonaDeclaration,
  PersonaReference,
  Program,
  QualifiedIdentifier,
  RiskDeclaration,
  SkillDeclaration,
  SlotDeclaration,
  TeamDeclaration,
  TypeReference,
  WorkflowDeclaration,
} from '../ast';
import type { Span } from '../types';
import {
  indexProgramScopes,
  lookupBareEnum,
  resolveDeclarationName,
  type DeclarationScope,
  type ProgramScopes,
  type ScopedNode,
} from '../compose/scope';
import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  SemanticTokenModifier,
  SemanticTokenType,
} from './semantic-tokens-legend';
import { constantTokenSites, parameterTokenSites } from './named-value-assist';

/** One classified span, in the document's own (1-based) coordinates. */
interface RawToken {
  readonly span: Span;
  readonly length: number;
  readonly tokenType: SemanticTokenType;
  readonly tokenModifiers: readonly SemanticTokenModifier[];
}

const TOKEN_TYPE_INDEX = new Map<SemanticTokenType, number>(
  SEMANTIC_TOKEN_TYPES.map((type, index) => [type, index])
);
const TOKEN_MODIFIER_BIT = new Map<SemanticTokenModifier, number>(
  SEMANTIC_TOKEN_MODIFIERS.map((modifier, index) => [modifier, 1 << index])
);

/** Where the walk is: the program's scopes, and the one being read. */
interface WalkScope {
  readonly scopes: ProgramScopes;
  readonly scope: DeclarationScope<ScopedNode>;
}

const isEnum = (declaration: ScopedNode): boolean =>
  declaration.kind === 'EnumDeclaration';

/**
 * A path's segments as what each names: every module segment `namespace`,
 * the last `enum` when the path resolves to one, `class` otherwise — or null
 * when the path does not resolve.
 */
function pathTokenTypes(
  parts: readonly Identifier[],
  at: WalkScope
): SemanticTokenType[] | null {
  const resolved = resolveDeclarationName(
    at.scope,
    parts.map((part) => part.name)
  );
  if (!resolved.ok) return null;
  return parts.map((_, index) =>
    index < parts.length - 1
      ? 'namespace'
      : isEnum(resolved.entry.declaration)
        ? 'enum'
        : 'class'
  );
}

/** A node this walker recognises: anything with `kind` and `span`. */
interface AnyNode {
  readonly kind: string;
  readonly span: Span;
  readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AnyNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind: unknown }).kind === 'string' &&
    'span' in value
  );
}

/** The keyword each decider AST kind opens with — its span starts there. */
const DECIDER_KEYWORD: Readonly<Record<string, string>> = {
  ApprovalRole: 'role',
  ApprovalAgent: 'agent',
  ApprovalRequester: 'requester',
};

function pushIdentifier(
  tokens: RawToken[],
  id: Identifier,
  tokenType: SemanticTokenType,
  tokenModifiers: readonly SemanticTokenModifier[] = []
): void {
  tokens.push({
    span: id.span,
    length: id.name.length,
    tokenType,
    tokenModifiers,
  });
}

function pushQualified(
  tokens: RawToken[],
  qualified: QualifiedIdentifier,
  tokenType: SemanticTokenType
): void {
  for (const part of qualified.parts) pushIdentifier(tokens, part, tokenType);
}

function pushPersonaReference(
  tokens: RawToken[],
  ref: PersonaReference,
  tokenType: SemanticTokenType
): void {
  switch (ref.ref.type) {
    case 'id':
      pushIdentifier(tokens, ref.ref.id, tokenType);
      break;
    case 'qualified':
      pushQualified(tokens, ref.ref.path, tokenType);
      break;
    case 'spawn':
      pushIdentifier(tokens, ref.ref.persona, tokenType);
      break;
  }
}

/**
 * Classifies one node by its `kind`. Every other node is left to the
 * generic walk below, which recurses into it without emitting a token.
 */
function classify(node: AnyNode, tokens: RawToken[], at: WalkScope): void {
  switch (node.kind) {
    case 'PersonaDeclaration':
    case 'TeamDeclaration':
    case 'WorkflowDeclaration':
    case 'SkillDeclaration':
    case 'InterfaceDeclaration': {
      const decl = node as unknown as
        | PersonaDeclaration
        | TeamDeclaration
        | WorkflowDeclaration
        | SkillDeclaration
        | InterfaceDeclaration;
      pushIdentifier(tokens, decl.id, 'class', ['declaration']);
      break;
    }

    case 'TypeReference': {
      const { typeName } = node as unknown as TypeReference;
      const types = pathTokenTypes(typeName.parts, at);
      if (types === null) {
        pushQualified(tokens, typeName, 'class');
      } else {
        typeName.parts.forEach((part, index) =>
          pushIdentifier(tokens, part, types[index]!)
        );
      }
      break;
    }

    case 'EnumDeclaration': {
      const decl = node as unknown as EnumDeclaration;
      pushIdentifier(tokens, decl.id, 'enum', ['declaration']);
      for (const member of decl.members) {
        pushIdentifier(tokens, member.name, 'enumMember', ['declaration']);
      }
      break;
    }

    // `Channel.Email`, `Review::Channel.Email`: the modules, the enum and
    // its member, as the analyzer reads them.
    case 'MemberExpression': {
      const { object, property, optional } =
        node as unknown as MemberExpression;
      if (object.kind === 'QualifiedIdentifier') {
        const types = pathTokenTypes(object.parts, at);
        if (types?.[types.length - 1] === 'enum') {
          object.parts.forEach((part, index) =>
            pushIdentifier(tokens, part, types[index]!)
          );
          pushIdentifier(tokens, property, 'enumMember');
        }
      } else if (
        !optional &&
        object.kind === 'Identifier' &&
        lookupBareEnum(at.scope, object.name, isEnum) !== null
      ) {
        pushIdentifier(tokens, object, 'enum');
        pushIdentifier(tokens, property, 'enumMember');
      }
      break;
    }

    case 'PersonaReference': {
      pushPersonaReference(
        tokens,
        node as unknown as PersonaReference,
        'class'
      );
      break;
    }

    case 'RiskDeclaration': {
      pushIdentifier(
        tokens,
        (node as unknown as RiskDeclaration).written,
        'enumMember'
      );
      break;
    }

    case 'ApprovalRole':
    case 'ApprovalAgent':
    case 'ApprovalRequester': {
      const keyword = DECIDER_KEYWORD[node.kind];
      tokens.push({
        span: node.span,
        length: keyword.length,
        tokenType: 'function',
        tokenModifiers: [],
      });
      if (node.kind === 'ApprovalAgent') {
        pushIdentifier(
          tokens,
          (node as unknown as ApprovalAgent).persona,
          'class'
        );
      }
      break;
    }

    // `param` is contextual (ADR-043): the lexer reads an identifier, so the
    // word is a keyword only where the parser opened a parameter with it.
    case 'ParamDeclaration':
      tokens.push({
        span: node.span,
        length: 'param'.length,
        tokenType: 'keyword',
        tokenModifiers: [],
      });
      break;

    // `slot` is contextual too (ADR-044), and its shape names a type.
    case 'SlotDeclaration': {
      const slot = node as unknown as SlotDeclaration;
      tokens.push({
        span: node.span,
        length: 'slot'.length,
        tokenType: 'keyword',
        tokenModifiers: [],
      });
      if (slot.shape.name !== '') {
        tokens.push({
          span: slot.shape.span,
          length: slot.shape.name.length,
          tokenType: 'type',
          tokenModifiers: [],
        });
      }
      break;
    }

    case 'HookDeclaration': {
      const hook = node as unknown as HookDeclaration;
      tokens.push({
        span: node.span,
        // `@` plus the hook's own name, e.g. `@onActivate` (ADR-027 D1): the
        // span starts at the `@`, which `parseHookDeclaration` anchors on.
        length: 1 + hook.hookType.length,
        tokenType: 'event',
        tokenModifiers: [],
      });
      break;
    }
  }
}

/** Recurses into every array and every AST node reachable from `value`. */
function walk(value: unknown, tokens: RawToken[], at: WalkScope): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, tokens, at);
    return;
  }
  if (!isNode(value)) return;

  classify(value, tokens, at);
  // An enum's names were classified above; its members hold nothing else.
  if (value.kind === 'EnumDeclaration') return;

  // A module's body is read from the scope it opens.
  const inner =
    value.kind === 'ModuleDeclaration'
      ? {
          ...at,
          scope:
            at.scopes.moduleScope(value as unknown as ModuleDeclaration) ??
            at.scope,
        }
      : at;
  for (const key of Object.keys(value)) {
    if (key === 'kind' || key === 'span') continue;
    walk(value[key], tokens, inner);
  }
}

function encodeModifiers(modifiers: readonly SemanticTokenModifier[]): number {
  let bits = 0;
  for (const modifier of modifiers) {
    bits |= TOKEN_MODIFIER_BIT.get(modifier) ?? 0;
  }
  return bits;
}

/** The document's tokens, sorted the way `SemanticTokensBuilder` requires. */
function computeTokens(program: Program): RawToken[] {
  const tokens: RawToken[] = [];
  const scopes = indexProgramScopes(program.statements);
  walk(program, tokens, { scopes, scope: scopes.file });
  // Constants (ADR-042 D10): a `variable` that is `readonly`, at its
  // declaration and at every read the scope rule resolves to it.
  for (const site of constantTokenSites(program)) {
    tokens.push({
      span: site.span,
      length: site.length,
      tokenType: 'variable',
      tokenModifiers: site.declares
        ? ['declaration', 'readonly']
        : ['readonly'],
    });
  }
  // Persona parameters (ADR-043): a `parameter`, chosen per call.
  for (const site of parameterTokenSites(program)) {
    tokens.push({
      span: site.span,
      length: site.length,
      tokenType: 'parameter',
      tokenModifiers: site.declares ? ['declaration'] : [],
    });
  }
  tokens.sort((a, b) => {
    if (a.span.start.line !== b.span.start.line) {
      return a.span.start.line - b.span.start.line;
    }
    return a.span.start.column - b.span.start.column;
  });
  return tokens;
}

function pushAll(
  builder: SemanticTokensBuilder,
  tokens: readonly RawToken[]
): void {
  for (const token of tokens) {
    builder.push(
      token.span.start.line - 1, // Span is 1-based; LSP positions are 0-based.
      token.span.start.column - 1,
      token.length,
      TOKEN_TYPE_INDEX.get(token.tokenType) ?? 0,
      encodeModifiers(token.tokenModifiers)
    );
  }
}

/** Whether a token (0-based line) falls inside an LSP range. */
function tokenInRange(token: RawToken, range: Range): boolean {
  const line = token.span.start.line - 1;
  const character = token.span.start.column - 1;
  if (line < range.start.line || line > range.end.line) return false;
  if (line === range.start.line && character < range.start.character) {
    return false;
  }
  if (line === range.end.line && character > range.end.character) {
    return false;
  }
  return true;
}

/**
 * Builds `textDocument/semanticTokens/*` responses from a document's AST.
 *
 * One `SemanticTokensBuilder` is kept per open document because the delta
 * protocol (`buildEdits`) needs the previous full result to diff against —
 * `previousResult` consumes it and `build`/`buildEdits` resets it, exactly
 * the lifecycle the library's own builder assumes. `dispose` drops it when
 * the document closes, so nothing outlives the editor's session with it.
 */
export class SemanticTokensProvider {
  private readonly builders = new Map<string, SemanticTokensBuilder>();

  /** Drops the per-document builder. Call when the document closes. */
  dispose(uri: string): void {
    this.builders.delete(uri);
  }

  private builderFor(uri: string): SemanticTokensBuilder {
    let builder = this.builders.get(uri);
    if (!builder) {
      builder = new SemanticTokensBuilder();
      this.builders.set(uri, builder);
    }
    return builder;
  }

  provideFull(uri: string, program: Program | undefined): SemanticTokens {
    const builder = this.builderFor(uri);
    // `SemanticTokensBuilder.build()` does not clear `_data`: only
    // `previousResult`/the constructor do. Without this, a second full
    // request on the same document would push onto the first one's data
    // and return their concatenation. Passing the builder's own `id` as
    // the "previous" one resets `_data` without retaining it as a delta
    // baseline — a plain full request is not part of that sequence.
    builder.previousResult(builder.id);
    if (program) pushAll(builder, computeTokens(program));
    return builder.build();
  }

  provideDelta(
    uri: string,
    previousResultId: string,
    program: Program | undefined
  ): SemanticTokens | SemanticTokensDelta {
    const builder = this.builderFor(uri);
    builder.previousResult(previousResultId);
    if (program) pushAll(builder, computeTokens(program));
    return builder.buildEdits();
  }

  /**
   * A range request builds a throwaway builder: it is not part of the
   * full/delta sequence `previousResultId` refers to, so mixing it into the
   * shared one would corrupt the next delta's diff.
   */
  provideRange(range: Range, program: Program | undefined): SemanticTokens {
    const builder = new SemanticTokensBuilder();
    if (program) {
      pushAll(
        builder,
        computeTokens(program).filter((token) => tokenInRange(token, range))
      );
    }
    return builder.build();
  }
}
