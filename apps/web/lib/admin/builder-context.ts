/**
 * What the builder routes load on the server besides the page draft (Spec 04, R4.8, R4.11):
 * whether the user may publish, the registered permissions page settings offer (null when the
 * user may not list them, so the builder falls back to a text field), the menu "add to menu"
 * writes to, and the prefix of portal links.
 */
import { MAIN_MENU_KEY } from '@/lib/portal/server';
import { adminGet } from './api';
import { hasPermission, portalUrl, type AdminSession } from './session';

export interface BuilderContext {
  canPublish: boolean;
  permissions: string[] | null;
  menuKey: string;
  portalBase: string;
}

interface PermissionGroupView {
  owner: string;
  permissions: { key: string; description: string }[];
}

export async function loadBuilderContext(session: AdminSession): Promise<BuilderContext> {
  let permissions: string[] | null = null;
  if (hasPermission(session, 'roles.manage')) {
    try {
      const groups = await adminGet<PermissionGroupView[]>('/permissions');
      permissions = groups.flatMap((g) => g.permissions.map((p) => p.key));
    } catch {
      permissions = null;
    }
  }
  return {
    canPublish: hasPermission(session, 'pages.publish'),
    permissions,
    menuKey: MAIN_MENU_KEY,
    portalBase: portalUrl(session, ''),
  };
}
