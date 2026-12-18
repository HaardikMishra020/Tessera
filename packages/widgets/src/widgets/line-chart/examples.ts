import type { LineChartOptions } from '../../schemas/options';
import type { ColumnMeta, WidgetExample } from '../../types';

const time: ColumnMeta = { key: 'time', kind: 'time', type: 'timestamp' };
const amount: ColumnMeta = { key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' };
const count: ColumnMeta = { key: 'activity_count', kind: 'metric', type: 'integer' };

const months = Array.from({ length: 12 }, (_, i) => ({
  time: `2026-${String(i + 1).padStart(2, '0')}-01T00:00:00.000Z`,
  total_amount: String(20000 + Math.round(8000 * Math.sin(i / 2)) + i * 900),
  activity_count: String(150 + Math.round(40 * Math.cos(i / 3)) + i * 6),
}));

const monthlyQuery = {
  metrics: ['total_amount', 'activity_count'],
  dimensions: [],
  filters: [],
  time: { from: '2026-01-01', to: '2026-12-31', grain: 'month' as const },
};

export const lineChartExamples: readonly WidgetExample<LineChartOptions>[] = [
  {
    name: 'Monthly amount',
    options: { title: 'Amount by month', showLegend: true, showDots: true, curve: 'monotone' },
    query: monthlyQuery,
    data: { columns: [time, amount], rows: months },
  },
  {
    name: 'Two metrics, linear, no dots',
    options: { title: 'Amount and count', showLegend: true, showDots: false, curve: 'linear' },
    query: monthlyQuery,
    data: { columns: [time, amount, count], rows: months },
  },
  {
    name: 'Daily with a gap',
    options: { showLegend: false, showDots: true, curve: 'linear' },
    query: {
      metrics: ['activity_count'],
      dimensions: [],
      filters: [],
      time: { from: '2026-12-01', to: '2026-12-07', grain: 'day' },
    },
    data: {
      columns: [time, count],
      rows: [1, 2, 3, 5, 6, 7].map((day) => ({
        time: `2026-12-0${day}T00:00:00.000Z`,
        activity_count: String(10 + day * 3),
      })),
    },
  },
  {
    name: 'Loading',
    options: { title: 'Amount by month', showLegend: true, showDots: false, curve: 'monotone' },
    data: null,
    loading: true,
  },
];
