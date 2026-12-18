/**
 * Pure helpers behind the page builder (Spec 04, R4.3 to R4.5): placement on the 12-column grid
 * (`place`, `move`, `resize`, `resolveOverlaps`, `remove`), pointer-to-cell snapping and the
 * undo history. Framework-free so every rule is table-tested; the React components only call
 * these and render the result.
 *
 * Layout rules: a widget never overflows the 12 columns (R1.31) and never sits above row 0;
 * when two widgets overlap, the one being placed keeps its cell and the others are pushed down,
 * in document order. Nothing is ever pulled up, so a layout only changes where the user acted.
 */
import type { Widget } from '@tessera/schemas';

export const GRID_COLUMNS = 12;
/** The tallest widget `widgetSchema` accepts. */
export const MAX_WIDGET_HEIGHT = 48;
/** R4.5 asks for at least 50 undo steps; a page document is small, so keep twice that. */
export const HISTORY_LIMIT = 100;
/** Size for a widget type that declares no `defaultSize`. */
export const FALLBACK_SIZE: Readonly<Size> = { w: 6, h: 4 };

export interface Placement {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Size = Pick<Placement, 'w' | 'h'>;
export type Position = Pick<Placement, 'x' | 'y'>;

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Clamps a placement into the grid: width 1 to 12, height 1 to 48, no overflow to the right. */
export function clampPlacement(p: Placement): Placement {
  const w = clampInt(p.w, 1, GRID_COLUMNS);
  const h = clampInt(p.h, 1, MAX_WIDGET_HEIGHT);
  return { x: clampInt(p.x, 0, GRID_COLUMNS - w), y: Math.max(0, Math.round(p.y)), w, h };
}

/** Whether two placements share at least one grid cell. */
export function overlaps(a: Placement, b: Placement): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The top-most, then left-most, cell where a widget of `size` fits without overlapping any. */
export function firstFreeSpot(widgets: readonly Placement[], size: Size): Position {
  const { w, h } = clampPlacement({ x: 0, y: 0, ...size });
  const bottom = widgets.reduce((rows, p) => Math.max(rows, p.y + p.h), 0);
  for (let y = 0; y <= bottom; y += 1) {
    for (let x = 0; x + w <= GRID_COLUMNS; x += 1) {
      const candidate = { x, y, w, h };
      if (!widgets.some((p) => overlaps(p, candidate))) return { x, y };
    }
  }
  return { x: 0, y: bottom };
}

/**
 * Settles overlaps by pushing widgets down. The widget at `priority` (the one the user just
 * placed, moved or resized) keeps its cell; the rest are settled in document order, each moved
 * down below whatever already-settled widget it collides with. Array order never changes.
 */
export function resolveOverlaps<T extends Placement>(
  widgets: readonly T[],
  priority?: number,
): T[] {
  const order = widgets.map((_, i) => i);
  if (priority !== undefined && priority >= 0 && priority < widgets.length) {
    order.splice(priority, 1);
    order.unshift(priority);
  }
  const result = [...widgets];
  const settled: Placement[] = [];
  for (const i of order) {
    const widget = result[i] as T;
    let y = widget.y;
    for (;;) {
      const candidate = { x: widget.x, y, w: widget.w, h: widget.h };
      const hits = settled.filter((p) => overlaps(p, candidate));
      if (hits.length === 0) break;
      y = Math.max(...hits.map((p) => p.y + p.h));
    }
    const next = y === widget.y ? widget : { ...widget, y };
    result[i] = next;
    settled.push(next);
  }
  return result;
}

function replaceAt(widgets: readonly Widget[], index: number, placement: Placement): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  const next = [...widgets];
  next[index] = { ...current, ...clampPlacement(placement) };
  return resolveOverlaps(next, index);
}

/** Adds a widget of `type` at the first free spot with its default size; it goes last. */
export function place(
  widgets: readonly Widget[],
  type: string,
  size: Size = FALLBACK_SIZE,
): Widget[] {
  const clamped = clampPlacement({ x: 0, y: 0, ...size });
  const spot = firstFreeSpot(widgets, clamped);
  return [...widgets, { type, ...clamped, ...spot, options: {} }];
}

