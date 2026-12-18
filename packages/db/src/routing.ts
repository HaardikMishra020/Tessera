import { eq } from 'drizzle-orm';
import type { Database } from './client';
import { tenantRouting } from './schema';

export interface TenantRoute {
  target: string;
  schemaName: string;
}

/**
 * Where a tenant's data lives (ADR 0002). Every tenant resolves to the shared database today; this
 * indirection is what makes a later move to a dedicated schema or database a routing change.
 * Reads the routing table with the caller's connection; callers cache the result per tenant.
 */
export async function resolveTenantRoute(db: Database, tenantId: string): Promise<TenantRoute> {
  const rows = await db
    .select({ target: tenantRouting.target, schemaName: tenantRouting.schemaName })
    .from(tenantRouting)
    .where(eq(tenantRouting.tenantId, tenantId))
    .limit(1);
  return rows[0] ?? { target: 'shared', schemaName: 'public' };
}
