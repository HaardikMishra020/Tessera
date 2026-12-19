import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { AuditPage } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

const PAGE = 50;

function bounded(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** The tenant's audit log, newest first, 50 per page (R1.36). */
export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const session = await adminSession();
  const gate = tenantGate(session, ['audit.view']);
  if (gate) return gate;
  const offset = bounded((await searchParams).offset, 0);
  const page = await adminGet<AuditPage>(`/audit?limit=${PAGE}&offset=${offset}`);
  return (
    <>
      <TitleBar title="Audit log" breadcrumb={[{ label: 'Access' }, { label: 'Audit log' }]} />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="audit-log">
          <thead>
            <tr>
              <th>When (UTC)</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {page.entries.map((e) => (
              <tr key={e.id} data-testid="audit-row">
                <td>{e.at.slice(0, 19).replace('T', ' ')}</td>
                <td>
                  {e.actorType}
                  {e.actorId ? ` ${e.actorId.slice(0, 8)}` : ''}
                </td>
                <td data-testid="audit-action">{e.action}</td>
                <td className={styles.cell}>
                  {e.targetType}
                  {e.targetId ? ` ${e.targetId}` : ''}
                </td>
                <td className={styles.cell}>
                  {e.after !== null || e.before !== null ? (
                    <details>
                      <summary>Show</summary>
                      <pre className={styles.code}>
                        {JSON.stringify({ before: e.before, after: e.after }, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </td>
              </tr>
            ))}
            {page.entries.length === 0 ? (
              <tr>
                <td colSpan={5}>Nothing recorded yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className={styles.actions}>
        {offset > 0 ? (
          <Link href={`/admin/audit?offset=${Math.max(0, offset - PAGE)}`}>Newer</Link>
        ) : null}
        {page.entries.length === PAGE ? (
          <Link href={`/admin/audit?offset=${offset + PAGE}`}>Older</Link>
        ) : null}
      </p>
    </>
  );
}
