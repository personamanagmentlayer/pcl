# Providers

A PCL file never calls a model. It says **which kind of provider** a persona
runs on — a tier, a provider key, or several providers in a `providers { }`
block — and the host that loads the file (the `pcl` command line, or your
application) supplies the client, its credentials and its endpoint. The runtime
then sends the compiled prompt to that client and governs the call: token
budget, contract, tool policy, audit.

This page covers the three places a provider is chosen — the file, the command
line, and the TypeScript API — and the provider classes PCL ships.

Satellites: the [quick reference](./quick-reference.md) (one table per
question), [troubleshooting](./troubleshooting.md) (each refusal and what fixes
it), and the [migration guide](./migration.md) (the deprecated
`@pcl/sdk/providers` layer, and the breaking changes to provider behaviour).

> Nothing on this page was exercised against a live vendor API: the host it was
> verified on has no network route to any provider. Request shapes follow each
> vendor SDK's types; CLI behaviour and refusals were run (2026-12-20).

---

## The ten provider types

PCL ships one client per type below, in `src/runtime/providers/` (ADR-051).
Each is an `AIProvider`, exported from the `@pcl/sdk` root, and each is a value
of `pcl run --provider <type>`.

| `--provider` | Class                 | Required environment                                                       | Optional                   | Images    |
| ------------ | --------------------- | -------------------------------------------------------------------------- | -------------------------- | --------- |
| `anthropic`  | `AnthropicProvider`   | `ANTHROPIC_API_KEY`                                                        | —                          | yes       |
| `openai`     | `OpenAIProvider`      | `OPENAI_API_KEY`                                                           | —                          | yes       |
| `gemini`     | `GeminiProvider`      | `GOOGLE_API_KEY` (not `GEMINI_API_KEY`)                                    | —                          | yes       |
| `mistral`    | `MistralProvider`     | `MISTRAL_API_KEY`                                                          | —                          | no        |
| `deepseek`   | `DeepSeekProvider`    | `DEEPSEEK_API_KEY`                                                         | —                          | no        |
| `groq`       | `GroqProvider`        | `GROQ_API_KEY`                                                             | —                          | no        |
| `cohere`     | `CohereProvider`      | `COHERE_API_KEY`                                                           | —                          | no        |
| `azure`      | `AzureOpenAIProvider` | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE`, `AZURE_OPENAI_DEPLOYMENT` | `AZURE_OPENAI_API_VERSION` | yes       |
| `bedrock`    | `BedrockProvider`     | `AWS_REGION`                                                               | —                          | yes       |
| `ollama`     | `OllamaProvider`      | —                                                                          | `OLLAMA_BASE_URL`          | per model |

The environment column is `PROVIDER_ENVIRONMENT` in `src/cli/commands/run.ts`.
Values are trimmed, and none is ever echoed in a refusal. Credentials are read
from the environment only — there is no key flag, because arguments end up in
shell history and process listings.

An eleventh class, `MockProvider`, is a library test double: it is not a
`--provider` value. For deterministic tests, prefer `ScriptedProvider` (below).

---

## Choosing a provider in a `.pcl` file

A file names a provider by **role**, never by credential or URL. Four
spellings exist, and a persona uses one mechanism:

| You write                        | It means                                                   | Who resolves it                                      |
| -------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| nothing                          | run on the host's default provider                         | `--provider`, or `runtime.setDefaultProvider()`      |
| `tier: fast \| balanced \| deep` | a model **class**; the file stays portable between hosts   | the host's tier mapping (`--tier`, `tierModels`)     |
| `provider: anthropic`            | one source, by the key the host registered it under        | `--provider-name`, or `createRuntime({ providers })` |
| `providers { a, b … }`           | several sources: a fallback chain, a route, or an ensemble | the same registered keys                             |

```pcl
persona Formatter {
  intent: "Format summaries"
  tier: fast
}

persona Assistant {
  intent: "Answer support questions"
  provider: anthropic
  model: "claude-sonnet-4-5"
}

