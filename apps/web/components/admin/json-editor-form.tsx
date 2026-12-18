'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { keyOf } from '@/lib/admin/keys';
import { callJson, parseJsonText, type ApiFailure } from './client-api';

export interface JsonEditorFormProps {
  /** The document to edit; shown pretty-printed. */
  initialValue: unknown;
  method: 'POST' | 'PUT';
  /**
   * `/api/v1` path including any query string (for example `?version=3`). `{key}` is replaced by
   * the document's `key`, for objects saved under their own key before they exist.
   */
  path: string;
  submitLabel?: string;
  testId?: string;
  /** Where to go after a successful save; `{key}` is replaced by the response body's `key`. */
  nextHref?: string;
  /** Rendered under the editor (schema outline, hints). */
  children?: ReactNode;
}

/**
 * The generated JSON form of R1.37: a textarea holding the document, saved to the API, with the
 * API's message and Zod issues shown beside it. Every admin screen that edits a configuration
 * object uses this; builders with fields and drag-and-drop are Spec 04.
 */
export function JsonEditorForm({
  initialValue,
  method,
  path,
  submitLabel = 'Save',
  testId = 'json-editor',
  nextHref,
  children,
}: JsonEditorFormProps) {
  const router = useRouter();
  const [text, setText] = useState(() => JSON.stringify(initialValue, null, 2));
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    setFailure(null);
    setSaved(null);
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setFailure({ status: 0, message: parsed.message, issues: [] });
      return;
    }
    const documentKey = keyOf(parsed.value);
    if (path.includes('{key}') && !documentKey) {
      setFailure({
        status: 0,
        message: 'The document needs a "key" to be saved under',
        issues: [],
      });
      return;
    }
    setBusy(true);
    const result = await callJson<unknown>(
      path.replace('{key}', encodeURIComponent(documentKey ?? '')),
      method,
      parsed.value,
    );
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setSaved('Saved');
    if (nextHref)
      router.push(nextHref.replace('{key}', encodeURIComponent(keyOf(result.body) ?? '')));
    router.refresh();
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid={testId}
    >
      <label>
        Document (JSON)
        <textarea
          name="document"
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          data-testid={`${testId}-text`}
        />
      </label>
      {children}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {saved ? (
        <p role="status" className={styles.status} data-testid={`${testId}-saved`}>
          {saved}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
