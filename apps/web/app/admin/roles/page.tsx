import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import roleStyles from '@/components/admin/roles.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import type { RoleDetail } from '@/lib/admin/roles';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** The tenant's roles with their permission and user counts (R5.6, R5.7). */
export default async function RolesPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['roles.manage']);
  if (gate) return gate;
  const roles = await adminGet<RoleDetail[]>('/roles');
  return (
    <>
      <TitleBar
        title="Roles"
        breadcrumb={[{ label: 'Access' }, { label: 'Roles' }]}
        description="A role is a named set of permissions. System roles are read-only; create a custom role to grant a different set."
        actions={
          <Link href="/admin/roles/new" className={styles.button}>
            Create a role
          </Link>
        }
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="roles-table">
          <thead>
            <tr>
              <th>Role</th>
              <th>Permissions</th>
              <th>Users</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id} data-testid={`role-row-${r.name}`}>
                <td>
                  <Link href={`/admin/roles/${r.id}`}>{r.name}</Link>
                  {r.isSystem ? <span className={roleStyles.badge}>System</span> : null}
                </td>
                <td>{r.permissions.length}</td>
                <td>{r.userCount}</td>
              </tr>
            ))}
            {roles.length === 0 ? (
              <tr>
                <td colSpan={3}>No roles yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
