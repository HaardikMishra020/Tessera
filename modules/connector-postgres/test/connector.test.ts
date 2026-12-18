import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { validateModuleManifest } from '@tessera/core';
import type { FetchPage } from '@tessera/connector-sdk';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  manifest,
  postgresConfigSchema,
  postgresConnector,
  type PostgresConnectorConfigInput,
} from '../src/index';

let container: StartedPostgreSqlContainer;
let admin: Sql;
let connectionString: string;

async function collect(input: PostgresConnectorConfigInput, checkpoint: unknown = null) {
  const config = postgresConfigSchema.parse(input);
  const pages: FetchPage[] = [];
  for await (const page of postgresConnector.fetch(config, 'default', checkpoint)) pages.push(page);
  return pages;
}

function records(pages: FetchPage[]) {
  return pages.flatMap((p) => p.records);
}

async function failure(input: PostgresConnectorConfigInput): Promise<unknown> {
  try {
    await collect(input);
  } catch (error) {
    return error;
  }
  throw new Error('expected the fetch to fail');
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  connectionString = container.getConnectionUri();
  admin = postgres(connectionString, { max: 2, onnotice: () => undefined });
  await admin.unsafe(`
    CREATE TABLE activity (
      id serial PRIMARY KEY,
      recorded_at timestamptz NOT NULL,
      label text NOT NULL,
      amount numeric(12,2) NOT NULL,
      region text
    );
    INSERT INTO activity (recorded_at, label, amount, region)
    SELECT timestamptz '2026-01-01 00:00:00+00' + (n || ' minutes')::interval,
           'activity ' || n,
           (n % 1000) + 0.25,
           CASE WHEN n % 3 = 0 THEN 'north' WHEN n % 3 = 1 THEN 'south' END
    FROM generate_series(1, 2500) AS n;

    CREATE TABLE party (id int PRIMARY KEY, name text NOT NULL);
    INSERT INTO party VALUES (1, 'Alpha'), (2, 'Beta'), (3, 'Gamma');
    CREATE TABLE movement (
      id serial PRIMARY KEY,
      party_id int NOT NULL REFERENCES party (id),
      quantity int NOT NULL,
      moved_at timestamptz NOT NULL
    );
    INSERT INTO movement (party_id, quantity, moved_at)
    SELECT (n % 3) + 1, n * 10, timestamptz '2026-02-01 00:00:00+00' + (n || ' hours')::interval
    FROM generate_series(1, 10) AS n;

    CREATE TABLE category_event (id serial PRIMARY KEY, day date NOT NULL, note text);
    INSERT INTO category_event (day, note)
    SELECT date '2026-02-01' + ((n - 1) / 50), 'note ' || n FROM generate_series(1, 250) AS n;

    CREATE TABLE item (id bigint PRIMARY KEY, data bytea, attrs jsonb, seen timestamp);
    INSERT INTO item VALUES
      (9007199254740993, '\\x6869'::bytea, '{"k": [1, 2]}', timestamp '2026-03-04 05:06:07'),
      (2, NULL, NULL, NULL);
  `);
});

afterAll(async () => {
  await admin?.end({ timeout: 5 });
  await container?.stop();
});

describe('module manifest', () => {
  it('is valid and contributes the postgres connector with the connection string as its secret', () => {
    expect(validateModuleManifest(manifest)).toEqual([]);
    expect(manifest.key).toBe('connector_postgres');
    expect(manifest.connectors?.map((c) => c.key)).toEqual(['postgres']);
    expect(postgresConnector.secretFields).toEqual(['connectionString']);
  });
});

