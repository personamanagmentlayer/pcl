/**
 * No shipped provider claims another's model id, and none disowns its own.
 *
 * This file is a **security probe made permanent**. The review of the model
 * ownership change ran this matrix once, by hand, and it caught two defects a
 * reading had missed:
 *
 *   - Bedrock's namespace was a flat prefix list mixing regions and vendors, so
 *     it owned `us.` with no vendor behind it. A hand-written
 *     `us.claude-haiku-4-5` passed the guard and reached the vendor as an
 *     unknown model — the exact failure the guard exists to pre-empt, on the
 *     provider whose ids are hardest to write by hand. The same list owned no
 *     `global.…` profile and none of `openai.`/`deepseek.`/`qwen.`/`writer.`/
 *     `stability.`, refusing six classes of legitimate id.
 *   - The obvious fix — a purely structural `<segment>.<segment>` predicate —
 *     was **worse**: it claims `gpt-3.5-turbo` and `gemini-1.5-pro`, because
 *     vendor ids carry version dots. In a chain `[Bedrock, OpenAI]` both members
 *     would own `gpt-3.5-turbo`, the intersection would too, and a plain OpenAI
 *     id could be sent to Bedrock.
 *
 * Neither was visible by reading one provider at a time, and a matrix that ran
 * once is a matrix that goes stale exactly the way `capabilities.models` did.
 * So it runs on every suite: adding a provider, or widening a namespace,
 * fails here if it reaches into someone else's space.
 *
 * **What this matrix does not close.** Self-ownership is only proved for ids
 * that are *in* `capabilities.models`. A Bedrock vendor missing from
 * `BEDROCK_VENDORS` whose models are not catalogued is still refused, silently,
 * and nothing here notices: the vendor list and the catalogue have to be
 * updated together, by intent. This narrows the window; it does not close it.
 */

import { describe, expect, it } from 'vitest';

import {
  providerOwnsModel,
  type AIProvider,
} from '../../../src/runtime/providers';
import { AnthropicProvider } from '../../../src/runtime/providers/anthropic';
import { AzureOpenAIProvider } from '../../../src/runtime/providers/azure';
import { BedrockProvider } from '../../../src/runtime/providers/bedrock';
import { CohereProvider } from '../../../src/runtime/providers/cohere';
import { DeepSeekProvider } from '../../../src/runtime/providers/deepseek';
import { GeminiProvider } from '../../../src/runtime/providers/gemini';
import { GroqProvider } from '../../../src/runtime/providers/groq';
import { MistralProvider } from '../../../src/runtime/providers/mistral';
import { MockProvider } from '../../../src/runtime/providers/mock';
import { OllamaProvider } from '../../../src/runtime/providers/ollama';
import { OpenAIProvider } from '../../../src/runtime/providers/openai';

/** No network is reached: nothing here invokes a provider. */
const KEY = 'test-key-not-used';

function shippedProviders(): readonly AIProvider[] {
  return [
    new AnthropicProvider({ apiKey: KEY }),
    new OpenAIProvider({ apiKey: KEY }),
    new BedrockProvider({ region: 'eu-west-1' }),
    new DeepSeekProvider({ apiKey: KEY }),
    new GeminiProvider({ apiKey: KEY }),
    new MistralProvider({ apiKey: KEY }),
    new CohereProvider({ apiKey: KEY }),
    new MockProvider(),
  ];
}

/** Those whose model ids are arbitrary by nature, and say so. */
function unconstrainedProviders(): readonly AIProvider[] {
  return [
    new AzureOpenAIProvider({
      apiKey: KEY,
      resourceName: 'example',
      deployment: 'any',
    }),
    new OllamaProvider({}),
    new GroqProvider({ apiKey: KEY }),
  ];
}

/** Every provider that claims to judge, and the ids it advertises. */
function judging(): readonly {
  provider: AIProvider;
  ids: readonly string[];
}[] {
  return shippedProviders()
    .filter(
      (provider) => provider.capabilities.modelNamespace?.kind === 'owned'
    )
    .map((provider) => ({ provider, ids: provider.capabilities.models }));
}