persona Auditor {
  intent: "Review a diff"
  providers { anthropic, openai  retries: 2 }
}
```

The rules, each a compile-time diagnostic: `provider:` and `providers { }`
together is `E_SEMANTIC_056` (one spelling per arity, ADR-023); `tier:` with
either is `E_SEMANTIC_046`; `tier:` with `model:` is `E_SEMANTIC_162`. A key the
host did not register fails **at load**, by name, listing the keys it knows.

A `providers { }` block carries one of three mechanisms (ADR-011), decided by
the key present:

| Mechanism      | Declared by | Model calls per send               |
| -------------- | ----------- | ---------------------------------- |
| Fallback chain | neither key | 1, up to sources × (`retries` + 1) |
| Routing        | `route:`    | 1                                  |
| Ensemble       | `fuse:`     | N, or N + 1 with a `judge(...)`    |

The full specification — `order`, `route` rules and the host's
`providerMetrics`, `weighted_vote` and `judge`, `quorum`, inheritance, the
token-budget arithmetic — is in the language reference:
[Choosing the provider](../reference/LANGUAGE.md#choosing-the-provider),
[Persona tiers](../reference/LANGUAGE.md#persona-tiers-and-prompt-caching),
[Several providers for one persona](../reference/LANGUAGE.md#several-providers-for-one-persona)
and [Which provider, and which model](../reference/LANGUAGE.md#which-provider-and-which-model).

> **`order: fastest` and `order: health_based` in a file.** Declaring either
> is what starts the probing: the runtime registers one health monitor per
> source the chain names, the first time the persona resolves it, and
> reuses it after. `fastest` orders by the latency its last probe measured;
> `health_based` orders by its status (healthy, then degraded or unknown,
> then unhealthy). A source neither strategy ever reads is never probed — a
> `sequential` or `priority` chain pays nothing for this. The probe itself
> is one minimal generation request on a schedule (every 5 minutes by
> default), and is billed on the host's cost registry when one is
> configured, under the persona name `(health monitor)` rather than any
> real persona's — several personas may share a chain over the same
> provider, and the monitor is one instance, not one per persona.

---

## From the command line

`pcl run`, `pcl cmd`, `pcl repl`, `pcl serve mcp` and `pcl serve http` share
the provider options:

```bash
# The default provider: detected from ANTHROPIC_API_KEY, then OPENAI_API_KEY
pcl run app.pcl --input "Summarise this"

# Any other type is named; it reads its own environment variables
pcl run app.pcl --input "Summarise this" --provider gemini

# Pin the default provider's model, and map tiers to models
pcl run app.pcl --input "Summarise this" --model claude-sonnet-4-5 --tier fast=claude-haiku-4-5

# Register the key a file's provider: or providers { } names
pcl run app.pcl --input "Summarise this" --provider-name anthropic=anthropic
```

- **Detection.** Without `--provider`, only `anthropic` and `openai` are ever
  detected, in that order, from whichever key is set. Every other type must be
  named.
- **`--provider` sets the default provider only.** It does not register a key:
  a file declaring `provider: anthropic` is refused at load until
  `--provider-name anthropic=anthropic` registers that key, even when
  `--provider anthropic` is given.
- **`--tier <tier>=<model>`** maps a tier to a model on the default provider.
  A persona whose tier is not mapped refuses its first call, naming the tier.

What the refusals say, run on 2026-12-20:

```text
$ pcl run app.pcl --input hi            # no key in the environment
Error: No AI provider configured: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one of anthropic, openai, gemini, mistral, deepseek, groq, cohere, azure, bedrock or ollama with --provider (credentials are never read from arguments)

$ pcl run app.pcl --input hi --provider gemini   # GOOGLE_API_KEY unset
Error: Provider "gemini" requires the GOOGLE_API_KEY environment variable
```

---

## From TypeScript

A host wires providers into the runtime in four places:

```typescript
import { AnthropicProvider, OpenAIProvider, createRuntime } from '@pcl/sdk';

const anthropic = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY!,
});
const openai = new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY! });

