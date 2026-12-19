/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Registry - Redis Cache Implementation
 * Distributed cache implementing `ICache` (ADR-047)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type { Result } from '../../types';
import { Err, Ok } from '../../types';
import type { CacheStats, ICache } from '../interfaces';
import { loadOptionalDependency } from '../optional-dependency';
import { cacheFailure, checkTtl } from './contract';

const FEATURE = 'The Redis registry cache (RedisCache)';

/** Keys asked of the server per `SCAN` step: a hint, never a bound. */
const SCAN_COUNT = 500;

/**
 * The part of a `redis` client this cache uses. `redis` is an optional peer
 * dependency: it is loaded on first use, never at module load, and its types
 * never reach the published declarations.
 */
interface RedisClient {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  connect(): Promise<unknown>;
  quit(): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  setEx(key: string, seconds: number, value: string): Promise<unknown>;
  del(keys: string | string[]): Promise<number>;
  scan(
    cursor: string,
    options: { MATCH: string; COUNT: number }
  ): Promise<{ cursor: string; keys: string[] }>;
}

export interface RedisCacheConfig {
  url?: string;
  host?: string;
  port?: number;
  password?: string;
  db?: number;
  keyPrefix?: string;
  /** Seconds. */
  defaultTTL?: number;
  maxRetries?: number;
  /** Milliseconds, multiplied by the attempt number. */
  retryDelay?: number;
}

function emptyStats(): CacheStats {
  return {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    errors: 0,
    avgLatency: 0,
  };
}

/**
 * Redis-based distributed cache. Every failure of the server, the connection
 * or the driver is an `Err` — never a miss — and is counted in `errors`.
 *
 * Pattern operations walk the key space with `SCAN`, not `KEYS`: `KEYS` is
 * O(N) in one blocking call, which stalls every other client of the server.
 */
export class RedisCache implements ICache {
  private client: RedisClient | null = null;
  private loading: Promise<RedisClient> | null = null;
  private readonly config: Required<RedisCacheConfig>;
  private counters: CacheStats = emptyStats();
  private isConnected = false;

  constructor(config: RedisCacheConfig = {}) {
    this.config = {
      url:
        config.url ||
        `redis://${config.host || 'localhost'}:${config.port || 6379}`,
      host: config.host || 'localhost',
      port: config.port || 6379,
      password: config.password || '',
      db: config.db || 0,
      keyPrefix: config.keyPrefix || 'pcl:registry:',
      defaultTTL: config.defaultTTL || 3600,
      maxRetries: config.maxRetries || 3,
      retryDelay: config.retryDelay || 100,
    };
  }

