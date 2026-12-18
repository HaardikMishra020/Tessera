'use client';

import { useMemo, useState, type ReactNode } from 'react';
import {
  coerceDocument,
  documentToRows,
  rowIssues,
  rowsToDocument,
  type MappingDocument,
  type MappingRow,
  type MappingTargetField,
} from '@/lib/admin/mapping-table';
import type { MappingPreview } from '@/lib/admin/types';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import type { ApiFailure } from '../client-api';
import { parseJsonText } from '../client-api';
import { ColumnRow, type RowPreview } from './column-row';
import { LocaleForm } from './locale-form';
import styles from './mapping-editor.module.css';
import { PreviewTable } from './preview-table';

export interface MappingEditorStatus {
  /** Which callback is in flight, so the buttons disable and label themselves. */
  busy: 'preview' | 'save' | null;
  /** A line about the last preview or save; rendered with `data-testid="mapping-status"`. */
  message: string | null;
  /** The API's refusal, with its issues by path. */
  failure: ApiFailure | null;
  /** Shown next to the heading, e.g. "version 2" or "not saved yet". */
  versionLabel: string;
}

export interface MappingEditorProps {
  /** Fields of the entity type the mapping targets, in the type's order. */
  entityTypeFields: readonly MappingTargetField[];
  /** Column headers of the latest run's sample; the source select offers these. */
  sampleColumns: readonly string[];
  /** Rows of that sample (source column → value); the first one illustrates each source. */
  sampleRows: readonly Record<string, unknown>[];
  value: MappingDocument;
  onChange: (next: MappingDocument) => void;
  onPreview: () => void;
  onSave: () => void;
  preview: MappingPreview | null;
  status: MappingEditorStatus;
  /** Rendered under the JSON view: the schema outline, for example. */
  children?: ReactNode;
}

type View = 'table' | 'json';

interface JsonState {
  text: string;
  /** The document the text was last derived from or parsed into. */
  document: MappingDocument;
  error: string | null;
}

function stringify(document: MappingDocument): string {
  return JSON.stringify(document, null, 2);
}

/** What the preview says about one target field: first row's value and how many rows failed on it. */
function rowPreviews(preview: MappingPreview | null): Map<string, RowPreview> | null {
  if (!preview || preview.rows.length === 0) return null;
  const byField = new Map<string, RowPreview>();
  const first = preview.rows[0];
  const targets = new Set(preview.rows.flatMap((r) => Object.keys(r.data)));
  for (const row of preview.rows) for (const e of row.errors) if (e.field) targets.add(e.field);
  for (const target of targets) {
    let errorCount = 0;
    let firstError: string | null = null;
    for (const row of preview.rows) {
      const error = row.errors.find((e) => e.field === target);
      if (error) {
        errorCount += 1;
        firstError ??= error.message;
      }
    }
    byField.set(target, { value: first?.data[target], errorCount, firstError });
  }
  return byField;
}

/**
 * The mapping editor (R2.17): a column table, one row per target field, bound to the same document
 * as the JSON view, so edits in either update the other. The component fetches nothing; the
 * screen around it owns the document, runs preview and save and passes the outcome back in.
 */
