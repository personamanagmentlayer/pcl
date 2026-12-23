# Migrating provider code

Two migrations concern providers:

1. **from the deprecated `@pcl/sdk/providers` layer** to the provider classes
   exported from the `@pcl/sdk` root — the layer every PCL run is built on;
2. **across the breaking changes** PCL has made to provider behaviour, for an
   integration written against an earlier version.

The current surface itself is described in the [Providers guide](./README.md).

---

## From the deprecated `@pcl/sdk/providers` layer

`@pcl/sdk/providers` (`src/providers/`) is an older provider layer: a
`Provider` interface over `CompletionRequest` / `CompletionResponse`,
`BaseProvider`, a registry of its own (`getProviderRegistry`,
`registerProvider`, `getProvider`, `listProviders`) and eight concrete classes.
It is marked `@deprecated` and kept until a major version removes it.

Every PCL run, every `providers { }` block, health monitoring, fallback, cost
tracking and the token budget are built on the other layer — `AIProvider` over
`GenerationRequest` / `GenerationResponse` (`src/runtime/providers/`, exported
from the `@pcl/sdk` root). The reason, recorded in the deprecated module's
header: all the governed machinery sits on `AIProvider`, and converging the
other way would rewrite it.

### Class by class

| Deprecated (`@pcl/sdk/providers`)   | Replacement (`@pcl/sdk`)                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| `AnthropicProvider`                 | `AnthropicProvider`                                                                   |
| `OpenAIProvider`                    | `OpenAIProvider`                                                                      |
| `GoogleProvider`                    | `GeminiProvider`                                                                      |
| `DeepSeekProvider`                  | `DeepSeekProvider`                                                                    |
| `OllamaProvider`                    | `OllamaProvider`                                                                      |
| `MistralProvider`                   | `MistralProvider`                                                                     |
| `GroqProvider`                      | `GroqProvider`                                                                        |
| `CohereProvider`                    | `CohereProvider`                                                                      |
| _(none)_                            | `AzureOpenAIProvider`                                                                 |
| _(none)_                            | `BedrockProvider`                                                                     |
| `ProviderRegistry`, `getProvider()` | `ProviderRegistry` (root export), or the runtime's own `createRuntime({ providers })` |

Most names exist in both layers (`AnthropicProvider`, `OpenAIProvider`,
`ProviderRegistry`, …): the import path decides which one you hold.

### What changes in the code

**Configuration moves from `initialize(config)` to the constructor.**

```typescript
// Before — deprecated layer
import { getProvider } from '@pcl/sdk/providers';
const provider = await getProvider('anthropic', {
  apiKey: process.env.ANTHROPIC_API_KEY!,
});

// After
import { AnthropicProvider } from '@pcl/sdk';
const provider = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY!,
});
```

**The request shape changes.** `complete(request)` / `stream(request)` become
`generateResponse(request)` / `streamResponse(request)`, and the request
fields are renamed:

| `CompletionRequest` (deprecated)                             | `GenerationRequest`                                                     |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `model` (required)                                           | `model` (optional; the provider's `defaultModel` otherwise)             |
| `system`                                                     | `systemPrompt`                                                          |
| `messages` (role-tagged)                                     | `prompt` (the new turn) + `history` (full `Message` objects, see below) |
| `maxTokens`, `temperature`, `topP`, `stopSequences`, `tools` | the same names                                                          |
| `cache: { systemPrompt }`                                    | not a request field — a persona's `prompt_cache: true` asks for it      |
| `topK`                                                       | no equivalent                                                           |

`history` entries are full `Message` objects (`id`, `from`, `to`, `content`,
`metadata`, `timestamp`, all required), and `from` is the sender, not a role:
a message is replayed as an `assistant` turn only when its `from` equals
`request.metadata.persona` (`historyRole()`,
`src/runtime/providers/request-helpers.ts`). See
[Calling a provider directly](./README.md#calling-a-provider-directly).

**Hand the provider to the runtime, not to a persona of your own.** To run a
persona, pass the new instance to `createRuntime({ providers })`,
`runtime.setDefaultProvider()` or `runtime.setPersonaProvider()` — see
[From TypeScript](./README.md#from-typescript).

> **No public adapter.** The runtime contains a `ProviderAdapter` that wraps a
> deprecated `Provider` as an `AIProvider` (`createProviderAdapter`,
> `src/runtime/providers/provider-adapter.ts`), and the deprecated module's
> header mentions it. It is **not exported** from any `@pcl/sdk` entry point
> (checked against `package.json` `exports` and the built `.d.ts` files,
> 2026-12-20), so a host cannot use it today: replace the instance with the
> root-export class above.

---

## Breaking changes to provider behaviour

Each of the following changed what previously working code receives. Items 1
to 5 are drawn from [`CHANGELOG.md`](../../CHANGELOG.md), where each entry
names its migration; item 6 has no changelog entry and is recorded in
`resolveRateLimiterConfig` (`src/runtime/providers/rate-limiter.ts`). Checked
against the code on 2026-12-20.

1. **A persona with no provider refuses instead of answering a placeholder.**
   `process()`, `processStream()`, `Runtime.send()` and a generated class's
   `process()` used to return `[Name] Response to: … (No provider configured)`
   with `confidence: 0.8` and write it to memory as a real turn. The call now
   throws `WorkflowConfigurationError` (`NO_PROVIDER`). Attach a real provider
   — `createRuntime({ providers })`, `runtime.setDefaultProvider()`,
   `runtime.setPersonaProvider()`, or `createPersona()`'s fourth argument — or
   a `ScriptedProvider` in tests.
2. **`tier:` and a `providers { }` block on one persona are refused** at
   compile time (`E_SEMANTIC_046`); before, such a persona could send one
   vendor's model id to another vendor. `ProviderCapabilities.modelNamespace`
   (optional) lets a provider state which ids are its own, and a mismatched id
   is refused as `ModelNotOwnedError` before the request leaves the process.
   Split the persona, or drop one of the two.
3. **A response's confidence is measured, estimated or declared, never a
   constant** (ADR-052). Read `ResponseConfidence.source` and handle `null`
   instead of expecting a fixed `confidence: 0.8`.
4. **A provider that reports no usage is charged its reserved worst case** and
   counted in `unmeteredRequestCount`, rather than treated as free.
5. **A send that makes several provider calls reserves rate-limit capacity for
   all of them up front.** A limit sized for one call per `send()` may need
   raising for a chain or an ensemble.
6. **An unknown rate-limiter key is refused**, with the key to use instead
   (`requestsPerMinute` → `maxRequests` with `windowMs: 60000`), where it used
   to be dropped and leave the default limit in force.
