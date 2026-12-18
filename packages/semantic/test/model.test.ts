import { describe, expect, it } from 'vitest';
import { buildModel, SemanticModelError, type SemanticModelDefinition } from '../src';
import { definition, model } from './fixture';

type Mutable = {
  entityType: SemanticModelDefinition['entityTypes'][number];
  party: SemanticModelDefinition['entityTypes'][number];
  dimension: SemanticModelDefinition['dimensions'][number];
  relation: SemanticModelDefinition['relations'][number];
  referenceField: SemanticModelDefinition['entityTypes'][number]['fields'][number];
};

/** Clone the fixture and hand the mutator the parts tests poke at, without non-null assertions. */
function withChanges(
  change: (d: SemanticModelDefinition, parts: Mutable) => void,
): SemanticModelDefinition {
  const copy = structuredClone(definition);
  const [entityType, party] = copy.entityTypes;
  const [dimension] = copy.dimensions;
  const [relation] = copy.relations;
  const referenceField = entityType?.fields.find((f) => f.type === 'reference');
  if (!entityType || !party || !dimension || !relation || !referenceField)
    throw new Error('fixture changed');
  change(copy, { entityType, party, dimension, relation, referenceField });
  return copy;
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof SemanticModelError) return e.code;
    throw e;
  }
  return undefined;
}

describe('buildModel', () => {
  it('indexes entity types, dimensions, metrics and relations by key', () => {
    expect(model.entityTypesByKey.get('party')?.name).toBe('Party');
    expect(model.dimensionsByKey.get('party.region')?.field.type).toBe('category');
    const total = model.metricsByKey.get('total_amount');
    expect(total?.kind).toBe('aggregate');
    const avg = model.metricsByKey.get('avg_amount');
    expect(avg?.kind === 'formula' && avg.references).toEqual(['total_amount', 'activity_count']);
    expect(model.relationsByFromField.get('activity.counterparty')?.to.key).toBe('party');
  });

  it('rejects duplicate keys', () => {
    expect(
      errorCode(() => buildModel(withChanges((d, p) => d.dimensions.push({ ...p.dimension })))),
    ).toBe('duplicate_key');
    expect(
      errorCode(() => buildModel(withChanges((d, p) => d.entityTypes.push({ ...p.party })))),
    ).toBe('duplicate_key');
  });

  it('rejects dangling references', () => {
    expect(
      errorCode(() => buildModel(withChanges((_d, p) => (p.dimension.entityType = 'nope')))),
    ).toBe('unknown_entity_type');
    expect(errorCode(() => buildModel(withChanges((_d, p) => (p.dimension.field = 'nope'))))).toBe(
      'unknown_field',
    );
    expect(
      errorCode(() => buildModel(withChanges((_d, p) => (p.relation.toEntity = 'nope')))),
    ).toBe('unknown_entity_type');
    expect(
      errorCode(() => buildModel(withChanges((_d, p) => (p.entityType.timeField = 'nope')))),
    ).toBe('unknown_field');
    expect(
      errorCode(() => buildModel(withChanges((_d, p) => (p.referenceField.referenceTo = 'nope')))),
    ).toBe('unknown_entity_type');
  });

  it('rejects dimensions on location and attachment fields', () => {
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.dimensions.push({ key: 'x', name: 'x', entityType: 'activity', field: 'place' }),
          ),
        ),
      ),
    ).toBe('invalid_dimension');
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.dimensions.push({ key: 'x', name: 'x', entityType: 'activity', field: 'scan' }),
          ),
        ),
      ),
    ).toBe('invalid_dimension');
  });

  it('rejects metrics with the wrong field type or a missing field', () => {
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.metrics.push({
              key: 'x',
              name: 'x',
              entityType: 'activity',
              aggregation: 'sum',
              field: 'note',
            }),
          ),
        ),
      ),
    ).toBe('invalid_metric');
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.metrics.push({ key: 'x', name: 'x', entityType: 'activity', aggregation: 'avg' }),
          ),
        ),
      ),
    ).toBe('invalid_metric');
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.metrics.push({
              key: 'x',
              name: 'x',
              entityType: 'activity',
              aggregation: 'min',
              field: 'flagged',
            }),
          ),
        ),
      ),
    ).toBe('invalid_metric');
  });

  it('rejects metric filters on dimensions of another entity type', () => {
    expect(
      errorCode(() =>
        buildModel(
          withChanges((d) =>
            d.metrics.push({
              key: 'x',
              name: 'x',
              entityType: 'activity',
              aggregation: 'count',
              filters: [{ ref: 'party.region', op: 'eq', value: 'a' }],
            }),
          ),
        ),
      ),
    ).toBe('invalid_metric');
  });

  it('rejects relations that are not reference fields or point elsewhere', () => {
    expect(errorCode(() => buildModel(withChanges((_d, p) => (p.relation.field = 'note'))))).toBe(
      'invalid_relation',
    );
    expect(
      errorCode(() => buildModel(withChanges((_d, p) => (p.relation.toEntity = 'activity')))),
    ).toBe('invalid_relation');
  });

  it('rejects bad formulas', () => {
    const push = (formula: string) =>
      withChanges((d) => d.metrics.push({ key: 'f', name: 'f', formula }));
    expect(errorCode(() => buildModel(push('total_amount /')))).toBe('invalid_formula');
    expect(errorCode(() => buildModel(push('total_amount + nope')))).toBe('invalid_formula');
    expect(errorCode(() => buildModel(push('avg_amount * 2')))).toBe('invalid_formula');
    expect(errorCode(() => buildModel(push('1 + 2')))).toBe('invalid_formula');
    expect(errorCode(() => buildModel(push('total_amount; drop')))).toBe('invalid_formula');
  });
});
