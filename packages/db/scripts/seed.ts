import postgres from 'postgres';
import { createDatabase } from '../src/client';
import { seed } from '../src/seed';

const maintenanceUrl = process.env['DATABASE_MAINTENANCE_URL'];
const appUrl = process.env['DATABASE_URL'];
if (!maintenanceUrl || !appUrl) {
  console.error(
    '[@tessera/db] DATABASE_MAINTENANCE_URL and DATABASE_URL are required (copy .env.example to .env).',
  );
  process.exit(1);
}
const required = [
  'SEED_PLATFORM_ADMIN_EMAIL',
  'SEED_PLATFORM_ADMIN_PASSWORD',
  'SEED_TENANT_USER_PASSWORD',
] as const;
const values: Record<string, string> = {};
for (const key of required) {
  const v = process.env[key];
  if (!v) {
    console.error(`[@tessera/db] ${key} is required`);
    process.exit(1);
  }
  values[key] = v;
}

const admin = postgres(maintenanceUrl, { max: 1, onnotice: () => undefined });
const app = createDatabase(appUrl, { max: 2 });
try {
  await seed(admin, app.db, {
    platformAdminEmail: values['SEED_PLATFORM_ADMIN_EMAIL'] ?? '',
    platformAdminPassword: values['SEED_PLATFORM_ADMIN_PASSWORD'] ?? '',
    tenantUserPassword: values['SEED_TENANT_USER_PASSWORD'] ?? '',
    log: (line) => console.log(`[@tessera/db] seed: ${line}`),
  });
} finally {
  await app.close();
  await admin.end({ timeout: 5 });
}
