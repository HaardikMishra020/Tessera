// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigObjectEditor } from './config-object-editor';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

function jsonOf(): unknown {
  fireEvent.click(screen.getByTestId('config-editor-tab-json'));
  return JSON.parse((screen.getByTestId('config-editor-text') as HTMLTextAreaElement).value);
}

function change(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe('ConfigObjectEditor', () => {
  it('builds a menu with a child item by form, keeping members the form lacks', () => {
    render(
      <ConfigObjectEditor
        kind="menus"
        initialValue={{ kind: 'menu', key: '', items: [], note: 'kept' }}
        method="PUT"
        path="/config/menus/{key}?version=0"
        testId="config-editor"
        pages={[
          { value: 'overview', label: 'Overview (overview)' },
          { value: 'detail', label: 'Detail (detail)' },
        ]}
      />,
    );
    change('menu-key', 'side');
    fireEvent.click(screen.getByTestId('menu-add-item'));
    change('menu-item-0-label', 'Reports');
    fireEvent.click(screen.getByTestId('menu-item-0-add-child'));
    change('menu-item-0-child-0-label', 'Overview');
    change('menu-item-0-child-0-page', 'overview');
    change('menu-item-0-child-0-permission', 'pages.view');
    expect(jsonOf()).toEqual({
      kind: 'menu',
      key: 'side',
      note: 'kept',
      items: [
        {
          label: 'Reports',
          children: [{ label: 'Overview', pageKey: 'overview', permission: 'pages.view' }],
        },
      ],
    });
  });

  it('reorders and removes menu items', () => {
    render(
      <ConfigObjectEditor
        kind="menus"
        initialValue={{ kind: 'menu', key: 'm', items: [{ label: 'A' }, { label: 'B' }] }}
        method="PUT"
        path="/config/menus/m?version=1"
        testId="config-editor"
        keyReadOnly
      />,
    );
    expect(screen.getByTestId('menu-key')).toHaveProperty('readOnly', true);
    fireEvent.click(screen.getByRole('button', { name: 'Move Item 2: B up' }));
    fireEvent.click(screen.getByTestId('menu-item-1-remove'));
    expect(jsonOf()).toEqual({ kind: 'menu', key: 'm', items: [{ label: 'B' }] });
  });

  it('builds a filter set with a JSON default value', () => {
    render(
      <ConfigObjectEditor
        kind="filter-sets"
        initialValue={{ kind: 'filter_set', key: '', name: '', filters: [] }}
        method="PUT"
        path="/config/filter-sets/{key}?version=0"
        testId="config-editor"
        dimensions={[{ value: 't.region', label: 'Region (t.region)' }]}
      />,
    );
    change('filter-set-key', 'regional');
    change('filter-set-name', 'Regional');
    fireEvent.click(screen.getByTestId('filter-set-add-filter'));
    change('filter-0-dimension', 't.region');
    change('filter-0-type', 'eq');
    change('filter-0-label', 'Region');
    change('filter-0-default', '["North"]');
    expect(jsonOf()).toEqual({
      kind: 'filter_set',
      key: 'regional',
      name: 'Regional',
      filters: [{ dimension: 't.region', type: 'eq', label: 'Region', default: ['North'] }],
    });
  });

  it('builds an FX table and shows a refused rate beside its cell', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          message: 'Validation failed',
          details: { issues: [{ path: 'rates.1.rate', message: 'must be greater than zero' }] },
        },
        { status: 422 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ConfigObjectEditor
        kind="fx-rates"
        initialValue={{
          kind: 'fx_rates',
          key: 'rates',
          name: 'Rates',
          baseCurrency: 'GBP',
          rates: [{ currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' }],
        }}
        method="PUT"
        path="/config/fx-rates/{key}?version=0"
        testId="config-editor"
      />,
    );
    fireEvent.click(screen.getByTestId('fx-add-rate'));
    change('fx-rate-1-currency', 'usd');
    change('fx-rate-1-rate', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByTestId('fx-rate-1-rate-error').textContent).toBe(
        'must be greater than zero',
      ),
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { rates: unknown };
    expect(body.rates).toEqual([
      { currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' },
      { currency: 'USD', validFrom: '2026-01-01', rate: '0' },
    ]);
  });
});