describe('the model namespaces of the shipped providers do not overlap', () => {
  it('every provider owns every id in its own catalogue', () => {
    // A namespace that disowns a model its own provider advertises would refuse
    // a configuration the provider itself documents.
    const disowned: string[] = [];

    for (const { provider, ids } of judging()) {
      for (const id of ids) {
        if (!providerOwnsModel(provider, id)) {
          disowned.push(`${provider.name} disowns its own "${id}"`);
        }
      }
    }

    expect(disowned).toEqual([]);
  });

  it('no provider claims an id from another provider catalogue', () => {
    // The property that matters: a cross-claim makes the chain/route
    // intersection own a foreign id, which is how a model crosses vendors.
    const matrix = judging();
    const crossClaims: string[] = [];

    for (const { provider, ids } of matrix) {
      for (const other of matrix) {
        if (other.provider.name === provider.name) continue;
        for (const id of ids) {
          if (providerOwnsModel(other.provider, id)) {
            crossClaims.push(
              `${other.provider.name} claims ${provider.name}'s "${id}"`
            );
          }
        }
      }
    }

    expect(crossClaims).toEqual([]);
  });

  it('declares a namespace for every shipped provider', () => {
    // A provider added without one is unchecked, and silence is how that would
    // ship. The unconstrained ones are named, with a reason each.
    for (const provider of shippedProviders()) {
      expect(
        provider.capabilities.modelNamespace?.kind,
        `${provider.name} declares no model namespace`
      ).toBe('owned');
    }

    for (const provider of unconstrainedProviders()) {
      const namespace = provider.capabilities.modelNamespace;
      expect(namespace?.kind, provider.name).toBe('unconstrained');
      if (namespace?.kind === 'unconstrained') {
        expect(namespace.why.length, provider.name).toBeGreaterThan(0);
      }
    }
  });
});

describe('Bedrock ids are recognised by shape, not by catalogue', () => {
  const bedrock = (): AIProvider =>
    new BedrockProvider({ region: 'eu-west-1' });

  it('owns a vendor-prefixed id, with or without a region profile', () => {
    const provider = bedrock();

    for (const id of [
      'anthropic.claude-3-haiku-20240307-v1:0',
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'eu.meta.llama3-70b-instruct-v1:0',
      'apac.amazon.titan-text-express-v1',
      // The four classes the flat prefix list refused.
      'global.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'openai.gpt-oss-120b-1:0',
      'deepseek.r1-v1:0',
      'qwen.qwen3-32b-v1:0',
      'writer.palmyra-x5-v1:0',
      'stability.sd3-5-large-v1:0',
    ]) {
      expect(providerOwnsModel(provider, id), id).toBe(true);
    }
  });

  it('does not own a region prefix with no vendor behind it', () => {
    // The over-claim the matrix found. `us.claude-haiku-4-5` is not a Bedrock
    // id; passing it on would reach the vendor as an unknown model.
    const provider = bedrock();

    for (const id of [
      'us.',
      'us.anything',
      'us.claude-haiku-4-5',
      'us.gpt-4o-mini',
      'eu.whatever',
      'apac.x',
      'anthropic.',
    ]) {
      expect(providerOwnsModel(provider, id), id).toBe(false);
    }
  });

  it('does not own a vendor id that merely contains a dot', () => {
    // Why the namespace is anchored on a vendor segment and not on structure:
    // a version dot is not a vendor separator.
    const provider = bedrock();

    for (const id of [
      'gpt-3.5-turbo',
      'gpt-3.5-turbo-0125',
      'gemini-1.5-pro',
      'gemini-1.5-flash',
      'claude-haiku-4-5',
    ]) {
      expect(providerOwnsModel(provider, id), id).toBe(false);
    }
  });
});

describe('the OpenAI reasoning family is matched on a boundary', () => {
  const openai = (): AIProvider => new OpenAIProvider({ apiKey: KEY });

  it('owns the family and its suffixed members', () => {
    for (const id of ['o1', 'o3', 'o3-mini', 'o4-mini', 'o1-preview']) {
      expect(providerOwnsModel(openai(), id), id).toBe(true);
    }
  });

  it('does not own an arbitrary string that merely starts with the letter', () => {
    // A bare `o1` prefix owned `o1anything`. No collision today, but a
    // namespace claiming arbitrary strings is one cross-claim from sending
    // someone else's id here.
    for (const id of ['o1anything', 'o4whatever', 'o2-mini', 'oauth-token']) {
      expect(providerOwnsModel(openai(), id), id).toBe(false);
    }
  });
});

describe('near-misses belong to nobody', () => {
  it('refuses strings that look like a prefix but are not one', () => {
    const everyone = [...shippedProviders()].filter(
      (provider) => provider.capabilities.modelNamespace?.kind === 'owned'
    );

    for (const id of [
      'useless-model', // not `us.`
      'eu-west-model', // not `eu.`
      'apache-llm', // not `apac.`
      'metadata-model', // not `meta.`
      'cohere', // a vendor with no model behind it
      '',
    ]) {
      const owners = everyone
        .filter((provider) => providerOwnsModel(provider, id))
        .map((provider) => provider.name);

      expect(owners, `"${id}" is owned by ${owners.join(', ')}`).toEqual([]);
    }
  });
});
