import {
  Inject,
  Injectable,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { createDatabase, type DatabaseHandle } from '@tessera/db';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { createServer, type Server } from 'node:http';
import { createEventBus, drainOutbox } from './processors/outbox-drain';
import { bumpRecordVersions } from './processors/result-cache';
import {
  markRunFailed,
  ParseJobError,
  processParseJob,
  type ParseJob,
  type ParserFactory,
} from './processors/upload-parse';
import { parserFactory } from './parsers';

export const DATABASE = Symbol('DATABASE');
export const INGESTION_QUEUE = 'ingestion';
export const MAINTENANCE_QUEUE = 'maintenance';

const log = (line: string): void => console.log(`[@tessera/worker] ${line}`);

/**
 * Liveness probe: `GET /healthz` answers 200 once the queues are listening. Playwright (and any
 * orchestrator) can only wait on a URL, so this is the one HTTP route the worker serves; it has
 * no API surface and nothing tenant-scoped behind it.
 */
function startHealthServer(port: number): Promise<Server> {
  return new Promise((resolveServer, reject) => {
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', service: '@tessera/worker' }));
        return;
      }
      res.writeHead(404).end();
    });
    server.once('error', reject);
    server.listen(port, () => resolveServer(server));
  });
}

/**
 * Runs the BullMQ workers for the ingestion queue (upload.parse, records.replay) and the
 * maintenance queue (outbox.drain as a repeatable job). Same packages as the API, no controllers.
 */
@Injectable()
export class WorkerRuntime implements OnModuleInit, OnModuleDestroy {
  private workers: Worker[] = [];
  private maintenance: Queue | null = null;
  private redis: Redis | null = null;
  private health: Server | null = null;
  private readonly factory: ParserFactory = parserFactory;

  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  async onModuleInit(): Promise<void> {
    const url = process.env['REDIS_URL'];
    if (!url) throw new Error('REDIS_URL is required');
    const connection = { url };
    const db = this.database.db;
    const bus = createEventBus(db, log);
    const redis = new Redis(url, { maxRetriesPerRequest: 2 });
    this.redis = redis;

    this.workers.push(
      new Worker(
        INGESTION_QUEUE,
        async (job: Job<ParseJob>) => {
          try {
            const result = await processParseJob(job.data, { db, parserFactory: this.factory });
            await bumpRecordVersions(redis, job.data.tenantId, result.writtenEntityTypeIds);
            log(
              `${job.name} run=${job.data.runId} raw=${result.rawRecords} created=${result.created} merged=${result.merged} rejected=${result.rejected}`,
            );
            return result;
          } catch (e) {
            if (e instanceof ParseJobError)
              await markRunFailed(db, job.data.tenantId, e.runId, e.message);
            throw e;
          }
        },
        { connection, concurrency: Number(process.env['WORKER_CONCURRENCY'] ?? 4) },
      ),
    );

    this.maintenance = new Queue(MAINTENANCE_QUEUE, { connection });
    await this.maintenance.upsertJobScheduler(
      'outbox.drain',
      { every: Number(process.env['OUTBOX_DRAIN_MS'] ?? 5000) },
      { name: 'outbox.drain' },
    );
    this.workers.push(
      new Worker(
        MAINTENANCE_QUEUE,
        async (job: Job) => {
          if (job.name === 'outbox.drain') {
            const r = await drainOutbox(bus);
            if (r.published + r.failed > 0)
              log(`outbox.drain published=${r.published} failed=${r.failed}`);
            return r;
          }
          return null;
        },
        { connection, concurrency: 1 },
      ),
    );
    for (const w of this.workers)
      w.on('failed', (job, err) =>
        log(`job ${job?.name ?? '?'} ${job?.id ?? ''} failed: ${err.message}`),
      );
    log(`listening on queues ${INGESTION_QUEUE}, ${MAINTENANCE_QUEUE}`);

    const healthPort = Number(process.env['WORKER_PORT'] ?? 4001);
    this.health = await startHealthServer(healthPort);
    log(`health endpoint on http://localhost:${healthPort}/healthz`);
  }

  async onModuleDestroy(): Promise<void> {
    await new Promise<void>((done) => (this.health ? this.health.close(() => done()) : done()));
    await Promise.all(this.workers.map((w) => w.close()));
    await this.maintenance?.close();
    await this.redis?.quit();
    await this.database.close();
  }
}

@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: (): DatabaseHandle => {
        const url = process.env['DATABASE_URL'];
        if (!url) throw new Error('DATABASE_URL is required');
        return createDatabase(url, { max: Number(process.env['DATABASE_POOL_SIZE'] ?? 8) });
      },
    },
    WorkerRuntime,
  ],
})
export class WorkerModule {}
