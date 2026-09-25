/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Parsing a command (ADR-007)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A command is an operation on a **live runtime**, not part of a `.pcl` file
 * (ADR-007 D1). This module turns a token run into one `CommandBody`; the main
 * parser delegates to it so the 4700-line grammar file does not grow a second
 * language inside itself.
 *
 * **A family that parses here has an executor** (ADR-007 D3). A family that
 * does not is refused by name, loudly — never folded into a `HelpCommand`, as
 * the stub this replaces did, because a parse that succeeds is a promise that
 * something happens.
 *
 * @module @pcl/commands/parse
 */

import type * as AST from '../ast';
import { TokenType, type Token } from '../lexer';
import type { PCLError, Span } from '../types';
import { ErrorCode } from '../types';

/** Families this module parses, each with an executor behind it. */
export const IMPLEMENTED_FAMILIES: readonly string[] = [
  'activation',
  'cognitive',
  'configuration',
  'state',
  'help',
];

/** Sub-commands of the activation family, by the word that introduces them. */
const ACTIVATION_WORDS = new Set([
  'clear',
  'reset',
  'spawn',
  'isolate',
  'activate',
  'deactivate',
]);

const COGNITIVE_WORDS = new Set([
  'depth',
  'verbosity',
  'tone',
  'output',
  'lang',
  'context',
]);

const CONFIGURATION_WORDS = new Set([
  'primary',
  'merge',
  'weights',
  'quorum',
  'conflict',
  'topic',
  'delegate',
  'compose',
  'chain',
  'parallel',
]);

const STATE_WORDS = new Set([
  'snapshot',
  'session',
  'export',
  'import',
  'status',
  'convert',
  'pack',
  'template',
]);

/**
 * Families the AST declares that this module does not parse yet. Named here so
 * the refusal can say which tranche builds them, instead of "unexpected token".
 */
const PLANNED_FAMILIES: ReadonlyMap<string, string> = new Map([
  ['team', 'teams and workflows (roadmap 7.7)'],
  ['workflow', 'teams and workflows (roadmap 7.7)'],
  ['event', 'events and observability (roadmap 7.8)'],
  ['trace', 'events and observability (roadmap 7.8)'],
  ['audit', 'events and observability (roadmap 7.8)'],
  ['metrics', 'events and observability (roadmap 7.8)'],
  ['profile', 'events and observability (roadmap 7.8)'],
  ['history', 'events and observability (roadmap 7.8)'],
  ['explain', 'events and observability (roadmap 7.8)'],
  ['diff', 'events and observability (roadmap 7.8)'],
  ['registry', 'registry, modules and tests (roadmap 7.9)'],
  ['module', 'registry, modules and tests (roadmap 7.9)'],
  ['test', 'registry, modules and tests (roadmap 7.9)'],
  ['load', 'registry, modules and tests (roadmap 7.9)'],
  ['remote', 'registry, modules and tests (roadmap 7.9)'],
  ['query', 'the PQL engine (roadmap 7.10)'],
  ['select', 'the PQL engine (roadmap 7.10)'],
  ['debug', 'debug and security (roadmap 7.11)'],
  ['security', 'debug and security (roadmap 7.11)'],
]);

export interface CommandParseResult {
  readonly body: AST.CommandBody | null;
  /** Index of the first token after the command. */
  readonly next: number;
  readonly errors: readonly PCLError[];
}

/**
 * Reads one command body from `tokens`, starting at `start` (the token just
 * after the prefix).
 */
export function parseCommandBody(
  tokens: readonly Token[],
  start: number
): CommandParseResult {
  return new CommandParser(tokens, start).parse();
}

class CommandParser {
  private current: number;
  private readonly errors: PCLError[] = [];

  constructor(
    private readonly tokens: readonly Token[],
    start: number
  ) {
    this.current = start;
  }

  parse(): CommandParseResult {
    const body = this.parseBody();
    return { body, next: this.current, errors: this.errors };
  }

