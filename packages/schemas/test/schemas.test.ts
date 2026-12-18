import { describe, expect, it } from 'vitest';
import {
  ARCHETYPES,
  SCHEMA_REGISTRY,
  entityTypeSchema,
  jsonSchemaOfZod,
  semanticQuerySchema,
  type SchemaName,
} from '../src/index';
import { FIXTURES } from './fixtures';

describe('every schema has passing and failing fixtures (T1.5)', () => {
  for (const name of Object.keys(SCHEMA_REGISTRY) as SchemaName[]) {
    const schema = SCHEMA_REGISTRY[name];
    const fixtures = FIXTURES[name];
    it(`${name}: accepts ${fixtures.valid.length} valid fixtures`, () => {
      expect(fixtures.valid.length).toBeGreaterThan(0);
      for (const input of fixtures.valid) {
        const result = schema.safeParse(input);
        expect(result.success, result.success ? '' : JSON.stringify(result.error.issues)).toBe(
          true,
        );
      }
    });
    it(`${name}: rejects ${fixtures.invalid.length} invalid fixtures`, () => {
      expect(fixtures.invalid.length).toBeGreaterThan(0);
      for (const input of fixtures.invalid) {
        expect(schema.safeParse(input).success, `should reject ${JSON.stringify(input)}`).toBe(
          false,
        );
      }
    });
  }
});

describe('archetypes', () => {
  it('ship four valid templates whose natural keys and time fields exist', () => {
    expect(Object.keys(ARCHETYPES).sort()).toEqual(['document', 'item', 'party', 'transaction']);
    for (const a of Object.values(ARCHETYPES)) {
      const asEntityType = entityTypeSchema.safeParse({ ...a, archetype: a.key });
      expect(asEntityType.success, a.key).toBe(true);
    }
  });
});

describe('defaults', () => {
  it('fills query defaults so consumers see arrays', () => {
    const q = semanticQuerySchema.parse({ metrics: ['x'] });
    expect(q.dimensions).toEqual([]);
    expect(q.filters).toEqual([]);
  });
});

describe('jsonSchemaOfZod (T4.3)', () => {
  it('gives the input JSON Schema of any Zod schema, defaults included', () => {
    expect(jsonSchemaOfZod(semanticQuerySchema)).toMatchObject({
      type: 'object',
      properties: { metrics: { type: 'array', default: [] }, limit: { type: 'integer' } },
    });
  });
});
