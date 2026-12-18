import { and, desc, eq, sql } from 'drizzle-orm';
import { connectorRuns, dataSources, parsers, rawRecords } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

export type DataSourceRow = typeof dataSources.$inferSelect;
export type ConnectorRunRow = typeof connectorRuns.$inferSelect;
export type RawRecordRow = typeof rawRecords.$inferSelect;
export type ParserRow = typeof parsers.$inferSelect;

export interface RawRecordInsert {
  externalId: string | null;
  contentHash: string;
  payload: unknown;
  storageKey?: string | null;
}

/** Data sources, runs, raw records and parsers of one tenant, inside its transaction. */
export class IngestionRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  /** The one upload source of an entity type, created on first use. */
  async uploadSourceFor(entityTypeId: string, entityTypeKey: string): Promise<DataSourceRow> {
    const [existing] = await this.tx
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.connectorType, 'upload'),
          sql`${dataSources.config}->>'entityTypeId' = ${entityTypeId}`,
        ),
      )
      .limit(1);
    if (existing) return existing;
    const [created] = await this.tx
      .insert(dataSources)
      .values({
        tenantId: this.tenantId,
        connectorType: 'upload',
        name: `Uploads: ${entityTypeKey}`,
        config: { entityTypeId },
      })
      .returning();
    if (!created) throw new Error('insert returned no row');
    return created;
  }

  async sourceById(id: string): Promise<DataSourceRow | null> {
    const [row] = await this.tx.select().from(dataSources).where(eq(dataSources.id, id)).limit(1);
    return row ?? null;
  }

  async startRun(
    sourceId: string,
    trigger: ConnectorRunRow['trigger'],
    metadata: Record<string, unknown>,
  ): Promise<ConnectorRunRow> {
    const [row] = await this.tx
      .insert(connectorRuns)
      .values({ tenantId: this.tenantId, sourceId, trigger, metadata })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  async runById(id: string): Promise<ConnectorRunRow | null> {
    const [row] = await this.tx
      .select()
      .from(connectorRuns)
      .where(eq(connectorRuns.id, id))
      .limit(1);
    return row ?? null;
  }

  async listRuns(sourceId: string, limit: number): Promise<ConnectorRunRow[]> {
    return this.tx
      .select()
      .from(connectorRuns)
      .where(eq(connectorRuns.sourceId, sourceId))
      .orderBy(desc(connectorRuns.startedAt))
      .limit(limit);
  }

  async updateRun(
    id: string,
    patch: Partial<
      Pick<
        ConnectorRunRow,
        'status' | 'finishedAt' | 'fetched' | 'written' | 'merged' | 'rejected' | 'error'
      >
    > & { metadata?: Record<string, unknown> },
  ): Promise<void> {
    const { metadata, ...rest } = patch;
    await this.tx
      .update(connectorRuns)
      .set(
        metadata
          ? {
              ...rest,
              metadata: sql`${connectorRuns.metadata} || ${JSON.stringify(metadata)}::jsonb`,
            }
          : rest,
      )
      .where(eq(connectorRuns.id, id));
  }

  /** Insert raw records, skipping content already held for this source. Returns how many were new. */
  async insertRawRecords(
    sourceId: string,
    runId: string,
    items: readonly RawRecordInsert[],
  ): Promise<number> {
    if (items.length === 0) return 0;
    let inserted = 0;
    const CHUNK = 500;
    for (let i = 0; i < items.length; i += CHUNK) {
      const rows = await this.tx
        .insert(rawRecords)
        .values(
          items.slice(i, i + CHUNK).map((it) => ({
            tenantId: this.tenantId,
            sourceId,
            runId,
            externalId: it.externalId,
            contentHash: it.contentHash,
            payload: it.payload,
            storageKey: it.storageKey ?? null,
          })),
        )
        .onConflictDoNothing({ target: [rawRecords.sourceId, rawRecords.contentHash] })
        .returning({ id: rawRecords.id });
      inserted += rows.length;
    }
    return inserted;
  }

  async rawRecordsOfRun(runId: string): Promise<RawRecordRow[]> {
    return this.tx
      .select()
      .from(rawRecords)
      .where(eq(rawRecords.runId, runId))
      .orderBy(rawRecords.seq);
  }

  async rawRecordsOfSource(sourceId: string): Promise<RawRecordRow[]> {
    return this.tx
      .select()
      .from(rawRecords)
      .where(eq(rawRecords.sourceId, sourceId))
      .orderBy(rawRecords.seq);
  }

  async rawRecordById(id: string): Promise<RawRecordRow | null> {
    const [row] = await this.tx.select().from(rawRecords).where(eq(rawRecords.id, id)).limit(1);
    return row ?? null;
  }

  async activeParserFor(sourceId: string): Promise<ParserRow | null> {
    const [row] = await this.tx
      .select()
      .from(parsers)
      .where(and(eq(parsers.sourceId, sourceId), eq(parsers.status, 'active')))
      .orderBy(desc(parsers.version))
      .limit(1);
    return row ?? null;
  }

  async parserById(id: string): Promise<ParserRow | null> {
    const [row] = await this.tx.select().from(parsers).where(eq(parsers.id, id)).limit(1);
    return row ?? null;
  }

  async insertParser(input: {
    kind: ParserRow['kind'];
    entityTypeId: string;
    sourceId: string | null;
    definition: unknown;
  }): Promise<ParserRow> {
    const [row] = await this.tx
      .insert(parsers)
      .values({ tenantId: this.tenantId, ...input })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  async updateParser(
    id: string,
    expectedVersion: number,
    definition: unknown,
  ): Promise<ParserRow | null> {
    const [row] = await this.tx
      .update(parsers)
      .set({ definition, version: expectedVersion + 1, updatedAt: new Date() })
      .where(and(eq(parsers.id, id), eq(parsers.version, expectedVersion)))
      .returning();
    return row ?? null;
  }

  /**
   * Model extractions an AI parser stored on earlier successful runs of a source (Spec 03 R3.18):
   * per raw record, the newest one made by the given parser id and version. Run metadata keeps
   * them under `aiExtractions`, keyed by raw record id.
   */
  async storedAiExtractions(
    sourceId: string,
    rawRecordIds: readonly string[],
    parserId: string,
    parserVersion: number,
  ): Promise<Map<string, unknown>> {
    const found = new Map<string, unknown>();
    if (rawRecordIds.length === 0) return found;
    const rows = await this.tx.execute<{ raw_record_id: string; extraction: unknown }>(sql`
      SELECT e.key AS raw_record_id, e.value AS extraction
      FROM connector_runs r
      CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(r.metadata->'aiExtractions') = 'object'
          THEN r.metadata->'aiExtractions' ELSE '{}'::jsonb END
      ) e
      WHERE r.source_id = ${sourceId}
        AND r.status = 'succeeded'
        AND e.key IN (${sql.join(
          rawRecordIds.map((id) => sql`${id}`),
          sql`, `,
        )})
        AND e.value->>'parserId' = ${parserId}
        AND e.value->>'parserVersion' = ${String(parserVersion)}
      ORDER BY r.started_at DESC`);
    for (const row of rows)
      if (!found.has(row.raw_record_id)) found.set(row.raw_record_id, row.extraction);
    return found;
  }

  /** Remove earlier rejections of a run's raw records before a replay writes fresh ones. */
  async clearRejectionsForRun(runId: string): Promise<void> {
    await this.tx.execute(
      sql`DELETE FROM rejected_records WHERE raw_record_id IN (SELECT id FROM raw_records WHERE run_id = ${runId})`,
    );
  }
}
