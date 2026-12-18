import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,modules,tooling}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**', 'e2e/**'],
    passWithNoTests: false,
    environment: 'node',
    // Integration tests start Postgres in Docker through Testcontainers.
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
