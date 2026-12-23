# PCL Core Concepts

The building blocks of a `.pcl` file — personas, teams, workflows, skills,
constraints, routers, state — what each one means and how they fit together.
Each section links to the [Language Reference](reference/LANGUAGE.md) for the
exact grammar and every diagnostic.

A `.pcl` file declares; it never computes. PCL accepts a construct only when
its worst-case cost and its observable effect are decided at compile time
([The language boundary](reference/LANGUAGE.md#the-language-boundary)), which
is why every loop below carries a bound and every failure policy is a
declaration.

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

A persona's identity is its name (`ARCHI` above); there is no `id` property.
The properties it may declare form a closed vocabulary, and a property outside
it is refused (`E_SEMANTIC_138`) rather than carried and ignored:

- **Settings the runtime applies**: `intent`, `tone`, `depth`, `verbosity`,
  `output_format`, `temperature`, `max_tokens`, `tier`, `prompt_cache`,
  `max_capability_rounds`, `context`, `provider`, `model`, `lock`,
  `autonomous`. `maxTokens`, `outputFormat`, `maxCapabilityRounds` and
  `instructions` (for `intent`) are accepted second spellings.
- **Registry metadata**: `name`, `version`, `description`, `author`,
  `authorEmail`, `organization`, `license`, `slug`.
- **Properties an implemented interface declares**, and the
  [ARAL manifest sections](reference/LANGUAGE.md#aral-manifest-sections).

`skills { }`, `skills: [ … ]` and `constraints { }` are blocks, not properties;
they are described below.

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
persona ARCHI  { intent: "design robust, scalable systems" }
persona SEC    { intent: "identify security vulnerabilities" }
persona DEV    { intent: "write and debug code" }
persona CRITIC { intent: "point out what a review missed" }

pub team ArchitectureReview {
  members: [ARCHI, SEC, DEV, CRITIC]
  primary: ARCHI
  merge: primary
  quorum: 3/4
}
```

### Team Clauses

A team is made of these clauses and nothing else — any other name is refused
([E_SEMANTIC_139](reference/ERROR-CODES.md#e_semantic_139-unknown-team-property)),
and each clause is written once:

- **members**: List of personas
- **primary**: The member whose answer `merge: primary` keeps — read by that mode alone
- **merge**: Strategy for combining outputs
- **quorum**: How many members must answer, `required/total`
- **conflict**: Precedence read by `primary`, `majority`, `weighted`, `vote`, `dissent`, `compare` and `roundrobin` — never by `consensus`, `append`, `debate`, `chain`, `random` or `custom(…)`
- **delegate { }**: Subjects routed to one member
- **weights { }**: What `merge: weighted` weighs
- **topic**: The subject `merge: debate` presents
- **timeout**: The budget of one member attempt

A backup when the team fails is a workflow's `fallback:`, not a team's.

### Advanced Team

```pcl
persona SEC      { intent: "identify security vulnerabilities" }
persona AUDIT    { intent: "verify compliance with policy" }
persona ARCHI    { intent: "design robust, scalable systems" }
persona CRITIC   { intent: "point out what a review missed" }
persona SIMPLIFY { intent: "produce a reduced answer when the full one is unavailable" }

pub team SecurityReview {
  members: [SEC, AUDIT, ARCHI, CRITIC]
  merge: dissent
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
persona DEV   { intent: "write and debug code" }
persona ARCHI { intent: "design robust, scalable systems" }
persona SEC   { intent: "identify security vulnerabilities" }

pub workflow SimpleReview {
  steps: DEV -> ARCHI -> SEC
}
```

### Parallel Workflow

```pcl
persona ARCHI { intent: "design robust, scalable systems" }
persona SEC   { intent: "identify security vulnerabilities" }
persona AUDIT { intent: "verify compliance with policy" }

pub workflow ParallelReview {
  steps: (ARCHI || SEC || AUDIT)
}
```

### Complex Workflow

```pcl
persona DEV      { intent: "write and debug code" }
persona ARCHI    { intent: "design robust, scalable systems" }
persona SEC      { intent: "identify security vulnerabilities" }
persona CRITIC   { intent: "point out what a review missed" }
persona SIMPLIFY { intent: "produce a reduced answer when the full one is unavailable" }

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

**Conditional:** `if result.severity == "critical" then SEC -> AUDIT else DEV`
(only `input` and `result` may be referenced in the condition — `E_SEMANTIC_019`
otherwise)

```
Choose path based on condition
```

---

## Merge Modes

**Merge modes control how multiple persona outputs are combined.**

### Primary

**Lead persona decides, others advise**

```pcl
persona ANALYST { intent: "analyse data" }
persona EXPERT  { intent: "give domain expertise" }
persona CRITIC  { intent: "point out what a review missed" }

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
persona ARCHI { intent: "design robust, scalable systems" }
persona UX    { intent: "review usability and accessibility" }
persona SEC   { intent: "identify security vulnerabilities" }

team DesignReview {
  members: [ARCHI, UX, SEC]
  merge: consensus
}
```

Use when: All voices should be heard equally

### Majority

**The most confident answer wins**

```pcl
persona PM       { intent: "weigh product trade-offs" }
persona TECH     { intent: "weigh technical trade-offs" }
persona BUSINESS { intent: "weigh business trade-offs" }

team DecisionMakers {
  members: [PM, TECH, BUSINESS]
  merge: majority
}
```

A confidence is measured from the provider's token log-probabilities where
its API returns them, is otherwise the provider's declared estimate (the same
0.5 for every vendor), and can be declared by the host — each labelled with
its source. A member with no guaranteed source is refused rather than ranked
on an invented number. See
[Where a confidence comes from](reference/LANGUAGE.md#where-a-confidence-comes-from).

Use when: Democratic decision-making needed

### Weighted

**Weight × confidence**

```pcl
persona PM       { intent: "weigh product trade-offs" }
persona TECH     { intent: "weigh technical trade-offs" }
persona BUSINESS { intent: "weigh business trade-offs" }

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
persona OPTIMIST  { intent: "argue the best case" }
persona PESSIMIST { intent: "argue the worst case" }
persona REALIST   { intent: "weigh the two against the evidence" }

team Strategists {
  members: [OPTIMIST, PESSIMIST, REALIST]
  merge: debate
}
```

Use when: Multiple rounds of discussion needed

### Compare

**Side-by-side comparison**

```pcl
persona CRITIC_A { intent: "review for correctness" }
persona CRITIC_B { intent: "review for style" }
persona CRITIC_C { intent: "review for security" }

team Evaluators {
  members: [CRITIC_A, CRITIC_B, CRITIC_C]
  merge: compare
}
```

Use when: User should see all perspectives

### Chain

**Sequential transformation**

```pcl
persona RESEARCHER { intent: "gather the relevant facts" }
persona ANALYST    { intent: "analyse data" }
persona WRITER     { intent: "draft an article" }

team Pipeline {
  members: [RESEARCHER, ANALYST, WRITER]
  merge: chain
}
```

Use when: Output of each feeds to next

---

## Skills

**Skills are reusable instruction blocks** that enhance persona capabilities.
A skill is either declared in a `.pcl` file (`skill X { … }`) or read from a
`SKILL.md` (the standard library ships 203; `pcl skill install` adds more);
either way it is composed into a persona, its text attributed in the prompt and
its tools held to the persona's tool policy. The full story — spellings, lookup
order, registry skills, pins — is the
[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md).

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
skill CodeReview {
  description: "Reviews a change for quality and bugs"
  instructions: "Check code quality, identify bugs, suggest improvements, rate overall quality"
}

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

### External Skills (SKILL.md)

A skill published as a `SKILL.md` (Claude Code, Agent Skills) is named in a
persona's `skills: [ … ]` list, which only holds references, each composed:

```pcl
persona WebDev {
  intent: "build React front-ends in TypeScript"
  skills: [typescript-expert, react-expert]   // looked up in the project, then the standard library
}
```

A name is looked up in the project's `.claude/skills/<name>/SKILL.md`, then the
standard library, then — only when `pcl.json` configures a registry — a
registry skill pinned in `pcl-lock.json`. A reference nothing resolves is an
error. To name the skill yourself, install it and declare it once:

```bash
pcl skill install python-expert        # writes .claude/skills/python-expert/SKILL.md
```

```pcl
// ⛔ compiles inside a project (a pcl.json at the root) that has these two
// SKILL.md files — verified by running `pcl check` from such a project
// (2026-12-20); parsed with no project, both `from` references are
// E_SEMANTIC_166.
skill PythonExpert from "python-expert"              // .claude/skills/python-expert/SKILL.md
skill Review from "./skills/review/SKILL.md"         // or a path relative to this file

persona PythonDev requires(PythonExpert, Review) {
  intent: "write and review Python services"
}
```

The SKILL.md is read by the loader (`pcl check`, `run`, `gen`, `eval`, the
editor), never by the compiler, and only inside the project. Its text is added
to the system prompt with attribution; its `allowed-tools` are held to the
persona's tool policy. A reference that cannot be read — not installed, outside
the project, a URL, a registry reference the project has not opted into — is an
error, never a silent string.

A skill of the standard library this PCL installation carries is read the
same way: `skill TypeScriptExpert from "stdlib/languages/typescript-expert"`.
(The standard library is the one shipped with the PCL running the program:
its text follows the PCL version.)

A `skills { }` item describes: it is prose, or a path the loader reads:
`skills { "stdlib/languages/python-expert" }` or
`skills { "./skills/review/SKILL.md" }` composes that SKILL.md exactly as
`skill … from` plus `requires(...)` would. A path it cannot read compiles,
stays a label, and is reported (`E_SEMANTIC_201`, a warning — the only
unresolved reference that does not stop the build).
`skills { "@claude-code/code-review" }` is refused (`E_SEMANTIC_128`),
because nothing would resolve it. See
[`skill … from`](reference/LANGUAGE.md#skills-from-a-skillmd) for what is
composed and what is only reported.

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
  skills { "Basic reasoning", "Communication" }
  constraints {
    "Be helpful and harmless"
  }
}

persona SpecializedAgent extends BaseAgent {
  skills { "Domain expertise" }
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

| Predicate                             | Matches when                                 |
| ------------------------------------- | -------------------------------------------- |
| `topic: "billing"`                    | the topic equals it, case-insensitively      |
| `topic: ["billing", "invoice"]`       | the topic is **one of** them                 |
| `priority: urgent` / `[high, urgent]` | the priority is one of them                  |
| `tags: ["code", "debug"]`             | the message carries **at least one** of them |

Within a field, a list means _any of_ — "the subject is one of these" and "the
message carries one of these tags". Across fields a rule is a conjunction.
**Requiring several tags at once: write `tags:` twice in the same rule** —
`{ tags: ["billing"], tags: ["payment"] }` needs both, since each occurrence
of `tags:` is kept as its own clause (see
[Routers](reference/LANGUAGE.md#routers) for the full semantics).

An absent field never matches a predicate over it: a message with no topic
falls through rather than matching `topic: "billing"`.

### Four things the router deliberately will not do

The design was narrowed on the way (ADR-018), and each cut has a reason:

- **No `condition: complexity > 0.8`, no `confidence_threshold`.** Nothing in
  PCL produces a complexity, and a confidence exists only **after** a model
  answered — a router decides before any call, so a predicate reading it
  would read nothing. `response.confidence` is the standing lesson: until
  ADR-052 it was a constant 0.9 that no provider produced, and escalation
  triggers once leaned on it.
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

A `state_machine` is a finite graph written as data (ADR-054): its states,
who runs each one, the outcomes a deciding state may answer with, the
transitions and the bound are all in the file, so the compiler decides
before anything runs that the machine is deterministic, total, has no
unreachable state and no dead end, and how many transitions a run can take
at most.

```pcl
persona Author    { intent: "Write and revise the draft"  capabilities: [notify_reviewers] }
persona Reviewer  { intent: "Review the draft and decide" capabilities: [send_approval] }
persona Publisher { intent: "Prepare the approved draft for publication" }

// What a transition invokes is a declared capability: a shape here, a
// handler the host registers (or, declared as `fn`, an implementation in the
// project's capabilities/ folder). It receives the transition — never the
// content of an answer.
capability notify_reviewers {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}
capability send_approval {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}

state_machine ReviewProcess {
  initial: Draft
  final: [Published, Rejected]
  max_transitions: 12

  states {
    Draft     { run: Author }
    InReview  { run: Reviewer, outcomes: [approved, rejected, needs_work] }
    NeedsWork { run: Author }
    Approved  { run: Publisher }
    Published
    Rejected
  }

  transitions {
    Draft     -> InReview
    InReview  -> Approved  on approved
    InReview  -> Rejected  on rejected
    InReview  -> NeedsWork on needs_work
    NeedsWork -> InReview
    Approved  -> Published
  }

  on_transition {
    Draft     -> InReview: notify_reviewers
    NeedsWork -> InReview: notify_reviewers
    InReview  -> Approved: send_approval
  }
}
```

How it runs (`runtime.runStateMachine('ReviewProcess', input)`):

- Each state's `run:` — a persona or a workflow of the program — receives the
  previous state's answer (the run's input for the initial state).
- A state with `outcomes:` is told, after its input, to end its answer with
  one line `OUTCOME: <outcome>`; the runtime reads it and takes the transition
  declared for that outcome. An answer without a declared outcome fails the
  run — there is no default transition.
- An `on_transition` capability runs **before** its transition is taken; if it
  fails, the transition is not taken and the run fails.
- A run stops at a `final` state, or fails when it has taken `max_transitions`
  transitions. A machine with a reachable cycle must declare that bound; one
  without a cycle is bounded by its longest path.

What this does not promise: the outcome is the model's choice, bounded to the
words you declared. A decision that must rest on objective evidence belongs to
a workflow with `gates { }` run as a state. The full rules and the nine
diagnostics are in the [language reference](reference/LANGUAGE.md#state-machines).

### Snapshot and Restore

```pcl
persona Step1 { intent: "gather the input data" }
persona Step2 { intent: "validate the gathered data" }
persona Step3 { intent: "transform the validated data" }
persona Step4 { intent: "publish the transformed data" }

workflow LongRunning {
  steps: Step1 -> Step2 -> Step3 -> Step4
  timeout: 3600s
  on_failure: fail
}
```

A host that keeps checkpoints (`RuntimeConfig.checkpoints`, for example a
`DirectoryCheckpointStore` under the project, encrypted, with a retention)
records each step of a run as it starts and as it completes. When the run is
interrupted — a crash, a provider outage, a cancellation — after `Step2`,
`runtime.resumeWorkflow(runId)` (or `/persona snapshot load <run id>`) walks
the workflow again with the same input: `Step1` and `Step2` answer from their
recorded outputs without calling the model, and the run carries on from
`Step3`.

A step that started and never completed may have done part of its work. If it
can reach a declared capability or a bound hook, the resume is refused before
anything runs, naming the step and the capability: an effect is never run a
second time silently. Checkpoints are off by default, erased when their run
completes, and refused when the loaded program is not the one the run
executed. A run given images (`runWorkflow(…, { images })`, `pcl run
--image`) keeps only their digests: its resume must be handed the same images,
in the same order (`resumeWorkflow(runId, { images })`), or it is refused. See
[Commands — State](reference/COMMANDS.md#state).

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
persona PRIMARY { intent: "handle the request in full" }
persona BACKUP  { intent: "produce a reduced answer when the primary is unavailable" }

workflow ReliableExecution {
  steps: PRIMARY
  fallback: BACKUP
  retry: { count: 3, delay: 1s, backoff: exponential, jitter: true }
}
```

---

## Learn More

- **[Getting Started: Writing Personas](guides/GETTING-STARTED.md)** — the tutorial after the Quick Start
- **[Language Reference](reference/LANGUAGE.md)** — every construct, with its diagnostics; [Type System](reference/LANGUAGE.md#type-system)
- **[Command reference](reference/COMMANDS.md)** — driving a live runtime
- **[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md)** — composing skills
- **[Governed Execution](guides/GOVERNED-EXECUTION.md)** — gates, verifiers and failure policies in a host
- **[How PCL Works](HOW_PCL_WORKS.md)** — the compiler and the runtime behind these concepts
