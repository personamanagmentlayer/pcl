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
import { isSkillReferenceText } from '../ast';
import { ACCESS_PREDICATES } from '../access/vocabulary';
import { parseCommandBody } from '../commands/parse';
import {
  Lexer,
  Token,
  TokenType,
  getOperatorPrecedence,
  isAssignmentOperator,
  isBinaryOperator,
  isIdentifier,
} from '../lexer';
import type {
  ComparisonOp,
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
  HOOK_TYPES,
  Ok,
  PCLError as createError,
  RISK_SPELLINGS,
  SLOT_LIMITS,
  isSkillName,
} from '../types';
import {
  constFormRefusal,
  paramFormRefusal,
  slotFormRefusal,
  decoratorRefusal,
  nestedPersonaRefusal,
  personaLiteralRefusal,
  qualifiedModuleRefusal,
  skillReferenceRefusal,
  skillReferenceTextRefusal,
  skillBareNameRefusal,
  type RefusedForm,
} from '../compose/refused-forms';
import {
  imperativeRefusalText,
  orphanControlRefusal,
} from '../semantic/imperative-surface';

/**
 * What is left of a compound token once its leading `>` has closed a type
 * argument list (see `expectClosingAngle`).
 */
/**
 * The pieces a bare `skills: [ … ]` item may be spelled with (ADR-081 D1):
 * identifiers, keywords, integers and hyphens — and `true`/`null`, which the
 * lexer types apart, so `null-safety` reads as the name it is. The source
 * text they cover is what is judged, never the concatenated token values.
 */
const NAME_PIECES: ReadonlySet<TokenType> = new Set([
  TokenType.IDENTIFIER,
  TokenType.KEYWORD,
  TokenType.NUMBER_INT,
  TokenType.MINUS,
  TokenType.BOOLEAN,
  TokenType.NULL,
]);

/**
 * What a bare item is read up to, to refuse it whole with its own
 * correction — a capitalised name, a doubled hyphen, a decimal — rather than
 * stop at its first odd token with an "unexpected token".
 */
const BARE_SKILL_PIECES: ReadonlySet<TokenType> = new Set([
  ...NAME_PIECES,
  TokenType.PERSONA_ID,
  TokenType.MINUS_MINUS,
  TokenType.NUMBER_FLOAT,
  TokenType.NUMBER_HEX,
  TokenType.NUMBER_BINARY,
  TokenType.NUMBER_OCTAL,
]);

const ANGLE_REMAINDER: ReadonlyMap<TokenType, TokenType> = new Map([
  [TokenType.GT_GT, TokenType.GT],
  [TokenType.GT_GT_GT, TokenType.GT_GT],
  [TokenType.GT_EQ, TokenType.EQ],
  [TokenType.GT_GT_EQ, TokenType.GT_EQ],
]);

/**
 * `E.Member` or `M::E.Member`: the only spelling of a parameter's default
 * (ADR-043 D1). Which enum it names is the analyzer's to decide.
 */
function isMemberReference(expression: AST.Expression): boolean {
  return (
    expression.kind === 'MemberExpression' &&
    !expression.optional &&
    (expression.object.kind === 'Identifier' ||
      expression.object.kind === 'QualifiedIdentifier')
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARSER OPTIONS
// ═══════════════════════════════════════════════════════════════════════════════

export interface ParserOptions {
  /** Source file name for error reporting */
  source?: string;
  /** Preserve comments in AST */
  preserveComments?: boolean;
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
 * Keywords after which an `@x` at statement level is a decorator rather than
 * a command (`parseStatement`). The decorator is still refused (ADR-039); this
 * only decides which construct the author wrote.
 */
const DECLARATION_KEYWORDS: ReadonlySet<string> = new Set([
  'persona',
  'team',
  'workflow',
  'skill',
  'type',
  'interface',
  'enum',
  'fn',
  'async',
  'let',
  'const',
  'var',
  'import',
  'export',
  'module',
]);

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

/** Keywords that open a workflow step, so never continue a path after `::`. */
const STEP_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'loop',
  'merge',
  'break',
  'continue',
]);

/**
 * A segment of a path after `::` (or after the `.` of a path in a value): a
 * name, or a keyword other than one that opens a workflow step — `A :: if …`
 * is a composition, never `A::if`.
 */
function isNameSegment(token: Token | undefined): boolean {
  if (token === undefined) return false;
  if (isIdentifier(token)) return true;
  return token.type === TokenType.KEYWORD && !STEP_KEYWORDS.has(token.value);
}

/** The declaration a `constraints { }` block belongs to: its fix differs. */
type ConstraintOwner = 'persona' | 'skill';

const CLOSER_OF: ReadonlyMap<TokenType, TokenType> = new Map([
  [TokenType.LBRACE, TokenType.RBRACE],
  [TokenType.LBRACKET, TokenType.RBRACKET],
  [TokenType.LPAREN, TokenType.RPAREN],
]);

/**
 * The closers still expected after `type`, innermost last. A closer pops up
 * to its own opener, so an unclosed `(` never swallows the `}` after it; a
 * closer with no opener open is left alone.
 */
function nestingAfter(type: TokenType, open: TokenType[]): void {
  const closer = CLOSER_OF.get(type);
  if (closer !== undefined) {
    open.push(closer);
    return;
  }
  const at = open.lastIndexOf(type);
  if (at !== -1) open.length = at;
}

/** Keywords a failed top-level statement is skipped to, outside brackets. */
const SYNC_KEYWORDS: ReadonlySet<string> = new Set([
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
]);

/** Tokens that can only end a value, so a value expected there is missing. */
const ENDS_A_VALUE: ReadonlySet<TokenType> = new Set([
  TokenType.RBRACE,
  TokenType.RPAREN,
  TokenType.RBRACKET,
  TokenType.COMMA,
  TokenType.SEMICOLON,
]);

/** Declaration keywords that are followed by the declared name. */
const NAMED_DECLARATION_KEYWORDS: ReadonlySet<string> = new Set([
  'persona',
  'team',
  'workflow',
  'skill',
  'type',
  'interface',
  'enum',
  'fn',
  'let',
  'const',
  'var',
  'module',
]);

/** True when the token at `i` begins a declaration, by its spelling alone. */
function declarationStartAt(tokens: readonly Token[], i: number): boolean {
  const token = tokens[i]!;
  const next = tokens[i + 1];
  if (next === undefined || next.type === TokenType.COLON) return false;
  if (token.type === TokenType.KEYWORD) {
    if (token.value === 'import' || token.value === 'export') return true;
    if (token.value === 'async') {
      return next.type === TokenType.KEYWORD && next.value === 'fn';
    }
    return NAMED_DECLARATION_KEYWORDS.has(token.value) && isIdentifier(next);
  }
  return (
    token.type === TokenType.IDENTIFIER &&
    CONTEXTUAL_DECLARATION_WORDS.has(token.value) &&
    isIdentifier(next)
  );
}

/**
 * Words that open a declaration only when an identifier follows them, and are
 * ordinary names everywhere else: `capability` (ADR-013), `router`
 * (ADR-018 D9), `state_machine` (ADR-054 D11). None is a lexer keyword, so a
 * file that uses one as a name keeps parsing.
 */
const CONTEXTUAL_DECLARATION_WORDS: ReadonlySet<string> = new Set([
  'capability',
  'router',
  'experiment',
  'state_machine',
]);

/**
 * Marks a statement read past an error (ADR-076 C1). The node is the
 * parser's own, built a moment ago and not yet shared; `export` carries the
 * mark onto what it wraps, so a declaration taken out of its wrapper keeps it.
 */
function markRecovered(statement: AST.Statement): void {
  (statement as { recovered?: true }).recovered = true;
  if (statement.kind === 'ExportDeclaration' && statement.declaration) {
    markRecovered(statement.declaration);
  }
}

const NUMBER_TOKENS: ReadonlySet<TokenType> = new Set([
  TokenType.NUMBER_INT,
  TokenType.NUMBER_FLOAT,
  TokenType.NUMBER_HEX,
  TokenType.NUMBER_BINARY,
  TokenType.NUMBER_OCTAL,
]);

/**
 * What a skipped router value is, from its tokens alone — never from its
 * text (ADR-076 C4): one number (signed or not), one boolean, `null`, one
 * bracketed mapping or list, or an expression.
 */
function routerValueNature(tokens: readonly Token[]): AST.RouterValueNature {
  const [first, second] = tokens;
  if (first === undefined) return 'expression';
  if (tokens.length === 1) {
    if (NUMBER_TOKENS.has(first.type)) return 'number';
    if (first.type === TokenType.BOOLEAN) return 'boolean';
    if (first.type === TokenType.NULL) return 'null';
    return 'expression';
  }
  if (
    tokens.length === 2 &&
    first.type === TokenType.MINUS &&
    NUMBER_TOKENS.has(second!.type)
  ) {
    return 'number';
  }
  const open: TokenType[] = [];
  for (const [index, token] of tokens.entries()) {
    nestingAfter(token.type, open);
    if (open.length === 0 && index < tokens.length - 1) return 'expression';
  }
  if (first.type === TokenType.LBRACE) return 'mapping';
  if (first.type === TokenType.LBRACKET) return 'list';
  return 'expression';
}

/** Where a declaration whose `{` is never closed must stop being read. */
interface DeclarationStop {
  readonly index: number;
  /** The `{` left open before the stop, for the diagnostic. */
  readonly opener: Token;
}

/**
 * The declarations an unclosed `{` would otherwise swallow.
 *
 * A file whose braces balance has none: nothing here can change how a valid
 * file parses. Otherwise the outermost `{` left open sits at the top of the
 * brace structure, and every declaration that starts a line at or left of
 * the indentation of that `{`'s line is read as the next top-level
 * declaration — not as a member of the block that was never closed. The
 * parser treats each stop as the end of the file until the top level
 * reaches it. One pass, linear in the tokens.
 */
function declarationStops(tokens: readonly Token[]): DeclarationStop[] {
  const open: { index: number; indent: number }[] = [];
  let line = -1;
  let indent = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.span.start.line !== line) {
      line = token.span.start.line;
      indent = token.span.start.column;
    }
    if (token.type === TokenType.LBRACE) open.push({ index: i, indent });
    else if (token.type === TokenType.RBRACE) open.pop();
  }
  if (open.length === 0) return [];

  const unclosed = new Set(open.map((o) => o.index));
  const threshold = open[0]!.indent;
  const stops: DeclarationStop[] = [];
  let opener = tokens[open[0]!.index]!;
  line = tokens[open[0]!.index]!.span.start.line;
  for (let i = open[0]!.index + 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (unclosed.has(i)) opener = token;
    if (token.span.start.line === line) continue;
    line = token.span.start.line;
    if (token.span.start.column <= threshold && declarationStartAt(tokens, i)) {
      stops.push({ index: i, opener });
    }
  }
  return stops;
}

export class Parser {
  private tokens: Token[] = [];
  private current: number = 0;
  private readonly errors: PCLError[] = [];
  private readonly warnings: PCLError[] = [];
  private comments: AST.Comment[] = [];
  /** The persona whose body is being read, for E_SEMANTIC_126. */
  private enclosingPersona: string | null = null;
  /** How many `module { }` bodies enclose the statement being read. */
  private moduleDepth = 0;
  /**
   * True at the top level of a `while`/`until`/`for` loop bound, where `::`
   * after the condition is the composition operator (ADR-041 A4). Any
   * grouping inside the condition clears it: `::` composes nothing there.
   */
  private loopConditionLevel = false;
  /** {@link declarationStops}, in order; the first not yet reached is next. */
  private stops: DeclarationStop[] = [];
  private stopAt = 0;
  /** Index of the next stop: reading ends there, as at the end of the file. */
  private nextStop = Number.POSITIVE_INFINITY;
  /** The end-of-file token a stop reads as, built when the stop is set. */
  private stopToken: Token | null = null;

  private readonly source: string;
  private readonly preserveComments: boolean;
  private readonly errorRecovery: boolean;
  /** Above zero while reading a control statement, refused whole. */
  private refusedStatementDepth = 0;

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

    this.stops = declarationStops(this.tokens);
    this.stopAt = 0;
    this.armStop();

    // Parse. Without recovery the first refusal ends the parse, and it is
    // *returned*: the contract is a Result, and a thrown PCLError is a plain
    // object no caller's `catch (e: Error)` expects. Every refusal is pushed
    // onto `this.errors` before it is thrown, which is how it is told apart
    // from a genuine defect — that one still propagates.
    let statements: AST.Statement[];
    try {
      statements = this.parseStatements();
    } catch (thrown) {
      if (this.errors.includes(thrown as PCLError)) {
        return Err([...this.errors]);
      }
      throw thrown;
    }

    // An error the recovery dropped together with its statement — a persona
    // with `with`, `context X { }`, tokens at the head of the file — left
    // no declaration to mark: the program itself is marked, so that no
    // error of the parse can be loaded past (ADR-076 C1, closure). A
    // warning marks nothing. The key is absent on a clean parse.
    const program: AST.Program = {
      kind: 'Program',
      statements,
      comments: this.comments,
      span:
        statements.length > 0
          ? this.makeSpan(statements[0].span.start, this.previous().span.end)
          : this.makeSpan(this.position(), this.position()),
      ...(this.errors.length > 0 && { recovered: true as const }),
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

    for (;;) {
      // A stop ended the declaration before it; the next one starts here.
      while (this.current === this.nextStop) {
        this.stopAt += 1;
        this.armStop();
      }
      if (this.isAtEnd()) break;
      const statementStart = this.current;
      try {
        const stmt = this.parseStatement();
        if (stmt) {
          statements.push(stmt);
        }
      } catch (e) {
        if (this.errorRecovery) {
          this.synchronize(statementStart);
        } else {
          throw e;
        }
      }
    }

    return statements;
  }

  /** Makes the stop at {@link stopAt} the next one, or none if there is none. */
  private armStop(): void {
    const stop = this.stops[this.stopAt];
    if (stop === undefined) {
      this.nextStop = Number.POSITIVE_INFINITY;
      this.stopToken = null;
      return;
    }
    const at = this.tokens[stop.index]!.span.start;
    this.nextStop = stop.index;
    this.stopToken = {
      type: TokenType.EOF,
      value: '',
      span: { start: at, end: at },
    };
  }

  /**
   * One statement, marked `recovered` when an error was reported while it
   * was read (ADR-076 C1). Recovery inside a block keeps the declaration and
   * drops the item that failed — a router rule kept its `route:` and lost
   * its predicate, and matched every request. The mark is what tells every
   * consumer past the parser that this is not the declaration the file
   * wrote: `Runtime.load` and the targets refuse it (`assertNoRefusedForms`).
   */
  private parseStatement(): AST.Statement | null {
    const errorsBefore = this.errors.length;
    const statement = this.parseStatementForm();
    if (statement !== null && this.errors.length > errorsBefore) {
      markRecovered(statement);
    }
    return statement;
  }

