import { useMemo } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { LineChartOptions } from '../../schemas/options';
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
import { metricColumns, timeColumn } from '../columns';
import {
  CHART_AXIS_PROPS,
  CHART_CURSOR_STROKE,
  CHART_GRID_COLOUR,
  CHART_LEGEND_STYLE,
  CHART_TOOLTIP_PROPS,
  WidgetFrame,
  seriesColour,
} from '../frame';

export function LineChartWidget({
  options,
  data: result,
  loading,
  error,
  query,
}: WidgetProps<LineChartOptions>) {
  // One series per currency when the result is split by currency (R2.22).
  const data = useMemo(() => (result ? pivotCurrencies(result) : null), [result]);
  const context = useMemo(() => ({ grain: query?.time?.grain }), [query?.time?.grain]);
  const time = data ? timeColumn(data) : undefined;
  const series = useMemo(() => (data ? toSeries(metricColumns(data)) : []), [data]);
  const rows = useMemo(
    () => (data && time ? toChartRows(data, time, series, context) : []),
    [data, time, series, context],
  );
  const missing =
    data && !time
      ? 'the result has no time column; the query needs a time range with a grain'
      : null;
  const valueTick = compactTick(axisColumn(series), context);
  const formatter = seriesFormatter(series, context);

  return (
    <WidgetFrame title={options.title} loading={loading} error={error ?? missing} data={data}>
      <div className="tessera-chart" style={{ flex: 1, minHeight: 160 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOUR} />
            <XAxis {...CHART_AXIS_PROPS} dataKey={CHART_LABEL_KEY} />
            <YAxis {...CHART_AXIS_PROPS} tickFormatter={valueTick} />
            <Tooltip
              {...CHART_TOOLTIP_PROPS}
              cursor={{ stroke: CHART_CURSOR_STROKE }}
              formatter={(value, name) => [formatter(value, name), name]}
            />
            {options.showLegend && series.length > 1 ? (
              <Legend wrapperStyle={CHART_LEGEND_STYLE} />
            ) : null}
            {series.map((s, i) => (
              <Line
                key={s.key}
                type={options.curve}
                dataKey={s.key}
                name={s.label}
                stroke={seriesColour(i)}
                strokeWidth={2}
                dot={options.showDots}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </WidgetFrame>
  );
}
