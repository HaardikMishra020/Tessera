import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_HOST, HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * Custom roles and the permission listing (T5.1, R5.6 to R5.11): create, rename, set permissions
 * and delete; system roles read-only; unknown keys and grants above the actor's own permissions
 * refused; every change audited with before and after; tenant isolation; and a role change
 * reaching its users on their next request without signing them out.
 */
let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let platform: string;

type Role = {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
};
type Group = { owner: string; permissions: { key: string; description: string }[] };

function cookieOf(res: request.Response): string {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return (first ?? '').split(';')[0] ?? '';
}

async function rolesOf(cookie: string, host = HOST_A): Promise<Role[]> {
  const res = await h.as(host, cookie).get('/roles');
  expect(res.status).toBe(200);
  return res.body as Role[];
}

async function auditFor(targetId: string) {
  return h.tdb.admin<{ action: string; actor_type: string; before: unknown; after: unknown }[]>`
    SELECT action, actor_type, before, after FROM audit_log
    WHERE target_type = 'role' AND target_id = ${targetId} ORDER BY id`;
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

describe('permission listing (R5.6)', () => {
  it('groups registered permissions by owner with descriptions', async () => {
    const res = await h.as(HOST_A, adminA).get('/permissions');
    expect(res.status).toBe(200);
    const groups = res.body as Group[];
    expect(groups[0]?.owner).toBe('core');
    const core = groups[0]?.permissions ?? [];
    expect(core.map((p) => p.key)).toContain('roles.manage');
    expect(core.find((p) => p.key === 'pages.view')?.description).toMatch(/published pages/);
    expect(core.map((p) => p.key)).toEqual([...core.map((p) => p.key)].sort());
  });

  it('is refused without roles.manage', async () => {
    const res = await h.as(HOST_A, viewerA).get('/permissions');
    expect(res.status).toBe(403);
    expect(res.body.details).toMatchObject({ permission: 'roles.manage' });
  });
});

describe('custom roles (R5.6, R5.7, R5.10)', () => {
  let analyst: Role;

  it('creates a role and audits it', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: '  Analyst ', permissions: ['semantic.query', 'pages.view', 'pages.view'] });
    expect(res.status).toBe(201);
    analyst = res.body as Role;
    expect(analyst).toMatchObject({
      name: 'Analyst',
      isSystem: false,
      permissions: ['pages.view', 'semantic.query'],
      userCount: 0,
    });
    expect(await auditFor(analyst.id)).toEqual([
      {
        action: 'roles.create',
        actor_type: 'user',
        before: null,
        after: { name: 'Analyst', permissions: ['pages.view', 'semantic.query'] },
      },
    ]);
    expect((await rolesOf(adminA)).map((r) => r.name)).toEqual([
      'Analyst',
      'Editor',
      'Tenant Admin',
      'Viewer',
    ]);
  });

  it('validates the body and refuses a duplicate name regardless of case', async () => {
    const invalid = await h.as(HOST_A, adminA).post('/roles').send({ name: ' ', permissions: 'x' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.details.issues.map((i: { path: string }) => i.path).sort()).toEqual([
      'name',
      'permissions',
    ]);
    const dup = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: 'analyst', permissions: [] });
    expect(dup.status).toBe(409);
    expect(dup.body.details).toMatchObject({ reason: 'name_taken' });
    const system = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: 'viewer', permissions: [] });
    expect(system.status).toBe(409);
  });

  it('refuses an unregistered permission, naming it (R5.8)', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: 'Broken', permissions: ['pages.view', 'pages.teleport'] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('pages.teleport');
    expect(res.body.details.issues).toEqual([
      { path: 'permissions.1', message: 'permission pages.teleport is not registered' },
    ]);
    const update = await h
      .as(HOST_A, adminA)
      .put(`/roles/${analyst.id}`)
      .send({ permissions: ['nope.nope'] });
    expect(update.status).toBe(400);
    expect(update.body.message).toContain('nope.nope');
  });

  it('renames and sets permissions, auditing before and after', async () => {
    const renamed = await h
      .as(HOST_A, adminA)
      .put(`/roles/${analyst.id}`)
      .send({ name: 'Data Analyst' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      name: 'Data Analyst',
      permissions: ['pages.view', 'semantic.query'],
    });
    const perms = await h
      .as(HOST_A, adminA)
      .put(`/roles/${analyst.id}`)
      .send({ permissions: ['pages.view', 'records.export'] });
    expect(perms.status).toBe(200);
    expect(perms.body.permissions).toEqual(['pages.view', 'records.export']);
    const empty = await h.as(HOST_A, adminA).put(`/roles/${analyst.id}`).send({});
    expect(empty.status).toBe(400);
    const dupName = await h.as(HOST_A, adminA).put(`/roles/${analyst.id}`).send({ name: 'Editor' });
    expect(dupName.status).toBe(409);

    const audit = await auditFor(analyst.id);
    expect(audit.map((a) => a.action)).toEqual(['roles.create', 'roles.update', 'roles.update']);
    expect(audit[2]).toMatchObject({
      before: { name: 'Data Analyst', permissions: ['pages.view', 'semantic.query'] },
      after: { name: 'Data Analyst', permissions: ['pages.view', 'records.export'] },
    });
  });

  it('keeps system roles read-only', async () => {
    const viewer = (await rolesOf(adminA)).find((r) => r.name === 'Viewer');
    if (!viewer) throw new Error('seeded Viewer role missing');
    expect(viewer.isSystem).toBe(true);
    const put = await h
      .as(HOST_A, adminA)
      .put(`/roles/${viewer.id}`)
      .send({ permissions: ['pages.view'] });
    expect(put.status).toBe(409);
    expect(put.body.message).toBe('Role Viewer is a system role and is read-only');
    expect(put.body.details).toMatchObject({ reason: 'system_role' });
    const del = await h.as(HOST_A, adminA).delete(`/roles/${viewer.id}`);
    expect(del.status).toBe(409);
    expect(del.body.details).toMatchObject({ reason: 'system_role' });
    const after = (await rolesOf(adminA)).find((r) => r.id === viewer.id);
    expect(after?.permissions).toEqual(viewer.permissions);
    expect(await auditFor(viewer.id)).toEqual([]);
  });

  it('refuses every change without roles.manage', async () => {
    expect(
      (await h.as(HOST_A, viewerA).post('/roles').send({ name: 'X', permissions: [] })).status,
    ).toBe(403);
    expect(
      (await h.as(HOST_A, viewerA).put(`/roles/${analyst.id}`).send({ name: 'Y' })).status,
    ).toBe(403);
    expect((await h.as(HOST_A, viewerA).delete(`/roles/${analyst.id}`)).status).toBe(403);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect((await h.as(HOST_A, adminA).put(`/roles/${missing}`).send({ name: 'Z' })).status).toBe(
      404,
    );
    expect((await h.as(HOST_A, adminA).delete('/roles/not-a-uuid')).status).toBe(404);
  });
});

