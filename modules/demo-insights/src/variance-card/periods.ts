/**
 * The two semantic queries of a variance card, as pure functions (Spec 06, R6.7). The current
 * period is the widget's query as the renderer runs it, with the page's date range merged in; the
 * comparison period is derived from it. Ranges are half-open (`from <= t < to`), like the semantic
 * query's time range. Plain dates stay plain dates; timestamps come back as UTC ISO strings.
 */
import type { SemanticQuery } from '@tessera/schemas';
import type { Comparison } from './options';

export interface PeriodRange {
  from: string;
  to: string;
}

/** Name of the companion query the renderer runs for the comparison period. */
export const COMPARISON_QUERY = 'previous';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function parse(value: string): Date | null {
  const d = ISO_DATE.test(value) ? new Date(`${value}T00:00:00Z`) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Back in the shape of `like`: a plain date when it was one, otherwise a UTC timestamp. */
function format(d: Date, like: string): string {
  return ISO_DATE.test(like) ? d.toISOString().slice(0, 10) : d.toISOString();
}

/** The same instant `years` calendar years away; 29 February becomes 28 February. */
function shiftYears(d: Date, years: number): Date {
  const year = d.getUTCFullYear() + years;
  const month = d.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(d.getUTCDate(), lastDay),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
}

/** The period the current one is compared with; null when the range cannot be read. */
export function comparisonPeriod(current: PeriodRange, comparison: Comparison): PeriodRange | null {
  const from = parse(current.from);
  const to = parse(current.to);
  if (!from || !to || from.getTime() >= to.getTime()) return null;
  if (comparison === 'previous_period') {
    const length = to.getTime() - from.getTime();
    return { from: format(new Date(from.getTime() - length), current.from), to: current.from };
  }
  return {
    from: format(shiftYears(from, -1), current.from),
    to: format(shiftYears(to, -1), current.to),
  };
}

export interface VarianceQueries {
  /** The query for the current period: the widget's query unchanged. */
  current: SemanticQuery;
  /** The same query over the comparison period; null when the query has no time range. */
  previous: SemanticQuery | null;
  periods: { current: PeriodRange; previous: PeriodRange } | null;
}

/** The current-period and comparison-period queries of a variance card. */
export function varianceQueries(
  query: SemanticQuery,
  options: { comparison: Comparison },
): VarianceQueries {
  const time = query.time;
  const previousRange = time ? comparisonPeriod(time, options.comparison) : null;
  if (!time || !previousRange) return { current: query, previous: null, periods: null };
  return {
    current: query,
    previous: { ...query, time: { ...time, ...previousRange } },
    periods: { current: { from: time.from, to: time.to }, previous: previousRange },
  };
}

/** The widget type's `companionQueries`: the comparison period under {@link COMPARISON_QUERY}. */
export function varianceCompanionQueries(
  query: SemanticQuery,
  options: { comparison: Comparison },
): Readonly<Record<string, SemanticQuery>> {
  const { previous } = varianceQueries(query, options);
  return previous ? { [COMPARISON_QUERY]: previous } : {};
}

/** A half-open range for people: `1 Nov 2026 – 30 Nov 2026` (the end day included). */
export function describePeriod(range: PeriodRange, locale = 'en-GB'): string {
  const from = parse(range.from);
  const to = parse(range.to);
  if (!from || !to) return `${range.from} – ${range.to}`;
  const last = ISO_DATE.test(range.to) ? new Date(to.getTime() - DAY_MS) : to;
  const day = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const first = day.format(from);
  const end = day.format(last);
  return first === end ? first : `${first} – ${end}`;
}
