'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { requestSignOut } from '@/lib/sign-out';
import styles from './admin.module.css';

/**
 * Ends the session and returns to the console entry, which shows the sign-in form again. If the
 * API refuses, the person is still signed in, so the button says so and stays on the page.
 */
export function AdminSignOutButton() {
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
    router.push('/admin');
    router.refresh();
  }
  return (
    <>
      <button
        type="button"
        className={`${styles.button} ${styles.secondary}`}
        aria-busy={busy}
        onClick={() => void signOut()}
      >
        Sign out
      </button>
      {error ? (
        <span role="alert" className={styles.alert} data-testid="sign-out-error">
          {error}
        </span>
      ) : null}
    </>
  );
}