describe('a role change reaches its users on their next request (R5.11)', () => {
  let delegate: Role;
  let delegateCookie: string;

  it('a user holding a custom role sees the change without signing in again', async () => {
    const created = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: 'Role Delegate', permissions: ['roles.manage', 'pages.view'] });
    expect(created.status).toBe(201);
    delegate = created.body as Role;
    const user = await h
      .as(HOST_A, adminA)
      .post('/users')
      .send({
        email: 'delegate@tenant-a.local',
        password: 'delegate-password',
        roleIds: [delegate.id],
      });
    expect(user.status).toBe(201);
    delegateCookie = await h.signIn(HOST_A, 'delegate@tenant-a.local', 'delegate-password');
    const before = await h.as(HOST_A, delegateCookie).get('/auth/me');
    expect(before.body.permissions).toEqual(['pages.view', 'roles.manage']);

    const updated = await h
      .as(HOST_A, adminA)
      .put(`/roles/${delegate.id}`)
      .send({ permissions: ['pages.view', 'roles.manage', 'semantic.query'] });
    expect(updated.status).toBe(200);
    expect(updated.body.userCount).toBe(1);
    const after = await h.as(HOST_A, delegateCookie).get('/auth/me');
    expect(after.status).toBe(200);
    expect(after.body.permissions).toEqual(['pages.view', 'roles.manage', 'semantic.query']);
  });

  it('refuses granting a permission the actor does not hold, naming it (R5.9)', async () => {
    const res = await h
      .as(HOST_A, delegateCookie)
      .post('/roles')
      .send({ name: 'Publisher', permissions: ['pages.view', 'pages.publish', 'audit.view'] });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe(
      'You cannot grant audit.view, pages.publish: you do not hold them',
    );
    expect(res.body.details).toMatchObject({
      reason: 'grant_above_own',
      permissions: ['audit.view', 'pages.publish'],
    });

    const ok = await h
      .as(HOST_A, delegateCookie)
      .post('/roles')
      .send({ name: 'Reader', permissions: ['pages.view'] });
    expect(ok.status).toBe(201);

    // Keys the role already carries may stay; adding one the actor lacks is refused.
    const editorLike = await h
      .as(HOST_A, adminA)
      .post('/roles')
      .send({ name: 'Publisher', permissions: ['pages.publish'] });
    expect(editorLike.status).toBe(201);
    const rename = await h
      .as(HOST_A, delegateCookie)
      .put(`/roles/${editorLike.body.id}`)
      .send({ name: 'Publishers', permissions: ['pages.publish', 'pages.view'] });
    expect(rename.status).toBe(200);
    const escalate = await h
      .as(HOST_A, delegateCookie)
      .put(`/roles/${editorLike.body.id}`)
      .send({ permissions: ['pages.publish', 'users.manage'] });
    expect(escalate.status).toBe(403);
    expect(escalate.body.details).toMatchObject({ permission: 'users.manage' });
  });

  it('a platform administrator acting on the tenant may grant any registered permission', async () => {
    await h.as(ADMIN_HOST, platform).post('/auth/platform/act-as').send({ tenantSlug: 'tenant-a' });
    const res = await h
      .as(ADMIN_HOST, platform)
      .post('/roles')
      .send({ name: 'Auditor', permissions: ['audit.view'] });
    expect(res.status).toBe(201);
    const audit = await auditFor(res.body.id);
    expect(audit[0]).toMatchObject({ action: 'roles.create', actor_type: 'platform_admin' });
  });

  it('refuses deleting a role while a user holds it, then deletes it once released', async () => {
    const held = await h.as(HOST_A, adminA).delete(`/roles/${delegate.id}`);
    expect(held.status).toBe(409);
    expect(held.body.details).toMatchObject({ reason: 'role_in_use', userCount: 1 });

    const users = await h.as(HOST_A, adminA).get('/users');
    const delegateUser = users.body.find(
      (u: { email: string }) => u.email === 'delegate@tenant-a.local',
    );
    expect(
      (await h.as(HOST_A, adminA).put(`/users/${delegateUser.id}/roles`).send({ roleIds: [] }))
        .status,
    ).toBe(200);
    // The user's next request carries no permissions, still without signing out.
    const me = await h.as(HOST_A, delegateCookie).get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.permissions).toEqual([]);

    const del = await h.as(HOST_A, adminA).delete(`/roles/${delegate.id}`);
    expect(del.status).toBe(204);
    expect((await rolesOf(adminA)).map((r) => r.id)).not.toContain(delegate.id);
    const audit = await auditFor(delegate.id);
    expect(audit.at(-1)).toMatchObject({
      action: 'roles.delete',
      before: {
        name: 'Role Delegate',
        permissions: ['pages.view', 'roles.manage', 'semantic.query'],
      },
      after: null,
    });
  });
});

