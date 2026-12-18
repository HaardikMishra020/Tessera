import { resolve } from 'node:path';
import { loadDemoFixtures } from './fixtures';
import { startDemoServer } from './server';

/**
 * `pnpm --filter @tessera/demo-server dev`: the stand-in external REST API for the demo (R2.20).
 * Serves `fixtures/demo/*.json` on DEMO_SERVER_PORT (default 4500). `--mutate` or
 * DEMO_SERVER_MUTATE=1 appends new movements whenever the first page is fetched.
 */
const fixturesDir = resolve(import.meta.dirname, '../../../fixtures/demo');
const port = Number(process.env['DEMO_SERVER_PORT'] ?? 4500);
const mutate = process.argv.includes('--mutate') || process.env['DEMO_SERVER_MUTATE'] === '1';
/** Seconds since 2026-01-01 at start-up: appended ids differ from any earlier process's. */
const firstAppendedId = Math.floor(Date.now() / 1000) - Math.floor(Date.UTC(2026, 0, 1) / 1000);
const log = (line: string): void => console.log(`[@tessera/demo-server] ${line}`);

const fixtures = await loadDemoFixtures(fixturesDir);
const started = await startDemoServer({
  port,
  parties: fixtures.parties,
  movements: fixtures.movements,
  mutate,
  firstAppendedId,
  log,
});
log(
  `listening on ${started.url} (${fixtures.parties.length} parties, ${fixtures.movements.length} movements, mutate=${mutate ? 'on' : 'off'})`,
);
log(`GET ${started.url}/api/parties  GET ${started.url}/api/movements?page=1&size=50`);

const shutdown = (): void => {
  void started.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
