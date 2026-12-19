// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CHART_COLOURS,
  CORE_WIDGET_TYPES,
  FilterBar,
  KpiCard,
  Table,
  WidgetGallery,
  filterBarOptionsSchema,
  presetRange,
  seriesColour,
  type FilterValue,
} from '../src/index';

beforeAll(() => {
  // Recharts' ResponsiveContainer observes its box; jsdom has no ResizeObserver.
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  }
});

afterEach(cleanup);

describe('every core widget renders every example', () => {
  for (const type of CORE_WIDGET_TYPES) {
    for (const example of type.examples) {
      it(`${type.key}: ${example.name}`, () => {
        const Component = type.component;
        const { container } = render(
          <div style={{ width: 400, height: 300 }}>
            <Component
              options={type.optionsSchema.parse(example.options)}
              data={example.data}
              loading={example.loading ?? false}
              error={example.error ?? null}
              query={example.query}
            />
          </div>,
        );
        expect(container.querySelector('.tessera-widget')).not.toBeNull();
        if (example.error) expect(screen.getByRole('alert').textContent).toBe(example.error);
        if (example.loading)
          expect(container.querySelector('.tessera-widget__loading')).not.toBeNull();
      });
    }
  }
});

describe('KpiCard', () => {
  it('formats the chosen metric from the column metadata', () => {
    render(
      <KpiCard
        options={{ title: 'Total', metric: 'total_amount' }}
        data={{
          columns: [{ key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' }],
          rows: [{ total_amount: '1234.5' }],
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByText('£1,234.50')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Total' })).toBeTruthy();
  });

  it('reports a metric the result does not carry', () => {
    render(
      <KpiCard
        options={{ metric: 'missing' }}
        data={{
          columns: [{ key: 'other', kind: 'metric', type: 'integer' }],
          rows: [{ other: 1 }],
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('metric "missing" is not in the result');
  });
});

describe('Table', () => {
  it('pages rows and formats cells', () => {
    render(
      <Table
        options={{ pageSize: 2, dense: false }}
        data={{
          columns: [
            { key: 'activity.region', kind: 'dimension', type: 'category' },
            { key: 'total_amount', kind: 'metric', type: 'money', currency: 'EUR' },
          ],
          rows: [
            { 'activity.region': 'North', total_amount: '10' },
            { 'activity.region': 'South', total_amount: '20' },
            { 'activity.region': 'East', total_amount: '30' },
          ],
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByRole('columnheader', { name: 'Region' })).toBeTruthy();
    expect(screen.getByText('€10.00')).toBeTruthy();
    expect(screen.queryByText('€30.00')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('€30.00')).toBeTruthy();
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
  });
});

describe('FilterBar', () => {
  const options = filterBarOptionsSchema.parse({
    filters: [
      {
        type: 'select',
        dimension: 'activity.category',
        label: 'Category',
        values: ['Alpha', 'Beta'],
      },
      { type: 'date_range', dimension: 'activity.occurred_at', label: 'Period' },
    ],
  });

  it('emits in and date_range filter values and clears them', () => {
    const onFilterChange = vi.fn<(filters: FilterValue[]) => void>();
    render(
      <FilterBar
        options={options}
        data={null}
        loading={false}
        error={null}
        onFilterChange={onFilterChange}
      />,
    );

    const select = screen.getByLabelText('Category');
    fireEvent.change(select, { target: { value: 'Beta' } });
    expect(onFilterChange).toHaveBeenLastCalledWith([
      { dimension: 'activity.category', type: 'in', value: ['Beta'] },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Year to date' }));
    const expected = presetRange('year_to_date');
    expect(onFilterChange).toHaveBeenLastCalledWith([
      { dimension: 'activity.category', type: 'in', value: ['Beta'] },
      { dimension: 'activity.occurred_at', type: 'date_range', value: expected },
    ]);
    expect(screen.getByRole('button', { name: 'Year to date' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onFilterChange).toHaveBeenLastCalledWith([]);
  });

  it('reports a default preset once on mount', () => {
    const onFilterChange = vi.fn<(filters: FilterValue[]) => void>();
    render(
      <FilterBar
        options={filterBarOptionsSchema.parse({
          filters: [
            {
              type: 'date_range',
              dimension: 'activity.occurred_at',
              label: 'Period',
              defaultPreset: 'this_month',
            },
          ],
        })}
        data={null}
        loading={false}
        error={null}
        onFilterChange={onFilterChange}
      />,
    );
    expect(onFilterChange).toHaveBeenCalledTimes(1);
    expect(onFilterChange).toHaveBeenCalledWith([
      { dimension: 'activity.occurred_at', type: 'date_range', value: presetRange('this_month') },
    ]);
  });

  it('emits a date range only once both bounds are typed', () => {
    const onFilterChange = vi.fn<(filters: FilterValue[]) => void>();
    render(
      <FilterBar
        options={options}
        data={null}
        loading={false}
        error={null}
        onFilterChange={onFilterChange}
      />,
    );
    const period = screen.getByRole('group', { name: 'Period' });
    fireEvent.change(within(period).getByLabelText('From'), { target: { value: '2026-01-01' } });
    expect(onFilterChange).toHaveBeenLastCalledWith([]);
    fireEvent.change(within(period).getByLabelText('To'), { target: { value: '2026-01-31' } });
    expect(onFilterChange).toHaveBeenLastCalledWith([
      {
        dimension: 'activity.occurred_at',
        type: 'date_range',
        value: { from: '2026-01-01', to: '2026-01-31' },
      },
    ]);
  });

  it('starts from the filter values the page passes in', () => {
    const onFilterChange = vi.fn<(filters: FilterValue[]) => void>();
    render(
      <FilterBar
        options={options}
        data={null}
        loading={false}
        error={null}
        filters={[
          { dimension: 'activity.category', type: 'in', value: ['Alpha'] },
          {
            dimension: 'activity.occurred_at',
            type: 'date_range',
            value: { from: '2026-02-01', to: '2026-02-28' },
          },
        ]}
        onFilterChange={onFilterChange}
      />,
    );
    const selected = within(screen.getByLabelText('Category'))
      .getAllByRole('option')
      .filter((o) => (o as HTMLOptionElement).selected)
      .map((o) => o.textContent);
    expect(selected).toEqual(['Alpha']);
    const period = screen.getByRole('group', { name: 'Period' });
    expect(within(period).getByLabelText('From')).toHaveProperty('value', '2026-02-01');
    expect(within(period).getByLabelText('To')).toHaveProperty('value', '2026-02-28');
    // No default preset applied, so nothing is reported on mount.
    expect(onFilterChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onFilterChange).toHaveBeenLastCalledWith([]);
  });

  it('takes select choices from the data when none are configured', () => {
    render(
      <FilterBar
        options={filterBarOptionsSchema.parse({
          filters: [
            { type: 'select', dimension: 'activity.region', label: 'Region', multiple: false },
          ],
        })}
        data={{
          columns: [{ key: 'activity.region', kind: 'dimension', type: 'category' }],
          rows: [
            { 'activity.region': 'West' },
            { 'activity.region': 'East' },
            { 'activity.region': 'West' },
          ],
        }}
        loading={false}
        error={null}
      />,
    );
    const names = within(screen.getByLabelText('Region'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names).toEqual(['All', 'East', 'West']);
  });
});

describe('presetRange', () => {
  const now = new Date('2026-12-18T10:00:00Z');
  it('computes the three presets in UTC', () => {
    expect(presetRange('this_month', now)).toEqual({ from: '2026-12-01', to: '2026-12-18' });
    expect(presetRange('last_30_days', now)).toEqual({ from: '2026-11-19', to: '2026-12-18' });
    expect(presetRange('year_to_date', now)).toEqual({ from: '2026-01-01', to: '2026-12-18' });
  });
});

describe('WidgetGallery', () => {
  it('renders a section per widget type with every example captioned', () => {
    render(<WidgetGallery />);
    for (const type of CORE_WIDGET_TYPES) {
      const section = screen.getByRole('region', { name: type.name });
      for (const example of type.examples) {
        expect(within(section).getByText(example.name, { selector: 'figcaption' })).toBeTruthy();
      }
    }
  });
});

describe('chart series colours', () => {
  it('reads the --tessera-series-* tokens with the dark values as fallbacks, in order', () => {
    expect(CHART_COLOURS).toHaveLength(8);
    CHART_COLOURS.forEach((colour, i) => {
      expect(colour).toMatch(new RegExp(`^var\\(--tessera-series-${i + 1}, #[0-9a-f]{6}\\)$`));
    });
    expect(seriesColour(0)).toBe('var(--tessera-series-1, #f5b544)');
    expect(seriesColour(9)).toBe(seriesColour(1));
  });
});
