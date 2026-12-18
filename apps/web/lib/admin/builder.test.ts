import type { Widget } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import {
  FALLBACK_SIZE,
  HISTORY_LIMIT,
  canRedo,
  canUndo,
  clampPlacement,
  createHistory,
  firstFreeSpot,
  historyReducer,
  move,
  moveBy,
  overlaps,
  place,
  remove,
  resize,
  resizeBy,
  resolveOverlaps,
  snapDelta,
  updateWidget,
  type History,
  type Placement,
} from './builder';

function w(x: number, y: number, width: number, h: number, type = 'kpi_card'): Widget {
  return { type, x, y, w: width, h, options: {} };
}

function cells(widgets: readonly Placement[]): [number, number, number, number][] {
  return widgets.map((p) => [p.x, p.y, p.w, p.h]);
}

describe('clampPlacement', () => {
  it.each([
    ['inside the grid', { x: 2, y: 3, w: 4, h: 2 }, { x: 2, y: 3, w: 4, h: 2 }],
    ['overflowing right', { x: 10, y: 0, w: 4, h: 2 }, { x: 8, y: 0, w: 4, h: 2 }],
    ['left of the grid', { x: -3, y: 0, w: 4, h: 2 }, { x: 0, y: 0, w: 4, h: 2 }],
    ['above the grid', { x: 0, y: -2, w: 4, h: 2 }, { x: 0, y: 0, w: 4, h: 2 }],
    ['too wide', { x: 3, y: 0, w: 20, h: 2 }, { x: 0, y: 0, w: 12, h: 2 }],
    ['too narrow and short', { x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0, w: 1, h: 1 }],
    ['too tall', { x: 0, y: 0, w: 2, h: 99 }, { x: 0, y: 0, w: 2, h: 48 }],
    ['fractional', { x: 1.4, y: 2.6, w: 3.5, h: 1.2 }, { x: 1, y: 3, w: 4, h: 1 }],
  ])('%s', (_name, input, expected) => {
    expect(clampPlacement(input)).toEqual(expected);
  });
});

describe('overlaps', () => {
  it.each([
    ['same cell', w(0, 0, 2, 2), w(0, 0, 2, 2), true],
    ['side by side', w(0, 0, 2, 2), w(2, 0, 2, 2), false],
    ['stacked', w(0, 0, 2, 2), w(0, 2, 2, 2), false],
    ['corner overlap', w(0, 0, 3, 3), w(2, 2, 3, 3), true],
    ['contained', w(0, 0, 12, 6), w(4, 2, 2, 1), true],
  ])('%s', (_name, a, b, expected) => {
    expect(overlaps(a, b)).toBe(expected);
    expect(overlaps(b, a)).toBe(expected);
  });
});

describe('firstFreeSpot', () => {
  it.each([
    ['empty grid', [], { w: 4, h: 2 }, { x: 0, y: 0 }],
    ['next to a widget', [w(0, 0, 4, 2)], { w: 4, h: 2 }, { x: 4, y: 0 }],
    ['row full', [w(0, 0, 6, 2), w(6, 0, 6, 2)], { w: 4, h: 2 }, { x: 0, y: 2 }],
    ['gap too narrow', [w(0, 0, 5, 2), w(8, 0, 4, 2)], { w: 4, h: 2 }, { x: 0, y: 2 }],
    ['gap wide enough', [w(0, 0, 4, 2), w(8, 0, 4, 2)], { w: 4, h: 2 }, { x: 4, y: 0 }],
    ['full width', [w(0, 0, 3, 1)], { w: 12, h: 1 }, { x: 0, y: 1 }],
    ['hole lower down', [w(0, 0, 12, 1), w(0, 1, 6, 1)], { w: 6, h: 1 }, { x: 6, y: 1 }],
  ])('%s', (_name, widgets, size, expected) => {
    expect(firstFreeSpot(widgets, size)).toEqual(expected);
  });
});

describe('resolveOverlaps', () => {
  it.each<[string, Widget[], number | undefined, [number, number, number, number][]]>([
    [
      'no overlap is unchanged',
      [w(0, 0, 6, 2), w(6, 0, 6, 2)],
      undefined,
      [
        [0, 0, 6, 2],
        [6, 0, 6, 2],
      ],
    ],
    [
      'later widget pushed below',
      [w(0, 0, 6, 2), w(3, 1, 6, 2)],
      undefined,
      [
        [0, 0, 6, 2],
        [3, 2, 6, 2],
      ],
    ],
    [
      'priority keeps its cell',
      [w(0, 0, 6, 2), w(3, 1, 6, 2)],
      1,
      [
        [0, 3, 6, 2],
        [3, 1, 6, 2],
      ],
    ],
    [
      'chain pushes cascade',
      [w(0, 0, 12, 2), w(0, 0, 6, 2), w(0, 2, 6, 2)],
      undefined,
      [
        [0, 0, 12, 2],
        [0, 2, 6, 2],
        [0, 4, 6, 2],
      ],
    ],
    [
      'pushed past a second blocker',
      [w(0, 0, 4, 2), w(0, 3, 4, 2), w(0, 1, 4, 2)],
      undefined,
      [
        [0, 0, 4, 2],
        [0, 3, 4, 2],
        [0, 5, 4, 2],
      ],
    ],
    ['never pulls up', [w(0, 5, 6, 2)], undefined, [[0, 5, 6, 2]]],
  ])('%s', (_name, widgets, priority, expected) => {
    expect(cells(resolveOverlaps(widgets, priority))).toEqual(expected);
  });

  it('keeps the array order and untouched references', () => {
    const a = w(0, 0, 6, 2);
    const b = w(6, 0, 6, 2);
    const result = resolveOverlaps([a, b]);
    expect(result[0]).toBe(a);
    expect(result[1]).toBe(b);
  });
});

