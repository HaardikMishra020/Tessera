'use client';

import { useState, type ReactNode } from 'react';
import type { FormField } from '@/lib/admin/sources';
import { parseJsonText } from '../client-api';
import { JsonSchemaFields } from '../json-schema-form/json-schema-fields';
import styles from './sources.module.css';

export interface ConfigFormProps {
  /** The field tree from `jsonSchemaForm`. */
  fields: readonly FormField[];
  /** The configuration document being edited. */
  value: unknown;
  onChange: (next: unknown) => void;
  /** Rendered under the form in both views (hints, the test button). */
  children?: ReactNode;
}

type View = 'form' | 'json';

interface JsonState {
  text: string;
  document: unknown;
  error: string | null;
}

function stringify(document: unknown): string {
  return JSON.stringify(document ?? {}, null, 2);
}

/**
 * The configuration form generated from a connector's JSON Schema (R2.16): one input per field,
 * nested objects as fieldsets, discriminated unions as a kind select that reveals the variant's
 * fields, records and lists as small editors, secrets as password inputs, and a JSON view bound to
 * the same document. The component fetches nothing; the screen owns the document.
 */
export function ConfigForm({ fields, value, onChange, children }: ConfigFormProps) {
  const [view, setView] = useState<View>('form');
  const [json, setJson] = useState<JsonState>(() => ({
    text: stringify(value),
    document: value,
    error: null,
  }));
  if (json.document !== value) setJson({ text: stringify(value), document: value, error: null });

  const onJsonChange = (text: string) => {
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setJson({ text, document: value, error: parsed.message });
      return;
    }
    setJson({ text, document: parsed.value, error: null });
    onChange(parsed.value);
  };

  return (
    <div className={styles.configForm} data-testid="source-config-form">
      <div className={styles.views} role="group" aria-label="Configuration view">
        <button
          type="button"
          aria-pressed={view === 'form'}
          onClick={() => setView('form')}
          data-testid="source-config-view-form"
        >
          Form
        </button>
        <button
          type="button"
          aria-pressed={view === 'json'}
          onClick={() => setView('json')}
          data-testid="source-config-view-json"
        >
          JSON
        </button>
      </div>
      {view === 'form' ? (
        <JsonSchemaFields fields={fields} value={value} onChange={onChange} testIdPrefix="source" />
      ) : (
        <label className={styles.field}>
          Configuration (JSON)
          <textarea
            className={`${styles.jsonText} ${json.error ? styles.jsonInvalid : ''}`}
            value={json.text}
            onChange={(e) => onJsonChange(e.target.value)}
            spellCheck={false}
            aria-invalid={json.error !== null}
            data-testid="source-config-json"
          />
          {json.error ? (
            <span className={`${styles.hint} ${styles.error}`} role="alert">
              {json.error} The form shows the last valid document.
            </span>
          ) : null}
        </label>
      )}
      {children}
    </div>
  );
}
