import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { records } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for the ingestion and records tables of migration 0005 (CLAUDE.md hard rule). */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;
let typeA: string;
let typeB: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  await tdb.admin`SELECT app.ensure_records_partition(${tenantA}::uuid)`;
  const def = {
    key: 'thing',
    name: 'Thing',
    fields: [{ key: 'k', name: 'K', type: 'text' }],
    naturalKey: ['k'],
  };
  const types = await tdb.admin<{ id: string; tenant_id: string }[]>`
    INSERT INTO entity_types (tenant_id, key, name, definition) VALUES (${tenantA}, 'thing', 'Thing', ${JSON.stringify(def)}::jsonb), (${tenantB}, 'thing', 'Thing', ${JSON.stringify(def)}::jsonb) RETURNING id, tenant_id`;
  typeA = types.find((r) => r.tenant_id === tenantA)?.id ?? '';
  typeB = types.find((r) => r.tenant_id === tenantB)?.id ?? '';
  await tdb.admin`
    INSERT INTO records (tenant_id, entity_type_id, data, natural_key_hash) VALUES
      (${tenantA}, ${typeA}, '{"k":"a1"}'::jsonb, 'h-a1'), (${tenantA}, ${typeA}, '{"k":"a2"}'::jsonb, 'h-a2'),
      (${tenantB}, ${typeB}, '{"k":"b1"}'::jsonb, 'h-b1')`;
});
afterAll(async () => {
  await tdb?.stop();
});

describe('records isolation', () => {
  it('each tenant reads only its own records through the partitioned parent', async () => {
    const a = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      tx.select().from(records),
    );
    const b = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx.select().from(records),
    );
    expect(a.map((r) => (r.data as { k: string }).k).sort()).toEqual(['a1', 'a2']);
    expect(b.map((r) => (r.data as { k: string }).k)).toEqual(['b1']);
  });

  it('refuses a record written for another tenant', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx
          .insert(records)
          .values({
            tenantId: tenantB,
            entityTypeId: typeB,
            data: { k: 'x' },
            naturalKeyHash: 'h-x',
          }),
      ),
      /row-level security/,
    );
  });

  it('tenant A rows live in the tenant partition, B rows in the default partition', async () => {
    const rows = await tdb.admin<{ tableoid: string; n: number }[]>`
      SELECT tableoid::regclass::text AS tableoid, count(*)::int AS n FROM records GROUP BY 1 ORDER BY 1`;
    expect(rows.find((r) => r.tableoid === 'records_default')?.n).toBe(1);
    expect(rows.find((r) => r.tableoid !== 'records_default')?.n).toBe(2);
  });

  it('raw records are immutable for the application role', async () => {
    const [src] = await tdb.admin<{ id: string }[]>`
      INSERT INTO data_sources (tenant_id, connector_type, name) VALUES (${tenantA}, 'upload', 'u') RETURNING id`;
    const [run] = await tdb.admin<{ id: string }[]>`
      INSERT INTO connector_runs (tenant_id, source_id, trigger) VALUES (${tenantA}, ${src?.id ?? ''}, 'upload') RETURNING id`;
    const [raw] = await tdb.admin<{ id: string }[]>`
      INSERT INTO raw_records (tenant_id, source_id, run_id, content_hash, payload) VALUES (${tenantA}, ${src?.id ?? ''}, ${run?.id ?? ''}, 'c1', '{}'::jsonb) RETURNING id`;
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.execute(
          `UPDATE raw_records SET payload = '{"x":1}'::jsonb WHERE id = '${raw?.id ?? ''}'`,
        ),
      ),
      /permission denied/,
    );
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.execute(`DELETE FROM raw_records WHERE id = '${raw?.id ?? ''}'`),
      ),
      /permission denied/,
    );
  });
});
