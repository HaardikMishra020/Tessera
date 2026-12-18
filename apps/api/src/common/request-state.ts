import type { TenantContext } from '@tessera/core';
import type { Request } from 'express';

export interface ResolvedTenant {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
}

/** What the tenant middleware and the auth guard attach to the Express request. */
export interface RequestState {
  /** The tenant the request host names; on the platform host, the tenant the platform session acts on, if any. */
  tenant: ResolvedTenant | null;
  /** True when the request arrived on PLATFORM_HOST. */
  platformHost: boolean;
  /** Set by the auth guard for authenticated requests. */
  ctx?: TenantContext;
  /** Set for platform administrators; their TenantContext is for the tenant they act on. */
  platformAdmin?: { id: string; email: string; sessionId: string };
  user?: { id: string; email: string; sessionId: string };
}

export type StatefulRequest = Request & { tessera: RequestState };

export function stateOf(req: Request): RequestState {
  const r = req as Partial<StatefulRequest>;
  if (!r.tessera) r.tessera = { tenant: null, platformHost: false };
  return r.tessera;
}
