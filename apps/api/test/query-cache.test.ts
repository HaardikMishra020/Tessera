import { describe, expect, it } from 'vitest';
import {
  cacheTtlSecondsFromEnv,
  canonicalJson,
  DEFAULT_CACHE_TTL_SECONDS,
  MemoryQueryCache,
  resultKey,
} from '../src/semantic/query-cache';

describe('canonicalJson', () => {
  it('orders keys at every level and drops undefined members', () => {
    expect(canonicalJson({ b: [{ y: 1, x: 2 }], a: undefined, c: null })).toBe(
      '{"b":[{"x":2,"y":1}],"c":null}',
    );
    expect(canonicalJson({ a: 1, b: 'x' })).toBe(canonicalJson({ b: 'x', a: 1 }));
  });
});

describe('resultKey', () => {
  it('changes with the tenant, the query, the model and any version', () => {
    const base = { tenantId: 't', query: { m: ['a'] }, modelHash: 'h', versions: [1, 2] };
    const key = resultKey(base);
    expect(key).toMatch(/^tessera:semantic:q:t:[0-9a-f]{64}$/);
    expect(resultKey({ ...base, tenantId: 'u' })).not.toBe(key);
    expect(resultKey({ ...base, query: { m: ['b'] } })).not.toBe(key);
    expect(resultKey({ ...base, modelHash: 'g' })).not.toBe(key);
    expect(resultKey({ ...base, versions: [1, 3] })).not.toBe(key);
    expect(resultKey({ ...base })).toBe(key);
  });
});

describe('cacheTtlSecondsFromEnv', () => {
  it('defaults to ten minutes and refuses nonsense', () => {
    expect(cacheTtlSecondsFromEnv({})).toBe(DEFAULT_CACHE_TTL_SECONDS);
    expect(cacheTtlSecondsFromEnv({ SEMANTIC_CACHE_TTL_SECONDS: '' })).toBe(600);
    expect(cacheTtlSecondsFromEnv({ SEMANTIC_CACHE_TTL_SECONDS: '30' })).toBe(30);
    expect(() => cacheTtlSecondsFromEnv({ SEMANTIC_CACHE_TTL_SECONDS: 'soon' })).toThrow(
      /SEMANTIC_CACHE_TTL_SECONDS/,
    );
    expect(() => cacheTtlSecondsFromEnv({ SEMANTIC_CACHE_TTL_SECONDS: '0' })).toThrow();
  });
});

describe('MemoryQueryCache', () => {
  it('expires entries and hands out copies', async () => {
    let now = 1_000;
    const cache = new MemoryQueryCache(() => now);
    const value = { columns: [], rows: [{ n: 1 }] };
    await cache.set('k', value, 10);
    const hit = await cache.get('k');
    expect(hit).toEqual(value);
    hit?.rows.push({ n: 2 });
    expect(await cache.get('k')).toEqual(value);
    now += 10_001;
    expect(await cache.get('k')).toBeNull();
    expect(cache.size).toBe(0);
  });
});
