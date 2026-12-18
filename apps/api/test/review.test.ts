import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fakeGateway } from '@tessera/ai/testing';
import {
  ConnectorRegistry,
  isConnectorDefinition,
  MemoryObjectStorage,
} from '@tessera/connector-sdk';
import { loadModules, systemContext } from '@tessera/core';
import { PgRecordStore, ReviewItemRepository, tenantScope } from '@tessera/db';
import { writeCandidates, type HeldCandidate } from '@tessera/parser-sdk';
import { ARCHETYPES } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { MemoryQueryCache } from '../src/semantic/query-cache';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/** Spec 03, T3.4: the review queue routes (R3.19 to R3.22). */

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const PDF_DIR = resolve(ROOT, 'fixtures', 'demo', 'pdf');
const SCANNED = 'statement-2026-09-scanned.pdf';

let h: Harness;
let adminA: string;
let adminB: string;
let viewerA: string;
let tenantId: string;
let transactionTypeId: string;
let sourceId: string;
let rawRecordId: string;
let parserId: string;
let scannedBytes: Buffer;
const storage = new MemoryObjectStorage();
const cache = new MemoryQueryCache();
/** Review item id by candidate reference. */
const items: Record<string, string> = {};

const RECORDED: Record<string, { index: number; values: Record<string, unknown> }> = {
  'ST-902': {
    index: 1,
    values: {
      reference: 'ST-902',
      occurred_at: '2026-09-06',
      amount: { amount: '2944.68', currency: 'GBP' },
      counterparty: 'Delta Inc',
      category: 'travel',
    },
  },
  'ST-903': {
    index: 2,
    values: {
      reference: 'ST-903',
      occurred_at: '2026-09-20',
      amount: { amount: '1449.37', currency: 'GBP' },
      counterparty: 'Nobody Plc',
      category: 'utilities',
    },
  },
  'ST-904': {
    index: 3,
    values: {
      reference: 'ST-904',
      occurred_at: '2026-09-21',
      amount: { amount: '1847.34', currency: 'GBP' },
      counterparty: 'Epsilon BV',
      category: 'travel',
    },
  },
  'ST-906': {
    index: 5,
    values: {
      reference: 'ST-906',
      occurred_at: '2026-09-24',
      amount: { amount: '965.28', currency: 'GBP' },
      counterparty: 'Gamma SA',
      category: 'utilities',
    },
  },
};

async function insertType(key: 'party' | 'transaction'): Promise<string> {
  const a = ARCHETYPES[key];
  const def = {
    key: a.key,
    name: a.name,
    archetype: a.key,
    fields: a.fields,
    naturalKey: a.naturalKey,
    ...(a.timeField ? { timeField: a.timeField } : {}),
  };
  const [row] = await h.tdb.admin<
    { id: string }[]
  >`INSERT INTO entity_types (tenant_id, key, name, definition) VALUES (${tenantId}, ${a.key}, ${a.name}, ${h.tdb.admin.json(def)}) RETURNING id`;
  return row?.id ?? '';
}

async function recordOf(reference: string) {
  const [row] = await h.tdb.admin<
    {
      id: string;
      data: Record<string, unknown>;
      confidence: number;
      raw_record_id: string | null;
      parser_id: string | null;
    }[]
  >`SELECT id, data, confidence, raw_record_id, parser_id FROM records
    WHERE tenant_id = ${tenantId} AND entity_type_id = ${transactionTypeId} AND data->>'reference' = ${reference}`;
  return row ?? null;
}

async function itemRow(id: string) {
  const [row] = await h.tdb.admin<
    {
      status: string;
      decided_by: string | null;
      decided_at: Date | null;
      decision_reason: string | null;
      record_id: string | null;
    }[]
  >`SELECT status, decided_by, decided_at, decision_reason, record_id FROM review_items WHERE id = ${id}`;
  return row ?? null;
}

