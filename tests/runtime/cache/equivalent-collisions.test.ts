/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `cache: equivalent(…)`: hits on what the file declares equivalent,
 * never on a different request (ADR-067 D8, security condition C3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two corpora, measured rather than asserted:
 *
 *   - pairs that differ only by what a declaration folds — they must share an
 *     answer, and the hit rate is counted;
 *   - pairs the security review of 2026-12-18 found merged by a wider
 *     normalisation (NFKC, punctuation stripping, whitespace collapsing,
 *     politeness anywhere) and the 30-word substitution a 0.95 threshold
 *     would have replayed — they must never share one.
 *
 * Then the same through a persona: the one invocation path replays an
 * equivalent request without calling the provider, and says so.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { describe, expect, it, vi } from 'vitest';
import { parse } from '../../../src/parser';
import { createRuntime, type RuntimeEvent } from '../../../src/runtime';
import { MockProvider } from '../../../src/runtime/providers/mock';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../../src/runtime/providers';
import { canonicalPrompt } from '../../../src/runtime/cache/equivalence';
import { PersonaSessionBinding } from '../../../src/runtime/session/binding';
import { SessionConversation } from '../../../src/runtime/session/conversation';
import {
  DEFAULT_MEMORY_SETTINGS,
  type EquivalenceSettings,
} from '../../../src/compose/session-settings';

const EVERY_FOLD: EquivalenceSettings = {
  fold: ['case', 'space', 'politeness', 'terminal', 'width'],
  ignore: ['the', 'a', 'an'],
  synonyms: [
    ['summarize', 'summarise', 'sum up'],
    ['email', 'e-mail'],
  ],
};

const canonical = (text: string, settings = EVERY_FOLD) =>
  canonicalPrompt(text, settings)?.canonical ?? null;

/** Pairs that must never be one request, whatever is declared. */
const DIFFERENT: readonly (readonly [string, string])[] = [
  ['deploy staging to production', 'deploy production to staging'],
  ['compute 2³', 'compute 23'],
  ['x² + y²', 'x2 + y2'],
  ['ﬁle', 'file'],
  ['Ⅳ', 'iv'],
  ['①', '1'],
  ["Let's eat, grandma", "Let's eat grandma"],
  ['6 / 3', '6 * 3'],
  ['search "foo bar"', 'search foo bar'],
  ['-5 degrees', '5 degrees'],
  ['(not) recommended', 'not recommended'],
  ['email the SVP', 'email the'],
  // Politeness is folded at the ends only, never in the middle.
  ['ask the caller to please hold', 'ask the caller to hold'],
  ['email the SVP today', 'email the today'],
  ['explain STP', 'explain'],
  ['cd ..', 'cd'],
  ['cd ..', 'cd .'],
  ['list files in .', 'list files in'],
  ['¿Qué?', 'Qué?'],
  [
    'fix this:\nif x:\n    a()\nb()',
    'fix this:\nif x:\n    a()\n    b()',
  ],
  // Only the depth of the last line differs: inside `if y`, or not.
  [
    'fix this:\nif x:\n    if y:\n        a()\n    b()',
    'fix this:\nif x:\n    if y:\n        a()\n        b()',
  ],
  ['write a note that says thanks', 'write a note that says'],
  ['Delete it?', 'Delete it.'],
  ['Delete it!', 'Delete it'],
  ['is it safe', 'is it not safe'],
  ['call a()', 'call ()'],
  [
    'Please write a detailed summary of the quarterly report for the staging team covering revenue costs hiring plans risks and the roadmap for the next two quarters with numbers',
    'Please write a detailed summary of the quarterly report for the production team covering revenue costs hiring plans risks and the roadmap for the next two quarters with numbers',
  ],
];

/** Pairs a declaration folding everything makes one request. */
const EQUIVALENT: readonly (readonly [string, string])[] = [
  ['Summarize the attached report.', 'please summarize the attached report'],
  ['What is the capital of France?', 'what is the  capital of France?'],
  ['Please summarise the report', 'Sum up report'],
  ['Summarize the report, thanks!', 'Summarize the report'],
  ['ＳＵＭＭＡＲＩＺＥ report', 'summarize report'],
  ['Can you summarize this? Thanks', 'can you summarize this?'],
  ['Merci, résume le rapport', 'résume le rapport'],
  ['Send an e-mail to Bob', 'send email to Bob'],
];

describe('the canonical form', () => {
  it.each(DIFFERENT)(
    'never makes one request of %j and %j',
    (left, right) => {
      expect(canonical(left)).not.toBe(canonical(right));
    }
  );

  it.each(EQUIVALENT)('makes one request of %j and %j', (left, right) => {
    expect(canonical(left)).not.toBeNull();
    expect(canonical(left)).toBe(canonical(right));
  });

  it('keeps a word’s case unless case is declared', () => {
    const noCase: EquivalenceSettings = { ...EVERY_FOLD, fold: ['space'] };
    expect(canonical('rename variable Foo to foo', noCase)).not.toBe(
      canonical('rename variable foo to foo', noCase)
    );
    // Declared: the author said case does not matter, and it no longer does.
    expect(canonical('rename variable Foo to foo')).toBe(
      canonical('rename variable foo to foo')
    );
  });

  it('keeps every rule off that is not declared', () => {
    const nothing: EquivalenceSettings = {
      fold: [],
      ignore: [],
      synonyms: [['summarize', 'sum up']],
    };
    expect(canonical('Summarize the report.', nothing)).toBe(
      'Summarize the report.'
    );
    expect(canonical('  sum up  it  ', nothing)).toBe('summarize  it');
  });

  it('never caches a prompt that folds to nothing', () => {
    const politeOnly: EquivalenceSettings = {
      fold: ['politeness'],
      ignore: ['ok'],
      synonyms: [],
    };
    expect(canonicalPrompt('ok', politeOnly)).toBeNull();
  });

  it('names the rules that changed the prompt', () => {
    expect(
      canonicalPrompt('Please summarise the report.', EVERY_FOLD)?.rules
    ).toEqual(['case', 'politeness', 'terminal', 'ignore', 'synonyms']);
  });

  it('is a pure function: the same text gives the same form a thousand times', () => {
    const forms = new Set(
      Array.from({ length: 1_000 }, () =>
        canonical('  Please, SUMMARISE the   attached report. ')
      )
    );
    expect(forms.size).toBe(1);
  });
});

describe('the cache, measured', () => {
  function binding(equivalence: EquivalenceSettings | null) {
    return new PersonaSessionBinding(
      'A',
      {
        memory: DEFAULT_MEMORY_SETTINGS,
        share: null,
        cache: {
          mode: equivalence === null ? 'exact' : 'equivalent',
          ttl: { kind: 'DurationLiteral', value: 10, unit: 'm' } as never,
          ttlMs: 600_000,
          equivalence,
        },
      },
      {
        conversation: new SessionConversation(),
        knowledge: null,
        longTerm: null,
      }
    );
  }
  const request = (prompt: string) => ({
    provider: 'mock',
    prompt,
    systemPrompt: 'You are a helpdesk.',
    history: [],
  });

  function hitRate(
    pairs: readonly (readonly [string, string])[],
    equivalence: EquivalenceSettings | null
  ): number {
    let hits = 0;
    for (const [left, right] of pairs) {
      const b = binding(equivalence);
      const stored = b.cacheKeys(request(left));
      if (stored === null) continue;
      b.cache(stored, { content: left });
      const keys = b.cacheKeys(request(right));
      if (keys !== null && b.cached(keys) !== null) hits++;
    }
    return hits;
  }

  it('hits on every equivalent pair under equivalent, and on none under exact', () => {
    expect(hitRate(EQUIVALENT, EVERY_FOLD)).toBe(EQUIVALENT.length);
    expect(hitRate(EQUIVALENT, null)).toBe(0);
  });

  it('hits on none of the different pairs', () => {
    // `Foo`/`foo` is left out: under a declared `case` it is one request.
    expect(hitRate(DIFFERENT, EVERY_FOLD)).toBe(0);
  });

  it('reports an equivalent hit as equivalent, and a repeated request as exact', () => {
    const b = binding(EVERY_FOLD);
    const first = b.cacheKeys(request('Summarize the report.'))!;
    b.cache(first, 'answer');

    expect(b.cached(first)?.match).toBe('exact');
    expect(b.cached(b.cacheKeys(request('please summarize report'))!)?.match).toBe(
      'equivalent'
    );
  });
});

describe('through a persona', () => {
  it('replays an equivalent request without a provider call, and announces how it matched', async () => {
    const parsed = parse(
      'persona A {\n' +
        '  intent: "x"\n' +
        '  memory { dedupe: exact }\n' +
        '  cache: equivalent(ttl: 10m, fold: [case, space, politeness, terminal], ignore: ["the"])\n' +
        '}'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const provider = new MockProvider();
    const sent: GenerationRequest[] = [];
    vi.spyOn(provider, 'generateResponse').mockImplementation(
      async (request: GenerationRequest) => {
        sent.push(request);
        return {
          content: 'the summary',
          finishReason: 'stop',
          usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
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
    const persona = runtime.getPersona('A')!;
    const message = (content: string) => ({
      id: `m-${content}`,
      from: null,
      to: null,
      content,
      metadata: {},
      timestamp: new Date(0),
    });

    // `dedupe: exact` collapses the repeated exchange, so the second and the
    // third requests carry the same history and differ only by their prompts.
    await persona.process(message('Summarize the report.'));
    await persona.process(message('Summarize the report.'));
    const calls = sent.length;
    const replayed = await persona.process(
      message('please   SUMMARIZE report')
    );

    expect(replayed.content).toBe('the summary');
    const hits = events.filter((e) => e.type === 'persona:cache-hit');
    expect(sent.length === calls ? hits.length : -1).toBe(1);
    expect(hits[0]).toEqual({
      type: 'persona:cache-hit',
      persona: 'A',
      entry: 2,
      match: 'equivalent',
      // The rules that changed this prompt — it had no period and no "the".
      rules: ['case', 'space', 'politeness'],
      ageMs: expect.any(Number),
    });
    // Content-free: neither prompt, nor answer, nor a digest a reader could test.
    const serialized = JSON.stringify(hits);
    expect(serialized).not.toMatch(/summar|report|[0-9a-f]{64}/i);
  });
});
