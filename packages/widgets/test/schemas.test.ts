import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CORE_WIDGET_KEYS,
  WIDGET_OPTION_SCHEMAS,
  WIDGET_QUERY_SPECS,
  checkQuery,
  validateWidgetOptions,
  type QuerySpec,
} from '../src/schemas/index';

/** One accepted and one rejected options object per widget type (T1.13 test requirement). */
const OPTION_FIXTURES: Record<
  (typeof CORE_WIDGET_KEYS)[number],
  { valid: unknown[]; invalid: unknown[] }
> = {
  kpi_card: {
    valid: [{}, { title: 'Total amount', metric: 'total_amount', caption: 'Year to date' }],
    invalid: [{ metric: 'Total Amount' }, { title: '' }, { caption: 'x'.repeat(201) }],
  },
  table: {
    valid: [
      {},
      {
        title: 'Rows',
        pageSize: 25,
        dense: true,
        columns: [{ key: 'activity.region', align: 'end' }],
      },
    ],
    invalid: [
      { pageSize: 0 },
      { pageSize: 501 },
      { columns: [] },
      { columns: [{ key: 'Bad Key' }] },
    ],
  },
  bar_chart: {
    valid: [
      {},
      { orientation: 'horizontal', stacked: true, showLegend: false, categoryKey: 'a.b' },
    ],
    invalid: [{ orientation: 'diagonal' }, { stacked: 'yes' }, { categoryKey: 'A' }],
  },
  line_chart: {
    valid: [{}, { showDots: true, curve: 'linear', showLegend: true }],
    invalid: [{ curve: 'step' }, { showDots: 1 }],
  },
  filter_bar: {
    valid: [
      { filters: [{ type: 'select', dimension: 'activity.category', label: 'Category' }] },
      {
        filters: [
          {
            type: 'date_range',
            dimension: 'activity.occurred_at',
            label: 'Period',
            defaultPreset: 'this_month',
          },
          {
            type: 'select',
            dimension: 'activity.region',
            label: 'Region',
            values: ['N'],
            multiple: false,
          },
        ],
      },
    ],
    invalid: [
      {},
      { filters: [] },
      { filters: [{ type: 'range', dimension: 'a', label: 'A' }] },
      { filters: [{ type: 'date_range', dimension: 'a', label: 'A', presets: ['last_year'] }] },
      {
        filters: [
          { type: 'select', dimension: 'a', label: 'A' },
          { type: 'select', dimension: 'a', label: 'A again' },
        ],
      },
    ],
  },
  text_block: {
    valid: [
      { text: 'Hello' },
      { heading: 'About', text: 'One\n\nTwo', align: 'center', tone: 'note' },
    ],
    invalid: [{}, { text: '' }, { text: 'x', align: 'right' }, { text: 'x', tone: 'loud' }],
  },
};

describe('@tessera/widgets/schemas stays React-free', () => {
  it('imports neither React nor Recharts nor the component side of the package', () => {
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../src/schemas');
    for (const file of readdirSync(dir)) {
      const source = readFileSync(resolve(dir, file), 'utf8');
      expect(source, file).not.toMatch(/from '(react|react-dom|recharts)(\/|')/);
      expect(source, file).not.toMatch(/from '\.\.\/(widgets|registry|gallery|core-widgets|types)/);
    }
  });
});

describe('widget options schemas', () => {
  it('cover exactly the six core widget keys', () => {
    expect(Object.keys(WIDGET_OPTION_SCHEMAS).sort()).toEqual([...CORE_WIDGET_KEYS].sort());
    expect(Object.keys(WIDGET_QUERY_SPECS).sort()).toEqual([...CORE_WIDGET_KEYS].sort());
  });

  for (const key of CORE_WIDGET_KEYS) {
    const fixtures = OPTION_FIXTURES[key];
    it(`${key}: accepts ${fixtures.valid.length} and rejects ${fixtures.invalid.length} fixtures`, () => {
      for (const options of fixtures.valid) {
        expect(validateWidgetOptions(key, options), JSON.stringify(options)).toEqual([]);
      }
      for (const options of fixtures.invalid) {
        expect(validateWidgetOptions(key, options).length, JSON.stringify(options)).toBeGreaterThan(
          0,
        );
      }
    });
  }

  it('reports an unknown type as an issue on `type`', () => {
    expect(validateWidgetOptions('pie_chart', {})).toEqual([
      { path: 'type', message: 'unknown widget type "pie_chart"' },
    ]);
  });

  it('reports issue paths in dot notation and treats missing options as empty', () => {
    expect(validateWidgetOptions('table', { columns: [{ key: 'Bad' }] })).toEqual([
      { path: 'columns.0.key', message: 'must be a key or entity.field' },
    ]);
    expect(validateWidgetOptions('kpi_card', undefined)).toEqual([]);
  });

  it('applies defaults so components can rely on them', () => {
    expect(WIDGET_OPTION_SCHEMAS.table?.parse({})).toEqual({ pageSize: 50, dense: false });
    expect(WIDGET_OPTION_SCHEMAS.bar_chart?.parse({})).toMatchObject({
      orientation: 'vertical',
      stacked: false,
      showLegend: true,
    });
  });
});

