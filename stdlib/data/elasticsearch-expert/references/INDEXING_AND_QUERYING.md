# Elasticsearch: Mapping, Querying, Lifecycle and Shard Sizing

Read this when relevance is wrong, when a query is slow, or when the cluster's
shape needs a decision. The SKILL.md body shows the client calls; this file
covers the four things that actually determine whether a cluster behaves:
mapping and analysis, query versus filter context, index lifecycle, and shard
sizing.

## Mapping and analysis

A field's type decides what you can do with it, and it is **immutable** once
data is indexed. Changing a mapping means reindexing.

- **`text` is analysed; `keyword` is not.** `text` is broken into terms for
  full-text matching and cannot be used for exact matching, sorting or
  aggregating (without enabling fielddata, which you should not). `keyword` is
  stored whole and is what you aggregate, sort, filter and group on.
- Most human-readable fields want **both**, which is what a multi-field gives
  you - this is also what dynamic mapping produces for a string:

```json
PUT /articles
{
  "settings": { "number_of_shards": 1, "number_of_replicas": 1 },
  "mappings": {
    "dynamic": "strict",
    "properties": {
      "title":      { "type": "text", "analyzer": "english",
                      "fields": { "raw": { "type": "keyword", "ignore_above": 256 } } },
      "body":       { "type": "text", "analyzer": "english" },
      "author":     { "type": "keyword" },
      "tags":       { "type": "keyword" },
      "status":     { "type": "keyword" },
      "views":      { "type": "integer" },
      "created_at": { "type": "date" },
      "location":   { "type": "geo_point" }
    }
  }
}
```

- **`"dynamic": "strict"` is the setting that saves clusters.** Left on the
  default, one request with a free-form object creates a field per key - a
  mapping explosion that bloats the cluster state and eventually refuses
  writes. Use `strict` (reject the document), or `false` (store but do not
  index), or `runtime` fields for the query-time-only case.
- `ignore_above` on a keyword prevents a 50 KB string from being indexed as a
  single term.
- Disable `index` on fields you only retrieve, and `doc_values` on fields you
  never sort or aggregate - the savings on a large index are real.

**Analysis** is a three-stage pipeline: character filters → tokenizer → token
filters. The same chain runs at index time and at search time, which is why a
mismatch between them is a classic cause of "the document exists but does not
match". Test the chain directly instead of guessing:

```json
GET /articles/_analyze
{ "field": "title", "text": "Running the Analyzers" }
```

Practical choices: the language analyzers (`english`, `french`) give stemming
and stopwords; a custom analyzer with `lowercase` + `asciifolding` handles
accent-insensitive matching; an `edge_ngram` analyzer at index time with a
plain analyzer at _search_ time gives autocomplete without matching every
prefix of the query (`search_analyzer` exists for exactly this); a `normalizer`
does the same lowercasing job for a `keyword` field.

## Query versus filter context

This distinction is the single biggest lever on query performance.

- **Query context** computes a relevance `_score`. Use it for the part of the
  request a human would call "search".
- **Filter context** answers yes/no, computes no score, and is **cached** in the
  node query cache. Use it for every structured restriction: dates, status,
  tenant id, ranges, terms.

In a `bool` query: `must` and `should` run in query context; `filter` and
`must_not` run in filter context.

```json
GET /articles/_search
{
  "query": {
    "bool": {
      "must":   [ { "match": { "body": "shard allocation" } } ],
      "filter": [
        { "term":  { "status": "published" } },
        { "terms": { "tags": ["ops", "search"] } },
        { "range": { "created_at": { "gte": "now-90d/d" } } }
      ],
      "must_not": [ { "term": { "author": "bot" } } ],
      "should":  [ { "match_phrase": { "title": "shard allocation" } } ],
      "minimum_should_match": 0
    }
  },
  "_source": ["title", "author", "created_at"],
  "size": 20
}
```

Notes on the query types that get misused:

- `term` does **not** analyse its input, `match` does. `term` on a `text`
  field matches only if the token happens to be identical to the raw value -
  the most common "why does this return nothing".
- `match_phrase` needs positions (on by default for `text`) and respects slop.
- `multi_match` with `type: best_fields` and per-field boosts (`"title^3"`) is
  the normal entry point for a search box; `cross_fields` when the terms are
  spread across fields such as first and last name.
- Leading-wildcard (`*foo`) and unbounded `regexp` queries scan the whole term
  dictionary. Use a `wildcard` field type, an `edge_ngram` index, or the
  `search_as_you_type` field instead.
- `_source` filtering and `fields` reduce transfer; `docvalue_fields` is
  cheaper still for keyword and numeric values.

**Paging.** `from`/`size` is capped by `index.max_result_window` (10 000) and
costs `from + size` per shard. For deep paging use `search_after` with a Point
In Time, which is stable against concurrent writes:

