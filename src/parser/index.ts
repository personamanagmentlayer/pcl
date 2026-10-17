/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Implementation (Recursive Descent + Pratt Expression Parsing)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * @packageDocumentation
 * @module @pcl/parser
 * @version 1.0.0
 */

import type * as AST from '../ast';
import { parseCommandBody } from '../commands/parse';
import {
  Lexer,
  Token,
  TokenType,
  getOperatorPrecedence,
  isAssignmentOperator,
  isIdentifier,
} from '../lexer';
import type {
  DeclaredBackoffStrategy,
  PCLError,
  Position,
  Result,
  Span,
} from '../types';
import {
  DURATION_UNITS,
  Err,
  ErrorCode,
  Ok,
  PCLError as createError,
} from '../types';

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSER OPTIONS
// ═══════════════════════════════════════════════════════════════════════════════

export interface ParserOptions {
  /** Source file name for error reporting */
  source?: string;
  /** Preserve comments in AST */
  preserveComments?: boolean;
  /** Allow experimental features */
  experimental?: boolean;
  /** Error recovery mode */
  errorRecovery?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSER RESULT
// ═══════════════════════════════════════════════════════════════════════════════

export interface ParseResult {
  program: AST.Program;
  errors: PCLError[];
  warnings: PCLError[];
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * PCL Parser
 *
 * Implements a recursive descent parser with Pratt parsing for expressions.
 * Supports error recovery for better developer experience.
 */
/**
 * Tokens that can only begin a value, never a type. Used to tell an object or
 * array value from an object or tuple type in a property position.
 */
const VALUE_START_TOKENS: ReadonlySet<TokenType> = new Set([
  TokenType.STRING,
  TokenType.NUMBER_INT,
  TokenType.NUMBER_FLOAT,
  TokenType.LBRACE,
  TokenType.LBRACKET,
  TokenType.MINUS,
]);

/**
 * Keywords that open a control statement. The grammar keeps them so the
 * analyzer can refuse each with its span (ADR-025 D2), wherever it is written.
 */
const CONTROL_STATEMENT_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'match',
  'for',
  'while',
  'loop',
  'try',
  'return',
  'break',
  'continue',
  'throw',
]);

/** Keywords that open a variable declaration (refused: ADR-025 D2). */
const VARIABLE_KEYWORDS: ReadonlySet<string> = new Set(['let', 'const', 'var']);

/**
 * A usable identifier from a quoted declaration name.
 *
 * Only ever used to make the diagnostic concrete: `persona "Auth API Builder"`
 * is told to write `AuthAPIBuilder`. The parser does not accept the quoted
 * form — one thing with two spellings is the defect ADR-023 removed the same
 * day — but a message that names the exact replacement is the difference
 * between a fix and a guess.
 */
