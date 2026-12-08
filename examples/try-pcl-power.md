# Experience the Power of PCL

This guide demonstrates PCL's most powerful features with hands-on examples.

> **Audited 2026-10-16, and only in part.** The sections on providers and on
> team merging were checked against the compiler and corrected. The rest was
> **not**: several TypeScript snippets below call classes that the `@pcl/sdk`
> package does not export (`ContextPrioritizer`, `SemanticDeduplicator`,
> `KnowledgeSharing`, `PersonaInstance.processStream`,
> `ProviderRegistry.getHealthMonitor`), the `router { }` block does not parse
> today, and the cost figures are illustrative rather than measured.
>
> Treat an unmarked snippet as an intention, not as an API. The verified
> language surface is [docs/reference/LANGUAGE.md](../docs/reference/LANGUAGE.md).

## 🚀 Quick Demo: What Makes PCL Powerful?

### 1. **Interactive REPL** - Instant Experimentation

```bash
npm run repl
```

In the REPL, try:

```
.help                    # See all commands
.examples               # Show example personas
.load examples/personas/simple-assistant.pcl
```

### 2. **Memory & Context** (Phase 2.3 - Just Released!)

```bash
node examples/compiled/examples/memory-demo.js
```

**What you'll see:**

- ✅ Long-term memory with importance decay
- ✅ Context compression at 80% capacity
- ✅ Knowledge sharing between personas
- ✅ Conversation threading
- ✅ Semantic deduplication
- ✅ Multi-factor importance scoring

**Real Impact:**

- 30-50% cost reduction through intelligent context management
- Persistent learning across sessions
- Better answers from cross-persona knowledge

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
refused (`E_SEMANTIC_047`), and a `providers { }` block with a single bare source
is warned about (`E_SEMANTIC_048`) — it says no more than `provider:` does.

`model:` is deliberately **not** applied: a model id in a file pins the persona
to one vendor's catalogue. Declare `tier: fast | balanced | deep` and map it with
`createRuntime({ tierModels })`.

**Not verified here:** circuit breaking, rate limiting, cost tracking and health
monitoring live in the deprecated `src/providers` layer and are not reachable
through the documented API.

### Feature 2: Team Collaboration

Create teams of personas with twelve merge modes:

```bash
# Create a code review team
cat > code-review-team.pcl << 'EOF'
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
npm run check code-review-team.pcl
```

**12 merge modes.** Seven pick **one** answer and consult the team's
`conflict:` order to do it; five **combine** every answer.

| Picks one                                          | Combines all                                       |
| -------------------------------------------------- | -------------------------------------------------- |
| `primary` — the declared lead                      | `consensus` — every answer, under one header       |
| `majority` — highest confidence                    | `append` — every answer, labelled                  |
| `weighted` — highest weight × confidence           | `debate` — every answer as a position              |
| `vote` — the largest group of identical answers    | `dissent` — the lead, then what the others opposed |
| `roundrobin` — rotates the lead across requests    | `compare` — side by side, with confidence          |
| `random` — an unbiased but **reproducible** draw   |                                                    |
| `chain` — sequential; the last transformation wins |                                                    |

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

> **Not implemented.** The block below does not parse today
> (`E_PARSE_001: Unexpected token: COLON`). Its design was accepted as ADR-018
> and narrowed on the way: routing is decided on request **metadata**
> (`topic`, `tags`, `priority`), never by matching text. What exists now is
> `team { delegate { subject: Member } }`, which routes on `metadata.topic`.

Smart persona selection based on task:

```pcl
router SmartRouter {
  rules: [
    { tags: ["code", "debug"], route: Developer },
    { tags: ["analysis", "data"], route: DataScientist },
    { tags: ["creative", "writing"], route: Writer },
    { skills: ["math"], route: Mathematician }
  ]
  fallback: GeneralAssistant
}
```

### Feature 5: Event Streaming

Real-time observability:

```typescript
import { PersonaInstance } from '@pcl/sdk';

const persona = new PersonaInstance({...});

// Subscribe to events
persona.on('start', (ctx) => console.log('Starting...'));
persona.on('stream', (chunk) => console.log('Chunk:', chunk));
persona.on('complete', (result) => console.log('Done:', result));
persona.on('error', (err) => console.error('Error:', err));

// Process with streaming
for await (const chunk of persona.processStream(message)) {
  console.log(chunk);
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

**Result:** Fully automated research reports!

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

**Result:** Automated, multi-perspective code reviews!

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
    { tags: ["billing", "payment"], route: BillingSupport },
    { tags: ["technical", "bug"], route: TechnicalSupport },
  ]
  fallback: TriageAgent
}
```

**Result:** Automated ticket triage and routing!

---

## 📊 Performance & Cost Benefits

> **Illustrative, not measured.** The figures below were never produced by a
> benchmark in this repository. They show the shape of the saving a context
> budget gives, not a result PCL has demonstrated.

### Memory System Impact (Phase 2.3)

**Without PCL Memory:**

- ❌ Resend full context every message → 100K tokens
- ❌ Cost: $0.30 per interaction (Claude Sonnet)
- ❌ No learning across sessions

**With PCL Memory:**

