import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Writes the generated module index and brings the local database to the seeded state the e2e
 * tests expect (R1.3). Needs Docker.
 * Idempotent: migrate applies nothing new, seed resets the seeded accounts. docker-compose.yml
 * pins the project name `tessera`, so a second checkout reuses the same containers instead of
 * recreating them. `pnpm gate:01` runs the same steps after `docker compose down -v` for a fresh
 * environment.
 */
export default function globalSetup(): void {
  const root = resolve(import.meta.dirname, '..');
  if (!existsSync(resolve(root, '.env')))
    copyFileSync(resolve(root, '.env.example'), resolve(root, '.env'));
  const run = (cmd: string): void => {
    execSync(cmd, { cwd: root, stdio: 'inherit' });
  };
  // The web app's module index (ADR 0011); `next dev` started by the webServer does not write it.
  run('pnpm modules:gen');
  run('docker compose up -d --wait postgres redis minio');
  run('pnpm db:migrate');
  run('pnpm db:seed');
}
