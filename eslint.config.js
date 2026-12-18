import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { tesseraPlugin } from '@tessera/lint';

/** Model provider SDKs: importable from packages/ai only. */
const PROVIDER_SDKS = ['@anthropic-ai/sdk', 'groq-sdk'];
const PROVIDER_SDK_MESSAGE =
  'Only @tessera/ai may import a model provider SDK; depend on AiGateway from @tessera/core.';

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
    // Only @tessera/ai may reach a model provider (Spec 03 R3.1, ADR 0010). Everything else depends
    // on the AiGateway interface from @tessera/core.
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    ignores: ['packages/ai/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: PROVIDER_SDKS.map((name) => ({ name, message: PROVIDER_SDK_MESSAGE })),
          patterns: [
            { group: PROVIDER_SDKS.map((name) => `${name}/*`), message: PROVIDER_SDK_MESSAGE },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
