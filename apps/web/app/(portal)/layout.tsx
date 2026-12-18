import type { ReactNode } from 'react';
import './portal.css';

/** The portal's stylesheet applies to every tenant-host route; the admin console has its own. */
export default function PortalLayout({ children }: { children: ReactNode }) {
  return children;
}