/** Moves widget `index` to a cell, clamped into the grid; widgets it lands on are pushed down. */
export function move(widgets: readonly Widget[], index: number, to: Position): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  return replaceAt(widgets, index, { ...current, ...to });
}

/** Resizes widget `index`, clamped so it never overflows the 12 columns; others are pushed down. */
export function resize(widgets: readonly Widget[], index: number, to: Size): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  const w = clampInt(to.w, 1, GRID_COLUMNS - current.x);
  return replaceAt(widgets, index, { ...current, w, h: to.h });
}

/** Moves widget `index` by whole cells (keyboard arrows). */
export function moveBy(
  widgets: readonly Widget[],
  index: number,
  dx: number,
  dy: number,
): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  return move(widgets, index, { x: current.x + dx, y: current.y + dy });
}

/** Resizes widget `index` by whole cells (shift and arrows). */
export function resizeBy(
  widgets: readonly Widget[],
  index: number,
  dw: number,
  dh: number,
): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  return resize(widgets, index, { w: current.w + dw, h: current.h + dh });
}

/** Removes widget `index`; the others keep their cells. */
export function remove(widgets: readonly Widget[], index: number): Widget[] {
  return widgets.filter((_, i) => i !== index);
}

/** Replaces widget `index` with `patch` applied (title, query, options; T4.3's inspector). */
export function updateWidget(
  widgets: readonly Widget[],
  index: number,
  patch: Partial<Widget>,
): Widget[] {
  const current = widgets[index];
  if (!current) return [...widgets];
  const next = [...widgets];
  next[index] = { ...current, ...patch };
  return resolveOverlaps(next, index);
}

/** The geometry a pointer drag is measured against: the canvas width and the row height. */
export interface GridMetrics {
  width: number;
  rowHeight: number;
  gap: number;
}

/** Whole cells a pointer travelled: columns and rows, rounded to the nearest cell (snapping). */
export function snapDelta(
  metrics: GridMetrics,
  dxPixels: number,
  dyPixels: number,
): { dx: number; dy: number } {
  const columnWidth = (metrics.width - metrics.gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const columnStep = columnWidth + metrics.gap;
  const rowStep = metrics.rowHeight + metrics.gap;
  const dx = columnStep > 0 ? Math.round(dxPixels / columnStep) : 0;
  const dy = rowStep > 0 ? Math.round(dyPixels / rowStep) : 0;
  // Normalise -0 so callers can compare with ===.
  return { dx: dx === 0 ? 0 : dx, dy: dy === 0 ? 0 : dy };
}

/** Undo history (R4.5): the present value with the steps before and after it. */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
}

export type HistoryAction<T> =
  { type: 'commit'; next: T } | { type: 'undo' } | { type: 'redo' } | { type: 'reset'; present: T };

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/**
 * The history reducer: `commit` records a new present (dropping the redo branch and the oldest
 * step past `limit`), `undo` and `redo` walk the steps, `reset` starts over from a value (a load
 * or a save). Committing the same reference is a no-op so idle handlers add no steps.
 */
export function historyReducer<T>(
  state: History<T>,
  action: HistoryAction<T>,
  limit: number = HISTORY_LIMIT,
): History<T> {
  switch (action.type) {
    case 'commit': {
      if (action.next === state.present) return state;
      const past = [...state.past, state.present];
      return {
        past: past.slice(Math.max(0, past.length - limit)),
        present: action.next,
        future: [],
      };
    }
    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (state.past.length === 0) return state;
      return {
        past: state.past.slice(0, -1),
        present: previous as T,
        future: [state.present, ...state.future],
      };
    }
    case 'redo': {
      const [next, ...rest] = state.future;
      if (state.future.length === 0) return state;
      return { past: [...state.past, state.present], present: next as T, future: rest };
    }
    case 'reset':
      return createHistory(action.present);
  }
}

export function canUndo(state: History<unknown>): boolean {
  return state.past.length > 0;
}

export function canRedo(state: History<unknown>): boolean {
  return state.future.length > 0;
}
