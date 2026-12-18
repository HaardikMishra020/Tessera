import { describe, expect, it } from 'vitest';
import { compile, postgresJsonbDialect, semanticCacheKeys } from '../src';
import { ACTIVITY_TYPE_ID, model, PARTY_TYPE_ID } from './fixture';

describe('compile: entity types a query reads (R1.29)', () => {
  it('lists the root alone when nothing is joined', () => {
    const compiled = compile(
      { metrics: ['total_amount'], dimensions: ['activity.category'], filters: [] },
      model,
      postgresJsonbDialect,
    );
    expect(compiled.entityTypeIds).toEqual([ACTIVITY_TYPE_ID]);
  });

  it('lists the root first and each joined type once', () => {
    const compiled = compile(
      {
        metrics: ['total_amount'],
        dimensions: ['party.region', 'party.name'],
        filters: [{ ref: 'party.name', op: 'contains', value: 'co' }],
      },
      model,
      postgresJsonbDialect,
    );
    expect(compiled.entityTypeIds).toEqual([ACTIVITY_TYPE_ID, PARTY_TYPE_ID]);
  });
});

describe('semanticCacheKeys', () => {
  it('carries the tenant id in every key', () => {
    expect(semanticCacheKeys.version('t1', 'e1')).toBe('tessera:semantic:v:t1:e1');
    expect(semanticCacheKeys.result('t1', 'abc')).toBe('tessera:semantic:q:t1:abc');
  });
});
