import type { Menu, Page, SemanticQuery } from '@tessera/schemas';
import {
  WIDGET_OPTION_SCHEMAS,
  WIDGET_QUERY_SPECS,
  type CoreWidgetKey,
} from '@tessera/widgets/schemas';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SELECTION,
  addMenuEntry,
  applyPageSettings,
  buildQuery,
  checkDocument,
  defaultTimeRange,
  optionErrors,
  pageFilterDefault,
  pageFilterTypesFor,
  parseDocumentJson,
  replaceWidget,
  selectionOf,
  setOption,
  valueKindOf,
  withPageFilterDefault,
  withQuery,
  type MenuPosition,
  type QuerySelection,
  type WidgetTypeLookup,
} from './builder-document';

const lookup: WidgetTypeLookup = (type) => {
  const optionsSchema = WIDGET_OPTION_SCHEMAS[type];
  if (!optionsSchema || !(type in WIDGET_QUERY_SPECS)) return null;
  return { optionsSchema, querySpec: WIDGET_QUERY_SPECS[type as CoreWidgetKey] };
};

function selection(patch: Partial<QuerySelection>): QuerySelection {
  return { ...EMPTY_SELECTION, ...patch };
}

describe('buildQuery', () => {
  const cases: { name: string; selection: QuerySelection; expected: SemanticQuery | null }[] = [
    { name: 'an empty selection is no query', selection: EMPTY_SELECTION, expected: null },
    {
      name: 'one metric',
      selection: selection({ metrics: ['m_total'] }),
      expected: { metrics: ['m_total'], dimensions: [], filters: [] },
    },
    {
      name: 'metric by a relation dimension, sorted descending, top 5',
      selection: selection({
        metrics: ['m_count'],
        dimensions: ['other.group'],
        sort: [{ ref: 'm_count', dir: 'desc' }],
        limit: 5,
      }),
      expected: {
        metrics: ['m_count'],
        dimensions: ['other.group'],
        filters: [],
        orderBy: [{ ref: 'm_count', dir: 'desc' }],
        limit: 5,
      },
    },
    {
      name: 'time dimension with grain and range, sorted by the time column',
      selection: selection({
        metrics: ['m_total'],
        time: { field: 'root.when', grain: 'month', from: '2026-01-01', to: '2027-01-01' },
        sort: [{ ref: 'period', dir: 'asc' }],
      }),
      expected: {
        metrics: ['m_total'],
        dimensions: [],
        filters: [],
        time: { field: 'root.when', from: '2026-01-01', to: '2027-01-01', grain: 'month' },
        orderBy: [{ ref: 'period', dir: 'asc' }],
      },
    },
    {
      name: 'default time field without a grain',
      selection: selection({
        metrics: ['m_total'],
        time: { field: null, grain: null, from: '2026-01-01', to: '2026-02-01' },
      }),
      expected: {
        metrics: ['m_total'],
        dimensions: [],
        filters: [],
        time: { from: '2026-01-01', to: '2026-02-01' },
      },
    },
    {
      name: 'filters typed by their value kind',
      selection: selection({
        metrics: ['m_total'],
        filters: [
          { ref: 'root.group', op: 'in', kind: 'text', values: [' a ', '', 'b'] },
          { ref: 'root.size', op: 'between', kind: 'number', values: ['1', '10.5'] },
          { ref: 'root.flag', op: 'eq', kind: 'boolean', values: ['true'] },
          { ref: 'root.when', op: 'between', kind: 'date', values: ['2026-01-01', '2026-03-31'] },
        ],
      }),
      expected: {
        metrics: ['m_total'],
        dimensions: [],
        filters: [
          { ref: 'root.group', op: 'in', value: ['a', 'b'] },
          { ref: 'root.size', op: 'between', value: [1, 10.5] },
          { ref: 'root.flag', op: 'eq', value: true },
          { ref: 'root.when', op: 'between', value: ['2026-01-01', '2026-03-31'] },
        ],
      },
    },
    {
      name: 'filters the builder cannot edit are kept',
      selection: selection({
        dimensions: ['root.group'],
        preserved: [{ ref: 'root.size', op: 'gt', value: 3 }],
      }),
      expected: {
        metrics: [],
        dimensions: ['root.group'],
        filters: [{ ref: 'root.size', op: 'gt', value: 3 }],
      },
    },
  ];

  it.each(cases)('$name', ({ selection: s, expected }) => {
    const result = buildQuery(s, { timeColumnKey: 'period', maxLimit: 1000 });
    expect(result).toEqual({ ok: true, query: expected });
  });

  const refused: { name: string; selection: QuerySelection; issues: [string, string][] }[] = [
    {
      name: 'filters only',
      selection: selection({
        filters: [{ ref: 'root.group', op: 'eq', kind: 'text', values: ['a'] }],
      }),
      issues: [['metrics', 'Choose at least one metric or dimension']],
    },
    {
      name: 'an incomplete filter and a bad number',
      selection: selection({
        metrics: ['m_total'],
        filters: [
          { ref: 'root.group', op: 'in', kind: 'text', values: [' '] },
          { ref: 'root.size', op: 'eq', kind: 'number', values: ['ten'] },
          { ref: '', op: 'between', kind: 'date', values: ['2026-01-01', 'soon'] },
        ],
      }),
      issues: [
        ['filters.0.value', 'Enter one or more values'],
        ['filters.1.value', 'Enter a number'],
        ['filters.2.ref', 'Choose a dimension'],
        ['filters.2.value.1', 'Enter a date (YYYY-MM-DD)'],
      ],
    },
    {
      name: 'a backwards time range',
      selection: selection({
        metrics: ['m_total'],
        time: { field: null, grain: 'day', from: '2026-02-01', to: '2026-01-01' },
      }),
      issues: [['time.to', 'The end date must be after the start date']],
    },
    {
      name: 'sorting by something not selected, and a limit past the maximum',
      selection: selection({
        metrics: ['m_total'],
        sort: [{ ref: 'period', dir: 'asc' }],
        limit: 5000,
      }),
      issues: [
        ['sort.0.ref', 'Sort by a selected metric or dimension'],
        ['limit', 'Enter a whole number from 1 to 1000'],
      ],
    },
  ];

  it.each(refused)('refuses $name', ({ selection: s, issues }) => {
    const result = buildQuery(s, { timeColumnKey: 'period', maxLimit: 1000 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => [i.path, i.message])).toEqual(issues);
  });

  it('round-trips every built query through selectionOf', () => {
    for (const { selection: s } of cases) {
      const built = buildQuery(s, { timeColumnKey: 'period' });
      if (!built.ok || built.query === null) continue;
      expect(buildQuery(selectionOf(built.query), { timeColumnKey: 'period' })).toEqual(built);
    }
  });

  it('opens a stored query with its filters, time and sort', () => {
    expect(
      selectionOf({
        metrics: ['m_total'],
        dimensions: [],
        filters: [
          { ref: 'root.group', op: 'in', value: ['a'] },
          { ref: 'root.size', op: 'lte', value: 4 },
        ],
        time: { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z', grain: 'week' },
        orderBy: [{ ref: 'm_total', dir: 'desc' }],
        limit: 10,
      }),
    ).toEqual({
      metrics: ['m_total'],
      dimensions: [],
      time: { field: null, grain: 'week', from: '2026-01-01', to: '2026-02-01' },
      filters: [{ ref: 'root.group', op: 'in', kind: 'text', values: ['a'] }],
      sort: [{ ref: 'm_total', dir: 'desc' }],
      limit: 10,
      preserved: [{ ref: 'root.size', op: 'lte', value: 4 }],
    });
    expect(selectionOf(undefined)).toEqual(EMPTY_SELECTION);
  });

  it('types values by field type and starts time ranges on whole years', () => {
    expect(
      (['timestamp', 'date', 'money', 'integer', 'boolean', 'category', 'text'] as const).map(
        valueKindOf,
      ),
    ).toEqual(['date', 'date', 'number', 'number', 'boolean', 'text', 'text']);
    expect(defaultTimeRange(new Date('2026-12-18T10:00:00Z'))).toEqual({
      from: '2025-01-01',
      to: '2027-01-01',
    });
  });
});

function page(widgets: Page['widgets'] = []): Page {
  return {
    kind: 'page',
    key: 'built_page',
    title: 'Built page',
    permission: 'pages.view',
    filters: [],
    layout: { columns: 12 },
    widgets,
  };
}

describe('document assembly', () => {
  const kpi = { type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: {} };

  it('sets and removes a widget query and options, and replaces the widget', () => {
    const query: SemanticQuery = { metrics: ['m_total'], dimensions: [], filters: [] };
    const withQ = withQuery(kpi, query);
    expect(withQ).toEqual({ ...kpi, query });
    expect(withQuery(withQ, null)).toEqual(kpi);
    expect('query' in withQuery(withQ, null)).toBe(false);
    expect(setOption({ title: 'Old', caption: 'x' }, 'title', 'New')).toEqual({
      title: 'New',
      caption: 'x',
    });
    expect(setOption({ title: 'Old' }, 'title', '  ')).toEqual({});
    expect(replaceWidget(page([kpi]), 0, withQ)).toEqual(page([withQ]));
    expect(replaceWidget(page([kpi]), 3, withQ)).toEqual(page([kpi]));
  });

  it('applies page settings, dropping emptied optional text', () => {
    expect(
      applyPageSettings(page(), {
        key: ' renamed ',
        title: '  ',
        description: ' One line. ',
        permission: 'pages.edit',
      }),
    ).toEqual({
      kind: 'page',
      key: 'renamed',
      description: 'One line.',
      permission: 'pages.edit',
      filters: [],
      layout: { columns: 12 },
      widgets: [],
    });
  });

  it('assembles the gate page and passes the page, options and query checks', () => {
    const document = page([
      withQuery(
        { ...kpi, options: { title: 'Total' } },
        {
          metrics: ['m_total'],
          dimensions: [],
          filters: [],
        },
      ),
      withQuery(
        { type: 'bar_chart', x: 3, y: 0, w: 6, h: 4, options: { title: 'By group' } },
        {
          metrics: ['m_count'],
          dimensions: ['root.group'],
          filters: [],
          orderBy: [{ ref: 'm_count', dir: 'desc' }],
          limit: 5,
        },
      ),
      withQuery(
        { type: 'table', x: 0, y: 4, w: 12, h: 5, options: {} },
        { metrics: ['m_total'], dimensions: ['other.group'], filters: [] },
      ),
    ]);
    const filtered: Page = {
      ...document,
      filters: [
        withPageFilterDefault({ dimension: 'root.group', type: 'in', label: 'Group' }, 'a, b'),
        { dimension: 'root.when', type: 'date_range', label: 'Period' },
      ],
    };
    const checked = checkDocument(filtered, lookup);
    expect(checked).toEqual({ ok: true, page: filtered });
    expect(JSON.parse(JSON.stringify(filtered))).toEqual({
      kind: 'page',
      key: 'built_page',
      title: 'Built page',
      permission: 'pages.view',
      filters: [
        { dimension: 'root.group', type: 'in', label: 'Group', default: ['a', 'b'] },
        { dimension: 'root.when', type: 'date_range', label: 'Period' },
      ],
      layout: { columns: 12 },
      widgets: [
        {
          type: 'kpi_card',
          x: 0,
          y: 0,
          w: 3,
          h: 2,
          options: { title: 'Total' },
          query: { metrics: ['m_total'], dimensions: [], filters: [] },
        },
        {
          type: 'bar_chart',
          x: 3,
          y: 0,
          w: 6,
          h: 4,
          options: { title: 'By group' },
          query: {
            metrics: ['m_count'],
            dimensions: ['root.group'],
            filters: [],
            orderBy: [{ ref: 'm_count', dir: 'desc' }],
            limit: 5,
          },
        },
        {
          type: 'table',
          x: 0,
          y: 4,
          w: 12,
          h: 5,
          options: {},
          query: { metrics: ['m_total'], dimensions: ['other.group'], filters: [] },
        },
      ],
    });
  });

  it('reports page, option and query issues with paths from the document root', () => {
    const bad = page([
      { type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: { title: '' } },
      { type: 'nothing_here', x: 3, y: 0, w: 3, h: 2, options: {} },
      withQuery(
        { type: 'line_chart', x: 6, y: 0, w: 6, h: 4, options: { curve: 'zigzag' } },
        { metrics: ['m_total'], dimensions: [], filters: [] },
      ),
    ]);
    const checked = checkDocument(bad, lookup);
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.issues.map((i) => i.path)).toEqual([
      'widgets.0.options.title',
      'widgets.0.query',
      'widgets.1.type',
      'widgets.2.options.curve',
      'widgets.2.query.time',
    ]);
    expect(checkDocument({ ...bad, permission: 'nope' }, lookup)).toMatchObject({
      ok: false,
      issues: [{ path: 'permission' }],
    });
  });

  it('collects option errors by field path', () => {
    const rules = lookup('table');
    if (!rules) throw new Error('table is a core widget type');
    expect(optionErrors(rules, { pageSize: 0, dense: 'yes' })).toEqual({
      pageSize: expect.any(String),
      dense: expect.any(String),
    });
    expect(optionErrors(rules, {})).toEqual({});
  });
});

