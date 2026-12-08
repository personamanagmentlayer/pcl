# PCL Error Code Reference

This document provides a comprehensive reference for all error and warning codes in the PCL (Persona Control Language) compiler.

## Table of Contents

- [Parse Errors (`E_PARSE_*`)](#parse-errors)
- [Type Errors (`E_TYPE_*`)](#type-errors)
- [Semantic Errors (`E_SEMANTIC_*`)](#semantic-errors)
- [Runtime Errors (`E_RUNTIME_*`)](#runtime-errors)
- [Workflow Errors (`E_WORKFLOW_*`)](#workflow-errors)
- [Validation Errors (`E_VALIDATION_*`)](#validation-errors)

---

## Parse Errors

Parse errors occur during the lexical analysis and syntax parsing phase.

### E_PARSE_001: Unexpected Token

**Severity**: Error

**Description**: The parser encountered a token that was not expected at this position.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Alice {
  intent: "Developer"
  @ // Unexpected token
}
```

**Quick Fix**: Check the syntax and ensure all tokens are valid PCL keywords or identifiers.

---

### E_PARSE_002: Unexpected End of File

**Severity**: Error

**Description**: The parser reached the end of the file while expecting more input.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Alice {
  intent: "Developer"
// Missing closing brace
```

**Quick Fix**: Ensure all opening braces `{`, brackets `[`, and parentheses `(` have matching closing symbols.

---

### E_PARSE_003: Invalid Syntax

**Severity**: Error

**Description**: The syntax does not conform to PCL grammar rules. Among the constructs refused here with their own message: a **function type** — `(x: Int) -> String` or `(x: Int) => String`, reported from the `(` to the arrow. A function is not a value in PCL and a tool schema cannot carry one: a computation is a [`fn` or a `capability`](LANGUAGE.md#declared-capabilities). A property **value** that only looks like one — `f: (x) => x * 2`, `f: x => x * 2`, an `=>` whose result is an expression or whose parameter carries no type — is an arrow function, and is refused as [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused).

An **object type lists fields only**: a method signature (`type F = { f(x: String): Int }`) or an index signature (`{ [k: String]: Int }`) inside one is refused at the member. Each used to parse into a node the analyzer skipped, so the shape compiled as if the member were not there. In an `interface` body the same members are refused by name instead ([E_SEMANTIC_131](#e_semantic_131-interface-member-refused)).

A **property with no value** — `persona Test { intent }`, a bare name in a persona, team or skill body — is refused at the name: it declares neither a value nor a type, and it used to pass both the parser and the analyzer. Write `intent: "…"`, or `intent: Type` to declare its type. Parsing continues with the next member. (A workflow body refuses the same thing as E_PARSE_001, "expected a property with a value".)

A **type computed from another type** is refused the same way, on the construct: `keyof T`, `typeof value`, `infer U`, a conditional type (`T extends U ? X : Y`, to the end of its line), a mapped type (`{ [K in Keys]: … }`) and a template literal type (`` `on${String}` ``). The analyzer used to resolve every one of them to `Any`, so a type that read as precise checked nothing. A PCL type is written out: an explicit `type` alias, an object type `{ field: String }`, or an `enum` of the exact values. Parsing resumes at the next declaration.

The lexer reports here a character PCL has no token for — `Unexpected character: '€'` — named itself, at its own line and column; a character outside the Basic Multilingual Plane (`😀`) is named whole, once. An identifier is `[a-zA-Z_][a-zA-Z0-9_]*`: a letter outside ASCII, or `$`, is such a character. `$` is refused with that grammar and the one place it belongs — opening a substitution in a template string, `` `…${name}…` ``. Inside a quoted string, every character is text.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
team MyTeam
  members: [Alice, Bob] // Missing opening brace
}
```

**Quick Fix**: Review the PCL grammar for the correct syntax of the declaration. For a refused type, write it out: `type Keys = { name: String, size: Int }` rather than `keyof Config`, an `enum` rather than a template literal type.

---

### E_PARSE_006: Deprecated Syntax

**Severity**: Warning

**Description**: The source uses a syntax that is still accepted but will be removed in a future major version. Currently reported for the postfix iteration bound of a feedback loop, `A <-> B (N)`: `B (N)` is indistinguishable from a call `B(N)`, and before this form was recognized explicitly, names such as `Seller (20)` lost their bound and failed at runtime.

**Example**:

```pcl
workflow Negotiation {
  steps: Buyer <-> Seller (20)
}
```

**Message**:

```
Postfix iteration bound "(20)" on "<->" is deprecated because it is ambiguous with call syntax. Write "A <->(20) B" instead
```

**Quick Fix**: Move the bound onto the operator: `Buyer <->(20) Seller`.

---

### E_PARSE_004: Invalid Escape Sequence

**Severity**: Error · **Emitted by**: the lexer

**Description**: A string or template literal contains an escape the lexer does not know (`\q`) or a malformed one (`\x` without two hex digits). The diagnostic starts at the opening quote. The literal is still read to its closing quote, so one bad escape is one diagnostic — it is not followed by an [E_PARSE_005](#e_parse_005-unterminated-string) for a string that is closed — and every bad escape of the literal is reported.

**Quick Fix**: Use one of `\n`, `\t`, `\r`, `\b`, `\f`, `\v`, `\0`, `\\`, `\'`, `\"`, `` \` ``, `\$`, `\xHH`, `\uHHHH` or `\u{H…}`.

---

### E_PARSE_005: Unterminated String

**Severity**: Error · **Emitted by**: the lexer

**Description**: A string literal reaches the end of the line, or the end of the file, without its closing quote.

**Quick Fix**: Close the quote. For text spanning lines, use a `"""triple-quoted"""` string.

---

### E_PARSE_007: Document Invalid

**Severity**: Error · **Emitted by**: the document loader

**Description**: A JSON, YAML or Markdown persona could not be read at all — the underlying parser rejected it. The message carries that parser's own complaint and the position it reported, mapped back to the file.

**Quick Fix**: Fix the document's syntax. A YAML tab, an unquoted `:` inside a value and a trailing comma in JSON are the three usual causes.

---

### E_PARSE_008: Document Too Large

**Severity**: Error · **Emitted by**: the document loader

**Description**: The document exceeds **2 MiB** and was **not read**. A persona definition is a configuration file; a file this size is almost certainly not one.

The bound exists so that an untrusted document — one arriving from a registry or an HTTP body — cannot make the loader allocate without limit.

**Quick Fix**: Split the file, or check that you pointed at the right one.

---

### E_PARSE_009: Document Too Deep

**Severity**: Error · **Emitted by**: the document loader

**Description**: The document nests deeper than **32** levels. Same reason as `E_PARSE_008`: a bound a reader can know, rather than a stack overflow.

**Quick Fix**: Flatten the structure. A persona has no legitimate use for that depth.

---

### E_PARSE_010: Missing Frontmatter

**Severity**: Error · **Emitted by**: the Markdown persona loader

**Description**: A Markdown persona must start with YAML frontmatter.

**Example**:

```markdown
---
name: Auditor
tone: critical
---

Review a diff for security issues.
```

**Quick Fix**: Write the structured fields between two `---` lines, and the intent below them.

---

### E_PARSE_011: Unknown Field

**Severity**: Error · **Emitted by**: the document loaders

**Description**: The document declares a field the schema does not have. Refused rather than ignored — a misspelt field that compiles silently is the defect this whole page exists to prevent.

**Quick Fix**: Check the spelling against [PERSONA-FORMATS.md](PERSONA-FORMATS.md), or remove the field.

---

### E_PARSE_012: Invalid Field Type

**Severity**: Error · **Emitted by**: the document loaders

**Description**: A field carries a value of the wrong shape — `temperature: "hot"`, a name that is not a valid identifier, a list where an object was expected.

**Quick Fix**: The message names the type expected and the one found.

---

### E_PARSE_013: Conflicting Field

**Severity**: Error · **Emitted by**: the Markdown persona loader

**Description**: The same thing is declared twice, in two places, with nothing to say which wins. The common case: an `intent` in the frontmatter _and_ a Markdown body, which is also the intent.

**Quick Fix**: Keep one. For a Markdown persona the body is the intent, so remove the frontmatter field or empty the body.

---

### E_PARSE_014: Missing Field

**Severity**: Error · **Emitted by**: the document loaders

**Description**: A field the schema requires is absent — most often the persona's name.

**Quick Fix**: The message names the field and, for an ARAL manifest, the section it belongs to.

---

### E_PARSE_015: Invalid Command

**Severity**: Error · **Emitted by**: the command parser

**Description**: A `/persona …` command could not be read: it is empty, its family is unknown, or its arguments do not fit the family.

This is also what a **lifecycle hook** produces at the top of a file: `@onActivate(…)` outside a persona, team or workflow is read as a command, because a hook belongs to the entity it observes. Inside a body it is a hook — see [Lifecycle Hooks](LANGUAGE.md#lifecycle-hooks).

**Quick Fix**: The message lists the fifteen families. `/persona help` lists them too.

---

## Type Errors

Type errors occur when type checking fails during semantic analysis.

### E_TYPE_001: Type Mismatch

**Severity**: Error · **Emitted by**: the semantic analyzer, and PQL analysis (`src/commands/pql/analyze.ts`)

**Description**: A value, or a declaration, of the wrong type where its position requires another:

- a constraint operator that does not apply to the field's type — `<`, `<=`, `>`, `>=` on a non-numeric field or against a non-numeric value, `matches` on a field that is not a `String`;
- a team member or workflow step naming something that is not a persona, a team (or, for a step, a workflow) — a `type`, for instance;
- in a PQL query (the `query` command family, reported in the result's `data.code` with its `span`): a literal of the wrong type (`tokens == "3"`), two compared columns of different types (`tokens < name`), an order comparison on a boolean, `matches` on a non-text column, `SUM`/`AVG` of a non-number, `MIN`/`MAX` of a boolean.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Writer {
  intent: "Write"
  style: "terse"
  constraints {
    style <= 3       // ⛔ E_TYPE_001: Operator '<=' cannot be used with field 'style' of type "terse"
  }
}
```

**Quick Fix**: Compare a numeric field with a number literal (`"3"` is a string, not `3`), use `==` / `!=` on a string field, or name a persona or team where one is expected.

---

### E_TYPE_002: Unknown Type

**Severity**: Error · **Emitted by**: the semantic analyzer, and PQL analysis (`src/commands/pql/analyze.ts`)

**Description**: A name nothing in scope declares:

- a type — `Unknown type: Map`. `Map`, `Set`, `Tuple`, `Option` and `Result` are reserved words, not types; a type parameter is in scope only inside its own `type` alias;
- a persona or team — a team member, a team's `primary`, a workflow step (`Unknown persona: Alice`);
- a name in `export { … }` — `Cannot export 'Nope': symbol not found`;
- an identifier in a computed value — `Unknown identifier: base` — including the value of a typed property (`value: String = base`) and a member access (`helper: nothere.Helper`);
- a bare name in a value that is no word of the position's closed vocabulary, no constant and no enum member (ADR-042 D3) — `'Acme' is not a value: no constant or enum member 'Acme' is visible here, and 'description' reads no bare word`. `tone: friendly` is a word of the tone vocabulary; `description: Acme` reads text nowhere, and would change meaning the day a `const Acme` is declared. Quote the text, or declare the constant. A position with a more precise refusal of its own (an ARAL `audit_level`, a tier) keeps it, and a property refused by name ([E_SEMANTIC_138](#e_semantic_138-unknown-persona-property)) is not refused again for its value. A name in `${…}` or a constant's value that names nothing is reported here too, with the module path that declares it when one does;
- a type in a persona, team or skill property annotation (`helper: Helperzz`), exactly as in a `type` alias or a workflow `input`;
- a type in a capability shape — an `input { }` / `output { }` field or a `fn` parameter or result field (`Capability "c" field "l" names unknown type "Nope"`). A name that **is** declared but is no field type is [E_SEMANTIC_043](#e_semantic_043-invalid-capability-shape) instead: the fix differs;
- in a PQL query: a table, an alias or a column the schema does not declare (`Unknown column "formal"` — a bare word is a column; quote text).

**Structured data**: the semantic analyzer tags each of these with `details.kind` — `unknown-persona`, `unknown-type`, `unknown-identifier` or `unknown-export` — and `details.name`, the name it could not resolve. The language server forwards them as the LSP diagnostic's `data`, and its quick fix ("Create persona 'X'") reads `kind` and `name`, never the message.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
type Counts = Map<String, Int>   // ⛔ E_TYPE_002: Unknown type: Map

team MyTeam {
  members: [Alice]               // ⛔ E_TYPE_002: Unknown persona: Alice
}
```

**Quick Fix**: Declare the name in this file or check its spelling; for a type, use `String`, `Int`, `Float`, `Bool`, `Array<T>`, a union, an object shape, or a `type` you declared.

---

### E_TYPE_003: Type Not Assignable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A type is given where a parameter does not accept it:

- a property value that does not have the property's declared type — `y: Int = "nope"`, `y: Int = 3.14`, `y: String = 3`, or `y: Int = x` where the sibling `x` is a `Float`. Nothing is converted: an `Int` widens to `Float`, and that is the only widening;
- an argument to a built-in function of a workflow condition — `length` takes a `String` or an `Array`. The runtime evaluates `length` of anything else to `0`, so `length(input.count) > 2` would be a condition that is silently never true;
- a type argument outside the constraint of a generic `type` alias's parameter — `Labelled<Int>` for `type Labelled<T extends String>`;
- a literal compared, with `==` or `!=`, to a value whose type is a set of literals that does not admit it — `when: input.status == "succes"` against `input: { status: "success" | "failure" }`. The comparison never holds (and `!=` always does), so the condition would be decided by the typo. Reported on the literal. It is not `E_TYPE_004`: the property exists, the compared value does not fit its type.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Triage {
  input: { count: Int }
  when: length(input.count) > 2   // ⛔ E_TYPE_003: Argument type 'Int' is not assignable to parameter type 'String | Array<Any>'
  steps: Analyst
}
```

PCL has no variables and no assignment — `let`, `var` and `a = 2` are [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused), and a `const` is never reassigned — so there is no `let a = 1; a = 2` case.

**Quick Fix**: Pass a value of the type the parameter declares; the message names the signature.

---

### E_TYPE_004: Missing Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A member is read on a type that does not declare it:

- a field of a workflow's declared `input`, read in its `when` condition. The runtime reads a missing field as `undefined`, so `when: input.topci == "billing"` against `input: { topic: String }` would skip the workflow on every run. Only a `when` is checked against the declared input: in a step condition, `input` is what the previous step produced;
- a field a persona's `constraints { }` names and the persona does not declare — `foo <= 3`;
- a member read on a persona, which is not a value;
- a member an `enum` does not declare — `Channel.Fax` when `Channel` is `{ Email, Sms }` — reported at the member, with the enum's members listed. Left unresolved it would reach the runtime as a name nothing defines.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Billing {
  input: { topic: String }
  when: input.topci == "billing"   // ⛔ E_TYPE_004: Property 'topci' does not exist on type { topic: String }
  steps: Analyst
}
```

**Quick Fix**: Check the spelling against the fields the message lists, or declare the field on the type.

---

## Semantic Errors

Semantic errors are validation errors detected during semantic analysis (Phase 1.0).

### E_SEMANTIC_001: Duplicate Team Member

**Severity**: Error

**Description**: A team member appears multiple times in the members list — or a team **clause** is written twice: `members`, `primary`, `merge`, `quorum`, `conflict`, `delegate { }`, `weights { }`, `topic` or `timeout`, reported at the second. Every target kept one of the two — the JSON, YAML, TypeScript and Markdown writers the last — while the analyzer read both, so an export of `members: [A]  members: [B]` lost `A`.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Alice { intent: "Developer" }
persona Bob { intent: "Reviewer" }

team MyTeam {
  members: [Alice, Bob, Alice] // Alice appears twice
}

team Split {
  members: [Alice]
  members: [Bob]               // ⛔ Team "Split" declares members twice
}
```

**Rich Error Message**:

```
Duplicate team member 'Alice'

  team.pcl:5:25

   |
5 |   members: [Alice, Bob, Alice]
  |                         ^

Suggestion: Remove the duplicate occurrence of 'Alice' from the members list
```

**Quick Fix**: Remove the duplicate member from the list. For a clause written twice, keep one, with every entry in it.

---

### E_SEMANTIC_002: Invalid Primary Persona

**Severity**: Error

**Description**: The primary persona is not a member of the team.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Alice { intent: "Developer" }
persona Bob { intent: "Reviewer" }
persona Charlie { intent: "Manager" }

team MyTeam {
  members: [Alice, Bob]
  primary: Charlie // Charlie is not in members
}
```

**Rich Error Message**:

```
Primary persona Charlie is not a team member

  team.pcl:7:12

   |
7 |   primary: Charlie
  |            ^

Suggestion: Add 'Charlie' to the members list, or choose from available members: Alice, Bob
```

**Quick Fix**: Either add the persona to the members list or choose a different primary from existing members.

---

### E_SEMANTIC_003: Invalid Quorum

**Severity**: Error

**Description**: The quorum configuration is invalid (exceeds member count or required > total).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona A { intent: "Test" }
persona B { intent: "Test" }

team T {
  members: [A, B]
  quorum: 3/3 // Quorum 3 exceeds member count 2
}
```

**Rich Error Message**:

```
Quorum 3/3 exceeds member count 2

  team.pcl:5:1

  |
5 | team T {
  | ^

Suggestion: Change quorum to at most 2/3, or add more team members
```

**Quick Fix**: Adjust the quorum to not exceed the actual member count, or add more members to the team.

---

### E_SEMANTIC_004: Circular Team Reference

**Severity**: Error

**Description**: A circular dependency was detected in team composition (team-in-team cycles).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
team TeamA {
  members: [TeamB]
}

team TeamB {
  members: [TeamA] // Circular reference: A → B → A
}
```

**Quick Fix**: Restructure team composition to avoid circular dependencies.

---

### E_SEMANTIC_005: Unreachable Code

**Severity**: Warning

**Description**: Code that will never execute due to constant conditions.

**Example**:

```pcl
persona A { intent: "Test" }
persona B { intent: "Test" }

workflow TestWorkflow {
  steps: if (true) then A else B // B is unreachable
}
```

**Rich Error Message**:

```
Unreachable code: else branch will never execute because condition is always true

  workflow.pcl:5:32

  |
5 |   steps: if (true) then A else B
  |                                ^

Suggestion: Remove the else branch or change the condition to a dynamic expression
```

**Quick Fix**: Remove the unreachable code or use a dynamic condition that can evaluate to different values.

---

### E_SEMANTIC_006: Infinite Loop

**Severity**: Warning

**Description**: A loop with a constant condition that will never terminate.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona A { intent: "Test" }

workflow TestWorkflow {
  steps: loop while (true) { A } // Infinite loop
}
```

**Rich Error Message**:

```
Potential infinite loop: while condition is always true

  workflow.pcl:4:10

  |
4 |   steps: loop while (true) { A }
  |          ^

Suggestion: Use a dynamic condition that can become false, or use 'loop N times' for bounded iteration
```

**Quick Fix**: Use a dynamic condition that can change, or replace with a bounded loop.

---

### E_SEMANTIC_007: Type Mismatch (Semantic)

**Severity**: Error

**Description**: Type mismatch detected during semantic analysis (e.g., non-persona in team members).

It is also the code of a persona property the runtime or the registry reads, written with a **type and no value** — `temperature: Float`, `maxTokens: Int`, `version: String`. After a colon a type declares what the property could hold, and the key is read only from a value, so the setting would be dropped in silence. Write `temperature: 0.2`. Any other key written that way is [E_SEMANTIC_021](#e_semantic_021-property-not-applied): nothing reads it.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
type MyType = { value: string }

team T {
  members: [MyType] // MyType is a type, not a persona
}
```

**Quick Fix**: Only use personas and teams as team members.

---

### E_SEMANTIC_008: Too Many Parallel Branches

**Severity**: Warning

**Description**: A workflow has more than 10 parallel branches, which may impact maintainability.

**Example**:

```pcl
persona P1 { intent: "Test" }
// ... P2 through P11 ...

workflow TestWorkflow {
  steps: P1 || P2 || P3 || P4 || P5 || P6 || P7 || P8 || P9 || P10 || P11
}
```

**Rich Error Message**:

```
Too many parallel branches (11). Consider refactoring for maintainability.

  workflow.pcl:5:10

   |
5 |   steps: P1 || P2 || P3 || P4 || P5 || P6 || P7 || P8 || P9 || P10 || P11
   |          ^

Suggestion: Split into smaller sub-workflows or use sequential processing with -> operator
```

**Quick Fix**: Refactor into smaller sub-workflows or use sequential execution where appropriate.

---

### E_SEMANTIC_009: Invalid Conflict Order

**Severity**: Error/Warning

**Description**: The conflict resolution order is incomplete or includes non-members.

**Example (Incomplete)**:

```pcl
persona A { intent: "Test" }
persona B { intent: "Test" }
persona C { intent: "Test" }

team T {
  members: [A, B, C]
  conflict: A > B // C is missing
}
```

**Rich Error Message**:

```
Members not in conflict resolution order: C

  team.pcl:7:3

  |
7 |   conflict: A > B
  |   ^

Suggestion: Add all members to conflict order, e.g.: conflict: A > B > C
```

**Example (Non-member)**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona A { intent: "Test" }
persona B { intent: "Test" }
persona C { intent: "Test" }

team T {
  members: [A, B]
  conflict: A > B > C // C is not a member
}
```

**Rich Error Message**:

```
Conflict resolution order includes non-members: C

  team.pcl:7:3

  |
7 |   conflict: A > B > C
  |   ^

Suggestion: Remove C from conflict order, or add them to the members list
```

**Quick Fix**: Ensure all members are in the conflict order, and all personas in the conflict order are members.

---

### E_SEMANTIC_011: Unbounded Feedback Loop

**Severity**: Error

**Description**: A feedback loop (`<->`) does not declare its maximum number of rounds. Every iterative workflow construct must be bounded so that cost, latency and termination are known before execution. The runtime refuses to execute such a loop and fails the workflow with the same code.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Developer { intent: "Implement changes" }
persona Reviewer { intent: "Review changes" }

workflow Review {
  steps: Developer <-> Reviewer // No bound
}
```

**Rich Error Message**:

```
Unbounded feedback loop: '<->' requires an explicit maximum number of rounds

  review.pcl:5:10

  |
5 |   steps: Developer <-> Reviewer
  |          ^

Suggestion: Declare the bound on the operator, e.g. "A <->(3) B" (3 was the implicit runtime default)
```

**Quick Fix**: Write `Developer <->(3) Reviewer`. A bound of 3 reproduces the behavior of earlier runtime versions, which applied that default silently. See the [bounded feedback loops migration guide](../guides/MIGRATION-BOUNDED-FEEDBACK-LOOPS.md).

---

### E_SEMANTIC_012: Invalid Iteration Bound

**Severity**: Error

**Description**: The bound of a feedback loop (`A <->(N) B`), the count of a counted loop (`loop X times N`) or the `rounds` of a debate (`merge: debate(rounds: N)`, worst case members × N model calls) is not an integer literal between 1 and 100. Larger counts were previously truncated to 100 by the runtime without notice; zero, negative and fractional bounds have no meaningful execution.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Trainer { intent: "Train the model" }
persona Evaluator { intent: "Evaluate the model" }

workflow Tuning {
  steps: Trainer <->(500) Evaluator
}
```

**Rich Error Message**:

```
Invalid iteration bound 500 on '<->': expected an integer between 1 and 100

  tuning.pcl:5:22

  |
5 |   steps: Trainer <->(500) Evaluator
  |                      ^

Suggestion: Use a whole number of rounds between 1 and 100, e.g. "A <->(3) B"
```

**Quick Fix**: Use a whole number between 1 and 100. When more rounds seem necessary, split the work into several workflows or add an explicit review step between batches.

---

### E_SEMANTIC_013: Constraint Violation

**Severity**: Error

**Description**: An expression constraint is contradicted by the literal value the persona declares for the constrained field. The compiler verifies a constraint when the field has a literal value and the constraint compares it with a literal using `==`, `!=`, `<`, `<=`, `>` or `>=`.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Assistant {
  temperature: 1.5
  constraints {
    temperature <= 1.0
  }
}
```

**Rich Error Message**:

```
Constraint 'temperature <= 1' is violated: 'temperature' is declared as 1.5

  assistant.pcl:4:5

  |
4 |     temperature <= 1.0
  |     ^

Suggestion: Change 'temperature' to a value that satisfies the constraint, or relax the constraint
```

**Quick Fix**: Change the declared value, or relax the constraint if the value is intended.

---

### E_SEMANTIC_014: Constraint Not Enforced

**Severity**: Warning

**Description**: A constraint is not enforced by anything. Two cases share the code:

1. An **expression constraint** cannot be verified at compile time, and nothing enforces it at runtime: the runtime does not evaluate expression constraints.
2. A persona that declares a `verify { }` block leaves **textual constraints unbound**. They reach the system prompt as guidance and no verifier decides them; bind one with `"..." -> contract` to make it a control (ADR-005 D7). Reported once per persona. A persona with no `verify` block is not reported: it has no contract to bind to, and the system prompt already presents its constraints as guidance.

For case 1: This happens when the field has no literal value (`max_tokens: 4000 + 4000`), when the bound is not a literal, or when the operator is `matches` or `in`. `matches` is never evaluated by the compiler, so that author-supplied regular expressions cannot stall the compiler or the language server.

**Example**:

```pcl
persona Assistant {
  max_tokens: 4000 + 4000
  constraints {
    max_tokens <= 8000
  }
}
```

**Rich Error Message**:

```
Constraint 'max_tokens <= 8000' cannot be verified at compile time and is not enforced at runtime

  assistant.pcl:4:5

  |
4 |     max_tokens <= 8000
  |     ^

Suggestion: Give 'max_tokens' a literal value and compare it with a literal (==, !=, <, <=, >, >=) so the compiler can verify it, or write the rule as a string constraint if it is guidance for the model
```

**Quick Fix**: Declare a literal value (`max_tokens: 4096`) so the constraint is verified, or enforce the rule where the value is supplied. If the rule is guidance for the model rather than a hard limit, express it as a string constraint.

---

### E_SEMANTIC_015: Contradictory Constraints

**Severity**: Warning

**Description**: The numeric constraints declared on one field leave no admissible value, so the persona can never satisfy all of them.

**Example**:

```pcl
persona Assistant {
  max_tokens: 2000 + 2000
  constraints {
    max_tokens > 100
    max_tokens < 50
  }
}
```

**Rich Error Message**:

```
Contradictory constraints on 'max_tokens': no value satisfies both 'max_tokens > 100' and 'max_tokens < 50'

  assistant.pcl:5:5

  |
5 |     max_tokens < 50
  |     ^

Suggestion: Remove or relax one of the two constraints
```

**Quick Fix**: Remove or relax one of the conflicting constraints.

---

### E_SEMANTIC_016: Unknown or Unused Gate

**Severity**: Error (unknown gate) / Warning (unused or empty gates block)

**Description**: A `gate(...)` step names a gate that the workflow's `gates` block does not declare, or a declared gate is never used by any `gate(...)` step. An unused gate verifies nothing while suggesting that the workflow is verified.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Release {
  gates { tests: "typescript.test" }
  steps: Developer -> gate(tests, lint)
}
```

**Rich Error Message**:

```
Unknown gate 'lint': it is not declared in the workflow's gates block

Suggestion: Declare it, e.g. gates { lint: "typescript.test" }
```

**Quick Fix**: Declare the gate in the `gates` block, or remove the reference. For an unused gate, add a `gate(name)` step or remove the binding.

---

### E_SEMANTIC_017: Duplicate Workflow Member

**Severity**: Error

**Description**: A workflow declares `steps`, `input`, `output`, `timeout`, `retry`, `fallback`, `when`, `gates` or `on_failure` more than once, or a `gates` block binds the same name twice. The runtime refuses such workflows instead of picking one declaration.

**Quick Fix**: Keep a single declaration.

---

### E_SEMANTIC_018: Invalid Verifier Identifier

**Severity**: Error

**Description**: A gate is bound to something that is not a verifier identifier. Identifiers are lowercase segments separated by `.` or `-` (at most 128 characters), for example `typescript.typecheck`. A PCL file never contains a command or a path: the host application registers the verifier that an identifier refers to.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Release {
  gates { tests: "npm test" }
  steps: gate(tests)
}
```

**Quick Fix**: Reference a verifier registered by the host, e.g. `tests: "typescript.test"`, and register its implementation with `VerifierRegistry` (see the [governed execution guide](../guides/GOVERNED-EXECUTION.md)).

---

### E_SEMANTIC_019: Invalid Failure Policy or Runtime Condition

**Severity**: Error

**Description**: A failure policy or a condition evaluated by the runtime is outside what the runtime supports:

| Construct                          | Rule                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `retry: N` / `retry: { count: N }` | `N` is an integer between 0 and 10                                                   |
| `retry.backoff`                    | `constant`, `linear` or `exponential` (`fibonacci` and `random` are not implemented) |
| `retry.delay`, `retry.maxDelay`    | between 0 and 24h; `maxDelay` ≥ `delay`                                              |
| `timeout`                          | between 1ms and 24h — a workflow's whole run, or a team's member attempt             |
| `on_failure: escalate(P, N)`       | `N` is an integer between 1 and 10                                                   |
| `when`                             | may reference `input` only                                                           |
| `if`                               | may reference `input` and `result`                                                   |
| `loop … while` / `until`           | may reference `input`, `result` and `iteration`                                      |
| `loop … for x in e`                | `e` may reference `input` and `result`                                               |

Conditions support literals, comparisons, arithmetic, `!`, `&&`, `||`, member access, parentheses and the functions `length`, `isEmpty`, `isNull` and `isDefined`. The runtime fails a run whose condition uses anything else, instead of treating it as false.

An enum member is a literal there, bare (`Channel.Email`) or by its path (`Review::Channel.Email`, ADR-041 A). A path whose head names nothing visible is this code at the head — the suggestion names the path when a module declares that name — and a path that ends at a persona, a team or anything but an enum is this code at the path: a path in a condition names an enum member.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Nightly {
  when: is_business_hours
  steps: Report
}
```

**Rich Error Message**:

```
'is_business_hours' is not available in a when condition

Suggestion: Only 'input' can be referenced here
```

**Quick Fix**: Express the condition over the values the runtime provides, e.g. `when: !isEmpty(input)`. Decisions that depend on external state belong in the host application.

---

### E_SEMANTIC_020: Invalid Tier

**Severity**: Error

**Description**: A persona's `tier` is not one of `fast`, `balanced` or `deep`. Tiers describe the model class a persona needs; the host application maps each tier to a concrete model.

**Quick Fix**: Use `tier: fast`, `tier: balanced` or `tier: deep`.

---

### E_SEMANTIC_021: Property Not Applied

**Severity**: Warning

**Description**: A persona setting is written in a form the runtime does not apply: `intent` that is not a string literal, `temperature` / `max_tokens` written as something other than a number literal, or `provider` written as something that is not a provider name.

A property **no part of PCL reads** — a custom name, `model`, or `memory` / `share` / `cache` written as a plain value — is no longer a warning: it is refused by [E_SEMANTIC_138](#e_semantic_138-unknown-persona-property), because it reached no target.

`provider:` itself **is** applied — it names the single source a persona runs on. Only a value that is neither an identifier nor a non-empty string warns here, because there is nothing to resolve. See [E_SEMANTIC_056](#e_semantic_056-provider-spelling-conflict).

A **team** property is no longer reported here either: a team has no property, and each one is refused by [E_SEMANTIC_139](#e_semantic_139-unknown-team-property) with the clause that works. A **skill** property other than `description` is [E_SEMANTIC_140](#e_semantic_140-unknown-skill-property).

**Example**:

```pcl
persona Assistant {
  intent: "answer questions"
  temperature: 0.1 + 0.1   // ⚠ applied only as a number literal
}
```

**Quick Fix**: Write `temperature` and `max_tokens` as literals, `intent` as a string, and `provider` as the host's registry key.

It is also the code of the **ARAL manifest report**: a persona written in the `aral.persona.v1` shape is told, once, which sections PCL carries without honouring — and which keys it does apply (ADR-005 D8). See [LANGUAGE.md](LANGUAGE.md#aral-manifest-sections).

---

### E_SEMANTIC_022: Unsupported Loop Control

**Severity**: Error

**Description**: `break` or `continue` appears as a workflow step (`loop (Author -> break) times 3`). A workflow is declarative: a step describes what runs, not how control leaves a loop, and the runtime has no meaning for either keyword. Written as a statement outside a workflow, the same keywords are [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused).

**Quick Fix**: State the exit condition instead: `loop Body until <condition>` stops when the condition holds, `loop Body while <condition>` runs while it holds, and `loop Body times N` runs a fixed number of times.

---

### E_SEMANTIC_023: Duplicate Persona Contract

**Severity**: Error

**Description**: A persona declares two `verify` blocks, two `on_violation` policies, two `on_stream` policies, or two contracts of the same name (ADR-005 D1).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Auditor {
  verify { secrets: "output.no-secrets" }
  verify { shape: "output.json-schema" }
}
```

**Quick Fix**: Declare every contract in a single `verify` block, each with a distinct name, and a single policy of each kind.

---

### E_SEMANTIC_024: Invalid Regeneration Bound

**Severity**: Error

**Description**: `on_violation: regenerate(N)` has no literal bound, or a bound outside `PERSONA_REGENERATE_LIMITS` (1 to 3). A regeneration re-runs the model, multiplying worst-case cost by N + 1, so the bound is what caps it and it is never implicit (ADR-005 D4b).

**Example**:

```pcl
persona Auditor {
  verify { shape: "output.json-schema" }
  on_violation: regenerate      // ⛔ no bound
}
```

**Quick Fix**: Declare the bound, e.g. `regenerate(2)`. The default, `fail`, regenerates nothing.

---

### E_SEMANTIC_025: Unknown Constraint Contract

**Severity**: Error

**Description**: A constraint is bound with `"..." -> name` to a contract the persona's `verify { }` block does not declare — or the persona declares no `verify` block at all. A binding that resolves to nothing is a check that would silently never run (ADR-005 D7).

**Example**:

```pcl
persona Auditor {
  verify { secrets: "output.no-secrets" }
  constraints {
    "cite your sources" -> citations    // ⛔ no contract named 'citations'
  }
}
```

**Rich Error Message**:

```
Constraint is bound to unknown contract 'citations' in persona 'Auditor'
  Bind it to one of: secrets, or drop the arrow to keep the sentence as guidance
```

**Quick Fix**: Bind it to a contract the `verify` block declares, add that contract, or drop the arrow — an unbound sentence is guidance to the model, and the system prompt says so.

---

### E_SEMANTIC_026: Command in a File

**Severity**: Error

**Description**: A `/persona …` or `@…` command appears in a `.pcl` file. Commands drive a live runtime; a file declares and does not act.

**Quick Fix**: Run the command with `pcl repl`, `pcl run`, or `Runtime.execute()`.

---

### E_SEMANTIC_027: Unknown Skill

**Severity**: Error

**Description**: `persona P requires(X)` names a skill that is not declared. A `requires` that resolves to nothing would be a persona composed of nothing, reported as composed (ADR-009 D2).

**Example**:

```pcl
persona Auditor requires(Careful) {   // ⛔ no skill Careful is declared
  intent: "Audit a change"
}
```

**Quick Fix**: Declare `skill Careful { … }`, or remove it from `requires(...)`. A host may also supply the fragment as `RuntimeConfig.skills` (see the [composition guide](../guides/COMPOSITION.md)).

---

### E_SEMANTIC_028: Conflicting Fragments

**Severity**: Error

**Description**: Two composed fragments — or a fragment and the persona itself — bind the same contract name to different verifiers. Resolving it by declaration order would mean one of two checks silently stopped running, so the composition is refused (ADR-009 D5).

**Example**:

```pcl
skill Left  { verify { tone: "output.formal" } }
skill Right { verify { tone: "output.plain" } }

persona Agent requires(Left, Right) {   // ⛔ two verifiers for 'tone'
  intent: "answer"
}
```

**Quick Fix**: Rename one of the contracts, or require only one of the two fragments. Two fragments naming the _same_ verifier agree, and compose to a single check.

---

### E_SEMANTIC_029: Duplicate Delegate

**Severity**: Error

**Description**: A team's `delegate { }` block claims the same subject twice. Subjects are matched case-insensitively, as the runtime matches an incoming topic, so `security` and `Security` are one subject and declaring both would silently drop one.

**Example**:

```pcl
team Review {
  members: [Auditor, Writer]
  delegate {
    security: Auditor
    Security: Writer    // ⛔ same subject
  }
}
```

**Quick Fix**: Keep the entry you meant and remove the other.

---

### E_SEMANTIC_030: Delegate Is Not a Team Member

**Severity**: Error

**Description**: A `delegate { }` entry names a persona the team does not contain. At run time a non-member delegate falls back to the whole team — correct there, since membership can change — but in a file it means a declared delegation that never applies once.

**Example**:

```pcl
team Review {
  members: [Auditor]
  delegate { security: Outsider }   // ⛔ Outsider is not a member
}
```

**Quick Fix**: Add the persona to `members:`, or delegate the subject to one of the team's own members.

---

### E_SEMANTIC_031: Unknown Parent Persona

**Severity**: Error

**Description**: `persona B extends A` names a persona that is not declared in the file or module. The parent is resolved at compile time whatever the declaration order is, so this means the name does not exist — not that it comes later.

**Example**:

```pcl
persona Child extends Ghost {   // ⛔ Ghost is not declared
  intent: "review a design"
}
```

**Quick Fix**: Declare the parent, or remove the `extends` clause. To share a part between personas without a parent, put it in a `skill` and `requires(...)` it.

---

### E_SEMANTIC_032: Inheritance Cycle

**Severity**: Error

**Description**: A persona inherits from itself, directly or through its ancestors. A persona has a single parent, so a cycle is always a mistake rather than a diamond. The same code refuses an interface that extends itself, directly or through other interfaces (`interface A extends B` / `interface B extends A`, ADR-040) — reported at the clause of each interface on the cycle.

**Example**:

```pcl
persona A extends B { intent: "a" }
persona B extends A { intent: "b" }   // ⛔ cycle
```

**Quick Fix**: Break the cycle. If both personas need the same part, make that part a `skill` and have each require it — composition is unordered and cannot cycle.

---

### E_SEMANTIC_033: Unbound Inherited Contract

**Severity**: Error

**Description**: A parent binds a contract name in its own `verify { }` block and the child does not bind it. **A contract is never inherited** (ADR-010 D2): the child states its own, so its governance is readable in its own declaration. The obligation is per **name**, not "declare some contract": a child that replaced its parent's secret check with a length check would otherwise compile, and the weakening would be undetectable.

The verifier is the child's to choose, and a contract bound by a composed fragment satisfies the obligation.

**Example**:

```pcl
persona Base {
  constraints { "never quote a credential" -> secrets }
  verify { secrets: "output.no-secrets" }
}

persona Child extends Base {     // ⛔ does not bind `secrets`
  intent: "summarise an incident"
}
```

**Quick Fix**: Add `verify { secrets: "<verifier.id>" }` to the child — any registered verifier — or stop extending the parent.

---

### E_SEMANTIC_034: Widened Inherited Policy

**Severity**: Error

**Description**: A child permits a tool, or relaxes a privacy policy, that an ancestor refuses. Inheritance narrows a boundary and never widens it: denylists union, allowlists intersect, a forbidden credential exposure stays forbidden. The declaration is **refused** rather than silently intersected, because running a persona with less than its file permits is the silent degradation PCL refuses everywhere.

A child that says nothing about a boundary inherits it, which is the narrowing direction.

**Example**:

```pcl
persona Base {
  tools: { allowlist: ["read"] }
}

persona Child extends Base {
  tools: { allowlist: ["read", "write"] }   // ⛔ `write` is outside the parent's allowlist
}
```

**Quick Fix**: Allow the tool on the parent if the whole family should have it, drop it from the child, or stop extending the parent.

---

### E_SEMANTIC_035: Interface Not Satisfied

**Severity**: Error

**Description**: A persona declares `implements I` and its effective shape — after inheritance and composition — misses a property or a contract name the interface requires, or one an interface `I` extends requires (the message names the interface that asks). An interface **requires** a declaration; it never provides one — what it provides is its `fn` capabilities (ADR-040).

**Example**:

```pcl
interface Auditable {
  intent: String
  verify { secrets }
}

persona Reporter implements Auditable {
  intent: "summarise an incident"   // ⛔ `secrets` is not bound
}
```

**Quick Fix**: Declare the missing property, bind the missing contract, inherit it from a parent, compose a skill that binds it, or drop the interface from the `implements` clause.

---

### E_SEMANTIC_036: Unknown Interface

**Severity**: Error

**Description**: `implements`, or an interface's `extends`, names something that is not a declared interface (ADR-040).

**Example**:

```pcl
persona Reporter implements Ghost {   // ⛔ Ghost is not an interface
  intent: "x"
}
```

**Quick Fix**: Declare `interface Ghost { … }`, or remove it from the `implements` clause.

---

### E_SEMANTIC_037: Providers Mode Conflict

**Severity**: Error

**Description**: A `providers { }` block declares both `route:` and `fuse:`. Routing picks one provider per request; an ensemble calls them all. Declaring both describes no behaviour, so neither is guessed.

**Example**:

```pcl
persona Auditor {
  intent: "review a diff"
  providers {
    route: cost                 // ⛔ one provider answers
    anthropic: 0.5
    openai: 0.5
    fuse: judge(Arbiter)        // ⛔ …and all of them answer
  }
}
```

**Quick Fix**: Keep `route:` for one answer from the best source, or `fuse:` for one answer fused from all of them — not both.

---

### E_SEMANTIC_038: Providers Key Without a Consumer

**Severity**: Error

**Description**: A key in a `providers { }` block that nothing in the declared mode consumes — a weight with no fusion to apply it, a `quorum` with nothing to count, an `order` with no chain to order. Also covers a value outside its vocabulary or bound: an unknown `order` or `route`, a provider named twice, more sources than the bound, `retries` beyond 0–10, a `quorum` outside 0–1.

A weight that weighs nothing reads exactly like a weight that works, so the key is refused rather than ignored.

**Example**:

```pcl
persona Auditor {
  intent: "review a diff"
  providers {
    anthropic: 0.7              // ⛔ weights, and no fusion to apply them
    openai: 0.3
  }
}
```

**Quick Fix**: Weighting is a method of fusion, never of routing — add `fuse: judge(SomePersona)` or `fuse: weighted_vote(option, …)`, or drop the weights. The source count is bounded because an ensemble calls every one of them, so the count is the cost multiplier of every send.

---

### E_SEMANTIC_039: Providers Weights or Vote Do Not Add Up

**Severity**: Error

**Description**: A fusion cannot work with what it was given. Either the weights do not sum to 1 (checked within a floating-point epsilon, so `0.7 + 0.3` is accepted), only some sources are weighted, a weight is zero or negative — or `weighted_vote` has fewer than two options, more than sixteen, or a duplicate.

**Example**:

```pcl
providers { a: 0.7  b: 0.9  fuse: judge(Arbiter) }        // ⛔ sums to 1.6
providers { a: 0.7  b       fuse: judge(Arbiter) }        // ⛔ b has no weight
providers { a: 1.0  fuse: weighted_vote(only) }           // ⛔ nothing to tally
providers { a: 1.0  fuse: weighted_vote(yes, yes) }       // ⛔ one vote, split
```

**Quick Fix**: A weight is a share of the whole, so the shares add up to 1 — otherwise a quorum has no denominator. Weight every provider or none of them. A tally needs at least two distinct options.

---

### E_SEMANTIC_040: Unknown Judge

**Severity**: Error

**Description**: `fuse: judge(P)` names something that is not a declared persona.

A judge is a persona and never a model id, because it produces the text that leaves the persona: a judge without a contract would make the final step of a governed persona ungoverned.

**Example**:

```pcl
providers { a: 1.0  fuse: judge(Nobody) }   // ⛔ Nobody is not a persona
```

**Quick Fix**: Declare the judge as a persona, with its own `intent`, constraints and `verify { }`.

---

### E_SEMANTIC_041: Judge Is an Ensemble

**Severity**: Error

**Description**: `fuse: judge(P)` where `P` is itself an ensemble — including when `P` is only an ensemble by inheritance, since a `providers` block is inherited, and including a persona that names itself as its own judge.

With no arc leaving a judge, the depth of a fusion is exactly two and a cycle is impossible by construction rather than detected. It also makes the cost of a send an exact `N + 1` model calls instead of a bound.

**Example**:

```pcl
persona Arbiter { intent: "j" providers { p: 1.0  fuse: weighted_vote(a, b) } }
persona Auditor { intent: "a" providers { x: 1.0  fuse: judge(Arbiter) } }  // ⛔
```

**Quick Fix**: Judge with a persona that has no fusion of its own, or remove the fusion from the judge. If the judge inherits the block from a parent, override its `providers` block or extend a persona that has none.

---

### E_SEMANTIC_042: Unknown Capability

**Severity**: Error

**Description**: `capabilities: [X]` names something that is not a declared `capability`. The same code refuses an owned key the persona does not inherit — `capabilities: [Searchable::search]` without `implements Searchable`: an interface's `fn` is granted by implementing the interface, never by naming its key (ADR-040). Restating a key the persona does inherit is accepted.

A capability carries a shape, and the host registers what runs. Without the declaration there is no shape to validate the arguments or the result against — so the invocation could not be governed at all.

**Example**:

```pcl
persona Researcher { intent: "x" capabilities: [Ghost] }   // ⛔ nothing declares Ghost
```

**Quick Fix**: Declare it — `capability Ghost { input { … } output { … } }` — and register a handler for it on the host.

---

### E_SEMANTIC_043: Invalid Capability Shape

**Severity**: Error

**Description**: A shape the runtime could not validate against. Raised for:

- a `capability` with no `output` block, or a `fn` with no `-> …`;
- a field declared twice, at the top of a shape or inside a nested object;
- a field whose type is **declared** but has no place in a tool schema, at any depth: a declared non-type such as a persona name (`who: Reviewer`, `meta: { by: Reviewer }`, `Array<Reviewer>`);
- a resource type (`Path<read>`, `Url`, …) inside a nested object or an array, or in a result: the access policy decides an argument by its field name at the top of the input, and one below it would reach the handler undecided;
- inside a nested object, a method, an index signature, a quoted field name or `readonly`;
- in an `input { }` / `output { }` block, a `type` or `enum` alias that resolves outside the vocabulary — through a generic alias (`Box<String>`), to a shape with a field that is not carried, or round a cycle (a recursive shape `type Node = { next?: Node }` included). The message names the alias written. The same alias in a `fn` signature is [E_SEMANTIC_065](#e_semantic_065-fn-signature-not-a-shape): one resolution, the code of the spelling.
- a **workflow `input:`** no value can be checked against (ADR-043 D7) — a run's input is checked whole against its declared type before step 1, so the type must be one the check carries: it names a declaration that is not a type (`input: Reviewer`, `{ by: Reviewer }`). The workflow vocabulary is wider than a tool schema's: scalars, literals, enums, unions, intersections, `T[]` / `Array<T>`, tuples, object types with optional, quoted or readonly fields and an index signature, and `type` aliases — generic and recursive — of those. A name nothing declares is [E_TYPE_002](#e_type_002-unknown-type) instead, and a method in an object type is refused by the parser; neither is reported twice.

Every refusal inside a nested shape names the exact path of the part at fault — `"meta.by"`, `"labels[].color"` — and, for one written inline, points at that part.

A field carries `String`, `Int`, `Float`, `Bool`, a set of literals (`"fast" | "deep"`, `0 | 1`, `true`) offered as a JSON Schema `enum`/`const`, a resource type as an argument, `Array<T>` of a carried type, or a nested object `{ name: T, other?: U }` of carried fields to any depth (ADR-013 D2, amendment A1), optional with `?` — or a `type` / `enum` that resolves to one of those, declared in the file or imported, through any number of aliases, at any depth. A union that mixes literals with an open type (`"auto" | Int`) has no schema and is refused. A shape that is "mostly" checked is a check that silently does not happen, so an approximation is refused instead.

A field naming something **nothing declares**, at any depth, is not this code: it is [E_TYPE_002](#e_type_002-unknown-type).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
type Label = { name: String, color: String }
persona Reviewer { intent: "review" }

capability Tag {
  input {
    label: Label                  // accepted: a nested shape is a field type
    who: Reviewer                 // ⛔ declared, and not a type a tool schema can carry
    meta: { by: Reviewer }        // ⛔ the same, inside a nested shape: "meta.by"
  }
}                                 // ⛔ and no output block to check the result
```

**Quick Fix**: Declare an `output` block. Express each field with a carried type — a scalar, a set of literals, `Array<T>`, a nested object `{ … }`, or a `type` / `enum` resolving to one: `enum Color { Red = "red", Blue = "blue" }` then `color: Color` is accepted. Declare a resource as an argument of its own at the top of the input. A recursive structure has no fixed-depth schema: give the inner level a shape of its own, or move it behind the capability, in the host.

---

### E_SEMANTIC_044: Capability Key Without a Consumer

**Severity**: Error

**Description**: `max_capability_rounds` on a persona that declares no capability and publishes nothing through `share { }`, a bound outside 1–10, or the same capability listed twice.

A bound on a loop that cannot run reads like a setting that acts. Each round is a model call, so the bound is what keeps the worst-case cost of a send readable. `share { publish: [...] }` alone is a consumer: it offers the governed `share_knowledge` tool, invoked in the same bounded loop (ADR-020 D7) — so the bound is accepted, and checked against 1–10. `share { receive: [...] }` alone offers no tool and is not one.

**Example**:

```pcl
persona P { intent: "x" max_capability_rounds: 3 }   // ⛔ bounds nothing
```

**Quick Fix**: Add `capabilities: [...]` or `share { publish: [...] }`, or drop the key. For a bound, use an integer between 1 and 10.

---

### E_SEMANTIC_045: Capability Outside the Tool Policy

**Severity**: Error

**Description**: A persona declares a capability its own tool policy refuses — in its denylist, or outside its allowlist. Checked on the **effective** persona, so an inherited boundary counts: it can only narrow.

Decidable from the file, so it is a compile error rather than a silent non-invocation at run time. A persona that lists a capability it may never use is describing something it cannot do.

**Example**:

```pcl
persona P {
  intent: "x"
  capabilities: [Delete]
  tools: { denylist: ["Delete"] }    // ⛔ declared and forbidden
}
```

**Quick Fix**: Add it to `tools.allowlist`, or drop it from `capabilities`.

---

### E_SEMANTIC_046: Providers Tier Conflict

**Severity**: Error

**Description**: A persona declares both `tier` and a provider choice of its own — either `provider:` or a `providers { }` block. Checked on the **effective** persona, so an inherited `tier` under a declared block (and the reverse) is caught too. The message names the spelling the file actually uses.

`tier` is a host pairing of `{ model, provider? }`: the host maps a tier to a model and, optionally, a provider. `providers { }` chooses the provider itself — a fallback chain, a route or an ensemble. The two disagree about who picks the provider, and when both are present the block wins the provider while the model still came unconditionally from the tier's binding: a route to one vendor could carry another vendor's model id. That was measured with **zero diagnostics** — a `tier: fast` persona routed by `providers { … route: cost }` compiled clean, routed to the cheaper source, and handed it the other vendor's model, which the vendor answered as an unknown model three layers down.

The runtime now refuses to carry a tier model across a block's provider choice regardless, and separately refuses any model id a resolved provider does not own (`ModelNotOwnedError` — see [Which provider, and which model](LANGUAGE.md#which-provider-and-which-model)). But the file itself must not say two contradictory things about where a persona runs: the author says which one they meant, rather than discovering which one the resolution order picked.

**Example**:

```pcl
persona Routed {
  intent: "probe"
  tier: fast                              // ⛔ a host model-and-provider pairing
  providers { anthropic  openai  route: cost }  // ⛔ and a provider choice of its own
}
```

**Quick Fix**: Keep `providers { }` and drop `tier` — each source then uses the model the host configured it with; or keep `tier` and drop the block, mapping the tier with `createRuntime({ tierModels })`.

**See also**: [Persona Tiers and Prompt Caching](LANGUAGE.md#persona-tiers-and-prompt-caching), [Several providers for one persona](LANGUAGE.md#several-providers-for-one-persona).

---

### E_SEMANTIC_047: Router Without a Fallback

**Severity**: Error

**Description**: A `router { }` declares no `fallback:`, so a request matching no rule would reach nobody.

This is what fail-closed means for dispatch. The alternative — a router that returns nothing — pushes the decision back to the host at the one moment the file was supposed to make it, and the failure appears in production on the first unanticipated request. **A router that compiles always names a target.**

Re-checked at load as well: an AST can be built programmatically or loaded without analysis, and a guarantee that lives only in the analyzer is not a guarantee the runtime has.

**Quick Fix**: Add `fallback: <Persona>`, or move the target of the last unconditional rule to it.

---

### E_SEMANTIC_048: Unknown Routing Target

**Severity**: Error

**Description**: A `route:` or `fallback:` names something that is not a declared persona or team.

A router selects **who answers**, never **what they may use**: a capability, a skill, a tool, a provider or a model is not a target. A name that resolves to a **router** gets its own sentence — a router may not route to a router, so depth is exactly one and a cycle is impossible by construction rather than detected (the argument that forbids a judge from being an ensemble, [E_SEMANTIC_041](#e_semantic_041-providers-judge-is-ensemble)).

**Quick Fix**: Declare it, import it, or route to a persona or team of this program.

---

### E_SEMANTIC_049: Malformed Router

**Severity**: Error

**Description**: Four shapes, one code:

| Shape                                | Why it is refused                                                                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules: []`                          | the router always selects its fallback — declare that persona directly                                                                              |
| a rule with no predicate             | it matches every request, which makes every later rule and the fallback unreachable; an unconditional rule is a fallback written in the wrong place |
| a rule with no `route:`              | it names no target                                                                                                                                  |
| `rules` or `fallback` declared twice | the second would silently win                                                                                                                       |

**Quick Fix**: The message names which of the four it is, and the fix.

---

### E_SEMANTIC_050: Unreachable Routing Rule

**Severity**: Error

**Description**: A rule can never fire, because an earlier rule matches every request it matches.

Reachability is decidable here, and so it is decided. Rule _B_ is unreachable when an earlier rule _A_ subsumes it:

- for `topic` and `priority` — single-valued fields, so a list means _any of_ — _A_ does not constrain the field, or _B_'s values are a subset of _A_'s;
- for `tags` — a set, so a list means _all of_ — _A_'s required tags are a subset of _B_'s. **Requiring fewer tags matches more messages.**

**This diagnostic is the whole reason predicates are set memberships and not expressions**: subsumption between two set constraints is decidable, between two expressions it is not.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
router R {
  rules: [
    { tags: ["code"], route: DEV },
    { tags: ["code", "debug"], route: ANALYST }   // ⛔ rule 1 already matched
  ]
  fallback: GENERAL
}
```

**Quick Fix**: Move it before the rule that shadows it, or narrow that rule. The message names both indices.

---

### E_SEMANTIC_051: Unknown Routing Field or Value

**Severity**: Error

**Description**: A rule constrains a field that is not a routing field, or gives one a value outside its vocabulary.

A rule may constrain `topic`, `tags` and `priority` — the fields `MessageMetadata` carries and a caller supplies. `complexity` and `confidence` are **produced by nothing in PCL**, so a predicate reading them would read nothing; `metadata.context` is excluded because it is `Record<string, unknown>`, so a predicate over it could be neither typed nor checked.

The priority vocabulary is `low`, `normal`, `high`, `urgent`.

**Quick Fix**: Constrain a field a request carries, or correct the value.

---

### E_SEMANTIC_052: Duplicate Router Name

**Severity**: Error

**Description**: A router's name is already taken — by another router, a persona or a team. They share one namespace, because a routing target is named the same way whatever it is.

**Quick Fix**: Rename one of them.

---

### E_SEMANTIC_053: Unknown Router in a Step

**Severity**: Error

**Description**: A workflow step `route(R)` names something that is not a declared router. Reported on the name inside the parentheses.

When the name is a persona or a team, a second sentence says so: `"BILLING" is a persona — write it directly as a step; route() takes a router.` Routing to one fixed target is not a dispatch, it is a step.

`route()` with no argument, or with several, is a **parse** error (`E_PARSE_001`) naming the one-router rule: a step has one answer to "who runs here".

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona BILLING { intent: "Answer billing questions" }
workflow Triage {
  steps: route(BILLING)   // ⛔ BILLING is a persona
}
```

**Quick Fix**: Declare the router (`router R { rules: [ … ] fallback: … }`), or write the target directly as a step.

**See also**: [E_SEMANTIC_054](#e_semantic_054-request-block-without-a-consumer), [Routing a workflow step](LANGUAGE.md#routing-a-workflow-step).

---

### E_SEMANTIC_054: Request Block Without a Consumer

**Severity**: Error

**Description**: A workflow's `request { }` block, or one field of it, is read by nothing. A declared default nobody reads looks as if it steered the run, and it does not.

A field is read when a `route(R)` step the workflow reaches — directly, or inside a workflow it composes with `::` — goes through a router whose rules constrain that field. `topic` is also read by a step that reaches a team with a `delegate { }` block, which dispatches on the message topic every step now receives.

Three sentences, one code:

- `Workflow "W" declares request { } but no step routes` — on the block;
- `request { priority: high } is never read: no rule of router "Support" constrains priority` — on the field;
- `Workflow "W" declares an empty request { }: it sets nothing` — on the block.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona BILLING { intent: "Answer billing questions" }
persona GENERAL { intent: "Answer anything else" }
router ByTopic {
  rules: [ { topic: "billing", route: BILLING } ]
  fallback: GENERAL
}
workflow Triage {
  request { topic: "billing", priority: high }   // ⛔ no rule reads priority
  steps: route(ByTopic)
}
```

**Quick Fix**: Add a `route(R)` step that reads it, remove the field, or add the predicate to the router.

**See also**: [E_SEMANTIC_051](#e_semantic_051-unknown-routing-field-or-value) (a bad field name or priority inside `request { }` is reported with the router's code — one vocabulary, one diagnostic).

---

### E_SEMANTIC_055: Router With a Single Reachable Target

**Severity**: Error

**Description**: Every rule of a router and its fallback name the same target, so the router selects a constant whatever the request. Reported on the router header. A table that decides nothing reads as policy to whoever opens it.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona GENERAL { intent: "Answer anything" }
router Constant {   // ⛔ every branch reaches GENERAL
  rules: [ { topic: "billing", route: GENERAL } ]
  fallback: GENERAL
}
```

**Quick Fix**: Route to the persona directly, or give a rule a different target.

---

### E_SEMANTIC_056: Provider Spelling Conflict

**Severity**: Error

**Description**: A persona declares both `provider:` and a `providers { }` block.

PCL has one spelling per arity (ADR-023): `provider:` names the **single** source a persona runs on, `providers { }` declares a chain, a route or an ensemble over **several**. Both at once states where the persona runs twice, and nothing in the file says which wins — so the compiler does not pick one either.

Checked on the **effective** persona, so the conflict is caught when one of the two is inherited.

**Example**:

```pcl
persona Assistant {
  intent: "help"
  provider: anthropic                 // ⛔ one source here
  providers { anthropic  openai }     // ⛔ and several there
}
```

**Quick Fix**: Drop `provider:` and name that source inside the block, or drop the block if one source is what you meant.

**See also**: [E_SEMANTIC_057](#e_semantic_057-providers-single-source), [Choosing the provider](LANGUAGE.md#choosing-the-provider).

---

### E_SEMANTIC_057: Providers Single Source

**Severity**: Warning

**Description**: A `providers { }` block names one source and declares no chain, route or fusion — no `order:`, `retries:`, `route:`, `fuse:`, `quorum:` and no weight.

It behaves exactly as `provider:` does, so it spells a single source in the grammar meant for several. A warning rather than an error: the behaviour is right, only the spelling is the wrong one of the two. A one-source block that carries `retries:` or `order:` is doing something and is left alone.

**Example**:

```pcl
persona Assistant {
  intent: "help"
  providers { anthropic }   // ⚠ says no more than `provider: anthropic`
}
```

**Quick Fix**: Write `provider: anthropic`. Keep the block if you are about to add a second source, or a `retries:` / `order:` key.

**See also**: [E_SEMANTIC_056](#e_semantic_056-provider-spelling-conflict), [Choosing the provider](LANGUAGE.md#choosing-the-provider).

---

### E_SEMANTIC_058: Team Weights Without Consumer

**Severity**: Error

**Description**: `weights { }` and `merge: weighted` do not match — one is declared without the other.

`TeamConfig.weights` had no file spelling at all: it was set by a command and by nothing else. A team that declared `merge: weighted` in a file therefore loaded with an **empty** weight map, every member fell back to the default weight of 1, and `weight x confidence` reduced to `confidence` — so `weighted` silently _was_ `majority`. The reverse, a block with no mode to apply it, is a key whose consumer is absent, which [E_SEMANTIC_038](#e_semantic_038-providers-key-without-consumer) already refuses for providers.

Both directions are errors, because both describe a behaviour the team does not have.

**Example**:

```pcl
team Panel {
  members: [Auditor, Writer]
  merge: weighted            // ⛔ nothing to weigh: this is `majority`
}
```

**Quick Fix**: Add the block — `weights { Auditor: 0.6  Writer: 0.4 }` — or choose the mode that matches what you meant.

**See also**: [E_SEMANTIC_059](#e_semantic_059-team-weight-invalid), [Teams](LANGUAGE.md#teams).

---

### E_SEMANTIC_059: Team Weight Invalid

**Severity**: Error

**Description**: A `weights { }` entry cannot be applied. Four cases:

| Case                              | Why it is refused                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| the persona is not a team member  | nothing would read the weight                                                                       |
| the same member is weighted twice | a member carries one weight; one of the two would silently lose                                     |
| the weight is `0`, or above `1`   | a member at 0 can never win, which is "remove the member" written in a way nothing says out loud    |
| a member is left unweighted       | it keeps the default of **1** and would outweigh every weight below it — the opposite of the intent |

Weights are **not** required to sum to 1, unlike provider fusion weights: no quorum counts a share of team weight, so normalising would be a constraint with no consumer.

**Example**:

```pcl
team Panel {
  members: [Auditor, Writer]
  merge: weighted
  weights { Auditor: 0.6 }   // ⛔ Writer defaults to 1 and outweighs Auditor
}
```

**Quick Fix**: Weight every member, each strictly above 0 and at most 1.

**See also**: [E_SEMANTIC_058](#e_semantic_058-team-weights-without-consumer), [Teams](LANGUAGE.md#teams).

---

### E_SEMANTIC_060: Fn Carries A Body

**Severity**: Error

**Description**: A `fn` has a body. A `fn` declares a capability's **signature** — its parameters are the input shape, its return type the output shape — and the calculation it names lives in the project's implementation folder, in the host's own language (ADR-026 D1). A body in the file would be code in a `.pcl`, which PCL refuses ([E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused)). It used to be worse than refused: the body was discarded, and the TypeScript target emitted an exported function whose body was `throw new Error("Not implemented")`.

The message names the file to create. The statements inside the body are not reported a second time.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
fn analyze(target: String) -> { riskScore: Int } {
  return 7
}
```

**Quick Fix**: Keep the signature, and move the body to `capabilities/analyze.ts` (default export, `async (args, context) => result`), or to `capabilities/analyze.cap.json` for another language (`{ "run": ["python3", "analyze.py"] }`, one JSON request on stdin, one JSON response on stdout).

**See also**: [E_SEMANTIC_061](#e_semantic_061-fn-without-implementation), [Declared capabilities](LANGUAGE.md#declared-capabilities).

---

### E_SEMANTIC_061: Fn Without Implementation

**Severity**: Error

**Description**: A `fn` has no implementation in the project. A `capability` promises that a **host** will register a handler, which the compiler cannot see, so it is checked at load. A `fn` promises a **file in this project**, which the compiler does see — so a signature with nothing behind it is refused at compile time (ADR-026 D5).

The project is the nearest directory holding `pcl.json` or `.pcl/`, looked for from the **file's** directory, not from where the command was typed. The folder is `capabilities/`, or the one `pcl.json` names in `capabilities.dir`. The file is `<name>.ts`, `.js`, `.mjs` or `<name>.cap.json`, matched with exact case. The message lists every path that was looked for.

An interface's `fn` and a persona's `fn` that overrides one it inherits are keyed by their owner and live in its folder (ADR-040): `Searchable::search` is `capabilities/Searchable/search.ts`, `Archivist::search` is `capabilities/Archivist/search.ts`. Declared inside a module, the module's path comes first: `fn lookup` in `module Tools` is `Tools::lookup`, `capabilities/Tools/lookup.ts`, and an interface `Searchable` of `module M` is `capabilities/M/Searchable/search.ts`. When adding `implements` or a parent's `fn` turns an existing `fn` into an override, its file moves: the message says so, and names the old `capabilities/<name>.*` still there, which now implements a different capability.

A file checked outside any project — a `.pcl` from a registry, an HTTP body, an unsaved editor buffer — has nothing implemented, so its `fn` declarations are refused. That is the fail-closed reading: there would be nothing to invoke. `pcl check`, `pcl build`, `pcl run`, `pcl sign`, the REPL, the editor, hot reload and `pcl eval` all ask the same question; `pcl eval` checks that the file exists and never runs it (its capability results are scripted).

**Example**:

```pcl
// ⛔ fails until capabilities/scan.ts (or .js, .mjs, .cap.json) exists
persona SEC {
  intent: "Find vulnerabilities"
  fn scan(url: String, depth: Int?) -> { findings: Array<String> }
}
```

**Quick Fix**: Create one of the listed files. To keep the shape and let the embedding application supply the handler instead, write a `capability` block and pass the handler to `createRuntime({ capabilities })`.

**See also**: [E_SEMANTIC_060](#e_semantic_060-fn-carries-a-body), [E_SEMANTIC_062](#e_semantic_062-fn-capability-collision).

---

### E_SEMANTIC_062: Fn Capability Collision

**Severity**: Error

**Description**: One capability name has two definitions: a `fn` and a `capability` of the same name, two `fn` of one name, or two implementation files for one name (`scan.ts` and `scan.cap.json`). One name carries one signature and one implementation; arbitrating between two would need a precedence rule, and a silent precedence is a decision nobody wrote (ADR-026 D2, D4).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
capability scan {
  input { url: String }
  output { findings: Array<String> }
}
fn scan(url: String) -> { findings: Array<String> }
```

**Quick Fix**: Keep one spelling — `fn` when the implementation lives in the project, `capability` when the host application supplies it — and one implementation file.

**See also**: [E_SEMANTIC_061](#e_semantic_061-fn-without-implementation).

---

### E_SEMANTIC_063: Imperative Construct Refused

**Severity**: Error

**Description**: The file contains a construct the grammar parses and nothing in PCL consumes. Each one used to be parsed, discarded, and followed by `✓ Check passed`. PCL accepts a construct only when its worst-case cost and its observable effect are decided at compile time; these would need the program to run (ADR-025).

| Construct                                                           | Declarative form                                                                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `try`/`catch`, `throw`                                              | `retry { … }`, `fallback: Persona`, `on_failure: fail` / `on_failure: escalate(Persona, N)`                                        |
| `if`, `for`, `while`, `loop { }` as statements; `break`, `continue` | a workflow `when:` or `if <condition> then A else B` step; `A <->(N) B` or `loop A times N`                                        |
| `return`                                                            | a workflow's `output:`; a capability returns from its implementation file                                                          |
| `match` (statement or expression)                                   | a `router`, which picks a persona from the request                                                                                 |
| `a ? b : c`, `if … then … else` as a value                          | the value itself, or a workflow `if` step                                                                                          |
| index access `xs[0]`                                                | member access `input.field`, or `length(…)`, `isEmpty(…)`, `isNull(…)`, `isDefined(…)`                                             |
| anonymous function, arrow function, object method                   | `fn name(arg: Type) -> { field: Type }`, implemented in `capabilities/<name>.ts` (ADR-026)                                         |
| assignment, `++`, `--`                                              | the value, written once where it is used                                                                                           |
| `await`, `yield`                                                    | a capability granted with `capabilities: [name]`, which the runtime invokes                                                        |
| an expression written as a statement (`f(1)` on its own line)       | the value, in the declaration that uses it                                                                                         |
| a call as a workflow step (`steps: A -> Summarize(input)`)          | the persona or team as the step (`A -> B`), a workflow chained with `::`, or a `fn` granted with `capabilities: [name]`            |
| `let`, `var` — a reassignable binding                               | `const Name = …`: PCL names a value fixed at compile time, never one that changes ([Named values](LANGUAGE.md#named-values-const)) |

It is reported wherever the grammar accepts the construct: at the top level, in a block, a module or an `export`, in a persona, team, skill or workflow body, inside any property value, decorator argument, constraint value or enum initializer, and in the three workflow condition positions (`when:`, an `if` step, a `loop … while`/`until`). Only the outermost construct is reported: an `if` whose body holds a `let` is one diagnostic.

What stays accepted in an expression: literals, identifiers, arrays, objects, templates, and the five forms the workflow evaluator applies — binary, call, member, unary (`!`, `-`, `+`) and parenthesized.

A `fn` body is not reported here: it is `E_SEMANTIC_060` (ADR-026). A command is [E_SEMANTIC_026](#e_semantic_026-command-in-a-file).

**Example**:

```pcl
persona Reviewer {
  intent: "Review pull requests"
  tone: strict ? "formal" : "casual"   // ⛔ nothing evaluates the choice
}
```

**Quick Fix**: Write the value (`tone: formal`). If the choice depends on the request, route between two personas with a `router`, or branch with a workflow `if` step.

**See also**: [E_SEMANTIC_064](#e_semantic_064-constant-nothing-reads), [Workflow Declaration](LANGUAGE.md#workflow-declaration), [Routers](LANGUAGE.md#routers).

---

### E_SEMANTIC_064: Constant Nothing Reads

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A `const` no declaration reads (ADR-042, re-meaning the code ADR-025 D2 gave every variable). A file or module constant that is not exported and that nothing in its unit reads; a persona constant that neither the persona nor any persona extending it in the program reads. A constant of an exported persona is never reported — a descendant in another file may read it — and neither is an exported file or module constant. `let` and `var` are no longer reported here: they are [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused), with `const` as the fix. A persona **parameter** nothing reads (ADR-043) is refused the same way: no identity text (`intent`, `tone`, `depth`, `verbosity`, `output_format`) and no bound capability argument of the persona, nor of a persona extending it in the program, reads it — except for an exported persona, whose descendants elsewhere may. A name read where its read is refused — a constant whose own value is refused, a persona constant in a constraint ([E_SEMANTIC_147](#e_semantic_147-persona-constant-out-of-property)), a parameter outside an identity site ([E_SEMANTIC_150](#e_semantic_150-parameter-read-outside-identity)), the other names of a template refused for one of them — is reported once, by that refusal, and not also as unread. A constant read only by another constant nothing reads is still unread.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
const DefaultTone = "formal"   // ⛔ E_SEMANTIC_064: nothing reads it

persona Reviewer {
  intent: "Review pull requests"
  tone: formal
}
```

**Quick Fix**: Read it where the value is used — `intent: DefaultTone`, `${DefaultTone}` in a template — export it, or remove it.

**See also**: [Named values](LANGUAGE.md#named-values-const), [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused).

---

### E_SEMANTIC_065: Fn Signature Not A Shape

**Severity**: Error

**Description**: A `fn` signature cannot become a capability shape. A shape is what a model's tool call is validated against, field by field, so it carries the shape vocabulary — the one an `input { }` / `output { }` block carries, see [E_SEMANTIC_043](#e_semantic_043-invalid-capability-shape) — and nothing else (ADR-026 D1). Refused:

| Written                                             | Why                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `-> Int`, `-> Array<String>`                        | a result is a shape; a field nobody named is a key the host would guess                     |
| a `type` / `enum` alias that resolves outside it    | named by the alias the author wrote, with the path to the part not carried (`"l.thing"`)    |
| `-> { readonly a: T }`                              | `readonly` would change nothing the runtime checks; refused rather than dropped             |
| a generic alias — `Box<String>`, or an alias of one | a schema has no type parameters; the message names the generic alias                        |
| `type A = B` and `type B = A`                       | a schema has fixed depth                                                                    |
| `x` with no type, `x: T = v`, `...xs`, `{ a }`      | a field needs a name and a type; a default means nothing — the model produces the arguments |
| `async`, a modifier                                 | an invocation is asynchronous by construction                                               |

The three alias rows are the same resolution an `input { }` / `output { }` block goes through; there they are reported as `E_SEMANTIC_043`. A nested shape is carried (`fn tagWith(l: { name: String })`, or `l: Label` with `type Label = { … }`). A parameter or result field whose type is declared but not carried, at any depth (a persona name, `{ by: SomePersona }`), is `E_SEMANTIC_043` for both spellings, and one naming nothing declared is [E_TYPE_002](#e_type_002-unknown-type). A `fn` with no return type at all is [E_SEMANTIC_043](#e_semantic_043-invalid-capability-shape), the code a `capability` without `output { }` already gets.

A type parameter (`fn f<T>(…)`) and a decorator on a `fn` are refused on every declaration alike, under [E_SEMANTIC_125](#e_semantic_125-type-parameters-refused) and [E_SEMANTIC_124](#e_semantic_124-decorator-refused) (ADR-039).

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
fn count(text: String) -> Int
```

**Quick Fix**: Return a shape: `fn count(text: String) -> { total: Int }`, or name a `type` that is one: `type Count = { total: Int }` then `-> Count`.

**See also**: [E_SEMANTIC_060](#e_semantic_060-fn-carries-a-body).

---

### E_SEMANTIC_066: Access Ungoverned

**Severity**: Error

**Description**: A resource nobody governs, or a rule that governs nothing (ADR-015 D5). It has two halves, and both are the same defect — a file that reads as governed while the rule applies to nothing:

| Case                                                                                                                                                                                                        | What happens without the error                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A capability the persona grants takes an argument typed `Path`, `Url`, `Host`, `Port`, `Protocol`, `Endpoint`, `Resource<K>` or `Topic`, and the persona's effective `access { }` has no block of that kind | every call is refused at run time — absence is not permission — while nothing in the file says so                                                         |
| An `access { }` block of a kind no capability takes an argument of — neither this persona's nor a descendant's                                                                                              | the rule governs nothing; almost always an argument typed `String` where a resource type was meant, so the author believes a rule applies where it cannot |

A `protocol { }` block is consumed by any `Url` or `Endpoint` argument (it also decides their scheme); a `topic { }` block by a `Topic` argument or a `subject:` contract. An ancestor's block consumed only by a descendant's capabilities is not reported: that is how a family's boundary is written once.

The runtime refuses the first half at load too, for an AST that never went through the analyzer.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
capability ReadFile {
  input { path: String }        // a String is outside resource authorization
  output { text: String }
}
persona Reader {
  intent: "Read the project"
  capabilities: [ReadFile]
  access {
    path { platform: posix  allow read under "/srv/project" }   // governs nothing
  }
}
```

**Quick Fix**: Type the argument that carries the resource — `path: Path<read>` — so the rule applies to it; or add the missing block (`access { url { allow host ".acme.com" } }`) stating what the capability may touch.

**See also**: [Resource authorization](LANGUAGE.md#resource-authorization), [E_SEMANTIC_043](#e_semantic_043-invalid-capability-shape).

---

### E_SEMANTIC_067: Access Unreachable Allow

**Severity**: Error

**Description**: An `allow` rule a `deny` rule of the same block wholly covers. Deny rules are decided first (canonicalise → deny → allow → refuse), so the permission can never fire. Containment is decided by the same relation inheritance narrowing uses; a `deny` restricted to `write` does not cover an `allow read`.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
access {
  path {
    platform: posix
    deny under "/srv"
    allow read under "/srv/project"   // never fires
  }
}
```

**Quick Fix**: Remove the allow rule, or narrow the deny rule (`deny under "/srv/project/.git"`) so the permission means something.

**See also**: [E_SEMANTIC_066](#e_semantic_066-access-ungoverned).

---

### E_SEMANTIC_068: Access Duplicate Rule Name

**Severity**: Error

**Description**: Two access rules of one persona share an `as` name. A rule's name is what a refusal and the `persona:access` audit event report; two rules under one name make both ambiguous. Names are unique per declaring persona — an inherited rule keeps its ancestor's name and is told apart by its origin.

**Quick Fix**: Rename one of the two rules.

---

### E_SEMANTIC_069: Access Pattern Not Linear

**Severity**: Error

**Description**: A `matches` pattern outside the linear subset (ADR-015 D4). `matches` is the one predicate whose cost an attacker could choose, so it is fenced twice: at analysis, a pattern is refused if it carries a **backreference** (`\1`, `\k<…>`), a **lookaround** (`(?=`, `(?!`, `(?<=`, `(?<!`), a **quantifier nested inside a quantifier** (`(a+)+`), a stacked or lazy quantifier, an escape outside the subset (`\b`, `\p`, `\u`, `\x`), a counted repetition above 256, or if it is **not anchored** with `^` and `$`. At run time the accepted pattern is simulated as an automaton, never by a backtracking engine, under a step budget that **refuses** when exhausted.

The message names the construct and offers the `glob` that usually says the same thing.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
path { platform: posix  allow read matches "^/srv/(a+)+$" }
```

**Quick Fix**: Use `glob "/srv/**"` (`*` stays within a segment, `**` crosses segments), or rewrite the pattern without nesting and anchor it.

---

### E_SEMANTIC_070: Access Missing Resolver

**Severity**: Error

**Description**: A rule claims a containment the file cannot decide alone (ADR-015 D6), and names no resolver:

- a `path` **allow** rule that permits writing — `allow write …`, or an allow rule with no mode, which covers writing too. A lexical path cannot see a symbolic link, and writing through one is the escape that matters;
- `deny private_networks`. A host **name** resolving to `10.0.0.5` is a DNS fact no file can see.

A resolver is registered by the host (`RuntimeConfig.resolvers`); it runs after the syntax allowed, its verdict binds, and a throw, a timeout or its absence refuses. A rule naming a resolver the host did not register is refused at load.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
path { platform: posix  allow write under "/srv/out" }
```

**Quick Fix**: `allow write under "/srv/out" resolve_with "fs.realpath-inside-root"` — a resolver PCL ships, with nothing to register (`net.resolves-public` for `deny private_networks`) — or narrow the rule to `allow read`. Where a resolver may come from is [E_SEMANTIC_108](#e_semantic_108-access-resolver-not-found).

---

### E_SEMANTIC_071: Access Missing Vocabulary

**Severity**: Error

**Description**: A `topic { }` block with no `vocabulary [ … ]` (or an empty one), or a `subject:` contract with no topic vocabulary. A topic is a label from a declared list — an unknown label is refused, never read as a new topic — and the vocabulary is the scope a subject verifier decides against and the prompt states.

**Quick Fix**: `topic { vocabulary ["billing", "security"] }`.

---

### E_SEMANTIC_072: Access Widened Rule

**Severity**: Error

**Description**: A child persona widens an access rule it inherits (ADR-015 D8). An inherited boundary only narrows: deny rules union, and every child allow rule must lie inside an allow rule of the ancestor — `under "/srv/project/out"` inside `under "/srv/project"` is accepted, `under "/srv"` is refused. Also refused: allowing a kind the ancestor's access does not govern, dropping the resolver an ancestor rule requires, a different `platform` or `path_case`, a topic vocabulary larger than the ancestor's, and `audit_values: true` under an ancestor that keeps values out of the audit trail. A `matches` rule is accepted only when textually identical to the ancestor's: regex containment is refused rather than approximated. The runtime refuses the same widening at load.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Base {
  intent: "Boundary"
  access { path { platform: posix  allow read under "/srv/project" } }
}
persona Child extends Base {
  intent: "Wider"
  access { path { platform: posix  allow read under "/srv" } }
}
```

**Quick Fix**: Write the child's rule inside the ancestor's, grant it on the ancestor if the whole family should have it, or stop extending it.

---

### E_SEMANTIC_073: Lock Malformed

**Severity**: Error

**Description**: A `lock` that means nothing (ADR-016 D1). A lock is a non-empty reason string, which every refusal and every audit event quotes, or `true`, and it is declared once. Refused: another value (a number, an identifier, a list), an empty or blank reason, `lock` written twice, and `lock: false` on a persona with no locked ancestor — that is the default, written as if it were a setting. A runtime handed an AST that skipped the analyzer reads a lock it cannot understand as **sealed**.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Assistant {
  intent: "Help"
  lock: ""
}
```

**Quick Fix**: `lock: "production seal — frame fixed for the life of the runtime"`, or `lock: true`, once — or remove a `lock: false`.

**See also**: [The lock](LANGUAGE.md#the-lock), [E_SEMANTIC_074](#e_semantic_074-lock-relaxed).

---

### E_SEMANTIC_074: Lock Relaxed

**Severity**: Error

**Description**: A child persona declares `lock: false` under a locked ancestor (ADR-016 D3). The seal is part of the frame, and an inherited boundary only narrows: every descendant of a locked persona is locked, with the ancestor's reason. A child may restate the lock with a reason of its own; it may not lift it. The runtime refuses the same declaration at load.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Base { intent: "Sealed" lock: "production seal" }
persona Child extends Base {
  intent: "Unsealed?"
  lock: false
}
```

**Quick Fix**: Remove `lock: false` — the child is locked either way — or stop extending the locked persona.

**See also**: [E_SEMANTIC_073](#e_semantic_073-lock-malformed).

---

### E_SEMANTIC_100: Access Malformed

**Severity**: Error

**Description**: An `access { }` construct that means nothing (ADR-015 D2–D4): a kind outside `path`, `url`, `host`, `port`, `protocol`, `endpoint`, `resource K`, `topic`; a kind declared twice; a setting in the wrong block (`platform` and `path_case` belong to `path`, `vocabulary` to `topic`) or with an unknown value; a `path` block without its `platform` — required, because a defaulted platform is a wrong decision in half the deployments; a predicate that does not apply to its kind; an operand of the wrong shape, or one that does not canonicalise (`under "relative"`, a CIDR with host bits set, port `0`); a `read`/`write` mode on a non-path rule; a rule with no predicate, or naming one predicate twice; a resolver or verifier id that is not one; a `subject` verified at any stage but `on_request`; two `access` blocks in one persona.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
access {
  path { allow read under "/srv" }   // no platform
}
```

**Quick Fix**: Follow the message — it names the construct and what the block accepts.

**See also**: [Resource authorization](LANGUAGE.md#resource-authorization).

---

### E_SEMANTIC_108: Access Resolver Not Found

**Severity**: Error

**Description**: A `resolve_with "id"` that no source provides (ADR-015 A17). A resolver comes from exactly one of three places:

| Source       | How                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **built-in** | shipped by PCL: `fs.realpath-inside-root`, `net.resolves-public`                                                                                    |
| **project**  | a file in the project's implementation folder: `capabilities/<id>.resolver.ts` (or `.js`, `.mjs`, or `<id>.resolver.cap.json` for another language) |
| **host**     | registered by an embedding application with `createRuntime({ resolvers })`                                                                          |

The analyzer reports it when it knows the project — `pcl check`, `pcl run`, `pcl eval`, the editor — because the CLI registers no host resolver of its own. A library host calling `analyze()` without a project is checked when the persona loads instead, with the same three sources named.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
path { platform: posix  allow write under "/srv/out" resolve_with "fs.inside-root" }   // a typo of a built-in
```

**Quick Fix**: Use a built-in id, create the project file the message names (its default export is `async (request, { signal }) => ({ verdict: "allow" | "deny" })`), or register the id on the host.

**See also**: [E_SEMANTIC_109](#e_semantic_109-access-resolver-collision), [E_SEMANTIC_070](#e_semantic_070-access-missing-resolver).

---

### E_SEMANTIC_109: Access Resolver Collision

**Severity**: Error

**Description**: One resolver id defined by two sources, or by two files of the project (ADR-015 A17). It is refused, never resolved by a precedence: a project must not replace a security resolver PCL ships, and a precedence nobody wrote is a decision nobody made. Reported at compile time where both sides are known — a project file reusing a built-in id, two `<id>.resolver.*` files, a host-declared id the project also implements — and at `createRuntime` for every combination, the host's registrations included.

**Example**: a project file `capabilities/fs.realpath-inside-root.resolver.ts`.

**Quick Fix**: Give your resolver another id (`scope.out-inside`), or remove one of the two files.

**See also**: [E_SEMANTIC_108](#e_semantic_108-access-resolver-not-found).

---

### E_SEMANTIC_075: Hook With a Body

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A lifecycle hook carries a body — `@onActivate { … }`, or `@onError(e) { … }`. A body is code in a `.pcl` file, which the language refuses ([the language boundary](LANGUAGE.md#the-language-boundary)). A hook names the capability it triggers; the computation lives in the project, like a `fn`'s. Reported on the block.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Reviewer {
  intent: "Review"
  @onActivate { notify() }   // ⛔ a body
}
```

**Quick Fix**: Write `@onActivate(notify)`, declare `fn notify(persona: String) -> { sent: Bool }` (or a `capability`), and implement it in `capabilities/notify.ts`.

**See also**: [Lifecycle Hooks](LANGUAGE.md#lifecycle-hooks).

---

### E_SEMANTIC_076: Hook Not Applicable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A hook is declared on an entity where it never fires — `@onStep` on a persona, `@beforeMerge` on a workflow, or `@onActivate`, `@onDeactivate`, `@onSpawn`, `@onDespawn` on a **locked** persona (or a child of one), which is active from its installation and refuses activate, deactivate, spawn and despawn. Each hook fires on the entities listed in [Lifecycle Hooks](LANGUAGE.md#lifecycle-hooks); a hook that never fires would be a declaration that does nothing. Reported on the hook.

**Quick Fix**: Move the hook to an entity it fires on — the message lists them — or remove it.

---

### E_SEMANTIC_077: Invalid Hook Target

**Severity**: Error · **Emitted by**: the semantic analyzer (and the runtime at load, for an unanalysed program)

**Description**: The name inside `@hook(…)` is not a declared `capability` or `fn`, or its input does not declare exactly the payload the hook passes — `@onActivate` on a persona passes `persona: String`, so the capability's input must be `{ persona: String }`, no more and no less, required and of those types. Reported on the name.

**Quick Fix**: Declare the capability with the payload the message names, e.g. `capability seen { input { persona: String } output { ok: Bool } }`.

---

### E_SEMANTIC_078: Hook Outside the Entity's Rights

**Severity**: Error · **Emitted by**: the semantic analyzer (and the runtime at load)

**Description**: A hook names a capability the entity does not have. A hook gains no right: a persona hook may trigger only a capability in the persona's effective `capabilities` (or a `fn` it declares); a team hook, one every member has; a workflow hook, one every persona the workflow can invoke has (steps, team members, router targets, fallback, escalation). Reported on the name.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
capability seen { input { persona: String } output { ok: Bool } }
persona Reviewer {
  intent: "Review"
  @onActivate(seen)   // ⛔ Reviewer does not have `seen`
}
```

**Quick Fix**: Grant the capability to the entity (`capabilities: [seen]`, on every member for a team), or trigger one it has.

---

### E_SEMANTIC_079: Duplicate Hook

**Severity**: Error · **Emitted by**: the semantic analyzer (and the runtime at load)

**Description**: The same hook is declared twice on one entity. One hook of a type per entity keeps the worst case of an event readable from the entity: one capability invocation. Reported on the second.

**Quick Fix**: Keep one, and name a capability that does both.

---

### E_SEMANTIC_080: Custom Merge Without Implementation

**Severity**: Error

**Description**: A team's `merge: custom(Name)` names a strategy this project does not implement exactly once. A merge strategy is computation, so it never lives in the file: it is found by its name exactly as a `fn` is (ADR-028 D3, ADR-026 D4) — `capabilities/Name.ts`, `.js`, `.mjs` or `capabilities/Name.cap.json` in the project the file sits in, or the folder `pcl.json` names in `capabilities.dir`, matched with exact case. Refused:

| Found                                                   | Why                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| no file                                                 | a team whose merge resolves to nothing has no merge at all         |
| two files (`Name.ts` and `Name.cap.json`)               | which one runs is a precedence nobody wrote, so neither is chosen  |
| a file whose real path leaves the implementation folder | the folder would be a door to any path on the machine (ADR-026 D7) |
| the file is checked in no project                       | nothing is implemented — the fail-closed reading, as for a `fn`    |

`pcl check`, `pcl build`, `pcl run`, the REPL, the editor and `pcl eval` all ask the same resolver. `pcl eval` checks that the file exists and never runs it: its merge result is scripted under `capabilities:` like any capability result.

A host that registers its strategies by hand (`createRuntime({ capabilities })`) and runs the analyzer itself passes a `capabilityImplementations` resolver that answers for them.

**Example**:

```pcl
// ⛔ fails until capabilities/Synthesize.ts (or .js, .mjs, .cap.json) exists
persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
team Panel {
  members: [Analyst, Critic]
  merge: custom(Synthesize)
}
```

**Quick Fix**: Create one of the listed files. Its default export is called with `{ team, strategy, responses, absent }` and returns `{ content, attribution }` — see [Custom merge](LANGUAGE.md#custom-merge-strategies).

**See also**: [E_SEMANTIC_081](#e_semantic_081-merge-not-applicable), [E_SEMANTIC_061](#e_semantic_061-fn-without-implementation).

---

### E_SEMANTIC_081: Merge Not Applicable

**Severity**: Error

**Description**: A merge declaration, or a merge setting, that nothing can apply as written (ADR-028 D2, D7, D12):

| Written                                                | Why                                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merge: custom`, `custom()`                            | names no strategy                                                                                                                                                                 |
| `custom(A, B)`                                         | a strategy takes no arguments in the file: what it computes lives in the project                                                                                                  |
| `custom("Name")`, `custom(a.b)`                        | a strategy is named by an identifier, which is the only thing ever turned into a file name                                                                                        |
| `custom(Search)` where `Search` is a `capability`/`fn` | one name carries one role: a capability is offered to a model with its shape, a strategy is called by the team with the answers                                                   |
| `merge(custom(Name))` as a workflow step               | a workflow `merge(…)` step applies a built-in rule to the outputs before it (E_SEMANTIC_102 lists which); a custom strategy is a team's — declare the team and use it as the step |
| `merge: { mode: debate, … }`                           | the configuration block was never read: the team merged by `primary` whatever it said, and `{ mode: bogus }` compiled clean                                                       |
| `merge: vote(rounds: 3)`, `vote(consensus: 0.7)`       | only `debate` revises in rounds and computes an agreement; write `merge: debate(rounds: N, consensus: x)`, or `quorum: 2/3`                                                       |
| `merge: debate(consensus: 0.7)` with no `rounds`       | a debate's bound is declared, so its worst case — members × rounds — can be read                                                                                                  |
| any other argument, a positional one, or `debate()`    | only `debate` reads arguments, and only `rounds` and `consensus`; `topic`, `timeout` and `weights` are team settings                                                              |
| `merge(debate(rounds: 2))` as a workflow step          | a step merges outputs that already exist and cannot ask its branches again; declare the debating team and use it as the step                                                      |
| `topic: "…"` on a team that does not `merge: debate`   | only `debate` reads a topic: on any other mode it would be carried and never read                                                                                                 |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
team Panel {
  members: [Analyst, Critic]
  merge: { mode: debate, timeout: 30s }
}
```

**Quick Fix**: `merge: custom(Synthesize)` with one name; `merge: debate` for a built-in mode. Each setting the block or the arguments tried to carry has its own spelling in the team body: `weights { A: 0.6  B: 0.4 }` (with `merge: weighted`), `topic: "the release plan"` (with `merge: debate`), `timeout: 45s` (each member attempt, and a custom strategy).

The workflow `merge(…)` step's own refusals — no block before it, a mode a step cannot apply — are [E_SEMANTIC_101](#e_semantic_101-merge-step-without-a-block) and its neighbour, not this code.

**See also**: [E_SEMANTIC_080](#e_semantic_080-custom-merge-without-implementation).

---

### E_SEMANTIC_082: Memory Not Applicable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona's `memory { }` declares something PCL cannot apply (ADR-020). The one reading, `readSessionSettings` (`src/compose/session-settings.ts`), is shared by the analyzer, the runtime and the four targets, so a shape it refuses here never reaches any of them:

| Written                                                                                         | Why                                                                                                                                           |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory { }` twice on one persona                                                               | a second block would silently replace the first                                                                                               |
| `see: other` (not `own` or `session`)                                                           | `see` is `own` (default) or `session`                                                                                                         |
| `exclude: []`, or `exclude` with no `see: session`                                              | `exclude` only narrows a `session` view; an `own` view holds no other persona's entries                                                       |
| `dedupe: other`, `dedupe: similar(t)` with `t` outside `(0, 1]`                                 | `dedupe` is `exact` or `similar(t)`, `t` above 0 and at most 1                                                                                |
| `prioritize: other`, `prioritize: keywords()` or with an empty string                           | `prioritize` is `keywords("…")` (one or more non-empty strings) or `recency`                                                                  |
| `compress: other`, or `compress: summary(…)` with `at` outside `(0, 1]` or `keep` outside 1–100 | `compress` is `summary(at: x, keep: n)` within those bounds                                                                                   |
| `threads: other`                                                                                | `threads` is `topic`                                                                                                                          |
| `store: other`, `store: disk()` with no `retain`, or `retain` outside 1 minute – 3650 days      | `store` is `disk(retain: d[, plaintext])`; a declaration with no retention would keep data PCL can never be told to erase (GDPR art. 5(1)(e)) |
| any other key                                                                                   | `memory` reads only `see`, `exclude`, `dedupe`, `prioritize`, `compress`, `threads` and `store`                                               |
| a child's `memory { }` widens what its parent sees                                              | a child sees and shares at most what its parent does (ADR-010 D5) — reported on the child, naming the parent                                  |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Analyst {
  intent: "analyse"
  memory {
    see: everything   // ⛔ E_SEMANTIC_082: memory "see" is own or session
  }
}
```

**Quick Fix**: Write `see: own` or `see: session`; see the table above for each other key's accepted shape.

**See also**: [E_SEMANTIC_085](#e_semantic_085-nondeterministic-memory-layer), [E_SEMANTIC_086](#e_semantic_086-plaintext-memory-store).

---

### E_SEMANTIC_083: Share Not Applicable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona's `share { }` declares something PCL cannot apply (ADR-020 D7). Sharing is a declared, two-sided, topic-scoped channel: a persona neither publishes nor receives unless it says so.

| Written                                                                                   | Why                                                                                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share { }` twice on one persona                                                          | a second block would silently replace the first                                                                                                   |
| `publish:` or `receive:` with no topics, or a topic that is not `[A-Za-z_][A-Za-z0-9_-]*` | each is a list of topic names                                                                                                                     |
| the same topic named twice in one `publish:` or `receive:`                                | list each topic once                                                                                                                              |
| `limit:` outside 1–50                                                                     | `limit` is an integer from 1 to 50                                                                                                                |
| `limit:` declared with no `receive:`                                                      | `limit` bounds what is received; it means nothing without `receive`                                                                               |
| `retain:` outside 1 minute – 3650 days                                                    | retention is a duration in that range                                                                                                             |
| any other key                                                                             | `share` reads only `publish`, `receive`, `limit` and `retain`                                                                                     |
| `share { }` with no `publish:` and no `receive:`                                          | sharing is opt-in on both sides; an empty block does neither                                                                                      |
| a child's `share { }` widens what its parent publishes or receives                        | a child shares at most what its parent does (ADR-010 D5) — reported on the child, naming the parent                                               |
| a capability named `share_knowledge` alongside `share { publish: [...] }`                 | `share_knowledge` is the governed tool `share { publish }` offers the model; a persona may not also declare it as its own capability (ADR-020 D7) |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Analyst {
  intent: "analyse"
  share {
    limit: 5   // ⛔ E_SEMANTIC_083: "limit" bounds what is received, and this persona receives nothing
  }
}
```

**Quick Fix**: Declare `publish: [topic]` and/or `receive: [topic]`; drop `limit` if `receive` is absent.

**See also**: [E_SEMANTIC_082](#e_semantic_082-memory-not-applicable).

---

### E_SEMANTIC_084: Cache Not Applicable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona's `cache:` declares something PCL cannot apply (ADR-020 D9, D15). A cache replays **exact** requests only — similarity-based replay was removed by that decision.

| Written                                                                                    | Why                                                                      |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `cache: similar(...)`                                                                      | a cache replays exact requests only: similarity was removed (ADR-020 D9) |
| `cache:` anything other than `exact(ttl: d)`                                               | `cache` is `exact(ttl: d)`                                               |
| `exact(...)` with no `ttl`, more than one argument, or a `ttl` outside 1 second – 24 hours | `exact(…)` takes exactly one `ttl`, a duration from 1s to 24h            |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Analyst {
  intent: "analyse"
  cache: similar(threshold: 0.9)   // ⛔ E_SEMANTIC_084
}
```

**Quick Fix**: `cache: exact(ttl: 10m)` — a similar request is a different request.

---

### E_SEMANTIC_085: Nondeterministic Memory Layer

**Severity**: Warning · **Emitted by**: the semantic analyzer

**Description**: A declared `memory { }` layer makes two runs of the same file produce different context, even though the model call itself is otherwise reproducible (ADR-020). Three layers carry this cost, each reported where it is declared:

| Layer                         | Why it is nondeterministic                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `dedupe: similar(t)`          | drops messages by word-pair similarity: two answers that differ in a way the measure does not see are treated as one              |
| `prioritize: recency`         | ranks messages by the wall clock: two runs of the same file can keep different messages                                           |
| `compress: summary(at, keep)` | replaces older messages by a summary PCL fabricates from their counts — marked as fabricated in the prompt, but text nobody wrote |

**Quick Fix**: `dedupe: exact` instead of `similar`; `prioritize: keywords("…")` instead of `recency`; raise the context window instead of `compress`. Or keep the layer, knowingly — it is a warning, not a refusal.

---

### E_SEMANTIC_086: Plaintext Memory Store

**Severity**: Warning · **Emitted by**: the semantic analyzer

**Description**: `memory { store: disk(retain: d, plaintext) }` keeps this persona's judgements on disk unencrypted.

**Quick Fix**: Drop `plaintext` and set `PCL_MEMORY_KEY` (32 bytes, base64) — the store is then encrypted with AES-256-GCM.

---

### E_SEMANTIC_087: Audit Declaration Malformed

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load

**Description**: The ARAL section `audit: { auditability: { … } }` decides what the [sealed audit log](../guides/AUDIT-LOG.md) journals for a persona (ADR-029), so a shape PCL cannot apply is refused rather than read as "no audit":

| Written                                       | Why                                                              |
| --------------------------------------------- | ---------------------------------------------------------------- |
| `auditability: "full"`                        | the section is an object                                         |
| `auditability: { record_tool_calls: true }`   | no `audit_level`: nothing says what to journal                   |
| `audit_level: "verbose"`, `audit_level: full` | the level is one of the strings `"none"`, `"standard"`, `"full"` |
| `record_tool_calls: "true"`                   | a boolean, not a string                                          |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Reviewer {
  intent: "review"
  audit: { auditability: { audit_level: "verbose" } }
}
```

**Quick Fix**: `audit: { auditability: { audit_level: "standard" } }` journals the governance events; `"full"` every event, model calls included; `"none"` asks for nothing.

---

### E_SEMANTIC_088: Audit Declaration Contradicts Itself

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load

**Description**: `audit_level: "none"` with `record_tool_calls: true` asks for tool calls in a log the persona otherwise asks nothing of (ADR-029 D6).

**Quick Fix**: write `audit_level: "standard"` to journal the tool calls, or drop `record_tool_calls`.

---

### E_SEMANTIC_089: Audit Relaxed by a Child

**Severity**: Error · **Emitted by**: the semantic analyzer, the runtime at load, and code generation

**Description**: An audit only tightens down an inheritance chain (ADR-029 D6, the rule ADR-010 D5 gives every boundary): a child that declares a lower `audit_level` than an ancestor, or turns `record_tool_calls` off where the ancestor journals tool calls, is refused. A child that declares nothing inherits the ancestor's audit; a child may raise it.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Base { intent: "x" audit: { auditability: { audit_level: "full" } } }
persona Child extends Base {
  intent: "y"
  audit: { auditability: { audit_level: "standard" } }
}
```

**Quick Fix**: remove the child's `audit` section to inherit the ancestor's, declare at least the ancestor's level, or stop extending it.

---

### E_SEMANTIC_090: Risk Declaration Malformed

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A `risk:` member on a persona, team or workflow means nothing as written (ADR-030):

| Written                                                                                            | Why                                                                                                         |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `risk:` declared twice on one entity                                                               | one level per entity: keep the higher one                                                                   |
| a spelling in neither vocabulary (not `low`, `medium`, `high`, `critical`, `minimal` or `limited`) | not a risk level — write one of the six, where `minimal` means `low` and `limited` means `medium`           |
| `because: ""`                                                                                      | an empty reason tells a reader of the audit nothing                                                         |
| `autonomous: ""`, `autonomous` with a non-string, or `autonomous` declared twice                   | `autonomous` is a reason string, written once: `autonomous: "why no human approves what this persona does"` |
| `autonomous` declared where the effective level is below `high`                                    | `autonomous` waives what `risk: high` or `critical` requires; a lower level requires nothing to waive       |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Analyst {
  intent: "analyse"
  risk: severe   // ⛔ E_SEMANTIC_090: "severe" is not a risk level
}
```

**Quick Fix**: Write one of `low`, `medium`, `high`, `critical` (or the EU AI Act echoes `minimal`, `limited`, `high`) — see [Risk](LANGUAGE.md#risk).

**See also**: [E_SEMANTIC_093](#e_semantic_093-risk-prohibited).

---

### E_SEMANTIC_091: Risk Requirement Unmet

**Severity**: Error, or Warning on an `autonomous` persona · **Emitted by**: the semantic analyzer

**Description**: A persona's declared level requires controls it does not have (ADR-030 D23): `risk: high` requires `because`, an audit configured on the runtime, and approval of every capability that can write to a governed resource and is not already gated by an `access { }` rule under `approval { }`; `risk: critical` requires those plus `lock`, a `verify { }` contract and a signature. A team or workflow at `high` or above requires `because` alone — its members' own requirements are checked on the members.

A persona that also declares `autonomous: "…"` does not refuse: it is reported as a **warning**, naming what it runs without, because the waiver only takes effect where the host passes `allowAutonomous` and the audit records each waiver. With both keys turned, no human is asked for the approvals the persona declares in `approval { }` (its own or inherited) either: each one is recorded as `approval:bypassed` on the audit log before its effect, and refused if that record cannot be written. A workflow `approval(...)` step belongs to no persona and always asks a human.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Deployer {
  intent: "deploy"
  risk: high   // ⛔ E_SEMANTIC_091: lacks because, audit, approval
  capabilities: [Deploy]
}
```

**Quick Fix**: Add what is missing — `risk: high because "…"`, configure an audit log (`createRuntime({ audit })`), and `approval { capability Deploy within 15m role("release-manager") }` — or lower the level if it overstates what the persona does.

**See also**: [E_SEMANTIC_094](#e_semantic_094-approval-malformed), [E_SEMANTIC_117](#e_semantic_117-approval-with-no-timeout).

---

### E_SEMANTIC_092: Risk Below Composed

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A team or workflow declares a level below the highest level of what it composes (ADR-030): a team's at least that of its riskiest declared member, a workflow's at least that of what it invokes, and a child persona's at least its parent's. A composite is never quieter than its loudest part.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Analyst { intent: "analyse" risk: low }
persona Deployer { intent: "deploy" risk: high because "writes to prod" }
team Panel {
  members: [Analyst, Deployer]
  risk: low   // ⛔ E_SEMANTIC_092: below Deployer (high)
}
```

**Quick Fix**: Declare at least the composed level, or remove `risk:` to let it compose.

**See also**: [E_SEMANTIC_091](#e_semantic_091-risk-requirement-unmet).

---

### E_SEMANTIC_093: Risk Prohibited

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: `risk: unacceptable` names a prohibited practice under the EU AI Act (article 5), not a risk level. The spelling is recognized and refused by name, rather than falling through to the generic "not a risk level" message of [E_SEMANTIC_090](#e_semantic_090-risk-declaration-malformed): a file cannot declare a practice that may not be run at all.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Scorer {
  intent: "score people"
  risk: unacceptable   // ⛔ E_SEMANTIC_093
}
```

**Quick Fix**: Remove the entity, or classify what it actually does with `low`, `medium`, `high` or `critical` — PCL does not adjudicate whether the practice is lawful, only that the word is not a level.

**See also**: [E_SEMANTIC_090](#e_semantic_090-risk-declaration-malformed).

---

### E_SEMANTIC_094: Approval Malformed

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis — on the persona or on any ancestor whose block it inherits

**Description**: An `approval { }` block, or one of its entries, means nothing as written (ADR-031):

| Written                                                                                                         | Why                                                                |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `approval { }` declared twice                                                                                   | write every entry in one block                                     |
| a target that is not `capability <Name>`, `rule <name>` or `handover gaining`                                   | approval gates only those three                                    |
| `handover` with a condition other than `gaining`                                                                | the one handover approval can gate is a handover that gains rights |
| the same `capability`/`rule`/`handover` entry declared twice                                                    | keep one entry per action                                          |
| `within`/`default within` with no unit, or outside 1 second – 24 hours                                          | a duration in that range                                           |
| `role("…")` that is not lowercase letters, digits, `.`, `_`, `-`, starting with a letter, at most 64 characters | a role is a function name in that shape                            |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Deployer {
  intent: "deploy"
  capabilities: [Deploy]
  approval {
    capability Deploy within 999d   // ⛔ E_SEMANTIC_094: outside 1s…24h
  }
}
```

**Quick Fix**: Write a duration between 1s and 24h; see the table above for each other shape.

**See also**: [E_SEMANTIC_095](#e_semantic_095-approval-unknown-target), [E_SEMANTIC_118](#e_semantic_118-approval-role-names-a-person).

---

### E_SEMANTIC_095: Approval Unknown Target

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An `approval { }` entry names a `capability` the persona does not (effectively) grant, or a `rule` that is not the name of an `allow` rule declared in `access { }` with `as <name>`. The entry is checked against the persona's **effective** policy — inherited capabilities and rules count.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Deployer {
  intent: "deploy"
  approval {
    capability Deploy within 15m role("release-manager")   // ⛔ E_SEMANTIC_095: not granted
  }
}
```

**Quick Fix**: Grant the capability (`capabilities: [Deploy]`), or name the rule with `as <name>` in `access { }`; otherwise remove the entry.

---

### E_SEMANTIC_096: Approval Relaxed

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A child persona's `approval { }` relaxes what an ancestor declared (ADR-010 D5, ADR-031, ADR-038 G8): it waits **longer** than the ancestor's `within` for the same capability/rule/handover, names a **different role** to decide it, or names a decider **no stricter** than the ancestor's. Deciders are ordered `agent(…)` → `requester` → `role("…")`: a child may move up that order (an agent's entry restated with `requester` or a role is stricter), never down or sideways — a role replaced by `requester` or `agent(…)`, `requester` replaced by an agent, or one agent replaced by another, is refused. An inherited approval only narrows.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Base {
  intent: "base"
  capabilities: [Deploy]
  approval { default within 15m capability Deploy role("release-manager") }
}
persona Child extends Base {
  intent: "child"
  approval { default within 15m capability Deploy agent(Reviewer) }   // ⛔ E_SEMANTIC_096: weaker decider
}
```

**Quick Fix**: Restate the entry with a `within` no longer than the ancestor's and the same decider or a stricter kind, or remove the entry to inherit it unchanged.

**See also**: [E_SEMANTIC_094](#e_semantic_094-approval-malformed).

---

### E_SEMANTIC_097: Approval Step Malformed

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: A workflow `approval("reason", within, role("…"))` step means nothing as written:

| Written                                               | Why                                                                                                                                |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `reason` is empty or whitespace                       | a human reads the reason before deciding                                                                                           |
| `within` with no unit, or outside 1 second – 24 hours | a duration in that range                                                                                                           |
| `role("…")` malformed (not the function-name shape)   | a role is a function name — see [E_SEMANTIC_118](#e_semantic_118-approval-role-names-a-person) when it looks like a person instead |

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Release {
  steps: [approval("", 30m, role("release-manager"))]   // ⛔ E_SEMANTIC_097: empty reason
}
```

**Quick Fix**: `approval("release to production", 30m, role("release-manager"))`.

**See also**: [E_SEMANTIC_117](#e_semantic_117-approval-with-no-timeout), [E_SEMANTIC_119](#e_semantic_119-approval-with-no-decider).

---

### E_SEMANTIC_101: Merge Step Without a Block

**Severity**: Error

**Description**: A workflow `merge(mode)` step has no parallel (`A || B`) or accumulate (`A >>> B`) block right before it in a sequence, so there is nothing to merge. Reported on the step. A merge step merges the outputs of the block written just before it; it used to be a silent pass-through, so a misplaced one returned its input unchanged.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona A { intent: "draft" }
workflow W {
  steps: A -> merge(consensus)   // ⛔ one output, nothing to merge
}
```

**Quick Fix**: Write it right after the block whose outputs it merges, e.g. `(A || B) -> merge(consensus)`.

**See also**: [E_SEMANTIC_102](#e_semantic_102-merge-step-mode-not-applicable).

---

### E_SEMANTIC_102: Merge Step Mode Not Applicable

**Severity**: Error

**Description**: A workflow `merge(mode)` step names a mode it cannot apply to step outputs, or carries team options. A step merges with the same rule a team uses, and only the modes whose rule reads the answers alone apply: `consensus`, `append`, `compare`, `vote`, `random`.

| Mode                           | Why a step cannot apply it                                          |
| ------------------------------ | ------------------------------------------------------------------- |
| `primary`                      | it keeps the primary member's answer; a parallel block has none     |
| `majority`                     | it keeps the most confident answer; a step output has no confidence |
| `weighted`                     | it weighs members; a step output has no weight                      |
| `dissent`                      | it needs a declared conflict order to choose the lead answer        |
| `roundrobin`                   | it rotates by request count, which a step does not have             |
| `chain`                        | a chain is sequential — write `A -> B`                              |
| `debate`                       | a debate is rounds of exchange — write `A <->(N) B`                 |
| `merge({ mode: …, topic: … })` | weights, a topic and a timeout are a team's                         |

Each used to be accepted and to do nothing. `merge(custom(Name))` as a step is [E_SEMANTIC_081](#e_semantic_081-merge-not-applicable): a custom strategy belongs to a team.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona A { intent: "draft" }
persona B { intent: "review" }
workflow W {
  steps: (A || B) -> merge(primary)   // ⛔ a parallel block has no primary
}
```

**Quick Fix**: Use one of the five step modes, or declare a team with that merge and use the team as the step.

**See also**: [E_SEMANTIC_101](#e_semantic_101-merge-step-without-a-block), [Workflow Declaration](LANGUAGE.md#workflow-declaration).

---

### E_SEMANTIC_103: Wrong Number of Arguments

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A list is given the wrong number of arguments:

- the type arguments of a generic `type` alias — `Box` or `Box<String, Int>` for `type Box<T>`; parameters with a default may be omitted from the end, so the message states a range;
- type arguments on a type that has no parameters — `String<Int>`;
- `Array` with other than one element type;
- a type parameter without a default after one with a default (`type P<A = String, B>`): no reference could supply `B` while omitting `A`, so the default could never apply;
- the arguments of a built-in function in a workflow condition — `length(a, b)`. The runtime reads the arguments it knows and drops the others, so the extra one would be ignored in silence.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
type Box<T> = { value: T }
type Pair = Box<String, Int>   // ⛔ E_SEMANTIC_103: 'Box' takes 1 type argument, got 2
```

**Quick Fix**: Pass exactly the arguments the declaration names; the suggestion spells the expected form (`Write Box<T>`).

---

### E_SEMANTIC_104: Duplicate Declaration

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona declares one property twice — under one spelling (`tone` twice), or under both spellings of a setting that has two (`max_tokens` and `maxTokens`, `output_format` and `outputFormat`, `max_capability_rounds` and `maxCapabilityRounds`); reported at the second name. It compiled silently, and which of the two values won depended on who read the file: the runtime kept the last, a document export kept the snake_case one and dropped the other. A **skill** member written twice — `description`, `instructions`, `items`, `category`, `tools`, `dependencies`, `examples` or `verify { }` (not `constraints { }`, which every reader composes) — is refused the same way: two `instructions:` reached the compiled prompt twice and the executed one once, and two `items:` or `verify { }` kept one in every export and both at run time. Two declarations — persona, team, workflow, `type`, interface, enum or skill — share one name in one scope, or a generic `type` alias lists the same type parameter twice, or a union lists the same literal twice (`"a" | "b" | "a"`, reported at the second). An `enum` is held to the same rule as the union it denotes: a member named twice (`enum C { A, B, A }`, at the second name), and two members of one value (`enum C { A, B = "A" }`, `enum L { Low = 1, High = 1 }`, at the second value) — `C.B` would be `C.A` under another name, and a condition comparing with one would hold for the other. The second is not collected: every reference to the name would otherwise be ambiguous — and a repeated literal is almost always a value the author meant to be a different one, which folding it away would hide. A **module** is held to the rule too (ADR-041 D5): a module declared twice in one scope is refused — it is not reopened, since its members and exports would be scattered and the runtime kept one copy in silence — and so is a module sharing its name with another declaration of its scope, which would make the head of a path, and an ADR-040 key `Name::tool`, mean either. Reported at the second name. An inner declaration may still reuse an outer name: it shadows it inside its module, and the two run under different keys. A **constant** (ADR-042 D2) shares the names of its scope: two `const Company` in one scope, or a `const Critic` beside a `persona Critic`, so that a path head and a name in `${…}` are never ambiguous; a persona declaring one constant twice is refused at the second name. A **parameter** (ADR-043 D2) shares a persona's constant names: a `param` and a `const` of one name, a parameter declared twice, and a descendant that redeclares an inherited parameter or constant as a `param` — a descendant narrows a choice with `const name = E.Member`, and never reopens or invents one.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Writer { intent: "Draft" }
persona Writer { intent: "Edit" }   // ⛔ E_SEMANTIC_104: Duplicate declaration: Writer

persona Review { intent: "Review" }
module Review { }                   // ⛔ E_SEMANTIC_104: module Review shares its name with persona Review
```

**Quick Fix**: Rename one of the two declarations. For a module declared twice, merge the two bodies into one.

---

### E_SEMANTIC_105: Unknown Workflow Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A workflow declares a property nothing reads. Reported on the property name. A workflow property is one of the names a consumer reads: the registry metadata `pcl registry create` publishes — `version`, `description`, `author`, `authorEmail`, `organization`, `license`, `slug` — and `metadata { … }`, the free-form bag the JSON and YAML export carries and reads back. Anything else used to compile clean and do nothing, including `name` (the declaration's identifier is its name) and a structural member written with the wrong punctuation (`request: "billing"` for `request { topic: "billing" }`). The message lists the accepted names and suggests the nearest one.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona A { intent: "draft" }
workflow Release {
  licence: "MIT"   // ⛔ did you mean "license"?
  steps: A
}
```

**Quick Fix**: Use one of the accepted names, put free-form data in `metadata { … }`, or write the structural member it was meant to be (`steps`, `input`, `output`, `timeout`, `retry`, `fallback`, `when`, `gates`, `request`, `on_failure`).

**See also**: [Workflow Declaration](LANGUAGE.md#workflow-declaration).

---

### E_SEMANTIC_106: Modifier Refused

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A declaration modifier nothing applies. Reported on the modifier.

- `priv` — visibility is `export` ([ADR-035](LANGUAGE.md#modules-and-export)): a declaration is private unless it is exported. `priv` fed only a module-visibility check that could never fire, so it promised a privacy nothing enforced.
- `mut`, `static`, `abstract`, `final`, `async`, `override` on a persona, team, workflow, type, skill, a property or any declaration other than a `fn` — accepted by the parser and read by nothing. A `fn` refuses its own modifiers as a signature problem ([E_SEMANTIC_065](#e_semantic_065-fn-signature-not-a-shape)); `priv` is this code there too, and `override` before a `fn` is accepted where it is true and [E_SEMANTIC_133](#e_semantic_133-override-without-inherited) where it is not.
- The optional marker on a **persona** property — `tone?: direct`, `intent?: "…"` — or on a **skill**'s `description?:`. A persona states the properties it has; the marker was read by nothing (the value applied regardless) and no document could carry it. "Optional" is what an `interface` says of a property its implementers may leave out (`label?: String`).

`pub` is accepted: it marks a declaration exported.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
priv persona Drafter { intent: "Draft" }   // ⛔ E_SEMANTIC_106: 'priv' is not a PCL visibility
async persona Reviewer { intent: "Review" } // ⛔ E_SEMANTIC_106: 'async' has no meaning on a persona
```

**Quick Fix**: Remove the modifier. Write `export` on what another file may use, and nothing on the rest.

---

### E_SEMANTIC_107: Type Alias Cycle

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A `type` alias is defined in terms of itself — directly (`type A = A`), through other aliases (`type A = B`, `type B = A`), through a field (`type Node = { next: Node }`), through `Array<…>`, or through its own instantiation (`type L<T> = { tail: L<T> }`). Reported at the reference that closes the cycle, with the chain: `A → B → A`.

An alias is expanded structurally, and a shape is a JSON schema of fixed depth: a recursive type has no finite expansion. An optional field (`next: Node?`) does not change that — it makes finite values possible, not a finite type — so it is refused too.

Aliases may otherwise refer to each other in any order: `type A = B` above `type B = String` resolves.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
type Node = { value: Int, next: Node }   // ⛔ E_SEMANTIC_107: Type 'Node' is defined in terms of itself: Node → Node
```

**Quick Fix**: Give the inner field a type of its own, of fixed depth — `type Node = { value: Int, next: Int? }` naming the next node by an id, for instance.

---

### E_SEMANTIC_110: Import Unresolved

**Severity**: Error · **Emitted by**: the program loader and the semantic analyzer

**Description**: An `import` names no file PCL will read (ADR-037): the file does not exist or is not a file, the path is not relative (`./…`, `../…`), or it does not end in `.pcl` — a YAML, JSON or Markdown persona has no `export`. Also reported when the program has no file around it to resolve the path from: a body sent over HTTP, an artefact published to a registry. Reported on the path.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
import { Critic } from "./lib/rolse.pcl"   // ⛔ E_SEMANTIC_110: "./lib/rolse.pcl" does not exist
```

**Quick Fix**: Correct the path, relative to the importing file, or create the file. Check and run a file from its project (`pcl check`, `pcl run`).

---

### E_SEMANTIC_111: Import Outside the Project

**Severity**: Error · **Emitted by**: the program loader

**Description**: An `import` leaves the project the importing file sits in — the confinement capability implementations already use (ADR-026 D7). Refused: a path outside the project root; a link inside the project whose real path leads out of it; a path whose case differs from the file on disk (`./Lib/roles.pcl` for `lib/roles.pcl`), which would load on a case-insensitive system and fail on another; and any import from a file that is in no project.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
import { Shared } from "../../other-project/roles.pcl"   // ⛔ E_SEMANTIC_111: leaves the project
```

**Quick Fix**: Move the shared file into the project, write the path with the case it has on disk, or add a `pcl.json` at the project root.

---

### E_SEMANTIC_112: Import Cycle

**Severity**: Error · **Emitted by**: the program loader

**Description**: A file imports itself, directly or through a chain. Reported at the import that closes the cycle, with the chain (`a.pcl → b.pcl → a.pcl`). The file that started the chain is also told its import does not compile ([E_SEMANTIC_116](#e_semantic_116-imported-file-does-not-compile)).

**Quick Fix**: Move what both files need into a third file that imports neither.

---

### E_SEMANTIC_113: Name Not Exported

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An `import` names something the file does not export: a declaration without `export` (ADR-035), or a name it does not declare at all. The message says which, and lists what the file exports. A private declaration is still bound, so its uses do not repeat the error. A **member of a module** is not imported by name (ADR-041 D8): the local name would differ from the one it runs under, the renaming ADR-037 D1 refuses. The message names the module and the import that works — import the module (it must be exported), then write the path.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
import { Base } from "./lib/roles.pcl"     // ⛔ E_SEMANTIC_113: 'Base' is declared in lib/roles.pcl but not exported
import { Critic } from "./lib/review.pcl"  // ⛔ E_SEMANTIC_113: 'Critic' is declared in module Review of lib/review.pcl
```

**Quick Fix**: Write `export` before the declaration in the imported file, or import a name it exports. For a module member: `import { Review } from "./lib/review.pcl"`, then `Review::Critic`.

---

### E_SEMANTIC_114: Import Form Refused

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An import or export form PCL does not resolve. A loaded program has one namespace, so a name is imported as itself: refused are `import X from "…"` (a PCL file has no default export), `import * as NS from "…"`, a renaming `import { A as B }` or `export { A as B }`, `import type`, a re-export `export { A } from "…"`, and `export default`. An `import` written **inside a module** is refused too (ADR-041 D8): `import` is a statement of the file, and a name the file imports is visible in every module of it.

**Quick Fix**: Write `import { A } from "./file.pcl"`, at the top of the file. To use a declaration under another name, rename it in its file.

---

### E_SEMANTIC_115: Name Declared in Two Loaded Files

**Severity**: Error · **Emitted by**: the program loader

**Description**: One top-level name is declared in two files loaded together — a file and one it imports, or two files one entry imports. The runtime and the targets have one namespace, so the name would mean either. Exported or not makes no difference: a private declaration is loaded too. Reported on the second declaration, in load order.

**Quick Fix**: Rename one of the two declarations.

---

### E_SEMANTIC_116: Imported File Does Not Compile

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An imported file has errors of its own. They are reported against that file, with its own lines; this error, on the importing file's `import`, says that nothing it declares is loaded while they stand.

**Quick Fix**: Fix the imported file first.

---

### E_SEMANTIC_117: Approval With No Timeout

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: An `approval { }` entry, or a workflow `approval(...)` step, has no timeout anywhere PCL will look (ADR-031 D29): not on the entry's own `within`, not on the block's `default within`, and not in the project's `pcl.json` (`"approval": { "within": "…" }`). PCL never chooses how long a human has to decide — a persona or step that puts something under approval with no timeout is refused rather than given a default. A timeout that **was** written but is refused — `default within 48h`, or a step's `approval("…", 48h, …)` — is reported once, as [E_SEMANTIC_094](#e_semantic_094-approval-malformed) or [E_SEMANTIC_097](#e_semantic_097-approval-step-malformed), never also as "no timeout anywhere".

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Deployer {
  intent: "deploy"
  capabilities: [Deploy]
  approval {
    capability Deploy role("release-manager")   // ⛔ E_SEMANTIC_117: no timeout anywhere
  }
}
```

**Quick Fix**: Write `within 15m` on the entry, `default within 15m` in the `approval { }` block, or `"approval": { "within": "15m" }` in `pcl.json`.

**See also**: [E_SEMANTIC_094](#e_semantic_094-approval-malformed), [E_SEMANTIC_097](#e_semantic_097-approval-step-malformed).

---

### E_SEMANTIC_118: Approval Role Names A Person

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: `role("…")` contains `@` — it names a person (an e-mail address) rather than a function (ADR-031 D30). A file that travels must not carry a personal identifier, and an approval tied to one person is a single point of failure. This applies to a persona's `approval { }` entries and to a workflow `approval(...)` step's role alike.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Deployer {
  intent: "deploy"
  capabilities: [Deploy]
  approval {
    capability Deploy within 15m role("alice@example.com")   // ⛔ E_SEMANTIC_118
  }
}
```

**Quick Fix**: Name the function that may decide — `role("release-manager")` — and let the host attest who holds it.

---

### E_SEMANTIC_119: Approval With No Decider

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: An `approval { }` entry, or a workflow `approval(...)` step, names no decider anywhere PCL will look — not on the entry, and not once in the block (ADR-031 D30, ADR-038). A decider is one of `role("…")` (a human holding the role), `requester` (the human driving the session) or `agent(Persona)` (another declared persona). PCL never picks one.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
workflow Release {
  steps: [approval("release to production", 30m)]   // ⛔ E_SEMANTIC_119: no decider
}
```

**Quick Fix**: Write a decider on the entry or once in the block: `approval("release to production", 30m, role("release-manager"))`, `…, requester)` or `…, agent(Gatekeeper))`.

**See also**: [E_SEMANTIC_118](#e_semantic_118-approval-role-names-a-person), [E_SEMANTIC_120](#e_semantic_120-approval-agent-names-no-persona).

---

### E_SEMANTIC_120: Approval Agent Names No Persona

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: `agent(X)` names something that is not a declared persona — an undeclared name, or a capability, team or workflow (ADR-038). Only a persona decides an approval; the name resolves the way `escalate(P, N)` resolves it, including a module-qualified `agent(ns::Reviewer)`. Reported at the name.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Operator {
  intent: "operate"
  capabilities: [Notify]
  approval { default within 15m capability Notify agent(Reviewr) }   // ⛔ E_SEMANTIC_120: no such persona
}
```

**Quick Fix**: Declare the persona that decides — `persona Reviewer { intent: "…" }`, a persona that only decides (see [E_SEMANTIC_122](#e_semantic_122-approval-agent-does-more-than-decide)) — or correct the name.

---

### E_SEMANTIC_121: Approval Agent Designates Itself

**Severity**: Error · **Emitted by**: the semantic analyzer; the runtime re-checks the direct cases at load

**Description**: `agent(P)` names a persona that cannot be a separate judge (ADR-038 G1): the persona whose action it would approve, one of its ancestors, one of its descendants (`extends`), or — for a workflow `approval(...)` step — a persona the same workflow invokes (a step, a team member, a router target, its `fallback`, its `escalate` persona, or one of a composed workflow's). A persona approving its own request, or its kin's, is no filter at all. Reported at the decider.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Writer { intent: "write" }
workflow Release {
  steps: Writer -> approval("ship", 30m, agent(Writer))   // ⛔ E_SEMANTIC_121: runs in the same workflow
}
```

**Quick Fix**: Name a persona outside the requester's inheritance chain and outside the workflow, or use `role("…")` or `requester`.

---

### E_SEMANTIC_122: Approval Agent Does More Than Decide

**Severity**: Error · **Emitted by**: the semantic analyzer, and the runtime at load for a program that skipped analysis

**Description**: `agent(P)` names a persona that holds something an approving persona may not (ADR-038 G2). The persona that decides only decides; its effective definition (inherited members included) may declare none of:

| Declared on `P` | Why it is refused                                                      |
| --------------- | ---------------------------------------------------------------------- |
| `capabilities`  | a decision never acts                                                  |
| `access { }`    | it has nothing to touch                                                |
| `approval { }`  | a decider does not defer its own decision                              |
| `autonomous`    | there is nothing to waive                                              |
| hooks           | they run capabilities                                                  |
| `share { }`     | its publish tool is a capability                                       |
| `memory { }`    | each decision is made without history                                  |
| `cache`         | a decision is never replayed                                           |
| `verify { }`    | a decision is one turn, checked by the runtime's closed verdict schema |

The message lists every one found. Reported at the decider.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Reviewer {
  intent: "judge notifications"
  capabilities: [Notify]   // ⛔ the decider would hold a capability
}
persona Operator {
  intent: "operate"
  capabilities: [Notify]
  approval { default within 15m capability Notify agent(Reviewer) }   // ⛔ E_SEMANTIC_122
}
```

**Quick Fix**: Remove what the message lists from the deciding persona, or declare a separate persona that only decides: `persona Reviewer { intent: "…" }` plus constraints.

---

### E_SEMANTIC_123: Approval Agent Shares The Requester's Model

**Severity**: Warning · **Emitted by**: the semantic analyzer

**Description**: The persona `agent(P)` names and the persona whose action it approves both declare `providers { }` (or `provider:`) with a provider in common and the same `tier` — so the same model would judge the request it produced (ADR-038 Q8). This is a **warning, never a refusal**, and it is only decidable when both files declare their providers: an undeclared provider is the host's choice and cannot be compared. The audit records the provider and model of every agent decision, so the overlap is visible after the fact too.

**Example**:

```pcl
capability Notify {
  input { channel: String }
  output { ok: Bool }
}
persona Operator {
  intent: "operate"
  provider: anthropic
  capabilities: [Notify]
  approval { default within 15m capability Notify agent(Reviewer) }   // ⚠ E_SEMANTIC_123
}
persona Reviewer { intent: "judge" provider: anthropic }
```

**Quick Fix**: Give the deciding persona another provider or `tier`, so the filter is not the model it filters.

---

### E_SEMANTIC_124: Decorator Refused

**Severity**: Error · **Emitted by**: the semantic analyzer — and the parser, for a decorator nothing follows (ADR-039 D1)

**Description**: `@name` or `@name(…)` written before a declaration, a body member, a `fn` or a parameter. Decorators parsed, compiled clean and were read by nothing: no target emitted them and the runtime applied none. A misspelt hook placed before a member was taken for one, so `@onActivte(notify)` vanished without a word. Every decorator is refused now, wherever it is written:

- before a declaration (`persona`, `team`, `workflow`, `skill`, `type`, `interface`, `enum`, `fn`, `capability`, `router`) — reported by the analyzer;
- before a body member, a `fn` or a parameter — reported by the analyzer;
- before a member that cannot carry one (`skills { }`, `members: […]`, `verify { }`, …), before `import`, `export` or `module`, or before the `}` that closes a body — reported by the parser, with the same words.

A hook is **not** a decorator: `@onActivate(notify)` alone in a persona, team or workflow body is a lifecycle hook ([LANGUAGE.md](LANGUAGE.md#lifecycle-hooks)). When the name is within a typo of a hook, the suggestion names the hook. At statement level, an `@x` that no declaration follows is a command ([E_SEMANTIC_026](#e_semantic_026-command-in-a-file)), not a decorator.

`fn` used to report its decorator as a signature problem ([E_SEMANTIC_065](#e_semantic_065-fn-signature-not-a-shape)); one condition has one code, and it is this one.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
@deprecated("use Reviewer2")              // ⛔ E_SEMANTIC_124
persona Reviewer {
  @onActivte(notify)                      // ⛔ E_SEMANTIC_124 — did you mean @onActivate(...)?
  intent: "Review"
}
```

**Quick Fix**: Remove the decorator. What it would say belongs in a property the runtime reads, or in a `//` comment for the reader. For a hook, write it alone as a member: `@onActivate(notify)`.

---

### E_SEMANTIC_125: Type Parameters Refused

**Severity**: Error · **Emitted by**: the semantic analyzer (ADR-039 D2)

**Description**: Type parameters on a `persona`, `team`, `workflow`, `skill`, `interface` or `fn` — or type arguments on a name that is not generic: `extends A<String>`, `implements I<X>`, `requires(S<N>)`, `capabilities: [Search<X>]`, `fuse: judge(P<X>)`. Nothing instantiates a persona, so its parameters were accepted and read by nothing, and the arguments on a reference were dropped without a word. A generic `type` alias is the **only** generic form in PCL, and it is untouched: `type Box<T> = { item: T }` and `Box<String>` are what type parameters are for.

`fn` used to report its type parameters as a signature problem ([E_SEMANTIC_065](#e_semantic_065-fn-signature-not-a-shape)); they are this code now.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Processor<T> { intent: "Process" }                  // ⛔ a persona has no type parameters
persona Strict extends Processor<String> { intent: "Check" } // ⛔ 'Processor' is not generic — remove <String>
```

**Quick Fix**: Remove `<…>`. To share a shape, declare it once with a `type` alias and name the alias where the shape is used.

---

### E_SEMANTIC_126: Nested Persona Refused

**Severity**: Error · **Emitted by**: the parser (ADR-039 D3)

**Description**: A `persona` declared inside another persona's body. The nested declaration parsed, analyzed clean, and existed nowhere: the analyzer, the runtime and every target walk top-level declarations, so `Inner` could not be referenced, run or emitted. The nested persona is parsed whole so the rest of the body still reads, then refused and dropped.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Outer {
  intent: "coordinate"
  persona Inner { intent: "assist" }   // ⛔ a persona cannot be declared inside another persona
}
```

**Quick Fix**: Declare it at top level. `persona Inner extends Outer { … }` specialises Outer; a `team` makes two personas work together.

---

### E_SEMANTIC_127: Persona Literal Refused

**Severity**: Error · **Emitted by**: the parser (ADR-039 D4)

**Description**: `#Name`, the persona-literal spelling. In a property value it parsed and was read by nothing (the property was then reported as unread); in a reference position — `members: […]`, `steps:`, `escalate(…)` — it was a bare "Expected identifier". One spelling now, one refusal, the same words in every position: a persona is referenced by its bare name. The parse recovers by reading `#A` as `A`, so nothing cascades from it.

A `#` not immediately followed by a name (`# a note`) is not a persona literal: it is reported as a parse error saying that `#` does not open a comment.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Analyst { intent: "Analyse" }
team Review { members: [#Analyst] }   // ⛔ `#Analyst`: a persona is referenced by its bare name — write Analyst
```

**Quick Fix**: Write the name alone: `members: [Analyst]`.

---

### E_SEMANTIC_128: Skill Reference Refused

**Severity**: Error · **Emitted by**: the parser (ADR-039 D5)

**Description**: `@lib::review` inside a `skills { }` block. The item named a library nothing resolves; every consumer — the analyzer, the runtime, every target — skipped it, so the skill was neither applied nor reported. A skill a persona composes comes from `requires(…)`, which resolves it; a `skills { }` item is prose.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Reviewer {
  intent: "Review"
  skills { @lib::review, "write tests" }   // ⛔ `@lib::review` names a skill nothing resolves
}
```

**Quick Fix**: Import the skill and compose it — `import { review } from "./review.pcl"` then `persona Reviewer requires(review) { … }` — or write it as prose: `skills { "review" }`.

---

### E_SEMANTIC_129: Inherited Capability Conflict

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` and every target for a program that skipped it (ADR-040 D4)

**Description**: Two different implementations reach one tool name and nothing chooses between them: two interfaces that each declare `fn search`, a parent's `fn search` and an interface's, or an inherited `search` and a written `capabilities: [search]`. PCL never picks one by precedence — the loser would be the code the author was looking at. One interface reached twice through `extends` is one implementation, not a conflict.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
interface Indexable  { fn search(q: String) -> { hits: Array<String> } }
persona A implements Searchable, Indexable { intent: "x" }
// ⛔ E_SEMANTIC_129: "A" inherits "search" from Searchable (Searchable::search) and from Indexable (Indexable::search)
```

**Quick Fix**: Declare `fn search(...)` in `A` with the shared signature — its own implementation then runs, `capabilities/A/search.ts` — or drop one of the sources.

**See also**: [E_SEMANTIC_130](#e_semantic_130-redefinition-changes-the-shape).

---

### E_SEMANTIC_130: Redefinition Changes The Shape

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` and every target for a program that skipped it (ADR-040 D3)

**Description**: A persona's own `fn` has the name of one it inherits — from an interface or from its `extends` parent — so it overrides it, and an override replaces the **implementation**, never the signature. A different field, type or optionality is refused; field order and a `type` alias of the same shape are not differences. The `override` marker is optional, so this check — applied with or without it — is what tells a deliberate override from a name that collides by accident. The message names both signatures and the first field that differs.

A persona constant that redefines an inherited one keeps its kind the same way (ADR-042 D4): a descendant changes a constant's value, never what kind of value it is — `const language = "Python"` may redefine `const language = "TypeScript"`, `const language = 3` may not. With an annotation, the annotations are compared. A constant that **fixes** an inherited parameter (ADR-043 D2) is a member of the parameter's enum — `const language = Language.Python` — and nothing else: another enum's member or a plain value (`"Python"`) is refused, naming the enum the parameter chooses among.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona A implements Searchable {
  intent: "x"
  fn search(query: String) -> { hits: Array<String> }   // ⛔ E_SEMANTIC_130: drops input field "q"
}
```

**Quick Fix**: Restate the inherited signature exactly — `fn search(q: String) -> { hits: Array<String> }` — or rename the `fn` if it is a different capability.

---

### E_SEMANTIC_131: Interface Member Refused

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load`, every target and the document writer for an AST that skipped it (ADR-040 D5)

**Description**: An interface body holds properties a persona must declare, `verify { }` contracts it must bind, and `fn` capabilities it inherits. An index signature (`[key: String]: String`), a bare method (`search(q: String): String`) and `readonly` are none of those: nothing reads them, so each is refused with the form that says what was meant.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
interface Catalog {
  [key: String]: String                 // ⛔ E_SEMANTIC_131: name each property
  search(q: String): String             // ⛔ E_SEMANTIC_131: write fn search(q: String) -> { … }
  readonly tone: String                 // ⛔ E_SEMANTIC_131: remove readonly
}
```

**Quick Fix**: Name each required property (`tone: String`); write a capability as `fn search(q: String) -> { hits: Array<String> }`, implemented in `capabilities/Catalog/search.ts`; drop `readonly`.

---

### E_SEMANTIC_132: Modifier Without Declaration

**Severity**: Error · **Emitted by**: the parser

**Description**: A modifier (`pub`, `priv`, `mut`, `static`, `abstract`, `final`, `async`, `override`) written before something that carries none: `import`, `export`, `module`, `let`/`const`/`var`, a statement, a command or an expression — or, inside a persona, a block member (`skills { }`, `verify { }`, `access { }`, `capabilities: [...]`, …). The parse has nowhere to keep it, so it used to vanish without a word — and `priv export persona Q` exported `Q`, settling a contradiction toward the more permissive reading.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
priv export persona Q { intent: "x" }   // ⛔ E_SEMANTIC_132: 'priv' before `export` modifies nothing
persona R {
  intent: "x"
  override skills { "review" }          // ⛔ E_SEMANTIC_132: 'override' before `skills` modifies nothing
}
```

**Quick Fix**: Choose one — remove `export` to keep the declaration private, or remove `priv` to export it. A declaration is private unless it is exported (ADR-035); elsewhere, remove the modifier.

**See also**: [E_SEMANTIC_106](#e_semantic_106-modifier-refused).

---

### E_SEMANTIC_133: Override Without Inherited

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` for a program that skipped it (ADR-040 addendum)

**Description**: `override` is optional before a persona's `fn` that redefines one it inherits — the program is the same with or without it. Written, it is a claim about the program, and it is checked: `override fn x` where the persona inherits no `x` (from its `extends` parent or an `implements` interface, transitively) is refused, because the `fn` would silently be a **new** capability with its own implementation file (`capabilities/x.ts`, not `capabilities/<Persona>/x.ts`). A top-level `fn` and an interface `fn` never redefine anything, so `override` is refused there too. The message lists what the persona does inherit, so a misspelt name is visible.

The same rule holds for a persona constant (ADR-042 D4): `override const language = …` is optional before a constant that redefines one the persona inherits, and refused when no ancestor declares one of that name — a constant or a parameter (ADR-043): `override const language = Language.Python` fixes an inherited parameter and is accepted. `override` before a file or module constant redefines nothing either, and is [E_SEMANTIC_106](#e_semantic_106-modifier-refused).

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona A implements Searchable {
  intent: "x"
  override fn serch(q: String) -> { hits: Array<String> }   // ⛔ E_SEMANTIC_133: A inherits no 'serch'; it inherits 'search'
}
interface I {
  override fn s(q: String) -> { r: String }                 // ⛔ E_SEMANTIC_133: an interface fn never redefines
}
```

**Quick Fix**: Correct the name, or add the `extends` / `implements` that provides the capability you meant to redefine. If the `fn` is a new capability, remove `override`.

**See also**: [E_SEMANTIC_130](#e_semantic_130-redefinition-changes-the-shape), [E_SEMANTIC_106](#e_semantic_106-modifier-refused).

---

### E_SEMANTIC_134: Enum Value Not A Literal

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An `enum` member's value is a string, integer or boolean literal (`-3` included), or nothing — the member's own name is then its value. A float (`a = 1.5`) is refused, as it is as a literal type: an enum is the named form of a literal union, and an exact float does not survive a JSON round trip. Any other initializer (`a = 1 + 2`, `a = [1]`, `a = other`) used to be read, in silence, as the string of the member's name: the enum the analyzer checked against was not the enum the file wrote. The TypeScript target emits each member's value and the JSON and YAML documents carry it, so a value that is not decided as written has nowhere to go.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum Priority {
  low = 1,
  high = 1 + 2      // ⛔ E_SEMANTIC_134: write high = 3
}
```

**Quick Fix**: Write the value itself — `high = 3` — or no value to use the name: `high`.

---

### E_SEMANTIC_135: Empty Enum

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: An `enum` declares no member. It used to be accepted and denoted the empty union — a type no value has — so a workflow `input`, a `fn` parameter or a property declared with it refused every value it was given. Reported on the declaration. (A JSON or YAML document refuses `enums: { Channel: {} }` when it is read.)

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum Channel { }    // ⛔ E_SEMANTIC_135: Enum 'Channel' declares no member
```

**Quick Fix**: List the values the enum admits — `enum Channel { Email, Sms }` — or remove it.

---

### E_SEMANTIC_136: Qualified Module Name

**Severity**: Error · **Emitted by**: the parser (and every consumer of an AST that skipped it: `Runtime.load`, the targets, a document reader)

**Description**: A module is named with a path, `module a::b { }`. A module name is one identifier (ADR-041 D7): a segment before the last would be an implicit module whose visibility nobody states and which anyone could reopen. Reported on the name; the module is kept under its first segment so its body is still analysed. A JSON or YAML document refuses a `modules:` key holding `::` with the same code, and `module import "f.pcl" as a::b` is refused before anything is loaded.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
module std::core { }   // ⛔ E_SEMANTIC_136: `module std::core`: a module name is one identifier
```

**Quick Fix**: Nest the modules, exporting the inner one: `module std { export module core { … } }` — its members are then named `std::core::Name`.

---

### E_SEMANTIC_137: Path Does Not Resolve

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` for an AST nobody analysed

**Description**: A path `h::s1::…::sk` names nothing past its head (ADR-041 D3). The head resolves as a bare name; then each segment must be declared **directly** in the module reached so far, and be visible from where the path is written — exported by that module (`export`, `export { … }`, `pub`), or written inside it. Three cases, each with its own words: a segment that is not a module (`Critic::X`, where `Critic` is a persona — a path goes through modules only); a module that declares no such member (the message lists what it exports); a member the module does not export, named from outside it. Reported on the path up to the segment that names nothing. An unknown **head** is not this code: it is the position's own (`E_TYPE_002`, `E_SEMANTIC_031`, …), whose suggestion names the path when a module visible from there declares the name — a bare name never reaches into a module. In a workflow step, `A :: B` whose head is a persona, a team or a workflow is the composition operator, not a path (D6); in `capabilities: [...]`, `Owner::name` whose head is a persona or an interface is an owned capability key (ADR-040).

The same rule holds for an enum member written by its path in a value, `Review::Channel.Email` (ADR-041 A): in a property, a `when:`, a step condition or a loop bound. There no owned-key reading applies — `Critic::search.x` is a path whose head is not a module. A value path that names nothing reaches no target: compiling or loading a program nobody analysed fails with this code in the message.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
module Review {
  persona Helper { intent: "Private to Review" }
  enum Channel { Email, Sms }
}
team Board { members: [Review::Helper] }   // ⛔ E_SEMANTIC_137: 'Helper' is declared in module Review but not exported
persona Sender { intent: "Send notices" }
workflow Notify {
  when: input == Review::Channel.Email     // ⛔ E_SEMANTIC_137: 'Channel' is declared in module Review but not exported
  steps: Sender
}
```

**Quick Fix**: Write `export` before the member's declaration in its module, or name it from inside the module. For a segment that is not a module, name the declaration directly.

---

### E_SEMANTIC_138: Unknown Persona Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona declares a property nothing reads. Reported on the property name, with the nearest accepted name when one is close. A persona property is one of:

- a **setting the runtime applies** — `intent`, `tone`, `depth`, `verbosity`, `output_format`, `temperature`, `max_tokens`, `tier`, `prompt_cache`, `max_capability_rounds`, `context`, `provider`, `lock`, `autonomous` (and the second spellings `outputFormat`, `maxTokens`, `maxCapabilityRounds`);
- **registry metadata** `pcl registry create` publishes — `name`, `version`, `description`, `author`, `authorEmail`, `organization`, `license`, `slug`;
- an **ARAL section** or **discriminator** ([LANGUAGE.md](LANGUAGE.md#aral-manifest-sections));
- a property an **interface** the persona — or one of its ancestors — implements declares, directly or through the interface's `extends`.

Anything else used to compile with at most a warning ([E_SEMANTIC_021](#e_semantic_021-property-not-applied)) and reached no target: `y: Int = 3` or `channel: Channel.Email` vanished from the JSON, YAML, TypeScript and Markdown exports alike. A property named only by an expression constraint (`budget: 5` with `constraints { budget <= 10 }`) is refused too: the constraint compared a literal with a literal and checked a value nothing reads. Whether a property is accepted depends on its **name** alone — an enum member, a type annotation or any other value changes nothing.

Three names get their own fix: `model` (the host maps a model class; declare `tier`, or `provider`), and `memory`, `share`, `cache` written as a value (each is applied only in its block or call form). A member written as a property — `verify: "…"`, `skills: "…"` — is named as the member it is.

A JSON or YAML document is held to the same vocabulary: a property it carries under `properties:` is read back and refused here like a `.pcl` one.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Reviewer {
  intent: "review patches"
  tonne: direct      // ⛔ E_SEMANTIC_138 — did you mean "tone"?
  seniority: "lead"  // ⛔ E_SEMANTIC_138
}
```

**Quick Fix**: Use the property that does what you meant. Free-form metadata goes in the ARAL `metadata: { … }` section, which every document export carries; a label goes in `tags { }`; a field every implementer must state belongs in an `interface` the persona implements:

```pcl
interface Staffed { seniority: String }

persona Reviewer implements Staffed {
  intent: "review patches"
  tone: direct
  seniority: "lead"
}
```

**See also**: [Persona Declaration](LANGUAGE.md#persona-declaration), [E_SEMANTIC_105](#e_semantic_105-unknown-workflow-property) (the same rule for a workflow), [E_SEMANTIC_139](#e_semantic_139-unknown-team-property) and [E_SEMANTIC_140](#e_semantic_140-unknown-skill-property) (for a team and a skill), [E_SEMANTIC_104](#e_semantic_104-duplicate-declaration) (a property declared twice).

---

### E_SEMANTIC_139: Unknown Team Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A team declares a property. Reported on the property name. A team's vocabulary of properties is **empty**: a team is its clauses — `members`, `primary`, `merge`, `quorum`, `conflict`, `delegate { }`, `weights { }`, `topic`, `timeout` — its hooks (`@beforeMerge(Cap)`) and its `risk`, and no reader (the runtime, the team document reader, any of the five targets) consumes a team property. The spelling the v1.0.0 documentation taught — `personas:`, `coordinator:`, `mergeMode:`, `config:` — compiled with a warning ([E_SEMANTIC_021](#e_semantic_021-property-not-applied)), and clean before that, into a team with **no members**; `name:`, `version:` and `description:` reached no export.

The message names the clause an older spelling meant (`personas:` → `members: [A, B]`, `coordinator:` → `primary: A`, `mergeMode:` → `merge: debate`, `conflictOrder:` → `conflict: A > B`, `delegates:` → `delegate { }`, `weights:` → `weights { }`, `rounds:` → `merge: debate(rounds: 3)`), or the nearest clause when one is close. A JSON or YAML team document is held to the same rule at read: a key outside its schema is [E_PARSE_011](#e_parse_011-unknown-field).

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona A { intent: "draft" }
persona B { intent: "review" }
team Review {
  members: [A, B]
  merge: debate
  rounds: 2                 // ⛔ E_SEMANTIC_139 — Write merge: debate(rounds: 3)
  description: "the board"  // ⛔ E_SEMANTIC_139
}
```

**Quick Fix**: Write the clause that does what the property meant. A note for a reader is a `//` comment; registry metadata belongs on the personas the team names:

```pcl
persona A { intent: "draft" }
persona B { intent: "review" }
// The board that signs off a release.
team Review {
  members: [A, B]
  merge: debate(rounds: 2)
}
```

**See also**: [Team Declaration](LANGUAGE.md#team-declaration), [E_SEMANTIC_001](#e_semantic_001-duplicate-team-member) (a clause written twice), [E_SEMANTIC_138](#e_semantic_138-unknown-persona-property) (the same rule for a persona).

---

### E_SEMANTIC_140: Unknown Skill Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A skill declares a property other than `description`. Reported on the property name, with the nearest member when one is close. A skill is its members — `instructions`, `items`, `category`, `tools`, `dependencies`, `examples`, `constraints { }`, `verify { }` — and **one** property, `description`: the text `pcl skill export` and every document target carry. Anything else compiled with no diagnostic at all; the JSON and YAML targets wrote it as a key the skill document reader refuses ([E_PARSE_011](#e_parse_011-unknown-field)), so the export did not re-import, and the runtime, the prompt and `pcl skill export` dropped it.

`name`, `version`, `author`, `license`, `compatibility`, `complexity`, `conflicts`, `metadata`, `model`, `context` and `agent` are SKILL.md frontmatter, which a `.pcl` skill has no spelling for: the message says so. A skill's name is its identifier (`python_expert` is exported as `python-expert`). A member written as a property — `verify: "…"` — is named as the member it is. `description` itself is a string literal ([E_SEMANTIC_007](#e_semantic_007-type-mismatch-semantic) otherwise), stated once ([E_SEMANTIC_104](#e_semantic_104-duplicate-declaration)), without `?` ([E_SEMANTIC_106](#e_semantic_106-modifier-refused)).

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
skill Careful {
  version: "1.0.0"     // ⛔ E_SEMANTIC_140 — SKILL.md frontmatter
  input: CodeFile      // ⛔ E_SEMANTIC_140
  instructions: "State what you verified."
}
```

**Quick Fix**: Keep `description` and the members; put the rest in the SKILL.md that publishes the skill:

```pcl
skill Careful {
  description: "Makes a persona state what it verified"
  instructions: "State what you verified."
}
```

**See also**: [Skill Declaration](LANGUAGE.md#skill-declaration), [E_SEMANTIC_138](#e_semantic_138-unknown-persona-property) (the same rule for a persona).

---

### E_SEMANTIC_141: Template Substitution Not A Name

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` / every target for a program nobody analysed

**Description**: A `${…}` holds something other than a name (ADR-042 D7). A template is folded at compile time: each substitution is a constant or an enum member, bare or by path, and the text it names takes its place. Refused: a literal (`${1}`, `${"a"}`), an operator (`${A + B}`), a call (`${length(x)}`), a nested template, a runtime value (`${input}`, `${input.topic}`, `${result}`, `${iteration}`), a member read into a constant (`${Config.mode}` where `Config` is a constant), and a name that denotes a persona, a team or a type. This is the injection boundary: no runtime data is ever concatenated into a prompt's text by a template. The same code refuses a member read into a constant written as a value (`description: Config.mode`).

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Router {
  intent: `Answer about ${input.topic}`   // ⛔ E_SEMANTIC_141: a runtime value
}
```

**Quick Fix**: Declare the text once and substitute its name — `const Topic = "billing"` then `${Topic}`. A value known only at run time is read by a workflow condition (`when:`, an `if` step), never folded into a prompt.

**See also**: [Named values](LANGUAGE.md#named-values-const), [E_SEMANTIC_142](#e_semantic_142-template-value-not-scalar).

---

### E_SEMANTIC_142: Template Value Not Scalar

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A `${…}` names a constant whose value is a list, a mapping or `null`: none has a single text. A string interpolates as itself, a number as written (`3`, `2.5`), a boolean as `true`/`false`, a duration as `30s`.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
const Channels = ["email", "sms"]

persona Notifier {
  intent: `Notify by ${Channels}`   // ⛔ E_SEMANTIC_142: a list
}
```

**Quick Fix**: Interpolate one element, declared as its own constant: `const Primary = "email"` then `${Primary}`.

---

### E_SEMANTIC_143: Constant Cycle

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` / every target for a program nobody analysed

**Description**: A constant reads itself, directly or through others: `A` reads `B`, which reads `A`. Reported once, at the first constant of the cycle in the file, with the cycle in order. A cycle a persona's redefinition closes — a child whose `language` reads `other`, which reads `language` — is found in that persona.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
const Greeting = `Hello from ${Signature}`
const Signature = `${Greeting}, signed`   // ⛔ E_SEMANTIC_143

persona Concierge {
  intent: Greeting
}
```

**Quick Fix**: Write one of the constants of the cycle as a literal.

---

### E_SEMANTIC_144: Named Value Limit

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` / every target for a program nobody analysed

**Description**: A folded value is beyond `NAMED_VALUE_LIMITS` (`src/types`): longer than 262 144 characters, or reached through a chain of more than 32 constants. A constant that cites others is an alias, and aliases amplify — ten constants that each double their predecessor are a megabyte — so the size is computed by arithmetic before any string is built, and the chain is refused before its recursion grows. It is the reason the document reader refuses YAML anchors (the "billion laughs").

**Quick Fix**: Shorten the text, or stop citing the same constant several times over; write a constant deep in a long chain as a literal.

---

### E_SEMANTIC_145: Constant Value Not Constant

**Severity**: Error · **Emitted by**: the semantic analyzer, and `Runtime.load` / every target for a program nobody analysed

**Description**: A constant's value is not a constant expression (ADR-042 D1): an operator (`1 + 2`), a call, a parenthesised expression, a runtime name (`input`), or a name that denotes an enum or a declaration with no value — a persona, a team, a type. A constant names a literal, fixed at compile time.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
const Budget = 1000 * 4   // ⛔ E_SEMANTIC_145: an operator
```

**Quick Fix**: Write the literal itself — a string, a number, a boolean, a duration, a template, another constant, an enum member, or a list or mapping of them. A computation lives in the project, declared with `fn` (ADR-026).

---

### E_SEMANTIC_146: Constant Misplaced

**Severity**: Error · **Emitted by**: the parser (and `Runtime.load` / every target for an AST built by hand)

**Description**: A `const` where no constant is declared — a team, a workflow, a skill, an interface or a router body — or in a form a constant does not take: a pattern (`const { a } = x`), several names in one statement (`const a = 1, b = 2`), no value (`const a`). A constant is declared at the top of a file, in a module, or in a persona body: those are units of names, and a persona's descendants are what a persona constant parameterises.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Writer { intent: "Write" }
team Editorial {
  members: [Writer]
  const Rounds = 3   // ⛔ E_SEMANTIC_146: a team declares no constant
}
```

**Quick Fix**: Move the constant to the top of the file or into a module; one name, one value.

---

### E_SEMANTIC_147: Persona Constant Out Of Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A persona constant is read outside the value of a property (ADR-042 D4.3): in a constraint, an expression constraint, an ARAL section or discriminator. A descendant may redefine a persona constant and may already replace a property whole; it may **not** remove a constraint it inherits, so a constraint that changed with a redefinition would make composition stop being monotonic. A file or module constant, which no descendant redefines, is read everywhere.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Reviewer {
  const language = "TypeScript"
  intent: `Review ${language} code`
  constraints {
    `Only review ${language} code`   // ⛔ E_SEMANTIC_147
  }
}
```

**Quick Fix**: Declare the value at file or module level — `const Lang = "TypeScript"` — and read that in the constraint.

---

### E_SEMANTIC_148: Constant Names A Word

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A constant is named like a word some position reads bare (ADR-042 D3) — a tone, a depth, a verbosity, an output format, a context size, a tier, a risk level, a merge mode, a runtime condition name (`input`, `output`, `result`, `iteration`) or function (`length`, `isEmpty`, `isNull`, `isDefined`). `tone: formal` must stay the word `formal` whatever a file declares. The list is `BARE_WORD_VOCABULARIES` in `src/types`, one place: a word added to a vocabulary later that collides with an existing constant is this error on that file, never a silent change of meaning. The same code refuses a bare `provider:` key that is also a visible constant — `provider:` names a host registry key, never a value.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
const formal = "casual"   // ⛔ E_SEMANTIC_148: a tone
```

**Quick Fix**: Name the constant otherwise (`FormalTone`); quote a provider key that collides with a constant: `provider: "anthropic"`.

---

### E_SEMANTIC_149: Parameter Not An Enum

**Severity**: Error · **Emitted by**: the parser (a type whose form proves it — a literal union, a shape) and the semantic analyzer (a name that resolves to something else)

**Description**: A persona parameter (ADR-043 D1) is typed with something other than an `enum`: `String`, `Int`, `Bool`, a literal union, a shape, a persona. A parameter **chooses** among values the file declares — the set of prompts a persona can run stays a list known at compile time, and a caller names a member, never a value. A name that resolves to nothing is [E_TYPE_002](#e_type_002-unknown-type) instead, once.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
persona Reviewer {
  param language: String          // ⛔ E_SEMANTIC_149
  param rigor: "quick" | "audit"  // ⛔ E_SEMANTIC_149: a union, not an enum
  intent: `Review ${language} code with ${rigor}`
}
```

**Quick Fix**: Declare the allowed values as an enum and type the parameter with it: `enum Language { TypeScript = "TypeScript", Python = "Python" }` then `param language: Language`.

---

### E_SEMANTIC_150: Parameter Read Outside Identity

**Severity**: Error · **Emitted by**: the semantic analyzer (the named-value fold)

**Description**: A persona parameter (ADR-043 D3) is read somewhere other than an **identity site** — `intent`, `tone`, `depth`, `verbosity`, `output_format` (`IDENTITY_TEXT_PROPERTIES` and `IDENTITY_STYLE_PROPERTIES` in `src/types`) — or a **bound capability argument** (`fn f(x: E = p)`). Refused: `description`, `provider`, `model`, `temperature`, `max_tokens`, `context`, `tier`, a constraint, an ARAL section, any other setting. A runtime choice may change what a persona **says**, never what it may **do**: every variant has the same tools, access, approvals, contract, risk floor, lock, provider and cost bound, by construction. A persona constant that reads a parameter carries the restriction (the fold's trace is transitive), and so does a descendant's redefinition that makes an inherited setting read one — reported at the redefinition. A position that **names a declaration** (`tools:`, `capabilities:`, a step) reads no parameter at all.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum Language { TypeScript = "TypeScript", Python = "Python" }

persona Reviewer {
  param language: Language = Language.TypeScript
  intent: `Review ${language} code`   // accepted: an identity text
  description: language               // ⛔ E_SEMANTIC_150
  constraints { `Only ${language}` }  // ⛔ E_SEMANTIC_150
}
```

**Quick Fix**: Read the parameter in an identity site, or bind it to a capability argument. A setting that must differ between variants belongs to distinct personas — a descendant that fixes the parameter (`const language = Language.Python`) may change it.

---

### E_SEMANTIC_151: Persona Variant Limit

**Severity**: Error · **Emitted by**: the semantic analyzer; refused at load as well

**Description**: A persona with identity parameters has too many variants (ADR-043 D6, `PERSONA_VARIANT_LIMITS` in `src/types`): more than **64** — the product of its identity parameters' enum sizes, named in the message (`A (3) × B (2) × C (12) = 72`) — or more than **4 194 304** characters of identity text across every variant. Every variant is a prompt and an instance with its own memory, built at load; the total size is computed by arithmetic from `1 + k` folds (one per identity parameter) before any variant is built. A function parameter — read only as a bound argument — creates no variant and is not counted.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum A { a1, a2, a3 }
enum B { b1, b2 }
enum C { c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12 }

persona R {          // ⛔ E_SEMANTIC_151: A (3) × B (2) × C (12) = 72
  param a: A
  param b: B
  param c: C
  intent: `${a} ${b} ${c}`
}
```

**Quick Fix**: Fix a parameter in a descendant (`const c = C.c1`), split the persona, read a parameter only as a capability argument, or shorten the identity texts.

---

### E_SEMANTIC_152: Parameter Misplaced

**Severity**: Error · **Emitted by**: the parser; the semantic analyzer for an AST built by hand (`findRefusedForms`)

**Description**: `param` is declared outside a persona body — a team, a workflow, a skill, an interface, a router, a module or the top of a file has no prompt of its own to vary (ADR-043 D2) — or in a form a parameter does not take: several names (`param a, b: E`), no type, a default that is not a member reference (`= "Python"`), a reserved word as its name, `override param` (a parameter is never redeclared: a descendant fixes it with a constant). `param` is contextual: a property named `param` (`param: …`) is a property.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum Language { TypeScript = "TypeScript", Python = "Python" }

team Review {
  param language: Language        // ⛔ E_SEMANTIC_152: in a team body
  members: [Reviewer]
}

persona Reviewer {
  param a, b: Language            // ⛔ E_SEMANTIC_152: several names
  param c: Language = "Python"    // ⛔ E_SEMANTIC_152: not a member reference
  intent: `${a}`
}
```

**Quick Fix**: One name, one enum, one optional member, in a persona body: `param language: Language = Language.TypeScript`. To fix an inherited parameter: `const language = Language.Python`.

---

### E_SEMANTIC_153: Parameter Argument Mismatch

**Severity**: Error · **Emitted by**: the semantic analyzer; refused at load as well

**Description**: Something binds a parameter with what it cannot be bound to (ADR-043 D3, D7):

- a **workflow step argument** — `Reviewer(language: …)` — that is a string (a step names a member, never a value), a member of another enum, `input.<field>` whose declared type is not the parameter's enum or which is optional, `input.<field>` in a workflow that declares no input, an unknown parameter, a parameter bound twice, a parameter a descendant fixed;
- a **bound capability argument** — `fn search(q: String, region: Region = region)` — naming no parameter of the persona, typed with another enum or a non-enum type, typed with a governed type (`Path`, `Url`, `Endpoint`, `Host`, `Port`, `Protocol`, `Resource<K>`, `Topic`: a governed argument is decided by the access policy, never fixed by a variant), declared optional (a bound argument is always supplied), or declared in a `fn` outside a persona;
- a **team member** whose parameter has no default — a team runs its members with their defaults and names no member of an enum.

A member the enum does not have is [E_TYPE_004](#e_type_004-missing-property).

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }

persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  intent: `Review ${language} code with ${rigor}`
  fn note(text: String, path: Path<write> = language) -> { ok: Bool }   // ⛔ governed
}

workflow Review {
  steps: Reviewer(language: "Python", rigor: Language.Python)   // ⛔ a string; another enum
}

team Desk { members: [Reviewer] }   // ⛔ rigor has no default
```

**Quick Fix**: Name a member of the parameter's enum — `Reviewer(language: Language.Python)` — or `input.<field>` declared with that enum; bind only an enum-typed argument (`region: Region = region`); give a team member's parameters defaults, or make the member a persona that fixes them.

---

### E_SEMANTIC_010: Division By Zero

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A constant expression divides by zero. Decidable at compile time, so it is decided there.

**Quick Fix**: Use a non-zero divisor, or guard the expression at runtime.

---

## Runtime failures — classes, not codes

> **Three families were removed here on 2026-10-16.** `E_RUNTIME_001`,
> `E_RUNTIME_002`, `E_WORKFLOW_001`, `E_WORKFLOW_002` and `E_VALIDATION_001`
> were documented on this page and **emitted by nothing** — they do not even
> appear in the `ErrorCode` map. Three of the six families this page announced
> were entirely phantom, while fourteen codes the compiler really emits were
> missing. A page that calls itself a comprehensive reference has to be one.

A failure during execution is not a diagnostic. It has no source span, nobody
fixes a file because of it, and a **caller handles it** — so it is a typed
class, and its class is what decides whether the runtime retries, falls back
or escalates. That decision is the reason the taxonomy exists
(`src/runtime/workflow/errors.ts`).

Every one extends `WorkflowError` and carries a `code`:

| Class                        | `code`                   | Raised when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProviderInvocationError`    | `PROVIDER_INVOCATION`    | a provider refused, timed out or returned nothing usable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `TeamQuorumError`            | `TEAM_QUORUM`            | too few members answered for the declared quorum                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `TeamMemberTimeoutError`     | `TEAM_MEMBER_TIMEOUT`    | one member exceeded the team's timeout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `TeamMergeError`             | `TEAM_MERGE`             | a `merge: custom(Name)` strategy threw, timed out, or returned something other than `{ content, attribution }`. **Never retried, never bypassed by `fallback`**; escalation may address it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GateFailedError`            | `GATE_FAILED`            | a `gate(...)` verifier refused. **Never retried, never bypassed by `fallback`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PersonaContractError`       | `PERSONA_CONTRACT`       | the output failed a contract the persona's `verify { }` binds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `WorkflowTimeoutError`       | `WORKFLOW_TIMEOUT`       | the whole run exceeded `timeout:`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `WorkflowCancelledError`     | `WORKFLOW_CANCELLED`     | the run was cancelled                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `WorkflowConfigurationError` | `WORKFLOW_CONFIGURATION` | the program is not runnable: an unregistered provider or verifier, an unresolvable parent, a quorum nobody can satisfy; a model still asking for a capability at `max_capability_rounds`, or asking for one on a persona that declares none                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `PersonaArgumentError`       | `ARGUMENT_REFUSED`       | a call's persona arguments (ADR-043 D5) — `send(…, { args })`, `sendVia`, `runWorkflow`'s `args`, a step's arguments, `PersonaInstance.process`'s `arguments` — are not a plain object, name no open parameter, leave a required one out, or give a value that is not exactly a member's name (`"python"` and `" Python"` are refused; nothing is trimmed, case-folded or defaulted over). Refused before any model call, memory write or audit intent; journalled as `persona:args-refused`. The message names the persona, the parameter and its enum — never the value, never an unknown key, never the members. **Never retried, escalated or bypassed by `fallback`** |
| `WorkflowInputRefusedError`  | `WORKFLOW_INPUT_REFUSED` | a run's input is not what the workflow's `input:` declares (ADR-043 D7): checked whole, before step 1 — a field missing, of another type, outside an enum, or undeclared. Each violation names its path and the expected type, never the value nor an undeclared key. **Never retried, escalated or bypassed by `fallback`**                                                                                                                                                                                                                                                                                                                                               |

`ModelNotOwnedError` extends `WorkflowConfigurationError`: a persona would
have sent a model id to a provider that does not own it.

**Why the distinction is load-bearing.** `on_failure: retry` applies to a
`ProviderInvocationError`, which is transient. It does **not** apply to a
`GateFailedError` — retrying a deterministic verifier produces the same
refusal, and a policy that retried it would turn a control into a delay. Nor
to a `WorkflowConfigurationError`, which no number of attempts can fix.

Two operational codes do exist in the `ErrorCode` map for the boundaries that
return rather than throw — `RUNTIME_ERROR` (the program parsed but
`Runtime.load` refused it) and `CODEGEN_ERROR` — alongside the registry and
transaction codes (`CONNECTION_ERROR`, `NOT_FOUND`, `DUPLICATE`, …). They
carry no span, by the same logic.

---

## Best Practices

1. **Read the Full Error Message**: PCL provides rich error messages with code snippets and suggestions. Always read the complete error message for context.

2. **Follow Suggestions**: Quick-fix suggestions are designed to help you resolve common errors quickly.

3. **Check Line and Column Numbers**: Error messages include precise locations to help you find the issue.

4. **Validate Incrementally**: Run `pcl check` frequently during development to catch errors early.

5. **Use Strict Mode**: Enable strict mode for more rigorous type checking and validation.

---

## Error Reporting

If you encounter an error that:

- Has an unclear message
- Lacks a helpful suggestion
- Points to the wrong location
- Is incorrectly classified

Please report it at: https://github.com/pcl-lang/pcl/issues

Include:

- The error code
- The PCL source code that triggered the error
- The full error message
- Your expected behavior

---

## Version Information

This error code reference is for PCL version **1.0.0-alpha**.

Error codes are stable and will not change their meaning in patch or minor version updates. New error codes may be added in minor versions.
