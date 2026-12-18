import Link from 'next/link';
import type { MenuItem } from '@tessera/schemas';

export interface PortalMenuProps {
  /** Already filtered by the API to what the caller may see (R1.35). */
  items: readonly MenuItem[];
  currentPageKey?: string | undefined;
}

function MenuList({ items, currentPageKey }: PortalMenuProps) {
  return (
    <ul className="tessera-menu__list">
      {items.map((item, i) => {
        const current = item.pageKey !== undefined && item.pageKey === currentPageKey;
        return (
          <li key={`${item.pageKey ?? item.label}:${i}`} className="tessera-menu__item">
            {item.pageKey ? (
              <Link
                href={`/${item.pageKey}`}
                className="tessera-menu__link"
                aria-current={current ? 'page' : undefined}
              >
                {item.label}
              </Link>
            ) : (
              <span className="tessera-menu__group">{item.label}</span>
            )}
            {item.children && item.children.length > 0 ? (
              <MenuList items={item.children} currentPageKey={currentPageKey} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The tenant's menu tree. Items point at pages by key; a group without a page is a heading. */
export function PortalMenu({ items, currentPageKey }: PortalMenuProps) {
  return (
    <nav className="tessera-menu" aria-label="Main menu">
      {items.length > 0 ? (
        <MenuList items={items} currentPageKey={currentPageKey} />
      ) : (
        <p className="tessera-menu__empty">No pages are published yet.</p>
      )}
    </nav>
  );
}
