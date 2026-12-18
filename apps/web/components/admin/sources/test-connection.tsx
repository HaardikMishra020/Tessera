'use client';

import { useState } from 'react';
import type { ConnectorTestResult } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import styles from './sources.module.css';

export interface TestConnectionProps {
  /** `{ connector, config }` for an unsaved configuration, or `{ sourceId }` for a saved source. */
  body: { connector: string; config: unknown } | { sourceId: string };
  /** Shown under the result, for example that masked secrets are tested from the stored values. */
  note?: string | undefined;
}

/** `POST /sources/test` (R2.15): the connector's one-sentence verdict next to the button. */
export function TestConnection({ body, note }: TestConnectionProps) {
  const [result, setResult] = useState<ConnectorTestResult | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(): Promise<void> {
    setBusy(true);
    setResult(null);
    setFailure(null);
    const outcome = await callJson<ConnectorTestResult>('/sources/test', 'POST', body);
    setBusy(false);
    if (!outcome.ok) {
      setFailure(outcome);
      return;
    }
    setResult(outcome.body);
  }

  return (
    <div className={admin.actions} style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
      <button
        type="button"
        className={`${admin.button} ${admin.secondary}`}
        onClick={() => void run()}
        disabled={busy}
        data-testid="source-test"
      >
        {busy ? 'Testing…' : 'Test connection'}
      </button>
      {result ? (
        <p
          role="status"
          className={`${styles.result} ${result.ok ? styles.resultOk : styles.resultFailed}`}
          data-testid="source-test-result"
          data-ok={result.ok ? 'true' : 'false'}
        >
          {result.ok ? 'Connected. ' : 'Not connected. '}
          {result.message}
        </p>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {note ? <span className={styles.hint}>{note}</span> : null}
    </div>
  );
}
