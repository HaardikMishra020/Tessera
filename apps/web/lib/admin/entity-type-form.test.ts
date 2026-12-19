import { entityTypeSchema } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import {
  addField,
  applyArchetype,
  deleteField,
  EMPTY_ENTITY_TYPE,
  formatSynonyms,
  newField,
  parseSynonyms,
  setFieldType,
  timeFieldCandidates,
  toggleNaturalKey,
  updateField,
  withCategoryOptions,
  withFieldType,
  type EntityTypeDoc,
} from './entity-type-form';

const doc: EntityTypeDoc = {
  key: 'thing',
  name: 'Thing',
  fields: [
    { key: 'ref', name: 'Ref', type: 'text', required: true },
    { key: 'on', name: 'On', type: 'date' },
    { key: 'cost', name: 'Cost', type: 'money', currency: 'GBP' },
  ],
  naturalKey: ['ref'],
  timeField: 'on',
};

describe('withFieldType', () => {
  it('drops the options of the old type', () => {
    expect(withFieldType({ key: 'a', name: 'A', type: 'money', currency: 'GBP' }, 'text')).toEqual({
      key: 'a',
      name: 'A',
      type: 'text',
    });
    expect(
      withFieldType(
        { key: 'a', name: 'A', type: 'category', options: { values: ['x'], synonyms: {} } },
        'quantity',
      ),
    ).toEqual({ key: 'a', name: 'A', type: 'quantity' });
    expect(
      withFieldType({ key: 'a', name: 'A', type: 'reference', referenceTo: 'other' }, 'integer'),
    ).toEqual({ key: 'a', name: 'A', type: 'integer' });
  });

  it('keeps the options of the type it stays and members the form has no input for', () => {
    expect(
      withFieldType(
        { key: 'a', name: 'A', type: 'money', currency: 'EUR', sensitive: true },
        'money',
      ),
    ).toEqual({ key: 'a', name: 'A', type: 'money', currency: 'EUR', sensitive: true });
  });
});

describe('field list', () => {
  it('adds a field with an unused key', () => {
    expect(newField([{ key: 'field_2', name: 'x', type: 'text' }]).key).toBe('field_3');
    expect(newField([{ key: 'field_1', name: 'x', type: 'text' }]).key).toBe('field_2');
    expect(addField(doc).fields).toHaveLength(4);
  });

  it('carries a renamed key into the natural key and the time field', () => {
    const renamed = updateField(updateField(doc, 0, { ...doc.fields[0]!, key: 'code' }), 1, {
      ...doc.fields[1]!,
      key: 'seen_on',
    });
    expect(renamed.naturalKey).toEqual(['code']);
    expect(renamed.timeField).toBe('seen_on');
  });

  it('removes a deleted field from the natural key and the time field', () => {
    const without = deleteField(deleteField(doc, 1), 0);
    expect(without.fields.map((f) => f.key)).toEqual(['cost']);
    expect(without.naturalKey).toEqual([]);
    expect(without).not.toHaveProperty('timeField');
  });

  it('unsets the time field when its field stops being a date', () => {
    expect(setFieldType(doc, 1, 'text')).not.toHaveProperty('timeField');
    expect(setFieldType(doc, 1, 'timestamp').timeField).toBe('on');
  });

  it('keeps the natural key in field order', () => {
    expect(toggleNaturalKey(toggleNaturalKey(doc, 'cost', true), 'on', true).naturalKey).toEqual([
      'ref',
      'on',
      'cost',
    ]);
    expect(toggleNaturalKey(doc, 'ref', false).naturalKey).toEqual([]);
  });

  it('offers only date and timestamp fields as time field', () => {
    expect(timeFieldCandidates(doc.fields).map((f) => f.key)).toEqual(['on']);
  });
});

describe('category options', () => {
  it('parses and formats synonym lines', () => {
    expect(parseSynonyms('y = yes\n n=no \nbad line\n = x')).toEqual({ y: 'yes', n: 'no' });
    expect(formatSynonyms({ y: 'yes', n: 'no' })).toBe('y = yes\nn = no');
  });

  it('removes empty options', () => {
    const field = { key: 's', name: 'S', type: 'category' };
    expect(withCategoryOptions(field, { values: [], synonyms: {} })).toEqual(field);
    expect(withCategoryOptions(field, { values: ['pass'] })).toEqual({
      ...field,
      options: { values: ['pass'], synonyms: {} },
    });
  });
});

describe('applyArchetype', () => {
  const archetype = {
    key: 'party',
    name: 'Party',
    description: 'Someone',
    fields: [{ key: 'identifier', name: 'Identifier', type: 'text', required: true }],
    naturalKey: ['identifier'],
  };

  it('fills fields and empty key, name and description', () => {
    const next = applyArchetype({ ...EMPTY_ENTITY_TYPE, timeField: 'gone' }, archetype);
    expect(next).toMatchObject({
      key: 'party',
      name: 'Party',
      description: 'Someone',
      archetype: 'party',
      naturalKey: ['identifier'],
    });
    expect(next).not.toHaveProperty('timeField');
    expect(entityTypeSchema.safeParse(next).success).toBe(true);
  });

  it('keeps a key and name the person typed', () => {
    const next = applyArchetype({ ...EMPTY_ENTITY_TYPE, key: 'mine', name: 'Mine' }, archetype);
    expect(next.key).toBe('mine');
    expect(next.name).toBe('Mine');
  });
});
