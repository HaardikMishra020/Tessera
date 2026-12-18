import type { KpiCardOptions } from '../../schemas/options';
import { columnLabel, formatValue } from '../../format';
import type { WidgetProps } from '../../types';
import { findColumn, metricColumns } from '../columns';
import { WidgetFrame } from '../frame';

export function KpiCard({ options, data, loading, error, query }: WidgetProps<KpiCardOptions>) {
  // A named metric must be in the result; only an unnamed one falls back to the first metric.
  const column = !data
    ? undefined
    : options.metric
      ? findColumn(data, options.metric)
      : metricColumns(data)[0];
  const row = data?.rows[0];
  const text =
    column && row ? formatValue(row[column.key], column, { grain: query?.time?.grain }) : null;
  const missing = data && !column ? `metric "${options.metric ?? ''}" is not in the result` : null;

  return (
    <WidgetFrame title={options.title} loading={loading} error={error ?? missing} data={data}>
      <div
        className="tessera-kpi"
        style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}
      >
        <div
          className="tessera-kpi__value"
          style={{
            fontSize: 32,
            fontWeight: 700,
            lineHeight: '40px',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {text}
        </div>
        <div
          className="tessera-kpi__caption"
          style={{ fontSize: 12, color: 'var(--tessera-text-muted, #5b6472)' }}
        >
          {options.caption ?? (column ? columnLabel(column) : '')}
        </div>
      </div>
    </WidgetFrame>
  );
}
