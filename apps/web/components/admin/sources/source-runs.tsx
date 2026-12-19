'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatTime, queuedOf, type ConnectorRunView } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callApi, callJson, type ApiFailure } from '../client-api';
import { RunStatusBadge } from './health-badge';
import { RunNowButton } from './run-now-button';
import styles from './sources.module.css';

export interface SourceRunsProps {
  sourceId: string;
  initialRuns: ConnectorRunView[];
  /** Replay needs a saved mapping; without one the button explains instead of failing. */
  hasParser: boolean;
  /** False for sources that only receive files: there is nothing to fetch, so no Run now. */
  canRun?: boolean;
}

const POLL_MS = 3000;
const LIMIT = 50;

/**
 * The Runs section (R2.9): newest first, refreshed on demand and every few seconds while a run is
 * in progress, with Run now and a Replay per fetched run that re-parses its raw records with the
 * current mapping (R1.24).
 */
export function SourceRuns({ sourceId, initialRuns, hasParser, canRun = true }: SourceRunsProps) {
  const [runs, setRuns] = useState<ConnectorRunView[]>(initialRuns);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [replay, setReplay] = useState<{ runId: string; text: string; error: boolean } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    const result = await callApi<ConnectorRunView[]>(
      `/sources/${encodeURIComponent(sourceId)}/runs?limit=${LIMIT}`,
    );
    setRefreshing(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setFailure(null);
    setRuns(result.body);
  }, [sourceId]);

  const running = runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  async function replayRun(runId: string): Promise<void> {
    setReplay({ runId, text: 'Queuing…', error: false });
    const result = await callJson<{ replayRunId: string; parserVersion: number }>(
      `/sources/${encodeURIComponent(sourceId)}/runs/${encodeURIComponent(runId)}/replay`,
      'POST',
    );
    if (!result.ok) {
      setReplay({ runId, text: result.message, error: true });
      return;
    }
    setReplay({
      runId,
      text: `Replay queued with parser version ${result.body.parserVersion}.`,
      error: false,
    });
    void refresh();
  }

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      <div className={admin.actions}>
        {canRun ? (
          <RunNowButton
            sourceId={sourceId}
            testId="source-run-now"
            onStarted={() => void refresh()}
          />
        ) : null}
        <button
          type="button"
          className={`${admin.button} ${admin.secondary}`}
          onClick={() => void refresh()}
          disabled={refreshing}
          data-testid="source-runs-refresh"
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
        {running ? <span className={styles.muted}>A run is in progress; refreshing…</span> : null}
      </div>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      <div className={styles.wrap}>
        <table className={admin.table} data-testid="source-runs-table">
          <thead>
            <tr>
              <th>Started</th>
              <th>Finished</th>
              <th>Trigger</th>
              <th>Status</th>
              <th className={admin.numeric}>Fetched</th>
              <th className={admin.numeric}>Written</th>
              <th className={admin.numeric}>Merged</th>
              <th className={admin.numeric}>Queued</th>
              <th className={admin.numeric}>Rejected</th>
              <th>Error</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id} data-testid={`run-row-${run.id}`} data-status={run.status}>
                <td>{formatTime(run.startedAt)}</td>
                <td>{formatTime(run.finishedAt)}</td>
                <td>{run.trigger}</td>
                <td>
                  <RunStatusBadge status={run.status} testId="run-status" />
                  {run.metadata['awaitingParser'] === true ? (
                    <span className={styles.hint}> awaiting a mapping</span>
                  ) : null}
                </td>
                <td className={admin.numeric} data-testid="run-fetched">
                  {run.fetched}
                </td>
                <td className={admin.numeric} data-testid="run-written">
                  {run.written}
                </td>
                <td className={admin.numeric}>{run.merged}</td>
                <td className={admin.numeric} data-testid="run-queued">
                  {queuedOf(run) ?? ''}
                </td>
                <td className={admin.numeric}>{run.rejected}</td>
                <td className={styles.cell}>{run.error ?? ''}</td>
                <td>
                  {run.status === 'succeeded' && run.trigger !== 'replay' ? (
                    <span className={admin.actions}>
                      <button
                        type="button"
                        className={`${admin.button} ${admin.secondary}`}
                        onClick={() => void replayRun(run.id)}
                        disabled={!hasParser}
                        title={hasParser ? undefined : 'Save a parser first'}
                        data-testid={`run-replay-${run.id}`}
                      >
                        Replay
                      </button>
                      {replay && replay.runId === run.id ? (
                        <span
                          role="status"
                          className={`${styles.muted} ${replay.error ? styles.error : ''}`}
                          data-testid="run-replay-status"
                        >
                          {replay.text}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
            {runs.length === 0 ? (
              <tr>
                <td colSpan={11}>
                  {canRun
                    ? 'No runs yet. Press Run now to fetch the first records.'
                    : 'No runs yet. Upload files to start the first one.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
