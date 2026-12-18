import { DataSourceRepository, tenantScope } from '@tessera/db';
import { startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import type { Schedule } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectorRunJob } from '../src/processors/connector-run';
import {
  reconcileSchedules,
  repeatOf,
  schedulerId,
  type JobSchedulerSummary,
  type RepeatSpec,
  type SchedulerQueue,
} from '../src/scheduler';

/** The three BullMQ operations the reconciler uses, in memory. */
class FakeQueue implements SchedulerQueue {
  readonly schedulers = new Map<
    string,
    { repeat: RepeatSpec; template: { name: string; data: ConnectorRunJob } }
  >();
  readonly log: string[] = [];

  constructor(seedIds: string[] = []) {
    for (const id of seedIds)
      this.schedulers.set(id, {
        repeat: { every: 60_000 },
        template: {
          name: 'connector.run',
          data: { tenantId: 't', sourceId: id, trigger: 'schedule' },
        },
      });
  }

  async upsertJobScheduler(
    id: string,
    repeat: RepeatSpec,
    template: { name: string; data: ConnectorRunJob },
  ): Promise<void> {
    this.schedulers.set(id, { repeat, template });
    this.log.push(`upsert ${id}`);
  }

  async removeJobScheduler(id: string): Promise<boolean> {
    this.log.push(`remove ${id}`);
    return this.schedulers.delete(id);
  }

  async getJobSchedulers(): Promise<JobSchedulerSummary[]> {
    return [...this.schedulers.entries()].map(([key, s]) => ({ key, ...s.repeat }));
  }
}

let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;
let intervalId: string;
let cronId: string;
let manualId: string;

async function setSchedule(tenantId: string, sourceId: string, schedule: Schedule): Promise<void> {
  await tenantScope(tdb.app.db, { tenantId }, (tx) =>
    new DataSourceRepository(tx, tenantId).setSchedule(sourceId, schedule),
  );
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  const insert = (tenantId: string, name: string, schedule: Schedule) =>
    tenantScope(
      tdb.app.db,
      { tenantId },
      async (tx) =>
        (
          await new DataSourceRepository(tx, tenantId).insert({
            connectorType: 'rest',
            name,
            stream: 'default',
            config: {},
            schedule,
          })
        ).id,
    );
  intervalId = await insert(tenantA, 'Interval', {
    kind: 'interval',
    everyMinutes: 15,
    paused: false,
  });
  manualId = await insert(tenantA, 'Manual', { kind: 'manual', paused: false });
  cronId = await insert(tenantB, 'Cron', {
    kind: 'cron',
    expression: '0 6 * * 1-5',
    timezone: 'Europe/London',
    paused: false,
  });
});
afterAll(async () => {
  await tdb?.stop();
});

describe('repeatOf', () => {
  it('maps schedules to BullMQ repeat options', () => {
    expect(repeatOf({ kind: 'manual', paused: false })).toBeNull();
    expect(repeatOf({ kind: 'interval', everyMinutes: 5, paused: false })).toEqual({
      every: 300_000,
    });
    expect(repeatOf({ kind: 'interval', everyMinutes: 5, paused: true })).toBeNull();
    expect(
      repeatOf({ kind: 'cron', expression: '0 6 * * *', timezone: 'UTC', paused: false }),
    ).toEqual({ pattern: '0 6 * * *', tz: 'UTC' });
  });
});

describe('reconcileSchedules (R2.7)', () => {
  it('creates a scheduler per scheduled source across tenants, ignores manual ones and removes strays', async () => {
    const queue = new FakeQueue(['source-gone-long-ago', 'outbox.drain']);
    const r = await reconcileSchedules(tdb.app.db, queue);
    expect(r.created.sort()).toEqual([schedulerId(cronId), schedulerId(intervalId)].sort());
    expect(r.updated).toEqual([]);
    expect(r.removed).toEqual(['source-gone-long-ago']);
    expect(r.unchanged).toBe(0);
    expect(queue.schedulers.has(schedulerId(manualId))).toBe(false);
    // A scheduler that is not one of ours (the maintenance queue's) is left alone.
    expect(queue.schedulers.has('outbox.drain')).toBe(true);
    expect(queue.schedulers.get(schedulerId(intervalId))).toEqual({
      repeat: { every: 15 * 60_000 },
      template: {
        name: 'connector.run',
        data: { tenantId: tenantA, sourceId: intervalId, trigger: 'schedule' },
      },
    });
    expect(queue.schedulers.get(schedulerId(cronId))).toEqual({
      repeat: { pattern: '0 6 * * 1-5', tz: 'Europe/London' },
      template: {
        name: 'connector.run',
        data: { tenantId: tenantB, sourceId: cronId, trigger: 'schedule' },
      },
    });
    // A second pass with nothing changed touches the queue not at all.
    queue.log.length = 0;
    const again = await reconcileSchedules(tdb.app.db, queue);
    expect(again).toEqual({ created: [], updated: [], removed: [], unchanged: 2 });
    expect(queue.log).toEqual([]);
  });

  it('updates a scheduler when the interval changes and removes it when the source is paused, manual or archived', async () => {
    const queue = new FakeQueue();
    await reconcileSchedules(tdb.app.db, queue);
    await setSchedule(tenantA, intervalId, { kind: 'interval', everyMinutes: 5, paused: false });
    const changed = await reconcileSchedules(tdb.app.db, queue);
    expect(changed.updated).toEqual([schedulerId(intervalId)]);
    expect(queue.schedulers.get(schedulerId(intervalId))?.repeat).toEqual({ every: 5 * 60_000 });

    await setSchedule(tenantA, intervalId, { kind: 'interval', everyMinutes: 5, paused: true });
    const paused = await reconcileSchedules(tdb.app.db, queue);
    expect(paused.removed).toEqual([schedulerId(intervalId)]);
    expect(queue.schedulers.has(schedulerId(intervalId))).toBe(false);

    await setSchedule(tenantA, intervalId, { kind: 'interval', everyMinutes: 5, paused: false });
    expect((await reconcileSchedules(tdb.app.db, queue)).created).toEqual([
      schedulerId(intervalId),
    ]);
    await setSchedule(tenantA, intervalId, { kind: 'manual', paused: false });
    expect((await reconcileSchedules(tdb.app.db, queue)).removed).toEqual([
      schedulerId(intervalId),
    ]);

    await tdb.admin`UPDATE data_sources SET status = 'archived' WHERE id = ${cronId}`;
    expect((await reconcileSchedules(tdb.app.db, queue)).removed).toEqual([schedulerId(cronId)]);
    expect(queue.schedulers.size).toBe(0);
  });

  it('switching from interval to cron updates the scheduler in place', async () => {
    const queue = new FakeQueue();
    await setSchedule(tenantA, manualId, { kind: 'interval', everyMinutes: 10, paused: false });
    await reconcileSchedules(tdb.app.db, queue);
    await setSchedule(tenantA, manualId, {
      kind: 'cron',
      expression: '*/10 * * * *',
      timezone: 'UTC',
      paused: false,
    });
    const r = await reconcileSchedules(tdb.app.db, queue);
    expect(r.updated).toEqual([schedulerId(manualId)]);
    expect(queue.schedulers.get(schedulerId(manualId))?.repeat).toEqual({
      pattern: '*/10 * * * *',
      tz: 'UTC',
    });
  });
});
