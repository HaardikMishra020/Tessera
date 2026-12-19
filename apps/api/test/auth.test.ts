import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';

let h: Harness;
let tdb: Harness['tdb'];
let server: Harness['server'];
const HOST_A = 'tenant-a.localhost:3000';
const HOST_B = 'tenant-b.localhost:3000';
const ADMIN_HOST = 'admin.localhost:3000';
const PASSWORD = 'tenant-local-password';

function cookieOf(res: request.Response): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return (first ?? '').split(';')[0] ?? '';
}

beforeAll(async () => {
  h = await startHarness();
  tdb = h.tdb;
  server = h.server;
});
afterAll(async () => {
  await h?.stop();
});

describe('tenant resolution (R1.6)', () => {
  it('returns 404 for an unknown tenant host', async () => {
    const res = await request(server).get('/api/v1/tenant').set('Host', 'nobody.localhost:3000');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: 'not_found' });
  });

  it('returns 404 for a bare host with no tenant label', async () => {
    const res = await request(server).get('/api/v1/tenant').set('Host', 'localhost:3000');
    expect(res.status).toBe(404);
  });

  it('resolves a known tenant and prefers X-Forwarded-Host from the proxy', async () => {
    const direct = await request(server).get('/api/v1/tenant').set('Host', HOST_A);
    expect(direct.body).toEqual({ slug: 'tenant-a', name: 'Tenant A' });
    const forwarded = await request(server)
      .get('/api/v1/tenant')
      .set('Host', 'localhost:4000')
      .set('X-Forwarded-Host', HOST_B);
    expect(forwarded.body).toEqual({ slug: 'tenant-b', name: 'Tenant B' });
  });

  it('health needs no tenant', async () => {
    const res = await request(server).get('/api/v1/health').set('Host', 'localhost:4000');
    expect(res.status).toBe(200);
  });
});

describe('tenant sign-in (R1.7, R1.10, R1.11)', () => {
  it('signs in with email and password and sets a host-only HttpOnly cookie', async () => {
    const res = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    expect(res.status).toBe(201);
    const header = String(res.headers['set-cookie']);
    expect(header).toMatch(/tessera_session=/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).not.toMatch(/Domain=/);
  });

  it('rejects a wrong password and a user from the other tenant with 401', async () => {
    const wrong = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: 'nope-nope' });
    expect(wrong.status).toBe(401);
    const other = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-b.local', password: PASSWORD });
    expect(other.status).toBe(401);
  });

  it('/auth/me returns the tenant and the permissions of the user roles', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'viewer@tenant-a.local', password: PASSWORD });
    const me = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', HOST_A)
      .set('Cookie', cookieOf(signIn));
    expect(me.status).toBe(200);
    expect(me.body.tenant.slug).toBe('tenant-a');
    expect(me.body.actor).toMatchObject({ type: 'user', email: 'viewer@tenant-a.local' });
    expect(me.body.permissions).toEqual(['pages.view', 'semantic.query']);
  });

  it('refuses a token issued by tenant A when presented on tenant B host', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    const cookie = cookieOf(signIn);
    expect(
      (await request(server).get('/api/v1/auth/me').set('Host', HOST_A).set('Cookie', cookie))
        .status,
    ).toBe(200);
    const crossed = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', HOST_B)
      .set('Cookie', cookie);
    expect(crossed.status).toBe(401);
  });

  it('ignores any tenant named in body, query or custom header', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    const me = await request(server)
      .get('/api/v1/auth/me?tenantId=00000000-0000-4000-8000-000000000000&tenant=tenant-b')
      .set('Host', HOST_A)
      .set('X-Tenant-Id', '00000000-0000-4000-8000-000000000000')
      .set('Cookie', cookieOf(signIn));
    expect(me.body.tenant.slug).toBe('tenant-a');
  });

  it('sign-out revokes the session so the cookie stops working', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    const cookie = cookieOf(signIn);
    expect(
      (
        await request(server)
          .post('/api/v1/auth/sign-out')
          .set('Host', HOST_A)
          .set('Cookie', cookie)
      ).status,
    ).toBe(201);
    expect(
      (await request(server).get('/api/v1/auth/me').set('Host', HOST_A).set('Cookie', cookie))
        .status,
    ).toBe(401);
    const revoked = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM sessions WHERE revoked_at IS NOT NULL`;
    expect(revoked[0]?.n).toBeGreaterThan(0);
  });

  it('writes sign-in and failed sign-in to the audit log of that tenant only', async () => {
    const rows = await tdb.admin<{ action: string; slug: string }[]>`
      SELECT a.action, t.slug FROM audit_log a JOIN tenants t ON t.id = a.tenant_id ORDER BY a.at`;
    expect(rows.some((r) => r.action === 'auth.sign_in' && r.slug === 'tenant-a')).toBe(true);
    expect(rows.some((r) => r.action === 'auth.sign_in_failed' && r.slug === 'tenant-a')).toBe(
      true,
    );
    expect(rows.filter((r) => r.slug === 'tenant-b')).toEqual([]);
  });
});

describe('platform administrators (R1.14)', () => {
  it('signs in on the platform host only, then must choose a tenant before acting', async () => {
    const onTenantHost = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    expect(onTenantHost.status).toBe(403);
    const signIn = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', ADMIN_HOST)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    expect(signIn.status).toBe(201);
    const cookie = cookieOf(signIn);
    const meBefore = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie);
    expect(meBefore.status).toBe(403);
    const act = await request(server)
      .post('/api/v1/auth/platform/act-as')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie)
      .send({ tenantSlug: 'tenant-b' });
    expect(act.status).toBe(201);
    expect(act.body.slug).toBe('tenant-b');
    const me = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie);
    expect(me.body.actor.type).toBe('platform_admin');
    expect(me.body.permissions).toContain('users.manage');
    const audit = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log a JOIN tenants t ON t.id = a.tenant_id WHERE a.action = 'auth.platform_act_as' AND t.slug = 'tenant-b' AND a.actor_type = 'platform_admin'`;
    expect(audit[0]?.n).toBe(1);
  });

  it('a platform cookie is not a tenant session', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', ADMIN_HOST)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    const res = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', HOST_A)
      .set('Cookie', cookieOf(signIn));
    expect(res.status).toBe(401);
  });

  it('signs out without choosing a tenant, and the session stops working', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', ADMIN_HOST)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    const cookie = cookieOf(signIn);
    const tenantRoute = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie);
    expect(tenantRoute.status).toBe(403);
    expect(tenantRoute.body.message).toMatch(/choose a tenant/i);

    const signOut = await request(server)
      .post('/api/v1/auth/sign-out')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie);
    expect(signOut.status).toBe(201);
    expect(String(signOut.headers['set-cookie'])).toMatch(/tessera_session=;/);
    const after = await request(server)
      .get('/api/v1/auth/platform/me')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie);
    expect(after.status).toBe(401);
  });

  it('signs out while acting on a tenant', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', ADMIN_HOST)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    const cookie = cookieOf(signIn);
    await request(server)
      .post('/api/v1/auth/platform/act-as')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookie)
      .send({ tenantSlug: 'tenant-a' });
    expect(
      (
        await request(server)
          .post('/api/v1/auth/sign-out')
          .set('Host', ADMIN_HOST)
          .set('Cookie', cookie)
      ).status,
    ).toBe(201);
    expect(
      (
        await request(server)
          .get('/api/v1/auth/platform/me')
          .set('Host', ADMIN_HOST)
          .set('Cookie', cookie)
      ).status,
    ).toBe(401);
  });
});

