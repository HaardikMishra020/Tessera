import type { PageInput } from '@tessera/schemas';

/**
 * The default Viewer page (R1.31). Seeded as a draft when a tenant enables the module; a tenant
 * admin replaces the placeholder metric and dimension keys with their own before publishing.
 * The metric and dimension keys below are placeholders that match nothing until edited:
 * `primary_metric`, `record_count` and `transaction.category` name the archetype field a
 * tenant most often groups by.
 */
export const defaultViewerPage: PageInput = {
  kind: 'page',
  key: 'overview',
  title: 'Overview',
  permission: 'pages.view',
  filters: [
    { dimension: 'transaction.category', type: 'in', label: 'Category' },
    { dimension: 'transaction.occurred_at', type: 'date_range', label: 'Period' },
  ],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'filter_bar',
      x: 0,
      y: 0,
      w: 12,
      h: 2,
      options: {
        filters: [
          { type: 'select', dimension: 'transaction.category', label: 'Category' },
          {
            type: 'date_range',
            dimension: 'transaction.occurred_at',
            label: 'Period',
            defaultPreset: 'year_to_date',
          },
        ],
      },
    },
    {
      type: 'kpi_card',
      x: 0,
      y: 2,
      w: 4,
      h: 3,
      query: { metrics: ['primary_metric'], dimensions: [] },
      options: { title: 'Total', caption: 'Selected period' },
    },
    {
      type: 'kpi_card',
      x: 4,
      y: 2,
      w: 4,
      h: 3,
      query: { metrics: ['record_count'], dimensions: [] },
      options: { title: 'Records', caption: 'Selected period' },
    },
    {
      type: 'bar_chart',
      x: 8,
      y: 2,
      w: 4,
      h: 6,
      query: {
        metrics: ['primary_metric'],
        dimensions: ['transaction.category'],
        orderBy: [{ ref: 'primary_metric', dir: 'desc' }],
        limit: 10,
      },
      options: { title: 'By category', orientation: 'horizontal' },
    },
    {
      type: 'table',
      x: 0,
      y: 5,
      w: 8,
      h: 8,
      query: {
        metrics: ['primary_metric', 'record_count'],
        dimensions: ['transaction.counterparty'],
        orderBy: [{ ref: 'primary_metric', dir: 'desc' }],
        limit: 100,
      },
      options: { title: 'By counterparty', pageSize: 25 },
    },
  ],
};
