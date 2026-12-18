import type { Menu, PageInput } from '@tessera/schemas';

/**
 * The `variance` page (Spec 06, R6.7), seeded as a draft when a tenant enables the module. It is
 * written for the demo tenant's semantic layer (packages/db/src/demo): the metrics
 * `total_amount` and `record_count` and the dimensions `transaction.occurred_at`,
 * `transaction.category` and `transaction.counterparty`. The page's date range (last 30 days by
 * default) is the current period of every card; each widget's own range applies when the page
 * filter is cleared.
 */
const DEFAULT_PERIOD = { from: '2026-11-01', to: '2026-12-01' } as const;
const TIME_FIELD = 'transaction.occurred_at';

export const variancePage: PageInput = {
  kind: 'page',
  key: 'variance',
  title: 'Variance',
  description:
    'Total amount and records over the chosen period against the previous period and the same period last year.',
  permission: 'pages.view',
  filters: [
    { dimension: TIME_FIELD, type: 'date_range', label: 'Period', default: 'last_30_days' },
    { dimension: 'transaction.category', type: 'in', label: 'Category' },
  ],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'variance_card',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      query: { metrics: ['total_amount'], time: { field: TIME_FIELD, ...DEFAULT_PERIOD } },
      options: { title: 'Total amount', metric: 'total_amount', comparison: 'previous_period' },
    },
    {
      type: 'variance_card',
      x: 4,
      y: 0,
      w: 4,
      h: 3,
      query: { metrics: ['total_amount'], time: { field: TIME_FIELD, ...DEFAULT_PERIOD } },
      options: {
        title: 'Total amount against last year',
        metric: 'total_amount',
        comparison: 'same_period_last_year',
      },
    },
    {
      type: 'variance_card',
      x: 8,
      y: 0,
      w: 4,
      h: 3,
      query: { metrics: ['record_count'], time: { field: TIME_FIELD, ...DEFAULT_PERIOD } },
      options: { title: 'Records', metric: 'record_count', comparison: 'previous_period' },
    },
    {
      type: 'bar_chart',
      x: 0,
      y: 3,
      w: 6,
      h: 6,
      query: {
        metrics: ['total_amount'],
        dimensions: ['transaction.category'],
        time: { field: TIME_FIELD, ...DEFAULT_PERIOD },
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
        limit: 10,
      },
      options: { title: 'Total amount by category', orientation: 'horizontal' },
    },
    {
      type: 'table',
      x: 6,
      y: 3,
      w: 6,
      h: 6,
      query: {
        metrics: ['total_amount', 'record_count'],
        dimensions: ['transaction.counterparty'],
        time: { field: TIME_FIELD, ...DEFAULT_PERIOD },
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
        limit: 50,
      },
      options: { title: 'By counterparty', pageSize: 10 },
    },
  ],
};

/**
 * The module's menu: one entry for the variance page. It is its own menu document (key
 * `demo_insights`) because seeding never overwrites a tenant's existing `main` menu.
 */
export const insightsMenu: Menu = {
  kind: 'menu',
  key: 'demo_insights',
  items: [{ label: 'Variance', pageKey: 'variance', permission: 'pages.view' }],
};
