import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_FIXTURES_DIR, loadFixtures } from '@tessera/ai';
import { contentHash } from '@tessera/connector-sdk';
import { createTenantContext, ForbiddenError, type TenantContext } from '@tessera/core';
import { DEMO_DIMENSIONS, DEMO_METRICS, DEMO_SOURCE_NAMES } from '@tessera/db';
import { ARCHETYPES } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProposalReviewService } from '../src/assistant/proposal-review.service';
import { ConfigService } from '../src/config/config.service';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * The approval queue (Spec 06, T6.5; R6.14 to R6.17) over the recorded demo fixtures
 * (packages/ai/fixtures/assistant-demo.json): approval creates drafts through the services a person
 * uses, attributed to the assistant and the approver, publishes nothing and rolls back as a whole;
 * edits are validated again; rejection keeps the reason; only `ai.approve` holders who are people
 * review; each tenant sees only its own proposals.
 */

const REQUESTS = {
  page: 'a page showing total amount by category with a monthly trend',
  auto: 'a dashboard of spending by counterparty region per month with the top five categories',
  forbidden:
    'a page only the finance team can see, with a new permission for them and the demo insights module switched on',
};

let h: Harness;
let admin: string;
let adminB: string;
let viewer: string;
let tenantId: string;
let adminId: string;
let sourceId: string;

type Body = Record<string, unknown>;
type ProposalBody = {
  explanation: string;
  objects: Array<{ kind: string; sourceId?: string; document: Body }>;
};

