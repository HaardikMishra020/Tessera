import { sql as rawSql } from 'drizzle-orm';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { Database, Schema } from './client';

export type TenantTransaction = PgTransaction<
  PostgresJsQueryResultHKT,
  Schema,
  ExtractTablesWithRelations<Schema>
>;

/** The minimum a caller must supply to open a tenant scope. packages/core extends this with user and permissions. */
export interface TenantScopeContext {
  tenantId: string;
}

/**
 * What tenantScope needs from its first argument: a database, or an open transaction. Passing a
 * transaction nests the scope as a savepoint, so work on platform tables (creating the tenant row)
 * and the first tenant-scoped rows can commit together; the setting is still transaction-local.
 */
export type TenantScopeRunner = Pick<Database, 'transaction'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` inside a transaction whose row-level security context is the given tenant.
 * Every tenant-scoped query in the platform goes through here (docs/CONSTITUTION.md section 4).
 * The setting is transaction-local (`set_config(..., true)`), so it cannot leak to other connections
 * in the pool, and app.current_tenant_id() raises for any query that runs outside this wrapper.
 */
export async function tenantScope<T>(
  db: TenantScopeRunner,
  ctx: TenantScopeContext,
  fn: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  if (!UUID.test(ctx.tenantId)) throw new Error(`tenantScope: invalid tenant id "${ctx.tenantId}"`);
  return db.transaction(async (tx) => {
    await tx.execute(rawSql`select set_config('app.tenant_id', ${ctx.tenantId}, true)`);
    return fn(tx);
  });
}
