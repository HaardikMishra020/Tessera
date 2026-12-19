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
import {
  CHART_AXIS_PROPS,
  CHART_CURSOR_FILL,
  CHART_GRID_COLOUR,
  CHART_LEGEND_STYLE,
  CHART_TOOLTIP_PROPS,
  WidgetFrame,
  seriesColour,
} from '../frame';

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
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOUR} />
            {horizontal ? (
              <>
                <XAxis {...CHART_AXIS_PROPS} type="number" tickFormatter={valueTick} />
                <YAxis
                  {...CHART_AXIS_PROPS}
                  type="category"
                  dataKey={CHART_LABEL_KEY}
                  width={120}
                />
              </>
            ) : (
              <>
                <XAxis {...CHART_AXIS_PROPS} dataKey={CHART_LABEL_KEY} />
                <YAxis {...CHART_AXIS_PROPS} tickFormatter={valueTick} />
              </>
            )}
            <Tooltip
              {...CHART_TOOLTIP_PROPS}
              cursor={{ fill: CHART_CURSOR_FILL }}
              formatter={(value, name) => [formatter(value, name), name]}
            />
            {options.showLegend && series.length > 1 ? (
              <Legend wrapperStyle={CHART_LEGEND_STYLE} />
            ) : null}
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
