import { headers } from 'next/headers';
import { apiFetch, currentUser } from '@/lib/api';

export interface TenantInfo {
  id: string | null;
  slug: string;
  name: string;
}

/**
 * Who is using the admin console and on which host (R1.14, R1.36). The platform host serves
 * platform administrators, who act on one tenant at a time; a tenant host serves that tenant's
 * users, gated by the permissions of their roles.
 */
export type AdminSession =
  | { kind: 'platform-anonymous'; host: HostInfo }
  | {
      kind: 'platform';
      host: HostInfo;
      admin: { id: string; email: string };
      tenant: TenantInfo | null;
      permissions: ReadonlySet<string>;
    }
  | { kind: 'tenant-anonymous'; host: HostInfo; tenant: TenantInfo }
  | {
      kind: 'tenant';
      host: HostInfo;
      tenant: TenantInfo;
      user: { email: string };
      permissions: ReadonlySet<string>;
    };

export interface HostInfo {
  /** As the browser sent it, e.g. `admin.localhost:3000`. */
  host: string;
  isPlatform: boolean;
  /** `:3000`, or empty when the host carries no port. */
  portSuffix: string;
}

interface PlatformMe {
  admin: { id: string; email: string };
  actingTenantId: string | null;
}

export async function hostInfo(): Promise<HostInfo> {
  const h = await headers();
  const host = (h.get('x-forwarded-host') ?? h.get('host') ?? '').toLowerCase();
  const port = host.split(':')[1];
  const res = await apiFetch('/tenant');
  const body = (await res.json().catch(() => ({}))) as { platform?: boolean };
  return { host, isPlatform: body.platform === true, portSuffix: port ? `:${port}` : '' };
}

export async function adminSession(): Promise<AdminSession> {
  const host = await hostInfo();
  if (host.isPlatform) {
    const res = await apiFetch('/auth/platform/me');
    if (res.status === 401) return { kind: 'platform-anonymous', host };
    if (!res.ok) throw new Error(`API /auth/platform/me failed with ${res.status}`);
    const me = (await res.json()) as PlatformMe;
    if (!me.actingTenantId)
      return { kind: 'platform', host, admin: me.admin, tenant: null, permissions: new Set() };
    const acting = await currentUser();
    return {
      kind: 'platform',
      host,
      admin: me.admin,
      tenant: acting?.tenant ?? null,
      permissions: new Set(acting?.permissions ?? []),
    };
  }
  const me = await currentUser();
  const slug = host.host.split('.')[0] ?? '';
  if (!me) return { kind: 'tenant-anonymous', host, tenant: { id: null, slug, name: slug } };
  return {
    kind: 'tenant',
    host,
    tenant: me.tenant ?? { id: null, slug, name: slug },
    user: { email: me.actor.email ?? '' },
    permissions: new Set(me.permissions),
  };
}

/** The tenant the console currently works on, if any. */
export function actingTenant(session: AdminSession): TenantInfo | null {
  if (session.kind === 'platform' || session.kind === 'tenant') return session.tenant;
  return null;
}

export function hasPermission(session: AdminSession, key: string): boolean {
  if (session.kind === 'platform' || session.kind === 'tenant') return session.permissions.has(key);
  return false;
}

/** A link to the tenant portal, from either host (used for page previews). */
export function portalUrl(session: AdminSession, path: string): string {
  const tenant = actingTenant(session);
  if (!session.host.isPlatform || !tenant) return path;
  const base = (process.env['TENANT_BASE_DOMAIN'] ?? 'localhost').toLowerCase();
  return `http://${tenant.slug}.${base}${session.host.portSuffix}${path}`;
}
