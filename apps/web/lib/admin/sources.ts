import type { Schedule, SourceHealth, SourceStatus } from '@tessera/schemas';

/**
 * Pure helpers behind the sources screens (Spec 02, R2.16): the API's view types and the schedule
 * summary the list shows. The configuration form's field tree comes from `jsonSchemaForm` in
 * `./json-schema-form`, re-exported here for the sources screens. Nothing here fetches or touches
 * React.
 */

export {
  defaultsOf,
  getAt,
  humanise,
  jsonSchemaForm,
  leafPaths,
  maskedPaths,
  SECRET_MASK,
  setAt,
  variantDefaults,
  type BooleanField,
  type FormField,
  type JsonField,
  type ListField,
  type NumberField,
  type ObjectField,
  type RecordField,
  type StringField,
  type UnionField,
  type UnionVariant,
} from './json-schema-form';

export interface ConnectorView {
  key: string;
  name: string;
  description: string;
  configJsonSchema: Record<string, unknown>;
  secretFields: readonly string[];
  /** Present when the connector's sources receive files by upload (Spec 03, R3.9). */
  files: { extensions: readonly string[]; maxBytes: number; maxFiles: number } | null;
}

export interface DataSourceView {
  id: string;
  name: string;
  connector: string;
  stream: string;
  config: unknown;
  schedule: Schedule;
  status: SourceStatus;
  health: SourceHealth;
  checkpoint: unknown;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RunTrigger = 'schedule' | 'manual' | 'event' | 'upload' | 'replay';
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'skipped';

export interface ConnectorRunView {
  id: string;
  sourceId: string;
  trigger: RunTrigger;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  fetched: number;
  written: number;
  merged: number;
  rejected: number;
  error: string | null;
  metadata: Record<string, unknown>;
}

/** Candidates an AI parser sent to the review queue in this run (`metadata.queued`), if any. */
export function queuedOf(run: Pick<ConnectorRunView, 'metadata'>): number | null {
  const queued = run.metadata['queued'];
  return typeof queued === 'number' && Number.isFinite(queued) ? queued : null;
}

export interface RunRequested {
  runId: string;
  sourceId: string;
  status: 'running';
  trigger: 'manual';
}

export interface ConnectorTestResult {
  ok: boolean;
  message: string;
}

/** The connector key of a Spec 01 upload source; such sources are listed read-only. */
export const UPLOAD_CONNECTOR = 'upload';

/** Interval presets offered by the schedule editor, in minutes. */
export const INTERVAL_PRESETS: readonly number[] = [5, 15, 60, 1440];

// ---------------------------------------------------------------------------------------------
// Schedule summary
// ---------------------------------------------------------------------------------------------

/** One short line for the list: "Manual", "Every 15 min", "Cron 0 * * * * (Europe/London)", "Paused". */
export function scheduleSummary(schedule: Schedule): string {
  if (schedule.paused) return 'Paused';
  switch (schedule.kind) {
    case 'manual':
      return 'Manual';
    case 'interval':
      return `Every ${intervalLabel(schedule.everyMinutes)}`;
    case 'cron':
      return `Cron ${schedule.expression} (${schedule.timezone})`;
  }
}

export function intervalLabel(minutes: number): string {
  if (minutes === 1440) return 'day';
  if (minutes === 60) return 'hour';
  if (minutes % 1440 === 0) return `${minutes / 1440} days`;
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} min`;
}

/** `2026-12-18T09:15:00.000Z` → `2026-12-18 09:15:00`; null → "never". */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  return iso.slice(0, 19).replace('T', ' ');
}

export const HEALTH_LABELS: Readonly<Record<SourceHealth, string>> = {
  healthy: 'Healthy',
  warning: 'Warning',
  failing: 'Failing',
  unknown: 'Unknown',
};
