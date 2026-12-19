import Link from 'next/link';
import type { ReactNode } from 'react';
import { SignInForm } from '@/app/(portal)/sign-in/sign-in-form';
import styles from '@/components/admin/admin.module.css';
import { HydrationMarker } from '@/components/admin/hydration-marker';
import { AdminSignOutButton } from '@/components/admin/sign-out-button';
import { WidgetAvailabilityProvider } from '@/components/portal/widget-availability';
import { actingTenant, adminSession, hasPermission } from '@/lib/admin/session';
import { loadHiddenWidgetTypes } from '@/lib/modules';

/** Sections of the console and the permission that opens each (the platform administrator holds all). */
const SECTIONS: { href: string; label: string; permissions: string[] }[] = [
  { href: '/admin/onboarding', label: 'Onboarding', permissions: ['users.manage'] },
  { href: '/admin/entity-types', label: 'Entity types', permissions: ['entity_types.manage'] },
  { href: '/admin/uploads', label: 'Uploads', permissions: ['records.upload', 'sources.manage'] },
  { href: '/admin/records', label: 'Records', permissions: ['semantic.query'] },
  { href: '/admin/sources', label: 'Sources', permissions: ['sources.manage'] },
  { href: '/admin/review', label: 'Review queue', permissions: ['records.review'] },
  { href: '/admin/semantic', label: 'Semantic', permissions: ['semantic.manage'] },
  { href: '/admin/pages', label: 'Pages', permissions: ['pages.edit'] },
  { href: '/admin/menus', label: 'Menus', permissions: ['pages.edit'] },
  { href: '/admin/filter-sets', label: 'Filter sets', permissions: ['pages.edit'] },
  { href: '/admin/fx-rates', label: 'FX rates', permissions: ['pages.edit'] },
  {
    href: '/admin/import',
    label: 'Import',
    permissions: ['entity_types.manage', 'semantic.manage', 'pages.edit'],
  },
  { href: '/admin/users', label: 'Users and roles', permissions: ['users.manage', 'roles.manage'] },
  { href: '/admin/roles', label: 'Roles', permissions: ['roles.manage'] },
  { href: '/admin/modules', label: 'Modules', permissions: ['modules.manage'] },
  { href: '/admin/assistant', label: 'Assistant', permissions: ['ai.generate'] },
  { href: '/admin/approvals', label: 'Approvals', permissions: ['ai.approve', 'ai.generate'] },
  { href: '/admin/audit', label: 'Audit log', permissions: ['audit.view'] },
  { href: '/admin/ai-usage', label: 'AI usage', permissions: ['audit.view'] },
];

/**
 * The admin console (R1.36). On the platform host it signs platform administrators in and lets
 * them act on a tenant; on a tenant host it serves that tenant's users, section by permission.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await adminSession();

  if (session.kind === 'platform-anonymous') {
    return (
      <main className="tessera-sign-in">
        <h1>Tessera platform</h1>
        <p>Platform administrators sign in here, then act on a tenant.</p>
        <SignInForm endpoint="/api/v1/auth/platform/sign-in" next="/admin" />
        <HydrationMarker />
      </main>
    );
  }
  if (session.kind === 'tenant-anonymous') {
    return (
      <main className={styles.narrow}>
        <h1>Administration</h1>
        <p>
          <Link href="/sign-in">Sign in</Link> to {session.tenant.name} first.
        </p>
      </main>
    );
  }

  const tenant = actingTenant(session);
  const sections = SECTIONS.filter((s) => s.permissions.some((p) => hasPermission(session, p)));
  // The builder palette leaves out widget types of modules the tenant has not enabled (R6.2).
  const hiddenWidgetTypes = tenant ? await loadHiddenWidgetTypes() : null;
  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <Link href="/admin" className={styles.brand}>
          Tessera <span className={styles.brandSuffix}>admin</span>
        </Link>
        <span className={styles.meta} data-testid="acting-tenant">
          {tenant ? `Tenant: ${tenant.name} (${tenant.slug})` : 'No tenant chosen'}
        </span>
        <span className={styles.user}>
          <span className={styles.meta} data-testid="signed-in-as">
            {session.kind === 'platform'
              ? `Platform administrator ${session.admin.email}`
              : `${session.user.email}`}
          </span>
          <AdminSignOutButton />
        </span>
      </header>
      <div className={styles.body}>
        <nav className={styles.nav} aria-label="Admin sections">
          {session.host.isPlatform ? <Link href="/admin">Tenants</Link> : null}
          {tenant
            ? sections.map((s) => (
                <Link key={s.href} href={s.href}>
                  {s.label}
                </Link>
              ))
            : null}
        </nav>
        <main className={styles.main}>
          <WidgetAvailabilityProvider hiddenWidgetTypes={hiddenWidgetTypes}>
            {children}
          </WidgetAvailabilityProvider>
        </main>
      </div>
      <HydrationMarker />
    </div>
  );
}
