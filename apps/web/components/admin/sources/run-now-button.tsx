'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { RunRequested } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { callJson } from '../client-api';
import styles from './sources.module.css';

export interface RunNowButtonProps {
  sourceId: string;
  testId?: string;
  /** Called with the new run id after a 201, so a runs table can start polling. */
  onStarted?: (runId: string) => void;
  secondary?: boolean;
}

/**
 * `POST /sources/:id/run` (R2.8): queues a manual run; a 409 means a run is already in progress
 * and is reported as such rather than as an error.
 */
export function RunNowButton({
  sourceId,
  testId,
  onStarted,
  secondary = false,
}: RunNowButtonProps) {
  const router = useRouter();
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(): Promise<void> {
    setBusy(true);
    setStatus(null);
    const result = await callJson<RunRequested>(
      `/sources/${encodeURIComponent(sourceId)}/run`,
      'POST',
    );
    setBusy(false);
    if (!result.ok) {
      setStatus(
        result.status === 409
          ? { text: 'A run is already in progress.', error: false }
          : { text: result.message, error: true },
      );
      return;
    }
    setStatus({ text: 'Run queued.', error: false });
    onStarted?.(result.body.runId);
    router.refresh();
  }

  return (
    <span className={admin.actions}>
      <button
        type="button"
        className={`${admin.button} ${secondary ? admin.secondary : ''}`}
        onClick={() => void run()}
        disabled={busy}
        data-testid={testId}
      >
        {busy ? 'Starting…' : 'Run now'}
      </button>
      {status ? (
        <span
          role="status"
          className={`${styles.muted} ${status.error ? styles.error : ''}`}
          data-testid={testId ? `${testId}-status` : undefined}
        >
          {status.text}
        </span>
      ) : null}
    </span>
  );
}
