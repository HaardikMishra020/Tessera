'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { Widget } from '@tessera/schemas';
import type { FilterValue, WidgetRegistry } from '@tessera/widgets';
import {
  GRID_COLUMNS,
  move,
  moveBy,
  remove,
  resize,
  resizeBy,
  snapDelta,
  type GridMetrics,
  type Placement,
} from '@/lib/admin/builder';
import { gridPlacement, gridRowCount } from '@/lib/portal/grid';
import styles from './builder.module.css';
import { WidgetPreview, type PreviewState } from './widget-preview';

/** Empty rows kept below the lowest widget so there is always room to drag into. */
const SPARE_ROWS = 4;
const MIN_ROWS = 8;
/** Used when the stylesheet cannot be read (tests, or before layout). */
const FALLBACK_ROW_HEIGHT = 72;
const FALLBACK_GAP = 16;

export interface CanvasProps {
  widgets: readonly Widget[];
  registry: WidgetRegistry;
  selected: number | null;
  onSelect: (index: number | null) => void;
  /** Every committed layout change (one per drag, key press or removal) comes through here. */
  onChange: (widgets: Widget[]) => void;
  /** The live preview's page filter values, merged into each widget's query (R4.9). */
  filters?: readonly FilterValue[] | undefined;
  /** Told what each widget's query returned, so the inspector can show refusals and warnings. */
  onPreviewState?: ((index: number, state: PreviewState | null) => void) | undefined;
}

interface Drag {
  index: number;
  mode: 'move' | 'resize';
  pointerId: number;
  startX: number;
  startY: number;
  origin: Placement;
  metrics: GridMetrics;
}

function readMetrics(element: HTMLElement): GridMetrics {
  const style = window.getComputedStyle(element);
  const rowHeight = Number.parseFloat(style.getPropertyValue('--tessera-row'));
  const gap = Number.parseFloat(style.columnGap);
  const padding =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  return {
    width: element.getBoundingClientRect().width - padding,
    rowHeight: Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : FALLBACK_ROW_HEIGHT,
    gap: Number.isFinite(gap) ? gap : FALLBACK_GAP,
  };
}

function typeName(registry: WidgetRegistry, type: string): string {
  return registry.has(type) ? registry.get(type).name : type;
}

/** Arrow key to a one-cell step. */
const STEPS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The 12-column layout grid of the builder (R4.3, R4.4). Each widget sits at its `x`, `y`, `w`,
 * `h`; dragging a widget moves it and dragging its corner handle resizes it, both snapped to whole
 * cells through `snapDelta`. A drag shows the resulting layout live (others pushed down) and
 * commits once on release, so one drag is one undo step. Keyboard: the widget's handle button
 * takes arrow keys to move, shift and arrow keys to resize, Delete to remove and Escape to
 * deselect. Plain pointer events are used rather than a drag-and-drop library: the grid maths is
 * already in the pure helpers, and pointer capture gives mouse, pen and touch in one path.
 */
