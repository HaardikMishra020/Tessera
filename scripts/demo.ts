import { execSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm demo` (Spec 02, R2.18): the whole demo environment in one command. Starts the local
 * services, migrates, seeds the platform and the demo tenant, then runs `turbo run dev`, which
 * starts the web app, the API, the worker and the stand-in REST server (`@tessera/demo-server`
 * has a `dev` script, so the Turborepo `dev` task includes it). The stand-in mutates on each
 * first-page request unless DEMO_SERVER_MUTATE is set otherwise, so scheduled runs find new rows.
 * An existing .env is never overwritten, and variables already set in the shell win over it.
 */
const root = resolve(import.meta.dirname, '..');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[demo] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) {
  copyFileSync(resolve(root, '.env.example'), envFile);
  console.log('[demo] created .env from .env.example');
}
process.loadEnvFile(envFile);
process.env['DEMO_SERVER_MUTATE'] ??= '1';

run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed');

const webPort = process.env['WEB_PORT'] ?? '3000';
// Next.js takes its port from PORT; `next dev` has no flag in the web package so WEB_PORT is honoured.
process.env['PORT'] ??= webPort;
const baseDomain = process.env['TENANT_BASE_DOMAIN'] ?? 'localhost';
const platformHost = process.env['PLATFORM_HOST'] ?? `admin.${baseDomain}`;
console.log(
  [
    '',
    '[demo] starting the web app, API, worker and demo server. Open:',
    `  http://demo.${baseDomain}:${webPort}            viewer@demo.local / admin@demo.local (password: SEED_TENANT_USER_PASSWORD in .env)`,
    `  http://${platformHost}:${webPort}           ${process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? ''} (password: SEED_PLATFORM_ADMIN_PASSWORD in .env)`,
    `  http://tenant-a.${baseDomain}:${webPort}        admin@tenant-a.local, for the isolation step`,
    `  http://localhost:${process.env['DEMO_SERVER_PORT'] ?? '4500'}/api/movements?page=1   the REST stand-in`,
    '',
    '[demo] the script is docs/DEMO.md. Ctrl+C stops the apps; the containers keep running.',
    '',
  ].join('\n'),
);

// Loose env mode: Turborepo's default strict mode hands a task only the variables turbo.json
// declares, which would drop ports and URLs exported in the shell before `pnpm demo`.
const dev = spawn('pnpm', ['exec', 'turbo', 'run', 'dev', '--env-mode=loose'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: process.env,
});
dev.on('exit', (code) => process.exit(code ?? 0));
