# PCL Parser API Documentation

**Verified against:** `src/parser/index.ts`, `src/ast/index.ts`, `src/types/index.ts` (2026-12-18)

---

## Overview

The PCL parser is a hand-written recursive descent parser that transforms PCL
source code into an Abstract Syntax Tree (AST). Error recovery is on by
default, so a file with several unrelated mistakes is reported in one pass
rather than one diagnostic at a time.

---

## Table of Contents

1. [Quick Start](#quick-start)
2. [Core API](#core-api)
3. [AST Node Types](#ast-node-types)
4. [Error Handling](#error-handling)
5. [Supported Language Features](#supported-language-features)
6. [Examples](#examples)
7. [See Also](#see-also)

---

## Quick Start

```typescript
import { parse } from '@pcl/sdk';

const result = parse(`
  persona Assistant {
    intent = "Help users with their tasks"

    skills {
      "Task management"
      "Information retrieval"
    }

    constraints {
      "Be concise and helpful"
    }
  }
`);

// parse() returns Result<ParseResult, PCLError[]> — check `ok` first, and
// even when it is Ok, the parse may still have produced errors.
if (!result.ok) {
  // The lexer itself failed (e.g. an unterminated string); result.error is
  // PCLError[]. This branch is rare — error recovery is on by default.
  console.error('Lexer errors:', result.error);
} else if (result.value.errors.length > 0) {
  console.error('Parse errors:', result.value.errors);
} else {
  console.log('AST:', result.value.program);
}
```

**`result.ok` alone proves nothing about success.** `parse()` and `analyze()`
both return `Result`, but a syntactically broken file can still come back
`ok: true` with the problems listed in `value.errors` — error recovery keeps
parsing after a bad statement so the rest of the file is still diagnosed.
Always inspect `value.errors`.

---

## Core API

### `parse(source: string, options?: ParserOptions): Result<ParseResult, PCLError[]>`

```typescript
// src/parser/index.ts
export interface ParserOptions {
  /** Source file name for error reporting */
  source?: string;
  /** Preserve comments in AST */
  preserveComments?: boolean;
  /** Error recovery mode */
  errorRecovery?: boolean;
}

export interface ParseResult {
  program: AST.Program;
  errors: PCLError[];
  warnings: PCLError[];
}
```

The option is named `ParserOptions`, not `ParseOptions` — an older revision of
this page used the wrong name and no such export exists.

`errorRecovery` defaults to `true`. There is no `experimental` option: the
grammar has no feature it gates, and an option nothing reads was removed
rather than kept as a switch that does nothing.

**Related exports:**

```typescript
export function parse(
  source: string,
  options?: ParserOptions
): Result<ParseResult, PCLError[]>;
export function parseProgram(
  source: string,
  options?: ParserOptions
): Result<AST.Program, PCLError[]>;
export function parseExpression(
  source: string,
  options?: ParserOptions
): Result<AST.Expression, PCLError[]>;
export function parseWorkflowSteps(
  source: string,
  options?: ParserOptions
): Result<AST.WorkflowExpression, PCLError[]>;
export function parseType(
  source: string,
  options?: ParserOptions
): Result<AST.TypeAnnotation, PCLError[]>;
```

`parseProgram` is the stricter helper: unlike `parse`, it returns `Err` if the
parse produced any diagnostics at all, so a caller that only wants a clean
program cannot accidentally read `value.program` from a file that failed to
parse.

### The `Result<T, E>` type

```typescript
// src/types/index.ts
export type Result<T, E = PCLError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };
```

There is no bare `.errors` or `.value.program` shortcut on the result itself —
narrow on `ok` first, then read `.value` or `.error`.

---

## AST Node Types

### Program

```typescript
interface Program {
  kind: 'Program';
  statements: Statement[];
  span: Span;
}
```

### Span (source location)

```typescript
// src/types/index.ts
export interface Position {
  readonly line: number; // 1-based
  readonly column: number; // 1-based
  readonly offset: number; // 0-based byte offset
}

export interface Span {
  readonly start: Position;
  readonly end: Position;
  readonly source?: string;
}
```

`Span` holds two `Position` objects, not two bare numbers.

### Statement and Declaration

```typescript
// src/ast/index.ts
type Statement =
  | Declaration
  | ExpressionStatement
  | ControlStatement
  | CommandStatement
  | BlockStatement;

type Declaration =
  | PersonaDeclaration
  | TeamDeclaration
  | WorkflowDeclaration
  | SkillDeclaration
  | TypeDeclaration
  | InterfaceDeclaration
  | EnumDeclaration
  | FunctionDeclaration // `fn name(…) -> …`: a capability, as a signature
  | VariableDeclaration // parsed so it can be refused: E_SEMANTIC_063
  | ConstDeclaration // `const`: a named, compile-time-folded value (ADR-042)
  | ImportDeclaration
  | ExportDeclaration // wraps a declaration, or names some
  | ModuleDeclaration
  | CapabilityDeclaration
  | RouterDeclaration
  | StateMachineDeclaration;
```

`VariableDeclaration` (`let`, `var`), `ExpressionStatement` and
`ControlStatement` (`if`, `for`, `try`, `return`, …) are kept in the tree so
the analyzer can refuse each with its exact span
([E_SEMANTIC_063](../reference/ERROR-CODES.md#e_semantic_063-imperative-construct-refused)).
No file that passes analysis contains one. A `FunctionDeclaration` that passes
analysis is rewritten into a `CapabilityDeclaration` before the runtime and
the codegen targets see it (`programAsLoaded`, `src/compose/loaded-program.ts`),
which also unwraps `export`.

### PersonaDeclaration

```typescript
interface PersonaDeclaration {
  kind: 'PersonaDeclaration';
  id: Identifier;
  extends: TypeReference | null; // a SINGLE parent, never a list (ADR-010 D1)
  implements: TypeReference[]; // several interfaces are allowed
  members: PersonaMember[];
  span: Span;
}
```

`extends` is one parent or `null` — never an array. Multiple inheritance is
deliberately not offered (same-name member conflicts, unpredictable
resolution order); `requires(...)` is the unordered many-sources mechanism
for composing several fragments.

`PersonaMember` covers more than assignments, skills and constraints — tags,
`verify`, `providers`, `capabilities`, `memory`, `share`, `hooks`, `risk` and
method signatures are all members. The full union is in `src/ast/index.ts`;
this page does not reproduce it to avoid drifting from it again. A persona
declared as a member of another persona's body is refused at the semantic
stage (`E_SEMANTIC_126`, ADR-039) — the parser accepts it so the analyzer can
name the exact span.

### WorkflowExpression

```typescript
// src/ast/index.ts
type WorkflowExpression =
  | WorkflowPersonaRef
  | WorkflowSequenceExpr
  | WorkflowParallelExpr
  | WorkflowChoiceExpr
  | WorkflowTransformExpr
  | WorkflowGroupExpr
  | WorkflowConditionalExpr
  | WorkflowLoopExpr
  | WorkflowCallExpr
  | WorkflowMergeExpr
  | WorkflowAsyncPipeExpr // `~>`
  | WorkflowBidirectionalExpr // `<->(N)`
  | WorkflowAccumulateExpr
  | WorkflowComposeExpr
  | WorkflowBreakStmt
  | WorkflowContinueStmt
  | WorkflowGateExpr
  | WorkflowRouteExpr
  | WorkflowApprovalExpr;
```

There are 19 workflow expression kinds, not a fixed "8 types" — this page
previously understated the count. `~>` (async pipe) and `<->(N)` (bounded
bidirectional loop) both parse; see `src/parser/index.ts` around
`parseWorkflowAsyncPipe` and the bidirectional-loop parsing path.

### Expression Types

```typescript
type Expression =
  | Identifier
  | StringLiteral
  | NumberLiteral
  | BooleanLiteral
  | ArrayLiteral
  | ObjectLiteral
  | BinaryExpression
  | UnaryExpression
  | CallExpression
  | MemberExpression
  | AssignmentExpression;
```

**Binary operator precedence (low to high):** logical OR (`||`) → logical AND
(`&&`) → equality (`==`, `!=`) → comparison (`<`, `>`, `<=`, `>=`) → additive
(`+`, `-`) → multiplicative (`*`, `/`, `%`).

---

## Error Handling

`PCLError` (not `ParseError` — that type name does not exist in the codebase)
carries a `span: Span` and a human-readable message; see
[ERROR-CODES.md](../reference/ERROR-CODES.md) for the full, closed vocabulary
of diagnostic codes raised across lexer, parser, semantic and codegen.

**Recovery:** with `errorRecovery: true` (the default), the parser
synchronizes to the next statement boundary after an error and keeps parsing
siblings, so one bad declaration does not hide problems in the rest of the
file.

---

## Supported Language Features

Persona declarations, inheritance (`extends`), interfaces (`implements`),
skill and constraint blocks, expression constraints, team declarations
(`members:`, `merge:`, `conflict:`), workflow declarations (`steps:`,
`timeout:`, `on_failure:`, routing, gates, approvals), named constants
(`const`), and `fn` capability signatures all parse. A `method` keyword with
an executable body does not parse — PCL has no syntax for arbitrary code in a
`.pcl` file (ADR-013, ADR-026); a declarative signature plus a project
`capabilities/` implementation is the replacement. See
[What PCL deliberately does not have](../reference/SYNTAX.md#what-pcl-deliberately-does-not-have).

```pcl
team ReviewTeam {
  members: [Reviewer1, Reviewer2]
  merge: majority
  conflict: Reviewer1 > Reviewer2
}

workflow CodeReview {
  steps: Reviewer -> Approver -> Merger
  timeout: 60s
  on_failure: fail
}
```

---

## Examples

### Traversing the AST

```typescript
import { parse, type AST } from '@pcl/sdk';

function findAllPersonas(program: AST.Program): AST.PersonaDeclaration[] {
  return program.statements.filter(
    (stmt): stmt is AST.PersonaDeclaration => stmt.kind === 'PersonaDeclaration'
  );
}

const source = `
  persona A { skills { "Skill1" "Skill2" } }
  persona B { skills { "Skill3" } }
`;

const result = parse(source);
if (result.ok) {
  for (const persona of findAllPersonas(result.value.program)) {
    console.log(persona.id.name);
  }
}
```

---

## See Also

- [Semantic Analyzer API](./SEMANTIC.md)
- [Code Generator API](./CODEGEN.md) — 7 targets: prompt, typescript, javascript, json, yaml, markdown, python
- [PCL Language Reference](../reference/LANGUAGE.md)
- [Error Codes](../reference/ERROR-CODES.md)
- [Getting Started Guide](../guides/GETTING-STARTED.md)
