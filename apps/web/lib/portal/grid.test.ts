import { describe, expect, it } from 'vitest';
import { gridPlacement, gridRowCount } from './grid';

describe('gridPlacement', () => {
  it('maps zero-based cells to one-based CSS grid lines with spans', () => {
    expect(gridPlacement({ x: 0, y: 0, w: 4, h: 2 })).toEqual({
      gridColumn: '1 / span 4',
      gridRow: '1 / span 2',
      '--tessera-cell-rows': '2',
    });
    expect(gridPlacement({ x: 4, y: 2, w: 8, h: 6 })).toEqual({
      gridColumn: '5 / span 8',
      gridRow: '3 / span 6',
      '--tessera-cell-rows': '6',
    });
  });
});

describe('gridRowCount', () => {
  it('is the furthest bottom edge, and one for an empty page', () => {
    expect(gridRowCount([])).toBe(1);
    expect(
      gridRowCount([
        { x: 0, y: 0, w: 4, h: 2 },
        { x: 0, y: 4, w: 12, h: 6 },
        { x: 4, y: 0, w: 8, h: 4 },
      ]),
    ).toBe(10);
  });
});
