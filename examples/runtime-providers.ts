/**
 * PCL Runtime - Provider Integration Example
 *
 * Builds the runtime's providers from the environment and calls them directly.
 * Every class below is exported from the package root (ADR-051); a persona
 * reaches the same instances through `createRuntime({ providers })`, or from
 * the command line through `pcl run --provider <type>` /
 * `--provider-name <name>=<type>`.
 *
 * This replaces an example written against `registerAllProviders` and
 * `getDefaultProvider` from `@pcl/sdk/runtime/providers`: that subpath was
 * never exported, and the functions were deleted with the module that held
 * them (ADR-051).
 */

import {
  AnthropicProvider,
  AzureOpenAIProvider,
  BedrockProvider,
  CohereProvider,
  DeepSeekProvider,
  GeminiProvider,
  GroqProvider,
  MistralProvider,
  OllamaProvider,
  OpenAIProvider,
  type AIProvider,
} from '@pcl/sdk';

/** The providers whose configuration is present in the environment. */
function providersFromEnvironment(): Map<string, AIProvider> {
  const env = process.env;
  const providers = new Map<string, AIProvider>();

  if (env.ANTHROPIC_API_KEY) {
    providers.set(
      'anthropic',
      new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY })
    );
  }
  if (env.OPENAI_API_KEY) {
    providers.set('openai', new OpenAIProvider({ apiKey: env.OPENAI_API_KEY }));
  }
  if (env.GOOGLE_API_KEY) {
    providers.set('gemini', new GeminiProvider({ apiKey: env.GOOGLE_API_KEY }));
  }
  if (env.MISTRAL_API_KEY) {
    providers.set(
      'mistral',
      new MistralProvider({ apiKey: env.MISTRAL_API_KEY })
    );
  }
  if (env.DEEPSEEK_API_KEY) {
    providers.set(
      'deepseek',
      new DeepSeekProvider({ apiKey: env.DEEPSEEK_API_KEY })
    );
  }
  if (env.GROQ_API_KEY) {
    providers.set('groq', new GroqProvider({ apiKey: env.GROQ_API_KEY }));
  }
  if (env.COHERE_API_KEY) {
    providers.set('cohere', new CohereProvider({ apiKey: env.COHERE_API_KEY }));
  }
  if (
    env.AZURE_OPENAI_API_KEY &&
    env.AZURE_OPENAI_RESOURCE &&
    env.AZURE_OPENAI_DEPLOYMENT
  ) {
    providers.set(
      'azure',
      new AzureOpenAIProvider({
        apiKey: env.AZURE_OPENAI_API_KEY,
        resourceName: env.AZURE_OPENAI_RESOURCE,
        deployment: env.AZURE_OPENAI_DEPLOYMENT,
      })
    );
  }
  if (env.AWS_REGION) {
    // Credentials come from the AWS SDK's default chain.
    providers.set('bedrock', new BedrockProvider({ region: env.AWS_REGION }));
  }
  if (env.OLLAMA_BASE_URL) {
    providers.set('ollama', new OllamaProvider({ host: env.OLLAMA_BASE_URL }));
  }
  return providers;
}

async function generate(provider: AIProvider): Promise<void> {
  const response = await provider.generateResponse({
    prompt: 'Explain quantum computing in one sentence.',
    systemPrompt: 'You explain complex topics simply.',
    maxTokens: 200,
  });
  console.log(`[${provider.name}] ${response.content}`);
  console.log(
    `  ${response.usage.totalTokens} tokens, finish: ${response.finishReason}`
  );
}

async function stream(provider: AIProvider): Promise<void> {
  process.stdout.write(`[${provider.name}] `);
  for await (const chunk of provider.streamResponse({
    prompt: 'Write a haiku about programming.',
  })) {
    process.stdout.write(chunk.content);
    if (chunk.done) {
      console.log(`\n  finish: ${chunk.finishReason}`);
    }
  }
}

async function main(): Promise<void> {
  const providers = providersFromEnvironment();
  if (providers.size === 0) {
    console.log(
      'No provider configured: see `pcl help` under --provider-name.'
    );
    return;
  }
  for (const provider of providers.values()) {
    try {
      await generate(provider);
      await stream(provider);
    } catch (error) {
      // One provider failing does not hide the others' results.
      console.error(
        `[${provider.name}] failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
