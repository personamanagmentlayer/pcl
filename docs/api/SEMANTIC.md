# PCL Semantic Analyzer API Documentation

**Verified against:** `src/semantic/index.ts`, `src/types/index.ts` (2026-12-20)

---

## Overview

The semantic analyzer walks the AST the parser produced and checks symbol
resolution, type compatibility, constraint satisfiability and the workflow
iteration bounds, so that a program `pcl check` accepts cannot reference an
undeclared name, assign an incompatible type, declare a constraint no value
can satisfy, or loop with no bound on the number of model calls.

**What it does not do:** PCL has no statement-level `if`, no function bodies
and no loop a program can enter without a declared bound (ADR-025, the
decidability boundary). There is nothing inside a `.pcl` file to narrow a type
_within_ — no branch whose two arms a later statement could see differently.
Flow-sensitive type narrowing, a constraint SAT solver and a thrown
`SemanticError`/`SemanticWarning` class hierarchy were described in an earlier
revision of this page and never existed in `src/semantic/index.ts`; what
really narrows what a value can be is the type system's literal types and
unions (below), checked once per declaration, not per control-flow path,
because there is no control flow to be per.

---

## Table of Contents

1. [Quick Start](#quick-start)
2. [Core API](#core-api)
3. [Type System](#type-system)
4. [Symbol Tables](#symbol-tables)
5. [Constraint Validation](#constraint-validation)
6. [Error Diagnostics](#error-diagnostics)
7. [Examples](#examples)
8. [Extending the analyzer](#extending-the-analyzer)
9. [Performance](#performance)

---

## Quick Start

### Basic usage

```typescript
import { parse, analyze } from '@pcl/sdk';

const parseResult = parse(`
  persona Assistant {
    intent: "Help users"
    max_tokens: 4096

    constraints {
      max_tokens <= 8000
      max_tokens >= 1000
    }
  }
`);

if (!parseResult.ok) throw new Error('lexer failure');
const analysisResult = analyze(parseResult.value.program);

// analyze() always returns `Ok` — it never throws and never answers `Err`;
// a broken program is reported through `value.errors`, not through the
// Result's own `ok` flag. Check `value.errors.length`, not `.ok`.
if (!analysisResult.ok) throw new Error('unreachable: analyze() is always Ok');
if (analysisResult.value.errors.length > 0) {
  console.error('Semantic errors:', analysisResult.value.errors);
} else {
  console.log('Program is semantically valid');
  console.log('Symbol table:', analysisResult.value.symbols);
}
```

Run on 2026-12-20 against `dist/index.js`, this example prints no errors and
a `SymbolTable` with `Assistant` defined in its global scope.

### Integrated workflow

```typescript
import { compile, transpile } from '@pcl/sdk';

// Parse + analyze in one step. `Ok` means neither phase reported an error;
// `Err` carries every diagnostic of the phase that refused.
const result = compile(source);

if (!result.ok) {
  for (const error of result.error) {
    console.error(`${error.code} ${error.message}`);
  }
} else {
  console.log('AST:', result.value.program);
  console.log('Warnings:', result.value.analysis.warnings);
}

// Emit a target only from what `pcl check` accepts: `transpile` compiles
// first, and a program with any error answers `Err` — nothing is emitted.
// `transpile` itself also returns a `Result<string, PCLError[]>`.
const generated = transpile(source, { target: 'json' });
if (generated.ok) console.log(generated.value);
```

`compile`, `transpile` and `execute` take the analyzer's options as their
third argument. A library call has no project around the source: a `fn` has
no implementation and an `import` has no file unless the host passes them,
and absent they are refused, never assumed:

```typescript
const out = transpile(
  source,
  { target: 'json' },
  {
    capabilityImplementations: resolver, // what the project implements (ADR-026)
  }
);
```

---

## Core API

### `analyze(program: AST.Program, options?: AnalyzerOptions): Result<AnalysisResult, PCLError[]>`

```typescript
// src/semantic/index.ts
export interface AnalysisResult {
  symbols: SymbolTable;
  errors: PCLError[];
  warnings: PCLError[];
}
```

There is no `symbolTable` field (it is `symbols`) and no `types: Map<AST.Node,
Type>` field — an earlier revision of this page invented both. A node's
inferred type is not retained outside the pass that computed it; there is no
public map from AST node to `Type`.

`analyze()`'s return type is `Result`, but every code path inside
`SemanticAnalyzer.analyze()` returns `Ok` — there is no `return Err(...)` in
the method. A caller still narrows on `.ok` because the type says `Result`,
but in practice the branch that reads `.error` is unreachable; a broken
program is reported as `value.errors`, not as the Result's own failure.

**`AnalyzerOptions`** (all optional; each absence has a documented refusal,
not an assumed default):

```typescript
export interface AnalyzerOptions {
  source?: string; //  file path, carried on every diagnostic as `details.file`
  strict?: boolean;
  capabilityImplementations?: CapabilityImplementationResolver; // ADR-026 D5: absent → every `fn` is refused
  hostResolverIds?: readonly string[]; // ADR-015 A17
  approvalDefaultWithinMs?: number | null; // ADR-031 D29: absent → no default; null → declared none
  imports?: ImportResolver; // ADR-037: absent → every `import` is refused
  skillSources?: SkillSourceResolver; // ADR-053 D3: absent → `skill X from "…"` is refused
  textSources?: TextSourceResolver; // ADR-066 D3: absent → `const X from "./x.md"` is refused
}
```

### `PCLError` (what `errors` and `warnings` actually hold)

There is no `SemanticError`/`SemanticWarning` class. Both arrays hold the same
`PCLError` shape the parser uses:

```typescript
// src/types/index.ts
export interface PCLError {
  readonly code: ErrorCodeType; // e.g. 'E_TYPE_001', 'E_SEMANTIC_013'
  readonly message: string; // the suggestion, if any, is appended to this text
  readonly span?: Span;
  readonly cause?: PCLError | Error;
  readonly details?: Record<string, unknown>;
}
```

There is no `severity` field (every entry in `errors` is an error and every
entry in `warnings` is a warning — the array it is in carries that fact) and
no separate `suggestion` field — a fix, when one applies, is appended to
`message` after a blank line (see the real examples below).

---

## Type System

### Type hierarchy

```typescript
// src/semantic/index.ts
export type TypeKind =
  | 'primitive'
  | 'literal'
  | 'array'
  | 'tuple'
  | 'object'
  | 'function'
  | 'union'
  | 'intersection'
  | 'type-variable'
  | 'persona'
  | 'team'
  | 'workflow'
  | 'skill'
  | 'any'
  | 'unknown'
  | 'never'
  | 'void'
  | 'null';
```

Each kind is its own exported class implementing `Type` (`PrimitiveType`,
`LiteralType`, `ArrayType`, `TupleType`, `ObjectType`, `FunctionType`,
`UnionType`, `IntersectionType`, `TypeVariable`, `PersonaType`, `TeamType`,
`WorkflowType`, `SkillType`, `AnyType`, `UnknownType`, `NeverType`,
`VoidType`, `NullType`), plus `EnumType`, `OptionType`, `ResultType` (each
`extends UnionType`) and `MapType`/`SetType` (`extends ObjectType`/`ArrayType`).
None of these classes is constructed directly from a `.pcl` file's source
text; they exist to give the checker a type to compare against.

### PersonaType

```typescript
export class PersonaType implements Type {
  readonly kind = 'persona' as const;
  constructor(
    readonly name: string,
    readonly intent: string,
    readonly skills: readonly string[],
    readonly constraints: readonly string[],
    readonly exprConstraints: readonly ConstraintExpression[],
    readonly parent?: PersonaType
  ) {}
}
```

**Example:**

```pcl
persona Expert {
  intent: "Provide expertise"
}

persona SecurityExpert extends Expert {
  intent: "Security analysis"
  max_tokens: 4000
  skills { "Threat modeling" }
  constraints {
    "Always assume breach"
    max_tokens <= 4000
  }
}
```

Verified 2026-12-20 (`parse()` then `analyze()`): this parses and analyzes
with no errors, and `SecurityExpert`'s `PersonaType` carries `parent` as the
`Expert` `PersonaType`.

### ConstraintExpression

```typescript
export interface ConstraintExpression {
  readonly field: string;
  readonly operator: ComparisonOp; // <=, >=, ==, !=, <, >, matches, in
  readonly valueExpr: AST.Expression; // the bound as written; folded where checked
  readonly span: Span;
}
```

### UnionType and literal types

```pcl
type Status = "success" | "failure" | "pending"

capability Report {
  input { status: "success" | "failure" | "pending" }
  output { accepted: Bool }
}
```

A literal type (`"success"`, `404`, `true`) is a `LiteralType` whose base is
`String`, `Int` or `Bool`. A literal is assignable to its base type, to itself
and to a union that admits it; a `String` is never assignable to
`"success" | "failure"`. Literals compare strictly: `"1"` and `1` are two
literals.

---

## Symbol Tables

### SymbolTable

```typescript
// src/semantic/index.ts
export class SymbolTable {
  getCurrentScope(): Scope;
  getGlobalScope(): Scope;
  enterScope(kind: string, declaration?: AST.ASTNode | null): Scope;
  exitScope(): Scope;
  define(symbol: Symbol): void;
  defineType(name: string, type: Type): void;
  lookup(name: string): Symbol | undefined;
  lookupType(name: string): Type | undefined;
  lookupLocal(name: string): Symbol | undefined;
  has(name: string): boolean;
  hasLocal(name: string): boolean;
  getAllSymbols(): Map<string, Symbol>;
  getExportedSymbols(): Symbol[];
}
```

There is no `entries()` method — an earlier revision of this page invented
one. To walk every symbol, use `getAllSymbols()`, which returns a `Map`.

### Symbol

```typescript
export interface Symbol {
  readonly name: string;
  readonly kind: SymbolKind;
  readonly type: Type;
  readonly declaration?: AST.ASTNode | null;
  readonly span?: Span;
  readonly scope?: Scope;
  readonly flags?: number;
  readonly exported?: boolean;
  readonly mutable?: boolean;
}

type SymbolKind =
  | 'persona'
  | 'team'
  | 'workflow'
  | 'skill'
  | 'capability' // a `capability`, or a `fn` once rewritten into one
  | 'type'
  | 'interface'
  | 'enum'
  | 'module'
  | 'variable'
  | 'function'
  | 'parameter';
```

`variable` is the kind the analyzer gives to enum members, imported names and
routers. No definition in `src/semantic/index.ts` binds a `function` or a
`parameter` symbol (checked 2026-12-20): a PCL file has no function bodies,
and a `fn` signature is rewritten into a `capability` before it is bound.

### Scope hierarchy

```
Global Scope
  ├── Persona Scope (SecurityExpert)
  ├── Team Scope (ReviewTeam)
  └── Workflow Scope (CodeReview)
```

---

## Constraint Validation

### Expression constraints

```pcl
persona Assistant {
  max_tokens: 4096
  temperature: 0.7

  constraints {
    "Be helpful"                // string constraint: not verified, sent as guidance
    max_tokens <= 8000           // checked: 4096 <= 8000
    max_tokens >= 1000           // checked: 4096 >= 1000
    temperature >= 0.0           // checked: 0.7 >= 0.0
    temperature <= 1.0           // checked: 0.7 <= 1.0
  }
}
```

Verified 2026-12-20: `parse()` + `analyze()` on this persona produces no
errors and no warnings.

### Compile-time verification and enforcement

The runtime never evaluates expression constraints: the semantic analyzer is
the only component that checks them. Each expression constraint therefore
ends in exactly one of these outcomes:

| Situation                                                                                                               | Result                                  |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Field has a literal value, bound is a literal, operator is `==`, `!=`, `<`, `<=`, `>` or `>=`, and the constraint holds | No diagnostic                           |
| Same, but the constraint does not hold                                                                                  | Error `E_SEMANTIC_013`                  |
| Field has no literal value, the bound is not a literal, or the operator is `matches` or `in`                            | Warning `E_SEMANTIC_014` (not enforced) |
| Numeric bounds on one field leave no admissible value                                                                   | Warning `E_SEMANTIC_015`                |

`matches` is deliberately never evaluated at compile time, so that an
author-supplied regular expression cannot stall the compiler or the language
server (ReDoS). String constraints (`"Always cite sources"`) are not
verified at all: code generators and the runtime inject them into the system
prompt as guidance for the model.

**Verified** (`parse()` then `analyze()`, 2026-12-20):

```pcl
persona Test {
  max_tokens: 4096 // ⛔ violates the constraint below, on purpose
  constraints {
    max_tokens <= 100
    max_tokens >= 200
  }
}
```

produces exactly:

```
errors:   [{ code: 'E_SEMANTIC_013', message: "Constraint 'max_tokens <= 100' is violated: 'max_tokens' is declared as 4096\n\nSuggestion: Change 'max_tokens' to a value that satisfies the constraint, or relax the constraint" }]
warnings: [{ code: 'E_SEMANTIC_015', message: "Contradictory constraints on 'max_tokens': no value satisfies both 'max_tokens >= 200' and 'max_tokens <= 100'\n\nSuggestion: Remove or relax one of the two constraints" }]
```

An unknown field in a constraint:

```pcl
persona Test {
  max_tokens: 4096
  constraints {
    unknownField <= 100 // ⛔ no such field on this persona, on purpose
  }
}
```

produces `E_TYPE_004` (not `E004`, and not a code in the `E_SEMANTIC_*`
family — field-existence in a constraint is classified as a type error):

```
{ code: 'E_TYPE_004', message: "Constraint references unknown field: unknownField\n\nSuggestion: Declare 'unknownField' on the persona, or constrain a field it declares" }
```

### Workflow iteration bounds

The analyzer walks every workflow operator (`->`, `||`, `|`, `~>`, `<->`,
`>>>`, `::`, conditionals and loops) and checks:

- every persona or team a step references exists (operands of `::` may also be
  workflows);
- every feedback loop declares a bound: `A <->(N) B` (`E_SEMANTIC_011`);
- every bound and every `loop … times N` count is an integer between
  `WORKFLOW_ITERATION_LIMITS.min` and `WORKFLOW_ITERATION_LIMITS.max`, exported
  from `@pcl/sdk/types` (`E_SEMANTIC_012`).

### Where diagnostics surface

Constraint and workflow diagnostics are returned in
`AnalysisResult.errors` and `AnalysisResult.warnings`, each with its `code`.
`analyze()` always returns `Ok`: callers decide whether errors are fatal. The
language server publishes both lists, and `pcl check` prints them and exits
with a non-zero status when errors are present (or warnings, with `--strict`).

---

## Error Diagnostics

### There is no `E001`–`E009` family

An earlier revision of this page invented a closed table of nine codes,
`E001` through `E009`. None of them is produced by `src/types/index.ts`'s
`ErrorCode` map, which is the only source of diagnostic codes the compiler
ever emits (enforced by `tests/error-vocabulary.test.ts`: every code a
diagnostic constructor can name is in the table, and every code in the table
is reachable from some diagnostic). Real codes are prefixed by the phase that
raises them: `E_PARSE_*`, `E_TYPE_*`, `E_SEMANTIC_*`. The full, closed
vocabulary is [ERROR-CODES.md](../reference/ERROR-CODES.md); this section
gives three verified examples from the families this page's examples touch.

#### `E_TYPE_001` — a `const`'s value does not conform to its declared type

```pcl
const Limit: Int = "not a number"
```

Verified 2026-12-20 (`parse()` + `analyze()` against `dist/index.js`), this
produces two diagnostics — the type mismatch, and a second one because the
example above declares `Limit` and never reads it:

```
{ code: 'E_TYPE_001', message: "Constant 'Limit' is declared Int, and its value does not conform: \"Limit\" is string, expected Int\n\nSuggestion: Write a value of type Int, or change the declared type. PCL converts nothing: \"3\" is not 3, null is a value of Option<T> only, and a field the type does not declare is refused" }
{ code: 'E_SEMANTIC_064', message: "Constant 'Limit' is never read: it is not exported, and nothing in its file reads it\n\nSuggestion: Read it — ${Limit} in a template, or Limit as a value — export it, or remove it" }
```

Note what does **not** produce `E_TYPE_001`: assigning a string to a declared
persona property such as `max_tokens` does not type-check as a generic
assignment — `max_tokens` has its own property-specific check, below.

#### `E_SEMANTIC_021` — a numeric persona property given a non-numeric value

```pcl
persona Test {
  max_tokens: "not a number" // ⛔ wrong type, on purpose
}
```

Verified 2026-12-20, this produces:

```
{ code: 'E_SEMANTIC_021', message: "'max_tokens' is applied only when it is an integer — this value would be dropped and the default used\n\nSuggestion: Write an integer such as \"max_tokens: 4096\", or a constant that holds one (const N = 4096); arithmetic is not evaluated" }
```

This is the real behaviour behind what an earlier revision of this page
called a generic "type mismatch": a wrongly typed persona property is not
silently coerced, but it is reported through the property-applicability
check (`E_SEMANTIC_021`), not through the `const`-declaration type checker
(`E_TYPE_001`) — the two are different passes with different messages.

#### `E_SEMANTIC_138` — an unknown persona property

```pcl
persona Wrong {
  config: { model: "x" } // ⛔ not a real persona property, on purpose
}
```

Verified 2026-12-20, this produces (truncated — the real suggestion names
every applied property):

```
{ code: 'E_SEMANTIC_138', message: "Persona \"Wrong\" declares \"config\", which nothing reads\n\nSuggestion: A persona property is a setting the runtime applies (intent, tone, depth, verbosity, output_format, temperature, max_tokens, tier, prompt_cache, max_capability_rounds, context, provider, model, lock, autonomous), registry metadata (…), an ARAL section, or one an interface it implements declares. …" }
```

---

## Examples

### Example 1: a persona property typed wrong

```typescript
import { parse, analyze } from '@pcl/sdk';

const source = `
  persona Test {
    max_tokens: "invalid"
  }
`;

const parseResult = parse(source);
if (!parseResult.ok) throw new Error('lexer failure');
const analysis = analyze(parseResult.value.program);
if (!analysis.ok) throw new Error('unreachable');

console.log('Errors:', analysis.value.errors);
// [{ code: 'E_SEMANTIC_021', message: "'max_tokens' is applied only when it is an integer …" }]
```

### Example 2: symbol resolution

```typescript
const source = `
  persona Expert {
    intent: "Provide expertise"
  }

  persona SecurityExpert extends Expert {
    intent: "Security analysis"
  }
`;

const parseResult = parse(source);
if (!parseResult.ok) throw new Error('lexer failure');
const analysis = analyze(parseResult.value.program);
if (!analysis.ok) throw new Error('unreachable');

const symbol = analysis.value.symbols.lookup('SecurityExpert');
console.log('kind:', symbol?.kind); // 'persona'
console.log('type:', symbol?.type.toString()); // 'persona SecurityExpert'
```

### Example 3: constraint validation

```typescript
const source = `
  persona Assistant {
    max_tokens: 4096

    constraints {
      max_tokens <= 8000       // satisfied
      max_tokens >= 10000      // contradiction with the one above (warning)
      unknownField <= 100      // unknown field (error)
    }
  }
`;

const parseResult = parse(source);
if (!parseResult.ok) throw new Error('lexer failure');
const analysis = analyze(parseResult.value.program);
if (!analysis.ok) throw new Error('unreachable');

console.log('Errors:', analysis.value.errors.length);
// 2: E_SEMANTIC_013 (4096 does not satisfy 'max_tokens >= 10000') and
//    E_TYPE_004 (unknownField)
console.log('Warnings:', analysis.value.warnings.length);
// 1: E_SEMANTIC_015 (no value satisfies both 'max_tokens <= 8000' and
//    'max_tokens >= 10000')
```

Verified 2026-12-20: `errors` is `['E_SEMANTIC_013', 'E_TYPE_004']` and
`warnings` is `['E_SEMANTIC_015']`. `max_tokens <= 8000` on its own produces
no diagnostic (4096 satisfies it); it only contributes to the contradiction
warning once the second bound is added.

### Example 4: listing every persona symbol

```typescript
import { parse, analyze } from '@pcl/sdk';

const source = `
  persona A { intent: "First" }
  persona B { intent: "Second" }
  persona C { intent: "Third" }
`;

const parseResult = parse(source);
if (!parseResult.ok) throw new Error('lexer failure');
const analysis = analyze(parseResult.value.program);
if (!analysis.ok) throw new Error('unreachable');

const personaNames = [...analysis.value.symbols.getAllSymbols().values()]
  .filter((symbol) => symbol.kind === 'persona')
  .map((symbol) => symbol.name);

console.log('Found personas:', personaNames); // ['A', 'B', 'C']
```

All four examples above were run through `parse()` + `analyze()` against this
branch's `dist/index.js` on 2026-12-20.

---

## Extending the analyzer

**There is no supported subclassing extension point.** An earlier revision of
this page showed a `class CustomAnalyzer extends SemanticAnalyzer` overriding
a protected `checkPersona` method. `SemanticAnalyzer.checkPersona` (and every
other `check*` method) is `private` in `src/semantic/index.ts`, not
`protected`: TypeScript refuses to compile a subclass that references
`super.checkPersona(...)`, because a private member is not visible outside
its declaring class. This was never a working extension point.

What is real: `analyze()` takes `AnalyzerOptions` (above) for the cases the
analyzer itself needs injected input — capability implementations, import
resolution, skill and text sources, resource-resolver ids. A custom rule that
is not one of those is written as a second pass over `AnalysisResult`
(`program`, `symbols`, `errors`, `warnings`) after `analyze()` returns, not as
a subclass.

---

## Performance

No committed performance budget or SLA exists for `analyze()`. The one-run
numbers below were measured on 2026-12-20, on this development host
(Windows, Node — see the environment this session ran in), analysing `n`
independent single-statement personas (`persona P0 { intent: "p0" }`, …) with
`analyze()` against the built `dist/index.js`; they are not a benchmark suite
result and have not been averaged over multiple runs:

| `n` personas | `analyze()` wall time |
| -----------: | --------------------: |
|           10 |                 59 ms |
|          100 |                 91 ms |
|         1000 |                517 ms |
|         5000 |               3262 ms |

Analysis cost is linear in the number of personas analysed — this is a tested
invariant, not just an observation from the table above:
`tests/semantic/analysis-scaling.test.ts` asserts it directly (it exists
because a prior version recomputed, for every persona, the set of personas
that inherit from it, making a 1000-persona file take about 20 s; that
recomputation is now an index built once per scope).

---

## See Also

- [Parser API](./PARSER.md)
- [Code Generator API](./CODEGEN.md)
- [Error Codes Reference](../reference/ERROR-CODES.md)
- [PCL Language Reference](../reference/LANGUAGE.md)
