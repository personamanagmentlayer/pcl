/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a runtime is one caller's session (ADR-067 D0, security condition C1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on 2026-12-18 before the fix: one runtime, `send(…, { caller:
 * 'alice' })` then `send(…, { caller: 'bob' })` — Bob's request carried
 * Alice's message and the answer to it in its history. A runtime **is** the
 * session (ADR-020 D1); the caller (ADR-066 R1) travelled with the call only.
 *
 * The fix: the first call that touches the session fixes its holder, and any
 * other caller — or a call that mixes with and without one — is refused
 * before a provider is reached, without naming either identity. `reset()`
 * ends the session: the journal goes with the holder.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../../../src/runtime';
import { MockProvider } from '../../../src/runtime/providers/mock';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import { SessionConversation } from '../../../src/runtime/session/conversation';
import { PersonaSessionBinding } from '../../../src/runtime/session/binding';
import { DEFAULT_MEMORY_SETTINGS } from '../../../src/compose/session-settings';
import { parseAnalysed } from '../../helpers/analysed';

function build(source = 'persona A { intent: "x" memory { see: session } }') {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const provider = new MockProvider();
  const sent: GenerationRequest[] = [];
  vi.spyOn(provider, 'generateResponse').mockImplementation(
    async (request: GenerationRequest) => {
      sent.push(request);
      return {
        content: `answer#${sent.length}`,
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      } satisfies GenerationResponse;
    }
  );
  const runtime = createRuntime({});
  runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  const activated = runtime.activate('A');
  if (!activated.ok) throw activated.error;
  return { runtime, sent, program: parsed.value.program };
}

describe('a runtime holds one caller’s conversation', () => {
  it('refuses a second caller before any provider call, and never shows it the first one’s history (S1)', async () => {
    const { runtime, sent } = build();

    const alice = await runtime.send(
      'A',
      'ALICE-PRIVATE: my diagnosis is X',
      {},
      { caller: 'alice' }
    );
    expect(alice.ok).toBe(true);
    expect(sent).toHaveLength(1);

    const bob = await runtime.send('A', 'hello', {}, { caller: 'bob' });

    expect(bob.ok).toBe(false);
    expect(sent).toHaveLength(1);
    const message = bob.ok ? '' : bob.error.message;
    expect(message).toContain('session of another caller');
    // Neither identity is named.
    expect(message).not.toContain('alice');
    expect(message).not.toContain('bob');
    expect(
      sent.flatMap((r) => (r.history ?? []).map((m) => m.content))
    ).not.toContain('hello');
  });

  it('keeps serving the holder', async () => {
    const { runtime, sent } = build();
    for (let i = 0; i < 3; i++) {
      const sentBack = await runtime.send(
        'A',
        `q${i}`,
        {},
        { caller: 'alice' }
      );
      expect(sentBack.ok).toBe(true);
    }
    expect(sent).toHaveLength(3);
  });

  it('refuses mixing calls with and without a caller, either way round', async () => {
    const first = build();
    expect((await first.runtime.send('A', 'host call')).ok).toBe(true);
    expect(
      (await first.runtime.send('A', 'q', {}, { caller: 'alice' })).ok
    ).toBe(false);

    const second = build();
    expect(
      (await second.runtime.send('A', 'q', {}, { caller: 'alice' })).ok
    ).toBe(true);
    expect((await second.runtime.send('A', 'host call')).ok).toBe(false);
  });

  it('refuses a second caller on every path into a persona — a team and a workflow too', async () => {
    const { runtime, sent } = build(
      'persona A { intent: "x" }\n' +
        'team T { members: [A] }\n' +
        'workflow W { input: String  steps: A }'
    );
    expect(
      (await runtime.sendToTeam('T', 'q', {}, { caller: 'alice' })).ok
    ).toBe(true);
    const calls = sent.length;

    expect((await runtime.sendToTeam('T', 'q', {}, { caller: 'bob' })).ok).toBe(
      false
    );
    expect((await runtime.runWorkflow('W', 'q', { caller: 'bob' })).ok).toBe(
      false
    );
    expect(sent).toHaveLength(calls);
  });

  it('starts a new session at reset(): the next caller is served and reads nothing of the last one', async () => {
    const { runtime, sent, program } = build();
    await runtime.send('A', 'ALICE-PRIVATE', {}, { caller: 'alice' });

    runtime.reset();
    runtime.load(program);
    runtime.activate('A');
    const bob = await runtime.send('A', 'hello', {}, { caller: 'bob' });

    expect(bob.ok).toBe(true);
    const bobRequest = sent[sent.length - 1]!;
    expect(JSON.stringify(bobRequest)).not.toContain('ALICE-PRIVATE');
  });
});

describe('the cache key holds the holder (defence in depth)', () => {
  it('never serves one holder an answer cached for another, even if the cache outlived the session', () => {
    const conversation = new SessionConversation();
    const binding = new PersonaSessionBinding(
      'A',
      {
        memory: DEFAULT_MEMORY_SETTINGS,
        share: null,
        cache: {
          mode: 'exact',
          ttl: { kind: 'DurationLiteral', value: 10, unit: 'm' } as never,
          ttlMs: 600_000,
          equivalence: null,
        },
      },
      { conversation, knowledge: null, longTerm: null }
    );
    const request = { provider: 'mock', prompt: 'same question', history: [] };

    conversation.claim('alice');
    const alice = binding.cacheKeys(request)!;
    binding.cache(alice, 'alice’s answer');
    // The holder changes while the binding — and its cache — live on.
    conversation.end();
    conversation.claim('bob');
    const bob = binding.cacheKeys(request)!;

    expect(bob.key).not.toBe(alice.key);
    expect(binding.cached(bob)).toBeNull();
  });
});

describe('SessionConversation.claim', () => {
  it('keeps the holder as a keyed digest, never in clear', () => {
    const session = new SessionConversation();
    session.claim('alice@example.com');

    const digest = session.holderDigest();
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(session)).not.toContain('alice');
  });

  it('carries its key in no serialisation: a logged session cannot be used to recompute a digest', () => {
    const session = new SessionConversation();
    session.claim('alice');

    const serialised = JSON.stringify(session);
    expect(serialised).not.toContain('holderKey');
    expect(serialised).not.toContain('"Buffer"');
    expect(Object.keys(session)).not.toContain('holderKey');
  });

  it('keys the digest per session: the same caller has two digests in two runtimes', () => {
    const one = new SessionConversation();
    const two = new SessionConversation();
    one.claim('alice');
    two.claim('alice');

    expect(one.holderDigest()).not.toBe(two.holderDigest());
  });

  it('is released by end(), with the journal', () => {
    const session = new SessionConversation();
    session.claim('alice');
    session.append('A', {
      id: 'm1',
      from: null,
      to: 'A',
      content: 'x',
      metadata: {},
      timestamp: new Date(0),
    });

    session.end();

    expect(session.all()).toEqual([]);
    expect(session.holderDigest()).toBeNull();
    expect(() => session.claim('bob')).not.toThrow();
  });
});
