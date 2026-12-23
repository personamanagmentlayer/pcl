/**
 * The registry's in-process full-text ranker (ADR-074 D6): BM25 over the
 * searchable fields of an artefact, used by the memory and JSON-file backends.
 * SQLite (FTS5), PostgreSQL (`tsvector`), MongoDB (`$text`) and Elasticsearch
 * rank in their own engine with the same fields and weights.
 *
 * Also the one place a search query is read: `searchTerms` splits it into
 * terms and bounds it, for every backend, so no engine's query syntax
 * (`NEAR`, `name:`, `-`, `"`, `*`, `OR`) is ever reached by user input.
 *
 * @module @pcl/registry/search/lexical
 */

import type { Result } from '../../types';
import { Err, ErrorCode, Ok } from '../../types';
import type {
  Artifact,
  QueryFilter,
  SearchCriteria,
  SearchResult,
} from '../interfaces';

export type SearchField = NonNullable<SearchCriteria['fields']>[number];

/** What a search without `fields` matches: everything but the source. */
export const DEFAULT_SEARCH_FIELDS: readonly SearchField[] = [
  'name',
  'description',
  'tags',
  'skills',
  'keywords',
];

/** Field weights, shared by every engine (ADR-074 D3). */
export const FIELD_WEIGHTS: Readonly<Record<SearchField, number>> = {
  name: 10,
  description: 3,
  tags: 2,
  skills: 2,
  keywords: 2,
  source: 1,
};

/** Bounds of a query: beyond them it is refused, never truncated. */
export const MAX_QUERY_LENGTH = 256;
export const MAX_QUERY_TERMS = 16;

/** Case-folded words: runs of letters and digits, after NFC. */
export function tokenize(text: string): string[] {
  return (
    text
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/**
 * The terms of a query, or the reason it is refused. Every engine matches
 * these as plain words — all of them, the last as a prefix — so punctuation
 * a query language would read as an operator is only ever a separator.
 */
export function searchTerms(query: string): Result<string[]> {
  if (query.length > MAX_QUERY_LENGTH) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `A search query is at most ${MAX_QUERY_LENGTH} characters`,
    });
  }
  const terms = tokenize(query);
  if (terms.length === 0) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'A search needs at least one word; to list artifacts, use a list instead',
    });
  }
  if (terms.length > MAX_QUERY_TERMS) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message: `A search query has at most ${MAX_QUERY_TERMS} words`,
    });
  }
  return Ok(terms);
}

/**
 * The search corpus (ADR-074, security review of 2026-12-19): published and
 * not deleted, for everyone. Drafts are never searched, only listed.
 *
 * Why not "what the principal may read": BM25 and Elasticsearch rank with
 * statistics over the whole table or index (document frequency, average
 * length), whatever a query filters out. A draft holding a rare word would
 * shift the scores of public results — an oracle on drafts the reader cannot
 * see. Keeping every unpublished artefact out of every index and every
 * statistic closes it, on every engine at once.
 *
 * A filter asking for drafts or deleted artefacts is refused, never
 * silently widened or narrowed.
 */
export function searchCorpusFilter(
  filter: QueryFilter | undefined
): Result<QueryFilter> {
  if (filter?.published === false || filter?.deleted === true) {
    return Err({
      code: ErrorCode.VALIDATION_ERROR,
      message:
        'Search covers published artifacts only; list drafts and deleted artifacts instead',
    });
  }
  return Ok({ ...filter, published: true, deleted: false });
}

/** Whether an artefact belongs in a search index (see `searchCorpusFilter`). */
export function isSearchable(
  artifact: Pick<Artifact, 'published' | 'deleted'>
): boolean {
  return artifact.published && !artifact.deleted;
}

/** The text of one searchable field of an artefact. */
export function fieldText(artifact: Artifact, field: SearchField): string {
  switch (field) {
    case 'name':
      return artifact.metadata.name;
    case 'description':
      return artifact.metadata.description ?? '';
    case 'tags':
      return artifact.metadata.tags.join(' ');
    case 'skills':
      return (artifact.metadata.skills ?? []).join(' ');
    case 'keywords':
      return (artifact.metadata.keywords ?? []).join(' ');
    case 'source':
      return artifact.source;
  }
}

/** Levenshtein distance at most 1, without building a matrix. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Whether one document word answers one query term. */
function answers(
  token: string,
  term: string,
  prefix: boolean,
  fuzzy: boolean
): boolean {
  if (token === term) return true;
  if (prefix && token.startsWith(term)) return true;
  return fuzzy && term.length >= 5 && withinOneEdit(token, term);
}

const K1 = 1.2;
const B = 0.75;

/** Total code-unit order: two identical searches rank identically. */
function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The field's text, HTML-escaped, with each matching word in `<mark>`. */
function highlighted(
  text: string,
  terms: readonly string[],
  fuzzy: boolean
): string {
  const normalized = text.normalize('NFC');
  let out = '';
  let last = 0;
  for (const match of normalized.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    const at = match.index;
    const token = word.toLowerCase();
    const hit = terms.some((term, index) =>
      answers(token, term, index === terms.length - 1, fuzzy)
    );
    if (!hit) continue;
    out += escapeHtml(normalized.slice(last, at));
    out += `<mark>${escapeHtml(word)}</mark>`;
    last = at + word.length;
  }
  return out + escapeHtml(normalized.slice(last));
}

