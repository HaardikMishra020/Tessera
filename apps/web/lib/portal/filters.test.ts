import { describe, expect, it } from 'vitest';
import { semanticQuerySchema } from '@tessera/schemas';
import { presetRange, type FilterValue } from '@tessera/widgets';
import {
  applyFilterChange,
  choiceDimensions,
  defaultFilterValues,
  exclusiveEnd,
  filterStateKey,
  filtersFromSearchParams,
  filtersToSearchParams,
  hasFilterParams,
  mergeFilters,
  pageFilterControls,
} from './filters';

const base = semanticQuerySchema.parse({
  metrics: ['total_amount'],
  dimensions: ['activity.category'],
  filters: [{ ref: 'activity.region', op: 'eq', value: 'north' }],
});

const inFilter: FilterValue = {
  dimension: 'activity.category',
  type: 'in',
  value: ['alpha', 'beta'],
};
const rangeFilter: FilterValue = {
  dimension: 'activity.occurred_at',
  type: 'date_range',
  value: { from: '2026-02-01', to: '2026-02-28' },
};

describe('mergeFilters', () => {
  it('appends an in filter and keeps the widget’s own filters', () => {
    const merged = mergeFilters(base, [inFilter]);
    expect(merged.filters).toEqual([
      { ref: 'activity.region', op: 'eq', value: 'north' },
      { ref: 'activity.category', op: 'in', value: ['alpha', 'beta'] },
    ]);
    expect(base.filters).toHaveLength(1);
  });

  it('sends no filter for an empty selection', () => {
    const merged = mergeFilters(base, [{ dimension: 'activity.category', type: 'in', value: [] }]);
    expect(merged.filters).toEqual(base.filters);
  });

  it('turns a date range into a time range on the dimension, with an exclusive end', () => {
    const merged = mergeFilters(base, [rangeFilter]);
    expect(merged.time).toEqual({
      field: 'activity.occurred_at',
      from: '2026-02-01',
      to: '2026-03-01',
    });
  });

  it('replaces only from and to when the widget already has a time range', () => {
    const withTime = semanticQuerySchema.parse({
      metrics: ['total_amount'],
      time: { field: 'activity.booked_at', from: '2025-01-01', to: '2026-01-01', grain: 'month' },
    });
    const merged = mergeFilters(withTime, [rangeFilter]);
    expect(merged.time).toEqual({
      field: 'activity.booked_at',
      from: '2026-02-01',
      to: '2026-03-01',
      grain: 'month',
    });
  });

  it('leaves a timestamp end untouched', () => {
    expect(exclusiveEnd('2026-02-28T12:00:00Z')).toBe('2026-02-28T12:00:00Z');
    expect(exclusiveEnd('2026-12-31')).toBe('2027-01-01');
    expect(exclusiveEnd('not a date')).toBe('not a date');
  });
});

describe('applyFilterChange', () => {
  it('replaces the controlled dimensions and keeps the rest', () => {
    const next = applyFilterChange(
      [inFilter, rangeFilter],
      ['activity.category'],
      [{ dimension: 'activity.category', type: 'in', value: ['gamma'] }],
    );
    expect(next).toEqual([
      rangeFilter,
      { dimension: 'activity.category', type: 'in', value: ['gamma'] },
    ]);
  });

  it('clears a controlled dimension when the source emits nothing for it', () => {
    expect(applyFilterChange([inFilter, rangeFilter], ['activity.category'], [])).toEqual([
      rangeFilter,
    ]);
  });

  it('treats an emitted dimension as controlled even when it was not declared', () => {
    expect(applyFilterChange([inFilter], [], [{ ...inFilter, value: ['z'] }])).toEqual([
      { ...inFilter, value: ['z'] },
    ]);
  });
});

describe('filterStateKey', () => {
  it('ignores order of filters and of selected values', () => {
    const a = filterStateKey([inFilter, rangeFilter]);
    const b = filterStateKey([rangeFilter, { ...inFilter, value: ['beta', 'alpha'] }]);
    expect(a).toBe(b);
    expect(filterStateKey([inFilter])).not.toBe(a);
  });
});