  private parseBody(): AST.CommandBody | null {
    const startSpan = this.peek().span;

    // `+ID` / `-ID` — the activation shorthand, and the only form that starts
    // with an operator rather than a word.
    if (this.check(TokenType.PLUS) || this.check(TokenType.MINUS)) {
      return this.parseActivationShorthand(startSpan);
    }

    const word = this.word();
    if (word === null) {
      this.error(
        'Expected a command',
        this.peek().span,
        `Commands start with a word or a sign, e.g. /persona +Auditor, /persona clear, /persona depth=4`
      );
      return null;
    }

    if (word === 'help') {
      this.advance();
      return this.parseHelp(startSpan);
    }
    if (ACTIVATION_WORDS.has(word)) {
      this.advance();
      return this.parseActivationWord(word, startSpan);
    }
    if (COGNITIVE_WORDS.has(word)) {
      this.advance();
      return this.parseCognitive(word, startSpan);
    }
    if (CONFIGURATION_WORDS.has(word)) {
      this.advance();
      return this.parseConfiguration(word, startSpan);
    }
    if (STATE_WORDS.has(word)) {
      this.advance();
      return this.parseState(word, startSpan);
    }

    const planned = PLANNED_FAMILIES.get(word);
    if (planned) {
      // Refused by name rather than folded into a HelpCommand. A command that
      // parsed into the wrong node and then did nothing is how this language
      // spent fifteen families being "supported" (ADR-007 D3).
      this.error(
        `The "${word}" command is not implemented yet`,
        this.peek().span,
        `It is built in ${planned}. Implemented today: ${IMPLEMENTED_FAMILIES.join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    this.error(
      `Unknown command "${word}"`,
      this.peek().span,
      `Implemented today: ${IMPLEMENTED_FAMILIES.join(', ')}. Write /persona help for the list`
    );
    this.skipToEnd();
    return null;
  }

  // ── activation ───────────────────────────────────────────────────────────

  /** `+Auditor -Critic +Writer` — any number, in any order. */
  private parseActivationShorthand(startSpan: Span): AST.CommandBody | null {
    const activate: AST.PersonaReference[] = [];
    const deactivate: AST.PersonaReference[] = [];

    while (this.check(TokenType.PLUS) || this.check(TokenType.MINUS)) {
      const sign = this.advance();
      const target = this.personaReference();
      if (target === null) return null;
      (sign.type === TokenType.PLUS ? activate : deactivate).push(target);
    }

    if (activate.length > 0 && deactivate.length > 0) {
      // Both in one command would need an order to be meaningful, and the
      // order of a chat line is not a contract. Two commands say it plainly.
      this.error(
        'A command activates or deactivates, not both',
        startSpan,
        'Write two commands: /persona +A then /persona -B'
      );
      return null;
    }

    const isActivate = activate.length > 0;
    return {
      kind: 'ActivationCommand',
      subKind: isActivate ? 'activate' : 'deactivate',
      targets: isActivate ? activate : deactivate,
      options: [],
      count: null,
      span: this.spanFrom(startSpan),
    };
  }

  private parseActivationWord(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    if (word === 'clear' || word === 'reset') {
      return {
        kind: 'ActivationCommand',
        subKind: word,
        targets: [],
        options: [],
        count: null,
        span: this.spanFrom(startSpan),
      };
    }

    if (word === 'spawn') return this.parseSpawn(startSpan);

    // `activate X`, `deactivate X`, `isolate X`
    const targets: AST.PersonaReference[] = [];
    while (this.isPersonaStart()) {
      const target = this.personaReference();
      if (target === null) return null;
      targets.push(target);
    }

    if (targets.length === 0) {
      this.error(
        `"${word}" needs a persona`,
        this.peek().span,
        `e.g. /persona ${word} Auditor`
      );
      return null;
    }

    return {
      kind: 'ActivationCommand',
      subKind: word as 'activate' | 'deactivate' | 'isolate',
      targets,
      options: [],
      count: null,
      span: this.spanFrom(startSpan),
    };
  }

  /**
   * `spawn 3xAuditor`, and the spaced forms `spawn 3 x Auditor` / `spawn 3
   * Auditor`.
   *
   * The lexer reads `3xAuditor` as `3` then the identifier `xAuditor`, so the
   * `x` is unglued here. A persona genuinely named `xFoo` is reachable by
   * writing the spaced form, and the ambiguity is stated rather than silently
   * resolved one way.
   */
  private parseSpawn(startSpan: Span): AST.CommandBody | null {
    if (!this.check(TokenType.NUMBER_INT)) {
      this.error(
        'spawn needs a count',
        this.peek().span,
        'e.g. /persona spawn 3xAuditor, or /persona spawn 3 Auditor'
      );
      return null;
    }
    const countToken = this.advance();
    const count = Number(countToken.value);

    // `x` written on its own, as in `spawn 3 x Auditor`.
    if (this.check(TokenType.IDENTIFIER) && this.peek().value === 'x') {
      this.advance();
    }

    let target: AST.PersonaReference | null;
    const next = this.peek();
    const glued = /^x([A-Za-z_][A-Za-z0-9_]*)$/.exec(next.value ?? '');

    if (next.type === TokenType.IDENTIFIER && glued) {
      this.advance();
      target = {
        kind: 'PersonaReference',
        ref: {
          type: 'id',
          id: { kind: 'Identifier', name: glued[1], span: next.span },
        },
        span: next.span,
      };
    } else {
      target = this.personaReference();
    }

    if (target === null) {
      this.error(
        'spawn needs a persona',
        this.peek().span,
        'e.g. /persona spawn 3xAuditor'
      );
      return null;
    }

    const literal: AST.NumberLiteral = {
      kind: 'NumberLiteral',
      value: count,
      raw: countToken.value,
      span: countToken.span,
    };

    // The AST has a dedicated spawn reference carrying its own count; using it
    // keeps `PersonaReference` self-describing rather than needing the command
    // beside it to be meaningful.
    return {
      kind: 'ActivationCommand',
      subKind: 'spawn',
      targets: [
        {
          kind: 'PersonaReference',
          ref: {
            type: 'spawn',
            count: literal,
            persona:
              target.ref.type === 'id' ? target.ref.id : identifierOf(target),
          },
          span: this.spanFrom(countToken.span),
        },
      ],
      options: [],
      count: literal,
      span: this.spanFrom(startSpan),
    };
  }

  // ── cognitive ────────────────────────────────────────────────────────────

  /** `depth=4`, `tone=formal`, `output=markdown`, `lang=fr`. */
  private parseCognitive(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    this.match(TokenType.EQ);

    const token = this.peek();
    if (
      token.type === TokenType.NUMBER_INT ||
      token.type === TokenType.NUMBER_FLOAT
    ) {
      this.advance();
      return {
        kind: 'CognitiveCommand',
        subKind: word as AST.CognitiveCommand['subKind'],
        value: {
          kind: 'NumberLiteral',
          value: Number(token.value),
          raw: token.value,
          span: token.span,
        },
        span: this.spanFrom(startSpan),
      };
    }

    if (token.type === TokenType.STRING) {
      this.advance();
      return {
        kind: 'CognitiveCommand',
        subKind: word as AST.CognitiveCommand['subKind'],
        value: {
          kind: 'StringLiteral',
          value: token.value,
          raw: JSON.stringify(token.value),
          span: token.span,
        },
        span: this.spanFrom(startSpan),
      };
    }

    const name = this.word();
    if (name === null) {
      this.error(
        `"${word}" needs a value`,
        token.span,
        `e.g. /persona ${word}=${word === 'depth' || word === 'verbosity' ? '4' : 'formal'}`
      );
      return null;
    }
    this.advance();

    return {
      kind: 'CognitiveCommand',
      subKind: word as AST.CognitiveCommand['subKind'],
      value: { kind: 'Identifier', name, span: token.span },
      span: this.spanFrom(startSpan),
    };
  }

  // ── configuration ────────────────────────────────────────────────────────

  /**
   * `primary=ID`, `merge=MODE`, `quorum=N/M`, `weights A=1,B=2`,
   * `conflict=A>B>C`.
   */
  private parseConfiguration(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    this.match(TokenType.EQ);

    if (word === 'weights') return this.parseWeights(startSpan);
    if (word === 'quorum') return this.parseQuorum(startSpan);
    if (word === 'conflict') return this.parseConflict(startSpan);

    const token = this.peek();
    const name = this.word();
    if (name === null) {
      this.error(
        `"${word}" needs a value`,
        token.span,
        `e.g. /persona ${word}=${word === 'merge' ? 'consensus' : 'Auditor'}`
      );
      return null;
    }
    this.advance();

    return {
      kind: 'ConfigurationCommand',
      subKind: word as AST.ConfigurationCommand['subKind'],
      value: { kind: 'Identifier', name, span: token.span },
      options: [],
      span: this.spanFrom(startSpan),
    };
  }

  /** `weights Auditor=2,Critic=1`. */
  private parseWeights(startSpan: Span): AST.CommandBody | null {
    const options: AST.CommandOption[] = [];

    do {
      const nameToken = this.peek();
      const name = this.word();
      if (name === null) {
        this.error(
          'weights needs pairs of persona and number',
          nameToken.span,
          'e.g. /persona weights Auditor=2,Critic=1'
        );
        return null;
      }
      this.advance();

      if (!this.match(TokenType.EQ)) {
        this.error('Expected "=" after a persona name', this.peek().span);
        return null;
      }

      const valueToken = this.peek();
      if (
        valueToken.type !== TokenType.NUMBER_INT &&
        valueToken.type !== TokenType.NUMBER_FLOAT
      ) {
        this.error('A weight must be a number', valueToken.span);
        return null;
      }
      this.advance();

      options.push({
        kind: 'CommandOption',
        name: { kind: 'Identifier', name, span: nameToken.span },
        value: {
          kind: 'NumberLiteral',
          value: Number(valueToken.value),
          raw: valueToken.value,
          span: valueToken.span,
        },
        span: this.spanFrom(nameToken.span),
      });
    } while (this.match(TokenType.COMMA));

    return {
      kind: 'ConfigurationCommand',
      subKind: 'weights',
      value: null,
      options,
      span: this.spanFrom(startSpan),
    };
  }

  /** `quorum=2/3`, and the bare `quorum=2`. */
  private parseQuorum(startSpan: Span): AST.CommandBody | null {
    const numerator = this.peek();
    if (numerator.type !== TokenType.NUMBER_INT) {
      this.error(
        'quorum needs a number',
        numerator.span,
        'e.g. /persona quorum=2/3, or /persona quorum=2'
      );
      return null;
    }
    this.advance();

    let raw = numerator.value;
    if (this.match(TokenType.SLASH)) {
      const denominator = this.peek();
      if (denominator.type !== TokenType.NUMBER_INT) {
        this.error('quorum needs a number after "/"', denominator.span);
        return null;
      }
      this.advance();
      raw = `${numerator.value}/${denominator.value}`;
    }

    return {
      kind: 'ConfigurationCommand',
      subKind: 'quorum',
      value: {
        kind: 'StringLiteral',
        value: raw,
        raw: JSON.stringify(raw),
        span: this.spanFrom(numerator.span),
      },
      options: [],
      span: this.spanFrom(startSpan),
    };
  }

  /** `conflict=A>B>C` — a resolution order. */
  private parseConflict(startSpan: Span): AST.CommandBody | null {
    const order: string[] = [];

    do {
      const token = this.peek();
      const name = this.word();
      if (name === null) {
        this.error(
          'conflict needs an order of personas',
          token.span,
          'e.g. /persona conflict=Auditor>Critic>Writer'
        );
        return null;
      }
      this.advance();
      order.push(name);
    } while (this.match(TokenType.GT));

    const value = order.join('>');
    return {
      kind: 'ConfigurationCommand',
      subKind: 'conflict',
      value: {
        kind: 'StringLiteral',
        value,
        raw: JSON.stringify(value),
        span: this.spanFrom(startSpan),
      },
      options: [],
      span: this.spanFrom(startSpan),
    };
  }

  // ── state ────────────────────────────────────────────────────────────────

  /** `snapshot save ID`, `session load NAME`, `export`, `import URL`. */
  private parseState(word: string, startSpan: Span): AST.CommandBody | null {
    let action: string | null = null;
    let target: AST.Identifier | AST.StringLiteral | null = null;

    if (word === 'snapshot' || word === 'session') {
      const actionName = this.word();
      if (actionName === null) {
        this.error(
          `"${word}" needs an action`,
          this.peek().span,
          `e.g. /persona ${word} save my-state`
        );
        return null;
      }
      this.advance();
      action = actionName;
    }

    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      target = {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    } else {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: this.spanFrom(token.span) };
      }
    }

    return {
      kind: 'StateCommand',
      subKind: word as AST.StateCommand['subKind'],
      action,
      target,
      options: [],
      span: this.spanFrom(startSpan),
    };
  }

  // ── help ─────────────────────────────────────────────────────────────────

  private parseHelp(startSpan: Span): AST.CommandBody {
    const token = this.peek();
    const topic = this.word();
    if (topic !== null) this.advance();

    return {
      kind: 'HelpCommand',
      topic:
        topic === null
          ? null
          : { kind: 'Identifier', name: topic, span: token.span },
      span: this.spanFrom(startSpan),
    };
  }

  // ── primitives ───────────────────────────────────────────────────────────

  /** `Auditor`, `ns::Auditor`, `Auditor@1.2.0`. */
  private personaReference(): AST.PersonaReference | null {
    const token = this.peek();
    if (!this.isPersonaStart()) {
      this.error(
        'Expected a persona',
        token.span,
        'A persona is an identifier, e.g. Auditor'
      );
      return null;
    }
    this.advance();

    return {
      kind: 'PersonaReference',
      ref: {
        type: 'id',
        id: { kind: 'Identifier', name: token.value, span: token.span },
      },
      span: token.span,
    };
  }

  private isPersonaStart(): boolean {
    return this.check(TokenType.IDENTIFIER) || this.check(TokenType.PERSONA_ID);
  }

  /**
   * A name that may contain hyphens, as `before-review` does.
   *
   * The lexer splits `before-review` into three tokens, because a hyphen is an
   * operator in the expression grammar. Snapshot and session names are written
   * by people, and `before-review` is what a person writes; requiring quotes
   * for it would be the grammar's problem leaking into the operator's hands.
   */
  private nameRun(): string | null {
    const first = this.word();
    if (first === null) return null;
    this.advance();

    let name = first;
    while (
      this.check(TokenType.MINUS) &&
      this.isNameToken(this.tokens[this.current + 1])
    ) {
      this.advance();
      name += `-${this.peek().value}`;
      this.advance();
    }
    return name;
  }

  private isNameToken(token: Token | undefined): boolean {
    return (
      token !== undefined &&
      (token.type === TokenType.IDENTIFIER ||
        token.type === TokenType.KEYWORD ||
        token.type === TokenType.NUMBER_INT)
    );
  }

  /**
   * The current token read as a bare word.
   *
   * Many command words (`merge`, `depth`, `clear`, `spawn`) are lexer
   * keywords, so a command parser that only accepted identifiers would refuse
   * most of its own vocabulary.
   */
  private word(): string | null {
    const token = this.peek();
    if (
      token.type === TokenType.IDENTIFIER ||
      token.type === TokenType.KEYWORD ||
      token.type === TokenType.PERSONA_ID
    ) {
      return token.value;
    }
    return null;
  }

  private peek(): Token {
    return this.tokens[Math.min(this.current, this.tokens.length - 1)];
  }

  private advance(): Token {
    const token = this.peek();
    if (this.current < this.tokens.length - 1) this.current++;
    return token;
  }

  private check(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private match(type: TokenType): boolean {
    if (!this.check(type)) return false;
    this.advance();
    return true;
  }

  /** After a refusal, consume the rest so one bad command is one diagnostic. */
  private skipToEnd(): void {
    while (
      !this.check(TokenType.EOF) &&
      !this.check(TokenType.NEWLINE) &&
      !this.check(TokenType.SEMICOLON)
    ) {
      this.advance();
    }
  }

  private spanFrom(start: Span): Span {
    const end = this.tokens[Math.max(0, this.current - 1)]?.span ?? start;
    return {
      start: start.start,
      end: end.end,
      ...(start.source ? { source: start.source } : {}),
    };
  }

  private error(message: string, span: Span, suggestion?: string): void {
    this.errors.push({
      code: ErrorCode.PARSE_INVALID_COMMAND,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  }
}

/** The identifier a persona reference names, whatever form it took. */
export function identifierOf(reference: AST.PersonaReference): AST.Identifier {
  const ref = reference.ref;
  if (ref.type === 'id') return ref.id;
  if (ref.type === 'spawn') return ref.persona;
  return ref.path.parts[ref.path.parts.length - 1];
}
