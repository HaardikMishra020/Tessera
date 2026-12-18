import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Schedule, SourceHealth } from '@tessera/schemas';
import type { Database } from '../client';
import { connectorRuns, dataSources } from '../schema';
import type { TenantTransaction } from '../tenant-scope';
import type { ConnectorRunRow, DataSourceRow } from './ingestion';

export interface DataSourceInsert {
  connectorType: string;
  name: string;
  stream: string;
  config: unknown;
  schedule: Schedule;
}

export interface DataSourcePatch {
  name?: string;
  stream?: string;
  config?: unknown;
  schedule?: Schedule;
}

/** One row of `app.list_scheduled_sources()`: what the worker's reconciler needs and nothing more. */
export interface ScheduledSource {
  id: string;
  tenantId: string;
  schedule: unknown;
}

/**
 * Data sources of one tenant (Spec 02, R2.5), inside its transaction. Configuration is stored as
 * the API hands it over, secrets already encrypted; this class never sees plaintext credentials.
 * Runs and raw records stay in IngestionRepository.
 */
export class DataSourceRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(): Promise<DataSourceRow[]> {
    return this.tx
      .select()
      .from(dataSources)
      .orderBy(asc(dataSources.name), asc(dataSources.createdAt));
  }

  async byId(id: string): Promise<DataSourceRow | null> {
    const [row] = await this.tx.select().from(dataSources).where(eq(dataSources.id, id)).limit(1);
    return row ?? null;
  }

  async insert(input: DataSourceInsert): Promise<DataSourceRow> {
    const [row] = await this.tx
      .insert(dataSources)
      .values({ tenantId: this.tenantId, ...input })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  async update(id: string, patch: DataSourcePatch): Promise<DataSourceRow | null> {
    const [row] = await this.tx
      .update(dataSources)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(dataSources.id, id))
      .returning();
    return row ?? null;
  }

  /** Removes the source and, through the foreign keys, its runs and raw records. */
  async delete(id: string): Promise<boolean> {
    const rows = await this.tx
      .delete(dataSources)
      .where(eq(dataSources.id, id))
      .returning({ id: dataSources.id });
    return rows.length > 0;
  }

  setSchedule(id: string, schedule: Schedule): Promise<DataSourceRow | null> {
    return this.update(id, { schedule });
  }

  /** The checkpoint a successful run reached; the next run resumes from it. */
  async setCheckpoint(id: string, checkpoint: unknown): Promise<void> {
    await this.tx
      .update(dataSources)
      .set({ checkpoint: checkpoint ?? null, updatedAt: new Date() })
      .where(eq(dataSources.id, id));
  }

  async setHealth(id: string, health: SourceHealth, lastRunAt: Date): Promise<void> {
    await this.tx
      .update(dataSources)
      .set({ health, lastRunAt, updatedAt: new Date() })
      .where(eq(dataSources.id, id));
  }

  /** The run of this source that is still running, if any (R2.8: two runs never overlap). */
  async runningRunFor(sourceId: string): Promise<ConnectorRunRow | null> {
    const [row] = await this.tx
      .select()
      .from(connectorRuns)
      .where(and(eq(connectorRuns.sourceId, sourceId), eq(connectorRuns.status, 'running')))
      .orderBy(desc(connectorRuns.startedAt))
      .limit(1);
    return row ?? null;
  }
}

/**
 * Every active, unpaused, interval or cron source across tenants, for the worker's scheduler. The
 * only cross-tenant read in the platform: it goes through the SECURITY DEFINER function of
 * migration 0009, which returns ids and schedule documents and nothing else.
 */
export async function listScheduledSources(db: Database): Promise<ScheduledSource[]> {
  const rows = await db.execute<{ id: string; tenant_id: string; schedule: unknown }>(
    sql`SELECT id, tenant_id, schedule FROM app.list_scheduled_sources()`,
  );
  return [...rows].map((r) => ({ id: r.id, tenantId: r.tenant_id, schedule: r.schedule }));
}
