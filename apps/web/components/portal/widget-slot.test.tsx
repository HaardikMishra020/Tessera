// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SemanticQuery, Widget } from '@tessera/schemas';
import {
  createWidgetRegistry,
  kpiCardOptionsSchema,
  type KpiCardOptions,
  type WidgetProps,
} from '@tessera/widgets';
import { WidgetSlot } from './widget-slot';

/**
 * Companion queries (a widget type's further named queries): the slot runs them beside the
 * widget's own query, with the page filters merged in first, and passes the results as
 * `companions`.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Probe({ data, companions }: WidgetProps<KpiCardOptions>) {
  const value = (d: typeof data) => String(d?.rows[0]?.['activity_count'] ?? 'none');
  return (
    <p data-testid="probe">
      {value(data)}/{value(companions?.['earlier']?.data ?? null)}/
      {companions?.['earlier']?.error ?? ''}
    </p>
  );
}

function registry(companions: boolean) {
  const r = createWidgetRegistry();
  r.register({
    key: 'probe',
    name: 'Probe',
    component: Probe,
    optionsSchema: kpiCardOptionsSchema,
    querySpec: { query: 'required', metrics: 'one', dimensions: 'none', time: 'optional' },
    examples: [],
    ...(companions
      ? {
          companionQueries: (query: SemanticQuery) => ({
            earlier: { ...query, time: { from: '2026-01-01', to: '2026-02-01' } },
          }),
        }
      : {}),
  });
  return r;
}

const widget: Widget = {
  type: 'probe',
  x: 0,
  y: 0,
  w: 4,
  h: 2,
  options: {},
  query: { metrics: ['activity_count'], dimensions: [], filters: [] },
};

function stubFetch(failEarlier = false) {
  const bodies: SemanticQuery[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as SemanticQuery;
      bodies.push(body);
      const earlier = body.time?.from === '2026-01-01';
      if (earlier && failEarlier) {
        return new Response(JSON.stringify({ message: 'no luck' }), { status: 400 });
      }
      const count = earlier ? 3 : 7;
      return new Response(
        JSON.stringify({
          columns: [{ key: 'activity_count', kind: 'metric', type: 'integer' }],
          rows: [{ activity_count: count }],
        }),
      );
    }),
  );
  return bodies;
}

describe('WidgetSlot companion queries', () => {
  it('runs the companion queries from the filtered query and passes their results', async () => {
    const bodies = stubFetch();
    render(
      <WidgetSlot
        widget={widget}
        index={0}
        registry={registry(true)}
        filters={[{ dimension: 'activity.category', type: 'in', value: ['a'] }]}
        onFilterChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('7/3/'));
    expect(bodies).toHaveLength(2);
    // The page filter reached both queries.
    for (const body of bodies) {
      expect(body.filters).toEqual([{ ref: 'activity.category', op: 'in', value: ['a'] }]);
    }
  });

  it('keeps a failed companion separate from the widget data', async () => {
    stubFetch(true);
    render(
      <WidgetSlot
        widget={widget}
        index={0}
        registry={registry(true)}
        filters={[]}
        onFilterChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('7/none/no luck'));
  });

  it('runs only the widget query for a type without companions', async () => {
    const bodies = stubFetch();
    render(
      <WidgetSlot
        widget={widget}
        index={0}
        registry={registry(false)}
        filters={[]}
        onFilterChange={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('7/none/'));
    expect(bodies).toHaveLength(1);
  });
});
