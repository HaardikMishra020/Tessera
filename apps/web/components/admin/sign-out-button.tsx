'use client';

import { useRouter } from 'next/navigation';
import styles from './admin.module.css';

/** Ends the session and returns to the console entry, which shows the sign-in form again. */
export function AdminSignOutButton() {
  const router = useRouter();
  async function signOut(): Promise<void> {
    await fetch('/api/v1/auth/sign-out', { method: 'POST' });
    router.push('/admin');
    router.refresh();
  }
  return (
    <button
      type="button"
      className={`${styles.button} ${styles.secondary}`}
      onClick={() => void signOut()}
    >
      Sign out
    </button>
  );
}
