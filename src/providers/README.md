# src/providers

> A deprecated provider abstraction (`Provider` over `CompletionRequest`/`CompletionResponse`), kept alive only through an adapter so hosts already holding one are not broken. New code belongs in `src/runtime/providers`.

## Role in the pipeline

Not part of the compiler pipeline. Two provider layers have coexisted in this codebase since before the governed-execution work: this one, and the runtime's own (`AIProvider` over `GenerationRequest`/`GenerationResponse` in `src/runtime/providers`). On 2026-10-05 this one was declared the deprecated half — not left as a silent status quo — because every mechanism the language actually governs with (health monitoring, fallback chains, cost tracking, prompt caching, and the declared `providers { }` mechanisms of ADR-011: chain, route, ensemble) is built on `AIProvider`, and a persona's contract, streaming regime and token budget all sit there. The reasoning for keeping rather than deleting this layer, and for not merging it into the runtime's instead, is written into the file's own header (`src/providers/index.ts:1-36`): merging would mean reconciling fifteen concrete API clients with no network route available to verify any of them, and shipping unverified clients in the layer every invocation passes through was judged not worth the convenience.

## Entry points

`src/providers/index.ts` re-exports `BaseProvider`, `ProviderRegistry`-adjacent types, and eight concrete providers: `AnthropicProvider`, `OpenAIProvider`, `GoogleProvider`, `DeepSeekProvider`, `OllamaProvider`, `MistralProvider`, `GroqProvider`, `CohereProvider`. `provider-interface.ts` defines the `Provider`/`CompletionRequest`/`CompletionResponse` contract every concrete provider implements.

## Consumed by

Exactly one internal caller: `src/runtime/providers/provider-adapter.ts` (`createProviderAdapter`/`createProviderAdapterWithModels`/`ProviderAdapter`), which is the bridge the migration note above describes — it lets a host that already constructed a `Provider` from this layer hand it to `createRuntime` as if it were an `AIProvider`. It imports only the `provider-interface.ts` types. A second caller, `src/runtime/providers/integrated-providers.ts` (`registerAllProviders` and one `register…Provider` per class here, wrapping each in the adapter), was deleted on 2026-12-17 (ADR-051): no package entry reached it, and it swallowed every registration failure into a `console.warn`.

## Migration targets (ADR-051)

Every class here has its runtime replacement, exported from the package root: `AnthropicProvider`, `OpenAIProvider`, `GeminiProvider` (for `GoogleProvider`), `DeepSeekProvider`, `OllamaProvider`, `MistralProvider`, `GroqProvider`, `CohereProvider`. Until 2026-12-17 the last three had none, so the migration note promised something three of eight classes could not do; ADR-051 wrote them in the runtime layer (Mistral and Groq on the shared OpenAI-compatible base, Cohere against its v2 Chat API) rather than merging these files.

## Depends on

`src/runtime/providers/anthropic-models.ts` (the Anthropic model catalogue, moved there on 2026-12-17 so the runtime no longer imports from this deprecated layer — the dependency now points toward the layer that stays). Nothing else outside itself.

## Key files

| file                                                                                                                                                                                      | lines        | what it does                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                                                                                                                                                                                | 193          | The deprecation notice and the re-export surface for `BaseProvider`, `ProviderRegistry`, and the eight concrete providers.                     |
| `provider-interface.ts`                                                                                                                                                                   | 381          | `Provider`, `CompletionRequest`, `CompletionResponse` — the contract every file below implements.                                              |
| `base-provider.ts`                                                                                                                                                                        | 356          | Shared base class the eight concrete providers extend.                                                                                         |
| `anthropic-provider.ts` / `openai-provider.ts` / `google-provider.ts` / `deepseek-provider.ts` / `ollama-provider.ts` / `mistral-provider.ts` / `groq-provider.ts` / `cohere-provider.ts` | 356–547 each | One concrete `Provider` implementation per API, each depending only on `base-provider.ts` and `provider-interface.ts`.                         |
| `provider-registry.ts`                                                                                                                                                                    | 185          | A registry over this layer's `Provider` interface — distinct from, and not merged with, `src/runtime/providers/index.ts`'s `ProviderRegistry`. |

## Declared but unconsumed

None of the individual exports are unconsumed in the dead-code sense — every provider class is re-exported and reachable. The directory as a whole is, by its own documented decision, scheduled for removal in a future major version; its only live consumer is the single adapter file named above. Nothing here should gain new callers beyond that adapter — new provider integrations belong in `src/runtime/providers`.

## Published surface

A `tsup` build entry (`src/providers/index.ts`) and a `./providers` exports subpath (`dist/providers/index.js`) — this deprecated layer is directly importable by a package consumer (`import { AnthropicProvider } from 'pcl-lite/providers'`), even though the only use of it inside this repository is the compatibility adapter.

## Tests

`tests/providers/*` — covers the concrete provider implementations directly (not through the runtime). Since there is no network route to any real provider API in this environment, these are necessarily request/response-shape tests, not live-protocol verification; the header comment in `index.ts` names this as the reason the layer could not be safely merged rather than deprecated.

## Invariants and gotchas

- Do not add new provider integrations here. `src/runtime/providers` is where health monitoring, fallback chains, cost tracking, prompt caching and the ADR-011 declared mechanisms (chain/route/ensemble) actually live — a provider added only to this layer would not participate in any of that.
- The `Provider` interface (`CompletionRequest`/`CompletionResponse`) and the runtime's `AIProvider` interface (`GenerationRequest`/`GenerationResponse`) are **not** the same shape. `provider-adapter.ts` in `src/runtime/providers` is the only sanctioned translation between them — do not write a second one.
- This layer is unverified against any live API in this environment (no network route) — treat behavioral claims about any of the eight concrete providers here as request/response-shape correctness only, not as proof the real API integration works.
