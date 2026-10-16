# src/parser

> Recursive-descent + Pratt-expression parser: `Token[]` to `AST.Program`. The single grammar authority for `.pcl` source; command bodies are delegated out rather than re-implemented here.

## Role in the pipeline

Second compiler phase: syntactic analysis. Consumes the lexer's token stream, produces an `AST.Program`, and reports `E_PARSE_*` diagnostics via the shared `Result<ParseResult, PCLError[]>`. Command statements (`@command` / `/command`) are parsed by delegating their body to `src/commands/parse.ts` rather than growing a second grammar inside this file — see the comment at `src/parser/index.ts:4374`.

## Entry points

`src/parser/index.ts` — single file, the largest in the pipeline (5298 lines). `parse(source, options?)` and `parseProgram(source, options?)` are the two full-program entry points (`parseProgram` is `src/index.ts`'s public `parse`); `parseExpression`, `parseWorkflowSteps` and `parseType` are standalone entry points used by `src/commands/parse.ts` to parse fragments (workflow step lists, condition expressions, type annotations) without re-deriving grammar for them. `Parser` is the class underneath all of them.

## Consumed by

`src/loader/index.ts` (`.pcl` branch of `parseSource`), `src/commands/parse.ts:27` (`parseExpression`, `parseWorkflowSteps`), `src/eval/harness.ts`, `src/lsp/{code-actions,document-manager,rename}.ts`, `src/cli/{index.ts,commands/registry/create.ts,commands/sign.ts}`, and `src/index.ts` (re-exports `parse`, `parseProgram`, `parseExpression`, `parseWorkflowSteps`, `parseType`).

## Depends on

`src/lexer` (`Lexer`, `Token`, `TokenType`, `getOperatorPrecedence`, `isAssignmentOperator`, `isIdentifier`), `src/ast` (the node shapes it builds), `src/types` (`Result`, `PCLError`, `Position`, `Span`, `DURATION_UNITS`), and — the one upward-looking dependency — `src/commands/parse.ts` for `parseCommandBody` (`src/parser/index.ts:12`). That last one is a deliberate split (ADR-007), not a layering violation: `src/commands` has no dependency back on `src/parser` beyond the three fragment-parsing entry points above, so the relationship is "parser delegates a sub-grammar out," not a cycle.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                                                                                         |
| ---------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts` | 5298  | `Parser` class: statement/declaration parsing (persona, team, skill, workflow, interface, module, type declarations), Pratt expression parsing with operator precedence, workflow step and bound-constraint grammar, command-statement dispatch to `src/commands/parse.ts`, and the five standalone entry functions. |

## Declared but unconsumed

None found (checked 2026-10-11) — `parse`, `parseProgram`, `parseExpression`, `parseWorkflowSteps` and `parseType` all have real consumers in `src/` and/or `tests/pcl.test.ts`.

## Published surface

`parse`, `parseProgram`, `parseExpression`, `parseType` are re-exported from `src/index.ts` (the `.` entry); `parseWorkflowSteps` is not re-exported there but is reachable via the `./parser` subpath (`dist/parser/index.js`), which exposes the whole module.

## Tests

`tests/parser/*` (contextual-name-guards, duration-literals, parser-complex-structures, parser-error-recovery, workflow-advanced-edge-cases, workflow-advanced-operators, workflow-bidirectional-bound) plus the general grammar coverage in `tests/pcl.test.ts`. Error-recovery and diagnostic-code correctness are the thing these tests are actually built to catch, not just successful parses.

## Invariants and gotchas

- Command bodies are parsed by `src/commands/parse.ts`, not by a second grammar inside this file (`src/parser/index.ts:4374`). The comment names the regression this prevents: a prior implementation of `parseCommandStatement` consumed the command prefix, discarded everything the user typed, and returned a generic `HelpCommand` — fifteen command families looked supported and none was.
- A bare number before a duration unit is refused, not defaulted to seconds (`src/parser/index.ts:3408`) — mirrors the lexer's refusal-over-silent-coercion policy for escapes.
- A truncated file and a genuinely malformed one used to both report `E_PARSE_003`; they are now distinguished (`src/parser/index.ts:5106`) so a truncated-file diagnostic can say exactly that rather than a generic syntax error.
- `Parser` is stateful per call; `parse`/`parseProgram` construct a fresh instance per invocation — do not share a `Parser` across calls expecting independent error accumulation.
