import { semanticCacheKeys } from '@tessera/semantic';

/** The one Redis command this needs, so tests can pass a stub and production an ioredis client. */
export interface VersionCounter {
  incr(key: string): Promise<number>;
}

/**
 * Invalidate the API's semantic result cache (R1.29) for entity types this process wrote to. The
 * API embeds each entity type's write version in its result keys, so one increment per type is
 * the whole invalidation; the key scheme is `semanticCacheKeys` in `@tessera/semantic`. Called
 * after the job's transaction has committed, never inside it, so a rolled-back write cannot
 * evict and a committed one is never cached under the old version.
 */
export async function bumpRecordVersions(
  counter: VersionCounter,
  tenantId: string,
  entityTypeIds: readonly string[],
): Promise<void> {
  for (const id of entityTypeIds) await counter.incr(semanticCacheKeys.version(tenantId, id));
}
