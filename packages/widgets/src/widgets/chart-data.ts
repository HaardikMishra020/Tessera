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

/** Separates a metric key from a currency in a pivoted series key; no semantic key contains it. */
const CURRENCY_SEPARATOR = ':';

/**
 * A result split by currency (R2.22) has one row per currency within each category or time
 * bucket. A chart cannot stack those rows on one axis label, so they become one series per metric
 * and currency (`total_amount:EUR`, labelled "Total amount (EUR)"), each column carrying its own
 * currency. Rows without a currency carry no amount and are dropped. A result that is not split
 * comes back unchanged.
 */
export function pivotCurrencies(data: WidgetData): WidgetData {
  const currencyColumn = data.columns.find((c) => c.role === 'currency');
  if (!currencyColumn) return data;
  const codeOf = (row: Record<string, unknown>) => {
    const code = row[currencyColumn.key];
    return typeof code === 'string' ? code : null;
  };
  const codes = [...new Set(data.rows.map(codeOf).filter((c): c is string => c !== null))].sort();
  const labels = data.columns.filter((c) => c.kind !== 'metric' && c !== currencyColumn);
  const metrics = data.columns.filter((c) => c.kind === 'metric');

  const columns: ColumnMeta[] = [...labels];
  for (const metric of metrics) {
    for (const code of codes) {
      const column: ColumnMeta = { ...metric, key: `${metric.key}${CURRENCY_SEPARATOR}${code}` };
      delete column.currencyColumn;
      if (metric.currencyColumn) column.currency = code;
      columns.push(column);
    }
  }

  const rows = new Map<string, Record<string, unknown>>();
  for (const row of data.rows) {
    const code = codeOf(row);
    if (code === null) continue;
    const id = JSON.stringify(labels.map((c) => row[c.key] ?? null));
    let pivoted = rows.get(id);
    if (!pivoted) {
      pivoted = Object.fromEntries(labels.map((c) => [c.key, row[c.key]]));
      rows.set(id, pivoted);
    }
    for (const metric of metrics) {
      pivoted[`${metric.key}${CURRENCY_SEPARATOR}${code}`] = row[metric.key];
    }
  }
  return { ...data, columns, rows: [...rows.values()] };
}

function seriesLabel(column: ColumnMeta): string {
  const at = column.key.indexOf(CURRENCY_SEPARATOR);
  if (at < 0) return columnLabel(column);
  return `${columnLabel({ key: column.key.slice(0, at) })} (${column.key.slice(at + 1)})`;
}

export function toSeries(columns: readonly ColumnMeta[]): ChartSeries[] {
  return columns.map((column) => ({ key: column.key, label: seriesLabel(column), column }));
}

/**
 * The column whose metadata formats the value axis: the first series', without its currency
 * when the series are in different currencies, so the axis never puts one symbol on all of them.
 */
export function axisColumn(series: readonly ChartSeries[]): ColumnMeta | undefined {
  const first = series[0]?.column;
  if (!first) return undefined;
  const currencies = new Set(series.map((s) => s.column.format?.currency ?? s.column.currency));
  if (currencies.size <= 1) return first;
  const column: ColumnMeta = { ...first };
  delete column.currency;
  if (column.format) {
    const format = { ...column.format };
    delete format.currency;
    column.format = format;
  }
  return column;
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
