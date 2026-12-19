'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState, type DragEvent } from 'react';
import { formatBytes, uploadSummary, type FileUploadResult } from '@/lib/admin/ai-parser';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callApi, type ApiFailure } from '../client-api';
import review from '../review/review.module.css';
import styles from './sources.module.css';

export interface FileDropProps {
  sourceId: string;
  limits: { extensions: readonly string[]; maxBytes: number; maxFiles: number };
}

const STATUS_LABEL: Readonly<Record<FileUploadResult['files'][number]['status'], string>> = {
  accepted: 'Accepted',
  duplicate: 'Already held',
  rejected: 'Rejected',
};

const STATUS_CLASS: Readonly<Record<FileUploadResult['files'][number]['status'], string>> = {
  accepted: styles.healthy ?? '',
  duplicate: '',
  rejected: styles.failing ?? '',
};

/**
 * The file drop of a source whose connector accepts files (Spec 03, R3.23): pick or drop files,
 * send them to `POST /sources/:id/files` in one request, and list each file's outcome with the
 * reason a refused one gives. The API decides what is accepted; the page refreshes so the new
 * run and documents appear.
 */
export function FileDrop({ sourceId, limits }: FileDropProps) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FileUploadResult | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const tooMany = files.length > limits.maxFiles;

  const choose = (list: FileList | null) => {
    setFiles(list ? [...list] : []);
    setResult(null);
    setFailure(null);
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setActive(false);
    choose(e.dataTransfer.files);
  };

  async function upload(): Promise<void> {
    if (files.length === 0 || tooMany) return;
    setBusy(true);
    setFailure(null);
    const body = new FormData();
    for (const f of files) body.append('files', f, f.name);
    const outcome = await callApi<FileUploadResult>(
      `/sources/${encodeURIComponent(sourceId)}/files`,
      { method: 'POST', body },
    );
    setBusy(false);
    if (!outcome.ok) {
      setFailure(outcome);
      return;
    }
    setResult(outcome.body);
    setFiles([]);
    if (input.current) input.current.value = '';
    router.refresh();
  }

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      <label
        className={review.drop}
        data-active={active}
        onDragOver={(e) => {
          e.preventDefault();
          setActive(true);
        }}
        onDragLeave={() => setActive(false)}
        onDrop={onDrop}
      >
        <span>
          Drop {limits.extensions.join(', ')} files here or choose them (up to {limits.maxFiles}{' '}
          files, {formatBytes(limits.maxBytes)} each).
        </span>
        <input
          ref={input}
          type="file"
          multiple
          accept={limits.extensions.join(',')}
          onChange={(e) => choose(e.target.files)}
          data-testid="file-drop-input"
        />
      </label>
      {files.length > 0 ? (
        <p className={styles.muted} data-testid="file-drop-chosen">
          {files.length} {files.length === 1 ? 'file' : 'files'} chosen:{' '}
          {files.map((f) => f.name).join(', ')}
        </p>
      ) : null}
      {tooMany ? (
        <p className={`${admin.status} ${styles.error}`} role="alert">
          Choose at most {limits.maxFiles} files per upload.
        </p>
      ) : null}
      <div className={admin.actions}>
        <button
          type="button"
          className={admin.button}
          onClick={() => void upload()}
          disabled={busy || files.length === 0 || tooMany}
          data-testid="file-drop-upload"
        >
          {busy ? 'Uploading…' : 'Upload'}
        </button>
      </div>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {result ? (
        <>
          <p role="status" className={admin.status} data-testid="file-drop-summary">
            {uploadSummary(result)}
          </p>
          <table className={admin.table} data-testid="file-drop-results">
            <caption className={styles.muted} style={{ textAlign: 'left' }}>
              Files of this upload
            </caption>
            <thead>
              <tr>
                <th>File</th>
                <th className={admin.numeric}>Size</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {result.files.map((f, i) => (
                <tr
                  key={`${f.fileName}-${i}`}
                  data-testid={`file-result-${i}`}
                  data-status={f.status}
                >
                  <td>{f.fileName}</td>
                  <td className={admin.numeric}>{formatBytes(f.size)}</td>
                  <td>
                    <span className={`${styles.badge} ${STATUS_CLASS[f.status]}`}>
                      {STATUS_LABEL[f.status]}
                    </span>
                  </td>
                  <td>
                    {f.status === 'rejected'
                      ? f.reason
                      : f.status === 'duplicate'
                        ? 'The source already holds a file with the same content.'
                        : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}