async function auditOf(id: string) {
  return h.tdb.admin<
    { action: string; actor_type: string; before: unknown; after: Record<string, unknown> }[]
  >`SELECT action, actor_type, before, after FROM audit_log WHERE target_type = 'review_item' AND target_id = ${id} ORDER BY id`;
}

async function eventsOf(id: string) {
  return h.tdb.admin<{ type: string; payload: Record<string, unknown> }[]>`
    SELECT type, payload FROM event_outbox
    WHERE tenant_id = ${tenantId} AND payload->>'reviewItemId' = ${id} ORDER BY occurred_at, type`;
}

async function cacheVersion(): Promise<number> {
  const [v] = await cache.versions(tenantId, [transactionTypeId]);
  return v ?? 0;
}

beforeAll(async () => {
  const registry = new ConnectorRegistry();
  for (const { manifest } of await loadModules(['@tessera/connector-pdf'], (n) => import(n)))
    for (const c of manifest.connectors ?? []) if (isConnectorDefinition(c)) registry.register(c);
  h = await startHarness({
    storage,
    cache,
    queue: new MemoryJobQueue(),
    connectors: registry,
    aiGateway: fakeGateway([], { includeRecorded: true }).gateway,
  });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  const [t] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantId = t?.id ?? '';
  const partyTypeId = await insertType('party');
  transactionTypeId = await insertType('transaction');
  const parties = JSON.parse(
    await readFile(resolve(ROOT, 'fixtures/demo/parties.json'), 'utf8'),
  ) as { identifier: string; name: string }[];
  await tenantScope(h.tdb.app.db, systemContext(tenantId, []), (tx) =>
    writeCandidates(
      parties.map((p) => ({
        entityTypeId: partyTypeId,
        data: { identifier: p.identifier, name: p.name },
        confidence: 1,
        rawRecordId: null,
      })),
      new PgRecordStore(tx, tenantId),
    ),
  );

  const created = await h
    .as(HOST_A, adminA)
    .post('/sources')
    .send({ name: 'Statements', connector: 'pdf', config: {} });
  expect(created.status).toBe(201);
  sourceId = created.body.id as string;
  const definition = JSON.parse(await readFile(resolve(PDF_DIR, 'ai-parser.json'), 'utf8')) as {
    confidenceThreshold: number;
  };
  const parser = await h.as(HOST_A, adminA).put(`/sources/${sourceId}/parser`).send(definition);
  expect(parser.status).toBe(200);
  parserId = parser.body.parser.id as string;
  scannedBytes = await readFile(resolve(PDF_DIR, SCANNED));
  const upload = await h
    .as(HOST_A, adminA)
    .post(`/sources/${sourceId}/files`)
    .attach('files', scannedBytes, SCANNED);
  expect(upload.status).toBe(201);
  const [raw] = await h.tdb.admin<{ id: string; run_id: string }[]>`
    SELECT id, run_id FROM raw_records WHERE source_id = ${sourceId}`;
  rawRecordId = raw?.id ?? '';

  // The items the worker's AI parse would queue for this document (its tests cover that path).
  const held = (reference: string, over: Partial<HeldCandidate> = {}): HeldCandidate => {
    const r = RECORDED[reference];
    if (!r) throw new Error(reference);
    return {
      rawRecordId,
      index: r.index,
      entityTypeId: transactionTypeId,
      parserId,
      parserVersion: 1,
      values: r.values,
      confidence: 0.55,
      evidence: [
        { field: 'reference', page: 1, text: reference },
        { field: 'amount', page: 1, text: '1847.34 GBP' },
      ],
      page: 1,
      reason: 'below_threshold',
      reasonText: "Confidence 0.55 is below the parser's threshold of 0.8.",
      errors: [],
      ...over,
    };
  };
  const queued = await tenantScope(h.tdb.app.db, systemContext(tenantId, []), (tx) =>
    new ReviewItemRepository(tx, tenantId).queue(
      [
        held('ST-902', { confidence: 0.9, reason: 'unreadable_pages', reasonText: 'Pages 1' }),
        held('ST-903', {
          confidence: 0.9,
          reason: 'invalid',
          reasonText: 'The values do not pass validation.',
          errors: [
            { field: 'counterparty', message: 'no party record with natural key "Nobody Plc"' },
          ],
        }),
        held('ST-904'),
        held('ST-906', { confidence: 0.6 }),
      ].map((x) => ({ sourceId, runId: raw?.run_id ?? null, held: x })),
    ),
  );
  for (const q of queued) items[String(q.values['reference'])] = q.id;
});
afterAll(async () => {
  await h?.stop();
});

