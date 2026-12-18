import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgres, { type Sql } from 'postgres';
import { createDatabase, type DatabaseHandle } from '../client';
import { migrate } from '../migrate';

export interface TestDatabase {
  /** Superuser connection: migrations, fixtures, assertions that must see every tenant. */
  admin: Sql;
  /** The application role, subject to row-level security. What production code uses. */
  app: DatabaseHandle;
  container: StartedPostgreSqlContainer;
  stop(): Promise<void>;
}

/**
 * Isolation test harness (Spec 01, T1.2). Starts a disposable Postgres 16, runs every migration,
 * and hands back both roles. Every task that adds a tenant-scoped table uses this to prove that
 * tenant A cannot read or write tenant B's rows through the application role.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:16').start();
  const admin = postgres(container.getConnectionUri(), { max: 2, onnotice: () => undefined });
  await migrate(admin, { appRolePassword: 'tessera' });
  const appUrl = `postgres://tessera:tessera@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
  const app = createDatabase(appUrl, { max: 4 });
  return {
    admin,
    app,
    container,
    async stop() {
      await app.close();
      await admin.end({ timeout: 5 });
      await container.stop();
    },
  };
}

export { dbErrorMessage, expectDbError } from './expect-db-error';
export { seed } from '../seed';
