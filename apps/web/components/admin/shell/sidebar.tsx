'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { isCurrent, type VisibleGroup } from './admin-nav';
import styles from './shell.module.css';

interface SidebarState {
  open: boolean;
  panelId: string;
  buttonRef: RefObject<HTMLButtonElement | null>;
  setOpen: (open: boolean) => void;
}

const SidebarContext = createContext<SidebarState | null>(null);

function useSidebar(): SidebarState {
  const state = useContext(SidebarContext);
  if (!state) throw new Error('The console sidebar needs a SidebarProvider around it.');
  return state;
}

/**
 * Shares the phone panel's state between the menu button in the header and the sidebar beside the
 * page (R10.13). Server-rendered children pass straight through.
 */
export function SidebarProvider({ children }: { children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const setOpen = useCallback((next: boolean) => setOpenState(next), []);
  const value = useMemo(() => ({ open, panelId, buttonRef, setOpen }), [open, panelId, setOpen]);
  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
}

/** The header button that opens the sidebar as a panel below 900 px; hidden on wider screens. */
export function SidebarMenuButton() {
  const { open, panelId, buttonRef, setOpen } = useSidebar();
  return (
    <button
      ref={buttonRef}
      type="button"
      className={styles.menuButton}
      aria-expanded={open}
      aria-controls={panelId}
      aria-label={open ? 'Close menu' : 'Open menu'}
      onClick={() => setOpen(!open)}
      data-testid="admin-menu-button"
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
  );
}

/**
 * The console's grouped sections (R10.11, R10.12). On desktop it always shows its labels; below
 * 900 px it opens over the page from the menu button, closes on Escape, on the backdrop and on
 * choosing a link, and hands keyboard focus to the panel and back to the button (R10.13).
 */
export function Sidebar({
  groups,
  showTenants,
}: {
  groups: readonly VisibleGroup[];
  showTenants: boolean;
}) {
  const { open, panelId, buttonRef, setOpen } = useSidebar();
  const pathname = usePathname();
  const navRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open) {
      navRef.current?.querySelector<HTMLElement>('a[href]')?.focus();
    } else if (wasOpen.current) {
      buttonRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open, buttonRef]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const close = (): void => setOpen(false);

  function link(href: string, label: string, current: boolean) {
    return (
      <Link
        key={href}
        href={href}
        className={styles.navLink}
        aria-current={current ? 'page' : undefined}
        onClick={close}
      >
        {label}
      </Link>
    );
  }

  return (
    <>
      {open ? <div className={styles.backdrop} onClick={close} aria-hidden="true" /> : null}
      <nav
        ref={navRef}
        id={panelId}
        className={styles.sidebar}
        data-open={open ? 'true' : undefined}
        aria-label="Admin sections"
      >
        {showTenants ? (
          <div className={styles.navGroup}>{link('/admin', 'Tenants', pathname === '/admin')}</div>
        ) : null}
        {groups.map((group) => {
          const headingId = `${panelId}-${group.label.toLowerCase()}`;
          return (
            <div
              key={group.label}
              className={styles.navGroup}
              role="group"
              aria-labelledby={headingId}
            >
              <span id={headingId} className={styles.navGroupLabel}>
                {group.label}
              </span>
              {group.links.map((l) => link(l.href, l.label, isCurrent(pathname, l.href)))}
            </div>
          );
        })}
      </nav>
    </>
  );
}
