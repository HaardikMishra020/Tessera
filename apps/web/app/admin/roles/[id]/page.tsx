import Link from 'next/link';
import { notFound } from 'next/navigation';
import roleStyles from '@/components/admin/roles.module.css';
import { DeleteRoleButton } from '@/components/admin/delete-role-button';
import { RoleEditor } from '@/components/admin/role-editor';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import type { PermissionGroup, RoleDetail } from '@/lib/admin/roles';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Edit, rename or delete a custom role; a system role is shown read-only (R5.7). */
export default async function RolePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['roles.manage']);
  if (gate) return gate;
  const [roles, groups] = await Promise.all([
    adminGet<RoleDetail[]>('/roles'),
    adminGet<PermissionGroup[]>('/permissions'),
  ]);
  const role = roles.find((r) => r.id === id);
  if (!role) notFound();
  const held =
    session.kind === 'platform' || session.kind === 'tenant' ? [...session.permissions] : [];
  return (
    <>
      <TitleBar
        title={
          <>
            Role {role.name}
            {role.isSystem ? <span className={roleStyles.badge}>System</span> : null}
          </>
        }
        breadcrumb={[
          { label: 'Access' },
          { label: 'Roles', href: '/admin/roles' },
          { label: role.name },
        ]}
        description={
          <>
            <Link href="/admin/roles">Back to roles</Link>
            {' · '}
            Held by {role.userCount} {role.userCount === 1 ? 'user' : 'users'};{' '}
            <Link href="/admin/users">assign it on the Users screen</Link>.
          </>
        }
      />
      <RoleEditor
        key={`${role.name}|${role.permissions.join(',')}`}
        groups={groups}
        role={role}
        held={held}
      />
      <DeleteRoleButton role={role} />
    </>
  );
}