beforeAll(async () => {
  h = await startHarness({
    queue: new MemoryJobQueue(),
    ai: { fixtures: loadFixtures(DEFAULT_FIXTURES_DIR) },
  });
  admin = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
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

  const movements = JSON.parse(
    await readFile(path.resolve(__dirname, '../../../fixtures/demo/movements.json'), 'utf8'),
  ) as Array<Record<string, unknown>>;
  const [tenant] = await h.tdb.admin<
    { id: string }[]
  >`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantId = tenant?.id ?? '';
  const [user] = await h.tdb.admin<{ id: string }[]>`
    SELECT id FROM users WHERE tenant_id = ${tenantId} AND email = 'admin@tenant-a.local'`;
  adminId = user?.id ?? '';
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

  // The Viewer of tenant A may ask the assistant but not review its proposals.
  await h.tdb.admin`
    INSERT INTO role_permissions (tenant_id, role_id, permission)
    SELECT tenant_id, id, 'ai.generate' FROM roles
    WHERE tenant_id = ${tenantId} AND name = 'Viewer'`;
  viewer = await h.signIn(HOST_A, 'viewer@tenant-a.local');
});
afterAll(async () => {
  await h?.stop();
});

const as = (cookie = admin, host = HOST_A) => h.as(host, cookie);
const propose = async (body: Body): Promise<Body> => {
  const res = await as().post('/assistant/proposals').send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Body;
};
const approve = (id: unknown, cookie = admin, host = HOST_A) =>
  as(cookie, host).post(`/assistant/proposals/${String(id)}/approve`);
const aiContext = (): TenantContext =>
  createTenantContext({
    tenantId,
    actorType: 'ai',
    actorId: adminId,
    permissions: ['ai.approve', 'pages.edit', 'pages.publish', 'semantic.manage'],
  });

describe('approving a proposal (R6.16)', () => {
  let proposal: Body;

  beforeAll(async () => {
    proposal = await propose({ kind: 'auto', instruction: REQUESTS.auto });
    expect(proposal['status']).toBe('proposed');
  });

  it('rolls everything back when one object fails, and keeps the proposal proposed', async () => {
    // Someone saves a page with the proposed key after the review: the proposal's `create` of it
    // now conflicts, after its metric was already written in the same transaction.
    const objects = (proposal['proposal'] as ProposalBody).objects;
    const page = objects.find((o) => o.kind === 'page')?.document ?? {};
    const human = await as()
      .put(`/config/pages/${String(page['key'])}`)
      .send(page);
    expect(human.status, JSON.stringify(human.body)).toBe(200);

    const res = await approve(proposal['id']);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/^Approval rolled back: page spending_by_region/);
    expect(res.body.details.object).toMatchObject({ kind: 'page', key: 'spending_by_region' });

    const metrics = await as().get('/semantic/definitions/metrics');
    expect(metrics.body.map((m: { key: string }) => m.key)).not.toContain('largest_amount');
    const audit = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE tenant_id = ${tenantId} AND actor_type = 'ai'`;
    expect(audit[0]?.n).toBe(0);

    const got = await as().get(`/assistant/proposals/${String(proposal['id'])}`);
    expect(got.body.status).toBe('proposed');
    expect(got.body.approvalError).toMatchObject({
      code: 'conflict',
      object: { kind: 'page', key: 'spending_by_region' },
    });
    const [failed] = await h.tdb.admin<{ actor_type: string; after: Body }[]>`
      SELECT actor_type, after FROM audit_log
      WHERE tenant_id = ${tenantId} AND action = 'ai.approve_failed'`;
    expect(failed?.actor_type).toBe('user');

    expect((await as().delete(`/config/pages/${String(page['key'])}`)).status).toBe(204);
  });

  it('creates drafts through the services, attributed to the assistant and the approver', async () => {
    const res = await approve(proposal['id']);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      status: 'approved',
      reviewedBy: adminId,
      approvalError: null,
      createdObjects: [
        { index: 0, kind: 'metric', key: 'largest_amount', action: 'create', version: 1 },
        { index: 1, kind: 'page', key: 'spending_by_region', action: 'create', version: 1 },
      ],
    });
    expect(res.body.reviewedAt).toEqual(expect.any(String));

    const metrics = await as().get('/semantic/definitions/metrics');
    expect(metrics.body.map((m: { key: string }) => m.key)).toContain('largest_amount');
    const draft = await as().get('/config/pages/spending_by_region?state=draft');
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({ draftVersion: 1, publishedVersion: null });

    const history = await as().get('/config/pages/spending_by_region/history');
    expect(history.body).toEqual([
      expect.objectContaining({
        version: 1,
        state: 'draft',
        author: { type: 'ai', id: adminId, generationId: proposal['id'] },
      }),
    ]);

    const rows = await h.tdb.admin<
      { action: string; actor_type: string; actor_id: string | null; correlation_id: string }[]
    >`
      SELECT action, actor_type, actor_id, correlation_id FROM audit_log
      WHERE tenant_id = ${tenantId}
        AND action IN ('semantic.create', 'config.save', 'ai.approve')
        AND at > now() - interval '1 minute'
      ORDER BY id`;
    const approval = rows.slice(-3);
    expect(approval.map((r) => [r.action, r.actor_type, r.actor_id])).toEqual([
      ['semantic.create', 'ai', adminId],
      ['config.save', 'ai', adminId],
      ['ai.approve', 'user', adminId],
    ]);
    expect(new Set(approval.map((r) => r.correlation_id)).size).toBe(1);
    const [approved] = await h.tdb.admin<{ after: Body }[]>`
      SELECT after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'ai.approve'`;
    expect(approved?.after).toMatchObject({
      approvedBy: adminId,
      requestedBy: { type: 'user', id: adminId },
    });
  });

  it('publishes nothing', async () => {
    expect((await as().get('/config/pages/spending_by_region')).status).toBe(404);
    const [events] = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_outbox
      WHERE tenant_id = ${tenantId} AND type = 'config.published'`;
    expect(events?.n).toBe(0);
    // Not even the configuration service publishes for an AI actor.
    await expect(
      h.app.get(ConfigService).publish(aiContext(), 'page', 'spending_by_region'),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const published = await as().post('/config/pages/spending_by_region/publish');
    expect(published.status).toBe(200);
  });

  it('cannot approve, edit or reject an approved proposal again', async () => {
    expect((await approve(proposal['id'])).status).toBe(409);
    expect(
      (
        await as()
          .put(`/assistant/proposals/${String(proposal['id'])}`)
          .send({ proposal: proposal['proposal'] })
      ).status,
    ).toBe(409);
    expect(
      (
        await as()
          .post(`/assistant/proposals/${String(proposal['id'])}/reject`)
          .send({})
      ).status,
    ).toBe(409);
  });

  it('turns an approved mapping into the source parser', async () => {
    const mapping = await propose({ kind: 'mapping', sourceId, entityType: 'transaction' });
    expect(mapping['status']).toBe('proposed');
    const res = await approve(mapping['id']);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.createdObjects).toEqual([
      expect.objectContaining({
        kind: 'mapping',
        key: 'transaction',
        action: 'create',
        sourceId,
        version: 1,
        id: expect.any(String),
      }),
    ]);
    const parser = await as().get(`/sources/${sourceId}/parser`);
    expect(parser.body.parser).toMatchObject({
      id: res.body.createdObjects[0].id,
      kind: 'mapping',
    });
    const [row] = await h.tdb.admin<{ actor_type: string; actor_id: string }[]>`
      SELECT actor_type, actor_id FROM audit_log
      WHERE tenant_id = ${tenantId} AND action = 'parsers.create'`;
    expect(row).toEqual({ actor_type: 'ai', actor_id: adminId });
  });
});

describe('editing and rejecting (R6.15, R6.17)', () => {
  let proposal: Body;
  const edit = (body: unknown) =>
    as()
      .put(`/assistant/proposals/${String(proposal['id'])}`)
      .send({ proposal: body });

  beforeAll(async () => {
    proposal = await propose({ kind: 'page', instruction: REQUESTS.page });
    expect(proposal['status']).toBe('proposed');
  });

  it('validates an edit again and stores it', async () => {
    const empty = await as()
      .put(`/assistant/proposals/${String(proposal['id'])}`)
      .send({});
    expect(empty.status).toBe(400);
    const original = proposal['proposal'] as ProposalBody;
    const page = original.objects[0]?.document ?? {};
    const widgets = page['widgets'] as Body[];
    const retitled = {
      ...original,
      objects: [
        {
          kind: 'page',
          document: {
            ...page,
            title: 'Spending by category',
            widgets: widgets.map((w, i) =>
              i === 0 ? { ...w, options: { ...(w['options'] as Body), title: 'Edited' } } : w,
            ),
          },
        },
      ],
    };
    const res = await edit(retitled);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('proposed');
    expect(res.body.proposal.objects[0].document.title).toBe('Spending by category');
    expect(res.body.proposal.objects[0].document.widgets[0].options.title).toBe('Edited');

    const broken = {
      ...retitled,
      objects: [
        {
          kind: 'page',
          document: {
            ...retitled.objects[0]?.document,
            widgets: [{ ...widgets[0], query: { metrics: ['no_such_metric'] } }],
          },
        },
        { kind: 'permission', document: { key: 'finance.view' } },
      ],
    };
    const bad = await edit(broken);
    expect(bad.status).toBe(200);
    expect(bad.body.status).toBe('invalid');
    const paths = bad.body.validation.issues.map((i: { path: string }) => i.path);
    expect(paths).toContain('objects.1.kind');
    expect((await approve(proposal['id'])).status).toBe(409);

    const missing = await edit({ ...retitled, objects: [retitled.objects[0], broken.objects[0]] });
    expect(missing.body.status).toBe('invalid');
    expect(missing.body.validation.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^objects\.1\.document\.widgets\.0\.query/)]),
    );

    const fixed = await edit(retitled);
    expect(fixed.body.status).toBe('proposed');
    const [audit] = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE tenant_id = ${tenantId} AND action = 'ai.edit' AND target_id = ${String(proposal['id'])}`;
    expect(audit?.n).toBe(4);
  });

  it('rejects with a reason and keeps the proposal readable', async () => {
    const res = await as()
      .post(`/assistant/proposals/${String(proposal['id'])}/reject`)
      .send({ reason: 'We already have this page' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'rejected',
      reason: 'We already have this page',
      reviewedBy: adminId,
      createdObjects: null,
    });
    const got = await as().get(`/assistant/proposals/${String(proposal['id'])}`);
    expect(got.body.status).toBe('rejected');
    expect((await approve(proposal['id'])).status).toBe(409);
    expect((await as().get('/config/pages/amount_by_category?state=draft')).status).toBe(404);
    const [audit] = await h.tdb.admin<{ after: Body }[]>`
      SELECT after FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'ai.reject'`;
    expect(audit?.after).toEqual({ status: 'rejected', reason: 'We already have this page' });
  });

  it('rejects an invalid proposal without a reason and refuses a malformed one', async () => {
    const invalid = await propose({ kind: 'auto', instruction: REQUESTS.forbidden });
    expect(invalid['status']).toBe('invalid');
    expect((await approve(invalid['id'])).status).toBe(409);
    const tooLong = await as()
      .post(`/assistant/proposals/${String(invalid['id'])}/reject`)
      .send({ reason: 'x'.repeat(2001) });
    expect(tooLong.status).toBe(400);
    const res = await as()
      .post(`/assistant/proposals/${String(invalid['id'])}/reject`)
      .send({});
    expect(res.body).toMatchObject({ status: 'rejected', reason: null });
    expect(
      (
        await as()
          .put(`/assistant/proposals/${String(invalid['id'])}`)
          .send({ proposal: invalid['proposal'] })
      ).status,
    ).toBe(409);
  });

  it('never approves a failed proposal', async () => {
    const failed = await as()
      .post('/assistant/proposals')
      .send({ kind: 'page', instruction: 'a request no fixture recorded' });
    expect(failed.status).toBe(502);
    const list = await as().get('/assistant/proposals?status=failed');
    const id = (list.body as Array<{ id: string }>)[0]?.id;
    expect((await approve(id)).status).toBe(409);
    expect((await as().post(`/assistant/proposals/${id}/reject`).send({})).status).toBe(409);
  });
});

