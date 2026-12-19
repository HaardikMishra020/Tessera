import Link from 'next/link';
import type { ReactNode } from 'react';
import { SignInForm } from '@/app/(portal)/sign-in/sign-in-form';
import styles from '@/components/admin/admin.module.css';
import { HydrationMarker } from '@/components/admin/hydration-marker';
import { AdminSignOutButton } from '@/components/admin/sign-out-button';
import { visibleNav } from '@/components/admin/shell/admin-nav';
import shell from '@/components/admin/shell/shell.module.css';
import { Sidebar, SidebarMenuButton, SidebarProvider } from '@/components/admin/shell/sidebar';
import { WidgetAvailabilityProvider } from '@/components/portal/widget-availability';
import { ThemeSwitch } from '@/components/theme-switch';
import { actingTenant, adminSession, hasPermission } from '@/lib/admin/session';
import { loadHiddenWidgetTypes } from '@/lib/modules';
import { requestTheme } from '@/lib/theme-server';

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
  // Groups and links by permission (R10.11); a tenant must be chosen before any section opens.
  const groups = tenant ? visibleNav((p) => hasPermission(session, p)) : [];
  // The builder palette leaves out widget types of modules the tenant has not enabled (R6.2).
  const hiddenWidgetTypes = tenant ? await loadHiddenWidgetTypes() : null;
  const theme = await requestTheme();
  return (
    <SidebarProvider>
      <div className={shell.shell}>
        <header className={shell.header}>
          <SidebarMenuButton />
          <Link href="/admin" className={shell.brand}>
            <span className={shell.brandMark} aria-hidden="true" />
            Tessera <span className={shell.brandSuffix}>admin</span>
          </Link>
          <div className={shell.headerMeta}>
            <span data-testid="acting-tenant">
              {tenant ? `Tenant: ${tenant.name} (${tenant.slug})` : 'No tenant chosen'}
            </span>
            <span data-testid="signed-in-as">
              {session.kind === 'platform'
                ? `Platform administrator ${session.admin.email}`
                : `${session.user.email}`}
            </span>
          </div>
          <div className={shell.headerEnd}>
            <ThemeSwitch initial={theme} className={shell.headerButton ?? ''} />
            <AdminSignOutButton />
          </div>
        </header>
        <div className={shell.body}>
          <Sidebar groups={groups} showTenants={session.host.isPlatform} />
          <main className={shell.main}>
            <WidgetAvailabilityProvider hiddenWidgetTypes={hiddenWidgetTypes}>
              {children}
            </WidgetAvailabilityProvider>
          </main>
        </div>
        <HydrationMarker />
      </div>
    </SidebarProvider>
  );
}
