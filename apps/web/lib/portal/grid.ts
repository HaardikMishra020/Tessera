/**
 * Layout grid placement (R1.31). A page is a 12-column grid; each widget names its column `x`,
 * row `y`, width `w` and height `h` in cells. The renderer turns those into CSS grid lines; the row
 * height is the stylesheet's `--tessera-row` so the same document renders on any screen.
 */
export interface GridCell {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridPlacement {
  gridColumn: string;
  gridRow: string;
  /** The height in rows, for the phone layout that stacks widgets in one column (Spec 10). */
  '--tessera-cell-rows': string;
}

/** CSS grid lines are 1-based and `span` counts cells, so `{x: 4, w: 8}` is `5 / span 8`. */
export function gridPlacement(cell: GridCell): GridPlacement {
  return {
    gridColumn: `${cell.x + 1} / span ${cell.w}`,
    gridRow: `${cell.y + 1} / span ${cell.h}`,
    '--tessera-cell-rows': String(cell.h),
  };
}

/** Rows the grid needs to hold every widget; at least one so an empty page still has a body. */
export function gridRowCount(cells: readonly GridCell[]): number {
  return cells.reduce((rows, cell) => Math.max(rows, cell.y + cell.h), 1);
}
