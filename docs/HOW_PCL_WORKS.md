# How PCL Works: Architecture & Internals

**Audience:** contributors and advanced users who want to know how the compiler and the runtime work inside.

---

## Table of Contents

1. [Overview](#overview)
2. [The Big Picture](#the-big-picture)
3. [Compilation Pipeline](#compilation-pipeline)
4. [Runtime Execution](#runtime-execution)
5. [Core Components](#core-components)
6. [Data Flow](#data-flow)
7. [Under the Hood](#under-the-hood)
8. [Examples](#examples)

---

## Overview

**PCL (Persona Control Language)** is a declarative language for governed AI
persona orchestration. A `.pcl` file declares personas, teams and workflows;
a compiler checks it in strict phases; a runtime executes it by **mediating**
model calls that a provider adapter performs — the file itself never names
anything to execute.

This page is for readers who want to know how the pieces work inside. To use
PCL, start with the [Quick Start](QUICK_START.md) and
[Core Concepts](CORE_CONCEPTS.md).

### What makes PCL different

| A general-purpose language                   | PCL                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Says how to compute                          | Declares what a persona is and how work flows between personas                                                                       |
| Cost and effect known by running the program | Worst-case cost and observable effect decided at compile time ([the language boundary](reference/LANGUAGE.md#the-language-boundary)) |
| Loops and branches without a mandatory bound | Every iteration carries a bound the compiler reads (`loop … times N`, `A <->(N) B`)                                                  |
| A file is code                               | A file is data: it can travel from a registry or in an HTTP body without becoming something to execute                               |
| Computation inline                           | Computation behind a declared signature (`fn`, `capability`), implemented in the project or by the host                              |

```pcl
persona DEVELOPER {
  intent: "Write production-quality code"
  tone: precise
  skills {
    "TypeScript"
    "Testing"
  }
  constraints {
    "Explain every change you propose"
  }
}
```

The compiler turns this into the system prompt the runtime sends (and five other
targets); the runtime applies the settings, enforces the declared bounds and
policies, and records every governed decision as an event.

---

## The Big Picture

### PCL Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                         PCL SOURCE CODE                              │
│                     (your-persona.pcl)                               │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      COMPILATION PIPELINE                            │
│  ┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────┐     │
│  │  LEXER   │───▶│  PARSER  │───▶│ SEMANTIC │───▶│ CODEGEN  │     │
│  │(Tokenize)│    │(AST Build)│    │(Validate)│    │(Generate)│     │
│  └──────────┘    └──────────┘    └──────────┘    └──────────┘     │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                             ▼
                    ┌────────────────┐
                    │  Outputs:      │
                    │  • TypeScript  │
                    │  • JSON        │
                    │  • Markdown    │
                    │  • Prompts     │
                    └────────┬───────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        RUNTIME SYSTEM                                │
│  ┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────┐     │
│  │ PERSONA  │◀──▶│   LLM    │◀──▶│  MEMORY  │◀──▶│ WORKFLOW │     │
│  │ MANAGER  │    │PROVIDERS │    │ MANAGER  │    │  ENGINE  │     │
│  └──────────┘    └──────────┘    └──────────┘    └──────────┘     │
│       │               │                │                │            │
│       └───────────────┴────────────────┴────────────────┘           │
│                            │                                         │
│                            ▼                                         │
│                  ┌──────────────────┐                               │
│                  │   ORCHESTRATION  │                               │
│                  │   • Teams        │                               │
│                  │   • Routing      │                               │
│                  │   • Merging      │                               │
│                  └──────────────────┘                               │
└─────────────────────────────────────────────────────────────────────┘
                             │
                             ▼
                    ┌────────────────┐
                    │  AI RESPONSES  │
                    │  • Claude      │
                    │  • GPT-4       │
                    │  • Gemini      │
                    │  • etc.        │
                    └────────────────┘
```

---

## Compilation Pipeline

PCL uses a **four-stage compilation pipeline** similar to traditional compilers, but optimized for configuration validation.

### Stage 1: Lexical Analysis (Lexer)

**Purpose:** Convert source code into tokens

**Input:** Raw PCL source code (string)
**Output:** Token stream

**Process:**

1. Read source character by character
2. Identify keywords, identifiers, operators, literals
3. Track position (line, column) for error reporting
4. Filter out comments and whitespace

**Example:**

```pcl
persona SEC { intent: "Security" }
```

Becomes:

```javascript
[
  { type: 'KEYWORD', value: 'persona', line: 1, col: 1 },
  { type: 'PERSONA_ID', value: 'SEC', line: 1, col: 9 },
  { type: 'LBRACE', value: '{', line: 1, col: 13 },
  { type: 'IDENTIFIER', value: 'intent', line: 1, col: 15 },
  { type: 'COLON', value: ':', line: 1, col: 21 },
  { type: 'STRING', value: 'Security', line: 1, col: 23 },
  { type: 'RBRACE', value: '}', line: 1, col: 34 },
];
```

**Implementation:** [src/lexer/](../src/lexer/)

**Coverage:** run `npm run test:coverage` for the current figure.

---

### Stage 2: Syntax Analysis (Parser)

**Purpose:** Build Abstract Syntax Tree (AST)

**Input:** Token stream
**Output:** AST (Abstract Syntax Tree)

**Process:**

1. Recursive descent parsing with Pratt parsing for expressions
2. Build tree structure representing program semantics
3. Detect syntax errors (missing braces, invalid expressions)
4. Apply operator precedence

**Example AST:**

```javascript
{
  kind: 'Program',
  statements: [
    {
      kind: 'PersonaDeclaration',
      id: 'SEC',
      body: {
        intent: {
          kind: 'StringLiteral',
          value: 'Security'
        }
      }
    }
  ]
}
```

**Parser Features:**

- **Error Recovery:** Continues parsing after errors
- **Position Tracking:** Every node knows its source location
- **Type Annotations:** Captures type information for semantic analysis

**Implementation:** [src/parser/](../src/parser/)

**Coverage:** run `npm run test:coverage` for the current figure.

---

### Stage 3: Semantic Analysis

**Purpose:** Validate types, scopes, and semantic rules

**Input:** AST
**Output:** Validated AST + symbol table + error list

**Process:**

1. **Symbol Resolution:** Build symbol table of all declarations
2. **Type Checking:** Verify type compatibility
3. **Scope Analysis:** Check that every referenced name (persona, team, skill, capability, type) is declared and visible
4. **Semantic Validation:**
   - Duplicate declarations
   - Undefined references
   - Type mismatches
   - Constraint violations

**Example:**

```pcl
// ⛔ this block demonstrates the errors; it is not meant to compile
persona SEC {}
persona SEC {}  // ❌ Error: Duplicate persona 'SEC'

team REVIEW {
  members: [SEC, AUDIT]  // ❌ Error: Undefined persona 'AUDIT'
}
```

**Semantic Rules:**

- Personas must have unique IDs
- Team members must be defined personas
- Type annotations must match usage
- Constraints must be valid expressions

**Implementation:** [src/semantic/](../src/semantic/)

**Coverage:** run `npm run test:coverage` for the current figure.

---

### Stage 4: Code Generation

**Purpose:** Transform validated AST into target formats

**Input:** Validated AST
**Output:** Generated code/configuration

**Targets:** six, verified against the real output of `pcl gen` on this
persona (2026-12-20) — `prompt` is shown resolved for one persona with
`--persona`; without it, `prompt` emits every persona in the file.

```pcl
persona SEC {
  intent: "Identify security vulnerabilities"
  skills { "OWASP Top 10" "Threat modeling" }
  constraints { "Always assume breach" }
}
```

#### 1. System Prompt (`-t prompt --persona SEC`)

The exact bytes the runtime sends to a provider, byte for byte (ADR-045) —
there is no per-provider style:

```
You are a persona with the following intent: Identify security vulnerabilities

Your communication tone should be: formal

Balance breadth and depth appropriately.

Use an appropriate level of detail.

Your expertise includes: OWASP Top 10, Threat modeling

You must adhere to these constraints:
- Always assume breach
```

#### 2. TypeScript (`-t typescript`)

```typescript
export const SECConfig = {
  id: 'SEC',
  name: 'SEC',
  intent: 'Identify security vulnerabilities',
  skills: ['OWASP Top 10', 'Threat modeling'],
  constraints: [
    { text: 'Always assume breach', contract: null, from: null, kind: 'rule' },
  ],
} as const;

export class SECPersona {
  constructor(provider?: /* an AIProvider */ unknown) {
    /* … */
  }
  activate(): void {
    /* … */
  }
  async process(message: string): Promise<string> {
    /* … */
  }
  // deactivate, getState, configure, setContext/getContext, remember/recall, on
}

export function createSEC(provider?: unknown): SECPersona {
  return new SECPersona(provider);
}
```

#### 3. JavaScript (`-t javascript`)

The same class and factory as TypeScript, with the type annotations stripped.

#### 4. JSON (`-t json`)

```json
{
  "$schema": "https://pcl-lang.org/schema/v1.json",
  "version": "1.0.0",
  "personas": {
    "SEC": {
      "intent": "Identify security vulnerabilities",
      "skills": ["OWASP Top 10", "Threat modeling"],
      "constraints": ["Always assume breach"]
    }
  }
}
```

#### 5. YAML (`-t yaml`)

```yaml
version: '1.0.0'
$schema: 'https://pcl-lang.org/schema/v1.yaml'
personas:
  SEC:
    intent: Identify security vulnerabilities
    skills:
      - OWASP Top 10
      - Threat modeling
    constraints:
      - Always assume breach
```

#### 6. Markdown (`-t markdown`)

```markdown
### SEC

**Purpose:** Identify security vulnerabilities

#### Skills

- OWASP Top 10
- Threat modeling

#### Constraints

- Always assume breach
```

**Implementation:** [src/codegen/](../src/codegen/)

**Coverage:** run `npm run test:coverage` for the current figure — a number
written on this page goes stale the next commit.

---

## Runtime Execution

Once compiled, PCL personas are executed by the **Runtime System**.

### Runtime Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     RUNTIME MANAGER                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐               │
│  │  Persona   │  │   Team     │  │  Workflow  │               │
│  │  Registry  │  │  Manager   │  │  Engine    │               │
│  └─────┬──────┘  └─────┬──────┘  └─────┬──────┘               │
│        │                │                │                       │
│        └────────────────┴────────────────┘                      │
└────────────────────────┬────────────────────────────────────────┘
                         │
          ┌──────────────┴──────────────┐
          │                             │
          ▼                             ▼
┌──────────────────┐          ┌──────────────────────┐
│  LLM PROVIDERS   │          │  memory { } / share { } │
│  (10 + mock,     │          │  (declared per persona, │
│   ADR-051)       │          │   see MEMORY_CONTEXT.md)│
└──────────────────┘          └──────────────────────┘
```

### Execution Flow

`Runtime.send(personaName, content, metadata?, options?)` is the one entry
point a caller uses; everything below happens inside it (`src/runtime/index.ts`,
verified against the current `send()` body, 2026-12-20). There is no
`runtime.getProvider()`, no `persona.getMemory()` and no `persona.updateMemory()`
— those never existed on this class.

1. **Resolution.** `send` resolves `personaName` to its loaded
   `PersonaInstance` (`resolveCall`) and refuses if the persona is not
   `activate()`-d: `Persona <name> is not active`.
2. **Message construction.** A `Message` is built (`id`, `from: null`,
   `to: personaName`, `content`, `metadata`, `timestamp`) and handed to
   `persona.process(message, options)`.
3. **Context and prompt.** `process` assembles the effective configuration
   (inherited properties, skills, constraints, granted capabilities, the
   `memory { }`/`share { }` view) and builds the system prompt with the same
   function `pcl gen -t prompt` calls
   (`buildSystemPrompt`, `src/runtime/system-prompt.ts`) — the prompt the
   model receives is the same bytes the CLI would print (ADR-045).
4. **Provider call.** The persona's resolved `AIProvider`
   (`getProvider()` on the _persona_, set at load from `provider:`/
   `providers { }`, never passed in later) is invoked through
   `generateResponse(request)` — not `.complete(...)`, which is not a method
   on `AIProvider`.
5. **Response and memory.** The reply becomes a `Response` (content, metadata,
   usage), the declared `memory { }` view is updated internally, and
   `send` returns `Result<Response, Error>` — never a thrown exception for a
   provider or validation failure.

See [Example 1](#example-1-one-persona) below for the real call a host makes,
and [MEMORY_CONTEXT.md](MEMORY_CONTEXT.md) for what step 5 actually stores.

**Implementation:** [src/runtime/](../src/runtime/)

**Coverage:** run `npm run test:coverage` for the current figure.

---

## Core Components

### 1. Persona Manager

**Responsibilities:**

- Store persona definitions
- Activate/deactivate personas
- Manage persona state
- Track statistics (messages, tokens, performance)

**State Machine:**

```
┌──────────┐
│ Inactive │
└─────┬────┘
      │ activate()
      ▼
┌──────────┐
│  Active  │◀───┐
└─────┬────┘    │
      │         │ process()
      │ deactivate()
      ▼         │
┌──────────┐    │
│Processing├────┘
└──────────┘
```

**Implementation:** [src/runtime/index.ts](../src/runtime/index.ts)

---

### 2. LLM Provider System

**Architecture:**

```
┌─────────────────────────────────────────────────────────────┐
│                    Provider Registry                         │
└────┬────────────────────────────────────────────────────────┘
     │
     ├─▶ Anthropic
     ├─▶ OpenAI
     ├─▶ Google (Gemini)
     ├─▶ Mistral
     ├─▶ DeepSeek
     ├─▶ Groq
     ├─▶ Cohere
     ├─▶ Azure OpenAI
     ├─▶ AWS Bedrock
     ├─▶ Ollama (local)
     └─▶ Mock (testing, `src/runtime/providers/mock.ts`)
```

Ten providers (ADR-051), each a file under
[src/runtime/providers/](../src/runtime/providers/) — not the deprecated
`src/providers/` layer (see [PROJECT-STRUCTURE.md](PROJECT-STRUCTURE.md)). A
persona reaches one through `provider: "<name>"` or a `providers { }` block,
not by constructing a client object itself.

**Features:**

- **Health Monitoring:** `health.ts` — circuit breakers, retry logic
- **Cost Tracking:** `cost-tracker.ts`/`cost-meter.ts` — per-model pricing
- **Rate Limiting:** `rate-limiter.ts` — token bucket algorithm
- **Fallback Chains:** `fallback.ts` — automatic failover to backup providers
- **Connection Pooling:** `connection-pool.ts` — reuse HTTP connections

**Example** (the registry-level builder; see
[Providers Guide](./providers/README.md) for the full API):

```typescript
const chain = registry
  .createFallbackChain()
  .withProviders('anthropic', 'openai', 'gemini')
  .withStrategy('health_based')
  .withMaxRetries(2)
  .build(registry.providers, registry.healthMonitors);

// If anthropic fails, tries openai, then gemini
const response = await chain.generateResponse({ prompt: 'Explain PCL' });
```

**Implementation:** [src/runtime/providers/](../src/runtime/providers/)

**Coverage:** run `npm run test:coverage` for the current figure.

---

### 3. Memory System

**Architecture:**

```
┌─────────────────────────────────────────────────────────────┐
│                      MEMORY LAYERS                           │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐  │
│  │  Short-Term Memory (STM)                             │  │
│  │  • Recent messages (last 10-20)                      │  │
│  │  • Context window management                         │  │
│  │  • Automatic pruning                                 │  │
│  └──────────────────────────────────────────────────────┘  │
│                          │                                   │
│                          ▼                                   │
│  ┌──────────────────────────────────────────────────────┐  │
│  │  Long-Term Memory (LTM)                              │  │
│  │  • Persistent facts                                  │  │
│  │  • User preferences                                  │  │
│  │  • Domain knowledge                                  │  │
│  └──────────────────────────────────────────────────────┘  │
│                          │                                   │
│                          ▼                                   │
│  ┌──────────────────────────────────────────────────────┐  │
│  │  Semantic Memory                                     │  │
│  │  • Vector embeddings                                 │  │
│  │  • Similarity search                                 │  │
│  │  • Knowledge graph                                   │  │
│  └──────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

**There is no `persona.memory.store()` / `.addFact()` / `.recall()` / `.prune()`
API** — that facade, and the `MemoryManager` class it belonged to, were
removed on 2026-10-16 for fabricating "knowledge extraction" nobody asked
for. What a persona remembers, shares and replays is declared in its `.pcl`
file and composed internally by `Runtime.load`:

```pcl
persona Analyst {
  intent: "Analyse incoming reports"
  memory {
    see: session
    dedupe: exact
    compress: summary(at: 0.8, keep: 10)
    store: disk(retain: 30d)
  }
}
```

A host that wants the runtime's own reducers directly, over messages it holds
itself, composes `MemoryStorage`, `ContextPrioritizer`, `SemanticDeduplicator`
and `KnowledgeSharing` from `@pcl/sdk` — the same pieces `Runtime.load`
composes internally. See [MEMORY_CONTEXT.md](MEMORY_CONTEXT.md) for the full
`memory { }` / `share { }` / `cache:` reference, and
[src/runtime/cache/equivalence.ts](../src/runtime/cache/equivalence.ts) for
the cache mechanism tested in
[tests/runtime/cache/equivalent-collisions.test.ts](../tests/runtime/cache/equivalent-collisions.test.ts).

**Implementation:** [src/runtime/memory/](../src/runtime/memory/)

**Coverage:** run `npm run test:coverage` for the current figure — memory and
cache are exercised by
[tests/runtime/conversation-memory.test.ts](../tests/runtime/conversation-memory.test.ts)
and [tests/runtime/cache/](../tests/runtime/cache/), among others.

---

### 4. Team Orchestration

**Team Merge Strategies:**

#### Primary Mode

```
         User Query
              │
              ▼
        ┌─────────┐
        │ Primary │───▶ Final Response
        │ Persona │
        └─────────┘
              ▲
              │
     ┌────────┴────────┐
     │                 │
┌─────────┐      ┌─────────┐
│Member 1 │      │Member 2 │
│(Advisor)│      │(Advisor)│
└─────────┘      └─────────┘
```

#### Consensus Mode

```
         User Query
              │
    ┌─────────┼─────────┐
    │         │         │
    ▼         ▼         ▼
┌────────┐ ┌────────┐ ┌────────┐
│Persona1│ │Persona2│ │Persona3│
└───┬────┘ └───┬────┘ └───┬────┘
    │          │          │
    └──────────┼──────────┘
               ▼
        ┌────────────┐
        │  Synthesize│───▶ Consensus Response
        └────────────┘
```

#### Debate Mode

```
Round 1:
┌────────┐    ┌────────┐    ┌────────┐
│   A    │───▶│   B    │───▶│   C    │
└────────┘    └────────┘    └────────┘
     │             │             │
     └─────────────┼─────────────┘
                   ▼
Round 2:
┌────────┐    ┌────────┐    ┌────────┐
│   A'   │───▶│   B'   │───▶│   C'   │
└────────┘    └────────┘    └────────┘
     │             │             │
     └─────────────┼─────────────┘
                   ▼
            Final Synthesis
```

**Implementation:** `TeamInstance` in [src/runtime/index.ts](../src/runtime/index.ts)

**Coverage:** not zero — `TeamInstance` and team merge modes are exercised by
[tests/runtime/teams/](../tests/runtime/teams/),
[tests/semantic/team-diagnostics.test.ts](../tests/semantic/team-diagnostics.test.ts)
and [tests/codegen/team-order-and-attribution.test.ts](../tests/codegen/team-order-and-attribution.test.ts),
among others. Run `npm run test:coverage` for the current per-file figure.

---

### 5. Workflow Engine

**Workflow Execution:**

```
┌─────────────────────────────────────────────────────────────┐
│                    Workflow Definition                       │
│                                                              │
│  ARCHI ──▶ (SEC || AUDIT) ──▶ merge(compare) ──▶ CRITIC    │
│                                                              │
└────────────┬────────────────────────────────────────────────┘
             │
             ▼
┌─────────────────────────────────────────────────────────────┐
│                    Execution Graph                           │
│                                                              │
│   Step 1        Step 2              Step 3         Step 4   │
│  ┌──────┐    ┌────────┐          ┌────────┐     ┌────────┐ │
│  │ARCHI │───▶│SEC     │─┐        │ Debate │────▶│CRITIC  │ │
│  └──────┘    │        │ │        │ Merge  │     └────────┘ │
│              └────────┘ │        └────────┘                 │
│                         ├───────▶   ▲                       │
│              ┌────────┐ │           │                       │
│              │AUDIT   │─┘───────────┘                       │
│              └────────┘                                     │
└─────────────────────────────────────────────────────────────┘
```

**Workflow Features:**

- **Sequential:** A → B → C
- **Parallel:** (A || B || C)
- **Conditional:** if condition then A else B
- **Merge Points:** Combine parallel outputs
- **Error Handling:** Retry, fallback, timeout

**Implementation:** [src/runtime/workflow/executor.ts](../src/runtime/workflow/executor.ts)

---

## Data Flow

### Complete Request-Response Cycle

```
1. USER REQUEST
   │
   ▼
2. ROUTING (if using router)
   │ • Tag matching
   │ • Skill matching
   │ • Context analysis
   ▼
3. PERSONA SELECTION
   │ • Single persona OR
   │ • Team of personas
   ▼
4. CONTEXT ASSEMBLY
   │ • Load persona config
   │ • Retrieve memory
   │ • Add skills context
   │ • Apply constraints
   ▼
5. PROMPT GENERATION
   │ • Build system prompt
   │ • Format conversation
   │ • Add examples (few-shot)
   ▼
6. LLM INVOCATION
   │ • Select provider
   │ • Rate limit check
   │ • Make API call
   │ • Retry if needed
   ▼
7. RESPONSE PROCESSING
   │ • Validate response
   │ • Extract content
   │ • Check constraints
   │ • Update statistics
   ▼
8. MEMORY UPDATE
   │ • Update the declared `memory { }` view (see, dedupe, compress, store)
   │ • Publish to `share { }` topics this persona publishes
   ▼
9. TEAM MERGING (if team)
   │ • Collect all responses
   │ • Apply merge strategy
   │ • Generate final output
   ▼
10. RETURN TO USER
```

### Data Structures

**Message** (`src/runtime/index.ts`, the exported `Message` and
`MessageMetadata` interfaces — `timestamp` is a sibling of `metadata`, not
nested inside it, and `metadata` has a closed, typed shape, not `[key: string]: any`):

```typescript
interface Message {
  id: string;
  from: string | null; // persona name, or null for the caller/host
  to: string | null;
  content: string;
  metadata: MessageMetadata; // topic?, priority?, replyTo?, tags?, context?
  timestamp: Date;
}
```

**Persona State:**

```typescript
interface PersonaState {
  id: string;
  name: string;
  active: boolean;
  config: PersonaConfig;
  memory: PersonaMemory; // shortTerm, context, facts, and an optional `overlay` (ADR-020 A1, `manage`)
  stats: PersonaStats; // messagesProcessed, tokensUsed, activationCount, lastActive, averageResponseTime
}
```

---

## Under the Hood

Connection pooling (`src/runtime/providers/connection-pool.ts`) and the
response cache (`cache:`, `src/runtime/cache/`, see
[MEMORY_CONTEXT.md](MEMORY_CONTEXT.md#cache)) are real. **There is no
`parser.parseIncremental`, no `lazy(() => import(...))` loader, no
`persona.memory.autoPrune` and no generic `LRUCache` export** — these never
existed; removing them from this page rather than leaving an unverifiable
claim is the point of this rewrite (2026-12-20).

---

### Error Handling

**There is no `PCLError`/`CompilationError`/`LexicalError`/`PersonaNotFoundError`/
`ProviderError`/`RateLimitError`/`TimeoutError`/`APIError`/`MemoryError`/
`ValidationError`/`ConstraintViolationError`/`TypeMismatchError` hierarchy.**
None of these classes exist in this codebase (verified by searching every
`export class …Error` in `src/`, 2026-12-20). PCL has two different error
surfaces, and conflating them is the mistake this section used to make:

1. **Compile-time diagnostics** (lexer, parser, semantic) are never thrown.
   `parse()` and `analyze()` return `Result<{ program, errors }, Error>`:
   `ok: true` even when the file is invalid — the diagnostics are in
   `value.errors`, each with a code (`E_SEMANTIC_021`, …), a message, a span
   and often a fix suggestion. See
   [reference/ERROR-CODES.md](reference/ERROR-CODES.md) for the closed
   vocabulary, enforced by `tests/error-vocabulary.test.ts`.
2. **Runtime failures** come back as `Result<T, Error>` too —
   `Runtime.send`/`sendToTeam`/`runWorkflow` never throw for an expected
   failure; `answer.ok === false` carries `answer.error`. A workflow's own
   failures are a small, real hierarchy under `WorkflowError`
   (`src/runtime/workflow/errors.ts`): `ProviderInvocationError`,
   `WorkflowInputRefusedError`, `WorkflowOutputRefusedError`,
   `WorkflowTimeoutError`, `WorkflowCancelledError`,
   `WorkflowConfigurationError`, each with its own `code`. What a workflow
   does with one of these is declared in the file (`retry:`, `fallback:`,
   `on_failure:`), not written as a `try`/`catch` by the host — see
   [guides/GOVERNED-EXECUTION.md](guides/GOVERNED-EXECUTION.md).

```typescript
const answer = await runtime.send('HELPER', 'How do I install PCL?');
if (!answer.ok) {
  // answer.error is a plain Error (or a WorkflowError subclass for a
  // workflow run) — never a custom PCLError to catch by name.
  console.error(answer.error.message);
} else {
  console.log(answer.value.content);
}
```

---

### Security

What is actually real here — **there is no API key rotation, no request
signing and no anomaly monitoring** (verified: no match for any of the three
anywhere in `src/`, 2026-12-20):

1. **Compile-time refusal.** A `.pcl` file has no `eval` and no syntax for
   dynamic code execution (ADR-013); the grammar itself is the boundary, not
   a sanitizer run over the input.
2. **Persona boundaries, precisely scoped.** A string constraint reaches the
   model as text and is **guidance, not a control** — it cannot stop a
   request (see [CORE_CONCEPTS.md](CORE_CONCEPTS.md#bound-constraints--the-only-ones-that-are-controls)).
   Only a constraint written with `-> <verifier>` is enforced, by code the
   host registers, never by the model. Capabilities (`fn`/`capability`) are
   invoked through a bounded loop (`max_capability_rounds`, a tool
   allowlist, optional approvals) — see
   [MEMORY_CONTEXT.md](MEMORY_CONTEXT.md#reshaping-its-own-view-manage) for
   one worked example of that loop.
3. **Signing.** A persona can be signed and verified against a manifest
   digest; see
   [guides/SIGNATURE-MIGRATION.md](guides/SIGNATURE-MIGRATION.md).
4. **Rate limiting**, per IP and per route (login, search, downloads,
   artifact creation each have their own limit) — see
   [OBSERVABILITY.md](OBSERVABILITY.md#rate-limiting).
5. **Audit logging.** A runtime configured with an audit log records one
   entry per governed effect (a capability call, a memory-manage operation,
   an agent creation/retirement) with keyed digests, never plaintext
   arguments — see [guides/AUDIT-LOG.md](guides/AUDIT-LOG.md).

**Security policy and vulnerability reporting:** [SECURITY.md](../SECURITY.md)

---

## Examples

> **Rewritten 2026-10-16, and executed before being written down.** The four
> examples here used to call an API that does not exist:
> `runtime.loadPersona(source)`, `runtime.execute()`, `runtime.loadTeam()`,
> `runtime.executeTeam()`, `runtime.registerProvider()`, `enableProfiling()`,
> `runtime.getProfile()`, `runtime.createSnapshot()`.
>
> Two differences are not cosmetic. `load` takes a **parsed program**, not a
> source string — compilation is a separate phase, and skipping it is what
> `pcl build` used to do (A7). And providers are passed to `createRuntime`,
> not registered afterwards: a persona resolves its provider at load, so a
> provider registered later would arrive too late.

### Example 1: one persona

```typescript
import { parse } from '@pcl/sdk/parser';
import { createRuntime } from '@pcl/sdk/runtime';

const runtime = createRuntime({
  // Providers are supplied up front: a persona resolves its own at load.
  providers: new Map([['anthropic', myAnthropicClient]]),
});

const parsed = parse(`
  persona HELPER {
    intent: "Provide helpful assistance"
    tone: friendly
    provider: anthropic
  }
`);
if (!parsed.ok) throw new Error('parse failed');

runtime.load(parsed.value.program);
runtime.activate('HELPER');

const answer = await runtime.send('HELPER', 'How do I install PCL?');
if (answer.ok) console.log(answer.value.content);
```

`send` returns a `Result`, like every fallible call in this API: there is no
exception to forget to catch.

### Example 2: a team

```typescript
const parsed = parse(`
  persona WRITER { intent: "draft an article" provider: anthropic }
  persona EDITOR { intent: "tighten a draft"  provider: anthropic }

  team CONTENT_CREATORS {
    members: [WRITER, EDITOR]
    merge: chain          // each member transforms the previous output
  }
`);
if (!parsed.ok) throw new Error('parse failed');

runtime.load(parsed.value.program);
for (const name of ['WRITER', 'EDITOR']) runtime.activate(name);

const answer = await runtime.sendToTeam('CONTENT_CREATORS', 'Write about PCL');
if (answer.ok) console.log(answer.value.content);
```

Members must be **activated**: `sendToTeam` consults only active members, so a
team whose members were loaded and never activated merges nothing.

### Example 3: watching execution

```typescript
const events: string[] = [];
const unsubscribe = runtime.on((event) => events.push(event.type));

runtime.load(
  parse('persona HELPER { intent: "help" provider: anthropic }').value.program
);
runtime.activate('HELPER');
await runtime.send('HELPER', 'test');
unsubscribe();

console.log(events.join(', '));
// persona:activated, persona:message, persona:response
```

`runtime.on` returns its own unsubscribe function. There is no
`enableProfiling(runtime)` and no `runtime.getProfile()`: the event stream is
the observability surface, and `src/observability` consumes it.

### Example 4: saving and restoring a persona

```typescript
const persona = runtime.getPersona('HELPER');
if (!persona) throw new Error('not loaded');

await runtime.send('HELPER', 'first question');

const saved = {
  state: persona.getState(),
  shortTermMemory: [],
  contextData: {},
  factsData: {},
};

await runtime.send('HELPER', 'second question');
// stats.messagesProcessed === 2

const restored = persona.restore(saved);
if (!restored.ok) throw restored.error;
// stats.messagesProcessed === 1 again
```

There is no `runtime.createSnapshot()`. A whole-runtime snapshot goes through
`createSnapshotManager()` (`src/runtime/snapshot.ts`), which takes the
runtime's state maps; a single persona is saved and restored as above.

---

## Further Reading

### The language

- [Language Reference](./reference/LANGUAGE.md) — every construct, its semantics and its diagnostics
- [Error codes](./reference/ERROR-CODES.md)

### The compiler, as a library

- [Parser API](./api/PARSER.md)
- [Semantic Analyzer API](./api/SEMANTIC.md)
- [Code Generator API](./api/CODEGEN.md)

### The runtime

- [Governed Execution](./guides/GOVERNED-EXECUTION.md) — loading a program in a host, gates, verifiers, failure policies
- [Providers Guide](./providers/README.md) — the provider adapters the runtime mediates
- [Memory & Context](./MEMORY_CONTEXT.md) — what a persona sees, keeps and shares
- [Events API](./api/EVENTS.md) — the event stream

---

## Contributing

Want to contribute to PCL's internals?

1. Read [CONTRIBUTING.md](../CONTRIBUTING.md)
2. Review [CLAUDE.md](../.claude/CLAUDE.md) for architecture principles
3. Read [Project Structure](PROJECT-STRUCTURE.md) for where each module lives
4. Check [GitHub Issues](https://github.com/personamanagmentlayer/pcl/issues)
