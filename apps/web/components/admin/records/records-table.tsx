'use client';

import { useCallback, useState } from 'react';
import { confidenceLabel, formatFieldValue, type RecordView } from '@/lib/admin/lineage';
import { formatTime } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { RecordLineageDrawer } from './record-lineage-drawer';

export interface RecordsTableProps {
  entityTypeKey: string;
  columns: { key: string; name: string }[];
  rows: RecordView[];
}

/** Typed records of one entity type; "Lineage" opens where a record came from (R2.24). */
export function RecordsTable({ entityTypeKey, columns, rows }: RecordsTableProps) {
  const [open, setOpen] = useState<string | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const fieldNames = Object.fromEntries(columns.map((c) => [c.key, c.name]));

  return (
    <>
      <table className={admin.table} data-testid="records-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>{c.name}</th>
            ))}
            <th>Confidence</th>
            <th>Updated</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid="record-row" data-record-id={r.id}>
              {columns.map((c) => (
                <td key={c.key} className={admin.cell}>
                  {formatFieldValue(r.data[c.key])}
                </td>
              ))}
              <td>{confidenceLabel(r.confidence)}</td>
              <td>{formatTime(r.updatedAt)}</td>
              <td>
                <button
                  type="button"
                  className={`${admin.button} ${admin.secondary}`}
                  onClick={() => setOpen(r.id)}
                  aria-haspopup="dialog"
                  data-testid="record-lineage-open"
                >
                  Lineage
                </button>
              </td>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + 3}>No records yet.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {open ? (
        <RecordLineageDrawer
          entityTypeKey={entityTypeKey}
          recordId={open}
          fieldNames={fieldNames}
          onClose={close}
        />
      ) : null}
    </>
  );
}
