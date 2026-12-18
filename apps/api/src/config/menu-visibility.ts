import type { MenuItem } from '@tessera/schemas';

export interface MenuVisibility {
  /** Whether the caller holds the permission; an unregistered key counts as not held. */
  holds(permission: string): boolean;
  /** Whether the page is published and the caller may open it. */
  pageVisible(pageKey: string): boolean;
}

/**
 * The menu the caller may see (R1.35). An item is removed, not flagged, when the caller lacks its
 * permission or the page it points at; a group whose children are all hidden disappears with them.
 */
export function visibleMenuItems(items: MenuItem[], visibility: MenuVisibility): MenuItem[] {
  const kept: MenuItem[] = [];
  for (const item of items) {
    if (item.permission && !visibility.holds(item.permission)) continue;
    if (item.pageKey && !visibility.pageVisible(item.pageKey)) continue;
    if (!item.children) {
      kept.push(item);
      continue;
    }
    const children = visibleMenuItems(item.children, visibility);
    if (children.length === 0 && !item.pageKey) continue;
    kept.push({ ...item, children });
  }
  return kept;
}
