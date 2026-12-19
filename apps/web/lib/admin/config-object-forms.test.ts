import { describe, expect, it } from 'vitest';
import {
  definitionOptions,
  formatDefaultValue,
  hasDeeperItems,
  keyedOptions,
  newRateRow,
  parseDefaultValue,
  recordsOf,
  todayIso,
} from './config-object-forms';
import { moveItem } from './forms';

describe('default values', () => {
  it('reads empty text as no default, JSON as its value and other text as itself', () => {
    expect(parseDefaultValue('  ')).toBeUndefined();
    expect(parseDefaultValue('["North", "South"]')).toEqual(['North', 'South']);
    expect(parseDefaultValue('12')).toBe(12);
    expect(parseDefaultValue('"12"')).toBe('12');
    expect(parseDefaultValue('North')).toBe('North');
  });

  it('shows a value so that it reads back the same', () => {
    const values: unknown[] = ['North', '12', 'true', '', 12, ['a', 'b'], { from: '2026-01-01' }];
    for (const value of values) expect(parseDefaultValue(formatDefaultValue(value))).toEqual(value);
    expect(formatDefaultValue(undefined)).toBe('');
    expect(formatDefaultValue('North')).toBe('North');
    expect(formatDefaultValue('12')).toBe('"12"');
  });
});

describe('rate rows', () => {
  it('starts a first row on the given day with currency and rate empty', () => {
    expect(newRateRow([], '2026-12-19')).toEqual({
      currency: '',
      validFrom: '2026-12-19',
      rate: '',
    });
  });

  it('repeats the previous row valid-from date', () => {
    const rows = [{ currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' }];
    expect(newRateRow(rows, '2026-12-19').validFrom).toBe('2026-01-01');
  });

  it('formats today as a calendar date in UTC', () => {
    expect(todayIso(new Date('2026-12-19T23:30:00Z'))).toBe('2026-12-19');
  });
});

describe('menu items', () => {
  it('reads only records from a list and reorders them', () => {
    const items = recordsOf<{ label: string }>([{ label: 'A' }, 'x', null, { label: 'B' }]);
    expect(items).toEqual([{ label: 'A' }, { label: 'B' }]);
    expect(recordsOf('not a list')).toEqual([]);
    expect(moveItem(items, 1, 0)).toEqual([{ label: 'B' }, { label: 'A' }]);
  });

  it('notices child items that have children of their own', () => {
    expect(hasDeeperItems({ label: 'A', children: [{ label: 'B' }] })).toBe(false);
    expect(
      hasDeeperItems({ label: 'A', children: [{ label: 'B', children: [{ label: 'C' }] }] }),
    ).toBe(true);
  });
});

describe('picker options', () => {
  it('labels configuration objects by name and key, sorted by label', () => {
    expect(
      keyedOptions([
        { key: 'zeta', name: 'Alpha view' },
        { key: 'beta', name: 'beta' },
      ]),
    ).toEqual([
      { value: 'zeta', label: 'Alpha view (zeta)' },
      { value: 'beta', label: 'beta' },
    ]);
  });

  it('reads a definition name from inside the stored definition', () => {
    expect(
      definitionOptions([
        { key: 'a.region', definition: { name: 'Region' } },
        { key: 'a.code', definition: null },
      ]),
    ).toEqual([
      { value: 'a.code', label: 'a.code' },
      { value: 'a.region', label: 'Region (a.region)' },
    ]);
  });
});
