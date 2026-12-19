import { ConfigObjectList } from '@/components/admin/config-objects';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminSession } from '@/lib/admin/session';

export default async function FxRatesPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['pages.edit']);
  if (gate) return gate;
  return <ConfigObjectList kind="fx-rates" session={session} />;
}
