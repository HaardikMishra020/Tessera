import Link from 'next/link';
import type { ReactNode } from 'react';
import type { MenuItem } from '@tessera/schemas';
import { ThemeSwitch } from '@/components/theme-switch';
import type { Me } from '@/lib/api';
import { nameInitials } from '@/lib/portal/initials';
import { requestTheme } from '@/lib/theme-server';
import { PortalNav } from './portal-nav';
import { SignOutButton } from './sign-out-button';

export interface PortalShellProps {
  me: Me;
  menu: readonly MenuItem[];
  currentPageKey?: string | undefined;
  children: ReactNode;
}

/**
 * The frame around every portal page (R2.17, Spec 10 R10.18, R10.19): a top bar with the logo
 * slot and tenant name, the menu the caller may see as tabs, who is signed in, the theme switch
 * and sign out; then the page in a centred column. Everything inside `main` comes from
 * configuration. The logo slot shows the name's initials until tenant branding is specified.
 */
export async function PortalShell({ me, menu, currentPageKey, children }: PortalShellProps) {
  const name = me.tenant?.name ?? 'Tessera';
  const theme = await requestTheme();
  return (
    <div className="tessera-portal">
      <header className="tessera-portal__header">
        <div className="tessera-portal__bar">
          <Link href="/" className="tessera-portal__tenant">
            <span className="tessera-portal__logo" aria-hidden="true" data-testid="portal-logo">
              {nameInitials(name)}
            </span>
            <span className="tessera-portal__tenant-name">{name}</span>
          </Link>
          <PortalNav items={menu} currentPageKey={currentPageKey} />
          <div className="tessera-portal__user">
            <span className="tessera-portal__who" data-testid="signed-in-as">
              Signed in as <strong>{me.actor.email}</strong>
            </span>
            <ThemeSwitch initial={theme} className="tessera-portal__theme" />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="tessera-portal__main">{children}</main>
    </div>
  );
}
