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
  readCurrencySettings,
  tenantScope,
  type DatabaseHandle,
  type SemanticDefinitionKind,
  type SemanticDefinitionRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  buildCatalog,
  buildModel,
  compile,
  currencyWarnings,
  postgresJsonbDialect,
  SemanticModelError,
  SemanticQueryError,
  type ColumnMeta,
  type CompiledQuery,
  type CurrencyOptions,
  type PlanOptions,
  type QueryWarning,
  type SemanticCatalog,
  type SemanticModel,
  type SemanticModelDefinition,
  type SemanticQuery,
} from '@tessera/semantic';
import { dimensionSchema, metricSchema, semanticQuerySchema } from '@tessera/schemas';
import type { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import {
  cacheTtlSecondsFromEnv,
  canonicalJson,
  QUERY_CACHE,
  resultKey,
  sha256,
  type QueryCache,
} from './query-cache';
import { modelDefinitionOf } from './semantic-model';

/** A dimension or metric document as its schema parsed it. */
type DefinitionDocument = z.infer<typeof dimensionSchema> | z.infer<typeof metricSchema>;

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
  /** Amounts left out of a converted total for want of a rate (R2.23); empty otherwise. */
  warnings: QueryWarning[];
  /** Whether the rows came from the result cache; `bypass` when `explain` was asked (R1.29). */
  cache: 'hit' | 'miss' | 'bypass';
  /** The SQL that ran, for the gate's evidence that widgets hold none (Spec 01 gate). */
  sql?: string;
}

/**
 * A validated semantic query in the compiler's shape. Shared with the configuration assistant,
 * which compiles every proposed widget query without running it (Spec 06, R6.11).
 */
