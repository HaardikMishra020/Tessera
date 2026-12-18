/**
 * Redis key scheme of the semantic result cache (Spec 01, R1.29). Pure strings, so the API (which
 * reads and writes results) and the worker (which bumps versions after a parse or replay) agree
 * on one layout without sharing a client. The cache itself lives in the apps.
 *
 * - `version(tenantId, entityTypeId)` holds an integer that is `INCR`ed on every record write to
 *   that entity type. A result key embeds the versions of every entity type it reads, so an
 *   invalidation is one increment and never a scan; stale entries fall out through their TTL.
 * - `result(tenantId, hash)` holds one cached result; `hash` covers the query, the model it was
 *   compiled against and those versions.
 */
export const semanticCacheKeys = {
  version(tenantId: string, entityTypeId: string): string {
    return `tessera:semantic:v:${tenantId}:${entityTypeId}`;
  },
  result(tenantId: string, hash: string): string {
    return `tessera:semantic:q:${tenantId}:${hash}`;
  },
} as const;
