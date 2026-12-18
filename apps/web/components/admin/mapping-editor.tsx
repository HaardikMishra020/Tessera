'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import type { MappingPreview, ParserView } from '@/lib/admin/types';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, parseJsonText, type ApiFailure } from './client-api';

export interface MappingEditorProps {
  entityTypeKey: string;
  parser: ParserView | null;
  /** A starting document when no mapping exists yet. */
  starter: unknown;
  children?: ReactNode;
}

/**
 * The mapping parser of the entity type's upload source (R1.22, R1.23): edit the JSON, preview it
 * against the latest upload's first 50 rows (`POST .../parser/preview`), then save (`PUT
 * .../parser?version=`), which answers with the same preview.
 */
export function MappingEditor({ entityTypeKey, parser, starter, children }: MappingEditorProps) {
  const router = useRouter();
  const [text, setText] = useState(() =>
    JSON.stringify(parser ? parser.definition : starter, null, 2),
  );
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [preview, setPreview] = useState<MappingPreview | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const base = `/entity-types/${encodeURIComponent(entityTypeKey)}/parser`;

  async function run(mode: 'preview' | 'save'): Promise<void> {
    setFailure(null);
    setStatus(null);
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setFailure({ status: 0, message: parsed.message, issues: [] });
      return;
    }
    setBusy(mode);
    if (mode === 'preview') {
      const result = await callJson<MappingPreview>(`${base}/preview`, 'POST', parsed.value);
      setBusy(null);
      if (!result.ok) {
        setFailure(result);
        return;
      }
      setPreview(result.body);
      setStatus('Preview of the latest upload; nothing was written.');
      return;
    }
    const query = parser ? `?version=${parser.version}` : '';
    const result = await callJson<{ parser: ParserView; preview: MappingPreview }>(
      `${base}${query}`,
      'PUT',
      parsed.value,
    );
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setPreview(result.body.preview);
    setStatus(`Saved mapping version ${result.body.parser.version}.`);
    router.refresh();
  }

  return (
    <div className={styles.form} data-testid="mapping-editor">
      <label>
        Mapping (JSON){parser ? ` — version ${parser.version}` : ' — not saved yet'}
        <textarea
          name="mapping"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          data-testid="mapping-text"
        />
      </label>
      {children}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {status ? (
        <p role="status" className={styles.status} data-testid="mapping-status">
          {status}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button
          type="button"
          className={`${styles.button} ${styles.secondary}`}
          onClick={() => void run('preview')}
          disabled={busy !== null}
          data-testid="mapping-preview"
        >
          {busy === 'preview' ? 'Previewing…' : 'Preview'}
        </button>
        <button
          type="button"
          className={styles.button}
          onClick={() => void run('save')}
          disabled={busy !== null}
          data-testid="mapping-save"
        >
          {busy === 'save' ? 'Saving…' : 'Save mapping'}
        </button>
      </div>
      {preview ? <PreviewTable preview={preview} /> : null}
    </div>
  );
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function PreviewTable({ preview }: { preview: MappingPreview }) {
  const sourceColumns = [...new Set(preview.rows.flatMap((r) => Object.keys(r.source)))];
  const targetFields = [...new Set(preview.rows.flatMap((r) => Object.keys(r.data)))];
  return (
    <section data-testid="mapping-preview-result">
      <p className={styles.status} data-testid="mapping-preview-summary">
        {preview.summary.previewed} rows previewed: {preview.summary.wouldCreate} would be written,{' '}
        {preview.summary.wouldReject} rejected.
        {preview.missingColumns.length > 0
          ? ` Missing source columns: ${preview.missingColumns.join(', ')}.`
          : ''}
        {preview.runId === null ? ' No upload to preview yet.' : ''}
      </p>
      {preview.rows.length > 0 ? (
        <div style={{ overflowX: 'auto' }}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Row</th>
                {sourceColumns.map((c) => (
                  <th key={`s-${c}`}>{c}</th>
                ))}
                {targetFields.map((f) => (
                  <th key={`t-${f}`}>→ {f}</th>
                ))}
                <th>Errors</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row) => (
                <tr key={row.rawRecordId} data-testid="preview-row">
                  <td>{row.externalId ?? row.rawRecordId}</td>
                  {sourceColumns.map((c) => (
                    <td key={`s-${c}`}>{cell(row.source[c])}</td>
                  ))}
                  {targetFields.map((f) => (
                    <td key={`t-${f}`}>{cell(row.data[f])}</td>
                  ))}
                  <td>
                    {row.errors.map((e, i) => (
                      <div key={i}>
                        {e.field ? <code>{e.field}</code> : null} {e.message}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
