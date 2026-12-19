# PCL Semantic Analyzer API Documentation

**Last Updated:** 2026-10-17

---

## Overview

The PCL semantic analyzer performs type checking, symbol resolution, and constraint validation on parsed AST. It ensures programs are semantically correct before code generation.

**Key Features:**

- ✅ Complete type checking and inference
- ✅ Symbol table with scoping
- ✅ Constraint validation
- ✅ Comprehensive error diagnostics

---

## Table of Contents

1. [Quick Start](#quick-start)
2. [Core API](#core-api)
3. [Type System](#type-system)
4. [Symbol Tables](#symbol-tables)
5. [Constraint Validation](#constraint-validation)
6. [Error Diagnostics](#error-diagnostics)
7. [Examples](#examples)

---

## Quick Start

### Basic Usage

```typescript
import { parse, analyze } from '@pcl/sdk';

// Parse source
const parseResult = parse(`
  persona Assistant {
    intent = "Help users"
  max_tokens = 4000
    maxTokens = 4096

    constraints {
      maxTokens <= 8000
      maxTokens >= 1000
    }
  }
`);

// Semantic analysis
const analysisResult = analyze(parseResult.value.program);

if (analysisResult.errors.length > 0) {
  console.error('Semantic errors:', analysisResult.errors);
} else {
  console.log('✅ Program is semantically valid');
  console.log('Symbol table:', analysisResult.symbolTable);
}
```

### Integrated Workflow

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
const json = transpile(source, { target: 'json' });
```

`compile`, `transpile` and `execute` take the analyzer's options. A library
has no project around the source: a `fn` has no implementation and an `import`
has no file unless the host passes them, and absent they are refused, never
assumed:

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

### `analyze(program: AST.Program): AnalysisResult`

Performs semantic analysis on a parsed program.

**Parameters:**

- `program: AST.Program` - The AST from the parser

**Returns:** `AnalysisResult`

```typescript
interface AnalysisResult {
  errors: SemanticError[]; // All semantic errors found
  warnings: SemanticWarning[]; // Non-fatal warnings
  symbolTable: SymbolTable; // Global symbol table
  types: Map<AST.Node, Type>; // Type information for each node
}
```

### `SemanticError`

Detailed error with source location and suggested fixes.

```typescript
interface SemanticError {
  message: string; // Human-readable error message
  span: Span; // Source location
  severity: 'error';
  code: string; // Error code (e.g., 'E001')
  suggestion?: string; // How to fix the error
}
```

---

## Type System

### Type Hierarchy

PCL has a rich type system with the following types:

```typescript
type Type =
  | PrimitiveType // String, Int, Float, Bool, Void
  | PersonaType // User-defined personas
  | TeamType // User-defined teams
  | WorkflowType // User-defined workflows
  | ArrayType // Array<T>
  | MapType // Map<K, V>
  | UnionType // T | U
  | AnyType // Top type
  | NeverType; // Bottom type
```

### PrimitiveType

Built-in primitive types.

```typescript
class PrimitiveType {
  readonly kind = 'Primitive';
  readonly name: 'String' | 'Int' | 'Float' | 'Bool' | 'Void';

  isNumeric(): boolean {
    return this.name === 'Int' || this.name === 'Float';
  }
}
```

**Examples:**

```pcl
intent = "Hello"           // String
maxTokens = 4096           // Int
temperature = 0.7          // Float
isEnabled = true           // Bool
```

### PersonaType

Type representing a persona declaration.

```typescript
class PersonaType {
  readonly kind = 'Persona';
  readonly name: string; // Persona name
  readonly intent: string; // Persona intent
  readonly skills: string[]; // Skill list
  readonly constraints: string[]; // String constraints
  readonly exprConstraints: ConstraintExpression[]; // Expression constraints
  readonly parent?: PersonaType; // Parent persona (inheritance)
}
```

**Example:**

```pcl
persona SecurityExpert extends Expert {
  intent = "Security analysis"
  max_tokens = 4000
  skills { "Threat modeling" }
  constraints {
    "Always assume breach"
    // An expression constraint reads the **effective** persona, so the field
    // must be declared — here or by the parent.
    max_tokens <= 4000
  }
}
```

Creates a `PersonaType`:

```typescript
{
  kind: 'Persona',
  name: 'SecurityExpert',
  intent: 'Security analysis',
  skills: ['Threat modeling'],
  constraints: ['Always assume breach'],
  exprConstraints: [
    { field: 'max_tokens', operator: '<=', valueExpr: /* NumberLiteral 4000 */, span }
  ],
  parent: ExpertPersonaType  // Reference to Expert
}
```

### ArrayType

Generic array type with element type.

```typescript
class ArrayType {
  readonly kind = 'Array';
  readonly elementType: Type;

  constructor(elementType: Type) {
    this.elementType = elementType;
  }
}
```

**Example:**

```pcl
tags: Array<String>
scores: Array<Float>
```

### UnionType

Union of multiple types (T | U).

```typescript
class UnionType {
  readonly kind = 'Union';
  readonly types: Type[];

  constructor(types: Type[]) {
    this.types = types;
  }

  includes(type: Type): boolean {
    return this.types.some((t) => t.equals(type));
  }
}
```

**Example:**

```pcl
type Result = String | Int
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

Manages symbol resolution and scoping.

```typescript
class SymbolTable {
  // Look up symbol in current scope or parent scopes
  lookup(name: string): Symbol | undefined;

  // Define symbol in current scope
  define(name: string, symbol: Symbol): void;

  // Enter new scope
  enterScope(kind: ScopeKind): void;

  // Exit current scope
  exitScope(): void;

  // Check if symbol exists in current scope only
  has(name: string): boolean;
}
```

### Symbol

Represents a declared symbol with type information.

```typescript
interface Symbol {
  name: string;
  type: Type;
  kind: SymbolKind;
  declaration: AST.Node;
  scope: Scope;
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
`parameter` symbol (checked 2026-10-17): a PCL file has no function bodies, and a
`fn` signature is rewritten into a `capability` before it is bound.

### Scope Hierarchy

```
Global Scope
  ├── Persona Scope (SecurityExpert)
  ├── Team Scope (ReviewTeam)
  └── Workflow Scope (CodeReview)
```

**Example:**

```pcl
persona Expert {
  intent = "Provide expertise"
  tone = critical
}

persona SecurityExpert extends Expert {
  // `tone` is inherited; what the child states, it overrides.
  intent = "Security analysis"

  constraints {
    "name the file and line of every finding"
  }
}
```

Symbol table contents:

```typescript
{
  global: {
    'Expert': { kind: 'persona', type: ExpertPersonaType },
    'SecurityExpert': { kind: 'persona', type: SecurityExpertPersonaType }
  }
}
```

---

## Constraint Validation

### Expression Constraints

The analyzer validates constraint expressions:

```pcl
persona Assistant {
  maxTokens = 4096
  temperature = 0.7

  constraints {
    "Be helpful"              // ✅ String constraint
    maxTokens <= 8000          // ✅ Valid: 4096 <= 8000
    maxTokens >= 1000          // ✅ Valid: 4096 >= 1000
    temperature >= 0.0         // ✅ Valid: 0.7 >= 0.0
    temperature <= 1.0         // ✅ Valid: 0.7 <= 1.0
  }
}
```

### Constraint Validation Rules

#### 1. Field Existence

```pcl
constraints {
  unknownField <= 100        // ❌ Error: Constraint references unknown field: unknownField
}
```

#### 2. Operator Compatibility

```pcl
// ⛔ this block demonstrates the errors; it is not meant to compile
persona Test {
  name: String
  count: Int

  constraints {
    name <= "test"           // ❌ Error: '<=' not valid for String
    count matches "\\d+"     // ❌ Error: 'matches' not valid for Int
    count <= 100             // ✅ Valid: Int with comparison operator
  }
}
```

#### 3. Type Checking

```pcl
constraints {
  maxTokens <= "invalid"     // ❌ Error: Operator '<=' requires numeric value
  temperature >= true        // ❌ Error: Operator '>=' requires numeric value
}
```

#### 4. Simple Contradictions

```pcl
constraints {
  maxTokens <= 100
  maxTokens >= 200           // ⚠️ E_SEMANTIC_015: no value satisfies both 'maxTokens >= 200' and 'maxTokens <= 100'
}
```

### ConstraintExpression

Type representing an expression constraint:

```typescript
interface ConstraintExpression {
  field: string; // Field name
  operator: ComparisonOp; // <=, >=, ==, !=, <, >, matches, in
  valueExpr: AST.Expression; // The bound as written, folded where checked
  span: Span; // Source location
}
```

### Compile-Time Verification and Enforcement

The runtime never evaluates expression constraints: the semantic analyzer is
the only component that checks them. Each expression constraint therefore ends
in exactly one of these outcomes:

| Situation                                                                                                               | Result                                  |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Field has a literal value, bound is a literal, operator is `==`, `!=`, `<`, `<=`, `>` or `>=`, and the constraint holds | No diagnostic                           |
| Same, but the constraint does not hold                                                                                  | Error `E_SEMANTIC_013`                  |
| Field has no literal value, the bound is not a literal, or the operator is `matches` or `in`                            | Warning `E_SEMANTIC_014` (not enforced) |
| Numeric bounds on one field leave no admissible value                                                                   | Warning `E_SEMANTIC_015`                |

`matches` is deliberately never evaluated at compile time, so that an
author-supplied regular expression cannot stall the compiler or the language
server (ReDoS).

String constraints (`"Always cite sources"`) are not verified: code generators
and the runtime inject them into the system prompt as guidance for the model.

```pcl
// ⛔ this block demonstrates the diagnostics; it is not meant to compile
persona Assistant {
  temperature: 1.5
  budget: Int

  constraints {
    temperature <= 1.0   // ❌ E_SEMANTIC_013: declared as 1.5
    budget <= 8000       // ⚠️ E_SEMANTIC_014: no literal value to verify
  }
}
```

### Workflow Iteration Bounds

The analyzer walks every workflow operator (`->`, `||`, `|`, `~>`, `<->`,
`>>>`, `::`, conditionals and loops) and checks:

- every persona or team a step references exists (operands of `::` may also be
  workflows);
- every feedback loop declares a bound: `A <->(N) B` (`E_SEMANTIC_011`);
- every bound and every `loop … times N` count is an integer between
  `WORKFLOW_ITERATION_LIMITS.min` and `WORKFLOW_ITERATION_LIMITS.max`, exported
  from `@pcl/sdk/types` (`E_SEMANTIC_012`).

### Where Diagnostics Surface

Constraint and workflow diagnostics are returned in
`AnalysisResult.errors` and `AnalysisResult.warnings`, each with its `code`.
`analyze()` always returns `Ok`: callers decide whether errors are fatal. The
language server publishes both lists, and `pcl check` prints them and exits
with a non-zero status when errors are present (or warnings, with `--strict`).

---

## Error Diagnostics

### Error Codes

| Code | Category    | Description                 |
| ---- | ----------- | --------------------------- |
| E001 | Type        | Type mismatch               |
| E002 | Type        | Undefined symbol            |
| E003 | Type        | Invalid operation           |
| E004 | Constraint  | Unknown field in constraint |
| E005 | Constraint  | Invalid operator for type   |
| E006 | Constraint  | Constraint type mismatch    |
| E007 | Scope       | Redeclaration of symbol     |
| E008 | Inheritance | Circular inheritance        |
| E009 | Inheritance | Parent not found            |

### Example Errors

#### E001: Type Mismatch

```pcl
maxTokens = "not a number"
```

Error:

```
E001: Type mismatch: expected Int, got String
  at line 2, column 13
  Suggestion: Use a numeric value like: maxTokens = 4096
```

#### E_TYPE_002: Unknown Name

A bare name in a value is a word of that position's closed vocabulary
(`tone: formal`), a constant, or an enum member — never free text (ADR-042).

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Test {
  intent = unknownVariable
}
```

Error:

```
E_TYPE_002: 'unknownVariable' is not a value: no constant or enum member 'unknownVariable' is visible here, and 'intent' reads no bare word
  at line 3, column 12
  Suggestion: Quote the text — intent: "unknownVariable" — or declare the constant: const unknownVariable = "…"
```

#### E004: Unknown Constraint Field

```pcl
constraints {
  unknownField <= 100
}
```

Error:

```
E004: Constraint references unknown field: unknownField
  at line 2, column 3
  Suggestion: Check field name or add field declaration
```

#### E005: Invalid Operator

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Test {
  name: String
  constraints {
    name <= "test"
  }
}
```

Error:

```
E005: Operator '<=' requires numeric type, got String
  at line 4, column 10
  Suggestion: Use '==' for string comparison or 'matches' for patterns
```

---

## Examples

### Example 1: Type Checking

```typescript
import { parse, analyze } from '@pcl/sdk';

const source = `
  persona Test {
    maxTokens = "invalid"   // Type error: expected Int
  }
`;

const parseResult = parse(source);
const analysis = analyze(parseResult.value.program);

console.log('Errors:', analysis.errors);
// Output:
// [{
//   message: 'Type mismatch: expected Int, got String',
//   code: 'E001',
//   span: { start: 32, end: 41 }
// }]
```

### Example 2: Symbol Resolution

```typescript
const source = `
  persona Expert {
    intent = "Provide expertise"
  }

  persona SecurityExpert extends Expert {
    intent = "Security analysis"
  }
`;

const parseResult = parse(source);
const analysis = analyze(parseResult.value.program);

// Look up SecurityExpert
const symbol = analysis.symbolTable.lookup('SecurityExpert');
console.log('Type:', symbol?.type);
// Output: PersonaType { name: 'SecurityExpert', parent: ExpertPersonaType }
```

### Example 3: Constraint Validation

```typescript
const source = `
  persona Assistant {
    maxTokens = 4096

    constraints {
      maxTokens <= 8000       // ✅ Valid
      maxTokens >= 10000      // ⚠️ Contradiction warning
      unknownField <= 100     // ❌ Error: unknown field
    }
  }
`;

const parseResult = parse(source);
const analysis = analyze(parseResult.value.program);

console.log('Errors:', analysis.errors.length);
// Output: 1 (unknownField)

console.log('Warnings:', analysis.warnings.length);
// Output: 1 (contradiction)
```

### Example 4: Custom Type Extraction

```typescript
import { parse, analyze } from '@pcl/sdk';

function getAllPersonaTypes(analysis: AnalysisResult): PersonaType[] {
  const types: PersonaType[] = [];

  for (const [_, symbol] of analysis.symbolTable.entries()) {
    if (symbol.type.kind === 'Persona') {
      types.push(symbol.type as PersonaType);
    }
  }

  return types;
}

const source = `
  persona A { intent = "First" }
  persona B { intent = "Second" }
  persona C { intent = "Third" }
`;

const parseResult = parse(source);
const analysis = analyze(parseResult.value.program);

const personas = getAllPersonaTypes(analysis);
console.log(
  'Found personas:',
  personas.map((p) => p.name)
);
// Output: ['A', 'B', 'C']
```

---

## Advanced Usage

### Custom Type Checkers

Extend the semantic analyzer with custom rules:

```typescript
import { SemanticAnalyzer, Type } from '@pcl/sdk';

class CustomAnalyzer extends SemanticAnalyzer {
  // Override checkPersona to add custom validation
  protected checkPersona(decl: AST.PersonaDeclaration): void {
    super.checkPersona(decl);

    // Custom rule: intent must start with capital letter
    const intent = this.getIntent(decl);
    if (intent && !/^[A-Z]/.test(intent)) {
      this.error(
        'Persona intent should start with a capital letter',
        decl.span
      );
    }
  }

  private getIntent(decl: AST.PersonaDeclaration): string | undefined {
    for (const member of decl.members) {
      if (
        member.kind === 'AssignmentExpression' &&
        member.left.name === 'intent' &&
        member.right.kind === 'StringLiteral'
      ) {
        return member.right.value;
      }
    }
    return undefined;
  }
}

// Usage
const analyzer = new CustomAnalyzer();
const result = analyzer.analyze(program);
```

---

## Performance

### Analysis Performance

| Program Size | Statements | Analysis Time | Memory  |
| ------------ | ---------- | ------------- | ------- |
| Small        | 10         | < 1ms         | ~100 KB |
| Medium       | 100        | < 10ms        | ~1 MB   |
| Large        | 1000       | < 100ms       | ~10 MB  |
| Very Large   | 10000      | < 1s          | ~100 MB |

**Optimization Tips:**

1. Reuse analysis results when possible
2. Incremental analysis for large projects
3. Cache symbol tables across files

---

## Testing

### Unit Tests

The semantic analyzer's tests live in `tests/semantic/`:

```bash
npx vitest run tests/semantic
```

**Test Categories:**

- ✅ Type checking
- ✅ Symbol resolution
- ✅ Constraint validation
- ✅ Error reporting
- ✅ Inheritance

### Example Test

```typescript
import { parse, analyze } from '@pcl/sdk';
import { describe, it, expect } from 'vitest';

describe('Semantic Analyzer', () => {
  it('detects type mismatches', () => {
    const source = `
      persona Test {
        maxTokens = "not a number"
      }
    `;

    const parseResult = parse(source);
    const analysis = analyze(parseResult.value.program);

    expect(analysis.errors).toHaveLength(1);
    expect(analysis.errors[0].code).toBe('E001');
    expect(analysis.errors[0].message).toContain('Type mismatch');
  });

  it('validates constraints', () => {
    const source = `
      persona Test {
        maxTokens = 4096
        constraints {
          maxTokens <= 8000
        }
      }
    `;

    const parseResult = parse(source);
    const analysis = analyze(parseResult.value.program);

    expect(analysis.errors).toHaveLength(0);
  });
});
```

---

## Future Enhancements

### Planned Features

1. **Advanced Constraint Solving**
   - Full SAT solver integration
   - Cross-persona constraint validation
   - Constraint inheritance

2. **Incremental Analysis**
   - File-level caching
   - Dependency tracking
   - Smart invalidation

---

## See Also

- [Parser API](./PARSER.md)
- [Code Generator API](./CODEGEN.md)
- Type System Reference _(not written)_
- [Error Codes Reference](../reference/ERROR-CODES.md)

---

**Last Updated:** 2026-10-17
