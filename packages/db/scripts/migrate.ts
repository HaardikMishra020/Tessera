import postgres from 'postgres';
import { migrate } from '../src/migrate';

const url = process.env['DATABASE_MAINTENANCE_URL'];
if (!url) {
  console.error(
    'DATABASE_MAINTENANCE_URL is not set. Copy .env.example to .env and run `pnpm dev` once so Postgres is up.',
  );
  process.exit(1);
}
const sql = postgres(url, { max: 1, onnotice: () => undefined });
try {
  const applied = await migrate(sql, { log: (m) => console.log(`[@tessera/db] ${m}`) });
  console.log(`[@tessera/db] migrations up to date (${applied.length} applied this run)`);
} finally {
  await sql.end({ timeout: 5 });
}
