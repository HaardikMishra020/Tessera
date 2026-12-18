'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

export interface EntityTypeCreateFormProps {
  archetypes: { key: string; name: string; description: string }[];
}

/** `POST /entity-types` with `{ archetype, key, name }`: a copy of the archetype's fields (R1.17). */
export function EntityTypeCreateForm({ archetypes }: EntityTypeCreateFormProps) {
  const router = useRouter();
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const key = String(data.get('key') ?? '').trim();
    const name = String(data.get('name') ?? '').trim();
    setFailure(null);
    setBusy(true);
    const result = await callJson<{ key: string }>('/entity-types', 'POST', {
      archetype: data.get('archetype'),
      ...(key ? { key } : {}),
      ...(name ? { name } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    router.push(`/admin/entity-types/${encodeURIComponent(result.body.key)}`);
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="archetype-form">
      <label>
        Archetype
        <select name="archetype" required defaultValue="">
          <option value="" disabled>
            Choose an archetype
          </option>
          {archetypes.map((a) => (
            <option key={a.key} value={a.key}>
              {a.name}: {a.description}
            </option>
          ))}
        </select>
      </label>
      <label>
        Key (lower snake case; defaults to the archetype key)
        <input name="key" pattern="[a-z][a-z0-9_]*" autoComplete="off" />
      </label>
      <label>
        Name (defaults to the archetype name)
        <input name="name" />
      </label>
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? 'Creating…' : 'Create from archetype'}
        </button>
      </div>
    </form>
  );
}
