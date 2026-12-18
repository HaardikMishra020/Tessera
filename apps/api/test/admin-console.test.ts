import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_HOST, HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * Routes the minimum admin console needs (T1.15, R1.36): platform tenant creation, users and roles
 * of the acting tenant, and the audit log. Each is checked for refusal without the permission and
 * for the audit row it leaves.
 */
let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let platform: string;

function cookieOf(res: request.Response): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return (first ?? '').split(';')[0] ?? '';
}

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const signIn = await request(h.server)
    .post('/api/v1/auth/platform/sign-in')
    .set('Host', ADMIN_HOST)
    .send({ email: 'admin@tessera.local', password: 'admin-local-password' });
  platform = cookieOf(signIn);
});
afterAll(async () => {
  await h?.stop();
});

type Role = { id: string; name: string; permissions: string[] };
type User = { id: string; email: string; roles: { id: string; name: string }[] };

describe('platform tenants (R1.36)', () => {
  it('lists the seeded tenants to a platform administrator without an acting tenant', async () => {
    const res = await h.as(ADMIN_HOST, platform).get('/platform/tenants');
    expect(res.status).toBe(200);
    expect(res.body.map((t: { slug: string }) => t.slug)).toEqual(['tenant-a', 'tenant-b']);
  });

  it('is refused to tenant users and on a tenant host', async () => {
    expect((await h.as(HOST_A, adminA).get('/platform/tenants')).status).toBe(403);
    expect((await h.as(HOST_A, platform).get('/platform/tenants')).status).toBe(403);
  });

  it('validates the body and creates a tenant with routing, partition, roles and its first admin', async () => {
    const invalid = await h
      .as(ADMIN_HOST, platform)
      .post('/platform/tenants')
      .send({ slug: 'Tenant C', name: '', adminEmail: 'nope', adminPassword: 'short' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.details.issues.map((i: { path: string }) => i.path).sort()).toEqual([
      'adminEmail',
      'adminPassword',
      'name',
      'slug',
    ]);

    const created = await h.as(ADMIN_HOST, platform).post('/platform/tenants').send({
      slug: 'tenant-c',
      name: 'Tenant C',
      adminEmail: 'Admin@tenant-c.local',
      adminPassword: 'tenant-c-password',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      slug: 'tenant-c',
      name: 'Tenant C',
      status: 'active',
      adminUser: { email: 'admin@tenant-c.local' },
    });
    expect(JSON.stringify(created.body)).not.toMatch(/passwordHash|password_hash/);

    const again = await h.as(ADMIN_HOST, platform).post('/platform/tenants').send({
      slug: 'tenant-c',
      name: 'Tenant C',
      adminEmail: 'admin@tenant-c.local',
      adminPassword: 'tenant-c-password',
    });
    expect(again.status).toBe(409);

    const rows = await h.tdb.admin<{ partition: string | null; roles: number; routing: number }[]>`
      SELECT (SELECT relname FROM pg_class WHERE relname = 'records_' || replace(t.id::text, '-', '')) AS partition,
             (SELECT count(*) FROM roles r WHERE r.tenant_id = t.id)::int AS roles,
             (SELECT count(*) FROM tenant_routing tr WHERE tr.tenant_id = t.id)::int AS routing
      FROM tenants t WHERE t.slug = 'tenant-c'`;
    expect(rows[0]?.partition).not.toBeNull();
    expect(rows[0]).toMatchObject({ roles: 3, routing: 1 });
    const audit = await h.tdb.admin<{ action: string; actor_type: string }[]>`
      SELECT a.action, a.actor_type FROM audit_log a JOIN tenants t ON t.id = a.tenant_id WHERE t.slug = 'tenant-c'`;
    expect(audit).toEqual([{ action: 'tenants.create', actor_type: 'platform_admin' }]);
  });

  it('the new tenant resolves by host and its admin can sign in there', async () => {
    const tenant = await request(h.server)
      .get('/api/v1/tenant')
      .set('Host', 'tenant-c.localhost:3000');
    expect(tenant.body).toEqual({ slug: 'tenant-c', name: 'Tenant C' });
    const cookie = await h.signIn(
      'tenant-c.localhost:3000',
      'admin@tenant-c.local',
      'tenant-c-password',
    );
    const me = await h.as('tenant-c.localhost:3000', cookie).get('/auth/me');
    expect(me.body.permissions).toContain('users.manage');
  });
});

describe('users and roles (R1.12, R1.36)', () => {
  let roles: Role[];
  let created: User;

  it('a viewer may not list users or roles', async () => {
    const users = await h.as(HOST_A, viewerA).get('/users');
    expect(users.status).toBe(403);
    expect(users.body.details).toMatchObject({ anyOf: ['users.manage', 'roles.manage'] });
    expect((await h.as(HOST_A, viewerA).get('/roles')).status).toBe(403);
  });

  it('lists the seeded roles with their permissions and the users with their roles, without hashes', async () => {
    const res = await h.as(HOST_A, adminA).get('/roles');
    expect(res.status).toBe(200);
    roles = res.body;
    expect(roles.map((r) => r.name)).toEqual(['Editor', 'Tenant Admin', 'Viewer']);
    expect(roles.find((r) => r.name === 'Viewer')?.permissions).toEqual([
      'pages.view',
      'semantic.query',
    ]);
    const users = await h.as(HOST_A, adminA).get('/users');
    expect(users.status).toBe(200);
    expect(users.body.map((u: User) => u.email)).toEqual([
      'admin@tenant-a.local',
      'viewer@tenant-a.local',
    ]);
    expect(users.body[1].roles.map((r: { name: string }) => r.name)).toEqual(['Viewer']);
    expect(JSON.stringify(users.body)).not.toMatch(/passwordHash|password_hash|\$argon2/);
  });

  it('creates a user with roles, refuses duplicates, a short password and foreign roles', async () => {
    const editor = roles.find((r) => r.name === 'Editor');
    const res = await h
      .as(HOST_A, adminA)
      .post('/users')
      .send({ email: 'Editor@tenant-a.local', password: 'editor-password', roleIds: [editor?.id] });
    expect(res.status).toBe(201);
    created = res.body;
    expect(created).toMatchObject({
      email: 'editor@tenant-a.local',
      roles: [{ name: 'Editor' }],
    });
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .post('/users')
          .send({ email: 'editor@tenant-a.local', password: 'editor-password' })
      ).status,
    ).toBe(409);
    const short = await h
      .as(HOST_A, adminA)
      .post('/users')
      .send({ email: 'x@tenant-a.local', password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.details.issues[0].path).toBe('password');
    const rolesB: Role[] = (await h.as(HOST_B, adminB).get('/roles')).body;
    const foreign = await h
      .as(HOST_A, adminA)
      .post('/users')
      .send({ email: 'y@tenant-a.local', password: 'long-enough', roleIds: [rolesB[0]?.id] });
    expect(foreign.status).toBe(400);
    expect(foreign.body.details.issues[0].path).toBe('roleIds.0');
    expect((await h.as(HOST_A, viewerA).post('/users').send({})).status).toBe(403);
  });

  it('the new user can sign in with the Editor permissions', async () => {
    const cookie = await h.signIn(HOST_A, 'editor@tenant-a.local', 'editor-password');
    const me = await h.as(HOST_A, cookie).get('/auth/me');
    expect(me.body.permissions).toContain('pages.edit');
    expect(me.body.permissions).not.toContain('users.manage');
  });

  it('replaces roles, 404s for a user of another tenant, and audits every change', async () => {
    const viewer = roles.find((r) => r.name === 'Viewer');
    const res = await h
      .as(HOST_A, adminA)
      .put(`/users/${created.id}/roles`)
      .send({ roleIds: [viewer?.id] });
    expect(res.status).toBe(200);
    expect(res.body.roles.map((r: { name: string }) => r.name)).toEqual(['Viewer']);
    expect(
      (await h.as(HOST_B, adminB).put(`/users/${created.id}/roles`).send({ roleIds: [] })).status,
    ).toBe(404);
    expect((await h.as(HOST_B, adminB).get('/users')).body.map((u: User) => u.email)).toEqual([
      'admin@tenant-b.local',
      'viewer@tenant-b.local',
    ]);
    const audit = await h.tdb.admin<{ action: string; after: { roles: string[] } }[]>`
      SELECT a.action, a.after FROM audit_log a JOIN tenants t ON t.id = a.tenant_id
      WHERE t.slug = 'tenant-a' AND a.action LIKE 'users.%' ORDER BY a.at`;
    expect(audit.map((a) => a.action)).toEqual(['users.create', 'users.set_roles']);
    expect(audit[1]?.after).toEqual({ roles: ['Viewer'] });
  });
});

