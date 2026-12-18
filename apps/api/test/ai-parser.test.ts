import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fakeGateway } from '@tessera/ai/testing';
import {
  ConnectorRegistry,
  isConnectorDefinition,
  MemoryObjectStorage,
} from '@tessera/connector-sdk';
import { loadModules, systemContext } from '@tessera/core';
import { PgRecordStore, tenantScope } from '@tessera/db';
import { writeCandidates } from '@tessera/parser-sdk';
import { ARCHETYPES } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/** Spec 03, T3.3: saving an AI parser (R3.13) and previewing it on one document (R3.17). */

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const PDF_DIR = resolve(ROOT, 'fixtures', 'demo', 'pdf');
const SCANNED = 'statement-2026-09-scanned.pdf';

let h: Harness;
let adminA: string;
let adminB: string;
let tenantId: string;
let sourceId: string;
let otherSourceId: string;
let definition: Record<string, unknown>;
const storage = new MemoryObjectStorage();
const queue = new MemoryJobQueue();
const ai = fakeGateway([], { includeRecorded: true });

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

async function rawRecordIds(source: string): Promise<string[]> {
  const rows = await h.tdb.admin<
    { id: string }[]
  >`SELECT id FROM raw_records WHERE source_id = ${source} ORDER BY seq`;
  return rows.map((r) => r.id);
}

async function count(table: 'records' | 'connector_runs'): Promise<number> {
  const [row] = await h.tdb.admin<
    { n: number }[]
  >`SELECT count(*)::int AS n FROM ${h.tdb.admin(table)} WHERE tenant_id = ${tenantId}`;
  return row?.n ?? 0;
}

beforeAll(async () => {
  const registry = new ConnectorRegistry();
  for (const { manifest } of await loadModules(['@tessera/connector-pdf'], (n) => import(n)))
    for (const c of manifest.connectors ?? []) if (isConnectorDefinition(c)) registry.register(c);
  h = await startHarness({ storage, queue, connectors: registry, aiGateway: ai.gateway });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const [t] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantId = t?.id ?? '';
  const partyTypeId = await insertType('party');
  await insertType('transaction');
  const parties = JSON.parse(
    await readFile(resolve(ROOT, 'fixtures/demo/parties.json'), 'utf8'),
  ) as {
    identifier: string;
    name: string;
  }[];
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
  definition = JSON.parse(await readFile(resolve(PDF_DIR, 'ai-parser.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  for (const name of ['Statements', 'Other documents']) {
    const res = await h
      .as(HOST_A, adminA)
      .post('/sources')
      .send({ name, connector: 'pdf', config: {} });
    expect(res.status).toBe(201);
    if (name === 'Statements') sourceId = res.body.id as string;
    else otherSourceId = res.body.id as string;
  }
});
afterAll(async () => {
  await h?.stop();
});

describe('AI parser routes (T3.3)', () => {
  it('saves an AI parser definition, validated against the entity type, without calling the model', async () => {
    const bad = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/parser`)
      .send({ ...definition, fieldHints: { nope: { description: 'x' } } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('fieldHints.nope');

    const res = await h.as(HOST_A, adminA).put(`/sources/${sourceId}/parser`).send(definition);
    expect(res.status).toBe(200);
    expect(res.body.preview).toBeNull();
    expect(res.body.parser).toMatchObject({
      kind: 'ai',
      version: 1,
      definition: { kind: 'ai', entityType: 'transaction', confidenceThreshold: 0.8 },
    });
    expect(ai.provider.requests).toHaveLength(0);

    const again = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/parser?version=1`)
      .send({ ...definition, confidenceThreshold: 0.75 });
    expect(again.body.parser).toMatchObject({ version: 2 });
    const mapping = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/parser`)
      .send({
        kind: 'mapping',
        entityType: 'transaction',
        columns: [{ source: 'A', target: 'reference' }],
      });
    expect(mapping.status).toBe(400);
  });

  it('previews the saved parser on a chosen document: candidates, confidence, evidence; nothing written', async () => {
    const upload = await h
      .as(HOST_A, adminA)
      .post(`/sources/${sourceId}/files`)
      .attach('files', await readFile(resolve(PDF_DIR, SCANNED)), SCANNED);
    expect(upload.status).toBe(201);
    const [rawRecordId] = await rawRecordIds(sourceId);
    const recordsBefore = await count('records');
    const runsBefore = await count('connector_runs');

    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${sourceId}/parser/preview`)
      .send({ rawRecordId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'ai',
      rawRecordId,
      fileName: SCANNED,
      provider: 'fake',
      unreadablePages: [],
      summary: { candidates: 6, wouldWrite: 5, wouldQueue: 1 },
    });
    const held = (
      res.body.candidates as { status: string; values: { reference: string } }[]
    ).filter((c) => c.status === 'review');
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      values: { reference: 'ST-904' },
      confidence: 0.55,
      reason: 'below_threshold',
      page: 1,
    });
    expect(res.body.candidates[0].evidence).toContainEqual({
      field: 'reference',
      page: 1,
      text: 'ST-901',
    });
    expect(await count('records')).toBe(recordsBefore);
    expect(await count('connector_runs')).toBe(runsBefore);
  });

  it('previews an edited definition sent in the body, defaulting to the latest document', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${sourceId}/parser/preview`)
      .send({ ...definition, confidenceThreshold: 0.5 });
    expect(res.status).toBe(201);
    expect(res.body.summary).toEqual({ candidates: 6, wouldWrite: 6, wouldQueue: 0 });
  });

  it('refuses a raw record of another source, and another tenant', async () => {
    const [rawRecordId] = await rawRecordIds(sourceId);
    const elsewhere = await h
      .as(HOST_A, adminA)
      .post(`/sources/${otherSourceId}/parser/preview`)
      .send({ ...definition, rawRecordId });
    expect(elsewhere.status).toBe(404);
    const noParser = await h
      .as(HOST_A, adminA)
      .post(`/sources/${otherSourceId}/parser/preview`)
      .send({ rawRecordId });
    expect(noParser.status).toBe(400);
    const tenantB = await h
      .as(HOST_B, adminB)
      .post(`/sources/${sourceId}/parser/preview`)
      .send({ rawRecordId });
    expect(tenantB.status).toBe(404);
  });
});
