import Link from 'next/link';
import { AssistantRequestForm } from '@/components/admin/assistant/request-form';
import { ProposalTable } from '@/components/admin/assistant/proposal-table';
import { tenantGate } from '@/components/admin/tenant-gate';
import { currentUser } from '@/lib/api';
import { adminGet } from '@/lib/admin/api';
import { recentFor, type ProposalSummaryView } from '@/lib/admin/assistant';
import { adminSession, hasPermission } from '@/lib/admin/session';
import { UPLOAD_CONNECTOR, type DataSourceView } from '@/lib/admin/sources';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * `/admin/assistant` (Spec 06, R6.9): ask the configuration assistant for a proposal in plain
 * language, and see the proposals you asked for recently. Every proposal waits in the approval
 * queue; nothing the assistant proposes takes effect until someone approves it.
 */
export default async function AssistantPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['ai.generate']);
  if (gate) return gate;
  const canMap = hasPermission(session, 'sources.manage');
  const [me, proposals, sources] = await Promise.all([
    currentUser(),
    adminGet<ProposalSummaryView[]>('/assistant/proposals'),
    canMap ? adminGet<DataSourceView[]>('/sources') : Promise.resolve([]),
  ]);
  const recent = recentFor(proposals, me?.actor.id ?? null);
  return (
    <>
      <TitleBar
        title="Assistant"
        breadcrumb={[{ label: 'AI' }, { label: 'Assistant' }]}
        description={
          <>
            Describe what you need, such as a dashboard page, a metric or a mapping for a source.
            The assistant proposes configuration, the platform validates it and previews it on your
            data, and it waits for approval before anything is created.
            {hasPermission(session, 'ai.approve') ? (
              <>
                {' '}
                <Link href="/admin/approvals" data-testid="assistant-approvals-link">
                  Open the approval queue
                </Link>
                .
              </>
            ) : null}
          </>
        }
      />
      <AssistantRequestForm
        sources={sources
          .filter((s) => s.connector !== UPLOAD_CONNECTOR)
          .map((s) => ({ id: s.id, name: s.name }))}
      />
      <h2>Your recent requests</h2>
      <ProposalTable
        proposals={recent}
        testId="assistant-recent"
        empty="You have not asked the assistant for anything yet."
      />
    </>
  );
}
