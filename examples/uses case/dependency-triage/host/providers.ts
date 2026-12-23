/**
 * The two providers this run offers, and what the host claims to know about
 * them.
 *
 * The PCL file names `anthropic` and `openai`; this map is what those names
 * mean. A persona naming a provider that is not here fails at load, naming the
 * registered ones — a missing credential never becomes a silent fallback to
 * someone else's model.
 */

import { AnthropicProvider } from '../../../../src/runtime/providers/anthropic.js';
import { OpenAIProvider } from '../../../../src/runtime/providers/openai.js';
import type { AIProvider } from '../../../../src/runtime/providers/index.js';
import type { ProviderMetrics } from '../../../../src/runtime/providers/declared-route.js';

/**
 * Small, cheap models on purpose: this run asks two narrow questions with a
 * strict output shape, and the deciding step of the workflow is a gate, not a
 * model. Change them here — the PCL file does not name a model, which is the
 * point.
 */
export const MODELS = {
  anthropic: 'claude-haiku-4-5',
  openai: 'gpt-4o-mini',
} as const;

/**
 * What `route: cost` reads. These are **prices**, which are not measurable
 * from here: they are the host's figures, in USD per million output tokens,
 * and the runtime says so rather than presenting them as measurements. A
 * metric absent for any candidate refuses the route at load rather than
 * routing by whoever happens to have data — which is why an offline run has
 * to supply this table too.
 */
export const PROVIDER_METRICS: ReadonlyMap<string, ProviderMetrics> = new Map([
  ['anthropic', { costPer1M: 5.0, latencyMs: 1_200 }],
  ['openai', { costPer1M: 0.6, latencyMs: 900 }],
]);

export class MissingCredentialsError extends Error {}

export interface ProviderSet {
  readonly providers: ReadonlyMap<string, AIProvider>;
  /** Used as the default provider, and by any persona without a block. */
  readonly primary: AIProvider;
  readonly metrics: ReadonlyMap<string, ProviderMetrics>;
}

/**
 * Builds both providers from the environment.
 *
 * Both keys are required, and that is deliberate for this example: the file
 * declares a route over two sources and a chain over two sources, so a run
 * with one key would exercise neither mechanism. It fails saying which key is
 * missing instead of quietly degrading to one provider.
 */
export function createProviders(
  env: NodeJS.ProcessEnv = process.env
): ProviderSet {
  const missing = (['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'] as const).filter(
    (name) => !env[name]?.trim()
  );
  if (missing.length > 0) {
    throw new MissingCredentialsError(
      `Missing ${missing.join(' and ')}. This example declares two providers; ` +
        `set both in .env (the repository already reads it) or run with --offline.`
    );
  }

  const anthropic = new AnthropicProvider({
    apiKey: env.ANTHROPIC_API_KEY!,
    defaultModel: MODELS.anthropic,
    maxRetries: 0, // The workflow owns retries (`retry:` in the PCL file).
  });
  const openai = new OpenAIProvider({
    apiKey: env.OPENAI_API_KEY!,
    defaultModel: MODELS.openai,
    maxRetries: 0,
  });

  return {
    providers: new Map<string, AIProvider>([
      ['anthropic', anthropic],
      ['openai', openai],
    ]),
    primary: anthropic,
    metrics: PROVIDER_METRICS,
  };
}
