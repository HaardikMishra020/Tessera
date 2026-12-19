import { ImportForm } from '@/components/admin/import/import-form';
import { tenantGate } from '@/components/admin/tenant-gate';
import { initialKind } from '@/lib/admin/import';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * Import many configuration objects at once (Spec 09, R9.26 to R9.29). The screen opens for anyone
 * who may save at least one kind; the route checks each document's own permission (R9.24).
 */
export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage', 'semantic.manage', 'pages.edit']);
  if (gate) return gate;
  const kind = initialKind((await searchParams)['kind']);
  return (
    <>
      <TitleBar
        title="Import JSON"
        breadcrumb={[{ label: 'Settings' }, { label: 'Import' }]}
        description="Paste one document, an array of documents of one kind, or a bundle of several kinds. Check lists every object and any problem by item without saving anything; Create then saves them all in one step."
      />
      <ImportForm key={kind} initialKind={kind} />
    </>
  );
}
