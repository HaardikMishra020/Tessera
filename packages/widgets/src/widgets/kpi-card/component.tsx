import type { KpiCardOptions } from '../../schemas/options';
import { columnLabel, currencyOf, formatValue, type FormatContext } from '../../format';
import type { ColumnMeta, WidgetData, WidgetProps } from '../../types';
import { findColumn, metricColumns } from '../columns';
import { WidgetFrame } from '../frame';

interface KpiValue {
  text: string;
  currency: string | undefined;
}

/**
 * The values a KPI shows: the first row's, or for a money metric split by currency (R2.22) one
 * per currency, in alphabetical order of the code. Rows without a value (records that carry no
 * amount form their own group) are left out unless nothing else is there.
 */
function kpiValues(data: WidgetData, column: ColumnMeta, context: FormatContext): KpiValue[] {
  if (!column.currencyColumn) {
    const row = data.rows[0];
    return row
      ? [{ text: formatValue(row[column.key], column, context, row), currency: undefined }]
      : [];
  }
  const rows = data.rows.filter((r) => r[column.key] !== null && r[column.key] !== undefined);
  const shown = rows.length > 0 ? rows : data.rows.slice(0, 1);
  return shown
    .map((row) => ({
      text: formatValue(row[column.key], column, context, row),
      currency: currencyOf(column, row),
    }))
    .sort((a, b) => (a.currency ?? '').localeCompare(b.currency ?? ''));
}

export function KpiCard({ options, data, loading, error, query }: WidgetProps<KpiCardOptions>) {
  // A named metric must be in the result; only an unnamed one falls back to the first metric.
  const column = !data
    ? undefined
    : options.metric
      ? findColumn(data, options.metric)
      : metricColumns(data)[0];
  const values = data && column ? kpiValues(data, column, { grain: query?.time?.grain }) : [];
  const missing = data && !column ? `metric "${options.metric ?? ''}" is not in the result` : null;
  const several = values.length > 1;

  return (
    <WidgetFrame title={options.title} loading={loading} error={error ?? missing} data={data}>
      <div
        className="tessera-kpi"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}
      >
        <div
          className="tessera-kpi__value"
          style={{
            display: 'flex',
            flexDirection: 'column',
            fontSize: several ? 24 : 'var(--tessera-text-2xl, 34px)',
            fontWeight: 600,
            lineHeight: several ? '30px' : '42px',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {several
            ? values.map((v) => (
                <span
                  key={v.currency ?? ''}
                  className="tessera-kpi__amount"
                  data-currency={v.currency}
                >
                  {v.text}
                </span>
              ))
            : (values[0]?.text ?? null)}
        </div>
        <div
          className="tessera-kpi__caption"
          style={{ fontSize: 12, color: 'var(--tessera-text-muted, #a6a6a6)' }}
        >
          {options.caption ?? (column ? columnLabel(column) : '')}
        </div>
      </div>
    </WidgetFrame>
  );
}
