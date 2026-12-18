import { describe, expect, it } from 'vitest';
import { postgresConfigSchema } from '../src/config';
import { describeFailure } from '../src/errors';
import {
  fullRefreshStatement,
  incrementalStatement,
  probeStatement,
  quoteIdentifier,
  sourceExpression,
} from '../src/sql';
import { rowExternalId, rowToPayload, toJsonSafe } from '../src/values';

const connectionString = 'postgres://reader:s3cret@db.internal:6543/analytics';

function config(patch: Record<string, unknown>) {
  return postgresConfigSchema.parse({
    connectionString,
    mode: { kind: 'table', table: 'activity' },
    ...patch,
  });
}

describe('generated SQL', () => {
  it('quotes every identifier and wraps a query as a subquery', () => {
    expect(quoteIdentifier('Activity')).toBe('"Activity"');
    expect(sourceExpression({ kind: 'table', schema: 'ops', table: 'activity' })).toBe(
      '"ops"."activity"',
    );
    expect(sourceExpression({ kind: 'query', sql: 'SELECT 1 AS n' })).toBe('(SELECT 1 AS n)');
    expect(probeStatement({ kind: 'query', sql: 'SELECT 1 AS n' })).toEqual({
      text: 'SELECT src.* FROM (SELECT 1 AS n) AS src LIMIT 0',
      params: [],
    });
  });

  it('pages a full refresh by offset, ordered by the id column or the first column', () => {
    expect(fullRefreshStatement(config({}), 2000)).toEqual({
      text: 'SELECT src.* FROM "public"."activity" AS src ORDER BY 1 LIMIT $1 OFFSET $2',
      params: [1000, 2000],
    });
    expect(fullRefreshStatement(config({ idColumn: 'id', pageSize: 500 }), 0).text).toBe(
      'SELECT src.* FROM "public"."activity" AS src ORDER BY src."id" LIMIT $1 OFFSET $2',
    );
  });

  it('with an id column, pages incrementally by keyset on (cursor, id)', () => {
    const c = config({ cursorColumn: 'recorded_at', idColumn: 'id' });
    const select =
      'SELECT src.*, src."recorded_at"::text AS "__tessera_cursor" FROM "public"."activity" AS src';
    expect(
      incrementalStatement(c, 'recorded_at', {
        lowerBound: null,
        lastCursor: null,
        lastId: null,
        offset: 0,
      }),
    ).toEqual({
      text: `${select} WHERE src."recorded_at" IS NOT NULL ORDER BY src."recorded_at", src."id" LIMIT $1`,
      params: [1000],
    });
    expect(
      incrementalStatement(c, 'recorded_at', {
        lowerBound: '2026-01-01 00:00:00+00',
        lastCursor: null,
        lastId: null,
        offset: 0,
      }),
    ).toEqual({
      text: `${select} WHERE src."recorded_at" IS NOT NULL AND src."recorded_at" > $1 ORDER BY src."recorded_at", src."id" LIMIT $2`,
      params: ['2026-01-01 00:00:00+00', 1000],
    });
    expect(
      incrementalStatement(c, 'recorded_at', {
        lowerBound: '2026-01-01 00:00:00+00',
        lastCursor: '2026-01-02 00:00:00+00',
        lastId: '42',
        offset: 1000,
      }),
    ).toEqual({
      text: `${select} WHERE src."recorded_at" IS NOT NULL AND (src."recorded_at" > $1 OR (src."recorded_at" = $1 AND src."id" > $2)) ORDER BY src."recorded_at", src."id" LIMIT $3`,
      params: ['2026-01-02 00:00:00+00', '42', 1000],
    });
  });

  it('without an id column, pages incrementally by offset above the stored lower bound', () => {
    const c = config({ cursorColumn: 'recorded_at', pageSize: 100 });
    expect(
      incrementalStatement(c, 'recorded_at', {
        lowerBound: '7',
        lastCursor: '9',
        lastId: null,
        offset: 200,
      }),
    ).toEqual({
      text: 'SELECT src.*, src."recorded_at"::text AS "__tessera_cursor" FROM "public"."activity" AS src WHERE src."recorded_at" IS NOT NULL AND src."recorded_at" > $1 ORDER BY src."recorded_at" LIMIT $2 OFFSET $3',
      params: ['7', 100, 200],
    });
  });
});

