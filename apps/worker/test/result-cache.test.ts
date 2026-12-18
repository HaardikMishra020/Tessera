import { semanticCacheKeys } from '@tessera/semantic';
import { describe, expect, it } from 'vitest';
import { bumpRecordVersions } from '../src/processors/result-cache';

describe('bumpRecordVersions (R1.29)', () => {
  it('increments the shared version key of each written entity type, once', async () => {
    const seen: string[] = [];
    const counter = { incr: async (key: string) => seen.push(key) };
    await bumpRecordVersions(counter, 'tenant-1', ['type-a', 'type-b']);
    expect(seen).toEqual([
      semanticCacheKeys.version('tenant-1', 'type-a'),
      semanticCacheKeys.version('tenant-1', 'type-b'),
    ]);
    await bumpRecordVersions(counter, 'tenant-1', []);
    expect(seen).toHaveLength(2);
  });
});
