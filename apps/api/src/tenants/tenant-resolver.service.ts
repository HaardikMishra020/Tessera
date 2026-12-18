import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { schema, TENANT_SLUG_PATTERN, type DatabaseHandle } from '@tessera/db';
import type { ResolvedTenant } from '../common/request-state';
import { DATABASE } from '../database/database.module';

const CACHE_TTL_MS = 10_000;

/**
 * Host → tenant. The host's first label is the tenant slug (R1.6). The `tenants` table carries no
 * row-level security, so this lookup runs before any tenant scope exists. Cached briefly because it
 * runs on every request.
 */
@Injectable()
export class TenantResolver {
  private readonly cache = new Map<string, { tenant: ResolvedTenant | null; until: number }>();

  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  /** `tenant-a.localhost:3000` → `tenant-a`; `localhost:3000` → null. */
  static slugFromHost(host: string | undefined): string | null {
    if (!host) return null;
    const name = host.split(':')[0]?.toLowerCase() ?? '';
    const labels = name.split('.');
    if (labels.length < 2) return null;
    const slug = labels[0] ?? '';
    return TENANT_SLUG_PATTERN.test(slug) ? slug : null;
  }

  static isPlatformHost(host: string | undefined): boolean {
    const platformHost = (process.env['PLATFORM_HOST'] ?? 'admin.localhost').toLowerCase();
    return (host?.split(':')[0]?.toLowerCase() ?? '') === platformHost;
  }

  async bySlug(slug: string): Promise<ResolvedTenant | null> {
    const hit = this.cache.get(slug);
    if (hit && hit.until > Date.now()) return hit.tenant;
    const [row] = await this.database.db
      .select({
        id: schema.tenants.id,
        slug: schema.tenants.slug,
        name: schema.tenants.name,
        status: schema.tenants.status,
      })
      .from(schema.tenants)
      .where(eq(schema.tenants.slug, slug))
      .limit(1);
    const tenant = row ?? null;
    this.cache.set(slug, { tenant, until: Date.now() + CACHE_TTL_MS });
    return tenant;
  }

  invalidate(slug?: string): void {
    if (slug) this.cache.delete(slug);
    else this.cache.clear();
  }
}
