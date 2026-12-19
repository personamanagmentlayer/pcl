# PCL Providers Guide

Complete guide to using AI providers in PCL (Persona Configuration Language).

## Table of Contents

- [Overview](#overview)
- [Available Providers](#available-providers)
- [Quick Start](#quick-start)
- [Provider Configuration](#provider-configuration)
- [Advanced Features](#advanced-features)
- [Cost Comparison](#cost-comparison)
- [Best Practices](#best-practices)

---

## Overview

PCL supports **10 AI providers** (`src/runtime/providers/`, ADR-051), each
reachable from the command line with `pcl run --provider <type>` (or
registered by name with `--provider-name <name>=<type>` for a file that
declares `provider: "<name>"` or a `providers { }` block), with automatic
health monitoring, rate limiting, cost tracking, and fallback chains. Choose
the right provider for your needs based on cost, performance, features, and
deployment requirements.

### Provider Categories

**Cloud Providers** (API-based):

- Anthropic Claude
- OpenAI GPT
- Google Gemini
- Mistral AI
- DeepSeek
- Groq
- Cohere
- Azure OpenAI
- AWS Bedrock

**Local Providers** (self-hosted):

- Ollama (FREE)

**Testing Providers** (library only — not one of the 10 the command line
constructs; see `PROVIDER_TYPES` in `src/cli/commands/run.ts`):

- Mock (development/testing)

---

> **Images.** `AnthropicProvider`, `OpenAIProvider`, `GeminiProvider`,
> `AzureOpenAIProvider`, `BedrockProvider` and `OllamaProvider` declare
> `vision: true` and send `GenerationRequest.images` in their vendor's shape
> (Anthropic image blocks, Chat Completions `image_url` data URLs, Gemini
> `inlineData`, Converse image bytes, Ollama `images`). An image is inline
> bytes — `{ mediaType: 'image/png' | 'image/jpeg' | 'image/webp', data: <base64> }`
> — never a URL; it is validated (signature and dimensions read from its
> header, within `IMAGE_LIMITS`: 20 images, 5 MiB and 8000 px per edge each)
> and counted by the token budget and the context-window fit. Pass them to a
> persona with `runtime.send(name, text, {}, { images })`.
> `CohereProvider`, `DeepSeekProvider`, `MistralProvider`, `GroqProvider`,
> `MockProvider` and the deprecated-layer `ProviderAdapter` declare
> `vision: false` and **refuse** a request carrying images — the runtime
> refuses it first, before anything is spent. On Ollama, vision belongs to
> the model: images are sent only to a model whose `show` lists the
> `vision` capability. A provider declaring vision does not make every model
> behind it read images: a text-only model is the vendor's to refuse. The
> request shapes follow each SDK's types; they could not be exercised against
> the live APIs from the host this was written on.

## Available Providers

### 1. Anthropic Claude

**Best for**: Advanced reasoning, long context, coding

```typescript
import { AnthropicProvider } from '@pcl/sdk';

const provider = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY!,
  defaultModel: 'claude-3-5-sonnet-20241022',
});
```

**Models**:

- `claude-3-5-sonnet-20241022` - Best balance (200K context)
- `claude-3-opus-20240229` - Highest quality
- `claude-3-haiku-20240307` - Fastest, cheapest

**Capabilities**: ✅ Streaming, ✅ Tool calling, ✅ Vision (images — see the note above)

**Cost**: $3.00-$15.00 input / $15.00-$75.00 output per 1M tokens

---

### 2. OpenAI GPT

**Best for**: General purpose, wide ecosystem support

```typescript
import { OpenAIProvider } from '@pcl/sdk';

const provider = new OpenAIProvider({
  apiKey: process.env.OPENAI_API_KEY!,
  defaultModel: 'gpt-4-turbo',
});
```

**Models**:

- `gpt-4-turbo` - Best GPT-4 (128K context)
- `gpt-4` - Original GPT-4
- `gpt-3.5-turbo` - Fast and cheap

**Capabilities**: ✅ Streaming, ✅ Tool calling, ✅ Vision (images — see the note above)

**Cost**: $0.50-$30.00 input / $1.50-$60.00 output per 1M tokens

---

### 3. Google Gemini

**Best for**: Multimodal, huge context, cost-effective

```typescript
import { GeminiProvider } from '@pcl/sdk';

const provider = new GeminiProvider({
  apiKey: process.env.GOOGLE_API_KEY!,
  defaultModel: 'gemini-1.5-flash',
});
```

CLI: `pcl run app.pcl --provider gemini` reads `GOOGLE_API_KEY` (not
`GEMINI_API_KEY` or `GOOGLE_AI_API_KEY` — see `PROVIDER_ENVIRONMENT.gemini` in
`src/cli/commands/run.ts`).

**Capabilities**: ✅ Streaming, ✅ Tool calling, ✅ Vision (images — see the note above)

For current model names and pricing, see
[Google's model documentation](https://ai.google.dev/gemini-api/docs/models) —
PCL does not pin or validate a model list, and any figure quoted here would be
unverifiable from this repository.

---

### 4. Mistral AI

**Best for**: EU-based inference; cost-efficient reasoning

```typescript
import { MistralProvider } from '@pcl/sdk';

const provider = new MistralProvider({
  apiKey: process.env.MISTRAL_API_KEY!,
  defaultModel: 'mistral-large-latest',
});
```

CLI: `pcl run app.pcl --provider mistral` reads `MISTRAL_API_KEY`. Mistral AI
is based in Europe; its data-protection terms are the vendor's, and PCL
verifies none of them.

**Capabilities**: ✅ Streaming, ✅ Tool calling (OpenAI-compatible wire
format, `src/runtime/providers/mistral.ts` extends
`OpenAICompatibleProvider`)

---

### 5. DeepSeek

**Best for**: Cost-effective coding

```typescript
import { DeepSeekProvider } from '@pcl/sdk';

const provider = new DeepSeekProvider({
  apiKey: process.env.DEEPSEEK_API_KEY!,
  defaultModel: 'deepseek-chat',
});
```

CLI: `pcl run app.pcl --provider deepseek` reads `DEEPSEEK_API_KEY`.

**Capabilities**: ✅ Streaming, ✅ Tool calling (OpenAI-compatible wire
format)

---

### 6. Groq

**Best for**: Low-latency inference

```typescript
import { GroqProvider } from '@pcl/sdk';

const provider = new GroqProvider({
  apiKey: process.env.GROQ_API_KEY!,
  defaultModel: 'llama-3.1-70b-versatile',
});
```

CLI: `pcl run app.pcl --provider groq` reads `GROQ_API_KEY`.

**Capabilities**: ✅ Streaming, ✅ Tool calling (OpenAI-compatible wire
format)

---

### 7. Cohere

**Best for**: Cohere's Command model family

```typescript
import { CohereProvider } from '@pcl/sdk';

const provider = new CohereProvider({
  apiKey: process.env.COHERE_API_KEY!,
  defaultModel: 'command-r-plus',
});
```

CLI: `pcl run app.pcl --provider cohere` reads `COHERE_API_KEY`. Cohere's v2
API is called directly (`src/runtime/providers/cohere.ts`), not through the
OpenAI-compatible base class the other chat-completion providers share.

**Capabilities**: ✅ Streaming, ✅ Tool calling

---

### 8. Ollama (Local)

**Best for**: Privacy, offline use, FREE

```typescript
import { OllamaProvider } from '@pcl/sdk';

const provider = new OllamaProvider({
  host: 'http://localhost:11434',
  defaultModel: 'llama2',
});
```

**Models** (examples):

- `llama2`, `llama3` - Meta's Llama
- `mistral` - Mistral AI
- `codellama` - Code-specialized
- `phi` - Microsoft's small model
- `gemma` - Google's open model
- `llava` - Vision model

**Capabilities**: ✅ Streaming, ✅ Tool calling (for the models that support it),
✅ Vision for a model whose `show` lists `vision` (`llava`, …) — see the note above

**Cost**: FREE (runs locally)

**Requirements**: Ollama server running locally

**Additional Methods**:

```typescript
// List available models
const models = await provider.listModels();

// Pull a new model
await provider.pullModel('llama3');

// Check if server is running
const isRunning = await provider.isServerRunning();
```

---

### 9. Azure OpenAI

**Best for**: Enterprise, compliance, data residency

```typescript
import { AzureOpenAIProvider } from '@pcl/sdk';

const provider = new AzureOpenAIProvider({
  apiKey: process.env.AZURE_OPENAI_API_KEY!,
  resourceName: process.env.AZURE_OPENAI_RESOURCE!, // the <name> of <name>.openai.azure.com
  deployment: process.env.AZURE_OPENAI_DEPLOYMENT!, // used when a request names no model
  apiVersion: process.env.AZURE_OPENAI_API_VERSION, // optional; defaults to 2024-02-15-preview
});
```

CLI: `pcl run app.pcl --provider azure` requires `AZURE_OPENAI_API_KEY`,
`AZURE_OPENAI_RESOURCE` and `AZURE_OPENAI_DEPLOYMENT`; `AZURE_OPENAI_API_VERSION`
is optional (`PROVIDER_ENVIRONMENT.azure` in `src/cli/commands/run.ts`). On
Azure, a request's `model` field is itself read as a deployment name — see
`src/runtime/providers/azure.ts`.

**Capabilities**: ✅ Streaming, ✅ Tool calling (OpenAI-compatible wire
format, `extends OpenAICompatibleProvider`), ✅ Vision (images — see the note above)

**Benefits**: enterprise SLA, data residency, private deployment — the
vendor's terms, not a claim PCL makes or verifies.

---

### 10. AWS Bedrock

**Best for**: AWS integration, multiple foundation models

```typescript
import { BedrockProvider } from '@pcl/sdk';

const provider = new BedrockProvider({
  region: process.env.AWS_REGION!,
  // accessKeyId / secretAccessKey are optional: when omitted, the AWS SDK's
  // default credential chain resolves them (AWS_ACCESS_KEY_ID /
  // AWS_SECRET_ACCESS_KEY, a profile, SSO, or an instance role).
});
```

CLI: `pcl run app.pcl --provider bedrock` requires only `AWS_REGION`
(`PROVIDER_ENVIRONMENT.bedrock`); credentials are never read or required by
this command — they come from the AWS SDK's own chain. Because the
`BedrockRuntimeClient` (`src/runtime/providers/bedrock.ts`) is the stock AWS
SDK v3 client, it also honors `AWS_ENDPOINT_URL` (or
`AWS_ENDPOINT_URL_BEDROCK_RUNTIME`) when set, which repoints requests at a
VPC endpoint, LocalStack, or another Bedrock-compatible endpoint — PCL adds
no code for this; it is the SDK's own environment resolution.

For current model IDs, see
[the Bedrock model catalogue](https://docs.aws.amazon.com/bedrock/latest/userguide/models-supported.html) —
PCL does not pin a model list.

**Capabilities**: ✅ Streaming, ✅ Tool calling, ✅ Vision (images — see the note above)

**Benefits**: AWS integration, IAM roles, multi-model access

---

### 11. Mock Provider

**Best for**: Testing, development

```typescript
import { MockProvider } from '@pcl/sdk';

const provider = new MockProvider({
  responses: ['Hello!', 'How can I help?'],
  delay: 100, // Simulate network delay
});
```

**Use cases**:

- Unit testing
- Development without API keys
- CI/CD pipelines
- Prototyping

---

## Quick Start

### Basic Usage

```typescript
import { ProviderRegistry, GeminiProvider } from '@pcl/sdk';

// Create provider
const gemini = new GeminiProvider({
  apiKey: process.env.GOOGLE_API_KEY!,
});

// Register with registry
const registry = new ProviderRegistry();
registry.register(gemini);

// Generate response
const response = await gemini.generateResponse({
  prompt: 'Explain quantum computing in simple terms',
  temperature: 0.7,
  maxTokens: 500,
});

console.log(response.content);
console.log('Tokens used:', response.usage.totalTokens);
```

### Streaming Responses

```typescript
// Stream response chunks
for await (const chunk of gemini.streamResponse({
  prompt: 'Write a short story about AI',
})) {
  process.stdout.write(chunk.content);

  if (chunk.done) {
    console.log('\nFinished:', chunk.finishReason);
  }
}
```

### With Conversation History

```typescript
const response = await provider.generateResponse({
  systemPrompt: 'You are a helpful coding assistant.',
  history: [
    { from: 'user', content: 'How do I sort an array in Python?' },
    { from: 'assistant', content: 'Use the sorted() function...' },
  ],
  prompt: 'What about descending order?',
});
```

### Tool Calling

```typescript
const response = await provider.generateResponse({
  prompt: 'What is the weather in San Francisco?',
  tools: [
    {
      name: 'get_weather',
      description: 'Get current weather for a location',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string' },
          unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
        },
        required: ['location'],
      },
    },
  ],
});

if (response.toolCalls) {
  for (const call of response.toolCalls) {
    console.log('Tool:', call.name);
    console.log('Args:', call.arguments);
  }
}
```

---

## Provider Configuration

### Environment Variables

What each type the CLI constructs reads from the environment is in
`PROVIDER_ENVIRONMENT` (`src/cli/commands/run.ts`); the same names apply when
building a provider through the library directly. See `.env.example` for the
authoritative, commented list. In short:

```bash
# .env file
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
GOOGLE_API_KEY=...           # gemini — not GEMINI_API_KEY
MISTRAL_API_KEY=...
DEEPSEEK_API_KEY=...
GROQ_API_KEY=...
COHERE_API_KEY=...
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_RESOURCE=my-resource          # the <name> of <name>.openai.azure.com
AZURE_OPENAI_DEPLOYMENT=gpt-4-deployment
AZURE_OPENAI_API_VERSION=                  # optional; defaults to 2024-02-15-preview
AWS_REGION=us-east-1          # bedrock — the only variable this command requires;
                              # credentials come from the AWS SDK's own default
                              # chain (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY,
                              # a profile, SSO or an instance role), and the SDK
                              # also honors AWS_ENDPOINT_URL if set
OLLAMA_BASE_URL=http://localhost:11434     # optional; this is the only provider
                                            # with no required variable
```

### Registry Configuration

```typescript
import { ProviderRegistry } from '@pcl/sdk';

const registry = new ProviderRegistry();

// Register with rate limiting — maxRequests/maxTokens per windowMs
// (RateLimiterConfig, src/runtime/providers/rate-limiter.ts); windowMs
// defaults to 60_000, so this is "60 requests, 100K tokens, per minute"
registry.register(provider, {
  rateLimiter: {
    maxRequests: 60,
    maxTokens: 100_000,
    windowMs: 60_000,
  },
});

// Start health monitoring — a real, billed one-token generation against
// each registered provider, every intervalMs (default: 5 minutes, or each
// monitor's own configured interval when none is given); checkHealth()'s
// own probe timeout defaults to 10s
registry.startHealthMonitoring(300_000);
```

---

## Advanced Features

### Health Monitoring

```typescript
// Check provider health
const isHealthy = registry.isProviderHealthy('gemini');

// Get detailed health status — HealthCheckResult per provider: status
// ('healthy' | 'degraded' | 'unhealthy' | 'unknown', 'unknown' until the
// first probe runs), timestamp, latency?, error?. There is no successRate
// or failureCount field here.
const status = registry.getHealthStatus();
for (const [name, health] of status) {
  console.log(`${name}: ${health.status}`);
}

// Circuit-breaker detail (failureCount, successCount, circuitState,
// lastCheck, lastResult) lives on the monitor itself, one provider at a time
const monitor = registry.getHealthMonitor('gemini');
console.log('Circuit:', monitor?.getStats());

// Get available (healthy) providers
const available = registry.getAvailableProviders();
```

### Fallback Chains

```typescript
// Sequential fallback (try each in order)
const chain = registry.createSequentialFallback(
  'gemini',
  'deepseek',
  'anthropic'
);

const response = await chain.generateResponse({
  prompt: 'Explain machine learning',
});

console.log('Used provider:', response.provider);
console.log('Attempts:', response.attemptCount);
console.log('Errors:', response.errors);
```

```typescript
// Health-based fallback (tries healthiest first)
const chain = registry.createHealthBasedFallback(
  'anthropic',
  'openai',
  'gemini'
);
```

```typescript
// Custom fallback configuration
const chain = registry
  .createFallbackChain()
  .withProviders('gemini', 'deepseek', 'ollama')
  .withStrategy('health-based')
  .withTimeout(30000) // 30 seconds per provider
  .withMaxRetries(2)
  .withSkipUnhealthy(true)
  .build(registry.providers, registry.healthMonitors);
```

### Rate Limiting

```typescript
// Get rate limit stats
const stats = registry.getRateLimitStats('gemini');
console.log('Requests in window:', stats.requestsInWindow);
console.log('Tokens in window:', stats.tokensInWindow);
console.log('Queue size:', stats.queueSize);

// Reset rate limiter
registry.resetRateLimiter('gemini');

// Get stats for all providers
const allStats = registry.getAllRateLimitStats();
```

### Cost Tracking

```typescript
// Track costs automatically
const response = await registry.generateWithTracking('gemini', {
  prompt: 'Write a blog post about AI',
  maxTokens: 1000,
});

// Get cost for a provider
const cost = registry.getProviderCost('gemini');
console.log(`Gemini cost: $${cost.toFixed(4)}`);

// Get aggregated stats
const stats = registry.getCostStats();
console.log('Total cost:', stats.global.totalCost);
console.log('Total tokens:', stats.global.totalTokens);
console.log('By provider:', stats.global.byProvider);
console.log('By model:', stats.global.byModel);

// Export cost data
const tracker = registry.getCostTracker('gemini');
const csv = tracker.exportCSV();
const json = tracker.exportJSON();

// Reset cost tracking
registry.resetCostTracking();
```

---

## Cost Comparison

Per-model pricing changes often enough, across all ten vendors, that a table
here would be stale the day it is read and unverifiable from this repository
(no network route to any provider). Use each provider's own pricing page, or
read the actual spend of a run from the cost tracker shown above
(`registry.getCostStats()`, `tracker.exportCSV()`), which prices a request
against `src/runtime/providers/cost-tracker.ts`'s rate table rather than a
document that cannot be kept current.

Ollama is the only provider with no API cost — it runs locally.

---

## Best Practices

### 1. Use Environment Variables

```typescript
// ✅ Good
const provider = new GeminiProvider({
  apiKey: process.env.GOOGLE_API_KEY!,
});

// ❌ Bad - hardcoded key
const provider = new GeminiProvider({
  apiKey: 'AIza...', // Never commit API keys!
});
```

### 2. Implement Fallback Chains

```typescript
// ✅ Good - resilient to failures
const chain = registry.createSequentialFallback(
  'gemini', // Try cheap option first
  'deepseek', // Fallback to another cheap option
  'anthropic' // Final fallback to premium
);
```

### 3. Monitor Costs

```typescript
// ✅ Good - track and limit costs
const stats = registry.getCostStats();
if (stats.global.totalCost > 10.0) {
  console.warn('Cost threshold exceeded!');
  // Switch to cheaper provider or pause
}
```

### 4. Set Appropriate Timeouts

```typescript
// ✅ Good - prevent hanging requests
const chain = registry.createFallbackChain()
  .withTimeout(30000) // 30 seconds
  .build(...);
```

### 5. Use Rate Limiting

```typescript
// ✅ Good - respect API limits
registry.register(provider, {
  rateLimiter: {
    maxRequests: 60,
    maxTokens: 100_000,
    queueRequests: true,
  },
});
```

### 6. Choose the Right Model

```typescript
// ✅ Good - use cheaper models for simple tasks
const simpleResponse = await geminiFlash.generateResponse({
  prompt: 'Summarize this in one sentence: ...',
});

// ✅ Good - use premium models for complex tasks
const complexResponse = await claudeOpus.generateResponse({
  prompt: 'Analyze this complex legal document...',
});
```

### 7. Stream for Better UX

```typescript
// ✅ Good - stream for real-time feedback
for await (const chunk of provider.streamResponse({ prompt })) {
  process.stdout.write(chunk.content); // Show progress
}
```

### 8. Handle Errors Gracefully

```typescript
// ✅ Good - handle errors
try {
  const response = await provider.generateResponse({ prompt });
} catch (error) {
  console.error('Generation failed:', error.message);
  // Try fallback provider or notify user
}
```

---

## Next Steps

- [Provider Examples](./examples.md) - Complete working examples
- API Reference _(not written)_ - Detailed API documentation
- [Migration Guide](./migration.md) - Upgrading from previous versions
- [Troubleshooting](./troubleshooting.md) - Common issues and solutions

---

**Need Help?**

- 📖 [Full Documentation](../README.md)
- 💬 [Discord Community](https://discord.gg/pcl)
- 🐛 [Report Issues](https://github.com/personalayer/pcl/issues)
