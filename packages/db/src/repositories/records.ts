import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { PreparedRecord, RecordStore, RejectedCandidate } from '@tessera/parser-sdk';
import { entityTypeSchema, type EntityType } from '@tessera/schemas';
import {
  connectorRuns,
  dataSources,
  entityTypes,
  parsers,
  rawRecords,
  records,
  recordSources,
  rejectedRecords,
} from '../schema';
import type { TenantTransaction } from '../tenant-scope';

export interface RecordRow {
  id: string;
  entityTypeId: string;
  data: Record<string, unknown>;
  naturalKeyHash: string;
  confidence: number;
  validFrom: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A typed record with the parser that last wrote it, for the lineage view (R2.24). */
export interface RecordWithParserRow extends RecordRow {
  parserId: string | null;
}

/** A parser as lineage shows it: the row's current version and when it last changed. */
export interface LineageParserRow {
  id: string;
  kind: 'mapping' | 'ai' | 'code';
  version: number;
  updatedAt: Date;
}

/** One raw record a typed record came from, with its source, run and parser (R2.24). */
export interface LineageEntryRow {
  rawRecordId: string;
  externalId: string | null;
  payload: unknown;
  storageKey: string | null;
  fetchedAt: Date;
  /** When the raw record was first linked to the typed record. */
  linkedAt: Date;
  source: { id: string; name: string; connectorType: string };
  run: {
    id: string;
    trigger: string;
    status: string;
    startedAt: Date;
    finishedAt: Date | null;
    metadata: Record<string, unknown>;
  };
  parser: LineageParserRow | null;
}

/**
 * Postgres implementation of the parser SDK's RecordStore plus read helpers. Runs inside a tenant
 * transaction; row-level security scopes everything to that tenant.
 */
export class PgRecordStore implements RecordStore {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async entityTypeById(id: string): Promise<EntityType | null> {
    const [row] = await this.tx
      .select({ definition: entityTypes.definition })
      .from(entityTypes)
      .where(and(eq(entityTypes.id, id), eq(entityTypes.status, 'active')))
      .limit(1);
    return row ? entityTypeSchema.parse(row.definition) : null;
  }

  async entityTypeByKey(key: string): Promise<{ id: string; definition: EntityType } | null> {
    const [row] = await this.tx
      .select({ id: entityTypes.id, definition: entityTypes.definition })
      .from(entityTypes)
      .where(and(eq(entityTypes.key, key), eq(entityTypes.status, 'active')))
      .limit(1);
    return row ? { id: row.id, definition: entityTypeSchema.parse(row.definition) } : null;
  }

