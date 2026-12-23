// ═══════════════════════════════════════════════════════════════════════════════
// PCL Runtime - Ollama provider against a live server (ADR-051, ADR-052)
// ═══════════════════════════════════════════════════════════════════════════════
//
// Skipped unless OLLAMA_BASE_URL is set: the suite must stay green offline.
// OLLAMA_TEST_MODEL names the model; without it the first model the server
// lists is used, and a server with none fails the run rather than passing it.

import { beforeAll, describe, expect, test } from 'vitest';

import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { UNMEASURED_CONFIDENCE_ESTIMATE } from '../../../src/runtime/providers/index';

const host = process.env.OLLAMA_BASE_URL;

describe.skipIf(!host)('OllamaProvider (live server)', () => {
  let model: string;

  beforeAll(async () => {
    if (process.env.OLLAMA_TEST_MODEL) {
      model = process.env.OLLAMA_TEST_MODEL;
      return;
    }
    const tags = (await (await fetch(new URL('/api/tags', host!))).json()) as {
      models?: { name: string }[];
    };
    const first = tags.models?.[0]?.name;
    if (!first) {
      throw new Error(
        'the Ollama server lists no model; pull one or set OLLAMA_TEST_MODEL'
      );
    }
    model = first;
  }, 30_000);

  const provider = () =>
    new OllamaProvider({ host: host!, defaultModel: model });

  test('answers with content, a stop reason and the server token counts', async () => {
    const response = await provider().generateResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    });

    expect(typeof response.content).toBe('string');
    expect(response.content.length).toBeGreaterThan(0);
    expect(['stop', 'length']).toContain(response.finishReason);
    expect(response.usage.promptTokens).toBeGreaterThan(0);
    expect(response.usage.completionTokens).toBeGreaterThan(0);
    expect(response.usage.totalTokens).toBe(
      response.usage.promptTokens + response.usage.completionTokens
    );
    expect(response.confidence?.source).toBe('estimate');
    expect(response.confidence?.value).toBe(UNMEASURED_CONFIDENCE_ESTIMATE);
  }, 120_000);

  test('the stream ends on a done chunk carrying usage', async () => {
    const chunks = [];
    for await (const chunk of provider().streamResponse({
      prompt: 'Reply with the single word: ok',
      maxTokens: 16,
    })) {
      chunks.push(chunk);
    }

    const last = chunks.at(-1)!;
    expect(last.done).toBe(true);
    expect(last.usage?.completionTokens).toBeGreaterThan(0);
  }, 120_000);

  test('a model the server does not have fails with the provider prefix and HTTP 404', async () => {
    const refusal = await provider()
      .generateResponse({
        prompt: 'ok',
        model: 'pcl-no-such-model:latest',
        maxTokens: 4,
      })
      .then(
        () => null,
        (error: unknown) => error as Error & { status?: number }
      );

    expect(refusal).toBeInstanceOf(Error);
    expect(refusal!.message).toMatch(/^Ollama generation failed: /);
    expect(refusal!.status).toBe(404);
  }, 60_000);
});
