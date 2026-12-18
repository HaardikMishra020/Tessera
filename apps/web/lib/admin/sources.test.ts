import { describe, expect, it } from 'vitest';
import {
  defaultsOf,
  getAt,
  humanise,
  jsonSchemaForm,
  leafPaths,
  maskedPaths,
  scheduleSummary,
  setAt,
  variantDefaults,
  type UnionField,
} from './sources';

/** The shape `z.toJSONSchema` gives a connector like the REST one (discriminated unions as oneOf). */
const restLikeSchema: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    url: { type: 'string', format: 'uri', description: 'Absolute http(s) URL' },
    method: { default: 'GET', type: 'string', enum: ['GET', 'POST'] },
    headers: {
      type: 'object',
      propertyNames: { type: 'string' },
      additionalProperties: { type: 'string' },
    },
    body: { description: 'JSON body sent with POST requests' },
    auth: {
      default: { kind: 'none' },
      oneOf: [
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'none' } },
          required: ['kind'],
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'bearer' },
            token: { type: 'string', minLength: 1 },
          },
          required: ['kind', 'token'],
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'basic' },
            username: { type: 'string', minLength: 1 },
            password: { type: 'string' },
          },
          required: ['kind', 'username', 'password'],
        },
      ],
    },
    incremental: {
      type: 'object',
      properties: {
        param: { type: 'string', minLength: 1 },
        initial: { type: 'string' },
      },
      required: ['param'],
    },
    pageLimit: {
      default: 1000,
      type: 'integer',
      minimum: 1,
      maximum: 9007199254740991,
    },
    tags: { type: 'array', items: { type: 'string' } },
    verbose: { type: 'boolean', default: false },
  },
  required: ['url'],
};

const dbLikeSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    connectionString: { type: 'string', pattern: '^postgres(ql)?:\\/\\/' },
    mode: {
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'table' },
            schema: { default: 'public', type: 'string' },
            table: { type: 'string' },
          },
          required: ['kind', 'table'],
        },
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'query' }, sql: { type: 'string' } },
          required: ['kind', 'sql'],
        },
      ],
    },
    pageSize: { default: 1000, type: 'integer', minimum: 100, maximum: 10000 },
  },
  required: ['connectionString', 'mode'],
};

describe('jsonSchemaForm', () => {
  const fields = jsonSchemaForm(restLikeSchema, ['auth.token', 'auth.password']);
  const byName = Object.fromEntries(fields.map((f) => [f.name, f]));

  it('keeps the schema order and marks required fields', () => {
    expect(fields.map((f) => f.name)).toEqual([
      'url',
      'method',
      'headers',
      'body',
      'auth',
      'incremental',
      'pageLimit',
      'tags',
      'verbose',
    ]);
    expect(byName['url']).toMatchObject({ kind: 'string', required: true, label: 'URL' });
    expect(byName['method']).toMatchObject({ required: false });
  });

  it('renders enums as selects with their default', () => {
    expect(byName['method']).toMatchObject({
      kind: 'string',
      enumValues: ['GET', 'POST'],
      default: 'GET',
    });
  });

  it('turns a record of strings into a key/value editor and an unknown into JSON', () => {
    expect(byName['headers']).toMatchObject({ kind: 'record', valueKind: 'string' });
    expect(byName['body']).toMatchObject({
      kind: 'json',
      description: 'JSON body sent with POST requests',
    });
  });

  it('detects a discriminated union by the constant kind and strips it from the variants', () => {
    const auth = byName['auth'] as UnionField;
    expect(auth.kind).toBe('union');
    expect(auth.discriminator).toBe('kind');
    expect(auth.variants.map((v) => v.value)).toEqual(['none', 'bearer', 'basic']);
    expect(auth.variants[1]?.fields.map((f) => f.path)).toEqual(['auth.token']);
    expect(auth.variants[2]?.fields.map((f) => f.path)).toEqual(['auth.username', 'auth.password']);
    expect(auth.default).toEqual({ kind: 'none' });
  });

  it('flags secret paths inside union variants as password fields', () => {
    const auth = byName['auth'] as UnionField;
    const token = auth.variants[1]?.fields[0];
    const username = auth.variants[2]?.fields[0];
    const password = auth.variants[2]?.fields[1];
    expect(token).toMatchObject({ kind: 'string', secret: true });
    expect(username).toMatchObject({ kind: 'string', secret: false });
    expect(password).toMatchObject({ kind: 'string', secret: true });
  });

  it('nests objects as fieldsets with dotted paths', () => {
    expect(byName['incremental']).toMatchObject({ kind: 'object', required: false });
    expect(leafPaths([byName['incremental'] as never])).toEqual([
      'incremental.param',
      'incremental.initial',
    ]);
  });

  it('reads numeric bounds and ignores the safe-integer ceiling', () => {
    expect(byName['pageLimit']).toMatchObject({
      kind: 'number',
      integer: true,
      min: 1,
      default: 1000,
    });
    expect((byName['pageLimit'] as { max?: number }).max).toBeUndefined();
  });

  it('turns arrays of scalars into lists and booleans into checkboxes', () => {
    expect(byName['tags']).toMatchObject({ kind: 'list', itemKind: 'string' });
    expect(byName['verbose']).toMatchObject({ kind: 'boolean', default: false });
  });

  it('lists every leaf path including each variant', () => {
    expect(leafPaths(jsonSchemaForm(dbLikeSchema, ['connectionString']))).toEqual([
      'connectionString',
      'mode.kind',
      'mode.schema',
      'mode.table',
      'mode.sql',
      'pageSize',
    ]);
  });
});

