import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@tessera/core', () => {
  it('exports its package name', () => {
    expect(PACKAGE_NAME).toBe('@tessera/core');
  });
});
