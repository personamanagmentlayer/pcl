---
name: elasticsearch-expert
version: 2.0.0
description: >-
  Expert-level Elasticsearch, search, ELK stack, and full-text search. Use when the user
  mentions search, ELK, Logstash, Kibana, or full text search.
category: data
license: Apache-2.0
tags: [elasticsearch, search, elk, logstash, kibana, full-text-search]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python:*, python3:*, pip:*, pytest:*)
---

# Elasticsearch Expert

Expert guidance for Elasticsearch, search optimization, ELK stack, and distributed search systems.

## Core Concepts

- Full-text search and inverted indexes
- Document-oriented storage
- RESTful API
- Distributed architecture with sharding
- ELK stack (Elasticsearch, Logstash, Kibana)
- Aggregations and analytics

## Index Management

```python
from elasticsearch import Elasticsearch

es = Elasticsearch(['http://localhost:9200'])

# Create index with mapping
mapping = {
    "mappings": {
        "properties": {
            "title": {"type": "text", "analyzer": "english"},
            "content": {"type": "text"},
            "author": {"type": "keyword"},
            "created_at": {"type": "date"},
            "views": {"type": "integer"}
        }
    }
}

es.indices.create(index='articles', body=mapping)

# Index document
doc = {
    "title": "Elasticsearch Guide",
    "content": "Complete guide to Elasticsearch",
    "author": "John Doe",
    "created_at": "2024-01-01",
    "views": 100
}

es.index(index='articles', id=1, body=doc)

# Bulk indexing
from elasticsearch.helpers import bulk

actions = [
    {"_index": "articles", "_id": i, "_source": doc}
    for i, doc in enumerate(documents)
]

bulk(es, actions)
```

## Search Queries

```python
# Full-text search
query = {
    "query": {
        "match": {
            "content": "elasticsearch guide"
        }
    }
}

results = es.search(index='articles', body=query)

# Boolean query
bool_query = {
    "query": {
        "bool": {
            "must": [
                {"match": {"content": "elasticsearch"}}
            ],
            "filter": [
                {"range": {"views": {"gte": 100}}}
            ],
            "should": [
                {"term": {"author": "john-doe"}}
            ],
            "must_not": [
                {"term": {"status": "draft"}}
            ]
        }
    }
}

# Multi-match query
multi_match = {
    "query": {
        "multi_match": {
            "query": "elasticsearch guide",
            "fields": ["title^2", "content"],  # Boost title
            "type": "best_fields"
        }
    }
}

# Fuzzy search
fuzzy = {
    "query": {
        "fuzzy": {
            "title": {
                "value": "elasticseerch",
                "fuzziness": "AUTO"
            }
        }
    }
}
```

## Aggregations

```python
# Aggregation query
agg_query = {
    "aggs": {
        "authors": {
            "terms": {
                "field": "author",
                "size": 10
            }
        },
        "avg_views": {
            "avg": {
                "field": "views"
            }
        },
        "views_histogram": {
            "histogram": {
                "field": "views",
                "interval": 100
            }
        },
        "date_histogram": {
            "date_histogram": {
                "field": "created_at",
                "calendar_interval": "month"
            }
        }
    }
}

result = es.search(index='articles', body=agg_query)
```

## Best Practices

- Design mappings carefully
- Use appropriate analyzers
- Implement proper sharding strategy
- Monitor cluster health
- Use bulk operations
- Implement pagination with search_after
- Cache frequently used queries

## Anti-Patterns

- **Deep pagination with `from`/`size`.** Each shard must collect `from + size`
  hits, and `index.max_result_window` caps it at 10 000 anyway. Use
  `search_after` with a Point In Time for stable, cheap paging; reserve
  `from`/`size` for the first few pages a human will actually click.
- **Dynamic mapping left on for free-form documents.** One request with
  arbitrary keys creates a field per key - a mapping explosion that bloats the
  cluster state and eventually refuses writes. Set `"dynamic": "strict"` (or
  `false`) on the mapping, declare the fields you query, and use runtime fields
  for the occasional ad-hoc one.
- **Structured conditions in query context.** `must` scores; `filter` does not
  and is cached. Move every status, tenant, range and date restriction into
  `filter` (or `must_not`) and leave only the genuine relevance clauses in
  `must`/`should` - this is usually the single largest latency win available.
- **`term` on a `text` field.** `term` does not analyse its input, so it
  matches only if the indexed token is byte-identical to the value supplied.
  Use `match` for analysed text, and index a `keyword` sub-field for the exact
  matching, sorting and aggregating.
- **Leading-wildcard and unbounded `regexp` queries.** `*error*` scans the
  whole term dictionary. Index what you need to search: an `edge_ngram`
  analyzer (with a plain `search_analyzer`) for autocomplete, a `wildcard`
  field type for log-style contains queries.
- **No replica shards in production.** Zero replicas means a node failure is
  data loss, which is also why a yellow cluster is not "fine". Keep at least
  one replica, and remember that replicas also serve reads.
- **Over-sharding.** A shard is a Lucene index with its own memory and file
  handles, and every search fans out to all of them. Target 10-50 GB per
  primary shard, roughly 20 shards per GB of heap at most, and one primary for
  a small index - `number_of_shards` cannot be changed later without `_split`,
  `_shrink` or a reindex.
- **One ever-growing index for time-series data.** Use a data stream with an
  index template and an ILM policy that rolls over on
  `max_primary_shard_size`, then warms, freezes and deletes. Dropping an index
  is near-free, while `delete_by_query` over a retention window rewrites
  segments.
- **Ignoring yellow and red cluster status.** Yellow means unassigned replicas,
  red means unassigned primaries and therefore missing data in results.
  Diagnose with `_cat/shards?v` and `_cluster/allocation/explain` instead of
  waiting.
- **Trusting a `200` from the bulk API.** A bulk response returns HTTP 200 even
  when individual documents were rejected. Inspect `errors` and the per-item
  status, and during a backfill set `refresh_interval: -1` and
  `number_of_replicas: 0`, restoring both afterwards.
- **Terms aggregation counts taken as exact.** On a multi-shard index they are
  approximate; check `doc_count_error_upper_bound` and raise `shard_size`, or
  use a `composite` aggregation when you need every bucket.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Indexing and Querying](references/INDEXING_AND_QUERYING.md) - mapping and
  text analysis, query versus filter context and the query types that get
  misused, aggregation accuracy, index lifecycle management and data streams,
  shard sizing and bulk ingest settings.

## Resources

- Elasticsearch reference: https://www.elastic.co/guide/en/elasticsearch/reference/current/index.html
- Query DSL: https://www.elastic.co/guide/en/elasticsearch/reference/current/query-dsl.html
- Mapping and field types: https://www.elastic.co/guide/en/elasticsearch/reference/current/mapping.html
- Text analysis: https://www.elastic.co/guide/en/elasticsearch/reference/current/analysis.html
- Size your shards: https://www.elastic.co/guide/en/elasticsearch/reference/current/size-your-shards.html
- Index lifecycle management: https://www.elastic.co/guide/en/elasticsearch/reference/current/index-lifecycle-management.html
- Tune for search speed: https://www.elastic.co/guide/en/elasticsearch/reference/current/tune-for-search-speed.html
- Release notes: https://www.elastic.co/guide/en/elasticsearch/reference/current/es-release-notes.html
