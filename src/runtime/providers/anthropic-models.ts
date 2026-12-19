/**
 * Anthropic model catalog shared by the fetch-based provider
 * (`src/providers/anthropic-provider.ts`), the SDK-based runtime provider
 * (`src/runtime/providers/anthropic.ts`) and cost accounting.
 *
 * Source: Anthropic model and pricing reference, cached 2026-06-24.
 * Prices are first-party API rates in USD per million tokens. Cache writes use
 * the 5-minute TTL rate (1.25 × input); cache reads cost 0.1 × input unless a
 * model publishes its own rate. Verify against the Models API before relying
 * on capabilities in production (`GET /v1/models/{id}`).
 */

export interface AnthropicModelSpec {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly inputPer1M: number;
  readonly outputPer1M: number;
  readonly cacheReadPer1M: number;
  readonly cacheWritePer1M: number;
}

const spec = (
  id: string,
  name: string,
  contextWindow: number,
  maxOutputTokens: number,
  inputPer1M: number,
  outputPer1M: number,
  cacheReadPer1M = inputPer1M * 0.1
): AnthropicModelSpec => ({
  id,
  name,
  contextWindow,
  maxOutputTokens,
  inputPer1M,
  outputPer1M,
  cacheReadPer1M,
  cacheWritePer1M: inputPer1M * 1.25,
});

export const ANTHROPIC_MODEL_CATALOG: readonly AnthropicModelSpec[] = [
  spec(
    'claude-fable-5-1',
    'Claude Fable 5.1',
    1_000_000,
    128_000,
    10,
    50,
    0.25
  ),
  spec('claude-opus-5', 'Claude Opus 5', 1_000_000, 128_000, 5, 25),
  spec('claude-opus-4-8', 'Claude Opus 4.8', 1_000_000, 128_000, 5, 25),
  spec('claude-sonnet-5', 'Claude Sonnet 5', 1_000_000, 128_000, 2, 10),
  spec('claude-sonnet-4-6', 'Claude Sonnet 4.6', 1_000_000, 128_000, 3, 15),
  spec('claude-haiku-4-5', 'Claude Haiku 4.5', 200_000, 64_000, 1, 5),
];

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5';

/**
 * Models that reject `temperature`, `top_p` and `top_k` with HTTP 400
 * (Claude Fable 5 / 5.1, Mythos 5 / 5.1, Opus 5, Opus 4.7 / 4.8, Sonnet 5).
 * Bedrock identifiers carry an `anthropic.` prefix, itself optionally behind a
 * cross-region inference profile (`us.`, `eu.`, `apac.`, `us-gov.`,
 * `global.`): `us.anthropic.claude-opus-5-…` is the same model as
 * `claude-opus-5`, and rejects sampling the same way.
 */
export function rejectsSamplingParameters(model: string): boolean {
  const id = model.replace(
    /^(?:(?:us|us-gov|eu|apac|global)\.)?anthropic\./,
    ''
  );
  return /^claude-(?:fable-5|mythos-5|opus-5|opus-4-[78]|sonnet-5)(?:$|[-@.])/.test(
    id
  );
}
