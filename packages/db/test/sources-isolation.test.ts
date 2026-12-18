import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataSourceRepository, listScheduledSources } from '../src/repositories/sources';
import { IngestionRepository } from '../src/repositories/ingestion';
import { dataSources } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for data_sources (migration 0005, extended by 0009) and the scheduler's cross-tenant read. */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;
let sourceA: string;
let sourceB: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  sourceA = await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
    const repo = new DataSourceRepository(tx, tenantA);
    await repo.insert({
      connectorType: 'rest',
      name: 'Manual one',
      stream: 'default',
      config: { url: 'https://a.test' },
      schedule: { kind: 'manual', paused: false },
    });
    const row = await repo.insert({
      connectorType: 'rest',
      name: 'Every quarter hour',
      stream: 'default',
      config: { url: 'https://a.test', token: 'enc:v1:x:y:z' },
      schedule: { kind: 'interval', everyMinutes: 15, paused: false },
    });
    return row.id;
  });
  sourceB = await tenantScope(tdb.app.db, { tenantId: tenantB }, async (tx) => {
    const repo = new DataSourceRepository(tx, tenantB);
    await repo.insert({
      connectorType: 'rest',
      name: 'Paused',
      stream: 'default',
      config: {},
      schedule: { kind: 'cron', expression: '0 6 * * *', timezone: 'UTC', paused: true },
    });
    const row = await repo.insert({
      connectorType: 'rest',
      name: 'Nightly',
      stream: 'items',
      config: {},
      schedule: { kind: 'cron', expression: '0 6 * * *', timezone: 'Europe/London', paused: false },
    });
    return row.id;
  });
});
afterAll(async () => {
  await tdb?.stop();
});

describe('data_sources isolation', () => {
  it('each tenant lists only its own sources, with the 0009 defaults', async () => {
    const a = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new DataSourceRepository(tx, tenantA).list(),
    );
    expect(a.map((s) => s.name)).toEqual(['Every quarter hour', 'Manual one']);
    expect(a[0]).toMatchObject({
      stream: 'default',
      health: 'unknown',
      checkpoint: null,
      lastRunAt: null,
    });
    const bSeesA = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new DataSourceRepository(tx, tenantB).byId(sourceA),
    );
    expect(bSeesA).toBeNull();
  });

  it('refuses a source written for another tenant and ignores updates and deletes aimed across', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx
          .insert(dataSources)
          .values({ tenantId: tenantB, connectorType: 'rest', name: 'Smuggled' }),
      ),
      /row-level security/,
    );
    const updated = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new DataSourceRepository(tx, tenantA).update(sourceB, { name: 'Renamed' }),
    );
    const deleted = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new DataSourceRepository(tx, tenantA).delete(sourceB),
    );
    expect(updated).toBeNull();
    expect(deleted).toBe(false);
    const [still] = await tdb.admin<
      { name: string }[]
    >`SELECT name FROM data_sources WHERE id = ${sourceB}`;
    expect(still?.name).toBe('Nightly');
  });

  it('checkpoint, health and schedule updates stay inside the tenant', async () => {
    await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
      const repo = new DataSourceRepository(tx, tenantA);
      await repo.setCheckpoint(sourceA, { cursor: 42 });
      await repo.setHealth(sourceA, 'warning', new Date('2026-12-18T10:00:00Z'));
      await repo.setSchedule(sourceA, { kind: 'interval', everyMinutes: 5, paused: false });
    });
    const row = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new DataSourceRepository(tx, tenantA).byId(sourceA),
    );
    expect(row).toMatchObject({
      checkpoint: { cursor: 42 },
      health: 'warning',
      schedule: { kind: 'interval', everyMinutes: 5 },
    });
    expect(row?.lastRunAt?.toISOString()).toBe('2026-12-18T10:00:00.000Z');
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx
          .update(dataSources)
          .set({ health: 'nope' as 'healthy' })
          .where(sql`id = ${sourceA}`),
      ),
      /check constraint/,
    );
  });

  it('runningRunFor finds only a running run of the source and skipped is an accepted status', async () => {
    await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
      const ingestion = new IngestionRepository(tx, tenantA);
      const repo = new DataSourceRepository(tx, tenantA);
      expect(await repo.runningRunFor(sourceA)).toBeNull();
      const run = await ingestion.startRun(sourceA, 'manual', {});
      expect((await repo.runningRunFor(sourceA))?.id).toBe(run.id);
      await ingestion.updateRun(run.id, { status: 'skipped', finishedAt: new Date() });
      expect(await repo.runningRunFor(sourceA)).toBeNull();
    });
  });

  it('the scheduler read returns active, unpaused interval and cron sources of every tenant and nothing else', async () => {
    const scheduled = await listScheduledSources(tdb.app.db);
    expect(scheduled.map((s) => [s.tenantId, s.id]).sort()).toEqual(
      [
        [tenantA, sourceA],
        [tenantB, sourceB],
      ].sort(),
    );
    expect(scheduled.find((s) => s.id === sourceB)?.schedule).toMatchObject({
      kind: 'cron',
      expression: '0 6 * * *',
    });
    expect(Object.keys(scheduled[0] ?? {}).sort()).toEqual(['id', 'schedule', 'tenantId']);
    await tdb.admin`UPDATE data_sources SET status = 'archived' WHERE id = ${sourceB}`;
    expect((await listScheduledSources(tdb.app.db)).map((s) => s.id)).toEqual([sourceA]);
  });
});