const runtime = createRuntime({
  // the keys `provider:` and `providers { }` name
  providers: new Map([
    ['anthropic', anthropic],
    ['openai', openai],
  ]),
  // what `tier:` resolves to — a model, optionally on its own provider
  tierModels: { fast: { model: 'claude-haiku-4-5', provider: anthropic } },
  // the numbers a `route:` rule reads (host-declared, never measured by PCL)
  providerMetrics: new Map([
    ['anthropic', { costPer1M: 75, qualityRank: 1, latencyMs: 900 }],
    ['openai', { costPer1M: 10, qualityRank: 3, latencyMs: 400 }],
  ]),
});

runtime.setDefaultProvider(anthropic); // a persona that names nothing
runtime.setPersonaProvider('Formatter', openai); // one persona, explicitly
```

A persona left with no provider at all **refuses** its call
(`WorkflowConfigurationError`, `NO_PROVIDER`); it never answers a placeholder.
The resolution order — explicit per-persona provider, then a `providers { }`
block, then the tier's binding, then the default — and the model-ownership
check that runs before each request are described in
[Which provider, and which model](../reference/LANGUAGE.md#which-provider-and-which-model).

### Constructing each provider

Every constructor takes its configuration directly; `defaultModel` is optional
everywhere and falls back to a default built into the class.

| Class                 | Configuration                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `AnthropicProvider`   | `apiKey`, `defaultModel?`, `baseURL?`, `maxRetries?`                                                               |
| `OpenAIProvider`      | `apiKey`, `defaultModel?`, `baseURL?`, `organization?`, `maxRetries?`, `logprobs?`                                 |
| `GeminiProvider`      | `apiKey`, `defaultModel?`, `baseUrl?`                                                                              |
| `MistralProvider`     | `apiKey`, `defaultModel?`, `baseUrl?`                                                                              |
| `DeepSeekProvider`    | `apiKey`, `defaultModel?`, `baseUrl?`, `logprobs?`                                                                 |
| `GroqProvider`        | `apiKey`, `defaultModel?`, `baseUrl?`                                                                              |
| `CohereProvider`      | `apiKey`, `defaultModel?`, `baseUrl?`, `fetch?`, `logprobs?`                                                       |
| `AzureOpenAIProvider` | `apiKey`, `resourceName`, `deployment`, `apiVersion?` (default `2024-02-15-preview`), `defaultModel?`, `logprobs?` |
| `BedrockProvider`     | `region`, `accessKeyId?`, `secretAccessKey?`, `defaultModel?`                                                      |
| `OllamaProvider`      | `host?`, `defaultModel?`, `timeout?`                                                                               |

Per-provider notes, each verified in the class named:

- **Mistral, DeepSeek, Groq, Azure** speak the OpenAI-compatible wire format
  (they extend `OpenAICompatibleProvider`). **Cohere** calls Cohere's v2 API
  directly (`src/runtime/providers/cohere.ts`).
- **Azure**: `resourceName` is the `<name>` of `<name>.openai.azure.com`, not
  the URL. A request's `model` field is read as a **deployment** name.
- **Bedrock**: only the region is required. Credentials, when not passed, come
  from the AWS SDK's own default chain (`AWS_ACCESS_KEY_ID` /
  `AWS_SECRET_ACCESS_KEY`, a profile, SSO or an instance role). The stock
  `BedrockRuntimeClient` also honours `AWS_ENDPOINT_URL` (or
  `AWS_ENDPOINT_URL_BEDROCK_RUNTIME`) — the SDK's resolution, not PCL code.
- **Ollama** runs locally and has no API cost. It adds `listModels()`,
  `pullModel(name)` and `isServerRunning()`.
- **Mistral** is a European vendor; its data-protection terms are the
  vendor's, and PCL verifies none of them. The same holds for any SLA or data
  residency a vendor advertises.

Model catalogues change faster than this page could follow, and PCL pins no
model list: use each vendor's own documentation for model ids. `model:` in a
file checks the **form** of an id; the provider's model namespace is checked
at the request.

### Images

`AnthropicProvider`, `OpenAIProvider`, `GeminiProvider`,
`AzureOpenAIProvider`, `BedrockProvider` and `OllamaProvider` declare
`vision: true`; the other four, `MockProvider` and the deprecated layer's
adapter declare `vision: false` and **refuse** a request carrying images — the
runtime refuses it first, before anything is spent. On Ollama, images are sent
only to a model whose `show` lists the `vision` capability.

An image is inline bytes — `{ mediaType: 'image/png' | 'image/jpeg' |
'image/webp', data: <base64> }` — never a URL. It is validated from its header
within `IMAGE_LIMITS` (20 images, 5 MiB and 8000 px per edge each) and counted
by the token budget. Through a persona:

```typescript
await runtime.send(
  'Analyst',
  'What does this diagram show?',
  {},
  {
    images: [
      {
        mediaType: 'image/png',
        data: readFileSync('diagram.png').toString('base64'),
      },
    ],
  }
);
```

The send emits a `persona:images` event carrying the images' digests, never
the images.

---

## Calling a provider directly

Every provider can be called without a runtime. **Nothing PCL governs applies
to such a call** — no persona, contract, token budget, tool policy or audit
entry. It is the right level for a host that writes its own glue; to run a
persona, go through the runtime as above.

```typescript
import { GeminiProvider } from '@pcl/sdk';

