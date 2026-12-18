'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { RoleView, UserView } from '@/lib/admin/types';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

/** `PUT /users/:id/roles` with `{ roleIds }`: the checked set replaces the user's roles. */
export function UserRolesForm({ user, roles }: { user: UserView; roles: RoleView[] }) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const current = new Set(user.roles.map((r) => r.id));

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setFailure(null);
    setStatus(null);
    const result = await callJson<UserView>(`/users/${user.id}/roles`, 'PUT', {
      roleIds: new FormData(e.currentTarget).getAll('roleIds'),
    });
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setStatus('Roles saved.');
    router.refresh();
  }

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className={styles.actions}
      data-testid={`user-roles-${user.email}`}
    >
      {roles.map((r) => (
        <label key={r.id} style={{ display: 'inline-flex', gap: '0.25rem', alignItems: 'center' }}>
          <input type="checkbox" name="roleIds" value={r.id} defaultChecked={current.has(r.id)} />
          {r.name}
        </label>
      ))}
      <button type="submit" className={`${styles.button} ${styles.secondary}`}>
        Save roles
      </button>
      {status ? (
        <span role="status" className={styles.status}>
          {status}
        </span>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
    </form>
  );
}
