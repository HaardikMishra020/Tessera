import { describe, expect, it } from 'vitest';
import { EMPTY_VALUE, columnLabel, formatValue, toNumber, type ColumnMeta } from '../src/index';

const money: ColumnMeta = { key: 'total_amount', kind: 'metric', type: 'money', currency: 'GBP' };

describe('formatValue', () => {
  const cases: {
    name: string;
    value: unknown;
    column: ColumnMeta;
    grain?: 'day' | 'week' | 'month' | 'quarter' | 'year';
    expected: string;
  }[] = [
    { name: 'null is the empty marker', value: null, column: money, expected: EMPTY_VALUE },
    { name: 'empty string is the empty marker', value: '', column: money, expected: EMPTY_VALUE },
    {
      name: 'money from a numeric string with the column currency',
      value: '1284500.5',
      column: money,
      expected: '£1,284,500.50',
    },
    {
      name: 'money format currency wins over the column currency',
      value: 12.3456,
      column: { ...money, format: { kind: 'money', currency: 'EUR', decimals: 0 } },
      expected: '€12',
    },
    {
      name: 'money without a currency is a plain number with two decimals',
      value: '99',
      column: { key: 'm', kind: 'metric', type: 'money' },
      expected: '99.00',
    },
    {
      name: 'percent values are fractions',
      value: '0.2534',
      column: { key: 'share', kind: 'metric', type: 'decimal', format: { kind: 'percent' } },
      expected: '25.3%',
    },
    {
      name: 'percent honours decimals',
      value: 0.5,
      column: {
        key: 'share',
        kind: 'metric',
        type: 'decimal',
        format: { kind: 'percent', decimals: 0 },
      },
      expected: '50%',
    },
    {
      name: 'integer counts are grouped without decimals',
      value: '4821',
      column: { key: 'n', kind: 'metric', type: 'integer' },
      expected: '4,821',
    },
    {
      name: 'quantity carries its unit and drops decimals for whole numbers',
      value: '12',
      column: { key: 'q', kind: 'metric', type: 'quantity', unit: 'kg' },
      expected: '12 kg',
    },
    {
      name: 'decimal keeps two decimals for fractions',
      value: 3.14159,
      column: { key: 'd', kind: 'dimension', type: 'decimal' },
      expected: '3.14',
    },
    {
      name: 'a non-numeric value in a numeric column is shown as is',
      value: 'n/a',
      column: money,
      expected: 'n/a',
    },
    {
      name: 'date by day',
      value: '2026-12-18',
      column: { key: 'd', kind: 'dimension', type: 'date' },
      expected: '18 Dec 2026',
    },
    {
      name: 'timestamp with time in UTC',
      value: '2026-12-18T14:05:00.000Z',
      column: { key: 't', kind: 'dimension', type: 'timestamp' },
      expected: '18 Dec 2026, 14:05',
    },
    {
      name: 'time column at month grain',
      value: '2026-03-01T00:00:00.000Z',
      column: { key: 'time', kind: 'time', type: 'timestamp' },
      grain: 'month',
      expected: 'Mar 2026',
    },
    {
      name: 'time column at quarter grain',
      value: '2026-10-01T00:00:00.000Z',
      column: { key: 'time', kind: 'time', type: 'timestamp' },
      grain: 'quarter',
      expected: 'Q4 2026',
    },
    {
      name: 'time column at year grain',
      value: '2026-01-01T00:00:00.000Z',
      column: { key: 'time', kind: 'time', type: 'timestamp' },
      grain: 'year',
      expected: '2026',
    },
    {
      name: 'time column without a grain falls back to the day',
      value: '2026-12-07T00:00:00.000Z',
      column: { key: 'time', kind: 'time', type: 'timestamp' },
      expected: '7 Dec 2026',
    },
    {
      name: 'booleans read as words',
      value: true,
      column: { key: 'b', kind: 'dimension', type: 'boolean' },
      expected: 'Yes',
    },
    {
      name: 'text passes through',
      value: 'North',
      column: { key: 'r', kind: 'dimension', type: 'category' },
      expected: 'North',
    },
    {
      name: 'structured values are serialised rather than hidden',
      value: { lat: 1, lng: 2 },
      column: { key: 'l', kind: 'dimension', type: 'location' },
      expected: '{"lat":1,"lng":2}',
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      expect(formatValue(c.value, c.column, { grain: c.grain })).toBe(c.expected);
    });
  }

  it('respects the locale', () => {
    // Intl uses a non-breaking space before the symbol.
    expect(formatValue('1234.5', money, { locale: 'de-DE' }).replace(/\u00a0/g, ' ')).toBe(
      '1.234,50 £',
    );
  });
});

describe('toNumber', () => {
  it('parses numeric strings and rejects everything else', () => {
    expect(toNumber('12.50')).toBe(12.5);
    expect(toNumber(7)).toBe(7);
    expect(toNumber(' ')).toBeNull();
    expect(toNumber('abc')).toBeNull();
    expect(toNumber(Number.NaN)).toBeNull();
    expect(toNumber(null)).toBeNull();
  });
});

describe('columnLabel', () => {
  it('turns keys into words and drops the namespace', () => {
    expect(columnLabel({ key: 'total_amount' })).toBe('Total amount');
    expect(columnLabel({ key: 'activity.region' })).toBe('Region');
  });
});
