# Getting Started with PCL

Welcome! This guide shows you how to experience the power of PCL (Persona Control Language).

## What Can You Do With PCL?

PCL is a domain-specific language for AI persona management with advanced features:

1. **Define AI Personas** - Create specialized AI agents with custom behaviors
2. **Build Teams** - Combine personas with different merge strategies (debate, chain, parallel)
3. **Create Workflows** - Orchestrate multi-step AI processes
4. **Use Skills** - Modular, reusable instruction blocks
5. **Memory & Context** - Persistent learning across sessions, via `memory { store: disk(...) }`
6. **Provider Abstraction** - the host registers providers and names each a persona can declare: Anthropic, OpenAI, Azure OpenAI, Bedrock, Cohere, DeepSeek, Gemini, Groq, Mistral and Ollama all ship as runtime providers (`src/runtime/providers`), and `pcl run`/`pcl cmd --provider` construct any of them from environment variables — never from arguments

---

## Quick Start Options

### Option 1: Interactive REPL (Recommended for Beginners)

The REPL (Read-Eval-Print Loop) lets you experiment with PCL interactively:

```bash
npm run repl
```

Try these commands in the REPL:

```pcl
// Define a simple persona
persona Helper {
  name: "Friendly Assistant"
  description: "A helpful AI assistant"
  intent: "Be friendly and concise"
}
```

### Option 2: Parse and Validate PCL Files

Check if your PCL syntax is correct:

```bash
npm run parse examples/personas/simple-assistant.pcl
```

Validate semantics and types:

```bash
npm run check examples/personas/simple-assistant.pcl
```

### Option 3: Generate Code from PCL

Compile PCL to different targets. `npm run gen` forwards its arguments to `pcl
gen` through `npm run`, so any flag after the file needs `--` or npm parses it
as its own option and tries to run `gen` with a positional `prompt`/`typescript`/`json`
argument, which `pcl gen` (one file, one `--target`) refuses:

```bash
# Generate system prompt
npm run gen examples/personas/simple-assistant.pcl -- --target prompt

# Generate TypeScript code
npm run gen examples/personas/simple-assistant.pcl -- --target typescript

# Generate JSON config
npm run gen examples/personas/simple-assistant.pcl -- --target json
```

Redirecting `npm run gen ... > file` captures npm's own `> @pcl/sdk@... gen`
header lines along with the generated code, which makes the `typescript`
target invalid as a module. Use `npm run --silent gen ... -- --target
typescript > file.ts`, or write directly to a file with `-o`:

```bash
npm run gen examples/personas/simple-assistant.pcl -- --target typescript -o my-assistant.ts
```

### Option 4: Use the HTTP Server (Production-Ready)

Start the PCL HTTP server to use personas via REST API:

```bash
# Start the registry server (binds 127.0.0.1:3000; set JWT_SECRET, or NODE_ENV=development to relax that)
pcl serve http

# Or specify a custom port
pcl serve http --port 8080
```

`pcl` is only on your `PATH` if you installed the package globally or ran
`npm link` in this clone. In a fresh clone, run the same command through npm
or tsx instead:

```bash
npm run build && npm run start -- serve http
# or, without building:
npx tsx src/cli/index.ts serve http
```

Then make requests (stores are in memory: users, artifacts and versions vanish when the server stops):

```bash
# Published artifacts are readable anonymously
curl http://localhost:3000/api/v1/artifacts

# Interactive API documentation: http://localhost:3000/docs
```

### Option 5: Use the Node.js SDK

Import PCL directly in your TypeScript/JavaScript projects. The runtime is
loaded explicitly — `parse` the source, `load` the program, `activate` the
persona you want, then `send` it a message (`src/runtime/index.ts`):

