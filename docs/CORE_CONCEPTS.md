# PCL Core Concepts

**Understanding the fundamental building blocks of PCL**

---

## Personas

**Personas are first-class citizens in PCL**, representing distinct AI behaviors with explicit capabilities and constraints.

### Basic Persona

```pcl
pub persona ARCHI {
  name: "Software Architect"
  intent: "Design robust, scalable systems"
  tone: analytical

  skills {
    "System design"
    "Design patterns"
    "Trade-off analysis"
  }

  constraints {
    "Consider maintainability"
    "Document decisions"
  }
}
```

### Persona Properties

- **id**: Unique identifier
- **name**: Human-readable name
- **intent**: Purpose and goal
- **tone**: Communication style
- **skills**: List of capabilities
- **constraints**: Behavioral rules
- **model**: AI provider and model (optional)
- **temperature**: Creativity level (0.0-1.0)

### Persona with Functions

A `fn` in a persona declares a capability **and** grants it to that persona. It
is a signature only: the parameters are what the model must send, the return
type is what the result is validated against, and the code lives in the
project — `capabilities/analyze.ts` (or `.js`, `.mjs`, or `analyze.cap.json`
for another language). `pcl check` fails until that file exists.

```pcl
// ⛔ compiles inside a project that has capabilities/analyze.ts and refactor.ts
type CodeReport = { issues: Array<String>, score: Int }

persona DEV {
  name: "Developer"
  intent: "Review and improve code"

  fn analyze(code: String) -> CodeReport
  fn refactor(file: String, pattern: String) -> { patch: String }
}
```

```ts
// capabilities/analyze.ts — the arguments arrive validated; the result is
// validated against CodeReport before the model sees it.
export default async function analyze(args: { code: string }) {
  return { issues: [], score: 10 };
}
```

