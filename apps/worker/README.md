# @tessera/worker

NestJS worker entry point. Runs BullMQ processors for ingestion, parsing, AI extraction, replay, exports, the outbox drain and the scheduler. Serves no API: its only HTTP route is the liveness probe `GET /healthz` on `WORKER_PORT` (default 4001), so Playwright and orchestrators can wait for it. Shares feature modules with `@tessera/api`.

After a parse or replay job commits, the worker increments the semantic result cache version of every entity type it wrote (`src/processors/result-cache.ts`, key scheme `semanticCacheKeys` in `@tessera/semantic`) and publishes `records.written` through the outbox like the API's direct write does. See the API README, "Semantic query result cache".
