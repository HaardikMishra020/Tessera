import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // apps/web imports its own files as `@/...` (its tsconfig `paths`); component tests need the same.
    alias: [
      { find: /^@\/(.*)$/, replacement: fileURLToPath(new URL('./apps/web/$1', import.meta.url)) },
    ],
  },
  // apps/web's tsconfig says `jsx: preserve` for Next.js; tests compile JSX themselves.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['{apps,packages,modules,tooling,scripts}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**', 'e2e/**'],
    passWithNoTests: false,
    environment: 'node',
    // Integration tests start Postgres in Docker through Testcontainers.
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
