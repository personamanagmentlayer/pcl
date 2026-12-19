# PCL Syntax — quick reference

**Last verified against the compiler:** 2026-10-17

> **Rewritten.** This page taught a persona shape PCL does not have:
> `config: { model, temperature, max_tokens }` and
> `prompts: { system: """…""" }`, with `prompts` marked **required**. A file
> written that way compiled — `✓ Check passed` — and the declared system
> prompt appeared **zero times** in the generated output. The reader got a
> green check, an artefact, and an empty persona, which is worse than a loud
> failure because it looks like it worked.
>
> Every snippet below has been run through the parser and the analyzer. The
> full specification is [LANGUAGE.md](LANGUAGE.md); this page is the summary.

---

## Program structure

A `.pcl` file is a sequence of declarations. Order does not matter: a persona
may reference a team declared below it.

```pcl
persona Auditor { intent: "review a diff for security issues" }
persona Writer  { intent: "turn findings into release notes" }

team Review {
  members: [Auditor, Writer]
  merge: consensus
}

workflow Release {
  steps: Auditor -> Writer
}
```

---

## Persona

A persona is a declaration. The runtime applies the properties below and
**nothing else** — anything other key is reported (`E_SEMANTIC_021`) rather
than silently dropped.

```pcl
persona Auditor {
  intent: "review a diff for security issues"   // the one that matters most
  tone: critical             // formal, professional, friendly, creative,
                             // critical, balanced, concise, direct, casual,
                             // socratic
  depth: thorough            // shallow, standard, detailed, thorough,
                             // exhaustive
  verbosity: concise         // minimal, concise, normal, detailed, verbose
  output_format: markdown    // prose, markdown, json, yaml, code, table,
                             // RFC, PRD, ADR, C4
  temperature: 0.2
  max_tokens: 4096
  provider: anthropic        // one source; providers { } for several
  prompt_cache: true

  skills {
    "OWASP Top 10"
    "threat modelling"
  }

  constraints {
    "never quote a secret"
  }

  tags {
    security
  }
}
```

### What each group is for

| Group         | Keys                                                                                 | Applied by                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Behaviour     | `intent`, `tone`, `depth`, `verbosity`, `output_format`, `temperature`, `max_tokens` | the system prompt and the request                                                                                                            |
| Model         | `tier`, `prompt_cache`                                                               | the host's tier mapping. **`tier` and a provider choice are mutually exclusive** (`E_SEMANTIC_046`): a tier maps to a model _and_ a provider |
| Where it runs | `provider:` (one) or `providers { }` (several)                                       | the provider layer (ADR-011, ADR-023)                                                                                                        |
| Content       | `skills { }`, `constraints { }`, `tags { }`                                          | the system prompt                                                                                                                            |
| Contract      | `verify { }`, `on_violation:`, `on_stream:`                                          | the verifier layer (ADR-005)                                                                                                                 |
| Capabilities  | `capabilities: [Search]`, `max_capability_rounds`                                    | the invocation loop (ADR-013)                                                                                                                |
| Composition   | `extends`, `implements`, `requires(...)`                                             | the single resolution in `compose/`                                                                                                          |

### There is no `config:` and no `prompts:`

A persona's system prompt is **built** from what it declares. There is no key
that carries prompt text, and model settings are top-level properties:

```pcl
// ⛔ refused — neither is a persona property (E_SEMANTIC_138): it used to
// compile with a warning and reach no target
persona Wrong {
  config:  { model: "claude-sonnet-4", temperature: 0.3 }
  prompts: { system: """You are an expert reviewer.""" }
}

// ✅ the same intent, in the form the runtime reads
persona Right {
  intent: "review code as an expert reviewer"
  temperature: 0.3
  tier: deep
}
```

`name`, `version`, `description`, `author`, `license` are **registry**
metadata: published by `pcl registry create`, never applied at runtime.

---

## Team

```pcl
team Review {
  members: [Auditor, Writer]
  primary: Auditor
  merge: primary
  quorum: 2/2
  conflict: Auditor > Writer
  delegate {
    security: Auditor
    "release-notes": Writer
  }
}
```

A team reads `members`, `primary`, `merge`, `weights { }`, `quorum`,
`conflict` and `delegate { }`. Anything else is reported — `personas:`,
`coordinator:` and `mergeMode:` used to compile clean and produce a team with
no members.

### Merge modes

Seven pick **one** answer; five **combine** every answer. `conflict:` is read
by `primary`, `majority`, `weighted`, `vote`, `roundrobin`, `dissent` and
`compare`, and `primary:` by `merge: primary` alone; either clause under a mode
that never reads it is refused (`E_SEMANTIC_081`).

| Picks one                                                                  | Combines all                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `primary`, `majority`, `weighted`, `vote`, `roundrobin`, `random`, `chain` | `consensus`, `append`, `debate`, `dissent`, `compare` |

Modes are **lower-case**. `merge: Debate` is refused — it used to compile and
silently mean `primary`.

`merge: weighted` requires a `weights { }` block, and the block requires the
mode (`E_SEMANTIC_058`):

```pcl
team Panel {
  members: [Auditor, Writer]
  merge: weighted
  weights { Auditor: 0.7  Writer: 0.3 }
}
```

---

## Workflow

A workflow is built from operators, not from statements.

The step expression goes under `steps:`. A bare expression in the body is a
parse error — `steps:` is what tells the parser a workflow expression follows,
and the keys around it (`timeout`, `retry`, `on_failure`) are what make the
run governed.

```pcl
workflow Release {
  steps: Auditor -> Writer                   // sequence
  timeout: 60s
}

workflow Wide {
  steps: (Auditor || Reviewer) -> Writer     // parallel, then sequence
}

workflow Bounded {
  steps: Writer <->(3) Auditor               // feedback loop, bound required
  on_failure: fail
}
```

