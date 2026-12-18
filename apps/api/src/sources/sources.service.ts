import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  decryptFields,
  encryptFields,
  getPath,
  maskFields,
  NotFoundError,
  restoreMaskedFields,
  setPath,
  ValidationError,
  type PermissionRegistry,
  type SecretBox,
  type TenantContext,
  type TenantModuleRegistry,
} from '@tessera/core';
import type {
  ConnectorDefinition,
  ConnectorRegistry,
  ConnectorTestResult,
} from '@tessera/connector-sdk';
import {
  DataSourceRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type ConnectorRunRow,
  type DataSourceRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  dataSourceInputSchema,
  dataSourceUpdateSchema,
  MANUAL_SCHEDULE,
  scheduleSchema,
  type Schedule,
  type SourceHealth,
  type SourceStatus,
} from '@tessera/schemas';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import type { DatabaseHandle } from '@tessera/db';
import {
  TENANT_MODULE_REGISTRY,
  tenantContributions,
} from '../tenant-modules/module-registry.module';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue';
import { CONNECTOR_REGISTRY, SECRET_BOX } from './connectors.module';
import { MAX_FILES_PER_UPLOAD } from './files.service';

/** A registered connector as the admin console sees it: the form is generated from `configJsonSchema`. */
export interface ConnectorView {
  key: string;
  name: string;
  description: string;
  configJsonSchema: Record<string, unknown>;
  secretFields: readonly string[];
  /**
   * Present when the connector's sources receive files through `POST /sources/:id/files` (Spec
   * 03, R3.9): accepted extensions, the largest file, and the most files one request may carry.
   */
  files: { extensions: readonly string[]; maxBytes: number; maxFiles: number } | null;
}

