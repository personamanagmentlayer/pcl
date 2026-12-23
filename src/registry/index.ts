/**
 * `@pcl/sdk/registry` — the whole registry: what the package root carries
 * (`./core.ts`), and the two network backends that need an optional peer
 * dependency of their own, loaded when a host first uses one:
 *
 * - `RedisCache` — `npm install redis`;
 * - `ElasticsearchBackend` — `npm install @elastic/elasticsearch`;
 * - `OpenSearchBackend` — `npm install @opensearch-project/opensearch`;
 * - `MeilisearchBackend` — `npm install meilisearch`.
 *
 * Without the package, the backend's first operation answers an `Err` coded
 * `OPTIONAL_DEPENDENCY_MISSING`, its cause an `OptionalDependencyError`
 * naming the package.
 */

export * from './core';
export { RedisCache } from './cache/redis-cache';
export type { RedisCacheConfig } from './cache/redis-cache';
export { ElasticsearchBackend } from './search/elasticsearch';
export type { ElasticsearchConfig } from './search/elasticsearch';
export { OpenSearchBackend } from './search/opensearch';
export type { OpenSearchConfig } from './search/opensearch';
export { MeilisearchBackend } from './search/meilisearch';
export type { MeilisearchConfig } from './search/meilisearch';
