import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { HeldCandidate } from '@tessera/parser-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../src/migrate';
import { ReviewItemRepository } from '../src/repositories/review-items';
import { reviewItems } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for review_items, migration 0011 (CLAUDE.md hard rule; Spec 03 R3.19). */
let tdb: TestDatabase;

interface TenantFixture {
  tenantId: string;
  sourceId: string;
  runId: string;
  rawRecordId: string;
  entityTypeId: string;
  parserId: string;
}
let a: TenantFixture;
let b: TenantFixture;

async function fixture(slug: string): Promise<TenantFixture> {
  const sql = tdb.admin;
  const [t] = await sql<{ id: string }[]>`
    INSERT INTO tenants (slug, name) VALUES (${slug}, ${slug.toUpperCase()}) RETURNING id`;
  const tenantId = t?.id ?? '';
  const [et] = await sql<{ id: string }[]>`
    INSERT INTO entity_types (tenant_id, key, name, definition)
    VALUES (${tenantId}, 'item', 'Item', ${sql.json({ key: 'item', name: 'Item', fields: [], naturalKey: [] })})
    RETURNING id`;
  const [src] = await sql<{ id: string }[]>`
    INSERT INTO data_sources (tenant_id, connector_type, name) VALUES (${tenantId}, 'pdf', 'Docs') RETURNING id`;
  const [run] = await sql<{ id: string }[]>`
    INSERT INTO connector_runs (tenant_id, source_id, trigger) VALUES (${tenantId}, ${src?.id ?? ''}, 'upload') RETURNING id`;
  const [raw] = await sql<{ id: string }[]>`
    INSERT INTO raw_records (tenant_id, source_id, run_id, content_hash, payload)
    VALUES (${tenantId}, ${src?.id ?? ''}, ${run?.id ?? ''}, 'h', ${sql.json({ fileName: 'a.pdf' })})
    RETURNING id`;
  const [parser] = await sql<{ id: string }[]>`
    INSERT INTO parsers (tenant_id, kind, entity_type_id, source_id, definition)
    VALUES (${tenantId}, 'ai', ${et?.id ?? ''}, ${src?.id ?? ''}, '{}'::jsonb) RETURNING id`;
  return {
    tenantId,
    sourceId: src?.id ?? '',
    runId: run?.id ?? '',
    rawRecordId: raw?.id ?? '',
    entityTypeId: et?.id ?? '',
    parserId: parser?.id ?? '',
  };
}

function held(f: TenantFixture, index: number, over: Partial<HeldCandidate> = {}): HeldCandidate {
  return {
    rawRecordId: f.rawRecordId,
    index,
    entityTypeId: f.entityTypeId,
    parserId: f.parserId,
    parserVersion: 1,
    values: { reference: `R-${index}` },
    confidence: 0.5,
    evidence: [{ field: 'reference', page: 1, text: `R-${index}` }],
    page: 1,
    reason: 'below_threshold',
    reasonText: 'Confidence 0.5 is below the threshold.',
    errors: [],
    ...over,
  };
}

const queue = (f: TenantFixture, items: HeldCandidate[]) =>
  tenantScope(tdb.app.db, { tenantId: f.tenantId }, (tx) =>
    new ReviewItemRepository(tx, f.tenantId).queue(
      items.map((h) => ({ sourceId: f.sourceId, runId: f.runId, held: h })),
    ),
  );

beforeAll(async () => {
  tdb = await startTestDatabase();
  a = await fixture('a');
  b = await fixture('b');
});
afterAll(async () => {
  await tdb?.stop();
});

