/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what bounds the response cache, what keys it, and who reads it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This host has no route to any model provider, so nothing here measures what a
 * provider would do with a cached prompt. What is measurable offline is the
 * cache's own decisions and its one consumer, `PersonaInstance.generateResponse`
 * (ADR-020 D9), and those are the ones that can be wrong:
 *
 *   - `maxEntries` is a hard bound and the least **recently used** entry goes
 *     first — the old `ttl` policy freed nothing when nothing had expired, and
 *     the old `lru` ranked by insertion time, which never moves;
 *   - the key is the SHA-256 of the canonical request: key order does not
 *     matter, every word and its order do — the similarity matcher this
 *     replaced scored an instruction and its inverse 1.0000;
 *   - a persona that declares no `cache:` caches nothing;
 *   - a hit is announced by `persona:cache-hit`, carries an entry ordinal,
 *     how it matched and an age — never content, never a digest — and does
 *     not reach the provider;
 *   - a response that asked for a tool call is never replayed;
 *   - `forget()` erases the cached answers with the rest of the persona.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../../src/runtime';
import { ResponseCache } from '../../../src/runtime/cache/response-cache';
import { MockProvider } from '../../../src/runtime/providers/mock';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import { PersonaSessionBinding } from '../../../src/runtime/session/binding';
import { SessionConversation } from '../../../src/runtime/session/conversation';
import { DEFAULT_MEMORY_SETTINGS } from '../../../src/compose/session-settings';
import { parseAnalysed } from '../../helpers/analysed';

const T0 = Date.UTC(2026, 9, 18, 12, 0, 0);

function bounded(maxEntries: number) {
  const clock = { at: T0 };
  return {
    cache: new ResponseCache<string>(
      { ttl: 60_000, maxEntries },
      () => clock.at
    ),
    clock,
  };
}

describe('maxEntries', () => {
  it('is a hard bound: six stores into a cache of two leave two', () => {
    const { cache } = bounded(2);
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) cache.set(key, key);

    expect(cache.getStats().totalEntries).toBe(2);
    expect(cache.get('e')?.value).toBe('e');
    expect(cache.get('f')?.value).toBe('f');
    expect(cache.get('a')).toBeNull();
  });

  it('evicts the least recently used, not the least recently stored', () => {
    const { cache } = bounded(2);
    cache.set('a', 'A');
    cache.set('b', 'B');
    cache.get('a');

    cache.set('c', 'C');

    // `a` was stored first but read last: `b` is the colder one.
    expect(cache.get('b')).toBeNull();
    expect(cache.get('a')?.value).toBe('A');
    expect(cache.get('c')?.value).toBe('C');
  });

  it('counts a re-store as a use', () => {
    const { cache } = bounded(2);
    cache.set('a', 'A');
    cache.set('b', 'B');
    cache.set('a', 'A2');

    cache.set('c', 'C');

    expect(cache.get('b')).toBeNull();
    expect(cache.get('a')?.value).toBe('A2');
  });

  it('does not count a miss as a use', () => {
    const { cache } = bounded(1);
    cache.set('a', 'A');
    cache.get('zzz');

    cache.set('b', 'B');

    expect(cache.get('a')).toBeNull();
    expect(cache.getStats().totalEntries).toBe(1);
  });
});

describe('the key', () => {
  function binding(cached: boolean): PersonaSessionBinding {
    return new PersonaSessionBinding(
      'Analyst',
      {
        memory: DEFAULT_MEMORY_SETTINGS,
        share: null,
        cache: cached
          ? {
              mode: 'exact',
              ttl: { kind: 'DurationLiteral', value: 10, unit: 'm' } as never,
              ttlMs: 600_000,
              equivalence: null,
            }
          : null,
      },
      {
        conversation: new SessionConversation(),
        knowledge: null,
        longTerm: null,
      }
    );
  }

  const request = (prompt: string, extra: Record<string, unknown> = {}) => ({
    provider: 'mock',
    prompt,
    systemPrompt: 'You are an analyst.',
    history: [],
    temperature: 0.2,
    ...extra,
  });

  it('is null for a persona that declares no cache, and nothing is kept', () => {
    const plain = binding(false);

    expect(plain.cacheKeys(request('x'))).toBeNull();
    const any = { key: 'any', exact: 'any' };
    plain.cache(any, 'value');
    expect(plain.cached(any)).toBeNull();
  });

  it('is a SHA-256 hex digest, the same as the exact key under cache: exact', () => {
    const keys = binding(true).cacheKeys(request('x'))!;
    expect(keys.key).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.exact).toBe(keys.key);
  });

  it('does not depend on the order of the request’s keys', () => {
    const b = binding(true);
    const forward = b.cacheKeys({
      prompt: 'p',
      a: 1,
      b: { c: 2, d: 3 },
    } as never);
    const backward = b.cacheKeys({
      b: { d: 3, c: 2 },
      a: 1,
      prompt: 'p',
    } as never);

    expect(forward!.key).toBe(backward!.key);
  });

  it('tells an instruction from its inverse', () => {
    const b = binding(true);

    expect(b.cacheKeys(request('deploy staging to production'))!.key).not.toBe(
      b.cacheKeys(request('deploy production to staging'))!.key
    );
  });

  it.each([
    ['the system prompt', { systemPrompt: 'You are a critic.' }],
    ['the history', { history: [{ role: 'user', content: 'earlier' }] }],
    ['the sampling', { temperature: 0.3 }],
    ['the model', { model: 'other-model' }],
    ['the provider', { provider: 'other' }],
  ])('changes with %s', (_, extra) => {
    const b = binding(true);

    expect(b.cacheKeys(request('same prompt', extra))!.key).not.toBe(
      b.cacheKeys(request('same prompt'))!.key
    );
  });

  it('replays through the binding only for the same key', () => {
    const b = binding(true);
    const keys = b.cacheKeys(request('x'))!;
    b.cache(keys, { content: 'answer' });

    expect(b.cached(keys)?.value).toEqual({ content: 'answer' });
    expect(b.cached(keys)?.match).toBe('exact');
    expect(b.cached(b.cacheKeys(request('y'))!)).toBeNull();
  });
});

