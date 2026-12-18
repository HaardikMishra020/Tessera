import type { ColumnMeta, WidgetData, WidgetExample, WidgetResult } from '@tessera/widgets';
import type { VarianceCardOptions } from './options';
import { COMPARISON_QUERY } from './periods';

/** Fixture results for the gallery and the tests: the demo's total amount, in pounds. */
export const totalAmountColumn: ColumnMeta = {
  key: 'total_amount',
  kind: 'metric',
  type: 'money',
  format: { kind: 'money', currency: 'GBP' },
  currency: 'GBP',
};

const currencyColumn: ColumnMeta = {
  key: 'currency',
  kind: 'dimension',
  type: 'category',
  role: 'currency',
};

const splitAmountColumn: ColumnMeta = {
  key: 'total_amount',
  kind: 'metric',
  type: 'money',
  format: { kind: 'money' },
  currencyColumn: 'currency',
};

export function totalResult(value: string | null, extra: Partial<WidgetData> = {}): WidgetData {
  return { columns: [totalAmountColumn], rows: [{ total_amount: value }], ...extra };
}

export function splitResult(values: Readonly<Record<string, string>>): WidgetData {
  return {
    columns: [currencyColumn, splitAmountColumn],
    rows: Object.entries(values).map(([currency, total_amount]) => ({ currency, total_amount })),
  };
}

export function comparisonOf(data: WidgetData | null): Record<string, WidgetResult> {
  return { [COMPARISON_QUERY]: { data, loading: false, error: null } };
}

export const exampleQuery = {
  metrics: ['total_amount'],
  dimensions: [],
  filters: [],
  time: { field: 'transaction.occurred_at', from: '2026-11-01', to: '2026-12-01' },
};

const options: VarianceCardOptions = { title: 'Total amount', comparison: 'previous_period' };

export const varianceCardExamples: readonly WidgetExample<VarianceCardOptions>[] = [
  {
    name: 'Increase on the previous period',
    options,
    query: exampleQuery,
    data: totalResult('1250.00'),
    companions: comparisonOf(totalResult('1000.00')),
  },
  {
    name: 'Decrease on the same period last year',
    options: { ...options, comparison: 'same_period_last_year' },
    query: exampleQuery,
    data: totalResult('900.00'),
    companions: comparisonOf(totalResult('1200.00')),
  },
  {
    name: 'Previous period without records',
    options,
    query: exampleQuery,
    data: totalResult('480.00'),
    companions: comparisonOf(totalResult(null)),
  },
  {
    name: 'Split by currency',
    options,
    query: exampleQuery,
    data: splitResult({ EUR: '300.00', GBP: '1250.00' }),
    companions: comparisonOf(splitResult({ EUR: '250.00', GBP: '1300.00' })),
  },
];
