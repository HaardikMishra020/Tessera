import Link from 'next/link';
import type { ReactNode } from 'react';
import { actingTenant, hasPermission, type AdminSession } from '@/lib/admin/session';
import styles from './admin.module.css';

/**
 * What a tenant-scoped admin screen shows instead of its content when there is no acting tenant
 * (platform administrator who has not chosen one) or the caller lacks every listed permission.
 * Returns null when the screen may render.
 */
export function tenantGate(session: AdminSession, anyOf: readonly string[]): ReactNode | null {
  if (session.kind === 'platform-anonymous' || session.kind === 'tenant-anonymous') return null;
  if (!actingTenant(session)) {
    return (
      <p className={styles.alert} data-testid="choose-tenant">
        Choose a tenant to act on first: <Link href="/admin">tenants</Link>.
      </p>
    );
  }
  if (!anyOf.some((p) => hasPermission(session, p))) {
    return (
      <p className={styles.alert} role="alert" data-testid="forbidden">
        This section needs the permission {anyOf.join(' or ')}.
      </p>
    );
  }
  return null;
}