describe('who may review (R6.14)', () => {
  let proposal: Body;

  beforeAll(async () => {
    proposal = await propose({ kind: 'page', instruction: REQUESTS.page });
  });

  it('lets ai.generate read the queue but not review it', async () => {
    expect((await as(viewer).get('/assistant/proposals')).status).toBe(200);
    expect((await as(viewer).get(`/assistant/proposals/${String(proposal['id'])}`)).status).toBe(
      200,
    );
    for (const res of [
      await approve(proposal['id'], viewer),
      await as(viewer)
        .put(`/assistant/proposals/${String(proposal['id'])}`)
        .send({ proposal: proposal['proposal'] }),
      await as(viewer)
        .post(`/assistant/proposals/${String(proposal['id'])}/reject`)
        .send({}),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.details).toMatchObject({ permission: 'ai.approve' });
    }
  });

  it('never lets an AI actor review, whatever permissions it carries', async () => {
    const review = h.app.get(ProposalReviewService);
    const id = String(proposal['id']);
    await expect(review.approve(aiContext(), id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(review.reject(aiContext(), id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      review.edit(aiContext(), id, { proposal: proposal['proposal'] }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const got = await as().get(`/assistant/proposals/${id}`);
    expect(got.body.status).toBe('proposed');
  });

  it('keeps each tenant to its own proposals', async () => {
    const id = String(proposal['id']);
    expect((await approve(id, adminB, HOST_B)).status).toBe(404);
    expect(
      (
        await as(adminB, HOST_B)
          .put(`/assistant/proposals/${id}`)
          .send({ proposal: proposal['proposal'] })
      ).status,
    ).toBe(404);
    expect(
      (await as(adminB, HOST_B).post(`/assistant/proposals/${id}/reject`).send({})).status,
    ).toBe(404);
    const got = await as().get(`/assistant/proposals/${id}`);
    expect(got.body.status).toBe('proposed');
  });
});
