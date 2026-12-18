// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Page } from '@tessera/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SemanticCatalog } from '@/lib/admin/semantic-catalog';
import { Builder } from './builder';

const ROOT = {
  dimensions: [
    { key: 'root.group' },
    { key: 'other.region', via: { field: 'other', label: 'Other' } },
  ],
  timeDimensions: [{ key: 'root.when' }],
  defaultTime: true,
};

const catalog: SemanticCatalog = {
  metrics: [
    { key: 'm_total', name: 'Total', entityType: 'root', entityTypeName: 'Root', compatible: ROOT },
    { key: 'm_count', name: 'Count', entityType: 'root', entityTypeName: 'Root', compatible: ROOT },
    {
      key: 'm_elsewhere',
      name: 'Elsewhere',
      entityType: 'other',
      entityTypeName: 'Other',
      compatible: { dimensions: [{ key: 'other.region' }], timeDimensions: [], defaultTime: false },
    },
  ],
  dimensions: [
    {
      key: 'root.group',
      label: 'Group',
      type: 'category',
      entityType: 'root',
      entityTypeName: 'Root',
      filterOperators: ['eq', 'neq', 'in', 'contains', 'is_null', 'is_not_null'],
      time: false,
      compatible: ROOT,
    },
    {
      key: 'root.when',
      label: 'When',
      type: 'timestamp',
      entityType: 'root',
      entityTypeName: 'Root',
      filterOperators: ['eq', 'in', 'between', 'gt', 'lt'],
      time: true,
      compatible: ROOT,
    },
    {
      key: 'other.region',
      label: 'Region',
      type: 'category',
      entityType: 'other',
      entityTypeName: 'Other',
      filterOperators: ['eq', 'in'],
      time: false,
      compatible: { dimensions: [{ key: 'other.region' }], timeDimensions: [], defaultTime: false },
    },
  ],
  timeGrains: ['day', 'week', 'month', 'quarter', 'year'],
  timeColumnKey: 'period',
  limit: { default: 1000, max: 10000 },
};

function doc(widgets: Page['widgets'] = []): Page {
  return {
    kind: 'page',
    key: 'inspected',
    title: 'Inspected',
    permission: 'pages.view',
    filters: [],
    layout: { columns: 12 },
    widgets,
  };
}

const kpi = { type: 'kpi_card', x: 0, y: 0, w: 3, h: 2, options: {} };
const bar = { type: 'bar_chart', x: 3, y: 0, w: 6, h: 4, options: {} };

interface Call {
  url: string;
  method: string;
  body: unknown;
}

let calls: Call[] = [];
let respond: (call: Call) => { status: number; body: unknown } = () => ({ status: 404, body: {} });

