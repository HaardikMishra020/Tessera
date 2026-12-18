import { describe, expect, it } from 'vitest';
import { asScalar, isRootPath, maxScalar, pathSegments, valueAtPath } from '../src/path';

describe('dot paths', () => {
  it('splits dots, brackets and a leading $', () => {
    expect(pathSegments('data.items')).toEqual(['data', 'items']);
    expect(pathSegments('$.data.items[0].id')).toEqual(['data', 'items', '0', 'id']);
    expect(pathSegments('')).toEqual([]);
    expect(pathSegments('$')).toEqual([]);
    expect(isRootPath(' $ ')).toBe(true);
    expect(isRootPath('a')).toBe(false);
  });

  it('walks objects and arrays and returns undefined for a missing segment', () => {
    const doc = { data: { items: [{ id: 1 }, { id: 2 }], next: null } };
    expect(valueAtPath(doc, 'data.items.1.id')).toBe(2);
    expect(valueAtPath(doc, 'data.items[0]')).toEqual({ id: 1 });
    expect(valueAtPath(doc, 'data.next')).toBeNull();
    expect(valueAtPath(doc, 'data.missing.deeper')).toBeUndefined();
    expect(valueAtPath(doc, 'data.items.x')).toBeUndefined();
    expect(valueAtPath('scalar', 'a')).toBeUndefined();
    expect(valueAtPath(doc, '')).toBe(doc);
  });

  it('keeps only strings and finite numbers as scalars and compares them sensibly', () => {
    expect(asScalar('')).toBeNull();
    expect(asScalar(NaN)).toBeNull();
    expect(asScalar({})).toBeNull();
    expect(asScalar(3)).toBe(3);
    expect(maxScalar(null, 'a')).toBe('a');
    expect(maxScalar(10, 9)).toBe(10);
    expect(maxScalar('2026-12-01T00:00:00Z', '2026-12-09T00:00:00Z')).toBe('2026-12-09T00:00:00Z');
    expect(maxScalar('9', 10)).toBe('9');
  });
});
