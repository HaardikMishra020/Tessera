import '@/app/(portal)/portal.css';
import { NewPageBuilder } from '@/components/admin/builder/new-page';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { loadBuilderContext } from '@/lib/admin/builder-context';
import { adminSession } from '@/lib/admin/session';
import type { ConfigObjectSummary } from '@/lib/admin/types';

/** `/admin/pages/new/build` (Spec 04, R4.1): a blank page in the builder, after a key and title. */
export default async function NewBuildPagePage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['pages.edit']);
  if (gate) return gate;
  const [pages, context] = await Promise.all([
    adminGet<ConfigObjectSummary[]>('/config/pages'),
    loadBuilderContext(session),
  ]);
  return <NewPageBuilder existingKeys={pages.map((p) => p.key)} {...context} />;
}
