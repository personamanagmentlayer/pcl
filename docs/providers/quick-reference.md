# Provider Quick Reference

One page, one table per question. The explanations are in the
[Providers guide](./README.md); each refusal and its fix is in
[troubleshooting](./troubleshooting.md).

## The ten types

| `--provider` | Class (`@pcl/sdk`)    | Required environment                                                       | Optional                   | Images    |
| ------------ | --------------------- | -------------------------------------------------------------------------- | -------------------------- | --------- |
| `anthropic`  | `AnthropicProvider`   | `ANTHROPIC_API_KEY`                                                        | —                          | yes       |
| `openai`     | `OpenAIProvider`      | `OPENAI_API_KEY`                                                           | —                          | yes       |
| `gemini`     | `GeminiProvider`      | `GOOGLE_API_KEY`                                                           | —                          | yes       |
| `mistral`    | `MistralProvider`     | `MISTRAL_API_KEY`                                                          | —                          | no        |
| `deepseek`   | `DeepSeekProvider`    | `DEEPSEEK_API_KEY`                                                         | —                          | no        |
| `groq`       | `GroqProvider`        | `GROQ_API_KEY`                                                             | —                          | no        |
| `cohere`     | `CohereProvider`      | `COHERE_API_KEY`                                                           | —                          | no        |
| `azure`      | `AzureOpenAIProvider` | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE`, `AZURE_OPENAI_DEPLOYMENT` | `AZURE_OPENAI_API_VERSION` | yes       |
| `bedrock`    | `BedrockProvider`     | `AWS_REGION` (credentials: the AWS SDK's default chain)                    | —                          | yes       |
| `ollama`     | `OllamaProvider`      | —                                                                          | `OLLAMA_BASE_URL`          | per model |

Without `--provider`, only `anthropic` then `openai` are detected from their
keys. Credentials are never read from arguments.

## In a `.pcl` file

| Write                                                        | Means                                  | Resolved by                                         |
| ------------------------------------------------------------ | -------------------------------------- | --------------------------------------------------- |
| _(nothing)_                                                  | the host's default provider            | `--provider` / `setDefaultProvider`                 |
| `tier: fast`                                                 | a model class                          | `--tier fast=<model>` / `tierModels`                |
| `provider: anthropic`                                        | one registered key                     | `--provider-name anthropic=anthropic` / `providers` |
| `model: "<id>"`                                              | the model id (form checked at compile) | the provider's model namespace, at the request      |
| `providers { a, b  retries: 2 }`                             | fallback chain                         | registered keys                                     |
| `providers { a, b  route: cost }`                            | one source picked by a rule            | registered keys + `providerMetrics`                 |
| `providers { a: 0.5  b: 0.5  fuse: weighted_vote(yes, no) }` | ensemble decided by code               | registered keys                                     |
| `providers { a  b  fuse: judge(Arbiter) }`                   | ensemble reconciled by a persona       | registered keys                                     |

Refused together: `provider:` + `providers { }` (`E_SEMANTIC_056`), `tier:` +
either (`E_SEMANTIC_046`), `tier:` + `model:` (`E_SEMANTIC_162`). Full rules:
[Several providers for one persona](../reference/LANGUAGE.md#several-providers-for-one-persona).

## On the command line

| Option                          | Effect                                                            |
| ------------------------------- | ----------------------------------------------------------------- |
| `--provider <type>`             | the default provider; does **not** register a key a file names    |
| `--provider-name <name>=<type>` | registers `<name>` for `provider:` / `providers { }` (repeatable) |
| `--model <model>`               | the default provider's model                                      |
| `--tier <tier>=<model>`         | maps a tier to a model on the default provider (repeatable)       |

Accepted by `pcl run`, `pcl cmd`, `pcl repl`, `pcl serve mcp` and
`pcl serve http` — see [COMMANDS.md](../reference/COMMANDS.md).

## In TypeScript

| Call                                                            | Wires                           |
| --------------------------------------------------------------- | ------------------------------- |
| `createRuntime({ providers: new Map([[key, p]]) })`             | keys a file names               |
| `createRuntime({ tierModels: { fast: { model, provider? } } })` | tiers                           |
| `createRuntime({ providerMetrics })`                            | the numbers a `route:` reads    |
| `runtime.setDefaultProvider(p)`                                 | personas that name nothing      |
| `runtime.setPersonaProvider(name, p)`                           | one persona, explicitly         |
| `new ScriptedProvider({ script })` (`@pcl/sdk/eval`)            | deterministic tests, no network |

## `ProviderRegistry` (direct calls only)

| Method                                                                                                                                                       | Returns / does                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `register(p, { rateLimiter })`                                                                                                                               | keys: `maxRequests`, `windowMs`, `maxTokens`, `queueRequests`, `maxQueueSize` |
| `generateWithTracking(name, request)`                                                                                                                        | a response, its usage recorded                                                |
| `createSequentialFallback(...names)`                                                                                                                         | a chain; result `{ result, provider, attemptCount, errors }`                  |
| `createHealthBasedFallback(...names)`                                                                                                                        | the same, healthiest first                                                    |
| `createFallbackChain().withProviders().withStrategy().withTimeout().withMaxRetries().withSkipUnhealthy().build(registry.providers, registry.healthMonitors)` | a configured chain                                                            |
| `startHealthMonitoring(ms?)` / `stopHealthMonitoring()`                                                                                                      | billed one-token probes, default every 5 minutes                              |
| `getHealthStatus()` / `getHealthMonitor(name)?.getStats()`                                                                                                   | status per provider / circuit-breaker detail                                  |
| `getRateLimitStats(name)` / `resetRateLimiter(name)`                                                                                                         | window usage / reset                                                          |
| `getProviderCost(name)` / `getCostStats()` / `getCostTracker(name)` / `resetCostTracking()`                                                                  | spend, priced against `KNOWN_MODEL_PRICING` or your own prices                |

The runtime does not use `ProviderRegistry`; a persona's fallback and routing
come from its `providers { }` block.
