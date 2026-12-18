'use client';

import type { Schedule } from '@tessera/schemas';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { scheduleSummary, type DataSourceView } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import { ScheduleEditor } from './schedule-editor';

export interface SourceScheduleFormProps {
  sourceId: string;
  schedule: Schedule;
}

/** The Schedule section: the editor plus `PUT /sources/:id/schedule` (R2.7). */
export function SourceScheduleForm({ sourceId, schedule }: SourceScheduleFormProps) {
  const router = useRouter();
  const [value, setValue] = useState<Schedule>(schedule);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(): Promise<void> {
    setFailure(null);
    setMessage(null);
    setBusy(true);
    const result = await callJson<DataSourceView>(
      `/sources/${encodeURIComponent(sourceId)}/schedule`,
      'PUT',
      value,
    );
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setValue(result.body.schedule);
    setMessage(
      `Saved: ${scheduleSummary(result.body.schedule)}. The scheduler picks it up within a minute.`,
    );
    router.refresh();
  }

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      <ScheduleEditor value={value} onChange={setValue} />
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {message ? (
        <p role="status" className={admin.status} data-testid="source-schedule-status">
          {message}
        </p>
      ) : null}
      <div className={admin.actions}>
        <button
          type="button"
          className={admin.button}
          onClick={() => void save()}
          disabled={busy}
          data-testid="source-schedule-save"
        >
          {busy ? 'Saving…' : 'Save schedule'}
        </button>
      </div>
    </div>
  );
}
