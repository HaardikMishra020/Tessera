import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/api';
import { SignInForm } from './sign-in-form';

export default async function SignInPage() {
  const me = await currentUser();
  if (me) redirect('/');
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? '';
  const slug = host.split('.')[0] ?? '';
  return (
    <main style={{ fontFamily: 'system-ui', padding: '2rem', maxWidth: 24 * 16 }}>
      <h1>Sign in</h1>
      <p>Tenant: {slug}</p>
      <SignInForm endpoint="/api/v1/auth/sign-in" />
    </main>
  );
}
