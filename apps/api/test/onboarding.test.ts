import type { LoadedModule } from '@tessera/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_HOST, HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * The onboarding checklist API (Spec 05, T5.3, R5.1 to R5.5): permission refusal, the "not
 * needed" mark for step 6 with its audit row and merged settings, isolation between tenants, the
 * modules step turning done once a customer module is enabled, and the platform progress listing.
 */
const modules: LoadedModule[] = [
  {
    packageName: '@fixture/platform',
    manifest: {
      key: 'platform_fixture',
      name: 'Platform fixture',
      version: '1.0.0',
      platform: true,
    },
  },
  {
    packageName: '@fixture/extra',
    manifest: { key: 'fixture_extra', name: 'Fixture extra', version: '1.0.0' },
  },
];

interface Step {
  key: string;
  status: string;
  optional: boolean;
  notNeeded: { actorType: string; actorId: string | null; at: string } | null;
}
interface View {
  tenant: { slug: string } | null;
  steps: Step[];
  completed: number;
  total: number;
}

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let platform: string;
let tenantA: string;

function step(view: View, key: string): Step | undefined {
  return view.steps.find((s) => s.key === key);
}

async function audits(action: string, tenantId: string): Promise<number> {
  const [row] = await h.tdb.admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = ${tenantId} AND action = ${action}`;
  return row?.n ?? 0;
}

beforeAll(async () => {
  h = await startHarness({ modules });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const res = await request(h.server)
    .post('/api/v1/auth/platform/sign-in')
    .set('Host', ADMIN_HOST)
    .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
  const raw = res.headers['set-cookie'];
  platform = ((Array.isArray(raw) ? raw[0] : raw) ?? '').split(';')[0] ?? '';
  const [t] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantA = t?.id ?? '';
  // Settings written by other increments (T2.18, T3.1) must survive the onboarding mark.
  await h.tdb.admin`
    UPDATE tenants SET settings = '{"reportingCurrency":"EUR","ai":{"monthlyTokenLimit":5000}}'::jsonb
    WHERE id = ${tenantA}`;
});
afterAll(async () => {
  await h?.stop();
});

describe('onboarding checklist (R5.1 to R5.5)', () => {
  it('refuses a user without users.manage, and marking without modules.manage', async () => {
    const view = await h.as(HOST_A, viewerA).get('/onboarding');
    expect(view.status).toBe(403);
    expect(view.body).toMatchObject({ details: { permission: 'users.manage' } });
    const mark = await h.as(HOST_A, viewerA).post('/onboarding/steps/modules/not-needed');
    expect(mark.status).toBe(403);
    expect(mark.body).toMatchObject({ details: { permission: 'modules.manage' } });
    expect(await audits('onboarding.mark_not_needed', tenantA)).toBe(0);
  });

  it('lists the eight steps with status computed from the tenant state', async () => {
    const res = await h.as(HOST_A, adminA).get('/onboarding');
    expect(res.status).toBe(200);
    const view = res.body as View;
    expect(view.tenant?.slug).toBe('tenant-a');
    expect(view.total).toBe(8);
    expect(view.steps.map((s) => s.key)).toEqual([
      'tenant',
      'sources',
      'mappings',
      'ingestion',
      'dashboards',
      'modules',
      'users',
      'access',
    ]);
    expect(step(view, 'tenant')?.status).toBe('done');
    // The seed gives tenant-a a viewer besides its first administrator.
    expect(step(view, 'users')?.status).toBe('done');
    expect(step(view, 'modules')?.status).toBe('todo');
    expect(view.completed).toBe(view.steps.filter((s) => s.status !== 'todo').length);
  });

  it('refuses marking a step that is not optional, and an unknown step', async () => {
    const fixed = await h.as(HOST_A, adminA).post('/onboarding/steps/users/not-needed');
    expect(fixed.status).toBe(400);
    const unknown = await h.as(HOST_A, adminA).post('/onboarding/steps/nonsense/not-needed');
    expect(unknown.status).toBe(404);
  });

  it('marks step 6 not needed with who and when, an audit row and the other settings kept', async () => {
    const before = (await h.as(HOST_A, adminA).get('/onboarding')).body as View;
    const res = await h.as(HOST_A, adminA).post('/onboarding/steps/modules/not-needed');
    expect(res.status).toBe(200);
    const view = res.body as View;
    expect(step(view, 'modules')).toMatchObject({
      status: 'not_needed',
      notNeeded: { actorType: 'user' },
    });
    expect(step(view, 'modules')?.notNeeded?.actorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(view.completed).toBe(before.completed + 1);
    expect(await audits('onboarding.mark_not_needed', tenantA)).toBe(1);

    // Marking again changes nothing and writes no second row.
    expect((await h.as(HOST_A, adminA).post('/onboarding/steps/modules/not-needed')).status).toBe(
      200,
    );
    expect(await audits('onboarding.mark_not_needed', tenantA)).toBe(1);

    const [row] = await h.tdb.admin<{ settings: Record<string, unknown> }[]>`
      SELECT settings FROM tenants WHERE id = ${tenantA}`;
    expect(row?.settings).toMatchObject({
      reportingCurrency: 'EUR',
      ai: { monthlyTokenLimit: 5000 },
      onboarding: { notNeeded: { modules: { actorType: 'user' } } },
    });
  });

  it('keeps the mark inside the tenant (isolation)', async () => {
    const res = await h.as(HOST_B, adminB).get('/onboarding');
    expect(res.status).toBe(200);
    expect(step(res.body as View, 'modules')?.status).toBe('todo');
    const [b] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-b'`;
    expect(await audits('onboarding.mark_not_needed', b?.id ?? '')).toBe(0);
  });

  it('undoes the mark with an audit row', async () => {
    const res = await h.as(HOST_A, adminA).delete('/onboarding/steps/modules/not-needed');
    expect(res.status).toBe(200);
    expect(step(res.body as View, 'modules')).toMatchObject({ status: 'todo', notNeeded: null });
    expect(await audits('onboarding.unmark_not_needed', tenantA)).toBe(1);
    const [row] = await h.tdb.admin<{ settings: Record<string, unknown> }[]>`
      SELECT settings FROM tenants WHERE id = ${tenantA}`;
    expect(row?.settings).toEqual({
      reportingCurrency: 'EUR',
      ai: { monthlyTokenLimit: 5000 },
      onboarding: { notNeeded: {} },
    });
  });

  it('turns step 6 done when a customer module is enabled; platform modules do not count', async () => {
    const enabled = await h.as(HOST_A, adminA).post('/modules/fixture_extra/enable');
    expect(enabled.status).toBe(200);
    const view = (await h.as(HOST_A, adminA).get('/onboarding')).body as View;
    expect(step(view, 'modules')?.status).toBe('done');
    const other = (await h.as(HOST_B, adminB).get('/onboarding')).body as View;
    expect(step(other, 'modules')?.status).toBe('todo');
  });

  it('lists every tenant progress for platform administrators only', async () => {
    expect((await h.as(HOST_A, adminA).get('/platform/onboarding')).status).toBe(403);
    const res = await h.as(ADMIN_HOST, platform).get('/platform/onboarding');
    expect(res.status).toBe(200);
    const rows = res.body as { slug: string; completed: number; total: number }[];
    expect(rows.map((r) => r.slug)).toEqual(['tenant-a', 'tenant-b']);
    const a = (await h.as(HOST_A, adminA).get('/onboarding')).body as View;
    expect(rows[0]).toMatchObject({ completed: a.completed, total: 8 });

    // Acting on the tenant opens the same checklist (R5.1).
    await h.as(ADMIN_HOST, platform).post('/auth/platform/act-as').send({ tenantSlug: 'tenant-b' });
    const acting = await h.as(ADMIN_HOST, platform).get('/onboarding');
    expect(acting.status).toBe(200);
    expect((acting.body as View).tenant?.slug).toBe('tenant-b');
    const mark = await h.as(ADMIN_HOST, platform).post('/onboarding/steps/modules/not-needed');
    expect(step(mark.body as View, 'modules')?.notNeeded?.actorType).toBe('platform_admin');
  });
});
