# Provider Troubleshooting

Two kinds of failure reach you. **Refusals PCL makes itself** come before any
request leaves the process: each names its cause, and the fix is on your side
of the configuration. **Failures at the vendor** — network, credentials, quota —
come back from the provider's API.

The guide to the provider surface is [README.md](./README.md); the one-page
tables are in [quick-reference.md](./quick-reference.md).

---

## Refusals PCL makes

### `No AI provider configured`

```text
Error: No AI provider configured: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one of anthropic, openai, gemini, mistral, deepseek, groq, cohere, azure, bedrock or ollama with --provider (credentials are never read from arguments)
```

The command line detects only `anthropic` and `openai` from their keys. Set one
of the two, or name the type with `--provider <type>` and set its variables
(table in the [quick reference](./quick-reference.md#the-ten-types)). Exit
code `2`.

### `Provider "<type>" requires the … environment variable`

```text
Error: Provider "gemini" requires the GOOGLE_API_KEY environment variable
```

The type is known and a required variable is unset or blank. Gemini reads
`GOOGLE_API_KEY`, not `GEMINI_API_KEY`; Azure needs three variables; Bedrock
needs only `AWS_REGION`. Values are trimmed before use, and never echoed.

### `Persona "X" declares provider "Y", which the host has not registered`

```text
Error: Persona "Assistant" declares provider "anthropic", which the host has not registered. No provider is registered: pass them as createRuntime({ providers: new Map([["anthropic", provider]]) }).
```

The file says `provider: anthropic` (or names `anthropic` in a
`providers { }` block), and no provider is registered under that **key**.
`--provider` does not register keys — it sets the default provider only. On
the command line, register the key:

```bash
pcl run app.pcl --input "hello" --provider-name anthropic=anthropic
```

In TypeScript, pass it in `createRuntime({ providers: new Map([['anthropic', client]]) })`.
The refusal happens at load, so nothing has run. (The message names the
library call even under the CLI; `--provider-name` is the CLI's way to make
it.)

### `Persona "X" has no AI provider configured`

```text
Persona "Assistant" has no AI provider configured: the call is refused rather than answered with a placeholder. Attach one with createRuntime({ providers }), runtime.setDefaultProvider() or runtime.setPersonaProvider(), or pass it as the fourth argument of createPersona()
```

A library host loaded a persona and never gave it a provider. The runtime
refuses (`WorkflowConfigurationError`, `NO_PROVIDER`) instead of inventing an
answer. In tests, attach a `ScriptedProvider` (`@pcl/sdk/eval`).

### `declares tier '…' but the host did not map it`

```text
Persona 'Formatter' declares tier 'fast' but the host did not map it: createRuntime({ tierModels: { fast: { model: '<model id>' } } })
```

The persona declares `tier:` and no model is mapped for it. On the command
line, pass `--tier fast=<model>`; in TypeScript, `createRuntime({ tierModels })`.

### `Provider "…" was asked for model "…", which is not one of its own`

`ModelNotOwnedError`: the model id the persona resolved to belongs to another
vendor's namespace — typically a `tierModels` entry with a model and no
provider, paired with a default provider of a different vendor, or a
`model:` pinned on a persona whose `providers { }` block crosses vendors. Give
the tier its own provider (`{ model, provider }`), or pin a model the provider
serves. See
[Which provider, and which model](../reference/LANGUAGE.md#which-provider-and-which-model).

### `declares no vision … and the request carries images`

```text
Provider "deepseek" declares no vision (capabilities.vision: false), and the request carries images. They are refused rather than dropped: the model would answer about a picture it never saw. Send them through a provider that declares vision.
```

Images go only to a provider declaring `vision: true` (Anthropic, OpenAI,
Gemini, Azure, Bedrock, Ollama with a vision model).

### `Rate limiter configuration has unknown key(s)`

`ProviderRegistry.register(provider, { rateLimiter })` accepts exactly
`maxRequests`, `windowMs`, `maxTokens`, `queueRequests` and `maxQueueSize`.
A spelling from another library is refused with its replacement —
`requestsPerMinute` → `maxRequests` with `windowMs: 60000`,
`tokensPerMinute` → `maxTokens` with `windowMs: 60000`, `enableQueuing` →
`queueRequests`, `maxQueue` → `maxQueueSize`.

---

## Failures at the vendor

None of the following could be reproduced from the host this page was written
on, which has no network route to any provider: they describe the vendor's
side and the PCL knobs that bear on it.

### Connection errors and timeouts

A connection failure reaches a run as a provider failure, for example:

```text
✗ Workflow "Answer" failed (PROVIDER_INVOCATION): Provider "anthropic" failed for persona "Assistant": fallback chain exhausted — 1 provider(s) failed: anthropic: Anthropic API error: Connection error.
```

- **Proxies.** PCL wires no HTTP proxy agent into any provider and reads no
  `HTTP_PROXY` / `HTTPS_PROXY`. What works is repointing a provider's base URL
  at a gateway that speaks the same API — `baseURL` on `AnthropicProvider` and
  `OpenAIProvider`, `baseUrl` on `GeminiProvider` and the OpenAI-compatible
  providers, `AWS_ENDPOINT_URL` for Bedrock (the AWS SDK's own resolution).
- **Ollama.** The server must be running (`ollama serve`); `OLLAMA_BASE_URL`
  or the `host` option points at it, and `isServerRunning()` checks it.
- **Timeouts.** In a `.pcl` file, a workflow's `timeout:` and `retry:` and a
  `providers { }` block's `retries:` bound the attempts (see
  [Governed execution](../guides/GOVERNED-EXECUTION.md)). For a direct call
  through `ProviderRegistry`, `createFallbackChain().withTimeout(ms)` bounds
  each provider.

### Authentication

- **401 / invalid key**: check the variable the type actually reads (table
  above). The command line trims the value; a library host passing
  `process.env.X!` directly does not.
- **Azure "resource not found"**: `AZURE_OPENAI_RESOURCE` is the `<name>` of
  `<name>.openai.azure.com`, not the URL. **"deployment not found"**:
  `AZURE_OPENAI_DEPLOYMENT` is the deployment's name, not a model name; on
  Azure a request's `model` is also read as a deployment name.
- **Bedrock "access denied" or "model not enabled"**: credentials come from
  the AWS SDK's default chain (check with `aws sts get-caller-identity`), the
  IAM principal needs `bedrock:InvokeModel` and
  `bedrock:InvokeModelWithResponseStream`, model access is granted per model
  in the Bedrock console, and Bedrock model ids are the vendor-prefixed form
  (`anthropic.claude-…-v1:0`). A stale `AWS_ENDPOINT_URL` sends every request
  to the wrong endpoint and can look like a credential error.

### Rate limits (HTTP 429)

In a `.pcl` file, `providers { … retries: N }` retries a source with
exponential backoff and jitter before moving to the next, and a workflow's
`retry:` retries the step; both are bounded at compile time. For direct
calls, register the provider with a `rateLimiter` sized to your vendor tier
and read `getRateLimitStats(name)` (`requestsInWindow`, `tokensUsed`,
`maxTokens`, `queueSize`, `utilizationPercent`). A send that makes several
calls — a chain, an ensemble — reserves capacity for all of them up front.

### Cost figures look wrong

A run's cost is priced against `KNOWN_MODEL_PRICING`
(`src/runtime/providers/cost-tracker.ts`), a frozen list that is not kept in
step with vendor price changes. Check it, then set your own price:

```typescript
import { CostCalculator, CostTracker, KNOWN_MODEL_PRICING } from '@pcl/sdk';

console.log(KNOWN_MODEL_PRICING['gpt-4-turbo']);

const calculator = new CostCalculator();
calculator.setPricing('gpt-4-turbo', {
  modelId: 'gpt-4-turbo',
  provider: 'openai',
  inputCostPer1M: 10.0,
  outputCostPer1M: 30.0,
});
const tracker = new CostTracker(calculator);
```

A model no price covers is counted in `tracker.getStats().unpricedRequestCount`
and `.unpricedModels` (and `pricingKnown: false` on its records), never priced
at zero. A provider that reports no usage is charged its reserved worst case
and counted in `unmeteredRequestCount`.

### `DEBUG=true` prints requests

PCL's own code reads no `DEBUG` variable. The `openai` package that the
`openai`, `azure`, `mistral`, `deepseek` and `groq` providers build on prints
every request and response with `console.log` when `DEBUG` is exactly `true`,
and 4.x offers no option to turn it off:

- the URL, model, parameters and headers, with `authorization` and `api-key`
  replaced by `REDACTED` — the key itself is never printed;
- the response status, headers, id and token usage;
- message contents only if the process raised Node's inspection depth
  (`util.inspect.defaultOptions.depth`); at the default depth they show as
  `[Object]`.

The output stays on the process's console (`pcl serve mcp` sends
`console.log` to stderr, keeping the protocol stream clean). Leave `DEBUG`
unset where prompts are sensitive. To observe a governed run, use the event
stream instead — see [the event system](../guides/EVENT-SYSTEM.md).

### Checking a provider from code

For providers called directly through `ProviderRegistry`:

```typescript
for (const [name, health] of registry.getHealthStatus()) {
  const stats = registry.getHealthMonitor(name)?.getStats();
  console.log(name, health.status, stats?.circuitState, stats?.failureCount);
}
```

Health probes (`startHealthMonitoring`) are real, billed one-token requests.
