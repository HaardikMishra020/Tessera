# @tessera/worker

NestJS worker entry point. Runs BullMQ processors for ingestion, parsing, AI extraction, replay, exports, the outbox drain and the scheduler. Never serves HTTP. Shares feature modules with `@tessera/api`.