describe('URL round trip', () => {
  it('writes f.<dimension> and d.<dimension> parameters and reads them back', () => {
    const params = filtersToSearchParams([inFilter, rangeFilter], new URLSearchParams('preview=1'));
    expect(params.get('preview')).toBe('1');
    expect(params.get('f.activity.category')).toBe('alpha,beta');
    expect(params.get('d.activity.occurred_at')).toBe('2026-02-01..2026-02-28');
    expect(hasFilterParams(params)).toBe(true);
    expect(filtersFromSearchParams(params)).toEqual([inFilter, rangeFilter]);
  });

  it('drops earlier filter parameters and empty selections', () => {
    const params = filtersToSearchParams(
      [{ dimension: 'activity.category', type: 'in', value: [] }],
      new URLSearchParams(
        'f.activity.category=alpha&d.activity.occurred_at=2026-01-01..2026-01-31',
      ),
    );
    expect([...params.keys()]).toEqual([]);
    expect(hasFilterParams(params)).toBe(false);
  });

  it('keeps commas and percent signs inside a value', () => {
    const tricky: FilterValue = {
      dimension: 'party.name',
      type: 'in',
      value: ['Alpha, Ltd', '100% sure'],
    };
    const text = filtersToSearchParams([tricky]).toString();
    expect(filtersFromSearchParams(new URLSearchParams(text))).toEqual([tricky]);
  });

  it('ignores malformed parameters', () => {
    const params = new URLSearchParams('f.=a&d.activity.occurred_at=nope&d.x=..&f.ok=v');
    expect(filtersFromSearchParams(params)).toEqual([
      { dimension: 'ok', type: 'in', value: ['v'] },
    ]);
  });
});

describe('page-level filters', () => {
  const filters = [
    { dimension: 'activity.category', type: 'in', label: 'Category', default: ['alpha'] },
    { dimension: 'activity.region', type: 'eq', label: 'Region', default: 'north' },
    {
      dimension: 'activity.occurred_at',
      type: 'date_range',
      label: 'Period',
      default: 'this_month',
    },
    { dimension: 'activity.amount', type: 'between', label: 'Amount', default: [1, 2] },
  ] as const;

  it('becomes filter bar controls, except between', () => {
    const options = pageFilterControls(filters);
    expect(options?.filters.map((c) => [c.type, c.dimension])).toEqual([
      ['select', 'activity.category'],
      ['select', 'activity.region'],
      ['date_range', 'activity.occurred_at'],
    ]);
    const [multiple, single] = options?.filters ?? [];
    expect(multiple?.type === 'select' && multiple.multiple).toBe(true);
    expect(single?.type === 'select' && single.multiple).toBe(false);
    expect(choiceDimensions(options ?? { filters: [] })).toEqual([
      'activity.category',
      'activity.region',
    ]);
    expect(pageFilterControls([filters[3]])).toBeNull();
  });

  it('turns defaults into initial filter values', () => {
    const now = new Date('2026-06-15T10:00:00Z');
    expect(defaultFilterValues(filters, now)).toEqual([
      { dimension: 'activity.category', type: 'in', value: ['alpha'] },
      { dimension: 'activity.region', type: 'in', value: ['north'] },
      {
        dimension: 'activity.occurred_at',
        type: 'date_range',
        value: presetRange('this_month', now),
      },
    ]);
    expect(
      defaultFilterValues([
        {
          dimension: 'activity.occurred_at',
          type: 'date_range',
          label: 'Period',
          default: { from: '2026-01-01', to: '2026-01-31' },
        },
      ]),
    ).toEqual([
      {
        dimension: 'activity.occurred_at',
        type: 'date_range',
        value: { from: '2026-01-01', to: '2026-01-31' },
      },
    ]);
  });
});
