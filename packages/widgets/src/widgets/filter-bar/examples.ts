import type { FilterBarOptions } from '../../schemas/options';
import type { WidgetExample } from '../../types';

export const filterBarExamples: readonly WidgetExample<FilterBarOptions>[] = [
  {
    name: 'Category and date range',
    options: {
      filters: [
        {
          type: 'select',
          dimension: 'activity.category',
          label: 'Category',
          values: ['Alpha', 'Beta', 'Gamma'],
          multiple: true,
        },
        {
          type: 'date_range',
          dimension: 'activity.occurred_at',
          label: 'Period',
          presets: ['this_month', 'last_30_days', 'year_to_date'],
          defaultPreset: 'last_30_days',
        },
      ],
    },
    data: null,
  },
  {
    name: 'Choices from data, single select',
    options: {
      filters: [{ type: 'select', dimension: 'activity.region', label: 'Region', multiple: false }],
    },
    data: {
      columns: [{ key: 'activity.region', kind: 'dimension', type: 'category' }],
      rows: [
        { 'activity.region': 'West' },
        { 'activity.region': 'North' },
        { 'activity.region': 'North' },
        { 'activity.region': 'East' },
      ],
    },
  },
  {
    name: 'Presets only',
    options: {
      filters: [
        {
          type: 'date_range',
          dimension: 'activity.occurred_at',
          label: 'Period',
          presets: ['this_month', 'year_to_date'],
        },
      ],
    },
    data: null,
  },
];
