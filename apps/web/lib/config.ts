/** Where the Next.js server reaches the API. Browsers never call the API directly: see proxy.ts. */
export function apiInternalUrl(): string {
  return process.env['API_INTERNAL_URL'] ?? `http://localhost:${process.env['API_PORT'] ?? '4000'}`;
}

export function platformHost(): string {
  return (process.env['PLATFORM_HOST'] ?? 'admin.localhost').toLowerCase();
}

/** `tenant-a.localhost:3000` → `tenant-a`; a bare host has no tenant. */
export function slugFromHost(host: string | null): string | null {
  if (!host) return null;
  const labels = (host.split(':')[0] ?? '').toLowerCase().split('.');
  if (labels.length < 2) return null;
  const slug = labels[0] ?? '';
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) ? slug : null;
}