const gemini = new GeminiProvider({ apiKey: process.env.GOOGLE_API_KEY! });

const response = await gemini.generateResponse({
  systemPrompt: 'You are a concise assistant.',
  prompt: 'Explain quantum computing in two sentences',
  temperature: 0.3,
  maxTokens: 200,
});
console.log(response.content, response.usage.totalTokens);

for await (const chunk of gemini.streamResponse({ prompt: 'Count to five' })) {
  process.stdout.write(chunk.content);
  if (chunk.done) console.log('\nfinished:', chunk.finishReason);
}
```

`GenerationRequest` also takes `history`, `tools`, `stopSequences`, `model`,
`topP`, `frequencyPenalty`, `presencePenalty` and `images`.

**`history`** takes full `Message` objects (`src/runtime/index.ts`): `id`,
`from`, `to`, `content`, `metadata` and `timestamp` are all required. `from` is
the **sender**, not a role: `historyRole()`
(`src/runtime/providers/request-helpers.ts`) replays a message as an
`assistant` turn only when its `from` equals `request.metadata.persona`;
anything else is a `user` turn.

```typescript
const now = new Date();
await gemini.generateResponse({
  metadata: { persona: 'assistant' },
  history: [
    {
      id: 'm1',
      from: 'user',
      to: 'assistant',
      content: 'How do I sort in Python?',
      metadata: {},
      timestamp: now,
    },
    {
      id: 'm2',
      from: 'assistant',
      to: null,
      content: 'Use sorted().',
      metadata: {},
      timestamp: now,
    },
  ],
  prompt: 'And in descending order?',
});
```

**`tools`** are offered to the model and come back as `response.toolCalls`
(`name`, `arguments`); executing them is the caller's job. Inside a runtime,
tools are a persona's declared capabilities, validated and bounded by PCL —
see [Declared capabilities](../reference/LANGUAGE.md#declared-capabilities).

---

## `ProviderRegistry`: health, fallback, rate limits and cost

`ProviderRegistry` (exported from `@pcl/sdk`, with a shared instance
`providers`) wraps providers you call directly. The runtime does not use it: a
persona's fallback, routing and budget come from the file and from
`createRuntime`.

```typescript
import { ProviderRegistry, GeminiProvider, DeepSeekProvider } from '@pcl/sdk';

