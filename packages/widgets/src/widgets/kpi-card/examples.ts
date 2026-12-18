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
