# @tessera/api

NestJS HTTP entry point. Serves `/api/v1`, authenticates requests, runs every handler inside a tenant scope, and never performs long-running work: anything slow is queued to `@tessera/worker` over BullMQ. Feature modules are shared with the worker; only controllers are active here.

## Semantic query result cache (R1.29)

`POST /semantic/query` answers from Redis when it can. The cache is the `QUERY_CACHE` provider in `src/semantic/query-cache.ts` (`RedisQueryCache` over `REDIS_URL`; tests swap in `MemoryQueryCache` through the harness). The key scheme is `semanticCacheKeys` in `@tessera/semantic`, shared with the worker:

- `tessera:semantic:v:<tenant>:<entityTypeId>` is an integer write version, `INCR`ed by every writer of records (this API after a `POST /entity-types/:key/records` commits, the worker after a parse or replay job commits).
- `tessera:semantic:q:<tenant>:<sha256>` holds one result (`columns` and `rows`). The hash covers the canonical JSON of the validated query, a hash of the tenant's semantic model definition and the write version of every entity type the query reads (root and joined). A record write or a changed definition therefore changes the key: invalidation is one increment, never a scan, and old entries fall out through their TTL.

Every response carries `cache: 'hit' | 'miss' | 'bypass'`. `?explain=true` bypasses the cache so the gate always sees the SQL that ran; refused (403) and invalid (400) queries are never cached. `SEMANTIC_CACHE_TTL_SECONDS` (default `600`) sets the TTL of a result.