describe('row conversion', () => {
  it('makes payloads JSON-safe and strips the cursor alias', () => {
    const buffer = Buffer.from('hi');
    const row = {
      id: 7n,
      at: new Date('2026-03-04T05:06:07.000Z'),
      blob: buffer,
      amount: '12.50',
      ratio: Number.POSITIVE_INFINITY,
      tags: ['a', new Date('2026-01-01T00:00:00.000Z')],
      meta: { nested: 1n },
      nothing: undefined,
      __tessera_cursor: '2026-03-04 05:06:07+00',
    };
    expect(rowToPayload(row)).toEqual({
      id: '7',
      at: '2026-03-04T05:06:07.000Z',
      blob: buffer.toString('base64'),
      amount: '12.50',
      ratio: 'Infinity',
      tags: ['a', '2026-01-01T00:00:00.000Z'],
      meta: { nested: '1' },
      nothing: null,
    });
    expect(toJsonSafe(new Date(Number.NaN))).toBeNull();
  });

  it('derives the external id from the id column as text', () => {
    expect(rowExternalId({ id: 42 }, 'id')).toBe('42');
    expect(rowExternalId({ id: 42n }, 'id')).toBe('42');
    expect(rowExternalId({ id: 'a-b' }, 'id')).toBe('a-b');
    expect(rowExternalId({ id: null }, 'id')).toBeNull();
    expect(rowExternalId({ id: 42 }, undefined)).toBeNull();
  });
});

describe('describeFailure', () => {
  const options = { connectionString, statementTimeoutMs: 1500 };
  const pgError = (code: string, message: string) =>
    Object.assign(new Error(message), { code, severity: 'ERROR' });

  it('gives one sentence per failure class without the connection string', () => {
    expect(describeFailure(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), options)).toBe(
      'Connection refused at db.internal:6543/analytics; check that the database accepts connections from this host.',
    );
    expect(describeFailure(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), options)).toBe(
      'The host db.internal could not be resolved.',
    );
    expect(
      describeFailure(Object.assign(new Error('x'), { code: 'CONNECT_TIMEOUT' }), options),
    ).toBe('Connecting to db.internal:6543/analytics timed out.');
    expect(describeFailure(pgError('28P01', 'password authentication failed'), options)).toBe(
      'Authentication failed: the database rejected the user name or password.',
    );
    expect(describeFailure(pgError('42P01', 'relation "public.x" does not exist'), options)).toBe(
      'Relation "public.x" does not exist.',
    );
    expect(describeFailure(pgError('57014', 'canceling statement'), options)).toBe(
      'The query exceeded the statement timeout of 1500 ms.',
    );
    expect(describeFailure(pgError('25006', 'cannot execute DELETE'), options)).toBe(
      'The query attempted to modify data; the connector only runs read-only statements.',
    );
    expect(describeFailure(pgError('42601', 'syntax error at or near "FORM"'), options)).toBe(
      'The query is not valid SQL: syntax error at or near "FORM".',
    );
    expect(describeFailure(pgError('XX000', 'internal'), options)).toBe(
      'Database error XX000: internal.',
    );
  });

  it('scrubs the password and the full connection string from unknown errors', () => {
    const leaky = new Error(`could not connect using ${connectionString} (password s3cret)`);
    const message = describeFailure(leaky, options);
    expect(message).not.toContain('s3cret');
    expect(message).not.toContain(connectionString);
    expect(message).toBe('Could not connect using [connection string] (password [password]).');
    expect(describeFailure('boom', options)).toBe('Boom.');
  });
});
