'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import styles from './admin.module.css';
import { ActionButton } from './action-button';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

interface CreatedTenant {
  slug: string;
  name: string;
  adminUser: { email: string };
}

/** `POST /platform/tenants`: the tenant, its routing, partition, default roles and first Tenant Admin (R1.36). */
export function CreateTenantForm() {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [created, setCreated] = useState<CreatedTenant | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setFailure(null);
    setCreated(null);
    setBusy(true);
    const result = await callJson<CreatedTenant>('/platform/tenants', 'POST', {
      slug: data.get('slug'),
      name: data.get('name'),
      adminEmail: data.get('adminEmail'),
      adminPassword: data.get('adminPassword'),
    });
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    form.reset();
    setCreated(result.body);
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="create-tenant-form">
      <label>
        Slug (host label, e.g. tenant-c)
        <input name="slug" required pattern="[a-z0-9][a-z0-9-]*" autoComplete="off" />
      </label>
      <label>
        Name
        <input name="name" required />
      </label>
      <label>
        First administrator email
        <input name="adminEmail" type="email" required autoComplete="off" />
      </label>
      <label>
        First administrator password (8 characters or more)
        <input
          name="adminPassword"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
        />
      </label>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {created ? (
        <p role="status" className={styles.status} data-testid="create-tenant-status">
          Created {created.name} ({created.slug}) with administrator {created.adminUser.email}.
        </p>
      ) : null}
      {created ? (
        // R5.4: the new tenant's Onboarding page, through the same act-as call as the tenant list.
        <ActionButton
          label="Open its onboarding"
          method="POST"
          path="/auth/platform/act-as"
          body={{ tenantSlug: created.slug }}
          testId="create-tenant-onboarding"
          nextHref="/admin/onboarding"
          successText="Opening onboarding"
        />
      ) : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? 'Creating…' : 'Create tenant'}
        </button>
      </div>
    </form>
  );
}