/**
 * The highlights of one artefact for a query, from its stored text: what the
 * manager attaches to a search engine's hit after re-reading it, so a snippet
 * never comes from an index copy that may be stale.
 */
export function highlightsFor(
  artifact: Artifact,
  criteria: SearchCriteria
): Result<Record<string, string[]>> {
  const terms = searchTerms(criteria.query);
  if (!terms.ok) return terms;
  const fuzzy = criteria.fuzzy === true;
  const highlights: Record<string, string[]> = {};
  for (const field of criteria.fields ?? DEFAULT_SEARCH_FIELDS) {
    const marked = highlighted(fieldText(artifact, field), terms.value, fuzzy);
    if (marked.includes('<mark>')) highlights[field] = [marked];
  }
  return Ok(highlights);
}

/**
 * Counts what `rankLexically` would rank, before the page is cut: the total a
 * paginated search reports.
 */
export function countLexically(
  artifacts: readonly Artifact[],
  criteria: SearchCriteria
): Result<number> {
  const ranked = rankLexically(artifacts, {
    ...criteria,
    pagination: undefined,
  });
  return ranked.ok ? Ok(ranked.value.length) : ranked;
}

/**
 * Ranks `artifacts` — already filtered by the caller (type, tags, access,
 * …) — against `criteria.query` and cuts the page. Every term must match a
 * searched field; the last may be a prefix. Raw BM25 scores, highest first,
 * ties by id.
 */
export function rankLexically(
  artifacts: readonly Artifact[],
  criteria: SearchCriteria
): Result<SearchResult[]> {
  const terms = searchTerms(criteria.query);
  if (!terms.ok) return terms;
  const fields = criteria.fields ?? DEFAULT_SEARCH_FIELDS;
  const fuzzy = criteria.fuzzy === true;

  const documents = artifacts.map((artifact) => ({
    artifact,
    fields: fields.map((field) => ({
      field,
      tokens: tokenize(fieldText(artifact, field)),
    })),
  }));
  const count = documents.length;
  const averageLength = new Map<SearchField, number>();
  for (const field of fields) {
    const total = documents.reduce(
      (sum, doc) =>
        sum + (doc.fields.find((f) => f.field === field)?.tokens.length ?? 0),
      0
    );
    averageLength.set(field, count === 0 ? 0 : total / count);
  }

  const frequency = (tokens: readonly string[], index: number): number =>
    tokens.filter((token) =>
      answers(
        token,
        terms.value[index]!,
        index === terms.value.length - 1,
        fuzzy
      )
    ).length;

  const containing = terms.value.map(
    (_, index) =>
      documents.filter((doc) =>
        doc.fields.some((f) => frequency(f.tokens, index) > 0)
      ).length
  );

  const scored: SearchResult[] = [];
  for (const doc of documents) {
    let score = 0;
    let everyTerm = true;
    for (let index = 0; index < terms.value.length; index++) {
      let termScore = 0;
      for (const { field, tokens } of doc.fields) {
        const tf = frequency(tokens, index);
        if (tf === 0) continue;
        const average = averageLength.get(field) || 1;
        termScore +=
          (FIELD_WEIGHTS[field] * (tf * (K1 + 1))) /
          (tf + K1 * (1 - B + (B * tokens.length) / average));
      }
      if (termScore === 0) {
        everyTerm = false;
        break;
      }
      const n = containing[index]!;
      score += Math.log(1 + (count - n + 0.5) / (n + 0.5)) * termScore;
    }
    if (!everyTerm) continue;

    const result: SearchResult = {
      id: doc.artifact.id,
      artifact: doc.artifact,
      score,
      scoreKind: 'bm25',
    };
    if (criteria.highlight) {
      const highlights: Record<string, string[]> = {};
      for (const { field } of doc.fields) {
        const text = fieldText(doc.artifact, field);
        const marked = highlighted(text, terms.value, fuzzy);
        if (marked.includes('<mark>')) highlights[field] = [marked];
      }
      result.highlights = highlights;
    }
    scored.push(result);
  }

  // `sort`, when given, orders first; relevance and then the id break ties.
  const sorted = criteria.sort;
  const sortValue = (artifact: Artifact): string | number => {
    if (!sorted) return 0;
    switch (sorted.field) {
      case 'name':
        return artifact.metadata.name;
      case 'createdAt':
        return new Date(artifact.createdAt).getTime();
      case 'updatedAt':
        return new Date(artifact.updatedAt).getTime();
      case 'downloads':
        return artifact.stats.downloads;
      case 'stars':
        return artifact.stats.stars;
      case 'views':
        return artifact.stats.views;
    }
  };
  scored.sort((a, b) => {
    if (sorted) {
      const left = sortValue(a.artifact!);
      const right = sortValue(b.artifact!);
      if (left !== right) {
        const ascending = left < right ? -1 : 1;
        return sorted.order === 'asc' ? ascending : -ascending;
      }
    }
    return b.score - a.score || byId(a.id!, b.id!);
  });
  const page = criteria.pagination
    ? scored.slice(
        criteria.pagination.offset,
        criteria.pagination.offset + criteria.pagination.limit
      )
    : scored;
  return Ok(page);
}
