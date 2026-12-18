'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export function ActAsForm({ actingTenantId }: { actingTenantId: string | null }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const slug = String(new FormData(e.currentTarget).get('tenantSlug') ?? '');
    const res = await fetch('/api/v1/auth/platform/act-as', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantSlug: slug }),
    });
    const body = (await res.json().catch(() => ({}))) as { name?: string; message?: string };
    setMessage(res.ok ? `Acting on ${body.name ?? slug}` : (body.message ?? 'Failed'));
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void submit(e)} style={{ display: 'grid', gap: '0.75rem' }}>
      <p>{actingTenantId ? `Acting on tenant ${actingTenantId}` : 'Choose a tenant to act on.'}</p>
      <label>
        Tenant slug
        <input name="tenantSlug" required placeholder="tenant-a" style={{ display: 'block' }} />
      </label>
      <button type="submit">Act as tenant</button>
      {message ? <p role="status">{message}</p> : null}
    </form>
  );
}