describe('table mode, full refresh', () => {
  it('pages 2500 rows three times, finishes with done and keeps no checkpoint', async () => {
    const pages = await collect({
      connectionString,
      mode: { kind: 'table', table: 'activity' },
    });
    expect(pages.map((p) => [p.records.length, p.checkpoint, p.done])).toEqual([
      [1000, null, false],
      [1000, null, false],
      [500, null, true],
    ]);
    const all = records(pages);
    expect(all).toHaveLength(2500);
    expect(all.every((r) => r.externalId === null)).toBe(true);
    expect(new Set(all.map((r) => r.contentHash)).size).toBe(2500);
  });

  it('uses the id column as the external id and yields JSON-safe payloads', async () => {
    const [first] = records(
      await collect({
        connectionString,
        mode: { kind: 'table', table: 'activity' },
        idColumn: 'id',
        pageSize: 100,
      }),
    );
    expect(first?.externalId).toBe('1');
    expect(first?.payload).toEqual({
      id: 1,
      recorded_at: '2026-01-01T00:01:00.000Z',
      label: 'activity 1',
      amount: '1.25',
      region: 'south',
    });
  });

  it('converts bigint, bytea, jsonb and null columns as the driver returns them', async () => {
    const all = records(
      await collect({ connectionString, mode: { kind: 'table', table: 'item' }, idColumn: 'id' }),
    );
    expect(all.map((r) => r.externalId)).toEqual(['2', '9007199254740993']);
    const big = all[1]?.payload as Record<string, unknown>;
    expect(big['data']).toBe(Buffer.from('hi').toString('base64'));
    expect(big['attrs']).toEqual({ k: [1, 2] });
    expect(typeof big['seen']).toBe('string');
    for (const record of all) {
      expect(JSON.parse(JSON.stringify(record.payload))).toEqual(record.payload);
    }
  });
});

describe('incremental mode', () => {
  const base: PostgresConnectorConfigInput = {
    connectionString,
    mode: { kind: 'table', table: 'activity' },
    cursorColumn: 'recorded_at',
    idColumn: 'id',
  };

  it('stores the highest cursor value and resumes from it, yielding only new rows', async () => {
    const config = { ...base, connectionString };
    const first = await collect(config);
    expect(first.map((p) => p.records.length)).toEqual([1000, 1000, 500]);
    expect(first.at(-1)?.done).toBe(true);
    const checkpoint = first.at(-1)?.checkpoint as { column: string; value: string };
    expect(checkpoint.column).toBe('recorded_at');
    expect(checkpoint.value).toMatch(/^2026-01-02 17:40:00/);
    expect(records(first).some((r) => '__tessera_cursor' in (r.payload as object))).toBe(false);

    await admin.unsafe(`
      INSERT INTO activity (recorded_at, label, amount, region)
      SELECT timestamptz '2026-01-03 00:00:00+00' + (n || ' minutes')::interval, 'late ' || n, 1, 'west'
      FROM generate_series(1, 5) AS n
    `);

    const second = await collect(config, checkpoint);
    expect(second).toHaveLength(1);
    expect(second[0]?.done).toBe(true);
    expect(second[0]?.records.map((r) => (r.payload as { label: string }).label)).toEqual([
      'late 1',
      'late 2',
      'late 3',
      'late 4',
      'late 5',
    ]);
    const advanced = second[0]?.checkpoint as { column: string; value: string };
    expect(advanced.value > checkpoint.value).toBe(true);

    const third = await collect(config, advanced);
    expect(third).toEqual([{ records: [], checkpoint: advanced, done: true }]);
  });

  it('ignores a checkpoint recorded for another cursor column', async () => {
    const pages = await collect(
      { ...base, connectionString, pageSize: 10_000 },
      { column: 'id', value: '2500' },
    );
    expect(records(pages).length).toBeGreaterThanOrEqual(2500);
  });

  it('loses no row when many rows share a cursor value, with and without an id column', async () => {
    for (const idColumn of ['id', undefined]) {
      const pages = await collect({
        connectionString,
        mode: { kind: 'table', table: 'category_event' },
        cursorColumn: 'day',
        pageSize: 100,
        ...(idColumn ? { idColumn } : {}),
      });
      expect(pages.map((p) => p.records.length)).toEqual([100, 100, 50]);
      const ids = records(pages).map((r) => (r.payload as { id: number }).id);
      expect(new Set(ids).size).toBe(250);
      expect(pages.at(-1)?.checkpoint).toEqual({ column: 'day', value: '2026-02-05' });
    }
  });
});

