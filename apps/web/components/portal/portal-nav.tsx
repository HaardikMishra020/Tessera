'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import type { MenuItem } from '@tessera/schemas';
import { PortalMenu } from './menu';

export interface PortalNavProps {
  items: readonly MenuItem[];
  currentPageKey?: string | undefined;
}

/**
 * The tenant's menu in the portal top bar (Spec 10, R10.18). Wide screens show it as tabs; below
 * 700 px the stylesheet hides it behind the menu button, which opens it as a panel under the bar.
 * Escape closes the panel and returns focus to the button; choosing a link closes it too.
 */
export function PortalNav({ items, currentPageKey }: PortalNavProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  // A navigation closes the panel, whichever way it happened.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>('a[href]')?.focus();
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function onPanelClick(event: MouseEvent<HTMLDivElement>): void {
    if (event.target instanceof Element && event.target.closest('a[href]')) setOpen(false);
  }

  return (
    <div className="tessera-portal__nav" data-open={open ? 'true' : 'false'}>
      <button
        ref={buttonRef}
        type="button"
        className="tessera-portal__menu-button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        data-testid="portal-menu-button"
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
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
        <span>Menu</span>
      </button>
      <div ref={panelRef} id={panelId} className="tessera-portal__nav-panel" onClick={onPanelClick}>
        <PortalMenu items={items} currentPageKey={currentPageKey} />
      </div>
    </div>
  );
}
