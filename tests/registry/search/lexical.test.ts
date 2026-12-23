/**
 * The in-process BM25 ranker (ADR-074 D6) and the one query reader every
 * backend shares.
 *
 * Before it, a search without Elasticsearch kept every artefact whose fields
 * contained the query as a substring and scored each 1.0: no ranking, and
 * the order was whatever the backend listed.
 */

import { describe, expect, it } from 'vitest';
import type { Artifact } from '../../../src/registry/interfaces';
import { ArtifactType } from '../../../src/registry/interfaces';
import {
  countLexically,
  highlightsFor,
  isSearchable,
  rankLexically,
  searchCorpusFilter,
  searchTerms,
  tokenize,
} from '../../../src/registry/search/lexical';

let next = 0;
function artifact(
  name: string,
  fields: Partial<Artifact['metadata']> & { source?: string } = {}
): Artifact {
  const { source, ...metadata } = fields;
  const now = new Date('2026-12-19T00:00:00Z');
  return {
    id: `id-${String(next++).padStart(3, '0')}`,
    type: ArtifactType.PERSONA,
    metadata: { name, version: '1.0.0', tags: [], ...metadata },
    source: source ?? `persona ${name} {}`,
    stats: { downloads: 0, stars: 0, views: 0 },
    createdAt: now,
    updatedAt: now,
    published: true,
    deleted: false,
  };
}

const corpus = [
  artifact('Data Analyst', { description: 'Reads tables and reports' }),
  artifact('Report Writer', { description: 'Writes the analyst report' }),
  artifact('Security Auditor', {
    description: 'Audits code',
    tags: ['security', 'audit'],
  }),
  artifact('Gardener', { description: 'Grows tomatoes' }),
];

describe('rankLexically', () => {
  it('ranks a name match above a description match, with distinct scores', () => {
    const ranked = rankLexically(corpus, { query: 'analyst' });
    if (!ranked.ok) throw new Error(ranked.error.message);
    expect(ranked.value.map((r) => r.artifact!.metadata.name)).toEqual([
      'Data Analyst',
      'Report Writer',
    ]);
    const [first, second] = ranked.value;
    expect(first!.score).toBeGreaterThan(second!.score);
    expect(first!.scoreKind).toBe('bm25');
    expect(new Set(ranked.value.map((r) => r.score)).size).toBe(2);
  });

  it('requires every word, and reads the last one as a prefix', () => {
    const both = rankLexically(corpus, { query: 'security aud' });
    expect(both.ok && both.value.map((r) => r.artifact!.metadata.name)).toEqual(
      ['Security Auditor']
    );
    const none = rankLexically(corpus, { query: 'security tomatoes' });
    expect(none.ok && none.value).toEqual([]);
  });

  it('matches only the fields named', () => {
    const byName = rankLexically(corpus, { query: 'report', fields: ['name'] });
    expect(
      byName.ok && byName.value.map((r) => r.artifact!.metadata.name)
    ).toEqual(['Report Writer']);
  });

  it('never searches the source unless asked', () => {
    const hidden = [
      artifact('Plain', { source: 'persona Plain { intent: "zebra" }' }),
    ];
    expect(rankLexically(hidden, { query: 'zebra' })).toEqual({
      ok: true,
      value: [],
    });
    const asked = rankLexically(hidden, { query: 'zebra', fields: ['source'] });
    expect(asked.ok && asked.value).toHaveLength(1);
  });

  it('tolerates one edit on a long word with fuzzy, and only then', () => {
    expect(rankLexically(corpus, { query: 'gardner' })).toEqual({
      ok: true,
      value: [],
    });
    const fuzzy = rankLexically(corpus, { query: 'gardner', fuzzy: true });
    expect(
      fuzzy.ok && fuzzy.value.map((r) => r.artifact!.metadata.name)
    ).toEqual(['Gardener']);
  });

  it('breaks equal scores by id, so two identical searches agree', () => {
    const twins = [artifact('Twin'), artifact('Twin')].reverse();
    const once = rankLexically(twins, { query: 'twin' });
    const again = rankLexically([...twins].reverse(), { query: 'twin' });
    if (!once.ok || !again.ok) throw new Error('ranking failed');
    expect(once.value.map((r) => r.id)).toEqual(again.value.map((r) => r.id));
    expect(once.value[0]!.id! < once.value[1]!.id!).toBe(true);
  });

  it('cuts the page after ranking', () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      artifact(`Agent ${i}`, {
        description: i === 4 ? 'agent agent agent' : '',
      })
    );
    const page = rankLexically(many, {
      query: 'agent',
      pagination: { offset: 0, limit: 1 },
    });
    expect(page.ok && page.value.map((r) => r.artifact!.metadata.name)).toEqual(
      ['Agent 4']
    );
  });

  it('orders by sort first when asked, relevance breaking ties', () => {
    const items = [
      artifact('Alpha analyst', { description: 'analyst analyst' }),
      artifact('Beta analyst'),
    ];
    items[0]!.stats.downloads = 1;
    items[1]!.stats.downloads = 9;
    const sorted = rankLexically(items, {
      query: 'analyst',
      sort: { field: 'downloads', order: 'desc' },
    });
    expect(
      sorted.ok && sorted.value.map((r) => r.artifact!.metadata.name)
    ).toEqual(['Beta analyst', 'Alpha analyst']);
  });

  it('highlights matching words in escaped text', () => {
    const tricky = [artifact('<b>Analyst</b>', { description: 'x & analyst' })];
    const result = rankLexically(tricky, { query: 'analyst', highlight: true });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value[0]!.highlights).toEqual({
      name: ['&lt;b&gt;<mark>Analyst</mark>&lt;/b&gt;'],
      description: ['x &amp; <mark>analyst</mark>'],
    });
  });
});

