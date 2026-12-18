import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { findDomainNoun } from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fixtures = path.join(root, 'tooling/lint/fixtures');

describe('no-domain-nouns word matching', () => {
  it('flags business nouns in camelCase, PascalCase and snake_case', () => {
    expect(findDomainNoun('salesTotal')).toBe('sales');
    expect(findDomainNoun('InvoiceService')).toBe('invoice');
    expect(findDomainNoun('purchase_order_id')).toBe('purchase order');
    expect(findDomainNoun('VENDOR_TABLE')).toBe('vendor');
  });
  it('does not flag generic words that merely contain a noun', () => {
    expect(findDomainNoun('orderBy')).toBeNull();
    expect(findDomainNoun('productionMode')).toBeNull();
    expect(findDomainNoun('leading')).toBeNull();
    expect(findDomainNoun('tenantId')).toBeNull();
  });
});

describe('ESLint: no-domain-nouns on fixtures', () => {
  it('reports the domain noun fixture and passes the clean one', async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: path.join(root, 'eslint.config.js'),
    });
    const results = await eslint.lintFiles([
      'tooling/lint/fixtures/packages/core/domain-noun.ts',
      'tooling/lint/fixtures/packages/core/clean.ts',
    ]);
    const byFile = Object.fromEntries(results.map((r) => [path.basename(r.filePath), r.messages]));
    expect(byFile['domain-noun.ts']?.some((m) => m.ruleId === 'tessera/no-domain-nouns')).toBe(
      true,
    );
    expect(byFile['clean.ts']?.filter((m) => m.ruleId === 'tessera/no-domain-nouns')).toHaveLength(
      0,
    );
  });
});

describe('ESLint: provider SDK imports outside packages/ai', () => {
  it('reports each provider SDK import in a core package fixture', async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: path.join(root, 'eslint.config.js'),
    });
    const [result] = await eslint.lintFiles([
      'tooling/lint/fixtures/packages/core/imports-provider-sdk.ts',
    ]);
    const restricted = (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports');
    expect(restricted.map((m) => m.line)).toEqual([2, 3]);
    expect(restricted[0]?.message).toMatch(/Only @tessera\/ai may import a model provider SDK/);
  });

  it('allows the imports inside packages/ai', async () => {
    const eslint = new ESLint({
      cwd: root,
      overrideConfigFile: path.join(root, 'eslint.config.js'),
    });
    const [result] = await eslint.lintFiles(['packages/ai/src/providers/anthropic.ts']);
    expect(result?.messages.filter((m) => m.ruleId === 'no-restricted-imports')).toHaveLength(0);
  });
});

describe('dependency-cruiser boundary rules on fixtures', () => {
  it('fires each boundary rule at least once', () => {
    // Invoke the CLI through node to avoid shell wrappers on Windows.
    const bin = process.execPath;
    const cli = path.join(root, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs');
    // depcruise exits non-zero when it finds violations, which is exactly what this test expects.
    let out: string;
    try {
      out = execFileSync(
        bin,
        [cli, '--config', '.dependency-cruiser.cjs', '--output-type', 'json', fixtures],
        {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      out = err.stdout ?? '';
      if (!out) throw new Error(`depcruise produced no report: ${err.stderr ?? ''}`, { cause: e });
    }
    const report = JSON.parse(out) as {
      modules: { source: string; dependencies: { resolved: string }[] }[];
      summary: { violations: { from: string; rule: { name: string } }[] };
    };
    const fired = new Set(report.summary.violations.map((v) => v.rule.name));
    expect(fired).toContain('no-core-to-modules');
    expect(fired).toContain('no-module-to-module');

    // ADR 0011: a hand-written module import in apps/web is refused; the generated index is not.
    const coreToModules = report.summary.violations
      .filter((v) => v.rule.name === 'no-core-to-modules')
      .map((v) => v.from.replace(/\\/g, '/'));
    expect(coreToModules).toContain('tooling/lint/fixtures/apps/web/imports-module.ts');
    expect(coreToModules).not.toContain('tooling/lint/fixtures/apps/web/generated/modules.ts');
    const generated = report.modules.find((m) =>
      m.source.replace(/\\/g, '/').endsWith('apps/web/generated/modules.ts'),
    );
    expect(generated?.dependencies.map((d) => d.resolved.replace(/\\/g, '/'))).toEqual([
      'tooling/lint/fixtures/modules/alpha/index.ts',
    ]);
  });
});
