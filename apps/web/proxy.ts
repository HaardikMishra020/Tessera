import { NextResponse, type NextRequest } from 'next/server';
import { apiInternalUrl, platformHost, slugFromHost } from './lib/config';

const TENANT_CACHE_MS = 10_000;
const known = new Map<string, { ok: boolean; until: number }>();

async function tenantExists(host: string, slug: string): Promise<boolean> {
  const hit = known.get(slug);
  if (hit && hit.until > Date.now()) return hit.ok;
  const ok = await fetch(`${apiInternalUrl()}/api/v1/tenant`, {
    headers: { 'x-forwarded-host': host },
    cache: 'no-store',
  })
    .then((res) => res.ok)
    .catch(() => false);
  known.set(slug, { ok, until: Date.now() + TENANT_CACHE_MS });
  return ok;
}

/**
 * Tenant resolution (R1.6). Runs before every page and API call:
 * - `/api/v1/*` is forwarded to the API with the original host in X-Forwarded-Host, so browsers
 *   talk only to their tenant's origin and the API resolves the tenant from that host.
 * - On the platform host, everything is served from /admin.
 * - On a tenant host, an unknown or missing tenant label renders the 404 page. /admin stays
 *   reachable there for tenant users whose roles carry the admin permissions (R1.36); the admin
 *   layout gates each section by permission.
 */
export default async function proxy(req: NextRequest): Promise<NextResponse> {
  const host = (req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '').toLowerCase();
  const { pathname } = req.nextUrl;

  if (pathname.startsWith('/api/v1/')) {
    const target = new URL(pathname + req.nextUrl.search, apiInternalUrl());
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set('x-forwarded-host', host);
    return NextResponse.rewrite(target, { request: { headers: requestHeaders } });
  }

  const bareHost = host.split(':')[0] ?? '';
  if (bareHost === platformHost()) {
    if (pathname.startsWith('/admin')) return NextResponse.next();
    return NextResponse.rewrite(new URL(`/admin${pathname === '/' ? '' : pathname}`, req.url));
  }
  const slug = slugFromHost(host);
  if (!slug || !(await tenantExists(host, slug))) {
    return NextResponse.rewrite(new URL('/tenant-not-found', req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|healthz).*)'],
};
