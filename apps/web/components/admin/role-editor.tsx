'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  canChangePermission,
  describeRoleError,
  groupSelection,
  ownerLabel,
  roleChangeBody,
  toggleGroup,
  togglePermission,
  type PermissionGroup,
  type RoleDetail,
  type RoleFormError,
} from '@/lib/admin/roles';
import styles from './admin.module.css';
import roleStyles from './roles.module.css';

export interface RoleEditorProps {
  /** The registry listing from `GET /permissions`. */
  groups: PermissionGroup[];
  /** The role being edited, or null to create one. */
  role: RoleDetail | null;
  /** Permissions the signed-in user holds; others cannot be newly granted (R5.9). */
  held: string[];
}

/** Sends a roles request through the web proxy and keeps the raw error body for describeRoleError. */
export async function sendRoleRequest(
  path: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<{ ok: true; body: unknown } | { ok: false; error: RoleFormError }> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  const parsed = parseBody(text);
  if (res.ok) return { ok: true, body: parsed };
  return { ok: false, error: describeRoleError(res.status, parsed) };
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

/**
 * Create or edit a role (R5.6, R5.7): its name, and its permissions grouped by owner with each
 * permission's description and a "select all" per group. System roles render read-only. Errors
 * from the API appear beside the control they concern.
 */
export function RoleEditor({ groups, role, held }: RoleEditorProps) {
  const router = useRouter();
  const readOnly = role?.isSystem === true;
  const heldSet = new Set(held);
  const current = new Set(role?.permissions ?? []);
  const [name, setName] = useState(role?.name ?? '');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(role?.permissions ?? []));
  const [error, setError] = useState<RoleFormError | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changeable = (key: string): boolean =>
    !readOnly && canChangePermission(key, heldSet, current);
  const flagged = new Set(error?.keys ?? []);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const body = roleChangeBody(role, name, selected);
    if (!body) {
      setStatus('Nothing to save.');
      return;
    }
    setBusy(true);
    const result = role
      ? await sendRoleRequest(`/roles/${role.id}`, 'PUT', body)
      : await sendRoleRequest('/roles', 'POST', body);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (!role) {
      router.push('/admin/roles');
      router.refresh();
      return;
    }
    setStatus('Role saved.');
    router.refresh();
  }

  const nameError = error?.field === 'name' ? error : null;
  const permissionsError = error?.field === 'permissions' ? error : null;
  const formError = error?.field === 'form' ? error : null;

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="role-editor">
      {readOnly && role ? (
        <p className={roleStyles.readOnly} data-testid="role-read-only">
          {role.name} is a system role. It is shown read-only and cannot be renamed, changed or
          deleted; create a custom role to grant a different set of permissions.
        </p>
      ) : null}
      <label>
        Name
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          autoComplete="off"
          readOnly={readOnly}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? 'role-name-error' : undefined}
        />
      </label>
      {nameError ? (
        <p id="role-name-error" role="alert" className={roleStyles.fieldError}>
          {nameError.message}
        </p>
      ) : null}

      <div
        role="group"
        aria-labelledby="role-permissions-heading"
        aria-describedby={permissionsError ? 'role-permissions-error' : undefined}
        data-testid="role-permissions"
      >
        <h2 id="role-permissions-heading">Permissions</h2>
        {permissionsError ? (
          <p id="role-permissions-error" role="alert" className={roleStyles.fieldError}>
            {permissionsError.message}
          </p>
        ) : null}
        {groups.map((group) => {
          const selection = groupSelection(group, selected);
          const anyChangeable = group.permissions.some((p) => changeable(p.key));
          const groupId = `group-${group.owner}`;
          return (
            <fieldset
              key={group.owner}
              className={roleStyles.group}
              data-testid={`permission-group-${group.owner}`}
            >
              <legend>{ownerLabel(group.owner)}</legend>
              <label className={roleStyles.selectAll}>
                <input
                  type="checkbox"
                  checked={selection === 'all'}
                  ref={(el) => {
                    if (el) el.indeterminate = selection === 'some';
                  }}
                  disabled={!anyChangeable}
                  onChange={(e) =>
                    setSelected((s) => toggleGroup(s, group, e.target.checked, changeable))
                  }
                />
                Select all in {ownerLabel(group.owner)}
              </label>
              <ul className={roleStyles.permissions}>
                {group.permissions.map((p) => {
                  const id = `${groupId}-${p.key}`;
                  const canChange = changeable(p.key);
                  const notHeld = !readOnly && !canChange;
                  return (
                    <li
                      key={p.key}
                      className={`${roleStyles.permission} ${flagged.has(p.key) ? roleStyles.flagged : ''}`}
                      data-testid={`permission-${p.key}`}
                    >
                      <input
                        id={id}
                        type="checkbox"
                        name="permissions"
                        value={p.key}
                        checked={selected.has(p.key)}
                        disabled={!canChange}
                        aria-describedby={`${id}-description`}
                        onChange={(e) =>
                          setSelected((s) => togglePermission(s, p.key, e.target.checked))
                        }
                      />
                      <label htmlFor={id}>{p.key}</label>
                      <span id={`${id}-description`} className={roleStyles.description}>
                        {p.description}
                        {notHeld
                          ? ' (you do not hold this permission, so you cannot grant it)'
                          : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          );
        })}
      </div>

      {formError ? (
        <p role="alert" className={styles.alert} data-testid="api-error">
          {formError.message}
        </p>
      ) : null}
      {status ? (
        <p role="status" className={styles.status} data-testid="role-status">
          {status}
        </p>
      ) : null}
      {readOnly ? null : (
        <div className={styles.actions}>
          <button type="submit" className={styles.button} disabled={busy}>
            {busy ? 'Saving…' : role ? 'Save role' : 'Create role'}
          </button>
        </div>
      )}
    </form>
  );
}
