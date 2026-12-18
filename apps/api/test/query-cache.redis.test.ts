import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisQueryCache, resultKey } from '../src/semantic/query-cache';

/** R1.29 against a real Redis: the API's cache and the worker's bump share the same keys. */
let container: StartedTestContainer;
let cache: RedisQueryCache;

const result = {
  columns: [{ key: 'n', kind: 'metric' as const, type: 'integer' as const }],
  rows: [{ n: '3' }],
};

beforeAll(async () => {
  container = await new GenericContainer('redis:7').withExposedPorts(6379).start();
  cache = new RedisQueryCache(`redis://${container.getHost()}:${container.getMappedPort(6379)}`);
});
afterAll(async () => {
  await cache?.close();
  await container?.stop();
});

describe('RedisQueryCache', () => {
  it('stores a result with its metadata and expires it after the TTL', async () => {
    const key = resultKey({ tenantId: 't1', query: { a: 1 }, modelHash: 'm', versions: [0] });
    expect(await cache.get(key)).toBeNull();
    await cache.set(key, result, 1);
    expect(await cache.get(key)).toEqual(result);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await cache.get(key)).toBeNull();
  });

  it('reports zero for never-written entity types and counts each bump', async () => {
    expect(await cache.versions('t1', ['e1', 'e2'])).toEqual([0, 0]);
    expect(await cache.versions('t1', [])).toEqual([]);
    await cache.bump('t1', 'e1');
    await cache.bump('t1', 'e1');
    await cache.bump('t1', 'e2');
    expect(await cache.versions('t1', ['e1', 'e2'])).toEqual([2, 1]);
    // Versions are per tenant: another tenant's entity type with the same id is untouched.
    expect(await cache.versions('t2', ['e1'])).toEqual([0]);
  });

  it('a bump changes the result key, so the old entry is simply never asked for again', async () => {
    const before = resultKey({
      tenantId: 't3',
      query: { metrics: ['x'] },
      modelHash: 'm',
      versions: await cache.versions('t3', ['e9']),
    });
    await cache.set(before, result, 60);
    await cache.bump('t3', 'e9');
    const after = resultKey({
      tenantId: 't3',
      query: { metrics: ['x'] },
      modelHash: 'm',
      versions: await cache.versions('t3', ['e9']),
    });
    expect(after).not.toBe(before);
    expect(await cache.get(after)).toBeNull();
  });
});
