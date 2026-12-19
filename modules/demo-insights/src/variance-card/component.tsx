import type { CSSProperties } from 'react';
import {
  formatValue,
  WidgetFrame,
  type ColumnMeta,
  type WidgetData,
  type WidgetProps,
} from '@tessera/widgets';
import { computeVariance, varianceWarnings, type VarianceLine } from './compute';
import type { Comparison, VarianceCardOptions } from './options';
import { COMPARISON_QUERY, describePeriod, varianceQueries } from './periods';

const COMPARISON_NAMES: Readonly<Record<Comparison, string>> = {
  previous_period: 'Previous period',
  same_period_last_year: 'Same period last year',
};

const ARROWS = { up: '▲', down: '▼', unchanged: '■', unknown: '' } as const;

const mutedStyle: CSSProperties = { fontSize: 12, color: 'var(--tessera-text-muted, #a6a6a6)' };

function percentText(ratio: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  }).format(ratio);
}

/** The cell's row for the formatter: a split money column reads its currency from the row. */
function rowFor(column: ColumnMeta, currency: string | undefined): Record<string, unknown> {
  return column.currencyColumn && currency ? { [column.currencyColumn]: currency } : {};
}

/** The metric column with the card's own format, when it sets one. */
function withFormat(column: ColumnMeta, format: VarianceCardOptions['format']): ColumnMeta {
  if (!format) return column;
  const own: NonNullable<ColumnMeta['format']> = { kind: format.kind };
  if (format.currency !== undefined) own.currency = format.currency;
  if (format.decimals !== undefined) own.decimals = format.decimals;
  return { ...column, format: own };
}

interface LineTexts {
  current: string;
  previous: string;
  change: string;
  label: string;
}

function lineTexts(
  line: VarianceLine,
  column: ColumnMeta,
  previousLabel: string,
  previousMissing: string,
  locale: string,
): LineTexts {
  const row = rowFor(column, line.currency);
  const format = (value: string | null) => formatValue(value, column, { locale }, row);
  const current = format(line.current);
  const previous = line.previous === null ? previousMissing : format(line.previous);
  if (line.change === null) {
    const change = line.note === 'no_current' ? 'No value for this period' : 'No comparison';
    return { current, previous, change, label: `${change} (${previousLabel}: ${previous})` };
  }
  if (line.direction === 'unchanged') {
    return { current, previous, change: 'No change', label: `No change on ${previousLabel}` };
  }
  const amount = `${line.direction === 'up' ? '+' : ''}${format(line.change)}`;
  const percent = line.ratio === null ? 'previous value was zero' : percentText(line.ratio, locale);
  const word = line.direction === 'up' ? 'Up' : 'Down';
  return {
    current,
    previous,
    change: `${ARROWS[line.direction]} ${amount} (${percent})`,
    label: `${word} ${amount} (${percent}) on ${previousLabel.toLowerCase()}`,
  };
}

/**
 * The variance card (Spec 06, R6.7): the metric over the page's period, the change against the
 * comparison period in the metric's format and currency, and the comparison value. The renderer
 * runs the widget's query for the current period and the companion query `previous` for the
 * comparison; a money metric split by currency shows one line per currency.
 */
export function VarianceCard({
  options,
  data,
  loading,
  error,
  query,
  companions,
}: WidgetProps<VarianceCardOptions>) {
  const locale = 'en-GB';
  const comparison = companions?.[COMPARISON_QUERY];
  const queries = query ? varianceQueries(query, options) : null;
  const previousLabel = options.previousLabel ?? COMPARISON_NAMES[options.comparison];
  const currentLabel =
    options.currentLabel ??
    (queries?.periods ? describePeriod(queries.periods.current, locale) : 'Current period');

  const grainError = query?.time?.grain
    ? 'A variance card compares two totals; remove the time grain from its query.'
    : null;
  const variance =
    data && !grainError ? computeVariance(data, comparison?.data ?? null, options.metric) : null;
  const metricError = variance && 'error' in variance ? variance.error : null;

  const previousMissing = !queries?.previous
    ? 'set a period to compare with'
    : comparison?.error
      ? `could not be loaded: ${comparison.error}`
      : comparison?.loading
        ? 'loading…'
        : 'no value';

  const frameData: WidgetData | null = data
    ? {
        ...data,
        warnings: varianceWarnings(data, comparison?.data ?? null, {
          current: currentLabel,
          previous: previousLabel,
        }),
      }
    : null;
  const column =
    variance && !('error' in variance) ? withFormat(variance.column, options.format) : undefined;
  const lines = variance && !('error' in variance) ? variance.lines : [];
  const several = lines.length > 1;

  return (
    <WidgetFrame
      title={options.title}
      loading={loading}
      error={error ?? grainError ?? metricError}
      data={frameData}
      renderWhenEmpty
    >
      <div
        className="tessera-variance"
        aria-busy={comparison?.loading || undefined}
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 8,
        }}
      >
        {column
          ? lines.map((line) => {
              const texts = lineTexts(line, column, previousLabel, previousMissing, locale);
              return (
                <div
                  key={line.currency ?? ''}
                  className="tessera-variance__line"
                  data-currency={line.currency}
                  data-direction={line.direction}
                >
                  <div
                    className="tessera-variance__current"
                    style={{
                      fontSize: several ? 22 : 30,
                      fontWeight: 700,
                      lineHeight: several ? '28px' : '38px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {texts.current}
                  </div>
                  <div
                    className="tessera-variance__change"
                    aria-label={texts.label}
                    title={
                      line.note === 'zero_previous' ? 'The comparison period is zero' : undefined
                    }
                    style={{ fontSize: 14, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
                  >
                    {texts.change}
                  </div>
                  <div className="tessera-variance__previous" style={mutedStyle}>
                    {previousLabel}: {texts.previous}
                  </div>
                </div>
              );
            })
          : null}
        {!data && !loading ? (
          <div className="tessera-variance__empty" style={mutedStyle}>
            No data for the current filters
          </div>
        ) : null}
        <div className="tessera-variance__periods" style={mutedStyle}>
          {queries?.periods
            ? `${currentLabel} compared with ${describePeriod(queries.periods.previous, locale)}`
            : currentLabel}
        </div>
      </div>
    </WidgetFrame>
  );
}
