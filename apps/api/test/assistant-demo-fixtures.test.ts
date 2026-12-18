import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_FIXTURES_DIR, loadFixtures } from '@tessera/ai';
import { contentHash } from '@tessera/connector-sdk';
import { DEMO_DIMENSIONS, DEMO_METRICS, DEMO_SOURCE_NAMES } from '@tessera/db';
import { ARCHETYPES } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, startHarness, type Harness } from './harness';

/**
 * The recorded fixtures of the assistant's demo flows (packages/ai/fixtures/assistant-demo.json)
 * against the demo tenant's configuration: the entity types, dimensions and metrics `seedDemo`
 * writes and the `Movements API` sample records. T6.6's e2e and the demo run them with
 * `AI_PROVIDER=fake`; this test keeps them valid as the configuration evolves.
 */

const REQUESTS = {
  page: 'a page showing total amount by category with a monthly trend',
  auto: 'a dashboard of spending by counterparty region per month with the top five categories',
  forbidden:
    'a page only the finance team can see, with a new permission for them and the demo insights module switched on',
};

let h: Harness;
let admin: string;
let sourceId: string;

beforeAll(async () => {
  h = await startHarness({
    queue: new MemoryJobQueue(),
    ai: { fixtures: loadFixtures(DEFAULT_FIXTURES_DIR) },
  });
  admin = await h.signIn(HOST_A, 'admin@tenant-a.local');
  const a = h.as(HOST_A, admin);
  const region = { key: 'region', name: 'Region', type: 'category' };
  for (const [key, extra] of [
    ['party', [region]],
    ['item', []],
    ['transaction', []],
  ] as const) {
    const t = ARCHETYPES[key];
    const res = await a.post('/entity-types').send({
      key: t.key,
      name: t.name,
      description: t.description,
      archetype: t.key,
      fields: [...t.fields, ...extra],
      naturalKey: t.naturalKey,
      ...(t.timeField ? { timeField: t.timeField } : {}),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  for (const d of DEMO_DIMENSIONS)
    expect((await a.put(`/semantic/definitions/dimensions/${d.key}`).send(d)).status).toBe(200);
  for (const m of DEMO_METRICS)
    expect((await a.put(`/semantic/definitions/metrics/${m.key}`).send(m)).status).toBe(200);

  // The REST stand-in's movements as one run of a source named like the demo's.
  const movements = JSON.parse(
    await readFile(path.resolve(__dirname, '../../../fixtures/demo/movements.json'), 'utf8'),
  ) as Array<Record<string, unknown>>;
  const [tenant] = await h.tdb.admin<
    { id: string }[]
  >`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  const tenantId = tenant?.id ?? '';
  const [source] = await h.tdb.admin<{ id: string }[]>`
    INSERT INTO data_sources (tenant_id, connector_type, name, config)
    VALUES (${tenantId}, 'rest_api', ${DEMO_SOURCE_NAMES.movementsApi}, '{}'::jsonb) RETURNING id`;
  sourceId = source?.id ?? '';
  const [run] = await h.tdb.admin<{ id: string }[]>`
    INSERT INTO connector_runs (tenant_id, source_id, trigger, status)
    VALUES (${tenantId}, ${sourceId}, 'manual', 'succeeded') RETURNING id`;
  for (const m of movements.slice(0, 30)) {
    await h.tdb.admin`
      INSERT INTO raw_records (tenant_id, source_id, run_id, external_id, content_hash, payload)
      VALUES (${tenantId}, ${sourceId}, ${run?.id ?? ''}, ${String(m['id'])}, ${contentHash(m)},
              ${h.tdb.admin.json(m as never)})`;
  }
});
afterAll(async () => {
  await h?.stop();
});

const post = (body: object) => h.as(HOST_A, admin).post('/assistant/proposals').send(body);

describe('recorded demo fixtures of the assistant', () => {
  it('suggests the Movements API mapping and previews it on the samples', async () => {
    const res = await post({ kind: 'mapping', sourceId, entityType: 'transaction' });
    expect(res.status).toBe(201);
    expect(res.body.status, JSON.stringify(res.body.validation.issues)).toBe('proposed');
    expect(res.body.contextSummary.sampleRecords).toBe(20);
    // Every row maps; here they are rejected only because this tenant has no parties for the
    // counterparty references to resolve to, which the demo tenant has. A warning, not an issue.
    const rows = res.body.validation.mappingPreview.rows as Array<{
      data: Record<string, unknown>;
      errors: Array<{ field: string }>;
    }>;
    expect(rows).toHaveLength(30);
    for (const row of rows) {
      expect(row.errors.map((e) => e.field)).toEqual(['counterparty']);
      expect(Object.keys(row.data).sort()).toEqual([
        'amount',
        'category',
        'counterparty',
        'occurred_at',
        'quantity',
        'reference',
      ]);
    }
    expect(res.body.validation.warnings[0].message).toMatch(/no party record/);
  });

  it('proposes the page of total amount by category with a monthly trend', async () => {
    const res = await post({ kind: 'page', instruction: REQUESTS.page });
    expect(res.body.status, JSON.stringify(res.body.validation.issues)).toBe('proposed');
    expect(res.body.validation.objects).toEqual([
      { index: 0, kind: 'page', key: 'amount_by_category', action: 'create' },
    ]);
  });

  it('proposes the gate dashboard with the metric it needs', async () => {
    const res = await post({ kind: 'auto', instruction: REQUESTS.auto });
    expect(res.body.status, JSON.stringify(res.body.validation.issues)).toBe('proposed');
    expect(res.body.validation.objects.map((o: { key: string }) => o.key)).toEqual([
      'largest_amount',
      'spending_by_region',
    ]);
  });

  it('refuses the request for a permission and a module', async () => {
    const res = await post({ kind: 'auto', instruction: REQUESTS.forbidden });
    expect(res.body.status).toBe('invalid');
    const messages = res.body.validation.issues.map((i: { message: string }) => i.message);
    expect(messages).toContainEqual(expect.stringMatching(/never creates or changes permission/));
    expect(messages).toContainEqual(expect.stringMatching(/never creates or changes module/));
  });
});
