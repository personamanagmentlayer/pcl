# PCL Language Reference

**Complete reference for the PCL (Persona Control Language) syntax and semantics.**

**Last Updated:** 2026-10-17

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

The lexer reserves the words in `KEYWORDS` (`src/lexer/index.ts`); `RESERVED`,
next to it, holds further words kept back for future use. The list is long and
includes words that are also property names (`tone`, `depth`, `merge`), so this
page does not copy it. What matters when reading or writing a file:

**Words that open a top-level declaration**

```
persona   team   workflow   skill   type   interface   enum   fn
const     import export module
```

`capability` and `router` also open a declaration, but they are recognised by
position and not reserved: an identifier or a property of that name still
parses. So are the property words listed under
[Identifiers and reserved words](SYNTAX.md#identifiers-and-reserved-words).

**Words that are refused when written as a statement**

```
let   var
if    for     while   loop   match   try   catch   throw
return   break   continue   await   yield
```

`const` is not among them: it names a value fixed at compile time — see
[Named values](#named-values-const).

They parse, so that the refusal can point at the exact construct, and the
analyzer rejects every one (see [The language boundary](#the-language-boundary)).
`if … then … else` and `loop … times N` are not statements: they are workflow
steps, and valid there.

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

- Cannot start with a digit; ASCII letters, digits and `_` only (`$` is refused)
- A keyword is accepted where a name is read — a persona may be called `audit`,
  a property `tone` — but a reserved word (`class`, `this`, `delete`, …) is
  refused everywhere
- Case-sensitive

### Literals

#### String Literals

```ebnf
StringLiteral ::= '"' StringChar* '"'          (* one line *)
                | "'" StringChar* "'"          (* one line *)
                | '"""' AnyChar* '"""'         (* several lines, taken literally *)
```

**Examples:**

```pcl
"Hello, world!"
'single quotes work the same'
"Escape sequences: \" \\ \n \t"
"""A multi-line prompt,
kept as written — no escape is processed here"""
```

**Escape sequences** (in a quoted string, not in a triple-quoted one):

- `\"` `\'` `` \` `` `\\` `\$` - the character itself
- `\n` `\t` `\r` `\0` `\b` `\f` `\v` - control characters
- `\xHH`, `\uHHHH`, `\u{H…}` - a character by its code point

Any other escape is an error (`E_PARSE_004`), never kept as its bare character.

#### Numeric Literals

```ebnf
IntLiteral   ::= [0-9] [0-9_]*
               | '0x' [0-9a-fA-F_]+ | '0o' [0-7_]* | '0b' [01_]*
FloatLiteral ::= [0-9] [0-9_]* '.' [0-9] [0-9_]* Exponent?
               | [0-9] [0-9_]* Exponent
               | '.' [0-9] [0-9_]* Exponent?
Exponent     ::= ('e' | 'E') ('+' | '-')? [0-9] [0-9_]*
```

**Examples:**

```pcl
42          // Integer
1_000_000   // Integer; underscores are removed
0x1F        // Integer, hexadecimal
3.14        // Float
.5          // Float
1e3         // Float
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
=                   // Property assignment: intent = "x" (not an expression)
matches             // String matching
in                  // Membership
```

### Delimiters

```
{ }     // Blocks
( )     // Grouping, parameters
[ ]     // Lists: members: [A, B]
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
  | SkillDeclaration
  | CapabilityDeclaration
  | RouterDeclaration
  | TypeDeclaration
  | FunctionDeclaration       (* a capability, written as a signature *)
  | InterfaceDeclaration
  | EnumDeclaration
  | ImportDeclaration
  | ExportDeclaration
  | ModuleDeclaration
```

`let`, `const`, `var`, control-flow statements and expression statements also
parse — the refusal has to have a construct to point at — and the analyzer
rejects each of them: see [The language boundary](#the-language-boundary). This
page specifies `interface` under _Persona Declaration_ and `import` under
[Imports](#imports), `enum` under [Enum](#enum), and `module` under
[Modules and `export`](#modules-and-export).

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
  | FunctionDeclaration       (* fn name(…) -> { … }: declares a capability and grants it *)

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

#### Properties a persona may declare

The `Assignment` above takes a name from a **closed vocabulary**. A name
outside it is refused ([E_SEMANTIC_138](ERROR-CODES.md#e_semantic_138-unknown-persona-property)),
with the nearest accepted name:

| Kind                     | Names                                                                                                                                                                                                                                                                     | Read by                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Settings                 | `intent`, `tone`, `depth`, `verbosity`, `output_format`, `temperature`, `max_tokens`, `tier`, `prompt_cache`, `max_capability_rounds`, `context` (`minimal`, `compact`, `standard`, `full` — how much conversation the persona carries), `provider`, `lock`, `autonomous` | the runtime                      |
| Second spellings         | `outputFormat`, `maxTokens`, `maxCapabilityRounds` — the same settings; declaring both spellings is `E_SEMANTIC_104`                                                                                                                                                      | the runtime                      |
| Registry metadata        | `name` (the display name), `version`, `description`, `author`, `authorEmail`, `organization`, `license`, `slug`                                                                                                                                                           | `pcl registry create`            |
| ARAL                     | the sections and discriminators of [ARAL manifest sections](#aral-manifest-sections)                                                                                                                                                                                      | the analyzer, partly the runtime |
| Declared by an interface | any property an interface the persona or an ancestor implements lists, through `extends` too                                                                                                                                                                              | the analyzer (`implements`)      |

Every one of them reaches every target that carries it: the settings the
runtime's system prompt states (`intent`, `tone`, `depth`, `verbosity`,
`output_format`) reach `--target prompt`; every setting reaches the TypeScript
`PersonaConfig`, built by the function `Runtime.load` calls; everything is
documented by `--target markdown`; and JSON and YAML write each property and
read it back. A property a plain document value cannot carry — one an interface
declares, an enum member, a typed value — travels under `properties:` as its PCL
source (`properties: { score: "Int = 3" }`).

Free-form data has a home: the ARAL `metadata: { … }` section, which every
document export carries; a label goes in `tags { }`; a field every implementer
must state belongs in an `interface`. `model:` is refused — the host maps a
model class (`tier`) to a model — and so are `memory`, `share` and `cache`
written as a value: each is applied only in its block or call form.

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

`implements` **requires** a shape and **provides** capabilities (ADR-040). The
persona's effective properties and contract names — after inheritance and
composition — must cover what each interface lists, and what every interface it
`extends` lists (`E_SEMANTIC_035`). An interface requires a contract by name and
never names the verifier.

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

An interface may also declare `fn`s. Each one is a capability **every
implementer inherits** without writing it, keyed by the interface and
implemented once, in `capabilities/<Interface>/<name>.ts` (or `.js`, `.mjs`,
`.cap.json`):

```pcl
// ⛔ compiles only inside a project that holds capabilities/Searchable/search.ts
// and capabilities/Archivist/search.ts; `pcl check` reports E_SEMANTIC_061 otherwise.
interface Searchable {
  fn search(q: String) -> { hits: Array<String> }   // capabilities/Searchable/search.ts
}

persona Librarian implements Searchable {
  intent: "lend books"                               // may invoke `search`
}

persona Archivist implements Searchable {
  intent: "keep the archive"
  fn search(q: String) -> { hits: Array<String> }    // overrides: capabilities/Archivist/search.ts
}
```

A persona's own `fn` with the name of one it inherits — from an interface or
from its `extends` parent — **overrides** it: its own implementation runs
instead (`capabilities/<Persona>/<name>.*`), and the inherited one no longer
runs for that persona. No marker is required. The author may write one —
`override fn search(q: String) -> { hits: Array<String> }` — and the program is
exactly the same with or without it: same key, same file, same signature
manifest. A written `override` is checked, though: where the persona inherits
nothing of that name it is refused (`E_SEMANTIC_133`, listing what it does
inherit), since the `fn` would otherwise be a new capability with another
implementation file. A top-level or interface `fn` never redefines, so
`override` is refused there, and on a property or a declaration it is
`E_SEMANTIC_106`. An override keeps the inherited
signature exactly — same fields, same types, same optionality, in any order — or
it is refused (`E_SEMANTIC_130`): that is what tells an override from a name that
merely collides. Two inherited implementations of one tool (two interfaces, or a
parent and an interface) are refused (`E_SEMANTIC_129`) unless the persona's own
`fn` settles them with the shared signature; one interface reached twice through
`extends` is one capability. A grant written as
`capabilities: [Searchable::search]` is accepted only where the persona inherits
that key (`E_SEMANTIC_042` otherwise).

The model, the tool policy, `access`, `approval` and hooks see the tool name
(`search`); the implementation key (`Searchable::search`, `Archivist::search`)
decides which file runs and is recorded in the audit log as `implementation`.
`/persona explain` shows both, with where the capability came from.

Inside a `module`, the module's path comes first, and each segment is a
folder: an interface `Searchable` declared in `module M` gives
`M::Searchable::search`, in `capabilities/M/Searchable/search.ts`, and an
override by a persona `P` of `M` gives `M::P::search`, in
`capabilities/M/P/search.ts`. A segment is never both a module and an owner: a
scope cannot hold a module and another declaration of one name.

An interface body holds properties, `verify { }` and `fn` only: an index
signature, a bare method `search(q): T` and `readonly` are refused
(`E_SEMANTIC_131`), and `fn x(): T` is a parse error — a `fn` returns a shape with
`-> { … }`.

#### Examples

**Basic persona:**

```pcl
persona Assistant {
  intent = "Help users with their tasks"
}
```

**Structured values.** After a colon, `{` and `[` open a _value_ when their
contents are values, and a _type_ when their contents are types. A value is
what an ARAL section holds; a type is what an interface asks for:

```pcl
interface Regional {
  regions: Array<String>                   // a type
}

persona Reviewer implements Regional {
  intent: "review cloud changes"
  metadata: { id: "reviewer", name: "Reviewer", version: "1.0.0" }   // object value
  regions: ["eu-west-1", "eu-central-1"]                             // array value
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

| Section                                                                                                                                                             | PCL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `metadata`                                                                                                                                                          | `name`, `version`, `description`, `author`, `license`, `slug` are published by `pcl registry create`; the rest is carried. `status` and `maturity` are validated against the standard's vocabularies, and `id`, `name`, `version` are required                                                                                                                                                                                                                                                               |
| `identity`                                                                                                                                                          | carried — write the mission as `intent` for it to reach the system prompt                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `behavior_contract`                                                                                                                                                 | carried — `tone`, `depth`, `verbosity`, `output_format` as persona properties are the applied equivalents                                                                                                                                                                                                                                                                                                                                                                                                    |
| `capabilities`                                                                                                                                                      | as a **list** (`capabilities: [Search]`) it is the PCL construct and is **applied**: see [Declared capabilities](#declared-capabilities). As an ARAL **mapping** it is the skills section and is carried — a `skills` block reaches the system prompt                                                                                                                                                                                                                                                        |
| `constraints`                                                                                                                                                       | **applied** for `hard_constraints`, `soft_constraints` and `prohibited_behaviors`: each description reaches the system prompt, as a block entry does. The remaining keys are carried                                                                                                                                                                                                                                                                                                                         |
| `policies`                                                                                                                                                          | **applied** for `privacy_policies.credential_exposure: "forbidden"`, which binds `output.no-secrets` to every invocation. The rest is carried — `ask_before_action`, `verify_before_claim` and `cite_when_external` are measured by `pcl eval`, not decided per invocation                                                                                                                                                                                                                                   |
| `tools`                                                                                                                                                             | **applied** for `allowlist` and `denylist`: the ids reach the system prompt, bind `output.tool-allowlist`, and decide which declared `capability` is offered and may run. `tool_policy` and `execution_rules` are carried; `tool_bindings` is carried **deliberately** — it names an implementation, which PCL will not read from a file                                                                                                                                                                     |
| `security`                                                                                                                                                          | carried — no signature verification at load                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `audit`                                                                                                                                                             | **applied** for `auditability.audit_level` (`"none"`, `"standard"`, `"full"`) and `auditability.record_tool_calls`: they decide what the [sealed audit log](../guides/AUDIT-LOG.md) journals for the persona, can only raise the host's floor, and only tighten down an inheritance chain. A runtime with no audit log refuses a persona declaring `"standard"` or `"full"`. Refusals: [E_SEMANTIC_087](ERROR-CODES.md#e_semantic_087-audit-declaration-malformed) … 089. The rest of the section is carried |
| `governance`, `compliance`, `training`, `purpose`, `knowledge`, `evaluation`, `runtime`, `interoperability`, `documentation`, `distribution`, `examples`, `annexes` | carried                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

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
SkillBlock ::= 'skills' '{' ((StringLiteral | Identifier) ','?)* '}'
             | 'skills' ':' '[' (StringLiteral ','?)* ']'
```

`skills { review }` and `skills { "review" }` name the same skill.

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
  | 'description'  ':' StringLiteral
```

`constraints { }` and `verify { }` are the persona's own blocks, parsed by the
same code: what a skill shares can be **checked**, not only described.

**A skill is these members and one property, `description`, and nothing
else.** `description` is the text `pcl skill export` and every document target
carry. Any other property — `name`, `version`, `author`, `license`, `input:`,
`output:`, `metadata: { … }`, `files: [ … ]` — is refused
([E_SEMANTIC_140](ERROR-CODES.md#e_semantic_140-unknown-skill-property)): it
compiled in silence, the JSON and YAML targets wrote it, and the skill document
reader refused it on the way back. A skill's name is its identifier; a version,
an author and a license are SKILL.md frontmatter, with no `.pcl` spelling. Every
member but `constraints { }` is written once
([E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration)): two
`instructions:` reached the compiled prompt twice and the executed one once.

What each member reaches:

| Member                                                | Runtime (the composing persona)              | Prompt          | JSON / YAML | TypeScript / Markdown      |
| ----------------------------------------------------- | -------------------------------------------- | --------------- | ----------- | -------------------------- |
| `instructions`                                        | `From the S skill: …`                        | yes, attributed | yes         | via the composing persona  |
| `items`                                               | joined to the persona's skills               | yes             | yes         | via the composing persona  |
| `constraints`                                         | added, bound ones verified                   | yes             | yes         | via the composing persona  |
| `verify`                                              | contracts the persona gains                  | —               | yes         | via the composing persona  |
| `tools`                                               | composition refused if the policy denies one | —               | yes         | —                          |
| `description`, `category`, `dependencies`, `examples` | —                                            | —               | yes         | — (and `pcl skill export`) |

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
  | 'topic'    ':' StringLiteral        (* read by merge: debate *)
  | 'timeout'  ':' DurationLiteral      (* one member attempt, 1ms–24h *)
  | Hook                                (* @beforeMerge(Cap), ADR-027 *)
  | Risk                                (* risk: high because "…", ADR-030 *)

WeightEntry ::= Identifier ':' NumberLiteral   (* 0 < w <= 1 *)

DelegateEntry ::= (Identifier | StringLiteral) ':' PersonaReference

PersonaReference ::= Identifier
                   | QualifiedIdentifier
                   | IntLiteral 'x' Identifier   (* spawn: 3 x Auditor *)

(* The count and the x are separate words: 3xAuditor lexes as 3 and the name
   xAuditor. *)

MergeMode ::= 'primary' | 'consensus' | 'majority' | 'dissent' | 'compare'
            | 'append'  | 'debate'    | 'chain'    | 'vote'    | 'weighted'
            | 'roundrobin' | 'random'
            | 'debate' '(' 'rounds' ':' IntLiteral (',' 'consensus' ':' NumberLiteral)? ')'
            | 'custom' '(' Identifier ')'   (* a strategy the project implements *)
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
| `debate`     | combines          | Every answer as a position, under the declared `topic`; with `debate(rounds: N, consensus: x)`, members revise in rounds — see below          |
| `dissent`    | combines          | The lead answer, then what each other member said against it                                                                                  |
| `compare`    | combines          | Every answer side by side, with its confidence                                                                                                |

`merge: random` is **reproducible**, which is the only way it can exist in PCL:
the draw is keyed by the round itself — the team's identity and each member's
(name, answer) pair in canonical order — so it does not depend on the order the
members answered in, and replaying the same round elects the same member.
A different round redistributes the draw. It is **not** cryptographic
randomness: anyone who knows the answers knows the winner, so nothing may use
it as a source of unpredictability.

#### Custom merge strategies

When none of the twelve modes is the rule you need, `merge: custom(Name)` names
a strategy **your project implements** (ADR-028). A strategy is computation, so
it never lives in the `.pcl` file: the file names it, and the implementation is
found by that name exactly as a [`fn`](#declared-capabilities) is —
`capabilities/Name.ts` (or `.js`, `.mjs`), or `capabilities/Name.cap.json` for
a program in another language speaking the same stdin/stdout protocol. A host
embedding the runtime may instead pass the handler in
`createRuntime({ capabilities })`.

```pcl
// ⛔ compiles only inside a project that holds capabilities/Synthesize.ts
// (checked with `pcl check`, 2026-10-17); `pcl check` reports E_SEMANTIC_080 otherwise.
persona Analyst { intent: "analyse the proposal" }
persona Critic { intent: "find what is wrong with it" }

team Panel {
  members: [Analyst, Critic]
  merge: custom(Synthesize)
  quorum: 1/2
}
```

```ts
// capabilities/Synthesize.ts
export default async function synthesize(input, { signal }) {
  // input = { team, strategy, responses: [{ member, content, confidence }], absent }
  const best = [...input.responses].sort(
    (a, b) => b.confidence - a.confidence
  )[0];
  return { content: best.content, attribution: [best.member] };
}
```

What PCL guarantees around the call — the strategy is yours, the contract is
the runtime's:

| Clause  | Rule                                                                                                                                                                                                                                          |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exists  | Checked at compile time like a `fn`: no file, two files, or a file whose real path leaves the folder is `E_SEMANTIC_080`. Checked again when the team is built, so a runtime handed an unanalysed program refuses it too                      |
| Input   | `{ team, strategy, responses, absent }` — the answers in the team's **declaration** order, whatever order they arrived in, and the members that did not answer (with a `quorum:`). Two runs over the same answers call it with the same input |
| Output  | Exactly `{ content, attribution }`: a non-empty string of at most 262 144 characters, and the members it draws on — at least one, each a member that answered, none twice. Anything else, an extra field included, is refused, never repaired |
| Bound   | The team's per-attempt timeout (30 s by default). On timeout or cancellation the signal handed to the strategy is aborted, and a `.cap.json` process is killed                                                                                |
| Failure | `TeamMergeError` (`TEAM_MERGE`): never another mode, never retried, never replaced by a workflow `fallback`; `on_failure: escalate(…)` may address it                                                                                         |
| Audit   | One `team:custom-merge` event per call, success or failure: the outcome, counts, digests of input and result, and the credited member **names** — never an answer                                                                             |
| Replay  | `pcl eval` checks that the file exists and never runs it: the merge result is scripted under the case's `capabilities:`                                                                                                                       |

One name carries one role: a strategy may not also be a `capability` or `fn`
(`E_SEMANTIC_081`). A strategy takes no arguments in the file —
`custom(A, B)`, `custom("A")` and a bare `custom` are refused — and a workflow
`merge(…)` step cannot name one, because a step merges nothing. A command can
switch a custom team to a built-in mode, never select a strategy: which code
runs is declared in the file.

The `merge: { mode: …, weights: …, topic: …, timeout: … }` block that older
documents showed is refused (`E_SEMANTIC_081`): the runtime never read it, so a
team declaring `{ mode: debate }` merged by `primary`. Each of its fields has
its own spelling in the team body — `merge: debate`, `weights { }`, and the two
team settings below.

#### Team settings: `topic` and `timeout`

```pcl
team Council {
  members: [Optimist, Pessimist]
  merge: debate
  topic: "the release plan"
  timeout: 45s
}
```

- `topic:` is the subject `merge: debate` presents its positions under. Only
  `debate` reads it, so on any other mode it is refused (`E_SEMANTIC_081`)
  rather than carried and ignored.
- `timeout:` bounds **one attempt of one member** — and the call of a
  [custom strategy](#custom-merge-strategies). Between 1ms and 24h
  (`E_SEMANTIC_019`), 30 s when absent. A member past it counts as absent, and
  `quorum:` decides whether the team proceeds.

#### Debate rounds: `merge: debate(rounds: N, consensus: x)`

A bare `merge: debate` presents each member's answer once. Declared with
rounds, the members **debate** (ADR-028 D13–D17):

```pcl
team Council {
  members: [Optimist, Pessimist, Realist]
  merge: debate(rounds: 3, consensus: 0.66)
  topic: "should we ship on Friday?"
}
```

- **Round 1** is every member's own answer. In **each later round**, every
  member that answered reads the **other** members' previous answers — as
  delimited data, sanitized and truncated, never as instructions — and keeps
  or revises its own.
- **`rounds`** is required, an integer from 1 to 100 (`E_SEMANTIC_012`, the
  ADR-002 bound). The worst case is **members × rounds** model calls; the
  Markdown target and the team prompt print it.
- **`consensus`** is optional, above 0 and at most 1 (`E_SEMANTIC_007`). The
  agreement after a round is the **share of the team whose answers are
  identical once trimmed, lower-cased and whitespace-collapsed** — the `vote`
  normalisation. Decidable, with no judge and no similarity score; the
  denominator is the whole team, so absent members do not agree. Reaching it
  stops the debate early. Members that should converge are best asked for a
  short verdict (`ship`, `hold`), which identical-answer agreement can see.
- **The result**: consensus reached → the agreed answer, as the earliest
  member of the agreeing group wrote it, credited to that group; otherwise →
  the final round's positions under the `topic`, as a bare `debate` presents
  them.
- Every round is held to the team `quorum:`; one `team:debate-round` event
  per round carries the round, the count of answers and the agreement — never
  an answer. `pcl eval` replays a debate from scripted answers, call for call.

Only `debate` takes arguments, and only these two. `rounds` or `consensus` on
another mode, a positional argument, `debate(consensus: …)` without rounds,
and `topic`/`timeout`/`weights` written as arguments are refused
(`E_SEMANTIC_081`) with the spelling that works. A workflow `merge(…)` step
takes no arguments: it merges outputs that already exist and cannot ask its
branches again — declare the debating team and use it as the step.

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

**A team is `members`, `primary`, `merge`, `weights { }`, `quorum`,
`conflict`, `delegate { }`, `topic`, `timeout`, its hooks and its `risk`, and
nothing else: a team has no property.** Any property is refused
([E_SEMANTIC_139](ERROR-CODES.md#e_semantic_139-unknown-team-property)) with
the clause that does what it meant: `personas:`, `coordinator:`, `mergeMode:`
and `config:` each used to compile — with a warning since ADR-024, clean
before — and produce a team with no members; `name:`, `version:` and
`description:` reached no target. A note for a reader is a `//` comment. Each
clause is written once
([E_SEMANTIC_001](ERROR-CODES.md#e_semantic_001-duplicate-team-member)): every
export kept one of two `members:` lists, and the analyzer read both.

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
  | 'request'    '{' RequestField* '}'

(* From the loosest to the tightest binding: '::' '>>>' '<->(N)' '~>' '->'
   '||' '|'. So A -> B || C is A -> (B || C). *)
WorkflowExpression ::= WorkflowExpression Operator WorkflowExpression
                     | '(' WorkflowExpression ')'
                     | 'if' Condition 'then' WorkflowExpression ('else' WorkflowExpression)?
                     | 'loop' WorkflowExpression ('times' IntLiteral | 'while' Condition
                                                 | 'until' Condition
                                                 | 'for' Identifier 'in' Condition)
                     | 'merge' '(' MergeMode ')'
                     | 'gate'  '(' Identifier (',' Identifier)* ')'
                     | 'route' '(' Identifier ')'
                     | 'approval' '(' StringLiteral (',' (Duration | Decider))* ')'
                     | PersonaReference
```

The complete grammar, with each operator's precedence, is
[`src/grammar/pcl.ebnf`](../../src/grammar/pcl.ebnf) section 7.

The step expression lives under **`steps:`**. A bare expression in the body is
a parse error.

**Properties.** Beside its members, a workflow may declare only properties
something reads: the registry metadata `pcl registry create` publishes —
`version`, `description`, `author`, `authorEmail`, `organization`, `license`,
`slug` — and `metadata: { … }`, a free-form bag the JSON and YAML export carries
and reads back. Any other property is refused (`E_SEMANTIC_105`) with the
accepted names and the nearest one; `name` is refused too, because the
declaration's identifier is the workflow's name.

```pcl
persona Writer { intent: "Draft the release notes" }

workflow ReleaseNotes {
  version: "1.2.0"
  license: "MIT"
  metadata: { team: "docs", cadence: "weekly" }
  steps: Writer
}
```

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

**`merge(mode)` as a step** merges the outputs of the block written right
before it — a parallel block `A || B` or an accumulate block `A >>> B` — with
the same rule a team applies to its members' answers, and passes one result on.
Branches are labelled by the persona or team they name (`route(R)` for a routed
branch, `branch N` otherwise), in the order written:

| Mode        | Result                                                                               |
| ----------- | ------------------------------------------------------------------------------------ |
| `consensus` | every output under one header                                                        |
| `append`    | every output, each labelled                                                          |
| `compare`   | every output side by side, nothing chosen                                            |
| `vote`      | the output most branches gave (case and spacing ignored); a tie goes to the earliest |
| `random`    | one output, drawn deterministically from the outputs themselves                      |

Any other mode is refused (`E_SEMANTIC_102`): `primary`, `majority`,
`weighted`, `dissent` and `roundrobin` need a primary, a confidence, weights, a
conflict order or a request count that a step output does not have — declare a
team with that merge and use it as the step; `chain` is `->` and `debate` is
`<->(N)`. A merge step with no block right before it has nothing to merge and
is refused (`E_SEMANTIC_101`). `merge(custom(Name))` stays a team's
(`E_SEMANTIC_081`).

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

A condition is also **typed**, against what the runtime provides and nothing
else of the file:

- In a `when`, `input` has the workflow's declared `input` type. A field that
  type does not declare is refused
  ([E_TYPE_004](ERROR-CODES.md#e_type_004-missing-property)): the runtime
  would read it as `undefined`, and `when: input.topci == "billing"` would
  skip the workflow on every run. In a step condition, `input` is the
  previous step's output and is not typed.
- `length` takes a `String` or an `Array`, and returns an `Int`; `isEmpty`,
  `isNull` and `isDefined` take any value and return a `Bool`. Each takes
  exactly one argument. Another argument type is
  [E_TYPE_003](ERROR-CODES.md#e_type_003-type-not-assignable) — the runtime
  evaluates `length` of anything else to `0` — and another count is
  [E_SEMANTIC_103](ERROR-CODES.md#e_semantic_103-wrong-number-of-arguments).

```pcl
persona Analyst {
  intent: "Triage billing questions"
}

workflow Billing {
  input: { topic: String, tags: Array<String> }
  when: input.topic == "billing" && length(input.tags) > 0
  steps: Analyst
}
```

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

#### Routing a workflow step

A step written `route(R)` lets the [router](#routers) `R` choose who runs it,
from the run's **request metadata**. A workflow declares the request it serves
with a `request { }` block — `topic`, `tags`, `priority`, the three fields a
router reads:

```pcl
persona BILLING { intent: "Answer billing questions" }
persona SENIOR  { intent: "Handle escalated requests" }
persona GENERAL { intent: "Answer anything else" }
persona Writer  { intent: "Write the reply" }

router Support {
  rules: [
    { topic: "billing",         route: BILLING },
    { priority: [high, urgent], route: SENIOR }
  ]
  fallback: GENERAL
}

workflow BillingTriage {
  input: String
  request { topic: "billing" }
  steps: route(Support) -> Writer
}
```

**Where the metadata come from.** The host may pass its own when it starts the
run — `runtime.runWorkflow('BillingTriage', input, { request: { priority:
'urgent' } })`, or on the command line `pcl run triage.pcl --request
priority=urgent --request tags=refund` (`--request` is repeatable; one
`tags=` per tag). The run's metadata are the caller's values **overlaid field by
field** on the file's `request { }`: the caller wins where it speaks, the file
fills what it leaves out, and a field neither declares is absent. `tags`
**replaces**; it is never merged with the file's, because a merge could add a
tag the caller did not send and change which rule matches. The caller's object
is checked before the first step — only `topic` (a string), `tags` (an array of
strings) and `priority` (`low`, `normal`, `high`, `urgent`) — and anything else
fails the run with nothing executed.

**They are frozen for the whole run.** No step, loop round, retry or escalation
can change them, and there is no syntax for it. A consequence that looks
surprising and is intended: **the same router written twice in one pipeline
selects the same target twice.** `route(Support) -> Reviewer -> route(Support)`
is two invocations of one target, not a second classification. What a step
answers never decides who answers next; to make two different selections,
write two routers.

**What a routed step does.** It behaves exactly as if the selected persona or
team had been written in its place: it receives the step's input, its answer
is the step's output, and every operator composes with it. The target is chosen
**once per step occurrence, before the first attempt**: `retry` replays the
chosen target, and `on_failure: escalate(P, N)` re-runs the chosen target with
the diagnosis as its input — neither goes back to the router. The workflow's own
`fallback:` is unrelated to the router's `fallback:`: the router's is a target,
the workflow's is what runs instead after an execution failure.

A run with no metadata at all is legal and deterministic: every routed step
takes its router's fallback.

**Cost.** A routed step runs exactly one target, so its worst case is the
**maximum** over the router's targets — every rule's `route` and its
`fallback`, a finite set known from the file. `Writer <->(3) route(Support)`
runs at most three rounds of the most expensive of them. `route()` adds no
iteration of its own.

**What every step now receives.** The message each persona or team step
receives carries the run's `topic`, `tags` and `priority` (it used to carry
none). A team with a `delegate { }` block therefore delegates inside a
workflow exactly as it does on a direct send.

**A workflow composed with `::`** runs under the enclosing run's metadata; its
own `request { }` fills only the fields nobody nearer declared.

**Trace.** Each routed step emits one `router:selected` event — the same event
`sendVia` emits, with the run and step ids added — and its `workflow:step`
record has `type: 'route'`, `name` set to the target, and a `route` field
naming the router, the target and the deciding rule (or `null` for the
fallback).

**What the analyzer refuses:**

| Code             | Refused                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_PARSE_001`    | `route()` with no router, or with several                                                                                                             |
| `E_SEMANTIC_053` | `route(X)` where `X` is not a router (a persona or team: write it directly as a step)                                                                 |
| `E_SEMANTIC_054` | a `request { }` no routed step reads, or a field no router a step routes through reads                                                                |
| `E_SEMANTIC_051` | a field that is not `topic`, `tags` or `priority`, a priority outside the vocabulary, or a list for `topic` or `priority` — a request has one of each |
| `E_SEMANTIC_017` | `request { }` twice, or a field twice inside it                                                                                                       |

`request` and `route` are contextual: `request` followed by `{` in a workflow
body, `route` followed by `(` in a step. Anywhere else they are ordinary
names.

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
| `E_SEMANTIC_055` | every rule and the fallback naming one target — the router would decide nothing      |

**A router confers nothing.** The selected persona runs with exactly its own
contract, tool policy and capabilities: selection changes _who answers_, never
_what they may do_.

**At runtime**, `route(name, metadata)` is **pure and synchronous** — no clock,
no history, no model, no random source — so the same request decides the same
way in every process. `sendVia(name, content, metadata)` routes and sends, and
emits `router:selected` carrying the index of the rule that decided, or `null`
for the fallback. A workflow step routes with the same function — see
[Routing a workflow step](#routing-a-workflow-step).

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

A capability is a named computation a persona may ask for during a send. **The
`.pcl` file never contains the computation, and never names a path or a command
to run it**: a file that could would stop being a governed language, so there is
no syntax for it (ADR-013, ADR-026). What the file declares is the **shape** —
the arguments the model must send and the result it gets back — and PCL checks
both on every invocation.

Two spellings declare a capability. They differ in the one question each
answers: _who provides the code, and when does the compiler find out whether it
exists?_

#### `fn` and `capability`, side by side

|                                    | `fn`                                                                               | `capability`                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The question it answers            | Does **this project** implement it?                                                | Will the **embedding host** register it?                                                               |
| Where the implementation lives     | a file in the project's `capabilities/` folder, in any language                    | a `CapabilityHandler` the host passes to `createRuntime({ capabilities })`                             |
| When its existence is checked      | at **compile time**: `pcl check` fails with `E_SEMANTIC_061` until the file exists | at **load**: the runtime refuses to load a persona whose capability the host registered no handler for |
| How the shape is written           | a signature: `fn scan(url: String, depth: Int?) -> { findings: Array<String> }`    | `input { … }` and `output { … }` blocks                                                                |
| `description:` for the model       | none — a signature has no place for one                                            | yes                                                                                                    |
| Written inside a persona body      | declares the capability **and grants it** to that persona                          | declared at file level; the persona lists it in `capabilities: [...]`                                  |
| A `.pcl` with no project around it | its `fn` declarations are refused (`E_SEMANTIC_061`): nothing is implemented       | accepted by the compiler; the runtime refuses at load if the host registered no handler                |

A registry artefact, an HTTP body and an unsaved editor buffer are all "no
project around it". That refusal is the fail-closed reading, not a regression:
a `fn` with no file behind it would be a capability that silently does not run.

Once declared, the two are the same thing. A `fn` is rewritten into a
`capability` declaration in one function (`src/compose/capability-desugar.ts`)
that the analyzer, the runtime and the generation targets all call, so every
guarantee below applies to both. Generated for the same shape, the JSON, YAML,
Markdown and TypeScript targets are byte-identical for a `fn` and a `capability`
without a `description` (compared 2026-10-17 on the working tree after
`cf5b349`).

Choose `fn` when the code belongs to this repository. Choose `capability` when
your application embeds PCL and supplies the behaviour itself, or when the same
`.pcl` has to travel without its project. A name carries one signature: a `fn`
and a `capability` of the same name are refused
([E_SEMANTIC_062](ERROR-CODES.md#e_semantic_062-fn-capability-collision)).

#### Writing a `capability`

```pcl
capability Search {
  description: "Search the corpus"          // reaches the model as the tool description
  input  { query: String, limit: Int? }     // scalars, arrays, nested objects
  output { results: Array<String>, total: Int }
}

persona Researcher {
  intent: "answer from the corpus"
  capabilities: [Search]                    // what this persona may invoke
  max_capability_rounds: 2                  // the bound; defaults to 1
  tools: { allowlist: [{ id: "Search" }] }  // the same policy governs invocation
}
```

A field carries:

- `String`, `Int`, `Float`, `Bool`;
- a set of literals (`"fast" | "deep"`);
- a resource type (`Path<read>`, `Url`, … — see
  [Resource authorization](#resource-authorization)), as an argument only: at
  the top of an `input` shape, never in a result and never inside an object or
  an array;
- `Array<T>`, where `T` is any of these but a resource type —
  `Array<String>`, `Array<"a" | "b">`, `Array<{ name: String }>`;
- an object `{ name: T, other?: U }` whose fields are any of these but a
  resource type, nested to any depth, with `?` after a field name for an
  optional one.

A field is optional with a `?` after its type (`limit: Int?`). A field may also
name a `type` or an `enum` that resolves to one of those, through any number of
aliases, declared in the file or imported — inside an object or an array too:

```pcl
enum Severity { Low = "low", High = "high" }
type Mode = "fast" | "deep"
type Depth = Mode

capability Triage {
  input  { severity: Severity, depth: Depth }   // offered as enum ["low","high"], ["fast","deep"]
  output { ok: Bool }
}
```

A nested shape is a field like any other:

```pcl
type Label = { name: String, color?: String }
type Batch = { labels: Array<Label>, origin: { repo: String, pr: Int } }

capability tagAll {
  input  { batch: Batch }
  output { applied: Array<{ name: String, ok: Bool }> }
}
```

and, in a project that implements it, the same `Label` in a signature:

```pcl
fn tagWith(l: Label) -> { ok: Bool }
```

The model is offered `l` as a JSON Schema object —
`{ "type": "object", "properties": { "name": …, "color": … }, "required": ["name"] }`
— and the runtime checks a nested value field by field, at every depth: a
violation names its exact path (`"l.name" is number, expected String`,
`"batch.labels[2].name" is missing`), and an undeclared nested key is refused
rather than dropped, as at the top. The TypeScript target types the handler
against the same tree (`readonly l: { readonly name: string; readonly color?: string }`).

Aliases are resolved by the same function for a `capability` block and a `fn`
signature, so both spellings of one capability produce the same shape and the
same tool schema. Nothing outside this vocabulary is carried: a shape has to be
convertible to a tool schema and checkable in both directions, and a type that
is "mostly" checked is a check that silently does not happen. Refused, each
naming the path to the part at fault, with
[E_SEMANTIC_043](ERROR-CODES.md#e_semantic_043-invalid-capability-shape) (or
`E_SEMANTIC_065` for an alias in a `fn` signature): a declared non-type
(`who: SomePersona`, or `{ by: SomePersona }`), a generic alias (`Box<String>`:
a schema has no type parameters), an alias cycle — a recursive shape
(`type Node = { next?: Node }`) included, since a schema has a fixed depth — a
resource type inside an object or an array, and, inside an object, a method, an
index signature, a quoted field name, a field declared twice or `readonly`
(which would change nothing the runtime checks). A name that nothing declares,
at any depth, is [E_TYPE_002](ERROR-CODES.md#e_type_002-unknown-type), not
`E_SEMANTIC_043`: the fix is to declare it, not to change its kind.

An optional field is written `limit: Int?` in an `input { }` / `output { }`
block and in a `fn` parameter, and `color?: String` inside an object type — the
object type's own spelling, the one `type Label = { … }` and `-> { … }` use.

#### Writing a `fn`

A `fn` is a capability written as a signature. It has **no body**.

```pcl
type Report = { findings: Array<String>, riskScore: Int }

fn analyze(target: String, depth: Int?) -> Report
```

| Written                                                  | Becomes                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------ |
| `name: Type`                                             | a required `input` field                                                 |
| `name: Type?`                                            | an optional `input` field                                                |
| no parameters                                            | an empty `input` shape                                                   |
| `-> { a: T, b: U? }`                                     | the `output` shape; fields are separated by commas or by newlines        |
| `-> Name`, with `type Name = { … }` in the file          | the same `output` shape; an alias of an alias is followed                |
| `type Id = String`, then `name: Id`                      | a `String` field: an alias that resolves into the vocabulary is accepted |
| `enum Sev { Low = "low", High = "high" }`, then `s: Sev` | a field of the literal set `"low" \| "high"`                             |

The vocabulary is the one a `capability` shape has — the scalars, a set of
literals, a resource type, `Array<T>`, a nested object `{ … }`, or a `type` /
`enum` resolving to one — and an alias resolves through the same function for
both spellings, so `fn tagWith(l: Label)` and `input { l: Label }` declare the
same field. Inside a persona, a `fn` declares the capability
**and grants it** — it is a capability declaration plus an entry in that
persona's `capabilities: [...]`. At file level it only declares; each persona
that may call it lists it. Either way the persona's tool policy decides whether
it is offered and whether it runs, and `max_capability_rounds` bounds the
rounds.

What a signature cannot say is refused, each with its own code:

| Written                                                                                                                                                                  | Diagnostic                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| a body `{ … }`                                                                                                                                                           | [E_SEMANTIC_060](ERROR-CODES.md#e_semantic_060-fn-carries-a-body), names the file to create                                                |
| no implementation file in the project                                                                                                                                    | [E_SEMANTIC_061](ERROR-CODES.md#e_semantic_061-fn-without-implementation), lists every path looked for                                     |
| two implementation files for one name, or a `fn` and a `capability` (or two `fn`) of one name                                                                            | [E_SEMANTIC_062](ERROR-CODES.md#e_semantic_062-fn-capability-collision)                                                                    |
| no `-> …`                                                                                                                                                                | `E_SEMANTIC_043`: nothing would validate the result                                                                                        |
| a declared non-type, at any depth (`x: SomePersona`, `x: { by: SomePersona }`), a resource type inside an object or an array, `readonly` or a duplicate inside an object | `E_SEMANTIC_043`, naming the path (`x.by`)                                                                                                 |
| an undeclared name, or a reserved one (`x: Nope`, `x: Map<String, Int>`)                                                                                                 | [E_TYPE_002](ERROR-CODES.md#e_type_002-unknown-type)                                                                                       |
| `-> Int`, `-> Array<String>`                                                                                                                                             | [E_SEMANTIC_065](ERROR-CODES.md#e_semantic_065-fn-signature-not-a-shape)                                                                   |
| a `type` alias that resolves outside the vocabulary (a generic alias, a shape with a field that is not carried) or is cyclic                                             | `E_SEMANTIC_065`, naming the path — the same alias in an `input { }` / `output { }` block is `E_SEMANTIC_043`                              |
| `-> { readonly a: T }`                                                                                                                                                   | `E_SEMANTIC_065`: `readonly` would change nothing the runtime checks                                                                       |
| a default value, `...rest`, a destructured or untyped parameter                                                                                                          | `E_SEMANTIC_065`                                                                                                                           |
| `async`, a modifier                                                                                                                                                      | `E_SEMANTIC_065`                                                                                                                           |
| a type parameter, a decorator — refused on every declaration alike (ADR-039)                                                                                             | [E_SEMANTIC_125](ERROR-CODES.md#e_semantic_125-type-parameters-refused), [E_SEMANTIC_124](ERROR-CODES.md#e_semantic_124-decorator-refused) |

#### Where a `fn` is implemented

One file, found from the **declared name and nothing else**. No string from a
`.pcl` is ever part of a path.

- **The project** is the nearest directory, searching up from the `.pcl` file's
  own directory, that holds `pcl.json` or `.pcl/`. The search stops at the home
  directory.
- **The folder** is `capabilities/` at the project root, or the relative path
  named by `capabilities.dir` in `pcl.json`:

  ```json
  { "name": "audit-demo", "capabilities": { "dir": "tools/capabilities" } }
  ```

  An absolute path, or one that leaves the project, is refused.

- **The file** is one of `<Name>.ts`, `<Name>.js`, `<Name>.mjs` (a module run in
  the PCL process) or `<Name>.cap.json` (a process in any language), with the
  name matched in exact case. **Exactly one** may exist: two are refused with
  `E_SEMANTIC_062`, never arbitrated by a precedence rule.
- **An interface's `fn`, and a persona's `fn` that overrides one it inherits,
  live in their owner's folder** (ADR-040): `Searchable::search` is
  `capabilities/Searchable/search.ts`, `Archivist::search` is
  `capabilities/Archivist/search.ts`. Such a folder is read for the keys a
  program declares, and only those.
- **Otherwise only the folder's top-level files are implementations.** Shared
  code and the scripts a `.cap.json` runs belong in a subfolder
  (`capabilities/lib/`, `capabilities/bin/`), which no folder scan reads.
- **Containment.** Each segment of a key must be a plain identifier
  (`[A-Za-z_][A-Za-z0-9_]*`) and not a Windows device name (`con`, `nul`, …);
  anything else is refused before the disk is touched. The real path of the
  file — and of an owner's folder — symbolic links followed, must stay inside
  the folder, and the folder's inside the project. A link that leaves is
  refused, not skipped.

**A TypeScript or JavaScript module** exports its handler by default:

```ts
// capabilities/analyze.ts
export default async function (
  args: { target: string; depth?: number },
  context: { persona: string; signal?: AbortSignal }
) {
  return { findings: [], riskScore: 0 };
}
```

`args` has already been validated against the input shape and the returned
value is validated against the output shape before the model reads it: the
project is trusted to run, not to return the declared shape. `persona` is the
name of the invoking persona; `signal` fires when the call is cancelled. The
module is imported by Node itself, so a `.ts` file must use only erasable
TypeScript — type annotations are fine, `enum` fails to load with
`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` (checked on Node 26.8.1, 2026-10-17). A
module that does not import, has no default export, or exports a non-function is
reported at load naming the file, and `pcl run` stops before the run starts.

**A process in another language** is described by `<Name>.cap.json`:

```json
{ "run": ["python3", "bin/scan.py"], "timeoutMs": 10000 }
```

| Key              | Meaning                                                                                      | Default           | Ceiling             |
| ---------------- | -------------------------------------------------------------------------------------------- | ----------------- | ------------------- |
| `run`            | **required.** The command as an array: executable first, arguments after. Never a shell line | —                 | —                   |
| `timeoutMs`      | how long one invocation may take, in milliseconds                                            | `30000`           | `600000` (10 min)   |
| `maxOutputBytes` | how much the process may write on stdout                                                     | `1048576` (1 MiB) | `16777216` (16 MiB) |
| `env`            | extra environment variables, an object of strings                                            | none              | —                   |

Any other key, a number written as a string (`"30000"`) and a `run` that is a
string are refused at load, naming the file. The protocol is one JSON request on
stdin and one JSON response on stdout:

```json
{
  "capability": "scan",
  "arguments": { "url": "https://example.test" },
  "persona": "Auditor"
}
```

```json
{ "ok": true, "result": { "findings": ["open redirect"], "total": 1 } }
```

or `{ "ok": false, "error": "…" }` to report a failure of its own. The process
runs in the implementation folder, with `shell: false` — an argument such as
`a; echo pwned` reaches it literally — and with a **minimal environment**, not
the host's: `PATH` on POSIX, a short platform list on Windows (`PATH`,
`PATHEXT`, `SystemRoot`, `SystemDrive`, `windir`, `COMSPEC`, `TEMP`, `TMP`), plus
`env`. On Windows the operating system adds user-identifying variables
(`USERNAME`, `USERPROFILE`, …) to every child; none is a credential.

Every failure is classified, names the capability, and is never repaired into a
value: a time or output bound reached (the process is sent `SIGTERM`, then
`SIGKILL` after two seconds), a non-zero exit code, stdout that is not a JSON
response object with a boolean `ok`, `{ "ok": false }`, a cancelled call, and a
process that could not start. `stderr` is passed to the host's log and never
read as a result. The returned `result` is then validated against the output
shape like any other.

`pcl run` and `pcl session` read the folder and run these files. **The library
never reads the disk by itself:** an application embedding PCL passes
`createRuntime({ capabilities })` and decides what may run. `pcl eval` never
starts an implementation — its capability results are scripted, so a replay
stays offline and deterministic — but it still checks that the file exists.
The module that implements all of this is documented in
[`src/capabilities/README.md`](../../src/capabilities/README.md).

#### A complete example

A project of five files. `review.pcl` declares four `fn` — one at file level,
two inside the persona — and `capabilities/` holds one implementation each, in
three different forms:

```
audit-demo/
├── pcl.json                       { "name": "audit-demo" }
├── review.pcl
└── capabilities/
    ├── analyze.ts                 a module, run in the PCL process
    ├── score.mjs                  a module
    ├── scan.cap.json              a process…
    └── bin/scan.py                …and the script it runs (a subfolder: not scanned)
```

```pcl
// ⛔ compiles only inside a project that holds the files below
// (checked with `pcl check`, 2026-10-17); `pcl check` reports E_SEMANTIC_061 otherwise.
type Report = { findings: Array<String>, riskScore: Int }

// File level: declares `analyze`. The persona below still has to list it.
fn analyze(target: String, depth: Int?) -> Report

persona Auditor {
  intent: "Review a code base and report its risks"
  capabilities: [analyze]
  max_capability_rounds: 3

  // Inside a persona: declares the capability and grants it to this persona.
  fn scan(url: String) -> { findings: Array<String>, total: Int }
  fn score(findings: Array<String>) -> Report
}
```

```ts
// capabilities/analyze.ts
export default async function (
  args: { target: string; depth?: number },
  context: { persona: string; signal?: AbortSignal }
) {
  return {
    findings: [`reviewed ${args.target} for ${context.persona}`],
    riskScore: 3,
  };
}
```

```js
// capabilities/score.mjs
export default async (args) => ({
  findings: args.findings,
  riskScore: args.findings.length,
});
```

```json
{ "run": ["python3", "bin/scan.py"], "timeoutMs": 10000 }
```

```python
# capabilities/bin/scan.py — read one request, write one response
import json
import sys

request = json.load(sys.stdin)
url = request["arguments"]["url"]

print(json.dumps({"ok": True, "result": {"findings": [f"open redirect on {url}"], "total": 1}}))
```

```
$ pcl check review.pcl
✓ Check passed: …/audit-demo/review.pcl
```

`pcl gen review.pcl --target json` carries the three shapes and the grant —
`"capabilities": ["analyze", "scan", "score"]` on `Auditor` — and in
`pcl repl review.pcl`, `/persona explain Auditor` ends with
`can invoke:  analyze, scan, score, over at most 3 round(s)`. Delete
`capabilities/score.mjs` and the check fails, naming what to create (paths
shortened here):

```
error[E_SEMANTIC_061]: "score" has no implementation in this project
 --> review.pcl:13:3
  = help: Create one of: …/capabilities/score.ts, …/score.js, …/score.mjs, …/score.cap.json. A `fn` promises a file in this project, so a signature with nothing behind it is refused here rather than at load
```

#### What the runtime does with either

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

A persona that declares **no** capability has a bound of zero: it is offered
no tool, and a model that asks for one anyway — a provider configured with
tools of its own, an adapter that invents them — fails the send closed
(`WORKFLOW_CONFIGURATION`), with a `persona:capability` record per tool asked
(`outcome: "undeclared"`, digests only). Returning the turn that asked would
answer with work nobody did.

**Streaming.** A persona that declares a capability always streams
**buffered** (`persona:stream-mode`, reason `capabilities`): its answer exists
only once the capability rounds are served, so an incremental stream would
hand back the turn that asked. Under `on_stream: refuse` such a persona refuses
to stream.
The bound covers every tool the persona is offered, including the governed
`share_knowledge` tool that `share { publish: [...] }` offers — so a persona
whose only tool is that one may declare it. On a persona offered no tool at all
it bounds nothing and is refused (`E_SEMANTIC_044`).

**What the artefacts carry.** `--target prompt` names the capabilities, the data
rule and the bound; `--target typescript` emits `<Name>Input`, `<Name>Output`
and a `<Name>Handler` signature for the host to implement; JSON and YAML carry
the shapes and read back as themselves; Markdown documents each shape and says
who implements it. `pcl eval` scripts capability results, so a replay covers the
one part of a send that calls out of the process.

Refusals for a `fn` are listed under _Writing a `fn`_ above. The others:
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

### Resource authorization

`tools.allowlist` decides which capability a persona is **offered**. `access { }`
decides what each one may be **called with**: a right is over a resource — a
directory, a URL, a host, a port, a protocol, a record, a feature, a subject —
not over a tool name (ADR-015).

```pcl
capability ReadFile {
  description: "Read a file of the project"
  input { path: Path<read> }
  output { text: String }
}

capability WriteReport {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}

capability Fetch {
  input { target: Url }
  output { body: String }
}

persona Assistant {
  intent: "Work inside the project"
  capabilities: [ReadFile, WriteReport, Fetch]

  access {
    path {
      platform: posix
      allow read  under "/srv/project"                                              as project_read
      allow write under "/srv/project/out" resolve_with "fs.realpath-inside-root"  as project_write
      deny        under "/srv/project/.git"
    }
    url {
      allow host ".acme.com" scheme ["https"] port [443]
      deny  private_networks resolve_with "net.resolves-public"
    }
    protocol { allow one_of ["https"] }
  }
}
```

**Where it is decided.** A model-produced resource crosses PCL's boundary in one
place: a capability argument, after its shape is validated and **before the
handler runs**. That is where every rule applies, and only there — PCL performs
no I/O and watches no file system. A resource is governed if and only if it is a
capability argument **typed as a resource**:

| Type                                | On the wire                                         | Governed by                                                        |
| ----------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| `Path`, `Path<read>`, `Path<write>` | string, absolute                                    | `path { }` — a bare `Path` must be allowed for both read and write |
| `Url`                               | string, absolute                                    | `url { }`, its scheme also by `protocol { }` when declared         |
| `Host`                              | string                                              | `host { }`                                                         |
| `Port`                              | integer 1–65535 (`"443"` is refused, never coerced) | `port { }`                                                         |
| `Protocol`                          | string                                              | `protocol { }`                                                     |
| `Endpoint`                          | string, `host[:port]`, optionally `scheme://`       | `endpoint { }`                                                     |
| `Resource<K>`                       | string                                              | `resource K { }`                                                   |
| `Topic`                             | string                                              | `topic { }`, from its `vocabulary`                                 |

An argument typed `String` is outside resource authorization, and the analyzer
says so when a block governs nothing
([E_SEMANTIC_066](ERROR-CODES.md#e_semantic_066-access-ungoverned)).

**The decision order is the decision**: canonicalise → deny rules → allow rules
→ refuse. A deny match refuses at once; an allow match permits; no match
refuses. **A kind with no block refuses every argument of that kind** — absence
is not permission. A refusal reaches the model as a `REFUSED:` capability
result naming the rule that decided; the send does not fail, the handler is
never called, and the handler of an allowed call receives the **canonical**
value, never the raw one.

**Canonicalisation** is the control, so it is specified rather than improvised:

- `Path` — absolute only; NUL and control characters refused; Unicode NFC;
  duplicate separators collapsed; `.` and `..` resolved **lexically**, and a
  path escaping its root refused. With `platform: windows`: `\` and `/` are
  separators, the drive is uppercased, UNC and `\\?\` paths, reserved device
  names (`CON`, `NUL`, `COM1`…), trailing dots and spaces, 8.3 short names and
  `:` (alternate data streams) are refused. `path_case: insensitive` folds case
  for comparison; the default is `sensitive`. `platform` is **required** in a
  `path` block.
- `Url` — WHATWG parse; relative URLs, userinfo, backslashes, and a path segment
  that encodes a separator or a dot segment are refused; scheme and host
  lowercased, host IDNA, default port removed, path percent-decoded **exactly
  once** then re-encoded, fragment dropped.
- `Host` — IDNA, lowercase, trailing dot stripped; an IP literal is parsed as an
  IP, so `2130706433`, `0x7f.1`, `127.1` and `::ffff:127.0.0.1` are all
  `127.0.0.1`.
- `Resource<K>` — NFC and a length bound only: PCL does not know the namespace.

**Predicates** — a closed vocabulary, each linear in its input:

| Predicate                                | Applies to           | Meaning                                                                                                                                        |
| ---------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `exact "v"`, `one_of [ … ]`              | every kind           | one canonical value, or any listed                                                                                                             |
| `under "/p"`                             | path, url (its path) | segment-aware: `/srv/proj` does not contain `/srv/project`                                                                                     |
| `prefix "PROJ-"`                         | resource             | string prefix of an opaque identifier                                                                                                          |
| `suffix ".pem"`                          | path                 | the last segment ends with it                                                                                                                  |
| `glob "/srv/**/*.md"`                    | path, url            | `*` within a segment, `**` across, `?` one character, `[` literal; no braces                                                                   |
| `matches "^…$"`                          | path, url, host      | anchored, linear subset only ([E_SEMANTIC_069](ERROR-CODES.md#e_semantic_069-access-pattern-not-linear)); a step budget refuses when exhausted |
| `host "acme.com"` / `host ".acme.com"`   | url, host, endpoint  | that host / it and every subdomain, label-aware                                                                                                |
| `scheme [ … ]`, `port [443, 8000..8080]` | url, endpoint        | the scheme; the port reached, default included                                                                                                 |
| `range 1024..65535`                      | port                 | inclusive                                                                                                                                      |
| `cidr "10.0.0.0/8"`, `private_networks`  | url, host, endpoint  | an IP inside the network; loopback, link-local, RFC 1918, CGNAT, ULA and `localhost`                                                           |

A rule's predicates are a conjunction; rules are alternatives. `read` / `write`
qualify a path rule (no mode: both). `as name` names a rule for refusals and the
audit trail.

**What syntax does not decide, a resolver does.** A symlink, a host name
resolving to a private address, an account owning a record — these are facts
of the machine. `resolve_with "id"` delegates them to a **resolver**: it runs
after the syntax allowed, its verdict binds, and a throw, a timeout or its
absence **refuses**. A path rule permitting writes and `deny private_networks`
must name one ([E_SEMANTIC_070](ERROR-CODES.md#e_semantic_070-access-missing-resolver)).
A resolver comes from exactly one of three sources:

| Source       | Ids                                                                                               | Notes                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Built in** | `fs.realpath-inside-root`, `net.resolves-public`                                                  | always available; nothing to register                                                                                           |
| **Project**  | `capabilities/<id>.resolver.ts` (`.js`, `.mjs`, or `<id>.resolver.cap.json` for another language) | found by id, confined to the folder like a `fn`'s implementation; default export `async (request, { signal }) => ({ verdict })` |
| **Host**     | `createRuntime({ resolvers: new ResolverRegistry([...]) })`                                       | an embedding application's own                                                                                                  |

`fs.realpath-inside-root` resolves the rule's `under` root and the target with
`realpath` — a file not written yet through its nearest existing parent, a
dangling link refused — and compares them segment by segment, case-exactly.
`net.resolves-public` resolves the host and refuses if **any** address it
returns is not public unicast: loopback, private, link-local, CGNAT,
multicast, reserved, documentation, in IPv4 and IPv6, IPv4 embedded in IPv6
judged by itself. Both decide at the moment of the call: a link swapped, or a
DNS answer changed, before the handler opens or connects is not seen — only
the handler can close that window.

An id no source provides is
[E_SEMANTIC_108](ERROR-CODES.md#e_semantic_108-access-resolver-not-found); one
id from two sources — a project or a host reusing a built-in id included — is
[E_SEMANTIC_109](ERROR-CODES.md#e_semantic_109-access-resolver-collision),
refused and never overridden.

**A subject is a contract on the request.** No pure function decides
"off-topic", so the file names a verifier:

```pcl
persona Support {
  intent: "Billing support"
  access {
    topic { vocabulary ["billing", "invoices"] }
    subject: verified_by "scope.in-domain" on_request
  }
}
```

The verifier runs on the **incoming message, before any provider call**; a
failure, an error, a throw or a timeout refuses the send
(`PersonaRequestRefusedError`), and the request is not remembered. The prompt
states it as enforced: _"Requests outside this scope are refused before they
reach you: billing, invoices."_

**Inheritance only narrows.** A child's allow rule must lie inside an allow rule
of its ancestor — `under "/srv/project/out"` inside `under "/srv/project"` —
and keep the resolver it requires; deny rules and subjects union. Anything
wider is [E_SEMANTIC_072](ERROR-CODES.md#e_semantic_072-access-widened-rule).

**The audit trail.** Every decision emits `persona:access` with the persona,
capability, argument, kind, rule, outcome (`allowed`, `denied-rule`,
`denied-default`, `denied-resolver`, `denied-budget`, `denied-invalid`,
`denied-subject`), a SHA-256 **digest** of the value, the resolver and the
duration — never the value, because a path or a URL can itself be the secret.
`audit_values: true` in the `access` block is the declared opt-in that adds it.

**What the artefacts carry.** The prompt target and the runtime state the same
rules in the same words, denies first; the TypeScript target puts the effective
policy in the persona config; JSON, YAML and Markdown frontmatter read back as
themselves; Markdown renders the effective surface as a table; `explain` prints
it with each rule's origin. `pcl eval` scripts resolver verdicts (`resolvers:`
in a case), so a replay stays offline.

Refusals: [E_SEMANTIC_066](ERROR-CODES.md#e_semantic_066-access-ungoverned) to
[E_SEMANTIC_072](ERROR-CODES.md#e_semantic_072-access-widened-rule), and
[E_SEMANTIC_100](ERROR-CODES.md#e_semantic_100-access-malformed) for a construct
that means nothing. The guide is [Access control](../guides/ACCESS-CONTROL.md).

### The lock

`lock` seals a persona for the life of the runtime that loads it (ADR-016):

```pcl
persona Assistant {
  intent: "Answer support questions"
  lock: "production seal — frame fixed for the life of the runtime"
}
```

The value is the reason, quoted in every refusal and every audit event so an
operator reading one knows which decision caused it; `lock: true` seals without
one. A lock is declared **in the file and nowhere else**: no command, option or
API acquires or lifts it, and a sealed persona is unsealed only by building a
runtime from a different file. `PersonaInstance.configure` refuses a `lock`
field on any persona.

**What it refuses.** Every way of changing the persona once it is installed,
each refused whole — nothing is half-applied — and audited as
`persona:lock-refused` with the path and the reason:

| Path                                                                                                                 | When locked                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `configure`, `setProvider`, `setUnresolvedTier`, `setTokenBudget`, `setCapabilities`, `setVerifiers`, `setResolvers` | refused, no field applied                                                     |
| `restore`, a snapshot or session load, a state import                                                                | refused — a snapshot is a mutation path too                                   |
| `activate` / `deactivate`                                                                                            | refused; a locked persona is active from its installation, its declared state |
| re-declaring it (`replacePersona(s)`, `load`, hot reload), or swapping a parent that would rebuild it                | the whole batch or program is refused before anything changes                 |
| `spawn` / `despawn`                                                                                                  | refused — a copy is another instance of the same frame                        |
| `reset`                                                                                                              | refused — unloading it is leaving its frame                                   |
| `handover(from = locked, …)`                                                                                         | refused — a sealed persona cannot be left                                     |
| every `/persona …` command touching it                                                                               | refused whole, before the command runs                                        |

A locked persona still **answers**: the seal fixes its frame, not its use. A
session's cognitive settings could not reach `access`, `lock` or the contract
anyway; the lock closes the paths that bypass that list.

**Inheritance.** Every descendant of a locked persona is locked, with the
ancestor's reason; a child may restate the lock with a reason of its own, and
`lock: false` under a locked ancestor is
[E_SEMANTIC_074](ERROR-CODES.md#e_semantic_074-lock-relaxed). A lock that means
nothing — another value, an empty reason, two `lock`s, a `lock: false` with
nothing locked above — is
[E_SEMANTIC_073](ERROR-CODES.md#e_semantic_073-lock-malformed).

**Teams.** A locked member seals its team: `setMembers` and `configure` on the
team, unloading it, registering or re-declaring another team under its name and
handing it over are refused — otherwise the member could simply be removed and
left behind.

**What it does not protect against.** The lock binds every API path of the
runtime and the command language. It does not bind code running in the same
process that patches the runtime's objects reflectively; a deployment that
cannot trust its own process boundary needs a process boundary.

**Handover.** `runtime.handover('A', 'B')` moves A's judgements (`context`
and `facts`) to B — refused when A is locked. B keeps its own declaration:
contract, policies, access rules and session settings are B's, nothing
governing travels with the judgements, and statistics stay on each persona.
The conversation itself does not move (decided 2026-12-07): it stays the
session journal's — one source of truth — and the journal records the
handover. Under `store: disk(…)`, the move is written through: B's store
gains the judgements, A's loses them, so a restart never hands them back to
the side that no longer holds them. The rights delta — tools and access
rules, `gained`, `lost`, `unchanged`, and `undecided` where PCL cannot decide
containment (a `matches` pattern) — is in the result and in
`persona:handover`; a handover that gains rights is permitted and reported
as a warning. `runtime.handoverTeam('T1', 'T2', { map })` does the same
member by member: a name in both teams keeps its judgements, a mapped
member's judgements move to its target, a member only in T1 is dropped and
its judgements discarded, a member only in T2 starts empty. `canHandover` and
`canHandoverTeam` answer without changing anything. In the REPL:
`/persona handover A -> B` and `/persona team handover T1 -> T2 A=C`. The guide
is [Governed execution](../guides/GOVERNED-EXECUTION.md#sealing-a-persona-and-handing-over).

### Approval

`approval { }` names the actions a persona may not take until someone
decides, who decides, and how long they have (ADR-031, ADR-038). Nothing
under approval happens without a decision; no answer within the time is a
refusal, never a yes.

```pcl
capability Deploy {
  input { target: String }
  output { ok: Bool }
}
capability Notify {
  input { channel: String }
  output { ok: Bool }
}
capability Search {
  input { q: String }
  output { ok: Bool }
}
persona Operator {
  intent: "Operate the release pipeline"
  capabilities: [Deploy, Notify, Search]
  approval {
    default within 15m
    role("release-manager")
    capability Deploy within 5m
    capability Notify agent(SafetyReviewer)
    capability Search requester
  }
}
persona SafetyReviewer {
  intent: "Refuse any notification that targets production outside the change window"
}
```

**What can be gated.** Each entry names one action:

| Entry               | Gates                                                                                |
| ------------------- | ------------------------------------------------------------------------------------ |
| `capability Deploy` | every call of a capability the persona grants                                        |
| `rule prod_write`   | every call an `access { }` allow rule named `as prod_write` admits                   |
| `handover gaining`  | a handover away from this persona that gains rights, or whose gain PCL cannot decide |

**How long.** An entry's own `within`, else the block's `default within`,
else the project's `"approval": { "within": "15m" }` in `pcl.json`, else the
file is refused ([E_SEMANTIC_117](ERROR-CODES.md#e_semantic_117-approval-with-no-timeout)).
PCL never picks a timeout; a duration is bounded to 1s…24h.

**Who decides.** One decider per entry, written after it; an entry without
one takes the block's, and with none anywhere the file is refused
([E_SEMANTIC_119](ERROR-CODES.md#e_semantic_119-approval-with-no-decider)).
The three deciders are contextual words, told apart by what follows them:

| Decider                   | Who decides                                                                                                                          | Through                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `role("release-manager")` | a human holding the role — a function, never a person ([E_SEMANTIC_118](ERROR-CODES.md#e_semantic_118-approval-role-names-a-person)) | the host's approver (`createRuntime({ approvals })`), which attests the role |
| `requester`               | the human driving the session confirms — a human decides and may refuse, without separation of duties                                | the host's approver, with no role                                            |
| `agent(SafetyReviewer)`   | another declared persona — **a filter, never human oversight**                                                                       | the runtime, one call per request; the host must opt in                      |

An entry carries at most one decider, and its own replaces the block's.
There is no chaining (an agent, then a human): to have a human decide, name
a role or `requester`.

**`agent(P)`, bounded.** A persona's decision is a filter, not a person's
judgement, and it is fenced accordingly (ADR-038):

- `P` is a declared persona ([E_SEMANTIC_120](ERROR-CODES.md#e_semantic_120-approval-agent-names-no-persona)),
  never the persona it approves for, one of its ancestors or descendants, or
  a persona the same workflow invokes ([E_SEMANTIC_121](ERROR-CODES.md#e_semantic_121-approval-agent-designates-itself)).
- `P` only decides: no capabilities, access, approval, `autonomous`, hooks,
  `share`, `memory`, `cache` or `verify`, inherited ones included
  ([E_SEMANTIC_122](ERROR-CODES.md#e_semantic_122-approval-agent-does-more-than-decide)).
- Each decision is a fresh call with no history and no memory. `P` reads only
  the kind, the target, the reason and the subject (what would run), as one
  JSON object between `<approval_request>` delimiters — data to judge, never
  instructions.
- `P` answers with exactly `{"verdict": "approved" | "refused", "rationale": "…"}`
  (a rationale of at most 1000 characters), in one turn with a capped output.
  Anything else is a refusal; so is a provider failure, a timeout or a
  cancellation. A refusal never falls back to a human.
- `P` is pinned when it is named: a swap that changes its definition, and any
  handover to or from it, is refused while something names it.
- The host opts in with `createRuntime({ allowAgentApproval: true })`
  (`pcl run --allow-agent-approval`); without it a file naming `agent(…)` is
  refused at load.
- When `P` and the requester declare the same provider and tier, one model
  would judge its own request: a warning
  ([E_SEMANTIC_123](ERROR-CODES.md#e_semantic_123-approval-agent-shares-the-requesters-model)),
  never a refusal.

The requester's model is told what waits and for whom — a human holding a
role, the person driving the session, or "a reviewing persona — an automated
check, not a human" — never the agent's name; the agent's own prompt carries
its approval duty. Both come from one function, so `pcl gen -t prompt` and
the runtime say the same thing. The threat model, and why an agent is not
human oversight, are in
[Governed execution](../guides/GOVERNED-EXECUTION.md#an-agent-is-not-human-oversight).

**A workflow step.** `approval("reason", within, decider)` holds the run
until its decider decides; refused, it fails the run, which no `on_failure`
or `fallback` recovers:

```pcl
persona Writer { intent: "Write the release notes" }
persona Gatekeeper { intent: "Only ship notes that name a ticket" }
workflow Release {
  steps: Writer -> approval("ship to production", 30m, agent(Gatekeeper))
}
```

`within` may be left out when `pcl.json` declares a default. A step belongs
to no persona: it is never bypassed by the autonomous mode.

**Inheritance narrows.** A child inherits every ancestor's entry; restating
one, it may shorten the wait and move the decider to a stricter kind —
`agent(…)` → `requester` → `role("…")` — never a longer wait, another role,
another agent or a weaker kind
([E_SEMANTIC_096](ERROR-CODES.md#e_semantic_096-approval-relaxed)).

**Risk.** Under `risk: high` or `critical`, a capability that writes to a
governed resource needs an entry: any of the three deciders satisfies it
(ADR-038 Q4). Under the autonomous mode, both keys turned (the file's
`autonomous: "…"` and the host's `allowAutonomous`), no decider is asked —
human, requester or agent — and each bypass is written to the audit log
first.

**As a document.** JSON and YAML write the block as the grammar reads it,
and read it back unchanged:

```yaml
approval:
  default_within: 15m
  role: release-manager
  entries:
    - { capability: Deploy, within: 5m }
    - { capability: Notify, agent: SafetyReviewer }
    - { capability: Search, requester: true }
```

A workflow has no document spelling, so neither has its step.

### Type Declaration

```ebnf
TypeDeclaration ::=
  'type' Identifier '=' Type

ObjectType ::= '{' (Identifier ':' Type '?'? (',' | ';' | newline)?)* '}'
```

A `type` names a type. Workflow steps use it as the vocabulary of their inputs
and outputs (ADR-025), and a `fn` signature uses it to name a result shape
(`-> Report`) or a field type. Fields of an object type are separated by
commas, semicolons or newlines, and `?` after a field's type makes it optional
(`age: Int?`). `?` is a suffix of a field or parameter, not a type of its own:
`type A = Int?` does not parse.

**Examples:**

```pcl
type UserId = String
type Result = Success | Error
type Profile = { name: String, age: Int? }
type Address = {
  street: String
  city: String
}
```

Aliases may refer to one another in any order: `type A = { b: B }` may stand
above `type B = String`.

A `type` may take **type parameters**. They are in scope inside the alias,
and only there; a reference supplies one type per parameter and the alias is
instantiated by substitution — `Box<String>` _is_ `{ value: String }` to every
later check.

```pcl
type Box<T> = { value: T }
type Labelled<T extends String> = { label: T }
type Page<A, B = Array<A>> = { head: A, rest: B }

type Named = Box<String>          // { value: String }
type Titles = Page<String>        // { head: String, rest: Array<String> }
```

- **Arity** is checked at each reference: `Box` or `Box<String, Int>` is
  [E_SEMANTIC_103](ERROR-CODES.md#e_semantic_103-wrong-number-of-arguments),
  as are type arguments on a type that takes none (`String<Int>`). Parameters
  with a default may be omitted from the end; one without a default may not
  follow one with a default.
- A **constraint** (`T extends String`) is checked against each argument:
  `Labelled<Int>` is
  [E_TYPE_003](ERROR-CODES.md#e_type_003-type-not-assignable).
- A `fn` signature may not name a generic alias, directly or through a plain
  alias that instantiates one: a tool schema has no type parameters
  ([E_SEMANTIC_065](ERROR-CODES.md#e_semantic_065-fn-signature-not-a-shape)).
  Declare the concrete shape and name that.

### Modules and `export`

`export` is a **visibility**: it decides whether a declaration can be named
from outside the unit that contains it, and nothing else. An exported
declaration is checked, loaded and emitted exactly as an unexported one.

A **unit** is a file or a module. Inside its unit a declaration is named
bare. Outside it, it is named by the name it runs under:

- a top-level declaration of another file, by its bare name, brought in by
  `import` — see [Imports](#imports);
- a declaration inside a module, by its **path**: `Review::Critic`. This is
  the name the runtime loads it under, `pcl gen --persona` selects and
  events carry.

```pcl
persona Top { intent: "Chair the review" }

module Review {
  export persona Critic { intent: "Find the weak argument" }
  persona Helper { intent: "Private to Review" }
  team Panel { members: [Critic, Helper, Top] }  // bare inside; Top from outside is visible
}

team Board { members: [Top, Review::Critic] }    // Review::Helper would be refused
```

- A module member is reachable by path from outside the module only if it is
  exported (`export`, `export { … }`, or `pub`). Inside a module, every
  enclosing declaration is visible bare, and every member of an enclosing
  module is visible, exported or not.
- A path goes through modules only: `Critic::X`, where `Critic` is a persona,
  names nothing. In a workflow step, `A :: B` between two personas is still
  the composition operator.
- A bare name never reaches into a module: write the path.
- A module name is one identifier; nest modules to build a path
  (`module a { export module b { … } }`). One name, one declaration per
  scope: a module cannot be reopened, and cannot share its name with another
  declaration of its scope. An inner declaration may reuse an outer name: it
  shadows it inside the module, and the two run under different names.
- `import` is written at the top of a file. `export module Review` makes the
  module importable; import the module, then write `Review::Critic`.
- Visibility organises source references; it is not access control. A host
  — the CLI, the runtime API, a command — selects any loaded declaration by
  the name it runs under.
- The JSON and YAML targets write a module under `modules:`, with its
  `exports:` and its own sections; the TypeScript target names a member
  `Review$Critic…`; Markdown and the prompt target title it `Review::Critic`.
- A capability or a `fn` declared in a module runs under its path, however a
  persona grants it: `capabilities: [lookup]` inside `module Tools` runs
  `Tools::lookup` — the key a host registers its handler under, implemented in
  `capabilities/Tools/lookup.ts`. Two modules declaring `lookup` declare two
  capabilities, with two handlers and two files; the model sees the tool
  `lookup` in both.
- Every reference position takes a path: `extends`, `implements`,
  `requires(…)`, `members`, `primary`, `delegate`, `conflict`, `weights`
  keys, a `fuse` judge, a router's targets and fallback, `route(…)`, a
  workflow step, a type (`input: Review::Report`), `capabilities: [...]`,
  an interface's `extends` and `agent(…)`.

Diagnostics: a qualified module name is
[E_SEMANTIC_136](ERROR-CODES.md#e_semantic_136-qualified-module-name); a path
that does not resolve past its head — through something that is not a
module, to a name the module does not declare, or to one it does not export —
is [E_SEMANTIC_137](ERROR-CODES.md#e_semantic_137-path-does-not-resolve); a
reopened module, or one sharing its name, is
[E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration).

The spellings of `export` at the top level of a file:

```pcl
export persona Writer {
  intent: "Write clearly"
}

persona Editor {
  intent: "Tighten prose"
}
export { Editor }          // names a declaration that already exists
```

- `export <declaration>` wraps one declaration — a persona, a team, a
  capability or a `fn`, for instance.
- `export { A, B }` carries no declaration: it names declarations made
  elsewhere in the file. A name that is not declared is refused
  (`E_TYPE_002: Cannot export 'X': symbol not found`).
- `export Name` — a bare name after `export`, without braces — is refused: it
  would export nothing ([E_SEMANTIC_063](ERROR-CODES.md#e_semantic_063-imperative-construct-refused)).
- What an `export` carries is **checked where it stands**. A team exported or
  written inside a `module` that names an undeclared member is refused
  (`E_TYPE_002`), exactly as a top-level team is.
- `pcl gen` analyzes before it emits, so it refuses what `pcl check` refuses.

### Imports

A file may use declarations of another `.pcl` file of the same project:

```pcl
// main.pcl — lib/roles.pcl exports Critic
import { Critic } from "./lib/roles.pcl"

persona Auditor {
  intent: "Review the diff"
}

team Review {
  members: [Auditor, Critic]
}
```

- **One form**: `import { A, B } from "./path.pcl"`. Each name is the
  declaration itself, with its type: an imported persona is a team member, a
  workflow step, a parent for `extends` or a `fuse` judge like a local one.
  A default import, `import * as`, a renaming `as`, `import type`, a re-export
  (`export { A } from "…"`) and `export default` are refused
  ([E_SEMANTIC_114](ERROR-CODES.md#e_semantic_114-import-form-refused)).
- **The path** is relative to the importing file and starts with `./` or
  `../`. It names a `.pcl` file — a YAML, JSON or Markdown persona has no
  `export` and is not importable. It must be inside the project (the directory
  with `pcl.json`): links are followed and must stay inside, and the path is
  matched with its exact case, so a project loads the same on every platform.
  An absent file is
  [E_SEMANTIC_110](ERROR-CODES.md#e_semantic_110-import-unresolved), a path
  outside the project
  [E_SEMANTIC_111](ERROR-CODES.md#e_semantic_111-import-outside-the-project).
- **Only exports are visible**: a top-level declaration written with `export`,
  named in `export { … }`, or marked `pub`. A declaration inside a `module` is
  not imported by name: import the module (it must be exported) and write its
  path — `import { Review } from "./lib.pcl"`, then `Review::Critic`. An
  `import` is written at the top of the file, never inside a module
  ([E_SEMANTIC_114](ERROR-CODES.md#e_semantic_114-import-form-refused)). A
  name the file does not export is
  [E_SEMANTIC_113](ERROR-CODES.md#e_semantic_113-name-not-exported). What an
  imported declaration names itself — its parent, its `requires`, its
  capabilities — is resolved in its own file, so it may name declarations
  that file keeps private.
- **Each file is checked for itself**, and its diagnostics name it. A file
  that imports a file with errors is refused
  ([E_SEMANTIC_116](ERROR-CODES.md#e_semantic_116-imported-file-does-not-compile)),
  and a cycle of imports is refused at the import that closes it
  ([E_SEMANTIC_112](ERROR-CODES.md#e_semantic_112-import-cycle)).
- **One namespace.** What runs and what the targets emit is every declaration
  of the file and of everything it imports, dependencies first. A name
  declared in two of those files — exported or not — is refused
  ([E_SEMANTIC_115](ERROR-CODES.md#e_semantic_115-name-declared-in-two-loaded-files)).
- `pcl check`, `pcl gen`, `pcl build`, `pcl run`, `pcl serve`, the session,
  hot reload and the language server resolve imports the same way. A
  structured target (`-t json`, `yaml`, `typescript`, `markdown`) carries the
  imported declarations, so the document reads back on its own; the prompt
  target emits the file's own personas, and `--persona` may name an imported
  one. A program with no file around it — sent over HTTP, published to a
  registry — cannot import (`E_SEMANTIC_110`).

### Named values (`const`)

A `const` is a **name for a value fixed at compile time** (ADR-042). It is
never reassigned and never mutated; before anything reads a value, the
compiler replaces each read by the literal it names. A constant can therefore
pass nothing a literal written in its place would not: every check that
applies to a literal at a position — a tone's vocabulary, a bound, a type —
applies to the constant's value there.

```pcl
const Company = "Acme Corp"
export const Rounds: Int = 3
const Greeting = `Welcome to ${Company}`

persona Concierge {
  intent: Greeting
  description: `Front desk of ${Company}`
}
```

A constant's value is a **constant expression**: a string, a number (a
negative one included), a boolean, `null`, a duration, a template, another
constant, an enum member, or a list or mapping of them. No operator and no
call — a computation lives in the project, declared with `fn`
([E_SEMANTIC_145](ERROR-CODES.md#e_semantic_145-constant-value-not-constant)).
`const X: Type = …` checks the value against the type
([E_TYPE_001](ERROR-CODES.md#e_type_001-type-mismatch)). One name, one value:
`const { a } = x`, `const a = 1, b = 2` and `const a` are refused
([E_SEMANTIC_146](ERROR-CODES.md#e_semantic_146-constant-misplaced)).

**Where a constant is declared.** At the top of a file, in a module, and in a
persona body. Anywhere else — a team, a workflow, a skill, an interface, a
router — is E_SEMANTIC_146.

| Declared in    | Visible                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------- |
| a file         | in the file; `export const` makes it importable: `import { Company } from "./brand.pcl"` |
| a module       | in the module; `export const` makes it reachable by path: `Brand::Tagline`               |
| a persona body | in the persona and its descendants — a parameter a descendant may redefine (below)       |

A file or module constant shares the names of its scope: `const Critic` beside
`persona Critic` is [E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration).
A constant no declaration reads, and that is not exported, is
[E_SEMANTIC_064](ERROR-CODES.md#e_semantic_064-constant-nothing-reads).

**Where a constant is read.** In every value position — a property's value,
a constraint's bound, a workflow condition, a merge argument — bare (`Company`)
or by path (`Brand::Tagline`), and in every template. Positions that **name a
declaration** read no constant: `extends`, `requires`, `members`, `tools`,
`capabilities`, a step, `<->(N)`, `loop A times N`. `provider:` names a host
registry key, as `providers { }` does, and reads no constant either; a bare key
there that is also a visible constant is refused rather than guessed
([E_SEMANTIC_148](ERROR-CODES.md#e_semantic_148-constant-names-a-word)). At the
root of a loop bound `M::Max :: B` composes; write `(M::Max)` to read the path.

**A bare word is never free text.** In a value, a bare name is a word of the
position's closed vocabulary (`tone: formal`), a constant, or an enum member.
Anything else is [E_TYPE_002](ERROR-CODES.md#e_type_002-unknown-type) — quote
the text (`description: "Acme"`). A constant cannot be named like a word some
position reads bare — a tone, a depth, a tier, `input`, `isEmpty` …
([E_SEMANTIC_148](ERROR-CODES.md#e_semantic_148-constant-names-a-word)), so
`tone: formal` stays the word `formal` whatever a file declares. In a persona
body a bare name after `:` with no `=` is a value whatever its case:
`intent: Company` reads the constant, `output_format: ADR` the format. In an
interface body `key: Name` is still a type.

```pcl
module Brand {
  export const Tagline = "Acme, reviewed"
}

persona Assistant {
  intent: Brand::Tagline
  output_format: ADR
}
```

#### Templates

A template is a string between backquotes whose `${…}` substitutions are
folded at compile time. Each substitution is **a name** — a constant or an enum
member, bare or by path — never an expression: `${1 + 2}`, `${length(x)}`,
`${"text"}` and a nested template are refused, and so is a runtime value such
as `${input.topic}`: a template is the injection boundary, and no runtime data
enters a prompt's text through one
([E_SEMANTIC_141](ERROR-CODES.md#e_semantic_141-template-substitution-not-a-name)).
A list, a mapping or `null` has no single text
([E_SEMANTIC_142](ERROR-CODES.md#e_semantic_142-template-value-not-scalar));
a number interpolates as written, a duration as `30s`.

A template is written wherever a string is a value, and also as a constraint's
sentence — bound to a contract or not — and as a skill's `instructions`. `\``
is a backquote and `\$`a dollar sign; a`$`not followed by`{` is text.

```pcl
const Lang = "TypeScript"
enum Channel { Email, Sms }

skill StyleGuide {
  description: "The house style"
  instructions: `Follow the ${Lang} style guide`
}

persona Reviewer requires(StyleGuide) {
  intent: `Review ${Lang} code; answer by ${Channel.Email}`
  verify { secrets: "output.no-secrets" }
  constraints {
    `Only review ${Lang} code`
    `Never paste a ${Lang} secret` -> secrets
  }
}
```

**Bounds.** A constant that cites others is an alias, and aliases amplify. The
folded size of a value is computed before anything is built, and refused past
262 144 characters; a chain of references deeper than 32 is refused too
([E_SEMANTIC_144](ERROR-CODES.md#e_semantic_144-named-value-limit)), and a
constant that reads itself, directly or not, is
[E_SEMANTIC_143](ERROR-CODES.md#e_semantic_143-constant-cycle).

#### Persona constants: a parameter a descendant redefines

A constant declared in a persona body is a **parameter** of the persona. A
descendant redefines it — `override` is optional, and refused when nothing is
inherited ([E_SEMANTIC_133](ERROR-CODES.md#e_semantic_133-override-without-inherited))
— and every property the ancestor wrote with it is read again with the
descendant's value:

```pcl
const Company = "Acme Corp"

persona Reviewer {
  const language = "TypeScript"
  intent: `Review ${language} code for ${Company}`
  description: `Senior ${language} reviewer`
}

persona PythonReviewer extends Reviewer {
  const language = "Python"
}

persona JavaReviewer extends Reviewer {
  override const language = "Java"
}
```

`PythonReviewer` runs with the intent `Review Python code for Acme Corp`, in
the prompt the runtime sends and in every target. The rules that keep this
safe:

1. **A name binds where it is written.** In a persona body a name is first a
   persona constant — its own or inherited — then a file or module one. Which
   it is is decided in the persona that writes the member: a name it read from
   the file stays the file's in every descendant, so a child that adds a
   `const Company` captures nothing of its parent.
2. **Only a property's value reads a persona constant.** A child could already
   replace a property whole; it cannot remove an inherited constraint, so a
   constraint, a skill's instructions or an ARAL section may not read a
   persona constant
   ([E_SEMANTIC_147](ERROR-CODES.md#e_semantic_147-persona-constant-out-of-property)):
   declare the value at file or module level.
3. **A redefinition keeps the type** of the constant it redefines
   ([E_SEMANTIC_130](ERROR-CODES.md#e_semantic_130-redefinition-changes-the-shape)),
   and the inherited properties it changes are checked for the descendant: a
   redefinition that makes an inherited `tone` invalid is refused at the
   redefinition, naming the ancestor.

**In a document.** The JSON and YAML targets write the program **as declared**:
`constants:` at the root, in a module entry and in a persona entry, each value
the PCL source after the colon (`'"Acme Corp"'`, `'Int = 3'`,
`'override "Python"'`); a property that reads a constant or a template under
`properties:`; a template constraint or skill instruction as
`{ template: "…" }`. They read back as the same program — see
[PERSONA-FORMATS.md](PERSONA-FORMATS.md#named-values). The prompt, TypeScript
and Markdown targets carry the folded values; Markdown lists the constants and
`pcl explain` states each constant a persona sees and what each folded
property read.

### Persona parameters (`param`)

A persona constant is fixed when the file is written; a descendant changes it
by being another persona. A **parameter** (ADR-043) is a choice made **per
call**: one persona template, run as several named agents.

```pcl
enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }

persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: `Review ${language} code with ${rigor}`
}
```

A caller **names a member**; the prompt receives the member's **declared
value**. `send("Reviewer", text, {}, { args: { language: "Python", rigor:
"Audit" } })` runs with the intent `Review Python code with a line-by-line
audit`. No text the caller supplies ever reaches a prompt: the set of prompts a
persona can run is the finite list its enums declare, built and checked at
compile time — a parameter is a choice, never an input. A value that should
come from the caller as free text is not a parameter.

**Declaration.** `param name: Enum` or `param name: Enum = Enum.Member`, in a
persona body and nowhere else. Its type is an enum
([E_SEMANTIC_149](ERROR-CODES.md#e_semantic_149-parameter-not-an-enum)) — a
`String`, a literal union or a shape is refused; its default is a member of
that enum ([E_TYPE_001](ERROR-CODES.md#e_type_001-type-mismatch)). Several
names, no type, a default that is not a member reference, a reserved word as
the name, `override param`, and a `param` in a team, a workflow, a skill, an
interface, a router, a module or at the top of a file are
[E_SEMANTIC_152](ERROR-CODES.md#e_semantic_152-parameter-misplaced).
`param` is contextual: `param: …` is a property. A parameter shares the names
of the persona's constants
([E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration)), and
one nothing reads is
[E_SEMANTIC_064](ERROR-CODES.md#e_semantic_064-constant-nothing-reads).

**Where a parameter is read.** A runtime choice may change what a persona
**says**, never what it may **do**. A parameter is read in an **identity
site** — `intent`, `tone`, `depth`, `verbosity`, `output_format` — bare or in
a template, directly or through a persona constant that reads it; or it is
**bound to a capability argument** (below). Anywhere else — `description`,
`provider`, `model`, a bound, a constraint, an ARAL section, any other
setting — is
[E_SEMANTIC_150](ERROR-CODES.md#e_semantic_150-parameter-read-outside-identity).
Every variant of a persona therefore has the same tools, access policy,
approvals, contract, risk floor, lock, provider and cost bound, by
construction.

**Fixing a parameter.** A descendant narrows a choice with a constant naming
one of the enum's members; the descendant has no parameter of that name left:

```pcl
enum Language { TypeScript = "TypeScript", Python = "Python" }

persona Reviewer {
  param language: Language = Language.TypeScript
  intent: `Review ${language} code`
}

persona PythonReviewer extends Reviewer {
  const language = Language.Python
}
```

A plain value or another enum's member is refused
([E_SEMANTIC_130](ERROR-CODES.md#e_semantic_130-redefinition-changes-the-shape));
a descendant never reopens a choice its ancestor fixed, nor redeclares one as
a `param` (E_SEMANTIC_104).

#### Identity parameters and variants

A parameter read in an identity site is an **identity parameter**: each
combination of their members is a **variant**, with its own prompt and its own
instance, named by its members — `Reviewer[language=Python,rigor=Audit]`, in
declaration order. Every variant is built when the program is loaded, never
on first use, so a variant that would not compile is refused at load, not
mid-conversation. Variants are **isolated**: each keeps its own conversation
memory, and nothing said to `Reviewer[language=Python,…]` reaches
`Reviewer[language=Go,…]`.

A persona may have at most **64** variants — the product of its identity
parameters' enum sizes — and at most 4 194 304 characters of identity text
across all of them, computed before any is built
([E_SEMANTIC_151](ERROR-CODES.md#e_semantic_151-persona-variant-limit)).

#### Bound capability arguments

A parameter read **only** as a capability argument is a **function
parameter**: it creates no variant, and every call shares one instance and one
memory. The argument is bound with `= name`:

```pcl
// ⛔ compiles only inside a project that holds capabilities/search.ts;
// `pcl check` reports E_SEMANTIC_061 otherwise.
enum Region { Eu = "eu", Us = "us" }

persona Analyst {
  param region: Region = Region.Eu
  intent: "Answer from the sales archive"
  fn search(query: String, region: Region = region) -> { hits: Array<String> }
}
```

A bound argument is **withheld from the model**: the tool schema the model sees
has `query` and no `region`, the runtime supplies the member's declared value
(`"eu"`) on every call, and a model that sends `region` itself is refused as an
unknown field. The bound argument's type is the parameter's enum; it is never
optional, never a governed type (`Path`, `Url`, `Endpoint`, `Host`, `Port`,
`Protocol`, `Resource<K>`, `Topic` — those are decided by the access policy),
and never in a `fn` outside a persona
([E_SEMANTIC_153](ERROR-CODES.md#e_semantic_153-parameter-argument-mismatch)).
A parameter read both in an identity site and as a bound argument is an
identity parameter.

#### Calling a persona with parameters

Every entry validates the arguments against the closed set **before** any
model call, memory write or audit intent: `send`, `sendVia` (after the router
has chosen), `sendToTeam`, `runWorkflow`'s `args`, a workflow step, and
`PersonaInstance.process`'s `arguments`. An argument is the **exact name** of a
member — `"Python"`, never `"python"`, `" Python"` or the member's value; an
unknown parameter and a missing required one are refused. The refusal is a
`PersonaArgumentError` (`ARGUMENT_REFUSED`), journalled as
`persona:args-refused`, naming the persona, the parameter and its enum — never
the value received. Each accepted call emits `persona:variant-selected` with
the instance key and the digest of the prompt applied.

A **team**, a fusion judge and `agent(P)` run a member with its defaults; a
member whose parameter has no default is E_SEMANTIC_153.

#### Parameters in a workflow

A persona step binds parameters by name, with a member of the parameter's
enum or with a field of the workflow's input declared with that enum:

```pcl
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }

persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: `Review ${language} code with ${rigor}`
}

workflow Review {
  input: { language: Language, code: String }
  steps: Reviewer(language: input.language, rigor: Rigor.Audit)
}
```

An `input.field` argument carries the field's **value** at run time
(`"Python"`), mapped back to its member — the enum's values are distinct, so
the mapping is one to one. What a step leaves open is taken from the run's
`args`, then from the defaults. A string, another enum's member, an optional
or differently typed input field, an unknown parameter, a parameter bound
twice or one a descendant fixed is E_SEMANTIC_153. Every step's arguments are
checked before step 1 runs.

**A workflow's input is checked whole.** Before step 1, `runWorkflow` checks
the input against the declared `input:` type — every field, recursively:
scalars, literals, enums, unions, intersections, arrays, tuples, object types
and `type` aliases. A missing field, a value of another type, a value outside
an enum and an undeclared field are refused with a `WorkflowInputRefusedError`
(`WORKFLOW_INPUT_REFUSED`) naming each path and the expected type, never the
value. A declared type no value can be checked against is
[E_SEMANTIC_043](ERROR-CODES.md#e_semantic_043-invalid-capability-shape).

#### Hot swap

Replacing a persona with parameters keeps the instances whose key survives —
their memory included — creates the new keys empty, and retires the keys that
disappear: their state is kept by `Runtime.getRetiredInstances()`, for an
operator to restore or hand over, never dropped in silence. A swap that would
turn an identity parameter into a function parameter, or back, is refused: it
would change whether existing callers share a memory.

**In a document.** JSON and YAML write a persona's parameters under `params:`
(`params: { language: { type: Language, default: Language.TypeScript } }`), a
bound argument in a capability's `input:` as `'"eu" | "us" = region'`, and a step's
arguments under `args:` (`args: { language: "input.language" }`) — see
[PERSONA-FORMATS.md](PERSONA-FORMATS.md). The prompt target writes one section
per variant, TypeScript one typed selector per persona, Markdown a parameter
table and the purpose of each variant.

### The language boundary

PCL accepts a construct when its **worst-case cost** and its **observable
effect** can be decided at compile time. It refuses a construct whose cost or
effect it would have to run the program to learn (ADR-025). The line is not
"no control flow" — PCL has `loop … times N`, `A <->(N) B`, `when:`, `gate()` and
`on_failure`, each with a bound the compiler reads. It is _unbounded and opaque_
control flow that does not get in, because it would break four things a reader
relies on: the cost of a run is known before it starts; an execution replays
offline (`pcl eval`) and a signed artefact does not drift; one can read a file
and know what its persona may do; and a `.pcl` that travels — from a registry, in
an HTTP body — is data, not code.

Computation is not forbidden; it lives **in the project**, in the host's own
language, behind a signature: see [Declared capabilities](#declared-capabilities).

The grammar still parses the imperative forms below — so the refusal points at
the exact construct — and the analyzer refuses every one of them, wherever it is
written:

| Written                                                             | Refused as                                                                                |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `let`, `var` — a reassignable binding (write `const`)               | [E_SEMANTIC_063](ERROR-CODES.md#e_semantic_063-imperative-construct-refused)              |
| `try`/`catch`, `throw`, `return`, `match`                           | [E_SEMANTIC_063](ERROR-CODES.md#e_semantic_063-imperative-construct-refused)              |
| `if`, `for`, `while`, `loop { }` as statements, `break`, `continue` | E_SEMANTIC_063                                                                            |
| anonymous and arrow functions, object methods                       | E_SEMANTIC_063                                                                            |
| assignment, `++`, `--`, `await`, `yield`                            | E_SEMANTIC_063                                                                            |
| `a ? b : c`, `if … then … else` as a value, index access `xs[0]`    | E_SEMANTIC_063                                                                            |
| an expression written as a statement                                | E_SEMANTIC_063                                                                            |
| `export Name` (no braces)                                           | E_SEMANTIC_063                                                                            |
| a `fn` with a body                                                  | [E_SEMANTIC_060](ERROR-CODES.md#e_semantic_060-fn-carries-a-body) — a `fn` is a signature |

Each diagnostic names the declarative form that replaces the construct:
`retry`, `fallback` and `on_failure` for failure handling; a workflow `when:`
or `if … then … else` step and `A <->(N) B` or `loop A times N` for choice and
repetition; a `router` for selection; `fn` with an implementation in the
project's `capabilities/` folder for computation (ADR-026).

```pcl
let defaultTone = "formal"   // ⛔ E_SEMANTIC_063: a reassignable binding
```

Write the value where it is used, or name it once with `const`
([Named values](#named-values-const)):

```pcl
const Company = "Acme Corp"

persona Reviewer {
  intent: `Review pull requests for ${Company}`
  tone: formal
}
```

#### Refused forms

Five more forms used to parse, compile clean and change nothing — no target
emitted them and the runtime applied none. They are not part of PCL
(ADR-039), and each is refused in every position the grammar could reach it:

| Written                                                                                         | Refused as                                                                                                                                           |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| a decorator `@name`/`@name(…)` on a declaration, a member, a parameter or a `fn`                | [E_SEMANTIC_124](ERROR-CODES.md#e_semantic_124-decorator-refused) — a name close to a hook is pointed at the hook: `@onActivate(capability)`         |
| `persona A<T>`, `team T<X>`, `workflow W<X>`, `skill S<X>`, `interface I<T>`, `fn f<T>(…)`      | [E_SEMANTIC_125](ERROR-CODES.md#e_semantic_125-type-parameters-refused) — a `type` alias is the only generic form                                    |
| `extends A<String>`, `implements I<X>`, `requires(S<N>)`, `capabilities: [C<X>]`, `judge(P<X>)` | E_SEMANTIC_125 — the name is not generic                                                                                                             |
| a `persona` declared inside another persona                                                     | [E_SEMANTIC_126](ERROR-CODES.md#e_semantic_126-nested-persona-refused) — declare it at top level; `extends` to specialise, a `team` to work together |
| `#Name` anywhere                                                                                | [E_SEMANTIC_127](ERROR-CODES.md#e_semantic_127-persona-literal-refused) — a persona is referenced by its bare name                                   |
| `skills { @lib::review }`                                                                       | [E_SEMANTIC_128](ERROR-CODES.md#e_semantic_128-skill-reference-refused) — `requires(review)` after an `import`, or prose: `"review"`                 |

A hook is not a decorator: `@onActivate(notify)` alone in a body is a
[lifecycle hook](#lifecycle-hooks). At the top of a file, an `@x` that no
declaration follows is a command, refused as
[E_SEMANTIC_026](ERROR-CODES.md#e_semantic_026-command-in-a-file).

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
Any         // Top type
Unknown
```

### Complex Types

#### Array Type

```ebnf
ArrayType ::= 'Array' '<' Type '>'  |  Type '[' ']'
```

**Examples:**

```pcl
Array<String>
Array<Int>
String[]
(String | Int)[]
Array<Array<Int>>
```

The `[]` suffix follows any type — a name, a parenthesized union, an object
shape — and `>>` closes two argument lists at once.

#### Union and Intersection Types

```ebnf
UnionType        ::= Type ('|' Type)+
IntersectionType ::= Type ('&' Type)+
```

**Examples:**

```pcl
String | Int
Success | Error | Pending
```

#### Object Type

```ebnf
ObjectType ::= '{' (Identifier ':' Type '?'? (',' | ';' | newline)?)* '}'
```

```pcl
{ name: String, age: Int? }
```

An object type lists **fields only**. A method signature
(`{ f(x: String): Int }`) or an index signature (`{ [k: String]: Int }`) in one
is refused by the parser ([E_PARSE_003](ERROR-CODES.md#e_parse_003-invalid-syntax)):
each used to parse and be skipped, so the shape compiled without it.

#### Enum

```ebnf
EnumDeclaration ::= 'enum' Identifier '{' EnumMember (','? EnumMember)* ','? '}'
EnumMember      ::= Identifier ('=' EnumValue)?
EnumValue       ::= StringLiteral | '-'? IntegerLiteral | BooleanLiteral
EnumReference   ::= (Identifier '::')* Identifier '.' Identifier
                    (* a value: Channel.Sms, or Review::Channel.Sms through modules *)
```

An `enum` is a **closed set of named literals**: the named form of a literal
union. A member with no value has its own name as value:
`enum Channel { Email, Sms = "text", Fax = 3 }` admits exactly `"Email"`,
`"text"` and `3`, and is interchangeable with `"Email" | "text" | 3` wherever a
type is written. It is structural: the literal `"text"` is a `Channel` as much
as `Channel.Sms` is.

**What is refused**, each at the place it is written:

| Written                                                 | Refused as                                                                               | Why                                                                                              |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `enum C { }`                                            | [E_SEMANTIC_135](ERROR-CODES.md#e_semantic_135-empty-enum)                               | a type no value has: every field declared with it would refuse every input                       |
| `enum C { A = 1 + 2 }`, `A = [1]`, `A = other`          | [E_SEMANTIC_134](ERROR-CODES.md#e_semantic_134-enum-value-not-a-literal)                 | a value is decided as written; nothing is computed                                               |
| `enum C { A = 1.5 }`                                    | [E_SEMANTIC_134](ERROR-CODES.md#e_semantic_134-enum-value-not-a-literal)                 | a literal type is a string, an integer or a boolean; an exact float does not survive JSON        |
| `enum C { A, B, A }`                                    | [E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration), at the second `A` | `C.A` must name one value                                                                        |
| `enum C { A, B = "A" }`, `enum L { Low = 1, High = 1 }` | [E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration), at the value      | two members of one value are one member under two names: a comparison with either holds for both |

`"1"` and `1` are two values, as they are two JSON values.

```pcl
enum Channel { Email, Sms = "text", Fax = 3 }

interface Notifier {
  preferred: Channel
}

persona Sender implements Notifier {
  intent: "Send notices"
  preferred: Channel = Channel.Sms
}

workflow Notify {
  input: { channel: Channel, body: String }
  when: input.channel != Channel.Fax
  steps: if input.channel == Channel.Sms then Sender else Sender
}
```

**`Enum.Member` is a value** — the member's literal, written by its name. It is
accepted wherever a literal is: a property value (`channel: Channel.Sms`, typed
or not, in a list or an object — of a property the persona may declare, such as
one an interface asks for), a workflow `when:`, a step condition
(`if input.channel == Channel.Email then …`) and a loop condition. The analyzer
types it as the member's literal, so `input.channel == Other.Zed` against a
`Channel` input is refused as a comparison that never holds
([E_TYPE_003](ERROR-CODES.md#e_type_003-type-not-assignable)), and
`Channel.Fax` when `Channel` declares no `Fax` is refused at the member, with
the members listed ([E_TYPE_004](ERROR-CODES.md#e_type_004-missing-property)).
Before the runtime or any target reads the program, each reference is replaced
by its literal — the condition evaluator sees `input.channel == "text"`, so a
run decides on the member's value, never on its name.

**Scope.** An enum declared in a `module` is visible inside it and shadows an
enum of the same name outside. From outside its module, an exported enum is
named by its path in a type (`input: { channel: Review::Channel }`), and its
member by its path in a value: `when: input.channel == Review::Channel.Email`.
The path resolves by the [module rule](#modules-and-export) from where the value is
written — each segment but the last a module, exported or visible from there
— and must end at an enum declaring the member. Inside `Review`, `Channel.Email`
and `Review::Channel.Email` are the same literal, and neither is warned about.

A path in a value always ends in `.member`: `Review::Channel` alone is no
value, and is refused by the parser where a value is read (`when: input ==
Review::Channel`, inside a list or a call), naming the member to write; so is
`Review::Channel?.Email` — a member is read with `.`. After a loop bound, `x ::
B` is still the composition operator: `loop A while input.ready :: B` composes
`B` after the loop, and `loop A while input.c == Review::Channel.Email :: B`
writes the value and the composition on one line. A property written
`channel: Review::Channel` is a typed property, as before — a type, not a value.

| Written in a value                        | Refused as                                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Review::Hidden.X`, `Hidden` not exported | [E_SEMANTIC_137](ERROR-CODES.md#e_semantic_137-path-does-not-resolve), at the path                                                                                                          |
| `Review::Ghost.X`, `Critic::search.x`     | [E_SEMANTIC_137](ERROR-CODES.md#e_semantic_137-path-does-not-resolve) — a path goes through modules only                                                                                    |
| `Ghost::Channel.X`, `Ghost` unknown       | [E_SEMANTIC_019](ERROR-CODES.md#e_semantic_019-invalid-failure-policy-or-runtime-condition) in a condition, [E_TYPE_002](ERROR-CODES.md#e_type_002-unknown-type) elsewhere, at the head     |
| `Review::Critic.X`, `Critic` a persona    | [E_SEMANTIC_019](ERROR-CODES.md#e_semantic_019-invalid-failure-policy-or-runtime-condition) in a condition, [E_TYPE_004](ERROR-CODES.md#e_type_004-missing-property) elsewhere, at the path |
| `Review::Channel.Fax`, no member `Fax`    | [E_TYPE_004](ERROR-CODES.md#e_type_004-missing-property), at the member, members listed                                                                                                     |

A bare name in `Name.member` follows the one scope rule: it names the
**nearest** declaration of that name, of any kind. When that declaration is an
enum, `Name.member` is its member; when it is something else — a persona
`Channel` declared in the module, shadowing a top-level `enum Channel` — it is
no enum member, and is refused as what it is
([E_SEMANTIC_019](ERROR-CODES.md#e_semantic_019-invalid-failure-policy-or-runtime-condition)
in a condition: "'Channel' is a persona here (M::Channel)";
[E_TYPE_004](ERROR-CODES.md#e_type_004-missing-property) elsewhere). Rename one
of the two: a top-level declaration has no path to name it from inside a
module. In a condition an enum still wins over `input`, `result` and
`iteration`, which are the condition's values, not declarations. An `export enum` is
imported like any declaration (`import { Channel } from "./channels.pcl"`); one
that is not exported is refused at the import
([E_SEMANTIC_113](ERROR-CODES.md#e_semantic_113-name-not-exported)).

**In a `fn` signature** an enum stands for its literal union: `fn notify(channel:
Channel) -> { ok: Bool, via: Channel }` offers the model the JSON Schema
`{ "type": "string", "enum": ["Email", "text"] }` for `channel`, exactly as
`channel: "Email" | "text"` would, and the runtime refuses an argument or a
result outside the set. (A `capability { input { … } }` block takes the shape
vocabulary written inline, and names neither an enum nor a `type` alias.)

**Targets.** TypeScript emits a value and a type of one name —
`export const Channel = { Email: "Email", Sms: "text" } as const;` and
`export type Channel = (typeof Channel)[keyof typeof Channel];` — rather than a
TypeScript `enum`, which is nominal and would refuse the literal `"text"` that
PCL accepts. The JSON and YAML documents carry it under `enums:`, each member
with its value or `null` when it has none
([program documents](PERSONA-FORMATS.md#several-personas-in-one-file)); a
condition naming a member is written with the literal it denotes, and a
hand-written document may name the member instead. Markdown lists it under
_Types_ as written. An enum changes no persona's compiled prompt.

#### Literal types

A string, an integer or a boolean literal is a type: `"success"`, `404`,
`true`. Alone it admits exactly its value; in a union it admits its members,
and a union may mix literals with any other type (`"auto" | Int`).

```pcl
type Status = "success" | "failure" | "pending"

capability Report {
  input { status: "success" | "failure" | "pending", attempt: 1 | 2 | 3 }
  output { accepted: true }
}

persona Reporter {
  intent: "Report a delivery"
  capabilities: [Report]
}

workflow Delivery {
  input: { status: "success" | "failure" | "pending" }
  when: input.status == "failure"
  steps: Reporter
}
```

- **Assignability.** A literal is assignable to its base type (`String`,
  `Int`, `Bool`) and to a union that admits it; a `String` is never
  assignable to `"success" | "failure"`. Literals compare strictly: `"1"` and
  `1` are two literals, as they are two JSON values.
- **A literal written twice** in one union is refused
  ([E_SEMANTIC_104](ERROR-CODES.md#e_semantic_104-duplicate-declaration)).
- **A comparison the set decides.** In a workflow condition,
  `input.status == "succes"` against the declared set never holds, and is
  refused ([E_TYPE_003](ERROR-CODES.md#e_type_003-type-not-assignable)).
- **In a capability or `fn` signature**, a set of literals only (no open type
  in the union) is offered to the model as a JSON Schema `enum` (or `const` for
  one value), and the runtime refuses any other value — in the arguments the
  model produced and in the result the host returned — with nothing coerced.
- **Not a float.** `1.5` as a type is refused (`E_PARSE_003`): an exact float
  does not survive a JSON round trip. Use `Float`, or integer literals.

#### What is not a type

`Map<K, V>`, `Set<T>`, `Tuple<…>`, `Option<T>` and `Result<T, E>` are reserved
by the lexer and are not types: `type M = Map<String, Int>` reports
`E_TYPE_002: Unknown type: Map`. A
function type — `(x: Int) -> String` or `(x: Int) => String` — is refused by the
parser ([E_PARSE_003](ERROR-CODES.md#e_parse_003-invalid-syntax)): a function
is not a value in PCL, and a computation is a
[`fn` or a `capability`](#declared-capabilities).

A type is **written out, never computed from another**. `keyof T`,
`typeof value`, `infer U`, conditional types (`T extends U ? X : Y`), mapped
types (`{ [K in Keys]: … }`) and template literal types are refused by the
parser with the same code: the analyzer resolved each of them to `Any`, so they
read as precise and checked nothing. Write the type out instead — an explicit
`type` alias, an object type, or an `enum` of the exact values:

```pcl
enum Channel { Email, Sms }
type Notice = { channel: Channel, body: String }
persona Notifier { intent: "Send a notice" }
```

A type is **finite**. An alias defined in terms of itself — directly, through
another alias, or through a field, optional or not — is refused
([E_SEMANTIC_107](ERROR-CODES.md#e_semantic_107-type-alias-cycle)): a shape is a
JSON schema of fixed depth.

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
  // Property assignments — a closed vocabulary (see "Properties a persona
  // may declare"); any other name is E_SEMANTIC_138
  intent = "what it is for"
  max_tokens: Int = 4096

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

  // A capability this persona declares and may invoke (a signature, no body)
  fn capabilityName(param: Type) -> { field: Type }
}
```

**Required elements:**

- Persona name

**Optional elements:**

- `extends` clause (a single parent; the contract is never inherited)
- `implements` clause (shapes to satisfy)
- `requires(...)` clause (skill fragments to compose)
- Property assignments, from the [closed vocabulary](#properties-a-persona-may-declare)
- `lock: "reason"` or `lock: true` ([the lock](#the-lock))
- Skills block
- Constraints block
- `fn` signatures

### Field Assignments

```pcl
// Simple assignment
intent = "Description"

// With type annotation
maxTokens: Int = 4096

// A setting is applied only as a literal: this compiles with E_SEMANTIC_021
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

**Example:**

```pcl
a + b * c       // Evaluated as: a + (b * c)
a && b || c     // Evaluated as: (a && b) || c
!a && b         // Evaluated as: (!a) && b
```

---

## Keywords

### Reserved Keywords

See [Keywords](#keywords) under the lexical grammar for the words that open a
declaration and the words that are refused as statements. The complete list is
`KEYWORDS` in `src/lexer/index.ts`; this page does not copy it, because a copy
is what drifted the last time.

Two groups are worth stating here:

- **Modifiers** — `pub` may precede a declaration and marks it exported;
  visibility is otherwise `export` (ADR-035), and a declaration is private
  unless it is exported. `priv` is refused, and so are `mut`, `static`,
  `abstract`, `final`, `async` and `override` on any declaration but a `fn`:
  nothing reads them ([E_SEMANTIC_106](ERROR-CODES.md#e_semantic_106-modifier-refused)).
  A `fn` refuses its own
  ([E_SEMANTIC_065](ERROR-CODES.md#e_semantic_065-fn-signature-not-a-shape)),
  except `override`, optional before a persona `fn` that redefines an
  inherited one and refused where it redefines nothing
  ([E_SEMANTIC_133](ERROR-CODES.md#e_semantic_133-override-without-inherited)).
  A modifier before a member that carries none is
  [E_SEMANTIC_132](ERROR-CODES.md#e_semantic_132-modifier-without-declaration).
- **Inheritance** — `extends` takes a single parent; `implements` requires a
  shape and provides the interface's `fn`s, which a persona may override with
  the same signature (see _Persona Declaration_, ADR-040).

---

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

### Assignment

`=` and `:` give a declaration's property its value: `intent = "x"` and
`intent: "x"` are the same. There is no assignment _expression_: `x = 10`
written as a statement, and `++`/`--`, are refused
([E_SEMANTIC_063](ERROR-CODES.md#e_semantic_063-imperative-construct-refused)).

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
  version = "1.0.0"
  tier = deep

  // Numeric configuration
  maxTokens = 4096
  temperature = 0.7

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

An expression constraint compares a property's declared literal with a bound,
at compile time: a violated one does not compile, and one that cannot be
decided is reported as not enforced. It constrains a property something reads —
a setting, or one an interface declares:

```pcl
interface Budgeted {
  budget_eur: Int
}

persona CostAwareAssistant implements Budgeted {
  intent: "Plan cloud spend"
  budget_eur: 500
  max_tokens: 2000

  constraints {
    budget_eur >= 100
    budget_eur <= 1000
    max_tokens <= 4000
  }
}
```

---

## Formal Grammar (EBNF)

The formal grammar is [`src/grammar/pcl.ebnf`](../../src/grammar/pcl.ebnf),
in ISO/IEC 14977 EBNF. It is written from the lexer and the parser, and
`tests/grammar/ebnf-conformance.test.ts` runs it against them: as a recognizer
over the real token stream, on every example and every `pcl` block of these
pages, with its keyword, hook, duration, access, merge and risk vocabularies
checked against the source. The fragments on this page are summaries of it.

It holds two start symbols:

- `pcl_file` — the language: what a file may contain and compile.
- `parsed_file` — `pcl_file` plus the forms the parser reads only so the
  analyzer can refuse them with their span (see
  [The language boundary](#the-language-boundary)); each names its diagnostic.

| Section | Covers                                                                                                                                                                                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | characters to tokens: comments, words and their classification, the complete keyword and reserved-word sets, strings, templates, numbers, operators                                                           |
| 2       | token classes, names, durations                                                                                                                                                                               |
| 3       | the file, `import`, `export`, `module`                                                                                                                                                                        |
| 4       | `persona` and every persona block: properties, skills, constraints, tags, `verify`, `on_violation`, `on_stream`, `providers`, `capabilities`, `access`, `approval`, `memory`, `share`, `cache`, hooks, `risk` |
| 5       | `team`, merge modes, persona references                                                                                                                                                                       |
| 6       | `router`                                                                                                                                                                                                      |
| 7       | `workflow`, its policies, step operators by binding strength, runtime conditions                                                                                                                              |
| 8       | `skill`                                                                                                                                                                                                       |
| 9       | `capability` and `fn`                                                                                                                                                                                         |
| 10      | `type`, `interface`, `enum`, type expressions                                                                                                                                                                 |
| 11      | values                                                                                                                                                                                                        |
| 12      | what the parser reads only to refuse it                                                                                                                                                                       |

The command language (`/persona …`) is not part of a file and has its own
reference: [COMMANDS.md](COMMANDS.md).

---

## Lifecycle Hooks

A hook names the **capability** it triggers when the runtime reaches a point
in an entity's life. The computation lives in the project, exactly like a
`fn`'s (`capabilities/<name>.ts`), or with the host; a hook never has a body.
A `fn` the persona declares is a capability it has, so `@onActivate(announced)`
with `fn announced(persona: String) -> { sent: Bool }` in the persona works the
same way.

```pcl
capability announced { input { persona: String } output { sent: Bool } }
capability recorded  { input { persona: String, content: String } output { ok: Bool } }
capability merging   { input { team: String, responses: Int } output { ok: Bool } }

persona Reviewer {
  intent: "Review the diff"
  capabilities: [announced, recorded, merging]
  @onActivate(announced)
  @onComplete(recorded)
}

persona Second {
  intent: "Second opinion"
  capabilities: [merging]
}

team Panel {
  members: [Reviewer, Second]
  merge: consensus
  @beforeMerge(merging)
}
```

**The twelve hooks, where they fire, and what they pass.** The capability's
input declares exactly the payload — the analyzer checks it.

| Hook                            | On                      | Fires                                             | Passes                                                |
| ------------------------------- | ----------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| `@onActivate` / `@onDeactivate` | persona                 | after the persona is activated / deactivated      | `persona: String`                                     |
| `@onSpawn` / `@onDespawn`       | persona                 | after `spawn N x P` instances are added / removed | `persona: String`                                     |
| `@onMessage`                    | persona                 | **before** the message reaches the model          | `persona: String, content: String`                    |
| `@onComplete`                   | persona                 | after the persona answered                        | `persona: String, content: String`                    |
|                                 | team                    | after the team answered                           | `team: String, content: String`                       |
|                                 | workflow                | after the run completed (or was skipped)          | `workflow: String, status: String`                    |
| `@onError`                      | persona, team, workflow | after an invocation or a run failed               | `persona` / `team` / `workflow: String, code: String` |
| `@beforeMerge`                  | team                    | **before** the answers are merged                 | `team: String, responses: Int`                        |
| `@afterMerge`                   | team                    | after the merge                                   | `team: String, responses: Int`                        |
| `@onTimeout`                    | team                    | after a member exceeded the team `timeout`        | `team: String, member: String`                        |
|                                 | workflow                | after the run exceeded its `timeout`              | `workflow: String`                                    |
| `@onRetry`                      | workflow                | after a step was retried                          | `workflow: String, step: String, attempt: Int`        |
| `@onStep`                       | workflow                | after each step completed or failed               | `workflow: String, step: String, status: String`      |

`code` is the classified error code (`PROVIDER_INVOCATION`, …), never the
error's message; content travels only where it is what the hook is about.

**What a hook may do.**

- **Before** hooks (`@onMessage`, `@beforeMerge`) are a precondition: they run
  inside the flow, and when one fails — throws, times out, returns a result
  outside its declared output — what it precedes does not happen
  (`HOOK_FAILED`).
- **After** hooks observe: they never change the flow, and their failure is
  never swallowed — it is reported on the event stream (`hook:invoked`, with
  its outcome and code). `runtime.settleHooks()` waits for them; `pcl run`
  does before it exits.
- A hook reads no result and rewrites nothing: its effect is its capability's.
- Each invocation is bounded (10 s), validated in and out against the
  capability's shape, and audited by digest.
- **No right is gained.** A persona hook names a capability the persona has; a
  team hook, one every member has; a workflow hook, one every persona the
  workflow can invoke has.
- **Hooks come from the declaration only.** The runtime binds them once; a
  host cannot add, replace or remove one.
- **A locked persona** is active from its installation and is never
  activated, deactivated, spawned or despawned: `@onActivate`, `@onDeactivate`,
  `@onSpawn` and `@onDespawn` are refused on it (`E_SEMANTIC_076`).
- **A hook never fires inside a hook.** Whatever a hook's code triggers is
  recorded `suppressed`: the depth is one.

**What the analyzer refuses:**

| Code                                                                              | Refused                                                              |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`E_SEMANTIC_075`](ERROR-CODES.md#e_semantic_075-hook-with-a-body)                | a hook with a body, `@onActivate { … }` — code in a `.pcl`           |
| [`E_SEMANTIC_076`](ERROR-CODES.md#e_semantic_076-hook-not-applicable)             | a hook on an entity where it never fires                             |
| [`E_SEMANTIC_077`](ERROR-CODES.md#e_semantic_077-invalid-hook-target)             | a target that is not a capability, or whose input is not the payload |
| [`E_SEMANTIC_078`](ERROR-CODES.md#e_semantic_078-hook-outside-the-entitys-rights) | a capability the entity does not have                                |
| [`E_SEMANTIC_079`](ERROR-CODES.md#e_semantic_079-duplicate-hook)                  | the same hook twice on one entity                                    |

`@onActivate()` with no capability, or with several, is a parse error. Hooks
are written to JSON and YAML as `hooks: { onActivate: announced }` and read
back.

---

## See Also

- [Parser API](../api/PARSER.md)
- [Semantic Analyzer API](../api/SEMANTIC.md)
- Type System Reference _(not written)_
- [Getting Started Guide](../guides/GETTING-STARTED.md)

---

**Last Updated:** 2026-10-17
