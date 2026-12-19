import { describe, expect, it } from 'vitest';
import { orderByReferences } from '../src/config-import/import-order';

describe('orderByReferences (Spec 09, R9.21)', () => {
  it('keeps the given order when nothing refers to anything in the group', () => {
    const result = orderByReferences([
      { key: 'a', references: ['outside'] },
      { key: 'b', references: [] },
      { key: 'c', references: [] },
    ]);
    expect(result).toEqual({ ok: true, order: [0, 1, 2] });
  });

  it('puts each document after the ones it refers to, even those listed later', () => {
    const result = orderByReferences([
      { key: 'top', references: ['middle', 'side'] },
      { key: 'side', references: [] },
      { key: 'middle', references: ['bottom'] },
      { key: 'bottom', references: [] },
    ]);
    expect(result).toEqual({ ok: true, order: [3, 2, 1, 0] });
  });

  it('ignores a reference to itself', () => {
    expect(orderByReferences([{ key: 'a', references: ['a'] }])).toEqual({ ok: true, order: [0] });
  });

  it('reports a cycle with the positions on it', () => {
    const result = orderByReferences([
      { key: 'free', references: [] },
      { key: 'a', references: ['b'] },
      { key: 'b', references: ['c'] },
      { key: 'c', references: ['a'] },
    ]);
    expect(result).toEqual({ ok: false, cycle: [1, 2, 3] });
  });
});
