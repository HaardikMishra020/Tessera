import Link from 'next/link';
import type { ReactNode } from 'react';
import type { MenuItem } from '@tessera/schemas';
import type { Me } from '@/lib/api';
import { PortalMenu } from './menu';
import { SignOutButton } from './sign-out-button';

export interface PortalShellProps {
  me: Me;
  menu: readonly MenuItem[];
  currentPageKey?: string | undefined;
  children: ReactNode;
}

/** The frame around every portal page: tenant name, the menu the caller may see, who is signed in. */
export function PortalShell({ me, menu, currentPageKey, children }: PortalShellProps) {
  return (
    <div className="tessera-portal">
      <header className="tessera-portal__header">
        <Link href="/" className="tessera-portal__tenant">
          {me.tenant?.name ?? 'Tessera'}
        </Link>
        <PortalMenu items={menu} currentPageKey={currentPageKey} />
        <div className="tessera-portal__user">
          <span data-testid="signed-in-as">
            Signed in as <strong>{me.actor.email}</strong>
          </span>
          <SignOutButton />
        </div>
      </header>
      <main className="tessera-portal__main">{children}</main>
    </div>
  );
}
