import { describe, expect, it } from 'vitest';
import {
  CORE_PERMISSIONS,
  ForbiddenError,
  InvariantError,
  PermissionRegistry,
  createCoreRegistry,
  createTenantContext,
} from '../src/index';

const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';

describe('PermissionRegistry', () => {
  it('registers every core permission with a valid key', () => {
    const registry = createCoreRegistry();
    expect(registry.list().map((p) => p.key)).toEqual(
      [...CORE_PERMISSIONS.map((p) => p.key)].sort(),
    );
  });

  it('rejects keys that are not area.action and duplicate keys from another owner', () => {
    const registry = new PermissionRegistry();
    expect(() => registry.register({ key: 'PagesView', description: '', owner: 'core' })).toThrow(
      InvariantError,
    );
    registry.register({ key: 'x.view', description: '', owner: 'module-a' });
    expect(() => registry.register({ key: 'x.view', description: '', owner: 'module-b' })).toThrow(
      /already registered/,
    );
    expect(() =>
      registry.register({
        key: 'x.view',
        description: 'same owner re-register',
        owner: 'module-a',
      }),
    ).not.toThrow();
  });

  it('refuses a context without the permission and allows one with it', () => {
    const registry = createCoreRegistry();
    const viewer = createTenantContext({
      tenantId,
      actorType: 'user',
      actorId: userId,
      permissions: ['pages.view'],
    });
    expect(() => registry.require(viewer, 'pages.view')).not.toThrow();
    expect(() => registry.require(viewer, 'pages.publish')).toThrow(ForbiddenError);
    expect(registry.has(viewer, 'pages.publish')).toBe(false);
  });

  it('treats an unregistered key as a programming error, not a denial', () => {
    const registry = createCoreRegistry();
    const ctx = createTenantContext({ tenantId, actorType: 'system', permissions: ['pages.typo'] });
    expect(() => registry.require(ctx, 'pages.typo')).toThrow(InvariantError);
  });
});

describe('createTenantContext', () => {
  it('requires uuids and an actor id for user and platform admin actors', () => {
    expect(() => createTenantContext({ tenantId: 'nope', actorType: 'system' })).toThrow(
      InvariantError,
    );
    expect(() => createTenantContext({ tenantId, actorType: 'user' })).toThrow(
      /requires an actorId/,
    );
    const ctx = createTenantContext({ tenantId, actorType: 'user', actorId: userId });
    expect(ctx.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.isFrozen(ctx)).toBe(true);
  });
});