describe('through a persona', () => {
  function message(content: string): Message {
    return {
      id: `m-${Math.random()}`,
      from: null,
      to: null,
      content,
      metadata: {},
      timestamp: new Date(),
    };
  }

  /**
   * `dedupe: exact` collapses repeated exchanges in the view, so the same
   * prompt sent again builds the same request — the case an exact cache can
   * replay. Without it every request carries a longer history and differs.
   */
  function build(source: string, answer: Partial<GenerationResponse> = {}) {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const provider = new MockProvider();
    const sent: GenerationRequest[] = [];
    vi.spyOn(provider, 'generateResponse').mockImplementation(
      async (request: GenerationRequest) => {
        sent.push(request);
        return {
          content: 'four',
          finishReason: 'stop',
          usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
          ...answer,
        } satisfies GenerationResponse;
      }
    );
    const runtime = createRuntime({});
    runtime.setDefaultProvider(provider);
    runtime.load(parsed.value.program);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    const hits = () =>
      events.filter(
        (e): e is Extract<RuntimeEvent, { type: 'persona:cache-hit' }> =>
          e.type === 'persona:cache-hit'
      );
    return { persona: runtime.getPersona('A')!, sent, hits };
  }

  const CACHED =
    'persona A { intent: "x" memory { dedupe: exact } cache: exact(ttl: 10m) }';

  it('replays a repeated request without calling the provider, and announces it', async () => {
    const { persona, sent, hits } = build(CACHED);

    const answers: string[] = [];
    for (let i = 0; i < 4; i++) {
      answers.push((await persona.process(message('two plus two?'))).content);
    }

    expect(answers).toEqual(['four', 'four', 'four', 'four']);
    // The first request has no history, the second carries one exchange; from
    // then on the deduplicated request repeats and is replayed.
    expect(sent).toHaveLength(2);
    expect(hits()).toHaveLength(2);
    expect(hits()[0]).toEqual({
      type: 'persona:cache-hit',
      persona: 'A',
      // The first request (no history) is entry 1; the second, repeated from
      // then on, is entry 2.
      entry: 2,
      match: 'exact',
      rules: [],
      ageMs: expect.any(Number),
    });
  });

  it('announces a hit with an entry ordinal and an age, never the content nor a digest', async () => {
    const { persona, hits } = build(CACHED);
    for (let i = 0; i < 3; i++)
      await persona.process(message('secret question'));

    expect(hits().length).toBeGreaterThan(0);
    const serialized = JSON.stringify(hits());
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('four');
  });

  it('counts no tokens for a replayed answer', async () => {
    const { persona } = build(CACHED);
    for (let i = 0; i < 2; i++) await persona.process(message('q'));
    const before = persona.getState().stats.tokensUsed;

    await persona.process(message('q'));

    expect(persona.getState().stats.tokensUsed).toBe(before);
  });

  it('caches nothing for a persona that declares no cache', async () => {
    const { persona, sent, hits } = build(
      'persona A { intent: "x" memory { dedupe: exact } }'
    );
    for (let i = 0; i < 4; i++) await persona.process(message('q'));

    expect(sent).toHaveLength(4);
    expect(hits()).toEqual([]);
  });

  it('never replays a response that asked for a tool call', async () => {
    const { persona, sent, hits } = build(CACHED, {
      toolCalls: [{ id: 't1', name: 'lookup', arguments: {} }],
    });
    // The persona declares no capability, so each send also fails closed — a
    // replayed answer would fail the same way without reaching the provider.
    for (let i = 0; i < 4; i++) {
      await expect(persona.process(message('q'))).rejects.toThrow(
        'declares no capability, and the model asked for "lookup"'
      );
    }

    expect(sent).toHaveLength(4);
    expect(hits()).toEqual([]);
  });

  it('erases the cached answers on forget', async () => {
    const { persona, sent, hits } = build(CACHED);
    for (let i = 0; i < 3; i++) await persona.process(message('q'));
    expect(hits()).toHaveLength(1);

    const erased = await persona.forget();

    expect(erased.cachedResponses).toBeGreaterThan(0);
    const calls = sent.length;
    for (let i = 0; i < 2; i++) await persona.process(message('q'));
    // Both requests reached the provider again: nothing survived the erasure.
    expect(sent.length).toBe(calls + 2);
  });
});
