'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export function SignInForm({ endpoint, next = '/' }: { endpoint: string; next?: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
    });
    setBusy(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      setError(body.message ?? 'Sign-in failed');
      return;
    }
    router.push(next);
    router.refresh();
  }

  return (
    <form onSubmit={(e) => void submit(e)} style={{ display: 'grid', gap: '0.75rem' }}>
      <label>
        Email
        <input
          name="email"
          type="email"
          required
          autoComplete="username"
          style={{ display: 'block', width: '100%' }}
        />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          style={{ display: 'block', width: '100%' }}
        />
      </label>
      {error ? <p role="alert">{error}</p> : null}
      <button type="submit" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
