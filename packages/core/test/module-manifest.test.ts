import { describe, expect, it } from 'vitest';
import {
  InvariantError,
  assertValidModuleManifest,
  manifestPermissions,
  validateModuleManifest,
  type ModuleManifest,
} from '../src/index';

const valid: ModuleManifest = {
  key: 'example_module',
  name: 'Example module',
  version: '1.0.0',
  widgetTypes: [{ key: 'alpha' }, { key: 'beta' }],
  pages: [{ key: 'overview' }],
  permissions: [{ key: 'example.view', description: 'See the example' }],
};

describe('ModuleManifest', () => {
  it('accepts a well-formed manifest', () => {
    expect(validateModuleManifest(valid)).toEqual([]);
    expect(() => assertValidModuleManifest(valid)).not.toThrow();
  });

  it('reports bad keys, versions and duplicate contribution keys', () => {
    const issues = validateModuleManifest({
      ...valid,
      key: 'Example-Module',
      version: 'v1',
      widgetTypes: [{ key: 'alpha' }, { key: 'alpha' }],
    });
    expect(issues.map((i) => i.path)).toEqual(['key', 'version', 'widgetTypes[1].key']);
    expect(() => assertValidModuleManifest({ ...valid, name: ' ' })).toThrow(InvariantError);
  });

  it('stamps the module key as owner on its permissions', () => {
    expect(manifestPermissions(valid)).toEqual([
      { key: 'example.view', description: 'See the example', owner: 'example_module' },
    ]);
    expect(manifestPermissions({ key: 'm', name: 'M', version: '0.1.0' })).toEqual([]);
  });
});
