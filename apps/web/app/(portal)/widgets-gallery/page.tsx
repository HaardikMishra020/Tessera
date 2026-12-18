import { notFound, redirect } from 'next/navigation';
import { PortalGallery } from '@/components/portal/gallery';
import { PortalShell } from '@/components/portal/portal-shell';
import { currentUser } from '@/lib/api';
import { signInUrl } from '@/lib/portal/navigation';
import { loadMenu } from '@/lib/portal/server';

/** Development only: every widget type's examples with sample data (R1.33). */
export default async function WidgetsGalleryPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  const me = await currentUser();
  if (!me) redirect(signInUrl('/widgets-gallery'));
  const menu = await loadMenu();
  return (
    <PortalShell me={me} menu={menu}>
      <h1 className="tessera-page__title">Widget gallery</h1>
      <PortalGallery />
    </PortalShell>
  );
}
