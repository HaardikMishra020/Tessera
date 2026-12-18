'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

export interface ActionButtonProps {
  label: string;
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  /** Ask before running (destructive actions). */
  confirmText?: string;
  secondary?: boolean;
  testId?: string;
  /** Navigate here afterwards instead of refreshing in place. */
  nextHref?: string;
  /** Shown as status after success. */
  successText?: string;
}

/** One API mutation behind a button (publish, roll back, replay, delete), refreshing the page after it. */
export function ActionButton({
  label,
  method,
  path,
  body,
  confirmText,
  secondary = false,
  testId,
  nextHref,
  successText = 'Done',
}: ActionButtonProps) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(): Promise<void> {
    if (confirmText && !window.confirm(confirmText)) return;
    setFailure(null);
    setStatus(null);
    setBusy(true);
    const result = await callJson<unknown>(path, method, body);
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setStatus(successText);
    if (nextHref) router.push(nextHref);
    router.refresh();
  }

  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={`${styles.button} ${secondary ? styles.secondary : ''}`}
        onClick={() => void run()}
        disabled={busy}
        data-testid={testId}
      >
        {busy ? `${label}…` : label}
      </button>
      {status ? (
        <span
          role="status"
          className={styles.status}
          data-testid={testId ? `${testId}-status` : undefined}
        >
          {status}
        </span>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
    </span>
  );
}
