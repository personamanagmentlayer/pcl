# Experience the Power of PCL

This guide demonstrates PCL's most powerful features with hands-on examples.

> **Audited 2026-12-17.** Every `.pcl` snippet below was parsed and
> semantically analyzed against this commit's compiler (`parse` +
> `analyze`, `value.errors` inspected, not just `ok`) and also checked
> individually with `pcl check` (every block in its own file) and compiles
> clean. The TypeScript snippets use the runtime's real, verified entry
> points — `createRuntime`, `.load()`, `.send()`, `.on()` — the same pattern
> as [docs/QUICK_START.md](../docs/QUICK_START.md), not a hand-built
> `new PersonaInstance({...})`, which is not how the documented API is used.
>
> **Genuinely out of scope, stated honestly:**
>
> - `ProviderRegistry`'s circuit-breaker and health-monitor surface
>   (`getHealthMonitor`, retry/backoff state) is exported from `@pcl/sdk`
>   but nothing in `createRuntime` populates or reads it — a host that wants
>   it must instantiate `ProviderRegistry` and feed it its own provider calls.
>   It is not reachable by declaring a persona and running it.
> - Cost tracking (`CostTracker`, `CostTrackerRegistry`) *is* wired into the
>   runtime itself: `createRuntime({ costRegistry: new CostTrackerRegistry() })`
>   records every provider call a persona makes, with no HTTP server involved
>   (`src/runtime/index.ts`, `src/runtime/providers/cost-meter.ts`). The same
>   registry is what `pcl serve http`'s operator `/costs` route reads
>   (`src/http/routes/costs.ts`) when a server is handed one.
> - The cost figures under "Performance & Cost Benefits" below are
>   illustrative, not measured by any benchmark in this repository — marked
>   as such where they appear.
>
> The verified language surface is
> [docs/reference/LANGUAGE.md](../docs/reference/LANGUAGE.md); the verified
> event surface is [docs/api/EVENTS.md](../docs/api/EVENTS.md).

## 🚀 Quick Demo: What Makes PCL Powerful?

### 1. **Interactive REPL** — Instant Experimentation

```bash
npm run repl
```

In the REPL, try:

```
.help                    # See all commands
.examples                 # Show example personas
.provider claude anthropic   # Registers "claude" — requires ANTHROPIC_API_KEY
.load examples/personas/simple-assistant.pcl
```

`simple-assistant.pcl` declares `provider: "claude"`, so `.load` refuses it —
by name, before the first message — until a provider named `claude` is
registered. `.provider <name> <anthropic|openai>` only works before the first
`.load` in a session and reads its key from the matching environment
variable (`ANTHROPIC_API_KEY` for `anthropic`, `OPENAI_API_KEY` for
`openai`); see `.help` for the rest of its constraints.

### 2. **Memory & Context** — the primitives composed directly (ADR-020)

```bash
npx tsx examples/memory-demo.ts
```

**What you'll see** (every class below is imported from `@pcl/sdk` in that
script, and the script runs with no file system or network access):

- ✅ Long-term memory (`MemoryStorage`), retained until erased or until its
  declared `ttl` expires — nothing ages on a timer
- ✅ Context prioritization (`ContextPrioritizer`) and semantic deduplication
  (`SemanticDeduplicator`) over a message history
- ✅ Knowledge sharing between personas (`KnowledgeSharing`), over topics each
  one declares — nothing is shared that a publisher did not write
- ✅ Conversation threading (`ThreadManager`)
- ✅ One integrated workflow composing all of the above over a single message

There is no `MemoryManager` facade: a host composes these parts directly,
exactly as the runtime does internally for a persona's declared `memory { }`
and `share { }` blocks.

---

## 💪 Power Features Demo

### Feature 1: Multi-Provider Abstraction

PCL works with any AI provider the host registers. The spelling follows the
**arity**: `provider:` for one, `providers { }` for several.

```pcl
// One source.
persona Assistant {
  intent: "answer support questions"
  provider: anthropic        // the key the host registered
}

// Several sources: a fallback chain here, and `route:` or `fuse:` for the
// other two mechanisms.
persona Resilient {
  intent: "answer support questions"
  providers { anthropic, openai  order: fastest  retries: 2 }
}
```

The value is the host's registry key:
`createRuntime({ providers: new Map([["anthropic", client]]) })`. A key the host
did not register **fails at load**, by name. Declaring both spellings at once is
refused (`E_SEMANTIC_056`), and a `providers { }` block with a single bare source
is warned about (`E_SEMANTIC_057`) — it says no more than `provider:` does.

