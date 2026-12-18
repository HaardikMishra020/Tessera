import type { TableOptions } from '../../schemas/options';
import type { WidgetExample } from '../../types';

const REGIONS = ['North', 'South', 'East', 'West', 'Central'];

export const tableExamples: readonly WidgetExample<TableOptions>[] = [
  {
    name: 'Amount and count by region',
    options: { title: 'Activity by region', pageSize: 50, dense: false },
    data: {
      columns: [
        { key: 'activity.region', kind: 'dimension', type: 'category' },
        { key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' },
        { key: 'activity_count', kind: 'metric', type: 'integer' },
        { key: 'average_quantity', kind: 'metric', type: 'quantity', unit: 'kg' },
      ],
      rows: REGIONS.map((region, i) => ({
        'activity.region': region,
        total_amount: String(125000 - i * 17250.25),
        activity_count: String(420 - i * 37),
        average_quantity: String(12.5 + i),
      })),
    },
  },
  {
    name: 'Picked and relabelled columns, paged',
    options: {
      title: 'Parties',
      pageSize: 3,
      dense: true,
      columns: [
        { key: 'party.name', label: 'Party' },
        { key: 'total_amount', label: 'Amount', align: 'end' },
      ],
    },
    data: {
      columns: [
        { key: 'party.name', kind: 'dimension', type: 'text' },
        { key: 'party.party_type', kind: 'dimension', type: 'category' },
        { key: 'total_amount', kind: 'metric', type: 'money', currency: 'EUR' },
      ],
      rows: Array.from({ length: 7 }, (_, i) => ({
        'party.name': `Party ${String.fromCharCode(65 + i)}`,
        'party.party_type': i % 2 ? 'person' : 'organisation',
        total_amount: String(1000 * (7 - i)),
      })),
    },
  },
  {
    name: 'Time series rows',
    options: { pageSize: 50, dense: false },
    query: {
      metrics: ['activity_count'],
      dimensions: [],
      filters: [],
      time: { from: '2026-01-01', to: '2026-03-31', grain: 'month' },
    },
    data: {
      columns: [
        { key: 'time', kind: 'time', type: 'timestamp' },
        { key: 'activity_count', kind: 'metric', type: 'integer' },
      ],
      rows: [
        { time: '2026-01-01T00:00:00.000Z', activity_count: '120' },
        { time: '2026-02-01T00:00:00.000Z', activity_count: '98' },
        { time: '2026-03-01T00:00:00.000Z', activity_count: '143' },
      ],
    },
  },
  {
    name: 'Error',
    options: { title: 'Activity by region', pageSize: 50, dense: false },
    data: null,
    error: 'The query referenced a metric that no longer exists',
  },
];
