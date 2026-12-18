import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { dropNulls, toStrictJsonSchema, type JsonSchema } from '../src/strict-schema';

describe('toStrictJsonSchema', () => {
  const cases: Array<{ name: string; input: JsonSchema; expected: JsonSchema }> = [
    {
      name: 'lists every property as required and closes the object',
      input: {
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'number' } },
        required: ['a'],
      },
      expected: {
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: ['number', 'null'] } },
        required: ['a', 'b'],
        additionalProperties: false,
      },
    },
    {
      name: 'adds null to an optional enum',
      input: { type: 'object', properties: { c: { type: 'string', enum: ['x', 'y'] } } },
      expected: {
        type: 'object',
        properties: { c: { type: ['string', 'null'], enum: ['x', 'y', null] } },
        required: ['c'],
        additionalProperties: false,
      },
    },
    {
      name: 'extends a type list and leaves an already nullable optional alone',
      input: {
        type: 'object',
        properties: { d: { type: ['string', 'number'] }, e: { type: ['string', 'null'] } },
      },
      expected: {
        type: 'object',
        properties: { d: { type: ['string', 'number', 'null'] }, e: { type: ['string', 'null'] } },
        required: ['d', 'e'],
        additionalProperties: false,
      },
    },
    {
      name: 'wraps an optional $ref and appends null to an optional anyOf',
      input: {
        type: 'object',
        properties: {
          f: { $ref: '#/$defs/thing' },
          g: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
        },
        $defs: {
          thing: { type: 'object', properties: { h: { type: 'boolean' } }, required: ['h'] },
        },
      },
      expected: {
        type: 'object',
        properties: {
          f: { anyOf: [{ $ref: '#/$defs/thing' }, { type: 'null' }] },
          g: { anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }] },
        },
        required: ['f', 'g'],
        additionalProperties: false,
        $defs: {
          thing: {
            type: 'object',
            properties: { h: { type: 'boolean' } },
            required: ['h'],
            additionalProperties: false,
          },
        },
      },
    },
    {
      name: 'recurses into array items and turns oneOf into anyOf',
      input: {
        type: 'array',
        items: {
          type: 'object',
          properties: { i: { oneOf: [{ type: 'string' }, { type: 'number' }] } },
          required: ['i'],
        },
      },
      expected: {
        type: 'array',
        items: {
          type: 'object',
          properties: { i: { anyOf: [{ type: 'string' }, { type: 'number' }] } },
          required: ['i'],
          additionalProperties: false,
        },
      },
    },
    {
      name: 'moves validation-only keywords into the description and drops annotations',
      input: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: {
          n: { type: 'number', minimum: 0, maximum: 1, description: 'Confidence', default: 1 },
          s: { type: 'string', format: 'date' },
        },
        required: ['n', 's'],
        additionalProperties: true,
      },
      expected: {
        type: 'object',
        properties: {
          n: { type: 'number', description: 'Confidence (minimum: 0, maximum: 1)' },
          s: { type: 'string', description: '(format: "date")' },
        },
        required: ['n', 's'],
        additionalProperties: false,
      },
    },
  ];
  for (const c of cases)
    it(c.name, () => {
      expect(toStrictJsonSchema(c.input)).toEqual(c.expected);
    });

  it('refuses an open map, which strict mode cannot express', () => {
    expect(() =>
      toStrictJsonSchema({
        type: 'object',
        properties: { m: { type: 'object', additionalProperties: { type: 'string' } } },
      }),
    ).toThrow(/open map at #\/properties\/m/);
  });

  it('accepts what Zod generates for an extraction schema', () => {
    const schema = z.toJSONSchema(
      z.object({
        records: z.array(
          z.object({
            fields: z.object({ label: z.string(), amount: z.number().optional() }),
            confidence: z.number().min(0).max(1),
          }),
        ),
      }),
      { io: 'output' },
    ) as JsonSchema;
    const strict = toStrictJsonSchema(schema);
    const fields = (
      ((strict['properties'] as JsonSchema)['records'] as JsonSchema)['items'] as JsonSchema
    )['properties'] as JsonSchema;
    expect((fields['fields'] as JsonSchema)['required']).toEqual(['label', 'amount']);
    expect(strict['$schema']).toBeUndefined();
  });
});

describe('dropNulls', () => {
  const original: JsonSchema = {
    type: 'object',
    properties: {
      req: { type: 'string' },
      opt: { type: 'string' },
      nullableReq: { type: ['string', 'null'] },
      nullableOpt: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      list: {
        type: 'array',
        items: { $ref: '#/$defs/item' },
      },
      either: {
        anyOf: [{ type: 'string' }, { type: 'object', properties: { x: { type: 'number' } } }],
      },
    },
    required: ['req', 'nullableReq'],
    $defs: { item: { type: 'object', properties: { y: { type: 'number' } } } },
  };
  const cases: Array<{ name: string; input: unknown; expected: unknown }> = [
    {
      name: 'removes null for an optional property',
      input: { req: 'a', opt: null, nullableReq: null },
      expected: { req: 'a', nullableReq: null },
    },
    {
      name: 'keeps null where the original schema allows it',
      input: { req: 'a', nullableReq: null, nullableOpt: null },
      expected: { req: 'a', nullableReq: null, nullableOpt: null },
    },
    {
      name: 'follows $ref into array items',
      input: { req: 'a', nullableReq: 'b', list: [{ y: null }, { y: 2 }] },
      expected: { req: 'a', nullableReq: 'b', list: [{}, { y: 2 }] },
    },
    {
      name: 'picks the anyOf branch that fits the value',
      input: { req: 'a', nullableReq: 'b', either: { x: null } },
      expected: { req: 'a', nullableReq: 'b', either: {} },
    },
    { name: 'leaves scalars untouched', input: 'text', expected: 'text' },
  ];
  for (const c of cases)
    it(c.name, () => {
      expect(dropNulls(c.input, original)).toEqual(c.expected);
    });
});
