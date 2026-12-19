'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState, type ReactNode } from 'react';
import { issuesByPath } from '@/lib/admin/forms';
import { keyOf } from '@/lib/admin/keys';
import styles from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, parseJsonText, type ApiFailure } from '../client-api';
import formStyles from './forms.module.css';

export interface DocumentFormProps<T> {
  value: T;
  onChange: (next: T) => void;
  /** Dotted path → message, from the last refused save (R9.5). */
  errors: Readonly<Record<string, string>>;
}

export interface DocumentEditorProps<T> {
  initialValue: T;
  method: 'POST' | 'PUT';
  /**
   * `/api/v1` path including any query string. `{key}` is replaced by the document's `key`, for
   * objects saved under their own key before they exist.
   */
  path: string;
  /** Where to go after a successful save; `{key}` is replaced by the response body's `key`. */
  nextHref?: string;
  submitLabel?: string;
  /** Prefix of every test id; the JSON tab keeps `JsonEditorForm`'s `<testId>-text`. */
  testId: string;
  /** Renders the Form tab. */
  form: (props: DocumentFormProps<T>) => ReactNode;
  /** Rendered under the JSON text area (schema outline, hints). */
  jsonHelp?: ReactNode;
}

type Tab = 'form' | 'json';

/**
 * A configuration document edited as a form or as JSON (Spec 09, R9.1 to R9.6). Both tabs hold
 * one document: the form edits the value, the JSON tab edits its text, and switching from JSON
 * to the form parses the text first and refuses invalid JSON. Saving sends the document to the
 * same route a JSON save used; the server's schema is the only validation, and its issues are
 * shown beside the inputs they name and in the summary.
 */
export function DocumentEditor<T>({
  initialValue,
  method,
  path,
  nextHref,
  submitLabel = 'Save',
  testId,
  form,
  jsonHelp,
}: DocumentEditorProps<T>) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('form');
  const [value, setValue] = useState<T>(initialValue);
  const [text, setText] = useState(() => JSON.stringify(initialValue, null, 2));
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = useMemo(() => issuesByPath(failure?.issues ?? []), [failure]);

  function changeValue(next: T): void {
    setValue(next);
    setText(JSON.stringify(next, null, 2));
    setSaved(null);
  }

  function show(next: Tab): void {
    if (next === tab) return;
    if (next === 'form') {
      const parsed = parseJsonText(text);
      if (!parsed.ok) {
        setFailure({ status: 0, message: parsed.message, issues: [] });
        return;
      }
      setValue(parsed.value as T);
      setFailure(null);
    } else {
      setText(JSON.stringify(value, null, 2));
    }
    setTab(next);
  }

  async function submit(): Promise<void> {
    setFailure(null);
    setSaved(null);
    let document: unknown = value;
    if (tab === 'json') {
      const parsed = parseJsonText(text);
      if (!parsed.ok) {
        setFailure({ status: 0, message: parsed.message, issues: [] });
        return;
      }
      document = parsed.value;
      setValue(parsed.value as T);
    }
    const documentKey = keyOf(document);
    if (path.includes('{key}') && !documentKey) {
      setFailure({
        status: 0,
        message: 'The document needs a key to be saved under',
        issues: [{ path: 'key', message: 'Enter a key' }],
      });
      return;
    }
    setBusy(true);
    const result = await callJson<unknown>(
      path.replace('{key}', encodeURIComponent(documentKey ?? '')),
      method,
      document,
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
      <div role="tablist" aria-label="Edit as" className={formStyles.tabs}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'form'}
          className={formStyles.tab}
          onClick={() => show('form')}
          data-testid={`${testId}-tab-form`}
        >
          Form
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'json'}
          className={formStyles.tab}
          onClick={() => show('json')}
          data-testid={`${testId}-tab-json`}
        >
          JSON
        </button>
      </div>
      {tab === 'form' ? (
        <div role="tabpanel" className={formStyles.panel} data-testid={`${testId}-form`}>
          {form({ value, onChange: changeValue, errors })}
        </div>
      ) : (
        <div role="tabpanel" className={formStyles.panel}>
          <label>
            Document (JSON)
            <textarea
              name="document"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setSaved(null);
              }}
              spellCheck={false}
              data-testid={`${testId}-text`}
            />
          </label>
          {jsonHelp}
        </div>
      )}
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