describe('page filters', () => {
  it.each([
    { time: true, types: ['date_range'] },
    { time: false, types: ['in', 'eq'] },
  ])('offers $types for time=$time', ({ time, types }) => {
    expect(pageFilterTypesFor({ time })).toEqual(types);
  });

  it.each([
    { type: 'in', text: 'a, ,b', expected: ['a', 'b'] },
    { type: 'eq', text: ' a ', expected: 'a' },
    { type: 'date_range', text: 'this_month', expected: 'this_month' },
    { type: 'date_range', text: 'next_year', expected: undefined },
    { type: 'in', text: '  ', expected: undefined },
  ] as const)('stores $text as the default of $type', ({ type, text, expected }) => {
    expect(pageFilterDefault(type, text)).toEqual(expected);
  });

  it('removes a default cleared in the form', () => {
    expect(
      withPageFilterDefault(
        { dimension: 'root.group', type: 'in', label: 'Group', default: ['a'] },
        '',
      ),
    ).toEqual({ dimension: 'root.group', type: 'in', label: 'Group' });
  });
});

describe('addMenuEntry', () => {
  const existing: Menu = {
    kind: 'menu',
    key: 'main',
    items: [
      { label: 'First', pageKey: 'first' },
      { label: 'Group', children: [{ label: 'Nested', pageKey: 'nested' }] },
    ],
  };
  const entry = { label: ' Built page ', pageKey: 'built_page' };

  it.each<{ position: MenuPosition; labels: string[] }>([
    { position: { at: 'start' }, labels: ['Built page', 'First', 'Group'] },
    { position: { at: 'end' }, labels: ['First', 'Group', 'Built page'] },
    { position: { at: 'after', index: 0 }, labels: ['First', 'Built page', 'Group'] },
    { position: { at: 'after', index: 9 }, labels: ['First', 'Group', 'Built page'] },
  ])('places the entry at $position.at', ({ position, labels }) => {
    const result = addMenuEntry(existing, 'main', entry, position);
    expect(result.ok && result.changed).toBe(true);
    if (!result.ok) return;
    expect(result.menu.items.map((i) => i.label)).toEqual(labels);
    expect(result.menu.items.find((i) => i.pageKey === 'built_page')).toEqual({
      label: 'Built page',
      pageKey: 'built_page',
    });
  });

  it('starts a menu that does not exist yet', () => {
    expect(addMenuEntry(null, 'main', entry, { at: 'end' })).toEqual({
      ok: true,
      changed: true,
      menu: { kind: 'menu', key: 'main', items: [{ label: 'Built page', pageKey: 'built_page' }] },
    });
  });

  it('leaves a menu that already opens the page, at any depth, unchanged', () => {
    expect(
      addMenuEntry(existing, 'main', { label: 'Again', pageKey: 'nested' }, { at: 'end' }),
    ).toEqual({ ok: true, changed: false, menu: existing });
  });

  it('refuses an entry the menu schema refuses', () => {
    const result = addMenuEntry(existing, 'main', { label: ' ', pageKey: 'x' }, { at: 'end' });
    expect(result).toMatchObject({ ok: false, issues: [{ path: 'items.2.label' }] });
  });
});

describe('parseDocumentJson', () => {
  it('accepts a valid document', () => {
    const text = JSON.stringify(page());
    expect(parseDocumentJson(text, lookup, { lockedKey: 'built_page' })).toEqual({
      ok: true,
      page: page(),
      widgetIssues: [],
    });
  });

  it('accepts unfinished widgets and lists what a save will insist on', () => {
    const text = JSON.stringify(page([{ type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: {} }]));
    expect(parseDocumentJson(text, lookup)).toEqual({
      ok: true,
      page: page([{ type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: {} }]),
      widgetIssues: [{ path: 'widgets.0.query', message: 'this widget needs a query' }],
    });
  });

  it.each([
    { name: 'broken JSON', text: '{"kind":', path: '' },
    {
      name: 'a schema error',
      text: JSON.stringify({ ...page(), widgets: 'none' }),
      path: 'widgets',
    },
    { name: 'a changed key', text: JSON.stringify({ ...page(), key: 'other' }), path: 'key' },
  ])('refuses $name', ({ text, path }) => {
    const result = parseDocumentJson(text, lookup, { lockedKey: 'built_page' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.path).toBe(path);
  });
});
