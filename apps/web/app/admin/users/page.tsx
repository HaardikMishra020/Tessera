import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { CreateUserForm } from '@/components/admin/create-user-form';
import { tenantGate } from '@/components/admin/tenant-gate';
import { UserRolesForm } from '@/components/admin/user-roles-form';
import { adminGet } from '@/lib/admin/api';
import { adminSession, hasPermission } from '@/lib/admin/session';
import type { RoleView, UserView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Users with their roles, a create form, and role changes per user (R1.12, R1.36). */
export default async function UsersPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['users.manage', 'roles.manage']);
  if (gate) return gate;
  const [users, roles] = await Promise.all([
    adminGet<UserView[]>('/users'),
    adminGet<RoleView[]>('/roles'),
  ]);
  const canManageUsers = hasPermission(session, 'users.manage');
  return (
    <>
      <TitleBar
        title="Users and roles"
        breadcrumb={[{ label: 'Access' }, { label: 'Users and roles' }]}
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="user-list">
          <thead>
            <tr>
              <th>Email</th>
              <th>Status</th>
              <th>Roles</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} data-testid={`user-${u.email}`}>
                <td>{u.email}</td>
                <td>{u.status}</td>
                <td>
                  {canManageUsers ? (
                    <UserRolesForm user={u} roles={roles} />
                  ) : (
                    u.roles.map((r) => r.name).join(', ')
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canManageUsers ? (
        <>
          <h2>Create a user</h2>
          <p>
            In this increment a user is created with a password and told it out of band; mailed
            invitations arrive with Spec 05.
          </p>
          <CreateUserForm roles={roles} />
        </>
      ) : null}
      <h2>Roles</h2>
      {hasPermission(session, 'roles.manage') ? (
        <p>
          <Link href="/admin/roles">Create and edit roles</Link>; custom roles can be assigned here
          like the system roles.
        </p>
      ) : null}
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="role-list">
          <thead>
            <tr>
              <th>Role</th>
              <th>Permissions</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.name}
                  {r.isSystem ? ' (system)' : ''}
                </td>
                <td>{r.permissions.join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