describe('place', () => {
  it.each<
    [string, Widget[], { w: number; h: number } | undefined, [number, number, number, number]]
  >([
    ['empty page, fallback size', [], undefined, [0, 0, FALLBACK_SIZE.w, FALLBACK_SIZE.h]],
    ['beside an existing widget', [w(0, 0, 3, 2)], { w: 3, h: 2 }, [3, 0, 3, 2]],
    ['below a full row', [w(0, 0, 12, 2)], { w: 4, h: 3 }, [0, 2, 4, 3]],
    ['oversized default clamped', [], { w: 20, h: 60 }, [0, 0, 12, 48]],
  ])('%s', (_name, widgets, size, expected) => {
    const result = place(widgets, 'table', size);
    expect(result).toHaveLength(widgets.length + 1);
    const added = result[result.length - 1] as Widget;
    expect(added.type).toBe('table');
    expect(added.options).toEqual({});
    expect([added.x, added.y, added.w, added.h]).toEqual(expected);
  });
});

describe('move', () => {
  it.each<[string, Widget[], number, { x: number; y: number }, [number, number, number, number][]]>(
    [
      ['free cell', [w(0, 0, 4, 2)], 0, { x: 5, y: 3 }, [[5, 3, 4, 2]]],
      ['clamped at the right edge', [w(0, 0, 4, 2)], 0, { x: 11, y: 0 }, [[8, 0, 4, 2]]],
      ['clamped at the top and left', [w(4, 4, 4, 2)], 0, { x: -2, y: -1 }, [[0, 0, 4, 2]]],
      [
        'onto another pushes it down',
        [w(0, 0, 6, 2), w(6, 0, 6, 2)],
        1,
        { x: 0, y: 0 },
        [
          [0, 2, 6, 2],
          [0, 0, 6, 2],
        ],
      ],
      ['unknown index is unchanged', [w(0, 0, 4, 2)], 3, { x: 5, y: 5 }, [[0, 0, 4, 2]]],
    ],
  )('%s', (_name, widgets, index, to, expected) => {
    expect(cells(move(widgets, index, to))).toEqual(expected);
  });

  it('does not mutate its input', () => {
    const widgets = [w(0, 0, 4, 2)];
    move(widgets, 0, { x: 2, y: 2 });
    expect(cells(widgets)).toEqual([[0, 0, 4, 2]]);
  });
});

describe('resize', () => {
  it.each<[string, Widget[], number, { w: number; h: number }, [number, number, number, number][]]>(
    [
      ['grow', [w(0, 0, 4, 2)], 0, { w: 6, h: 3 }, [[0, 0, 6, 3]]],
      ['never overflows 12 columns', [w(8, 0, 2, 2)], 0, { w: 8, h: 2 }, [[8, 0, 4, 2]]],
      ['at least one cell', [w(0, 0, 4, 2)], 0, { w: 0, h: -1 }, [[0, 0, 1, 1]]],
      [
        'taller pushes the widget below',
        [w(0, 0, 6, 2), w(0, 2, 6, 2)],
        0,
        { w: 6, h: 4 },
        [
          [0, 0, 6, 4],
          [0, 4, 6, 2],
        ],
      ],
      [
        'wider pushes the neighbour down',
        [w(0, 0, 6, 2), w(6, 0, 6, 2)],
        0,
        { w: 8, h: 2 },
        [
          [0, 0, 8, 2],
          [6, 2, 6, 2],
        ],
      ],
    ],
  )('%s', (_name, widgets, index, to, expected) => {
    expect(cells(resize(widgets, index, to))).toEqual(expected);
  });
});

