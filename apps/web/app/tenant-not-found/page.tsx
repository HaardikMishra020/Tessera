import { notFound } from 'next/navigation';

/** Target of the proxy rewrite for unknown tenant hosts: renders app/not-found.tsx with status 404. */
export default function TenantNotFound(): never {
  notFound();
}
