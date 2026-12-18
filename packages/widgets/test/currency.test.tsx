// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { currencyOf, formatValue, KpiCard, Table, type ColumnMeta } from '../src/index';
import { axisColumn, pivotCurrencies, toSeries } from '../src/widgets/chart-data';

/** Money split by currency and converted money in the widgets (Spec 02, R2.22 and R2.23). */
afterEach(cleanup);

const currency: ColumnMeta = {
  key: 'currency',
  kind: 'dimension',
  type: 'category',
  role: 'currency',
};
const split: ColumnMeta = {
  key: 'total_amount',
  kind: 'metric',
  type: 'money',
  format: { kind: 'money' },
  currencyColumn: 'currency',
};

describe('per-row currency', () => {
  it('formats a split money cell in its own row currency', () => {
    expect(formatValue('1234.5', split, {}, { currency: 'EUR', total_amount: '1234.5' })).toBe(
      '€1,234.50',
    );
    expect(formatValue('10', split, {}, { currency: 'GBP' })).toBe('£10.00');
    // Without the row or with a non-ISO value there is no currency to show.
    expect(formatValue('10', split)).toBe('10.00');
    expect(currencyOf(split, { currency: null })).toBeUndefined();
  });

  it('keeps the format currency first for a column that is not split', () => {
    const column: ColumnMeta = {
      key: 'm',
      kind: 'metric',
      type: 'money',
      currency: 'GBP',
      format: { kind: 'money', currency: 'EUR' },
    };
    expect(currencyOf(column, { currency: 'USD' })).toBe('EUR');
  });
});

describe('KpiCard and money', () => {
  it('shows one value per currency, ordered by code, and skips the group without an amount', () => {
    const { container } = render(
      <KpiCard
        options={{ title: 'Total' }}
        data={{
          columns: [currency, split],
          rows: [
            { currency: 'GBP', total_amount: '200' },
            { currency: null, total_amount: null },
            { currency: 'EUR', total_amount: '100.5' },
          ],
        }}
        loading={false}
        error={null}
      />,
    );
    const amounts = [...container.querySelectorAll('.tessera-kpi__amount')];
    expect(amounts.map((a) => [a.getAttribute('data-currency'), a.textContent])).toEqual([
      ['EUR', '€100.50'],
      ['GBP', '£200.00'],
    ]);
    // One value element holds them all, so the page keeps one KPI value per widget.
    expect(container.querySelectorAll('.tessera-kpi__value')).toHaveLength(1);
  });

  it('shows a single currency as one value', () => {
    render(
      <KpiCard
        options={{}}
        data={{ columns: [currency, split], rows: [{ currency: 'GBP', total_amount: '5' }] }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByText('£5.00')).toBeTruthy();
  });

  it('shows a converted total in the reporting currency with the missing-rate warning', () => {
    const message =
      'No USD rate on or before 2026-01-05: those amounts are left out of the converted total.';
    render(
      <KpiCard
        options={{ title: 'Total' }}
        data={{
          columns: [{ key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' }],
          rows: [{ total_amount: '99.5' }],
          warnings: [
            { code: 'fx_rate_missing', currency: 'USD', missingFrom: '2026-01-05', message },
          ],
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByText('£99.50')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toBe(message);
  });
});

describe('Table and money', () => {
  it('formats each row in its own currency next to the currency column', () => {
    render(
      <Table
        options={{ pageSize: 10, dense: false }}
        data={{
          columns: [
            { key: 'activity.region', kind: 'dimension', type: 'category' },
            currency,
            split,
          ],
          rows: [
            { 'activity.region': 'North', currency: 'EUR', total_amount: '10' },
            { 'activity.region': 'North', currency: 'GBP', total_amount: '20' },
          ],
        }}
        loading={false}
        error={null}
      />,
    );
    expect(screen.getByRole('columnheader', { name: 'Currency' })).toBeTruthy();
    expect(screen.getByText('€10.00')).toBeTruthy();
    expect(screen.getByText('£20.00')).toBeTruthy();
  });
});

describe('charts and money', () => {
  const category: ColumnMeta = { key: 'activity.category', kind: 'dimension', type: 'category' };
  const count: ColumnMeta = { key: 'activity_count', kind: 'metric', type: 'integer' };

  it('pivot a split result into one series per metric and currency', () => {
    const pivoted = pivotCurrencies({
      columns: [category, currency, split, count],
      rows: [
        { 'activity.category': 'a', currency: 'GBP', total_amount: '10', activity_count: '1' },
        { 'activity.category': 'a', currency: 'EUR', total_amount: '20', activity_count: '2' },
        { 'activity.category': 'b', currency: 'EUR', total_amount: '30', activity_count: '3' },
        { 'activity.category': 'b', currency: null, total_amount: null, activity_count: '4' },
      ],
    });
    expect(pivoted.columns.map((c) => [c.key, c.currency, c.currencyColumn])).toEqual([
      ['activity.category', undefined, undefined],
      ['total_amount:EUR', 'EUR', undefined],
      ['total_amount:GBP', 'GBP', undefined],
      ['activity_count:EUR', undefined, undefined],
      ['activity_count:GBP', undefined, undefined],
    ]);
    expect(pivoted.rows).toEqual([
      {
        'activity.category': 'a',
        'total_amount:GBP': '10',
        'activity_count:GBP': '1',
        'total_amount:EUR': '20',
        'activity_count:EUR': '2',
      },
      { 'activity.category': 'b', 'total_amount:EUR': '30', 'activity_count:EUR': '3' },
    ]);
    const series = toSeries(pivoted.columns.filter((c) => c.kind === 'metric'));
    expect(series.map((s) => s.label)).toEqual([
      'Total amount (EUR)',
      'Total amount (GBP)',
      'Activity count (EUR)',
      'Activity count (GBP)',
    ]);
  });

  it('leave a result that is not split as it is', () => {
    const data = {
      columns: [category, count],
      rows: [{ 'activity.category': 'a', activity_count: 1 }],
    };
    expect(pivotCurrencies(data)).toBe(data);
  });

  it('format the value axis without a symbol when series differ in currency', () => {
    const gbp: ColumnMeta = { key: 'a', kind: 'metric', type: 'money', currency: 'GBP' };
    const eur: ColumnMeta = { key: 'b', kind: 'metric', type: 'money', currency: 'EUR' };
    expect(axisColumn(toSeries([gbp]))?.currency).toBe('GBP');
    expect(axisColumn(toSeries([gbp, eur]))?.currency).toBeUndefined();
    expect(axisColumn([])).toBeUndefined();
  });
});