```json
POST /articles/_pit?keep_alive=2m

GET /_search
{
  "pit": { "id": "<pit-id>", "keep_alive": "2m" },
  "size": 100,
  "sort": [ { "created_at": "desc" }, { "_shard_doc": "asc" } ],
  "search_after": [ 1714521600000, 42 ]
}
```

**Diagnosis.** `_validate/query?explain` for syntax, `_explain` for why one
document scored what it did, and `_search?profile=true` for where the time
went per shard and per query clause.

## Aggregations

Aggregations run over the query's result set, so filter first. Terms
aggregations are approximate on multi-shard indices: each shard returns its own
top `size * 1.5 + 10` (the `shard_size`), so a globally frequent term that is
thin on one shard can be undercounted. Raise `shard_size` when
`doc_count_error_upper_bound` is non-zero and accuracy matters.

Prefer `composite` aggregations for paging through all buckets, and
`date_histogram` with `calendar_interval` (not `fixed_interval`) when month
boundaries must be real months. `cardinality` is HyperLogLog++ - approximate by
design, with `precision_threshold` as the dial.

## Index lifecycle

Time-series data (logs, metrics, events) should never go into one growing
index. Use a **data stream** backed by an index template plus an ILM policy:

```json
PUT /_ilm/policy/logs-policy
{
  "policy": {
    "phases": {
      "hot": {
        "actions": {
          "rollover": { "max_primary_shard_size": "30gb", "max_age": "1d" }
        }
      },
      "warm": {
        "min_age": "7d",
        "actions": {
          "forcemerge": { "max_num_segments": 1 },
          "shrink": { "number_of_shards": 1 },
          "allocate": { "require": { "data": "warm" } }
        }
      },
      "cold":   { "min_age": "30d", "actions": { "searchable_snapshot":
                  { "snapshot_repository": "backups" } } },
      "delete": { "min_age": "90d", "actions": { "delete": {} } }
    }
  }
}
```

Points that matter in practice:

- **Roll over on size, not only on time.** `max_primary_shard_size` keeps shard
  size bounded whatever the ingest rate does.
- Deleting a whole index is near-free; `delete_by_query` over a retention
  window rewrites segments and is orders of magnitude more expensive. Retention
  is an index-lifecycle problem, not a query problem.
- Use **component templates** for the shared mapping and settings, composed by
  an index template, so a change lands on the next rollover rather than
  requiring a reindex.
- `_reindex` with a new mapping plus an alias swap is the zero-downtime path
  for a mapping change: index into the new one, verify counts, move the alias
  atomically with `_aliases`.

## Shard sizing and cluster shape

A shard is a Lucene index, with its own memory and file handles. The usual
failure is not too few shards but too many.

- Target **10-50 GB per shard**; 20-40 GB is a safe band for logs, smaller for
  latency-sensitive search.
- Keep **under about 20 shards per GB of heap** on a node, and heap at no more
  than half of RAM and no more than ~31 GB (above that the JVM loses compressed
  object pointers).
- `number_of_shards` is fixed at creation. You can `_split` (multiply) or
  `_shrink` (divide) later, but both rewrite the index - so size on the
  projected volume, not the current one. For a small index, one primary shard
  is correct; for a data stream, one or two primaries per rollover with
  size-based rollover.
- `number_of_replicas` buys availability _and_ read throughput, and can be
  changed at any time. Zero replicas on a production index means data loss on a
  node failure - which is also why a yellow cluster is not "fine".
- A query hits every shard of the target indices, so over-sharding turns one
  user request into hundreds of tasks. Use index patterns and routing to narrow
  the fan-out, and `_cat/shards?v` plus `_cluster/allocation/explain` when
  shards will not assign.

**Bulk ingest** settings that change the numbers materially: 5-15 MB per bulk
request, `refresh_interval: -1` and `number_of_replicas: 0` during a backfill
(restore both afterwards and `_refresh`), no explicit document ids when you do
not need upsert semantics (an auto-id skips the "does this exist" lookup), and
one bulk thread per data node rather than hundreds of concurrent small writes.
Always inspect the per-item errors in the bulk response: the HTTP status is 200
even when individual documents were rejected.

## Resources

- Elasticsearch reference, current version: https://www.elastic.co/guide/en/elasticsearch/reference/current/index.html
- Query DSL reference: https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl.html
- Mapping and field types: https://www.elastic.co/guide/en/elasticsearch/reference/current/mapping.html
- Text analysis: https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis.html
- Size your shards: https://www.elastic.co/guide/en/elasticsearch/reference/current/size-your-shards.html
- Index lifecycle management: https://www.elastic.co/guide/en/elasticsearch/reference/current/index-lifecycle-management.html
- Tune for search speed and for indexing speed: https://www.elastic.co/guide/en/elasticsearch/reference/current/tune-for-search-speed.html
- Release notes: https://www.elastic.co/guide/en/elasticsearch/reference/current/es-release-notes.html