describe('searchTerms — one reader for every engine', () => {
  it('reads query-language syntax as plain words', () => {
    for (const [query, words] of [
      ['NEAR(a b)', ['near', 'a', 'b']],
      ['name:secret', ['name', 'secret']],
      ['"quoted" -minus *star', ['quoted', 'minus', 'star']],
      ['a OR b', ['a', 'or', 'b']],
      ['$where 1', ['where', '1']],
    ] as const) {
      expect(searchTerms(query)).toEqual({ ok: true, value: words });
    }
  });

  it('refuses a query with no word, too long, or with too many words', () => {
    for (const query of [
      '',
      '   ',
      '!!! ---',
      'x'.repeat(257),
      'w '.repeat(17),
    ]) {
      const read = searchTerms(query);
      expect(!read.ok && read.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('folds case and composes accents (NFC)', () => {
    expect(tokenize('CAFÉ Café')).toEqual(['café', 'café']);
  });
});

describe('the search corpus — published and not deleted, for everyone', () => {
  it('forces published and live, and refuses asking for drafts or deleted', () => {
    expect(searchCorpusFilter({ type: ArtifactType.PERSONA })).toEqual({
      ok: true,
      value: { type: 'persona', published: true, deleted: false },
    });
    for (const filter of [{ published: false }, { deleted: true }]) {
      const refused = searchCorpusFilter(filter);
      expect(!refused.ok && refused.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('leaves public scores byte for byte unchanged when a draft with a rare word comes or goes', () => {
    const public_ = [
      artifact('Quasar Analyst', { description: 'reads quasar data' }),
      artifact('Plain Analyst', { description: 'reads data' }),
    ];
    const draft = {
      ...artifact('Secret', { description: 'quasar quasar quasar' }),
      published: false,
    };
    const rank = (corpus: Artifact[]) =>
      rankLexically(corpus.filter(isSearchable), { query: 'quasar' });

    const without = rank(public_);
    const withDraft = rank([...public_, draft]);
    expect(withDraft).toEqual(without);
    if (!without.ok) throw new Error(without.error.message);
    expect(without.value.map((r) => r.artifact!.metadata.name)).toEqual([
      'Quasar Analyst',
    ]);
  });
});

describe('highlightsFor and countLexically', () => {
  it('highlights from the stored artefact, escaped', () => {
    const one = artifact('Analyst <x>', { description: 'an analyst' });
    expect(highlightsFor(one, { query: 'analyst' })).toEqual({
      ok: true,
      value: {
        name: ['<mark>Analyst</mark> &lt;x&gt;'],
        description: ['an <mark>analyst</mark>'],
      },
    });
  });

  it('counts every match, not the page', () => {
    expect(
      countLexically(corpus, {
        query: 'analyst',
        pagination: { offset: 0, limit: 1 },
      })
    ).toEqual({ ok: true, value: 2 });
  });
});