export function MappingEditor({
  entityTypeFields,
  sampleColumns,
  sampleRows,
  value,
  onChange,
  onPreview,
  onSave,
  preview,
  status,
  children,
}: MappingEditorProps) {
  const [view, setView] = useState<View>('table');
  const [newTarget, setNewTarget] = useState('');
  const [json, setJson] = useState<JsonState>(() => ({
    text: stringify(value),
    document: value,
    error: null,
  }));
  // The table (or the screen) changed the document: the JSON view follows. A change typed into
  // the JSON view has already been parsed into `value`, so this leaves the typed text alone.
  if (json.document !== value) setJson({ text: stringify(value), document: value, error: null });

  const rows = useMemo(() => documentToRows(value, entityTypeFields), [value, entityTypeFields]);
  const issues = useMemo(() => rowIssues(rows), [rows]);
  const previews = useMemo(() => rowPreviews(preview), [preview]);
  const locale = value.locale ?? {};
  const sampleRow = sampleRows[0] ?? preview?.rows[0]?.source ?? null;

  const setRows = (next: MappingRow[]) => onChange(rowsToDocument(next, value));
  const replaceRow = (index: number, next: MappingRow) =>
    setRows(rows.map((row, i) => (i === index ? next : row)));

  const onJsonChange = (text: string) => {
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setJson({ text, document: value, error: parsed.message });
      return;
    }
    const next = coerceDocument(parsed.value, value.entityType);
    setJson({ text, document: next, error: null });
    onChange(next);
  };

  const addTarget = () => {
    const target = newTarget.trim();
    if (!target || rows.some((r) => r.target === target)) return;
    const field = entityTypeFields.find((f) => f.key === target) ?? null;
    // A row takes part in the document only when mapped, so start it with a matching column or a trim step.
    const source = sampleColumns.find((c) => c.trim().toLowerCase() === target) ?? null;
    setRows([
      ...rows,
      {
        target,
        field,
        source,
        transforms: source === null ? [{ ok: true, value: { op: 'trim' } }] : [],
      },
    ]);
    setNewTarget('');
  };

  return (
    <div className={styles.editor} data-testid="mapping-editor">
      <div className={styles.toolbar}>
        <span>Mapping — {status.versionLabel}</span>
        <div className={styles.views} role="group" aria-label="Mapping view">
          <button
            type="button"
            aria-pressed={view === 'table'}
            onClick={() => setView('table')}
            data-testid="mapping-view-table"
          >
            Columns
          </button>
          <button
            type="button"
            aria-pressed={view === 'json'}
            onClick={() => setView('json')}
            data-testid="mapping-view-json"
          >
            JSON
          </button>
        </div>
        {sampleColumns.length === 0 ? (
          <span>No sample yet: source columns can be chosen once a run has fetched rows.</span>
        ) : null}
      </div>

      {issues.length > 0 ? (
        <div className={styles.issues} role="status" data-testid="mapping-issues">
          The document has parts the table cannot edit; they are kept and saved as they are.
          <ul>
            {issues.map((issue, i) => (
              <li key={`${issue.path}-${i}`}>
                <code>{issue.path}</code>: {issue.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {view === 'table' ? (
        <>
          <LocaleForm
            value={locale}
            skipRows={value.skipRows ?? 0}
            onChange={(next) =>
              onChange({ ...value, locale: next.locale, skipRows: next.skipRows })
            }
          />
          <div className={styles.tableWrap}>
            <table className={styles.table} data-testid="mapping-table">
              <thead>
                <tr>
                  <th>Target field</th>
                  <th>Source column</th>
                  <th>Transforms</th>
                  <th>Preview (first row)</th>
                  <th aria-label="Remove column"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <ColumnRow
                    key={row.target}
                    row={row}
                    sampleColumns={sampleColumns}
                    sampleRow={sampleRow}
                    locale={locale}
                    preview={previews?.get(row.target) ?? null}
                    onChange={(next) => replaceRow(i, next)}
                    onRemove={
                      row.field === null ? () => setRows(rows.filter((_, n) => n !== i)) : null
                    }
                  />
                ))}
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>This entity type has no fields to map.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <div className={styles.addRow}>
            <label className={styles.field}>
              Add a column for another target
              <input
                className={styles.input}
                value={newTarget}
                placeholder="target_key"
                pattern="[a-z][a-z0-9_]*"
                onChange={(e) => setNewTarget(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addTarget();
                  }
                }}
                data-testid="mapping-add-target"
              />
            </label>
            <button
              type="button"
              className={`${admin.button} ${admin.secondary}`}
              onClick={addTarget}
              disabled={newTarget.trim() === '' || rows.some((r) => r.target === newTarget.trim())}
            >
              Add column
            </button>
          </div>
        </>
      ) : (
        <>
          <label className={styles.field}>
            Mapping document (JSON)
            <textarea
              name="mapping"
              className={`${styles.textarea} ${json.error ? styles.textareaInvalid : ''}`}
              value={json.text}
              onChange={(e) => onJsonChange(e.target.value)}
              spellCheck={false}
              aria-invalid={json.error !== null}
              data-testid="mapping-text"
            />
          </label>
          {json.error ? (
            <p className={styles.jsonError} role="alert" data-testid="mapping-json-error">
              {json.error} The table shows the last valid document.
            </p>
          ) : null}
          {children}
        </>
      )}

      {status.failure ? (
        <ApiErrorNotice message={status.failure.message} issues={status.failure.issues} />
      ) : null}
      {status.message ? (
        <p role="status" className={admin.status} data-testid="mapping-status">
          {status.message}
        </p>
      ) : null}
      <div className={admin.actions}>
        <button
          type="button"
          className={`${admin.button} ${admin.secondary}`}
          onClick={onPreview}
          disabled={status.busy !== null || json.error !== null}
          data-testid="mapping-preview"
        >
          {status.busy === 'preview' ? 'Previewing…' : 'Preview'}
        </button>
        <button
          type="button"
          className={admin.button}
          onClick={onSave}
          disabled={status.busy !== null || json.error !== null}
          data-testid="mapping-save"
        >
          {status.busy === 'save' ? 'Saving…' : 'Save mapping'}
        </button>
      </div>
      {preview ? <PreviewTable preview={preview} /> : null}
    </div>
  );
}
