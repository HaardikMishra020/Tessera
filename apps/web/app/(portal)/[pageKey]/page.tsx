import { notFound, redirect } from 'next/navigation';
import { PageRenderer } from '@/components/portal/page-renderer';
import { PortalShell } from '@/components/portal/portal-shell';
import { WidgetAvailabilityProvider } from '@/components/portal/widget-availability';
import { currentUser } from '@/lib/api';
import { loadHiddenWidgetTypes } from '@/lib/modules';
import { searchString, signInUrl, type SearchParams } from '@/lib/portal/navigation';
import { loadMenu, loadPage } from '@/lib/portal/server';

interface PortalPageProps {
  params: Promise<{ pageKey: string }>;
  searchParams: Promise<SearchParams>;
}

/**
 * One portal page by key (R1.32, R1.35). The published document renders; `?preview=1` asks the
 * API for the draft, which only `pages.preview` holders receive. A 404 from the API is this
 * route's 404; a 403 is shown as the API's refusal and nothing else is rendered in its place.
 */
export default async function PortalPage({ params, searchParams }: PortalPageProps) {
  const [{ pageKey }, search] = await Promise.all([params, searchParams]);
  const query = searchString(search);
  const me = await currentUser();
  if (!me) redirect(signInUrl(`/${pageKey}${query}`));

  const preview = search['preview'] === '1';
  const [loaded, menu, hiddenWidgetTypes] = await Promise.all([
    loadPage(pageKey, preview ? 'draft' : 'published'),
    loadMenu(),
    loadHiddenWidgetTypes(),
  ]);
  if (loaded.kind === 'not_found') notFound();

  return (
    <PortalShell me={me} menu={menu} currentPageKey={pageKey}>
      {loaded.kind === 'ok' ? (
        <>
          {loaded.state === 'draft' ? (
            <p className="tessera-banner" role="status" data-testid="draft-banner">
              Draft preview: version {loaded.version} of this page is not published.
            </p>
          ) : null}
          <WidgetAvailabilityProvider hiddenWidgetTypes={hiddenWidgetTypes}>
            <PageRenderer page={loaded.page} initialSearch={query} />
          </WidgetAvailabilityProvider>
        </>
      ) : (
        <section
          className="tessera-notice tessera-notice--error"
          role="alert"
          data-testid="page-refused"
        >
          <h1>{loaded.kind === 'forbidden' ? 'Not available' : 'Something went wrong'}</h1>
          <p>{loaded.message}</p>
        </section>
      )}
    </PortalShell>
  );
}