describe('tenant isolation', () => {
  it('tenant B cannot see or change tenant A roles', async () => {
    const aRoles = await rolesOf(adminA);
    const custom = aRoles.find((r) => r.name === 'Reader');
    if (!custom) throw new Error('Reader role missing');
    const bRoles = await rolesOf(adminB, HOST_B);
    expect(bRoles.map((r) => r.name)).toEqual(['Editor', 'Tenant Admin', 'Viewer']);
    expect(bRoles.map((r) => r.id)).not.toContain(custom.id);

    const put = await h
      .as(HOST_B, adminB)
      .put(`/roles/${custom.id}`)
      .send({ permissions: ['pages.view', 'audit.view'] });
    expect(put.status).toBe(404);
    const del = await h.as(HOST_B, adminB).delete(`/roles/${custom.id}`);
    expect(del.status).toBe(404);
    // Tenant B may reuse a name tenant A has.
    const same = await h
      .as(HOST_B, adminB)
      .post('/roles')
      .send({ name: 'Reader', permissions: ['pages.view'] });
    expect(same.status).toBe(201);

    const unchanged = (await rolesOf(adminA)).find((r) => r.id === custom.id);
    expect(unchanged?.permissions).toEqual(['pages.view']);
    // Tenant A's cookie is not valid on tenant B's host.
    expect((await h.as(HOST_B, adminA).get('/roles')).status).toBe(401);
  });
});
