import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:05`: the Spec 05 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant (the isolation check reads it), makes sure the REST stand-in answers on
 * DEMO_SERVER_PORT (the new tenant's REST source reads its parties), runs `e2e/gate-05.spec.ts` on
 * one worker with GATE_EVIDENCE=1 (the spec writes evidence only then), stops the stand-in if it
 * started it and says where the evidence landed. Playwright starts the API, the web app and the
 * worker itself (playwright.config.ts) and reuses ones already running.
 *
 * The spec onboards tenant `acme` on a fresh environment and `acme-<suffix>` when `acme` already
 * exists, so `--keep-data` re-runs work. The stand-in runs without `--mutate`: the parties it
 * serves are fixed, which keeps the record counts of the evidence stable.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/05');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[gate:05] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);
const demoServerPort = process.env['DEMO_SERVER_PORT'] ?? '4500';
const demoServerUrl = `http://localhost:${demoServerPort}`;

async function standInIsUp(): Promise<boolean> {
  try {
    return (await fetch(`${demoServerUrl}/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

async function startDemoServer(): Promise<ChildProcess> {
  console.log(`\n[gate:05] starting the REST stand-in on ${demoServerUrl}`);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve(root, 'tooling/demo-server/src/main.ts')],
    { cwd: root, env: { ...process.env, DEMO_SERVER_PORT: demoServerPort }, stdio: 'inherit' },
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await standInIsUp()) return child;
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`the REST stand-in did not answer on ${demoServerUrl}`);
}

const started = Date.now();
if (keepData) console.log('[gate:05] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed');

let demoServer: ChildProcess | null = null;
if (await standInIsUp()) console.log(`\n[gate:05] reusing the REST stand-in on ${demoServerUrl}`);
else demoServer = await startDemoServer();
try {
  console.log('\n[gate:05] pnpm exec playwright test e2e/gate-05.spec.ts --workers=1');
  execSync('pnpm exec playwright test e2e/gate-05.spec.ts --workers=1', {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, GATE_EVIDENCE: '1' },
  });
} finally {
  demoServer?.kill();
}

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:05] passed in ${minutes} min. Evidence: ${evidence}`);
console.log(
  '[gate:05] Review README.md and the screenshots there, then tick Gate 5 in PROGRESS.md.',
);
