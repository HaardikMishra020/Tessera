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
  // The longest figure decides the size: it fills the card's width at most (about 0.62 em per
  // character in tabular figures), up to the full size, so a long total never runs out of its card.
  const longest = Math.max(1, ...values.map((v) => v.text.length));
  const fit = `calc(100cqi / ${(longest * 0.62).toFixed(2)})`;

  return (
    <WidgetFrame title={options.title} loading={loading} error={error ?? missing} data={data}>
      <div
        className="tessera-kpi"
        // A size container, so the figure scales down in a narrow card instead of being cut off.
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          containerType: 'inline-size',
        }}
      >
        <div
          className="tessera-kpi__value"
          style={{
            display: 'flex',
            flexDirection: 'column',
            fontSize: several
              ? `clamp(14px, ${fit}, 24px)`
              : `clamp(14px, ${fit}, var(--tessera-text-2xl, 34px))`,
            fontWeight: 600,
            lineHeight: 1.25,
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
