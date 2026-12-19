import { useMemo, useState, type CSSProperties } from 'react';
import type { TableOptions } from '../../schemas/options';
import { columnLabel, formatValue } from '../../format';
import type { ColumnMeta, WidgetProps } from '../../types';
import { WidgetFrame } from '../frame';

interface ResolvedColumn {
  meta: ColumnMeta;
  label: string;
  align: 'start' | 'end';
}

const NUMERIC_ALIGN: ReadonlySet<ColumnMeta['type']> = new Set([
  'money',
  'quantity',
  'integer',
  'decimal',
]);

function resolveColumns(data: { columns: ColumnMeta[] }, options: TableOptions): ResolvedColumn[] {
  const picked = options.columns
    ? options.columns.flatMap((c) => {
        const meta = data.columns.find((m) => m.key === c.key);
        return meta ? [{ meta, label: c.label, align: c.align }] : [];
      })
    : data.columns.map((meta) => ({ meta, label: undefined, align: undefined }));
  return picked.map(({ meta, label, align }) => ({
    meta,
    label: label ?? columnLabel(meta),
    align: align ?? (NUMERIC_ALIGN.has(meta.type) ? 'end' : 'start'),
  }));
}

export function Table({ options, data, loading, error, query }: WidgetProps<TableOptions>) {
  const [page, setPage] = useState(0);
  const columns = useMemo(() => (data ? resolveColumns(data, options) : []), [data, options]);
  const rows = data?.rows ?? [];
  const pageCount = Math.max(1, Math.ceil(rows.length / options.pageSize));
  const current = Math.min(page, pageCount - 1);
  const visible = rows.slice(current * options.pageSize, (current + 1) * options.pageSize);
  const grain = query?.time?.grain;

  const cell: CSSProperties = {
    padding: options.dense ? '4px 8px' : '8px 12px',
    borderBottom: '1px solid var(--tessera-border, #2e2e2e)',
    fontSize: 13,
    whiteSpace: 'nowrap',
  };

  return (
    <WidgetFrame title={options.title} loading={loading} error={error} data={data}>
      <div className="tessera-table" style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.meta.key}
                  scope="col"
                  style={{
                    ...cell,
                    textAlign: c.align,
                    fontWeight: 600,
                    background: 'var(--tessera-surface, #1a1a1a)',
                    position: 'sticky',
                    top: 0,
                  }}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, i) => (
              <tr key={current * options.pageSize + i}>
                {columns.map((c) => (
                  <td
                    key={c.meta.key}
                    style={{
                      ...cell,
                      textAlign: c.align,
                      fontVariantNumeric: c.align === 'end' ? 'tabular-nums' : undefined,
                    }}
                  >
                    {formatValue(row[c.meta.key], c.meta, { grain }, row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pageCount > 1 ? (
        <nav
          className="tessera-table__pager"
          aria-label="Table pages"
          style={{ display: 'flex', gap: 8, alignItems: 'center', paddingTop: 8, fontSize: 12 }}
        >
          <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0}>
            Previous
          </button>
          <span>
            Page {current + 1} of {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage(current + 1)}
            disabled={current >= pageCount - 1}
          >
            Next
          </button>
        </nav>
      ) : null}
    </WidgetFrame>
  );
}
