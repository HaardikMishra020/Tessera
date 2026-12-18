'use client';

import { useRouter } from 'next/navigation';

export function SignOutButton() {
  const router = useRouter();
  async function signOut(): Promise<void> {
    await fetch('/api/v1/auth/sign-out', { method: 'POST' });
    router.push('/sign-in');
    router.refresh();
  }
  return (
    <button type="button" className="tessera-portal__sign-out" onClick={() => void signOut()}>
      Sign out
    </button>
  );
}
