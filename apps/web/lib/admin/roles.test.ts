import { describe, expect, it } from 'vitest';
import {
  canChangePermission,
  deleteBlockedReason,
  describeRoleError,
  diffPermissions,
  groupSelection,
  ownerLabel,
  roleChangeBody,
  toggleGroup,
  togglePermission,
  type PermissionGroup,
} from './roles';

const core: PermissionGroup = {
  owner: 'core',
  permissions: [
    { key: 'pages.view', description: 'View published pages' },
    { key: 'roles.manage', description: 'Manage roles' },
    { key: 'semantic.query', description: 'Run semantic queries' },
  ],
};

describe('ownerLabel', () => {
  it('names the core and modules', () => {
    expect(ownerLabel('core')).toBe('Platform');
    expect(ownerLabel('platform-bi')).toBe('Module platform-bi');
  });
});

describe('groupSelection', () => {
  it('reports none, some and all', () => {
    expect(groupSelection(core, new Set())).toBe('none');
    expect(groupSelection(core, new Set(['pages.view', 'other.key']))).toBe('some');
    expect(groupSelection(core, new Set(['pages.view', 'roles.manage', 'semantic.query']))).toBe(
      'all',
    );
  });
});

describe('toggleGroup', () => {
  it('checks and clears every key of the group, leaving other keys alone', () => {
    const on = toggleGroup(new Set(['other.key']), core, true);
    expect([...on].sort()).toEqual(['other.key', 'pages.view', 'roles.manage', 'semantic.query']);
    const off = toggleGroup(on, core, false);
    expect([...off]).toEqual(['other.key']);
  });

  it('skips keys the caller may not change', () => {
    const on = toggleGroup(new Set(), core, true, (k) => k !== 'roles.manage');
    expect([...on].sort()).toEqual(['pages.view', 'semantic.query']);
  });

  it('does not mutate its input', () => {
    const start = new Set(['pages.view']);
    toggleGroup(start, core, false);
    togglePermission(start, 'semantic.query', true);
    expect([...start]).toEqual(['pages.view']);
  });
});

describe('diffPermissions', () => {
  it('lists added and removed keys, sorted', () => {
    expect(diffPermissions(['b', 'a', 'c'], ['d', 'c', 'a'])).toEqual({
      added: ['d'],
      removed: ['b'],
    });
    expect(diffPermissions(['a'], new Set(['a']))).toEqual({ added: [], removed: [] });
  });
});

describe('roleChangeBody', () => {
  const before = { name: 'Analyst', permissions: ['pages.view'] };

  it('sends name and sorted permissions for a new role', () => {
    expect(roleChangeBody(null, ' Analyst ', ['semantic.query', 'pages.view'])).toEqual({
      name: 'Analyst',
      permissions: ['pages.view', 'semantic.query'],
    });
  });

  it('sends only what changed for an edit', () => {
    expect(roleChangeBody(before, 'Analyst', ['pages.view'])).toBeNull();
    expect(roleChangeBody(before, 'Analysts', ['pages.view'])).toEqual({ name: 'Analysts' });
    expect(roleChangeBody(before, 'Analyst', ['pages.view', 'semantic.query'])).toEqual({
      permissions: ['pages.view', 'semantic.query'],
    });
  });
});

describe('canChangePermission', () => {
  it('allows held keys and keys the role already carries', () => {
    const held = new Set(['pages.view']);
    expect(canChangePermission('pages.view', held, new Set())).toBe(true);
    expect(canChangePermission('audit.view', held, new Set(['audit.view']))).toBe(true);
    expect(canChangePermission('audit.view', held, new Set())).toBe(false);
  });
});

describe('deleteBlockedReason', () => {
  it('blocks system roles and held roles', () => {
    expect(deleteBlockedReason({ isSystem: true, userCount: 0 })).toMatch(/read-only/);
    expect(deleteBlockedReason({ isSystem: false, userCount: 1 })).toBe(
      'Held by 1 user: remove it from them first.',
    );
    expect(deleteBlockedReason({ isSystem: false, userCount: 3 })).toMatch(/Held by 3 users/);
    expect(deleteBlockedReason({ isSystem: false, userCount: 0 })).toBeNull();
  });
});

describe('describeRoleError', () => {
  it('places a grant above the caller’s own permissions beside the permissions', () => {
    expect(
      describeRoleError(403, {
        error: 'forbidden',
        message: 'You cannot grant audit.view: you do not hold it',
        details: {
          reason: 'grant_above_own',
          permission: 'audit.view',
          permissions: ['audit.view'],
        },
      }),
    ).toEqual({
      field: 'permissions',
      message: 'You cannot grant audit.view: you do not hold it.',
      keys: ['audit.view'],
    });
    expect(
      describeRoleError(403, {
        details: { reason: 'grant_above_own', permissions: ['a.b', 'c.d'] },
      }).message,
    ).toBe('You cannot grant a.b, c.d: you do not hold them.');
  });

  it('places a taken name beside the name', () => {
    expect(
      describeRoleError(409, {
        error: 'conflict',
        details: { reason: 'name_taken', name: 'Editor' },
      }),
    ).toEqual({
      field: 'name',
      message: 'A role named Editor already exists. Choose another name.',
      keys: [],
    });
  });

  it('explains system roles and roles in use on the form', () => {
    expect(describeRoleError(409, { details: { reason: 'system_role' } }).field).toBe('form');
    expect(describeRoleError(409, { details: { reason: 'role_in_use', userCount: 2 } })).toEqual({
      field: 'form',
      message: 'This role is held by 2 users: remove it from them before deleting it.',
      keys: [],
    });
  });

  it('names unregistered keys from validation issues', () => {
    expect(
      describeRoleError(400, {
        error: 'validation_failed',
        message: 'Unknown permission nope.key',
        details: {
          issues: [{ path: 'permissions.1', message: 'permission nope.key is not registered' }],
        },
      }),
    ).toEqual({
      field: 'permissions',
      message: 'Not registered in this tenant: nope.key. Reload the page and try again.',
      keys: ['nope.key'],
    });
  });

  it('places a name validation issue beside the name', () => {
    expect(
      describeRoleError(400, {
        details: { issues: [{ path: 'name', message: 'name is required' }] },
      }),
    ).toEqual({ field: 'name', message: 'Name is required.', keys: [] });
  });

  it('explains plain 403 and 404 and falls back to the API message', () => {
    expect(describeRoleError(403, { error: 'forbidden' }).message).toMatch(/roles\.manage/);
    expect(describeRoleError(404, null).message).toMatch(/no longer exists/);
    expect(describeRoleError(500, { message: 'Boom' })).toEqual({
      field: 'form',
      message: 'Boom',
      keys: [],
    });
    expect(describeRoleError(502, 'not json').message).toBe('The request failed with status 502.');
  });
});
