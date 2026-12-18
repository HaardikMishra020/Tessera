'use client';

import type { Schedule } from '@tessera/schemas';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  defaultsOf,
  jsonSchemaForm,
  UPLOAD_CONNECTOR,
  type ConnectorView,
  type DataSourceView,
} from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import { ConfigForm } from './config-form';
import { ScheduleEditor } from './schedule-editor';
import styles from './sources.module.css';
import { TestConnection } from './test-connection';

export interface SourceWizardProps {
  connectors: ConnectorView[];
}

type Step = 1 | 2 | 3;

const STEPS: { step: Step; label: string }[] = [
  { step: 1, label: 'Connector' },
  { step: 2, label: 'Configuration' },
  { step: 3, label: 'Schedule' },
];

/**
 * Create a source in three steps on one page (R2.16): pick a connector, name and configure it from
 * the connector's generated form and test the connection, set the schedule, save. Saving posts
 * `/sources` and opens the new source's page. A connector that receives files (Spec 03, R3.23)
 * has nothing to schedule, so its sources are saved after the configuration step.
 */
export function SourceWizard({ connectors }: SourceWizardProps) {
  const router = useRouter();
  const choices = useMemo(() => connectors.filter((c) => c.key !== UPLOAD_CONNECTOR), [connectors]);
  const [step, setStep] = useState<Step>(1);
  const [connectorKey, setConnectorKey] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [config, setConfig] = useState<unknown>({});
  const [schedule, setSchedule] = useState<Schedule>({ kind: 'manual', paused: false });
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);

  const connector = choices.find((c) => c.key === connectorKey) ?? null;
  const takesFiles = Boolean(connector?.files);
  const steps = takesFiles ? STEPS.filter((s) => s.step !== 3) : STEPS;
  const fields = useMemo(
    () => (connector ? jsonSchemaForm(connector.configJsonSchema, connector.secretFields) : []),
    [connector],
  );

  const choose = (next: ConnectorView) => {
    if (next.key !== connectorKey) {
      setConnectorKey(next.key);
      setConfig(defaultsOf(jsonSchemaForm(next.configJsonSchema, next.secretFields)));
      if (name === '' || choices.some((c) => c.name === name)) setName(next.name);
    }
    setFailure(null);
    setStep(2);
  };

  async function save(): Promise<void> {
    if (!connector) return;
    setFailure(null);
    setBusy(true);
    const result = await callJson<DataSourceView>('/sources', 'POST', {
      name: name.trim(),
      connector: connector.key,
      config,
      schedule,
    });
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    router.push(`/admin/sources/${encodeURIComponent(result.body.id)}`);
    router.refresh();
  }

  const nameMissing = name.trim() === '';

  return (
    <div>
      <ol className={styles.steps} aria-label="Steps">
        {steps.map((s) => (
          <li key={s.step} aria-current={s.step === step ? 'step' : undefined}>
            {s.label}
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <>
          <p>Choose where the records come from.</p>
          <div className={admin.cards} data-testid="connector-cards">
            {choices.map((c) => (
              <button
                key={c.key}
                type="button"
                className={`${admin.card} ${styles.cardButton}`}
                aria-pressed={c.key === connectorKey}
                onClick={() => choose(c)}
                data-testid={`connector-card-${c.key}`}
              >
                <strong>{c.name}</strong>
                <span>{c.description}</span>
              </button>
            ))}
            {choices.length === 0 ? (
              <p className={styles.muted}>
                No connectors are loaded. Set TESSERA_MODULES on the API and the worker.
              </p>
            ) : null}
          </div>
        </>
      ) : null}

      {step === 2 && connector ? (
        <>
          <p>
            {connector.name}: {connector.description}
          </p>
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
          </div>
          <ConfigForm fields={fields} value={config} onChange={setConfig}>
            <TestConnection body={{ connector: connector.key, config }} />
          </ConfigForm>
        </>
      ) : null}

      {step === 3 && connector ? (
        <>
          <p>
            How often {name.trim() || 'this source'} is refreshed. A change later takes effect
            within a minute without a restart.
          </p>
          <ScheduleEditor value={schedule} onChange={setSchedule} />
        </>
      ) : null}

      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}

      <div className={admin.actions} style={{ marginTop: '1.25rem' }}>
        {step > 1 ? (
          <button
            type="button"
            className={`${admin.button} ${admin.secondary}`}
            onClick={() => setStep((step - 1) as Step)}
            data-testid="source-back"
          >
            Back
          </button>
        ) : null}
        {step === 2 && !takesFiles ? (
          <button
            type="button"
            className={admin.button}
            onClick={() => setStep(3)}
            disabled={nameMissing}
            data-testid="source-next"
          >
            Next: schedule
          </button>
        ) : null}
        {step === 3 || (step === 2 && takesFiles) ? (
          <button
            type="button"
            className={admin.button}
            onClick={() => void save()}
            disabled={busy || nameMissing}
            data-testid="source-save"
          >
            {busy ? 'Saving…' : 'Save source'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