describe('review_items isolation', () => {
  it('each tenant sees only its own items, counts and details', async () => {
    const createdA = await queue(a, [held(a, 0), held(a, 1)]);
    const createdB = await queue(b, [held(b, 0)]);
    expect(createdA).toHaveLength(2);
    expect(createdB).toHaveLength(1);

    const listA = await tenantScope(tdb.app.db, { tenantId: a.tenantId }, (tx) =>
      new ReviewItemRepository(tx, a.tenantId).list(
        { status: 'pending' },
        { limit: 10, offset: 0 },
      ),
    );
    expect(listA.total).toBe(2);
    expect(listA.items.every((i) => i.tenantId === a.tenantId)).toBe(true);
    expect(listA.items[0]).toMatchObject({
      source: { id: a.sourceId, name: 'Docs' },
      entityType: { id: a.entityTypeId, key: 'item' },
      document: { payload: { fileName: 'a.pdf' } },
    });

    const fromB = await tenantScope(tdb.app.db, { tenantId: b.tenantId }, async (tx) => {
      const repo = new ReviewItemRepository(tx, b.tenantId);
      return {
        byId: await repo.byId(createdA[0]?.id ?? ''),
        lock: await repo.lock(createdA[0]?.id ?? ''),
        decided: await repo.decide(createdA[0]?.id ?? '', {
          status: 'rejected',
          decidedBy: null,
          reason: 'not mine',
        }),
        counts: await repo.pendingCounts(),
      };
    });
    expect(fromB.byId).toBeNull();
    expect(fromB.lock).toBeNull();
    expect(fromB.decided).toBeNull();
    expect(fromB.counts).toEqual([
      {
        sourceId: b.sourceId,
        sourceName: 'Docs',
        entityTypeId: b.entityTypeId,
        entityTypeKey: 'item',
        pending: 1,
      },
    ]);
    const [stillPending] = await tdb.admin<{ status: string }[]>`
      SELECT status FROM review_items WHERE id = ${createdA[0]?.id ?? ''}`;
    expect(stillPending?.status).toBe('pending');
  });

  it('refuses an item written for another tenant', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: b.tenantId }, (tx) =>
        tx.insert(reviewItems).values({
          tenantId: a.tenantId,
          sourceId: a.sourceId,
          rawRecordId: a.rawRecordId,
          entityTypeId: a.entityTypeId,
          parserVersion: 1,
          candidateIndex: 9,
          values: {},
          confidence: 0.1,
          reason: 'below_threshold',
          reasonText: 'x',
        }),
      ),
      /row-level security/,
    );
  });

  it('queues a candidate of one extraction once, whatever its status (replay)', async () => {
    const again = await queue(a, [held(a, 0), held(a, 1), held(a, 2)]);
    expect(again.map((i) => i.candidateIndex)).toEqual([2]);
    // A decided item is not queued again either.
    await tenantScope(tdb.app.db, { tenantId: a.tenantId }, async (tx) => {
      const repo = new ReviewItemRepository(tx, a.tenantId);
      const [item] = (await repo.list({ status: 'pending' }, { limit: 1, offset: 0 })).items;
      await repo.decide(item?.id ?? '', { status: 'rejected', decidedBy: null, reason: null });
    });
    expect(await queue(a, [held(a, 0), held(a, 1), held(a, 2)])).toEqual([]);
    // A new parser version extracts afresh and queues its own items.
    expect(await queue(a, [held(a, 0, { parserVersion: 2 })])).toHaveLength(1);
  });

  it('the application role cannot delete items, and decides an item only once', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: a.tenantId }, (tx) => tx.delete(reviewItems)),
      /permission denied/,
    );
    const second = await tenantScope(tdb.app.db, { tenantId: a.tenantId }, async (tx) => {
      const repo = new ReviewItemRepository(tx, a.tenantId);
      const [item] = (await repo.list({ status: 'rejected' }, { limit: 1, offset: 0 })).items;
      return repo.decide(item?.id ?? '', { status: 'rejected', decidedBy: null, reason: 'again' });
    });
    expect(second).toBeNull();
  });

  it('the migration granted records.review to existing Tenant Admin and Editor roles only', async () => {
    const [tenant] = await tdb.admin<{ id: string }[]>`
      INSERT INTO tenants (slug, name) VALUES ('c', 'C') RETURNING id`;
    const roles = await tdb.admin<{ id: string; name: string }[]>`
      INSERT INTO roles (tenant_id, name, is_system)
      VALUES (${tenant?.id ?? ''}, 'Tenant Admin', true), (${tenant?.id ?? ''}, 'Editor', true),
             (${tenant?.id ?? ''}, 'Viewer', true), (${tenant?.id ?? ''}, 'Editor-like', false)
      RETURNING id, name`;
    // Run the grant statement of 0011 itself, as it ran against the tenants that existed then.
    const migration = await readFile(path.join(MIGRATIONS_DIR, '0011_review_items.sql'), 'utf8');
    const grant = migration.slice(migration.indexOf('INSERT INTO role_permissions'));
    expect(grant).toMatch(/ON CONFLICT DO NOTHING;\s*$/);
    await tdb.admin.unsafe(grant);
    const granted = await tdb.admin<{ role_id: string }[]>`
      SELECT role_id FROM role_permissions WHERE permission = 'records.review'`;
    expect(granted.map((g) => g.role_id).sort()).toEqual(
      roles
        .filter((r) => r.name === 'Tenant Admin' || r.name === 'Editor')
        .map((r) => r.id)
        .sort(),
    );
  });
});
