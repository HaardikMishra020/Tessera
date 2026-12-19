import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { HealthBadge } from '@/components/admin/sources/health-badge';
import { RunNowButton } from '@/components/admin/sources/run-now-button';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import {
  formatTime,
  scheduleSummary,
  UPLOAD_CONNECTOR,
  type ConnectorView,
  type DataSourceView,
} from '@/lib/admin/sources';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** The tenant's data sources (R2.16): connector, schedule, last run, health, status, Run now. */
export default async function SourcesPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['sources.manage']);
  if (gate) return gate;
  const [list, connectors] = await Promise.all([
    adminGet<DataSourceView[]>('/sources'),
    adminGet<ConnectorView[]>('/connectors'),
  ]);
  const connectorName = (key: string) =>
    key === UPLOAD_CONNECTOR ? 'File upload' : (connectors.find((c) => c.key === key)?.name ?? key);

  return (
    <>
      <TitleBar
        title="Sources"
        breadcrumb={[{ label: 'Data' }, { label: 'Sources' }]}
        description="Live sources fetch records on their schedule or on demand and feed them through their mapping into entity types. File uploads are managed from the Uploads section."
        actions={
          <Link href="/admin/sources/new" className={styles.button} data-testid="source-new">
            New source
          </Link>
        }
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="sources-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Connector</th>
              <th>Stream</th>
              <th>Schedule</th>
              <th>Last run</th>
              <th>Health</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => {
              const isUpload = s.connector === UPLOAD_CONNECTOR;
              return (
                <tr key={s.id} data-testid={`source-row-${s.id}`}>
                  <td>
                    {isUpload ? (
                      s.name
                    ) : (
                      <Link href={`/admin/sources/${encodeURIComponent(s.id)}`}>{s.name}</Link>
                    )}
                  </td>
                  <td>{connectorName(s.connector)}</td>
                  <td>{s.stream}</td>
                  <td data-testid="source-schedule-summary">{scheduleSummary(s.schedule)}</td>
                  <td>{formatTime(s.lastRunAt)}</td>
                  <td>
                    <HealthBadge health={s.health} testId="source-health" />
                  </td>
                  <td>{s.status}</td>
                  <td>
                    {isUpload ? (
                      <Link href="/admin/uploads">Open uploads</Link>
                    ) : (
                      <span className={styles.actions}>
                        <RunNowButton sourceId={s.id} testId={`source-run-${s.id}`} secondary />
                        <Link href={`/admin/sources/${encodeURIComponent(s.id)}`}>Open</Link>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {list.length === 0 ? (
              <tr>
                <td colSpan={8}>
                  No sources yet. <Link href="/admin/sources/new">Create the first one</Link>.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
