import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/api';
import { SignOutButton } from './sign-out-button';

export default async function PortalHome() {
  const me = await currentUser();
  if (!me) redirect('/sign-in');
  return (
    <main style={{ fontFamily: 'system-ui', padding: '2rem', maxWidth: 48 * 16 }}>
      <h1>{me.tenant?.name ?? 'Tessera'}</h1>
      <p data-testid="signed-in-as">
        Signed in as <strong>{me.actor.email}</strong>
      </p>
      <p>Permissions: {me.permissions.join(', ') || 'none'}</p>
      <p>Pages arrive in task T1.12. This portal renders published configuration only.</p>
      <SignOutButton />
    </main>
  );
}
