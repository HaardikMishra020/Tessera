import { EventBus, createTenantContext, type DomainEvent } from '@tessera/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAuditWriter } from '../src/audit-writer';
import { PgOutboxAppender, PgOutboxDrainer } from '../src/outbox-store';
import { auditLog, eventOutbox } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { startTestDatabase, type TestDatabase } from '../src/testing';

let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const rows = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('tenant-a', 'A'), ('tenant-b', 'B') RETURNING id, slug`;
  tenantA = rows.find((r) => r.slug === 'tenant-a')?.id ?? '';
  tenantB = rows.find((r) => r.slug === 'tenant-b')?.id ?? '';
});
afterAll(async () => {
  await tdb?.stop();
});

describe('PgAuditWriter', () => {
  it('writes a row in the tenant transaction that only that tenant can read', async () => {
    const ctx = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    await tenantScope(tdb.app.db, ctx, (tx) =>
      new PgAuditWriter(tx).write(ctx, {
        action: 'config.publish',
        targetType: 'page',
        targetId: 'overview',
        after: { version: 2 },
      }),
    );
    const mine = await tenantScope(tdb.app.db, ctx, (tx) => tx.select().from(auditLog));
    const theirs = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx.select().from(auditLog),
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      action: 'config.publish',
      targetId: 'overview',
      correlationId: ctx.correlationId,
      after: { version: 2 },
    });
    expect(theirs).toHaveLength(0);
  });

  it('rolls the audit row back with the change it belongs to', async () => {
    const ctx = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    await expect(
      tenantScope(tdb.app.db, ctx, async (tx) => {
        await new PgAuditWriter(tx).write(ctx, { action: 'x.fail', targetType: 't' });
        throw new Error('change failed after audit write');
      }),
    ).rejects.toThrow(/change failed/);
    const rows = await tenantScope(tdb.app.db, ctx, (tx) => tx.select().from(auditLog));
    expect(rows.filter((r) => r.action === 'x.fail')).toHaveLength(0);
  });
});

describe('Postgres outbox', () => {
  async function publish(tenantId: string, n: number): Promise<DomainEvent[]> {
    const ctx = createTenantContext({ tenantId, actorType: 'system' });
    return tenantScope(tdb.app.db, ctx, async (tx) => {
      const bus = new EventBus({
        append: (e) => new PgOutboxAppender(tx).append(e),
        drain: async () => ({ published: 0, failed: 0 }),
      });
      const out: DomainEvent[] = [];
      for (let i = 0; i < n; i += 1) out.push(await bus.publish(ctx, 'records.written', { i }));
      return out;
    });
  }

  it('two concurrent drains deliver every event from every tenant exactly once', async () => {
    const published = [...(await publish(tenantA, 12)), ...(await publish(tenantB, 8))];
    const delivered: string[] = [];
    const slowHandler = async (e: DomainEvent): Promise<void> => {
      await new Promise((r) => setTimeout(r, 5));
      delivered.push(e.id);
    };
    const drainer = new PgOutboxDrainer(tdb.app.db);
    const results = await Promise.all([
      drainer.drain(7, slowHandler),
      drainer.drain(7, slowHandler),
      drainer.drain(7, slowHandler),
    ]);
    let more = await drainer.drain(50, slowHandler);
    while (more.published > 0) more = await drainer.drain(50, slowHandler);
    const total = results.reduce((n, r) => n + r.published, 0);
    expect(total).toBeGreaterThan(0);
    expect(new Set(delivered).size).toBe(delivered.length);
    expect(delivered.sort()).toEqual(published.map((e) => e.id).sort());
    const pending = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM event_outbox WHERE published_at IS NULL`;
    expect(pending[0]?.n).toBe(0);
  });

  it('keeps a failed event pending with attempts and last_error, then delivers it on retry', async () => {
    const [event] = await publish(tenantA, 1);
    const drainer = new PgOutboxDrainer(tdb.app.db);
    let calls = 0;
    const flaky = async (): Promise<void> => {
      calls += 1;
      if (calls === 1) throw new Error('subscriber down');
    };
    expect(await drainer.drain(10, flaky)).toEqual({ published: 0, failed: 1 });
    const [row] = await tdb.admin<
      { attempts: number; last_error: string; published_at: Date | null }[]
    >`
      SELECT attempts, last_error, published_at FROM event_outbox WHERE id = ${event?.id ?? ''}`;
    expect(row).toMatchObject({ attempts: 1, last_error: 'subscriber down', published_at: null });
    expect(await drainer.drain(10, flaky)).toEqual({ published: 1, failed: 0 });
  });

  it('is readable by the application role without a tenant scope, because the worker drains all tenants', async () => {
    const rows = await tdb.app.db.select({ id: eventOutbox.id }).from(eventOutbox);
    expect(rows.length).toBeGreaterThan(0);
  });
});
