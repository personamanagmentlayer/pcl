/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Tests: ProviderAdapter.capabilities
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `capabilities` is a synchronous member of `AIProvider`. It used to start an
 * unawaited `getModels()` whose callback mutated the object after it had been
 * returned: the model list was empty for every caller that read it at once, the
 * widened context window was written to a dead local, and a rejection was
 * unhandled. It now reports only what is known, and the catalogue is read by an
 * explicit `refreshModels()`.
 */

import {
  ProviderAdapter,
  createProviderAdapter,
  createProviderAdapterWithModels,
} from '../../../src/runtime/providers/provider-adapter';
import type {
  ModelInfo,
  Provider,
} from '../../../src/providers/provider-interface';

const model = (id: string, context: number, output: number): ModelInfo =>
  ({
    id,
    name: id,
    provider: 'stub',
    capabilities: {
      streaming: true,
      functionCalling: true,
      vision: false,
      maxContextTokens: context,
      maxOutputTokens: output,
    },
  }) as unknown as ModelInfo;

function stubProvider(
  models: ModelInfo[] | Error,
  declared = { maxContextTokens: 8_000, maxOutputTokens: 1_000 }
): { provider: Provider; getModelsCalls: () => number } {
  let calls = 0;
  const provider = {
    name: 'stub',
    getCapabilities: () => ({
      streaming: true,
      functionCalling: true,
      vision: false,
      ...declared,
    }),
    getModels: async () => {
      calls++;
      if (models instanceof Error) throw models;
      return models;
    },
  } as unknown as Provider;

  return { provider, getModelsCalls: () => calls };
}

describe('ProviderAdapter capabilities', () => {
  describe('before the catalogue is read', () => {
    it('reports the provider limits and no models, not a list filled in later', () => {
      const { provider } = stubProvider([model('big', 200_000, 8_192)]);
      const adapter = createProviderAdapter(provider);

      expect(adapter.capabilities.models).toEqual([]);
      expect(adapter.capabilities.maxContextWindow).toBe(8_000);
      expect(adapter.capabilities.maxTokens).toBe(1_000);
    });

    it('does not read the catalogue behind the callers back', () => {
      const { provider, getModelsCalls } = stubProvider([
        model('big', 200_000, 8_192),
      ]);
      const adapter = createProviderAdapter(provider);

      void adapter.capabilities;
      void adapter.capabilities;

      expect(getModelsCalls()).toBe(0);
    });

    it('says the catalogue is not loaded', () => {
      const { provider } = stubProvider([]);
      expect(new ProviderAdapter(provider).modelsLoaded).toBe(false);
    });
  });

  describe('once the catalogue is read', () => {
    it('lists the models and widens the window to the largest one', async () => {
      const { provider } = stubProvider([
        model('small', 16_000, 2_048),
        model('big', 200_000, 8_192),
      ]);
      const adapter = await createProviderAdapterWithModels(provider);

      expect(adapter.capabilities.models).toEqual(['small', 'big']);
      expect(adapter.capabilities.maxContextWindow).toBe(200_000);
      expect(adapter.capabilities.maxTokens).toBe(8_192);
    });

    it('never reports less than the provider declares', async () => {
      const { provider } = stubProvider([model('tiny', 4_000, 500)], {
        maxContextTokens: 8_000,
        maxOutputTokens: 1_000,
      });
      const adapter = await createProviderAdapterWithModels(provider);

      expect(adapter.capabilities.maxContextWindow).toBe(8_000);
      expect(adapter.capabilities.maxTokens).toBe(1_000);
    });

    it('is stable across reads', async () => {
      const { provider, getModelsCalls } = stubProvider([
        model('big', 200_000, 8_192),
      ]);
      const adapter = await createProviderAdapterWithModels(provider);

      expect(adapter.capabilities).toEqual(adapter.capabilities);
      expect(getModelsCalls()).toBe(1);
    });

    it('does not let a caller mutate the cached catalogue through the result', async () => {
      const { provider } = stubProvider([model('big', 200_000, 8_192)]);
      const adapter = await createProviderAdapterWithModels(provider);

      // Readonly by type, and a copy at run time: mutating what the caller
      // received must not reach the cached catalogue. The cast is the point of
      // the test — it is what a caller ignoring the type would do.
      (adapter.capabilities.models as string[]).push('injected');

      expect(adapter.capabilities.models).toEqual(['big']);
    });
  });

  describe('when the provider cannot list its models', () => {
    it('surfaces the failure instead of leaving it unhandled', async () => {
      const { provider } = stubProvider(new Error('catalogue unavailable'));

      await expect(createProviderAdapterWithModels(provider)).rejects.toThrow(
        'catalogue unavailable'
      );
    });

    it('leaves a lazily created adapter usable with the declared limits', async () => {
      const { provider } = stubProvider(new Error('catalogue unavailable'));
      const adapter = new ProviderAdapter(provider);

      await expect(adapter.refreshModels()).rejects.toThrow(
        'catalogue unavailable'
      );
      expect(adapter.modelsLoaded).toBe(false);
      expect(adapter.capabilities.maxContextWindow).toBe(8_000);
    });
  });
});
