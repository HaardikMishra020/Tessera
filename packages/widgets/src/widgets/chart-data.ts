import { toNumber, formatValue, columnLabel } from '../format';
import type { ColumnMeta, WidgetData } from '../types';
import type { FormatContext } from '../format';

/** Key of the category or time label in a chart row; cannot collide with a semantic key. */
export const CHART_LABEL_KEY = '__label';

export interface ChartRow {
  [CHART_LABEL_KEY]: string;
  [seriesKey: string]: number | string | null;
}

export interface ChartSeries {
  key: string;
  label: string;
  column: ColumnMeta;
}

/**
 * Turns result rows into what Recharts consumes: one numeric field per metric column and a
 * pre-formatted label from the category or time column, so the axis never formats raw values.
 */
export function toChartRows(
  data: WidgetData,
  labelColumn: ColumnMeta,
  series: readonly ChartSeries[],
  context: FormatContext,
): ChartRow[] {
  return data.rows.map((row) => {
    const chartRow: ChartRow = {
      [CHART_LABEL_KEY]: formatValue(row[labelColumn.key], labelColumn, context),
    };
    for (const s of series) chartRow[s.key] = toNumber(row[s.column.key]);
    return chartRow;
  });
}

export function toSeries(columns: readonly ColumnMeta[]): ChartSeries[] {
  return columns.map((column) => ({ key: column.key, label: columnLabel(column), column }));
}

/**
 * A tooltip formatter that formats a series value with its column metadata. Recharts hands the
 * series name (its label) to the formatter, so both the key and the label resolve.
 */
export function seriesFormatter(series: readonly ChartSeries[], context: FormatContext) {
  const byKey = new Map<string, ColumnMeta>();
  for (const s of series) {
    byKey.set(s.key, s.column);
    byKey.set(s.label, s.column);
  }
  return (value: unknown, key: unknown): string => {
    const column = typeof key === 'string' ? byKey.get(key) : undefined;
    return column ? formatValue(value, column, context) : String(value ?? '');
  };
}

/** Compact axis tick for numbers: 1.2k, 3.4M; money and percent keep their own formatting. */
export function compactTick(column: ColumnMeta | undefined, context: FormatContext) {
  return (value: unknown): string => {
    const n = toNumber(value);
    if (n === null || !column) return String(value ?? '');
    if (column.format?.kind === 'percent') return formatValue(n, column, context);
    const currency = column.format?.currency ?? column.currency;
    return new Intl.NumberFormat(context.locale ?? 'en-GB', {
      notation: 'compact',
      maximumFractionDigits: 1,
      ...(currency && (column.type === 'money' || column.format?.kind === 'money')
        ? { style: 'currency', currency }
        : {}),
    }).format(n);
  };
}
