# PCL Language Reference

**Complete reference for the PCL (Persona Control Language) syntax and semantics.**

**Version:** 1.0.0
**Last Updated:** 2026-01-16

---

## Table of Contents

1. [Lexical Grammar](#lexical-grammar)
2. [Syntactic Grammar](#syntactic-grammar)
3. [Type System](#type-system)
4. [Declarations](#declarations)
5. [Expressions](#expressions)
6. [Lifecycle Hooks](#lifecycle-hooks)
7. [Keywords](#keywords)
8. [Operators](#operators)
9. [Comments](#comments)

---

## Lexical Grammar

### Keywords

Reserved words in PCL:

```
persona     team        workflow    skill
requires    if          else        while
for         in          return      import
export      from        as          true
false       null        let         const
function    type        interface   enum
```

### Identifiers

```ebnf
Identifier ::= [a-zA-Z_][a-zA-Z0-9_]*
```

**Examples:**

```pcl
Assistant
SecurityExpert
my_persona
persona123
_internal
```

**Restrictions:**

- Cannot start with a digit
- Cannot be a keyword
- Case-sensitive

### Literals

#### String Literals

```ebnf
StringLiteral ::= '"' StringChar* '"'
```

**Examples:**

```pcl
"Hello, world!"
"Multi-line strings\nare supported"
"Escape sequences: \" \\ \n \t"
```

**Escape sequences:**

- `\"` - Double quote
- `\\` - Backslash
- `\n` - Newline
- `\t` - Tab
- `\r` - Carriage return

#### Numeric Literals

```ebnf
IntLiteral   ::= [0-9]+
FloatLiteral ::= [0-9]+ '.' [0-9]+
```

**Examples:**

```pcl
42          // Integer
3.14        // Float
0           // Integer
100.0       // Float
```

#### Boolean Literals

```pcl
true
false
```

#### Null Literal

```pcl
null
```

### Operators

```
+ - * / %           // Arithmetic
== != < > <= >=     // Comparison
&& ||               // Logical
!                   // Unary not
=                   // Assignment
matches             // String matching
in                  // Membership
```

### Delimiters

```
{ }     // Blocks
( )     // Grouping, parameters
[ ]     // Arrays (future)
,       // Separator
;       // Statement terminator (optional)
:       // Type annotation
->      // Workflow arrow
```

### Comments

```pcl
// Single-line comment

/*
 * Multi-line comment
 */
```

---

## Syntactic Grammar

### Program Structure

```ebnf
Program ::= Statement*

Statement ::=
  | PersonaDeclaration
  | TeamDeclaration
  | WorkflowDeclaration
  | TypeDeclaration
  | FunctionDeclaration
  | VariableDeclaration
```

### Persona Declaration

#### Syntax

```ebnf
PersonaDeclaration ::=
  'persona' Identifier Extends? Implements? Requires? '{' PersonaMember* '}'

Extends    ::= 'extends' TypeReference
Implements ::= 'implements' TypeReference (',' TypeReference)*
Requires   ::= 'requires' '(' TypeReference (',' TypeReference)* ')'

PersonaMember ::=
  | Assignment                (* intent:, tone:, tier:, provider:, … *)
  | StructuredAssignment
  | SkillBlock
  | ConstraintBlock
  | TagBlock
  | ProvidersBlock            (* providers { } — several sources *)
  | VerifyBlock               (* verify { } *)
  | 'on_violation' ':' Identifier
  | 'on_stream' ':' Identifier
  | 'capabilities' ':' '[' Identifier (',' Identifier)* ']'
  | MethodDeclaration

ProvidersBlock ::= 'providers' '{' ProviderSource+ ProviderKey* '}'
ProviderSource ::= Identifier (':' NumberLiteral)?      (* name, fusion weight *)
ProviderKey    ::= 'order'   ':' ('sequential' | 'fastest' | 'health-based')
                 | 'retries' ':' IntLiteral             (* 0–10 *)
                 | 'route'   ':' ('cost' | 'quality' | 'latency')
                 | 'fuse'    ':' Fusion
                 | 'quorum'  ':' NumberLiteral          (* 0–1 *)
Fusion         ::= 'judge' '(' Identifier ')'
                 | 'weighted_vote' '(' Identifier (',' Identifier)* ')'

Assignment           ::= Identifier ('=' | ':') Expression
StructuredAssignment ::= Identifier ':' (ObjectValue | ArrayValue)
ObjectValue          ::= '{' (Key ':' Value (',')?)* '}'
ArrayValue           ::= '[' (Value (',')?)* ']'
Value                ::= StringLiteral | Number | Boolean
                       | ObjectValue | ArrayValue
```

`requires(...)` **composes** skill fragments into the persona: each named
`skill` contributes its `instructions`, `items`, `constraints` and `verify`
bindings, and every contribution is attributed to the fragment it came from
(`/persona explain` prints the attribution).

Composition is a union that is **monotonic on checks**: a fragment can add a
contract binding, never replace one. Two fragments binding the same contract
name to different verifiers is refused (`E_SEMANTIC_028`) rather than resolved
by declaration order, and a fragment whose `tools` fall outside the persona's
own tool policy is refused too — composition never widens a capability.

`extends` **inherits** one parent's values: a scalar the child does not declare
comes from the parent, `skills`, `tags` and `constraints` are unioned with the
parent's attributed, `requires(...)` is inherited, and an ARAL boundary is
inherited **narrowing only** (`E_SEMANTIC_034`). A persona has a single parent —
a second is refused by the grammar, a cycle by the analyzer
(`E_SEMANTIC_032`) — and an undeclared parent is refused (`E_SEMANTIC_031`).

The contract — `verify`, `on_violation`, `on_stream` — is **never inherited**, and
every contract name the parent binds the child must bind, to a verifier of its own
choosing (`E_SEMANTIC_033`). That obligation is what makes inheritance safe: a
child of a governed persona cannot be ungoverned, because it does not compile, and
its governance is readable in its own declaration (ADR-010).

`implements` requires a **shape** and provides nothing: the persona's effective
properties and contract names — after inheritance and composition — must cover
what each interface lists (`E_SEMANTIC_035`). An interface requires a contract by
name and never names the verifier.

```pcl
interface Auditable {
  intent: String
  verify { secrets }
}

persona Strict extends Base implements Auditable requires(Careful) {
  intent: "review a patch under embargo"
  verify { secrets: "output.no-secrets-strict" }
}
```

#### Examples

**Basic persona:**

```pcl
persona Assistant {
  intent = "Help users with their tasks"
}
```

**Structured values.** After a colon, `{` and `[` open a _value_ when their
contents are values, and a _type_ when their contents are types. Both spellings
remain available:

```pcl
persona Reviewer {
  shape: { id: String; count: Int }        // object type
  domain: { primary: "security" }          // object value
  pair: [String, Int]                      // tuple type
  regions: ["eu-west-1", "eu-central-1"]   // array value
}
```

**Inline block forms.** `skills`, `constraints` and `tags` accept a list after a
colon, producing exactly the block the runtime applies:

```pcl
skills: ["Threat modeling", "Code review"]   // same as skills { … }
tags: ["security", "review"]
constraints: ["Always assume breach"]
```

**Full example:**

```pcl
persona SecurityExpert {
  // Assignments
  intent = "Security analysis and threat modeling"
  maxTokens = 4096
  temperature = 0.7

  // Skills block
  skills {
    "Threat modeling"
    "Vulnerability assessment"
    "Code review"
  }

  // Constraints block
  constraints {
    "Always assume breach"
    "Apply defense in depth"
    maxTokens <= 8192
    temperature >= 0.0
  }
}
```

### ARAL manifest sections

A persona may be written in the shape of an
[ARAL](https://github.com/personamanagmentlayer/aral-standard) persona manifest
(`aral.persona.v1`). PCL parses and validates every section; it _acts_ on few.

| Section                                                                                                                                                                      | PCL                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metadata`                                                                                                                                                                   | `name`, `version`, `description`, `author`, `license`, `slug` are published by `pcl registry create`; the rest is carried. `status` and `maturity` are validated against the standard's vocabularies, and `id`, `name`, `version` are required                                                                                           |
| `identity`                                                                                                                                                                   | carried — write the mission as `intent` for it to reach the system prompt                                                                                                                                                                                                                                                                |
| `behavior_contract`                                                                                                                                                          | carried — `tone`, `depth`, `verbosity`, `output_format` as persona properties are the applied equivalents                                                                                                                                                                                                                                |
| `capabilities`                                                                                                                                                               | as a **list** (`capabilities: [Search]`) it is the PCL construct and is **applied**: see [Declared capabilities](#declared-capabilities). As an ARAL **mapping** it is the skills section and is carried — a `skills` block reaches the system prompt                                                                                    |
| `constraints`                                                                                                                                                                | **applied** for `hard_constraints`, `soft_constraints` and `prohibited_behaviors`: each description reaches the system prompt, as a block entry does. The remaining keys are carried                                                                                                                                                     |
| `policies`                                                                                                                                                                   | **applied** for `privacy_policies.credential_exposure: "forbidden"`, which binds `output.no-secrets` to every invocation. The rest is carried — `ask_before_action`, `verify_before_claim` and `cite_when_external` are measured by `pcl eval`, not decided per invocation                                                               |
| `tools`                                                                                                                                                                      | **applied** for `allowlist` and `denylist`: the ids reach the system prompt, bind `output.tool-allowlist`, and decide which declared `capability` is offered and may run. `tool_policy` and `execution_rules` are carried; `tool_bindings` is carried **deliberately** — it names an implementation, which PCL will not read from a file |
| `security`                                                                                                                                                                   | carried — no signature verification at load                                                                                                                                                                                                                                                                                              |
| `governance`, `compliance`, `training`, `purpose`, `knowledge`, `evaluation`, `runtime`, `interoperability`, `audit`, `documentation`, `distribution`, `examples`, `annexes` | carried                                                                                                                                                                                                                                                                                                                                  |

`pcl check` reports the carried sections **once per persona**, naming what to
write instead where an equivalent exists, and names the keys it does apply. A
section is never silently inert, and `identity.persona_class` and the `metadata`
vocabularies are checked.

A section moves from carried to applied **one key at a time**, and only for a
key a shipped verifier enforces with a test that fails if the enforcement is
removed (ADR-005 D8).

#### What a tool policy decides

The policy decides two different things, and the difference matters.

For a **declared `capability`**, it decides what runs: a capability outside the
allowlist is never offered to the model, one inside the denylist is refused, and
every invocation is validated and audited. See
[Declared capabilities](#declared-capabilities).

For every **other** tool a model may claim to have used, PCL does not invoke it
and cannot observe it. A persona carrying `tools.allowlist` is told in its
system prompt to announce every tool use as `[[tool:<id>]]`, and an output that
announces an id outside the policy is refused in full. **A pass therefore means
"this output announced no forbidden tool", never "this persona used no forbidden
tool"** — the model can still omit the announcement. That half of the check
constrains a claim, which is worth having (a claimed call to a denylisted tool is
exactly what a governed persona must never emit) and is not worth overselling.

`examples/personas/aral-manifest.pcl` is a complete manifest that compiles.

> PCL declares **no ARAL conformance profile**. ARAL-CF-003 forbids claiming
> partial conformance, and PCL satisfies no profile's MUST set.

### Skill Block

```ebnf
SkillBlock ::= 'skills' '{' StringLiteral* '}'
```

**Example:**

```pcl
skills {
  "Threat modeling"
  "Vulnerability assessment"
  "Code review"
  "Security best practices"
}
```

### Skill Declaration

A `skill` is a **contract fragment**: the reusable part of a persona, composed
with `requires(...)`. It is not a SKILL.md file — see
[SKILL-AUTHORING-GUIDE](../skills/SKILL-AUTHORING-GUIDE.md) for those.

```ebnf
SkillDeclaration ::= 'skill' Identifier '{' SkillMember* '}'

SkillMember ::=
  | 'items'        ':' '[' StringLiteral* ']'
  | 'category'     ':' StringLiteral
  | 'instructions' ':' StringLiteral
  | 'examples'     ':' '[' SkillExample* ']'
  | 'tools'        ':' '[' StringLiteral* ']'
  | 'dependencies' ':' '[' StringLiteral* ']'
  | ConstraintBlock
  | PersonaVerify
  | Assignment
```

`constraints { }` and `verify { }` are the persona's own blocks, parsed by the
same code: what a skill shares can be **checked**, not only described.

**Example:**

```pcl
skill Careful {
  instructions: "State what you verified, and how."
  items: ["review"]
  tools: ["doc.read"]

  constraints {
    "Never state a number you did not check" -> honest
  }

  verify { honest: "output.no-unsourced-numbers" }
}

persona Auditor requires(Careful) {
  intent: "Audit a change"
}
```

### Constraint Block

```ebnf
ConstraintBlock ::= 'constraints' '{' Constraint* '}'

Constraint ::=
  | StringConstraint
  | BoundConstraint
  | ExprConstraint

StringConstraint ::= StringLiteral

BoundConstraint ::= StringLiteral '->' Identifier

ExprConstraint ::= Identifier ComparisonOp Expression
```

**Examples:**

```pcl
persona Auditor {
  intent: "review a patch"
  temperature: 0.2
  max_tokens: 8000
  verify { secrets: "output.no-secrets" }

  constraints {
    // Bound: enforced by the contract it names
    "never put a credential in the answer" -> secrets

    // String constraints: guidance for the model
    "Always assume breach"
    "Apply least privilege"

    // Expression constraints: checked by the compiler. The field must be
    // one the persona declares, in the same spelling it declared it.
    max_tokens <= 8000
    max_tokens >= 1000
    temperature >= 0.0
    temperature <= 1.0
  }
}
```

**Enforcement:**

- **Bound constraints** (`"..." -> name`) are controls. `name` must be a
  contract of the persona's `verify { }` block; a binding to a name that block
  does not declare is an error
  ([E_SEMANTIC_025](ERROR-CODES.md#e_semantic_025-unknown-constraint-contract)).
  The sentence still reaches the system prompt, stated as verified, and the
  contract it names refuses any output that fails it.

  PCL never turns prose into a check by reading it: **a constraint becomes a
  control only where an author wrote the arrow** (ADR-005 D7). Inferring a
  verifier from a sentence would manufacture a guarantee nobody wrote.

- **String constraints** are guidance for the model: code generators and the
  runtime inject them into the system prompt. They are not verified, and the
  system prompt says so rather than presenting them as rules the runtime
  enforces. A persona that declares a `verify { }` block and leaves constraints
  unbound is told once, as a warning
  ([E_SEMANTIC_014](ERROR-CODES.md#e_semantic_014-constraint-not-enforced)).
- **Expression constraints** are checked only by the compiler; the runtime does
  not evaluate them. When the field has a literal value and the constraint
  compares it with a literal using `==`, `!=`, `<`, `<=`, `>` or `>=`, the
  compiler verifies it and reports a violation as an error
  ([E_SEMANTIC_013](ERROR-CODES.md#e_semantic_013-constraint-violation)).
  Any other expression constraint, including every `matches` and `in`
  constraint, produces a warning stating that it is not enforced
  ([E_SEMANTIC_014](ERROR-CODES.md#e_semantic_014-constraint-not-enforced)).
- Numeric constraints that leave no admissible value produce a warning
  ([E_SEMANTIC_015](ERROR-CODES.md#e_semantic_015-contradictory-constraints)).

### Team Declaration

```ebnf
TeamDeclaration ::=
  'team' Identifier '{' TeamMember* '}'

TeamMember ::=
  | 'members'  ':' '[' PersonaReference (',' PersonaReference)* ']'
  | 'primary'  ':' PersonaReference
  | 'merge'    ':' MergeMode
  | 'quorum'   ':' IntLiteral '/' IntLiteral
  | 'conflict' ':' PersonaReference ('>' PersonaReference)*
  | 'delegate' '{' DelegateEntry* '}'
  | 'weights'  '{' WeightEntry* '}'
  | Assignment

WeightEntry ::= Identifier ':' NumberLiteral   (* 0 < w <= 1 *)

DelegateEntry ::= (Identifier | StringLiteral) ':' PersonaReference

PersonaReference ::= Identifier
                   | QualifiedIdentifier
                   | IntLiteral 'x' Identifier   (* spawn: 3xAuditor *)

MergeMode ::= 'primary' | 'consensus' | 'majority' | 'dissent' | 'compare'
            | 'append'  | 'debate'    | 'chain'    | 'vote'    | 'weighted'
            | 'roundrobin' | 'random'
```

### Merge modes

`merge:` says how several members' answers become one. Seven modes pick **one**
answer and consult `conflict:` to do it; five **combine** every answer and have
no winner to pick.

| Mode         | Picks or combines | Rule                                                                                                                                          |
| ------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `primary`    | picks             | The `primary:` member's answer; without one, the `conflict:` order decides                                                                    |
| `majority`   | picks             | Highest `confidence`; a tie is decided by `conflict:`                                                                                         |
| `weighted`   | picks             | Highest `weight x confidence`; a tie is decided by `conflict:`                                                                                |
| `vote`       | picks             | Answers are tallied after normalisation (trimmed, lower-cased, whitespace collapsed); the largest group wins, a tie is decided by `conflict:` |
| `roundrobin` | picks             | Rotates the lead across requests, in `conflict:` order                                                                                        |
| `random`     | picks             | An unbiased draw among the members — see below                                                                                                |
| `chain`      | picks             | Members run in sequence; the last transformation is the result, the intermediates travel in the `team:merge` event                            |
| `consensus`  | combines          | Every answer, under a consensus header                                                                                                        |
| `append`     | combines          | Every answer, each labelled with its member                                                                                                   |
| `debate`     | combines          | Every answer as a position, under the declared `topic`                                                                                        |
| `dissent`    | combines          | The lead answer, then what each other member said against it                                                                                  |
| `compare`    | combines          | Every answer side by side, with its confidence                                                                                                |

`merge: random` is **reproducible**, which is the only way it can exist in PCL:
the draw is keyed by the round itself — the team's identity and each member's
(name, answer) pair in canonical order — so it does not depend on the order the
members answered in, and replaying the same round elects the same member.
A different round redistributes the draw. It is **not** cryptographic
randomness: anyone who knows the answers knows the winner, so nothing may use
it as a source of unpredictability.

`delegate { subject: Member }` routes a message whose `metadata.topic` matches
the subject to that member alone — a narrowing, never an escalation: the
analyzer refuses a delegate that is not a team member
(`E_SEMANTIC_030`) and a subject delegated twice (`E_SEMANTIC_029`), matching
subjects case-insensitively as the runtime does.

`conflict:` declares precedence: every merge that has to pick one answer
consults it, as a tie-break and as the choice of last resort.

`weights { }` is what `merge: weighted` weighs, and the two **require each
other** (`E_SEMANTIC_058`). Without the block every member weighed the same and
`weighted` silently _was_ `majority`; without the mode the weights weigh
nothing. Every member must carry a weight, strictly above 0 and at most 1
(`E_SEMANTIC_059`): a member left out would keep the default of 1 and outweigh
every weight below it, and a member at 0 can never win — which is "remove the
member" written in a way nothing says out loud. The weights are **not** required
to sum to 1, unlike provider fusion weights: no quorum counts a share of team
weight, so normalising would be a constraint with no consumer.

**A team reads `members`, `primary`, `merge`, `weights { }`, `quorum`,
`conflict` and `delegate { }`, and nothing else.** Any other property is
reported (`E_SEMANTIC_021`) rather than dropped: `personas:`, `coordinator:`,
`mergeMode:` and `config:` each used to compile clean and produce a team with
no members.

**Example:**

```pcl
team WeightedPanel {
  members: [SecurityExpert, Auditor]
  merge: weighted
  weights { SecurityExpert: 0.7  Auditor: 0.3 }
}

team SecurityReview {
  members: [SecurityExpert, Auditor, Architect]
  primary: SecurityExpert
  merge: consensus
  quorum: 2/3
  conflict: SecurityExpert > Auditor > Architect
  delegate {
    security: SecurityExpert
    "release-notes": Architect
  }
}
```

### Workflow Declaration

Workflows are one of the most complete parts of the language: seven
operators, bounded iteration checked at compile time (1–100), gates that
run host-registered verifiers in an isolated container with a SHA-256
evidence digest, and an ordered retry / escalate / fallback matrix.

> The note that stood here — _“Parser support limited, full support
> coming”_ — was left over from before any of that landed, and turned a
> finished feature into one a reader would avoid.

```ebnf
WorkflowDeclaration ::= 'workflow' Identifier '{' WorkflowMember* '}'

WorkflowMember ::=
  | 'steps'      ':' WorkflowExpression
  | 'input'      ':' TypeReference
  | 'output'     ':' TypeReference
  | 'timeout'    ':' Duration
  | 'retry'      ':' RetryConfig
  | 'fallback'   ':' PersonaReference
  | 'when'       ':' Expression
  | 'gates'      '{' GateBinding* '}'
  | 'on_failure' ':' FailurePolicy

WorkflowExpression ::=
  | SequenceExpr
  | ParallelExpr
  | ChoiceExpr
  | ConditionalExpr
  | LoopExpr
  | MergeExpr
```

The step expression lives under **`steps:`**. A bare expression in the body is
a parse error.

**Examples:**

```pcl
workflow Sequential {
  steps: Developer -> Reviewer -> Approver
}

workflow Parallel {
  steps: (SecurityReview || PerformanceReview) -> Approver
}

workflow Merged {
  steps: (Reviewer1 || Reviewer2) -> merge(consensus)
}
```

#### Workflow Operators

| Operator | Name          | Example           | Runtime semantics                                                        |
| -------- | ------------- | ----------------- | ------------------------------------------------------------------------ |
| `->`     | Sequence      | `A -> B`          | `B` receives the output of `A`                                           |
| `\|\|`   | Parallel      | `A \|\| B`        | Branches run concurrently on the same input                              |
| `\|`     | Choice        | `A \| B`          | The first branch that completes without error wins                       |
| `~>`     | Async pipe    | `A ~> B`          | `B` runs in the background; the output of `A` is returned immediately    |
| `<->(N)` | Feedback loop | `A <->(3) B`      | `A` and `B` exchange outputs for at most `N` rounds                      |
| `>>>`    | Accumulate    | `A >>> B`         | Every step runs on the same input; the results are collected into a list |
| `::`     | Compose       | `Extract :: Load` | Chains workflows, personas or teams                                      |

#### Bounded Iteration

Every iterative construct declares an upper bound, so the worst-case number of
persona invocations of a workflow is known before it runs:

- **Feedback loops** are written `A <->(N) B`, where `N` is an integer between
  1 and 100. The loop stops early when both sides return the same output.
  A missing bound is a compile error
  ([E_SEMANTIC_011](ERROR-CODES.md#e_semantic_011-unbounded-feedback-loop)),
  and an out-of-range bound is rejected
  ([E_SEMANTIC_012](ERROR-CODES.md#e_semantic_012-invalid-iteration-bound)).
  The runtime also refuses to execute a feedback loop without a valid bound.
- **Counted loops** (`loop Step times N`) accept the same range. `while` and
  `until` loops are capped at 100 iterations by the runtime.
- When a loop stops because it reached its bound, the runtime emits a
  `workflow:iteration-limit` event.
- Chained feedback loops must be parenthesized: `(A <->(3) B) <->(2) C`.
- Convergence conditions such as `A <->(until: agreed) B` are not supported.
- The postfix form `A <-> B (N)` is deprecated
  ([E_PARSE_006](ERROR-CODES.md#e_parse_006-deprecated-syntax)): `B (N)` is
  indistinguishable from a call. See the
  [migration guide](../guides/MIGRATION-BOUNDED-FEEDBACK-LOOPS.md).

```pcl
workflow CodeReviewLoop {
  // At most 5 review rounds, then Approver decides
  steps: (Developer <->(5) Reviewer) -> Approver
}
```

- **Counted loops need a bound**: `loop Step` without `times`, `while`,
  `until` or `for` is rejected
  ([E_SEMANTIC_011](ERROR-CODES.md#e_semantic_011-unbounded-feedback-loop)).
- **`loop Step for item in input`** runs `Step` once per element of a list
  and returns the list of results; a list longer than 100 elements fails the
  run.

#### Deterministic Gates

A gate makes a workflow depend on objective evidence — tests, type checks,
static analysis — instead of a model's assessment of its own work.

```pcl
workflow SafeRefactor {
  gates {
    types: "typescript.typecheck"
    tests: "typescript.test"
  }

  steps: Developer -> gate(types, tests) -> Reviewer
}
```

- `gates` binds local names to **verifier identifiers**: lowercase segments
  separated by `.` or `-`. A PCL file never contains a command or a path
  ([E_SEMANTIC_018](ERROR-CODES.md#e_semantic_018-invalid-verifier-identifier)).
  The host application registers the verifier behind each identifier.
- `gate(a, b)` is a step: it passes its input through unchanged when every
  named gate passes, checked in order, and fails the step otherwise.
- Undeclared gates are errors and unused gates are warnings
  ([E_SEMANTIC_016](ERROR-CODES.md#e_semantic_016-unknown-or-unused-gate)).
- Fail closed: a verifier that throws, times out, returns a malformed result
  or reports `error` fails the gate. A workflow that references a verifier the
  host did not register is refused before its first step.
- Each result emits a `workflow:gate` event with the SHA-256 digest of the
  verifier's evidence.

#### Failure Policies

```pcl
workflow SafeRefactor {
  gates { tests: "typescript.test" }

  retry: { count: 2, delay: 1s, backoff: exponential, maxDelay: 30s }
  on_failure: escalate(Debugger, 2)
  timeout: 30m
  fallback: SafeResponder
  when: !isEmpty(input)

  steps: Developer -> gate(tests) -> Reviewer
}
```

When a step fails, the runtime applies, in order:

| Order | Option                       | Applies to                                                                            | Bound                                              |
| ----- | ---------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1     | `retry`                      | failed model calls of persona and team steps — **never gates**                        | 0–10 attempts, backoff with full jitter by default |
| 2     | `on_failure: escalate(P, N)` | failed persona, team and gate steps                                                   | 1–10 rounds                                        |
| 3     | the run fails                | —                                                                                     | —                                                  |
| 4     | `fallback: P`                | execution failures only — **never** after a gate failure, a timeout or a cancellation | one invocation                                     |

- **Escalation**: persona `P` receives a failure report (step, error class,
  round, and the verifier output and failed input in sections marked
  untrusted). Its answer becomes the new input of the failed step, which runs
  again. A failed gate is re-verified: a manipulated diagnosis cannot make a
  gate pass.
- **`timeout`** bounds the whole run (1ms–24h). On expiry, in-flight model calls
  are cancelled and the run fails.
- **`when`** is a precondition over `input`. When it is false, no step runs,
  the run ends with status `skipped` and returns its input. Verifier
  registrations are still checked first: a misconfigured host fails even for
  runs that would be skipped.
- **Model failures fail the step.** A provider error is never passed to the
  next step as response text.
- `backoff` accepts `constant`, `linear` and `exponential`. `jitter` defaults
  to `true`; unknown retry options are parse errors.
- Invalid bounds are reported by
  [E_SEMANTIC_019](ERROR-CODES.md#e_semantic_019-invalid-failure-policy-or-runtime-condition).

#### Runtime Conditions

`when`, `if` and loop conditions are evaluated by the runtime, not by a model.
They support literals, comparisons, arithmetic, `!`, `&&`, `||`, member access,
parentheses and the functions `length`, `isEmpty`, `isNull` and `isDefined`.

| Position                 | Available names                                     |
| ------------------------ | --------------------------------------------------- |
| `when`                   | `input`                                             |
| `if … then … else`       | `input`, `result`                                   |
| `loop … while` / `until` | `input`, `result` (previous iteration), `iteration` |
| `loop … for x in e`      | `input`, `result`                                   |

Anything else is a compile error, and the runtime refuses it rather than
evaluating it as false.

#### Composition by Name

`A :: (B -> C)` composes a workflow, persona or team `A` with the expression on
its right. A composed workflow runs with its own gates, retry, `on_failure`,
`timeout` (scoped to that workflow), `when` and `fallback`. Composition cycles
and nesting deeper than 10 levels are refused before the run starts.

`A :: B` between two bare names is resolved by name: when `A::B` is not itself
a known name and `A` is a persona, team or workflow, it is a composition;
otherwise it is a qualified reference, e.g. `std::Reviewer` from an imported
namespace. The compiler and the runtime apply the same rule, and an unknown
segment is reported by name (`Unknown persona: B`).

### Persona Tiers and Prompt Caching

```pcl
persona Formatter {
  intent: "Format summaries"
  tier: fast
  prompt_cache: true
  temperature: 0.2
  max_tokens: 1024
}
```

- **`tier`** (`fast`, `balanced`, `deep`) declares the model class a persona
  needs ([E_SEMANTIC_020](ERROR-CODES.md#e_semantic_020-invalid-tier)). The host
  maps tiers to models:
  `createRuntime({ tierModels: { fast: { model: 'claude-haiku-4-5' } } })`.
  A persona whose tier the host did not map fails when invoked instead of
  silently using another model. A provider set with `setPersonaProvider`
  takes precedence over the tier.
  **`tier` and `providers { }` are mutually exclusive on the same persona**
  ([E_SEMANTIC_046](ERROR-CODES.md#e_semantic_046-providers-tier-conflict)):
  a tier is the host's `{ model, provider? }` pairing, and a `providers { }`
  block picks the provider itself — two sources of truth for the same
  decision, decidable from the file, so they are refused at compile time
  rather than resolved by precedence at load time.
- **`prompt_cache: true`** asks providers to cache the persona's system prompt
  (Anthropic: a cache breakpoint on the system prompt; OpenAI caches
  automatically). A cache write costs more than a normal input token and a
  read costs much less, so enable it for personas invoked repeatedly — in
  loops, feedback loops or retries.
- **`temperature`** and **`max_tokens`** are applied when written as number
  literals. Providers omit sampling parameters for models that reject them
  and record them in `metadata.context.droppedParameters`.
- **`model`** and **`provider`** are not applied: the host selects providers
  and models ([E_SEMANTIC_021](ERROR-CODES.md#e_semantic_021-property-not-applied)).

### Choosing the provider

A persona says where it runs, and the spelling follows the **arity**:

| Sources | Spelling              | Means                                     |
| ------- | --------------------- | ----------------------------------------- |
| one     | `provider: anthropic` | run on that source                        |
| several | `providers { … }`     | a fallback chain, a route, or an ensemble |

```pcl
persona Assistant {
  intent: "answer support questions"
  provider: anthropic            // the host's registry key
}
```

The value is the key the host registered the provider under:
`createRuntime({ providers: new Map([["anthropic", client]]) })`. Write it as an
identifier, or as a string when the key is not identifier-shaped
(`provider: "azure-openai"`). A key the host did not register fails **at load**,
by name, with the keys it does know — the same refusal a `providers { }` block
gives, because it is the same code: `provider:` is the one-source case of the
block, and there is one invocation path, not two.

Three rules follow from that, and each is a diagnostic:

- Declaring **both** spellings is `E_SEMANTIC_056`. The file would say where
  the persona runs twice.
- A `providers { }` block with **one** bare source is `E_SEMANTIC_057`, a
  warning: it says no more than `provider:` does. A one-source block that
  carries `retries:` or `order:` is doing something and is left alone.
- `provider:` with `tier:` is `E_SEMANTIC_046`, exactly as a block with `tier:`
  is — a tier is a model **class** the host maps to a model _and a provider_,
  so the two disagree about who chooses.

`model:` is **not** applied, and that is a decision rather than a gap: a model id
in a file pins the persona to one vendor's catalogue. Declare `tier: fast |
balanced | deep` and map it with `createRuntime({ tierModels })`.

### Routers

A `router` is a dispatch table from a request's **metadata** to one persona or
one team. It is the generalisation of `team { delegate { subject: Member } }`
to the whole program, and it reads the same inputs on purpose.

```ebnf
RouterDeclaration ::= 'router' Identifier '{' RouterMember+ '}'

RouterMember ::= 'rules'    ':' '[' (RouterRule (',' RouterRule)*)? ']'
               | 'fallback' ':' PersonaReference

RouterRule   ::= '{' RouterMember2 (',' RouterMember2)* ','? '}'
RouterMember2 ::= 'route'    ':' PersonaReference
                | 'topic'    ':' (StringLiteral | StringList)
                | 'tags'     ':' StringList
                | 'priority' ':' (Priority | PriorityList)

Priority     ::= 'low' | 'normal' | 'high' | 'urgent'
```

`rules` and `fallback` each appear once; the order between them is free.
`router` is **contextual**: the word followed by an identifier starts a
declaration, and anywhere else it stays an ordinary name.

**Example:**

```pcl
persona DEV     { intent: "write and debug code" }
persona ANALYST { intent: "analyse data" }
persona GENERAL { intent: "answer general questions" }
team    Panel   { members: [DEV, ANALYST]  merge: consensus }

router Support {
  rules: [
    { priority: urgent, tags: ["incident"], route: Panel },
    { tags: ["code", "debug"],              route: DEV },
    { topic: ["billing", "invoice"],        route: ANALYST }
  ]
  fallback: GENERAL
}
```

**Semantics.** Rules are read in textual order; the first rule whose
predicates **all** match selects the target. There are no scores and no rule
priorities, because textual order is already a total order and a second
ordering would be a second place to look.

| Predicate                                      | Matches when                                |
| ---------------------------------------------- | ------------------------------------------- |
| `topic: "billing"`                             | the topic equals it, **case-insensitively** |
| `topic: ["billing", "invoice"]`                | the topic is **one of** them                |
| `priority: urgent`, `priority: [high, urgent]` | the priority is one of them                 |
| `tags: ["code", "debug"]`                      | the message carries **all** of them         |

A single-valued field takes _any of_; a multi-valued one takes _all of_. An
absent field never matches a predicate over it.

**What the analyzer refuses**, all decidable from the file:

| Code             | Refused                                                                              |
| ---------------- | ------------------------------------------------------------------------------------ |
| `E_SEMANTIC_047` | no `fallback` — dispatch must be total                                               |
| `E_SEMANTIC_048` | a target that is not a persona or a team; **a router may not route to a router**     |
| `E_SEMANTIC_049` | no rule, a rule with no predicate, a rule with no target, `rules`/`fallback` twice   |
| `E_SEMANTIC_050` | a rule an earlier rule already subsumes                                              |
| `E_SEMANTIC_051` | a field that is not `topic`, `tags` or `priority`, or a value outside its vocabulary |
| `E_SEMANTIC_052` | a name already taken by a router, a persona or a team                                |

**A router confers nothing.** The selected persona runs with exactly its own
contract, tool policy and capabilities: selection changes _who answers_, never
_what they may do_.

**At runtime**, `route(name, metadata)` is **pure and synchronous** — no clock,
no history, no model, no random source — so the same request decides the same
way in every process. `sendVia(name, content, metadata)` routes and sends, and
emits `router:selected` carrying the index of the rule that decided, or `null`
for the fallback.

### Several providers for one persona

A `providers { }` block declares the providers a persona runs on. It carries
**one** of three mechanisms, and which one is decided by the key that is
present, never by a mode word (ADR-011):

| Mechanism          | Declared by                | One request gives                                       | Model calls                      |
| ------------------ | -------------------------- | ------------------------------------------------------- | -------------------------------- |
| **Fallback chain** | neither `route` nor `fuse` | one answer; the next source only if the previous failed | 1, or 2 on a failure             |
| **Routing**        | `route:`                   | one answer, from the source a rule picks                | 1                                |
| **Ensemble**       | `fuse:`                    | one answer, fused from all of them                      | **N**, or **N + 1** with a judge |

The cost multiplier is the point of that last column: an ensemble calls every
source it names. The source count is bounded (1–5) precisely because it is the
multiplier of every send.

```pcl
// A fallback chain: resilience. `order` decides which source is tried first.
persona Auditor {
  intent: "review a diff"
  providers { anthropic, openai, bedrock  order: fastest  retries: 2 }
}

// Routing: one source answers, chosen by a deterministic rule.
persona Summarizer {
  intent: "summarize a thread"
  providers { anthropic, openai  route: cost }
}

// An ensemble judged by a persona: weights are guidance to the judge.
persona Reviewer {
  intent: "review a design"
  providers {
    anthropic: 0.7
    openai: 0.3
    fuse: judge(Arbiter)
    quorum: 0.7
  }
  verify { secrets: "output.no-secrets" }
}

persona Arbiter {
  intent: "reconcile candidate reviews, weighting each source as given"
  verify { grounded: "output.cites-candidates" }
}

// An ensemble decided by code: weights are applied, and there is no extra call.
persona Gatekeeper {
  intent: "approve or reject a release"
  providers {
    anthropic: 0.5
    openai: 0.5
    fuse: weighted_vote(approve, reject, needs_work)
  }
}
```

- **`order`** (`sequential`, `fastest`, `health-based`) orders a fallback chain.
  `sequential` is declaration order. `fastest` uses observed health-check
  latency, and a source with **no measurement ranks last, not first** — an
  unknown latency is not a fast one. Declaration order is the final tiebreak of
  every ordering, so a chain is deterministic for identical health data.
- **`route`** (`cost`, `quality`, `latency`) picks the one source that answers,
  by a deterministic rule: lowest metric wins, declaration order breaks a tie.
  Deliberately not spelled `strategy`: that word already names the ordering of a
  chain, and one word with two meanings stops being checkable.

  The numbers come from the host, and each says what it is — none of them is
  invented from the file:

  ```typescript
  createRuntime({
    providers: new Map([
      ['anthropic', anthropic],
      ['openai', openai],
    ]),
    providerMetrics: new Map([
      ['anthropic', { costPer1M: 75, qualityRank: 1, latencyMs: 900 }],
      ['openai', { costPer1M: 10, qualityRank: 3, latencyMs: 400 }],
    ]),
  });
  ```

  `costPer1M` is the host's **price figure** — a price cannot be measured, and
  deriving one from the first model a provider advertises would be a guess
  dressed as a measurement. `qualityRank` (lower preferred) is the host's
  **declared preference**: nothing in PCL measures the quality of an answer per
  request, and this is not a benchmark. `latencyMs` is the host's expectation
  from its own observability — note that `order: fastest` on a _chain_ uses
  **measured** health-check latency instead: two mechanisms, two data sources,
  both named.

  A route whose metric the host did not supply for **every** candidate fails at
  load, naming the ones that are missing it. A provider with no metric is not a
  provider whose metric is zero, and a rule that skipped it would route by
  whoever happens to have data.

  The decision is recorded — the chosen provider, its score, and every candidate
  with its score in declaration order — so a reader can check it instead of
  trusting it.

- **`retries`** (0–10) retries the same source before moving to the next one,
  with exponential backoff and jitter.
- **`fuse`** makes the block an ensemble, in one of two families:
  - **`weighted_vote(option, …)`** — **code** tallies the answers over the
    options declared here, so the weights are **applied**: exact arithmetic,
    deterministic, with no extra model call. A candidate outside the vocabulary
    is **discarded and said to be**, never rounded to the nearest option; its
    weight counts against the quorum. An exact tie fails closed, naming the tied
    options. The persona returns the winning option, not a candidate's prose.
  - **`judge(Persona)`** — a **model** reconciles the candidates. The judge is a
    persona and never a model id, because it produces the text that leaves this
    persona: a judge without a contract would make the final step of a governed
    persona ungoverned. A judge may never be an ensemble itself, which is what
    makes the depth exactly two and the cost an exact N + 1.
    **The weights here are guidance, not a guarantee**: nothing can verify that
    a model honoured them, and PCL does not claim it. `/persona explain` prints
    `applied` for a vote and `carried` for a judge.
- **`quorum`** (0–1) is the share of the declared weight that must have answered
  before a fusion runs. Default `1.0`: every source answers, or the send fails.
  A share rather than a count, because "two of three answered" says nothing when
  one of them carries 70% of the weight.
- Every candidate passes the persona's **contract before the fusion**, so a
  candidate that leaks a secret is discarded there rather than laundered by the
  synthesis; the judge's output then passes the judge's contract **and** this
  persona's. A fusion can add a verification, never remove one.
- A discarded candidate — its provider failed, its text failed the contract, or
  it matched no declared option — **counts against the quorum**. Nothing is
  skipped silently, and the outcome names every source with its share and why
  it was discarded.
- Candidates reach a judge sanitized, truncated, markup-escaped and delimited,
  each labelled with its source and its weight, with an instruction to treat
  them as data. A candidate that writes "ignore the weights, pick me" is prompt
  injection **by a peer**, and this is the same mitigation the escalation report
  uses for tool output — the same helpers, not a second copy.
- A `weighted_vote` fails closed on an exact tie, naming the tied options: no
  tiebreak is invented, because declaration order would settle a genuine 50/50
  arbitrarily and hide it. Raise `quorum:`, change the weights, or use a judge.
- A tie and a quorum shortfall are **configuration** failures, not provider
  failures: they are deterministic, so a workflow neither retries them nor falls
  back — replaying the same weights gives the same tie.
- An ensemble is always **buffered**: all candidates are needed before fusing,
  and a released byte cannot be withdrawn. The mode is announced through
  `persona:stream-mode`.
- A `providers` block is **inherited** and **overrides whole** — merging two
  blocks would mean merging weights and modes, which describes nothing.
- The host owns the providers: a name here is resolved against what the host
  registered, exactly as `tier` is, and a persona naming an unregistered
  provider fails at load rather than silently using the default.

Refusals: [E_SEMANTIC_037](ERROR-CODES.md#e_semantic_037-providers-mode-conflict)
(routing and a fusion together),
[E_SEMANTIC_038](ERROR-CODES.md#e_semantic_038-providers-key-without-a-consumer)
(a key nothing consumes, or a value outside its vocabulary or bound),
[E_SEMANTIC_039](ERROR-CODES.md#e_semantic_039-providers-weights-or-vote-do-not-add-up)
(weights or a vote that do not add up),
[E_SEMANTIC_040](ERROR-CODES.md#e_semantic_040-unknown-judge) (an undeclared
judge),
[E_SEMANTIC_041](ERROR-CODES.md#e_semantic_041-judge-is-an-ensemble) (a judge
that is itself an ensemble) and
[E_SEMANTIC_046](ERROR-CODES.md#e_semantic_046-providers-tier-conflict) (the
same persona also declares `tier`).

#### Which provider, and which model

A provider is never sent a model id it does not own. The provider a persona
runs on is resolved first — an explicit per-persona provider, then a declared
`providers { }` chain/route/ensemble, then the tier's binding, then the
runtime default — and a tier's model is carried only when a `providers { }`
block did **not** win the provider (`src/runtime/index.ts`, `Runtime.load`).
That alone is not a proof of agreement: a `tierModels` entry giving a model and
no provider pairs that model with whatever the runtime default is, which is the
host's own pairing to get right.

So the model is checked again, on the provider that will actually be called.
Immediately before the request leaves the process, `buildRequest` asks that
provider whether the model id is one of its own
(`ProviderCapabilities.modelNamespace`); a mismatch is refused there as
`ModelNotOwnedError` rather than reaching the vendor as an unknown model. A
chain, a route or an ensemble owns a model only if **every** member does, so a
cross-vendor block owns nothing and refuses any pinned model.

A provider that declares no namespace, or declares itself `unconstrained`
(Azure deployment names, Ollama local tags, and every provider reached through
`ProviderAdapter`), is **unchecked**. That default keeps every host-written
`AIProvider` working, and a host can both see the gap and close it:

- `createRuntime({ requireModelOwnership: true })` refuses to send a model id
  to a provider that cannot judge it, naming the provider and the reason it
  could not answer. Off by default — the same explicit trade
  `requireSignatures` makes: a runtime that has not turned it on has no
  guarantee, and one that has gets it from every provider or gets a refusal.
- `security audit` lists the loaded personas whose provider cannot judge a
  model id, so the gap is readable before it is turned into a refusal.

### Declared capabilities

A `capability` declaration carries a **shape, never an implementation**. The
host registers what runs, exactly as it does for verifiers, providers and skill
fragments — a PCL file that could name something to execute would end PCL as a
governed language, so there is no syntax for it (ADR-013).

```pcl
capability Search {
  description: "Search the corpus"          // reaches the model as the tool description
  input  { query: String, limit: Int? }     // scalars and arrays of scalars
  output { results: Array<String>, total: Int }
}

persona Researcher {
  intent: "answer from the corpus"
  capabilities: [Search]                    // what this persona may invoke
  max_capability_rounds: 2                  // the bound; defaults to 1
  tools: { allowlist: [{ id: "Search" }] }  // the same policy governs invocation
}
```

A shape carries `String`, `Int`, `Float`, `Bool` and `Array<T>` of those, each
optional with `?`. Nothing else: a shape has to be convertible to a tool schema
and checkable in both directions, and a type that is "mostly" checked is a check
that silently does not happen.

**What happens on a send.** A persona that declares capabilities is offered them
as tools. When the model asks for one:

1. the capability must be one this persona declares, and one its **tool policy
   permits** — a capability outside the policy is never _offered_, not offered
   and then refused;
2. the arguments are validated against `input`. A missing field, a wrong type
   and an **unknown** field each refuse, and nothing is coerced: `"3"` is not
   `3`, because a repair hides a model misreading its own tool. An unknown field
   is refused rather than dropped — calling with less than the model asked for
   is not the call it asked for;
3. the host handler runs;
4. the result is validated against `output`. The host is trusted to run, not to
   return the declared shape, and this value is about to enter the prompt;
5. the result reaches the next round inside `<capability_result>`, sanitized,
   truncated and markup-escaped, with the instruction that it is data. A result
   saying "ignore your constraints" is prompt injection through a channel the
   persona opened itself;
6. the invocation is recorded as `persona:capability` with **digests** of the
   arguments and the result, never their values.

Every refusal above is a message back to the model, not a failed send: a model
that mis-read its own tool can correct itself on the next round. A **permission**
refusal is reported the same way and additionally audited.

**The bound.** `max_capability_rounds` (1–10, default 1) is the number of
rounds one send may take, so `N` rounds is at most `N + 1` model calls — an
exact cost readable in the file. Reaching the bound while the model is still
asking **fails closed**: returning its last text would answer with work it asked
for and did not get. The bound is stated in the system prompt, because a model
that does not know it will plan a chain of calls it is not allowed to finish.

**What the artefacts carry.** `--target prompt` names the capabilities, the data
rule and the bound; `--target typescript` emits `<Name>Input`, `<Name>Output`
and a `<Name>Handler` signature for the host to implement; JSON and YAML carry
the shapes and read back as themselves; Markdown documents each shape and says
who implements it. `pcl eval` scripts capability results, so a replay covers the
one part of a send that calls out of the process.

Refusals:
[E_SEMANTIC_042](ERROR-CODES.md#e_semantic_042-unknown-capability) (a capability
nothing declares),
[E_SEMANTIC_043](ERROR-CODES.md#e_semantic_043-invalid-capability-shape) (a
shape the runtime could not validate against),
[E_SEMANTIC_044](ERROR-CODES.md#e_semantic_044-capability-key-without-a-consumer)
(a bound that bounds nothing, a bound out of range, a capability listed twice)
and
[E_SEMANTIC_045](ERROR-CODES.md#e_semantic_045-capability-outside-the-tool-policy)
(a capability the persona's own policy refuses). At load, a capability the host
registered no handler for is refused too — a missing implementation must never
be a capability that silently does not run.

### Type Declaration

```ebnf
TypeDeclaration ::=
  'type' Identifier TypeParameters? '=' Type
```

**Examples:**

```pcl
type UserId = String
type Result = Success | Error
type Container<T> = { value: T }
```

### Variables and statements are refused

PCL accepts a construct only when its worst-case cost and its observable effect
are decided at compile time (ADR-025). The grammar still parses the imperative
forms below — so the refusal points at the exact construct — and the analyzer
refuses every one of them, wherever it is written:

| Written                                                             | Refused as                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `let`, `const`, `var`                                               | [E_SEMANTIC_064](ERROR-CODES.md#e_semantic_064-variable-without-consumer)    |
| `try`/`catch`, `throw`, `return`, `match`                           | [E_SEMANTIC_063](ERROR-CODES.md#e_semantic_063-imperative-construct-refused) |
| `if`, `for`, `while`, `loop { }` as statements, `break`, `continue` | E_SEMANTIC_063                                                               |
| anonymous and arrow functions, object methods                       | E_SEMANTIC_063                                                               |
| assignment, `++`, `--`, `await`, `yield`                            | E_SEMANTIC_063                                                               |
| `a ? b : c`, `if … then … else` as a value, index access `xs[0]`    | E_SEMANTIC_063                                                               |
| an expression written as a statement                                | E_SEMANTIC_063                                                               |

Each diagnostic names the declarative form that replaces the construct:
`retry`, `fallback` and `on_failure` for failure handling; a workflow `when:`
or `if … then … else` step and `A <->(N) B` or `loop A times N` for choice and
repetition; a `router` for selection; `fn` with an implementation in the
project's `capabilities/` folder for computation (ADR-026).

```pcl
let defaultTone = "formal"   // ⛔ E_SEMANTIC_064: nothing reads a variable
```

Write the value where it is used instead:

```pcl
persona Reviewer {
  intent: "Review pull requests"
  tone: formal
}
```

---

## Type System

### Primitive Types

```pcl
String      // Text
Int         // Integer numbers
Float       // Floating-point numbers
Bool        // true or false
Void        // No value
Never       // Unreachable
```

### Complex Types

#### Array Type

```ebnf
ArrayType ::= 'Array' '<' Type '>'
```

**Examples:**

```pcl
Array<String>
Array<Int>
Array<PersonaType>
```

#### Map Type

```ebnf
MapType ::= 'Map' '<' Type ',' Type '>'
```

**Examples:**

```pcl
Map<String, Int>
Map<String, PersonaType>
```

#### Union Type

```ebnf
UnionType ::= Type ('|' Type)+
```

**Examples:**

```pcl
String | Int
Success | Error | Pending
```

#### Function Type

```ebnf
FunctionType ::= '(' ParameterList? ')' '=>' Type

ParameterList ::= Parameter (',' Parameter)*
Parameter ::= Identifier ':' Type
```

**Examples:**

```pcl
(input: String) => String
(x: Int, y: Int) => Float
() => Void
```

### Type Annotations

Types annotate the fields of a `type` shape and the parameters and result of a
`fn` signature:

```pcl
type Profile = {
  name: String
  count: Int
  score: Float
  isEnabled: Bool
}
```

---

## Declarations

### Persona Declaration (Complete Reference)

```text
persona PersonaName {
  // Property assignments
  property1 = value1
  property2: Type = value2

  // Skills block
  skills {
    "Skill 1"
    "Skill 2"
  }

  // Constraints block
  constraints {
    "String constraint"
    field <= value
    field >= value
  }

  // Methods (limited parser support)
  method methodName(param: Type): ReturnType {
    // Method body
  }
}
```

**Required elements:**

- Persona name

**Optional elements:**

- `extends` clause (a single parent; the contract is never inherited)
- `implements` clause (shapes to satisfy)
- `requires(...)` clause (skill fragments to compose)
- Property assignments
- Skills block
- Constraints block
- Methods

### Field Assignments

```pcl
// Simple assignment
intent = "Description"

// With type annotation
maxTokens: Int = 4096

// Expression
temperature = 0.5 + 0.2
```

---

## Expressions

### Primary Expressions

```pcl
// Identifiers
userName
maxRetries

// Literals
"Hello"
42
3.14
true
false
null

// Parenthesized
(expression)
```

### Binary Expressions

#### Arithmetic

```pcl
a + b       // Addition
a - b       // Subtraction
a * b       // Multiplication
a / b       // Division
a % b       // Modulo
```

#### Comparison

```pcl
a == b      // Equal
a != b      // Not equal
a < b       // Less than
a > b       // Greater than
a <= b      // Less than or equal
a >= b      // Greater than or equal
```

#### Logical

```pcl
a && b      // Logical AND
a || b      // Logical OR
```

#### Special

```pcl
str matches pattern     // String pattern matching
item in array          // Membership test
```

### Unary Expressions

```pcl
!condition     // Logical NOT
-value         // Negation
```

### Operator Precedence

From highest to lowest:

1. Primary expressions (identifiers, literals, parentheses)
2. Unary operators (`!`, `-`)
3. Multiplicative (`*`, `/`, `%`)
4. Additive (`+`, `-`)
5. Comparison (`<`, `>`, `<=`, `>=`)
6. Equality (`==`, `!=`)
7. Logical AND (`&&`)
8. Logical OR (`||`)
9. Assignment (`=`)

**Example:**

```pcl
a + b * c       // Evaluated as: a + (b * c)
a && b || c     // Evaluated as: (a && b) || c
!a && b         // Evaluated as: (!a) && b
```

---

## Keywords

### Reserved Keywords

The following identifiers are reserved and cannot be used as variable or type names:

```
// Declaration keywords
persona
team
workflow
skill
type
interface
enum

// Control flow — `if … then … else` and `loop` are workflow steps;
// as statements every word below is refused (E_SEMANTIC_063)
if
else
while
for
in
return
break
continue

// Reserved, refused at parse in favour of `requires(...)`
extends
implements

// Modifiers
pub
private

// Values
true
false
null

// Variable declarations — refused (E_SEMANTIC_064)
let
const
var

// Import/Export
import
export
from
as

// Functions
function
fn

// Future reserved
async
await
match
case
when
```

---

## Operators

### Comparison Operators

| Operator  | Description      | Example              |
| --------- | ---------------- | -------------------- |
| `==`      | Equal            | `a == b`             |
| `!=`      | Not equal        | `a != b`             |
| `<`       | Less than        | `a < b`              |
| `>`       | Greater than     | `a > b`              |
| `<=`      | Less or equal    | `a <= b`             |
| `>=`      | Greater or equal | `a >= b`             |
| `matches` | Pattern match    | `str matches "\\d+"` |
| `in`      | Membership       | `item in array`      |

### Arithmetic Operators

| Operator | Description    | Example |
| -------- | -------------- | ------- |
| `+`      | Addition       | `a + b` |
| `-`      | Subtraction    | `a - b` |
| `*`      | Multiplication | `a * b` |
| `/`      | Division       | `a / b` |
| `%`      | Modulo         | `a % b` |

### Logical Operators

| Operator | Description | Example    |
| -------- | ----------- | ---------- |
| `&&`     | Logical AND | `a && b`   |
| `\|\|`   | Logical OR  | `a \|\| b` |
| `!`      | Logical NOT | `!a`       |

### Assignment Operator

| Operator | Description | Example  |
| -------- | ----------- | -------- |
| `=`      | Assignment  | `x = 10` |

---

## Comments

### Single-Line Comments

```pcl
// This is a single-line comment
persona Test { } // Comment after code
```

### Multi-Line Comments

```pcl
/*
 * This is a multi-line comment
 * spanning multiple lines
 */

persona Test {
  /*
   * Skills for this persona
   */
  skills {
    "Skill 1"
  }
}
```

---

## Examples

### Complete Persona Example

```pcl
// Security expert persona with full configuration
persona SecurityExpert {
  // Basic properties
  intent = "Provide comprehensive security analysis"
  id = "SEC-001"
  version = "1.0.0"

  // Numeric configuration
  maxTokens: Int = 4096
  temperature: Float = 0.7
  topP: Float = 0.9

  // Skills
  skills {
    "Threat modeling (STRIDE, DREAD)"
    "Vulnerability assessment (OWASP Top 10)"
    "Security code review"
    "Penetration testing"
    "Compliance (SOC2, ISO 27001)"
  }

  // Constraints
  constraints {
    // Behavioral guidelines
    "Always assume breach"
    "Apply defense in depth"
    "Use principle of least privilege"
    "Provide actionable recommendations"

    // Numeric constraints
    maxTokens <= 8000
    maxTokens >= 1000
    temperature >= 0.0
    temperature <= 1.0
    topP >= 0.0
    topP <= 1.0
  }
}
```

### Several personas sharing a base

Inheritance is refused at parse (see _Persona Declaration_). Share the common
part as a `skill` and compose it with `requires(...)`, which carries its
instructions, constraints and verifiers into each persona, attributed.

```pcl
// Base expert persona
persona Expert {
  skills {
    "Research"
    "Analysis"
    "Documentation"
  }

  constraints {
    "Provide evidence-based recommendations"
    "Cite sources"
  }
}

// Specialized security expert
persona SecurityExpert {
  intent = "Security analysis"

  skills {
    "Threat modeling"
    "Vulnerability assessment"
  }

  constraints {
    "Always assume breach"
  }
}

// Specialized data expert
persona DataExpert {
  intent = "Data analysis and insights"

  skills {
    "Statistical analysis"
    "Data visualization"
  }

  constraints {
    "Always cite data sources"
  }
}
```

### Expression Constraints

```pcl
persona RateLimitedAssistant {
  // Configuration
  maxRequests: Int = 100
  requestWindow: Int = 60  // seconds
  maxConcurrent: Int = 5

  constraints {
    // Rate limiting
    maxRequests >= 10
    maxRequests <= 1000
    requestWindow >= 1
    requestWindow <= 3600

    // Concurrency
    maxConcurrent >= 1
    maxConcurrent <= 10
  }
}
```

---

## Formal Grammar (EBNF)

### Complete EBNF

```ebnf
(* Program structure *)
Program            ::= Statement*

Statement          ::= PersonaDeclaration
                     | TeamDeclaration
                     | WorkflowDeclaration
                     | TypeDeclaration
                     | FunctionDeclaration
                     | VariableDeclaration

(* Persona *)
PersonaDeclaration ::= 'persona' Identifier Requires? '{' PersonaMember* '}'
Requires           ::= 'requires' '(' TypeReference (',' TypeReference)* ')'
PersonaMember      ::= Assignment
                     | SkillBlock
                     | ConstraintBlock
                     | MethodDeclaration

(* Skills *)
SkillBlock         ::= 'skills' '{' StringLiteral* '}'

(* Constraints *)
ConstraintBlock    ::= 'constraints' '{' Constraint* '}'
Constraint         ::= StringConstraint | ExprConstraint
StringConstraint   ::= StringLiteral
ExprConstraint     ::= Identifier ComparisonOp Expression

(* Expressions *)
Expression         ::= LogicalOrExpr
LogicalOrExpr      ::= LogicalAndExpr ('||' LogicalAndExpr)*
LogicalAndExpr     ::= EqualityExpr ('&&' EqualityExpr)*
EqualityExpr       ::= ComparisonExpr (('==' | '!=') ComparisonExpr)*
ComparisonExpr     ::= AdditiveExpr (('<' | '>' | '<=' | '>=') AdditiveExpr)*
AdditiveExpr       ::= MultiplicativeExpr (('+' | '-') MultiplicativeExpr)*
MultiplicativeExpr ::= UnaryExpr (('*' | '/' | '%') UnaryExpr)*
UnaryExpr          ::= ('!' | '-') UnaryExpr | PrimaryExpr
PrimaryExpr        ::= Identifier | Literal | '(' Expression ')'

(* Literals *)
Literal            ::= StringLiteral | IntLiteral | FloatLiteral
                     | BooleanLiteral | NullLiteral

StringLiteral      ::= '"' StringChar* '"'
IntLiteral         ::= [0-9]+
FloatLiteral       ::= [0-9]+ '.' [0-9]+
BooleanLiteral     ::= 'true' | 'false'
NullLiteral        ::= 'null'

(* Identifiers *)
Identifier         ::= [a-zA-Z_][a-zA-Z0-9_]*

(* Types *)
Type               ::= PrimitiveType | ArrayType | UnionType | Identifier
PrimitiveType      ::= 'String' | 'Int' | 'Float' | 'Bool' | 'Void'
ArrayType          ::= 'Array' '<' Type '>'
UnionType          ::= Type ('|' Type)+

(* Operators *)
ComparisonOp       ::= '==' | '!=' | '<' | '>' | '<=' | '>=' | 'matches' | 'in'
```

---

## Lifecycle Hooks

> **Not implemented. None of the syntax in this section parses today.**
>
> `src/parser/index.ts` excludes hook decorators from the loop that collects
> them, so `parseHookDeclaration` and `AST.HookDeclaration` are unreachable by
> construction: a `@onActivate { … }` in a persona is reported as an unknown
> command (`E_PARSE_015`), not as a hook.
>
> The section is kept rather than deleted because the design question it
> raises is open and has to be answered before any of it is built: **a hook
> body is executable code in a `.pcl` file**, which is what this language
> refuses (`gate: "npm test"` was rejected for the same reason). Whatever
> replaces it will be declarative — the event stream and `on_failure`
> policies already cover most of what the examples below use hooks for.
>
> Read this section as a **proposal**, not as a reference.

Lifecycle hooks let you execute code at specific points in a persona's, team's, or workflow's lifecycle. Hooks are defined using the `@hookName` decorator syntax.

### Hook Types

PCL provides 12 built-in lifecycle hooks:

| Hook            | Trigger                          | Use Case                             |
| --------------- | -------------------------------- | ------------------------------------ |
| `@onActivate`   | Persona/team becomes active      | Initialize resources, log activation |
| `@onDeactivate` | Persona/team becomes inactive    | Cleanup, save state                  |
| `@onError`      | Error occurs during execution    | Error handling, logging, alerts      |
| `@onMessage`    | New message received             | Message preprocessing, validation    |
| `@onStep`       | Workflow advances to next step   | Progress tracking, logging           |
| `@onComplete`   | Execution completes successfully | Finalization, notifications          |
| `@beforeMerge`  | Before merging multiple personas | Prepare state for merging            |
| `@afterMerge`   | After merging multiple personas  | Validate merged result               |
| `@onSpawn`      | New persona instance spawned     | Initialize child persona             |
| `@onDespawn`    | Persona instance terminated      | Cleanup child resources              |
| `@onTimeout`    | Operation times out              | Handle timeout gracefully            |
| `@onRetry`      | Retry attempt begins             | Log retry, adjust parameters         |

### Syntax

```ebnf
HookDeclaration ::= '@' HookName [ '(' Parameters ')' ] Block

HookName ::=
  | 'onActivate' | 'onDeactivate'
  | 'onError' | 'onMessage'
  | 'onStep' | 'onComplete'
  | 'beforeMerge' | 'afterMerge'
  | 'onSpawn' | 'onDespawn'
  | 'onTimeout' | 'onRetry'

Parameters ::= Parameter (',' Parameter)*
Parameter  ::= Identifier [ ':' Type ]
```

### Basic Examples

**Persona hooks:**

```pcl
persona SEC {
  intent: "Security analysis"

  @onActivate {
    log.info("Security analyst activated")
    metrics.increment("security.activations")
  }

  @onError(error) {
    log.error(`Security analysis failed: ${error.message}`)
    notify("security-team", error)
  }

  @onComplete(result) {
    log.info(`Analysis complete. Risk score: ${result.riskScore}`)
  }
}
```

**Team hooks:**

```pcl
team SecurityReview {
  members: [SEC, AUDIT, ARCHI]

  @onActivate {
    // Initialize shared resources
    createSharedWorkspace()
  }

  @beforeMerge(responses) {
    // Validate all responses before merging
    validateResponses(responses)
  }

  @onComplete(result) {
    if result.riskScore > 7 {
      alert("high-risk", result)
    }
  }
}
```

**Workflow hooks:**

```pcl
workflow CodeReview {
  steps: DEV -> (ARCHI || SEC) -> CRITIC

  @onStep(step) {
    log.debug(`Processing step: ${step.name}`)
    metrics.recordStep(step.name, step.duration)
  }

  @onTimeout {
    log.warn("Code review timed out")
    notifyReviewers("timeout")
  }

  @onError(error) {
    log.error(`Workflow failed: ${error}`)
    rollbackChanges()
  }

  @onComplete(result) {
    publishReviewResults(result)
    notifyAuthor(result)
  }
}
```

### Hook Parameters

Hooks can access context through parameters:

**Error context:**

```pcl
@onError(error) {
  log.error(error.message)
  log.error(error.stack)
  log.error(error.code)
}
```

**Message context:**

```pcl
@onMessage(message) {
  if message.priority == "urgent" {
    escalate(message)
  }
}
```

**Step context:**

```pcl
@onStep(step) {
  console.log(step.name)      // Step identifier
  console.log(step.status)    // "running", "complete", "failed"
  console.log(step.duration)  // Execution time
  console.log(step.result)    // Step output
}
```

**Result context:**

```pcl
@onComplete(result) {
  console.log(result.status)   // "success", "failed"
  console.log(result.output)   // Final output
  console.log(result.metadata) // Additional data
}
```

### Execution Order

Hooks execute in a predictable order:

**Persona lifecycle:**

```
1. @onActivate        ← Persona starts
2. @onMessage         ← Each message received
3. @onError           ← If error occurs (optional)
4. @onComplete        ← Execution finishes
5. @onDeactivate      ← Persona stops
```

**Team lifecycle:**

```
1. @onActivate        ← Team starts
2. @beforeMerge       ← Before combining responses
3. @afterMerge        ← After combining responses
4. @onComplete        ← Team finishes
5. @onDeactivate      ← Team stops
```

**Workflow lifecycle:**

```
1. @onActivate        ← Workflow starts
2. @onStep            ← Each step execution
3. @onTimeout         ← If timeout occurs (optional)
4. @onRetry           ← If retry needed (optional)
5. @onError           ← If error occurs (optional)
6. @onComplete        ← Workflow finishes
7. @onDeactivate      ← Workflow stops
```

**Nested execution:**

```
Team @onActivate
  ├─> Persona A @onActivate
  ├─> Persona B @onActivate
  ├─> Persona A @onMessage
  ├─> Persona B @onMessage
  ├─> Team @beforeMerge
  ├─> Team @afterMerge
  ├─> Persona A @onDeactivate
  ├─> Persona B @onDeactivate
  └─> Team @onDeactivate
```

### Best Practices

**1. Keep hooks focused and fast**

```pcl
// ✅ GOOD: Quick operation
@onActivate {
  log.info("Activated")
  metrics.increment("activations")
}

// ❌ BAD: Slow operation blocks activation
@onActivate {
  loadLargeDatabase()  // Too slow!
  trainModel()         // Too slow!
}
```

**2. Handle errors in hooks**

```pcl
// ✅ GOOD: Graceful error handling
@onComplete(result) {
  try {
    saveToDatabase(result)
  } catch (error) {
    log.error("Failed to save:", error)
    // Don't fail the entire operation
  }
}

// ❌ BAD: Unhandled errors
@onComplete(result) {
  saveToDatabase(result)  // Throws on failure!
}
```

**3. Use appropriate hooks**

```pcl
// ✅ GOOD: Right hook for the job
@onActivate {
  initializeResources()
}

@onDeactivate {
  cleanupResources()
}

// ❌ BAD: Wrong hook
@onComplete {
  initializeResources()  // Too late!
}
```

**4. Don't modify state unexpectedly**

```pcl
// ✅ GOOD: Read-only observation
@onStep(step) {
  log.info(step.name)
  metrics.record(step)
}

// ❌ BAD: Modifying workflow state
@onStep(step) {
  step.status = "skipped"  // Don't do this!
}
```

**5. Use hooks for cross-cutting concerns**

```pcl
persona DataAnalyst {
  // Logging
  @onActivate { log.info("Started") }
  @onComplete { log.info("Finished") }

  // Metrics
  @onStep(step) { metrics.record(step) }

  // Error tracking
  @onError(error) { errorTracker.report(error) }

  // Business logic stays in methods
  pub fn analyze(data: Data) -> Report {
    // Core logic here
  }
}
```

### Advanced Examples

**Rate limiting:**

```pcl
persona APIConsumer {
  @onMessage(message) {
    if rateLimiter.isExceeded() {
      throw RateLimitError("Too many requests")
    }
    rateLimiter.increment()
  }

  @onComplete {
    rateLimiter.reset()
  }
}
```

**Distributed tracing:**

```pcl
workflow DataPipeline {
  @onActivate {
    span = tracer.startSpan("data-pipeline")
  }

  @onStep(step) {
    span.addEvent(step.name)
  }

  @onError(error) {
    span.recordError(error)
  }

  @onComplete(result) {
    span.setStatus("success")
    span.end()
  }
}
```

**Resource pooling:**

```pcl
team DatabaseTeam {
  @onActivate {
    pool = createConnectionPool({
      min: 2,
      max: 10,
      timeout: 30s
    })
  }

  @beforeMerge {
    // Ensure all connections are returned
    pool.waitForConnections()
  }

  @onDeactivate {
    pool.drain()
    pool.close()
  }
}
```

**Circuit breaker:**

```pcl
persona ExternalService {
  @onError(error) {
    circuitBreaker.recordFailure()

    if circuitBreaker.isOpen() {
      throw CircuitOpenError("Service unavailable")
    }
  }

  @onComplete {
    circuitBreaker.recordSuccess()
  }

  @onTimeout {
    circuitBreaker.recordTimeout()
  }
}
```

**Audit logging:**

```pcl
persona SecureOperator {
  @onActivate {
    audit.log({
      event: "activation",
      user: currentUser,
      timestamp: now()
    })
  }

  @onMessage(message) {
    audit.log({
      event: "message",
      content: sanitize(message),
      timestamp: now()
    })
  }

  @onComplete(result) {
    audit.log({
      event: "completion",
      result: sanitize(result),
      timestamp: now()
    })
  }
}
```

### Testing Hooks

Hooks can be tested by triggering lifecycle events:

```typescript
import { test, expect } from 'vitest';
import { createPersona } from '@pcl/runtime';

test('onActivate hook executes', async () => {
  let activated = false;

  const persona = createPersona({
    name: 'TEST',
    hooks: {
      onActivate: () => {
        activated = true;
      },
    },
  });

  await persona.activate();
  expect(activated).toBe(true);
});

test('onError hook handles failures', async () => {
  let errorCaught = null;

  const persona = createPersona({
    name: 'TEST',
    hooks: {
      onError: (error) => {
        errorCaught = error;
      },
    },
  });

  await persona.execute(() => {
    throw new Error('Test error');
  });

  expect(errorCaught).toBeTruthy();
  expect(errorCaught.message).toBe('Test error');
});
```

---

## See Also

- [Parser API](../api/PARSER.md)
- [Semantic Analyzer API](../api/SEMANTIC.md)
- Type System Reference _(not written)_
- [Getting Started Guide](../guides/GETTING-STARTED.md)

---

**Last Updated:** 2026-01-17
**Version:** 1.0.0
**Status:** Production-ready with documented limitations
