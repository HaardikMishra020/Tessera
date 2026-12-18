import Link from 'next/link';
import {
  formatWhen,
  objectKindLabel,
  requestKindLabel,
  statusLabel,
  type ProposalSummaryView,
} from '@/lib/admin/assistant';
import admin from '../admin.module.css';
import styles from './assistant.module.css';

/** Proposals as a table: request, what they propose, status and when (R6.14). */
export function ProposalTable({
  proposals,
  testId,
  empty,
}: {
  proposals: readonly ProposalSummaryView[];
  testId: string;
  empty: string;
}) {
  if (proposals.length === 0)
    return (
      <p className={styles.muted} data-testid={`${testId}-empty`}>
        {empty}
      </p>
    );
  return (
    <table className={admin.table} data-testid={testId}>
      <thead>
        <tr>
          <th>Request</th>
          <th>Proposes</th>
          <th>Status</th>
          <th>Requested</th>
        </tr>
      </thead>
      <tbody>
        {proposals.map((p) => (
          <tr key={p.id} data-testid={`proposal-row-${p.id}`}>
            <td>
              <Link href={`/admin/approvals/${encodeURIComponent(p.id)}`}>
                {p.instruction || requestKindLabel(p.kind)}
              </Link>
              <div className={styles.muted}>{requestKindLabel(p.kind)}</div>
            </td>
            <td>
              {p.objects.length > 0
                ? p.objects
                    .map((o) => `${o.action} ${objectKindLabel(o.kind).toLowerCase()} ${o.key}`)
                    .join('; ')
                : '—'}
            </td>
            <td>
              <span className={styles.badge} data-status={p.status}>
                {statusLabel(p.status)}
              </span>
              {p.issueCount > 0 ? (
                <div className={styles.muted}>
                  {p.issueCount} issue{p.issueCount === 1 ? '' : 's'}
                </div>
              ) : null}
            </td>
            <td>{formatWhen(p.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
