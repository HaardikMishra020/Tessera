/**
 * The variance between two query results, as a pure function the card renders and tests drive
 * with fixture results. Amounts arrive as decimal strings (or numbers for counts); the absolute
 * change is computed exactly on decimals, never through floating point, and only the percentage
 * (a display ratio) is a JavaScript number. A money metric split by currency (Spec 02, R2.22)
 * gives one line per currency, matched across the two periods by currency code.
 */
// Type-only: erased at runtime, so this file stays free of React.
import type { ColumnMeta, QueryWarning, WidgetData } from '@tessera/widgets';

export type VarianceDirection = 'up' | 'down' | 'unchanged' | 'unknown';

/** Why a line has no change or no percentage. */
export type VarianceNote = 'no_current' | 'no_previous' | 'zero_previous';

export interface VarianceLine {
  /** ISO code of this line's currency when the metric is split by currency. */
  currency: string | undefined;
  /** Decimal strings; null when the period has no value. */
  current: string | null;
  previous: string | null;
  change: string | null;
  /** Change as a fraction of the previous value (0.125 is 12.5%); null when it has no meaning. */
  ratio: number | null;
  direction: VarianceDirection;
  note: VarianceNote | undefined;
}

export interface Variance {
  column: ColumnMeta;
  lines: VarianceLine[];
}

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** A value as a plain decimal string, or null when it is empty or not a number. */
export function toDecimal(value: unknown): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const text = String(value);
    return DECIMAL.test(text) ? text : value.toFixed(12).replace(/\.?0+$/, '');
  }
  if (typeof value === 'string') {
    const text = value.trim();
    return DECIMAL.test(text) ? text : null;
  }
  return null;
}

function scaled(decimal: string, scale: number): bigint {
  const negative = decimal.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? decimal.slice(1) : decimal).split('.');
  const digits = BigInt(`${whole}${fraction.padEnd(scale, '0')}`);
  return negative ? -digits : digits;
}

function scaleOf(decimal: string): number {
  return decimal.split('.')[1]?.length ?? 0;
}

function unscaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  const text =
    scale === 0 ? digits : `${digits.slice(0, digits.length - scale)}.${digits.slice(-scale)}`;
  return negative ? `-${text}` : text;
}

/** `a - b` on decimal strings, exactly. */
export function subtractDecimals(a: string, b: string): string {
  const scale = Math.max(scaleOf(a), scaleOf(b));
  return unscaled(scaled(a, scale) - scaled(b, scale), scale);
}

function sign(decimal: string): -1 | 0 | 1 {
  const value = scaled(decimal, scaleOf(decimal));
  return value > 0n ? 1 : value < 0n ? -1 : 0;
}

/** The metric column a card shows: the named one, or the first metric column of the result. */
export function metricColumn(data: WidgetData, metric: string | undefined): ColumnMeta | undefined {
  return metric
    ? data.columns.find((c) => c.key === metric)
    : data.columns.find((c) => c.kind === 'metric');
}

/**
 * The values of one metric by currency code (`''` when not split). Rows without a value are left
 * out; an unsplit result takes its first row, as the KPI card does.
 */
function valuesByCurrency(data: WidgetData | null, key: string): Map<string, string> {
  const values = new Map<string, string>();
  if (!data) return values;
  const column = data.columns.find((c) => c.key === key);
  if (!column) return values;
  const currencyColumn = column.currencyColumn;
  if (!currencyColumn) {
    const value = toDecimal(data.rows[0]?.[key]);
    if (value !== null) values.set('', value);
    return values;
  }
  for (const row of data.rows) {
    const code = row[currencyColumn];
    const value = toDecimal(row[key]);
    if (typeof code === 'string' && value !== null) values.set(code, value);
  }
  return values;
}

function line(
  currency: string | undefined,
  current: string | null,
  previous: string | null,
): VarianceLine {
  if (current === null) {
    return {
      currency,
      current,
      previous,
      change: null,
      ratio: null,
      direction: 'unknown',
      note: 'no_current',
    };
  }
  if (previous === null) {
    return {
      currency,
      current,
      previous,
      change: null,
      ratio: null,
      direction: 'unknown',
      note: 'no_previous',
    };
  }
  const change = subtractDecimals(current, previous);
  const direction = (['down', 'unchanged', 'up'] as const)[sign(change) + 1] ?? 'unknown';
  const zeroPrevious = sign(previous) === 0;
  return {
    currency,
    current,
    previous,
    change,
    ratio: zeroPrevious ? null : Number(change) / Math.abs(Number(previous)),
    direction,
    note: zeroPrevious ? 'zero_previous' : undefined,
  };
}

/**
 * Compares one metric of the current result with the comparison result. `previous` is null when
 * there is no comparison (no period to compare, or its query failed): every line then carries the
 * note `no_previous`. Returns an error message when the metric is not in the current result.
 */
export function computeVariance(
  current: WidgetData,
  previous: WidgetData | null,
  metric: string | undefined,
): Variance | { error: string } {
  const column = metricColumn(current, metric);
  if (!column) {
    return {
      error: metric ? `metric "${metric}" is not in the result` : 'the query has no metric',
    };
  }
  const now = valuesByCurrency(current, column.key);
  const before = valuesByCurrency(previous, column.key);
  const split = column.currencyColumn !== undefined;
  const codes = [...new Set([...now.keys(), ...before.keys()])].sort();
  if (codes.length === 0) return { column, lines: [line(undefined, null, null)] };
  return {
    column,
    lines: codes.map((code) =>
      line(split ? code : undefined, now.get(code) ?? null, before.get(code) ?? null),
    ),
  };
}

/**
 * The warnings of both results, each saying which period it is about; the same message for both
 * periods is shown once.
 */
export function varianceWarnings(
  current: WidgetData | null,
  previous: WidgetData | null,
  labels: { current: string; previous: string },
): QueryWarning[] {
  const merged: QueryWarning[] = [];
  const seen = new Map<string, number>();
  const add = (warnings: readonly QueryWarning[] | undefined, label: string) => {
    for (const w of warnings ?? []) {
      const at = seen.get(w.message);
      if (at !== undefined) {
        const existing = merged[at];
        if (existing) merged[at] = { ...existing, message: `${w.message} (both periods)` };
        continue;
      }
      seen.set(w.message, merged.length);
      merged.push({ ...w, message: `${label}: ${w.message}` });
    }
  };
  add(current?.warnings, labels.current);
  add(previous?.warnings, labels.previous);
  return merged;
}
