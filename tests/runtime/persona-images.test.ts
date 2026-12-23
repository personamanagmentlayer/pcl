/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Images through the persona path (ADR-063)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `SendOptions.images` reaches the provider's request on the one invocation
 * path, is refused before anything is spent or remembered when the provider
 * declares no vision, is counted by the token budget and the window fit, keys
 * the response cache by digest, and is announced by `persona:images` — never
 * remembered, never carried in an event.
 */

import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import type {
  AIProvider,
  GenerationChunk,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { imageTokens } from '../../src/runtime/providers/images';
import { TokenBudgetError } from '../../src/runtime/token-budget';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { jpeg, png } from './providers/image-fixtures';
import { parseAnalysed } from '../helpers/analysed';

/** A host provider that declares vision and records every request. */
function seeing(
  overrides: Partial<AIProvider['capabilities']> = {}
): AIProvider & { requests: GenerationRequest[] } {
  const requests: GenerationRequest[] = [];
  return {
    name: 'seeing',
    requests,
    capabilities: {
      streaming: true,
      toolCalling: false,
      vision: true,
      maxTokens: 4096,
      maxContextWindow: 200_000,
      models: [],
      ...overrides,
    },
    async generateResponse(request): Promise<GenerationResponse> {
      requests.push(request);
      return {
        content: 'a cat',
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      };
    },
    async *streamResponse(request): AsyncIterable<GenerationChunk> {
      requests.push(request);
      yield { content: 'a ', done: false };
      yield {
        content: 'cat',
        done: true,
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
      };
    },
    countTokens: (text: string) => Math.ceil(text.length / 4),
  };
}

function runtimeWith(
  provider: AIProvider,
  source = 'persona Looker { intent: "Describe pictures" }',
  config: Parameters<typeof createRuntime>[0] = {}
) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse failed');
  const runtime = createRuntime(config);
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events };
}

const photo = png(1500, 1000);

describe('Runtime.send with images', () => {
  it('hands them to the provider, announced by digest, and does not remember them', async () => {
    const provider = seeing();
    const { runtime, events } = runtimeWith(provider);
    runtime.activate('Looker');

    const result = await runtime.send(
      'Looker',
      'What is this?',
      {},
      { images: [photo, jpeg(8, 8)] }
    );
    expect(result.ok).toBe(true);

    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0]!.images).toEqual([photo, jpeg(8, 8)]);
    expect(provider.requests[0]!.prompt).toBe('What is this?');

    const announced = events.filter((e) => e.type === 'persona:images');
    expect(announced).toHaveLength(1);
    const event = announced[0] as Extract<
      RuntimeEvent,
      { type: 'persona:images' }
    >;
    expect(event.persona).toBe('Looker');
    expect(event.provider).toBe('seeing');
    expect(event.count).toBe(2);
    expect(event.estimatedTokens).toBe(imageTokens([photo, jpeg(8, 8)]));
    expect(event.digests).toHaveLength(2);
    for (const digest of event.digests)
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    // No event carries an image's bytes.
    expect(JSON.stringify(events)).not.toContain(photo.data);

    // The conversation keeps the text, not the picture.
    const memory = runtime.getPersona('Looker')!.getState().memory.shortTerm;
    expect(JSON.stringify(memory)).not.toContain(photo.data);
    expect(memory.map((m: Message) => m.content)).toContain('What is this?');

    // A later message carries no image unless it is sent again.
    await runtime.send('Looker', 'And now?');
    expect(provider.requests[1]!.images).toBeUndefined();
  });

  it('a request without images carries no images field', async () => {
    const provider = seeing();
    const { runtime, events } = runtimeWith(provider);
    runtime.activate('Looker');
    await runtime.send('Looker', 'hello');
    expect('images' in provider.requests[0]!).toBe(false);
    expect(events.some((e) => e.type === 'persona:images')).toBe(false);
  });

  it('is refused before anything is spent or remembered when the provider declares no vision', async () => {
    const provider = new MockProvider();
    const call = vi.spyOn(provider, 'generateResponse');
    const { runtime, events } = runtimeWith(provider);
    runtime.activate('Looker');

    const result = await runtime.send(
      'Looker',
      'What is this?',
      {},
      { images: [photo] }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
    expect(result.error.message).toContain('Persona "Looker"');
    expect(result.error.message).toContain('"mock" declares no vision');

    expect(call).not.toHaveBeenCalled();
    expect(
      runtime.getPersona('Looker')!.getState().memory.shortTerm
    ).toHaveLength(0);
    expect(events.some((e) => e.type === 'persona:message')).toBe(false);
  });

  it('a malformed image is refused before the provider, whatever its vision', async () => {
    const provider = seeing();
    const { runtime } = runtimeWith(provider);
    runtime.activate('Looker');
    const result = await runtime.send(
      'Looker',
      'x',
      {},
      {
        images: [{ mediaType: 'image/png', data: 'not base64!' }],
      }
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
    expect(provider.requests).toHaveLength(0);
  });

  it('reaches the provider on the streaming path too', async () => {
    const provider = seeing();
    const { runtime } = runtimeWith(provider);
    const persona = runtime.getPersona('Looker')!;
    persona.activate();
    let text = '';
    for await (const piece of persona.processStream(
      {
        id: 'm1',
        from: null,
        to: 'Looker',
        content: 'What?',
        metadata: {},
        timestamp: new Date(),
      },
      { images: [photo] }
    )) {
      text += piece.chunk;
    }
    expect(text).toBe('a cat');
    expect(provider.requests[0]!.images).toEqual([photo]);
  });

  it('the streaming path refuses them on a provider without vision', async () => {
    const { runtime } = runtimeWith(new MockProvider());
    const persona = runtime.getPersona('Looker')!;
    persona.activate();
    await expect(async () => {
      for await (const _ of persona.processStream(
        {
          id: 'm1',
          from: null,
          to: 'Looker',
          content: 'What?',
          metadata: {},
          timestamp: new Date(),
        },
        { images: [photo] }
      ))
        void _;
    }).rejects.toBeInstanceOf(WorkflowConfigurationError);
  });
});