describe('checkQuery', () => {
  const kpi = WIDGET_QUERY_SPECS.kpi_card;
  const time = { from: '2026-01-01', to: '2026-12-31', grain: 'month' as const };

  it('accepts a KPI card with one metric and no dimensions', () => {
    expect(checkQuery(kpi, { metrics: ['total_amount'] })).toEqual([]);
    expect(checkQuery(kpi, { metrics: ['total_amount'], time })).toEqual([]);
  });

  it('refuses a KPI card with three dimensions or two metrics', () => {
    const issues = checkQuery(kpi, { metrics: ['a', 'b'], dimensions: ['x', 'y', 'z'] });
    expect(issues.map((i) => i.path)).toEqual(['query.metrics', 'query.dimensions']);
    expect(issues[1]?.message).toBe('expected none dimension(s), got 3');
  });

  it('requires a query where the spec says so and refuses one where it does not', () => {
    expect(checkQuery(kpi, undefined)).toEqual([
      { path: 'query', message: 'this widget needs a query' },
    ]);
    expect(checkQuery(WIDGET_QUERY_SPECS.text_block, undefined)).toEqual([]);
    expect(checkQuery(WIDGET_QUERY_SPECS.text_block, { metrics: ['a'] })).toEqual([
      { path: 'query', message: 'this widget does not take a query' },
    ]);
  });

  it('bar chart wants exactly one dimension and at least one metric', () => {
    const bar = WIDGET_QUERY_SPECS.bar_chart;
    expect(checkQuery(bar, { metrics: ['a', 'b'], dimensions: ['x'] })).toEqual([]);
    expect(checkQuery(bar, { metrics: [], dimensions: ['x', 'y'] }).map((i) => i.path)).toEqual([
      'query.metrics',
      'query.dimensions',
    ]);
  });

  it('line chart needs a time range with a grain', () => {
    const line = WIDGET_QUERY_SPECS.line_chart;
    expect(checkQuery(line, { metrics: ['a'], time })).toEqual([]);
    expect(checkQuery(line, { metrics: ['a'] })).toEqual([
      { path: 'query.time', message: 'this widget needs a time range with a grain' },
    ]);
    expect(
      checkQuery(line, { metrics: ['a'], time: { from: time.from, to: time.to } }),
    ).toHaveLength(1);
  });

  it('filter bar may take a dimension-only query but no time range or metrics', () => {
    const bar = WIDGET_QUERY_SPECS.filter_bar;
    expect(checkQuery(bar, undefined)).toEqual([]);
    expect(checkQuery(bar, { dimensions: ['activity.region'] })).toEqual([]);
    expect(checkQuery(bar, { metrics: ['a'], dimensions: ['x'], time }).map((i) => i.path)).toEqual(
      ['query.metrics', 'query.time'],
    );
  });

  it('table accepts anything with a query', () => {
    const table = WIDGET_QUERY_SPECS.table;
    expect(checkQuery(table, { metrics: ['a', 'b'], dimensions: ['x', 'y', 'z'], time })).toEqual(
      [],
    );
    expect(checkQuery(table, { dimensions: ['x'] })).toEqual([]);
  });

  it('custom specs work for module widget types', () => {
    const spec: QuerySpec = {
      query: 'required',
      metrics: 'one_or_more',
      dimensions: 'any',
      time: 'none',
    };
    expect(checkQuery(spec, { metrics: ['a'], dimensions: ['x', 'y'] })).toEqual([]);
    expect(checkQuery(spec, { metrics: [] })).toEqual([
      { path: 'query.metrics', message: 'expected at least one metric(s), got 0' },
    ]);
  });
});