- ✅ Compressed context → 20K tokens (80% reduction)
- ✅ Cost: $0.06 per interaction (80% savings)
- ✅ Persistent learning improves quality over time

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

## 🔥 Try These Power Demos

### Demo 1: Test All Merge Strategies

```bash
# Create test file
cat > test-merges.ts << 'EOF'
import { TeamInstance } from '@pcl/sdk';

const strategies = ['primary', 'consensus', 'majority', 'dissent', 'compare',
  'append', 'debate', 'chain', 'vote', 'weighted', 'roundrobin', 'random'];

for (const strategy of strategies) {
  const team = new TeamInstance({
    name: `${strategy}Team`,
    members: [expert1, expert2, expert3],
    mergeStrategy: strategy,
  });

  const result = await team.process({
    role: 'user',
    content: 'What are the pros and cons of TypeScript?',
  });

  console.log(`\n=== ${strategy.toUpperCase()} ===`);
  console.log(result.content);
}
EOF

# Run it
npx tsx test-merges.ts
```

### Demo 2: Provider Health Monitoring

```typescript
import { ProviderRegistry } from '@pcl/sdk';

const registry = new ProviderRegistry();

// Check all provider health
for (const provider of ['claude', 'openai', 'google']) {
  const health = registry.getHealthMonitor(provider);
  console.log(`${provider}: ${health.getState()}`);
  console.log(health.getStats());
}

// Circuit breaker in action
const claude = registry.get('claude');
try {
  await claude.complete({...}); // If it fails 5 times
  // Circuit opens → requests fail fast for 60s
  // Then half-open → try one request
  // Success → back to closed
} catch (error) {
  console.log('Circuit breaker prevented cascade failure!');
}
```

### Demo 3: Cost Tracking Dashboard

```typescript
import { CostTrackerRegistry } from '@pcl/sdk';

const costTracker = new CostTrackerRegistry();

// Track costs across all providers
const stats = {
  claude: costTracker.get('claude').getStats(),
  openai: costTracker.get('openai').getStats(),
  google: costTracker.get('google').getStats(),
};

console.table({
  Provider: ['Claude', 'OpenAI', 'Google'],
  'Total Cost': [
    stats.claude.totalCost,
    stats.openai.totalCost,
    stats.google.totalCost,
  ],
  Requests: [
    stats.claude.requestCount,
    stats.openai.requestCount,
    stats.google.requestCount,
  ],
  'Avg Latency': [
    stats.claude.avgLatency,
    stats.openai.avgLatency,
    stats.google.avgLatency,
  ],
});
```

---

## 🎓 Advanced Power Features

### 1. Context Prioritization

Automatically prioritize important messages:

```typescript
const prioritizer = new ContextPrioritizer({
  recencyWeight: 0.3, // Recent messages more important
  roleWeight: 0.2, // System > User > Assistant
  lengthWeight: 0.2, // Optimal 100-500 tokens
  keywordWeight: 0.3, // Match important keywords
  keywords: ['error', 'critical', 'bug', 'security'],
});

const message = prioritizer.computeImportance({
  role: 'user',
  content: 'CRITICAL: Security vulnerability found!',
  tokenCount: 50,
  timestamp: Date.now(),
});

console.log(message.importance); // 0.95 (high priority!)
```

### 2. Semantic Deduplication

Remove redundant messages automatically:

```typescript
const deduplicator = new SemanticDeduplicator(0.9); // 90% similarity threshold

const messages = [
  { content: 'How do I install Node.js?' },
  { content: 'How do I install nodejs?' }, // 95% similar → deduplicated
  { content: 'What is React?' }, // Different → kept
];

const result = deduplicator.deduplicate(messages);
console.log(
  `Saved ${result.tokensSaved} tokens by removing ${result.removedCount} duplicates`
);
```

### 3. Knowledge Sharing

Cross-persona learning:

```typescript
const knowledgeBase = new KnowledgeSharing({
  autoShare: true,
  shareThreshold: 0.8, // Only share high-confidence knowledge
});

// Backend expert shares knowledge
knowledgeBase.share({
  sourcePersonaId: 'backend-expert',
  type: 'best-practice',
  content: 'Always use connection pooling for databases',
  confidence: 0.95,
  tags: ['database', 'performance'],
});

// Frontend expert can retrieve it
const dbKnowledge = knowledgeBase.retrieve({
  tags: ['database'],
  minConfidence: 0.8,
});

// Now frontend persona knows backend best practices!
```

---

## 🚀 Next Steps

1. **Start Simple**: `npm run repl`
2. **Try Memory Demo**: `node examples/compiled/examples/memory-demo.js`
3. **Build a Team**: Create your first multi-persona team
4. **Add Skills**: Build modular, reusable instruction blocks
5. **Deploy Production**: Use HTTP server for real applications

**The power of PCL is in your hands!** 🎯

---

## 📚 Resources

- **Getting Started**: `examples/GETTING_STARTED.md`
- **Documentation**: `docs/`
- **Examples**: `examples/`
- **Standard Library**: `stdlib/`
- **Memory Guide**: `docs/MEMORY_CONTEXT.md`

**Have questions?** Check the docs or file an issue on GitHub!
