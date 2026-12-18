import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:02`: the Spec 02 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant, starts the REST stand-in with `--mutate` so "Run now" finds new rows, runs
 * `e2e/gate-02.spec.ts` on one worker with GATE_EVIDENCE=1 (the spec writes evidence only then),
 * stops the stand-in and says where the evidence landed. Playwright starts the API, the web app and
 * the worker itself (playwright.config.ts) and reuses ones already running.
 *
 * The seed runs before the stand-in starts, as `pnpm demo` does: the seed then serves the fixtures
 * itself without mutation, so the first "Run now" on `Movements API` is the one that sees the three
 * appended rows (fetched 403, written 3 on a fresh environment).
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/02');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[gate:02] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);
const demoServerPort = process.env['DEMO_SERVER_PORT'] ?? '4500';
const demoServerUrl = `http://localhost:${demoServerPort}`;

async function startDemoServer(): Promise<ChildProcess> {
  console.log(`\n[gate:02] starting the REST stand-in on ${demoServerUrl} with --mutate`);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve(root, 'tooling/demo-server/src/main.ts'), '--mutate'],
    { cwd: root, env: { ...process.env, DEMO_SERVER_PORT: demoServerPort }, stdio: 'inherit' },
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${demoServerUrl}/healthz`);
      if (res.ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`the REST stand-in did not answer on ${demoServerUrl}`);
}

async function standInIsUp(): Promise<boolean> {
  try {
    return (await fetch(`${demoServerUrl}/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

const started = Date.now();
if (keepData) console.log('[gate:02] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
if (await standInIsUp())
  throw new Error(
    `something already answers on ${demoServerUrl}; stop it so the gate runs the stand-in with --mutate`,
  );
run('pnpm demo:seed');

const demoServer = await startDemoServer();
try {
  console.log('\n[gate:02] pnpm exec playwright test e2e/gate-02.spec.ts --workers=1');
  execSync('pnpm exec playwright test e2e/gate-02.spec.ts --workers=1', {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, GATE_EVIDENCE: '1' },
  });
} finally {
  demoServer.kill();
}

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:02] passed in ${minutes} min. Evidence: ${evidence}`);
console.log(
  '[gate:02] Review README.md, query-log.md and the screenshots there, then tick the gate in PROGRESS.md.',
);