Write a `capability` instead when the application embedding PCL, not the
project, supplies the code. The two are compared side by side in
[Declared capabilities](reference/LANGUAGE.md#declared-capabilities).

---

## Teams

**Teams are groups of personas working together** with defined collaboration patterns.

### Basic Team

```pcl
pub team ArchitectureReview {
  members: [ARCHI, SEC, DEV, CRITIC]
  primary: ARCHI
  merge: consensus
  quorum: 3/4
}
```

### Team Clauses

A team is made of these clauses and nothing else — any other name is refused
([E_SEMANTIC_139](reference/ERROR-CODES.md#e_semantic_139-unknown-team-property)),
and each clause is written once:

- **members**: List of personas
- **primary**: Lead persona (optional)
- **merge**: Strategy for combining outputs
- **quorum**: How many members must answer, `required/total`
- **conflict**: Precedence when a merge has to pick one answer
- **delegate { }**: Subjects routed to one member
- **weights { }**: What `merge: weighted` weighs
- **topic**: The subject `merge: debate` presents
- **timeout**: The budget of one member attempt

A backup when the team fails is a workflow's `fallback:`, not a team's.

### Advanced Team

```pcl
pub team SecurityReview {
  members: [SEC, AUDIT, ARCHI, CRITIC]
  primary: SEC
  merge: debate
  conflict: SEC > AUDIT > ARCHI > CRITIC
}

pub workflow GuardedReview {
  steps: SecurityReview
  fallback: SIMPLIFY
}
```

---

## Workflows

**Workflows define orchestration patterns** for persona execution.

### Sequential Workflow

```pcl
pub workflow SimpleReview {
  steps: DEV -> ARCHI -> SEC
}
```

### Parallel Workflow

```pcl
pub workflow ParallelReview {
  steps: (ARCHI || SEC || AUDIT)
}
```

### Complex Workflow

```pcl
pub workflow CodeReview {
  steps: DEV -> (ARCHI || SEC) -> merge(consensus) -> CRITIC
  timeout: 60s
  fallback: SIMPLIFY
}
```

### Workflow Expressions

**Sequential:** `A -> B -> C`

```
Execute in order: A, then B, then C
```

**Parallel:** `(A || B || C)`

```
Execute simultaneously, combine results
```

**With Merge:** `(A || B) -> merge(compare) -> C`

```
A and B run in parallel, their answers are set side by side, passed to C
```

A `merge(mode)` step merges the block right before it with the rule a team
uses. It applies `consensus`, `append`, `compare`, `vote` and `random`; a
debate is rounds of exchange (`A <->(3) B`), and modes that need a primary,
a confidence or weights belong to a team used as the step.

**Conditional:** `if critical then SEC -> AUDIT else DEV`

```
Choose path based on condition
```

---

## Merge Modes

**Merge modes control how multiple persona outputs are combined.**

### Primary

**Lead persona decides, others advise**

```pcl
team Research {
  members: [ANALYST, EXPERT, CRITIC]
  primary: ANALYST
  merge: primary
}
```

Use when: One persona has final authority

### Consensus

**Synthesize all perspectives**

```pcl
team DesignReview {
  members: [ARCHI, UX, SEC]
  merge: consensus
}
```

Use when: All voices should be heard equally

### Majority

**The most confident answer wins**

```pcl
team DecisionMakers {
  members: [PM, TECH, BUSINESS]
  merge: majority
}
```

Use when: Democratic decision-making needed

### Weighted

**Weight × confidence**

```pcl
team WeightedDecision {
  members: [PM, TECH, BUSINESS]
  merge: weighted
  weights { PM: 0.4  TECH: 0.3  BUSINESS: 0.3 }
}
```

Use when: Some members' judgement should count for more

### Debate

**Visible deliberation**

```pcl
team Strategists {
  members: [OPTIMIST, PESSIMIST, REALIST]
  merge: debate
}
```

Use when: Multiple rounds of discussion needed

### Compare

**Side-by-side comparison**

```pcl
team Evaluators {
  members: [CRITIC_A, CRITIC_B, CRITIC_C]
  merge: compare
}
```

Use when: User should see all perspectives

### Chain

**Sequential transformation**

```pcl
team Pipeline {
  members: [RESEARCHER, ANALYST, WRITER]
  merge: chain
}
```

Use when: Output of each feeds to next

---

## Skills

**Skills are reusable instruction blocks** that enhance persona capabilities.

### Defining Skills

```pcl
skill CodeReview {
  description: "Reviews a change for quality and bugs"

  instructions: """
    1. Check code quality
    2. Identify bugs
    3. Suggest improvements
    4. Rate overall quality
  """
}
```

### Using Skills

```pcl
persona Developer requires(CodeReview) {
  intent: "write and review application code"

  // A `skills { }` block takes descriptive strings. To compose a declared
  // `skill` — with its instructions, constraints and contract bindings —
  // use `requires(...)`.
  skills {
    "testing"
    "documentation"
  }
}
```

### External Skills

```pcl
// Import from agentskills.io
persona PythonDev {
  skills: [
    "@agentskills/python-expert",
    "@claude-code/code-review",
    "@pcl/skills/testing"
  ]
}
```

---

## Contexts

**Contexts provide state and memory** for persona execution.

### Context is a property, not a declaration

There is no `context` block, no state to declare and no method to mutate it: a
`.pcl` file holds no variables (see
[The language boundary](reference/LANGUAGE.md#the-language-boundary)). What a
persona remembers is a setting, `context:`, and the runtime owns the memory.

### Using Context

```pcl
persona Assistant {
  intent: "answer questions in a continuing conversation"

  // How much conversation the persona carries. It bounds `memory.shortTerm`,
  // so the setting is observable rather than advisory.
  context: full      // minimal | compact | standard | full
}
```

---

## Constraints

**Constraints define boundaries** for persona behavior.

### Simple Constraints

```pcl
persona SafeAssistant {
  constraints {
    "Never share personal information"
    "Always cite sources"
    "Refuse harmful requests"
  }
}
```

### Expression constraints

An expression constraint is checked **by the compiler**, against the literal
values the persona declares — so the field has to be one the persona declares,
in the same spelling.

```pcl
persona FastResponder {
  intent: "answer quickly"
  max_tokens: 500
  temperature: 0.3

  constraints {
    max_tokens <= 500
    temperature >= 0.3
  }
}
```

### Bound constraints — the only ones that are controls

A sentence becomes a control where, and only where, an author writes the
arrow. The name on the right is a contract of the persona's `verify { }`
block, bound to a verifier the host registered.

```pcl
persona SecureAgent {
  intent: "handle customer records"
  verify { secrets: "output.no-secrets" }

  constraints {
    "never put a credential in the answer" -> secrets   // refused if violated
    "prefer the regional endpoint"                       // guidance only
  }
}
```

PCL never infers a verifier from prose: a constraint without an arrow is
guidance, and the system prompt says so rather than presenting it as a rule
the runtime enforces.

> **What used to stand here did not parse, and taught something worse.** The
> block showed `if data.contains_pii then …`, `allowed_domains: [...]` and
> `rate_limit: 100 requests/hour` — none of which the grammar accepts, and the
> last of which _looks like a control without being one_.
>
> **A constraint block cannot stop a request.** It reaches the model as text.
> Rate limiting is a host concern and belongs where a counter and a refusal
> live: `createRateLimiter` from `@pcl/sdk/runtime` (token bucket, with a
> queue bound). Writing it as a constraint would be the clearest possible case
> of a guarantee nobody implements.
>
> Nor is a constraint a conditional. Choice between steps is written in a
> workflow (`when:`, `if <condition> then A else B`); an `if` as a statement is
> refused — see
> [SYNTAX.md](reference/SYNTAX.md#what-pcl-deliberately-does-not-have).

---

## Composition

**Personas can extend and compose** for code reuse.

### Inheritance

```pcl
persona BaseAgent {
  skills: ["Basic reasoning", "Communication"]
  constraints {
    "Be helpful and harmless"
  }
}

persona SpecializedAgent extends BaseAgent {
  skills: ["Domain expertise"]
  // Inherits skills and constraints from BaseAgent
}
```

### Composition

A persona composes **skill fragments** with `requires(...)`: each contributes
its instructions, items, constraints and contract bindings, attributed to it.

```pcl
skill Frontend { instructions: "Build accessible user interfaces." }
skill Backend { instructions: "Design APIs that fail closed." }
skill Database { instructions: "Model data before writing queries." }

persona FullStack requires(Frontend, Backend, Database) {
  intent: "Deliver a feature end to end"
}
```

---

## Routing

**Which persona or team answers**, decided by the request's metadata.

```pcl
persona DEV      { intent: "write and debug code" }
persona ANALYST  { intent: "analyse data" }
persona GENERAL  { intent: "answer general questions" }
team    Panel    { members: [DEV, ANALYST]  merge: consensus }

router Support {
  rules: [
    { priority: urgent, tags: ["incident"], route: Panel },
    { tags: ["code", "debug"],              route: DEV },
    { topic: ["billing", "invoice"],        route: ANALYST }
  ]
  fallback: GENERAL
}
```

Rules are read **in order**, and the first one whose predicates **all** match
selects the target. `fallback` is mandatory, so a router that compiles always
names someone.

| Predicate                             | Matches when                            |
| ------------------------------------- | --------------------------------------- |
| `topic: "billing"`                    | the topic equals it, case-insensitively |
| `topic: ["billing", "invoice"]`       | the topic is **one of** them            |
| `priority: urgent` / `[high, urgent]` | the priority is one of them             |
| `tags: ["code", "debug"]`             | the message carries **all** of them     |

A single-valued field takes _any of_; a multi-valued one takes _all of_ —
"the subject is one of these" and "the message carries these tags". Any-of
over tags is two rules, which also makes the precedence between them visible
instead of hidden inside one.

An absent field never matches a predicate over it: a message with no topic
falls through rather than matching `topic: "billing"`.

### Four things the router deliberately will not do

The design was narrowed on the way (ADR-018), and each cut has a reason:

- **No `condition: complexity > 0.8`, no `confidence_threshold`.** Nothing in
  PCL produces a complexity or a confidence, so a predicate reading them would
  read nothing. `response.confidence` is the standing lesson: escalation
  triggers leaned on it and it never existed.
- **No `priority: 10` on a rule.** Textual order is already a total order, so
  there are no ties to break — and a second ordering would be a second place
  to look.
- **No routing to skills.** A table that loaded a different skill set per
  message would make a governed persona a different persona on each request,
  decided by caller-supplied data. "Python work gets the Python skills" is two
  personas, each declaring its own, and a router selecting between them.
- **No `fallback_chain`.** A chain is a resilience mechanism; it belongs to
  `providers { }` and to a workflow's `fallback:`. A router answers one
  question: who answers.

A router **confers nothing**. The selected persona runs with exactly its own
contract, tool policy and capabilities — selection changes who answers, never
what they are allowed to do.

### Using it

```typescript
// Pure and synchronous: no model call, so it is testable without a provider.
const decision = runtime.route('Support', { tags: ['code', 'debug'] });
// → { target: 'DEV', targetKind: 'persona', rule: 1 }

// Or route and send in one step.
const answer = await runtime.sendVia('Support', 'why is this broken', {
  tags: ['code', 'debug'],
});
```

`rule` is the index of the rule that decided, or `null` for the fallback —
"no rule matched" and "rule 2 matched" are different facts about the same
request. The `router:selected` event carries both.

---

## State Management

**Track and manage execution state** across persona interactions.

### State Machine

```pcl
state_machine ReviewProcess {
  initial: Draft

  states {
    Draft -> InReview
    InReview -> [Approved, Rejected, NeedsWork]
    NeedsWork -> InReview
    Approved -> Published
  }

  on_transition {
    Draft -> InReview: notify_reviewers()
    InReview -> Approved: send_approval()
  }
}
```

### Snapshot and Restore

```pcl
workflow LongRunning {
  steps: Step1 -> Step2 -> Step3 -> Step4
  timeout: 3600s
  on_failure: fail
}
```

---

## Error Handling

**Graceful failure and recovery** mechanisms.

### Failure handling

```pcl
// Failure handling is declarative. There is no `try`/`catch` (E_SEMANTIC_063)
// and no function body (E_SEMANTIC_060): a workflow states what happens when a
// step fails, and the runtime enforces it with compile-time bounds.
persona ResilientAgent {
  intent: "process data and report what it could not process"
}

persona Simplifier {
  intent: "produce a reduced answer when the full one is unavailable"
}

workflow Resilient {
  steps: ResilientAgent
  retry: { count: 3, delay: 1s, backoff: exponential, jitter: true }
  fallback: Simplifier
  on_failure: fail
}
```

### Fallback Chains

```pcl
workflow ReliableExecution {
  steps: PRIMARY
  fallback: BACKUP
  retry: { count: 3, delay: 1s, backoff: exponential, jitter: true }
}
```

---

## Learn More

- **Type System _(not written)_** - Types in PCL
- **Commands Reference _(not written)_** - CLI commands
- **[Getting Started](guides/GETTING-STARTED-CURRENT.md)** - Practical tutorial
- **[Skills Guide](skills/SKILLS_INTEGRATION_GUIDE.md)** - Working with skills
- **Workflow Patterns _(not written)_** - Common patterns

---

**Last Updated:** 2026-02-02
