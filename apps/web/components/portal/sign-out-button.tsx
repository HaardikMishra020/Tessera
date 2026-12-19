'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { requestSignOut } from '@/lib/sign-out';

/** Ends the session and returns to sign-in; if the API refuses, says so and stays on the page. */
export function SignOutButton() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function signOut(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await requestSignOut();
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    router.push('/sign-in');
    router.refresh();
  }
  return (
    <>
      <button
        type="button"
        className="tessera-portal__sign-out"
        aria-busy={busy}
        onClick={() => void signOut()}
      >
        Sign out
      </button>
      {error ? (
        <span role="alert" className="tessera-portal__sign-out-error" data-testid="sign-out-error">
          {error}
        </span>
      ) : null}
    </>
  );
}