beforeEach(() => {
  calls = [];
  respond = () => ({ status: 404, body: {} });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const call: Call = {
        url: String(input),
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const answer = call.url.endsWith('/semantic/query')
        ? {
            status: 200,
            body: {
              columns: [{ key: 'm_total', label: 'Total', kind: 'metric', type: 'decimal' }],
              rows: [{ m_total: 12 }],
              warnings: [{ code: 'fx_rate_missing', message: 'Some amounts were left out.' }],
            },
          }
        : respond(call);
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function json(): Page {
  return JSON.parse(screen.getByTestId('builder-json-document').textContent ?? '{}') as Page;
}

function select(index: number) {
  fireEvent.click(screen.getByTestId(`builder-widget-${index}-handle`));
}

describe('Inspector query builder', () => {
  it('builds the query from the catalog and shows refusals and warnings from the preview', async () => {
    render(<Builder initialDocument={doc([kpi])} draftVersion={1} catalog={catalog} />);
    select(0);
    const metric = screen.getByTestId('builder-query-metric') as HTMLSelectElement;
    expect([...metric.options].map((o) => o.value)).toEqual([
      '',
      'm_total',
      'm_count',
      'm_elsewhere',
    ]);
    fireEvent.change(metric, { target: { value: 'm_total' } });
    expect(json().widgets[0]?.query).toEqual({ metrics: ['m_total'], dimensions: [], filters: [] });
    // Once a metric is chosen, only metrics of the same entity type remain.
    expect(
      [...(screen.getByTestId('builder-query-metric') as HTMLSelectElement).options].map(
        (o) => o.value,
      ),
    ).toEqual(['', 'm_total', 'm_count']);
    await waitFor(() =>
      expect(screen.getByTestId('builder-query-warnings').textContent).toContain(
        'Some amounts were left out.',
      ),
    );
    const sent = calls.find((c) => c.url.endsWith('/semantic/query'));
    expect(sent?.body).toEqual({ metrics: ['m_total'], dimensions: [], filters: [] });
  });

  it('offers compatible dimensions with the relation they go through, sort and limit', () => {
    render(<Builder initialDocument={doc([bar])} draftVersion={1} catalog={catalog} />);
    select(0);
    fireEvent.click(screen.getByTestId('builder-query-metric-m_count'));
    const dimension = screen.getByTestId('builder-query-dimension') as HTMLSelectElement;
    expect([...dimension.options].map((o) => o.textContent)).toEqual([
      'Choose a dimension',
      'Group (Root)',
      'Region (Other), through Other',
    ]);
    fireEvent.change(dimension, { target: { value: 'other.region' } });
    fireEvent.click(screen.getByTestId('builder-query-sort-add'));
    fireEvent.change(screen.getByTestId('builder-query-limit'), { target: { value: '5' } });
    fireEvent.blur(screen.getByTestId('builder-query-limit'));
    expect(json().widgets[0]?.query).toEqual({
      metrics: ['m_count'],
      dimensions: ['other.region'],
      filters: [],
      orderBy: [{ ref: 'm_count', dir: 'desc' }],
      limit: 5,
    });
  });

  it('keeps an incomplete filter local and commits it once it has a value', () => {
    render(<Builder initialDocument={doc([bar])} draftVersion={1} catalog={catalog} />);
    select(0);
    fireEvent.click(screen.getByTestId('builder-query-metric-m_total'));
    fireEvent.click(screen.getByTestId('builder-query-filter-add'));
    expect(screen.getByTestId('builder-query-filter-0').textContent).toContain('Enter a value');
    expect(json().widgets[0]?.query?.filters).toEqual([]);
    const ops = screen.getByTestId('builder-query-filter-0-op') as HTMLSelectElement;
    expect([...ops.options].map((o) => o.value)).toEqual(['eq', 'in']);
    fireEvent.change(ops, { target: { value: 'in' } });
    fireEvent.change(screen.getByTestId('builder-query-filter-0-value'), {
      target: { value: 'a, b' },
    });
    fireEvent.blur(screen.getByTestId('builder-query-filter-0-value'));
    expect(json().widgets[0]?.query?.filters).toEqual([
      { ref: 'root.group', op: 'in', value: ['a', 'b'] },
    ]);
  });

  it('edits the title and options as one undo step each, with schema messages beside fields', () => {
    render(
      <Builder
        initialDocument={doc([
          { ...bar, query: { metrics: ['m_total'], dimensions: ['root.group'], filters: [] } },
        ])}
        draftVersion={1}
        catalog={catalog}
      />,
    );
    select(0);
    const title = screen.getByTestId('builder-widget-title');
    fireEvent.change(title, { target: { value: 'By' } });
    fireEvent.change(title, { target: { value: 'By group' } });
    fireEvent.blur(title);
    expect(json().widgets[0]?.options).toEqual({ title: 'By group' });
    fireEvent.click(screen.getByTestId('builder-undo'));
    expect(json().widgets[0]?.options).toEqual({});

    fireEvent.change(screen.getByTestId('builder-options-field-orientation'), {
      target: { value: 'horizontal' },
    });
    fireEvent.blur(screen.getByTestId('builder-options-field-orientation'));
    expect(json().widgets[0]?.options).toEqual({ orientation: 'horizontal' });
    fireEvent.change(screen.getByTestId('builder-options-field-categoryKey'), {
      target: { value: 'Not A Key' },
    });
    expect(screen.getByTestId('builder-options').textContent).toContain('must be a key');
  });
});

describe('Builder page settings, save and JSON view', () => {
  it('adds a page filter that the live preview renders as a filter bar', () => {
    render(<Builder initialDocument={doc([kpi])} draftVersion={1} catalog={catalog} />);
    fireEvent.click(screen.getByTestId('builder-page-filter-add'));
    expect(json().filters).toEqual([{ dimension: 'root.group', type: 'in', label: 'Group' }]);
    expect(screen.getByTestId('builder-preview-filters')).toBeTruthy();
    fireEvent.change(screen.getByTestId('builder-page-filter-0-dimension'), {
      target: { value: 'root.when' },
    });
    expect(json().filters).toEqual([{ dimension: 'root.when', type: 'date_range', label: 'When' }]);
  });

  it('refuses to save an unfinished widget, then saves with the draft version', async () => {
    respond = (call) =>
      call.method === 'PUT'
        ? {
            status: 200,
            body: {
              key: 'inspected',
              draftVersion: 4,
              publishedVersion: 2,
              version: 4,
              document: call.body,
            },
          }
        : { status: 404, body: {} };
    render(<Builder initialDocument={doc([kpi])} draftVersion={3} catalog={catalog} />);
    fireEvent.click(screen.getByTestId('builder-palette-text_block'));
    fireEvent.click(screen.getByTestId('builder-save'));
    expect(screen.getByTestId('builder-notice').textContent).toContain('widgets.0.query');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    select(0);
    fireEvent.change(screen.getByTestId('builder-query-metric'), { target: { value: 'm_total' } });
    select(1);
    fireEvent.change(screen.getByTestId('builder-options-field-text'), { target: { value: 'Hi' } });
    fireEvent.blur(screen.getByTestId('builder-options-field-text'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('builder-save'));
    });
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/v1/config/pages/inspected?version=3');
    expect((put?.body as Page).widgets[1]?.options).toEqual({ text: 'Hi' });
    expect(screen.getByTestId('builder-notice').textContent).toBe('Saved draft version 4.');
    expect(screen.getByTestId('builder-dirty').getAttribute('data-dirty')).toBe('false');
  });

  it('shows a conflict when someone else saved first', async () => {
    respond = () => ({
      status: 409,
      body: {
        message: 'Page inspected was changed by someone else',
        details: { currentVersion: 5 },
      },
    });
    render(
      <Builder
        initialDocument={doc([
          { ...kpi, query: { metrics: ['m_total'], dimensions: [], filters: [] } },
        ])}
        draftVersion={3}
        catalog={catalog}
      />,
    );
    fireEvent.keyDown(screen.getByTestId('builder-widget-0-handle'), { key: 'ArrowDown' });
    await act(async () => {
      fireEvent.click(screen.getByTestId('builder-save'));
    });
    const notice = screen.getByTestId('builder-notice');
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.textContent).toContain('Someone else saved this page');
    expect(notice.textContent).toContain('current version 5');
    expect(screen.getByTestId('builder-dirty').getAttribute('data-dirty')).toBe('true');
  });

  it('round-trips the JSON view: errors stay in the dialog, valid JSON is one undo step', () => {
    render(<Builder initialDocument={doc([kpi])} draftVersion={3} catalog={catalog} />);
    fireEvent.click(screen.getByTestId('builder-json-open'));
    const text = screen.getByTestId('builder-json-text') as HTMLTextAreaElement;
    expect(JSON.parse(text.value)).toEqual(doc([kpi]));

    fireEvent.change(text, { target: { value: '{"kind":' } });
    fireEvent.click(screen.getByTestId('builder-json-apply'));
    expect(screen.getByTestId('builder-json-issues').textContent).toContain('Not valid JSON');

    fireEvent.change(text, { target: { value: JSON.stringify({ ...doc(), key: 'renamed' }) } });
    fireEvent.click(screen.getByTestId('builder-json-apply'));
    expect(screen.getByTestId('builder-json-issues').textContent).toContain('cannot change');

    fireEvent.change(text, {
      target: { value: JSON.stringify({ ...doc([kpi, { ...kpi, x: 3 }]), title: 'From JSON' }) },
    });
    fireEvent.click(screen.getByTestId('builder-json-apply'));
    expect(screen.queryByTestId('builder-json-dialog')).toBeNull();
    expect(screen.getByTestId('builder-widget-1')).toBeTruthy();
    expect(json().title).toBe('From JSON');
    fireEvent.click(screen.getByTestId('builder-undo'));
    expect(json()).toEqual(doc([kpi]));
  });
});
