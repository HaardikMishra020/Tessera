import type { BarChartOptions } from '../../schemas/options';
import type { ColumnMeta, WidgetExample } from '../../types';

const CATEGORIES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];

const category: ColumnMeta = { key: 'activity.category', kind: 'dimension', type: 'category' };
const amount: ColumnMeta = { key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' };
const count: ColumnMeta = { key: 'activity_count', kind: 'metric', type: 'integer' };

/** A money result split by currency (R2.22): one row per category and currency. */
const currency: ColumnMeta = {
  key: 'currency',
  kind: 'dimension',
  type: 'category',
  role: 'currency',
};
const splitAmount: ColumnMeta = {
  key: 'total_amount',
  kind: 'metric',
  type: 'money',
  currencyColumn: 'currency',
};
const splitRows = CATEGORIES.slice(0, 3).flatMap((name, i) => [
  { 'activity.category': name, currency: 'GBP', total_amount: String(30000 - i * 5000) },
  { 'activity.category': name, currency: 'EUR', total_amount: String(9000 - i * 2000) },
]);

const rows = CATEGORIES.map((name, i) => ({
  'activity.category': name,
  total_amount: String(48000 - i * 6500),
  activity_count: String(310 - i * 42),
}));

export const barChartExamples: readonly WidgetExample<BarChartOptions>[] = [
  {
    name: 'Amount by category',
    options: {
      title: 'Amount by category',
      orientation: 'vertical',
      stacked: false,
      showLegend: true,
    },
    data: { columns: [category, amount], rows },
  },
  {
    name: 'Two metrics, horizontal',
    options: {
      title: 'Amount and count',
      orientation: 'horizontal',
      stacked: false,
      showLegend: true,
    },
    data: { columns: [category, amount, count], rows },
  },
  {
    name: 'Split by currency',
    options: {
      title: 'Amount by category and currency',
      orientation: 'vertical',
      stacked: false,
      showLegend: true,
    },
    data: { columns: [category, currency, splitAmount], rows: splitRows },
  },
  {
    name: 'Stacked without legend',
    options: { orientation: 'vertical', stacked: true, showLegend: false },
    data: { columns: [category, amount, count], rows },
  },
  {
    name: 'Empty',
    options: {
      title: 'Amount by category',
      orientation: 'vertical',
      stacked: false,
      showLegend: true,
    },
    data: { columns: [category, amount], rows: [] },
  },
];