  private parseStatementForm(): AST.Statement | null {
    // Skip empty statements
    while (this.match(TokenType.SEMICOLON)) {
      // Empty statement
    }

    if (this.isAtEnd()) return null;

    // `@x` opens a command unless a declaration follows it. Decorators were
    // read first, unconditionally, so `@review "x"` lost its `@review` to a
    // decorator attempt and the command vanished without a diagnostic.
    // A decorator that does not parse is reported as it always was.
    const mark = this.current;
    const errorMark = this.errors.length;
    const decorators = this.parseDecorators();

    // Modifiers
    const modifiers = this.parseModifiers();

    if (decorators.length > 0 && !this.isDeclarationStart()) {
      this.current = mark;
      this.errors.splice(errorMark);
      return this.parseCommandStatement();
    }

    // `retrieval { }` or `meta { }` at the top of a file or in a module
    // (ADR-066 D6, ADR-085).
    if (this.misplacedPersonaBlock()) return null;

    // `context Session { … }`: a collision, not a gap. `context` is a
    // persona setting with a closed vocabulary, and a declaration of it
    // would declare state, which the boundary refuses (ADR-025, ADR-076 D5).
    if (
      this.peek().value === 'context' &&
      (this.check(TokenType.KEYWORD) || this.check(TokenType.IDENTIFIER))
    ) {
      this.refuseWithFix(
        '`context` is a persona setting, not a declaration',
        'Write `context: standard` in the persona; what a persona sees of a session is `memory { }`, what it shares `share { }`',
        this.peek().span
      );
    }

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

    // `param x: E` outside a persona body (ADR-043 D2): a file or a module
    // declares no parameter — it has no prompt of its own to vary.
    if (this.isParamStart()) {
      this.refuseDanglingDecorators(decorators);
      this.refuseDanglingModifiers(modifiers, 'param');
      return this.refuseMisplacedParam(
        this.moduleDepth > 0 ? 'a module body' : 'the top level of a file'
      );
    }
    // `slot x: Name(max: 48)` outside a persona body (ADR-044 D2).
    if (this.isSlotStart()) {
      this.refuseDanglingDecorators(decorators);
      this.refuseDanglingModifiers(modifiers, 'slot');
      return this.refuseMisplacedSlot(
        this.moduleDepth > 0 ? 'a module body' : 'the top level of a file'
      );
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

    // `experiment Onboarding { … }` — contextual, like `router` (ADR-067 D6).
    if (
      this.peek().type === TokenType.IDENTIFIER &&
      this.peek().value === 'experiment' &&
      this.peekNext() !== undefined &&
      isIdentifier(this.peekNext()!)
    ) {
      return this.parseExperimentDeclaration(decorators, modifiers);
    }

    // `state_machine ReviewProcess { … }` — contextual for the same reason,
    // with the same `isIdentifier` test (ADR-054 D11).
    if (
      this.peek().type === TokenType.IDENTIFIER &&
      this.peek().value === 'state_machine' &&
      this.peekNext() !== undefined &&
      isIdentifier(this.peekNext()!)
    ) {
      return this.parseStateMachineDeclaration(decorators, modifiers);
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
          this.refuseDanglingDecorators(decorators);
          this.error('Expected "fn" after "async"');
          return null;
        case 'const':
          // A name for a value fixed at compile time (ADR-042 D1). `pub`
          // is its older `export`; `override` is the analyzer's to refuse
          // outside a persona body.
          this.refuseDanglingDecorators(decorators);
          return this.parseConstDeclaration(modifiers);
        case 'let':
        case 'var':
          this.refuseDanglingModifiers(modifiers, keyword);
          return this.parseVariableDeclaration(decorators);
        // These three carry no decorators and no modifiers: one written
        // before them is refused here, where it is seen, rather than dropped
        // with the parse.
        case 'import':
          this.refuseDanglingDecorators(decorators);
          this.refuseDanglingModifiers(modifiers, 'import');
          return this.parseImportDeclaration();
        case 'export':
          this.refuseDanglingDecorators(decorators);
          this.refuseDanglingModifiers(modifiers, 'export');
          return this.parseExportDeclaration();
        case 'module':
          this.refuseDanglingDecorators(decorators);
          this.refuseDanglingModifiers(modifiers, 'module');
          return this.parseModuleDeclaration();
      }

      if (CONTROL_STATEMENT_KEYWORDS.has(keyword)) {
        this.refuseDanglingModifiers(modifiers, keyword);
        return this.parseControlStatement(keyword);
      }
      if (keyword === 'else') {
        this.refuseDanglingModifiers(modifiers, keyword);
        this.refuseOrphanControl('else');
        return null;
      }
    }
    if (
      this.check(TokenType.IDENTIFIER) &&
      this.peek().value === 'switch' &&
      this.peekNext()?.type === TokenType.LPAREN
    ) {
      this.refuseDanglingModifiers(modifiers, 'switch');
      this.refuseOrphanControl('switch');
      return null;
    }

    // Nothing below carries a modifier either: a command, a block, an
    // expression. Each is refused at its own span by the analyzer or the
    // command parser; the modifier is refused here, before it is lost.
    this.refuseDanglingModifiers(modifiers, this.peek().value);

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

  /**
   * Refuses modifiers nothing carries (E_SEMANTIC_132): before `import`,
   * `export`, `module`, `let`, a statement or an expression the parse holds
   * no modifier list for, so one written there used to vanish — and
   * `priv export persona Q` exported Q, settling a contradiction toward the
   * more permissive reading with no word said.
   */
  private refuseDanglingModifiers(
    modifiers: readonly AST.Modifier[],
    before: string
  ): void {
    for (const modifier of modifiers) {
      const fix =
        before === 'export'
          ? modifier.type === 'priv'
            ? `Choose one: remove 'export' to keep it private, or remove 'priv' to export it — a declaration is private unless it is exported (ADR-035)`
            : `Remove '${modifier.type}': \`export\` is what makes a declaration visible (ADR-035)`
          : `Remove '${modifier.type}': a modifier belongs to the declaration it precedes, and \`${before}\` carries none`;
      this.errors.push(
        createError(
          ErrorCode.SEMANTIC_MODIFIER_WITHOUT_DECLARATION,
          `'${modifier.type}' before \`${before}\` modifies nothing: it would be dropped\n\nSuggestion: ${fix}`,
          { span: modifier.span }
        )
      );
    }
  }

  /** True when the current token opens a top-level declaration. */
  private isDeclarationStart(): boolean {
    const token = this.peek();
    if (token.type === TokenType.KEYWORD) {
      return DECLARATION_KEYWORDS.has(token.value);
    }
    const next = this.peekNext();
    return (
      token.type === TokenType.IDENTIFIER &&
      CONTEXTUAL_DECLARATION_WORDS.has(token.value) &&
      next !== undefined &&
      isIdentifier(next)
    );
  }

  /**
   * Refuses decorators nothing carries (E_SEMANTIC_124, ADR-039): before
   * `import`, `export` or `module`, or before the `}` that closes a body. The
   * analyzer refuses every other decorator from the node that holds it; these
   * would otherwise leave with the parse and never be seen.
   */
  private refuseDanglingDecorators(decorators: readonly AST.Decorator[]): void {
    for (const decorator of decorators) {
      this.refuse(
        decoratorRefusal(
          decorator.name.parts.map((part) => part.name).join('::'),
          decorator.span
        )
      );
    }
  }

  /**
   * Records a refused form (ADR-039) without throwing: the parse goes on. The
   * words are the analyzer's to the letter — one condition reads the same
   * whichever phase saw it — so the position is the span's, not the text's.
   */
  private refuse(form: RefusedForm): void {
    this.errors.push(
      createError(
        form.code,
        `${form.message}\n\nSuggestion: ${form.suggestion}`,
        { span: form.span }
      )
    );
  }

  /**
   * One statement introduced by a keyword of {@link CONTROL_STATEMENT_KEYWORDS}.
   *
   * The analyzer refuses it whole, never descending into it (E_SEMANTIC_063),
   * so its blocks are read as balanced braces and nothing more: what an
   * author writes inside — `if (x) { tone: formal }` holds a persona
   * property, not a statement — must not turn the refusal into a generic
   * unexpected-token error.
   */
  private parseControlStatement(keyword: string): AST.ControlStatement {
    this.refusedStatementDepth++;
    try {
      return this.parseControlStatementForm(keyword);
    } finally {
      this.refusedStatementDepth--;
    }
  }

  private parseControlStatementForm(keyword: string): AST.ControlStatement {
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
    // `switch` is no keyword — `switch: true` is a property — but
    // `switch (x) { … }` is the statement a JavaScript author means.
    if (token.type === TokenType.IDENTIFIER) {
      return (
        token.value === 'switch' && this.peekNext()?.type === TokenType.LPAREN
      );
    }
    if (token.type !== TokenType.KEYWORD) return false;

    const next = this.peekNext();
    if (VARIABLE_KEYWORDS.has(token.value)) return this.isBindingStart();
    if (
      !CONTROL_STATEMENT_KEYWORDS.has(token.value) &&
      token.value !== 'else'
    ) {
      return false;
    }
    return (
      next === undefined ||
      (next.type !== TokenType.COLON &&
        next.type !== TokenType.EQ &&
        next.type !== TokenType.QUESTION)
    );
  }

  /**
   * `let`/`const`/`var` then a name. A keyword is a name too — `parseIdentifier`
   * reads one, so `const lang = …` is a constant like `const Lang = …` — when
   * what follows it can only continue a declaration (`=`, `:`); `const: 1` is
   * a property named `const`.
   */
  private isBindingStart(): boolean {
    const next = this.peekNext();
    if (next === undefined) return false;
    if (isIdentifier(next)) return true;
    const after = this.peekAhead(2)?.type;
    return (
      next.type === TokenType.KEYWORD &&
      (after === TokenType.EQ || after === TokenType.COLON)
    );
  }

  /**
   * The statement {@link isImperativeMemberStart} found, kept as a member so
   * the analyzer refuses it with its span (ADR-025 D2).
   */
  private parseImperativeMember(
    decorators: AST.Decorator[],
    body: string
  ): AST.ImperativeMember | null {
    const keyword = this.peek().value;
    if (keyword === 'const') return this.refuseMisplacedConst(body);
    if (keyword === 'else' || keyword === 'switch') {
      this.refuseOrphanControl(keyword);
      return null;
    }
    if (VARIABLE_KEYWORDS.has(keyword)) {
      return this.parseVariableDeclaration(decorators);
    }
    return this.parseControlStatement(keyword);
  }

  /**
   * `const` in a body that declares no constant — a team, a workflow, a
   * skill, an interface, a router (ADR-042 D2): parsed whole, so the rest of
   * the body reads, then refused where it is written (E_SEMANTIC_146) and
   * dropped. None of these is a unit of names, and none has a descendant a
   * constant could parameterise.
   */
  private refuseMisplacedConst(body: string): null {
    const declaration = this.parseConstDeclaration([]);
    const span = declaration?.span ?? this.previous().span;
    this.refuse(
      constFormRefusal('misplaced', declaration?.id.name ?? '', span, body)
    );
    return null;
  }

  /**
   * `const Name [: Type] = value` (ADR-042 D1), or `const Name [: Type] from
   * "./file.md"` (ADR-066 D1). One name, one value: a
   * pattern, several declarators or a missing value is refused here, where
   * it is seen (E_SEMANTIC_146) — a pattern and a missing value drop the
   * declaration, extra declarators are dropped and the first one kept, so a
   * reference to it does not cascade into an unknown name.
   */
  private parseConstDeclaration(
    modifiers: AST.Modifier[]
  ): AST.ConstDeclaration | null {
    const start = this.peek().span.start;
    this.expectKeyword('const');

    if (this.check(TokenType.LBRACE) || this.check(TokenType.LBRACKET)) {
      this.parsePattern();
      if (this.match(TokenType.COLON)) this.parseType();
      if (this.match(TokenType.EQ)) this.parseExpression();
      this.consumeOptionalSemicolon();
      this.refuse(
        constFormRefusal(
          'pattern',
          '',
          this.makeSpan(start, this.previous().span.end)
        )
      );
      return null;
    }

    const reserved = this.check(TokenType.KEYWORD);
    const id = this.parseIdentifier();
    if (reserved) {
      // `const lang = …` would declare a name no value position can read:
      // a reserved word is never an identifier in an expression.
      this.refuse(constFormRefusal('reserved-word', id.name, id.span));
    }
    const type = this.match(TokenType.COLON) ? this.parseType() : null;
    // `const Policy from "./policy.md"` (ADR-066 D1): the value is the text
    // of a project file, which the loader reads — never this parser. `from`
    // is reserved by `import`, so the token after the name decides.
    if (this.checkKeyword('from')) {
      const from = this.advance();
      if (!this.check(TokenType.STRING)) {
        this.error(
          'Expected the file to read after "from": const Policy from "./policy.md" — a path relative to this file, ending in .md or .txt'
        );
      }
      const specifier = this.parseStringLiteral();
      this.consumeOptionalSemicolon();
      return {
        kind: 'ConstDeclaration',
        modifiers,
        id,
        type,
        value: null,
        source: {
          kind: 'TextSource',
          specifier,
          file: null,
          digest: null,
          span: this.makeSpan(from.span.start, specifier.span.end),
        },
        span: this.makeSpan(start, specifier.span.end),
      };
    }
    if (!this.match(TokenType.EQ)) {
      this.consumeOptionalSemicolon();
      this.refuse(
        constFormRefusal(
          'no-value',
          id.name,
          this.makeSpan(start, this.previous().span.end)
        )
      );
      return null;
    }
    const value = this.parseExpression();
    const end = this.previous().span.end;

    if (this.check(TokenType.COMMA)) {
      const extraStart = this.peek().span.start;
      while (this.match(TokenType.COMMA)) {
        if (this.check(TokenType.LBRACE) || this.check(TokenType.LBRACKET)) {
          this.parsePattern();
        } else {
          this.parseIdentifier();
        }
        if (this.match(TokenType.COLON)) this.parseType();
        if (this.match(TokenType.EQ)) this.parseExpression();
      }
      this.refuse(
        constFormRefusal(
          'several',
          id.name,
          this.makeSpan(extraStart, this.previous().span.end)
        )
      );
    }
    this.consumeOptionalSemicolon();

    return {
      kind: 'ConstDeclaration',
      modifiers,
      id,
      type,
      value,
      source: null,
      span: this.makeSpan(start, end),
    };
  }

  /**
   * `param` then a name: a persona parameter (ADR-043 D1). Contextual — the
   * word is not reserved — and unambiguous: a property named `param` is
   * followed by `:`, `?` or `=`, never by a name.
   */
  private isParamStart(): boolean {
    const token = this.peek();
    if (token.type !== TokenType.IDENTIFIER || token.value !== 'param') {
      return false;
    }
    const next = this.peekNext();
    return (
      next !== undefined &&
      (isIdentifier(next) || next.type === TokenType.KEYWORD)
    );
  }

  /**
   * `param Name: Enum [= Enum.Member]` (ADR-043 D1). Each form a parameter
   * does not take is refused where it is seen (E_SEMANTIC_152); a type
   * whose form proves it is no enum reference — a literal union, a shape —
   * is refused here too (E_SEMANTIC_149). The declaration is kept whenever
   * it has a name and a type, so its read sites do not cascade.
   */
  private parseParamDeclaration(
    modifiers: readonly AST.Modifier[]
  ): AST.ParamDeclaration | null {
    const start = this.peek().span.start;
    this.advance(); // `param`

    const reserved = this.check(TokenType.KEYWORD);
    const id = this.parseIdentifier();
    if (reserved) {
      this.refuse(paramFormRefusal('reserved-word', id.name, id.span));
    }
    const marker = modifiers.find((modifier) => modifier.type === 'override');
    if (marker !== undefined) {
      this.refuse(paramFormRefusal('override', id.name, marker.span));
    }

    if (this.check(TokenType.COMMA)) {
      const extraStart = this.peek().span.start;
      while (this.match(TokenType.COMMA)) this.parseIdentifier();
      this.refuse(
        paramFormRefusal(
          'several',
          id.name,
          this.makeSpan(extraStart, this.previous().span.end)
        )
      );
    }

    if (!this.match(TokenType.COLON)) {
      if (this.match(TokenType.EQ)) this.parseExpression();
      this.consumeOptionalSemicolon();
      this.refuse(
        paramFormRefusal(
          'no-type',
          id.name,
          this.makeSpan(start, this.previous().span.end)
        )
      );
      return null;
    }
    const type = this.parseType();
    if (type.kind !== 'TypeReference') {
      this.refuse({
        kind: 'param-form',
        code: ErrorCode.SEMANTIC_PARAM_NOT_AN_ENUM,
        message: `Parameter '${id.name}' is typed ${type.kind === 'UnionType' ? 'with a union' : 'with a type'} that is not an enum`,
        suggestion:
          'declare `enum E { … }` of the allowed values: a parameter chooses among declared values — enum E { A = "a", B = "b" } then param ' +
          `${id.name}: E`,
        span: type.span,
      });
    }

    let defaultValue: AST.Expression | null = null;
    if (this.match(TokenType.EQ)) {
      const written = this.parseExpression();
      if (isMemberReference(written)) {
        defaultValue = written;
      } else {
        this.refuse(paramFormRefusal('default-form', id.name, written.span));
      }
    }
    this.consumeOptionalSemicolon();

    return {
      kind: 'ParamDeclaration',
      id,
      type,
      default: defaultValue,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `param` in a body that declares no parameter (ADR-043 D2): parsed whole,
   * so the rest of the body reads, then refused where it is written
   * (E_SEMANTIC_152) and dropped.
   */
  private refuseMisplacedParam(body: string): null {
    const declaration = this.parseParamDeclaration([]);
    const span = declaration?.span ?? this.previous().span;
    this.refuse(
      paramFormRefusal('misplaced', declaration?.id.name ?? '', span, body)
    );
    return null;
  }

  /**
   * `slot` then a name: a template slot (ADR-044 D1). Contextual like
   * `param`: a property named `slot` is followed by `:`, `?` or `=`.
   */
  private isSlotStart(): boolean {
    const token = this.peek();
    if (token.type !== TokenType.IDENTIFIER || token.value !== 'slot') {
      return false;
    }
    const next = this.peekNext();
    return (
      next !== undefined &&
      (isIdentifier(next) || next.type === TokenType.KEYWORD)
    );
  }

  /**
   * `slot Name: Shape(max: N)` (ADR-044 D1). Each form a slot does not take
   * is refused where it is seen (E_SEMANTIC_154); the shape and the bound
   * are kept as written and judged by the analyzer (E_SEMANTIC_156), so a
   * declaration with a name and a shape is kept and its reads do not
   * cascade.
   */
  private parseSlotDeclaration(
    modifiers: readonly AST.Modifier[]
  ): AST.SlotDeclaration | null {
    const start = this.peek().span.start;
    this.advance(); // `slot`

    const reserved = this.check(TokenType.KEYWORD);
    const id = this.parseIdentifier();
    if (reserved) {
      this.refuse(slotFormRefusal('reserved-word', id.name, id.span));
    }
    const marker = modifiers.find((modifier) => modifier.type === 'override');
    if (marker !== undefined) {
      this.refuse(slotFormRefusal('override', id.name, marker.span));
    }

    if (this.check(TokenType.COMMA)) {
      const extraStart = this.peek().span.start;
      while (this.match(TokenType.COMMA)) this.parseIdentifier();
      this.refuse(
        slotFormRefusal(
          'several',
          id.name,
          this.makeSpan(extraStart, this.previous().span.end)
        )
      );
    }

    if (!this.match(TokenType.COLON)) {
      if (this.match(TokenType.EQ)) this.parseExpression();
      this.consumeOptionalSemicolon();
      this.refuse(
        slotFormRefusal(
          'no-type',
          id.name,
          this.makeSpan(start, this.previous().span.end)
        )
      );
      return null;
    }
    const type = this.parseType();
    // A shape is one name; any other type form keeps an empty name, which
    // the analyzer refuses as no shape at all (E_SEMANTIC_156).
    const shape: AST.Identifier =
      type.kind === 'TypeReference' &&
      type.typeName.parts.length === 1 &&
      type.typeArguments.length === 0
        ? type.typeName.parts[0]!
        : { kind: 'Identifier', name: '', span: type.span };

    let max: AST.Expression | null = null;
    if (this.match(TokenType.LPAREN)) {
      max = this.parseSlotBound();
      this.expect(TokenType.RPAREN, `Expected ")" to close ${shape.name}(…)`);
    }

    if (this.match(TokenType.EQ)) {
      const written = this.parseExpression();
      this.refuse(slotFormRefusal('default', id.name, written.span));
    }
    this.consumeOptionalSemicolon();

    return {
      kind: 'SlotDeclaration',
      id,
      shape,
      max,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `max: N` inside a slot's parentheses, the value kept as written for
   * `findRefusedForms` to judge (E_SEMANTIC_156). A key other than `max` is
   * refused here: the AST does not keep the key, so only the parser sees it.
   */
  private parseSlotBound(): AST.Expression | null {
    if (this.check(TokenType.RPAREN)) return null;
    const key = this.parseIdentifier();
    if (key.name !== 'max') {
      this.refuse({
        kind: 'slot-form',
        code: ErrorCode.SEMANTIC_SLOT_SHAPE,
        message: `A slot's bound is written max: N, and '${key.name}' is not max`,
        suggestion: `Write the bound as max: a whole number of characters from 1 to ${SLOT_LIMITS.maxLength} — Name(max: 48)`,
        span: key.span,
      });
    }
    this.expect(TokenType.COLON, 'Expected ":" after max');
    return this.parseExpression();
  }

  /**
   * `slot` in a body that declares no slot (ADR-044 D2): parsed whole, so
   * the rest of the body reads, then refused where it is written
   * (E_SEMANTIC_154) and dropped.
   */
  private refuseMisplacedSlot(body: string): null {
    const declaration = this.parseSlotDeclaration([]);
    const span = declaration?.span ?? this.previous().span;
    this.refuse(
      slotFormRefusal('misplaced', declaration?.id.name ?? '', span, body)
    );
    return null;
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

    // `with B` — a mixin: multiple inheritance of values (who wins when two
    // set `tone`?), which `requires` and `implements` avoid by design
    // (ADR-010, ADR-076 D6). Refused wherever the header writes it.
    if (
      this.peek().value === 'with' &&
      (this.check(TokenType.KEYWORD) || this.check(TokenType.IDENTIFIER))
    ) {
      this.refuseWithFix(
        'PCL has no mixins',
        'Compose skill fragments with `requires(A, B)`, check a shape with `implements I`; `extends` takes one parent (ADR-010)',
        this.peek().span
      );
    }

    // Body. The name is kept while it is read, for a nested persona's refusal.
    const outer = this.enclosingPersona;
    this.enclosingPersona = id.name;
    let body: AST.PersonaBody;
    try {
      body = this.parsePersonaBody();
    } finally {
      this.enclosingPersona = outer;
    }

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
      const itemAt = this.current;
      try {
        const member = this.parsePersonaMember();
        if (member) {
          members.push(member);
        }
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
    // Hook declarations (@onActivate(notify), ADR-027). Tested before the
    // decorators: `parseDecorators` stops at a hook, so the branch that
    // looked for a hook among them could never be reached.
    if (this.isHookAt()) return this.parseHookDeclaration();
    if (this.isRiskAt()) return this.parseRiskDeclaration();

    const decorators = this.parseDecorators();
    if (this.check(TokenType.RBRACE)) {
      this.refuseDanglingDecorators(decorators);
      return null;
    }
    const modifiers = this.parseModifiers();
    const before = this.peek().value;
    const member = this.parsePersonaMemberAfter(decorators, modifiers);
    this.refuseUncarriedDecorators(decorators, member);
    // A nested persona carries its modifiers into a declaration refused whole
    // (E_SEMANTIC_126); reporting them again would be a cascade.
    if (
      (before === 'param' && member?.kind === 'ParamDeclaration') ||
      (before === 'slot' && member?.kind === 'SlotDeclaration')
    ) {
      // `override` was refused by the declaration itself, in its own words.
      this.refuseDanglingModifiers(
        modifiers.filter((modifier) => modifier.type !== 'override'),
        before
      );
    } else if (before !== 'persona') {
      this.refuseUncarriedModifiers(modifiers, member, before);
    }
    return member;
  }

  /**
   * Refuses modifiers the member parsed after them does not hold
   * (`E_SEMANTIC_132`): `override verify { }` or `final skills { }` left the
   * modifier with the parse, so a marker asserting something about the member
   * vanished without a word.
   */
  private refuseUncarriedModifiers(
    modifiers: readonly AST.Modifier[],
    member: unknown,
    before: string
  ): void {
    if (modifiers.length === 0) return;
    const carried =
      typeof member === 'object' &&
      member !== null &&
      (member as { modifiers?: unknown }).modifiers === modifiers;
    if (!carried) this.refuseDanglingModifiers(modifiers, before);
  }

  /**
   * Refuses decorators the member parsed after them does not hold: most block
   * members (`skills { }`, `verify { }`, `members: […]`) take none, and the
   * decorators before them used to leave with the parse, unseen.
   */
  private refuseUncarriedDecorators(
    decorators: readonly AST.Decorator[],
    member: unknown
  ): void {
    if (decorators.length === 0) return;
    const carried =
      typeof member === 'object' &&
      member !== null &&
      (member as { decorators?: unknown }).decorators === decorators;
    if (!carried) this.refuseDanglingDecorators(decorators);
  }

  private parsePersonaMemberAfter(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.PersonaMember | null {
    // A persona parameter (ADR-043 D1). `override` is refused by the
    // parameter itself (E_SEMANTIC_152): a parameter is never redeclared.
    if (this.isParamStart()) {
      return this.parseParamDeclaration(modifiers);
    }
    // A template slot (ADR-044 D1); `override` refused by the slot itself.
    if (this.isSlotStart()) {
      return this.parseSlotDeclaration(modifiers);
    }
    // A persona constant: a parameter a descendant may redefine, `override`
    // optional (ADR-042 D4). It carries its modifiers, so `override` is not
    // refused as dangling.
    if (this.checkKeyword('const') && this.isImperativeMemberStart()) {
      return this.parseConstDeclaration(modifiers);
    }
    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators, 'a persona body');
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

    // `access { … }` is contextual like `verify` and `providers`: the word is
    // not reserved, so a persona property named `access` still parses — the
    // brace decides, as it does for every block member (ADR-015 D2).
    if (this.checkContextual('access', TokenType.LBRACE)) {
      return this.parsePersonaAccessDeclaration();
    }

    // `approval { … }` (ADR-031): contextual too — the brace decides.
    if (this.checkContextual('approval', TokenType.LBRACE)) {
      return this.parsePersonaApprovalDeclaration();
    }

    // `memory { }`, `share { }` and `cache: …` (ADR-020): contextual like
    // `access`, so a property of the same name still parses — the brace (or,
    // for `cache`, a call after the colon) decides.
    if (this.checkContextual('memory', TokenType.LBRACE)) {
      return this.parseSettingsBlock('memory');
    }
    if (this.checkContextual('share', TokenType.LBRACE)) {
      return this.parseSettingsBlock('share');
    }
    // `retrieval { }` (ADR-066 D6): contextual like `memory` — the brace
    // decides, so a property named `retrieval` still parses (and is refused
    // by the analyzer with this form as its fix).
    if (this.checkContextual('retrieval', TokenType.LBRACE)) {
      return this.parseSettingsBlock('retrieval');
    }
    // `meta { }` (ADR-085): contextual — the brace decides, so a property
    // named `meta` still parses (and is refused with this form as its fix).
    if (this.checkContextual('meta', TokenType.LBRACE)) {
      return this.parseSettingsBlock('meta');
    }
    // `calibration: table(…)` and `on_low_confidence: escalate(…)`
    // (ADR-067 D10, D11): contextual — the call after the colon decides, so
    // a property of either name still parses (and is refused as one).
    if (
      this.checkContextual('calibration', TokenType.COLON) &&
      this.peekAhead(2)?.value === 'table' &&
      this.peekAhead(3)?.type === TokenType.LPAREN
    ) {
      const start = this.peek().span.start;
      this.advance(); // `calibration`
      this.advance(); // `:`
      const table = this.parsePinnedTableReference();
      this.consumeOptionalSemicolon();
      return {
        kind: 'PersonaCalibrationDeclaration',
        table,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    if (
      this.checkContextual('on_low_confidence', TokenType.COLON) &&
      this.peekAhead(3)?.type === TokenType.LPAREN
    ) {
      const start = this.peek().span.start;
      this.advance(); // `on_low_confidence`
      this.advance(); // `:`
      const action = this.parseIdentifier();
      this.expect(TokenType.LPAREN, `Expected "(" after "${action.name}"`);
      const target = this.parseReferenceName();
      this.expect(
        TokenType.COMMA,
        'Expected ", below: 0.60" after the persona that answers instead'
      );
      const key = this.parseIdentifier();
      if (key.name !== 'below') {
        this.error(
          'Expected below: 0.60 — the threshold under which the persona escalates'
        );
      }
      this.expect(TokenType.COLON, 'Expected ":" after "below"');
      const below = this.parseNumberLiteral();
      this.match(TokenType.COMMA);
      this.expect(TokenType.RPAREN, `Expected ")" to end ${action.name}(…)`);
      this.consumeOptionalSemicolon();
      return {
        kind: 'PersonaLowConfidenceDeclaration',
        action,
        target,
        below,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    if (
      this.checkContextual('cache', TokenType.COLON) &&
      this.peekAhead(3)?.type === TokenType.LPAREN
    ) {
      const start = this.peek().span.start;
      this.advance(); // `cache`
      this.advance(); // `:`
      const value = this.parseSettingValue();
      this.consumeOptionalSemicolon();
      return {
        kind: 'PersonaCacheDeclaration',
        value,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // Method (fn keyword)
    if (this.checkKeyword('fn') || this.checkKeyword('async')) {
      const isAsync = this.matchKeyword('async');
      return this.parseMethodDeclaration(decorators, modifiers, isAsync);
    }

    // A persona inside a persona was parsed, kept, and read by nothing: the
    // analyzer, the runtime and every target walk top-level declarations, so
    // `Inner` existed nowhere. It is parsed whole so the rest of the body still
    // reads, then refused and dropped (E_SEMANTIC_126, ADR-039 D3).
    if (this.checkKeyword('persona')) {
      const nested = this.parsePersonaDeclaration(decorators, modifiers);
      this.refuse(
        nestedPersonaRefusal(
          nested.id.name,
          this.enclosingPersona,
          this.makeSpan(nested.span.start, nested.id.span.end)
        )
      );
      return null;
    }

    // Property
    return this.parseValuedProperty(decorators, modifiers, true);
  }

  /**
   * `retrieval { }` (ADR-066 D6) and `meta { }` (ADR-085) belong to a
   * persona; a persona body reads them before any property, so meeting one
   * here means another body. Refused where it is written (E_SEMANTIC_190,
   * E_SEMANTIC_231), its block skipped so the rest of the body reads; true
   * when it refused one. Nothing is left in the tree: a placeholder property
   * reached the analyzer as a second refusal ("declares __error__").
   */
  private misplacedPersonaBlock(): boolean {
    const which = this.checkContextual('retrieval', TokenType.LBRACE)
      ? 'retrieval'
      : this.checkContextual('meta', TokenType.LBRACE)
        ? 'meta'
        : null;
    if (which === null) return false;
    const word = this.advance();
    this.advance(); // `{`
    this.skipBalancedBlock();
    this.consumeOptionalSemicolon();
    const span = this.makeSpan(word.span.start, this.previous().span.end);
    this.errors.push(
      which === 'retrieval'
        ? createError(
            ErrorCode.SEMANTIC_RETRIEVAL_INVALID,
            'retrieval { } is declared outside a persona\n\n' +
              'Suggestion: Declare it in the persona that answers: persona P { retrieval { source: searchDocs } } — a team, a workflow or a skill sends nothing itself',
            { span }
          )
        : createError(
            ErrorCode.SEMANTIC_METADATA_INVALID,
            'meta { } is declared outside a persona\n\n' +
              'Suggestion: Declare it in the persona it describes: persona P { meta { author: "…" } } — a workflow states its registry metadata as properties (author: "…", license: "…"), and a team or a skill carries none of its own',
            { span }
          )
    );
    return true;
  }

  /**
   * A body property, which must carry a value or a type.
   *
   * `persona Test { intent }` used to be a property with neither, accepted by
   * the parser and the analyzer alike: a declaration that said nothing, with
   * no diagnostic. It is reported at the name, without throwing, so the rest
   * of the body still parses. A workflow body refuses the same thing in its
   * own words (`parseWorkflowMember`).
   */
  private parseValuedProperty(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[],
    valueBody = false
  ): AST.PropertyDeclaration {
    const property = this.parsePropertyDeclaration(
      decorators,
      modifiers,
      valueBody
    );
    if (
      property.type === null &&
      property.initializer === null &&
      property.name.name !== '__error__'
    ) {
      const { name } = property;
      this.errors.push(
        createError(
          ErrorCode.PARSE_INVALID_SYNTAX,
          `Property "${name.name}" has no value at ${name.span.start.line}:${name.span.start.column}\n\n` +
            `Suggestion: Write \`${name.name}: value\`, or \`${name.name}: Type\` to declare its type — a bare name declares nothing`,
          { span: name.span }
        )
      );
    }
    return property;
  }

  /**
   * `name: value`, `name: Type`, `name: Type = value`.
   *
   * `valueBody`: in a persona, skill or workflow body a bare name after the
   * colon with no `=` after it is always a **value** (ADR-042 D3) — the case
   * of its first letter no longer decides. None of those bodies declares a
   * type without a value: `intent: Company` was read as the type `Company`
   * and refused (E_SEMANTIC_007), and so was a skill's `description:` and a
   * workflow's property (E_SEMANTIC_007 since ADR-042); the rule makes
   * `intent: Company` read the constant `Company`, and `output_format: ADR`
   * the format it names. A type keyword (`String`) or a type with arguments
   * stays a type; in an interface `key: Name` is a shape.
   */
  private parsePropertyDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[],
    valueBody = false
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
      // unwritable after a colon. `(` is ambiguous the same way: an arrow
      // function value or a function type, each refused under its own name.
      if (
        this.isTypeStart() &&
        !this.looksLikeStructuredValue() &&
        !this.memberValueAt(this.current) &&
        !(this.check(TokenType.LPAREN) && this.parenthesisOpensValue())
      ) {
        const first = this.peek();
        type = this.parseType();
        if (valueBody && isIdentifier(first) && !this.check(TokenType.EQ)) {
          initializer = this.bareNameAsValue(type);
          if (initializer !== null) type = null;
        }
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

  /**
   * The value a bare name parsed as a type denotes in a persona body
   * (ADR-042 D3): `Company` as an `Identifier`, `Brand::Company` as a
   * `PathExpression`. Null for a type that is not a bare name.
   */
  private bareNameAsValue(type: AST.TypeNode): AST.Expression | null {
    if (type.kind !== 'TypeReference' || type.typeArguments.length > 0) {
      return null;
    }
    const parts = type.typeName.parts;
    if (parts.length === 1) {
      const only = parts[0]!;
      return { kind: 'Identifier', name: only.name, span: type.span };
    }
    return { kind: 'PathExpression', path: type.typeName, span: type.span };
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
    } else if (this.check(TokenType.COLON)) {
      // `fn x(): T` is the TypeScript spelling, and a second spelling of one
      // signature would be a trap in one of them (ADR-026 D1, ADR-040 D1).
      this.error(
        `"${name.name}" declares its result with ":" — a fn returns a shape with "->": fn ${name.name}(…) -> { field: Type }`
      );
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
      const itemAt = this.current;
      try {
        if (this.check(TokenType.STRING)) {
          const token = this.advance();
          if (isSkillReferenceText(token.value)) {
            // `"@org/code-review"` reached the prompt as written while its
            // author believed a skill was composed (ADR-053 D8): refused, and
            // dropped. A SKILL.md is `skill X from "name"` + `requires(X)`.
            this.refuse(skillReferenceTextRefusal(token.value, token.span));
          } else {
            items.push({
              kind: 'StringSkill',
              value: token.value,
              span: token.span,
            });
          }
        } else if (this.check(TokenType.AT)) {
          // `@lib::review` named a library nothing resolves: it was kept as an
          // item every consumer skipped. Refused, and dropped (E_SEMANTIC_128,
          // ADR-039 D5); a skill comes from `requires(...)` or is prose.
          const at = this.advance();
          const ref = this.parseQualifiedIdentifier();
          this.refuse(
            skillReferenceRefusal(
              ref.parts.map((part) => part.name),
              this.makeSpan(at.span.start, ref.span.end)
            )
          );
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" after skills');

    return {
      kind: 'SkillBlock',
      items,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseConstraintBlock(
    owner: ConstraintOwner = 'persona'
  ): AST.ConstraintBlock {
    const start = this.peek().span.start;
    this.expectKeyword('constraints');
    this.expect(TokenType.LBRACE, 'Expected "{" after "constraints"');

    const items: AST.ConstraintItem[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemStart = this.current;
      try {
        this.parseConstraintItem(items, owner);
      } catch (thrown) {
        this.recoverItem(thrown, itemStart);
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
   * Recovery inside a `{ }` block: past an item that failed, so one bad item
   * is one diagnostic and the block — and the declaration around it — is
   * still read. Without it the error dropped the whole declaration and its
   * own `}` was then reported as an unexpected token. A defect that is not a
   * recorded diagnostic still propagates.
   */
  private recoverItem(thrown: unknown, itemStart: number): void {
    if (!this.errorRecovery || !this.errors.includes(thrown as PCLError)) {
      throw thrown;
    }
    this.skipItem(itemStart);
    this.match(TokenType.COMMA);
  }

  /**
   * The rest of a failed item's line, brackets balanced, up to a comma or the
   * block's `}`. The end of the input — or a stop — ends it too. An item's
   * line is the one its brackets close on: `v: a ? (` … `) : (` … `)` is one
   * item over five lines, and resuming after its first `)` read the `: (`
   * that follows as a second, unrelated error.
   */
  private skipItem(itemStart: number): void {
    if (this.current === itemStart) this.advance();
    let line = this.tokens[itemStart]!.span.start.line;
    const open: TokenType[] = [];
    const consume = (token: Token): void => {
      const inside = open.length > 0;
      nestingAfter(token.type, open);
      if (inside) line = token.span.start.line;
    };
    for (let i = itemStart; i < this.current; i++) consume(this.tokens[i]!);
    while (!this.isAtEnd()) {
      const token = this.peek();
      if (token.type === TokenType.RBRACE && !open.includes(TokenType.RBRACE)) {
        return;
      }
      if (open.length === 0) {
        if (token.type === TokenType.COMMA) return;
        if (token.span.start.line > line) return;
      }
      consume(token);
      this.advance();
    }
  }

  private parseConstraintItem(
    items: AST.ConstraintItem[],
    owner: ConstraintOwner
  ): void {
    if (
      this.check(TokenType.TEMPLATE_LITERAL) ||
      this.check(TokenType.TEMPLATE_HEAD)
    ) {
      // `Only review ${Lang} code` (ADR-042 D7): the same sentence,
      // folded from file and module constants, bound or not.
      const template = this.grouped(() => this.parseTemplateLiteral());
      const contract = this.match(TokenType.ARROW)
        ? this.parseIdentifier()
        : null;
      items.push({
        kind: 'TemplateConstraint',
        template,
        contract,
        span: this.makeSpan(
          template.span.start,
          (contract ?? template).span.end
        ),
      });
    } else if (this.check(TokenType.STRING)) {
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
      const op = this.parseComparisonOperator(field.name, owner);
      this.refuseMissingBound(field.name, op);
      const value = this.parseExpression();
      items.push({
        kind: 'ExprConstraint',
        field,
        op,
        value,
        span: this.makeSpan(field.span.start, value.span.end),
      });
    } else {
      this.error(`Unexpected token in constraint block: ${this.peek().value}`);
    }
  }

  /**
   * `constraints: [...]` and `tags: [...]` — the same node as the brace form,
   * so the runtime applies them identically. Without this the list spelling
   * would parse as an unread property and silently do nothing.
   *
   * `skills: [ … ]` is **not** the brace form written inline (ADR-081 D1,
   * D2): the brackets list references — bare skill names and quoted
   * references — and produce only `SkillReference` items, which the loader
   * resolves; `skills { … }` describes, and produces only prose.
   */
  private parseInlineBlock(
    keyword: string
  ): AST.SkillBlock | AST.ConstraintBlock | AST.TagBlock {
    if (keyword === 'skills') return this.parseSkillReferenceList();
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

  /**
   * `skills: [ python-basics, "stdlib/languages/python-expert", … ]`
   * (ADR-081 D1): every item a `SkillReference`. A quoted item keeps its text
   * as written, judged by the analyzer against the reference forms (a
   * description is refused there, `E_SEMANTIC_222`, with its span intact for
   * the editor's quick fix). A bare item is the longest run of **contiguous**
   * name pieces — identifiers, keywords, integers, hyphens — whose source text
   * must be a skill name; anything else written bare is refused here
   * (`E_SEMANTIC_128`), with the correction its shape calls for, and dropped.
   * No lexer change and no reserved word: `skills` `:` `[` decides.
   */
  private parseSkillReferenceList(): AST.SkillBlock {
    const start = this.peek().span.start;
    this.advance(); // skills
    this.expect(TokenType.COLON, 'Expected ":"');
    this.expect(TokenType.LBRACKET, 'Expected "["');

    const items: AST.SkillReference[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      if (this.check(TokenType.STRING)) {
        const token = this.advance();
        items.push({
          kind: 'SkillReference',
          specifier: token.value,
          quoted: true,
          span: token.span,
        });
      } else if (BARE_SKILL_PIECES.has(this.peek().type)) {
        const item = this.parseBareSkillReference();
        if (item !== null) items.push(item);
      } else {
        this.error(
          `Expected a skill reference in skills: [ … ], found "${this.peek().value}": write a skill name (python-basics) or a quoted reference ("stdlib/languages/python-expert", "./skills/review/SKILL.md"); a description is written skills { "…" }`
        );
      }
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RBRACKET, 'Expected "]" to close skills: [ … ]');
    this.consumeOptionalSemicolon();
    return {
      kind: 'SkillBlock',
      items,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * One bare item of `skills: [ … ]`: the tokens up to the next `,` or `]`,
   * read as the source text they cover. A skill name when its pieces are
   * contiguous and the text is one (`SKILL_NAME`, 64 characters at most);
   * refused otherwise (`E_SEMANTIC_128`), and null.
   */
  private parseBareSkillReference(): AST.SkillReference | null {
    const first = this.peek();
    let last = first;
    let contiguous = true;
    let pieces = true;
    while (
      !this.check(TokenType.COMMA) &&
      !this.check(TokenType.RBRACKET) &&
      !this.check(TokenType.STRING) &&
      !this.isAtEnd() &&
      BARE_SKILL_PIECES.has(this.peek().type)
    ) {
      const token = this.advance();
      if (token !== first && token.span.start.offset !== last.span.end.offset) {
        contiguous = false;
      }
      if (!NAME_PIECES.has(token.type)) pieces = false;
      last = token;
    }
    const span = this.makeSpan(first.span.start, last.span.end);
    const text = this.input.slice(
      first.span.start.offset,
      last.span.end.offset
    );
    if (contiguous && pieces && isSkillName(text)) {
      return { kind: 'SkillReference', specifier: text, quoted: false, span };
    }
    this.refuse(skillBareNameRefusal(text, !contiguous, span));
    return null;
  }

  private parseTagBlock(): AST.TagBlock {
    const start = this.peek().span.start;
    this.expectKeyword('tags');
    this.expect(TokenType.LBRACE, 'Expected "{" after "tags"');

    const items: AST.TagItem[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      origin: { kind: 'file' },
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `{ query: String, limit: Int? }` — named fields with declared types. */
  private parseCapabilityShape(): AST.CapabilityShape {
    const start = this.peek().span.start;
    this.expect(TokenType.LBRACE, 'Expected "{" to open the shape');

    const fields: AST.CapabilityField[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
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
          // A block names what the model produces; only a persona `fn` binds
          // an argument to a parameter (ADR-043 D3).
          bound: null,
          span: this.makeSpan(fieldStart, this.previous().span.end),
        });
        if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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

  // ── access { } (ADR-015) ───────────────────────────────────────────────────

  /** The current token is the word `word`, reserved or not. */
  private checkWord(word: string): boolean {
    const token = this.peek();
    return (
      (token.type === TokenType.IDENTIFIER ||
        token.type === TokenType.KEYWORD) &&
      token.value === word
    );
  }

  /**
   * A word in an `access` or `approval` block, reserved or not (`topic`, `as`
   * are keywords). An all-uppercase word lexes as PERSONA_ID — `capability
   * WEB_SEARCH`, `agent(QA)` — and is a name here as in `parseIdentifier`.
   */
  private parseAccessWord(what: string): AST.Identifier {
    const token = this.peek();
    if (
      token.type !== TokenType.IDENTIFIER &&
      token.type !== TokenType.KEYWORD &&
      token.type !== TokenType.PERSONA_ID
    ) {
      this.error(`Expected ${what}`);
    }
    this.advance();
    return { kind: 'Identifier', name: token.value, span: token.span };
  }

  /**
   * `access { path { … } url { … } subject: verified_by "id" on_request }`.
   *
   * Parsed generically and checked by the analyzer against the closed
   * vocabulary of `src/access/vocabulary.ts`: a misspelt kind or predicate
   * reaches the analyzer as the word written, with its span, rather than as an
   * "Unexpected token" the author cannot map to the rule they meant.
   */
  /**
   * `memory { key: value … }` / `share { … }` — raw settings (ADR-020);
   * `retrieval { }` (ADR-066) and `meta { }` (ADR-085) share the shape.
   */
  private parseSettingsBlock(
    which: 'memory' | 'share' | 'retrieval' | 'meta'
  ):
    | AST.PersonaMemoryDeclaration
    | AST.PersonaShareDeclaration
    | AST.PersonaRetrievalDeclaration
    | AST.PersonaMetaDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `memory` / `share`
    this.expect(TokenType.LBRACE, `Expected "{" after "${which}"`);
    const entries: AST.SettingEntry[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const entryStart = this.peek().span.start;
        const key = this.parseIdentifier();
        this.expect(TokenType.COLON, `Expected ":" after "${key.name}"`);
        const value = this.parseSettingValue();
        entries.push({
          kind: 'SettingEntry',
          key,
          value,
          span: this.makeSpan(entryStart, this.previous().span.end),
        });
        this.match(TokenType.COMMA);
        this.consumeOptionalSemicolon();
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }
    this.expect(TokenType.RBRACE, `Expected "}" to end "${which}"`);
    this.consumeOptionalSemicolon();

    return {
      kind:
        which === 'memory'
          ? 'PersonaMemoryDeclaration'
          : which === 'share'
            ? 'PersonaShareDeclaration'
            : which === 'retrieval'
              ? 'PersonaRetrievalDeclaration'
              : 'PersonaMetaDeclaration',
      entries,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * One value of a settings block: a word, a number, a string, a duration
   * (`30d`), a list, or a call (`similar(0.9)`, `disk(retain: 30d)`).
   */
  private parseSettingValue(): AST.SettingValue {
    const token = this.peek();
    const start = token.span.start;

    if (token.type === TokenType.STRING) {
      const literal = this.parseStringLiteral();
      return {
        kind: 'SettingString',
        value: literal.value,
        span: literal.span,
      };
    }

    if (
      token.type === TokenType.NUMBER_INT ||
      token.type === TokenType.NUMBER_FLOAT
    ) {
      const unit = this.peekNext();
      if (
        unit !== undefined &&
        (unit.type === TokenType.IDENTIFIER ||
          unit.type === TokenType.PERSONA_ID) &&
        (DURATION_UNITS as readonly string[]).includes(unit.value.toLowerCase())
      ) {
        const duration = this.parseDurationLiteral();
        return { kind: 'SettingDuration', duration, span: duration.span };
      }
      const number = this.parseNumberLiteral();
      return { kind: 'SettingNumber', value: number.value, span: number.span };
    }

    if (this.match(TokenType.LBRACKET)) {
      const items: AST.SettingValue[] = [];
      while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
        items.push(this.parseSettingValue());
        if (!this.match(TokenType.COMMA)) break;
      }
      this.expect(TokenType.RBRACKET, 'Expected "]" to end the list');
      return {
        kind: 'SettingList',
        items,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    const name = this.parseIdentifier();
    if (!this.match(TokenType.LPAREN)) {
      return { kind: 'SettingWord', name: name.name, span: name.span };
    }
    const args: AST.SettingArgument[] = [];
    while (!this.check(TokenType.RPAREN) && !this.isAtEnd()) {
      const argStart = this.peek().span.start;
      let argName: string | null = null;
      if (
        (this.check(TokenType.IDENTIFIER) ||
          this.check(TokenType.KEYWORD) ||
          this.check(TokenType.PERSONA_ID)) &&
        this.peekNext()?.type === TokenType.COLON
      ) {
        argName = this.advance().value;
        this.advance(); // `:`
      }
      const value = this.parseSettingValue();
      args.push({
        kind: 'SettingArgument',
        name: argName,
        value,
        span: this.makeSpan(argStart, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(
      TokenType.RPAREN,
      `Expected ")" after the arguments of "${name.name}"`
    );
    return {
      kind: 'SettingCall',
      name: name.name,
      arguments: args,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  // ── approval { } (ADR-031) ───────────────────────────────────────────────

  /**
   * `approval { default within 15m  role("x")  capability Deploy within 5m
   * agent(Reviewer)  rule prod_write  handover gaining requester }`.
   *
   * Parsed generically, like `access { }`: the words reach the analyzer as
   * written, with their spans, and the closed vocabulary is checked there
   * (`E_SEMANTIC_094`), not reported as an unexpected token.
   */
  private parsePersonaApprovalDeclaration(): AST.PersonaApprovalDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `approval`
    this.expect(TokenType.LBRACE, 'Expected "{" after "approval"');

    let defaultWithin: AST.DurationLiteral | null = null;
    let decider: AST.ApprovalDecider | null = null;
    const entries: AST.ApprovalEntry[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }

        if (this.checkWord('default')) {
          const at = this.peek();
          this.advance();
          if (!this.checkWord('within')) {
            this.error(
              'Expected "within <duration>" after "default", e.g. default within 15m'
            );
          }
          this.advance();
          if (defaultWithin !== null) {
            this.errorAt(
              '"default within" is declared twice in this approval block',
              at.span
            );
          }
          defaultWithin = this.parseDurationLiteral();
          continue;
        }

        if (this.checkApprovalDecider()) {
          const at = this.peek();
          const parsed = this.parseApprovalDecider();
          if (decider !== null) {
            this.errorAt(
              'The approval block declares its decider twice: write one of role("…"), agent(Persona) or requester',
              at.span
            );
          }
          decider = parsed;
          continue;
        }

        entries.push(this.parseApprovalEntry());
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the approval block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaApprovalDeclaration',
      defaultWithin,
      decider,
      entries,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `capability Deploy [within 15m] [role("x") | agent(P) | requester]`, in either order. */
  private parseApprovalEntry(): AST.ApprovalEntry {
    const start = this.peek().span.start;
    const target = this.parseAccessWord('capability, rule or handover');
    const nameToken = this.peek();
    let name = this.parseAccessWord(`a name after "${target.name}"`);
    // `capability ns::Deploy`: a qualified capability name.
    while (this.check(TokenType.COLON_COLON)) {
      this.advance();
      const part = this.parseAccessWord('a name after "::"');
      name = {
        kind: 'Identifier',
        name: `${name.name}::${part.name}`,
        span: this.makeSpan(nameToken.span.start, part.span.end),
      };
    }

    let within: AST.DurationLiteral | null = null;
    let decider: AST.ApprovalDecider | null = null;
    for (;;) {
      if (this.checkWord('within')) {
        const at = this.peek();
        this.advance();
        if (within !== null)
          this.errorAt('"within" is written twice for this entry', at.span);
        within = this.parseDurationLiteral();
        continue;
      }
      if (this.checkApprovalDecider()) {
        const at = this.peek();
        const parsed = this.parseApprovalDecider();
        if (decider !== null) {
          this.errorAt(
            'An approval entry carries at most one decider: role("…"), agent(Persona) or requester (ADR-038)',
            at.span
          );
        }
        decider = parsed;
        continue;
      }
      break;
    }

    return {
      kind: 'ApprovalEntry',
      target,
      name,
      within,
      decider,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * Whether the next tokens open a decider. Contextual words, told apart by
   * what follows: `role(` and `agent(`, or a bare `requester`.
   */
  private checkApprovalDecider(): boolean {
    return (
      this.checkContextual('role', TokenType.LPAREN) ||
      this.checkContextual('agent', TokenType.LPAREN) ||
      this.checkWord('requester')
    );
  }

  /** `role("release-manager")`, `agent(Reviewer)` or `requester` (ADR-038). */
  private parseApprovalDecider(): AST.ApprovalDecider {
    const start = this.peek().span.start;
    const word = this.advance().value;
    if (word === 'requester') {
      return {
        kind: 'ApprovalRequester',
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    if (word === 'agent') {
      this.expect(TokenType.LPAREN, 'Expected "(" after "agent"');
      const nameToken = this.peek();
      let persona = this.parseAccessWord(
        'the persona that decides, e.g. agent(SafetyReviewer)'
      );
      // `agent(ns::Reviewer)`: a persona declared in a module.
      while (this.check(TokenType.COLON_COLON)) {
        this.advance();
        const part = this.parseAccessWord('a name after "::"');
        persona = {
          kind: 'Identifier',
          name: `${persona.name}::${part.name}`,
          span: this.makeSpan(nameToken.span.start, part.span.end),
        };
      }
      this.expect(
        TokenType.RPAREN,
        'Expected ")" after the persona: agent(SafetyReviewer) names one persona'
      );
      return {
        kind: 'ApprovalAgent',
        persona,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    this.expect(TokenType.LPAREN, 'Expected "(" after "role"');
    if (!this.check(TokenType.STRING)) {
      this.error('Expected the role as a string, e.g. role("release-manager")');
    }
    const value = this.parseStringLiteral();
    this.expect(TokenType.RPAREN, 'Expected ")" after the role');
    return {
      kind: 'ApprovalRole',
      value,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `approval("reason", 30m, role("x") | agent(P) | requester)`, `within` optional (ADR-031, ADR-038). */
  private parseWorkflowApprovalStep(start: Position): AST.WorkflowApprovalExpr {
    this.advance(); // `approval`
    this.expect(TokenType.LPAREN, 'Expected "(" after "approval"');
    if (!this.check(TokenType.STRING)) {
      this.error(
        'Expected the reason the decider reads first, e.g. approval("release to production", 30m, role("release-manager"))'
      );
    }
    const reason = this.parseStringLiteral();
    let within: AST.DurationLiteral | null = null;
    let decider: AST.ApprovalDecider | null = null;
    while (this.match(TokenType.COMMA)) {
      if (this.checkApprovalDecider()) {
        const at = this.peek();
        const parsed = this.parseApprovalDecider();
        if (decider !== null) {
          this.errorAt(
            'An approval step carries at most one decider: role("…"), agent(Persona) or requester (ADR-038)',
            at.span
          );
        }
        decider = parsed;
        continue;
      }
      const at = this.peek();
      const duration = this.parseDurationLiteral();
      if (within !== null)
        this.errorAt('The step names two durations', at.span);
      within = duration;
    }
    this.expect(TokenType.RPAREN, 'Expected ")" to end the approval step');
    return {
      kind: 'WorkflowApprovalExpr',
      reason,
      within,
      decider,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parsePersonaAccessDeclaration(): AST.PersonaAccessDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `access`
    this.expect(TokenType.LBRACE, 'Expected "{" after "access"');

    const blocks: AST.AccessKindBlock[] = [];
    const subjects: AST.AccessSubjectDeclaration[] = [];
    let auditValues: AST.BooleanLiteral | null = null;

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }

        if (this.checkContextual('subject', TokenType.COLON)) {
          subjects.push(this.parseAccessSubject());
          continue;
        }

        if (this.checkContextual('audit_values', TokenType.COLON)) {
          this.advance();
          this.advance(); // :
          const token = this.peek();
          if (token.type !== TokenType.BOOLEAN) {
            this.error('Expected true or false after "audit_values:"');
          }
          this.advance();
          auditValues = {
            kind: 'BooleanLiteral',
            value: token.value === 'true',
            span: token.span,
          };
          continue;
        }

        blocks.push(this.parseAccessKindBlock());
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the access block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'PersonaAccessDeclaration',
      blocks,
      subjects,
      auditValues,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `subject: verified_by "scope.in-domain" on_request` (ADR-015 D7). */
  private parseAccessSubject(): AST.AccessSubjectDeclaration {
    const start = this.peek().span.start;
    this.advance(); // subject
    this.advance(); // :
    if (!this.checkWord('verified_by')) {
      this.error(
        'Expected verified_by "<verifier.id>" after "subject:" — a subject is decided by a verifier, never by the file'
      );
    }
    this.advance();
    if (!this.check(TokenType.STRING)) {
      this.error(
        'Expected a verifier identifier string, e.g. verified_by "scope.in-domain"'
      );
    }
    const verifier = this.parseStringLiteral();
    const stage = this.parseAccessWord(
      'the stage the subject is verified at: on_request'
    );
    this.consumeOptionalSemicolon();
    return {
      kind: 'AccessSubjectDeclaration',
      verifier,
      stage,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `path { platform: posix  allow read under "/srv" }`, `resource K { … }`. */
  private parseAccessKindBlock(): AST.AccessKindBlock {
    const start = this.peek().span.start;
    const resource = this.parseAccessWord(
      'a resource kind (path, url, host, port, protocol, endpoint, resource, topic), "subject:" or "audit_values:"'
    );
    const namespace = this.check(TokenType.LBRACE)
      ? null
      : this.parseAccessWord(`"{" or a namespace after "${resource.name}"`);
    this.expect(
      TokenType.LBRACE,
      `Expected "{" to open the ${resource.name} block`
    );

    const settings: AST.AccessSetting[] = [];
    const rules: AST.AccessRuleDeclaration[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }
        if (this.checkWord('allow') || this.checkWord('deny')) {
          rules.push(this.parseAccessRule());
          continue;
        }

        const settingStart = this.peek().span.start;
        const name = this.parseAccessWord(
          `allow, deny, or a setting of the ${resource.name} block`
        );
        let value: AST.Identifier | readonly AST.StringLiteral[];
        if (this.match(TokenType.COLON)) {
          value = this.parseAccessWord(`a value for "${name.name}"`);
        } else if (this.check(TokenType.LBRACKET)) {
          this.advance();
          const items: AST.StringLiteral[] = [];
          while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
            if (!this.check(TokenType.STRING)) {
              this.error(`Expected a string in the "${name.name}" list`);
            }
            items.push(this.parseStringLiteral());
            if (!this.match(TokenType.COMMA)) break;
          }
          this.expect(TokenType.RBRACKET, `Expected "]" to end "${name.name}"`);
          value = items;
        } else {
          this.error(
            `Expected allow, deny, or a setting (platform: posix, path_case: insensitive, vocabulary [ … ]) in the ${resource.name} block`
          );
        }
        settings.push({
          kind: 'AccessSetting',
          name,
          value,
          span: this.makeSpan(settingStart, this.previous().span.end),
        });
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(
      TokenType.RBRACE,
      `Expected "}" to end the ${resource.name} block`
    );

    return {
      kind: 'AccessKindBlock',
      resource,
      namespace,
      settings,
      rules,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `allow [read|write] clause+ [resolve_with "id"] [as name]`. */
  private parseAccessRule(): AST.AccessRuleDeclaration {
    const start = this.peek().span.start;
    const effect = this.advance().value as 'allow' | 'deny';

    const mode =
      this.checkWord('read') || this.checkWord('write')
        ? this.parseAccessWord('read or write')
        : null;

    const clauses: AST.AccessClauseDeclaration[] = [];
    while (
      !this.isAtEnd() &&
      (this.peek().type === TokenType.IDENTIFIER ||
        this.peek().type === TokenType.KEYWORD) &&
      (ACCESS_PREDICATES as readonly string[]).includes(this.peek().value)
    ) {
      clauses.push(this.parseAccessClause());
    }

    let resolver: AST.StringLiteral | null = null;
    if (this.checkWord('resolve_with')) {
      this.advance();
      if (!this.check(TokenType.STRING)) {
        this.error(
          'Expected a resolver identifier string, e.g. resolve_with "fs.realpath-inside-root"'
        );
      }
      resolver = this.parseStringLiteral();
    }

    let name: AST.Identifier | null = null;
    if (this.checkWord('as')) {
      this.advance();
      name = this.parseIdentifier();
    }

    if (
      !this.check(TokenType.RBRACE) &&
      !this.check(TokenType.SEMICOLON) &&
      !this.check(TokenType.COMMA) &&
      !this.checkWord('allow') &&
      !this.checkWord('deny') &&
      !(
        this.peekNext()?.type === TokenType.COLON ||
        this.peekNext()?.type === TokenType.LBRACKET
      )
    ) {
      this.error(
        `Expected a predicate (${ACCESS_PREDICATES.join(', ')}), resolve_with, as, or the end of the rule`
      );
    }
    if (!this.match(TokenType.SEMICOLON)) this.match(TokenType.COMMA);

    return {
      kind: 'AccessRuleDeclaration',
      effect,
      mode,
      clauses,
      resolver,
      name,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseAccessClause(): AST.AccessClauseDeclaration {
    const start = this.peek().span.start;
    const predicate = this.parseAccessWord('a predicate');
    let operand: AST.AccessOperand | null = null;

    if (this.check(TokenType.STRING)) {
      operand = this.parseStringLiteral();
    } else if (this.isAccessNumber()) {
      operand = this.parseAccessNumberOrRange();
    } else if (this.check(TokenType.LBRACKET)) {
      const listStart = this.peek().span.start;
      this.advance();
      const items: (
        | AST.StringLiteral
        | AST.NumberLiteral
        | AST.AccessRangeOperand
      )[] = [];
      while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
        if (this.check(TokenType.STRING)) {
          items.push(this.parseStringLiteral());
        } else if (this.isAccessNumber()) {
          items.push(this.parseAccessNumberOrRange());
        } else {
          this.error(
            `Expected a string or a number in the ${predicate.name} list`
          );
        }
        if (!this.match(TokenType.COMMA)) break;
      }
      this.expect(
        TokenType.RBRACKET,
        `Expected "]" to end the ${predicate.name} list`
      );
      operand = {
        kind: 'AccessListOperand',
        items,
        span: this.makeSpan(listStart, this.previous().span.end),
      };
    }

    return {
      kind: 'AccessClauseDeclaration',
      predicate,
      operand,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private isAccessNumber(): boolean {
    return [
      TokenType.NUMBER_INT,
      TokenType.NUMBER_FLOAT,
      TokenType.NUMBER_HEX,
      TokenType.NUMBER_BINARY,
      TokenType.NUMBER_OCTAL,
    ].some((type) => this.check(type));
  }

  /** `443`, or `1024..65535`. */
  private parseAccessNumberOrRange():
    | AST.NumberLiteral
    | AST.AccessRangeOperand {
    const start = this.peek().span.start;
    const min = this.parseNumberLiteral();
    if (!this.match(TokenType.DOT_DOT)) return min;
    if (!this.isAccessNumber()) {
      this.error('Expected the upper bound of the range, e.g. 1024..65535');
    }
    const max = this.parseNumberLiteral();
    return {
      kind: 'AccessRangeOperand',
      min,
      max,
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

    // A setting written twice is refused, never overwritten in silence:
    // `route: cost  route: latency` used to keep `latency` and say nothing.
    const written = new Set<string>();
    const refuseRepeat = (key: AST.Identifier): void => {
      if (!written.has(key.name)) {
        written.add(key.name);
        return;
      }
      this.errors.push(
        createError(
          ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
          `providers { } declares ${key.name} twice, and only one can apply\n\n` +
            `Suggestion: Keep one ${key.name}: the block describes one mechanism`,
          { span: key.span }
        )
      );
    };

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const entryStart = this.peek().span.start;
        const key = this.parseIdentifier();
        if (
          ['order', 'route', 'retries', 'quorum', 'fuse'].includes(key.name)
        ) {
          refuseRepeat(key);
        }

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
              // `route: table("…", sha256: "…")` (ADR-067 D4), else a word.
              value: this.checkContextual('table', TokenType.LPAREN)
                ? this.parsePinnedTableReference()
                : this.parseIdentifier(),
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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

  /**
   * `@onActivate(notify)` — a hook names the one capability it triggers
   * (ADR-027 D1).
   *
   * `@onActivate { … }` and `@onError(e) { … }` — the bodies the old
   * documentation taught — are read to the end of their block so the
   * analyzer refuses them **on the block** (`E_SEMANTIC_075`), naming the
   * declarative form, instead of the parser stopping at the first token it
   * did not expect.
   */
  private parseHookDeclaration(): AST.HookDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `@`
    const hookType = this.advance().value as AST.HookDeclaration['hookType'];

    if (this.check(TokenType.LPAREN) && !this.hookHasBody()) {
      this.advance(); // `(`
      // `parseIdentifier`'s set: a capability may be called `audit` or
      // `trace`, which the lexer classifies as keywords.
      if (
        !this.check(TokenType.IDENTIFIER) &&
        !this.check(TokenType.PERSONA_ID) &&
        !this.check(TokenType.KEYWORD)
      ) {
        this.error(
          `@${hookType}() names the one capability it triggers, e.g. @${hookType}(notify)`
        );
      }
      const capability = this.parseIdentifier();
      if (this.check(TokenType.COMMA)) {
        this.error(
          `@${hookType} triggers exactly one capability; declare a second hook entity or one capability that does both`
        );
      }
      this.expect(
        TokenType.RPAREN,
        `Expected ")" after the capability @${hookType} triggers`
      );
      this.consumeOptionalSemicolon();
      return {
        kind: 'HookDeclaration',
        hookType,
        capability,
        body: null,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // The refused body form: parameters, if any, then the block.
    if (this.check(TokenType.LPAREN)) this.parseParameterList();
    if (!this.check(TokenType.LBRACE)) {
      this.error(
        `@${hookType} names the capability it triggers, e.g. @${hookType}(notify)`
      );
    }
    const body = this.parseBlockStatement();
    return {
      kind: 'HookDeclaration',
      hookType,
      capability: null,
      body,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** True when the `(` here is a parameter list followed by a `{` body. */
  private hookHasBody(): boolean {
    let depth = 0;
    for (let i = this.current; i < this.tokens.length; i++) {
      const type = this.tokens[i]!.type;
      if (type === TokenType.EOF) return false;
      if (type === TokenType.LPAREN) depth++;
      if (type === TokenType.RPAREN && --depth === 0) {
        return this.tokens[i + 1]?.type === TokenType.LBRACE;
      }
    }
    return false;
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
      const itemAt = this.current;
      try {
        const member = this.parseTeamMember();
        if (member) {
          members.push(member);
        }
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
    // Hook declarations (ADR-027), before the decorators — see the persona.
    if (this.isHookAt()) return this.parseHookDeclaration();
    if (this.isRiskAt()) return this.parseRiskDeclaration();

    const decorators = this.parseDecorators();
    if (this.check(TokenType.RBRACE)) {
      this.refuseDanglingDecorators(decorators);
      return null;
    }
    const member = this.parseTeamMemberAfter(decorators);
    this.refuseUncarriedDecorators(decorators, member);
    return member;
  }

  private parseTeamMemberAfter(
    decorators: AST.Decorator[]
  ): AST.TeamMember | null {
    if (this.isParamStart()) return this.refuseMisplacedParam('a team body');
    if (this.isSlotStart()) return this.refuseMisplacedSlot('a team body');
    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators, 'a team body');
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

    // `config { … }` — a block the older documentation taught. A team has no
    // config: its settings are its clauses (ADR-076 D3). The block is passed
    // over here, braces balanced, so the rest of the body still reads, and
    // kept as the `config` property it stands for: the analyzer names it
    // (E_SEMANTIC_139) and `Runtime.load` refuses a team carrying it.
    if (this.checkRefusedSpelling('config', TokenType.LBRACE)) {
      return this.parseTeamConfigBlock(decorators);
    }

    // `topic`, `timeout` and `retry` are lexer keywords; the `:` lookahead
    // keeps any other use of the word a property, as `weights` does below.
    if (
      this.checkKeyword('topic') &&
      this.peekNext()?.type === TokenType.COLON
    ) {
      return this.parseTeamTopicDeclaration();
    }

    if (
      this.checkKeyword('timeout') &&
      this.peekNext()?.type === TokenType.COLON
    ) {
      return this.parseTeamTimeoutDeclaration();
    }

    if (
      this.checkKeyword('retry') &&
      this.peekNext()?.type === TokenType.COLON
    ) {
      return this.parseTeamRetryDeclaration();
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
    // `weights: table("…", sha256: "…")` (ADR-067 D5): the token after the
    // colon decides, so `weights:` with any other value stays the plain
    // property the analyzer refuses.
    if (
      this.checkKeyword('weights') &&
      this.peekNext()?.type === TokenType.COLON &&
      this.peekAhead(2)?.value === 'table' &&
      this.peekAhead(3)?.type === TokenType.LPAREN
    ) {
      const start = this.peek().span.start;
      this.advance(); // `weights`
      this.advance(); // `:`
      const table = this.parsePinnedTableReference();
      this.consumeOptionalSemicolon();
      return {
        kind: 'TeamWeightsTableDeclaration',
        table,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // `retrieval { }` and `meta { }` are a persona's (ADR-066, ADR-085).
    if (this.misplacedPersonaBlock()) return null;

    // Property
    return this.parseValuedProperty(decorators, this.parseModifiers());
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

  /** `topic: "…"` — what `merge: debate` presents its positions under. */
  private parseTeamTopicDeclaration(): AST.TeamTopicDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('topic');
    this.expect(TokenType.COLON, 'Expected ":" after "topic"');
    if (!this.check(TokenType.STRING)) {
      this.error('A team topic is a string, e.g. topic: "the release plan"');
    }
    const topic = this.parseStringLiteral();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamTopicDeclaration',
      topic,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `timeout: 45s` — the per-attempt budget of a member and of a strategy. */
  private parseTeamTimeoutDeclaration(): AST.TeamTimeoutDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('timeout');
    this.expect(TokenType.COLON, 'Expected ":" after "timeout"');
    const duration = this.parseDurationLiteral();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamTimeoutDeclaration',
      duration,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `retry: 2` or `retry: { … }` — more attempts of one member that failed
   * transiently, before the quorum (ADR-050 D2). The value is read by
   * {@link parseRetryValue}, the function the workflow `retry:` uses.
   */
  private parseTeamRetryDeclaration(): AST.TeamRetryDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('retry');
    this.expect(TokenType.COLON, 'Expected ":" after "retry"');
    const config = this.parseRetryValue();
    this.consumeOptionalSemicolon();

    return {
      kind: 'TeamRetryDeclaration',
      config,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `config { … }` in a team body, passed over and kept as the property
   * `config` with no value. Nothing inside it is read: none of it would be
   * applied, and reading it as clauses would make the block a second
   * spelling of the body (ADR-076 D3).
   */
  private parseTeamConfigBlock(
    decorators: AST.Decorator[]
  ): AST.PropertyDeclaration {
    const name = this.advance(); // `config`
    const open: TokenType[] = [];
    nestingAfter(this.advance().type, open); // `{`
    while (open.length > 0 && !this.isAtEnd()) {
      nestingAfter(this.advance().type, open);
    }
    if (open.length > 0) this.error('Expected "}" to end the config block');
    return {
      kind: 'PropertyDeclaration',
      decorators,
      modifiers: [],
      name: { kind: 'Identifier', name: name.value, span: name.span },
      optional: false,
      type: null,
      initializer: null,
      span: this.makeSpan(name.span.start, this.previous().span.end),
    };
  }

  private parseTeamQuorumDeclaration(): AST.TeamQuorumDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('quorum');
    // `quorum 2` and `quorum: 2` name a count without the team it is a
    // share of; the runtime needs both (ADR-076 D3).
    const quorumFix = 'quorum is required/total: `quorum: 2/3`';
    if (!this.check(TokenType.COLON)) {
      this.refuseWithFix(
        '`quorum` takes ":" and a share of the team',
        quorumFix,
        this.peek().span
      );
    }
    this.advance(); // `:`

    const required = this.parseNumberLiteral();
    if (!this.check(TokenType.SLASH)) {
      this.refuseWithFix(
        '`quorum` is a share of the team, not a count',
        quorumFix,
        this.peek().span
      );
    }
    this.advance(); // `/`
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
      const itemAt = this.current;
      try {
        const entryStart = this.peek().span.start;
        const topic = this.check(TokenType.STRING)
          ? this.parseStringLiteral()
          : this.parseIdentifier();
        this.expect(
          TokenType.COLON,
          'Expected ":" after the delegated subject'
        );
        const member = this.parsePersonaReference();
        entries.push({
          kind: 'TeamDelegateEntry',
          topic,
          member,
          span: this.makeSpan(entryStart, this.previous().span.end),
        });
        if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
  /**
   * `table("./policies/x.json", sha256: "…")` (ADR-067 D1). The parser reads
   * no file: the path and the pin are judged by the analyzer, the text is
   * read by the loader.
   */
  private parsePinnedTableReference(): AST.PinnedTableReference {
    const start = this.peek().span.start;
    this.advance(); // contextual `table`
    this.expect(TokenType.LPAREN, 'Expected "(" after "table"');
    const path = this.parseStringLiteral();
    this.expect(
      TokenType.COMMA,
      'Expected ", sha256: "…"" after the table\'s path: a table is pinned by the SHA-256 pcl fit printed'
    );
    const key = this.parseIdentifier();
    if (key.name !== 'sha256') {
      this.error(
        'Expected sha256: "…" — a table is pinned by the SHA-256 pcl fit printed'
      );
    }
    this.expect(TokenType.COLON, 'Expected ":" after "sha256"');
    const sha256 = this.parseStringLiteral();
    this.match(TokenType.COMMA);
    this.expect(TokenType.RPAREN, 'Expected ")" to end table(…)');
    return {
      kind: 'PinnedTableReference',
      path,
      sha256,
      text: null,
      file: null,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private parseTeamWeightsDeclaration(): AST.TeamWeightsDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('weights');
    this.expect(TokenType.LBRACE, 'Expected "{" after "weights"');

    const entries: AST.TeamWeightEntry[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const entryStart = this.peek().span.start;
        // A member may be named by its path, as in `members:` (ADR-041 D3).
        const member = this.parseReferenceName();
        this.expect(TokenType.COLON, 'Expected ":" after the weighted member');
        const weight = this.parseNumberLiteral();
        entries.push({
          kind: 'TeamWeightEntry',
          member,
          weight,
          span: this.makeSpan(entryStart, this.previous().span.end),
        });
        if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      const itemAt = this.current;
      try {
        const memberStart = this.peek().span.start;

        if (this.checkKeyword('const') && this.isBindingStart()) {
          this.refuseMisplacedConst('a router body');
          continue;
        }
        if (this.isParamStart()) {
          this.refuseMisplacedParam('a router body');
          continue;
        }
        if (this.isSlotStart()) {
          this.refuseMisplacedSlot('a router body');
          continue;
        }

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

        // A chain of backups is resilience, and it lives where a failure is
        // seen: a workflow's `fallback:`, or `providers { }` (ADR-076 D2).
        if (this.checkRefusedSpelling('fallback_chain', TokenType.COLON)) {
          this.refuseWithFix(
            '`fallback_chain` is not a router member',
            "A router names one `fallback:`. A chain of backups is a workflow's `fallback:`, or `providers { }` for models",
            this.peek().span
          );
        }
        if (this.misplacedPersonaBlock()) continue;
        this.error('Expected "rules" or "fallback" in a router body');
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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

  /**
   * `experiment Onboarding { assign_by: caller  seed: "2026-12"  arms {
   * control: WelcomeV1 90%  treatment: WelcomeV2 10% } }` (ADR-067 D6).
   *
   * Parsed as written: a member repeated, a share without `%`, a target
   * that is not a persona — each is the analyzer's to name, with its span.
   * A share keeps the number's own text, never a float: `12.5%` is exactly
   * 1 250 basis points.
   */
  private parseExperimentDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.ExperimentDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `experiment`
    const id = this.parseIdentifier();
    this.expect(TokenType.LBRACE, 'Expected "{" to start the experiment body');

    let assignBy: AST.Identifier | null = null;
    let seed: AST.Expression | null = null;
    const arms: AST.ExperimentArm[] = [];
    const assignBySpans: Span[] = [];
    const seedSpans: Span[] = [];
    const armsSpans: Span[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const memberStart = this.peek().span.start;
        if (this.checkContextual('assign_by', TokenType.COLON)) {
          this.advance();
          this.advance();
          const unit = this.parseIdentifier();
          if (assignBy === null) assignBy = unit;
          this.consumeOptionalSemicolon();
          assignBySpans.push(
            this.makeSpan(memberStart, this.previous().span.end)
          );
          continue;
        }
        if (this.checkContextual('seed', TokenType.COLON)) {
          this.advance();
          this.advance();
          const value = this.parseExpression();
          if (seed === null) seed = value;
          this.consumeOptionalSemicolon();
          seedSpans.push(this.makeSpan(memberStart, this.previous().span.end));
          continue;
        }
        if (this.checkContextual('arms', TokenType.LBRACE)) {
          this.advance();
          this.advance();
          const these: AST.ExperimentArm[] = [];
          while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
            these.push(this.parseExperimentArm());
            if (!this.match(TokenType.COMMA)) this.consumeOptionalSemicolon();
          }
          this.expect(TokenType.RBRACE, 'Expected "}" to end the arms');
          this.consumeOptionalSemicolon();
          if (armsSpans.length === 0) arms.push(...these);
          armsSpans.push(this.makeSpan(memberStart, this.previous().span.end));
          continue;
        }
        this.error('Expected assign_by, seed or arms in an experiment body');
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the experiment body');
    this.consumeOptionalSemicolon();

    return {
      kind: 'ExperimentDeclaration',
      decorators,
      modifiers,
      id,
      assignBy,
      seed,
      arms,
      assignBySpans,
      seedSpans,
      armsSpans,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /** `control: WelcomeV1 90%`. */
  private parseExperimentArm(): AST.ExperimentArm {
    const start = this.peek().span.start;
    const name = this.parseIdentifier();
    this.expect(TokenType.COLON, `Expected ":" after the arm "${name.name}"`);
    const target = this.parsePersonaReference();
    let share: AST.ExperimentShare | null = null;
    if (
      this.check(TokenType.NUMBER_INT) ||
      this.check(TokenType.NUMBER_FLOAT)
    ) {
      const number = this.advance();
      const percent = this.match(TokenType.PERCENT);
      share = {
        kind: 'ExperimentShare',
        raw: number.value,
        percent,
        span: this.makeSpan(number.span.start, this.previous().span.end),
      };
    }
    return {
      kind: 'ExperimentArm',
      name,
      target,
      share,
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
      const itemAt = this.current;
      try {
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
          const { values, unroutable } = this.parseRouterRuleValues();
          predicates.push({
            kind: 'RouterPredicate',
            field,
            values,
            unroutable,
            span: this.makeSpan(memberStart, this.previous().span.end),
          });
        }

        if (!this.match(TokenType.COMMA)) break;
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
   * The value of a router rule field — one, or a list of them — whatever it
   * is (ADR-076 D2, C4). A string or a bare word, followed by the end of the
   * value, is a value a routing field may hold. Anything else — `0.8`,
   * `true`, `{ a: 1 }`, `[[x]]`, `x > 1` — is kept by its **nature** and its
   * place, never as the text it would print as, so the analyzer can name the
   * field (`E_SEMANTIC_051`) instead of the parse failing on a number and the
   * rule losing its predicate.
   */
  private parseRouterRuleValues(): {
    values: AST.RouterPredicateValue[];
    unroutable: AST.RouterUnroutableValue[];
  } {
    const values: AST.RouterPredicateValue[] = [];
    const unroutable: AST.RouterUnroutableValue[] = [];
    const read = (closers: readonly TokenType[]): void => {
      const token = this.peek();
      const next = this.peekNext();
      const alone = next !== undefined && closers.includes(next.type);
      if (alone && token.type === TokenType.STRING) {
        const literal = this.parseStringLiteral();
        values.push({
          kind: 'RouterPredicateValue',
          value: literal.value,
          span: literal.span,
        });
        return;
      }
      if (alone && (isIdentifier(token) || token.type === TokenType.KEYWORD)) {
        this.advance();
        values.push({
          kind: 'RouterPredicateValue',
          value: token.value,
          span: token.span,
        });
        return;
      }
      unroutable.push(this.skipRouterValue(closers));
    };

    if (!this.check(TokenType.LBRACKET)) {
      read([TokenType.COMMA, TokenType.RBRACE]);
      return { values, unroutable };
    }
    this.advance(); // `[`
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      read([TokenType.COMMA, TokenType.RBRACKET]);
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RBRACKET, 'Expected "]" after a router value list');
    return { values, unroutable };
  }

  /**
   * Past one value a routing field cannot hold, and what it is. Bounded by
   * construction: brackets balanced, stopped at a closer of the value — `,`
   * or the rule's `}` (`]` in a list) — at depth zero, or at a closer that
   * closes nothing open; every step consumes a token, and nothing is
   * evaluated. A value with no token at all is a parse error.
   */
  private skipRouterValue(
    closers: readonly TokenType[]
  ): AST.RouterUnroutableValue {
    const first = this.peek();
    const open: TokenType[] = [];
    const skipped: Token[] = [];
    while (!this.isAtEnd()) {
      const token = this.peek();
      if (open.length === 0 && closers.includes(token.type)) break;
      if (
        open.length === 0 &&
        (token.type === TokenType.RBRACE ||
          token.type === TokenType.RBRACKET ||
          token.type === TokenType.RPAREN)
      ) {
        break;
      }
      // `topic: "a" route: X` lacks a comma: the next key is not part of
      // the value, and the missing `,` stays the parse error it is.
      if (
        open.length === 0 &&
        skipped.length > 0 &&
        (isIdentifier(token) || token.type === TokenType.KEYWORD) &&
        this.peekNext()?.type === TokenType.COLON
      ) {
        break;
      }
      nestingAfter(token.type, open);
      skipped.push(this.advance());
    }
    if (skipped.length === 0) {
      this.error('Expected a value after a router field');
    }
    return {
      kind: 'RouterUnroutableValue',
      nature: routerValueNature(skipped),
      span: this.makeSpan(first.span.start, this.previous().span.end),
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

  /**
   * `state_machine ReviewProcess { initial: … final: [ … ] max_transitions: N
   * states { … } transitions { … } on_transition { … } }` — ADR-054 D11.
   *
   * Like the router, the parser accepts the shape and **decides nothing**: a
   * member or a state written twice, an unknown state, a missing `initial`,
   * an outcome without a transition and an unreachable state are all the
   * analyzer's to refuse, with a span and a fix (E_SEMANTIC_175…183) — so a
   * file gets every diagnostic at once rather than the first one. Only a
   * token that fits no member is a parse error, and it names the six members.
   */
  private parseStateMachineDeclaration(
    decorators: AST.Decorator[],
    modifiers: AST.Modifier[]
  ): AST.StateMachineDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `state_machine`
    const id = this.parseIdentifier();
    this.expect(TokenType.LBRACE, 'Expected "{" to start state_machine body');

    let initial: AST.Identifier | null = null;
    const final: AST.Identifier[] = [];
    let maxTransitions: AST.NumberLiteral | null = null;
    const states: AST.StateMachineState[] = [];
    const transitions: AST.StateMachineTransition[] = [];
    const actions: AST.StateMachineAction[] = [];
    const members: AST.StateMachineMemberSpan[] = [];
    // The first occurrence is the one recorded; a second is kept as a span
    // only, for E_SEMANTIC_175 — never merged, never silently winning.
    const seen = new Set<AST.StateMachineMemberName>();

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }
        const memberStart = this.peek().span.start;
        const member = this.stateMachineMemberAt();
        if (member === null) {
          this.error(
            'Expected initial, final, max_transitions, states, transitions or on_transition in a state_machine body'
          );
        }
        const first = !seen.has(member!);
        seen.add(member!);
        this.advance(); // the member word

        switch (member!) {
          case 'initial': {
            this.expect(TokenType.COLON, 'Expected ":" after "initial"');
            const state = this.parseIdentifier();
            if (first) initial = state;
            break;
          }
          case 'final': {
            this.expect(TokenType.COLON, 'Expected ":" after "final"');
            const names = this.parseStateMachineNameList('final');
            if (first) final.push(...names);
            break;
          }
          case 'max_transitions': {
            this.expect(
              TokenType.COLON,
              'Expected ":" after "max_transitions"'
            );
            if (!this.check(TokenType.NUMBER_INT)) {
              this.error(
                'Expected a whole number after "max_transitions" (1 to 100)'
              );
            }
            const bound = this.parseNumberLiteral();
            if (first) maxTransitions = bound;
            break;
          }
          // A second `states`, `transitions` or `on_transition` block is
          // read too, so its entries are checked like the first's; the
          // duplicate itself is E_SEMANTIC_175 at its span.
          case 'states':
            states.push(...this.parseStateMachineStates());
            break;
          case 'transitions': {
            transitions.push(...this.parseStateMachineTransitions());
            break;
          }
          case 'on_transition': {
            actions.push(...this.parseStateMachineActions());
            break;
          }
        }
        members.push({
          name: member!,
          span: this.makeSpan(memberStart, this.previous().span.end),
        });
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end state_machine body');
    this.consumeOptionalSemicolon();

    return {
      kind: 'StateMachineDeclaration',
      decorators,
      modifiers,
      id,
      initial,
      final,
      maxTransitions,
      states,
      transitions,
      actions,
      members,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * The member a `state_machine` body item opens, or null. `initial`,
   * `final` and `max_transitions` take a `:`; `states`, `transitions` and
   * `on_transition` a `{`. `final` is a lexer keyword (a modifier elsewhere);
   * the others are identifiers, contextual here only.
   */
  private stateMachineMemberAt(): AST.StateMachineMemberName | null {
    if (this.checkContextual('initial', TokenType.COLON)) return 'initial';
    if (
      this.checkKeyword('final') &&
      this.peekNext()?.type === TokenType.COLON
    ) {
      return 'final';
    }
    if (this.checkContextual('max_transitions', TokenType.COLON)) {
      return 'max_transitions';
    }
    if (this.checkContextual('states', TokenType.LBRACE)) return 'states';
    if (this.checkContextual('transitions', TokenType.LBRACE)) {
      return 'transitions';
    }
    if (this.checkContextual('on_transition', TokenType.LBRACE)) {
      return 'on_transition';
    }
    return null;
  }

  /** `[A, B]` — state names, or a state's outcomes. */
  private parseStateMachineNameList(what: string): AST.Identifier[] {
    this.expect(TokenType.LBRACKET, `Expected "[" after "${what}:"`);
    const names: AST.Identifier[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      names.push(this.parseIdentifier());
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RBRACKET, `Expected "]" to end the "${what}" list`);
    return names;
  }

  /** `states { Draft { run: Author } Published }`. */
  private parseStateMachineStates(): AST.StateMachineState[] {
    this.expect(TokenType.LBRACE, 'Expected "{" after "states"');
    const states: AST.StateMachineState[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }
        const start = this.peek().span.start;
        const name = this.parseIdentifier();
        let run: AST.PersonaReference | null = null;
        let outcomes: AST.Identifier[] | null = null;
        const members: { name: 'run' | 'outcomes'; span: Span }[] = [];

        if (this.match(TokenType.LBRACE)) {
          try {
            while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
              if (
                this.match(TokenType.COMMA) ||
                this.match(TokenType.SEMICOLON)
              ) {
                continue;
              }
              const memberStart = this.peek().span.start;
              if (this.checkContextual('run', TokenType.COLON)) {
                this.advance();
                this.advance();
                const target = this.parsePersonaReference();
                if (run === null) run = target;
                members.push({
                  name: 'run',
                  span: this.makeSpan(memberStart, this.previous().span.end),
                });
                continue;
              }
              if (this.checkContextual('outcomes', TokenType.COLON)) {
                this.advance();
                this.advance();
                const listed = this.parseStateMachineNameList('outcomes');
                if (outcomes === null) outcomes = listed;
                members.push({
                  name: 'outcomes',
                  span: this.makeSpan(memberStart, this.previous().span.end),
                });
                continue;
              }
              this.error(
                `Expected "run:" or "outcomes:" in state "${name.name}" — a state names who runs it (a persona or a workflow, by name) and the outcomes it may answer with, nothing else`
              );
            }
          } catch (thrown) {
            // One bad member costs its state's body, never the other states:
            // skip to this body's own `}` and keep what was read.
            if (
              !this.errorRecovery ||
              !this.errors.includes(thrown as PCLError)
            ) {
              throw thrown;
            }
            this.skipToClosingBrace();
          }
          this.expect(
            TokenType.RBRACE,
            `Expected "}" to end state "${name.name}"`
          );
        }

        states.push({
          kind: 'StateMachineState',
          name,
          run,
          outcomes,
          members,
          span: this.makeSpan(start, this.previous().span.end),
        });
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }
    this.expect(TokenType.RBRACE, 'Expected "}" to end "states"');
    return states;
  }

  /** `transitions { A -> B  B -> C on ok  B -> D on [no, never] }`. */
  private parseStateMachineTransitions(): AST.StateMachineTransition[] {
    this.expect(TokenType.LBRACE, 'Expected "{" after "transitions"');
    const transitions: AST.StateMachineTransition[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }
        const start = this.peek().span.start;
        const from = this.parseIdentifier();
        this.expect(
          TokenType.ARROW,
          `Expected "->" after "${from.name}": a transition is written From -> To`
        );
        const to = this.parseIdentifier();
        let outcomes: AST.Identifier[] | null = null;
        // `on` opens the outcome clause — unless `->` follows it, in which
        // case it is a state named `on` starting the next transition.
        if (
          this.peek().type === TokenType.IDENTIFIER &&
          this.peek().value === 'on' &&
          this.peekNext()?.type !== TokenType.ARROW
        ) {
          this.advance(); // `on`
          outcomes = this.check(TokenType.LBRACKET)
            ? this.parseStateMachineNameList('on')
            : [this.parseIdentifier()];
        }
        transitions.push({
          kind: 'StateMachineTransition',
          from,
          to,
          outcomes,
          span: this.makeSpan(start, this.previous().span.end),
        });
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }
    this.expect(TokenType.RBRACE, 'Expected "}" to end "transitions"');
    return transitions;
  }

  /**
   * `on_transition { Draft -> InReview: notify_reviewers }`.
   *
   * A `( … )` after the name — the call the old documentation wrote — is
   * read, balanced, and recorded as `call` so the analyzer refuses it at its
   * span (E_SEMANTIC_182): an action names a capability, it does not call it.
   * Anything else after the `:` is a parse error.
   */
  private parseStateMachineActions(): AST.StateMachineAction[] {
    this.expect(TokenType.LBRACE, 'Expected "{" after "on_transition"');
    const actions: AST.StateMachineAction[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.match(TokenType.SEMICOLON) || this.match(TokenType.COMMA)) {
          continue;
        }
        const start = this.peek().span.start;
        const from = this.parseIdentifier();
        this.expect(
          TokenType.ARROW,
          `Expected "->" after "${from.name}": an action is written From -> To: capability`
        );
        const to = this.parseIdentifier();
        this.expect(
          TokenType.COLON,
          `Expected ":" after "${from.name} -> ${to.name}", then the capability the transition invokes`
        );
        if (!isIdentifier(this.peek())) {
          this.error(
            `Expected the name of a declared capability after "${from.name} -> ${to.name}:" — an action names a capability; a function, a block or an expression is code, which a .pcl file does not hold (ADR-026)`
          );
        }
        const capability = this.parseIdentifier();
        if (this.check(TokenType.DOT) || this.check(TokenType.COLON_COLON)) {
          this.error(
            `"${capability.name}${this.peek().value}…" after "${from.name} -> ${to.name}:" is not a capability name: an action names a declared capability of the program, never a host function`
          );
        }
        let call: Span | null = null;
        if (this.check(TokenType.LPAREN)) {
          const callStart = this.peek().span.start;
          this.skipNested();
          call = this.makeSpan(callStart, this.previous().span.end);
        }
        actions.push({
          kind: 'StateMachineAction',
          from,
          to,
          capability,
          call,
          span: this.makeSpan(start, this.previous().span.end),
        });
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }
    this.expect(TokenType.RBRACE, 'Expected "}" to end "on_transition"');
    return actions;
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
      const itemAt = this.current;
      try {
        const member = this.parseWorkflowMember();
        if (member) {
          members.push(member);
        }
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
    // Hook declarations (ADR-027), before the decorators — see the persona.
    if (this.isHookAt()) return this.parseHookDeclaration();
    if (this.isRiskAt()) return this.parseRiskDeclaration();

    const decorators = this.parseDecorators();
    if (this.check(TokenType.RBRACE)) {
      this.refuseDanglingDecorators(decorators);
      return null;
    }
    const member = this.parseWorkflowMemberAfter(decorators);
    this.refuseUncarriedDecorators(decorators, member);
    return member;
  }

  private parseWorkflowMemberAfter(
    decorators: AST.Decorator[]
  ): AST.WorkflowMember | null {
    if (this.isParamStart()) {
      return this.refuseMisplacedParam('a workflow body');
    }
    if (this.isSlotStart()) {
      return this.refuseMisplacedSlot('a workflow body');
    }
    if (this.isImperativeMemberStart()) {
      return this.parseImperativeMember(decorators, 'a workflow body');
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

    // `request { … }` — contextual, like `gates`: `request` followed by `{`
    // is the block, anywhere else the word stays an identifier (ADR-019 D1).
    if (this.checkContextual('request', TokenType.LBRACE)) {
      return this.parseWorkflowRequestDeclaration();
    }

    if (this.checkContextual('on_failure', TokenType.COLON)) {
      return this.parseWorkflowOnFailureDeclaration();
    }

    // `images: [A, B]` — contextual (ADR-064 A1): before it, `images: …` in a
    // workflow was a property the analyzer refused (E_SEMANTIC_105), so no
    // file that compiled changes meaning.
    if (this.checkContextual('images', TokenType.COLON)) {
      return this.parseWorkflowImagesDeclaration();
    }

    if (this.misplacedPersonaBlock()) return null;

    // `A -> B` at the head of a member: a chain written without `steps:`. A
    // bare chain in the body would make a lone name ambiguous with a
    // misspelt property (ADR-076 D1).
    if (
      isIdentifier(this.peek()) &&
      this.peekNext()?.type === TokenType.ARROW
    ) {
      this.refuseWithFix(
        "A workflow's steps go after `steps:`",
        'Write `steps: A -> B -> C`',
        this.peek().span
      );
    }

    // Property
    const property = this.parsePropertyDeclaration(decorators, [], true);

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
    // A list would be a second spelling of `->` and `||` (ADR-023), saying
    // nothing more (ADR-076 D1).
    if (this.check(TokenType.LBRACKET)) {
      this.refuseWithFix(
        '`steps` is an expression of steps, not a list',
        'Write `steps: A -> (B || C) -> merge(consensus)` — `->` runs in order, `( || )` in parallel',
        this.peek().span
      );
    }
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
    const config = this.parseRetryValue();
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowRetryDeclaration',
      config,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * The value of a `retry:` clause, workflow or team (ADR-050 D2.7): `{`
   * opens a configuration, anything else is the count. One function, so the
   * two clauses cannot come to accept different spellings.
   */
  private parseRetryValue(): AST.NumberLiteral | AST.RetryConfigNode {
    return this.check(TokenType.LBRACE)
      ? this.parseRetryConfig()
      : this.parseNumberLiteral();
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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

  /**
   * `request { topic: "billing", tags: ["refund"], priority: high }`.
   *
   * Like a router rule, the parser records what it saw and decides nothing:
   * an unknown field, a priority outside the vocabulary or a list for a
   * single-valued field are the analyzer's (`E_SEMANTIC_051`), reported with
   * a span and the vocabulary rather than stopping the file at the first one.
   */
  private parseWorkflowRequestDeclaration(): AST.WorkflowRequestDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `request`
    this.expect(TokenType.LBRACE, 'Expected "{" after "request"');

    const fields: AST.WorkflowRequestField[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const fieldStart = this.peek().span.start;
        const field = this.parseIdentifier();
        this.expect(
          TokenType.COLON,
          `Expected ":" after request field "${field.name}"`
        );
        const list = this.check(TokenType.LBRACKET);
        const values = this.parseRouterPredicateValues();
        fields.push({
          kind: 'WorkflowRequestField',
          field,
          values,
          list,
          span: this.makeSpan(fieldStart, this.previous().span.end),
        });
        if (!this.match(TokenType.COMMA)) {
          this.consumeOptionalSemicolon();
        }
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}" to end the request block');
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowRequestDeclaration',
      fields,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `images: [Describe, Triage]` — the heads that are handed the run's
   * images. Whether each names something the workflow invokes is the
   * analyzer's (E_SEMANTIC_185), with the names it does invoke.
   */
  private parseWorkflowImagesDeclaration(): AST.WorkflowImagesDeclaration {
    const start = this.peek().span.start;
    this.advance(); // contextual `images`
    this.expect(TokenType.COLON, 'Expected ":" after "images"');
    if (!this.check(TokenType.LBRACKET)) {
      this.error(
        'Expected a list after "images:", e.g. images: [Describe] — the steps that are handed the run\'s images'
      );
    }
    this.expect(TokenType.LBRACKET, 'Expected "["');
    const recipients: AST.PersonaReference[] = [];
    while (!this.check(TokenType.RBRACKET) && !this.isAtEnd()) {
      recipients.push(this.parsePersonaReference());
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RBRACKET, 'Expected "]" to end the images list');
    this.consumeOptionalSemicolon();

    return {
      kind: 'WorkflowImagesDeclaration',
      recipients,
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
            arguments: [],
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
        condition = this.parseLoopBound();
      } else if (this.matchKeyword('until')) {
        loopType = 'until';
        condition = this.parseLoopBound();
      } else if (this.matchKeyword('for')) {
        loopType = 'for';
        variable = this.parseIdentifier();
        this.expectKeyword('in');
        iterable = this.parseLoopBound();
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

    // Routed step: route(Support) — ADR-019 D3, the shape of gate(…).
    if (this.checkContextual('route', TokenType.LPAREN)) {
      return this.parseWorkflowRouteStep(start);
    }

    // Approval step: approval("reason", 30m, role("release-manager")) —
    // ADR-031, the shape of gate(…).
    if (this.checkContextual('approval', TokenType.LPAREN)) {
      return this.parseWorkflowApprovalStep(start);
    }

    // `Reviewer(language: input.language)`: a persona step binding its
    // parameters (ADR-043 D7). Named only — a positional `Reviewer(x)` stays
    // the call refused below.
    if (
      isIdentifier(this.peek()) &&
      this.isStepArgumentListAt(this.current + 1)
    ) {
      const ref = this.parsePersonaReference();
      const args = this.parseStepArguments();
      return {
        kind: 'WorkflowPersonaRef',
        ref,
        arguments: args,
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

    // Persona reference — `Review::Reviewer(language: …)` binds too.
    const ref = this.parsePersonaReference();
    if (this.isStepArgumentListAt(this.current)) {
      const args = this.parseStepArguments();
      return {
        kind: 'WorkflowPersonaRef',
        ref,
        arguments: args,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    return {
      kind: 'WorkflowPersonaRef',
      ref,
      arguments: [],
      span: ref.span,
    };
  }

  /** `(` then a name then `:` at `index`: a list of step arguments. */
  private isStepArgumentListAt(index: number): boolean {
    const open = this.tokens[index];
    const name = this.tokens[index + 1];
    const colon = this.tokens[index + 2];
    return (
      open?.type === TokenType.LPAREN &&
      name !== undefined &&
      (isIdentifier(name) || name.type === TokenType.KEYWORD) &&
      colon?.type === TokenType.COLON
    );
  }

  /**
   * `(name: value, …)` after a persona step (ADR-043 D7). Every argument is
   * named; which parameter it binds, and whether its value is a member of
   * that parameter's enum, is the analyzer's to decide (E_SEMANTIC_153).
   */
  private parseStepArguments(): AST.WorkflowStepArgument[] {
    this.expect(TokenType.LPAREN, 'Expected "("');
    const args: AST.WorkflowStepArgument[] = [];
    do {
      if (this.check(TokenType.RPAREN)) break;
      const argStart = this.peek().span.start;
      const name = this.parseIdentifier();
      this.expect(
        TokenType.COLON,
        'Expected ":" after a step argument name: a step binds a parameter by name, Reviewer(language: Language.Python)'
      );
      const value = this.parseExpression();
      args.push({
        kind: 'WorkflowStepArgument',
        name,
        value,
        span: this.makeSpan(argStart, this.previous().span.end),
      });
    } while (this.match(TokenType.COMMA));
    this.expect(TokenType.RPAREN, 'Expected ")" after the step arguments');
    return args;
  }

  /**
   * `route(R)`: exactly one router per step (ADR-019 D3).
   *
   * No argument and several arguments are parse errors naming the one-router
   * rule: a step that routed through two tables would have two answers to
   * "who runs here", and an empty one would have none. Whether `R` is a
   * router is the analyzer's to decide (`E_SEMANTIC_053`), with the sentence
   * that tells a persona from a team from an unknown name.
   */
  private parseWorkflowRouteStep(start: Position): AST.WorkflowRouteExpr {
    this.advance(); // `route`
    this.expect(TokenType.LPAREN, 'Expected "(" after "route"');
    const oneRouter =
      'route() takes exactly one router, e.g. route(Support): a step has one answer to "who runs here"';
    if (this.check(TokenType.RPAREN)) {
      this.errorAt(oneRouter, this.makeSpan(start, this.peek().span.end));
    }
    if (!isIdentifier(this.peek())) {
      this.error(`${oneRouter}; expected a router name`);
    }
    // `route(Review::Support)`: a router declared in a module (ADR-041 D3).
    const router = this.parseReferenceName();
    if (this.check(TokenType.COMMA)) {
      this.errorAt(oneRouter, this.makeSpan(start, this.peek().span.end));
    }
    this.expect(TokenType.RPAREN, 'Expected ")" after the router name');
    return {
      kind: 'WorkflowRouteExpr',
      router,
      span: this.makeSpan(start, this.previous().span.end),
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

  /**
   * A loop bound: a value with no closing delimiter, so `::` after it is the
   * composition operator — `loop A while ready :: B` (ADR-041 A3).
   */
  private parseLoopBound(): AST.Expression {
    const saved = this.loopConditionLevel;
    this.loopConditionLevel = true;
    try {
      return this.parseExpression();
    } finally {
      this.loopConditionLevel = saved;
    }
  }

  /** `parse` read inside a grouping, where `::` composes nothing. */
  private grouped<T>(parse: () => T): T {
    const saved = this.loopConditionLevel;
    this.loopConditionLevel = false;
    try {
      return parse();
    } finally {
      this.loopConditionLevel = saved;
    }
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
      const consequent = this.grouped(() => this.parseExpression());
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
      // Only a binary operator continues an expression. The precedence table
      // also ranks prefix and postfix tokens, so `a ! b`, `a ~ b` and
      // `a ?[ b` used to become a BinaryExpression whose operator is no
      // BinaryOperator.
      if (!isBinaryOperator(this.peek())) break;
      const precedence = getOperatorPrecedence(this.peek());
      if (precedence <= minPrecedence) break;

      const operator = this.advance();
      // `**` is right-associative: `2 ** 3 ** 2` is `2 ** (3 ** 2)`.
      const right = this.parseBinary(
        operator.type === TokenType.STAR_STAR ? precedence - 1 : precedence
      );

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
        const index = this.grouped(() => this.parseExpression());
        this.expect(TokenType.RBRACKET, 'Expected "]"');
        expr = {
          kind: 'IndexExpression',
          object: expr,
          index,
          optional: false,
          span: this.makeSpan(expr.span.start, this.previous().span.end),
        };
      } else if (this.match(TokenType.LPAREN)) {
        const args = this.grouped(() => this.parseCallArguments());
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

  private parseCallArguments(): AST.Expression[] {
    const args: AST.Expression[] = [];
    if (this.check(TokenType.RPAREN)) return args;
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
    return args;
  }

  private parsePrimary(): AST.Expression {
    return this.grouping() ?? this.parseUngroupedPrimary();
  }

  /**
   * A primary that opens a grouping — a list, an object, parentheses, a
   * template, a function or a conditional form — read with the loop-condition
   * level cleared (ADR-041 A4). Null when the next token opens none.
   */
  private grouping(): AST.Expression | null {
    const start = this.peek().span.start;
    if (
      this.check(TokenType.TEMPLATE_LITERAL) ||
      this.check(TokenType.TEMPLATE_HEAD)
    ) {
      return this.grouped(() => this.parseTemplateLiteral());
    }
    if (this.match(TokenType.LBRACKET)) {
      return this.grouped(() => this.parseArrayExpression(start));
    }
    if (this.match(TokenType.LBRACE)) {
      return this.grouped(() => this.parseObjectExpression(start));
    }
    if (this.match(TokenType.LPAREN)) {
      return this.grouped(() => this.parseParenthesizedOrArrow(start));
    }
    if (this.checkKeyword('fn')) {
      return this.grouped(() => this.parseFunctionExpression());
    }
    if (this.checkKeyword('async')) {
      return this.grouped(() => this.parseAsyncExpression());
    }
    if (this.checkKeyword('if')) {
      return this.grouped(() => this.parseIfExpression());
    }
    if (this.checkKeyword('match')) {
      return this.grouped(() => this.parseMatchExpression());
    }
    return null;
  }

  private parseUngroupedPrimary(): AST.Expression {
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
      // `b: 100ms` is a duration wherever a value is written, as it is in
      // `timeout:` and `retry { delay: }`. Read as a number, it became `b: 100`
      // and a property `ms` with no value: the unit vanished in silence.
      if (this.isDurationUnitAhead()) {
        return this.parseDurationLiteral();
      }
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

    // `#A` is refused by `parseIdentifier` (E_SEMANTIC_127) and read as `A`,
    // so a value position says what a reference position says.
    if (this.check(TokenType.HASH)) {
      return this.parseIdentifier();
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

    // `x => …`, refused by the analyzer as an arrow function (ADR-025 D2)
    if (this.isBareArrowStart()) {
      return this.parseArrowFunction(start, false);
    }

    // `Review::Channel.Email` names an enum member (ADR-041 A3);
    // `Brand::Company` names a constant (ADR-042 D3) — everywhere but at the
    // root of a loop bound, where `x :: B` stays a composition (A4).
    if (this.pathMemberAt(this.current)) {
      return this.parsePathMember();
    }
    if (
      this.qualifiedNameLengthAt(this.current) > 0 &&
      !this.loopConditionLevel
    ) {
      const path = this.parseQualifiedIdentifier();
      return { kind: 'PathExpression', path, span: path.span };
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

    // Inside a control statement, refused whole, a keyword names a setting
    // (`if tone == "formal" { … }`): read as a name, so the statement is
    // refused as the `if` it is rather than at its condition.
    if (this.refusedStatementDepth > 0 && this.check(TokenType.KEYWORD)) {
      return this.parseIdentifier();
    }

    // A closer, a separator or the end where a value starts: the value is
    // missing, as in `intent: }` or `f(a, )` — not an unexpected `}`.
    const token = this.peek();
    if (this.isAtEnd() || ENDS_A_VALUE.has(token.type)) {
      this.error(
        `Expected a value before ${this.isAtEnd() ? 'the end of the input' : `"${token.value}"`}`
      );
    }
    this.error(`Unexpected token: ${token.type}`);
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
    const parameters = this.isBareArrowStart()
      ? [this.parseBareArrowParameter()]
      : this.parseParameterList();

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

  /**
   * `x => …`: an arrow function whose single parameter is unparenthesized.
   *
   * Parsed so the analyzer refuses it as the arrow function it is
   * (E_SEMANTIC_063, ADR-025 D2). Without it, `f: x => x * 2` read `f: x` as a
   * property and failed on `=>` with "Expected property name" — a parse error
   * that named nothing the author wrote.
   */
  private isBareArrowStart(): boolean {
    return (
      isIdentifier(this.peek()) && this.peekNext()?.type === TokenType.FAT_ARROW
    );
  }

  private parseBareArrowParameter(): AST.Parameter {
    const name = this.parseIdentifier();
    return {
      kind: 'Parameter',
      decorators: [],
      rest: false,
      name,
      optional: false,
      type: null,
      initializer: null,
      span: name.span,
    };
  }

  /**
   * At a `(` in a property position, whether it opens an arrow function value
   * rather than a function type: `f: (x) => x * 2` is the arrow function the
   * analyzer refuses (E_SEMANTIC_063), `f: (x: Int) => String` the function
   * type the parser refuses (E_PARSE_003). Each refusal names what was
   * written.
   *
   * A function type takes `->` or `=>` followed by a type, and types each of
   * its parameters. So the group is a value when its arrow is `=>` and either
   * what follows is not a type, or a parameter carries no type. Lookahead
   * only, bounded by the group's length.
   */
  /**
   * At a `(` in a property position, whether it opens a value: an arrow
   * function (below), or a parenthesized expression — `v: (a ? b : c)`,
   * `v: (1 + 2)` — whose first token cannot begin a type. Read as a type, the
   * group failed with `Expected ")"` and the analyzer never saw the ternary it
   * refuses (ADR-025 D2).
   */
  private parenthesisOpensValue(): boolean {
    if (this.parenthesisOpensArrowFunction()) return true;
    if (this.functionTypeArrow() !== null) return false;
    const first = this.peekAhead(1);
    return (
      first !== undefined &&
      first.type !== TokenType.RPAREN &&
      !this.isTypeStartToken(first)
    );
  }

  private parenthesisOpensArrowFunction(): boolean {
    let depth = 0;
    let untypedParameter = false;
    for (let i = this.current; i < this.tokens.length; i++) {
      const token = this.tokens[i]!;
      if (token.type === TokenType.EOF) return false;
      if (token.type === TokenType.LPAREN) {
        depth++;
        continue;
      }
      if (token.type === TokenType.RPAREN && --depth === 0) {
        const arrow = this.tokens[i + 1];
        const body = this.tokens[i + 2];
        if (arrow?.type !== TokenType.FAT_ARROW || !body) return false;
        if (!this.isTypeStartToken(body)) return true;
        // `(x) => { … }` and `(x) => Foo` are arrow functions; `(x) => String`
        // can only have meant a type — `String` is no expression.
        return untypedParameter && body.type !== TokenType.KEYWORD;
      }
      if (depth === 1 && isIdentifier(token)) {
        const before = this.tokens[i - 1]?.type;
        const after = this.tokens[i + 1]?.type;
        const startsParameter =
          before === TokenType.LPAREN || before === TokenType.COMMA;
        const endsParameter =
          after === TokenType.COMMA || after === TokenType.RPAREN;
        if (startsParameter && endsParameter) untypedParameter = true;
      }
    }
    return false;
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

  /**
   * `text` or `text ${a} text ${b} text` between backquotes (ADR-042 D7).
   *
   * Each substitution is parsed as an expression, whatever it holds: that
   * `${…}` may hold only a name is the analyzer's refusal (E_SEMANTIC_141),
   * with the exact span of what was written. The shape is kept exact — one
   * more text part than substitutions — so a substitution that is not closed
   * (`${a b}`) or a template that never ends is refused here rather than
   * read as a template it is not.
   */
  private parseTemplateLiteral(): AST.TemplateLiteral {
    const start = this.peek().span.start;
    const element = (token: Token, tail: boolean): AST.TemplateElement => ({
      kind: 'TemplateElement',
      value: token.value,
      raw: token.raw ?? token.value,
      tail,
      span: token.span,
    });

    if (this.check(TokenType.TEMPLATE_LITERAL)) {
      const token = this.advance();
      return {
        kind: 'TemplateLiteral',
        quasis: [element(token, true)],
        expressions: [],
        span: token.span,
      };
    }

    const quasis: AST.TemplateElement[] = [element(this.advance(), false)];
    const expressions: AST.Expression[] = [];
    for (;;) {
      if (this.isAtEnd()) {
        this.errorAt(
          'Unterminated template: a `${` is never closed by `}`, or the closing backquote is missing',
          this.makeSpan(start, this.previous().span.end)
        );
      }
      expressions.push(this.parseExpression());
      if (this.check(TokenType.TEMPLATE_MIDDLE)) {
        quasis.push(element(this.advance(), false));
        continue;
      }
      if (this.check(TokenType.TEMPLATE_TAIL)) {
        quasis.push(element(this.advance(), true));
        break;
      }
      this.errorAt(
        'Expected `}` to close the template substitution: `${…}` holds one name',
        this.peek().span
      );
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

  /** `@` followed by one of the twelve hook names (ADR-027). */
  /**
   * `risk:` — a contextual word, recognised only before a colon in a persona,
   * team or workflow body (ADR-030).
   */
  private isRiskAt(): boolean {
    if (!this.check(TokenType.IDENTIFIER) || this.peek().value !== 'risk') {
      return false;
    }
    return this.peekNext()?.type === TokenType.COLON;
  }

  /**
   * `risk: high because "writes to production"` (ADR-030). The level is
   * normalised here to its canonical name — `minimal` is `low` — so every
   * consumer reads one vocabulary and keeps the spelling as written.
   */
  private parseRiskDeclaration(): AST.RiskDeclaration {
    const start = this.peek().span.start;
    this.advance(); // `risk`
    this.advance(); // `:`
    if (
      !this.check(TokenType.IDENTIFIER) &&
      !this.check(TokenType.PERSONA_ID) &&
      !this.check(TokenType.KEYWORD)
    ) {
      this.error(
        'risk: takes a level — low, medium, high or critical (or minimal, limited) — e.g. risk: high because "writes to production"'
      );
    }
    const written = this.parseIdentifier();
    const level = Object.hasOwn(RISK_SPELLINGS, written.name)
      ? RISK_SPELLINGS[written.name]!
      : null;
    let because: AST.StringLiteral | null = null;
    if (this.check(TokenType.IDENTIFIER) && this.peek().value === 'because') {
      this.advance();
      if (!this.check(TokenType.STRING)) {
        this.error(
          'because takes the reason as a string: risk: high because "writes to production"'
        );
      }
      because = this.parseStringLiteral();
    }
    this.consumeOptionalSemicolon();
    return {
      kind: 'RiskDeclaration',
      written,
      level,
      because,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  private isHookAt(): boolean {
    if (!this.check(TokenType.AT)) return false;
    const nextToken = this.peekNext();
    if (!nextToken || nextToken.type !== TokenType.IDENTIFIER) return false;
    return (HOOK_TYPES as readonly string[]).includes(nextToken.value);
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
          'override',
        ].includes(mod)
      ) {
        break;
      }
      // `final: true` names a property, it does not modify one.
      const next = this.peekNext()?.type;
      if (
        next === TokenType.COLON ||
        next === TokenType.EQ ||
        next === TokenType.QUESTION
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

    // `#A` — the persona literal. It parsed in a value and read nothing there,
    // and was "Expected identifier" in a reference. One refusal for both, and
    // recovered as `A` so nothing cascades from it (E_SEMANTIC_127, ADR-039 D4).
    const afterHash = this.peekNext();
    if (
      this.check(TokenType.HASH) &&
      afterHash !== undefined &&
      isIdentifier(afterHash) &&
      afterHash.span.start.offset === this.peek().span.end.offset
    ) {
      const hash = this.advance();
      const name = this.advance();
      this.refuse(
        personaLiteralRefusal(
          name.value,
          this.makeSpan(hash.span.start, name.span.end)
        )
      );
      return { kind: 'Identifier', name: name.value, span: name.span };
    }
    if (this.check(TokenType.HASH)) {
      // `# Bad example` written as a shell comment: "Expected identifier"
      // would point at the `#` and say nothing about it.
      this.error(
        '`#` does not open a comment in PCL. Write `// …` for a comment; a persona is referenced by its bare name'
      );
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

  /**
   * A reference that a position stores as one `Identifier` — `route(R)`, a
   * `weights` key — read as a name or a path `Review::R` (ADR-041 D3), the
   * name being the reference as written, as `agent(ns::P)` already was.
   */
  private parseReferenceName(): AST.Identifier {
    const first = this.parseIdentifier();
    if (!this.check(TokenType.COLON_COLON)) return first;
    let name = first.name;
    let end = first.span.end;
    while (this.match(TokenType.COLON_COLON)) {
      const part = this.parseIdentifier();
      name = `${name}::${part.name}`;
      end = part.span.end;
    }
    return {
      kind: 'Identifier',
      name,
      span: this.makeSpan(first.span.start, end),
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
      // The count was read and is not followed by `x`: reading the name that
      // follows as the reference would drop the count without a word —
      // `3xAuditor` lexes as 3 and the name `xAuditor`, and became a
      // reference to `xAuditor`.
      const next = this.peek();
      const glued =
        next.type === TokenType.IDENTIFIER &&
        /^[xX][A-Za-z_]/.test(next.value) &&
        next.span.start.offset === count.span.end.offset;
      this.error(
        glued
          ? `"${count.raw}${next.value}" reads as the number ${count.raw} and the name "${next.value}": write a spawn with spaces, ${count.raw} x ${next.value.slice(1)}`
          : next.value === 'times'
            ? `"${count.raw} times" puts the bound before the body: a loop is written loop <steps> times ${count.raw}, and a { } block is not a step`
            : `Expected "x" after the spawn count ${count.raw}, e.g. ${count.raw} x Name`
      );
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
    return this.check(TokenType.COLON_COLON) && isNameSegment(this.peekNext());
  }

  /**
   * The number of tokens of `name (:: segment)+` starting at `at`, or 0 when
   * no qualified name starts there.
   */
  private qualifiedNameLengthAt(at: number): number {
    const head = this.tokens[at];
    if (head === undefined || !isIdentifier(head)) return 0;
    let end = at + 1;
    while (
      this.tokens[end]?.type === TokenType.COLON_COLON &&
      isNameSegment(this.tokens[end + 1])
    ) {
      end += 2;
    }
    return end === at + 1 ? 0 : end - at;
  }

  /** Whether `name (:: segment)+ . segment` — a path in a value — starts at `at`. */
  private pathMemberAt(at: number): boolean {
    const length = this.qualifiedNameLengthAt(at);
    return (
      length > 0 &&
      this.tokens[at + length]?.type === TokenType.DOT &&
      isNameSegment(this.tokens[at + length + 1])
    );
  }

  /** `Review::Channel.Email`: a member of the enum the path names (ADR-041 A4). */
  private parsePathMember(): AST.MemberExpression {
    const path = this.parseQualifiedIdentifier();
    this.expect(TokenType.DOT, 'Expected "." after the path');
    const property = this.parseIdentifier();
    return {
      kind: 'MemberExpression',
      object: path,
      property,
      optional: false,
      span: this.makeSpan(path.span.start, property.span.end),
    };
  }

  private parseMergeMode(): AST.MergeModeNode {
    const start = this.peek().span.start;

    if (this.check(TokenType.LBRACE)) {
      return this.parseMergeConfig();
    }

    const next = this.peek();
    if (
      next.value === 'custom' &&
      (next.type === TokenType.IDENTIFIER || next.type === TokenType.KEYWORD)
    ) {
      return this.parseCustomMergeMode();
    }

    const token = this.advance();
    if (this.check(TokenType.LPAREN)) {
      return this.parseMergeModeArguments(token);
    }
    return {
      kind: 'SimpleMergeMode',
      mode: token.value as any,
      span: token.span,
    };
  }

  /**
   * `debate(rounds: 3, consensus: 0.7)` — parsed so the analyzer can refuse
   * each argument by name (ADR-028 D12); it used to be "Expected property
   * name", about a spelling the documentation taught.
   */
  private parseMergeModeArguments(
    token: Token
  ): AST.MergeModeWithArgumentsNode {
    this.expect(TokenType.LPAREN, 'Expected "("');
    const args: AST.MergeArgument[] = [];

    while (!this.check(TokenType.RPAREN) && !this.isAtEnd()) {
      const start = this.peek().span.start;
      let name: AST.Identifier | null = null;
      if (
        (this.check(TokenType.IDENTIFIER) ||
          this.check(TokenType.KEYWORD) ||
          this.check(TokenType.PERSONA_ID)) &&
        this.peekNext()?.type === TokenType.COLON
      ) {
        name = this.parseIdentifier();
        this.advance(); // `:`
      }
      const value = this.parseExpression();
      args.push({
        kind: 'MergeArgument',
        name,
        value,
        span: this.makeSpan(start, this.previous().span.end),
      });
      if (!this.match(TokenType.COMMA)) break;
    }
    this.expect(TokenType.RPAREN, 'Expected ")" after the merge arguments');

    return {
      kind: 'MergeModeWithArguments',
      mode: token.value as AST.MergeModeWithArgumentsNode['mode'],
      arguments: args,
      span: this.makeSpan(token.span.start, this.previous().span.end),
    };
  }

  /**
   * `custom(Name)` — ADR-028.
   *
   * Every argument is kept as a span, and only a single bare name becomes the
   * strategy: `custom`, `custom()`, `custom("x")` and `custom(A, B)` all parse,
   * so the analyzer refuses each in place (E_SEMANTIC_081) instead of the
   * author reading "Unexpected token" about a construct that does exist.
   */
  private parseCustomMergeMode(): AST.CustomMergeModeNode {
    const keyword = this.advance(); // `custom`
    let argumentCount = 0;
    let strategy: AST.Identifier | null = null;

    if (this.match(TokenType.LPAREN)) {
      while (!this.check(TokenType.RPAREN) && !this.isAtEnd()) {
        const first = this.peek();
        let count = 0;
        while (
          !this.check(TokenType.COMMA) &&
          !this.check(TokenType.RPAREN) &&
          !this.isAtEnd()
        ) {
          if (
            this.check(TokenType.LPAREN) ||
            this.check(TokenType.LBRACKET) ||
            this.check(TokenType.LBRACE)
          ) {
            this.skipNested();
          } else {
            this.advance();
          }
          count++;
        }
        if (count === 0) break;

        argumentCount++;
        if (
          argumentCount === 1 &&
          count === 1 &&
          (first.type === TokenType.IDENTIFIER ||
            first.type === TokenType.PERSONA_ID ||
            first.type === TokenType.KEYWORD)
        ) {
          strategy = {
            kind: 'Identifier',
            name: first.value,
            span: first.span,
          };
        }
        if (!this.match(TokenType.COMMA)) break;
      }
      this.expect(TokenType.RPAREN, 'Expected ")" after the merge strategy');
    }

    return {
      kind: 'CustomMergeMode',
      mode: 'custom',
      strategy,
      argumentCount,
      span: this.makeSpan(keyword.span.start, this.previous().span.end),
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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

    this.expectClosingAngle();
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

  /**
   * At a number, whether the token after it is its unit: a lowercase duration
   * unit on the same line, and not itself a property name (`d: …` on the next
   * member stays a property).
   */
  private isDurationUnitAhead(): boolean {
    const number = this.peek();
    const unit = this.peekAhead(1);
    if (unit?.type !== TokenType.IDENTIFIER) return false;
    if (
      !DURATION_UNITS.includes(unit.value as (typeof DURATION_UNITS)[number])
    ) {
      return false;
    }
    if (unit.span.start.line !== number.span.end.line) return false;
    const after = this.peekAhead(2)?.type;
    return (
      after !== TokenType.COLON &&
      after !== TokenType.EQ &&
      after !== TokenType.QUESTION
    );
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

  /**
   * The operator of an expression constraint: exactly `ComparisonOp`, the set
   * the analyzer checks and the document loaders read back. `is` used to be
   * accepted here and written to JSON/YAML, whose loaders refuse it — an
   * export that could not be re-imported — and `contains`, `startsWith` and
   * `endsWith` were listed as keywords they are not, so they never matched.
   */
  private parseComparisonOperator(
    field: string,
    owner: ConstraintOwner
  ): ComparisonOp {
    const token = this.peek();

    switch (token.type) {
      case TokenType.EQ:
        return this.refuseConstraintAssignment(field, owner, token);
      case TokenType.EQ_EQ:
      case TokenType.BANG_EQ:
      case TokenType.LT:
      case TokenType.GT:
      case TokenType.LT_EQ:
      case TokenType.GT_EQ:
        this.advance();
        return token.value as ComparisonOp;
      default:
        // `in` is a lexer keyword; `matches` is not, so it lexes as an
        // identifier.
        if (
          (token.type === TokenType.KEYWORD && token.value === 'in') ||
          (token.type === TokenType.IDENTIFIER && token.value === 'matches')
        ) {
          this.advance();
          return token.value as ComparisonOp;
        }
        if (token.type === TokenType.KEYWORD && token.value === 'is') {
          this.error(
            'A constraint compares with ==, not "is": write `field == value`'
          );
        }
        this.error(
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches'
        );
    }
  }

  /**
   * `max_tokens >=` with the block's `}`, a comma or the next line after it:
   * reported at the operator, not as the token the expression parser met.
   */
  private refuseMissingBound(field: string, op: ComparisonOp): void {
    const operator = this.previous();
    const next = this.peek();
    const missing =
      this.isAtEnd() ||
      next.type === TokenType.RBRACE ||
      next.type === TokenType.COMMA ||
      next.span.start.line > operator.span.end.line;
    if (!missing) return;
    this.errorAt(
      `\`${field} ${op}\` compares with nothing: write the bound after the operator, e.g. \`${field} ${op} 1000\``,
      operator.span
    );
  }

  /**
   * `max_tokens = 8000` inside `constraints { }`: someone setting a value in
   * a block that only holds rules. Named for what it is, with the spelling
   * that sets the value and the one that bounds it, rather than "expected a
   * comparison operator".
   */
  private refuseConstraintAssignment(
    field: string,
    owner: ConstraintOwner,
    token: Token
  ): never {
    const rules =
      owner === 'persona'
        ? `A rule is a sentence for the model ("Never reveal credentials") or a comparison the compiler verifies when the persona declares the value as a literal (max_tokens <= 8000)`
        : `A rule is a sentence for the model ("Never reveal credentials") or a comparison every persona composing the skill must satisfy (max_tokens <= 8000, a precondition on its host)`;
    const fix =
      owner === 'persona'
        ? `To set the value, declare it as a persona property outside the block: \`max_tokens: 8000\`, and a tool policy as \`tools: { allowlist: ["read"] }\`. To bound a value the persona declares, compare it inside the block with a literal using ==, !=, <, <=, >= or >: \`max_tokens <= 8000\` (\`in\` and \`matches\` are accepted but not verified)`
        : `A skill sets no persona setting: declare \`max_tokens: 8000\` or \`tools: { allowlist: ["read"] }\` on the persona that requires this skill, or require it of that persona with a comparison inside the block: \`max_tokens <= 8000\`. The tools the skill itself needs are its \`tools: ["read"]\` member, outside the block`;
    const where =
      owner === 'persona' ? '`constraints { }`' : "a skill's `constraints { }`";
    const error = createError(
      ErrorCode.PARSE_UNEXPECTED_TOKEN,
      `\`${field} = …\` inside ${where} sets nothing: the block holds rules, never settings. ${rules} at ${token.span.start.line}:${token.span.start.column}\n\nSuggestion: ${fix}`,
      { span: token.span, details: { found: token.value } }
    );
    this.errors.push(error);
    throw error;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  //                           Type Parsing
  // ─────────────────────────────────────────────────────────────────────────────

  private parseType(): AST.TypeNode {
    const type = this.parseUnionType();
    // `T extends U ? X : Y` — a conditional type. Never a node (nothing built
    // one); it used to stop at `extends` with "Unexpected token: KEYWORD".
    // Recognised by its `?` on the same line, so an `extends` clause that
    // follows a type elsewhere is untouched.
    if (this.checkKeyword('extends') && this.questionOnLine()) {
      const line = this.peek().span.start.line;
      // The construct runs to the end of its line: a conditional type has no
      // closing delimiter. The span covers all of it, and recovery resumes
      // from its last token — resuming inside it would report the `? X : Y`
      // tail as a second, unrelated error.
      let lastOnLine = this.current;
      while (
        this.tokens[lastOnLine + 1]?.span.start.line === line &&
        this.tokens[lastOnLine + 1]?.type !== TokenType.EOF
      ) {
        lastOnLine++;
      }
      while (this.current <= lastOnLine) this.advance();
      this.refuseTypeForm(
        type.span.start,
        lastOnLine,
        'A conditional type',
        'Declare each case as its own explicit `type` alias, or a union of them'
      );
    }
    return type;
  }

  /** True when a `?` follows on the current token's line. */
  private questionOnLine(): boolean {
    const line = this.peek().span.start.line;
    for (let i = this.current; i < this.tokens.length; i++) {
      const token = this.tokens[i]!;
      if (token.span.start.line !== line || token.type === TokenType.EOF) {
        return false;
      }
      if (token.type === TokenType.QUESTION) return true;
    }
    return false;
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

  /**
   * A type atom followed by any number of `[]` suffixes.
   *
   * The suffix used to be read inside `parseTypeReference` only, so
   * `(String | Int)[]` and `{ a: Int }[]` failed on their `[`, while
   * `extends Base[]` — a clause that takes a name — came back as an
   * `ArrayType` typed as a reference. It belongs to every type atom, and to
   * no name.
   */
  private parsePrimaryType(): AST.TypeNode {
    const start = this.peek().span.start;
    let type = this.parseTypeAtom();
    while (this.match(TokenType.LBRACKET)) {
      this.expect(TokenType.RBRACKET, 'Expected "]" to close the array type');
      type = {
        kind: 'ArrayType',
        elementType: type,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }
    return type;
  }

  private parseTypeAtom(): AST.TypeNode {
    const start = this.peek().span.start;

    // Parenthesized type
    if (this.check(TokenType.LPAREN)) {
      const arrow = this.functionTypeArrow();
      if (arrow) this.refuseFunctionType(start, arrow);

      this.advance();
      const type = this.parseType();
      this.expect(TokenType.RPAREN, 'Expected ")"');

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

    // `{ [K in keyof T]: … }` — a mapped type. Never a node; it used to fail
    // with `Expected ":"` at the `in`.
    if (
      this.check(TokenType.LBRACE) &&
      this.peekNext()?.type === TokenType.LBRACKET
    ) {
      const brace = this.current;
      // `{ [k: String]: T }` is an index signature, not a mapped type: the
      // token after the name says which, and the message names what was
      // written.
      const indexSignature = this.tokens[brace + 3]?.type === TokenType.COLON;
      this.advance();
      this.advance();
      this.refuseTypeForm(
        start,
        brace,
        indexSignature ? 'An index signature' : 'A mapped type',
        indexSignature
          ? 'Write Map<String, V> for any key, or the object type out, one field per key: { name: String, size: Int }'
          : 'Write the object type out, one field per key: { name: String, size: Int }, or Map<K, V> with string keys'
      );
    }

    // A literal type: `"success"`, `404`, `true` — alone, or in a union with
    // any type (`"low" | "high"`, `"auto" | Int`). The value set is what the
    // analyzer, the tool schema and the runtime check of a capability read.
    if (this.check(TokenType.STRING)) {
      const literal = this.parseStringLiteral();
      return { kind: 'LiteralType', literal, span: literal.span };
    }
    if (this.check(TokenType.BOOLEAN)) {
      const token = this.advance();
      return {
        kind: 'LiteralType',
        literal: {
          kind: 'BooleanLiteral',
          value: token.value === 'true',
          span: token.span,
        },
        span: token.span,
      };
    }
    if (
      this.check(TokenType.NUMBER_INT) ||
      this.check(TokenType.NUMBER_HEX) ||
      this.check(TokenType.NUMBER_BINARY) ||
      this.check(TokenType.NUMBER_OCTAL)
    ) {
      const literal = this.parseNumberLiteral();
      return { kind: 'LiteralType', literal, span: literal.span };
    }
    if (this.check(TokenType.NUMBER_FLOAT)) {
      // A float literal type would be compared for exact equality, which a
      // float does not survive a JSON round trip for. Refused, with the fix.
      const token = this.peek();
      const error = createError(
        ErrorCode.PARSE_INVALID_SYNTAX,
        `A float literal type is not a PCL type at ${token.span.start.line}:${token.span.start.column}\n\n` +
          'Suggestion: A literal type is a string, an integer or a boolean. Use Float, or an integer literal',
        { span: token.span }
      );
      this.errors.push(error);
      throw error;
    }

    // A template literal type, `on${string}` between backticks. Never a node
    // either.
    if (
      this.check(TokenType.TEMPLATE_HEAD) ||
      this.check(TokenType.TEMPLATE_LITERAL) ||
      this.check(TokenType.STRING_TEMPLATE)
    ) {
      const template = this.current;
      this.advance();
      this.refuseTypeForm(
        start,
        template,
        'A template literal type',
        'Use String, or an `enum` of the exact values'
      );
    }

    // Object type
    if (this.match(TokenType.LBRACE)) {
      const members: AST.ObjectTypeMember[] = [];

      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        const itemAt = this.current;
        try {
          const member = this.parseTypeObjectMember();
          this.refuseObjectTypeMember(member);
          members.push(member);
          // `{ a: String, b: Int }` — commas, as in `output { }`: a `fn` return
          // type and a `type` naming one are that shape (ADR-026 D1), and two
          // spellings of one shape would make the comma a trap in one of them.
          this.match(TokenType.COMMA);
        } catch (thrown) {
          this.recoverItem(thrown, itemAt);
        }
      }

      this.expect(TokenType.RBRACE, 'Expected "}"');

      return {
        kind: 'ObjectType',
        members,
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    // `keyof T`, `typeof x`, `infer U` — refused (E_PARSE_003). Each used to
    // build a node the analyzer resolved to `Any`: a type that reads as
    // precise and checks nothing. The operand is read first so the span
    // covers the whole construct.
    const operator = this.current;
    if (this.matchKeyword('keyof')) {
      this.parsePrimaryType();
      this.refuseTypeOperator(
        start,
        operator,
        'keyof',
        'Write the keys out: an `enum` listing them, or an explicit `type` alias'
      );
    }
    if (this.matchKeyword('typeof')) {
      this.parseExpression();
      this.refuseTypeOperator(
        start,
        operator,
        'typeof',
        'Name the type the value has: an explicit `type` alias or object type ({ field: String })'
      );
    }
    if (this.matchKeyword('infer')) {
      this.parseIdentifier();
      this.refuseTypeOperator(
        start,
        operator,
        'infer',
        'PCL has no conditional types to infer in: declare the type explicitly, as a `type` alias or an object type'
      );
    }

    // Type reference
    return this.parseTypeReference();
  }

  /**
   * The `->` or `=>` after the parenthesis group that starts here, if any —
   * the shape of a function type, `(x: Int) -> String`.
   *
   * Scanned before the group is parsed, so `(x: Int)` is not first misread
   * as a parenthesized type and refused for its colon. The scan stops at the
   * matching `)`, so its cost is the group's length.
   */
  private functionTypeArrow(): Token | null {
    let depth = 0;
    for (let i = this.current; i < this.tokens.length; i++) {
      const type = this.tokens[i]!.type;
      if (type === TokenType.EOF) return null;
      if (type === TokenType.LPAREN) depth++;
      else if (type === TokenType.RPAREN && --depth === 0) {
        const next = this.tokens[i + 1];
        return next &&
          (next.type === TokenType.ARROW || next.type === TokenType.FAT_ARROW)
          ? next
          : null;
      }
    }
    return null;
  }

  /**
   * A function type is not a PCL type (E_PARSE_003). The parser used to build
   * a `FunctionType` node with its parameters thrown away — a node that lied
   * about the source — and nothing could consume it: a function is not a
   * value in PCL, and a tool schema cannot carry one.
   */
  private refuseFunctionType(start: Position, arrow: Token): never {
    const span = this.makeSpan(start, arrow.span.end);
    const error = createError(
      ErrorCode.PARSE_INVALID_SYNTAX,
      `A function type is not a PCL type at ${span.start.line}:${span.start.column}\n\n` +
        'Suggestion: A function is not a value in PCL. Declare the computation as a `fn` (implemented in capabilities/) or a `capability`, and name it in `capabilities: [...]`',
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  /**
   * A type operator is not a PCL type (E_PARSE_003), as a function type is
   * not. `keyof`, `typeof` and `infer` computed a type from another one, and
   * the analyzer resolved every one of them to `Any` — so `input: keyof Cfg`
   * read as precise and accepted anything. PCL types are written out.
   */
  private refuseTypeOperator(
    start: Position,
    operatorIndex: number,
    operator: 'keyof' | 'typeof' | 'infer',
    replacement: string
  ): never {
    const span = this.makeSpan(start, this.previous().span.end);
    // Back to the operator: recovery resumes from there and skips to the next
    // declaration. Left after the operand, it would consume that declaration's
    // keyword and lose the declaration that follows.
    this.current = operatorIndex;
    const error = createError(
      ErrorCode.PARSE_INVALID_SYNTAX,
      `\`${operator}\` is not a PCL type operator at ${span.start.line}:${span.start.column}\n\n` +
        `Suggestion: A PCL type is written out, never computed from another. ${replacement}`,
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  /**
   * A type form PCL never had (E_PARSE_003): conditional, mapped and template
   * literal types. Nothing ever built a node for them, so each failed with a
   * bare "Unexpected token"; the message now says what the construct is and
   * what to write instead. Recovery resumes from `resumeAt`, skipping to the
   * next declaration.
   */
  private refuseTypeForm(
    start: Position,
    resumeAt: number,
    what: string,
    replacement: string
  ): never {
    const span = this.makeSpan(start, this.previous().span.end);
    this.current = resumeAt;
    const error = createError(
      ErrorCode.PARSE_INVALID_SYNTAX,
      `${what} is not a PCL type at ${span.start.line}:${span.start.column}\n\n` +
        `Suggestion: A PCL type is written out, never computed from another. ${replacement}`,
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  /**
   * An object type is a list of fields (E_PARSE_003). A method or an index
   * signature parsed into a node the analyzer skipped, so
   * `type F = { f(x: String): Int }` compiled as `{}`. In an interface body
   * the same nodes are refused by name instead (E_SEMANTIC_131).
   */
  private refuseObjectTypeMember(member: AST.ObjectTypeMember): void {
    if (member.kind === 'PropertySignature') return;
    const [what, replacement] =
      member.kind === 'MethodSignature'
        ? [
            `A method signature, \`${member.name.name}(…)\`,`,
            'PCL has no methods: a capability is declared with `fn name(arg: Type) -> { field: Type }`',
          ]
        : [
            'An index signature',
            'Name each field the shape has, `{ name: Type }`, or write `Map<String, V>` for any key',
          ];
    this.errors.push(
      createError(
        ErrorCode.PARSE_INVALID_SYNTAX,
        `${what} is not a member of an object type at ${member.span.start.line}:${member.span.start.column}\n\n` +
          `Suggestion: An object type lists fields, \`name: Type\`. ${replacement}`,
        { span: member.span }
      )
    );
  }

  private parseTypeReference(): AST.TypeReference {
    const start = this.peek().span.start;
    const typeName = this.parseQualifiedIdentifier();

    const typeArguments: AST.TypeNode[] = [];
    let end = this.previous().span.end;
    if (this.match(TokenType.LT)) {
      do {
        typeArguments.push(this.parseType());
      } while (this.match(TokenType.COMMA));
      end = this.expectClosingAngle();
    }

    return {
      kind: 'TypeReference',
      typeName,
      typeArguments,
      span: this.makeSpan(start, end),
    };
  }

  private parseTypeObjectMember(): AST.ObjectTypeMember {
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
      // `->` as the `fn` form above reads it: the signature is refused whole
      // (E_SEMANTIC_131), which the arrow used to hide behind a parse error.
      if (this.match(TokenType.COLON) || this.match(TokenType.ARROW)) {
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

  /**
   * Whether `Name.member` starts at `at`: a value, read as a member of `Name`
   * (`Channel.Email`, a member of an enum). A type never holds a `.` — a
   * qualified type name is written `A::B` — so this is never a type.
   */
  private memberValueAt(at: number): boolean {
    const property = this.tokens[at + 2]?.type;
    return (
      (this.tokens[at]?.type === TokenType.IDENTIFIER &&
        this.tokens[at + 1]?.type === TokenType.DOT &&
        (property === TokenType.IDENTIFIER ||
          property === TokenType.KEYWORD)) ||
      // `Review::Channel.Email`: the same member, named by its path.
      this.pathMemberAt(at)
    );
  }

  private bracketHoldsValues(at: number): boolean {
    const next = this.tokens[at + 1];
    if (!next) return false;
    // `[]` is an empty list; an empty tuple type says nothing.
    if (next.type === TokenType.RBRACKET) return true;
    if (this.memberValueAt(at + 1)) return true;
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
    return !this.isTypeStartToken(after) || this.memberValueAt(at + 3);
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

    if (this.refusedStatementDepth > 0) {
      this.skipBalancedBlock();
      return {
        kind: 'BlockStatement',
        statements: [],
        span: this.makeSpan(start, this.previous().span.end),
      };
    }

    const statements: AST.Statement[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        const stmt = this.parseStatement();
        if (stmt) statements.push(stmt);
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
    }

    this.expect(TokenType.RBRACE, 'Expected "}"');

    return {
      kind: 'BlockStatement',
      statements,
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `else { … }` with no `if`, or `switch (…) { … }`: no node holds either,
   * so the parser refuses it (E_SEMANTIC_063, the analyzer's words for an
   * `if`) and reads past it — every block of an `else if` chain included —
   * so the rest of the body still reads.
   */
  private refuseOrphanControl(word: 'else' | 'switch'): void {
    const start = this.peek().span.start;
    this.advance();
    this.refusedStatementDepth++;
    try {
      if (word === 'else' && this.checkKeyword('if')) {
        this.parseIfStatement();
      } else {
        let parens = 0;
        while (!this.isAtEnd()) {
          if (this.check(TokenType.LPAREN)) parens++;
          else if (this.check(TokenType.RPAREN)) parens--;
          else if (parens <= 0 && this.check(TokenType.LBRACE)) break;
          else if (parens <= 0 && this.check(TokenType.RBRACE)) break;
          this.advance();
        }
        if (this.match(TokenType.LBRACE)) this.skipBalancedBlock();
      }
    } finally {
      this.refusedStatementDepth--;
    }
    const refusal = orphanControlRefusal(
      word,
      this.makeSpan(start, this.previous().span.end)
    );
    this.errors.push(
      createError(
        ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED,
        `${imperativeRefusalText(refusal)}\n\nSuggestion: ${refusal.replacement}`,
        { span: refusal.span }
      )
    );
  }

  /** Past the `}` closing the `{` just read, whatever lies between. */
  private skipBalancedBlock(): void {
    let depth = 1;
    while (!this.isAtEnd()) {
      if (this.check(TokenType.LBRACE)) depth++;
      else if (this.check(TokenType.RBRACE) && --depth === 0) break;
      this.advance();
    }
    this.expect(TokenType.RBRACE, 'Expected "}"');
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
      const itemAt = this.current;
      try {
        // `verify { secrets, citations }`: the contract names an implementing
        // persona must bind (ADR-010 D6). Bare names — an interface that named a
        // verifier would be choosing the check for its implementors, which is
        // inheritance under another name.
        if (this.checkContextual('verify', TokenType.LBRACE)) {
          members.push(this.parseInterfaceContractDeclaration());
          continue;
        }
        // `fn search(q: String) -> { … }`: a capability every implementer
        // inherits (ADR-040 D1), parsed by the one `fn` rule a persona body uses
        // so every `fn` check applies unchanged. `fn x(): T` is therefore a
        // parse error here, as it is in a persona.
        if (this.checkKeyword('const') && this.isBindingStart()) {
          this.refuseMisplacedConst('an interface body');
          continue;
        }
        if (this.isParamStart()) {
          this.refuseMisplacedParam('an interface body');
          continue;
        }
        if (this.isSlotStart()) {
          this.refuseMisplacedSlot('an interface body');
          continue;
        }
        if (this.misplacedPersonaBlock()) continue;
        const decorators = this.parseDecorators();
        const modifiers = this.parseModifiers();
        if (this.checkKeyword('fn')) {
          members.push(
            this.parseMethodDeclaration(decorators, modifiers, false)
          );
          continue;
        }
        if (decorators.length > 0 || modifiers.length > 0) {
          this.error(
            'Expected "fn" after a modifier in an interface body: an interface declares properties, `fn` capabilities and verify { } only'
          );
        }
        members.push(this.parseTypeObjectMember());
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
      const itemAt = this.current;
      try {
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
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
      }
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
    } else if (this.check(TokenType.COLON)) {
      // `fn x(): T` is the TypeScript spelling, and a second spelling of one
      // signature would be a trap in one of them (ADR-026 D1, ADR-040 D1).
      this.error(
        `"${id.name}" declares its result with ":" — a fn returns a shape with "->": fn ${id.name}(…) -> { field: Type }`
      );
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

    // `skill CodeReview from "code-review"` (ADR-053 D1): the fragment is a
    // SKILL.md of the project, which the loader reads. `from` is already
    // reserved by `import`, so no file that parsed before changes meaning.
    let source: AST.SkillSource | null = null;
    if (this.checkKeyword('from')) {
      const from = this.advance();
      if (!this.check(TokenType.STRING)) {
        this.error(
          'Expected the skill to read after "from": skill CodeReview from "code-review" (an installed skill) or from "./skills/review/SKILL.md"'
        );
      }
      const specifier = this.parseStringLiteral();
      source = {
        kind: 'SkillSource',
        specifier,
        file: null,
        span: this.makeSpan(from.span.start, specifier.span.end),
      };
      const sourcedOnDemand = this.parseOnDemandClause();
      if (!this.check(TokenType.LBRACE)) {
        this.consumeOptionalSemicolon();
        const span = this.makeSpan(start, this.previous().span.end);
        return {
          kind: 'SkillDeclaration',
          decorators,
          modifiers,
          id,
          typeParameters,
          body: { kind: 'SkillBody', members: [], span: source.span },
          source,
          ...(sourcedOnDemand ? { onDemand: true } : {}),
          span,
        };
      }
      // A body would be a second text for the same fragment, and which one
      // wins is a rule nobody could read off the file. Reported, then read
      // so the rest of the file still parses, and dropped.
      this.errors.push(
        createError(
          ErrorCode.PARSE_UNEXPECTED_TOKEN,
          `skill ${id.name} reads its text from "${specifier.value}", and declares a body too` +
            `\n\nSuggestion: Remove the body — the SKILL.md is the body. To add checks, declare skill ${id.name}Checks { verify { … } } and require both (ADR-053 D1)`,
          { span: this.peek().span }
        )
      );
    }

    const onDemand = source === null && this.parseOnDemandClause();
    this.expect(TokenType.LBRACE, 'Expected "{"');
    const members: AST.SkillMember[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const itemAt = this.current;
      try {
        if (this.isParamStart()) {
          this.refuseMisplacedParam('a skill body');
        } else if (this.isSlotStart()) {
          this.refuseMisplacedSlot('a skill body');
        } else if (this.isImperativeMemberStart()) {
          const member = this.parseImperativeMember([], 'a skill body');
          if (member !== null) members.push(member);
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
          members.push(this.parseConstraintBlock('skill'));
        } else if (this.checkContextual('verify', TokenType.LBRACE)) {
          members.push(this.parsePersonaVerifyDeclaration());
        } else if (this.checkContextual('instructions', TokenType.COLON)) {
          const instrStart = this.peek().span.start;
          this.advance();
          this.expect(TokenType.COLON, 'Expected ":"');
          // A template reads file and module constants (ADR-042 D7).
          const instructions =
            this.check(TokenType.TEMPLATE_LITERAL) ||
            this.check(TokenType.TEMPLATE_HEAD)
              ? this.grouped(() => this.parseTemplateLiteral())
              : this.parseStringLiteral();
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
              this.error(
                `Expected 'description' property, got '${descId.name}'`
              );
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
        } else if (!this.misplacedPersonaBlock()) {
          members.push(
            this.parseValuedProperty([], this.parseModifiers(), true)
          );
        }
      } catch (thrown) {
        this.recoverItem(thrown, itemAt);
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
        members: source === null ? members : [],
        span: this.makeSpan(start, this.previous().span.end),
      },
      source,
      ...(onDemand ? { onDemand: true } : {}),
      span: this.makeSpan(start, this.previous().span.end),
    };
  }

  /**
   * `on_demand` after a skill's name or its `from "…"` (ADR-053 A3 D1): a
   * contextual word, not a reserved one. True when it was written.
   */
  private parseOnDemandClause(): boolean {
    const token = this.peek();
    if (token.type !== TokenType.IDENTIFIER || token.value !== 'on_demand') {
      return false;
    }
    this.advance();
    return true;
  }

  private parseImportDeclaration(): AST.ImportDeclaration {
    const start = this.peek().span.start;
    this.expectKeyword('import');

    // `import type { A }` is read so that the analyzer can refuse it on the
    // specifier, with its own code (E_SEMANTIC_114): PCL has no type-only
    // import, and a syntax error here would name the wrong defect.
    const typeOnlyDeclaration =
      this.checkKeyword('type') &&
      this.peekNext()?.type === TokenType.LBRACE &&
      this.matchKeyword('type');

    const specifiers: AST.ImportSpecifier[] = [];

    // Default import. `isIdentifier`, as everywhere a name is read: an
    // all-uppercase name lexes as PERSONA_ID, and `import REVIEWER from` must
    // reach the analyzer's refusal (E_SEMANTIC_114) as `import reviewer from`
    // does, not stop on a parse error about the `from` that follows.
    if (isIdentifier(this.peek())) {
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
    if (this.check(TokenType.STAR)) {
      const star = this.advance().span.start;
      this.expectKeyword('as');
      const local = this.parseIdentifier();
      specifiers.push({
        kind: 'ImportNamespaceSpecifier',
        local,
        span: this.makeSpan(star, local.span.end),
      });
    }

    // Named imports
    if (this.match(TokenType.LBRACE)) {
      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        const specifierStart = this.peek().span.start;
        const typeOnly = this.matchKeyword('type') || typeOnlyDeclaration;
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
          span: this.makeSpan(specifierStart, local.span.end),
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
    // A module name is one identifier (ADR-041 D7). `module a::b` is read
    // whole so the refusal spans what was written, then kept under its first
    // segment so its body is still parsed and analysed.
    const written = this.parseQualifiedIdentifier();
    const id = written.parts[0]!;
    if (written.parts.length > 1) {
      this.refuse(
        qualifiedModuleRefusal(
          written.parts.map((part) => part.name),
          written.span
        )
      );
    }

    this.expect(TokenType.LBRACE, 'Expected "{"');
    const body: AST.Statement[] = [];
    this.moduleDepth += 1;
    try {
      while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
        const itemAt = this.current;
        try {
          const stmt = this.parseStatement();
          if (stmt) body.push(stmt);
        } catch (thrown) {
          this.recoverItem(thrown, itemAt);
        }
      }
    } finally {
      this.moduleDepth -= 1;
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
    return this.tokenAt(this.current)!;
  }

  private peekNext(): Token | undefined {
    return this.tokenAt(this.current + 1);
  }

  /** The token `offset` places ahead, for a disambiguation one is not enough for. */
  private peekAhead(offset: number): Token | undefined {
    return this.tokenAt(this.current + offset);
  }

  /** The token at `index`, read as the end of the file from the next stop on. */
  private tokenAt(index: number): Token | undefined {
    return index >= this.nextStop ? this.stopToken! : this.tokens[index];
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

  /**
   * A spelling older documents taught and PCL refuses — `fallback_chain:`,
   * `config {` (ADR-076) — recognised only to name the form that works. The
   * same test as {@link checkContextual}, kept apart on purpose: a contextual
   * word is a word of the language, which the editor grammars highlight; a
   * refused spelling is not, and must not look like one.
   */
  private checkRefusedSpelling(word: string, next: TokenType): boolean {
    return this.checkContextual(word, next);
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
    // A block cut short by the end of the file, or by the next declaration,
    // keeps what it read: reported once, then closed where the input ends.
    if (
      this.errorRecovery &&
      this.isAtEnd() &&
      types.includes(TokenType.RBRACE)
    ) {
      this.report(message);
      return this.peek();
    }
    this.error(message);
    return this.peek(); // Unreachable
  }

  /**
   * Consumes the `>` closing a type-argument or type-parameter list and
   * returns where it ends.
   *
   * The lexer cannot know it is inside a type, so it reads `>>`, `>>>`, `>=`
   * and `>>=` as one operator: `Array<Array<Int>>` closed the inner list with
   * the whole `>>` and left the outer one waiting for a `>` that never came.
   * A compound token is split here instead — its first `>` closes this list,
   * and the rest stays in the same slot as the next token. Replacing in place
   * rather than splicing keeps the split O(1).
   */
  private expectClosingAngle(): Position {
    const token = this.peek();
    if (token.type === TokenType.GT) return this.advance().span.end;

    const rest = ANGLE_REMAINDER.get(token.type);
    if (rest === undefined) {
      this.error('Expected ">" to close the type arguments');
    }
    const s = token.span.start;
    const split: Position = {
      line: s.line,
      column: s.column + 1,
      offset: s.offset + 1,
    };
    this.tokens[this.current] = {
      ...token,
      type: rest,
      value: token.value.slice(1),
      ...(token.raw !== undefined ? { raw: token.raw.slice(1) } : {}),
      span: { ...token.span, start: split },
    };
    return split;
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

  /**
   * From inside a `{ … }` body, up to — not past — the `}` that closes it,
   * nested brackets balanced. The end of the input, or a stop, ends it too.
   */
  private skipToClosingBrace(): void {
    let depth = 0;
    while (!this.isAtEnd()) {
      if (this.check(TokenType.RBRACE) && depth === 0) return;
      if (
        this.check(TokenType.LBRACE) ||
        this.check(TokenType.LPAREN) ||
        this.check(TokenType.LBRACKET)
      ) {
        depth += 1;
      } else if (
        this.check(TokenType.RBRACE) ||
        this.check(TokenType.RPAREN) ||
        this.check(TokenType.RBRACKET)
      ) {
        depth -= 1;
      }
      this.advance();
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
    throw this.report(message);
  }

  /**
   * Records `message` at the current token and returns it. At the end of the
   * input it is recorded once: every block still open there is cut by the
   * same missing `}`, and one diagnostic per nesting level was a cascade.
   */
  private report(message: string): PCLError {
    const token = this.peek();
    const atEnd = this.isAtEnd();
    // Recovery that resumes on the token an error was reported at reads it
    // again as the next item, and a block cut by the end of the input finds
    // its `}` missing where the construct inside it already did: a second
    // parse diagnostic at the same position is the same fault.
    const last = this.errors[this.errors.length - 1];
    if (
      last !== undefined &&
      last.code.startsWith('E_PARSE_') &&
      last.span?.start.offset === token.span.start.offset
    ) {
      return last;
    }
    const stop =
      this.current === this.nextStop ? this.stops[this.stopAt] : undefined;
    // Distinguished, because the fix differs: a wrong token is edited where it
    // is, a truncated file is finished. Both used to report E_PARSE_003.
    const error = createError(
      atEnd ? ErrorCode.PARSE_UNEXPECTED_EOF : ErrorCode.PARSE_UNEXPECTED_TOKEN,
      stop === undefined
        ? `${message} at ${token.span.start.line}:${token.span.start.column}`
        : this.unclosedMessage(message, stop),
      { span: token.span, details: { found: token.value } }
    );
    this.errors.push(error);
    return error;
  }

  /** The diagnostic for a declaration cut short by the next one. */
  private unclosedMessage(message: string, stop: DeclarationStop): string {
    const next = this.tokens[stop.index]!;
    const name = this.tokens[stop.index + 1];
    const { line, column } = stop.opener.span.start;
    const declaration =
      name !== undefined && isIdentifier(name)
        ? `"${next.value} ${name.value}"`
        : `"${next.value}"`;
    return (
      `${message} before ${declaration} at ${next.span.start.line}:${next.span.start.column}: ` +
      `the "{" at ${line}:${column} is never closed\n\n` +
      `Suggestion: Add the missing "}" before line ${next.span.start.line}, ` +
      'so the declaration above ends before the next one begins'
    );
  }

  /** Like `error`, but reports the given span instead of the current token. */
  /**
   * `E_PARSE_001` for a form PCL documents a replacement for (ADR-076): what
   * is wrong, where, and the form that works. Both texts are fixed — nothing
   * written in the file is copied into them (C5).
   */
  private refuseWithFix(message: string, fix: string, span: Span): never {
    const error = createError(
      ErrorCode.PARSE_UNEXPECTED_TOKEN,
      `${message} at ${span.start.line}:${span.start.column}\n\nSuggestion: ${fix}`,
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  private errorAt(message: string, span: Span): never {
    const error = createError(
      ErrorCode.PARSE_UNEXPECTED_TOKEN,
      `${message} at ${span.start.line}:${span.start.column}`,
      { span }
    );
    this.errors.push(error);
    throw error;
  }

  /**
   * Past a top-level statement that failed, to where the next one starts.
   *
   * The brackets the statement opened before it failed are replayed, so the
   * skip ends at the `}` that closes the statement — not at the first `}` of
   * a block inside it, which left the rest of the body to be read as
   * statements and its own `}` reported as an unexpected token. A stop (see
   * {@link declarationStops}) ends the skip like the end of the file does.
   */
  private synchronize(statementStart: number): void {
    if (this.current === statementStart) this.advance();
    const open: TokenType[] = [];
    for (let i = statementStart; i < this.current; i++) {
      nestingAfter(this.tokens[i]!.type, open);
    }
    // Only a brace holds the skip: an unclosed `(` or `[` before the next
    // declaration would otherwise carry it to the end of the file.
    const outside = (): boolean => !open.includes(TokenType.RBRACE);
    const closes = (type: TokenType): boolean =>
      type === TokenType.SEMICOLON || type === TokenType.RBRACE;
    if (outside() && closes(this.previous().type)) return;

    while (!this.isAtEnd()) {
      if (
        outside() &&
        this.check(TokenType.KEYWORD) &&
        SYNC_KEYWORDS.has(this.peek().value)
      ) {
        return;
      }
      const token = this.advance();
      nestingAfter(token.type, open);
      if (outside() && closes(token.type)) return;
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
 * Parse and return just the program AST — or every parse error.
 *
 * Unlike `parse`, this returns no diagnostics beside the program, so a program
 * with errors is answered `Err`: returning it `Ok` dropped the errors, and
 * `transpile()`, built on this, emitted a document silently missing the
 * declaration that failed to parse. Fail closed: `Ok` means the parser
 * reported nothing.
 */
export function parseProgram(
  source: string,
  options?: ParserOptions
): Result<AST.Program, PCLError[]> {
  const result = parse(source, options);
  if (!result.ok) return result;
  if (result.value.errors.length > 0) return Err([...result.value.errors]);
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
  // An expression is answered whole or not at all: returning the part that
  // parsed beside dropped errors is the defect `parseProgram` had.
  if (result.value.errors.length > 0) return Err([...result.value.errors]);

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
  if (result.value.errors.length > 0) return Err([...result.value.errors]);

  const stmt = result.value.program.statements[0];
  if (stmt?.kind === 'TypeDeclaration') {
    return Ok(stmt.type);
  }

  return Err([
    createError(ErrorCode.PARSE_INVALID_SYNTAX, 'Expected type', {}),
  ]);
}
