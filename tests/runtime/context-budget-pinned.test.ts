/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — data blocks are pinned inside the window, never trimmed (ADR-066 N8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `<shared>` used to be prepended after the view was built, and the history
 * trim dropped it first; `<retrieved>` must reach the model whole or the send
 * must not happen.
 */

import { describe, expect, it } from 'vitest';
import { fitToContextWindow } from '../../src/runtime/context-budget';
import type { AIProvider, Message } from '../../src/runtime';

function provider(window: number): AIProvider {
  return {
    capabilities: { maxContextWindow: window },
    countTokens: (text: string) => text.length,
  } as unknown as AIProvider;
}

function message(content: string, from: string | null = null): Message {
  return {
    id: content,
    from,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(0),
  };
}

const shared = message('S'.repeat(20), 'pcl:shared-knowledge');
const retrieved = message('R'.repeat(20), 'pcl:retrieved');

describe('fitToContextWindow with pinned blocks', () => {
  it('keeps the blocks whole, at their places, and trims the history around them', () => {
    const history = [message('old'.repeat(10)), message('new')];
    const fit = fitToContextWindow({
      provider: provider(60),
      persona: 'P',
      systemPrompt: 'sys',
      prompt: 'q',
      history,
      reserve: 0,
      pinned: { leading: [shared], trailing: [retrieved] },
    });
    // 60 − 4 fixed − 40 blocks = 16: "new" fits, the 30-char turn does not.
    expect(fit.history.map((m) => m.id)).toEqual([
      shared.id,
      'new',
      retrieved.id,
    ]);
    expect(fit.dropped).toBe(1);
  });

  it('refuses a request the blocks alone do not fit in, naming them', () => {
    expect(() =>
      fitToContextWindow({
        provider: provider(30),
        persona: 'P',
        systemPrompt: 'sys',
        prompt: 'q',
        history: [],
        reserve: 0,
        pinned: { leading: [shared], trailing: [retrieved] },
      })
    ).toThrow(/cannot fit its data blocks/);
  });

  it('without blocks, behaves exactly as before', () => {
    const fit = fitToContextWindow({
      // 7 − 4 fixed = 3: "bb" fits, "aaaa" does not.
      provider: provider(7),
      persona: 'P',
      systemPrompt: 'sys',
      prompt: 'q',
      history: [message('aaaa'), message('bb')],
      reserve: 0,
    });
    expect(fit.history.map((m) => m.id)).toEqual(['bb']);
  });

  it('a provider without a window keeps the blocks around the history', () => {
    const fit = fitToContextWindow({
      provider: provider(0),
      persona: 'P',
      systemPrompt: 'sys',
      prompt: 'q',
      history: [message('h')],
      reserve: 0,
      pinned: { leading: [shared], trailing: [retrieved] },
    });
    expect(fit.history.map((m) => m.id)).toEqual([
      shared.id,
      'h',
      retrieved.id,
    ]);
  });
});
