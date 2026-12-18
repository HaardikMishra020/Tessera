import { describe, expect, it } from 'vitest';
import { loadModules, moduleNamesFromEnv, type ModuleManifest } from '../src';

const manifest = (key: string): ModuleManifest => ({
  key,
  name: key,
  version: '0.1.0',
  connectors: [{ key: 'rest_api' }],
});

describe('module loader (ADR 0009)', () => {
  it('parses the environment list', () => {
    expect(moduleNamesFromEnv(' @tessera/platform-bi, @tessera/connector-rest ,')).toEqual([
      '@tessera/platform-bi',
      '@tessera/connector-rest',
    ]);
    expect(moduleNamesFromEnv(undefined)).toEqual([]);
  });

  it('loads manifests from the named packages through the importer', async () => {
    const importer = async (name: string): Promise<Record<string, unknown>> =>
      name === 'a' ? { manifest: manifest('alpha') } : { default: manifest('beta') };
    const loaded = await loadModules(['a', 'b'], importer);
    expect(loaded.map((m) => [m.packageName, m.manifest.key])).toEqual([
      ['a', 'alpha'],
      ['b', 'beta'],
    ]);
  });

  it('fails loudly on a missing package, a missing manifest, an invalid one or a duplicate key', async () => {
    await expect(
      loadModules(['x'], async () => {
        throw new Error('not found');
      }),
    ).rejects.toThrow(/could not be loaded/);
    await expect(loadModules(['x'], async () => ({}))).rejects.toThrow(/exports no manifest/);
    await expect(
      loadModules(['x'], async () => ({ manifest: { ...manifest('ok'), version: 'v1' } })),
    ).rejects.toThrow();
    await expect(
      loadModules(['x', 'y'], async () => ({ manifest: manifest('same') })),
    ).rejects.toThrow(/two packages/);
  });
});
