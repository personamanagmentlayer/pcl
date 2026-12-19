/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The command language (ADR-007)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parseCommand(text)` turns one line into a `CommandStatement`;
 * `Runtime.execute(statement)` runs it. A host parses what a user typed and
 * hands it over — PCL never reads commands out of model output, and the
 * executor is wired to no provider response (ADR-007 D7).
 *
 * @module @pcl/commands
 */

import type * as AST from '../ast';
import { tokenize, TokenType } from '../lexer';
import type { PCLError, Result } from '../types';
import { Err, ErrorCode, Ok } from '../types';
import { parseCommandBody } from './parse';

export {
  parseCommandBody,
  identifierOf,
  IMPLEMENTED_FAMILIES,
  type CommandParseResult,
} from './parse';

export {
  CommandExecutor,
  SPAWN_LIMITS,
  type CommandContext,
  type CommandExecutorOptions,
  type CommandResult,
} from './executor';

export { CommandSession, SESSION_LIMITS } from './session';
export { MAX_ROWS, MAX_WORKING_ROWS } from './families/query';

/**
 * Parses one command line.
 *
 * The prefix is optional: a host that already stripped `/` from a chat message
 * passes the rest, and `/persona +Auditor`, `@persona +Auditor` and
 * `+Auditor` all read the same.
 */
export function parseCommand(
  text: string
): Result<AST.CommandStatement, PCLError[]> {
  // Reserved words are reserved for the declarative grammar; at a prompt,
  // `delete` is just a word (ADR-007 D1 - a command is not part of a file).
  const lexed = tokenize(text, { reservedAsIdentifiers: true });
  if (!lexed.ok) return lexed;

  const tokens = lexed.value;
  let index = 0;
  let prefix: '/' | '@' = '/';

  if (tokens[index]?.type === TokenType.COMMAND_PREFIX) {
    index++;
  } else if (tokens[index]?.type === TokenType.AT) {
    prefix = '@';
    index++;
    if (tokens[index]?.value === 'persona') index++;
  }

  const start = tokens[index]?.span ?? tokens[0]?.span;
  if (!start) {
    return Err([
      {
        code: ErrorCode.PARSE_INVALID_COMMAND,
        message: 'Empty command',
      },
    ]);
  }

  const result = parseCommandBody(tokens, index, text);
  if (result.errors.length > 0) return Err([...result.errors]);
  if (result.body === null) {
    return Err([
      {
        code: ErrorCode.PARSE_INVALID_COMMAND,
        message: 'Empty command',
        span: start,
      },
    ]);
  }

  // Trailing tokens mean the line said more than the command consumed. Ignoring
  // them would silently execute half of what the operator wrote.
  const rest = tokens[result.next];
  if (rest && rest.type !== TokenType.EOF && rest.type !== TokenType.NEWLINE) {
    return Err([
      {
        code: ErrorCode.PARSE_INVALID_COMMAND,
        message: `Unexpected "${rest.value}" after the command`,
        span: rest.span,
      },
    ]);
  }

  return Ok({
    kind: 'CommandStatement',
    prefix,
    command: result.body,
    span: { start: start.start, end: result.body.span.end },
  });
}