export function compilerQuery(q: z.infer<typeof semanticQuerySchema>): SemanticQuery {
  return {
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
  };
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
 *
 * Results are cached (R1.29) under a key built from the tenant, the query, a hash of the model
 * and the write version of every entity type the query reads, so a changed definition or a
 * record write to any of those types makes the next query a miss. Refused and invalid queries
 * never reach the cache, and `explain` bypasses it so the gate always sees the SQL that ran.
 */
@Injectable()
export class SemanticService {
  private readonly registry: PermissionRegistry;
  private readonly cacheTtlSeconds = cacheTtlSecondsFromEnv();

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(QUERY_CACHE) private readonly cache: QueryCache,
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

  /**
   * What a query builder may offer (Spec 04, R4.6): built from the same model and read check the
   * query endpoint uses, so every entry is a query `query` accepts for this caller.
   */
  async catalog(ctx: TenantContext): Promise<SemanticCatalog> {
    this.registry.require(ctx, 'semantic.query');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { entityTypes, definitions } = await this.load(tx, ctx);
      const model = this.checkModel(modelDefinitionOf(entityTypes, definitions));
      return buildCatalog(model, this.readOptions(ctx));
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
    const parsed = this.parseDefinition(kind, key, body);
    return tenantScope(this.database.db, ctx, (tx) =>
      this.writeIn(tx, ctx, kind, key, parsed, expectedVersion),
    );
  }

  /**
   * `save` inside the caller's transaction, with the same model check, audit row and event: for
   * the approval of an AI proposal, which creates several objects in one transaction (Spec 06,
   * R6.16). The model is read in that transaction, so it sees what the approval wrote before.
   */
  async saveIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    kind: SemanticDefinitionKind,
    key: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<DefinitionView> {
    this.registry.require(ctx, 'semantic.manage');
    return this.writeIn(tx, ctx, kind, key, this.parseDefinition(kind, key, body), expectedVersion);
  }

  private parseDefinition(
    kind: SemanticDefinitionKind,
    key: string,
    body: unknown,
  ): DefinitionDocument {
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
    return parsed.data;
  }

  private async writeIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    kind: SemanticDefinitionKind,
    key: string,
    definition: DefinitionDocument,
    expectedVersion: number | null,
  ): Promise<DefinitionView> {
    const repo = new SemanticDefinitionRepository(tx, ctx.tenantId);
    const { entityTypes, definitions } = await this.load(tx, ctx);
    const current = definitions.find((d) => d.kind === kind && d.key === key) ?? null;
    if (current && expectedVersion !== null && expectedVersion !== current.version)
      throw new ConflictError(`The ${kind} ${key} was changed by someone else`, {
        currentVersion: current.version,
      });
    const doc = definition as { entityType?: string };
    const entityTypeId = doc.entityType
      ? (entityTypes.find((t) => t.key === doc.entityType)?.id ?? null)
      : null;
    const candidate = {
      id: current?.id ?? '',
      tenantId: ctx.tenantId,
      kind,
      key,
      entityTypeId,
      definition,
      version: current?.version ?? 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    } satisfies SemanticDefinitionRow;
    this.checkModel(
      modelDefinitionOf(entityTypes, [...definitions.filter((d) => d !== current), candidate]),
    );
    const row = current
      ? await repo.update(current.id, current.version, { entityTypeId, definition })
      : await repo.insert({ kind, key, entityTypeId, definition });
    if (!row) throw new ConflictError(`The ${kind} ${key} was changed by someone else`);
    await new PgAuditWriter(tx).write(ctx, {
      action: current ? 'semantic.update' : 'semantic.create',
      targetType: `semantic_${kind}`,
      targetId: row.id,
      before: current?.definition ?? null,
      after: definition,
    });
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'semantic.changed', { kind, key, version: row.version }),
    );
    return view(row);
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
        modelDefinitionOf(
          entityTypes,
          definitions.filter((d) => d !== current),
        ),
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

  /** R1.26 to R1.29: validate, compile and run one semantic query, through the result cache. */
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
      const definition = modelDefinitionOf(entityTypes, definitions);
      const model = this.checkModel(definition);
      const currency: CurrencyOptions = await readCurrencySettings(tx, ctx.tenantId);
      const compiled = this.compileOrThrow(ctx, parsed.data, model, currency);
      if (options.explain) {
        const { rows, warnings } = await this.execute(tx, compiled);
        return { columns: compiled.columns, rows, warnings, cache: 'bypass', sql: compiled.sql };
      }
      const key = resultKey({
        tenantId: ctx.tenantId,
        query: parsed.data,
        // The reporting currency and rate table change results like a definition does.
        modelHash: sha256(canonicalJson({ definition, currency })),
        versions: await this.cache.versions(ctx.tenantId, compiled.entityTypeIds),
      });
      const hit = await this.cache.get(key);
      if (hit)
        return { columns: hit.columns, rows: hit.rows, warnings: hit.warnings ?? [], cache: 'hit' };
      const { rows, warnings } = await this.execute(tx, compiled);
      await this.cache.set(
        key,
        { columns: compiled.columns, rows, warnings },
        this.cacheTtlSeconds,
      );
      return { columns: compiled.columns, rows, warnings, cache: 'miss' };
    });
  }

  /** Run the compiled query and, when it converts money, its missing-rate check (R2.23). */
  private async execute(
    tx: TenantTransaction,
    compiled: CompiledQuery,
  ): Promise<{ rows: Record<string, unknown>[]; warnings: QueryWarning[] }> {
    const rows = await executeCompiled<Record<string, unknown>>(tx, compiled.sql, compiled.params);
    const check = compiled.currencyCheck
      ? await executeCompiled<Record<string, unknown>>(
          tx,
          compiled.currencyCheck.sql,
          compiled.currencyCheck.params,
        )
      : [];
    return { rows, warnings: currencyWarnings(check) };
  }

  private compileOrThrow(
    ctx: TenantContext,
    q: z.infer<typeof semanticQuerySchema>,
    model: SemanticModel,
    currency: CurrencyOptions,
  ): CompiledQuery {
    try {
      return compile(compilerQuery(q), model, postgresJsonbDialect, {
        ...this.readOptions(ctx),
        currency,
      });
    } catch (e) {
      if (e instanceof SemanticQueryError) {
        if (e.code === 'forbidden') throw new ForbiddenError(e.message, e.details);
        throw new ValidationError(e.message, [{ path: e.code, message: e.message }]);
      }
      throw e;
    }
  }

  /** The entity type read check every query and the catalog share. */
  private readOptions(ctx: TenantContext): PlanOptions {
    return {
      canRead: (_key, type) =>
        !type.readPermission ||
        (this.registry.isRegistered(type.readPermission) &&
          this.registry.has(ctx, type.readPermission)),
    };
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

  /** Build the model or turn its error into a 400, so a bad definition is never saved or queried. */
  private checkModel(definition: SemanticModelDefinition): SemanticModel {
    try {
      return buildModel(definition);
    } catch (e) {
      if (e instanceof SemanticModelError)
        throw new ValidationError(e.message, [{ path: e.code, message: e.message }]);
      throw e;
    }
  }
}
