import { adminGet } from './api';
import { hasPermission, type AdminSession } from './session';
import type { UserView } from './types';

/**
 * Email by user id, for naming authors and reviewers. The user list needs `users.manage`; without
 * it only the signed-in platform administrator is named, and other ids are shown as they are.
 */
export async function loadUserNames(session: AdminSession): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (session.kind === 'platform') names.set(session.admin.id, session.admin.email);
  if (!hasPermission(session, 'users.manage')) return names;
  try {
    for (const user of await adminGet<UserView[]>('/users')) names.set(user.id, user.email);
  } catch {
    // Names are a convenience; the ids still identify everyone.
  }
  return names;
}