describe('defaultsOf', () => {
  it('collects declared defaults and leaves optional fields without one out', () => {
    const fields = jsonSchemaForm(restLikeSchema, ['auth.token']);
    expect(defaultsOf(fields)).toEqual({
      method: 'GET',
      auth: { kind: 'none' },
      pageLimit: 1000,
      verbose: false,
    });
  });

  it('picks the first variant of a required union without a default', () => {
    const fields = jsonSchemaForm(dbLikeSchema, ['connectionString']);
    expect(defaultsOf(fields)).toEqual({
      mode: { kind: 'table', schema: 'public' },
      pageSize: 1000,
    });
  });

  it('builds a variant document from the discriminator and the variant defaults', () => {
    const mode = jsonSchemaForm(dbLikeSchema, []).find((f) => f.name === 'mode') as UnionField;
    const query = mode.variants.find((v) => v.value === 'query');
    expect(query && variantDefaults(mode, query)).toEqual({ kind: 'query' });
  });
});

describe('dotted paths', () => {
  it('reads and writes nested values and removes empty parents', () => {
    const doc = setAt({}, 'auth.token', 'abc');
    expect(doc).toEqual({ auth: { token: 'abc' } });
    expect(getAt(doc, 'auth.token')).toBe('abc');
    expect(getAt(doc, 'auth.missing.deeper')).toBeUndefined();
    expect(setAt(doc, 'auth.token', undefined)).toEqual({});
    expect(setAt({ auth: { kind: 'basic', token: 'x' } }, 'auth.token', undefined)).toEqual({
      auth: { kind: 'basic' },
    });
  });

  it('finds secret paths still carrying the mask', () => {
    expect(
      maskedPaths({ auth: { kind: 'bearer', token: '••••••••' } }, ['auth.token', 'auth.password']),
    ).toEqual(['auth.token']);
  });
});

describe('scheduleSummary', () => {
  it('names each kind', () => {
    expect(scheduleSummary({ kind: 'manual', paused: false })).toBe('Manual');
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 15, paused: false })).toBe(
      'Every 15 min',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 60, paused: false })).toBe(
      'Every hour',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 1440, paused: false })).toBe(
      'Every day',
    );
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 180, paused: false })).toBe(
      'Every 3 hours',
    );
    expect(
      scheduleSummary({
        kind: 'cron',
        expression: '0 * * * *',
        timezone: 'Europe/London',
        paused: false,
      }),
    ).toBe('Cron 0 * * * * (Europe/London)');
  });

  it('says Paused whatever the kind', () => {
    expect(scheduleSummary({ kind: 'interval', everyMinutes: 5, paused: true })).toBe('Paused');
    expect(scheduleSummary({ kind: 'manual', paused: true })).toBe('Paused');
  });
});

describe('humanise', () => {
  it('splits camel case and spells acronyms', () => {
    expect(humanise('recordsPath')).toBe('Records path');
    expect(humanise('idField')).toBe('ID field');
    expect(humanise('statementTimeoutMs')).toBe('Statement timeout (ms)');
    expect(humanise('next_url')).toBe('Next URL');
    expect(humanise('sql')).toBe('SQL');
  });
});