export function Canvas({
  widgets,
  registry,
  selected,
  onSelect,
  onChange,
  filters,
  onPreviewState,
}: CanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const handleRefs = useRef(new Map<number, HTMLButtonElement>());
  const dragRef = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Widget[] | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);

  const shown = preview ?? widgets;
  const rows = Math.max(MIN_ROWS, gridRowCount(shown) + SPARE_ROWS);

  // A drop that undoes or removes widgets underneath an open drag must not commit stale state.
  useEffect(() => {
    dragRef.current = null;
    setPreview(null);
    setDragging(null);
  }, [widgets]);

  const focusHandle = useCallback((index: number) => {
    handleRefs.current.get(index)?.focus();
  }, []);

  const startDrag = (event: PointerEvent<HTMLElement>, index: number, mode: Drag['mode']) => {
    if (event.button !== 0 || !canvasRef.current) return;
    const widget = widgets[index];
    if (!widget) return;
    event.stopPropagation();
    onSelect(index);
    focusHandle(index);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      index,
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: { x: widget.x, y: widget.y, w: widget.w, h: widget.h },
      metrics: readMetrics(canvasRef.current),
    };
    setDragging(index);
  };

  const continueDrag = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { dx, dy } = snapDelta(
      drag.metrics,
      event.clientX - drag.startX,
      event.clientY - drag.startY,
    );
    const { origin, index } = drag;
    setPreview(
      drag.mode === 'move'
        ? move(widgets, index, { x: origin.x + dx, y: origin.y + dy })
        : resize(widgets, index, { w: origin.w + dx, h: origin.h + dy }),
    );
  };

  const endDrag = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(null);
    const next = preview;
    setPreview(null);
    if (!commit || !next) return;
    const changed = next.some((w, i) => {
      const old = widgets[i];
      return !old || old.x !== w.x || old.y !== w.y || old.w !== w.w || old.h !== w.h;
    });
    if (changed) onChange(next);
  };

  const onHandleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = STEPS[event.key];
    if (step) {
      event.preventDefault();
      const [dx, dy] = step;
      onSelect(index);
      onChange(event.shiftKey ? resizeBy(widgets, index, dx, dy) : moveBy(widgets, index, dx, dy));
      return;
    }
    if (event.key === 'Delete') {
      event.preventDefault();
      onSelect(null);
      onChange(remove(widgets, index));
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onSelect(null);
    }
  };

  return (
    <div
      ref={canvasRef}
      className={styles.canvas}
      data-testid="builder-canvas"
      data-rows={rows}
      style={{
        gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, var(--tessera-row))`,
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onSelect(null);
      }}
    >
      {Array.from({ length: GRID_COLUMNS }, (_, column) => (
        <div
          key={`guide-${column}`}
          className={styles.guide}
          style={{ gridColumn: `${column + 1} / span 1` }}
          aria-hidden="true"
        />
      ))}
      {shown.length === 0 ? (
        <p className={styles.empty}>Add a widget from the palette to start the page.</p>
      ) : null}
      {shown.map((widget, index) => {
        const name = typeName(registry, widget.type);
        const isSelected = selected === index;
        return (
          <div
            key={index}
            className={styles.cell}
            style={gridPlacement(widget)}
            data-testid={`builder-widget-${index}`}
            data-widget-type={widget.type}
            data-selected={isSelected ? 'true' : 'false'}
            data-dragging={dragging === index ? 'true' : 'false'}
            data-x={widget.x}
            data-y={widget.y}
            data-w={widget.w}
            data-h={widget.h}
            onPointerDown={(event) => startDrag(event, index, 'move')}
            onPointerMove={continueDrag}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
          >
            <div className={styles.cellBar}>
              <button
                type="button"
                ref={(element) => {
                  if (element) handleRefs.current.set(index, element);
                  else handleRefs.current.delete(index);
                }}
                className={styles.handle}
                data-testid={`builder-widget-${index}-handle`}
                aria-pressed={isSelected}
                aria-label={`${name}, widget ${index + 1}: column ${widget.x + 1}, row ${widget.y + 1}, ${widget.w} by ${widget.h} cells`}
                aria-describedby="builder-canvas-keys"
                onClick={() => onSelect(index)}
                onKeyDown={(event) => onHandleKeyDown(event, index)}
              >
                {name}
              </button>
            </div>
            <div className={styles.cellBody} inert>
              <WidgetPreview
                widget={widget}
                registry={registry}
                filters={filters}
                onState={onPreviewState ? (state) => onPreviewState(index, state) : undefined}
              />
            </div>
            <div
              className={styles.resize}
              data-testid={`builder-widget-${index}-resize`}
              title="Drag to resize"
              aria-hidden="true"
              onPointerDown={(event) => startDrag(event, index, 'resize')}
            />
          </div>
        );
      })}
      <p id="builder-canvas-keys" hidden>
        Arrow keys move the widget one cell; shift and arrow keys resize it; Delete removes it;
        Escape clears the selection.
      </p>
    </div>
  );
}
