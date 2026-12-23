# Getting Started: Writing Personas

The [Quick Start](../QUICK_START.md) gets a file checked, evaluated offline and
run in five minutes. This tutorial is the next step: what goes into a persona,
how personas build on each other, what you can produce from a file, and how to
read the errors you will meet. It assumes PCL is installed
([Installation](../INSTALLATION.md)).

Every PCL block on this page is compiled by the test suite. The command output
shown was recorded on 2026-12-20 against the build of this checkout.

---

## 1. Anatomy of a persona

```pcl
persona SupportAgent {
  intent: "Assist customers with product questions and issues"
  tone: empathetic
  max_tokens: 4000

  skills {
    "Product knowledge"
    "Troubleshooting"
  }

  constraints {
    "Provide step-by-step solutions"
    "Escalate complex issues to a human agent"
    max_tokens <= 4000
  }
}
```

- **`intent`** — what the persona is for, in one sentence. It opens the system
  prompt.
- **`tone`** and the other settings (`depth`, `verbosity`, `temperature`,
  `max_tokens`, `tier`, `model`, …) — each is either **applied** by the runtime
  or refused: a property nothing reads is an error (`E_SEMANTIC_138`), not a
  silently ignored line. The vocabulary is in the
  [Language Reference](../reference/LANGUAGE.md#persona-declaration).
- **`skills { }`** — a description of what the persona knows, written into the
  prompt as prose. To compose a real skill — a `SKILL.md` from your project or
  the standard library — reference it with `skills: [ … ]` instead; see the
  [Skills Integration Guide](../skills/SKILLS_INTEGRATION_GUIDE.md).
- **`constraints { }`** — two kinds of line, and the difference matters:
  - a **string** is an instruction to the model. PCL writes it into the prompt;
    nothing checks that the model obeys it.
  - an **expression** (`max_tokens <= 4000`) is checked against the persona's
    declared value **at compile time**. A violated bound does not compile.

You can see exactly what the model receives:

```bash
pcl gen support.pcl -t prompt --persona SupportAgent
```

---

## 2. Constraints the compiler checks

```pcl
persona Bounded {
  intent: "Answer within a budget"
  temperature: 0.4
  max_tokens: 2000

  constraints {
    max_tokens <= 4000
    max_tokens >= 500
    temperature <= 1.0
  }
}
```

Change `temperature` to `1.5` and `pcl check` refuses the file:

```
error[E_SEMANTIC_013]: Constraint 'temperature <= 1' is violated: 'temperature' is declared as 1.5
  = help: Change 'temperature' to a value that satisfies the constraint, or relax the constraint
```

An expression that the compiler cannot decide — one naming a field the persona
does not declare, say — is refused too (`E_TYPE_004`), never accepted as a
promise. Which constraints are controls and which are instructions is
explained in [Core Concepts](../CORE_CONCEPTS.md#constraints).

---

## 3. Building on another persona

`extends` makes a specialised persona. The child inherits the parent's values
and adds its own:

```pcl
persona Expert {
  intent: "Provide expert analysis"
  skills {
    "Research"
    "Analysis"
  }
}

persona SecurityExpert extends Expert {
  intent: "Provide security-focused expert analysis"
  skills {
    "Threat modeling"
  }
  constraints {
    "Always assume breach"
  }
}
```

```bash
pcl gen experts.pcl -t prompt --persona SecurityExpert
```

```
You are a persona with the following intent: Provide security-focused expert analysis

Your communication tone should be: formal

Balance breadth and depth appropriately.

Use an appropriate level of detail.

Your expertise includes: Research, Analysis, Threat modeling

You must adhere to these constraints:
- Always assume breach
```

A persona has one parent at most, and a child **never inherits a contract**: if
the parent declares a `verify` block, the child binds each contract with a
verifier of its own (`E_SEMANTIC_033`). To share instructions, constraints and
verifiers between unrelated personas, use `requires(...)` — see
[Composition and inheritance](COMPOSITION.md).

---

## 4. Personas working together

A **team** answers as a group; a **workflow** chains personas and teams:

```pcl
persona Writer { intent: "Draft the answer" }
persona Editor { intent: "Tighten the draft and fix errors" }
persona Checker { intent: "Verify every factual claim in the text" }

team Desk {
  members: [Writer, Editor]
  merge: consensus
}

workflow Publish {
  steps: Desk -> Checker
  timeout: 5m
}
```

`merge` decides how several answers become one — twelve modes, plus a custom
strategy from your project. Every iterative construct carries a bound, so the
worst-case number of model calls is known before the run. Both are covered in
[Core Concepts](../CORE_CONCEPTS.md#teams) and specified in the
[Language Reference](../reference/LANGUAGE.md#merge-modes).

---

## 5. Typed data

A workflow's input and output, and a capability's arguments and result, are
data the runtime checks strictly — nothing coerced, an undeclared field
refused. Beyond `String`, `Int`, `Float`, `Bool`, literals, objects and
`Array<T>`, five built-in forms describe the common shapes:

```pcl
capability FindOwners {
  input  { paths: Set<String>, since: Option<String> }
  output { owners: Map<String, Array<String>>, span: Tuple<Int, Int> }
}

persona Reviewer {
  intent: "Review a change"
  capabilities: [FindOwners]
}

workflow Review {
  input: { paths: Set<String>, ticket: Option<String> }
  output: Result<{ verdict: String }, String>
  steps: Reviewer
}
```

- **`Set<T>`** — a list whose items are distinct: a repeated item is refused,
  never silently dropped.
- **`Option<T>`** — a `T` or `null`. It is the only way to admit `null`; a `?`
  after a field name says the key may be absent, which is a different thing.
- **`Map<K, V>`** — an object with string keys: `String`, a union of string
  literals, or an `enum` (its member names).
- **`Tuple<A, B>`** (or `[A, B]`) — a list of exactly those positions, 2 to 16.
- **`Result<T, E>`** — `{ ok: true, value: T }` or `{ ok: false, error: E }`. It
  is data: `ok: false` is an answer, not a failure.

A model calling `FindOwners` is offered each form as JSON Schema, and the
runtime refuses a call or a result that does not match. A form that breaks
its own rule — `Map<Int, String>`, `Set<Float>`, `Option<Option<Int>>` — is a
compile error with its own code (`E_SEMANTIC_210` to `214`). The full rules are
in [Collection and sum types](../reference/LANGUAGE.md#collection-and-sum-types).

---

## 6. What you can do with a file

**Run it.** `pcl run` executes a workflow against a provider from your
environment, and `pcl eval` replays it against scripted responses, offline —
both shown in the [Quick Start](../QUICK_START.md#3-run-it-without-a-provider).

**Generate from it.** `pcl gen <file> -t <target>` has seven targets:

| `-t`         | Produces                                                         |
| ------------ | ---------------------------------------------------------------- |
| `prompt`     | the system prompt the runtime sends, byte for byte (ADR-045)     |
| `typescript` | a class per persona, running on `@pcl/sdk/runtime`               |
| `javascript` | the same, without types                                          |
| `json`       | the PCL-native document — which PCL also reads back              |
| `yaml`       | the same, in YAML                                                |
| `markdown`   | documentation of the file                                        |
| `python`     | the file's types for a Python host ([Python SDK](PYTHON-SDK.md)) |

The JSON document of the persona in section 1 starts like this:

```bash
pcl gen support.pcl -t json
```

```json
{
  "$schema": "https://pcl-lang.org/schema/v1.json",
  "version": "1.0.0",
  "personas": {
    "SupportAgent": {
      "intent": "Assist customers with product questions and issues",
      ...
```

The persona's key in `personas` is its identity; there is no separate `id`.

The TypeScript target emits `create<Name>(provider)` for each persona:

```typescript
import { createSupportAgent } from './support';

const agent = createSupportAgent(myProvider); // your AIProvider
agent.activate();

const response = await agent.process('My order has not arrived');
console.log(response);
```

The generated class also exposes `deactivate()`, `getState()`,
`configure({ … })`, `setContext()` / `getContext()`, `remember()` /
`recall()` and `on(listener)` for events. Without a provider, `process()` is
refused rather than answered with a placeholder. The
[Code Generator API](../api/CODEGEN.md) documents every target.

**Use it from another language.** PCL has no runtime outside TypeScript. A
Python or Go program can read the JSON or YAML document, or send the compiled
prompt (`-t prompt --persona <name>`) as its system prompt — in both cases the
call happens outside PCL's governance. To keep budgets, failure policies and the
audit log, call the HTTP execution route instead. See
[Multi-Language Integration](MULTI-LANGUAGE.md).

---

## 7. Reading an error

Every diagnostic has a code, a location and a suggested fix. The four you are
most likely to meet first:

**A missing brace** — the parser names what it expected and where:

```
error[E_PARSE_002]: Expected "}" to end persona body at 5:2
```

**A parent that does not exist:**

```
error[E_SEMANTIC_031]: Unknown parent persona: A
  = help: 'B' extends a persona that is not declared. Declare persona A { … } in this file or module, or remove the extends clause
```

A persona may be declared before or after the one that extends it.

**A value of the wrong kind** — a setting is applied only when its value is of
the kind the runtime reads; otherwise it would be dropped, so it is refused:

```
error[E_SEMANTIC_021]: 'max_tokens' is applied only when it is an integer — this value would be dropped and the default used
  = help: Write an integer such as "max_tokens: 4096", or a constant that holds one (const N = 4096); arithmetic is not evaluated
```

**A constraint on a field the persona does not declare:**

```
error[E_TYPE_004]: Constraint references unknown field: unknown
  = help: Declare 'unknown' on the persona, or constrain a field it declares
```

Every code is listed, with an example and its fix, in
[ERROR-CODES.md](../reference/ERROR-CODES.md).

---

## 8. Good practice

**Keep a persona focused.** A persona that lists every skill describes nobody:

```pcl
persona CodeAssistant {
  intent: "Help with code in this repository"
  skills {
    "Code generation"
    "Code review"
    "Debugging"
  }
}
```

**Make instructions specific.** `"Be good"` gives the model nothing to act on;
`"Quote the line you are objecting to"` does.

**Turn a limit into an expression.** If a bound matters, write it as an
expression constraint so the compiler holds it, rather than as a sentence the
model may ignore.

**Read the prompt.** `pcl gen -t prompt --persona <name>` shows exactly what
the model receives, including what `extends` and `requires(...)` brought in.

---

## Next steps

- [Core Concepts](../CORE_CONCEPTS.md) — teams, workflows, routing, state, failure handling
- [Governed Execution](GOVERNED-EXECUTION.md) — gates, verifiers, retry, escalation
- [Skills Integration Guide](../skills/SKILLS_INTEGRATION_GUIDE.md) — composing `SKILL.md` skills
- [Language Reference](../reference/LANGUAGE.md) — every construct, with its diagnostics
