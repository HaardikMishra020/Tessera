import { resolve } from 'node:path';
import { S3ObjectStorage, s3OptionsFromEnv } from '@tessera/connector-sdk';
import { createDatabase, seedDemo, type DemoSeedResult, type ParseRunner } from '@tessera/db';
import { validateWidget } from '@tessera/widgets/schemas';
import { Redis } from 'ioredis';
import { parserFactory } from '../apps/worker/src/parsers';
import { bumpRecordVersions } from '../apps/worker/src/processors/result-cache';
import { processParseJob } from '../apps/worker/src/processors/upload-parse';

/**
 * `pnpm demo:seed` (Spec 02, R2.18, R2.19): builds the `demo` tenant on the local database with
 * `seedDemo` from @tessera/db. Idempotent: run it again at any time. The parse step is the
 * worker's own `processParseJob`, run here synchronously; this script lives at the repository
 * root because it is the one place that may import both a package and an app.
 */
const root = resolve(import.meta.dirname, '..');
const log = (line: string): void => console.log(`[demo:seed] ${line}`);

function required(key: string): string {
  const value = process.env[key];
  if (!value) {
    console.error(`[demo:seed] ${key} is required (copy .env.example to .env)`);
    process.exit(1);
  }
  return value;
}

const maintenance = createDatabase(required('DATABASE_MAINTENANCE_URL'), { max: 1 });
const app = createDatabase(required('DATABASE_URL'), { max: 2 });
const redisUrl = process.env['REDIS_URL'];
const redis = redisUrl ? new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true }) : null;

/** The worker's parse step, followed by the same result-cache invalidation the worker performs. */
const parseRun: ParseRunner = async (job) => {
  const result = await processParseJob(job, { db: app.db, parserFactory });
  if (redis) await bumpRecordVersions(redis, job.tenantId, result.writtenEntityTypeIds);
  return result;
};

function printSummary(result: DemoSeedResult): void {
  const webPort = process.env['WEB_PORT'] ?? '3000';
  const baseDomain = process.env['TENANT_BASE_DOMAIN'] ?? 'localhost';
  const platformHost = process.env['PLATFORM_HOST'] ?? `admin.${baseDomain}`;
  const lines = [
    '',
    `Demo tenant "${result.tenant.slug}" (${result.tenant.id})`,
    `  users: ${result.tenant.users.join(', ')} (password: SEED_TENANT_USER_PASSWORD)`,
    `  entity types: ${Object.keys(result.entityTypes).join(', ')}`,
    ...result.uploads.map(
      (u) =>
        `  upload ${u.file} → ${u.entityType}: raw ${u.rawRecords}, created ${u.created}, merged ${u.merged}, rejected ${u.rejected}${u.skipped ? ' (already parsed)' : ''}`,
    ),
    `  typed records: ${Object.entries(result.records)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}`,
    `  semantic definitions: ${result.definitions}; published pages: ${result.pages.join(', ')}; menu: main`,
    `  demo_source.movements: ${result.demoSource.rows} rows (${result.demoSource.added} added this run)`,
    '',
    `  portal:  http://${result.tenant.slug}.${baseDomain}:${webPort}/overview`,
    `  console: http://${platformHost}:${webPort} (platform admin: SEED_PLATFORM_ADMIN_EMAIL)`,
    `  REST stand-in: http://localhost:${process.env['DEMO_SERVER_PORT'] ?? '4500'}/api/movements?page=1`,
    '',
  ];
  console.log(lines.join('\n'));
}

try {
  const result = await seedDemo(maintenance.sql, app.db, {
    tenantUserPassword: required('SEED_TENANT_USER_PASSWORD'),
    fixturesDir: resolve(root, 'fixtures'),
    storage: new S3ObjectStorage(s3OptionsFromEnv()),
    parseRun,
    validateWidget,
    log,
  });
  printSummary(result);
} finally {
  await app.close();
  await maintenance.close();
  redis?.disconnect();
}
