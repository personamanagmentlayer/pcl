// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - OpenAI provider against the live API (ADR-051, ADR-052)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Skipped unless OPENAI_API_KEY is set: the suite must stay green offline.
// Run on purpose with: node --env-file=.env node_modules/vitest/vitest.mjs run
// tests/integration/providers. OPENAI_TEST_MODEL overrides the model; it must
// accept `logprobs` (reasoning models refuse it, which is why it is opt-in).

import { describe, expect, test } from 'vitest';

import { OpenAIProvider } from '../../../src/runtime/providers/openai';
import { UNMEASURED_CONFIDENCE_ESTIMATE } from '../../../src/runtime/providers/index';

const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.OPENAI_TEST_MODEL ?? 'gpt-4o-mini';

describe.skipIf(!apiKey)('OpenAIProvider (live API)', () => {
  const provider = (logprobs?: boolean) =>
    new OpenAIProvider({ apiKey: apiKey!, defaultModel: model, logprobs });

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
  }, 60_000);

  test('without logprobs the answer carries the declared estimate', async () => {
    const response = await provider().generateResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    });

    expect(response.confidence?.source).toBe('estimate');
    expect(response.confidence?.value).toBe(UNMEASURED_CONFIDENCE_ESTIMATE);
  }, 60_000);

  test('with logprobs the buffered answer carries a measured confidence in (0, 1]', async () => {
    const response = await provider(true).generateResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    });

    expect(response.confidence?.source).toBe('measured');
    expect(response.confidence?.provider).toBe('openai');
    expect(response.confidence!.value).toBeGreaterThan(0);
    expect(response.confidence!.value).toBeLessThanOrEqual(1);
  }, 60_000);

  test('with logprobs the final stream chunk carries a measured confidence', async () => {
    const chunks = [];
    for await (const chunk of provider(true).streamResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    })) {
      chunks.push(chunk);
    }

    const last = chunks.at(-1)!;
    expect(last.done).toBe(true);
    expect(last.finishReason).toBe('stop');
    expect(last.usage?.completionTokens).toBeGreaterThan(0);
    expect(last.confidence?.source).toBe('measured');
    expect(last.confidence!.value).toBeGreaterThan(0);
    expect(last.confidence!.value).toBeLessThanOrEqual(1);
  }, 60_000);

  test('a model the API does not serve fails with the provider prefix and HTTP 404', async () => {
    const refusal = await provider()
      .generateResponse({
        prompt: 'ok',
        model: 'gpt-pcl-no-such-model',
        maxTokens: 4,
      })
      .then(
        () => null,
        (error: unknown) => error as Error & { status?: number }
      );

    expect(refusal).toBeInstanceOf(Error);
    expect(refusal!.message).toMatch(/^OpenAI API error: /);
    expect(refusal!.status).toBe(404);
  }, 60_000);
});