describe('audit log (R1.36)', () => {
  it('needs audit.view, is newest first, paginates and is tenant-scoped', async () => {
    expect((await h.as(HOST_A, viewerA).get('/audit')).status).toBe(403);
    const page = await h.as(HOST_A, adminA).get('/audit?limit=3');
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ limit: 3, offset: 0 });
    expect(page.body.entries).toHaveLength(3);
    const times = page.body.entries.map((e: { at: string }) => e.at);
    expect([...times].sort().reverse()).toEqual(times);
    const next = await h.as(HOST_A, adminA).get('/audit?limit=3&offset=3');
    expect(next.body.entries.map((e: { id: string }) => e.id)).not.toContain(
      page.body.entries[0].id,
    );
    const all = await h.as(HOST_A, adminA).get('/audit?limit=200');
    const actions = all.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('users.create');
    expect(actions).not.toContain('tenants.create');
    const fromB = await h.as(HOST_B, adminB).get('/audit?limit=200');
    expect(fromB.body.entries.map((e: { action: string }) => e.action)).not.toContain(
      'users.create',
    );
  });

  it('a platform administrator acting on a tenant reads that tenant log from the platform host', async () => {
    await h.as(ADMIN_HOST, platform).post('/auth/platform/act-as').send({ tenantSlug: 'tenant-c' });
    const me = await h.as(ADMIN_HOST, platform).get('/auth/me');
    expect(me.body.tenant).toMatchObject({ slug: 'tenant-c', name: 'Tenant C' });
    const res = await h.as(ADMIN_HOST, platform).get('/audit');
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: { action: string }) => e.action)).toEqual([
      'auth.platform_act_as',
      'auth.sign_in',
      'tenants.create',
    ]);
    const users = await h.as(ADMIN_HOST, platform).get('/users');
    expect(users.body.map((u: User) => u.email)).toEqual(['admin@tenant-c.local']);
  });
});
