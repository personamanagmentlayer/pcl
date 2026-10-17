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

**Description**: The syntax does not conform to PCL grammar rules.

**Example**:

```pcl
// ⛔ this block demonstrates the error; it is not meant to compile
team MyTeam
  members: [Alice, Bob] // Missing opening brace
}
```

**Quick Fix**: Review the PCL grammar for the correct syntax of the declaration.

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

**Description**: A string literal contains an escape the lexer does not know.

**Quick Fix**: Use one of `\n`, `\t`, `\r`, `\\`, `\"`, `\'`, `\0`, or a `\u{…}` code point.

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

This is also what a **lifecycle hook** produces. `@onActivate { … }` in a persona is read as a command, not as a hook, because hooks are not implemented — see the banner on [Lifecycle Hooks](LANGUAGE.md#lifecycle-hooks).

**Quick Fix**: The message lists the fifteen families. `/persona help` lists them too.

---

## Type Errors

Type errors occur when type checking fails during semantic analysis.

### E_TYPE_001: Type Mismatch

**Severity**: Error

**Description**: An expression's type does not match the expected type.

**Example**:

```pcl
const x: number = "hello"; // Type mismatch: string assigned to number
```

**Quick Fix**: Ensure the assigned value matches the declared type, or update the type annotation.

---

### E_TYPE_002: Unknown Type

**Severity**: Error

**Description**: A referenced type or symbol is not defined in the current scope.

**Example**:

```pcl
team MyTeam {
  members: [Alice] // Alice is not defined
}
```

**Quick Fix**: Define the persona or team before referencing it, or check for typos.

---

### E_TYPE_003: Type Not Assignable

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A value's type is not assignable to the type the position requires.

> **Known sharp edge.** Literal types are never widened, so `let a = 1` followed by `a = 2` reports _Type '2' is not assignable to type '1'_. The `let` / `const` surface is itself unimplemented — see the note on the imperative constructs in [SYNTAX.md](SYNTAX.md#what-pcl-deliberately-does-not-have).

**Quick Fix**: Annotate the declaration with the wider type, or correct the value.

---

### E_TYPE_004: Missing Property

**Severity**: Error · **Emitted by**: the semantic analyzer

**Description**: A property is read on a type that does not declare it.

**Quick Fix**: Check the spelling, or declare the property on the type.

---

## Semantic Errors

Semantic errors are validation errors detected during semantic analysis (Phase 1.0).

### E_SEMANTIC_001: Duplicate Team Member

**Severity**: Error

**Description**: A team member appears multiple times in the members list.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Alice { intent: "Developer" }
persona Bob { intent: "Reviewer" }

team MyTeam {
  members: [Alice, Bob, Alice] // Alice appears twice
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

**Quick Fix**: Remove the duplicate member from the list.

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

**Description**: The bound of a feedback loop (`A <->(N) B`) or the count of a counted loop (`loop X times N`) is not an integer between 1 and 100. Larger counts were previously truncated to 100 by the runtime without notice; zero, negative and fractional bounds have no meaningful execution.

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

For case 1: This happens when the field has no literal value (for example a typed field supplied by configuration), when the bound is not a literal, or when the operator is `matches` or `in`. `matches` is never evaluated by the compiler, so that author-supplied regular expressions cannot stall the compiler or the language server.

**Example**:

```pcl
persona Assistant {
  maxTokens: Int
  constraints {
    maxTokens <= 8000
  }
}
```

**Rich Error Message**:

```
Constraint 'maxTokens <= 8000' cannot be verified at compile time and is not enforced at runtime

  assistant.pcl:4:5

  |
4 |     maxTokens <= 8000
  |     ^

Suggestion: Give 'maxTokens' a literal value and compare it with a literal (==, !=, <, <=, >, >=) so the compiler can verify it, or write the rule as a string constraint if it is guidance for the model
```

**Quick Fix**: Declare a literal value (`maxTokens: Int = 4096`) so the constraint is verified, or enforce the rule where the value is supplied. If the rule is guidance for the model rather than a hard limit, express it as a string constraint.

---

### E_SEMANTIC_015: Contradictory Constraints

**Severity**: Warning

**Description**: The numeric constraints declared on one field leave no admissible value, so the persona can never satisfy all of them.

**Example**:

```pcl
persona Assistant {
  maxTokens: Int
  constraints {
    maxTokens > 100
    maxTokens < 50
  }
}
```

**Rich Error Message**:

```
Contradictory constraints on 'maxTokens': no value satisfies both 'maxTokens > 100' and 'maxTokens < 50'

  assistant.pcl:5:5

  |
5 |     maxTokens < 50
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
| `timeout`                          | between 1ms and 24h                                                                  |
| `on_failure: escalate(P, N)`       | `N` is an integer between 1 and 10                                                   |
| `when`                             | may reference `input` only                                                           |
| `if`                               | may reference `input` and `result`                                                   |
| `loop … while` / `until`           | may reference `input`, `result` and `iteration`                                      |
| `loop … for x in e`                | `e` may reference `input` and `result`                                               |

Conditions support literals, comparisons, arithmetic, `!`, `&&`, `||`, member access, parentheses and the functions `length`, `isEmpty`, `isNull` and `isDefined`. The runtime fails a run whose condition uses anything else, instead of treating it as false.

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

**Description**: A persona property is not applied by the runtime: `model` (the host maps a model **class** to a concrete model), `temperature` / `max_tokens` written as something other than a number literal, or `provider` written as something that is not a provider name.

`provider:` itself **is** applied — it names the single source a persona runs on. Only a value that is neither an identifier nor a non-empty string warns here, because there is nothing to resolve. See [E_SEMANTIC_056](#e_semantic_056-provider-spelling-conflict).

It also covers a **team** property nothing reads. The team loader handles no plain property at all, so `personas:`, `coordinator:`, `mergeMode:`, `config:` and friends used to compile clean and produce a team with no members. Each is now reported with the spelling that works (`members:`, `primary:`, `merge:`, `weights { }`).

**Example**:

```pcl
persona Assistant {
  model: "claude-opus-5"
}
```

**Quick Fix**: Declare the model class with `tier` and map it in the host with `createRuntime({ tierModels })`. Write `temperature` and `max_tokens` as literals.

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

**Description**: A persona inherits from itself, directly or through its ancestors. A persona has a single parent, so a cycle is always a mistake rather than a diamond.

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

**Description**: A persona declares `implements I` and its effective shape — after inheritance and composition — misses a property or a contract name the interface requires. An interface **requires** a declaration; it never provides one.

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

**Description**: `implements` names something that is not a declared interface.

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

**Description**: `capabilities: [X]` names something that is not a declared `capability`.

A capability carries a shape, and the host registers what runs. Without the declaration there is no shape to validate the arguments or the result against — so the invocation could not be governed at all.

**Example**:

```pcl
persona Researcher { intent: "x" capabilities: [Ghost] }   // ⛔ nothing declares Ghost
```

**Quick Fix**: Declare it — `capability Ghost { input { … } output { … } }` — and register a handler for it on the host.

---

### E_SEMANTIC_043: Invalid Capability Shape

**Severity**: Error

**Description**: A shape the runtime could not validate against: no `output` block, a field declared twice, or a type that has no place in a tool schema.

A shape carries `String`, `Int`, `Float`, `Bool` and `Array<T>` of those, optional with `?`. A shape that is "mostly" checked is a check that silently does not happen, so an approximation is refused instead.

**Example**:

```pcl
capability Search {
  input { query: Persona }        // ⛔ not a type a tool schema can carry
}                                 // ⛔ and no output block to check the result
```

**Quick Fix**: Declare an `output` block, and express the shape with scalars and arrays of scalars. Something richer belongs behind the capability, in the host.

---

### E_SEMANTIC_044: Capability Key Without a Consumer

**Severity**: Error

**Description**: `max_capability_rounds` on a persona that declares no capability, a bound outside 1–10, or the same capability listed twice.

A bound on a loop that cannot run reads like a setting that acts. Each round is a model call, so the bound is what keeps the worst-case cost of a send readable.

**Example**:

```pcl
persona P { intent: "x" max_capability_rounds: 3 }   // ⛔ bounds nothing
```

**Quick Fix**: Add `capabilities: [...]`, or drop the key. For a bound, use an integer between 1 and 10.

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

| Construct                                                           | Declarative form                                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `try`/`catch`, `throw`                                              | `retry { … }`, `fallback: Persona`, `on_failure: fail` / `on_failure: escalate(Persona, N)` |
| `if`, `for`, `while`, `loop { }` as statements; `break`, `continue` | a workflow `when:` or `if <condition> then A else B` step; `A <->(N) B` or `loop A times N` |
| `return`                                                            | a workflow's `output:`; a capability returns from its implementation file                   |
| `match` (statement or expression)                                   | a `router`, which picks a persona from the request                                          |
| `a ? b : c`, `if … then … else` as a value                          | the value itself, or a workflow `if` step                                                   |
| index access `xs[0]`                                                | member access `input.field`, or `length(…)`, `isEmpty(…)`, `isNull(…)`, `isDefined(…)`      |
| anonymous function, arrow function, object method                   | `fn name(arg: Type) -> { field: Type }`, implemented in `capabilities/<name>.ts` (ADR-026)  |
| assignment, `++`, `--`                                              | the value, written once where it is used                                                    |
| `await`, `yield`                                                    | a capability granted with `capabilities: [name]`, which the runtime invokes                 |
| an expression written as a statement (`f(1)` on its own line)       | the value, in the declaration that uses it                                                  |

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

**See also**: [E_SEMANTIC_064](#e_semantic_064-variable-without-consumer), [Workflow Declaration](LANGUAGE.md#workflow-declaration), [Routers](LANGUAGE.md#routers).

---

### E_SEMANTIC_064: Variable Without Consumer

**Severity**: Error

**Description**: A `let`, `const` or `var` declaration. No declaration in PCL reads a variable, so its value would go nowhere, and nothing could change it. It is refused at the top level, in a block, a module or an `export`, and in a persona, team, skill or workflow body — where `let y = 1` used to be read silently as two properties named `let` and `y` (ADR-025 D2).

**Example**:

```pcl
let defaultTone = "formal"   // ⛔ nothing reads it
```

**Quick Fix**: Write the value in the property that uses it (`tone: formal`), or name a shape with `type`.

**See also**: [E_SEMANTIC_063](#e_semantic_063-imperative-construct-refused).

---

### E_SEMANTIC_065: Fn Signature Not A Shape

**Severity**: Error

**Description**: A `fn` signature cannot become a capability shape. A shape is what a model's tool call is validated against, field by field, so it carries the shape vocabulary — `String`, `Int`, `Float`, `Bool`, `Array<T>` of one of those, `?` for optional — and nothing else (ADR-026 D1). Refused:

| Written                                        | Why                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `-> Int`                                       | a result is a shape; a field nobody named is a key the host would guess                     |
| a parameter or field of another type           | a tool schema cannot carry it                                                               |
| a `type` alias that resolves outside it        | named by the alias the author wrote                                                         |
| `type A = B` and `type B = A`                  | a schema has fixed depth                                                                    |
| `x` with no type, `x: T = v`, `...xs`, `{ a }` | a field needs a name and a type; a default means nothing — the model produces the arguments |
| `async`, `<T>`, a decorator                    | an invocation is asynchronous by construction, and a schema has no type parameter           |

A `fn` with no return type at all is [E_SEMANTIC_043](#e_semantic_043-invalid-capability-shape), the code a `capability` without `output { }` already gets.

**Example**:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
fn count(text: String) -> Int
```

**Quick Fix**: Return a shape: `fn count(text: String) -> { total: Int }`, or name a `type` that is one: `type Count = { total: Int }` then `-> Count`.

**See also**: [E_SEMANTIC_060](#e_semantic_060-fn-carries-a-body).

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

| Class                        | `code`                   | Raised when                                                                                                            |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `ProviderInvocationError`    | `PROVIDER_INVOCATION`    | a provider refused, timed out or returned nothing usable                                                               |
| `TeamQuorumError`            | `TEAM_QUORUM`            | too few members answered for the declared quorum                                                                       |
| `TeamMemberTimeoutError`     | `TEAM_MEMBER_TIMEOUT`    | one member exceeded the team's timeout                                                                                 |
| `GateFailedError`            | `GATE_FAILED`            | a `gate(...)` verifier refused. **Never retried, never bypassed by `fallback`**                                        |
| `PersonaContractError`       | `PERSONA_CONTRACT`       | the output failed a contract the persona's `verify { }` binds                                                          |
| `WorkflowTimeoutError`       | `WORKFLOW_TIMEOUT`       | the whole run exceeded `timeout:`                                                                                      |
| `WorkflowCancelledError`     | `WORKFLOW_CANCELLED`     | the run was cancelled                                                                                                  |
| `WorkflowConfigurationError` | `WORKFLOW_CONFIGURATION` | the program is not runnable: an unregistered provider or verifier, an unresolvable parent, a quorum nobody can satisfy |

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
