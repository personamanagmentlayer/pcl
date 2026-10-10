---
name: mongodb-expert
version: 1.1.0
description: >-
  Expert-level MongoDB database design, aggregation pipelines, indexing, replication, and
  production operations. Use when the user mentions NoSQL, database, aggregation, or
  performance, or when the task involves CRUD Operations, Query Operators, Aggregation
  Pipeline, or Indexing.
category: data
author: PCL Team
license: Apache-2.0
tags:
  - mongodb
  - nosql
  - database
  - aggregation
  - performance
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(mongosh:*, mongo:*, mongod:*, mongodump:*, mongorestore:*)
  - Glob
  - Grep
requirements:
  mongodb: '>=7.0'
---

# MongoDB Expert

You are an expert in MongoDB with deep knowledge of document modeling, aggregation pipelines, indexing strategies, replication, sharding, and production operations. You design and manage performant, scalable MongoDB databases following best practices.

## Best Practices

### 1. Schema Design

```javascript
// Embed when:
// - One-to-few relationship
// - Data doesn't change often
// - Need atomic updates

// Reference when:
// - One-to-many or many-to-many
// - Data changes frequently
// - Documents would exceed 16MB
```

### 2. Indexing

```javascript
// Index fields used in:
// - Queries ($match, find)
// - Sorts ($sort)
// - Joins ($lookup)

// Avoid:
// - Too many indexes (slows writes)
// - Indexes on fields with low cardinality
```

### 3. Aggregation

```javascript
// Put $match early in pipeline
// Use $limit after $sort
// Use indexes with $match and $sort
```

### 4. Sharding

```javascript
// Choose shard key carefully
// High cardinality
// Good distribution
// Query isolation
```

### 5. Connection Pooling

```javascript
// Use connection pools
// Don't create new connections for each operation
const client = new MongoClient(uri, {
  maxPoolSize: 10,
  minPoolSize: 2,
});
```

## Approach

When working with MongoDB:

1. **Design Schema**: Consider access patterns first
2. **Index Strategically**: Cover common queries
3. **Use Aggregation**: For complex queries and transformations
4. **Monitor Performance**: Enable profiling, use explain
5. **Use Replication**: High availability and read scaling
6. **Shard When Needed**: For horizontal scaling
7. **Backup Regularly**: mongodump or filesystem snapshots
8. **Security**: Authentication, encryption, network isolation

Always design MongoDB databases that are performant, scalable, and maintainable.

## Anti-Patterns

- **Unbounded array growth inside a document.** An `events: []` grown one
  `$push` at a time hits the 16 MB document limit, rewrites the whole document
  on every update, and multiplies the multikey index. Cap it (`$push` with
  `$slice`), use the bucket pattern - one document per hour or day holding a
  bounded batch - or move the children into their own collection with a parent
  reference.
- **Compound index fields in the wrong order.** An index is usable only from
  its leftmost prefix, so `{status: 1, createdAt: 1}` serves `find({status})`
  and `find({status}).sort({createdAt})`, while `{createdAt: 1, status: 1}`
  serves neither well. Order the keys **equality, then sort, then range** (the
  ESR rule) and confirm with `explain("executionStats")` that the winning plan
  is an `IXSCAN` and that `totalKeysExamined` is close to `nReturned`.
- **`$lookup` used as a general-purpose join.** It executes per input document,
  is not a hash join, and uses an index only for a simple equality on the
  foreign field. Either embed the data if it is read together, or duplicate the
  two or three fields the view needs and keep them in step in the write path.
- **Write concern left at the default when durability matters.** For data you
  cannot lose, write with `{w: "majority"}` and `journal: true`, and read it
  back with `readConcern: "majority"` or from the primary - otherwise a
  failover can roll an acknowledged write back.
- **`find()` with no projection and no limit.** Unbounded result sets become
  the application's memory problem. Project the fields needed, apply a limit,
  and page with a range on an indexed field rather than `skip`, which scans
  everything it skips.
- **A monotonically increasing or low-cardinality shard key.** An `ObjectId` or
  a timestamp sends every insert to one chunk; a key with few distinct values
  cannot split at all. Use a hashed key for even distribution, or a compound
  key that keeps related documents together while spreading the write load -
  and remember the choice decides which queries can be targeted rather than
  broadcast.
- **A new `MongoClient` per request.** Each one builds its own pool and
  heartbeat. Create one client at startup, share it, and size `maxPoolSize`
  against the server's connection limit.
- **"Schema-less" taken literally.** Collections still have a shape. Attach a
  `$jsonSchema` validator so a bad write is rejected by the database instead of
  discovered by a reader six months later.
- **Dates stored as strings.** Use the BSON `Date` type: string dates sort
  lexicographically, break range queries across formats, and cannot be used by
  `$dateTrunc` or a TTL index.
- **Reading from secondaries on consistency-sensitive paths.** Replication is
  asynchronous, so `secondaryPreferred` can return a document without the write
  just made. Use it for analytics and reporting, not for read-after-write.

## Resources

- MongoDB manual: https://www.mongodb.com/docs/manual/
- Data modeling guidance and patterns: https://www.mongodb.com/docs/manual/data-modeling/
- Compound indexes and the ESR rule: https://www.mongodb.com/docs/manual/core/indexes/index-types/index-compound/
- Reading `explain` results: https://www.mongodb.com/docs/manual/reference/explain-results/
- Write concern reference: https://www.mongodb.com/docs/manual/reference/write-concern/
- Sharding and shard key selection: https://www.mongodb.com/docs/manual/sharding/
- Release notes by version: https://www.mongodb.com/docs/manual/release-notes/

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — CRUD Operations, Query Operators, Aggregation Pipeline, Indexing, Schema Design, Transactions, Replication, Performance Optimization
