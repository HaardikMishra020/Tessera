import { cookies, headers } from 'next/headers';
import { apiInternalUrl } from './config';

/**
 * Server-side call to the API on behalf of the current request: forwards the original host (so the
 * API resolves the same tenant) and the session cookie. Never used from the browser.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const h = await headers();
  const cookieHeader = (await cookies()).toString();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? '';
  return fetch(`${apiInternalUrl()}/api/v1${path}`, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      'x-forwarded-host': host,
      cookie: cookieHeader,
      accept: 'application/json',
    },
    cache: 'no-store',
  });
}

export interface Me {
  tenant: { id: string; slug: string; name: string } | null;
  actor: { type: string; id: string | null; email: string | null };
  permissions: string[];
}

export async function currentUser(): Promise<Me | null> {
  const res = await apiFetch('/auth/me');
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`API /auth/me failed with ${res.status}`);
  return (await res.json()) as Me;
}