describe('review queue routes (T3.4)', () => {
  it('refuses a user without records.review', async () => {
    const id = items['ST-904'] ?? '';
    for (const res of [
      await h.as(HOST_A, viewerA).get('/review-items'),
      await h.as(HOST_A, viewerA).get('/review-items/counts'),
      await h.as(HOST_A, viewerA).get(`/review-items/${id}`),
      await h.as(HOST_A, viewerA).get(`/review-items/${id}/document`),
      await h.as(HOST_A, viewerA).post(`/review-items/${id}/approve`).send({}),
      await h.as(HOST_A, viewerA).post(`/review-items/${id}/reject`).send({}),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ details: { permission: 'records.review' } });
    }
    expect((await itemRow(id))?.status).toBe('pending');
  });

  it('lists pending items per source and entity type, newest first, with counts', async () => {
    const res = await h.as(HOST_A, adminA).get('/review-items');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 4, limit: 50, offset: 0 });
    expect(res.body.items[0]).toMatchObject({
      status: 'pending',
      source: { id: sourceId, name: 'Statements', connectorType: 'pdf' },
      entityType: { id: transactionTypeId, key: 'transaction' },
      parser: { id: parserId, version: 1 },
      document: { rawRecordId, fileName: SCANNED, contentType: 'application/pdf' },
      decidedBy: null,
    });
    const bySource = await h.as(HOST_A, adminA).get(`/review-items?sourceId=${sourceId}&limit=2`);
    expect(bySource.body.total).toBe(4);
    expect(bySource.body.items).toHaveLength(2);
    const byType = await h.as(HOST_A, adminA).get('/review-items?entityType=transaction');
    expect(byType.body.total).toBe(4);
    const unknownType = await h.as(HOST_A, adminA).get('/review-items?entityType=nothing');
    expect(unknownType.body).toMatchObject({ total: 0, items: [] });
    const bad = await h.as(HOST_A, adminA).get('/review-items?status=maybe');
    expect(bad.status).toBe(400);

    const counts = await h.as(HOST_A, adminA).get('/review-items/counts');
    expect(counts.body).toEqual({
      total: 4,
      counts: [
        {
          sourceId,
          sourceName: 'Statements',
          entityTypeId: transactionTypeId,
          entityTypeKey: 'transaction',
          pending: 4,
        },
      ],
    });
  });

  it('opens one item with its fields, evidence and the document it cites', async () => {
    const id = items['ST-904'] ?? '';
    const res = await h.as(HOST_A, adminA).get(`/review-items/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      reason: 'below_threshold',
      page: 1,
      values: RECORDED['ST-904']?.values,
      document: { downloadPath: `/review-items/${id}/document` },
    });
    expect(res.body.confidence).toBeCloseTo(0.55, 6);
    expect(res.body.evidence).toContainEqual({ field: 'amount', page: 1, text: '1847.34 GBP' });
    expect(typeof res.body.document.pageCount).toBe('number');
    expect((res.body.fields as { key: string }[]).map((f) => f.key)).toContain('amount');

    const doc = await h.as(HOST_A, adminA).get(`/review-items/${id}/document`).buffer(true);
    expect(doc.status).toBe(200);
    expect(doc.headers['content-type']).toBe('application/pdf');
    expect(doc.headers['content-disposition']).toMatch(/^inline; filename="statement/);
    expect(Buffer.compare(doc.body as Buffer, scannedBytes)).toBe(0);

    expect((await h.as(HOST_A, adminA).get('/review-items/not-a-uuid')).status).toBe(404);
  });

  it('tenant B sees and decides none of it', async () => {
    const id = items['ST-904'] ?? '';
    const list = await h.as(HOST_B, adminB).get('/review-items?status=all');
    expect(list.body).toMatchObject({ total: 0, items: [] });
    expect((await h.as(HOST_B, adminB).get('/review-items/counts')).body).toEqual({
      total: 0,
      counts: [],
    });
    expect((await h.as(HOST_B, adminB).get(`/review-items/${id}`)).status).toBe(404);
    expect((await h.as(HOST_B, adminB).get(`/review-items/${id}/document`)).status).toBe(404);
    expect((await h.as(HOST_B, adminB).post(`/review-items/${id}/approve`).send({})).status).toBe(
      404,
    );
    expect((await h.as(HOST_B, adminB).post(`/review-items/${id}/reject`).send({})).status).toBe(
      404,
    );
    expect((await itemRow(id))?.status).toBe('pending');
  });

  it('approves an item as extracted: written with its confidence, lineage, audit, events and cache bump', async () => {
    const id = items['ST-904'] ?? '';
    const versionBefore = await cacheVersion();
    const res = await h.as(HOST_A, adminA).post(`/review-items/${id}/approve`).send({});
    expect(res.status).toBe(201);
    expect(res.body.record).toMatchObject({
      entityType: 'transaction',
      created: true,
      corrected: false,
    });
    expect(res.body.record.confidence).toBeCloseTo(0.55, 6);
    expect(res.body.item).toMatchObject({ status: 'approved', recordId: res.body.record.id });
    expect(res.body.item.decidedBy).toMatchObject({ email: 'admin@tenant-a.local' });

    const record = await recordOf('ST-904');
    expect(record).toMatchObject({
      id: res.body.record.id,
      raw_record_id: rawRecordId,
      parser_id: parserId,
    });
    expect(record?.confidence).toBeCloseTo(0.55, 6);
    expect(record?.data['amount']).toMatchObject({ currency: 'GBP' });
    expect(record?.data['counterparty']).toMatch(/^[0-9a-f-]{36}$/);
    const lineage = await h.tdb.admin<{ raw_record_id: string; parser_id: string }[]>`
      SELECT raw_record_id, parser_id FROM record_sources WHERE record_id = ${record?.id ?? ''}`;
    expect(lineage).toEqual([{ raw_record_id: rawRecordId, parser_id: parserId }]);

    const [audit] = await auditOf(id);
    expect(audit).toMatchObject({
      action: 'review.approve',
      actor_type: 'user',
      before: { status: 'pending', values: RECORDED['ST-904']?.values },
      after: { status: 'approved', corrected: false, recordId: record?.id, created: true },
    });
    expect((await eventsOf(id)).map((e) => e.type).sort()).toEqual([
      'records.written',
      'review.item_resolved',
    ]);
    expect(await cacheVersion()).toBe(versionBefore + 1);

    const lineageRoute = await h
      .as(HOST_A, adminA)
      .get(`/entity-types/transaction/records/${record?.id ?? ''}/lineage`);
    expect(lineageRoute.body.sources[0]).toMatchObject({ rawRecordId, source: { id: sourceId } });

    const again = await h.as(HOST_A, adminA).post(`/review-items/${id}/approve`).send({});
    expect(again.status).toBe(409);
  });

  it('corrected values are written with confidence 1', async () => {
    const id = items['ST-902'] ?? '';
    const values = {
      ...RECORDED['ST-902']?.values,
      amount: { amount: '2944.86', currency: 'GBP' },
    };
    const res = await h.as(HOST_A, adminA).post(`/review-items/${id}/approve`).send({ values });
    expect(res.status).toBe(201);
    expect(res.body.record).toMatchObject({ confidence: 1, corrected: true, created: true });
    const record = await recordOf('ST-902');
    expect(record?.confidence).toBe(1);
    expect((record?.data['amount'] as { amount: string }).amount).toBe('2944.86');
    const [audit] = await auditOf(id);
    expect(audit?.before).toMatchObject({ values: RECORDED['ST-902']?.values });
    expect(audit?.after).toMatchObject({ corrected: true, confidence: 1, values });
  });

  it('an invalid correction answers 400 with field errors and the item stays pending', async () => {
    const id = items['ST-903'] ?? '';
    const versionBefore = await cacheVersion();
    const asExtracted = await h.as(HOST_A, adminA).post(`/review-items/${id}/approve`).send({});
    expect(asExtracted.status).toBe(400);
    expect(asExtracted.body.details.issues).toEqual([
      { path: 'counterparty', message: 'no party record with natural key "Nobody Plc"' },
    ]);
    const badAmount = await h
      .as(HOST_A, adminA)
      .post(`/review-items/${id}/approve`)
      .send({
        values: {
          ...RECORDED['ST-903']?.values,
          counterparty: 'Beta GmbH',
          amount: { amount: 'lots', currency: 'GBP' },
        },
      });
    expect(badAmount.status).toBe(400);
    expect((badAmount.body.details.issues as { path: string }[]).map((i) => i.path)).toContain(
      'amount',
    );
    expect((await itemRow(id))?.status).toBe('pending');
    expect(await recordOf('ST-903')).toBeNull();
    expect(await auditOf(id)).toEqual([]);
    expect(await cacheVersion()).toBe(versionBefore);
    const unknownKey = await h
      .as(HOST_A, adminA)
      .post(`/review-items/${id}/approve`)
      .send({ values: {}, extra: true });
    expect(unknownKey.status).toBe(400);

    const fixed = await h
      .as(HOST_A, adminA)
      .post(`/review-items/${id}/approve`)
      .send({ values: { ...RECORDED['ST-903']?.values, counterparty: 'Beta GmbH' } });
    expect(fixed.status).toBe(201);
    expect(fixed.body.record).toMatchObject({ confidence: 1, corrected: true });
  });

  it('rejects an item with a reason: audited, nothing written, cache invalidated', async () => {
    const id = items['ST-906'] ?? '';
    const versionBefore = await cacheVersion();
    const res = await h
      .as(HOST_A, adminA)
      .post(`/review-items/${id}/reject`)
      .send({ reason: 'Duplicate of a line on the October statement' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'rejected',
      decisionReason: 'Duplicate of a line on the October statement',
      recordId: null,
    });
    expect(await itemRow(id)).toMatchObject({
      status: 'rejected',
      decision_reason: 'Duplicate of a line on the October statement',
      record_id: null,
    });
    expect(await recordOf('ST-906')).toBeNull();
    expect(await auditOf(id)).toMatchObject([
      { action: 'review.reject', after: { status: 'rejected' } },
    ]);
    expect((await eventsOf(id)).map((e) => e.type)).toEqual(['review.item_resolved']);
    expect(await cacheVersion()).toBe(versionBefore + 1);
    expect((await h.as(HOST_A, adminA).post(`/review-items/${id}/reject`).send({})).status).toBe(
      409,
    );

    const pending = await h.as(HOST_A, adminA).get('/review-items');
    expect(pending.body.total).toBe(0);
    const decided = await h.as(HOST_A, adminA).get('/review-items?status=all');
    expect(decided.body.total).toBe(4);
    expect((await h.as(HOST_A, adminA).get('/review-items/counts')).body).toEqual({
      total: 0,
      counts: [],
    });
  });
});
