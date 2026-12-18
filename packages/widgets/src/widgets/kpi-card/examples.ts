import type { KpiCardOptions } from '../../schemas/options';
import type { WidgetExample } from '../../types';

export const kpiCardExamples: readonly WidgetExample<KpiCardOptions>[] = [
  {
    name: 'Money total',
    options: { title: 'Total amount', caption: 'Year to date' },
    data: {
      columns: [{ key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' }],
      rows: [{ total_amount: '1284500.50' }],
    },
  },
  {
    name: 'Split by currency',
    options: { title: 'Total amount', caption: 'No rate table: one total per currency' },
    data: {
      columns: [
        { key: 'currency', kind: 'dimension', type: 'category', role: 'currency' },
        { key: 'total_amount', kind: 'metric', type: 'money', currencyColumn: 'currency' },
      ],
      rows: [
        { currency: 'GBP', total_amount: '1102300.10' },
        { currency: 'EUR', total_amount: '182200.40' },
      ],
    },
  },
  {
    name: 'Converted, with a missing rate',
    options: { title: 'Total amount', caption: 'In the reporting currency' },
    data: {
      columns: [{ key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' }],
      rows: [{ total_amount: '1258400.75' }],
      warnings: [
        {
          code: 'fx_rate_missing',
          currency: 'USD',
          missingFrom: '2026-01-05',
          message:
            'No USD rate on or before 2026-01-05: those amounts are left out of the converted total.',
        },
      ],
    },
  },
  {
    name: 'Count',
    options: { title: 'Activities', metric: 'activity_count' },
    data: {
      columns: [
        { key: 'total_amount', kind: 'metric', type: 'money', currency: 'EUR' },
        { key: 'activity_count', kind: 'metric', type: 'integer' },
      ],
      rows: [{ total_amount: '99.00', activity_count: '4821' }],
    },
  },
  {
    name: 'Percent',
    options: { title: 'Share of category A' },
    data: {
      columns: [
        {
          key: 'share',
          kind: 'metric',
          type: 'decimal',
          format: { kind: 'percent', decimals: 1 },
        },
      ],
      rows: [{ share: '0.2534' }],
    },
  },
  { name: 'Loading', options: { title: 'Total amount' }, data: null, loading: true },
  {
    name: 'Empty',
    options: { title: 'Total amount' },
    data: { columns: [{ key: 'total_amount', kind: 'metric', type: 'money' }], rows: [] },
  },
];