```typescript
import { parse } from '@pcl/sdk/parser';
import { createRuntime, AnthropicProvider } from '@pcl/sdk';
import { readFileSync } from 'node:fs';

const source = readFileSync('examples/personas/simple-assistant.pcl', 'utf-8');
const parsed = parse(source);
if (!parsed.ok) throw new Error('parse failed');

// The persona declares `provider: "claude"`: that name is a registry key the
// host resolves, not a hardcoded vendor — register whatever provider answers
// to it. A runtime with nothing registered for a declared provider name
// refuses to load the persona (WorkflowConfigurationError), rather than
// answering with placeholder text.
const runtime = createRuntime({
  providers: new Map([
    [
      'claude',
      new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! }),
    ],
  ]),
});

runtime.load(parsed.value.program);
const activated = runtime.activate('SimpleAssistant');
if (!activated.ok) throw activated.error;

const response = await runtime.send('SimpleAssistant', 'Hello!');
if (!response.ok) throw response.error;
console.log(response.value.content);
```

---

## Try the Memory and Context Primitives

PCL's memory, prioritization, deduplication, threading and knowledge-sharing
primitives, composed directly (ADR-020 D7, D8) — the same way the runtime
composes them. Try this demo:

```bash
npx tsx examples/memory-demo.ts
```

This demonstrates:

- **Long-term memory** (`MemoryStorage`) with importance tracking
- **Context prioritization** (`ContextPrioritizer`) and **semantic
  deduplication** (`SemanticDeduplicator`) to avoid redundancy
- **Knowledge sharing** (`KnowledgeSharing`) between personas, over topics
  each one declares
- **Conversation threading** (`ThreadManager`) for multi-turn optimization

---

## Example: Create Your First Persona

### Step 1: Create a PCL file

Create `my-assistant.pcl`:

```pcl
persona MyAssistant {
  name: "My Custom Assistant"
  description: "A personalized AI helper"

  // A model class: the host maps it to a provider and a model with
  // createRuntime({ tierModels }). Write `model: "..."` instead to pin a
  // model id directly — the two are exclusive (E_SEMANTIC_162, ADR-048):
  // `tier` lets the host choose the model, `model` names it.
  tier: balanced

  intent: """
    You are a helpful assistant with these qualities:
    - Always be polite and professional
    - Provide clear, concise answers
    - Use examples when helpful
    - Admit when you don't know something
  """

  temperature: 0.7
  max_tokens: 2000
}
```

### Step 2: Validate it

```bash
npm run check my-assistant.pcl
```

### Step 3: Generate code

```bash
npm run --silent gen my-assistant.pcl -- --target typescript -o my-assistant.ts
```

### Step 4: Use it

The generated module exports a config object, a `<Name>Persona` class and a
`create<Name>(provider)` factory — never a generic `PersonaInstance`. The
class is constructed with the provider itself (an `AIProvider`, e.g. an
`AnthropicProvider`), not a config object, and `process()` takes and returns a
plain string:

```typescript
import { createMyAssistant } from './my-assistant.ts';
import { AnthropicProvider } from '@pcl/sdk';

const assistant = createMyAssistant(
  new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! })
);
assistant.activate();

const content = await assistant.process('What is TypeScript?');
console.log(content);
```

---

## Example: Build a Team

Create `code-review-team.pcl`:

```pcl
persona SecurityExpert {
  name: "Security Reviewer"
  intent: "Review code for security vulnerabilities"
}

persona PerformanceExpert {
  name: "Performance Reviewer"
  intent: "Analyze code for performance issues"
}

persona StyleExpert {
  name: "Style Reviewer"
  intent: "Check code style and best practices"
}

// Two rounds of debate, ending early once 70% of the team give the same answer.
team CodeReviewTeam {
  members: [SecurityExpert, PerformanceExpert, StyleExpert]
  merge: debate(rounds: 2, consensus: 0.7)
}
```

A team is made of its clauses — `members`, `primary`, `merge`, `quorum`,
`conflict`, `delegate { }`, `weights { }`, `topic`, `timeout`, `retry`, its
hooks and its `risk` — and has no properties: `rounds: 2` or
`consensus_threshold: 0.7` written as properties are refused
(`E_SEMANTIC_139`), naming the clause that does what was meant — `merge:
debate(rounds: 2, consensus: 0.7)` for both.

Activate and send to the team the same way as a persona, through the runtime —
there is no standalone `TeamInstance({...})` constructor to call; `TeamInstance`
takes its members and config positionally and is built by `Runtime.load`:

