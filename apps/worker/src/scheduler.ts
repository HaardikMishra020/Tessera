import { listScheduledSources, type Database } from '@tessera/db';
import { scheduleSchema, type Schedule } from '@tessera/schemas';
import type { ConnectorRunJob } from './processors/connector-run';

/** Job scheduler ids on the ingestion queue: BullMQ reserves `:` in ids, so the separator is `-`. */
export const SCHEDULER_PREFIX = 'source-';
export const schedulerId = (sourceId: string): string => `${SCHEDULER_PREFIX}${sourceId}`;

/** How a schedule repeats, in BullMQ's terms. */
export interface RepeatSpec {
  every?: number;
  pattern?: string;
  tz?: string;
}

export interface JobSchedulerSummary {
  key: string;
  every?: number | undefined;
  pattern?: string | undefined;
  tz?: string | undefined;
}

/**
 * The three operations the reconciler needs; BullMQ's `Queue` satisfies it structurally, and the
 * tests pass an in-memory fake. `every` is milliseconds.
 */
export interface SchedulerQueue {
  upsertJobScheduler(
    id: string,
    repeat: RepeatSpec,
    template: { name: string; data: ConnectorRunJob },
  ): Promise<unknown>;
  removeJobScheduler(id: string): Promise<boolean>;
  getJobSchedulers(): Promise<JobSchedulerSummary[]>;
}

export interface ReconcileResult {
  created: string[];
  updated: string[];
  removed: string[];
  unchanged: number;
}

/** The repeat options of a schedule, or null when it never fires on its own (manual or paused). */
export function repeatOf(schedule: Schedule): RepeatSpec | null {
  if (schedule.paused) return null;
  switch (schedule.kind) {
    case 'manual':
      return null;
    case 'interval':
      return { every: schedule.everyMinutes * 60_000 };
    case 'cron':
      return { pattern: schedule.expression, tz: schedule.timezone };
  }
}

function sameRepeat(existing: JobSchedulerSummary, wanted: RepeatSpec): boolean {
  return (
    (existing.every ?? undefined) === wanted.every &&
    (existing.pattern ?? undefined) === wanted.pattern &&
    (existing.tz ?? undefined) === wanted.tz
  );
}

/**
 * Make the queue's job schedulers match the database (R2.7): one scheduler per active, unpaused
 * interval or cron source, none for anything else. Runs on worker start, every minute, and when a
 * `sources.changed` event is drained, so a schedule change takes effect without a restart. Reads
 * through `app.list_scheduled_sources()`, the platform-level function of migration 0009.
 */
export async function reconcileSchedules(
  db: Database,
  queue: SchedulerQueue,
  log: (line: string) => void = () => undefined,
): Promise<ReconcileResult> {
  const result: ReconcileResult = { created: [], updated: [], removed: [], unchanged: 0 };
  const existing = new Map(
    (await queue.getJobSchedulers())
      .filter((s) => s.key.startsWith(SCHEDULER_PREFIX))
      .map((s) => [s.key, s] as const),
  );
  const wanted = new Set<string>();
  for (const source of await listScheduledSources(db)) {
    const parsed = scheduleSchema.safeParse(source.schedule);
    if (!parsed.success) {
      log(`source ${source.id} has an invalid schedule document; not scheduled`);
      continue;
    }
    const repeat = repeatOf(parsed.data);
    if (!repeat) continue;
    const id = schedulerId(source.id);
    wanted.add(id);
    const current = existing.get(id);
    if (current && sameRepeat(current, repeat)) {
      result.unchanged += 1;
      continue;
    }
    await queue.upsertJobScheduler(id, repeat, {
      name: 'connector.run',
      data: { tenantId: source.tenantId, sourceId: source.id, trigger: 'schedule' },
    });
    (current ? result.updated : result.created).push(id);
  }
  for (const id of existing.keys()) {
    if (wanted.has(id)) continue;
    await queue.removeJobScheduler(id);
    result.removed.push(id);
  }
  return result;
}
