import { sql } from 'drizzle-orm';
import type { DomainEvent, DrainResult, OutboxStore } from '@tessera/core';
import type { Database } from './client';
import { eventOutbox } from './schema';
import type { TenantTransaction } from './tenant-scope';

/**
 * Producer side: appends inside the tenant transaction that made the change (same commit).
 */
export class PgOutboxAppender implements Pick<OutboxStore, 'append'> {
  constructor(private readonly tx: TenantTransaction) {}

  async append(event: DomainEvent): Promise<void> {
    await this.tx.insert(eventOutbox).values({
      id: event.id,
      tenantId: event.tenantId,
      type: event.type,
      payload: event.payload as object,
      correlationId: event.correlationId,
      occurredAt: new Date(event.occurredAt),
    });
  }
}

type OutboxRow = {
  id: string;
  tenant_id: string;
  type: string;
  payload: unknown;
  correlation_id: string;
  occurred_at: Date;
};

/**
 * Consumer side, used by the worker outside any tenant scope. Claims a batch with
 * FOR UPDATE SKIP LOCKED inside one transaction, handles each event, and records the outcome in
 * that same transaction, so two concurrent drains never deliver the same event twice.
 */
export class PgOutboxDrainer implements Pick<OutboxStore, 'drain'> {
  constructor(private readonly db: Database) {}

  async drain(limit: number, handle: (event: DomainEvent) => Promise<void>): Promise<DrainResult> {
    return this.db.transaction(async (tx) => {
      const claimed = await tx.execute<OutboxRow>(sql`
        SELECT id, tenant_id, type, payload, correlation_id, occurred_at
        FROM event_outbox
        WHERE published_at IS NULL
        ORDER BY occurred_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`);
      const result: DrainResult = { published: 0, failed: 0 };
      for (const row of claimed) {
        const event: DomainEvent = {
          id: row.id,
          tenantId: row.tenant_id,
          type: row.type,
          payload: row.payload,
          correlationId: row.correlation_id,
          occurredAt: new Date(row.occurred_at).toISOString(),
        };
        try {
          await handle(event);
          await tx.execute(sql`UPDATE event_outbox SET published_at = now() WHERE id = ${row.id}`);
          result.published += 1;
        } catch (e) {
          const message = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
          await tx.execute(
            sql`UPDATE event_outbox SET attempts = attempts + 1, last_error = ${message} WHERE id = ${row.id}`,
          );
          result.failed += 1;
        }
      }
      return result;
    });
  }
}

/** Both halves on one database; the producer half still needs a tenant transaction per append. */
export class PgOutboxStore implements OutboxStore {
  private readonly drainer: PgOutboxDrainer;
  constructor(
    private readonly db: Database,
    private readonly tx: TenantTransaction,
  ) {
    this.drainer = new PgOutboxDrainer(db);
  }
  append(event: DomainEvent): Promise<void> {
    return new PgOutboxAppender(this.tx).append(event);
  }
  drain(limit: number, handle: (event: DomainEvent) => Promise<void>): Promise<DrainResult> {
    return this.drainer.drain(limit, handle);
  }
}
