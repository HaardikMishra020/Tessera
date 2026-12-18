'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { deleteBlockedReason, type RoleDetail, type RoleFormError } from '@/lib/admin/roles';
import styles from './admin.module.css';
import roleStyles from './roles.module.css';
import { sendRoleRequest } from './role-editor';

/**
 * Deletes a custom role after an inline confirmation (R5.7). Disabled, with the reason beside it,
 * for system roles and roles that users still hold.
 */
export function DeleteRoleButton({ role }: { role: RoleDetail }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RoleFormError | null>(null);
  const blocked = deleteBlockedReason(role);
  const reasonId = `delete-role-reason-${role.id}`;

  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await sendRoleRequest(`/roles/${role.id}`, 'DELETE');
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setConfirming(false);
      return;
    }
    router.push('/admin/roles');
    router.refresh();
  }

  return (
    <div className={styles.actions} data-testid="delete-role">
      {confirming ? (
        <>
          <span role="alert">Delete the role {role.name}? This cannot be undone.</span>
          <button
            type="button"
            className={styles.button}
            onClick={() => void remove()}
            disabled={busy}
          >
            {busy ? 'Deleting…' : 'Confirm delete'}
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.secondary}`}
            onClick={() => setConfirming(false)}
            disabled={busy}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className={`${styles.button} ${styles.secondary}`}
            onClick={() => setConfirming(true)}
            disabled={blocked !== null}
            aria-describedby={blocked ? reasonId : undefined}
          >
            Delete role
          </button>
          {blocked ? (
            <span id={reasonId} className={styles.status} data-testid="delete-role-reason">
              {blocked}
            </span>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className={roleStyles.fieldError} data-testid="api-error">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
