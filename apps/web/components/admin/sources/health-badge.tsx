import type { SourceHealth } from '@tessera/schemas';
import { HEALTH_LABELS, type RunStatus } from '@/lib/admin/sources';
import styles from './sources.module.css';

const HEALTH_CLASS: Readonly<Record<SourceHealth, string | undefined>> = {
  healthy: styles.healthy,
  warning: styles.warning,
  failing: styles.failing,
  unknown: undefined,
};

/** The health of a source after its last run (R2.9), as a coloured pill. Server-renderable. */
export function HealthBadge({ health, testId }: { health: SourceHealth; testId?: string }) {
  return (
    <span className={`${styles.badge} ${HEALTH_CLASS[health] ?? ''}`} data-testid={testId}>
      {HEALTH_LABELS[health]}
    </span>
  );
}

const STATUS_CLASS: Readonly<Record<RunStatus, string | undefined>> = {
  running: styles.running,
  succeeded: styles.healthy,
  failed: styles.failing,
  skipped: undefined,
};

/** A run's status as a pill of the same family. */
export function RunStatusBadge({ status, testId }: { status: RunStatus; testId?: string }) {
  return (
    <span className={`${styles.badge} ${STATUS_CLASS[status] ?? ''}`} data-testid={testId}>
      {status}
    </span>
  );
}
