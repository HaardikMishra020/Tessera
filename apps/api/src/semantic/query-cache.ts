import { createHash } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { semanticCacheKeys, type ColumnMeta, type QueryWarning } from '@tessera/semantic';
import { Redis } from 'ioredis';

export const QUERY_CACHE = Symbol('QUERY_CACHE');

export const DEFAULT_CACHE_TTL_SECONDS = 600;

/** What a cache entry holds: everything a hit must return, including the R1.28 metadata. */
export interface CachedQueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  /** Missing-rate warnings of a converted result (R2.23); absent in entries written before T2.18. */
  warnings?: QueryWarning[];
}

/**
 * The semantic result cache (R1.29). Key layout is `semanticCacheKeys` in `@tessera/semantic`,
 * shared with the worker, which bumps versions after a parse or replay writes records.
 */
export interface QueryCache {
  get(key: string): Promise<CachedQueryResult | null>;
  set(key: string, value: CachedQueryResult, ttlSeconds: number): Promise<void>;
  /** Current write version of each entity type, in the order given; 0 when never written. */
  versions(tenantId: string, entityTypeIds: readonly string[]): Promise<number[]>;
  /** Invalidate every cached result that reads the entity type. One increment, never a scan. */
  bump(tenantId: string, entityTypeId: string): Promise<void>;
  close(): Promise<void>;
}

/** JSON with object keys sorted at every level, so equal queries hash equal whatever their spelling. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * The key of one result. The hash covers the validated query, a hash of the model it compiled
 * against (so a changed definition or entity type never serves stale columns) and the write
 * version of every entity type it reads (so new records never serve stale rows).
 */
export function resultKey(input: {
  tenantId: string;
  query: unknown;
  modelHash: string;
  versions: readonly number[];
}): string {
  const hash = sha256(
    canonicalJson({ query: input.query, model: input.modelHash, versions: input.versions }),
  );
  return semanticCacheKeys.result(input.tenantId, hash);
}

/** ioredis over REDIS_URL. Values are JSON; versions are plain integer keys. */
export class RedisQueryCache implements QueryCache {
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
  }

  async get(key: string): Promise<CachedQueryResult | null> {
    const raw = await this.redis.get(key);
    return raw === null ? null : (JSON.parse(raw) as CachedQueryResult);
  }

  async set(key: string, value: CachedQueryResult, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), 'EX', Math.max(1, Math.floor(ttlSeconds)));
  }

  async versions(tenantId: string, entityTypeIds: readonly string[]): Promise<number[]> {
    if (entityTypeIds.length === 0) return [];
    const raw = await this.redis.mget(
      entityTypeIds.map((id) => semanticCacheKeys.version(tenantId, id)),
    );
    return raw.map((v) => (v === null ? 0 : Number(v)));
  }

  async bump(tenantId: string, entityTypeId: string): Promise<void> {
    await this.redis.incr(semanticCacheKeys.version(tenantId, entityTypeId));
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

/** For tests: the same contract in memory, with real expiry. */
export class MemoryQueryCache implements QueryCache {
  private readonly entries = new Map<string, { value: CachedQueryResult; expiresAt: number }>();
  private readonly counters = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  async get(key: string): Promise<CachedQueryResult | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    // Copy on the way out, as Redis would: a caller mutating a hit must not poison the entry.
    return structuredClone(entry.value);
  }

  async set(key: string, value: CachedQueryResult, ttlSeconds: number): Promise<void> {
    this.entries.set(key, {
      value: structuredClone(value),
      expiresAt: this.now() + ttlSeconds * 1000,
    });
  }

  async versions(tenantId: string, entityTypeIds: readonly string[]): Promise<number[]> {
    return entityTypeIds.map(
      (id) => this.counters.get(semanticCacheKeys.version(tenantId, id)) ?? 0,
    );
  }

  async bump(tenantId: string, entityTypeId: string): Promise<void> {
    const key = semanticCacheKeys.version(tenantId, entityTypeId);
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  async close(): Promise<void> {
    this.entries.clear();
  }

  /** Number of live entries, for tests. */
  get size(): number {
    return this.entries.size;
  }
}

/** TTL of a cached result, from `SEMANTIC_CACHE_TTL_SECONDS` (default 600). */
export function cacheTtlSecondsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['SEMANTIC_CACHE_TTL_SECONDS'];
  if (raw === undefined || raw === '') return DEFAULT_CACHE_TTL_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(`SEMANTIC_CACHE_TTL_SECONDS must be a positive number, got "${raw}"`);
  return n;
}

@Global()
@Module({
  providers: [
    {
      provide: QUERY_CACHE,
      useFactory: (): QueryCache => {
        const url = process.env['REDIS_URL'];
        if (!url) throw new Error('REDIS_URL is required');
        return new RedisQueryCache(url);
      },
    },
  ],
  exports: [QUERY_CACHE],
})
export class QueryCacheModule {}
