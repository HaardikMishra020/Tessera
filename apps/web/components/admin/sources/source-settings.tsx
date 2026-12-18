'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  jsonSchemaForm,
  maskedPaths,
  type ConnectorView,
  type DataSourceView,
} from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import { ConfigForm } from './config-form';
import styles from './sources.module.css';
import { TestConnection } from './test-connection';

export interface SourceSettingsProps {
  source: DataSourceView;
  connector: ConnectorView;
}

/**
 * The Overview section of a source (R2.16): name and configuration in edit mode. Secrets arrive
 * masked and are sent back as the mask unless changed, which keeps the stored value (R2.6). Test
 * uses the stored secrets while the form is unchanged, and the typed values once it is.
 */
export function SourceSettings({ source, connector }: SourceSettingsProps) {
  const router = useRouter();
  const fields = useMemo(
    () => jsonSchemaForm(connector.configJsonSchema, connector.secretFields),
    [connector],
  );
  const [name, setName] = useState(source.name);
  const [config, setConfig] = useState<unknown>(source.config);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const unchanged = JSON.stringify(config) === JSON.stringify(source.config);
  const stillMasked = maskedPaths(config, connector.secretFields);

  async function save(): Promise<void> {
    setFailure(null);
    setMessage(null);
    setBusy(true);
    const result = await callJson<DataSourceView>(
      `/sources/${encodeURIComponent(source.id)}`,
      'PUT',
      { name: name.trim(), config },
    );
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setMessage('Saved.');
    setConfig(result.body.config);
    router.refresh();
  }

  return (
    <div className={styles.configForm}>
      <label className={styles.field}>
        Name (required)
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          data-testid="source-name"
        />
      </label>
      <ConfigForm fields={fields} value={config} onChange={setConfig}>
        <TestConnection
          body={unchanged ? { sourceId: source.id } : { connector: connector.key, config }}
          note={
            !unchanged && stillMasked.length > 0
              ? `Masked secrets (${stillMasked.join(', ')}) are tested from the stored values after saving.`
              : undefined
          }
        />
      </ConfigForm>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {message ? (
        <p role="status" className={admin.status} data-testid="source-save-status">
          {message}
        </p>
      ) : null}
      <div className={admin.actions}>
        <button
          type="button"
          className={admin.button}
          onClick={() => void save()}
          disabled={busy || name.trim() === ''}
          data-testid="source-save"
        >
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  );
}
