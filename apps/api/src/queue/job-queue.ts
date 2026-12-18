import { Global, Module } from '@nestjs/common';
import { Queue } from 'bullmq';

export const JOB_QUEUE = Symbol('JOB_QUEUE');

/** Job payloads the API enqueues and the worker processes. Keep them small: ids, never data. */
export interface JobPayloads {
  'upload.parse': { tenantId: string; runId: string };
  'records.replay': {
    tenantId: string;
    /** The replay run that records the report. */
    runId: string;
    parserId: string;
    /** The upload whose raw records are replayed. */
    sourceRunId: string;
    wholeSource: boolean;
  };
  /** A connector run (Spec 02). `runId` is absent when the scheduler enqueued it; the worker creates the run. */
  'connector.run': {
    tenantId: string;
    sourceId: string;
    runId?: string;
    trigger: 'schedule' | 'manual' | 'event';
  };
}

export type JobName = keyof JobPayloads;

export interface JobQueue {
  enqueue<N extends JobName>(name: N, payload: JobPayloads[N], jobId?: string): Promise<void>;
  close(): Promise<void>;
}

export const INGESTION_QUEUE = 'ingestion';

/** BullMQ over Redis. One queue, jobs discriminated by name, matched by the worker's processor map. */
export class BullJobQueue implements JobQueue {
  private readonly queue: Queue;
  constructor(redisUrl: string) {
    this.queue = new Queue(INGESTION_QUEUE, {
      connection: { url: redisUrl },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });
  }
  async enqueue<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    jobId?: string,
  ): Promise<void> {
    await this.queue.add(name, payload, jobId ? { jobId: bullJobId(jobId) } : {});
  }
  async close(): Promise<void> {
    await this.queue.close();
  }
}

/** BullMQ reserves `:` in custom job ids (it separates its Redis keys); callers write `name:id`, so map it. */
export function bullJobId(jobId: string): string {
  return jobId.replace(/:/g, '-');
}

/** For tests: records what would have been enqueued. */
export class MemoryJobQueue implements JobQueue {
  readonly jobs: { name: JobName; payload: unknown; jobId: string | undefined }[] = [];
  async enqueue<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    jobId?: string,
  ): Promise<void> {
    this.jobs.push({ name, payload, jobId });
  }
  async close(): Promise<void> {
    return;
  }
}

@Global()
@Module({
  providers: [
    {
      provide: JOB_QUEUE,
      useFactory: (): JobQueue => {
        const url = process.env['REDIS_URL'];
        if (!url) throw new Error('REDIS_URL is required');
        return new BullJobQueue(url);
      },
    },
  ],
  exports: [JOB_QUEUE],
})
export class QueueModule {}
