import { SourceWizard } from '@/components/admin/sources/source-wizard';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { ConnectorView } from '@/lib/admin/sources';

/** Create a source: connector, configuration with a test, schedule (R2.16). */
export default async function NewSourcePage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['sources.manage']);
  if (gate) return gate;
  const connectors = await adminGet<ConnectorView[]>('/connectors');
  return (
    <>
      <h1>New source</h1>
      <SourceWizard connectors={connectors} />
    </>
  );
}
