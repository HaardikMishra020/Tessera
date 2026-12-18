import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BarChartOptions } from '../../schemas/options';
import type { WidgetProps } from '../../types';
import {
  axisColumn,
  CHART_LABEL_KEY,
  compactTick,
  pivotCurrencies,
  seriesFormatter,
  toChartRows,
  toSeries,
} from '../chart-data';
import { dimensionColumns, findColumn, metricColumns } from '../columns';
import { WidgetFrame, seriesColour } from '../frame';

export function BarChartWidget({
  options,
  data: result,
  loading,
  error,
  query,
}: WidgetProps<BarChartOptions>) {
  // One series per currency when the result is split by currency (R2.22).
  const data = useMemo(() => (result ? pivotCurrencies(result) : null), [result]);
  const context = useMemo(() => ({ grain: query?.time?.grain }), [query?.time?.grain]);
  const category = data
    ? (findColumn(data, options.categoryKey) ?? dimensionColumns(data)[0])
    : undefined;
  const series = useMemo(() => (data ? toSeries(metricColumns(data)) : []), [data]);
  const rows = useMemo(
    () => (data && category ? toChartRows(data, category, series, context) : []),
    [data, category, series, context],
  );
  const missing =
    data && !category ? 'the result has no dimension column for the category axis' : null;
  const horizontal = options.orientation === 'horizontal';
  const valueTick = compactTick(axisColumn(series), context);
  const formatter = seriesFormatter(series, context);

  return (
    <WidgetFrame title={options.title} loading={loading} error={error ?? missing} data={data}>
      <div className="tessera-chart" style={{ flex: 1, minHeight: 160 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={rows}
            layout={horizontal ? 'vertical' : 'horizontal'}
            margin={{ top: 8, right: 16, bottom: 8, left: 8 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="var(--tessera-border, #e2e5ea)" />
            {horizontal ? (
              <>
                <XAxis type="number" tickFormatter={valueTick} fontSize={12} />
                <YAxis type="category" dataKey={CHART_LABEL_KEY} width={120} fontSize={12} />
              </>
            ) : (
              <>
                <XAxis dataKey={CHART_LABEL_KEY} fontSize={12} />
                <YAxis tickFormatter={valueTick} fontSize={12} />
              </>
            )}
            <Tooltip formatter={(value, name) => [formatter(value, name), name]} />
            {options.showLegend && series.length > 1 ? <Legend /> : null}
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.label}
                fill={seriesColour(i)}
                {...(options.stacked ? { stackId: 'stack' } : {})}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </WidgetFrame>
  );
}