const registry = new ProviderRegistry();
registry.register(new GeminiProvider({ apiKey: process.env.GOOGLE_API_KEY! }), {
  // a sliding window: maxRequests and maxTokens per windowMs
  rateLimiter: { maxRequests: 60, maxTokens: 100_000, windowMs: 60_000 },
});
registry.register(
  new DeepSeekProvider({ apiKey: process.env.DEEPSEEK_API_KEY! })
);
```

**Rate limiting.** The accepted keys are `maxRequests`, `windowMs` (default
60 000), `maxTokens`, `queueRequests` (default `true`) and `maxQueueSize`
(default 100, `0` = unlimited). A spelling from another library
(`requestsPerMinute`, `tokensPerMinute`, `enableQueuing`, `maxQueue`, …) is
refused with the key to use instead (`src/runtime/providers/rate-limiter.ts`).
`getRateLimitStats(name)` returns `requestsInWindow`, `maxRequests`,
`tokensUsed`, `maxTokens`, `queueSize` and `utilizationPercent`;
`resetRateLimiter(name)` and `getAllRateLimitStats()` complete it.

**Health monitoring.** `startHealthMonitoring(intervalMs?)` sends a real,
**billed** one-token generation to each registered provider every interval
(default 5 minutes); `stopHealthMonitoring()` ends it.
`getHealthStatus()` maps each provider to `status` (`healthy`, `degraded`,
`unhealthy`, or `unknown` before the first probe), `timestamp`, `latency?` and
`error?`. Circuit-breaker detail (`failureCount`, `successCount`,
`circuitState`, `lastCheck`) is on `getHealthMonitor(name)?.getStats()`.
`isProviderHealthy(name)` and `getAvailableProviders()` read the same data.

**Fallback chains.**

```typescript
const chain = registry.createSequentialFallback('gemini', 'deepseek');
const result = await chain.generateResponse({ prompt: 'Explain DNS' });
console.log(
  result.result.content,
  result.provider,
  result.attemptCount,
  result.errors
);

// health_based or fastest ordering, with a timeout per provider and retries
const custom = registry
  .createFallbackChain()
  .withProviders('gemini', 'deepseek')
  .withStrategy('health_based') // 'sequential' | 'fastest' | 'health_based'
  .withTimeout(30_000)
  .withMaxRetries(2) // 0–10
  .withSkipUnhealthy(true)
  .build(registry.providers, registry.healthMonitors);
```

`createHealthBasedFallback(...)` is the shortcut for the health_based order.
Declaration order is the final tiebreak of every order, and a provider with no
latency measurement ranks last under `fastest`.

**Cost tracking.** `generateWithTracking(name, request)` calls the provider
and records the usage. `getProviderCost(name)`, `getCostStats()` (with
`global.totalCost`, `totalTokens`, `byProvider`, `byModel`),
`getCostTracker(name)` (`exportCSV()`, `exportJSON()`) and
`resetCostTracking()` read it back. Usage is priced against
`KNOWN_MODEL_PRICING` (`src/runtime/providers/cost-tracker.ts`), a frozen
list, or against prices you set on a `CostCalculator`; a model neither covers
is counted as unpriced, never priced at zero. A provider that reports no usage
is charged its reserved worst case and counted in `unmeteredRequestCount`.
Prices on this list are not kept current with the vendors: set your own when
a figure matters — see [troubleshooting](./troubleshooting.md#cost-figures-look-wrong).

---

## Providers for tests

- **`ScriptedProvider`** (`@pcl/sdk/eval`) answers from a script, per persona
  and per call rank, and fails loudly on an unscripted call. It is what
  `pcl eval` runs on: same responses on every run, no network, no cost.
- **`MockProvider`** (`@pcl/sdk`) returns `responses` in sequence, with an
  optional `delay`, simulated errors (`simulateErrors`, `errorRate`) and
  streaming (`enableStreaming`, `chunkSize`).

```typescript
import { ScriptedProvider } from '@pcl/sdk/eval';

runtime.setDefaultProvider(
  new ScriptedProvider({
    script: {
      Assistant: [{ content: 'Restart the router, then call us back.' }],
    },
  })
);
```

---

## The deprecated `@pcl/sdk/providers` layer

`@pcl/sdk/providers` exports an older provider layer (a `Provider` interface,
`BaseProvider`, `getProvider()`), kept for hosts that still hold one until a
major version removes it. Every PCL run and every `providers { }` block is
built on the `AIProvider` layer this page describes. The class-by-class
replacement and the request-shape changes are in the
[migration guide](./migration.md#from-the-deprecated-pclsdkproviders-layer).
