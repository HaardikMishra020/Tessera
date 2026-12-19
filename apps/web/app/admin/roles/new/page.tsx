import Link from 'next/link';
import { RoleEditor } from '@/components/admin/role-editor';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import type { PermissionGroup } from '@/lib/admin/roles';
import { adminSession } from '@/lib/admin/session';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Create a custom role from the permission registry (R5.6). */
export default async function NewRolePage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['roles.manage']);
  if (gate) return gate;
  const groups = await adminGet<PermissionGroup[]>('/permissions');
  const held =
    session.kind === 'platform' || session.kind === 'tenant' ? [...session.permissions] : [];
  return (
    <>
      <TitleBar
        title="Create a role"
        breadcrumb={[
          { label: 'Access' },
          { label: 'Roles', href: '/admin/roles' },
          { label: 'New' },
        ]}
        actions={<Link href="/admin/roles">Back to roles</Link>}
      />
      <RoleEditor groups={groups} role={null} held={held} />
    </>
  );
}
