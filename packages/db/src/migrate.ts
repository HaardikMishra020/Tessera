import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations',
);

export interface AppliedMigration {
  name: string;
  checksum: string;
}

/**
 * Forward-only runner for the plain SQL files in packages/db/migrations, applied in file-name order
 * inside one transaction each, recorded in schema_migrations with a checksum so an edited file is
 * detected. Runs with the maintenance role. Also creates the application role and the `app` schema
 * so a fresh database (docker compose, Testcontainers, CI) needs nothing else.
 */
export async function migrate(
  sql: Sql,
  options: { appRolePassword?: string; log?: (m: string) => void } = {},
): Promise<AppliedMigration[]> {
  const log = options.log ?? (() => undefined);
  await ensureApplicationRole(sql, options.appRolePassword ?? 'tessera');
  await sql`CREATE SCHEMA IF NOT EXISTS app`;
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;

  const applied = new Map<string, string>();
  for (const r of await sql<AppliedMigration[]>`SELECT name, checksum FROM schema_migrations`)
    applied.set(r.name, r.checksum);

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const result: AppliedMigration[] = [];
  for (const name of files) {
    const body = await readFile(path.join(MIGRATIONS_DIR, name), 'utf8');
    const checksum = createHash('sha256').update(body).digest('hex');
    const seen = applied.get(name);
    if (seen !== undefined) {
      if (seen !== checksum)
        throw new Error(
          `migration ${name} was edited after it was applied; add a new migration instead`,
        );
      continue;
    }
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${name}, ${checksum})`;
    });
    log(`applied ${name}`);
    result.push({ name, checksum });
  }
  return result;
}

/** Idempotent: the application role is subject to row-level security and never gets BYPASSRLS. */
export async function ensureApplicationRole(sql: Sql, password: string): Promise<void> {
  await sql.unsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tessera') THEN
      CREATE ROLE tessera LOGIN NOBYPASSRLS PASSWORD '${password.replace(/'/g, "''")}';
    END IF;
  END $$`);
  await sql.unsafe(`GRANT CONNECT ON DATABASE ${sql.options.database} TO tessera`);
}