describe('moveBy and resizeBy (keyboard)', () => {
  it.each<[string, (ws: Widget[]) => Widget[], [number, number, number, number]]>([
    ['right', (ws) => moveBy(ws, 0, 1, 0), [3, 2, 4, 2]],
    ['left', (ws) => moveBy(ws, 0, -1, 0), [1, 2, 4, 2]],
    ['up', (ws) => moveBy(ws, 0, 0, -1), [2, 1, 4, 2]],
    ['down', (ws) => moveBy(ws, 0, 0, 1), [2, 3, 4, 2]],
    ['wider', (ws) => resizeBy(ws, 0, 1, 0), [2, 2, 5, 2]],
    ['narrower', (ws) => resizeBy(ws, 0, -1, 0), [2, 2, 3, 2]],
    ['taller', (ws) => resizeBy(ws, 0, 0, 1), [2, 2, 4, 3]],
    ['shorter', (ws) => resizeBy(ws, 0, 0, -1), [2, 2, 4, 1]],
  ])('%s', (_name, act, expected) => {
    expect(cells(act([w(2, 2, 4, 2)]))).toEqual([expected]);
  });

  it('stops at the grid edges', () => {
    expect(cells(moveBy([w(8, 0, 4, 2)], 0, 1, 0))).toEqual([[8, 0, 4, 2]]);
    expect(cells(moveBy([w(0, 0, 4, 2)], 0, 0, -1))).toEqual([[0, 0, 4, 2]]);
    expect(cells(resizeBy([w(0, 0, 12, 2)], 0, 1, 0))).toEqual([[0, 0, 12, 2]]);
    expect(cells(resizeBy([w(0, 0, 1, 1)], 0, -1, -1))).toEqual([[0, 0, 1, 1]]);
  });
});

describe('remove and updateWidget', () => {
  it('removes one widget and leaves the others in place', () => {
    const widgets = [w(0, 0, 4, 2, 'a'), w(4, 0, 4, 2, 'b'), w(8, 0, 4, 2, 'c')];
    expect(remove(widgets, 1).map((x) => x.type)).toEqual(['a', 'c']);
    expect(cells(remove(widgets, 1))).toEqual([
      [0, 0, 4, 2],
      [8, 0, 4, 2],
    ]);
    expect(remove(widgets, 9)).toHaveLength(3);
  });

  it('patches options and keeps the placement', () => {
    const result = updateWidget([w(0, 0, 4, 2)], 0, { options: { title: 'Total' } });
    expect(result[0]?.options).toEqual({ title: 'Total' });
    expect(cells(result)).toEqual([[0, 0, 4, 2]]);
  });
});

describe('snapDelta', () => {
  // 12 columns of 70px with 16px gaps: 1016px wide, so one column step is 86px; one row step 88px.
  const metrics = { width: 70 * 12 + 16 * 11, rowHeight: 72, gap: 16 };
  it.each([
    ['no movement', 0, 0, { dx: 0, dy: 0 }],
    ['less than half a cell', 40, 40, { dx: 0, dy: 0 }],
    ['just over half a cell', 44, 45, { dx: 1, dy: 1 }],
    ['three columns right', 258, 0, { dx: 3, dy: 0 }],
    ['two rows up and one column left', -86, -176, { dx: -1, dy: -2 }],
  ])('%s', (_name, dx, dy, expected) => {
    expect(snapDelta(metrics, dx, dy)).toEqual(expected);
  });

  it('is zero when the canvas has no size', () => {
    expect(snapDelta({ width: 0, rowHeight: 0, gap: 0 }, 100, 100)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('historyReducer', () => {
  const start = createHistory('a');

  it('commits, undoes and redoes', () => {
    let h: History<string> = start;
    h = historyReducer(h, { type: 'commit', next: 'b' });
    h = historyReducer(h, { type: 'commit', next: 'c' });
    expect(h).toEqual({ past: ['a', 'b'], present: 'c', future: [] });
    h = historyReducer(h, { type: 'undo' });
    expect(h).toEqual({ past: ['a'], present: 'b', future: ['c'] });
    h = historyReducer(h, { type: 'undo' });
    expect(h).toEqual({ past: [], present: 'a', future: ['b', 'c'] });
    expect(canUndo(h)).toBe(false);
    expect(canRedo(h)).toBe(true);
    h = historyReducer(h, { type: 'redo' });
    expect(h).toEqual({ past: ['a'], present: 'b', future: ['c'] });
  });

  it('drops the redo branch on a new commit', () => {
    let h = historyReducer(start, { type: 'commit', next: 'b' });
    h = historyReducer(h, { type: 'undo' });
    h = historyReducer(h, { type: 'commit', next: 'x' });
    expect(h).toEqual({ past: ['a'], present: 'x', future: [] });
  });

  it.each([
    ['undo with nothing to undo', { type: 'undo' } as const],
    ['redo with nothing to redo', { type: 'redo' } as const],
    ['commit of the same value', { type: 'commit', next: 'a' } as const],
  ])('%s is a no-op', (_name, action) => {
    expect(historyReducer(start, action)).toBe(start);
  });

  it('reset starts a new history', () => {
    const h = historyReducer(historyReducer(start, { type: 'commit', next: 'b' }), {
      type: 'reset',
      present: 'z',
    });
    expect(h).toEqual({ past: [], present: 'z', future: [] });
  });

  it(`keeps at least 50 steps (limit ${HISTORY_LIMIT}) and drops the oldest past the limit`, () => {
    let h = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 10; i += 1)
      h = historyReducer(h, { type: 'commit', next: i });
    expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(50);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(10);
    for (let i = 0; i < 50; i += 1) h = historyReducer(h, { type: 'undo' });
    expect(h.present).toBe(HISTORY_LIMIT + 10 - 50);
  });

  it('honours a custom limit', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 5; i += 1) h = historyReducer(h, { type: 'commit', next: i }, 3);
    expect(h.past).toEqual([2, 3, 4]);
  });
});