A workflow body reads `input`, `output`, `steps`, `timeout`, `retry`,
`fallback`, `when`, `gates { }` and `on_failure`.

| Operator         | Meaning                                                 |
| ---------------- | ------------------------------------------------------- |
| `A -> B`         | B runs after A                                          |
| `A \|\| B`       | A and B run in parallel                                 |
| `A \| B`         | choice                                                  |
| `A ~> B`         | asynchronous hand-off                                   |
| `A <->(N) B`     | bounded feedback, **N is mandatory** (`E_SEMANTIC_011`) |
| `A >>> B`        | streamed hand-off                                       |
| `A :: B`         | scoped step                                             |
| `loop X times N` | bounded repetition                                      |
| `gate(a, b)`     | a step gated by host-registered verifiers               |

Every iteration carries a bound. That is not a style rule: the worst-case
number of model calls has to be readable from the file.

---

## Skill

```pcl
skill SecureCoding {
  category: "security"
  instructions: "Flag any unparameterised query."
  items: ["input validation", "output encoding"]

  constraints {
    "cite the line number"
  }
}

persona Dev requires(SecureCoding) {
  intent: "write and review application code"
}
```

A skill is composed into a persona with `requires(...)`: it contributes its
instructions, items, constraints and contract bindings, and each contribution
is attributed to the fragment it came from.

---

## Capability and `fn`

A capability is a computation a persona may ask for. The `.pcl` file declares its
**shape**; the code is never in the file. Two spellings:

```pcl
capability Search {
  description: "Search the corpus"
  input  { query: String, limit: Int? }
  output { results: Array<String>, total: Int }
}

persona Researcher {
  intent: "answer from the corpus"
  capabilities: [Search]
  max_capability_rounds: 2
}
```

```pcl
// The same declaration as a signature. Its code is capabilities/Search.ts (or
// .js, .mjs, or Search.cap.json for another language) in the project, and
// `pcl check` fails until that file exists. Inside a persona, a `fn` also
// grants the capability to that persona.
fn Search(query: String, limit: Int?) -> { results: Array<String>, total: Int }
```

With `capability` the embedding host registers the handler (checked at load); with
`fn` the project holds it (checked at compile time). Shapes use `String`, `Int`,
`Float`, `Bool` and `Array<T>` of those, optional with `?`. The full account —
the implementation folder, the process protocol for Go, Python or Rust, and every
diagnostic — is [Declared capabilities](LANGUAGE.md#declared-capabilities).

---

## Comments

```pcl
// line comment

/* block
   comment */

/// documentation comment, attached to the declaration below
persona Documented { intent: "x" }
```

---

## Identifiers and reserved words

Identifiers are letters, digits and `_`, not starting with a digit.
`UPPER_SNAKE` and `PascalCase` are both common for personas; the compiler does
not care.

Contextual keywords — `skills`, `constraints`, `tags`, `members`, `steps`,
`timeout`, `retry`, `fallback`, `quorum`, `conflict`, `weights`, `topic`,
`depth`, `verbosity`, `tone`, `context`, `lang`, `trace`, `audit`, `times`,
`until` — are recognised by position, so a property of the same name still
parses.

---

## What PCL deliberately does not have

This section exists because the page it replaces taught several of these.

| Not in PCL               | Why, and what to write                                                                                                                                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `try` / `catch`          | failure is declarative: `on_failure: fail \| escalate(P, N) \| fallback` (ADR-003)                                                                                                                                                                          |
| `if` / `else` statements | a workflow `when:` precondition, an `if <condition> then A else B` step, `\|` choice, `gate()`                                                                                                                                                              |
| `fn` with a body         | a `fn` is a signature, and its code is a file in the project's `capabilities/` folder (`E_SEMANTIC_060`); a `capability` is the same declaration implemented by the host (ADR-013, ADR-026). See [Declared capabilities](LANGUAGE.md#declared-capabilities) |
| `let` / `var`            | a reassignable binding (`E_SEMANTIC_063`): write `const Name = …` — a value fixed at compile time and read by name, never reassigned. See [Named values](LANGUAGE.md#named-values-const)                                                                    |
| A command or path to run | a `.pcl` file never names something to execute. `gate: "npm test"` was rejected for exactly this                                                                                                                                                            |
| Unbounded loops          | every iterative construct carries a bound                                                                                                                                                                                                                   |
| Decorators `@name`       | nothing reads an annotation (`E_SEMANTIC_124`); a property carries what a consumer reads. `@onActivate(capability)` is a hook, a member of its own                                                                                                          |
| `persona A<T>`           | nothing instantiates a persona (`E_SEMANTIC_125`); a `type` alias is the only generic form                                                                                                                                                                  |
| A persona in a persona   | declare it at top level (`E_SEMANTIC_126`); `extends` to specialise, a `team` to work together                                                                                                                                                              |
| `#Name`, `@lib::x`       | a persona is referenced by its bare name (`E_SEMANTIC_127`); a skill comes from `requires(...)` after an `import`, or is prose (`E_SEMANTIC_128`). See [Refused forms](LANGUAGE.md#refused-forms)                                                           |

The reasoning behind every row is one decision, not ten: PCL promises that the
worst-case cost and the observable effect of a file can be decided **at compile
time**. A construct that would require running the program to know them does not
get in — see [The language boundary](LANGUAGE.md#the-language-boundary).

---

## See also

- **[LANGUAGE.md](LANGUAGE.md)** — the full specification, with the grammar
- **[ERROR-CODES.md](ERROR-CODES.md)** — every diagnostic, with its fix
- **[PERSONA-FORMATS.md](PERSONA-FORMATS.md)** — the JSON and YAML spellings
