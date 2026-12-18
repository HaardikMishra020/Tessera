import { randomUUID } from 'node:crypto';
import { InvariantError } from './errors';

export type ActorType = 'user' | 'platform_admin' | 'system' | 'ai';

/**
 * Everything a request or job carries about who is acting on which tenant. Passed as the first
 * argument to any function that touches tenant data (docs/CONSTITUTION.md section 3).
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly actorType: ActorType;
  /**
   * The user or platform admin id; null for system actors. An AI actor carries the id of the user
   * who approved its output (Spec 06, R6.16), or null when no one has.
   */
  readonly actorId: string | null;
  readonly permissions: ReadonlySet<string>;
  readonly correlationId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantContextInput {
  tenantId: string;
  actorType: ActorType;
  actorId?: string | null;
  permissions?: Iterable<string>;
  correlationId?: string;
}

export function createTenantContext(input: TenantContextInput): TenantContext {
  if (!UUID.test(input.tenantId))
    throw new InvariantError('TenantContext requires a tenant uuid', { tenantId: input.tenantId });
  if (input.actorId != null && !UUID.test(input.actorId))
    throw new InvariantError('TenantContext actorId must be a uuid');
  if (
    (input.actorType === 'user' || input.actorType === 'platform_admin') &&
    input.actorId == null
  ) {
    throw new InvariantError(`TenantContext actorType ${input.actorType} requires an actorId`);
  }
  return Object.freeze({
    tenantId: input.tenantId,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    permissions: new Set(input.permissions ?? []),
    correlationId: input.correlationId ?? randomUUID(),
  });
}

/** A context for background work that acts on behalf of the platform inside one tenant. */
export function systemContext(
  tenantId: string,
  permissions: Iterable<string>,
  correlationId?: string,
): TenantContext {
  return createTenantContext({
    tenantId,
    actorType: 'system',
    permissions,
    ...(correlationId ? { correlationId } : {}),
  });
}
