// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Anthropic provider against the live API (ADR-051, ADR-052, 4.2)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Skipped unless ANTHROPIC_API_KEY is set: the suite must stay green offline.
// Run on purpose with: node --env-file=.env node_modules/vitest/vitest.mjs run
// tests/integration/providers. ANTHROPIC_TEST_MODEL overrides the model.

import { describe, expect, test } from 'vitest';

import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { UNMEASURED_CONFIDENCE_ESTIMATE } from '../../../src/runtime/providers/index';

const apiKey = process.env.ANTHROPIC_API_KEY;
const model = process.env.ANTHROPIC_TEST_MODEL ?? 'claude-haiku-4-5';

describe.skipIf(!apiKey)('AnthropicProvider (live API)', () => {
  const provider = () =>
    new AnthropicProvider({ apiKey: apiKey!, defaultModel: model });

  test('answers with content, a stop reason and the API token counts', async () => {
    const response = await provider().generateResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    });

    expect(typeof response.content).toBe('string');
    expect(response.content.length).toBeGreaterThan(0);
    expect(response.finishReason).toBe('stop');
    expect(response.usage.promptTokens).toBeGreaterThan(0);
    expect(response.usage.completionTokens).toBeGreaterThan(0);
    expect(response.usage.totalTokens).toBe(
      response.usage.promptTokens + response.usage.completionTokens
    );
    expect(response.metadata?.provider).toBe('anthropic');
  }, 60_000);

  test('stamps the declared estimate, never a measurement (no logprobs on this API)', async () => {
    const response = await provider().generateResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    });

    expect(response.confidence).toEqual({
      value: UNMEASURED_CONFIDENCE_ESTIMATE,
      source: 'estimate',
      basis: expect.any(String),
      provider: 'anthropic',
    });
  }, 60_000);

  test('a model the API does not serve fails with the provider prefix and HTTP 404', async () => {
    const refusal = await provider()
      .generateResponse({
        prompt: 'ok',
        model: 'claude-pcl-no-such-model',
        maxTokens: 4,
      })
      .then(
        () => null,
        (error: unknown) => error as Error & { status?: number }
      );

    expect(refusal).toBeInstanceOf(Error);
    expect(refusal!.message).toMatch(/^Anthropic API error: /);
    expect(refusal!.status).toBe(404);
  }, 60_000);

  test('a repeated system prompt with cache.systemPrompt is read back from the cache', async () => {
    // Above every published per-model minimum; the marker keeps runs apart.
    const marker = `pcl-live-${Date.now()}`;
    const sentence = `Reference block ${marker}: the reviewer records the decision, the owner and the date. `;
    const systemPrompt = sentence.repeat(
      Math.ceil((6000 * 4) / sentence.length)
    );
    const request = {
      prompt: 'Reply with the single word: ok',
      systemPrompt,
      maxTokens: 4,
      cache: { systemPrompt: true },
    } as const;

    const first = await provider().generateResponse(request);
    const second = await provider().generateResponse(request);

    expect(first.usage.cacheWriteTokens ?? 0).toBeGreaterThan(0);
    expect(second.usage.cacheReadTokens ?? 0).toBeGreaterThan(0);
    expect(second.usage.cacheReadTokens).toBe(first.usage.cacheWriteTokens);
  }, 120_000);
});