```typescript
import { parse } from '@pcl/sdk/parser';
import { createRuntime, AnthropicProvider } from '@pcl/sdk';
import { readFileSync } from 'node:fs';

const source = readFileSync('code-review-team.pcl', 'utf-8');
const parsed = parse(source);
if (!parsed.ok) throw new Error('parse failed');

const runtime = createRuntime({
  providers: new Map([
    [
      'claude',
      new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! }),
    ],
  ]),
});
runtime.load(parsed.value.program);

const activated = runtime.activateTeam('CodeReviewTeam');
if (!activated.ok) throw activated.error;

const review = await runtime.sendToTeam(
  'CodeReviewTeam',
  'Review this code: function foo() { eval(userInput); }'
);
if (!review.ok) throw review.error;
console.log(review.value.content);
// With merge: debate and no round reaching consensus, the content lists every
// member's answer for the round, each under its own heading — never a single
// "combined insights" sentence. Consensus is reached only when enough members
// converge on matching text; the reward for reaching it is one shared answer
// with every member's agreement recorded, not a longer summary.
```

---

## Advanced: Try Different Merge Strategies

PCL supports twelve merge modes for teams, and `custom(Name)` for one your
project implements — see [Merge modes](../docs/reference/LANGUAGE.md#merge-modes).
Seven of them, as syntax fragments: each needs a `persona` declared for every
named member before it parses and checks on its own — `code-review-team.pcl`
above is a complete, compiling example to copy from.

### 1. **Primary** (Use the primary member's response)

```pcl
team SimpleTeam {
  members: [Expert1, Expert2]
  primary: Expert1
  merge: primary
}
```

### 2. **Consensus** (Every answer, under a consensus header)

```pcl
team ConsensusTeam {
  members: [Expert1, Expert2, Expert3]
  merge: consensus
}
```

### 3. **Majority** (Highest confidence; `conflict:` breaks a tie)

```pcl
team VotingTeam {
  members: [Judge1, Judge2, Judge3, Judge4, Judge5]
  merge: majority
}
```

### 4. **Append** (Every answer, each labelled with its member)

```pcl
team BrainstormTeam {
  members: [Creative1, Creative2, Creative3]
  merge: append
}
```

### 5. **Debate** (Iterative refinement)

```pcl
team DebateTeam {
  members: [Optimist, Pessimist, Realist]
  merge: debate(rounds: 3)
  topic: "should we ship on Friday?"
}
```

### 6. **Chain** (Sequential processing)

```pcl
team PipelineTeam {
  members: [Researcher, Analyst, Writer]
  merge: chain
}
```

### 7. **Weighted** (Highest weight × confidence)

```pcl
team ExpertTeam {
  members: [Senior, Junior]
  merge: weighted
  weights { Senior: 0.8  Junior: 0.2 }
}
```

---

## Next Steps

1. **Explore Examples**: Check out `examples/` directory for more PCL files
2. **Read Documentation**: See `docs/` for detailed guides
3. **Try the Standard Library**: Explore `stdlib/` for pre-built personas
4. **Build Your Own**: Create custom personas for your use case

---

## Key Features to Explore

### Memory System

`memory { store: disk("./path") }` on a persona persists the runtime's memory
primitives (`MemoryStorage` and friends, see above) to disk between runs.
There is no separate `MemoryManager` class — compose the primitives directly,
as `examples/memory-demo.ts` does:

```typescript
import {
  MemoryStorage,
  ContextPrioritizer,
  SemanticDeduplicator,
} from '@pcl/sdk';

const memory = new MemoryStorage();
const prioritizer = new ContextPrioritizer();
const deduplicator = new SemanticDeduplicator(0.7);

// Store long-term memories
memory.store({
  personaId: 'assistant',
  type: 'preference',
  content: 'User prefers TypeScript over JavaScript',
  importance: 0.9,
  tags: ['preference', 'language'],
});

const memories = memory.retrieve({
  personaId: 'assistant',
  sortBy: 'importance',
  sortOrder: 'desc',
});
```

See `examples/memory-demo.ts` for the full composition, including
`KnowledgeSharing` and `ThreadManager`.

### Provider Abstraction

`ProviderRegistry` (`@pcl/sdk`, re-exported from `src/runtime/providers`) only
returns a provider that was `register()`-ed on it — a fresh registry's `.get`
returns `undefined` rather than constructing one on demand. `register()`
takes no name of its own: it keys the provider by its fixed `.name`
(`'anthropic'`, `'openai'`, …, never an arbitrary string you choose — that
freedom exists on `createRuntime({ providers })`'s map, not here):

```typescript
import { ProviderRegistry, AnthropicProvider, OpenAIProvider } from '@pcl/sdk';

const registry = new ProviderRegistry();
registry.register(
  new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! })
);
registry.register(new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! }));

const claudeProvider = registry.get('claude'); // undefined: no provider's .name is "claude"
const anthropicProvider = registry.get('anthropic'); // the one just registered
```

Fallback chains are built from the registry itself — there is no standalone
exported `fallbackChain` option or `createFallbackChain`/`buildFallbackChain`
function at the package root:

```typescript
const chain = registry.createSequentialFallback('anthropic', 'openai');
// or, with more control:
const builder = registry
  .createFallbackChain()
  .withProviders('anthropic', 'openai');
const built = registry.buildFallbackChain(builder);
```

### Health Monitoring & Rate Limiting

Health and rate-limit data exist only for a provider that was `register()`-ed
on the same `ProviderRegistry` instance; `getHealthMonitor` on an unregistered
name returns `undefined`, and the circuit state is read with
`getCircuitState()` (or from `.getStats().circuitState`) — there is no
`.getState()` method:

```typescript
registry.register(
  new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! })
);

const health = registry.getHealthMonitor('anthropic');
console.log(health?.getCircuitState()); // 'closed', 'open', or 'half-open'

const limiter = registry.getRateLimiter('anthropic');
console.log(limiter?.getStats());
```

### Cost Tracking

`CostTrackerRegistry.get(name)` on a fresh registry also returns `undefined`
until a tracker is registered or created for that name:

```typescript
import { CostTrackerRegistry } from '@pcl/sdk';

const costTracker = new CostTrackerRegistry();
const tracker = costTracker.register('claude'); // or getOrCreate('claude')

console.log(tracker.getTotalCost());
console.log(tracker.getStats());
```

---

## Troubleshooting

### "Module not found" errors

Make sure you've built the project:

```bash
npm run build
```

### "Provider not configured" / "which the host has not registered" errors

Set your API keys in environment variables:

```bash
export ANTHROPIC_API_KEY="your-key"
export OPENAI_API_KEY="your-key"
export GOOGLE_API_KEY="your-key"
```

and, from the command line, either let `pcl run`/`pcl cmd` pick a provider
type with `--provider <type>` (one of `anthropic`, `openai`, `gemini`,
`mistral`, `deepseek`, `groq`, `cohere`, `azure`, `bedrock` or `ollama`), or
satisfy a persona's own declared name (`provider: "claude"`) with
`--provider-name claude=anthropic` (CLI) or `.provider claude anthropic`
(REPL) — an API key alone does not satisfy a name a persona declares.

### TypeScript errors

Run type checking:

```bash
npm run typecheck
```

### Need help?

- Check the docs: `docs/`
- Run tests: `npm test`
- File an issue: GitHub Issues

---

## Quick Reference Card

| Command                              | Purpose                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `npm run repl`                       | Interactive REPL                                                                                                            |
| `npm run parse <file>`               | Parse PCL file                                                                                                              |
| `npm run check <file>`               | Validate PCL file                                                                                                           |
| `npm run gen <file> -- --target <t>` | Generate code                                                                                                               |
| `npm run build`                      | Build the project                                                                                                           |
| `npm test`                           | Run tests                                                                                                                   |
| `npm run dev`                        | Watch mode (not a REPL — prints the CLI help, then stays running and restarts on file changes; it does not exit on its own) |

---

**Ready to experience the power of PCL? Start with the REPL!**

```bash
npm run repl
```

Have fun! 🚀
