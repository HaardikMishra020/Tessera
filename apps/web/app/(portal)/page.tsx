import { redirect } from 'next/navigation';
import { PortalShell } from '@/components/portal/portal-shell';
import { currentUser } from '@/lib/api';
import { loadMenu } from '@/lib/portal/server';

/** The signed-in home: the tenant, the menu of pages the caller may open, and who they are. */
export default async function PortalHome() {
  const me = await currentUser();
  if (!me) redirect('/sign-in');
  const menu = await loadMenu();
  return (
    <PortalShell me={me} menu={menu}>
      <section className="tessera-notice">
        <h1>{me.tenant?.name ?? 'Tessera'}</h1>
        <p>Permissions: {me.permissions.join(', ') || 'none'}</p>
        <p>
          {menu.length > 0
            ? 'Choose a page from the menu.'
            : 'No page is published yet. This portal renders published configuration only.'}
        </p>
      </section>
    </PortalShell>
  );
}
