import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  EntityTypeRepository,
  executeCompiled,
  PgAuditWriter,
  PgOutboxAppender,
  SemanticDefinitionRepository,
  tenantScope,
  type DatabaseHandle,
  type SemanticDefinitionKind,
  type SemanticDefinitionRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  compile,
  postgresJsonbDialect,
  SemanticModelError,
  SemanticQueryError,
  type ColumnMeta,
  type SemanticModel,
} from '@tessera/semantic';
import { dimensionSchema, metricSchema, semanticQuerySchema } from '@tessera/schemas';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { modelDefinitionOf, modelOf } from './semantic-model';

export interface DefinitionView {
  kind: SemanticDefinitionKind;
  key: string;
  version: number;
  definition: unknown;
  updatedAt: string;
}

export interface QueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  /** The SQL that ran, for the gate's evidence that widgets hold none (Spec 01 gate). */
  sql?: string;
}

function view(row: SemanticDefinitionRow): DefinitionView {
  return {
    kind: row.kind,
    key: row.key,
    version: row.version,
    definition: row.definition,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Dimensions and metrics (R1.25) and the semantic query endpoint (R1.26 to R1.28). A definition
 * is saved only if the whole model still builds with it, so a metric can never name a field the
 * tenant does not have. Queries compile against the model and run inside the tenant scope.
 */
@Injectable()
export class SemanticService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async list(ctx: TenantContext, kind?: SemanticDefinitionKind): Promise<DefinitionView[]> {
    this.registry.require(ctx, 'semantic.query');
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new SemanticDefinitionRepository(tx, ctx.tenantId).list(kind),
    );
    return rows.map(view);
  }

  /** The built model as plain data, for editors and widgets to offer the right keys. */
  async model(ctx: TenantContext): Promise<ReturnType<typeof modelDefinitionOf>> {
    this.registry.require(ctx, 'semantic.query');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { entityTypes, definitions } = await this.load(tx, ctx);
      return modelDefinitionOf(entityTypes, definitions);
    });
  }

  async save(
    ctx: TenantContext,
    kind: SemanticDefinitionKind,
    key: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<DefinitionView> {
    this.registry.require(ctx, 'semantic.manage');
    const schema = kind === 'dimension' ? dimensionSchema : metricSchema;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(
        `Invalid ${kind}`,
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    if (parsed.data.key !== key)
      throw new ValidationError(`The key of a ${kind} must match the URL`, [
        { path: 'key', message: `expected ${key}` },
      ]);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new SemanticDefinitionRepository(tx, ctx.tenantId);
      const { entityTypes, definitions } = await this.load(tx, ctx);
      const current = definitions.find((d) => d.kind === kind && d.key === key) ?? null;
      if (current && expectedVersion !== null && expectedVersion !== current.version)
        throw new ConflictError(`The ${kind} ${key} was changed by someone else`, {
          currentVersion: current.version,
        });
      const doc = parsed.data as { entityType?: string };
      const entityTypeId = doc.entityType
        ? (entityTypes.find((t) => t.key === doc.entityType)?.id ?? null)
        : null;
      const candidate = {
        id: current?.id ?? '',
        tenantId: ctx.tenantId,
        kind,
        key,
        entityTypeId,
        definition: parsed.data,
        version: current?.version ?? 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies SemanticDefinitionRow;
      this.checkModel(entityTypes, [...definitions.filter((d) => d !== current), candidate]);
      const row = current
        ? await repo.update(current.id, current.version, { entityTypeId, definition: parsed.data })
        : await repo.insert({ kind, key, entityTypeId, definition: parsed.data });
      if (!row) throw new ConflictError(`The ${kind} ${key} was changed by someone else`);
      await new PgAuditWriter(tx).write(ctx, {
        action: current ? 'semantic.update' : 'semantic.create',
        targetType: `semantic_${kind}`,
        targetId: row.id,
        before: current?.definition ?? null,
        after: parsed.data,
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'semantic.changed', { kind, key, version: row.version }),
      );
      return view(row);
    });
  }

  async remove(ctx: TenantContext, kind: SemanticDefinitionKind, key: string): Promise<void> {
    this.registry.require(ctx, 'semantic.manage');
    await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new SemanticDefinitionRepository(tx, ctx.tenantId);
      const { entityTypes, definitions } = await this.load(tx, ctx);
      const current = definitions.find((d) => d.kind === kind && d.key === key);
      if (!current) throw new NotFoundError(kind, key);
      // A metric another formula depends on cannot go.
      this.checkModel(
        entityTypes,
        definitions.filter((d) => d !== current),
      );
      await repo.delete(current.id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'semantic.delete',
        targetType: `semantic_${kind}`,
        targetId: current.id,
        before: current.definition,
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'semantic.changed', { kind, key, version: null }),
      );
    });
  }

  /** R1.26 to R1.28: validate, compile and run one semantic query. */
  async query(
    ctx: TenantContext,
    body: unknown,
    options: { explain?: boolean } = {},
  ): Promise<QueryResult> {
    this.registry.require(ctx, 'semantic.query');
    const parsed = semanticQuerySchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid query',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { entityTypes, definitions } = await this.load(tx, ctx);
      const model = this.checkModel(entityTypes, definitions);
      let compiled;
      try {
        const q = parsed.data;
        compiled = compile(
          {
            metrics: q.metrics,
            dimensions: q.dimensions,
            filters: q.filters,
            ...(q.time
              ? {
                  time: {
                    from: q.time.from,
                    to: q.time.to,
                    ...(q.time.field ? { field: q.time.field } : {}),
                    ...(q.time.grain ? { grain: q.time.grain } : {}),
                  },
                }
              : {}),
            ...(q.orderBy ? { orderBy: q.orderBy } : {}),
            ...(q.limit !== undefined ? { limit: q.limit } : {}),
          },
          model,
          postgresJsonbDialect,
          {
            canRead: (_key, type) =>
              !type.readPermission ||
              (this.registry.isRegistered(type.readPermission) &&
                this.registry.has(ctx, type.readPermission)),
          },
        );
      } catch (e) {
        if (e instanceof SemanticQueryError) {
          if (e.code === 'forbidden') throw new ForbiddenError(e.message, e.details);
          throw new ValidationError(e.message, [{ path: e.code, message: e.message }]);
        }
        throw e;
      }
      const rows = await executeCompiled<Record<string, unknown>>(
        tx,
        compiled.sql,
        compiled.params,
      );
      return {
        columns: compiled.columns,
        rows,
        ...(options.explain ? { sql: compiled.sql } : {}),
      };
    });
  }

  private async load(
    tx: TenantTransaction,
    ctx: TenantContext,
  ): Promise<{
    entityTypes: Awaited<ReturnType<EntityTypeRepository['list']>>;
    definitions: SemanticDefinitionRow[];
  }> {
    const entityTypes = await new EntityTypeRepository(tx, ctx.tenantId).list();
    const definitions = await new SemanticDefinitionRepository(tx, ctx.tenantId).list();
    return { entityTypes, definitions };
  }

  private checkModel(
    entityTypes: Awaited<ReturnType<EntityTypeRepository['list']>>,
    definitions: readonly SemanticDefinitionRow[],
  ): SemanticModel {
    try {
      return modelOf(entityTypes, definitions);
    } catch (e) {
      if (e instanceof SemanticModelError)
        throw new ValidationError(e.message, [{ path: e.code, message: e.message }]);
      throw e;
    }
  }
}