> **Future versions.** `provider: [anthropic, "azure-openai"]` — the singular
> key given a **list** of names, desugaring to a sequential fallback chain —
> was designed as ADR-048 D3 and then explicitly **deferred, not
> implemented** by user decision (2026-12-16). Only `provider: <name>` and
> `providers { }` exist today; writing a list there refuses with two errors,
> not one: `E_SEMANTIC_007` ("Property 'provider' has a type and no value")
> because a `[...]` on the right of `:` parses as a type, not a value, and
> then `E_TYPE_002` ("Unknown type: anthropic") because `anthropic` is read as
> that type's name. If you see the list form in an older example, it is a
> future-version design, not current syntax.

The model is chosen one of two ways. `tier: fast | balanced | deep` names a class
the host maps with `createRuntime({ tierModels })` — the file stays portable.
`model: "claude-sonnet-4-5"` pins the id itself (ADR-048); its form is checked at
compile time (`E_SEMANTIC_161`), and a persona uses one of the two, never both
(`E_SEMANTIC_162`). `instructions:` is accepted on a persona as the second
spelling of `intent:` — the two are checked identically (ADR-048 D1).

```pcl
persona Formatter {
  instructions: "Format summaries for a technical audience"
  tier: fast
}
```

### Feature 2: Team Collaboration

Create teams of personas with twelve merge modes:

```bash
# Create a code review team (examples/ — not the repository root)
mkdir -p examples/scratch
cat > examples/scratch/code-review-team.pcl << 'EOF'
persona SecurityExpert {
  name: "Security Guru"
  intent: "Find security vulnerabilities"
  provider: anthropic
}

persona PerformanceExpert {
  name: "Performance Optimizer"
  intent: "Identify performance bottlenecks"
  provider: anthropic
}

team CodeReviewers {
  members: [SecurityExpert, PerformanceExpert]
  merge: debate
}
EOF

# Parse and validate
npm run check examples/scratch/code-review-team.pcl
```

**12 merge modes.** Which ones consult the team's `conflict: A > B > C` order
does not line up with which ones pick a single answer versus combine every
answer — `random` and `chain` each pick one without consulting it, and
`dissent` and `compare` each combine every answer while still consulting it
to choose the lead or the display order. Verified against `src/runtime/index.ts`
(`mergePrimary`, `mergeMajority`, `mergeWeighted`, `mergeVote`,
`mergeRoundRobin`, `mergeDissent`, `mergeCompare`, `mergeRandom`, and the
`chain` case in `mergeResponses`), 2026-12-17.

| Mode                                                | One request gives                | Consults `conflict:` |
| ---------------------------------------------------- | ------------------------------- | :-------------------: |
| `primary` — the declared lead                       | one answer                       | only when no primary is set |
| `majority` — highest confidence                     | one answer                       | yes, to break ties    |
| `weighted` — highest weight × confidence            | one answer                       | yes, to break ties    |
| `vote` — the largest group of identical answers     | one answer                       | yes, to order and to break ties |
| `roundrobin` — rotates the lead across requests     | one answer                       | yes, to order the rotation |
| `dissent` — the lead, then what the others opposed  | every answer, one led            | yes, to choose the lead |
| `compare` — side by side, with confidence           | every answer                     | yes, to order the display |
| `random` — an unbiased but **reproducible** draw    | one answer                       | no — ignores it by design |
| `chain` — sequential; the last transformation wins  | one answer                       | no — returns the last response |
| `consensus` — every answer, under one header        | every answer                     | no                     |
| `append` — every answer, labelled                   | every answer                     | no                     |
| `debate` — every answer as a position               | every answer                     | no — orders by declaration, not `conflict:` |

### Feature 3: Skill Modules

Reusable instruction blocks:

```pcl
skill CodeReview {
  description: "Reviews a change for security, performance and quality"

  instructions: """
    Review the code for:
    1. Security vulnerabilities (SQL injection, XSS, etc.)
    2. Performance issues (N+1 queries, memory leaks)
    3. Code quality (readability, maintainability)
    4. Best practices violations

    Provide specific line numbers and fix suggestions.
  """
}

// `requires(...)` composes a declared skill — its instructions, constraints
// and contracts; `skills { }` lists descriptive labels.
persona Developer requires(CodeReview) {
  intent: "write and review application code"
  skills { "testing" "documentation" }
}
```

A skill is its members — `instructions`, `items`, `category`, `tools`,
`dependencies`, `examples`, `constraints { }`, `verify { }` — and one
property, `description`. Anything else (`input:`, `output:`, `version:`) is
refused (`E_SEMANTIC_140`).

### Feature 4: Dynamic Routing

A `router` dispatches on a request's **metadata** — `topic`, `tags`,
`priority` — never on matching text. Rules are read in order; the first whose
predicates all match selects the target, and `fallback:` makes dispatch
total.

