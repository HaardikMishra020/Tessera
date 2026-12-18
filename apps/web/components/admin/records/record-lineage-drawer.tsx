'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  confidenceLabel,
  formatFieldValue,
  formatPayload,
  lineageHeadline,
  parserLabel,
  triggerLabel,
  type RecordLineageView,
} from '@/lib/admin/lineage';
import { formatTime } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callApi, type ApiFailure } from '../client-api';
import styles from './records.module.css';

export interface RecordLineageDrawerProps {
  entityTypeKey: string;
  recordId: string;
  /** Field names by key, so the record's values read with the entity type's labels. */
  fieldNames: Readonly<Record<string, string>>;
  onClose: () => void;
}

type State =
  | { kind: 'loading' }
  | { kind: 'failed'; failure: ApiFailure }
  | { kind: 'loaded'; lineage: RecordLineageView };

/**
 * Where one typed record came from (R2.24): every raw record behind it with its source, run,
 * parser and payload, and a download link for a row read from an uploaded file.
 */
export function RecordLineageDrawer({
  entityTypeKey,
  recordId,
  fieldNames,
  onClose,
}: RecordLineageDrawerProps) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    void callApi<RecordLineageView>(
      `/entity-types/${encodeURIComponent(entityTypeKey)}/records/${encodeURIComponent(recordId)}/lineage`,
    ).then((result) => {
      if (cancelled) return;
      setState(
        result.ok ? { kind: 'loaded', lineage: result.body } : { kind: 'failed', failure: result },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [entityTypeKey, recordId]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />
      <aside
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="record-lineage-title"
        data-testid="record-lineage"
      >
        <header className={styles.drawerHeader}>
          <h2 id="record-lineage-title">Record lineage</h2>
          <button
            ref={closeRef}
            type="button"
            className={`${admin.button} ${admin.secondary}`}
            onClick={onClose}
            data-testid="record-lineage-close"
          >
            Close
          </button>
        </header>
        <div className={styles.drawerBody}>
          {state.kind === 'loading' ? <p className={admin.status}>Loading lineage…</p> : null}
          {state.kind === 'failed' ? (
            <ApiErrorNotice message={state.failure.message} issues={state.failure.issues} />
          ) : null}
          {state.kind === 'loaded' ? (
            <LineageBody lineage={state.lineage} fieldNames={fieldNames} />
          ) : null}
        </div>
      </aside>
    </>
  );
}

function LineageBody({
  lineage,
  fieldNames,
}: {
  lineage: RecordLineageView;
  fieldNames: Readonly<Record<string, string>>;
}) {
  const { record } = lineage;
  return (
    <>
      <p className={styles.headline} data-testid="lineage-headline">
        {lineageHeadline(lineage)}
      </p>

      <section className={styles.panel} aria-labelledby="lineage-record">
        <h3 id="lineage-record">The record</h3>
        <dl className={styles.facts} data-testid="lineage-record">
          {Object.entries(record.data).map(([key, value]) => (
            <Fact key={key} label={fieldNames[key] ?? key} value={formatFieldValue(value)} />
          ))}
        </dl>
        <hr className={styles.divider} />
        <dl className={styles.facts}>
          <Fact label="Written by" value={parserLabel(lineage.parser)} testId="lineage-parser" />
          <Fact
            label="Confidence"
            value={confidenceLabel(record.confidence)}
            testId="lineage-confidence"
          />
          {record.validFrom ? (
            <Fact label="Valid from" value={formatTime(record.validFrom)} />
          ) : null}
          <Fact label="First written" value={formatTime(record.createdAt)} />
          <Fact label="Last updated" value={formatTime(record.updatedAt)} />
          <Fact label="Record id" value={record.id} />
        </dl>
      </section>

      {lineage.sources.map((s, i) => (
        <section
          key={s.rawRecordId}
          className={styles.panel}
          aria-labelledby={`lineage-entry-${i}`}
          data-testid="lineage-entry"
        >
          <h3 id={`lineage-entry-${i}`}>
            <span className={styles.step} aria-hidden="true">
              {i + 1}
            </span>
            {s.source.name}
            <span className={styles.connector} data-testid="lineage-connector">
              {s.source.connectorName}
            </span>
          </h3>
          <dl className={styles.facts}>
            {s.file ? (
              <Fact
                label="File"
                value={
                  <a
                    href={`/api/v1${s.file.downloadPath}`}
                    download={s.file.name}
                    data-testid="lineage-file-link"
                  >
                    {s.file.name}
                  </a>
                }
              />
            ) : null}
            <Fact
              label="Run"
              value={`${triggerLabel(s.run.trigger)}, ${s.run.status}, started ${formatTime(s.run.startedAt)}`}
            />
            <Fact label="Run id" value={s.run.id} />
            <Fact label="Fetched" value={formatTime(s.fetchedAt)} />
            <Fact
              label={s.file ? 'Row' : 'External id'}
              value={s.externalId ?? '(none)'}
              testId="lineage-external-id"
            />
            <Fact label="Parsed by" value={parserLabel(s.parser)} />
          </dl>
          <details className={styles.payload} open={lineage.sources.length === 1}>
            <summary>Raw payload, exactly as fetched</summary>
            <pre data-testid="lineage-payload">{formatPayload(s.payload)}</pre>
          </details>
        </section>
      ))}
    </>
  );
}

function Fact({ label, value, testId }: { label: string; value: ReactNode; testId?: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd data-testid={testId}>{value}</dd>
    </>
  );
}
