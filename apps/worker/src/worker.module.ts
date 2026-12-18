import {
  Inject,
  Injectable,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  S3ObjectStorage,
  s3OptionsFromEnv,
  type ConnectorRegistry,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import { createAiGatewayFromEnv } from '@tessera/ai';
import { SecretBox, type AiGateway } from '@tessera/core';
import { createDatabase, PgAiUsageStore, type DatabaseHandle } from '@tessera/db';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { createServer, type Server } from 'node:http';
import { loadConnectorRegistry } from './connectors';
import {
  ConnectorRunError,
  markConnectorRunFailed,
  processConnectorRun,
  type ConnectorRunJob,
} from './processors/connector-run';
import type { AiParseDeps, DocumentReader } from './processors/ai-extraction';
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
import { reconcileSchedules, type SchedulerQueue } from './scheduler';

export const DATABASE = Symbol('DATABASE');
/** The AI gateway (Spec 03, T3.1); the AI extraction parser (T3.3) receives it from here. */
export const AI_GATEWAY = Symbol('AI_GATEWAY');
/** Object storage, where uploaded documents are kept for the AI parser to read (Spec 03, T3.3). */
export const DOCUMENTS = Symbol('DOCUMENTS');
export const INGESTION_QUEUE = 'ingestion';
export const MAINTENANCE_QUEUE = 'maintenance';
/** How often the scheduler reconciles job schedulers with data_sources (R2.7: within one minute). */
export const SCHEDULE_RECONCILE_MS = 60_000;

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

type IngestionJob = Job<ParseJob | ConnectorRunJob>;

/**
 * Runs the BullMQ workers for the ingestion queue (upload.parse, records.replay, connector.run)
 * and the maintenance queue (outbox.drain as a repeatable job), plus the schedule reconciler that
 * keeps one job scheduler per scheduled data source. Same packages as the API, no controllers.
 * Connector modules come from TESSERA_MODULES (ADR 0009); the secret box from TESSERA_MASTER_KEY.
 */
@Injectable()
export class WorkerRuntime implements OnModuleInit, OnModuleDestroy {
  private workers: Worker[] = [];
  private ingestion: Queue | null = null;
  private maintenance: Queue | null = null;
  private redis: Redis | null = null;
  private health: Server | null = null;
  private reconcileTimer: NodeJS.Timeout | null = null;
  private reconciling: Promise<void> | null = null;
  private readonly factory: ParserFactory = parserFactory;

  private readonly ai: AiParseDeps;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AI_GATEWAY) gateway: AiGateway,
    @Inject(DOCUMENTS) documents: DocumentReader,
  ) {
    this.ai = { gateway, documents };
  }

  async onModuleInit(): Promise<void> {
    const url = process.env['REDIS_URL'];
    if (!url) throw new Error('REDIS_URL is required');
    const connection = { url };
    const db = this.database.db;
    const registry = await loadConnectorRegistry(process.env, log);
    const secretBox = SecretBox.fromEnv();
    const redis = new Redis(url, { maxRetriesPerRequest: 2 });
    this.redis = redis;
    this.ingestion = new Queue(INGESTION_QUEUE, { connection });
    const scheduler: SchedulerQueue = this.ingestion;

    this.workers.push(
      new Worker(
        INGESTION_QUEUE,
        (job: IngestionJob) =>
          job.name === 'connector.run'
            ? this.runConnector(job as Job<ConnectorRunJob>, registry, secretBox, redis)
            : this.runParse(job as Job<ParseJob>, redis),
        { connection, concurrency: Number(process.env['WORKER_CONCURRENCY'] ?? 4) },
      ),
    );

    const bus = createEventBus(db, log);
    // A schedule change (PUT /sources/:id/schedule) reaches the queue as soon as its event drains.
    bus.on('sources.changed', () => this.reconcile(scheduler));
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

    await this.reconcile(scheduler);
    this.reconcileTimer = setInterval(
      () => void this.reconcile(scheduler),
      Number(process.env['SCHEDULE_RECONCILE_MS'] ?? SCHEDULE_RECONCILE_MS),
    );

    const healthPort = Number(process.env['WORKER_PORT'] ?? 4001);
    this.health = await startHealthServer(healthPort);
    log(`health endpoint on http://localhost:${healthPort}/healthz`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    await this.reconciling;
    await new Promise<void>((done) => (this.health ? this.health.close(() => done()) : done()));
    await Promise.all(this.workers.map((w) => w.close()));
    await this.ingestion?.close();
    await this.maintenance?.close();
    await this.redis?.quit();
    await this.database.close();
  }

  private async runParse(job: Job<ParseJob>, redis: Redis): Promise<unknown> {
    const db = this.database.db;
    try {
      const result = await processParseJob(job.data, {
        db,
        parserFactory: this.factory,
        ai: this.ai,
      });
      await bumpRecordVersions(redis, job.data.tenantId, result.writtenEntityTypeIds);
      log(
        `${job.name} run=${job.data.runId} raw=${result.rawRecords} created=${result.created} merged=${result.merged} rejected=${result.rejected} queued=${result.queued}`,
      );
      return result;
    } catch (e) {
      if (e instanceof ParseJobError)
        await markRunFailed(db, job.data.tenantId, e.runId, e.message);
      throw e;
    }
  }

  private async runConnector(
    job: Job<ConnectorRunJob>,
    registry: ConnectorRegistry,
    secretBox: SecretBox,
    redis: Redis,
  ): Promise<unknown> {
    const db = this.database.db;
    try {
      const result = await processConnectorRun(job.data, {
        db,
        registry,
        secretBox,
        parserFactory: this.factory,
        ai: this.ai,
      });
      await bumpRecordVersions(redis, job.data.tenantId, result.writtenEntityTypeIds);
      log(
        `connector.run source=${job.data.sourceId} run=${result.runId ?? '-'} ${result.status}${
          result.reason ? ` (${result.reason})` : ''
        } fetched=${result.fetched} new=${result.newRawRecords} created=${result.created} merged=${result.merged} rejected=${result.rejected} health=${result.health}`,
      );
      return result;
    } catch (e) {
      if (e instanceof ConnectorRunError) await markConnectorRunFailed(db, job.data, e);
      throw e;
    }
  }

  /** One reconciliation at a time; a trigger during a run is folded into the next tick. */
  private reconcile(queue: SchedulerQueue): Promise<void> {
    if (this.reconciling) return this.reconciling;
    this.reconciling = reconcileSchedules(this.database.db, queue, log)
      .then((r) => {
        if (r.created.length + r.updated.length + r.removed.length > 0)
          log(
            `schedules reconciled created=${r.created.length} updated=${r.updated.length} removed=${r.removed.length} unchanged=${r.unchanged}`,
          );
      })
      .catch((e: unknown) =>
        log(`schedule reconciliation failed: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => {
        this.reconciling = null;
      });
    return this.reconciling;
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
    {
      // AI_PROVIDER picks anthropic, groq or fake; a bad provider or Groq model fails startup.
      provide: AI_GATEWAY,
      inject: [DATABASE],
      useFactory: (database: DatabaseHandle): AiGateway =>
        createAiGatewayFromEnv(new PgAiUsageStore(database.db)),
    },
    {
      // Created on first read, so a worker without object storage settings still starts; only an
      // AI parse of a stored document needs it.
      provide: DOCUMENTS,
      useFactory: (): DocumentReader => {
        let store: ObjectStorage | null = null;
        return { get: (key) => (store ??= new S3ObjectStorage(s3OptionsFromEnv())).get(key) };
      },
    },
    WorkerRuntime,
  ],
})
export class WorkerModule {}
