import { ConfigObjectEdit } from '@/components/admin/config-objects';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminSession } from '@/lib/admin/session';

export default async function EditFxRatesPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['pages.edit']);
  if (gate) return gate;
  return <ConfigObjectEdit kind="fx-rates" objectKey={key} session={session} />;
}
