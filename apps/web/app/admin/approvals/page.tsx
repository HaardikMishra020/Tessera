import Link from 'next/link';
import styles from '@/components/admin/assistant/assistant.module.css';
import { ProposalTable } from '@/components/admin/assistant/proposal-table';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import {
  PROPOSAL_STATUS_ORDER,
  statusLabel,
  type ProposalStatus,
  type ProposalSummaryView,
} from '@/lib/admin/assistant';
import { adminSession, hasPermission } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * `/admin/approvals` (Spec 06, R6.14): the assistant's proposals by status, newest first. Approved
 * and rejected proposals stay listed for audit (R6.17).
 */
export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const session = await adminSession();
  const gate = tenantGate(session, ['ai.approve', 'ai.generate']);
  if (gate) return gate;
  const { status: requested } = await searchParams;
  const status: ProposalStatus | undefined = PROPOSAL_STATUS_ORDER.find((s) => s === requested);
  const proposals = await adminGet<ProposalSummaryView[]>(
    `/assistant/proposals${status ? `?status=${status}` : ''}`,
  );
  return (
    <>
      <TitleBar
        title="Approvals"
        breadcrumb={[{ label: 'AI' }, { label: 'Approvals' }]}
        description={
          <>
            Proposals from the assistant. Open one to see its objects, validation and preview, then
            edit, approve or reject it. Approval creates drafts; publishing stays a separate step.
            {hasPermission(session, 'ai.generate') ? (
              <>
                {' '}
                <Link href="/admin/assistant">Ask the assistant</Link>.
              </>
            ) : null}
          </>
        }
      />
      <nav className={styles.filters} aria-label="Filter by status">
        <Link href="/admin/approvals" aria-current={status ? undefined : 'page'}>
          All
        </Link>
        {PROPOSAL_STATUS_ORDER.map((s) => (
          <Link
            key={s}
            href={`/admin/approvals?status=${s}`}
            aria-current={status === s ? 'page' : undefined}
            data-testid={`approvals-filter-${s}`}
          >
            {statusLabel(s)}
          </Link>
        ))}
      </nav>
      <ProposalTable
        proposals={proposals}
        testId="approvals-list"
        empty={
          status ? `No proposals are ${statusLabel(status).toLowerCase()}.` : 'No proposals yet.'
        }
      />
    </>
  );
}