  async recordIdByNaturalKey(entityTypeId: string, naturalKeyHash: string): Promise<string | null> {
    const [row] = await this.tx
      .select({ id: records.id })
      .from(records)
      .where(
        and(eq(records.entityTypeId, entityTypeId), eq(records.naturalKeyHash, naturalKeyHash)),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * One statement per batch: new natural keys insert, existing ones merge (new values win, old
   * values survive where the new document is silent). xmax is unavailable on partitioned tables, so an
   * update stamps updated_at with clock_timestamp(): inserted rows keep created_at = updated_at.
   */
  async upsert(
    prepared: PreparedRecord[],
    parserId: string | null,
  ): Promise<{ created: number; merged: number }> {
    if (prepared.length === 0) return { created: 0, merged: 0 };
    const rows = await this.tx
      .insert(records)
      .values(
        prepared.map((p) => ({
          tenantId: this.tenantId,
          entityTypeId: p.entityTypeId,
          data: p.data,
          naturalKeyHash: p.naturalKeyHash,
          rawRecordId: p.rawRecordId,
          parserId,
          confidence: p.confidence,
          validFrom: p.validFrom ? new Date(p.validFrom) : null,
        })),
      )
      .onConflictDoUpdate({
        target: [records.tenantId, records.entityTypeId, records.naturalKeyHash],
        set: {
          data: sql`${records.data} || excluded.data`,
          rawRecordId: sql`coalesce(excluded.raw_record_id, ${records.rawRecordId})`,
          parserId: sql`coalesce(excluded.parser_id, ${records.parserId})`,
          confidence: sql`least(${records.confidence}, excluded.confidence)`,
          validFrom: sql`coalesce(excluded.valid_from, ${records.validFrom})`,
          updatedAt: sql`clock_timestamp()`,
        },
      })
      .returning({
        id: records.id,
        naturalKeyHash: records.naturalKeyHash,
        inserted: sql<boolean>`(${records.createdAt} = ${records.updatedAt})`,
      });

    const idByHash = new Map(rows.map((r) => [r.naturalKeyHash, r.id]));
    const lineage = prepared
      .filter((p) => p.rawRecordId !== null)
      .map((p) => ({
        tenantId: this.tenantId,
        recordId: idByHash.get(p.naturalKeyHash) ?? '',
        rawRecordId: p.rawRecordId ?? '',
        parserId,
      }))
      .filter((l) => l.recordId !== '');
    if (lineage.length > 0)
      await this.tx.insert(recordSources).values(lineage).onConflictDoNothing();

    const created = rows.filter((r) => r.inserted).length;
    return { created, merged: rows.length - created };
  }

  async reject(
    rejections: RejectedCandidate[],
    parserId: string | null,
    runId: string | null,
  ): Promise<void> {
    if (rejections.length === 0) return;
    await this.tx.insert(rejectedRecords).values(
      rejections.map((r) => ({
        tenantId: this.tenantId,
        rawRecordId: r.candidate.rawRecordId,
        parserId,
        entityTypeId: isUuid(r.candidate.entityTypeId) ? r.candidate.entityTypeId : null,
        runId,
        candidate: r.candidate.data,
        errors: r.errors,
      })),
    );
  }

  async list(entityTypeId: string, limit: number, offset: number): Promise<RecordRow[]> {
    const rows = await this.tx
      .select()
      .from(records)
      .where(eq(records.entityTypeId, entityTypeId))
      .orderBy(desc(records.updatedAt), records.id)
      .limit(limit)
      .offset(offset);
    return rows.map((r) => ({
      id: r.id,
      entityTypeId: r.entityTypeId,
      data: r.data as Record<string, unknown>,
      naturalKeyHash: r.naturalKeyHash,
      confidence: r.confidence,
      validFrom: r.validFrom,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async count(entityTypeId: string): Promise<number> {
    const [row] = await this.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(records)
      .where(eq(records.entityTypeId, entityTypeId));
    return row?.n ?? 0;
  }

  async listRejected(
    entityTypeId: string,
    limit: number,
  ): Promise<(typeof rejectedRecords.$inferSelect)[]> {
    return this.tx
      .select()
      .from(rejectedRecords)
      .where(eq(rejectedRecords.entityTypeId, entityTypeId))
      .orderBy(desc(rejectedRecords.at))
      .limit(limit);
  }

  /** One typed record of an entity type, or null when it does not exist in this tenant. */
  async byId(entityTypeId: string, id: string): Promise<RecordWithParserRow | null> {
    const [r] = await this.tx
      .select()
      .from(records)
      .where(and(eq(records.entityTypeId, entityTypeId), eq(records.id, id)))
      .limit(1);
    if (!r) return null;
    return {
      id: r.id,
      entityTypeId: r.entityTypeId,
      data: r.data as Record<string, unknown>,
      naturalKeyHash: r.naturalKeyHash,
      confidence: r.confidence,
      validFrom: r.validFrom,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      parserId: r.parserId,
    };
  }

  async parserById(id: string): Promise<LineageParserRow | null> {
    const [row] = await this.tx
      .select({
        id: parsers.id,
        kind: parsers.kind,
        version: parsers.version,
        updatedAt: parsers.updatedAt,
      })
      .from(parsers)
      .where(eq(parsers.id, id))
      .limit(1);
    return row ?? null;
  }

  /**
   * Every raw record a typed record came from, oldest link first, with its source, run and the
   * parser that linked it (R2.24). More than one entry means the record merged several raw records.
   */
  async lineageEntries(recordId: string): Promise<LineageEntryRow[]> {
    const rows = await this.tx
      .select({
        rawRecordId: rawRecords.id,
        externalId: rawRecords.externalId,
        payload: rawRecords.payload,
        storageKey: rawRecords.storageKey,
        fetchedAt: rawRecords.fetchedAt,
        linkedAt: recordSources.at,
        sourceId: dataSources.id,
        sourceName: dataSources.name,
        connectorType: dataSources.connectorType,
        runId: connectorRuns.id,
        trigger: connectorRuns.trigger,
        runStatus: connectorRuns.status,
        startedAt: connectorRuns.startedAt,
        finishedAt: connectorRuns.finishedAt,
        runMetadata: connectorRuns.metadata,
        parserId: parsers.id,
        parserKind: parsers.kind,
        parserVersion: parsers.version,
        parserUpdatedAt: parsers.updatedAt,
      })
      .from(recordSources)
      .innerJoin(rawRecords, eq(rawRecords.id, recordSources.rawRecordId))
      .innerJoin(dataSources, eq(dataSources.id, rawRecords.sourceId))
      .innerJoin(connectorRuns, eq(connectorRuns.id, rawRecords.runId))
      .leftJoin(parsers, eq(parsers.id, recordSources.parserId))
      .where(eq(recordSources.recordId, recordId))
      .orderBy(asc(recordSources.at), asc(rawRecords.seq));
    return rows.map((r) => ({
      rawRecordId: r.rawRecordId,
      externalId: r.externalId,
      payload: r.payload,
      storageKey: r.storageKey,
      fetchedAt: r.fetchedAt,
      linkedAt: r.linkedAt,
      source: { id: r.sourceId, name: r.sourceName, connectorType: r.connectorType },
      run: {
        id: r.runId,
        trigger: r.trigger,
        status: r.runStatus,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        metadata: isObject(r.runMetadata) ? r.runMetadata : {},
      },
      parser:
        r.parserId !== null &&
        r.parserKind !== null &&
        r.parserVersion !== null &&
        r.parserUpdatedAt !== null
          ? {
              id: r.parserId,
              kind: r.parserKind,
              version: r.parserVersion,
              updatedAt: r.parserUpdatedAt,
            }
          : null,
    }));
  }

  /** Lineage of one record: the raw record ids that produced it. */
  async lineage(recordId: string): Promise<string[]> {
    const rows = await this.tx
      .select({ rawRecordId: recordSources.rawRecordId })
      .from(recordSources)
      .where(eq(recordSources.recordId, recordId))
      .orderBy(recordSources.at);
    return rows.map((r) => r.rawRecordId);
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