describe('sign-out in every session state', () => {
  it('clears the cookie when the session is already revoked or missing', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    const cookie = cookieOf(signIn);
    await request(server).post('/api/v1/auth/sign-out').set('Host', HOST_A).set('Cookie', cookie);
    const again = await request(server)
      .post('/api/v1/auth/sign-out')
      .set('Host', HOST_A)
      .set('Cookie', cookie);
    expect(again.status).toBe(201);
    expect(String(again.headers['set-cookie'])).toMatch(/tessera_session=;/);
    const none = await request(server).post('/api/v1/auth/sign-out').set('Host', HOST_A);
    expect(none.status).toBe(201);
    const platformNone = await request(server)
      .post('/api/v1/auth/sign-out')
      .set('Host', ADMIN_HOST)
      .set('Cookie', 'tessera_session=not-a-real-token');
    expect(platformNone.status).toBe(201);
  });

  it('a tenant session cannot end a session of the other tenant', async () => {
    const a = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', HOST_A)
      .send({ email: 'admin@tenant-a.local', password: PASSWORD });
    const cookieA = cookieOf(a);
    const onB = await request(server)
      .post('/api/v1/auth/sign-out')
      .set('Host', HOST_B)
      .set('Cookie', cookieA);
    expect(onB.status).toBe(201);
    const stillA = await request(server)
      .get('/api/v1/auth/me')
      .set('Host', HOST_A)
      .set('Cookie', cookieA);
    expect(stillA.status).toBe(200);
  });

  it('other tenant routes still refuse a platform session with no acting tenant', async () => {
    const signIn = await request(server)
      .post('/api/v1/auth/platform/sign-in')
      .set('Host', ADMIN_HOST)
      .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
    const res = await request(server)
      .get('/api/v1/entity-types')
      .set('Host', ADMIN_HOST)
      .set('Cookie', cookieOf(signIn));
    expect(res.status).toBe(403);
  });
});