function identifierFromString(value: string): string {
  const cleaned = value
    .split(/[^A-Za-z0-9_]+/)
    .filter((part) => part.length > 0)
    .map((part, index) =>
      index === 0 ? part : part[0]!.toUpperCase() + part.slice(1)
    )
    .join('');

  if (cleaned.length === 0) return 'Unnamed';
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export class Parser {
  private tokens: Token[] = [];
  private current: number = 0;
  private readonly errors: PCLError[] = [];
  private readonly warnings: PCLError[] = [];
  private comments: AST.Comment[] = [];

  private readonly source: string;
  private readonly preserveComments: boolean;
  private readonly errorRecovery: boolean;

  constructor(
    private readonly input: string,
    options: ParserOptions = {}
  ) {
    this.source = options.source ?? '<anonymous>';
    this.preserveComments = options.preserveComments ?? false;
    this.errorRecovery = options.errorRecovery ?? true;
  }

  /**
   * Parse the input into an AST
   */
  parse(): Result<ParseResult, PCLError[]> {
    // Tokenize
    const lexer = new Lexer(this.input, {
      source: this.source,
      includeComments: this.preserveComments,
    });

    const tokenResult = lexer.tokenize();
    if (!tokenResult.ok) {
      return Err(tokenResult.error);
    }

    this.tokens = tokenResult.value;

    // Extract comments if preserving
    if (this.preserveComments) {
      this.comments = this.tokens
        .filter(
          (t) =>
            t.type === TokenType.COMMENT_LINE ||
            t.type === TokenType.COMMENT_BLOCK ||
            t.type === TokenType.COMMENT_DOC
        )
        .map((t) => this.makeComment(t));

      // Remove comments from token stream
      this.tokens = this.tokens.filter(
        (t) =>
          t.type !== TokenType.COMMENT_LINE &&
          t.type !== TokenType.COMMENT_BLOCK &&
          t.type !== TokenType.COMMENT_DOC
      );
    }

    // Parse
    const statements = this.parseStatements();

    const program: AST.Program = {
      kind: 'Program',
      statements,
      comments: this.comments,
      span:
        statements.length > 0
          ? this.makeSpan(statements[0].span.start, this.previous().span.end)
          : this.makeSpan(this.position(), this.position()),
    };

    return Ok({
      program,
      errors: this.errors,
      warnings: this.warnings,
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Statement Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parseStatements(): AST.Statement[] {
    const statements: AST.Statement[] = [];

    while (!this.isAtEnd()) {
      try {
        const stmt = this.parseStatement();
        if (stmt) {
          statements.push(stmt);
        }
      } catch (e) {
        if (this.errorRecovery) {
          this.synchronize();
        } else {
          throw e;
        }
      }
    }

    return statements;
  }

  private parseStatement(): AST.Statement | null {
    // Skip empty statements
    while (this.match(TokenType.SEMICOLON)) {
      // Empty statement
    }

    if (this.isAtEnd()) return null;

    // Decorators
    const decorators = this.parseDecorators();

    // Modifiers
    const modifiers = this.parseModifiers();

    // `capability Search { … }` is contextual: the word is not reserved, so a
    // file that uses it as an identifier still parses (the rule `verify` and
    // `on_violation` already follow).
    //
    // The name is matched with `isIdentifier`, not `=== IDENTIFIER`: the lexer
    // classifies an all-uppercase word as PERSONA_ID, and `WEB_SEARCH` is the
    // natural spelling for a tool id. With the narrower test the declaration
    // fell through to an expression statement and vanished, so the analyzer
    // then told the author to declare a capability they had just declared
    // (E_SEMANTIC_042 on a name the file defines). The guard must be exactly as
    // permissive as `parseIdentifier`, which accepts PERSONA_ID.
    if (
      this.peek().type === TokenType.IDENTIFIER &&
      this.peek().value === 'capability' &&
      this.peekNext() !== undefined &&
      isIdentifier(this.peekNext()!)
    ) {
      return this.parseCapabilityDeclaration(decorators, modifiers);
    }

    // `router Support { … }` — contextual for the same reason, and with the
    // same `isIdentifier` test: an all-uppercase router name is natural, and
    // the lexer classifies it as PERSONA_ID (ADR-018 D9).
    if (
      this.peek().type === TokenType.IDENTIFIER &&
      this.peek().value === 'router' &&
      this.peekNext() !== undefined &&
      isIdentifier(this.peekNext()!)
    ) {
      return this.parseRouterDeclaration(decorators, modifiers);
    }

    // Declaration keywords
    if (this.check(TokenType.KEYWORD)) {
      const keyword = this.peek().value;

      switch (keyword) {
        case 'persona':
          return this.parsePersonaDeclaration(decorators, modifiers);
        case 'team':
          return this.parseTeamDeclaration(decorators, modifiers);
        case 'workflow':
          return this.parseWorkflowDeclaration(decorators, modifiers);
        case 'skill':
          return this.parseSkillDeclaration(decorators, modifiers);
        case 'type':
          return this.parseTypeDeclaration(decorators, modifiers);
        case 'interface':
          return this.parseInterfaceDeclaration(decorators, modifiers);
        case 'enum':
          return this.parseEnumDeclaration(decorators, modifiers);
        case 'fn':
          return this.parseFunctionDeclaration(decorators, modifiers, false);
        case 'async':
          this.advance();
          if (this.checkKeyword('fn')) {
            return this.parseFunctionDeclaration(decorators, modifiers, true);
          }
          this.error('Expected "fn" after "async"');
          return null;
        case 'let':
        case 'const':
        case 'var':
          return this.parseVariableDeclaration(decorators);
        case 'import':
          return this.parseImportDeclaration();
        case 'export':
          return this.parseExportDeclaration();
        case 'module':
          return this.parseModuleDeclaration();
      }

      if (CONTROL_STATEMENT_KEYWORDS.has(keyword)) {
        return this.parseControlStatement(keyword);
      }
    }

    // Command statements (/ or @)
    if (this.check(TokenType.COMMAND_PREFIX) || this.check(TokenType.AT)) {
      return this.parseCommandStatement();
    }

    // Block statement
    if (this.check(TokenType.LBRACE)) {
      return this.parseBlockStatement();
    }

    // Expression statement
    return this.parseExpressionStatement();
  }

  /** One statement introduced by a keyword of {@link CONTROL_STATEMENT_KEYWORDS}. */
  private parseControlStatement(keyword: string): AST.ControlStatement {
    switch (keyword) {
      case 'if':
        return this.parseIfStatement();
      case 'match':
        return this.parseMatchStatement();
      case 'for':
        return this.parseForStatement() as AST.ControlStatement;
      case 'while':
        return this.parseWhileStatement();
      case 'loop':
        return this.parseLoopStatement();
      case 'try':
        return this.parseTryStatement();
      case 'return':
        return this.parseReturnStatement();
      case 'break':
        return this.parseBreakStatement();
      case 'continue':
        return this.parseContinueStatement();
      default:
        return this.parseThrowStatement();
    }
  }

  /**
   * True when a declaration body holds a statement rather than a member.
   *
   * Every body reads a keyword as a property name — `tone`, `depth` and
   * `merge` are keywords and properties both — so `let y = 1` in a persona
   * became two properties, `let` and `y`, and `break` became one: parsed, and
   * discarded with at most an "unread property" warning. A statement keyword
   * is a statement unless the next token makes it a property (`:`, `=`, `?`),
   * and `let`/`const`/`var` only when a name follows.
   */
  private isImperativeMemberStart(): boolean {
    const token = this.peek();
    if (token.type !== TokenType.KEYWORD) return false;

    const next = this.peekNext();
    if (VARIABLE_KEYWORDS.has(token.value)) {
      return next !== undefined && isIdentifier(next);
    }
    if (!CONTROL_STATEMENT_KEYWORDS.has(token.value)) return false;
    return (
      next === undefined ||
      (next.type !== TokenType.COLON &&
        next.type !== TokenType.EQ &&
        next.type !== TokenType.QUESTION)
    );
  }

  /**
   * The statement {@link isImperativeMemberStart} found, kept as a member so
   * the analyzer refuses it with its span (ADR-025 D2).
   */
  private parseImperativeMember(
    decorators: AST.Decorator[]
  ): AST.ImperativeMember {
    const keyword = this.peek().value;
    if (VARIABLE_KEYWORDS.has(keyword)) {
      return this.parseVariableDeclaration(decorators);
    }
    return this.parseControlStatement(keyword);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Declaration Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parsePersonaDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.PersonaDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('persona');

    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();

    // `extends A`: one parent, never a list (ADR-010 D1). A second parent is
    // refused here rather than parsed and rejected later, because the grammar
    // is where "one" is stateable: there is no member-merge order to explain
    // if a diamond cannot be written in the first place.
    let parent: AST.TypeReference | null = null;
    if (this.matchKeyword('extends')) {
      parent = this.parseTypeReference();
      if (this.check(TokenType.COMMA)) {
        this.errorAt(
          `Persona ${id.name} extends more than one persona.

` +
            'A persona has a single parent (ADR-010 D1): multiple inheritance ' +
            'brings same-name member conflicts and a resolution order nobody ' +
            'can predict. Keep one parent, and compose the rest — ' +
            `persona ${id.name} extends A requires(TheSkill) { … }. A skill ` +
            'carries instructions, constraints and verifiers, and composition ' +
            'can only add checks, never remove one (ADR-009 D4)',
          this.peek().span
        );
      }
    }

    // `implements I, J`: shapes to satisfy, copying nothing (ADR-010 D6).
    const interfaces: AST.TypeReference[] = [];
    if (this.matchKeyword('implements')) {
      do {
        interfaces.push(this.parseTypeReference());
      } while (this.match(TokenType.COMMA));
    }

    // Requires clause: the skill fragments this persona composes.
    const requires: AST.TypeReference[] = [];
    if (this.matchKeyword('requires')) {
      this.expect(TokenType.LPAREN, 'Expected "(" after "requires"');
      do {
        requires.push(this.parseTypeReference());
      } while (this.match(TokenType.COMMA));
      this.expect(TokenType.RPAREN, 'Expected ")" after the required skills');
    }

    // Body
    const body = this.parsePersonaBody();

    return {
      kind: 'PersonaDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      extends: parent,
      implements: interfaces,
      requires,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parsePersonaBody(): AST.PersonaBody {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to start persona body');

    const members: AST.PersonaMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const member = this.parsePersonaMember();
      if (member) {
        members.push(member);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end persona body');

    return {
      kind: 'PersonaBody',
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parsePersonaMember(): AST.PersonaMember | null {
    const decorators = this.parseDecorators();
    const modifiers = this.parseModifiers();

    // Hook declarations (@onActivate, etc.)
    if (decorators.length > 0 && this.isHookDecorator(decorators[0])) {
      return this.parseHookDeclaration(decorators[0]);
    }

    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators);
    }

    // `skills`, `constraints` and `tags` are blocks — `skills { "a" }` — and
    // also names an ARAL manifest uses as sections. The colon form decides:
    // a list is the block written inline, an object is a manifest section.
    if (
      this.checkKeyword('skills') ||
      this.checkKeyword('constraints') ||
      this.checkKeyword('tags')
    ) {
      const keyword = this.peek().value;
      const next = this.peekNext();

      if (next?.type === TokenType.COLON) {
        const after = this.tokens[this.current + 2];
        if (after?.type === TokenType.LBRACKET) {
          return this.parseInlineBlock(keyword);
        }
        // `constraints: { … }` and the like: a manifest section.
        return this.parsePropertyDeclaration(decorators, modifiers);
      }

      if (keyword === 'skills') return this.parseSkillBlock();
      if (keyword === 'constraints') return this.parseConstraintBlock();
      return this.parseTagBlock();
    }

    // `verify { … }` and `on_violation: …` are contextual: neither word is
    // reserved, so a persona that uses them as property names still parses.
    if (this.checkContextual('verify', TokenType.LBRACE)) {
      return this.parsePersonaVerifyDeclaration();
    }

    if (this.checkContextual('on_violation', TokenType.COLON)) {
      return this.parsePersonaOnViolationDeclaration();
    }

    if (this.checkContextual('on_stream', TokenType.COLON)) {
      return this.parsePersonaOnStreamDeclaration();
    }

    if (this.checkContextual('providers', TokenType.LBRACE)) {
      return this.parsePersonaProvidersDeclaration();
    }

    // `capabilities: [Search]` is the PCL construct (ADR-013 D3). The ARAL
    // persona manifest also has a `capabilities:` **section**, which carries an
    // object — so the two are told apart by the token after the colon, the same
    // one-token disambiguation that keeps `budget: Number` a type annotation.
    // One key, two meanings, and the bracket decides: `[` declares capabilities
    // this persona may invoke, `{` is a manifest section describing it.
    if (
      this.checkContextual('capabilities', TokenType.COLON) &&
      this.peekAhead(2)?.type === TokenType.LBRACKET
    ) {
      return this.parsePersonaCapabilitiesDeclaration();
    }

    // Method (fn keyword)
    if (this.checkKeyword('fn') || this.checkKeyword('async')) {
      const isAsync = this.matchKeyword('async');
      return this.parseMethodDeclaration(decorators, modifiers, isAsync);
    }

    // Nested persona
    if (this.checkKeyword('persona')) {
      return this.parsePersonaDeclaration(decorators, modifiers);
    }

    // Property
    return this.parsePropertyDeclaration(decorators, modifiers);
  }

  private parsePropertyDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.PropertyDeclaration {
    const start = this.peek().span.start;

    // Property names can be identifiers, persona IDs, or contextual keywords
    // (e.g., 'tone', 'depth', 'verbosity' are keywords but valid as property names)
    const token = this.peek();
    let name: AST.Identifier;

    if (
      token.type === TokenType.IDENTIFIER ||
      token.type === TokenType.PERSONA_ID ||
      token.type === TokenType.KEYWORD
    ) {
      this.advance();
      name = {
        kind: 'Identifier',
        name: token.value,
        span: token.span,
      };
    } else {
      this.error('Expected property name');
      // Create error recovery identifier
      name = {
        kind: 'Identifier',
        name: '__error__',
        span: token.span,
      };
    }

    const optional = this.match(TokenType.QUESTION);

    let type: AST.TypeNode | null = null;
    let initializer: AST.Expression | null = null;

    if (this.match(TokenType.COLON)) {
      // Could be a type annotation or a value. `{` and `[` are ambiguous —
      // `{ a: String }` is an object type, `{ a: "x" }` an object value — so
      // they are disambiguated by looking at what is inside rather than
      // always reading them as a type, which made every nested value
      // unwritable after a colon.
      if (this.isTypeStart() && !this.looksLikeStructuredValue()) {
        type = this.parseType();
      } else {
        initializer = this.parseExpression();
      }
    }

    if (this.match(TokenType.EQ)) {
      initializer = this.parseExpression();
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'PropertyDeclaration',
      decorators,
      modifiers,
      name,
      optional,
      type,
      initializer,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseMethodDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[],
    isAsync: boolean
  ): AST.MethodDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('fn');

    const name = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();
    const parameters = this.parseParameterList();

    let returnType: AST.TypeNode | null = null;
    if (this.match(TokenType.ARROW)) {
      returnType = this.parseType();
    }

    let body: AST.BlockStatement | null = null;
    if (this.check(TokenType.LBRACE)) {
      body = this.parseBlockStatement();
    } else {
      this.consumeOptionalSemicolon();
    }

    return {
      kind: 'MethodDeclaration',
      decorators,
      modifiers,
      async: isAsync,
      name,
      typeParameters,
      parameters,
      returnType,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseSkillBlock(): AST.SkillBlock {
    const start = this.peek().span.start;
    this.expectKeyword('skills');
    this.expect(TokenType.LBRACE, 'Expected "{" after "skills"');

    const items: AST.SkillItem[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.check(TokenType.STRING)) {
        const token = this.advance();
        items.push({
          kind: 'StringSkill',
          value: token.value,
          span: token.span,
        });
      } else if (this.check(TokenType.AT)) {
        this.advance();
        const ref = this.parseQualifiedIdentifier();
        items.push({
          kind: 'RefSkill',
          ref,
          span: ref.span,
        });
      } else if (
        this.check(TokenType.IDENTIFIER) ||
        this.check(TokenType.PERSONA_ID) ||
        this.check(TokenType.KEYWORD)
      ) {
        const name = this.parseIdentifier();
        items.push({
          kind: 'IdentifierSkill',
          name,
          span: name.span,
        });
      } else {
        this.error(`Unexpected token in skill block: ${this.peek().value}`);
      }

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after skills');

    return {
      kind: 'SkillBlock',
      items,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseConstraintBlock(): AST.ConstraintBlock {
    const start = this.peek().span.start;
    this.expectKeyword('constraints');
    this.expect(TokenType.LBRACE, 'Expected "{" after "constraints"');

    const items: AST.ConstraintItem[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.check(TokenType.STRING)) {
        const token = this.advance();
        // `"…" -> contract` binds the sentence to a `verify { }` contract, so
        // the runtime enforces it instead of only asking the model for it
        // (ADR-005 D7). Without the arrow it stays prose, and says so.
        if (this.match(TokenType.ARROW)) {
          const contract = this.parseIdentifier();
          items.push({
            kind: 'BoundConstraint',
            value: token.value,
            contract,
            span: this.makeSpan(token.span.start, contract.span.end),
          });
        } else {
          items.push({
            kind: 'StringConstraint',
            value: token.value,
            span: token.span,
          });
        }
      } else if (
        this.check(TokenType.IDENTIFIER) ||
        this.check(TokenType.PERSONA_ID) ||
        this.check(TokenType.KEYWORD)
      ) {
        const field = this.parseIdentifier();
        const op = this.parseComparisonOperator();
        const value = this.parseExpression();
        items.push({
          kind: 'ExprConstraint',
          field,
          op,
          value,
          span: this.makeSpan(field.span.start, value.span.end),
        });
      } else {
        this.error(
          `Unexpected token in constraint block: ${this.peek().value}`
        );
      }

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after constraints');

    return {
      kind: 'ConstraintBlock',
      items,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `skills: ["a", "b"]`, `constraints: [...]`, `tags: [...]` — the same node as
   * the brace form, so the runtime applies them identically. Without this the
   * list spelling would parse as an unread property and silently do nothing.
   */
  private parseInlineBlock(
    keyword: string
  ): AST.SkillBlock | AST.ConstraintBlock | AST.TagBlock {
    const start = this.peek().span.start;
    this.advance(); // keyword
    this.expect(TokenType.COLON, 'Expected ":"');
    this.expect(TokenType.LBRACKET, 'Expected "["');

    const values: { value: string; span: Span }[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      if (this.check(TokenType.STRING)) {
        const token = this.advance();
        values.push({ value: token.value, span: token.span });
      } else {
        this.error(`Expected a string in the "${keyword}" list`);
        break;
      }
      this.match(TokenType.COMMA);
    }
    this.expect(TokenType.RBRACKET, 'Expected "]"');
    this.consumeOptionalSemicolon();

    const span = this.makeSpan(start, this.previous().span.end);

    if (keyword === 'skills') {
      return {
        kind: 'SkillBlock',
        items: values.map((v) => ({
          kind: 'StringSkill' as const,
          value: v.value,
          span: v.span,
        })),
        span,
      };
    }
    if (keyword === 'constraints') {
      return {
        kind: 'ConstraintBlock',
        items: values.map((v) => ({
          kind: 'StringConstraint' as const,
          value: v.value,
          span: v.span,
        })),
        span,
      };
    }
    return {
      kind: 'TagBlock',
      items: values.map((v) => ({
        kind: 'StringTag' as const,
        value: v.value,
        span: v.span,
      })),
      span,
    };
  }

  private parseTagBlock(): AST.TagBlock {
    const start = this.peek().span.start;
    this.expectKeyword('tags');
    this.expect(TokenType.LBRACE, 'Expected "{" after "tags"');

    const items: AST.TagItem[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.check(TokenType.STRING)) {
        const token = this.advance();
        items.push({
          kind: 'StringTag',
          value: token.value,
          span: token.span,
        });
      } else if (
        this.check(TokenType.IDENTIFIER) ||
        this.check(TokenType.PERSONA_ID) ||
        this.check(TokenType.KEYWORD)
      ) {
        const name = this.parseIdentifier();
        items.push({
          kind: 'IdentifierTag',
          name,
          span: name.span,
        });
      } else {
        this.error(`Unexpected token in tag block: ${this.peek().value}`);
      }

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after tags');

    return {
      kind: 'TagBlock',
      items,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `verify { name: "verifier.id" ... }` (ADR-005 D1) */
  /**
   * `providers { … }` — the providers one persona runs on (ADR-011 D1).
   *
   * The parser accepts any combination of keys and leaves every contradiction
   * to the analyzer, so a user reading a diagnostic gets the rule
   * (`E_SEMANTIC_037`–`041`) rather than a parse error pointing at a brace. The
   * one thing refused here is a shape the AST cannot represent.
   */
  /**
   * `capability Search { description: "…" input { … } output { … } }`
   * (ADR-013 D1).
   *
   * A shape and nothing else: there is no syntax here for code, a path, a
   * command or a URL, which is how "PCL executes nothing" stays a property of
   * the grammar rather than a promise in a document.
   */
  private parseCapabilityDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.CapabilityDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `capability`
    const id = this.parseIdentifier();
    this.expect(TokenType.LBRACE, 'Expected "{" to open the capability body');

    let description: AST.StringLiteral | null = null;
    let input: AST.CapabilityShape | null = null;
    let output: AST.CapabilityShape | null = null;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const member = this.parseIdentifier();
      switch (member.name) {
        case 'description':
          this.expect(TokenType.COLON, 'Expected ":" after "description"');
          description = this.parseStringLiteral();
          break;
        case 'input':
          input = this.parseCapabilityShape();
          break;
        case 'output':
          output = this.parseCapabilityShape();
          break;
        default:
          this.error(
            `Unknown capability member "${member.name}": a capability declares description, input and output — and nothing that could execute`
          );
      }
      if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the capability body');
    this.consumeOptionalSemicolon();

    return {
      kind: 'CapabilityDeclaration',
      spelling: 'capability',
      decorators,
      modifiers,
      id,
      description,
      input,
      output,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `{ query: String, limit: Int? }` — named fields with declared types. */
  private parseCapabilityShape(): AST.CapabilityShape {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to open the shape');

    const fields: AST.CapabilityField[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const fieldStart = this.peek().span.start;
      const name = this.parseIdentifier();
      this.expect(
        TokenType.COLON,
        `Expected ":" after field "${name.name}", then its type`
      );
      const type = this.parseType();
      // `Int?` marks the field optional, the spelling the language already
      // uses for an optional member.
      const optional = this.match(TokenType.QUESTION);
      fields.push({
        kind: 'CapabilityField',
        name,
        type,
        optional,
        span: this.makeSpan(fieldStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the shape');
    return {
      kind: 'CapabilityShape',
      fields,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `capabilities: [Search, Fetch]` on a persona (ADR-013 D3). */
  private parsePersonaCapabilitiesDeclaration(): AST.PersonaCapabilitiesDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `capabilities`
    this.expect(TokenType.COLON, 'Expected ":" after "capabilities"');
    this.expect(
      TokenType.LBRACKET,
      'Expected "[" — capabilities are a list, e.g. capabilities: [Search]'
    );

    const capabilities: AST.TypeReference[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      capabilities.push(this.parseTypeReference());
      if (!this.match(TokenType.COMMA)) break;
    }

    this.expect(TokenType.RBRACKET, 'Expected "]" to end the capability list');
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaCapabilitiesDeclaration',
      capabilities,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parsePersonaProvidersDeclaration(): AST.PersonaProvidersDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `providers`
    this.expect(TokenType.LBRACE, 'Expected "{" after "providers"');

    const sources: AST.PersonaProviderSource[] = [];
    let order: AST.PersonaProviderOrder | null = null;
    let retries: AST.NumberLiteral | null = null;
    let route: AST.PersonaProviderRoute | null = null;
    let fuse: AST.PersonaProviderFusion | null = null;
    let quorum: AST.NumberLiteral | null = null;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const entryStart = this.peek().span.start;
      const key = this.parseIdentifier();

      switch (key.name) {
        case 'order':
          this.expect(TokenType.COLON, 'Expected ":" after "order"');
          order = {
            kind: 'PersonaProviderOrder',
            value: this.parseIdentifier(),
            span: this.makeSpan(entryStart, this.previous().span.end),
          };
          break;

        case 'route':
          this.expect(TokenType.COLON, 'Expected ":" after "route"');
          route = {
            kind: 'PersonaProviderRoute',
            value: this.parseIdentifier(),
            span: this.makeSpan(entryStart, this.previous().span.end),
          };
          break;

        case 'retries':
          this.expect(TokenType.COLON, 'Expected ":" after "retries"');
          retries = this.parseProviderNumber('retries');
          break;

        case 'quorum':
          this.expect(TokenType.COLON, 'Expected ":" after "quorum"');
          quorum = this.parseProviderNumber('quorum');
          break;

        case 'fuse':
          this.expect(TokenType.COLON, 'Expected ":" after "fuse"');
          fuse = this.parseProviderFusion(entryStart);
          break;

        default: {
          // A provider name, bare (`anthropic`) or weighted (`anthropic: 0.7`).
          const weight = this.match(TokenType.COLON)
            ? this.parseProviderNumber(key.name)
            : null;
          sources.push({
            kind: 'PersonaProviderSource',
            name: key,
            weight,
            span: this.makeSpan(entryStart, this.previous().span.end),
          });
        }
      }

      if (!this.match(TokenType.COMMA)) {
        this.consumeOptionalSemicolon();
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the providers block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaProvidersDeclaration',
      sources,
      order,
      retries,
      route,
      fuse,
      quorum,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `fuse: judge(P)` or `fuse: weighted_vote(a, b, …)` (ADR-011 D4). */
  private parseProviderFusion(start: Position): AST.PersonaProviderFusion {
    const form = this.parseIdentifier();

    if (form.name === 'judge') {
      this.expect(TokenType.LPAREN, 'Expected "(" after "judge"');
      const judge = this.parseTypeReference();
      this.expect(
        TokenType.RPAREN,
        'Expected ")" to close "judge(…)"; a judge is one persona'
      );
      return {
        kind: 'PersonaFusionJudge',
        judge,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    if (form.name === 'weighted_vote') {
      this.expect(TokenType.LPAREN, 'Expected "(" after "weighted_vote"');
      const options: AST.Identifier[] = [];
      while (!this.check(TokenType.RPAREN) && !this.isAtEnd()) {
        options.push(this.parseIdentifier());
        if (!this.match(TokenType.COMMA)) break;
      }
      this.expect(TokenType.RPAREN, 'Expected ")" to close "weighted_vote(…)"');
      return {
        kind: 'PersonaFusionWeightedVote',
        options,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    this.error(
      `Unknown fusion "${form.name}": expected judge(Persona) — a model decides, weights are guidance — ` +
        `or weighted_vote(option, …) — code tallies a declared vocabulary and the weights are applied`
    );
    // `error` throws; this keeps the signature total for readers.
    return {
      kind: 'PersonaFusionWeightedVote',
      options: [],
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** A plain number in a `providers` block: no units, no expressions. */
  private parseProviderNumber(key: string): AST.NumberLiteral {
    const numeric = [
      TokenType.NUMBER_INT,
      TokenType.NUMBER_FLOAT,
      TokenType.NUMBER_HEX,
      TokenType.NUMBER_BINARY,
      TokenType.NUMBER_OCTAL,
    ];
    if (!numeric.some((type) => this.check(type))) {
      this.error(
        `Expected a number after "${key}" in a providers block, e.g. ${key}: 0.7`
      );
    }
    return this.parseNumberLiteral();
  }

  private parsePersonaVerifyDeclaration(): AST.PersonaVerifyDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `verify`
    this.expect(TokenType.LBRACE, 'Expected "{" after "verify"');

    const bindings: AST.PersonaVerifyBinding[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const bindingStart = this.peek().span.start;
      const name = this.parseIdentifier();
      this.expect(
        TokenType.COLON,
        `Expected ":" after contract name "${name.name}"`
      );
      if (!this.check(TokenType.STRING)) {
        this.error(
          `Expected a verifier identifier string for contract "${name.name}", e.g. ${name.name}: "output.no-secrets"`
        );
      }
      const verifier = this.parseStringLiteral();
      bindings.push({
        kind: 'PersonaVerifyBinding',
        name,
        verifier,
        span: this.makeSpan(bindingStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) {
        this.consumeOptionalSemicolon();
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the verify block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaVerifyDeclaration',
      bindings,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `on_violation: fail` or `on_violation: regenerate(N)` (ADR-005 D4b) */
  private parsePersonaOnViolationDeclaration(): AST.PersonaOnViolationDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `on_violation`
    this.expect(TokenType.COLON, 'Expected ":" after "on_violation"');

    const policyStart = this.peek().span.start;
    const token = this.peek();
    let policy: AST.ViolationPolicyFail | AST.ViolationPolicyRegenerate;

    if (token.type === TokenType.IDENTIFIER && token.value === 'fail') {
      this.advance();
      policy = {
        kind: 'ViolationPolicyFail',
        span: this.makeSpan(policyStart, this.previous().span.end),
      };
    } else if (
      token.type === TokenType.IDENTIFIER &&
      token.value === 'regenerate'
    ) {
      this.advance();
      this.expect(TokenType.LPAREN, 'Expected "(" after "regenerate"');
      // A missing bound parses so the analyzer can report it with a span and a
      // fix; the runtime never sees an unbounded policy either way.
      const attempts = this.check(TokenType.RPAREN)
        ? null
        : this.parseNumberLiteral();
      this.expect(
        TokenType.RPAREN,
        'Expected ")" after the regeneration bound, e.g. regenerate(2)'
      );
      policy = {
        kind: 'ViolationPolicyRegenerate',
        attempts,
        span: this.makeSpan(policyStart, this.previous().span.end),
      };
    } else {
      this.error('Expected a violation policy: "fail" or "regenerate(N)"');
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaOnViolationDeclaration',
      policy,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `on_stream: auto | buffer | refuse` (ADR-005 D3) */
  private parsePersonaOnStreamDeclaration(): AST.PersonaOnStreamDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `on_stream`
    this.expect(TokenType.COLON, 'Expected ":" after "on_stream"');

    const token = this.peek();
    const modes = ['auto', 'buffer', 'refuse'] as const;
    const mode = modes.find(
      (m) => token.type === TokenType.IDENTIFIER && token.value === m
    );

    if (!mode) {
      this.error('Expected a streaming policy: "auto", "buffer" or "refuse"');
    }
    this.advance();
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaOnStreamDeclaration',
      mode,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseHookDeclaration(decorator: AST.Decorator): AST.HookDeclaration {
    const start = decorator.span.start;
    const hookType = decorator.name.parts[0]
      .name as AST.HookDeclaration['hookType'];

    const parameters: AST.Parameter[] = [];
    if (this.check(TokenType.LPAREN)) {
      parameters.push(...this.parseParameterList());
    }

    const body = this.parseBlockStatement();

    return {
      kind: 'HookDeclaration',
      hookType,
      parameters,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.TeamDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('team');

    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();
    const body = this.parseTeamBody();

    return {
      kind: 'TeamDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamBody(): AST.TeamBody {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to start team body');

    const members: AST.TeamMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const member = this.parseTeamMember();
      if (member) {
        members.push(member);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end team body');

    return {
      kind: 'TeamBody',
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamMember(): AST.TeamMember | null {
    const decorators = this.parseDecorators();

    // Hook declarations
    if (decorators.length > 0 && this.isHookDecorator(decorators[0])) {
      return this.parseHookDeclaration(decorators[0]);
    }

    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators);
    }

    if (this.checkKeyword('members')) {
      return this.parseTeamMembersDeclaration();
    }

    if (this.checkKeyword('primary')) {
      return this.parseTeamPrimaryDeclaration();
    }

    if (this.checkKeyword('merge')) {
      return this.parseTeamMergeDeclaration();
    }

    if (this.checkKeyword('quorum')) {
      return this.parseTeamQuorumDeclaration();
    }

    if (this.checkKeyword('conflict')) {
      return this.parseTeamConflictDeclaration();
    }

    if (this.checkKeyword('delegate')) {
      return this.parseTeamDelegateDeclaration();
    }

    // `weights` is a lexer keyword, so the token is KEYWORD and not
    // IDENTIFIER — `checkContextual` would never fire. The `{` lookahead is
    // kept so a team carrying `weights: …` as a plain property still parses
    // as one rather than failing on a missing brace.
    if (
      this.checkKeyword('weights') &&
      this.peekNext()?.type === TokenType.LBRACE
    ) {
      return this.parseTeamWeightsDeclaration();
    }

    // Property
    return this.parsePropertyDeclaration(decorators, []);
  }

  private parseTeamMembersDeclaration(): AST.TeamMembersDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('members');
    this.expect(TokenType.COLON, 'Expected ":" after "members"');
    this.expect(TokenType.LBRACKET, 'Expected "[" for members list');

    const members: AST.PersonaReference[] = [];

    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      members.push(this.parsePersonaReference());
      if (!this.match(TokenType.COMMA)) break;
    }

    this.expect(TokenType.RBRACKET, 'Expected "]" after members list');
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamMembersDeclaration',
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamPrimaryDeclaration(): AST.TeamPrimaryDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('primary');
    this.expect(TokenType.COLON, 'Expected ":" after "primary"');
    const primary = this.parsePersonaReference();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamPrimaryDeclaration',
      primary,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamMergeDeclaration(): AST.TeamMergeDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('merge');
    this.expect(TokenType.COLON, 'Expected ":" after "merge"');
    const mode = this.parseMergeMode();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamMergeDeclaration',
      mode,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamQuorumDeclaration(): AST.TeamQuorumDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('quorum');
    this.expect(TokenType.COLON, 'Expected ":" after "quorum"');

    const required = this.parseNumberLiteral();
    this.expect(TokenType.SLASH, 'Expected "/" in quorum expression');
    const total = this.parseNumberLiteral();

    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamQuorumDeclaration',
      required,
      total,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamConflictDeclaration(): AST.TeamConflictDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('conflict');
    this.expect(TokenType.COLON, 'Expected ":" after "conflict"');

    const order: AST.PersonaReference[] = [];
    order.push(this.parsePersonaReference());

    while (this.match(TokenType.GT)) {
      order.push(this.parsePersonaReference());
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamConflictDeclaration',
      order,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamDelegateDeclaration(): AST.TeamDelegateDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('delegate');
    this.expect(TokenType.LBRACE, 'Expected "{" after "delegate"');

    const entries: AST.TeamDelegateEntry[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const entryStart = this.peek().span.start;
      const topic = this.check(TokenType.STRING)
        ? this.parseStringLiteral()
        : this.parseIdentifier();
      this.expect(TokenType.COLON, 'Expected ":" after the delegated subject');
      const member = this.parsePersonaReference();
      entries.push({
        kind: 'TeamDelegateEntry',
        topic,
        member,
        span: this.makeSpan(entryStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after the delegate block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamDelegateDeclaration',
      entries,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `weights { Auditor: 0.6  Writer: 0.4 }` — what `merge: weighted` weighs. */
  private parseTeamWeightsDeclaration(): AST.TeamWeightsDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('weights');
    this.expect(TokenType.LBRACE, 'Expected "{" after "weights"');

    const entries: AST.TeamWeightEntry[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const entryStart = this.peek().span.start;
      const member = this.parseIdentifier();
      this.expect(TokenType.COLON, 'Expected ":" after the weighted member');
      const weight = this.parseNumberLiteral();
      entries.push({
        kind: 'TeamWeightEntry',
        member,
        weight,
        span: this.makeSpan(entryStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after the weights block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamWeightsDeclaration',
      entries,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `router Support { rules: [ { … } ] fallback: GENERAL }` — ADR-018 D9.
   *
   * The parser accepts a shape and records what it saw; **it decides
   * nothing**. A missing `fallback`, a duplicated `rules`, an unknown field,
   * a rule with no predicate and an unreachable rule are all refused by the
   * analyzer, with a span and a fix — reporting them here would mean a parse
   * error where a diagnostic belongs, and would stop the file at the first
   * one instead of listing them.
   */
  private parseRouterDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.RouterDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `router`
    const id = this.parseIdentifier();
    this.expect(TokenType.LBRACE, 'Expected "{" to start router body');

    const rules: AST.RouterRule[] = [];
    let fallback: AST.PersonaReference | null = null;
    const rulesSpans: Span[] = [];
    const fallbackSpans: Span[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const memberStart = this.peek().span.start;

      if (this.checkContextual('rules', TokenType.COLON)) {
        this.advance(); // `rules`
        this.advance(); // `:`
        this.expect(TokenType.LBRACKET, 'Expected "[" after "rules"');
        while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
          rules.push(this.parseRouterRule());
          if (!this.match(TokenType.COMMA)) break;
        }
        this.expect(TokenType.RBRACKET, 'Expected "]" after the rules list');
        this.consumeOptionalSemicolon();
        rulesSpans.push(this.makeSpan(memberStart, this.previous().span.end));
        continue;
      }

      if (
        this.checkKeyword('fallback') ||
        this.checkContextual('fallback', TokenType.COLON)
      ) {
        this.advance(); // `fallback`
        this.expect(TokenType.COLON, 'Expected ":" after "fallback"');
        const target = this.parsePersonaReference();
        if (fallback === null) fallback = target;
        this.consumeOptionalSemicolon();
        fallbackSpans.push(
          this.makeSpan(memberStart, this.previous().span.end)
        );
        continue;
      }

      this.error('Expected "rules" or "fallback" in a router body');
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end router body');
    this.consumeOptionalSemicolon();

    return {
      kind: 'RouterDeclaration',
      decorators,
      modifiers,
      id,
      rules,
      fallback,
      rulesSpans,
      fallbackSpans,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `{ topic: "billing", tags: ["x"], route: BILLING }`. */
  private parseRouterRule(): AST.RouterRule {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to start a router rule');

    const predicates: AST.RouterPredicate[] = [];
    let route: AST.PersonaReference | null = null;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const memberStart = this.peek().span.start;

      // `route:` is the target; every other key is a predicate, whatever it
      // is called — an unknown field is the analyzer's to name
      // (E_SEMANTIC_051), not a parse error.
      const isRoute =
        this.peek().value === 'route' &&
        this.peekNext()?.type === TokenType.COLON;

      if (isRoute) {
        this.advance();
        this.advance();
        const target = this.parsePersonaReference();
        if (route === null) route = target;
      } else {
        const field = this.parseIdentifier();
        this.expect(TokenType.COLON, 'Expected ":" after a router field');
        const values = this.parseRouterPredicateValues();
        predicates.push({
          kind: 'RouterPredicate',
          field,
          values,
          span: this.makeSpan(memberStart, this.previous().span.end),
        });
      }

      if (!this.match(TokenType.COMMA)) break;
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end a router rule');

    return {
      kind: 'RouterRule',
      predicates,
      route,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * One value or a list of them.
   *
   * A bare word and a string are both accepted and both become a string:
   * `priority: urgent` reads naturally unquoted, `topic: "release-notes"`
   * needs quotes, and the analyzer checks each value against the vocabulary
   * of its field rather than against how it was written.
   */
  private parseRouterPredicateValues(): AST.RouterPredicateValue[] {
    const read = (): AST.RouterPredicateValue => {
      const token = this.peek();
      if (this.check(TokenType.STRING)) {
        const literal = this.parseStringLiteral();
        return {
          kind: 'RouterPredicateValue',
          value: literal.value,
          span: literal.span,
        };
      }
      const name = this.parseIdentifier();
      return {
        kind: 'RouterPredicateValue',
        value: name.name,
        span: name.span ?? token.span,
      };
    };

    if (!this.match(TokenType.LBRACKET)) return [read()];

    const values: AST.RouterPredicateValue[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      values.push(read());
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RBRACKET, 'Expected "]" after a router value list');
    return values;
  }

  private parseWorkflowDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.WorkflowDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('workflow');

    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();
    const body = this.parseWorkflowBody();

    return {
      kind: 'WorkflowDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowBody(): AST.WorkflowBody {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to start workflow body');

    const members: AST.WorkflowMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const member = this.parseWorkflowMember();
      if (member) {
        members.push(member);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end workflow body');

    return {
      kind: 'WorkflowBody',
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowMember(): AST.WorkflowMember | null {
    const decorators = this.parseDecorators();

    // Hook declarations
    if (decorators.length > 0 && this.isHookDecorator(decorators[0])) {
      return this.parseHookDeclaration(decorators[0]);
    }

    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators);
    }

    if (this.checkKeyword('input')) {
      return this.parseWorkflowInputDeclaration();
    }

    if (this.checkKeyword('output')) {
      return this.parseWorkflowOutputDeclaration();
    }

    if (this.checkKeyword('steps')) {
      return this.parseWorkflowStepsDeclaration();
    }

    if (this.checkKeyword('timeout')) {
      return this.parseWorkflowTimeoutDeclaration();
    }

    if (this.checkKeyword('retry')) {
      return this.parseWorkflowRetryDeclaration();
    }

    if (this.checkKeyword('fallback')) {
      return this.parseWorkflowFallbackDeclaration();
    }

    // `when`, `gates` and `on_failure` are contextual: they are not reserved
    // words, so existing identifiers with these names keep parsing elsewhere.
    if (this.checkContextual('when', TokenType.COLON)) {
      return this.parseWorkflowConditionDeclaration();
    }

    if (this.checkContextual('gates', TokenType.LBRACE)) {
      return this.parseWorkflowGatesDeclaration();
    }

    if (this.checkContextual('on_failure', TokenType.COLON)) {
      return this.parseWorkflowOnFailureDeclaration();
    }

    // Property
    const property = this.parsePropertyDeclaration(decorators, []);

    // A workflow property with neither a type nor a value carries no
    // information: it is a bare identifier left over from a malformed step
    // sequence (`steps: A B C`). Reporting it beats silently absorbing it.
    if (
      property.kind === 'PropertyDeclaration' &&
      property.type === null &&
      property.initializer === null
    ) {
      this.error(
        `Unexpected identifier "${property.name.name}" in workflow body: expected a property with a value`
      );
    }

    return property;
  }

  private parseWorkflowInputDeclaration(): AST.WorkflowInputDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('input');
    this.expect(TokenType.COLON, 'Expected ":" after "input"');
    const type = this.parseType();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowInputDeclaration',
      type,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowOutputDeclaration(): AST.WorkflowOutputDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('output');
    this.expect(TokenType.COLON, 'Expected ":" after "output"');
    const type = this.parseType();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowOutputDeclaration',
      type,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowStepsDeclaration(): AST.WorkflowStepsDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('steps');
    this.expect(TokenType.COLON, 'Expected ":" after "steps"');
    const steps = this.parseWorkflowExpression();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowStepsDeclaration',
      steps,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowTimeoutDeclaration(): AST.WorkflowTimeoutDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('timeout');
    this.expect(TokenType.COLON, 'Expected ":" after "timeout"');
    const duration = this.parseDurationLiteral();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowTimeoutDeclaration',
      duration,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowRetryDeclaration(): AST.WorkflowRetryDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('retry');
    this.expect(TokenType.COLON, 'Expected ":" after "retry"');

    let config: AST.NumberLiteral | AST.RetryConfigNode;

    if (this.check(TokenType.LBRACE)) {
      config = this.parseRetryConfig();
    } else {
      config = this.parseNumberLiteral();
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowRetryDeclaration',
      config,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseRetryConfig(): AST.RetryConfigNode {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{"');

    let count: AST.NumberLiteral | null = null;
    let delay: AST.DurationLiteral | null = null;
    let backoff: DeclaredBackoffStrategy | null = null;
    let maxDelay: AST.DurationLiteral | null = null;
    // Full jitter is the default: synchronized retries of concurrent runs
    // would otherwise hit a recovering provider at the same instants.
    let jitter = true;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const key = this.parseIdentifier();
      this.expect(TokenType.COLON, 'Expected ":"');

      switch (key.name) {
        case 'count':
          count = this.parseNumberLiteral();
          break;
        case 'delay':
          delay = this.parseDurationLiteral();
          break;
        case 'backoff': {
          const backoffToken = this.advance();
          const backoffValue = backoffToken.value;
          if (
            backoffValue === 'constant' ||
            backoffValue === 'linear' ||
            backoffValue === 'exponential' ||
            // Parsed so that the semantic analyzer can explain that the
            // runtime does not implement them.
            backoffValue === 'fibonacci' ||
            backoffValue === 'random'
          ) {
            backoff = backoffValue;
          } else {
            this.error(
              `Invalid backoff strategy: ${backoffValue}. Expected: constant, linear or exponential`
            );
          }
          break;
        }
        case 'maxDelay':
          maxDelay = this.parseDurationLiteral();
          break;
        case 'jitter': {
          const jitterToken = this.advance();
          if (jitterToken.value !== 'true' && jitterToken.value !== 'false') {
            this.errorAt(
              `Invalid jitter value: ${jitterToken.value}. Expected: true or false`,
              jitterToken.span
            );
          }
          jitter = jitterToken.value === 'true';
          break;
        }
        default:
          this.errorAt(
            `Unknown retry option "${key.name}". Expected: count, delay, backoff, maxDelay, jitter`,
            key.span
          );
      }

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    if (!count) {
      this.error('Retry config requires "count"');
    }

    return {
      kind: 'RetryConfigNode',
      count: count ?? {
        kind: 'NumberLiteral',
        value: 3,
        raw: '3',
        span: this.makeSpan(start, this.previous().span.end),
      },
      delay,
      backoff,
      maxDelay,
      jitter,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowFallbackDeclaration(): AST.WorkflowFallbackDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('fallback');
    this.expect(TokenType.COLON, 'Expected ":" after "fallback"');
    const fallback = this.parsePersonaReference();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowFallbackDeclaration',
      fallback,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWorkflowConditionDeclaration(): AST.WorkflowConditionDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `when`
    this.expect(TokenType.COLON, 'Expected ":" after "when"');
    const condition = this.parseExpression();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowConditionDeclaration',
      condition,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `gates { name: "verifier.id" ... }` */
  private parseWorkflowGatesDeclaration(): AST.WorkflowGatesDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `gates`
    this.expect(TokenType.LBRACE, 'Expected "{" after "gates"');

    const gates: AST.WorkflowGateBinding[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const bindingStart = this.peek().span.start;
      const name = this.parseIdentifier();
      this.expect(
        TokenType.COLON,
        `Expected ":" after gate name "${name.name}"`
      );
      if (!this.check(TokenType.STRING)) {
        this.error(
          `Expected a verifier identifier string for gate "${name.name}", e.g. ${name.name}: "typescript.test"`
        );
      }
      const verifier = this.parseStringLiteral();
      gates.push({
        kind: 'WorkflowGateBinding',
        name,
        verifier,
        span: this.makeSpan(bindingStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) {
        this.consumeOptionalSemicolon();
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the gates block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowGatesDeclaration',
      gates,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `on_failure: fail` | `on_failure: escalate(Persona, N)` */
  private parseWorkflowOnFailureDeclaration(): AST.WorkflowOnFailureDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `on_failure`
    this.expect(TokenType.COLON, 'Expected ":" after "on_failure"');

    const policyStart = this.peek().span.start;
    const token = this.peek();
    let policy: AST.FailurePolicyFail | AST.FailurePolicyEscalate;

    if (token.type === TokenType.IDENTIFIER && token.value === 'fail') {
      this.advance();
      policy = {
        kind: 'FailurePolicyFail',
        span: this.makeSpan(policyStart, this.previous().span.end),
      };
    } else if (
      token.type === TokenType.IDENTIFIER &&
      token.value === 'escalate'
    ) {
      this.advance();
      this.expect(TokenType.LPAREN, 'Expected "(" after "escalate"');
      const persona = this.parsePersonaReference();
      let maxRounds: AST.NumberLiteral | null = null;
      if (this.match(TokenType.COMMA)) {
        maxRounds = this.parseNumberLiteral();
      }
      this.expect(
        TokenType.RPAREN,
        'Expected ")" after the escalation arguments, e.g. escalate(Debugger, 2)'
      );
      policy = {
        kind: 'FailurePolicyEscalate',
        persona,
        maxRounds,
        span: this.makeSpan(policyStart, this.previous().span.end),
      };
    } else {
      this.error('Expected a failure policy: "fail" or "escalate(Persona, N)"');
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowOnFailureDeclaration',
      policy,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Workflow Expression Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parseWorkflowExpression(): AST.WorkflowExpression {
    return this.parseWorkflowCompose();
  }

  // Composition operator (::) - highest precedence
  private parseWorkflowCompose(): AST.WorkflowExpression {
    const workflows: (AST.Identifier | AST.WorkflowExpression)[] = [];
    const start = this.peek().span.start;

    workflows.push(this.parseWorkflowAccumulate());

    while (this.match(TokenType.COLON_COLON)) {
      workflows.push(this.parseWorkflowAccumulate());
    }

    if (workflows.length === 1) {
      return workflows[0] as AST.WorkflowExpression;
    }

    return {
      kind: 'WorkflowComposeExpr',
      workflows,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // Accumulate operator (>>>)
  private parseWorkflowAccumulate(): AST.WorkflowExpression {
    const steps: AST.WorkflowExpression[] = [];
    const start = this.peek().span.start;

    steps.push(this.parseWorkflowBidirectional());

    while (this.match(TokenType.GT_GT_GT)) {
      steps.push(this.parseWorkflowBidirectional());
    }

    if (steps.length === 1) {
      return steps[0];
    }

    return {
      kind: 'WorkflowAccumulateExpr',
      steps,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // Bidirectional operator (<->)
  //
  // Canonical form `A <->(N) B` attaches the bound to the operator. The legacy
  // postfix form `A <-> B (N)` is still accepted with a deprecation warning:
  // `B (N)` is lexically indistinguishable from the call `B(N)`. The bound
  // stays syntactically optional so that a missing bound is reported by the
  // semantic analyzer with a fix suggestion (E_SEMANTIC_011).
  private parseWorkflowBidirectional(): AST.WorkflowExpression {
    const left = this.parseWorkflowAsyncPipe();

    if (!this.match(TokenType.LT_MINUS_GT)) {
      return left;
    }

    const prefixBound = this.parseIterationBound();
    let right = this.parseWorkflowAsyncPipe();
    let maxIterations = prefixBound;

    const legacy = this.parseLegacyPostfixBound(right);
    if (legacy) {
      if (prefixBound) {
        this.errorAt(
          'Iteration bound specified twice on "<->": keep only the prefix form "A <->(N) B"',
          legacy.bound.span
        );
      }
      right = legacy.operand;
      maxIterations = legacy.bound;
      this.warnings.push(
        createError(
          ErrorCode.PARSE_DEPRECATED_SYNTAX,
          `Postfix iteration bound "(${legacy.bound.raw})" on "<->" is deprecated because it is ambiguous with call syntax. Write "A <->(${legacy.bound.raw}) B" instead`,
          { span: legacy.bound.span }
        )
      );
    }

    if (this.check(TokenType.LT_MINUS_GT)) {
      this.error(
        'Chained "<->" operators are ambiguous: add parentheses, e.g. "(A <->(3) B) <->(3) C"'
      );
    }

    return {
      kind: 'WorkflowBidirectionalExpr',
      left,
      right,
      maxIterations,
      span: this.makeSpan(left.span.start, this.previous().span.end),
    };
  }

  /**
   * Parses the operator-attached bound of `<->(N)`. Returns null when the
   * parenthesis opens a grouped operand instead, as in `A <-> (B -> C)`.
   */
  private parseIterationBound(): AST.NumberLiteral | null {
    if (!this.check(TokenType.LPAREN)) {
      return null;
    }

    const inner = this.peekNext();
    if (inner?.value === 'until') {
      this.advance(); // report the location of `until`, not of `(`
      this.error(
        'Convergence conditions are not supported on "<->": a feedback loop must declare an integer bound, e.g. "A <->(5) B"'
      );
    }

    if (!this.isIterationBoundAt(this.current + 1)) {
      return null;
    }

    this.advance(); // (
    const bound = this.parseSignedNumberLiteral();
    this.expect(TokenType.RPAREN, 'Expected ")" after iteration bound');
    return bound;
  }

  /**
   * Recognizes the deprecated `A <-> B (N)` form. Returns the operand to keep
   * and the bound, or null when no postfix bound is present.
   */
  private parseLegacyPostfixBound(
    operand: AST.WorkflowExpression
  ): { operand: AST.WorkflowExpression; bound: AST.NumberLiteral } | null {
    // `PERSONA (N)` or `(A -> B) (N)`: the bound is still unconsumed.
    if (
      this.check(TokenType.LPAREN) &&
      this.isIterationBoundAt(this.current + 1)
    ) {
      this.advance(); // (
      const bound = this.parseSignedNumberLiteral();
      this.expect(TokenType.RPAREN, 'Expected ")" after iteration bound');
      return { operand, bound };
    }

    // `Persona (N)`: the primary parser already read it as the call
    // `Persona(N)`, which the runtime cannot execute. Undo that reading.
    if (operand.kind === 'WorkflowCallExpr' && operand.arguments.length === 1) {
      const bound = this.toSignedNumberLiteral(operand.arguments[0]);
      if (bound) {
        return {
          operand: {
            kind: 'WorkflowPersonaRef',
            ref: {
              kind: 'PersonaReference',
              ref: { type: 'id', id: operand.callee },
              span: operand.callee.span,
            },
            span: operand.callee.span,
          },
          bound,
        };
      }
    }

    return null;
  }

  /** True when the tokens at `index` spell `N)` or `-N)`. */
  private isIterationBoundAt(index: number): boolean {
    let i = index;
    if (this.tokens[i]?.type === TokenType.MINUS) {
      i++;
    }
    return (
      this.isNumberToken(this.tokens[i]) &&
      this.tokens[i + 1]?.type === TokenType.RPAREN
    );
  }

  private isNumberToken(token: Token | undefined): boolean {
    return (
      token !== undefined &&
      (token.type === TokenType.NUMBER_INT ||
        token.type === TokenType.NUMBER_FLOAT ||
        token.type === TokenType.NUMBER_HEX ||
        token.type === TokenType.NUMBER_BINARY ||
        token.type === TokenType.NUMBER_OCTAL)
    );
  }

  /**
   * Negative bounds are parsed rather than rejected here so that the semantic
   * analyzer reports them with the range rule (E_SEMANTIC_012).
   */
  private parseSignedNumberLiteral(): AST.NumberLiteral {
    const minus = this.check(TokenType.MINUS) ? this.advance() : null;
    const literal = this.parseNumberLiteral();
    if (!minus) {
      return literal;
    }
    return {
      kind: 'NumberLiteral',
      value: -literal.value,
      raw: `-${literal.raw}`,
      span: this.makeSpan(minus.span.start, literal.span.end),
    };
  }

  private toSignedNumberLiteral(
    expr: AST.Expression
  ): AST.NumberLiteral | null {
    if (expr.kind === 'NumberLiteral') {
      return expr;
    }
    if (
      expr.kind === 'UnaryExpression' &&
      expr.operator === '-' &&
      expr.argument.kind === 'NumberLiteral'
    ) {
      return {
        kind: 'NumberLiteral',
        value: -expr.argument.value,
        raw: `-${expr.argument.raw}`,
        span: expr.span,
      };
    }
    return null;
  }

  // Async pipe operator (~>)
  private parseWorkflowAsyncPipe(): AST.WorkflowExpression {
    let left = this.parseWorkflowSequence();

    while (this.match(TokenType.TILDE_GT)) {
      const right = this.parseWorkflowSequence();
      left = {
        kind: 'WorkflowAsyncPipeExpr',
        left,
        right,
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parseWorkflowSequence(): AST.WorkflowExpression {
    let left = this.parseWorkflowParallel();

    while (this.match(TokenType.ARROW)) {
      const right = this.parseWorkflowParallel();
      left = {
        kind: 'WorkflowSequenceExpr',
        steps: this.flattenSequence(left, right),
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parseWorkflowParallel(): AST.WorkflowExpression {
    let left = this.parseWorkflowChoice();

    while (this.match(TokenType.PIPE_PIPE)) {
      const right = this.parseWorkflowChoice();
      left = {
        kind: 'WorkflowParallelExpr',
        branches: this.flattenParallel(left, right),
        sync: false,
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parseWorkflowChoice(): AST.WorkflowExpression {
    let left = this.parseWorkflowPrimary();

    while (this.match(TokenType.PIPE) && !this.check(TokenType.PIPE)) {
      const right = this.parseWorkflowPrimary();
      left = {
        kind: 'WorkflowChoiceExpr',
        branches: [left, right],
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parseWorkflowPrimary(): AST.WorkflowExpression {
    const start = this.peek().span.start;

    // Break statement
    if (this.matchKeyword('break')) {
      let label: AST.Identifier | null = null;
      // `isIdentifier`, not `check(IDENTIFIER)`: the lexer classifies an
      // all-uppercase word as PERSONA_ID, so the narrower test dropped the
      // name and the author was blamed for what followed — `break OUTER` got
      // "Unknown identifier: OUTER" instead of the refusal the analyzer
      // means to give, and `loop OUTER {` got `Expected "{"` for a brace it
      // had written. The guard must match `parseIdentifier`.
      if (isIdentifier(this.peek())) {
        label = this.parseIdentifier();
      }
      return {
        kind: 'WorkflowBreakStmt',
        label,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Continue statement
    if (this.matchKeyword('continue')) {
      let label: AST.Identifier | null = null;
      // `isIdentifier`, not `check(IDENTIFIER)`: the lexer classifies an
      // all-uppercase word as PERSONA_ID, so the narrower test dropped the
      // name and the author was blamed for what followed — `break OUTER` got
      // "Unknown identifier: OUTER" instead of the refusal the analyzer
      // means to give, and `loop OUTER {` got `Expected "{"` for a brace it
      // had written. The guard must match `parseIdentifier`.
      if (isIdentifier(this.peek())) {
        label = this.parseIdentifier();
      }
      return {
        kind: 'WorkflowContinueStmt',
        label,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Grouped expression
    if (this.match(TokenType.LPAREN)) {
      const expr = this.parseWorkflowExpression();
      this.expect(TokenType.RPAREN, 'Expected ")" after workflow expression');
      return expr;
    }

    // Conditional
    if (this.matchKeyword('if')) {
      const condition = this.parseExpression();
      this.expectKeyword('then');
      const thenExpr = this.parseWorkflowExpression();
      let elseExpr: AST.WorkflowExpression | null = null;
      if (this.matchKeyword('else')) {
        elseExpr = this.parseWorkflowExpression();
      }
      return {
        kind: 'WorkflowConditionalExpr',
        condition,
        then: thenExpr,
        else: elseExpr,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Loop
    if (this.matchKeyword('loop')) {
      const body = this.parseWorkflowExpression();
      let loopType: 'times' | 'while' | 'until' | 'for' = 'times';
      let count: AST.NumberLiteral | null = null;
      let condition: AST.Expression | null = null;
      let variable: AST.Identifier | null = null;
      let iterable: AST.Expression | null = null;

      if (this.matchKeyword('times')) {
        loopType = 'times';
        count = this.parseNumberLiteral();
      } else if (this.matchKeyword('while')) {
        loopType = 'while';
        condition = this.parseExpression();
      } else if (this.matchKeyword('until')) {
        loopType = 'until';
        condition = this.parseExpression();
      } else if (this.matchKeyword('for')) {
        loopType = 'for';
        variable = this.parseIdentifier();
        this.expectKeyword('in');
        iterable = this.parseExpression();
      }

      return {
        kind: 'WorkflowLoopExpr',
        body,
        loopType,
        count,
        condition,
        variable,
        iterable,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Merge
    if (this.matchKeyword('merge')) {
      this.expect(TokenType.LPAREN, 'Expected "(" after "merge"');
      const mode = this.parseMergeMode();
      this.expect(TokenType.RPAREN, 'Expected ")" after merge mode');
      return {
        kind: 'WorkflowMergeExpr',
        mode,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Gate step: gate(types, tests)
    if (this.checkContextual('gate', TokenType.LPAREN)) {
      this.advance(); // `gate`
      this.expect(TokenType.LPAREN, 'Expected "(" after "gate"');
      const gates: AST.Identifier[] = [];
      if (!this.check(TokenType.RPAREN)) {
        do {
          if (
            !this.check(TokenType.IDENTIFIER) &&
            !this.check(TokenType.PERSONA_ID)
          ) {
            this.error(
              'Expected a gate name declared in the workflow "gates" block, e.g. gate(tests)'
            );
          }
          gates.push(this.parseIdentifier());
        } while (this.match(TokenType.COMMA));
      }
      this.expect(TokenType.RPAREN, 'Expected ")" after gate names');
      if (gates.length === 0) {
        this.errorAt(
          'gate() requires at least one gate name, e.g. gate(tests)',
          this.makeSpan(start, this.previous().span.end)
        );
      }
      return {
        kind: 'WorkflowGateExpr',
        gates,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Function call
    if (
      this.check(TokenType.IDENTIFIER) &&
      this.peekNext()?.type === TokenType.LPAREN
    ) {
      const callee = this.parseIdentifier();
      this.expect(TokenType.LPAREN, 'Expected "("');
      const args: AST.Expression[] = [];
      if (!this.check(TokenType.RPAREN)) {
        do {
          args.push(this.parseExpression());
        } while (this.match(TokenType.COMMA));
      }
      this.expect(TokenType.RPAREN, 'Expected ")"');
      return {
        kind: 'WorkflowCallExpr',
        callee,
        arguments: args,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Persona reference
    const ref = this.parsePersonaReference();
    return {
      kind: 'WorkflowPersonaRef',
      ref,
      span: ref.span,
    };
  }

  private flattenSequence(
    left: AST.WorkflowExpression,
    right: AST.WorkflowExpression
  ): readonly AST.WorkflowExpression[] {
    const steps: AST.WorkflowExpression[] = [];

    if (left.kind === 'WorkflowSequenceExpr') {
      steps.push(...left.steps);
    } else {
      steps.push(left);
    }

    if (right.kind === 'WorkflowSequenceExpr') {
      steps.push(...right.steps);
    } else {
      steps.push(right);
    }

    return steps;
  }

  private flattenParallel(
    left: AST.WorkflowExpression,
    right: AST.WorkflowExpression
  ): readonly AST.WorkflowExpression[] {
    const branches: AST.WorkflowExpression[] = [];

    if (left.kind === 'WorkflowParallelExpr') {
      branches.push(...left.branches);
    } else {
      branches.push(left);
    }

    if (right.kind === 'WorkflowParallelExpr') {
      branches.push(...right.branches);
    } else {
      branches.push(right);
    }

    return branches;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Expression Parsing (Pratt)
  // ─────────────────────────────────────────────────────────────────────────────

  private parseExpression(): AST.Expression {
    return this.parseAssignment();
  }

  private parseAssignment(): AST.Expression {
    const expr = this.parseConditional();

    if (isAssignmentOperator(this.peek())) {
      const operator = this.advance();
      const right = this.parseAssignment();

      return {
        kind: 'AssignmentExpression',
        operator: operator.value as AST.AssignmentOperator,
        left: expr,
        right,
        span: this.makeSpan(expr.span.start, right.span.end),
      };
    }

    return expr;
  }

  private parseConditional(): AST.Expression {
    const expr = this.parseBinary(3);

    if (this.match(TokenType.QUESTION)) {
      const consequent = this.parseExpression();
      this.expect(TokenType.COLON, 'Expected ":" in conditional expression');
      const alternate = this.parseConditional();

      return {
        kind: 'ConditionalExpression',
        test: expr,
        consequent,
        alternate,
        span: this.makeSpan(expr.span.start, alternate.span.end),
      };
    }

    return expr;
  }

  private parseBinary(minPrecedence: number): AST.Expression {
    let left = this.parseUnary();

    while (true) {
      const precedence = getOperatorPrecedence(this.peek());
      if (precedence <= minPrecedence) break;

      const operator = this.advance();
      const right = this.parseBinary(precedence);

      left = {
        kind: 'BinaryExpression',
        operator: operator.value as AST.BinaryOperator,
        left,
        right,
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parseUnary(): AST.Expression {
    if (
      this.check(TokenType.BANG) ||
      this.check(TokenType.TILDE) ||
      this.check(TokenType.PLUS) ||
      this.check(TokenType.MINUS) ||
      this.check(TokenType.PLUS_PLUS) ||
      this.check(TokenType.MINUS_MINUS) ||
      this.checkKeyword('typeof') ||
      this.checkKeyword('await') ||
      this.checkKeyword('yield')
    ) {
      const operator = this.advance();
      const argument = this.parseUnary();

      return {
        kind: 'UnaryExpression',
        operator: operator.value as AST.UnaryOperator,
        argument,
        prefix: true,
        span: this.makeSpan(operator.span.start, argument.span.end),
      };
    }

    return this.parsePostfix();
  }

  private parsePostfix(): AST.Expression {
    let expr = this.parsePrimary();

    while (true) {
      if (this.match(TokenType.DOT)) {
        const property = this.parseIdentifier();
        expr = {
          kind: 'MemberExpression',
          object: expr,
          property,
          optional: false,
          span: this.makeSpan(expr.span.start, property.span.end),
        };
      } else if (this.match(TokenType.QUESTION_DOT)) {
        const property = this.parseIdentifier();
        expr = {
          kind: 'MemberExpression',
          object: expr,
          property,
          optional: true,
          span: this.makeSpan(expr.span.start, property.span.end),
        };
      } else if (this.match(TokenType.LBRACKET)) {
        const index = this.parseExpression();
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        expr = {
          kind: 'IndexExpression',
          object: expr,
          index,
          optional: false,
          span: this.makeSpan(expr.span.start, this.previous().span.end),
        };
      } else if (this.match(TokenType.LPAREN)) {
        const args: AST.Expression[] = [];
        if (!this.check(TokenType.RPAREN)) {
          do {
            if (this.match(TokenType.DOT_DOT_DOT)) {
              const argument = this.parseExpression();
              args.push({
                kind: 'SpreadElement',
                argument,
                span: this.makeSpan(argument.span.start, argument.span.end),
              });
            } else {
              args.push(this.parseExpression());
            }
          } while (this.match(TokenType.COMMA));
        }
        this.expect(TokenType.RPAREN, 'Expected ")"');
        expr = {
          kind: 'CallExpression',
          callee: expr,
          typeArguments: [],
          arguments: args,
          optional: false,
          span: this.makeSpan(expr.span.start, this.previous().span.end),
        };
      } else if (
        this.match(TokenType.PLUS_PLUS) ||
        this.match(TokenType.MINUS_MINUS)
      ) {
        const operator = this.previous();
        expr = {
          kind: 'UnaryExpression',
          operator: operator.value as AST.UnaryOperator,
          argument: expr,
          prefix: false,
          span: this.makeSpan(expr.span.start, operator.span.end),
        };
      } else {
        break;
      }
    }

    return expr;
  }

  private parsePrimary(): AST.Expression {
    const start = this.peek().span.start;

    // Literals
    if (this.check(TokenType.STRING)) {
      return this.parseStringLiteral();
    }

    if (
      this.check(TokenType.NUMBER_INT) ||
      this.check(TokenType.NUMBER_FLOAT) ||
      this.check(TokenType.NUMBER_HEX) ||
      this.check(TokenType.NUMBER_BINARY) ||
      this.check(TokenType.NUMBER_OCTAL)
    ) {
      return this.parseNumberLiteral();
    }

    if (this.check(TokenType.BOOLEAN)) {
      const token = this.advance();
      return {
        kind: 'BooleanLiteral',
        value: token.value === 'true',
        span: token.span,
      };
    }

    if (this.check(TokenType.NULL)) {
      const token = this.advance();
      return {
        kind: 'NullLiteral',
        span: token.span,
      };
    }

    // Template literal
    if (
      this.check(TokenType.TEMPLATE_LITERAL) ||
      this.check(TokenType.TEMPLATE_HEAD)
    ) {
      return this.parseTemplateLiteral();
    }

    // Array literal
    if (this.match(TokenType.LBRACKET)) {
      return this.parseArrayExpression(start);
    }

    // Object literal
    if (this.match(TokenType.LBRACE)) {
      return this.parseObjectExpression(start);
    }

    // Parenthesized or arrow function
    if (this.match(TokenType.LPAREN)) {
      return this.parseParenthesizedOrArrow(start);
    }

    // Function expression
    if (this.checkKeyword('fn')) {
      return this.parseFunctionExpression();
    }

    // Async function or arrow
    if (this.checkKeyword('async')) {
      return this.parseAsyncExpression();
    }

    // If expression
    if (this.checkKeyword('if')) {
      return this.parseIfExpression();
    }

    // Match expression
    if (this.checkKeyword('match')) {
      return this.parseMatchExpression();
    }

    // Persona literal (#PERSONA_ID)
    if (this.match(TokenType.HASH)) {
      const id = this.parseIdentifier();
      return {
        kind: 'PersonaLiteralExpression',
        id,
        span: this.makeSpan(start, id.span.end),
      };
    }

    // Command expression (@command)
    if (this.check(TokenType.AT)) {
      const command = this.parseCommandStatement();
      return {
        kind: 'CommandExpression',
        command,
        span: command.span,
      };
    }

    // Identifier
    if (this.check(TokenType.IDENTIFIER) || this.check(TokenType.PERSONA_ID)) {
      return this.parseIdentifier();
    }

    // `input` and `output` are keywords in declaration positions, and the
    // values runtime conditions refer to (`when: !isEmpty(input)`).
    if (this.checkKeyword('input') || this.checkKeyword('output')) {
      return this.parseIdentifier();
    }

    this.error(`Unexpected token: ${this.peek().type}`);
    return this.parseIdentifier(); // Fallback
  }

  private parseArrayExpression(start: Position): AST.ArrayExpression {
    const elements: (AST.Expression | AST.SpreadElement | null)[] = [];

    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      if (this.match(TokenType.COMMA)) {
        elements.push(null); // Elision
      } else if (this.match(TokenType.DOT_DOT_DOT)) {
        const argument = this.parseExpression();
        elements.push({
          kind: 'SpreadElement',
          argument,
          span: argument.span,
        });
        if (!this.check(TokenType.RBRACKET)) {
          this.expect(TokenType.COMMA, 'Expected ","');
        }
      } else {
        elements.push(this.parseExpression());
        if (!this.check(TokenType.RBRACKET)) {
          this.match(TokenType.COMMA);
        }
      }
    }

    this.expect(TokenType.RBRACKET, 'Expected "]"');

    return {
      kind: 'ArrayExpression',
      elements,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseObjectExpression(start: Position): AST.ObjectExpression {
    const properties: AST.ObjectProperty[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      properties.push(this.parseObjectProperty());
      if (!this.check(TokenType.RBRACE)) {
        this.match(TokenType.COMMA);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'ObjectExpression',
      properties,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseObjectProperty(): AST.ObjectProperty {
    const start = this.peek().span.start;

    // Spread
    if (this.match(TokenType.DOT_DOT_DOT)) {
      const argument = this.parseExpression();
      return {
        kind: 'ObjectSpreadProperty',
        argument,
        span: this.makeSpan(start, argument.span.end),
      };
    }

    // Computed property
    if (this.match(TokenType.LBRACKET)) {
      const key = this.parseExpression();
      this.expect(TokenType.RBRACKET, 'Expected "]"');
      this.expect(TokenType.COLON, 'Expected ":"');
      const value = this.parseExpression();
      return {
        kind: 'ObjectComputedProperty',
        key,
        value,
        span: this.makeSpan(start, value.span.end),
      };
    }

    // Regular property
    const key = this.check(TokenType.STRING)
      ? this.parseStringLiteral()
      : this.check(TokenType.NUMBER_INT)
        ? this.parseNumberLiteral()
        : this.parseIdentifier();

    // Shorthand
    if (!this.check(TokenType.COLON) && !this.check(TokenType.LPAREN)) {
      return {
        kind: 'ObjectShorthandProperty',
        key: key as AST.Identifier,
        span: key.span,
      };
    }

    // Method
    if (this.check(TokenType.LPAREN)) {
      const parameters = this.parseParameterList();
      const body = this.parseBlockStatement();
      return {
        kind: 'ObjectMethodProperty',
        async: false,
        generator: false,
        key: key as AST.Identifier,
        parameters,
        body,
        span: this.makeSpan(start, body.span.end),
      };
    }

    // Key-value
    this.expect(TokenType.COLON, 'Expected ":"');
    const value = this.parseExpression();
    return {
      kind: 'ObjectKeyValueProperty',
      key: key as AST.Identifier | AST.StringLiteral | AST.NumberLiteral,
      value,
      span: this.makeSpan(start, value.span.end),
    };
  }

  private parseParenthesizedOrArrow(start: Position): AST.Expression {
    // Look ahead to determine if this is an arrow function
    const savedPos = this.current;

    // Try parsing as arrow function parameters
    let isArrow = false;
    try {
      this.skipParameters();
      if (this.check(TokenType.RPAREN)) {
        this.advance();
        if (this.check(TokenType.FAT_ARROW) || this.check(TokenType.COLON)) {
          isArrow = true;
        }
      }
    } catch {
      // Not an arrow function
    }

    // Reset
    this.current = savedPos;

    if (isArrow) {
      // Backtrack to include the opening parenthesis that was consumed in parsePrimary
      this.current = savedPos - 1;
      return this.parseArrowFunction(start, false);
    }

    // Parenthesized expression
    const expr = this.parseExpression();
    this.expect(TokenType.RPAREN, 'Expected ")"');

    return {
      kind: 'ParenthesizedExpression',
      expression: expr,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseArrowFunction(
    start: Position,
    isAsync: boolean
  ): AST.ArrowFunctionExpression {
    const parameters = this.parseParameterList();

    let returnType: AST.TypeNode | null = null;
    if (this.match(TokenType.COLON)) {
      returnType = this.parseType();
    }

    this.expect(TokenType.FAT_ARROW, 'Expected "=>"');

    const body = this.check(TokenType.LBRACE)
      ? this.parseBlockStatement()
      : this.parseExpression();

    return {
      kind: 'ArrowFunctionExpression',
      async: isAsync,
      parameters,
      returnType,
      body,
      span: this.makeSpan(start, body.span.end),
    };
  }

  private parseFunctionExpression(): AST.FunctionExpression {
    const start = this.peek().span.start;
    this.expectKeyword('fn');

    let id: AST.Identifier | null = null;
    if (this.check(TokenType.IDENTIFIER)) {
      id = this.parseIdentifier();
    }

    const typeParameters = this.parseOptionalTypeParameters();
    const parameters = this.parseParameterList();

    let returnType: AST.TypeNode | null = null;
    if (this.match(TokenType.ARROW)) {
      returnType = this.parseType();
    }

    const body = this.parseBlockStatement();

    return {
      kind: 'FunctionExpression',
      async: false,
      id,
      typeParameters,
      parameters,
      returnType,
      body,
      span: this.makeSpan(start, body.span.end),
    };
  }

  private parseAsyncExpression(): AST.Expression {
    const start = this.peek().span.start;
    this.expectKeyword('async');

    if (this.checkKeyword('fn')) {
      this.advance();
      let id: AST.Identifier | null = null;
      if (this.check(TokenType.IDENTIFIER)) {
        id = this.parseIdentifier();
      }

      const typeParameters = this.parseOptionalTypeParameters();
      const parameters = this.parseParameterList();

      let returnType: AST.TypeNode | null = null;
      if (this.match(TokenType.ARROW)) {
        returnType = this.parseType();
      }

      const body = this.parseBlockStatement();

      return {
        kind: 'FunctionExpression',
        async: true,
        id,
        typeParameters,
        parameters,
        returnType,
        body,
        span: this.makeSpan(start, body.span.end),
      };
    }

    // Async arrow function
    return this.parseArrowFunction(start, true);
  }

  private parseIfExpression(): AST.IfExpression {
    const start = this.peek().span.start;
    this.expectKeyword('if');

    const test = this.parseExpression();
    this.expectKeyword('then');
    const consequent = this.parseExpression();
    this.expectKeyword('else');
    const alternate = this.parseExpression();

    return {
      kind: 'IfExpression',
      test,
      consequent,
      alternate,
      span: this.makeSpan(start, alternate.span.end),
    };
  }

  private parseMatchExpression(): AST.MatchExpression {
    const start = this.peek().span.start;
    this.expectKeyword('match');

    const discriminant = this.parseExpression();
    this.expect(TokenType.LBRACE, 'Expected "{"');

    const cases: AST.MatchCase[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      cases.push(this.parseMatchCase());
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'MatchExpression',
      discriminant,
      cases,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseMatchCase(): AST.MatchCase {
    const start = this.peek().span.start;
    const pattern = this.parsePattern();

    let guard: AST.Expression | null = null;
    if (this.matchKeyword('if')) {
      guard = this.parseExpression();
    }

    this.expect(TokenType.FAT_ARROW, 'Expected "=>"');

    const consequent = this.check(TokenType.LBRACE)
      ? this.parseBlockStatement()
      : this.parseExpression();

    this.match(TokenType.COMMA);

    return {
      kind: 'MatchCase',
      pattern,
      guard,
      consequent,
      span: this.makeSpan(start, consequent.span.end),
    };
  }

  private parseTemplateLiteral(): AST.TemplateLiteral {
    const start = this.peek().span.start;
    const quasis: AST.TemplateElement[] = [];
    const expressions: AST.Expression[] = [];

    if (this.check(TokenType.TEMPLATE_LITERAL)) {
      const token = this.advance();
      quasis.push({
        kind: 'TemplateElement',
        value: token.value,
        raw: token.raw ?? token.value,
        tail: true,
        span: token.span,
      });
    } else {
      // Template with expressions
      // This is simplified - full implementation would handle nested templates
      const head = this.advance();
      quasis.push({
        kind: 'TemplateElement',
        value: head.value,
        raw: head.raw ?? head.value,
        tail: false,
        span: head.span,
      });

      // For now, just parse until we hit the template tail
      // Full implementation would recursively handle template expressions
      while (!this.check(TokenType.TEMPLATE_TAIL) && !this.isAtEnd()) {
        expressions.push(this.parseExpression());
        if (this.check(TokenType.TEMPLATE_MIDDLE)) {
          const middle = this.advance();
          quasis.push({
            kind: 'TemplateElement',
            value: middle.value,
            raw: middle.raw ?? middle.value,
            tail: false,
            span: middle.span,
          });
        }
      }

      if (this.check(TokenType.TEMPLATE_TAIL)) {
        const tail = this.advance();
        quasis.push({
          kind: 'TemplateElement',
          value: tail.value,
          raw: tail.raw ?? tail.value,
          tail: true,
          span: tail.span,
        });
      }
    }

    return {
      kind: 'TemplateLiteral',
      quasis,
      expressions,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Helper Methods
  // ─────────────────────────────────────────────────────────────────────────────

  private parseDecorators(): AST.Decorator[] {
    const decorators: AST.Decorator[] = [];

    while (this.check(TokenType.AT) && !this.isHookAt()) {
      decorators.push(this.parseDecorator());
    }

    return decorators;
  }

  private parseDecorator(): AST.Decorator {
    const start = this.peek().span.start;
    this.expect(TokenType.AT, 'Expected "@"');

    const name = this.parseQualifiedIdentifier();
    const args: AST.Expression[] = [];

    if (this.match(TokenType.LPAREN)) {
      if (!this.check(TokenType.RPAREN)) {
        do {
          args.push(this.parseExpression());
        } while (this.match(TokenType.COMMA));
      }
      this.expect(TokenType.RPAREN, 'Expected ")"');
    }

    return {
      kind: 'Decorator',
      name,
      arguments: args,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private isHookAt(): boolean {
    if (!this.check(TokenType.AT)) return false;
    const nextToken = this.peekNext();
    if (!nextToken || nextToken.type !== TokenType.IDENTIFIER) return false;
    return [
      'onActivate',
      'onDeactivate',
      'onError',
      'onMessage',
      'onStep',
      'onComplete',
      'beforeMerge',
      'afterMerge',
      'onSpawn',
      'onDespawn',
      'onTimeout',
      'onRetry',
    ].includes(nextToken.value);
  }

  private isHookDecorator(decorator: AST.Decorator): boolean {
    const name = decorator.name.parts[0]?.name;
    return [
      'onActivate',
      'onDeactivate',
      'onError',
      'onMessage',
      'onStep',
      'onComplete',
      'beforeMerge',
      'afterMerge',
      'onSpawn',
      'onDespawn',
      'onTimeout',
      'onRetry',
    ].includes(name);
  }

  private parseModifiers(): AST.Modifier[] {
    const modifiers: AST.Modifier[] = [];

    while (true) {
      const token = this.peek();
      if (token.type !== TokenType.KEYWORD) break;

      const mod = token.value;
      if (
        ![
          'pub',
          'priv',
          'mut',
          'async',
          'static',
          'abstract',
          'final',
        ].includes(mod)
      ) {
        break;
      }

      this.advance();
      modifiers.push({
        kind: 'Modifier',
        type: mod as AST.Modifier['type'],
        span: token.span,
      });
    }

    return modifiers;
  }

  private parseIdentifier(): AST.Identifier {
    // `persona "AuthAPIBuilder"` is the single most common way a PCL file
    // written from the older documentation fails: 65 occurrences across the
    // guides, and the cause of 58 of the 110 blocks that did not parse.
    // `Expected identifier` is true and tells the author nothing, so the
    // string case gets its own sentence naming what to write.
    //
    // Refused rather than accepted, deliberately. Accepting it would give one
    // thing two spellings, which is the defect ADR-023 removed from
    // `provider:` on the same day — and a quoted name is not a name: it would
    // admit `persona "my persona"`, which nothing could then reference.
    if (this.check(TokenType.STRING)) {
      const token = this.advance();
      const suggested = identifierFromString(token.value);
      // Recovered, not thrown: the author gets **one** sentence naming the
      // fix instead of a cascade from a declaration that then fails to open.
      this.errors.push(
        createError(
          ErrorCode.PARSE_UNEXPECTED_TOKEN,
          `A declaration is named by an identifier, not a string at ${token.span.start.line}:${token.span.start.column}` +
            `\n\nSuggestion: write \`${suggested}\`, and keep the human-readable form in the display name: \`name: ${JSON.stringify(token.value)}\``,
          { span: token.span, details: { found: token.value } }
        )
      );
      return { kind: 'Identifier', name: suggested, span: token.span };
    }

    const token = this.expect(
      [TokenType.IDENTIFIER, TokenType.PERSONA_ID, TokenType.KEYWORD],
      'Expected identifier'
    );

    return {
      kind: 'Identifier',
      name: token.value,
      span: token.span,
    };
  }

  private parseQualifiedIdentifier(): AST.QualifiedIdentifier {
    const start = this.peek().span.start;
    const parts: AST.Identifier[] = [];

    parts.push(this.parseIdentifier());

    while (this.match(TokenType.COLON_COLON)) {
      parts.push(this.parseIdentifier());
    }

    return {
      kind: 'QualifiedIdentifier',
      parts,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parsePersonaReference(): AST.PersonaReference {
    const start = this.peek().span.start;

    // Spawn expression (3xARCHI)
    if (this.check(TokenType.NUMBER_INT)) {
      const count = this.parseNumberLiteral();
      if (this.matchKeyword('x') || this.peek().value.toLowerCase() === 'x') {
        if (this.previous().value.toLowerCase() !== 'x') {
          this.advance(); // consume 'x'
        }
        const persona = this.parseIdentifier();
        return {
          kind: 'PersonaReference',
          ref: { type: 'spawn', count, persona },
          span: this.makeSpan(start, persona.span.end),
        };
      }
    }

    // Qualified reference (module::PERSONA). `::` is also the workflow
    // composition operator, so it only continues a qualified name when a name
    // segment follows: `A :: (B -> C)` is a composition, not `A::(`.
    const first = this.parseIdentifier();

    if (this.isQualifiedNameContinuation()) {
      const rest: AST.Identifier[] = [first];
      while (this.isQualifiedNameContinuation()) {
        this.advance(); // ::
        rest.push(this.parseIdentifier());
      }

      const path: AST.QualifiedIdentifier = {
        kind: 'QualifiedIdentifier',
        parts: rest,
        span: this.makeSpan(start, this.previous().span.end),
      };

      return {
        kind: 'PersonaReference',
        ref: { type: 'qualified', path },
        span: path.span,
      };
    }

    // Simple reference
    return {
      kind: 'PersonaReference',
      ref: { type: 'id', id: first },
      span: first.span,
    };
  }

  /** True when the next `::` continues a qualified reference. */
  private isQualifiedNameContinuation(): boolean {
    if (!this.check(TokenType.COLON_COLON)) {
      return false;
    }
    const next = this.peekNext();
    if (!next) {
      return false;
    }
    if (
      next.type === TokenType.IDENTIFIER ||
      next.type === TokenType.PERSONA_ID
    ) {
      return true;
    }
    // Keywords stay valid name segments, except those starting a workflow step.
    return (
      next.type === TokenType.KEYWORD &&
      !['if', 'loop', 'merge', 'break', 'continue'].includes(next.value)
    );
  }

  private parseMergeMode(): AST.MergeModeNode {
    const start = this.peek().span.start;

    if (this.check(TokenType.LBRACE)) {
      return this.parseMergeConfig();
    }

    const token = this.advance();
    return {
      kind: 'SimpleMergeMode',
      mode: token.value as any,
      span: token.span,
    };
  }

  private parseMergeConfig(): AST.MergeConfigNode {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{"');

    let mode: any = 'primary';
    let weights: AST.WeightEntry[] | null = null;
    let topic: AST.StringLiteral | null = null;
    let timeout: AST.DurationLiteral | null = null;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const key = this.parseIdentifier();
      this.expect(TokenType.COLON, 'Expected ":"');

      switch (key.name) {
        case 'mode':
          mode = this.advance().value;
          break;
        case 'weights':
          weights = this.parseWeights();
          break;
        case 'topic':
          topic = this.parseStringLiteral();
          break;
        case 'timeout':
          timeout = this.parseDurationLiteral();
          break;
      }

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'MergeConfigNode',
      mode,
      weights,
      topic,
      timeout,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseWeights(): AST.WeightEntry[] {
    const weights: AST.WeightEntry[] = [];
    this.expect(TokenType.LBRACE, 'Expected "{"');

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const start = this.peek().span.start;
      const persona = this.parsePersonaReference();
      this.expect(TokenType.COLON, 'Expected ":"');
      const weight = this.parseNumberLiteral();

      weights.push({
        kind: 'WeightEntry',
        persona,
        weight,
        span: this.makeSpan(start, weight.span.end),
      });

      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');
    return weights;
  }

  private parseParameterList(): AST.Parameter[] {
    this.expect(TokenType.LPAREN, 'Expected "("');
    const parameters: AST.Parameter[] = [];

    if (!this.check(TokenType.RPAREN)) {
      do {
        parameters.push(this.parseParameter());
      } while (this.match(TokenType.COMMA));
    }

    this.expect(TokenType.RPAREN, 'Expected ")"');
    return parameters;
  }

  private parseParameter(): AST.Parameter {
    const start = this.peek().span.start;
    const decorators = this.parseDecorators();
    const rest = this.match(TokenType.DOT_DOT_DOT);
    const name = this.parseIdentifier();
    let optional = this.match(TokenType.QUESTION);

    let type: AST.TypeNode | null = null;
    if (this.match(TokenType.COLON)) {
      type = this.parseType();
      // `depth: Int?` — the spelling a capability shape uses for an optional
      // field (`output { note: String? }`), so a `fn` signature, which becomes
      // that shape, reads the same way (ADR-026 D1).
      if (this.match(TokenType.QUESTION)) optional = true;
    }

    let initializer: AST.Expression | null = null;
    if (this.match(TokenType.EQ)) {
      initializer = this.parseExpression();
    }

    return {
      kind: 'Parameter',
      decorators,
      rest,
      name,
      optional,
      type,
      initializer,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseOptionalTypeParameters(): AST.TypeParameter[] {
    if (!this.match(TokenType.LT)) return [];

    const params: AST.TypeParameter[] = [];

    do {
      params.push(this.parseTypeParameter());
    } while (this.match(TokenType.COMMA));

    this.expect(TokenType.GT, 'Expected ">"');
    return params;
  }

  private parseTypeParameter(): AST.TypeParameter {
    const start = this.peek().span.start;
    const name = this.parseIdentifier();

    let constraint: AST.TypeNode | null = null;
    if (this.matchKeyword('extends') || this.match(TokenType.COLON)) {
      constraint = this.parseType();
    }

    let defaultType: AST.TypeNode | null = null;
    if (this.match(TokenType.EQ)) {
      defaultType = this.parseType();
    }

    return {
      kind: 'TypeParameter',
      name,
      constraint,
      default: defaultType,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseStringLiteral(): AST.StringLiteral {
    const token = this.expect(TokenType.STRING, 'Expected string');
    return {
      kind: 'StringLiteral',
      value: token.value,
      raw: token.raw ?? `"${token.value}"`,
      span: token.span,
    };
  }

  private parseNumberLiteral(): AST.NumberLiteral {
    const token = this.expect(
      [
        TokenType.NUMBER_INT,
        TokenType.NUMBER_FLOAT,
        TokenType.NUMBER_HEX,
        TokenType.NUMBER_BINARY,
        TokenType.NUMBER_OCTAL,
      ],
      'Expected number'
    );

    let value: number;
    switch (token.type) {
      case TokenType.NUMBER_HEX:
        value = Number.parseInt(token.value.slice(2), 16);
        break;
      case TokenType.NUMBER_BINARY:
        value = Number.parseInt(token.value.slice(2), 2);
        break;
      case TokenType.NUMBER_OCTAL:
        value = Number.parseInt(token.value.slice(2), 8);
        break;
      default:
        value = Number.parseFloat(token.value);
    }

    return {
      kind: 'NumberLiteral',
      value,
      raw: token.raw ?? token.value,
      span: token.span,
    };
  }

  private parseDurationLiteral(): AST.DurationLiteral {
    const start = this.peek().span.start;
    const numberSpan = this.peek().span;
    const num = this.parseNumberLiteral();

    // The unit is mandatory. A bare number used to be read as seconds, which is
    // invisible in the source and disagrees with the runtime options of the same
    // name, where a number means milliseconds.
    const unitToken = this.peek();
    let unit: 'ms' | 's' | 'm' | 'h' | 'd' | null = null;

    if (unitToken.type === TokenType.IDENTIFIER) {
      const u = unitToken.value.toLowerCase();
      if (DURATION_UNITS.includes(u as (typeof DURATION_UNITS)[number])) {
        unit = u as 'ms' | 's' | 'm' | 'h' | 'd';
        this.advance();
      }
    }

    if (unit === null) {
      // An uppercase suffix lexes as a persona id, so say what went wrong
      // rather than leaving the author with "no unit" next to what looks like one.
      const suffix = unitToken.value.toLowerCase();
      const looksLikeUnit =
        unitToken.type === TokenType.PERSONA_ID &&
        DURATION_UNITS.includes(suffix as (typeof DURATION_UNITS)[number]);

      this.errorAt(
        looksLikeUnit
          ? `Duration unit '${unitToken.value}' must be lowercase: write ${num.value}${suffix}`
          : `Duration '${num.value}' has no unit: write ${DURATION_UNITS.map(
              (u) => `${num.value}${u}`
            ).join(', ')}`,
        this.makeSpan(numberSpan.start, this.previous().span.end)
      );
    }

    return {
      kind: 'DurationLiteral',
      value: num.value,
      unit,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseComparisonOperator(): any {
    const token = this.peek();

    switch (token.type) {
      case TokenType.EQ_EQ:
      case TokenType.BANG_EQ:
      case TokenType.LT:
      case TokenType.GT:
      case TokenType.LT_EQ:
      case TokenType.GT_EQ:
        this.advance();
        return token.value;
      default: {
        const isWordOperator =
          (token.type === TokenType.KEYWORD &&
            [
              'in',
              'is',
              'matches',
              'contains',
              'startsWith',
              'endsWith',
            ].includes(token.value)) ||
          // `matches` is not a reserved word, so it lexes as an identifier
          (token.type === TokenType.IDENTIFIER && token.value === 'matches');
        if (isWordOperator) {
          this.advance();
          return token.value;
        }
        this.error('Expected comparison operator');
        return '==';
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parseType(): AST.TypeNode {
    return this.parseUnionType();
  }

  private parseUnionType(): AST.TypeNode {
    let left = this.parseIntersectionType();

    while (this.match(TokenType.PIPE)) {
      const right = this.parseIntersectionType();
      left = {
        kind: 'UnionType',
        types: this.flattenUnion(left, right),
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private flattenUnion(
    left: AST.TypeNode,
    right: AST.TypeNode
  ): readonly AST.TypeNode[] {
    const types: AST.TypeNode[] = [];
    if (left.kind === 'UnionType') {
      types.push(...left.types);
    } else {
      types.push(left);
    }
    if (right.kind === 'UnionType') {
      types.push(...right.types);
    } else {
      types.push(right);
    }
    return types;
  }

  private parseIntersectionType(): AST.TypeNode {
    let left = this.parsePrimaryType();

    while (this.match(TokenType.AMP)) {
      const right = this.parsePrimaryType();
      left = {
        kind: 'IntersectionType',
        types: [left, right],
        span: this.makeSpan(left.span.start, right.span.end),
      };
    }

    return left;
  }

  private parsePrimaryType(): AST.TypeNode {
    const start = this.peek().span.start;

    // Parenthesized type
    if (this.match(TokenType.LPAREN)) {
      const type = this.parseType();
      this.expect(TokenType.RPAREN, 'Expected ")"');

      // Check for function type
      if (this.match(TokenType.ARROW)) {
        const returnType = this.parseType();
        return {
          kind: 'FunctionType',
          typeParameters: [],
          parameters: [], // Would need to parse parameters
          returnType,
          span: this.makeSpan(start, returnType.span.end),
        };
      }

      return {
        kind: 'ParenthesizedType',
        type,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Array type (shorthand)
    if (this.match(TokenType.LBRACKET)) {
      if (this.match(TokenType.RBRACKET)) {
        // Empty array type - error
        this.error('Array type requires element type');
      }
      const elements: AST.TypeNode[] = [];
      do {
        elements.push(this.parseType());
      } while (this.match(TokenType.COMMA));
      this.expect(TokenType.RBRACKET, 'Expected "]"');

      if (elements.length === 1) {
        return {
          kind: 'ArrayType',
          elementType: elements[0],
          span: this.makeSpan(start, this.previous().span.end),
        };
      }

      return {
        kind: 'TupleType',
        elements,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Object type
    if (this.match(TokenType.LBRACE)) {
      const members: AST.InterfaceMember[] = [];

      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        members.push(this.parseTypeObjectMember());
        // `{ a: String, b: Int }` — commas, as in `output { }`: a `fn` return
        // type and a `type` naming one are that shape (ADR-026 D1), and two
        // spellings of one shape would make the comma a trap in one of them.
        this.match(TokenType.COMMA);
      }

      this.expect(TokenType.RBRACE, 'Expected "}"');

      return {
        kind: 'ObjectType',
        members,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Keyof type
    if (this.matchKeyword('keyof')) {
      const type = this.parsePrimaryType();
      return {
        kind: 'KeyofType',
        type,
        span: this.makeSpan(start, type.span.end),
      };
    }

    // Typeof type
    if (this.matchKeyword('typeof')) {
      const expression = this.parseExpression();
      return {
        kind: 'TypeofType',
        expression,
        span: this.makeSpan(start, expression.span.end),
      };
    }

    // Infer type
    if (this.matchKeyword('infer')) {
      const typeParameter = this.parseIdentifier();
      return {
        kind: 'InferType',
        typeParameter,
        span: this.makeSpan(start, typeParameter.span.end),
      };
    }

    // Type reference
    return this.parseTypeReference();
  }

  private parseTypeReference(): AST.TypeReference {
    const start = this.peek().span.start;
    const typeName = this.parseQualifiedIdentifier();

    const typeArguments: AST.TypeNode[] = [];
    if (this.match(TokenType.LT)) {
      do {
        typeArguments.push(this.parseType());
      } while (this.match(TokenType.COMMA));
      this.expect(TokenType.GT, 'Expected ">"');
    }

    // Check for array suffix
    let result: AST.TypeNode = {
      kind: 'TypeReference',
      typeName,
      typeArguments,
      span: this.makeSpan(start, this.previous().span.end),
    };

    while (this.match(TokenType.LBRACKET)) {
      this.expect(TokenType.RBRACKET, 'Expected "]"');
      result = {
        kind: 'ArrayType',
        elementType: result,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    return result as AST.TypeReference;
  }

  private parseTypeObjectMember(): AST.InterfaceMember {
    const start = this.peek().span.start;
    const readonly = this.matchKeyword('readonly');

    // Index signature
    if (this.match(TokenType.LBRACKET)) {
      const paramName = this.parseIdentifier();
      this.expect(TokenType.COLON, 'Expected ":"');
      const paramType = this.parseType();
      this.expect(TokenType.RBRACKET, 'Expected "]"');
      this.expect(TokenType.COLON, 'Expected ":"');
      const type = this.parseType();
      this.consumeOptionalSemicolon();

      return {
        kind: 'IndexSignature',
        readonly,
        parameter: {
          kind: 'Parameter',
          decorators: [],
          rest: false,
          name: paramName,
          optional: false,
          type: paramType,
          initializer: null,
          span: this.makeSpan(paramName.span.start, paramType.span.end),
        },
        type,
        span: this.makeSpan(start, type.span.end),
      };
    }

    // Method with explicit 'fn' keyword (PCL style)
    if (this.matchKeyword('fn')) {
      const name = this.parseIdentifier();
      const typeParameters = this.parseOptionalTypeParameters();
      const parameters = this.parseParameterList();
      let returnType: AST.TypeNode = {
        kind: 'TypeReference',
        typeName: {
          kind: 'QualifiedIdentifier',
          parts: [{ kind: 'Identifier', name: 'void', span: this.peek().span }],
          span: this.peek().span,
        },
        typeArguments: [],
        span: this.peek().span,
      };

      if (this.match(TokenType.ARROW)) {
        returnType = this.parseType();
      } else if (this.match(TokenType.COLON)) {
        returnType = this.parseType();
      }

      this.consumeOptionalSemicolon();

      return {
        kind: 'MethodSignature',
        name,
        optional: false,
        typeParameters,
        parameters,
        returnType,
        span: this.makeSpan(start, returnType.span.end),
      };
    }

    const name = this.check(TokenType.STRING)
      ? this.parseStringLiteral()
      : this.parseIdentifier();

    const optional = this.match(TokenType.QUESTION);

    // Method signature
    if (this.check(TokenType.LPAREN) || this.check(TokenType.LT)) {
      const typeParameters = this.parseOptionalTypeParameters();
      const parameters = this.parseParameterList();
      let returnType: AST.TypeNode = {
        kind: 'TypeReference',
        typeName: {
          kind: 'QualifiedIdentifier',
          parts: [{ kind: 'Identifier', name: 'void', span: this.peek().span }],
          span: this.peek().span,
        },
        typeArguments: [],
        span: this.peek().span,
      };
      if (this.match(TokenType.COLON)) {
        returnType = this.parseType();
      }
      this.consumeOptionalSemicolon();

      return {
        kind: 'MethodSignature',
        name: name as AST.Identifier,
        optional,
        typeParameters,
        parameters,
        returnType,
        span: this.makeSpan(start, returnType.span.end),
      };
    }

    // Property signature
    this.expect(TokenType.COLON, 'Expected ":"');
    const type = this.parseType();
    // `note: String?` reads as `note?: String`, the shape spelling (ADR-026 D1).
    const optionalType = this.match(TokenType.QUESTION);
    this.consumeOptionalSemicolon();

    return {
      kind: 'PropertySignature',
      readonly,
      name: name as AST.Identifier | AST.StringLiteral,
      optional: optional || optionalType,
      type,
      span: this.makeSpan(start, type.span.end),
    };
  }

  /**
   * At a `{` or `[` in a property position, whether it opens a value rather
   * than a type. A type lists types (`{ id: String }`, `[String, Int]`); a
   * value lists values (`{ id: "x" }`, `["a", "b"]`). Lookahead only: nothing
   * is consumed, and the caller falls back to `parseType` when unsure.
   */
  private looksLikeStructuredValue(at: number = this.current): boolean {
    const open = this.tokens[at]?.type;
    if (open === TokenType.LBRACKET) return this.bracketHoldsValues(at);
    if (open === TokenType.LBRACE) return this.braceHoldsValues(at);
    return false;
  }

  private bracketHoldsValues(at: number): boolean {
    const next = this.tokens[at + 1];
    if (!next) return false;
    // `[]` is an empty list; an empty tuple type says nothing.
    if (next.type === TokenType.RBRACKET) return true;
    // A nested opener is decided on its own contents.
    if (next.type === TokenType.LBRACE || next.type === TokenType.LBRACKET) {
      return this.looksLikeStructuredValue(at + 1);
    }
    return VALUE_START_TOKENS.has(next.type);
  }

  private braceHoldsValues(at: number): boolean {
    const first = this.tokens[at + 1];
    if (!first) return false;
    // `{}` is an empty object; an empty object type says nothing.
    if (first.type === TokenType.RBRACE) return true;
    // A quoted key is a value: object types take bare identifiers.
    if (first.type === TokenType.STRING) return true;

    const separator = this.tokens[at + 2];
    if (!separator) return false;
    // `{ a, b }` is shorthand, only meaningful in a value.
    if (separator.type === TokenType.COMMA) return true;
    if (separator.type !== TokenType.COLON) return false;

    const after = this.tokens[at + 3];
    if (!after) return false;
    if (after.type === TokenType.RBRACE) return false;
    if (after.type === TokenType.LBRACE || after.type === TokenType.LBRACKET) {
      return this.looksLikeStructuredValue(at + 3);
    }
    return !this.isTypeStartToken(after);
  }

  private isTypeStart(): boolean {
    return this.isTypeStartToken(this.peek());
  }

  private isTypeStartToken(token: Token): boolean {
    // Type keywords
    if (token.type === TokenType.KEYWORD) {
      return [
        'String',
        'Int',
        'Float',
        'Bool',
        'Void',
        'Never',
        'Any',
        'Unknown',
        'Array',
        'Map',
        'Set',
        'Tuple',
        'Option',
        'Result',
        'keyof',
        'typeof',
        'infer',
        'string',
        'number',
        'boolean',
        'any',
        'void',
        'object',
        'null',
        'undefined',
        'symbol',
        'bigint',
      ].includes(token.value);
    }

    // Type identifier (starts with uppercase)
    if (
      token.type === TokenType.IDENTIFIER ||
      token.type === TokenType.PERSONA_ID
    ) {
      return /^[A-Z]/.test(token.value);
    }

    // Object type or tuple type
    if (token.type === TokenType.LBRACE || token.type === TokenType.LBRACKET) {
      return true;
    }

    // Parenthesized type
    if (token.type === TokenType.LPAREN) {
      return true;
    }

    return false;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Pattern Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parsePattern(): AST.Pattern {
    const start = this.peek().span.start;

    // Wildcard
    if (this.peek().value === '_') {
      this.advance();
      return {
        kind: 'WildcardPattern',
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Literal
    if (
      this.check(TokenType.STRING) ||
      this.check(TokenType.NUMBER_INT) ||
      this.check(TokenType.NUMBER_FLOAT) ||
      this.check(TokenType.BOOLEAN) ||
      this.check(TokenType.NULL)
    ) {
      const literal = this.parsePrimary() as AST.Literal;
      return {
        kind: 'LiteralPattern',
        literal,
        span: literal.span,
      };
    }

    // Array pattern
    if (this.match(TokenType.LBRACKET)) {
      const elements: (AST.Pattern | null)[] = [];
      let rest: AST.Identifier | null = null;

      while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
        if (this.match(TokenType.DOT_DOT_DOT)) {
          rest = this.parseIdentifier();
          break;
        }
        elements.push(this.parsePattern());
        if (!this.check(TokenType.RBRACKET)) {
          this.match(TokenType.COMMA);
        }
      }

      this.expect(TokenType.RBRACKET, 'Expected "]"');

      return {
        kind: 'ArrayPattern',
        elements,
        rest,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Object pattern
    if (this.match(TokenType.LBRACE)) {
      const properties: AST.PatternProperty[] = [];
      let rest: AST.Identifier | null = null;

      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        if (this.match(TokenType.DOT_DOT_DOT)) {
          rest = this.parseIdentifier();
          break;
        }

        const key = this.parseIdentifier();
        let value: AST.Pattern | null = null;
        let shorthand = true;

        if (this.match(TokenType.COLON)) {
          value = this.parsePattern();
          shorthand = false;
        }

        properties.push({
          kind: 'PatternProperty',
          key,
          value,
          shorthand,
          span: this.makeSpan(key.span.start, (value ?? key).span.end),
        });

        if (!this.check(TokenType.RBRACE)) {
          this.match(TokenType.COMMA);
        }
      }

      this.expect(TokenType.RBRACE, 'Expected "}"');

      return {
        kind: 'ObjectPattern',
        properties,
        rest,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Identifier pattern
    const name = this.parseIdentifier();
    return {
      kind: 'IdentifierPattern',
      name,
      span: name.span,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Statement Parsing (continued)
  // ─────────────────────────────────────────────────────────────────────────────

  private parseBlockStatement(): AST.BlockStatement {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{"');

    const statements: AST.Statement[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const stmt = this.parseStatement();
      if (stmt) statements.push(stmt);
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'BlockStatement',
      statements,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseIfStatement(): AST.IfStatement {
    const start = this.peek().span.start;
    this.expectKeyword('if');

    const test = this.parseExpression();
    const consequent = this.parseBlockStatement();

    let alternate: AST.IfStatement | AST.BlockStatement | null = null;
    if (this.matchKeyword('else')) {
      if (this.checkKeyword('if')) {
        alternate = this.parseIfStatement();
      } else {
        alternate = this.parseBlockStatement();
      }
    }

    return {
      kind: 'IfStatement',
      test,
      consequent,
      alternate,
      span: this.makeSpan(start, (alternate ?? consequent).span.end),
    };
  }

  private parseMatchStatement(): AST.MatchStatement {
    const expr = this.parseMatchExpression();
    return {
      kind: 'MatchStatement',
      discriminant: expr.discriminant,
      cases: expr.cases,
      span: expr.span,
    };
  }

  private parseForStatement(): AST.Statement {
    const start = this.peek().span.start;
    this.expectKeyword('for');

    // For-in or for-of
    if (!this.check(TokenType.LPAREN)) {
      const left = this.parseIdentifier();

      if (this.matchKeyword('in')) {
        const right = this.parseExpression();
        const body = this.parseBlockStatement();
        return {
          kind: 'ForInStatement',
          left,
          right,
          body,
          span: this.makeSpan(start, body.span.end),
        };
      }

      // `of` is not a lexer keyword, so it is matched by spelling: with
      // `matchKeyword` this branch was unreachable and `for x of xs` got
      // `Expected "("` instead of the refusal ADR-025 D2 gives it.
      if (this.peek().value === 'of' && isIdentifier(this.peek())) {
        this.advance();
        const right = this.parseExpression();
        const body = this.parseBlockStatement();
        return {
          kind: 'ForOfStatement',
          left,
          right,
          body,
          span: this.makeSpan(start, body.span.end),
        };
      }
    }

    // C-style for
    this.expect(TokenType.LPAREN, 'Expected "("');

    let init: AST.VariableDeclaration | AST.Expression | null = null;
    if (!this.check(TokenType.SEMICOLON)) {
      if (
        this.checkKeyword('let') ||
        this.checkKeyword('const') ||
        this.checkKeyword('var')
      ) {
        init = this.parseVariableDeclaration([]);
      } else {
        init = this.parseExpression();
      }
    }
    // A variable declaration consumes its own `;`, which here is the
    // separator: expecting a second one made `for (let i = 0; …)` a parse
    // error instead of the refusal it receives (ADR-025 D2).
    const separatorConsumed =
      init?.kind === 'VariableDeclaration' &&
      this.previous().type === TokenType.SEMICOLON;
    if (!separatorConsumed) {
      this.expect(TokenType.SEMICOLON, 'Expected ";"');
    }

    let test: AST.Expression | null = null;
    if (!this.check(TokenType.SEMICOLON)) {
      test = this.parseExpression();
    }
    this.expect(TokenType.SEMICOLON, 'Expected ";"');

    let update: AST.Expression | null = null;
    if (!this.check(TokenType.RPAREN)) {
      update = this.parseExpression();
    }
    this.expect(TokenType.RPAREN, 'Expected ")"');

    const body = this.parseBlockStatement();

    return {
      kind: 'ForStatement',
      init,
      test,
      update,
      body,
      span: this.makeSpan(start, body.span.end),
    };
  }

  private parseWhileStatement(): AST.WhileStatement {
    const start = this.peek().span.start;
    this.expectKeyword('while');

    const test = this.parseExpression();
    const body = this.parseBlockStatement();

    return {
      kind: 'WhileStatement',
      test,
      body,
      span: this.makeSpan(start, body.span.end),
    };
  }

  private parseLoopStatement(): AST.LoopStatement {
    const start = this.peek().span.start;
    this.expectKeyword('loop');

    let label: AST.Identifier | null = null;
    // `isIdentifier`, not `check(IDENTIFIER)`: the lexer classifies an
    // all-uppercase word as PERSONA_ID, so the narrower test dropped the
    // name and the author was blamed for what followed — `break OUTER` got
    // "Unknown identifier: OUTER" instead of the refusal the analyzer
    // means to give, and `loop OUTER {` got `Expected "{"` for a brace it
    // had written. The guard must match `parseIdentifier`.
    if (isIdentifier(this.peek())) {
      label = this.parseIdentifier();
    }

    const body = this.parseBlockStatement();

    return {
      kind: 'LoopStatement',
      label,
      body,
      span: this.makeSpan(start, body.span.end),
    };
  }

  private parseTryStatement(): AST.TryStatement {
    const start = this.peek().span.start;
    this.expectKeyword('try');

    const block = this.parseBlockStatement();
    const handlers: AST.CatchClause[] = [];

    while (this.matchKeyword('catch')) {
      const catchStart = this.previous().span.start;

      let param: AST.Identifier | AST.Pattern | null = null;
      let type: AST.TypeNode | null = null;

      if (this.match(TokenType.LPAREN)) {
        param = this.parseIdentifier();
        if (this.match(TokenType.COLON)) {
          type = this.parseType();
        }
        this.expect(TokenType.RPAREN, 'Expected ")"');
      }

      const catchBody = this.parseBlockStatement();

      handlers.push({
        kind: 'CatchClause',
        param,
        type,
        body: catchBody,
        span: this.makeSpan(catchStart, catchBody.span.end),
      });
    }

    let finalizer: AST.BlockStatement | null = null;
    if (this.matchKeyword('finally')) {
      finalizer = this.parseBlockStatement();
    }

    return {
      kind: 'TryStatement',
      block,
      handlers,
      finalizer,
      span: this.makeSpan(
        start,
        (finalizer ?? handlers.at(-1)?.body ?? block).span.end
      ),
    };
  }

  private parseReturnStatement(): AST.ReturnStatement {
    const start = this.peek().span.start;
    this.expectKeyword('return');

    let argument: AST.Expression | null = null;
    if (
      !this.check(TokenType.SEMICOLON) &&
      !this.check(TokenType.RBRACE) &&
      !this.isAtEnd()
    ) {
      argument = this.parseExpression();
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'ReturnStatement',
      argument,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseBreakStatement(): AST.BreakStatement {
    const start = this.peek().span.start;
    this.expectKeyword('break');

    let label: AST.Identifier | null = null;
    // `isIdentifier`, not `check(IDENTIFIER)`: the lexer classifies an
    // all-uppercase word as PERSONA_ID, so the narrower test dropped the
    // name and the author was blamed for what followed — `break OUTER` got
    // "Unknown identifier: OUTER" instead of the refusal the analyzer
    // means to give, and `loop OUTER {` got `Expected "{"` for a brace it
    // had written. The guard must match `parseIdentifier`.
    if (isIdentifier(this.peek())) {
      label = this.parseIdentifier();
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'BreakStatement',
      label,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseContinueStatement(): AST.ContinueStatement {
    const start = this.peek().span.start;
    this.expectKeyword('continue');

    let label: AST.Identifier | null = null;
    // `isIdentifier`, not `check(IDENTIFIER)`: the lexer classifies an
    // all-uppercase word as PERSONA_ID, so the narrower test dropped the
    // name and the author was blamed for what followed — `break OUTER` got
    // "Unknown identifier: OUTER" instead of the refusal the analyzer
    // means to give, and `loop OUTER {` got `Expected "{"` for a brace it
    // had written. The guard must match `parseIdentifier`.
    if (isIdentifier(this.peek())) {
      label = this.parseIdentifier();
    }

    this.consumeOptionalSemicolon();

    return {
      kind: 'ContinueStatement',
      label,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseThrowStatement(): AST.ThrowStatement {
    const start = this.peek().span.start;
    this.expectKeyword('throw');

    const argument = this.parseExpression();
    this.consumeOptionalSemicolon();

    return {
      kind: 'ThrowStatement',
      argument,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseVariableDeclaration(
    decorators: AST.Decorator[]
  ): AST.VariableDeclaration {
    const start = this.peek().span.start;
    const kind = this.advance().value as 'let' | 'const' | 'var';

    const declarations: AST.VariableDeclarator[] = [];

    do {
      const declStart = this.peek().span.start;
      const id =
        this.check(TokenType.LBRACE) || this.check(TokenType.LBRACKET)
          ? this.parsePattern()
          : this.parseIdentifier();

      let type: AST.TypeNode | null = null;
      if (this.match(TokenType.COLON)) {
        type = this.parseType();
      }

      let init: AST.Expression | null = null;
      if (this.match(TokenType.EQ)) {
        init = this.parseExpression();
      }

      declarations.push({
        kind: 'VariableDeclarator',
        id,
        type,
        init,
        span: this.makeSpan(declStart, this.previous().span.end),
      });
    } while (this.match(TokenType.COMMA));

    this.consumeOptionalSemicolon();

    return {
      kind: 'VariableDeclaration',
      declarationKind: kind,
      declarations,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseExpressionStatement(): AST.ExpressionStatement {
    const start = this.peek().span.start;
    const expression = this.parseExpression();
    this.consumeOptionalSemicolon();

    return {
      kind: 'ExpressionStatement',
      expression,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * A command (ADR-007). The body is parsed by `@pcl/commands/parse`, so this
   * 4700-line grammar file does not grow a second language inside itself.
   *
   * What this replaces mattered: the previous implementation consumed the
   * prefix, threw away everything the user typed and returned a `HelpCommand`.
   * Fifteen families looked supported and none was.
   */
  private parseCommandStatement(): AST.CommandStatement {
    const start = this.peek().span.start;
    const prefix = this.check(TokenType.AT) ? '@' : '/';

    if (prefix === '@') {
      this.advance();
      // `@persona clear` — the family word after `@` is part of the prefix.
      if (this.check(TokenType.KEYWORD) && this.peek().value === 'persona') {
        this.advance();
      }
    } else if (this.check(TokenType.COMMAND_PREFIX)) {
      this.advance();
    }

    const result = parseCommandBody(this.tokens, this.current);
    this.current = result.next;
    for (const error of result.errors) this.errors.push(error);

    const span = this.makeSpan(start, this.previous().span.end);

    return {
      kind: 'CommandStatement',
      prefix: prefix as '/' | '@',
      // A body that did not parse is reported above; `help` stands in so the
      // AST stays well-formed for a caller collecting several diagnostics.
      command: result.body ?? { kind: 'HelpCommand', topic: null, span },
      span,
    };
  }

  // Stub implementations for remaining declarations
  private parseTypeDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.TypeDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('type');
    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();
    this.expect(TokenType.EQ, 'Expected "="');
    const type = this.parseType();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TypeDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      type,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseInterfaceDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.InterfaceDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('interface');
    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();

    const extendsClause: AST.TypeReference[] = [];
    if (this.matchKeyword('extends')) {
      do {
        extendsClause.push(this.parseTypeReference());
      } while (this.match(TokenType.COMMA));
    }

    this.expect(TokenType.LBRACE, 'Expected "{"');
    const members: AST.InterfaceMember[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      // `verify { secrets, citations }`: the contract names an implementing
      // persona must bind (ADR-010 D6). Bare names — an interface that named a
      // verifier would be choosing the check for its implementors, which is
      // inheritance under another name.
      if (this.checkContextual('verify', TokenType.LBRACE)) {
        members.push(this.parseInterfaceContractDeclaration());
        continue;
      }
      members.push(this.parseTypeObjectMember());
    }
    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'InterfaceDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      extends: extendsClause,
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `verify { secrets, citations }` inside an interface body (ADR-010 D6).
   *
   * Duplicate names are kept as written: the semantic analyzer reports them,
   * where every other duplicate in this language is reported, with a code and a
   * span. A parser that silently de-duplicated would hide a typo.
   */
  private parseInterfaceContractDeclaration(): AST.InterfaceContractDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `verify`
    this.expect(TokenType.LBRACE, 'Expected "{" after "verify"');

    const contracts: AST.Identifier[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.check(TokenType.COLON)) {
        this.error(
          'An interface requires a contract by name, without a verifier, e.g. ' +
            'verify { secrets }. The implementing persona chooses which ' +
            'verifier decides it (ADR-010 D6)'
        );
      }
      contracts.push(this.parseIdentifier());
      if (!this.match(TokenType.COMMA)) {
        this.consumeOptionalSemicolon();
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the verify block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'InterfaceContractDeclaration',
      contracts,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseEnumDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.EnumDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('enum');
    const id = this.parseIdentifier();

    this.expect(TokenType.LBRACE, 'Expected "{"');
    const members: AST.EnumMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const memberStart = this.peek().span.start;
      const name = this.parseIdentifier();
      let initializer: AST.Expression | null = null;
      if (this.match(TokenType.EQ)) {
        initializer = this.parseExpression();
      }
      members.push({
        kind: 'EnumMember',
        name,
        initializer,
        span: this.makeSpan(memberStart, this.previous().span.end),
      });
      this.match(TokenType.COMMA);
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'EnumDeclaration',
      decorators,
      modifiers,
      id,
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseFunctionDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[],
    isAsync: boolean
  ): AST.FunctionDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('fn');
    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();
    const parameters = this.parseParameterList();

    let returnType: AST.TypeNode | null = null;
    if (this.match(TokenType.ARROW)) {
      returnType = this.parseType();
    }

    let body: AST.BlockStatement | null = null;
    if (this.check(TokenType.LBRACE)) {
      body = this.parseBlockStatement();
    } else {
      this.consumeOptionalSemicolon();
    }

    return {
      kind: 'FunctionDeclaration',
      decorators,
      modifiers,
      async: isAsync || modifiers.some((m) => m.type === 'async'),
      id,
      typeParameters,
      parameters,
      returnType,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseSkillDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.SkillDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('skill');
    const id = this.parseIdentifier();
    const typeParameters = this.parseOptionalTypeParameters();

    this.expect(TokenType.LBRACE, 'Expected "{"');
    const members: AST.SkillMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.isImperativeMemberStart()) {
        members.push(this.parseImperativeMember([]));
      } else if (this.checkContextual('items', TokenType.COLON)) {
        const itemsStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        this.expect(TokenType.LBRACKET, 'Expected "["');
        const items: AST.StringLiteral[] = [];
        while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
          items.push(this.parseStringLiteral());
          this.match(TokenType.COMMA);
        }
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillItemsDeclaration',
          items,
          span: this.makeSpan(itemsStart, this.previous().span.end),
        });
      } else if (this.checkContextual('category', TokenType.COLON)) {
        const catStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        const category = this.parseStringLiteral();
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillCategoryDeclaration',
          category,
          span: this.makeSpan(catStart, this.previous().span.end),
        });
      } else if (this.checkKeyword('constraints')) {
        // The persona's own parser: a skill's constraints are a persona's
        // constraints, including the `"…" -> contract` arrow (ADR-009 D3).
        members.push(this.parseConstraintBlock());
      } else if (this.checkContextual('verify', TokenType.LBRACE)) {
        members.push(this.parsePersonaVerifyDeclaration());
      } else if (this.checkContextual('instructions', TokenType.COLON)) {
        const instrStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        const instructions = this.parseStringLiteral();
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillInstructionsDeclaration',
          instructions,
          span: this.makeSpan(instrStart, this.previous().span.end),
        });
      } else if (this.checkContextual('examples', TokenType.COLON)) {
        const exStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        this.expect(TokenType.LBRACKET, 'Expected "["');
        const examples: AST.SkillExample[] = [];
        while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
          // Parse { description: "...", code: "..." }
          const objStart = this.peek().span.start;
          this.expect(TokenType.LBRACE, 'Expected "{"');

          // Parse description property
          const descId = this.parseIdentifier();
          if (descId.name !== 'description') {
            this.error(`Expected 'description' property, got '${descId.name}'`);
          }
          this.expect(TokenType.COLON, 'Expected ":"');
          const description = this.parseStringLiteral();
          this.match(TokenType.COMMA);

          // Parse code property
          const codeId = this.parseIdentifier();
          if (codeId.name !== 'code') {
            this.error(`Expected 'code' property, got '${codeId.name}'`);
          }
          this.expect(TokenType.COLON, 'Expected ":"');
          const code = this.parseStringLiteral();
          this.match(TokenType.COMMA);

          this.expect(TokenType.RBRACE, 'Expected "}"');

          examples.push({
            kind: 'SkillExample',
            description,
            code,
            span: this.makeSpan(objStart, this.previous().span.end),
          });

          this.match(TokenType.COMMA);
        }
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillExamplesDeclaration',
          examples,
          span: this.makeSpan(exStart, this.previous().span.end),
        });
      } else if (this.checkContextual('tools', TokenType.COLON)) {
        const toolsStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        this.expect(TokenType.LBRACKET, 'Expected "["');
        const tools: AST.StringLiteral[] = [];
        while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
          tools.push(this.parseStringLiteral());
          this.match(TokenType.COMMA);
        }
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillToolsDeclaration',
          tools,
          span: this.makeSpan(toolsStart, this.previous().span.end),
        });
      } else if (this.checkContextual('dependencies', TokenType.COLON)) {
        const depsStart = this.peek().span.start;
        this.advance();
        this.expect(TokenType.COLON, 'Expected ":"');
        this.expect(TokenType.LBRACKET, 'Expected "["');
        const dependencies: AST.StringLiteral[] = [];
        while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
          dependencies.push(this.parseStringLiteral());
          this.match(TokenType.COMMA);
        }
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        this.consumeOptionalSemicolon();
        members.push({
          kind: 'SkillDependenciesDeclaration',
          dependencies,
          span: this.makeSpan(depsStart, this.previous().span.end),
        });
      } else {
        members.push(this.parsePropertyDeclaration([], []));
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'SkillDeclaration',
      decorators,
      modifiers,
      id,
      typeParameters,
      body: {
        kind: 'SkillBody',
        members,
        span: this.makeSpan(start, this.previous().span.end),
      },
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseImportDeclaration(): AST.ImportDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('import');

    const specifiers: AST.ImportSpecifier[] = [];

    // Default import
    if (this.check(TokenType.IDENTIFIER)) {
      const local = this.parseIdentifier();
      specifiers.push({
        kind: 'ImportDefaultSpecifier',
        local,
        span: local.span,
      });

      if (this.match(TokenType.COMMA)) {
        // Continue with named imports
      } else {
        this.expectKeyword('from');
        const source = this.parseStringLiteral();
        this.consumeOptionalSemicolon();
        return {
          kind: 'ImportDeclaration',
          specifiers,
          source,
          span: this.makeSpan(start, this.previous().span.end),
        };
      }
    }

    // Namespace import
    if (this.match(TokenType.STAR)) {
      this.expectKeyword('as');
      const local = this.parseIdentifier();
      specifiers.push({
        kind: 'ImportNamespaceSpecifier',
        local,
        span: this.makeSpan(start, local.span.end),
      });
    }

    // Named imports
    if (this.match(TokenType.LBRACE)) {
      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        const typeOnly = this.matchKeyword('type');
        const imported = this.parseIdentifier();
        let local = imported;

        if (this.matchKeyword('as')) {
          local = this.parseIdentifier();
        }

        specifiers.push({
          kind: 'ImportNamedSpecifier',
          imported,
          local,
          typeOnly,
          span: this.makeSpan(imported.span.start, local.span.end),
        });

        if (!this.check(TokenType.RBRACE)) {
          this.match(TokenType.COMMA);
        }
      }
      this.expect(TokenType.RBRACE, 'Expected "}"');
    }

    this.expectKeyword('from');
    const source = this.parseStringLiteral();
    this.consumeOptionalSemicolon();

    return {
      kind: 'ImportDeclaration',
      specifiers,
      source,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseExportDeclaration(): AST.ExportDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('export');

    // Default export
    if (this.matchKeyword('default')) {
      const declaration = this.parseStatement();
      return {
        kind: 'ExportDeclaration',
        declaration,
        specifiers: [],
        source: null,
        default: true,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Re-export all
    if (this.match(TokenType.STAR)) {
      const specifiers: AST.ExportSpecifier[] = [];

      if (this.matchKeyword('as')) {
        const exported = this.parseIdentifier();
        specifiers.push({
          kind: 'ExportSpecifier',
          local: exported,
          exported,
          span: exported.span,
        });
      }

      this.expectKeyword('from');
      const source = this.parseStringLiteral();
      this.consumeOptionalSemicolon();

      return {
        kind: 'ExportDeclaration',
        declaration: null,
        specifiers,
        source,
        default: false,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Named exports
    if (this.match(TokenType.LBRACE)) {
      const specifiers: AST.ExportSpecifier[] = [];

      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        const local = this.parseIdentifier();
        let exported = local;

        if (this.matchKeyword('as')) {
          exported = this.parseIdentifier();
        }

        specifiers.push({
          kind: 'ExportSpecifier',
          local,
          exported,
          span: this.makeSpan(local.span.start, exported.span.end),
        });

        if (!this.check(TokenType.RBRACE)) {
          this.match(TokenType.COMMA);
        }
      }
      this.expect(TokenType.RBRACE, 'Expected "}"');

      let source: AST.StringLiteral | null = null;
      if (this.matchKeyword('from')) {
        source = this.parseStringLiteral();
      }

      this.consumeOptionalSemicolon();

      return {
        kind: 'ExportDeclaration',
        declaration: null,
        specifiers,
        source,
        default: false,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Export declaration
    const declaration = this.parseStatement();
    return {
      kind: 'ExportDeclaration',
      declaration,
      specifiers: [],
      source: null,
      default: false,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseModuleDeclaration(): AST.ModuleDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('module');
    const id = this.parseQualifiedIdentifier();

    this.expect(TokenType.LBRACE, 'Expected "{"');
    const body: AST.Statement[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const stmt = this.parseStatement();
      if (stmt) body.push(stmt);
    }
    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'ModuleDeclaration',
      id,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Token Helpers
  // ─────────────────────────────────────────────────────────────────────────────

  private isAtEnd(): boolean {
    return this.peek().type === TokenType.EOF;
  }

  private peek(): Token {
    return this.tokens[this.current];
  }

  private peekNext(): Token | undefined {
    return this.tokens[this.current + 1];
  }

  /** The token `offset` places ahead, for a disambiguation one is not enough for. */
  private peekAhead(offset: number): Token | undefined {
    return this.tokens[this.current + offset];
  }

  private previous(): Token {
    return this.tokens[this.current - 1];
  }

  private advance(): Token {
    if (!this.isAtEnd()) this.current++;
    return this.previous();
  }

  private check(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private checkKeyword(keyword: string): boolean {
    const token = this.peek();
    return token.type === TokenType.KEYWORD && token.value === keyword;
  }

  /**
   * True when the current token is the identifier `word` and the next token
   * has type `next`: recognizes contextual keywords without reserving them.
   */
  private checkContextual(word: string, next: TokenType): boolean {
    const token = this.peek();
    return (
      token.type === TokenType.IDENTIFIER &&
      token.value === word &&
      this.peekNext()?.type === next
    );
  }

  private match(...types: TokenType[]): boolean {
    for (const type of types) {
      if (this.check(type)) {
        this.advance();
        return true;
      }
    }
    return false;
  }

  private matchKeyword(keyword: string): boolean {
    if (this.checkKeyword(keyword)) {
      this.advance();
      return true;
    }
    return false;
  }

  private expect(type: TokenType | TokenType[], message: string): Token {
    const types = Array.isArray(type) ? type : [type];
    for (const t of types) {
      if (this.check(t)) {
        return this.advance();
      }
    }
    this.error(message);
    return this.peek(); // Unreachable
  }

  private expectKeyword(keyword: string): Token {
    if (this.checkKeyword(keyword)) {
      return this.advance();
    }
    this.error(`Expected "${keyword}"`);
    return this.peek(); // Unreachable
  }

  private consumeOptionalSemicolon(): void {
    this.match(TokenType.SEMICOLON);
  }

  private skipParameters(): void {
    // Skip parameters without creating AST nodes
    while (!this.check(TokenType.RPAREN) && !this.isAtEnd()) {
      if (
        this.check(TokenType.LPAREN) ||
        this.check(TokenType.LBRACKET) ||
        this.check(TokenType.LBRACE)
      ) {
        this.skipNested();
      } else {
        this.advance();
      }
    }
  }

  private skipNested(): void {
    const open = this.advance();
    let depth = 1;
    const closeType =
      open.type === TokenType.LPAREN
        ? TokenType.RPAREN
        : open.type === TokenType.LBRACKET
          ? TokenType.RBRACKET
          : TokenType.RBRACE;
    const openType = open.type;

    while (depth > 0 && !this.isAtEnd()) {
      if (this.check(openType)) depth++;
      if (this.check(closeType)) depth--;
      this.advance();
    }
  }

  private position(): Position {
    const token = this.peek();
    return token.span.start;
  }

  private makeSpan(start: Position, end: Position): Span {
    return {
      start,
      end,
      source: this.source,
    };
  }

  private makeComment(token: Token): AST.Comment {
    return {
      kind: 'Comment',
      type:
        token.type === TokenType.COMMENT_LINE
          ? 'line'
          : token.type === TokenType.COMMENT_DOC
            ? 'doc'
            : 'block',
      value: token.value,
      span: token.span,
    };
  }

  private error(message: string): never {
    const token = this.peek();
    // Distinguished, because the fix differs: a wrong token is edited where it
    // is, a truncated file is finished. Both used to report E_PARSE_003.
    const error = createError(
      this.isAtEnd()
        ? ErrorCode.PARSE_UNEXPECTED_EOF
        : ErrorCode.PARSE_UNEXPECTED_TOKEN,
      `${message} at ${token.span.start.line}:${token.span.start.column}`,
      { span: token.span, details: { found: token.value } }
    );
    this.errors.push(error);
    throw error;
  }

  /** Like `error`, but reports the given span instead of the current token. */
  private errorAt(message: string, span: Span): never {
    const error = createError(
      ErrorCode.PARSE_UNEXPECTED_TOKEN,
      `${message} at ${span.start.line}:${span.start.column}`,
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  private synchronize(): void {
    this.advance();

    while (!this.isAtEnd()) {
      // Synchronize at statement boundaries
      if (this.previous().type === TokenType.SEMICOLON) return;
      if (this.previous().type === TokenType.RBRACE) return;

      // Synchronize at declaration keywords
      if (this.check(TokenType.KEYWORD)) {
        const keyword = this.peek().value;
        if (
          [
            'persona',
            'team',
            'workflow',
            'type',
            'interface',
            'enum',
            'fn',
            'let',
            'const',
            'var',
            'import',
            'export',
            'if',
            'for',
            'while',
            'try',
            'return',
          ].includes(keyword)
        ) {
          return;
        }
      }

      this.advance();
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Parse PCL source code into an AST
 */
export function parse(
  source: string,
  options?: ParserOptions
): Result<ParseResult, PCLError[]> {
  const parser = new Parser(source, options);
  return parser.parse();
}

/**
 * Parse and return just the program AST
 */
export function parseProgram(
  source: string,
  options?: ParserOptions
): Result<AST.Program, PCLError[]> {
  const result = parse(source, options);
  if (!result.ok) return result;
  return Ok(result.value.program);
}

/**
 * Parse a single expression
 */
export function parseExpression(
  source: string,
  options?: ParserOptions
): Result<AST.Expression, PCLError[]> {
  const parser = new Parser(`(${source})`, options);
  const result = parser.parse();
  if (!result.ok) {
    return result as any;
  }

  // Check if we have statements
  if (
    !result.value.program.statements ||
    result.value.program.statements.length === 0
  ) {
    if (result.value.errors && result.value.errors.length > 0) {
      return Err(result.value.errors);
    }
    // Empty input?
    return Err([
      createError(ErrorCode.PARSE_INVALID_SYNTAX, 'Empty expression', {}),
    ]);
  }

  const stmt = result.value.program.statements[0];
  if (stmt?.kind === 'ExpressionStatement') {
    const expr = stmt.expression;
    if (expr.kind === 'ParenthesizedExpression') {
      return Ok(expr.expression);
    }
    return Ok(expr);
  }

  return Err([
    createError(
      ErrorCode.PARSE_INVALID_SYNTAX,
      `Expected expression, got ${stmt?.kind}`,
      {}
    ),
  ]);
}

/**
 * Parse a workflow step expression on its own, e.g. `Auditor -> Critic`.
 *
 * The command language needs it for `/persona workflow A -> B`: an inline
 * pipeline is the same grammar as a declared one, and re-implementing the
 * operators in the command parser is how two dialects of `->` start existing.
 * The expression is wrapped in a workflow so the real parser reads it.
 */
export function parseWorkflowSteps(
  source: string,
  options?: ParserOptions
): Result<AST.WorkflowExpression, PCLError[]> {
  const parser = new Parser(
    `workflow __inline {\n  steps: ${source}\n}`,
    options
  );
  const result = parser.parse();
  if (!result.ok) return result;
  if (result.value.errors.length > 0) return Err([...result.value.errors]);

  const stmt = result.value.program.statements[0];
  if (stmt?.kind === 'WorkflowDeclaration') {
    for (const member of stmt.body.members) {
      if (member.kind === 'WorkflowStepsDeclaration') return Ok(member.steps);
    }
  }

  return Err([
    createError(
      ErrorCode.PARSE_INVALID_SYNTAX,
      'Expected a workflow step expression',
      {}
    ),
  ]);
}

/**
 * Parse a type annotation
 */
export function parseType(
  source: string,
  options?: ParserOptions
): Result<AST.TypeNode, PCLError[]> {
  // Wrap in a type alias to parse
  const parser = new Parser(`type T = ${source}`, options);
  const result = parser.parse();
  if (!result.ok) return result;

  const stmt = result.value.program.statements[0];
  if (stmt?.kind === 'TypeDeclaration') {
    return Ok(stmt.type);
  }

  return Err([
    createError(ErrorCode.PARSE_INVALID_SYNTAX, 'Expected type', {}),
  ]);
}