describe('query mode', () => {
  it('reads a join as a subquery with an integer cursor', async () => {
    const pages = await collect({
      connectionString,
      mode: {
        kind: 'query',
        sql: `SELECT m.id, m.quantity, p.name AS party_name, m.moved_at
              FROM movement m JOIN party p ON p.id = m.party_id`,
      },
      cursorColumn: 'id',
      idColumn: 'id',
    });
    const all = records(pages);
    expect(all).toHaveLength(10);
    expect(all[0]?.externalId).toBe('1');
    expect(all[0]?.payload).toEqual({
      id: 1,
      quantity: 10,
      party_name: 'Beta',
      moved_at: '2026-02-01T01:00:00.000Z',
    });
    expect(pages.at(-1)?.checkpoint).toEqual({ column: 'id', value: '10' });
  });

  it('is rejected by the database when a SELECT calls a mutating function', async () => {
    const error = await failure({
      connectionString,
      mode: { kind: 'query', sql: "SELECT setval('movement_id_seq', 1000) AS v" },
    });
    expect((error as { code?: string }).code).toBe('25006');
    const [sequence] = await admin<
      { last_value: string }[]
    >`SELECT last_value FROM movement_id_seq`;
    expect(Number(sequence?.last_value)).toBe(10);
  });

  it('is rejected by the database when a WITH clause modifies data, and test() reports it', async () => {
    const input: PostgresConnectorConfigInput = {
      connectionString,
      mode: {
        kind: 'query',
        sql: 'WITH gone AS (DELETE FROM party RETURNING id) SELECT * FROM gone',
      },
    };
    // Wrapped as a subquery, a data-modifying CTE is not even expressible (0A000).
    expect((await failure(input)) as { code?: string }).toMatchObject({ code: '0A000' });
    const result = await postgresConnector.test(postgresConfigSchema.parse(input));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(
      /^Database error 0A000: WITH clause containing a data-modifying statement must be at the top level\.$/,
    );
    const [parties] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM party`;
    expect(parties?.count).toBe(3);
  });

  it('cancels a statement that exceeds the configured timeout', async () => {
    const error = await failure({
      connectionString,
      mode: { kind: 'query', sql: 'SELECT 1 AS n, pg_sleep(3) AS slept' },
      statementTimeoutMs: 1000,
    });
    expect((error as { code?: string }).code).toBe('57014');
  });

  it('refuses an unknown stream before connecting', async () => {
    const config = postgresConfigSchema.parse({
      connectionString,
      mode: { kind: 'table', table: 'activity' },
    });
    const iterator = postgresConnector.fetch(config, 'other', null)[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(/one stream, "default", not "other"/);
  });
});

describe('test, discoverStreams and describeSchema', () => {
  it('reports success with the column count in one sentence', async () => {
    const result = await postgresConnector.test(
      postgresConfigSchema.parse({ connectionString, mode: { kind: 'table', table: 'activity' } }),
    );
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/^Connected to .+; the source query returns 5 columns\.$/);
    expect(result.message).not.toContain(`${container.getPassword()}@`);
  });

  it('reports a bad password without echoing it', async () => {
    const url = new URL(connectionString);
    url.password = 'wrong-secret-123';
    const result = await postgresConnector.test(
      postgresConfigSchema.parse({
        connectionString: url.toString(),
        mode: { kind: 'table', table: 'activity' },
      }),
    );
    expect(result).toEqual({
      ok: false,
      message: 'Authentication failed: the database rejected the user name or password.',
    });
  });

  it('reports a missing relation', async () => {
    const result = await postgresConnector.test(
      postgresConfigSchema.parse({
        connectionString,
        mode: { kind: 'table', table: 'missing_relation' },
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/"public\.missing_relation" does not exist\.$/);
  });

  it('reports a database that is not listening', async () => {
    const result = await postgresConnector.test(
      postgresConfigSchema.parse({
        connectionString: 'postgres://reader:secret@127.0.0.1:9/nothing',
        mode: { kind: 'table', table: 'activity' },
        statementTimeoutMs: 5000,
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(
      /^(Connection refused at|Connecting to) 127\.0\.0\.1:9\/nothing/,
    );
    expect(result.message).not.toContain('secret');
  });

  it('names one stream after the table or the query, and lists the columns', async () => {
    const table = postgresConfigSchema.parse({
      connectionString,
      mode: { kind: 'table', schema: 'public', table: 'activity' },
    });
    expect(await postgresConnector.discoverStreams?.(table)).toEqual([
      { key: 'default', name: 'public.activity', description: 'Every row of the table' },
    ]);
    expect(await postgresConnector.describeSchema?.(table, 'default')).toEqual({
      columns: ['id', 'recorded_at', 'label', 'amount', 'region'],
    });

    const query = postgresConfigSchema.parse({
      connectionString,
      mode: { kind: 'query', sql: 'SELECT id, name AS party_name FROM party' },
    });
    expect((await postgresConnector.discoverStreams?.(query))?.[0]?.name).toBe('query');
    expect(await postgresConnector.describeSchema?.(query, 'default')).toEqual({
      columns: ['id', 'party_name'],
    });
  });
});
