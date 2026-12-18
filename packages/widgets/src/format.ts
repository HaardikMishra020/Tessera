/**
 * The one place a widget turns a result value into text. Everything comes from the column
 * metadata the semantic query API returns alongside the rows (R1.28): money carries its currency,
 * metrics carry their format, the time column is formatted by the query's grain. A money column split
 * by currency (R2.22) names the column holding each row's currency, so its cells format per row.
 *
 * Numeric aggregates arrive from Postgres as numeric strings; they are parsed here, never upstream.
 * Dates are rendered in UTC so the same result formats identically on every client.
 */
import type { ColumnMeta, TimeGrain } from '@tessera/semantic';

export interface FormatContext {
  /** Grain of the query's time range; governs how the time column is rendered. */
  grain?: TimeGrain | undefined;
  /** BCP 47 locale; the portal passes the tenant's. */
  locale?: string | undefined;
}

export const EMPTY_VALUE = '—';
const DEFAULT_LOCALE = 'en-GB';

/** `"12.50"` and `12.5` both become 12.5; anything else becomes null. */
export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function number(value: number, locale: string, decimals: number): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

function money(value: number, locale: string, currency: string | undefined, decimals: number) {
  if (!currency) return number(value, locale, decimals);
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/** Percent metrics are fractions: 0.253 renders as 25.3%. */
function percent(value: number, locale: string, decimals: number): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
const GRAIN_FORMATS: Record<TimeGrain, Intl.DateTimeFormatOptions | 'quarter'> = {
  day: DAY,
  week: DAY,
  month: { month: 'short', year: 'numeric' },
  quarter: 'quarter',
  year: { year: 'numeric' },
};

export function formatDate(value: Date, locale: string, grain: TimeGrain = 'day'): string {
  const options = GRAIN_FORMATS[grain];
  if (options === 'quarter') {
    return `Q${Math.floor(value.getUTCMonth() / 3) + 1} ${value.getUTCFullYear()}`;
  }
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(value);
}

function timestamp(value: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    ...DAY,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  }).format(value);
}

/**
 * The ISO code a money cell is in: the row's own currency for a split column, otherwise the
 * metric format's or the column's. Undefined when none is known.
 */
export function currencyOf(
  column: ColumnMeta,
  row?: Readonly<Record<string, unknown>>,
): string | undefined {
  if (column.currencyColumn) {
    const code = row?.[column.currencyColumn];
    return typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? code : undefined;
  }
  return column.format?.currency ?? column.currency;
}

/**
 * Formats one cell. Falls back to `String(value)` when the value does not match its column type,
 * so a surprising value is shown rather than hidden. `row` is the cell's result row; a money
 * column split by currency needs it to find the cell's currency.
 */
export function formatValue(
  value: unknown,
  column: ColumnMeta,
  context: FormatContext = {},
  row?: Readonly<Record<string, unknown>>,
): string {
  if (value === null || value === undefined || value === '') return EMPTY_VALUE;
  const locale = context.locale ?? DEFAULT_LOCALE;

  if (column.kind === 'time') {
    const d = toDate(value);
    return d ? formatDate(d, locale, context.grain) : String(value);
  }

  const format = column.format;
  if (format?.kind === 'percent') {
    const n = toNumber(value);
    return n === null ? String(value) : percent(n, locale, format.decimals ?? 1);
  }
  if (format?.kind === 'money' || column.type === 'money') {
    const n = toNumber(value);
    if (n === null) return String(value);
    return money(n, locale, currencyOf(column, row), format?.decimals ?? 2);
  }

  switch (column.type) {
    case 'integer': {
      const n = toNumber(value);
      return n === null ? String(value) : number(n, locale, format?.decimals ?? 0);
    }
    case 'quantity':
    case 'decimal': {
      const n = toNumber(value);
      if (n === null) return String(value);
      const decimals = format?.decimals ?? (Number.isInteger(n) ? 0 : 2);
      const text = number(n, locale, decimals);
      return column.unit ? `${text} ${column.unit}` : text;
    }
    case 'date': {
      const d = toDate(value);
      return d ? formatDate(d, locale, 'day') : String(value);
    }
    case 'timestamp': {
      const d = toDate(value);
      return d ? timestamp(d, locale) : String(value);
    }
    case 'boolean':
      if (typeof value === 'boolean') return value ? 'Yes' : 'No';
      return String(value);
    case 'location':
    case 'attachment':
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    case 'text':
    case 'category':
    case 'reference':
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

/** A short label for a column: its key with namespaces and underscores turned into words. */
export function columnLabel(column: Pick<ColumnMeta, 'key'>): string {
  const last = column.key.split('.').pop() ?? column.key;
  const words = last.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