/** A data source with its secrets masked. Plaintext secrets never leave the API (R2.6). */
export interface DataSourceView {
  id: string;
  name: string;
  connector: string;
  stream: string;
  config: unknown;
  schedule: Schedule;
  status: SourceStatus;
  health: SourceHealth;
  checkpoint: unknown;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunRequested {
  runId: string;
  sourceId: string;
  status: 'running';
  trigger: 'manual';
}

const testBodySchema = z.union([
  z.object({ sourceId: z.uuid() }),
  z.object({ connector: z.string().min(1), config: z.unknown() }),
]);

/** The schedule of a Spec 01 upload source is NULL; every source reads as having one. */
export function scheduleOf(row: DataSourceRow): Schedule {
  const parsed = scheduleSchema.safeParse(row.schedule);
  return parsed.success ? parsed.data : MANUAL_SCHEDULE;
}

/**
 * Data sources (Spec 02, R2.4 to R2.9, R2.11): configuration validated by the connector's own
 * schema, secret fields encrypted before they reach the database and masked on every read, a
 * schedule the end user controls, and manual runs handed to the worker. Every change is audited
 * and announced through the outbox in the same transaction.
 */
@Injectable()
export class SourcesService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(CONNECTOR_REGISTRY) private readonly connectors: ConnectorRegistry,
    @Inject(SECRET_BOX) private readonly secrets: SecretBox,
    @Inject(AuthService) auth: AuthService,
    @Inject(TENANT_MODULE_REGISTRY) private readonly modules: TenantModuleRegistry,
  ) {
    this.permissions = auth.registry;
  }

  /** The connectors of the tenant's enabled modules: the source picker (Spec 06, R6.2). */
  async listConnectors(ctx: TenantContext): Promise<ConnectorView[]> {
    this.permissions.require(ctx, 'sources.manage');
    const contributions = await tenantScope(this.database.db, ctx, (tx) =>
      tenantContributions(tx, ctx.tenantId, this.modules),
    );
    return contributions.filter('connectors', this.connectors.list()).map((def) => ({
      key: def.key,
      name: def.name,
      description: def.description,
      configJsonSchema: z.toJSONSchema(def.configSchema, { io: 'input', unrepresentable: 'any' }),
      secretFields: def.secretFields,
      files: def.files
        ? {
            extensions: def.files.extensions,
            maxBytes: def.files.maxBytes,
            maxFiles: MAX_FILES_PER_UPLOAD,
          }
        : null,
    }));
  }

  async list(ctx: TenantContext): Promise<DataSourceView[]> {
    this.permissions.require(ctx, 'sources.manage');
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new DataSourceRepository(tx, ctx.tenantId).list(),
    );
    return rows.map((row) => this.view(row));
  }

  async get(ctx: TenantContext, id: string): Promise<DataSourceView> {
    this.permissions.require(ctx, 'sources.manage');
    const row = await tenantScope(this.database.db, ctx, (tx) =>
      new DataSourceRepository(tx, ctx.tenantId).byId(id),
    );
    if (!row) throw new NotFoundError('Data source', id);
    return this.view(row);
  }

  async create(ctx: TenantContext, body: unknown): Promise<DataSourceView> {
    this.permissions.require(ctx, 'sources.manage');
    const input = parseOrThrow(dataSourceInputSchema, body, 'Invalid data source');
    const def = this.connectorOrThrow(input.connector);
    const config = this.validateConfig(def, input.config);
    const row = await tenantScope(this.database.db, ctx, async (tx) => {
      const created = await new DataSourceRepository(tx, ctx.tenantId).insert({
        connectorType: def.key,
        name: input.name,
        stream: input.stream,
        config: encryptFields(config, def.secretFields, this.secrets),
        schedule: input.schedule,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.create',
        targetType: 'data_source',
        targetId: created.id,
        after: this.auditable(created),
      });
      await this.announceChange(tx, ctx, created, 'created');
      return created;
    });
    return this.view(row);
  }

  async update(ctx: TenantContext, id: string, body: unknown): Promise<DataSourceView> {
    this.permissions.require(ctx, 'sources.manage');
    const input = parseOrThrow(dataSourceUpdateSchema, body, 'Invalid data source');
    const row = await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new DataSourceRepository(tx, ctx.tenantId);
      const current = await repo.byId(id);
      if (!current) throw new NotFoundError('Data source', id);
      const def = this.connectorOrThrow(current.connectorType);
      // A client that received the masked document sends the mask back for unchanged secrets; a
      // body without `config` keeps the stored configuration as it is.
      const restored =
        input.config === undefined
          ? current.config
          : restoreMaskedFields(input.config, current.config, def.secretFields);
      const config = this.validateConfig(
        def,
        decryptFields(restored, def.secretFields, this.secrets),
      );
      // Secrets the client did not change keep their stored ciphertext byte for byte.
      const kept = def.secretFields.reduce<unknown>((doc, path) => {
        const stored = getPath(restored, path);
        return this.secrets.isEncrypted(stored) ? setPath(doc, path, stored) : doc;
      }, config);
      const updated = await repo.update(id, {
        name: input.name,
        config: encryptFields(kept, def.secretFields, this.secrets),
        ...(input.stream !== undefined ? { stream: input.stream } : {}),
        ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
      });
      if (!updated) throw new NotFoundError('Data source', id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.update',
        targetType: 'data_source',
        targetId: id,
        before: this.auditable(current),
        after: this.auditable(updated),
      });
      await this.announceChange(tx, ctx, updated, 'updated');
      return updated;
    });
    return this.view(row);
  }

  async delete(ctx: TenantContext, id: string): Promise<void> {
    this.permissions.require(ctx, 'sources.manage');
    await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new DataSourceRepository(tx, ctx.tenantId);
      const current = await repo.byId(id);
      if (!current) throw new NotFoundError('Data source', id);
      await repo.delete(id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.delete',
        targetType: 'data_source',
        targetId: id,
        before: this.auditable(current),
      });
      await this.announceChange(tx, ctx, current, 'deleted');
    });
  }

  async setSchedule(ctx: TenantContext, id: string, body: unknown): Promise<DataSourceView> {
    this.permissions.require(ctx, 'sources.manage');
    const schedule = parseOrThrow(scheduleSchema, body, 'Invalid schedule');
    const row = await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new DataSourceRepository(tx, ctx.tenantId);
      const current = await repo.byId(id);
      if (!current) throw new NotFoundError('Data source', id);
      const updated = await repo.setSchedule(id, schedule);
      if (!updated) throw new NotFoundError('Data source', id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.schedule',
        targetType: 'data_source',
        targetId: id,
        before: { schedule: scheduleOf(current) },
        after: { schedule },
      });
      await this.announceChange(tx, ctx, updated, 'schedule');
      return updated;
    });
    return this.view(row);
  }

  /** Run the connector's `test` on an unsaved configuration, or on a saved source's stored one. */
  async test(ctx: TenantContext, body: unknown): Promise<ConnectorTestResult> {
    this.permissions.require(ctx, 'sources.manage');
    const input = parseOrThrow(testBodySchema, body, 'Invalid test request');
    let def: ConnectorDefinition;
    let config: unknown;
    if ('sourceId' in input) {
      const row = await tenantScope(this.database.db, ctx, (tx) =>
        new DataSourceRepository(tx, ctx.tenantId).byId(input.sourceId),
      );
      if (!row) throw new NotFoundError('Data source', input.sourceId);
      def = this.connectorOrThrow(row.connectorType);
      // Decrypted in memory for the duration of the call; the result carries only the message.
      config = decryptFields(row.config, def.secretFields, this.secrets);
    } else {
      def = this.connectorOrThrow(input.connector);
      config = this.validateConfig(def, input.config);
    }
    try {
      const result = await def.test(config);
      return { ok: result.ok, message: result.message };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Connection test failed' };
    }
  }

  /** Create a `manual` run and hand it to the worker; 409 while another run of the source is running (R2.8). */
  async run(ctx: TenantContext, id: string): Promise<RunRequested> {
    this.permissions.require(ctx, 'sources.manage');
    const run = await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new DataSourceRepository(tx, ctx.tenantId);
      const source = await repo.byId(id);
      if (!source) throw new NotFoundError('Data source', id);
      this.connectorOrThrow(source.connectorType);
      const running = await repo.runningRunFor(id);
      if (running)
        throw new ConflictError('A run of this source is already running', {
          runId: running.id,
          startedAt: running.startedAt.toISOString(),
        });
      const created = await new IngestionRepository(tx, ctx.tenantId).startRun(id, 'manual', {
        requestedBy: ctx.actorId,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.run',
        targetType: 'connector_run',
        targetId: created.id,
        after: { sourceId: id, trigger: 'manual' },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'sources.run_requested', {
          sourceId: id,
          runId: created.id,
          trigger: 'manual',
        }),
      );
      return created;
    });
    // Enqueued after commit so the worker never sees a run that is not yet visible.
    await this.queue.enqueue(
      'connector.run',
      { tenantId: ctx.tenantId, sourceId: id, runId: run.id, trigger: 'manual' },
      `connector.run:${run.id}`,
    );
    return { runId: run.id, sourceId: id, status: 'running', trigger: 'manual' };
  }

  async listRuns(ctx: TenantContext, id: string, limit: number): Promise<ConnectorRunRow[]> {
    this.permissions.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const source = await new DataSourceRepository(tx, ctx.tenantId).byId(id);
      if (!source) throw new NotFoundError('Data source', id);
      return new IngestionRepository(tx, ctx.tenantId).listRuns(id, limit);
    });
  }

  private connectorOrThrow(key: string): ConnectorDefinition {
    if (!this.connectors.has(key))
      throw new ValidationError(`Connector "${key}" is not registered`, [
        {
          path: 'connector',
          message: `one of: ${
            this.connectors
              .list()
              .map((c) => c.key)
              .join(', ') || 'none'
          }`,
        },
      ]);
    return this.connectors.get(key);
  }

  /** The connector's own schema decides what a valid configuration is (R2.6); its output is what we store. */
  private validateConfig(def: ConnectorDefinition, config: unknown): unknown {
    const parsed = def.configSchema.safeParse(config);
    if (!parsed.success)
      throw new ValidationError(
        `Invalid configuration for connector "${def.key}"`,
        parsed.error.issues.map((i) => ({
          path: `config${i.path.length > 0 ? `.${i.path.join('.')}` : ''}`,
          message: i.message,
        })),
      );
    return parsed.data;
  }

  private secretFieldsOf(connectorType: string): readonly string[] {
    return this.connectors.has(connectorType)
      ? this.connectors.get(connectorType).secretFields
      : [];
  }

  private view(row: DataSourceRow): DataSourceView {
    return {
      id: row.id,
      name: row.name,
      connector: row.connectorType,
      stream: row.stream,
      config: maskFields(row.config, this.secretFieldsOf(row.connectorType)),
      schedule: scheduleOf(row),
      status: row.status,
      health: row.health,
      checkpoint: row.checkpoint,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** What an audit row may hold about a source: the masked document, never a secret. */
  private auditable(row: DataSourceRow): Record<string, unknown> {
    return {
      name: row.name,
      connector: row.connectorType,
      stream: row.stream,
      config: maskFields(row.config, this.secretFieldsOf(row.connectorType)),
      schedule: scheduleOf(row),
      status: row.status,
    };
  }

  private async announceChange(
    tx: TenantTransaction,
    ctx: TenantContext,
    row: DataSourceRow,
    change: 'created' | 'updated' | 'schedule' | 'deleted',
  ): Promise<void> {
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'sources.changed', {
        sourceId: row.id,
        connector: row.connectorType,
        change,
        schedule: change === 'deleted' ? null : scheduleOf(row),
        status: change === 'deleted' ? 'deleted' : row.status,
      }),
    );
  }
}

function parseOrThrow<T extends z.ZodType>(schema: T, body: unknown, message: string): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ValidationError(
      message,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  return parsed.data;
}
