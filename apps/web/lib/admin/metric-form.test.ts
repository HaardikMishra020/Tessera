import { metricSchema } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import {
  fieldsForAggregation,
  filterValueShape,
  insertAtCursor,
  parseFilterValue,
  setAggregation,
  setFilterOp,
  setFormatKind,
  setMetricEntityType,
  suggestDimensionKey,
  switchMetricKind,
  updateDimension,
  type PickerEntityType,
} from './metric-form';

const thing: PickerEntityType = {
  key: 'thing',
  name: 'Thing',
  fields: [
    { key: 'ref', name: 'Ref', type: 'text' },
    { key: 'on', name: 'On', type: 'date' },
    { key: 'cost', name: 'Cost', type: 'money' },
    { key: 'units', name: 'Units', type: 'integer' },
    { key: 'status', name: 'Status', type: 'category' },
  ],
};
const other: PickerEntityType = {
  key: 'other',
  name: 'Other',
  fields: [{ key: 'label', name: 'Label', type: 'text' }],
};

describe('fieldsForAggregation', () => {
  const keys = (aggregation: string | undefined) =>
    fieldsForAggregation(thing.fields, aggregation).map((f) => f.key);

  it('offers only numeric fields for sum and avg', () => {
    expect(keys('sum')).toEqual(['cost', 'units']);
    expect(keys('avg')).toEqual(['cost', 'units']);
  });

  it('offers ordered fields for min and max and countable ones for count_distinct', () => {
    expect(keys('min')).toEqual(['on', 'cost', 'units']);
    expect(keys('count_distinct')).toEqual(['ref', 'on', 'units', 'status']);
  });

  it('offers nothing for count, which takes no field', () => {
    expect(keys('count')).toEqual([]);
    expect(keys(undefined)).toEqual([]);
  });
});

describe('aggregate metric', () => {
  it('drops a field the new aggregation does not accept, and the field for count', () => {
    const base = {
      key: 'm',
      name: 'M',
      entityType: 'thing',
      aggregation: 'count_distinct',
      field: 'ref',
    };
    expect(setAggregation(base, 'sum', thing)).not.toHaveProperty('field');
    expect(setAggregation({ ...base, field: 'units' }, 'sum', thing).field).toBe('units');
    expect(setAggregation({ ...base, field: 'units' }, 'count', thing)).not.toHaveProperty('field');
  });

  it('drops a field the new entity type does not have', () => {
    const base = { key: 'm', name: 'M', entityType: 'thing', aggregation: 'sum', field: 'cost' };
    expect(setMetricEntityType(base, 'other', [thing, other])).not.toHaveProperty('field');
    expect(setMetricEntityType(base, 'thing', [thing, other]).field).toBe('cost');
  });

  it('switches between aggregate and formula, keeping key, name and format', () => {
    const aggregate = {
      key: 'm',
      name: 'M',
      entityType: 'thing',
      aggregation: 'sum',
      field: 'cost',
      filters: [{ ref: 'thing.status', op: 'eq', value: 'pass' }],
      format: { kind: 'money', currency: 'GBP' },
    };
    const formula = switchMetricKind(aggregate, 'formula');
    expect(formula).toEqual({ key: 'm', name: 'M', formula: '', format: aggregate.format });
    expect(switchMetricKind(formula, 'aggregate')).toEqual({
      key: 'm',
      name: 'M',
      entityType: '',
      aggregation: 'count',
      format: aggregate.format,
    });
    expect(metricSchema.safeParse({ ...formula, formula: 'a / b' }).success).toBe(true);
  });
});

describe('insertAtCursor', () => {
  it('inserts at the cursor and replaces a selection', () => {
    expect(insertAtCursor('a /  * 2', 'b', 4)).toEqual({ text: 'a / b * 2', cursor: 5 });
    expect(insertAtCursor('a + old', 'new', 4, 7)).toEqual({ text: 'a + new', cursor: 7 });
  });

  it('clamps a cursor outside the text', () => {
    expect(insertAtCursor('a', 'b', 10)).toEqual({ text: 'ab', cursor: 2 });
    expect(insertAtCursor('', 'm', 0)).toEqual({ text: 'm', cursor: 1 });
  });
});

describe('filters', () => {
  it('picks the value input by operator', () => {
    expect(filterValueShape('is_null')).toBe('none');
    expect(filterValueShape('is_not_null')).toBe('none');
    expect(filterValueShape('in')).toBe('list');
    expect(filterValueShape('between')).toBe('range');
    expect(filterValueShape('gte')).toBe('single');
  });

  it('reshapes the value when the operator changes', () => {
    const eq = { ref: 'd', op: 'eq', value: 'x' };
    expect(setFilterOp(eq, 'in')).toEqual({ ref: 'd', op: 'in', value: ['x'] });
    expect(setFilterOp(eq, 'between')).toEqual({ ref: 'd', op: 'between', value: ['x', ''] });
    expect(setFilterOp(eq, 'is_null')).toEqual({ ref: 'd', op: 'is_null' });
    expect(setFilterOp({ ref: 'd', op: 'in', value: [1, 2] }, 'gt')).toEqual({
      ref: 'd',
      op: 'gt',
      value: 1,
    });
  });

  it('reads plain numbers as numbers and keeps codes as text', () => {
    expect(parseFilterValue('12.5')).toBe(12.5);
    expect(parseFilterValue('-3')).toBe(-3);
    expect(parseFilterValue('007')).toBe('007');
    expect(parseFilterValue('pass')).toBe('pass');
  });
});

describe('format', () => {
  it('keeps a currency only for money and removes an empty format', () => {
    expect(setFormatKind({ kind: 'money', currency: 'GBP', decimals: 2 }, 'number')).toEqual({
      kind: 'number',
      decimals: 2,
    });
    expect(setFormatKind(undefined, 'money')).toEqual({ kind: 'money' });
    expect(setFormatKind({ kind: 'money' }, '')).toBeUndefined();
  });
});

describe('dimension key suggestion', () => {
  const types = [thing, other];

  it('suggests entity_type.field', () => {
    expect(suggestDimensionKey('thing', 'status')).toBe('thing.status');
    expect(suggestDimensionKey('thing', '')).toBe('');
  });

  it('follows the suggestion until the person types a key, and fills the name', () => {
    let doc = { key: '', name: '', entityType: '', field: '' };
    doc = updateDimension(doc, { entityType: 'thing' }, types);
    doc = updateDimension(doc, { field: 'status' }, types);
    expect(doc).toEqual({
      key: 'thing.status',
      name: 'Status',
      entityType: 'thing',
      field: 'status',
    });
    doc = updateDimension(doc, { field: 'ref' }, types);
    expect(doc.key).toBe('thing.ref');
    expect(doc.name).toBe('Ref');

    const typed = updateDimension({ ...doc, key: 'mine', name: 'Mine' }, { field: 'on' }, types);
    expect(typed.key).toBe('mine');
    expect(typed.name).toBe('Mine');
  });

  it('clears a field the new entity type lacks', () => {
    const doc = { key: 'thing.ref', name: 'Ref', entityType: 'thing', field: 'ref' };
    expect(updateDimension(doc, { entityType: 'other' }, types)).toEqual({
      key: '',
      name: '',
      entityType: 'other',
      field: '',
    });
  });
});
