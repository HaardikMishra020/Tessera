import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { tesseraPlugin } from '@tessera/lint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '.claude/**',
      '**/.turbo/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['**/*.{js,cjs,mjs}'], languageOptions: { globals: { ...globals.node } } },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // The generic core: no business concepts as identifiers (docs/CONSTITUTION.md, section 1).
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}', 'tooling/lint/fixtures/**/*.ts'],
    plugins: { tessera: tesseraPlugin },
    rules: { 'tessera/no-domain-nouns': 'error' },
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
