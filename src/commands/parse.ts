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
 * **A family that parses here has an executor** (ADR-007 D3). All fifteen do.
 * Where a sub-command cannot be carried out, the executor refuses it by name
 * and says what is missing — it is never a parse that quietly does nothing,
 * which is what the `HelpCommand` stub this replaces did for every command in
 * the language.
 *
 * Two constructs are not re-implemented here: an inline workflow pipeline and
 * a `debug eval` expression are handed to the real parser
 * (`parseWorkflowSteps`, `parseExpression`). A second dialect of `->` or of
 * `==` would be worse than no command language at all.
 *
 * @module @pcl/commands/parse
 */

import type * as AST from '../ast';
import { TokenType, type Token } from '../lexer';
import { parseExpression, parseWorkflowSteps } from '../parser';
import type { ComparisonOp, PCLError, Span } from '../types';
import { ErrorCode } from '../types';

/** Families this module parses, each with an executor behind it. */
export const IMPLEMENTED_FAMILIES: readonly string[] = [
  'activation',
  'cognitive',
  'configuration',
  'debug',
  'event',
  'help',
  'module',
  'observability',
  'query',
  'registry',
  'security',
  'state',
  'team',
  'test',
  'workflow',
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

/** `observability` sub-commands, each of which is also its own first word. */
const OBSERVABILITY_WORDS = new Set([
  'trace',
  'audit',
  'diff',
  'explain',
  'history',
  'metrics',
  'profile',
]);

const TEAM_WORDS = new Set([
  'load',
  'unload',
  'list',
  'show',
  'create',
  'edit',
  'delete',
]);

const WORKFLOW_WORDS = new Set([
  'show',
  'run',
  'save',
  'delete',
  'list',
  'graph',
  'export',
  'import',
  'pause',
  'resume',
  'cancel',
  'status',
]);

const REGISTRY_WORDS = new Set([
  'list',
  'show',
  'search',
  'add',
  'remove',
  'sync',
  'auth',
  'publish',
  'install',
  'update',
  'remote',
]);

const STATE_ACTIONS = new Set(['save', 'load', 'list', 'delete']);

const DEBUG_WORDS = new Set([
  'enable',
  'disable',
  'breakpoint',
  'step',
  'inspect',
  'stack',
  'watch',
  'unwatch',
  'eval',
]);

const SECURITY_WORDS = new Set([
  'audit',
  'scan',
  'allowlist',
  'sign',
  'verify',
]);

const MODULE_WORDS = new Set([
  'create',
  'import',
  'export',
  'list',
  'deps',
  'namespace',
  'alias',
]);

const EVENT_WORDS = new Set(['emit', 'on', 'off', 'list', 'watch', 'unwatch']);

const TEST_WORDS = new Set([
  'create',
  'run',
  'assert',
  'mock',
  'coverage',
  'benchmark',
  'report',
  'watch',
]);

const QUERY_WORDS = new Set(['select', 'save', 'run', 'list', 'explain']);

const PQL_TABLES = new Set([
  'personas',
  'teams',
  'workflows',
  'skills',
  'registries',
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
 *
 * `source` is the original line. It is needed only where a construct is handed
 * back to the real parser (inline workflows, `debug eval`), which reads text,
 * not tokens.
 */
export function parseCommandBody(
  tokens: readonly Token[],
  start: number,
  source = ''
): CommandParseResult {
  return new CommandParser(tokens, start, source).parse();
}

class CommandParser {
  private current: number;
  private readonly errors: PCLError[] = [];

  constructor(
    private readonly tokens: readonly Token[],
    start: number,
    private readonly source: string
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
    if (word === 'team') {
      this.advance();
      return this.parseTeam(startSpan);
    }
    if (word === 'workflow') {
      this.advance();
      return this.parseWorkflow(startSpan);
    }
    if (word === 'registry') {
      this.advance();
      return this.parseRegistry(startSpan);
    }
    if (word === 'module') {
      this.advance();
      return this.parseModule(startSpan);
    }
    if (word === 'event') {
      this.advance();
      return this.parseEvent(startSpan);
    }
    if (word === 'test') {
      this.advance();
      return this.parseTest(startSpan);
    }
    if (word === 'debug') {
      this.advance();
      return this.parseDebug(startSpan);
    }
    if (word === 'security') {
      this.advance();
      return this.parseSecurity(startSpan);
    }
    if (word === 'query') {
      this.advance();
      return this.parseQuery(startSpan);
    }
    // `select …` with no family word: PQL reads like itself, and a query is
    // the one command an operator is likely to paste from elsewhere. Case is
    // ignored for PQL alone, because `SELECT` is how a query is written.
    if (word.toLowerCase() === 'select') {
      return this.parseQuerySelect(startSpan);
    }
    // `status` belongs to state, `trace`/`audit`/… to observability. Checked
    // after the family words so `/persona team list` is a team command.
    if (STATE_WORDS.has(word)) {
      this.advance();
      return this.parseState(word, startSpan);
    }
    if (OBSERVABILITY_WORDS.has(word)) {
      this.advance();
      return this.parseObservability(word, startSpan);
    }

    this.error(
      `Unknown command "${word}"`,
      this.peek().span,
      `Families: ${IMPLEMENTED_FAMILIES.join(', ')}. Write /persona help for the list`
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

    // `lang=pt-BR` is one value written with a hyphen, which the lexer splits.
    const name = word === 'lang' ? this.nameRun() : this.consumeWord();
    if (name === null) {
      this.error(
        `"${word}" needs a value`,
        token.span,
        `e.g. /persona ${word}=${word === 'depth' || word === 'verbosity' ? '4' : word === 'lang' ? 'fr' : 'formal'}`
      );
      return null;
    }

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
   * `conflict=A>B>C`, `topic=…`, `delegate subject=ID`, and the three
   * composition forms `compose`, `chain` and `parallel`.
   */
  private parseConfiguration(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    if (word === 'weights' || word === 'delegate') {
      this.match(TokenType.EQ);
      return this.parsePairs(word, startSpan);
    }
    if (word === 'compose' || word === 'parallel') {
      return this.parseMemberList(word, startSpan, TokenType.COMMA);
    }
    if (word === 'chain') {
      return this.parseMemberList(word, startSpan, TokenType.GT);
    }

    this.match(TokenType.EQ);

    if (word === 'quorum') return this.parseQuorum(startSpan);
    if (word === 'conflict') return this.parseConflict(startSpan);

    const token = this.peek();
    if (word === 'topic' && token.type === TokenType.STRING) {
      this.advance();
      return {
        kind: 'ConfigurationCommand',
        subKind: 'topic',
        value: {
          kind: 'StringLiteral',
          value: token.value,
          raw: JSON.stringify(token.value),
          span: token.span,
        },
        options: [],
        span: this.spanFrom(startSpan),
      };
    }

    const name = word === 'topic' ? this.nameRun() : this.consumeWord();
    if (name === null) {
      this.error(
        `"${word}" needs a value`,
        token.span,
        `e.g. /persona ${word}=${word === 'merge' ? 'consensus' : word === 'topic' ? '"the release"' : 'Auditor'}`
      );
      return null;
    }

    return {
      kind: 'ConfigurationCommand',
      subKind: word as AST.ConfigurationCommand['subKind'],
      value: { kind: 'Identifier', name, span: token.span },
      options: [],
      span: this.spanFrom(startSpan),
    };
  }

  /**
   * `weights Auditor=2,Critic=1` and `delegate security=Auditor`.
   *
   * Both are lists of `name=value`; only the value's type differs, so they
   * share one reader rather than two that drift.
   */
  private parsePairs(
    word: 'weights' | 'delegate',
    startSpan: Span
  ): AST.CommandBody | null {
    const options: AST.CommandOption[] = [];

    do {
      const nameToken = this.peek();
      const name = this.nameRun();
      if (name === null) {
        this.error(
          `${word} needs pairs of name and value`,
          nameToken.span,
          word === 'weights'
            ? 'e.g. /persona weights Auditor=2,Critic=1'
            : 'e.g. /persona delegate security=Auditor'
        );
        return null;
      }

      if (!this.match(TokenType.EQ)) {
        this.error(`Expected "=" after "${name}"`, this.peek().span);
        return null;
      }

      const valueToken = this.peek();
      if (word === 'weights') {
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
      } else {
        const persona = this.consumeWord();
        if (persona === null) {
          this.error(
            'A delegate must name a persona',
            valueToken.span,
            'e.g. /persona delegate security=Auditor'
          );
          return null;
        }
        options.push({
          kind: 'CommandOption',
          name: { kind: 'Identifier', name, span: nameToken.span },
          value: { kind: 'Identifier', name: persona, span: valueToken.span },
          span: this.spanFrom(nameToken.span),
        });
      }
    } while (this.match(TokenType.COMMA));

    return {
      kind: 'ConfigurationCommand',
      subKind: word,
      value: null,
      options,
      span: this.spanFrom(startSpan),
    };
  }

  /**
   * `compose A,B`, `chain A>B>C`, `parallel A,B` — and each with a team name
   * in front, `compose Review = A,B`.
   *
   * The name is told from the first member by what follows it: a `=` makes it
   * the team's name, anything else makes it a member. No lookahead beyond one
   * token, and no form that silently means the other one.
   */
  private parseMemberList(
    word: 'compose' | 'chain' | 'parallel',
    startSpan: Span,
    separator: TokenType
  ): AST.CommandBody | null {
    this.match(TokenType.EQ);

    let teamName: AST.Identifier | null = null;
    const members: AST.CommandOption[] = [];

    const firstToken = this.peek();
    const first = this.consumeWord();
    if (first === null) {
      this.error(
        `${word} needs personas`,
        firstToken.span,
        word === 'chain'
          ? 'e.g. /persona chain Auditor>Critic>Writer'
          : `e.g. /persona ${word} Auditor,Critic`
      );
      return null;
    }

    if (this.match(TokenType.EQ)) {
      teamName = { kind: 'Identifier', name: first, span: firstToken.span };
    } else {
      members.push(this.memberOption(first, firstToken.span));
      if (!this.match(separator)) {
        return this.memberListBody(word, teamName, members, startSpan);
      }
    }

    do {
      const token = this.peek();
      const name = this.consumeWord();
      if (name === null) {
        this.error(`${word} needs personas`, token.span);
        return null;
      }
      members.push(this.memberOption(name, token.span));
    } while (this.match(separator));

    return this.memberListBody(word, teamName, members, startSpan);
  }

  private memberOption(name: string, span: Span): AST.CommandOption {
    return {
      kind: 'CommandOption',
      name: { kind: 'Identifier', name, span },
      value: null,
      span,
    };
  }

  private memberListBody(
    word: 'compose' | 'chain' | 'parallel',
    teamName: AST.Identifier | null,
    members: readonly AST.CommandOption[],
    startSpan: Span
  ): AST.CommandBody {
    return {
      kind: 'ConfigurationCommand',
      subKind: word,
      value: teamName,
      options: members,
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
      const name = this.consumeWord();
      if (name === null) {
        this.error(
          'conflict needs an order of personas',
          token.span,
          'e.g. /persona conflict=Auditor>Critic>Writer'
        );
        return null;
      }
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

  // ── team ─────────────────────────────────────────────────────────────────

  /**
   * `team list`, `team show R`, `team load R`, `team unload R`, `team delete R`
   * and the two that carry a body, `team create R [A, B] merge=consensus` and
   * `team edit R merge=debate`.
   *
   * `create` and `edit` build a real {@link AST.TeamBody}: the same node the
   * file grammar produces, so the runtime loads a team the same way whether it
   * was declared or composed, and `TeamCommand.body` is not a field nothing
   * fills.
   */
  private parseTeam(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !TEAM_WORDS.has(word)) {
      this.error(
        `Unknown team command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...TEAM_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    let target: AST.Identifier | null = null;
    if (this.isWordStart()) {
      const token = this.peek();
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: token.span };
      }
    }

    if (word !== 'list' && target === null) {
      this.error(
        `"team ${word}" needs a team name`,
        this.peek().span,
        `e.g. /persona team ${word} Review`
      );
      return null;
    }

    let body: AST.TeamBody | null = null;
    if (word === 'create' || word === 'edit') {
      body = this.parseTeamBody(word);
      if (body === null) return null;
    }

    return {
      kind: 'TeamCommand',
      subKind: word as AST.TeamCommand['subKind'],
      target,
      options: [],
      body,
      span: this.spanFrom(startSpan),
    };
  }

  /** `[A, B] merge=consensus primary=A quorum=2/3 conflict=A>B`. */
  private parseTeamBody(word: string): AST.TeamBody | null {
    const start = this.peek().span;
    const members: AST.TeamMember[] = [];

    // A bare word here is a member only when it is not `key=value`: the
    // member list is optional, and `team edit R merge=vote` starts with a
    // setting.
    if (
      this.check(TokenType.LBRACKET) ||
      (this.isWordStart() && !this.isOptionAhead())
    ) {
      const bracketed = this.match(TokenType.LBRACKET);
      const refs: AST.PersonaReference[] = [];

      if (!bracketed || !this.check(TokenType.RBRACKET)) {
        do {
          const ref = this.personaReference();
          if (ref === null) return null;
          refs.push(ref);
        } while (this.match(TokenType.COMMA));
      }

      if (bracketed && !this.match(TokenType.RBRACKET)) {
        this.error('Expected "]" after the member list', this.peek().span);
        return null;
      }

      if (refs.length > 0) {
        members.push({
          kind: 'TeamMembersDeclaration',
          members: refs,
          span: this.spanFrom(start),
        });
      }
    }

    while (this.isWordStart()) {
      const keyToken = this.peek();
      const key = this.consumeWord();
      if (key === null) break;

      if (!this.match(TokenType.EQ) && !this.match(TokenType.COLON)) {
        this.error(
          `Expected "=" after "${key}"`,
          this.peek().span,
          'e.g. merge=consensus'
        );
        return null;
      }

      const member = this.teamBodyMember(key, keyToken.span);
      if (member === null) return null;
      members.push(member);
    }

    if (members.length === 0) {
      this.error(
        `"team ${word}" needs members or settings`,
        this.peek().span,
        'e.g. /persona team create Review [Auditor, Critic] merge=consensus'
      );
      return null;
    }

    return { kind: 'TeamBody', members, span: this.spanFrom(start) };
  }

  private teamBodyMember(key: string, keySpan: Span): AST.TeamMember | null {
    switch (key) {
      case 'merge': {
        const token = this.peek();
        const mode = this.consumeWord();
        if (mode === null) {
          this.error('merge needs a mode', token.span);
          return null;
        }
        return {
          kind: 'TeamMergeDeclaration',
          mode: {
            kind: 'SimpleMergeMode',
            mode: mode as AST.TeamMergeDeclaration['mode']['mode'],
            span: token.span,
          },
          span: this.spanFrom(keySpan),
        };
      }

      case 'primary': {
        const ref = this.personaReference();
        if (ref === null) return null;
        return {
          kind: 'TeamPrimaryDeclaration',
          primary: ref,
          span: this.spanFrom(keySpan),
        };
      }

      case 'quorum': {
        const required = this.peek();
        if (required.type !== TokenType.NUMBER_INT) {
          this.error('quorum needs a number', required.span);
          return null;
        }
        this.advance();
        let total = required;
        if (this.match(TokenType.SLASH)) {
          total = this.peek();
          if (total.type !== TokenType.NUMBER_INT) {
            this.error('quorum needs a number after "/"', total.span);
            return null;
          }
          this.advance();
        }
        return {
          kind: 'TeamQuorumDeclaration',
          required: {
            kind: 'NumberLiteral',
            value: Number(required.value),
            raw: required.value,
            span: required.span,
          },
          total: {
            kind: 'NumberLiteral',
            value: Number(total.value),
            raw: total.value,
            span: total.span,
          },
          span: this.spanFrom(keySpan),
        };
      }

      case 'conflict': {
        const order: AST.PersonaReference[] = [];
        do {
          const ref = this.personaReference();
          if (ref === null) return null;
          order.push(ref);
        } while (this.match(TokenType.GT));
        return {
          kind: 'TeamConflictDeclaration',
          order,
          span: this.spanFrom(keySpan),
        };
      }

      default:
        this.error(
          `Unknown team setting "${key}"`,
          keySpan,
          'One of: merge, primary, quorum, conflict'
        );
        return null;
    }
  }

  // ── workflow ─────────────────────────────────────────────────────────────

  /**
   * `workflow list|show|graph|run|pause|resume|cancel|status|save|delete|
   * export|import`, and the inline form `workflow Auditor -> Critic as Review`.
   *
   * Anything that is not one of the sub-command words is an inline pipeline,
   * read by the **real** parser from the rest of the line (ADR-007: one
   * grammar, not two).
   */
  private parseWorkflow(startSpan: Span): AST.CommandBody | null {
    const word = this.word();

    if (word !== null && WORKFLOW_WORDS.has(word)) {
      // `workflow run List` is a run; `workflow list` is the listing. The
      // difference is whether a name follows, and only `run` needs one.
      this.advance();
      // `show` and `graph` are the same reading of a declaration, and an
      // operator writes whichever comes to mind; one node, one executor.
      return this.parseWorkflowSub(word === 'show' ? 'graph' : word, startSpan);
    }

    return this.parseWorkflowInline(startSpan);
  }

  private parseWorkflowSub(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    let target: AST.Identifier | AST.StringLiteral | null = null;
    const options: AST.CommandOption[] = [];

    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      target = {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    } else if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: token.span };
      }
    }

    // `workflow save N = A -> B` reads the pipeline with the real parser and
    // keeps its **own** sub-command. Routing it to `inline` would leave the
    // `save` member of the AST built by nothing, which is the defect this whole
    // phase exists to remove.
    if (word === 'save' && target !== null && this.match(TokenType.EQ)) {
      const inline = this.parseWorkflowInline(startSpan);
      if (inline === null) return null;
      const pipeline = inline as AST.WorkflowCommand;
      return {
        kind: 'WorkflowCommand',
        subKind: 'save',
        target: pipeline.target,
        options: [],
        saveAs:
          target.kind === 'Identifier'
            ? target
            : { kind: 'Identifier', name: target.value, span: target.span },
        span: this.spanFrom(startSpan),
      };
    }

    if (
      (word === 'run' || word === 'import' || word === 'save') &&
      target === null
    ) {
      this.error(
        `"workflow ${word}" needs a ${word === 'import' ? 'path' : 'name'}`,
        this.peek().span,
        word === 'run'
          ? 'e.g. /persona workflow run Review with "the diff"'
          : word === 'save'
            ? 'e.g. /persona workflow save Review = Auditor -> Critic'
            : 'e.g. /persona workflow import "flows.pcl"'
      );
      return null;
    }

    // `run W with "input"` — the input travels as an option so the AST node
    // keeps one target, and a run without input stays legal.
    if (word === 'run' && this.wordIs('with')) {
      this.advance();
      const inputToken = this.peek();
      const literal = this.stringOrWord(inputToken);
      if (literal === null) {
        this.error(
          '"with" needs an input',
          inputToken.span,
          'e.g. /persona workflow run Review with "the diff"'
        );
        return null;
      }
      options.push({
        kind: 'CommandOption',
        name: { kind: 'Identifier', name: 'input', span: inputToken.span },
        value: literal,
        span: this.spanFrom(inputToken.span),
      });
    }

    return {
      kind: 'WorkflowCommand',
      subKind: word as AST.WorkflowCommand['subKind'],
      target,
      options,
      saveAs: null,
      span: this.spanFrom(startSpan),
    };
  }

  /** `workflow Auditor -> Critic [as Review]`. */
  private parseWorkflowInline(startSpan: Span): AST.CommandBody | null {
    const from = this.peek().span.start.offset;
    let saveAs: AST.Identifier | null = null;

    // Find `as NAME` at the end, and stop the expression before it.
    let end = this.tokens.length - 1;
    for (let index = this.current; index < this.tokens.length; index++) {
      const token = this.tokens[index];
      if (token.type === TokenType.EOF || token.type === TokenType.NEWLINE) {
        end = index;
        break;
      }
      end = index + 1;
    }

    let stop = end;
    if (
      end - this.current >= 2 &&
      this.tokens[end - 2].value === 'as' &&
      this.isNameToken(this.tokens[end - 1])
    ) {
      saveAs = {
        kind: 'Identifier',
        name: this.tokens[end - 1].value,
        span: this.tokens[end - 1].span,
      };
      stop = end - 2;
    }

    const to = this.tokens[stop - 1]?.span.end.offset ?? from;
    const text = this.source.slice(from, to).trim();
    if (text === '') {
      this.error(
        'workflow needs a sub-command or a pipeline',
        this.peek().span,
        `One of: ${[...WORKFLOW_WORDS].join(', ')}, or a pipeline such as /persona workflow Auditor -> Critic`
      );
      this.skipToEnd();
      return null;
    }

    const parsed = parseWorkflowSteps(text);
    if (!parsed.ok) {
      this.error(
        `Not a workflow pipeline: ${parsed.error[0]?.message ?? 'invalid'}`,
        this.peek().span,
        'e.g. /persona workflow Auditor -> Critic as Review'
      );
      this.skipToEnd();
      return null;
    }

    this.current = end;

    return {
      kind: 'WorkflowCommand',
      subKind: 'inline',
      target: parsed.value,
      options: [],
      saveAs,
      span: this.spanFrom(startSpan),
    };
  }

  // ── registry ─────────────────────────────────────────────────────────────

  /** `registry list|show|search|add|remove|sync|auth|publish|install|update|remote`. */
  private parseRegistry(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !REGISTRY_WORDS.has(word)) {
      this.error(
        `Unknown registry command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...REGISTRY_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    let target: AST.PersonaReference | AST.StringLiteral | null = null;
    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      target = {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    } else if (this.isWordStart() && !this.isOptionAhead()) {
      target = this.personaReference();
      if (target === null) return null;
    }

    const filters = this.parseOptions();

    return {
      kind: 'RegistryCommand',
      subKind: word as AST.RegistryCommand['subKind'],
      target,
      filters,
      span: this.spanFrom(startSpan),
    };
  }

  // ── state ────────────────────────────────────────────────────────────────

  /**
   * `snapshot save ID`, `session load NAME`, `status`, `export "path"`,
   * `import "path"`, `convert Auditor to yaml`, `pack`, `template persona`.
   */
  private parseState(word: string, startSpan: Span): AST.CommandBody | null {
    let action: string | null = null;
    let target: AST.Identifier | AST.StringLiteral | null = null;

    if (word === 'snapshot' || word === 'session') {
      const actionToken = this.peek();
      const actionName = this.consumeWord();
      if (actionName === null || !STATE_ACTIONS.has(actionName)) {
        this.error(
          `"${word}" needs an action`,
          actionToken.span,
          `One of: ${[...STATE_ACTIONS].join(', ')} — e.g. /persona ${word} save my-state`
        );
        return null;
      }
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
    } else if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: this.spanFrom(token.span) };
      }
    }

    // `convert Auditor to yaml` — the format is the action.
    if (word === 'convert') {
      if (!this.wordIs('to')) {
        this.error(
          'convert needs a target format',
          this.peek().span,
          'e.g. /persona convert Auditor to yaml'
        );
        return null;
      }
      this.advance();
      const format = this.consumeWord();
      if (format === null) {
        this.error(
          'convert needs a target format',
          this.peek().span,
          'One of: pcl, yaml, json, markdown'
        );
        return null;
      }
      action = format;
    }

    return {
      kind: 'StateCommand',
      subKind: word as AST.StateCommand['subKind'],
      action,
      target,
      options: this.parseOptions(),
      span: this.spanFrom(startSpan),
    };
  }

  // ── observability ────────────────────────────────────────────────────────

  /** `trace on`, `metrics`, `profile`, `audit off`, `history 20`, `explain P`, `diff A B`. */
  private parseObservability(
    word: string,
    startSpan: Span
  ): AST.CommandBody | null {
    let value: AST.BooleanLiteral | AST.Identifier | AST.NumberLiteral | null =
      null;
    const targets: AST.PersonaReference[] = [];

    this.match(TokenType.EQ);
    const token = this.peek();

    if (word === 'trace' || word === 'audit') {
      const state = this.word();
      if (
        state === 'on' ||
        state === 'off' ||
        state === 'true' ||
        state === 'false'
      ) {
        this.advance();
        value = {
          kind: 'BooleanLiteral',
          value: state === 'on' || state === 'true',
          span: token.span,
        };
      } else if (state !== null) {
        this.advance();
        value = { kind: 'Identifier', name: state, span: token.span };
      }
    } else if (token.type === TokenType.NUMBER_INT) {
      this.advance();
      value = {
        kind: 'NumberLiteral',
        value: Number(token.value),
        raw: token.value,
        span: token.span,
      };
    } else if (word === 'metrics' && this.word() === 'reset') {
      this.advance();
      value = { kind: 'Identifier', name: 'reset', span: token.span };
    }

    while (this.isPersonaStart()) {
      const ref = this.personaReference();
      if (ref === null) return null;
      targets.push(ref);
    }

    if (word === 'explain' && targets.length === 0) {
      this.error(
        'explain needs a persona',
        this.peek().span,
        'e.g. /persona explain Auditor'
      );
      return null;
    }
    if (word === 'diff' && targets.length !== 2) {
      this.error(
        'diff compares exactly two personas',
        this.peek().span,
        'e.g. /persona diff Auditor Critic'
      );
      return null;
    }

    return {
      kind: 'ObservabilityCommand',
      subKind: word as AST.ObservabilityCommand['subKind'],
      value,
      targets,
      options: this.parseOptions(),
      span: this.spanFrom(startSpan),
    };
  }

  // ── debug ────────────────────────────────────────────────────────────────

  /**
   * `debug enable|disable|inspect P|stack|watch EXPR|unwatch NAME|eval EXPR`,
   * `debug breakpoint [NAME|remove NAME|list]` and `debug step`.
   */
  private parseDebug(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !DEBUG_WORDS.has(word)) {
      this.error(
        `Unknown debug command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...DEBUG_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    // `eval` and `watch` take a PCL expression, read by the real expression
    // parser — never by anything that could evaluate JavaScript (ADR-007 D5).
    if (word === 'eval' || word === 'watch') {
      const expression = this.parseTrailingExpression(word);
      if (expression === null) return null;
      return {
        kind: 'DebugCommand',
        subKind: word,
        action: null,
        target: expression,
        span: this.spanFrom(startSpan),
      };
    }

    // `breakpoint` arms, disarms or lists — the three operations
    // `security allowlist` already spells this way.
    let action: 'add' | 'remove' | 'list' | null = null;
    if (word === 'breakpoint') {
      const next = this.word();
      if (next === 'remove' || next === 'clear' || next === 'off') {
        this.advance();
        action = 'remove';
      } else if (next === 'list') {
        this.advance();
        action = 'list';
      } else {
        action = next === null ? 'list' : 'add';
      }
    }

    let target: AST.PersonaReference | AST.Identifier | null = null;
    const token = this.peek();
    if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: token.span };
      }
    }

    if ((word === 'inspect' || word === 'unwatch') && target === null) {
      this.error(
        `"debug ${word}" needs a name`,
        this.peek().span,
        `e.g. /persona debug ${word} Auditor`
      );
      return null;
    }

    if (word === 'breakpoint' && action === 'add' && target === null) {
      this.error(
        '"debug breakpoint" needs a step name',
        this.peek().span,
        'e.g. /persona debug breakpoint Critic — or "list", or "remove Critic"'
      );
      return null;
    }

    return {
      kind: 'DebugCommand',
      subKind: word as AST.DebugCommand['subKind'],
      action,
      target,
      span: this.spanFrom(startSpan),
    };
  }

  /** The rest of the line, read as one PCL expression. */
  private parseTrailingExpression(word: string): AST.Expression | null {
    const from = this.peek().span.start.offset;
    let end = this.current;
    while (
      end < this.tokens.length &&
      this.tokens[end].type !== TokenType.EOF &&
      this.tokens[end].type !== TokenType.NEWLINE
    ) {
      end++;
    }

    const to = this.tokens[end - 1]?.span.end.offset ?? from;
    const text = this.source.slice(from, to).trim();
    if (text === '') {
      this.error(
        `"debug ${word}" needs an expression`,
        this.peek().span,
        `e.g. /persona debug ${word} personas.active > 0`
      );
      return null;
    }

    const parsed = parseExpression(text);
    if (!parsed.ok) {
      this.error(
        `Not a PCL expression: ${parsed.error[0]?.message ?? 'invalid'}`,
        this.peek().span,
        'A debug expression is PCL, evaluated against runtime state — never JavaScript (ADR-007 D5)'
      );
      this.skipToEnd();
      return null;
    }

    this.current = end;
    return parsed.value;
  }

  // ── security ─────────────────────────────────────────────────────────────

  /**
   * `security audit|scan|allowlist|sign|verify`.
   *
   * `encrypt` and `decrypt` were removed on 2026-09-30: a persona carries no
   * secret material — secrets come from the host, never from the file — so
   * encrypting one protects nothing the file system does not already protect.
   * The project's rule is implement **or** delete, not refuse forever.
   */
  private parseSecurity(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !SECURITY_WORDS.has(word)) {
      this.error(
        `Unknown security command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...SECURITY_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    let action: 'add' | 'remove' | 'list' | null = null;
    if (word === 'allowlist') {
      const next = this.word();
      if (next === 'add' || next === 'remove' || next === 'list') {
        this.advance();
        action = next;
      } else {
        action = 'list';
      }
    }

    let target: AST.PersonaReference | AST.StringLiteral | null = null;
    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      target = {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    } else if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = {
          kind: 'StringLiteral',
          value: name,
          raw: JSON.stringify(name),
          span: token.span,
        };
      }
    }

    return {
      kind: 'SecurityCommand',
      subKind: word as AST.SecurityCommand['subKind'],
      action,
      target,
      span: this.spanFrom(startSpan),
    };
  }

  // ── module ───────────────────────────────────────────────────────────────

  /** `module create|import|export|list|deps|namespace|alias`. */
  private parseModule(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !MODULE_WORDS.has(word)) {
      this.error(
        `Unknown module command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...MODULE_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    let target: AST.Identifier | null = null;
    let action: string | null = null;
    let alias: AST.Identifier | null = null;

    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      // A path is not an identifier; it travels in `action`, which is the only
      // free-text member the AST node has.
      action = token.value;
    } else if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: token.span };
      }
    }

    if (word === 'alias') {
      if (!this.match(TokenType.EQ)) {
        this.error(
          'alias needs a target',
          this.peek().span,
          'e.g. /persona module alias Auditor=security::Auditor'
        );
        return null;
      }
      const aliasToken = this.peek();
      const name = this.nameRun();
      if (name === null) {
        this.error('alias needs a target', aliasToken.span);
        return null;
      }
      alias = { kind: 'Identifier', name, span: aliasToken.span };
    } else if (this.wordIs('as')) {
      this.advance();
      const asToken = this.peek();
      const name = this.nameRun();
      if (name === null) {
        this.error('"as" needs a namespace', asToken.span);
        return null;
      }
      alias = { kind: 'Identifier', name, span: asToken.span };
    }

    if (word === 'import' && action === null && target === null) {
      this.error(
        'module import needs a path',
        this.peek().span,
        'e.g. /persona module import "personas/security.pcl" as security'
      );
      return null;
    }
    if ((word === 'create' || word === 'export') && target === null) {
      this.error(
        `"module ${word}" needs a name`,
        this.peek().span,
        `e.g. /persona module ${word} security`
      );
      return null;
    }

    return {
      kind: 'ModuleCommand',
      subKind: word as AST.ModuleCommand['subKind'],
      target,
      action,
      alias,
      span: this.spanFrom(startSpan),
    };
  }

  // ── event ────────────────────────────────────────────────────────────────

  /** `event emit|on|off|list|watch|unwatch`. */
  private parseEvent(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !EVENT_WORDS.has(word)) {
      this.error(
        `Unknown event command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...EVENT_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    let event: AST.Identifier | null = null;
    const token = this.peek();
    if (this.isWordStart() || token.type === TokenType.STRING) {
      const name =
        token.type === TokenType.STRING
          ? (this.advance(), token.value)
          : this.eventName();
      if (name !== null) {
        event = { kind: 'Identifier', name, span: token.span };
      }
    }

    if (
      (word === 'emit' || word === 'on' || word === 'off') &&
      event === null
    ) {
      this.error(
        `"event ${word}" needs an event name`,
        this.peek().span,
        `e.g. /persona event ${word} workflow:completed`
      );
      return null;
    }

    // A handler would be code supplied by a command, which ADR-001 forbids and
    // ADR-007 D7 keeps forbidden: refused here rather than parsed and dropped.
    if (
      !this.check(TokenType.EOF) &&
      !this.check(TokenType.NEWLINE) &&
      !this.check(TokenType.SEMICOLON)
    ) {
      this.error(
        'A command cannot supply an event handler',
        this.peek().span,
        '`event on NAME` records occurrences; running code from a command is refused (ADR-001). Subscribe with Runtime.on in the host'
      );
      this.skipToEnd();
      return null;
    }

    return {
      kind: 'EventCommand',
      subKind: word as AST.EventCommand['subKind'],
      event,
      handler: null,
      span: this.spanFrom(startSpan),
    };
  }

  /** `workflow:completed` — a name with a colon, which the lexer splits. */
  private eventName(): string | null {
    const first = this.consumeWord();
    if (first === null) return null;

    let name = first;
    while (
      this.check(TokenType.COLON) &&
      this.isNameToken(this.tokens[this.current + 1])
    ) {
      this.advance();
      name += `:${this.peek().value}`;
      this.advance();
    }
    return name;
  }

  // ── test ─────────────────────────────────────────────────────────────────

  /** `test run SUITE`, `test coverage`, `test benchmark SUITE`, … */
  private parseTest(startSpan: Span): AST.CommandBody | null {
    const word = this.consumeWord();
    if (word === null || !TEST_WORDS.has(word)) {
      this.error(
        `Unknown test command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...TEST_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    if (word === 'assert') {
      const expression = this.parseTrailingExpression('assert');
      if (expression === null) return null;
      return {
        kind: 'TestCommand',
        subKind: 'assert',
        target: expression,
        span: this.spanFrom(startSpan),
      };
    }

    let target: AST.Identifier | AST.StringLiteral | null = null;
    const token = this.peek();
    if (token.type === TokenType.STRING) {
      this.advance();
      target = {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    } else if (this.isWordStart()) {
      const name = this.nameRun();
      if (name !== null) {
        target = { kind: 'Identifier', name, span: token.span };
      }
    }

    if ((word === 'run' || word === 'benchmark') && target === null) {
      this.error(
        `"test ${word}" needs a suite`,
        this.peek().span,
        `e.g. /persona test ${word} "examples/eval/suite.json"`
      );
      return null;
    }

    return {
      kind: 'TestCommand',
      subKind: word as AST.TestCommand['subKind'],
      target,
      span: this.spanFrom(startSpan),
    };
  }

  // ── query (PQL) ──────────────────────────────────────────────────────────

  /** `query select …`, `query save NAME`, `query run NAME`, `query list`, `query explain`. */
  private parseQuery(startSpan: Span): AST.CommandBody | null {
    const word = this.word()?.toLowerCase() ?? null;
    if (word === null || !QUERY_WORDS.has(word)) {
      this.error(
        `Unknown query command "${word ?? ''}"`,
        this.peek().span,
        `One of: ${[...QUERY_WORDS].join(', ')}`
      );
      this.skipToEnd();
      return null;
    }

    if (word === 'select') return this.parseQuerySelect(startSpan);
    this.advance();

    let name: AST.Identifier | null = null;
    const token = this.peek();
    if (this.isWordStart() && this.word()?.toLowerCase() !== 'select') {
      const identifier = this.nameRun();
      if (identifier !== null) {
        name = { kind: 'Identifier', name: identifier, span: token.span };
      }
    }

    // `query save NAME select …` and `query explain select …` both carry one.
    let query: AST.PQLStatement | null = null;
    if (this.word()?.toLowerCase() === 'select') {
      const parsed = this.parsePQL();
      if (parsed === null) return null;
      query = parsed;
    }

    if ((word === 'save' || word === 'run') && name === null) {
      this.error(
        `"query ${word}" needs a name`,
        this.peek().span,
        `e.g. /persona query ${word} idle-personas`
      );
      return null;
    }
    if (word === 'save' && query === null) {
      this.error(
        'query save needs a query',
        this.peek().span,
        'e.g. /persona query save idle SELECT * FROM personas WHERE active == false'
      );
      return null;
    }

    return {
      kind: 'QueryCommand',
      subKind: word as AST.QueryCommand['subKind'],
      query,
      name,
      span: this.spanFrom(startSpan),
    };
  }

  private parseQuerySelect(startSpan: Span): AST.CommandBody | null {
    const query = this.parsePQL();
    if (query === null) return null;
    return {
      kind: 'QueryCommand',
      subKind: 'select',
      query,
      name: null,
      span: this.spanFrom(startSpan),
    };
  }

  /** `SELECT a, b FROM personas WHERE x == 1 AND y > 2 ORDER BY a DESC LIMIT 10 OFFSET 5`. */
  private parsePQL(): AST.PQLStatement | null {
    const start = this.peek().span;
    if (this.word()?.toLowerCase() !== 'select') {
      this.error('A query starts with SELECT', this.peek().span);
      return null;
    }
    this.advance();

    let columns: readonly AST.Identifier[] | '*';
    if (this.match(TokenType.STAR)) {
      columns = '*';
    } else {
      const list: AST.Identifier[] = [];
      do {
        const token = this.peek();
        const name = this.consumeWord();
        if (name === null) {
          this.error('SELECT needs column names, or *', token.span);
          return null;
        }
        list.push({ kind: 'Identifier', name, span: token.span });
      } while (this.match(TokenType.COMMA));
      columns = list;
    }

    if (this.word()?.toLowerCase() !== 'from') {
      this.error(
        'A query needs FROM',
        this.peek().span,
        `e.g. SELECT * FROM personas — tables: ${[...PQL_TABLES].join(', ')}`
      );
      return null;
    }
    this.advance();

    const tableToken = this.peek();
    const table = this.consumeWord()?.toLowerCase() ?? null;
    if (table === null || !PQL_TABLES.has(table)) {
      this.error(
        `Unknown table "${table ?? ''}"`,
        tableToken.span,
        `One of: ${[...PQL_TABLES].join(', ')}`
      );
      return null;
    }

    let where: AST.PQLCondition | null = null;
    if (this.word()?.toLowerCase() === 'where') {
      this.advance();
      where = this.parsePQLCondition();
      if (where === null) return null;
    }

    const orderBy: AST.PQLOrderBy[] = [];
    if (this.word()?.toLowerCase() === 'order') {
      this.advance();
      if (this.word()?.toLowerCase() !== 'by') {
        this.error('ORDER needs BY', this.peek().span);
        return null;
      }
      this.advance();
      do {
        const token = this.peek();
        const column = this.consumeWord();
        if (column === null) {
          this.error('ORDER BY needs a column', token.span);
          return null;
        }
        let direction: 'ASC' | 'DESC' = 'ASC';
        const next = this.word()?.toLowerCase();
        if (next === 'asc' || next === 'desc') {
          this.advance();
          direction = next.toUpperCase() as 'ASC' | 'DESC';
        }
        orderBy.push({
          kind: 'PQLOrderBy',
          column: { kind: 'Identifier', name: column, span: token.span },
          direction,
          span: this.spanFrom(token.span),
        });
      } while (this.match(TokenType.COMMA));
    }

    const limit = this.parsePQLBound('limit');
    if (limit === undefined) return null;
    const offset = this.parsePQLBound('offset');
    if (offset === undefined) return null;

    return {
      kind: 'PQLStatement',
      columns,
      table: table as AST.PQLStatement['table'],
      where,
      orderBy,
      limit,
      offset,
      span: this.spanFrom(start),
    };
  }

  /** `LIMIT 10` / `OFFSET 5`; `undefined` signals a diagnostic was raised. */
  private parsePQLBound(
    keyword: 'limit' | 'offset'
  ): AST.NumberLiteral | null | undefined {
    if (this.word()?.toLowerCase() !== keyword) return null;
    this.advance();

    const token = this.peek();
    if (token.type !== TokenType.NUMBER_INT) {
      this.error(`${keyword.toUpperCase()} needs a whole number`, token.span);
      return undefined;
    }
    this.advance();
    return {
      kind: 'NumberLiteral',
      value: Number(token.value),
      raw: token.value,
      span: token.span,
    };
  }

  private parsePQLCondition(): AST.PQLCondition | null {
    const start = this.peek().span;
    const leftToken = this.peek();
    const left = this.consumeWord();
    if (left === null) {
      this.error('WHERE needs a column', leftToken.span);
      return null;
    }

    const op = this.comparisonOperator();
    if (op === null) {
      this.error(
        'WHERE needs a comparison',
        this.peek().span,
        'One of: ==, !=, <, <=, >, >=, in, matches'
      );
      return null;
    }

    const right = this.pqlValue();
    if (right === null) return null;

    let next: AST.PQLCondition['next'] = null;
    const logic = this.word()?.toUpperCase();
    if (logic === 'AND' || logic === 'OR') {
      this.advance();
      const condition = this.parsePQLCondition();
      if (condition === null) return null;
      next = { logic, condition };
    }

    return {
      kind: 'PQLCondition',
      left: { kind: 'Identifier', name: left, span: leftToken.span },
      op,
      right,
      next,
      span: this.spanFrom(start),
    };
  }

  private comparisonOperator(): ComparisonOp | null {
    const word = this.word()?.toLowerCase();
    if (word === 'in' || word === 'matches') {
      this.advance();
      return word;
    }

    const map: Partial<Record<TokenType, ComparisonOp>> = {
      [TokenType.EQ_EQ]: '==',
      [TokenType.EQ_EQ_EQ]: '==',
      [TokenType.BANG_EQ]: '!=',
      [TokenType.BANG_EQ_EQ]: '!=',
      [TokenType.LT]: '<',
      [TokenType.LT_EQ]: '<=',
      [TokenType.GT]: '>',
      [TokenType.GT_EQ]: '>=',
      // A single `=` in a query is a typo for `==` often enough that refusing
      // it with the right spelling beats reading it as an assignment.
      [TokenType.EQ]: '==',
    };

    const operator = map[this.peek().type];
    if (operator === undefined) return null;
    this.advance();
    return operator;
  }

  private pqlValue(): AST.Expression | null {
    const token = this.peek();

    switch (token.type) {
      case TokenType.STRING:
        this.advance();
        return {
          kind: 'StringLiteral',
          value: token.value,
          raw: JSON.stringify(token.value),
          span: token.span,
        };

      case TokenType.NUMBER_INT:
      case TokenType.NUMBER_FLOAT:
        this.advance();
        return {
          kind: 'NumberLiteral',
          value: Number(token.value),
          raw: token.value,
          span: token.span,
        };

      case TokenType.LBRACKET: {
        // `tags in ["a", "b"]`
        this.advance();
        const elements: AST.Expression[] = [];
        if (!this.check(TokenType.RBRACKET)) {
          do {
            const element = this.pqlValue();
            if (element === null) return null;
            elements.push(element);
          } while (this.match(TokenType.COMMA));
        }
        if (!this.match(TokenType.RBRACKET)) {
          this.error('Expected "]"', this.peek().span);
          return null;
        }
        return {
          kind: 'ArrayExpression',
          elements,
          span: this.spanFrom(token.span),
        };
      }

      default: {
        const word = this.consumeWord();
        if (word === null) {
          this.error('WHERE needs a value', token.span);
          return null;
        }
        if (word === 'true' || word === 'false') {
          return {
            kind: 'BooleanLiteral',
            value: word === 'true',
            span: token.span,
          };
        }
        if (word === 'null') {
          return { kind: 'NullLiteral', span: token.span };
        }
        return {
          kind: 'StringLiteral',
          value: word,
          raw: JSON.stringify(word),
          span: token.span,
        };
      }
    }
  }

  // ── help ─────────────────────────────────────────────────────────────────

  private parseHelp(startSpan: Span): AST.CommandBody {
    const token = this.peek();
    const topic = this.consumeWord();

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

  /** `Auditor`, `ns::Auditor`, `Auditor#2`. */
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

    let name = token.value;
    // `security::Auditor` and the spawned-instance spelling `Auditor#2`.
    while (
      this.check(TokenType.COLON_COLON) &&
      this.isNameToken(this.tokens[this.current + 1])
    ) {
      this.advance();
      name += `::${this.peek().value}`;
      this.advance();
    }
    if (
      this.check(TokenType.HASH) &&
      this.tokens[this.current + 1]?.type === TokenType.NUMBER_INT
    ) {
      this.advance();
      name += `#${this.peek().value}`;
      this.advance();
    }

    return {
      kind: 'PersonaReference',
      ref: {
        type: 'id',
        id: { kind: 'Identifier', name, span: token.span },
      },
      span: this.spanFrom(token.span),
    };
  }

  private isPersonaStart(): boolean {
    return this.check(TokenType.IDENTIFIER) || this.check(TokenType.PERSONA_ID);
  }

  private isWordStart(): boolean {
    return this.word() !== null;
  }

  /** True when the next tokens read as `name=value` rather than a target. */
  private isOptionAhead(): boolean {
    return this.tokens[this.current + 1]?.type === TokenType.EQ;
  }

  /** Trailing `key=value` pairs, e.g. `registry search auth limit=5`. */
  private parseOptions(): AST.CommandOption[] {
    const options: AST.CommandOption[] = [];

    while (this.isWordStart() && this.isOptionAhead()) {
      const token = this.peek();
      const name = this.consumeWord();
      if (name === null) break;
      this.advance(); // `=`

      const valueToken = this.peek();
      const value = this.stringOrWord(valueToken);
      if (value === null) break;

      options.push({
        kind: 'CommandOption',
        name: { kind: 'Identifier', name, span: token.span },
        value,
        span: this.spanFrom(token.span),
      });
    }

    return options;
  }

  private stringOrWord(token: Token): AST.Expression | null {
    if (token.type === TokenType.STRING) {
      this.advance();
      return {
        kind: 'StringLiteral',
        value: token.value,
        raw: JSON.stringify(token.value),
        span: token.span,
      };
    }
    if (
      token.type === TokenType.NUMBER_INT ||
      token.type === TokenType.NUMBER_FLOAT
    ) {
      this.advance();
      return {
        kind: 'NumberLiteral',
        value: Number(token.value),
        raw: token.value,
        span: token.span,
      };
    }
    const word = this.nameRun();
    if (word === null) return null;
    return {
      kind: 'StringLiteral',
      value: word,
      raw: JSON.stringify(word),
      span: token.span,
    };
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
    const first = this.consumeWord();
    if (first === null) return null;

    let name = first;
    for (;;) {
      if (
        this.check(TokenType.MINUS) &&
        this.isNameToken(this.tokens[this.current + 1])
      ) {
        this.advance();
        name += `-${this.peek().value}`;
        this.advance();
        continue;
      }
      if (
        this.check(TokenType.DOT) &&
        this.isNameToken(this.tokens[this.current + 1])
      ) {
        this.advance();
        name += `.${this.peek().value}`;
        this.advance();
        continue;
      }
      if (
        this.check(TokenType.COLON_COLON) &&
        this.isNameToken(this.tokens[this.current + 1])
      ) {
        this.advance();
        name += `::${this.peek().value}`;
        this.advance();
        continue;
      }
      if (
        this.check(TokenType.SLASH) &&
        this.isNameToken(this.tokens[this.current + 1])
      ) {
        this.advance();
        name += `/${this.peek().value}`;
        this.advance();
        continue;
      }
      return name;
    }
  }

  private isNameToken(token: Token | undefined): boolean {
    return (
      token !== undefined &&
      (token.type === TokenType.IDENTIFIER ||
        token.type === TokenType.KEYWORD ||
        token.type === TokenType.PERSONA_ID ||
        token.type === TokenType.NUMBER_INT ||
        token.type === TokenType.BOOLEAN ||
        token.type === TokenType.NULL)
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
      token.type === TokenType.PERSONA_ID ||
      token.type === TokenType.BOOLEAN ||
      token.type === TokenType.NULL
    ) {
      return token.value;
    }
    return null;
  }

  /** {@link word}, consumed. */
  private consumeWord(): string | null {
    const value = this.word();
    if (value !== null) this.advance();
    return value;
  }

  private wordIs(expected: string): boolean {
    return this.word() === expected;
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
