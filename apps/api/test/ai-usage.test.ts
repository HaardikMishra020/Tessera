import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { summariseUsage, usageMonth } from '../src/ai-usage/ai-usage-summary';
import { ADMIN_HOST, HOST_A, HOST_B, startHarness, type Harness } from './harness';

/** Spec 03, T3.5 (R3.25): `GET /ai/usage` per tenant and `GET /platform/ai-usage` across tenants. */

let h: Harness;
let adminA: string;
let adminB: string;
let viewerA: string;
let platform: string;
let tenantA: string;
let tenantB: string;

const now = new Date();
const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 3));
const lastMonth = lastMonthStart.toISOString().slice(0, 7);

async function usage(
  tenantId: string,
  row: {
    purpose: string;
    model?: string;
    outcome?: string;
    input: number;
    output: number;
    cost: string | null;
    at?: Date;
  },
): Promise<void> {
  await h.tdb.admin`
    INSERT INTO ai_usage (tenant_id, purpose, provider, model, input_tokens, output_tokens,
      cost_usd, duration_ms, outcome, created_at)
    VALUES (${tenantId}, ${row.purpose}, 'fake', ${row.model ?? 'fake-model'}, ${row.input},
      ${row.output}, ${row.cost}, 120, ${row.outcome ?? 'ok'}, ${row.at ?? new Date()})`;
}

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  const signIn = await request(h.server)
    .post('/api/v1/auth/platform/sign-in')
    .set('Host', ADMIN_HOST)
    .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
  const raw = signIn.headers['set-cookie'];
  platform = ((Array.isArray(raw) ? raw[0] : raw) ?? '').split(';')[0] ?? '';
  const rows = await h.tdb.admin<{ id: string; slug: string }[]>`
    SELECT id, slug FROM tenants WHERE slug IN ('tenant-a', 'tenant-b')`;
  tenantA = rows.find((r) => r.slug === 'tenant-a')?.id ?? '';
  tenantB = rows.find((r) => r.slug === 'tenant-b')?.id ?? '';

  await usage(tenantA, { purpose: 'extract_records', input: 1000, output: 200, cost: '0.008000' });
  await usage(tenantA, { purpose: 'extract_records', input: 500, output: 100, cost: '0.004000' });
  await usage(tenantA, {
    purpose: 'generate_config',
    model: 'unpriced-model',
    input: 300,
    output: 0,
    cost: null,
    outcome: 'refused',
  });
  await usage(tenantA, {
    purpose: 'extract_records',
    input: 9999,
    output: 1,
    cost: '1.000000',
    at: lastMonthStart,
  });
  await usage(tenantB, { purpose: 'suggest_mapping', input: 70, output: 7, cost: '0.000100' });
  await h.tdb.admin`
    UPDATE tenants SET settings = settings || '{"ai": {"monthlyTokenLimit": 50000}}'::jsonb
    WHERE id = ${tenantB}`;
});

afterAll(async () => {
  await h?.stop();
});

describe('GET /ai/usage (R3.25)', () => {
  it('totals the acting tenant month to date against the platform default limit', async () => {
    const res = await h.as(HOST_A, adminA).get('/ai/usage');
    expect(res.status).toBe(200);
    expect(res.body.month).toBe(thisMonth);
    expect(res.body.current).toBe(true);
    expect(res.body.limit).toEqual({ tokens: 2_000_000, source: 'platform' });
    expect(res.body.gateway.provider).toEqual(expect.any(String));
    expect(res.body.totals).toMatchObject({
      calls: 3,
      inputTokens: 1800,
      outputTokens: 300,
      tokens: 2100,
      costUsd: 0.012,
      unpricedCalls: 1,
    });
    const purposes = Object.fromEntries(
      (res.body.byPurpose as { key: string; tokens: number; costUsd: number | null }[]).map((g) => [
        g.key,
        g,
      ]),
    );
    expect(purposes['extract_records']).toMatchObject({ tokens: 1800, costUsd: 0.012 });
    expect(purposes['generate_config']).toMatchObject({ tokens: 300, costUsd: null });
    expect(res.body.byOutcome.map((g: { key: string }) => g.key).sort()).toEqual(['ok', 'refused']);
    expect(res.body.recent).toHaveLength(3);
    expect(res.body.recent[0]).toMatchObject({ provider: 'fake', durationMs: 120 });
  });

  it('reads an earlier month and refuses a malformed one', async () => {
    const res = await h.as(HOST_A, adminA).get(`/ai/usage?month=${lastMonth}`);
    expect(res.status).toBe(200);
    expect(res.body.current).toBe(false);
    expect(res.body.totals).toMatchObject({ calls: 1, tokens: 10000, costUsd: 1 });
    const bad = await h.as(HOST_A, adminA).get('/ai/usage?month=2026-13');
    expect(bad.status).toBe(400);
    expect(bad.body.details.issues[0].path).toBe('month');
  });

  it('shows tenant B only its own calls, with its own limit', async () => {
    const res = await h.as(HOST_B, adminB).get('/ai/usage');
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ calls: 1, tokens: 77 });
    expect(res.body.recent.map((c: { purpose: string }) => c.purpose)).toEqual(['suggest_mapping']);
    expect(res.body.limit).toEqual({ tokens: 50_000, source: 'tenant' });
  });

  it('refuses a user without audit.view', async () => {
    const res = await h.as(HOST_A, viewerA).get('/ai/usage');
    expect(res.status).toBe(403);
  });
});

describe('GET /platform/ai-usage (R3.25)', () => {
  it('lists every tenant for a platform administrator', async () => {
    const res = await h.as(ADMIN_HOST, platform).get('/platform/ai-usage');
    expect(res.status).toBe(200);
    const bySlug = Object.fromEntries(
      (res.body.tenants as { slug: string; tokens: number; calls: number }[]).map((t) => [
        t.slug,
        t,
      ]),
    );
    expect(bySlug['tenant-a']).toMatchObject({ calls: 3, tokens: 2100 });
    expect(bySlug['tenant-b']).toMatchObject({
      calls: 1,
      tokens: 77,
      limit: { tokens: 50_000, source: 'tenant' },
    });
    expect(res.body.totals.calls).toBeGreaterThanOrEqual(4);
  });

  it('is not served to a tenant administrator', async () => {
    const res = await h.as(HOST_A, adminA).get('/platform/ai-usage');
    expect([401, 403, 404]).toContain(res.status);
  });
});

describe('usage summary helpers', () => {
  it('maps a month to its UTC range', () => {
    const m = usageMonth('2026-12');
    expect(m?.from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(m?.to.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(usageMonth(undefined, new Date('2026-02-14T10:00:00Z'))?.month).toBe('2026-02');
    expect(usageMonth('2026-1')).toBeNull();
  });

  it('keeps cost unknown when no call was priced', () => {
    const summary = summariseUsage([]);
    expect(summary.totals).toMatchObject({ calls: 0, tokens: 0, costUsd: null });
  });
});
