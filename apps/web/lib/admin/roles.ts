/**
 * Pure helpers behind the Roles screens (R5.6, R5.7): grouping the permission registry for the
 * editor, diffing a role's permissions before saving, and turning the roles API's error bodies
 * into messages placed beside the control they concern. No React and no fetch, so they are unit
 * tested on their own.
 */

export interface PermissionEntry {
  key: string;
  description: string;
}

/** `GET /permissions`: registered permissions of one owner, `core` first, then module keys. */
export interface PermissionGroup {
  owner: string;
  permissions: PermissionEntry[];
}

/** `GET /roles` with the user count T5.1 added. */
export interface RoleDetail {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

/** How a group's "select all" box shows: every key checked, some, or none. */
export type GroupSelection = 'all' | 'some' | 'none';

/** The heading for an owner: the platform core, or the module by its key. */
export function ownerLabel(owner: string): string {
  return owner === 'core' ? 'Platform' : `Module ${owner}`;
}

export function groupSelection(
  group: PermissionGroup,
  selected: ReadonlySet<string>,
): GroupSelection {
  const keys = group.permissions.map((p) => p.key);
  const checked = keys.filter((k) => selected.has(k)).length;
  if (checked === 0) return 'none';
  return checked === keys.length ? 'all' : 'some';
}

/**
 * Checks or clears every key of a group. Keys the caller may not change (not held, so not
 * grantable) are left as they are, so "select all" never asks for a refused grant.
 */
export function toggleGroup(
  selected: ReadonlySet<string>,
  group: PermissionGroup,
  on: boolean,
  changeable: (key: string) => boolean = () => true,
): Set<string> {
  const next = new Set(selected);
  for (const { key } of group.permissions) {
    if (!changeable(key)) continue;
    if (on) next.add(key);
    else next.delete(key);
  }
  return next;
}

export function togglePermission(
  selected: ReadonlySet<string>,
  key: string,
  on: boolean,
): Set<string> {
  const next = new Set(selected);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

export interface PermissionDiff {
  added: string[];
  removed: string[];
}

/** What a save changes, both lists sorted; empty lists mean the permissions are unchanged. */
export function diffPermissions(
  before: readonly string[],
  after: Iterable<string>,
): PermissionDiff {
  const was = new Set(before);
  const now = new Set(after);
  return {
    added: [...now].filter((k) => !was.has(k)).sort(),
    removed: [...was].filter((k) => !now.has(k)).sort(),
  };
}

/**
 * The `PUT /roles/:id` body for an edit: only what changed, or null when nothing did. A new role
 * (no `before`) always sends both name and permissions.
 */
export function roleChangeBody(
  before: Pick<RoleDetail, 'name' | 'permissions'> | null,
  name: string,
  selected: Iterable<string>,
): { name?: string; permissions?: string[] } | null {
  const permissions = [...new Set(selected)].sort();
  const trimmed = name.trim();
  if (!before) return { name: trimmed, permissions };
  const diff = diffPermissions(before.permissions, permissions);
  const body: { name?: string; permissions?: string[] } = {};
  if (trimmed !== before.name) body.name = trimmed;
  if (diff.added.length > 0 || diff.removed.length > 0) body.permissions = permissions;
  return Object.keys(body).length > 0 ? body : null;
}

/** May the caller tick or untick this key? Not when it would grant a permission they do not hold. */
export function canChangePermission(
  key: string,
  held: ReadonlySet<string>,
  current: ReadonlySet<string>,
): boolean {
  return held.has(key) || current.has(key);
}

/** Why a role cannot be deleted, or null when it can (R5.7). */
export function deleteBlockedReason(
  role: Pick<RoleDetail, 'isSystem' | 'userCount'>,
): string | null {
  if (role.isSystem) return 'System roles are read-only and cannot be deleted.';
  if (role.userCount > 0)
    return `Held by ${role.userCount} ${role.userCount === 1 ? 'user' : 'users'}: remove it from them first.`;
  return null;
}

/** Where an error belongs on the role form. */
export type RoleErrorField = 'name' | 'permissions' | 'form';

export interface RoleFormError {
  field: RoleErrorField;
  message: string;
  /** Permission keys the message is about, so the editor can mark them. */
  keys: string[];
}

interface RoleErrorBody {
  error?: string;
  message?: string;
  details?: {
    reason?: string;
    permission?: string;
    permissions?: string[];
    userCount?: number;
    name?: string;
    issues?: { path: string; message: string }[];
  } | null;
}

function asBody(body: unknown): RoleErrorBody {
  return body !== null && typeof body === 'object' ? (body as RoleErrorBody) : {};
}

function list(keys: readonly string[]): string {
  return keys.join(', ');
}

/**
 * Turns a roles API failure (`{ error, message, details }`) into a readable message and the
 * control it belongs beside. Unknown bodies fall back to the API's own message.
 */
export function describeRoleError(status: number, raw: unknown): RoleFormError {
  const body = asBody(raw);
  const details = body.details ?? {};
  const fallback = body.message ?? `The request failed with status ${status}.`;
  switch (details.reason) {
    case 'grant_above_own': {
      const keys = details.permissions ?? (details.permission ? [details.permission] : []);
      return {
        field: 'permissions',
        message: `You cannot grant ${list(keys)}: you do not hold ${keys.length > 1 ? 'them' : 'it'}.`,
        keys,
      };
    }
    case 'name_taken':
      return {
        field: 'name',
        message: `A role named ${details.name ?? 'that'} already exists. Choose another name.`,
        keys: [],
      };
    case 'system_role':
      return {
        field: 'form',
        message: 'This is a system role: it is read-only and cannot be changed or deleted.',
        keys: [],
      };
    case 'role_in_use': {
      const n = details.userCount ?? 0;
      return {
        field: 'form',
        message: `This role is held by ${n} ${n === 1 ? 'user' : 'users'}: remove it from them before deleting it.`,
        keys: [],
      };
    }
    default:
      break;
  }
  if (status === 400) {
    const issues = details.issues ?? [];
    const unknown = issues
      .filter((i) => i.path.startsWith('permissions'))
      .map((i) => /permission (\S+) is not registered/.exec(i.message)?.[1])
      .filter((k): k is string => k !== undefined);
    if (unknown.length > 0) {
      return {
        field: 'permissions',
        message: `Not registered in this tenant: ${list(unknown)}. Reload the page and try again.`,
        keys: unknown,
      };
    }
    const nameIssue = issues.find((i) => i.path === 'name');
    if (nameIssue) return { field: 'name', message: capitalise(nameIssue.message) + '.', keys: [] };
  }
  if (status === 403)
    return {
      field: 'form',
      message: 'You need the permission roles.manage to change roles.',
      keys: [],
    };
  if (status === 404)
    return { field: 'form', message: 'This role no longer exists. Reload the list.', keys: [] };
  return { field: 'form', message: fallback, keys: [] };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
