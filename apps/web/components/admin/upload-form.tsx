'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callApi, type ApiFailure } from './client-api';

interface UploadResult {
  runId: string;
  columns: string[];
  rows: number;
  rawRecordsCreated: number;
  parsing: boolean;
}

/** Multipart `POST /entity-types/:key/uploads` with one `file` part (R1.21). */
export function UploadForm({ entityTypeKey }: { entityTypeKey: string }) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const form = e.currentTarget;
    const body = new FormData(form);
    setFailure(null);
    setResult(null);
    setBusy(true);
    const outcome = await callApi<UploadResult>(
      `/entity-types/${encodeURIComponent(entityTypeKey)}/uploads`,
      { method: 'POST', body },
    );
    setBusy(false);
    if (!outcome.ok) {
      setFailure(outcome);
      return;
    }
    form.reset();
    setResult(outcome.body);
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="upload-form">
      <label>
        CSV or XLSX file
        <input name="file" type="file" accept=".csv,.xlsx,text/csv" required />
      </label>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {result ? (
        <p role="status" className={styles.status} data-testid="upload-status">
          Uploaded {result.rows} rows ({result.rawRecordsCreated} new raw records, columns:{' '}
          {result.columns.join(', ')}).{' '}
          {result.parsing ? 'Parsing has been queued.' : 'Save a mapping, then replay to parse.'}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? 'Uploading…' : 'Upload'}
        </button>
      </div>
    </form>
  );
}
