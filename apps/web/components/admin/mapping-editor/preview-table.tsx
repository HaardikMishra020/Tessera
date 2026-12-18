import type { MappingPreview } from '@/lib/admin/types';
import admin from '../admin.module.css';
import styles from './mapping-editor.module.css';

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * The preview the API answered with (R1.23): one row per sampled record, source columns, then the
 * mapped value per target field with the cells that have an error highlighted.
 */
export function PreviewTable({ preview }: { preview: MappingPreview }) {
  const sourceColumns = [...new Set(preview.rows.flatMap((r) => Object.keys(r.source)))];
  const targetFields = [...new Set(preview.rows.flatMap((r) => Object.keys(r.data)))];
  return (
    <section data-testid="mapping-preview-result">
      <p className={admin.status} data-testid="mapping-preview-summary">
        {preview.summary.previewed} rows previewed: {preview.summary.wouldCreate} would be written,{' '}
        {preview.summary.wouldReject} rejected.
        {preview.missingColumns.length > 0
          ? ` Missing source columns: ${preview.missingColumns.join(', ')}.`
          : ''}
        {preview.runId === null ? ' No upload to preview yet.' : ''}
      </p>
      {preview.rows.length > 0 ? (
        <div className={styles.tableWrap}>
          <table className={`${styles.table} ${styles.resultTable}`}>
            <thead>
              <tr>
                <th>Row</th>
                {sourceColumns.map((c) => (
                  <th key={`s-${c}`}>{c}</th>
                ))}
                {targetFields.map((f) => (
                  <th key={`t-${f}`} className={styles.target}>
                    → {f}
                  </th>
                ))}
                <th>Errors</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row) => {
                const erroredFields = new Set(
                  row.errors.map((e) => e.field).filter((f): f is string => f !== null),
                );
                return (
                  <tr
                    key={row.rawRecordId}
                    data-testid="preview-row"
                    className={row.errors.length > 0 ? styles.rowRejected : undefined}
                  >
                    <td>{row.externalId ?? row.rawRecordId}</td>
                    {sourceColumns.map((c) => (
                      <td key={`s-${c}`}>{cellText(row.source[c])}</td>
                    ))}
                    {targetFields.map((f) => (
                      <td
                        key={`t-${f}`}
                        className={erroredFields.has(f) ? styles.cellError : undefined}
                      >
                        {cellText(row.data[f])}
                      </td>
                    ))}
                    <td>
                      {row.errors.length > 0 ? (
                        <ul className={styles.errorList}>
                          {row.errors.map((e, i) => (
                            <li key={i}>
                              {e.field ? <code>{e.field}</code> : null} {e.message}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