describe('images are counted before anything is spent', () => {
  it('the per-call budget sees their estimate', async () => {
    const provider = seeing();
    // Room for the text and the answer ceiling, not for 2000 image tokens.
    const { runtime } = runtimeWith(
      provider,
      'persona Looker { intent: "Describe pictures" max_tokens: 100 }',
      { tokenBudget: { perInvocation: 1500 } }
    );
    runtime.activate('Looker');

    expect((await runtime.send('Looker', 'What?')).ok).toBe(true);
    const refused = await runtime.send(
      'Looker',
      'What?',
      {},
      { images: [photo] }
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toBeInstanceOf(TokenBudgetError);
    expect(provider.requests).toHaveLength(1);
  });

  it('the context window counts them as part of the message', async () => {
    const provider = seeing({ maxContextWindow: 1000 });
    const { runtime } = runtimeWith(provider);
    runtime.activate('Looker');

    const refused = await runtime.send(
      'Looker',
      'What?',
      {},
      { images: [photo] }
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toBeInstanceOf(WorkflowConfigurationError);
      expect(refused.error.message).toContain('its images (~2000 tokens)');
    }
    expect(provider.requests).toHaveLength(0);
  });
});

describe('the response cache keys an image by its digest', () => {
  // `dedupe: exact` collapses repeated exchanges in the view, which is what
  // makes a repeated request — history included — repeat exactly.
  const CACHED =
    'persona Looker { intent: "Describe pictures" memory { dedupe: exact } cache: exact(ttl: 10m) }';
  const hits = (events: RuntimeEvent[]) =>
    events.filter((e) => e.type === 'persona:cache-hit').length;

  it('the same text with the same image replays; with another image it asks again', async () => {
    const provider = seeing();
    const { runtime, events } = runtimeWith(provider, CACHED);
    runtime.activate('Looker');

    for (let i = 0; i < 3; i++) {
      expect(
        (await runtime.send('Looker', 'What?', {}, { images: [png(10, 10)] }))
          .ok
      ).toBe(true);
    }
    expect(hits(events)).toBe(1);
    expect(provider.requests).toHaveLength(2);

    // Same text, same history, another picture: an answer about the first
    // picture must not be replayed for it.
    expect(
      (await runtime.send('Looker', 'What?', {}, { images: [png(10, 11)] })).ok
    ).toBe(true);
    expect(hits(events)).toBe(1);
    expect(provider.requests).toHaveLength(3);
    expect(provider.requests[2]!.images).toEqual([png(10, 11)]);
  });
});

describe('a team sent images', () => {
  const TEAM = `
persona Eye { intent: "Look" }
persona Blind { intent: "Listen" }
team Panel { members: [Eye, Blind] merge: primary }
`;

  it('is refused before any member runs when a member cannot see', async () => {
    const eye = seeing();
    const { runtime } = runtimeWith(eye, TEAM);
    const blind = new MockProvider();
    const blindCall = vi.spyOn(blind, 'generateResponse');
    runtime.setPersonaProvider('Blind', blind);
    runtime.activateTeam('Panel');

    const result = await runtime.sendToTeam(
      'Panel',
      'What?',
      {},
      { images: [photo] }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(WorkflowConfigurationError);
      expect(result.error.message).toContain('"Blind"');
    }
    expect(eye.requests).toHaveLength(0);
    expect(blindCall).not.toHaveBeenCalled();
  });

  it('reaches every member when every member can see', async () => {
    const eye = seeing();
    const { runtime } = runtimeWith(eye, TEAM);
    runtime.activateTeam('Panel');

    const result = await runtime.sendToTeam(
      'Panel',
      'What?',
      {},
      { images: [photo] }
    );
    expect(result.ok).toBe(true);
    expect(eye.requests).toHaveLength(2);
    for (const request of eye.requests) expect(request.images).toEqual([photo]);
  });
});
