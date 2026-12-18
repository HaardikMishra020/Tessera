import { apiFetch } from '@/lib/api';
import { SignInForm } from '../(portal)/sign-in/sign-in-form';
import { ActAsForm } from './act-as-form';

interface PlatformMe {
  admin: { id: string; email: string };
  actingTenantId: string | null;
}

/** Platform administrator console entry (R1.14). Polished screens arrive with T1.13. */
export default async function AdminHome() {
  const res = await apiFetch('/auth/platform/me');
  if (res.status === 401) {
    return (
      <main style={{ fontFamily: 'system-ui', padding: '2rem', maxWidth: 24 * 16 }}>
        <h1>Tessera platform</h1>
        <SignInForm endpoint="/api/v1/auth/platform/sign-in" next="/admin" />
      </main>
    );
  }
  const me = (await res.json()) as PlatformMe;
  return (
    <main style={{ fontFamily: 'system-ui', padding: '2rem', maxWidth: 40 * 16 }}>
      <h1>Tessera platform</h1>
      <p data-testid="signed-in-as">
        Platform administrator <strong>{me.admin.email}</strong>
      </p>
      <ActAsForm actingTenantId={me.actingTenantId} />
    </main>
  );
}
