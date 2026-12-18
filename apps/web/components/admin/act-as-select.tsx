'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

export interface ActAsSelectProps {
  tenants: { slug: string; name: string }[];
  actingSlug: string | null;
}

/** R1.14: pick the tenant the platform administrator acts on, from the tenant list. */
export function ActAsSelect({ tenants, actingSlug }: ActAsSelectProps) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const slug = String(new FormData(e.currentTarget).get('tenantSlug') ?? '');
    setFailure(null);
    const result = await callJson<{ name: string }>('/auth/platform/act-as', 'POST', {
      tenantSlug: slug,
    });
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setStatus(`Acting on ${result.body.name}`);
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="act-as-form">
      <label>
        Tenant to act on
        <select name="tenantSlug" defaultValue={actingSlug ?? ''} required>
          <option value="" disabled>
            Choose a tenant
          </option>
          {tenants.map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.name} ({t.slug})
            </option>
          ))}
        </select>
      </label>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {status ? (
        <p role="status" className={styles.status}>
          {status}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button}>
          Act as tenant
        </button>
      </div>
    </form>
  );
}
