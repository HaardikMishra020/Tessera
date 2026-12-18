'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { RoleView } from '@/lib/admin/types';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

/** `POST /users` with `{ email, password, roleIds }`. Creating with a password is this increment's invitation. */
export function CreateUserForm({ roles }: { roles: RoleView[] }) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setFailure(null);
    setStatus(null);
    setBusy(true);
    const result = await callJson<{ email: string }>('/users', 'POST', {
      email: data.get('email'),
      password: data.get('password'),
      roleIds: data.getAll('roleIds'),
    });
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    form.reset();
    setStatus(`Created ${result.body.email}.`);
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="create-user-form">
      <label>
        Email
        <input name="email" type="email" required autoComplete="off" />
      </label>
      <label>
        Password (8 characters or more)
        <input name="password" type="password" required minLength={8} autoComplete="new-password" />
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontSize: '0.875rem' }}>Roles</legend>
        {roles.map((r) => (
          <label key={r.id} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <input type="checkbox" name="roleIds" value={r.id} />
            {r.name}
          </label>
        ))}
      </fieldset>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {status ? (
        <p role="status" className={styles.status} data-testid="create-user-status">
          {status}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? 'Creating…' : 'Create user'}
        </button>
      </div>
    </form>
  );
}