```pcl
persona Developer     { intent: "write and debug code" }
persona DataScientist { intent: "analyse data" }
persona Writer        { intent: "write prose" }
persona GeneralAssistant { intent: "answer general questions" }

router SmartRouter {
  rules: [
    { tags: ["code", "debug"], route: Developer },
    { tags: ["analysis", "data"], route: DataScientist },
    { tags: ["creative", "writing"], route: Writer }
  ]
  fallback: GeneralAssistant
}
```

Within one field, a list means **any of**: a request tagged only `code`
matches `tags: ["code", "debug"]`. **To require two tags at once, write
`tags:` twice in the same rule** — each occurrence becomes its own clause,
and the rule needs a tag from *each* clause:

```pcl
persona BillingSupport { intent: "handle billing inquiries" }
persona GeneralAssistant { intent: "answer general questions" }

router SupportRouter {
  rules: [
    // Needs both "billing" AND "payment" — not either one on its own.
    { tags: ["billing"], tags: ["payment"], route: BillingSupport }
  ]
  fallback: GeneralAssistant
}
```

This is the only spelling for "all of these tags"; see
[Routers](../docs/reference/LANGUAGE.md#routers) for the full predicate
grammar and the diagnostics the analyzer raises (`E_SEMANTIC_047`–`_055`).
A workflow step can route the same way with `route(R)`; see
[Routing a workflow step](../docs/reference/LANGUAGE.md#routing-a-workflow-step).

### Feature 5: Event Streaming

`Runtime` emits one closed, fully-typed `RuntimeEvent` union to every handler
registered with `.on()` — there is no `.on('name', cb)` string/args API:

```typescript
import { createRuntime } from '@pcl/sdk/runtime';
import type { RuntimeEvent } from '@pcl/sdk/runtime';

const runtime = createRuntime();
runtime.setDefaultProvider(provider); // any AIProvider
runtime.load(parsedProgram); // from parse() + analyze(), see QUICK_START.md

runtime.on((event: RuntimeEvent) => {
  if (event.type === 'persona:activated') console.log('Activated:', event.persona.name);
  if (event.type === 'persona:response') console.log('Responded:', event.response.content);
  if (event.type === 'error') console.error('Error:', event.error);
});

runtime.activate('Developer');
const answer = await runtime.send('Developer', 'Review this diff: ...');
console.log(answer.ok ? answer.value.content : answer.error.message);
```

The full 52-member event union, `describeRuntimeEvent`, and the built-in
loggers/adapters are in [docs/api/EVENTS.md](../docs/api/EVENTS.md). For
streaming one persona's response chunk by chunk, activate it and call
`PersonaInstance.processStream()` on the instance `runtime.activate()`
returns. It is recommended over a hand-built `new PersonaInstance(id, name,
config, provider)`: the instance `activate()` returns is already registered
with the runtime's declared providers, tier models, verifiers and token
budget, so nothing has to be wired by hand — a direct construction still
runs, but only `comparisons` declared on the config are checked at
construction time (ADR-046 D7); every other binding is the caller's own
responsibility.

`processStream()` is an async generator of `{ chunk, done, response? }`, so it
is consumed with `for await`:

```typescript
for await (const piece of instance.processStream(message)) {
  console.log(piece.chunk);
}
```

---

## 🎯 Real-World Power Examples

### Example 1: Research Pipeline

```pcl
persona Researcher {
  name: "Research Specialist"
  intent: "Gather comprehensive information on topics"
}

persona Analyzer {
  name: "Data Analyst"
  intent: "Analyze research findings and extract insights"
}

persona Writer {
  name: "Technical Writer"
  intent: "Write clear, well-structured reports"
}

team ResearchPipeline {
  members: [Researcher, Analyzer, Writer]
  merge: chain  // Sequential: Research → Analysis → Writing
}
```

### Example 2: Code Quality Enforcement

```pcl
persona SecurityReviewer {
  intent: """
    Review for OWASP Top 10 vulnerabilities.
    Use CVSS scoring for severity.
    Block merges if critical issues found.
  """
}

persona PerformanceReviewer {
  intent: """
    Analyze computational complexity.
    Check for memory leaks and resource exhaustion.
    Suggest optimizations with benchmarks.
  """
}

persona StyleReviewer {
  intent: """
    Enforce team coding standards.
    Check for code smells and anti-patterns.
    Suggest refactoring opportunities.
  """
}

team CodeQualityGate {
  members: [SecurityReviewer, PerformanceReviewer, StyleReviewer]
  merge: debate(rounds: 2, consensus: 0.8)
}
```

### Example 3: Customer Support Triage

```pcl
persona TriageAgent {
  intent: """
    Classify support tickets:
    - Priority (P0/P1/P2/P3)
    - Category (billing, technical, account)
    - Sentiment (angry, neutral, happy)
    - Suggested routing
  """
}

persona TechnicalSupport {
  intent: "Resolve technical issues with step-by-step guidance"
}

persona BillingSupport {
  intent: "Handle billing inquiries and payment issues"
}

router SupportRouter {
  rules: [
    // Either tag routes to billing — see Feature 4 above for the AND form.
    { tags: ["billing", "payment"], route: BillingSupport },
    { tags: ["technical", "bug"], route: TechnicalSupport }
  ]
  fallback: TriageAgent
}
```

---

## 📊 Performance & Cost Benefits

> **Illustrative, not measured.** The figures below were never produced by a
> benchmark in this repository. They show the shape of the saving a context
> budget gives, not a result PCL has demonstrated.

### Memory System Impact

**Without PCL Memory:**

- ❌ Resend full context every message → 100K tokens
- ❌ Cost: $0.30 per interaction (Claude Sonnet)
- ❌ No learning across sessions

**With PCL Memory:**

- ✅ Compressed context → 20K tokens (80% reduction)
- ✅ Cost: $0.06 per interaction (80% savings)

**Annual Savings Example:**

- 10,000 interactions/month
- Without PCL: $3,000/month = $36,000/year
- With PCL: $600/month = $7,200/year
- **Savings: $28,800/year (80%)**

### Team Collaboration Impact

**Without PCL Teams:**

- ❌ Manual orchestration of multiple models
- ❌ Complex merge logic in application code
- ❌ No automatic retry or fallback

**With PCL Teams:**

- ✅ Declarative team configuration
- ✅ 12 built-in merge modes
- ✅ Automatic retry, fallback, and error handling

---

## 🌐 Running Personas Over HTTP — Production Deployment

`pcl serve http --program` mounts `POST /api/v1/execute`: one route, off by
default, that runs the personas, teams and workflows of **one** program for
**one** trusted integration — a service of yours holding a credential you
placed in the server's environment (ADR-049). It is not a public endpoint
for end users; it spends your model budget on every call.

```bash
export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
export PCL_AUDIT_SALT=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
export PCL_HTTP_EXECUTOR_USERNAME=integration
export PCL_HTTP_EXECUTOR_EMAIL=integration@example.com
export PCL_HTTP_EXECUTOR_PASSWORD='Change-Me-123'
export ANTHROPIC_API_KEY=...

pcl serve http --program team.pcl \
  --allow persona:Reviewer \
  --audit audit \
  --server-token-budget 200000 \
  --invocation-token-budget 8000
```

Mounted only when **all** of its requirements are given together: the
program, an explicit target allowlist (no wildcard), both token budgets, an
audit log with `PCL_AUDIT_SALT`, a provider, a dedicated `executor` account,
`JWT_SECRET`, and — beyond `127.0.0.1`/`::1` — TLS 1.3 certificates. Startup
checks these fail-closed, in stages — the command-line flags together first
(naming every one of those missing in one message), then the program, then
the provider and its credentials, then the audit log, then the HTTP server's
own preflight (`JWT_SECRET`, CORS, TLS) — so a run missing requirements from
more than one stage sees them reported stage by stage, not all at once, and
never a secret's value. Full walkthrough, the request/response shape, every
closed error code, what gets audited and what to alert on:
[docs/guides/EXECUTE-ROUTE.md](../docs/guides/EXECUTE-ROUTE.md).

---

## 🚀 Next Steps

1. **Start Simple**: `npm run repl`
2. **Try Memory Demo**: `npx tsx examples/memory-demo.ts`
3. **Build a Team**: Create your first multi-persona team
4. **Add Skills**: Build modular, reusable instruction blocks
5. **Deploy Production**: Serve a program to your own service over HTTP —
   `pcl serve http --program` mounts `POST /api/v1/execute`, off by default,
   with an allowlist, budgets, an audit log and TLS beyond loopback
   ([guide](../docs/guides/EXECUTE-ROUTE.md))

**The power of PCL is in your hands!** 🎯

---

## 📚 Resources

- **Getting Started**: `examples/GETTING_STARTED.md`
- **Documentation**: `docs/`
- **Examples**: `examples/`
- **Standard Library**: `stdlib/`
- **Memory Guide**: `docs/MEMORY_CONTEXT.md`
- **Events Reference**: `docs/api/EVENTS.md`
- **Execute Route Guide**: `docs/guides/EXECUTE-ROUTE.md`

**Have questions?** Check the docs or file an issue on GitHub!
