import { Module } from '@nestjs/common';

/**
 * Worker root module. Loads the same feature modules as the API but activates only their
 * BullMQ processors (ingestion, parsing, replay, outbox drain, exports, scheduler).
 */
@Module({})
export class WorkerModule {}