  /**
   * The client, created on first use: loading `redis` here rather than at
   * module load is what lets a host that never uses this cache run without
   * the package. A missing package is an `Err` carrying
   * `OPTIONAL_DEPENDENCY_MISSING` — never read as a cache miss.
   */
  private ready(): Promise<RedisClient> {
    if (this.client !== null) return Promise.resolve(this.client);
    this.loading ??= this.createClient().catch((error: unknown) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async createClient(): Promise<RedisClient> {
    const redis = await loadOptionalDependency(
      'redis',
      FEATURE,
      () => import('redis')
    );
    const client = redis.createClient({
      url: this.config.url,
      password: this.config.password || undefined,
      database: this.config.db,
      socket: {
        reconnectStrategy: (retries: number) => {
          if (retries > this.config.maxRetries) {
            return new Error('Max retry attempts reached');
          }
          return this.config.retryDelay * retries;
        },
      },
    }) as unknown as RedisClient;

    // A listener is required: node-redis emits 'error' on every failed
    // reconnect, and an unheard 'error' event terminates the process.
    client.on('error', (err) => {
      this.counters.errors++;
      console.error(
        'Redis Client Error:',
        err instanceof Error ? err.message : String(err)
      );
    });
    client.on('connect', () => {
      this.isConnected = true;
    });
    client.on('disconnect', () => {
      this.isConnected = false;
    });
    this.client = client;
    return client;
  }

  /** Runs one operation; any rejection becomes a counted `Err`. */
  private async run<T>(
    operation: string,
    body: (client: RedisClient) => Promise<T>
  ): Promise<Result<T>> {
    try {
      return Ok(await body(await this.ready()));
    } catch (error) {
      this.counters.errors++;
      return Err(cacheFailure(operation, error));
    }
  }

  async connect(): Promise<Result<void>> {
    if (this.isConnected) return Ok(undefined);
    return this.run('connect', async (client) => {
      await client.connect();
      this.isConnected = true;
    });
  }

  async disconnect(): Promise<Result<void>> {
    if (!this.isConnected) return Ok(undefined);
    return this.run('disconnect', async (client) => {
      await client.quit();
      this.isConnected = false;
    });
  }

  isReady(): boolean {
    return this.isConnected;
  }

  private buildKey(key: string): string {
    return `${this.config.keyPrefix}${key}`;
  }

  /**
   * A `MATCH` pattern under this cache's prefix. The prefix is escaped: a
   * prefix holding `*`, `?` or `[` would otherwise match — and drop — keys of
   * another prefix sharing the server.
   */
  private buildMatch(pattern: string): string {
    return `${this.config.keyPrefix.replace(/[*?[\]\\]/g, '\\$&')}${pattern}`;
  }

  async get<T>(key: string): Promise<Result<T | null>> {
    const start = Date.now();
    return this.run(`get of "${key}"`, async (client) => {
      const value = await client.get(this.buildKey(key));
      // A corrupt entry throws here and is reported, not served as a miss.
      const parsed = value === null ? null : (JSON.parse(value) as T);
      if (parsed === null) this.counters.misses++;
      else this.counters.hits++;
      this.updateLatency(Date.now() - start);
      return parsed;
    });
  }

  async set<T>(key: string, value: T, ttl?: number): Promise<Result<void>> {
    const valid = checkTtl(ttl);
    if (!valid.ok) {
      this.counters.errors++;
      return valid;
    }
    const start = Date.now();
    return this.run(`set of "${key}"`, async (client) => {
      const fullKey = this.buildKey(key);
      const serialized = JSON.stringify(value);
      const seconds = ttl ?? this.config.defaultTTL;
      if (seconds === 0) {
        await client.set(fullKey, serialized);
      } else {
        await client.setEx(fullKey, Math.ceil(seconds), serialized);
      }
      this.counters.sets++;
      this.updateLatency(Date.now() - start);
    });
  }

  async delete(key: string): Promise<Result<void>> {
    return this.run(`delete of "${key}"`, async (client) => {
      this.counters.deletes += await client.del(this.buildKey(key));
    });
  }

  async invalidate(pattern: string): Promise<Result<number>> {
    return this.run(`invalidation of "${pattern}"`, (client) =>
      this.dropMatching(client, this.buildMatch(pattern))
    );
  }

  /** Drops every key under this cache's prefix, and nothing else. */
  async clear(): Promise<Result<void>> {
    return this.run('clear', async (client) => {
      await this.dropMatching(client, this.buildMatch('*'));
    });
  }

  async stats(): Promise<Result<CacheStats>> {
    const total = this.counters.hits + this.counters.misses;
    return Ok({
      ...this.counters,
      hitRate: total === 0 ? 0 : (this.counters.hits / total) * 100,
    });
  }

  private async dropMatching(
    client: RedisClient,
    match: string
  ): Promise<number> {
    let cursor = '0';
    let dropped = 0;
    do {
      const page = await client.scan(cursor, {
        MATCH: match,
        COUNT: SCAN_COUNT,
      });
      cursor = String(page.cursor);
      if (page.keys.length > 0) {
        dropped += await client.del(page.keys);
      }
    } while (cursor !== '0');
    this.counters.deletes += dropped;
    return dropped;
  }

  private updateLatency(latency: number): void {
    const total =
      this.counters.hits + this.counters.misses + this.counters.sets;
    this.counters.avgLatency =
      total <= 1
        ? latency
        : (this.counters.avgLatency * (total - 1) + latency) / total;
  }
}
