'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from 'react';
import type { Page, Widget } from '@tessera/schemas';
import type { WidgetTypeDefinition } from '@tessera/widgets';
import {
  FALLBACK_SIZE,
  canRedo,
  canUndo,
  createHistory,
  historyReducer,
  place,
  remove,
  updateWidget,
  type History,
  type HistoryAction,
} from '@/lib/admin/builder';
import { useHiddenWidgetTypes } from '@/components/portal/widget-availability';
import { portalWidgetRegistry } from '@/components/portal/widget-registry';
import { availableWidgetTypes } from '@/lib/portal/widget-types';
import styles from './builder.module.css';
import { Canvas } from './canvas';
import { Palette } from './palette';

export const LEAVE_MESSAGE = 'This page has unsaved changes. Leave the builder and lose them?';

/**
 * What the inspector column receives for the selected widget (R4.4). T4.3 mounts its inspector
 * (title, query builder, options form, remove) through the `inspector` prop or by replacing
 * {@link InspectorSlot} as the default; every change goes through these callbacks so it lands in
 * the undo history.
 */
export interface InspectorProps {
  document: Page;
  selectedIndex: number;
  widget: Widget;
  /** The registry definition, or null when the widget names an unregistered type. */
  definition: WidgetTypeDefinition | null;
  /** Patches the selected widget (query, options, placement); one undo step per call. */
  onChangeWidget: (patch: Partial<Widget>) => void;
  /** Replaces the whole document (page settings, filters); one undo step per call. */
  onChangeDocument: (next: Page) => void;
  onRemove: () => void;
}

export interface BuilderProps {
  /** The draft document, already validated by `pageSchema`, or a blank page for a new one. */
  initialDocument: Page;
  /** The draft version the document came from; null for a page that has never been saved. */
  draftVersion: number | null;
  /** The inspector for the selected widget; defaults to the read-only {@link InspectorSlot}. */
  inspector?: ComponentType<InspectorProps> | undefined;
}

/**
 * The inspector placeholder until T4.3: shows where the selected widget sits and offers remove.
 * T4.3 replaces it with `inspector.tsx` (query builder, options form, title).
 */
export function InspectorSlot({ selectedIndex, widget, definition, onRemove }: InspectorProps) {
  return (
    <div data-testid="builder-inspector-placeholder">
      <h2>{definition?.name ?? widget.type}</h2>
      <dl className={styles.dl}>
        <dt>Widget</dt>
        <dd>{selectedIndex + 1}</dd>
        <dt>Column</dt>
        <dd>{widget.x + 1}</dd>
        <dt>Row</dt>
        <dd>{widget.y + 1}</dd>
        <dt>Size</dt>
        <dd>
          {widget.w} by {widget.h} cells
        </dd>
      </dl>
      <button
        type="button"
        className={styles.toolButton}
        data-testid="builder-remove"
        onClick={onRemove}
      >
        Remove widget
      </button>
    </div>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/**
 * Warns before the user leaves with unsaved changes (R4.5): the browser's own prompt on reload,
 * close or an address-bar navigation, and a confirmation before any in-app link is followed.
 */
function useLeaveWarning(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers show the prompt only when returnValue is set.
      event.returnValue = '';
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank') return;
      const url = new URL(anchor.href, window.location.href);
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }
      if (!window.confirm(LEAVE_MESSAGE)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    // Capture phase on the document runs before Next.js's link handler on the React root.
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);
}

function reducer(state: History<Page>, action: HistoryAction<Page>): History<Page> {
  return historyReducer(state, action);
}

/**
 * The page builder (Spec 04, R4.1 to R4.5): palette, 12-column canvas and an inspector slot over
 * one page document held in an undo history. Every edit is a new document committed to the
 * history; the canvas, the JSON view and (from T4.3) saving all read the present document.
 */
export function Builder({ initialDocument, draftVersion, inspector }: BuilderProps) {
  const registry = portalWidgetRegistry();
  const hidden = useHiddenWidgetTypes();
  const types = useMemo(() => availableWidgetTypes(registry.list(), hidden), [registry, hidden]);
  const [history, dispatch] = useReducer(reducer, initialDocument, createHistory);
  const [selected, setSelected] = useState<number | null>(null);
  // T4.3 sets this after a successful save; the draft last written decides "unsaved".
  const [savedDocument] = useState<Page>(initialDocument);

  const draft = history.present;
  const dirty = draft !== savedDocument;
  const selectedIndex = selected !== null && selected < draft.widgets.length ? selected : null;
  const selectedWidget = selectedIndex !== null ? draft.widgets[selectedIndex] : undefined;
  useLeaveWarning(dirty);

  const commit = useCallback((next: Page) => dispatch({ type: 'commit', next }), []);
  const commitWidgets = useCallback(
    (widgets: Widget[]) => commit({ ...draft, widgets }),
    [commit, draft],
  );

  const addWidget = (type: WidgetTypeDefinition) => {
    commitWidgets(place(draft.widgets, type.key, type.defaultSize ?? FALLBACK_SIZE));
    setSelected(draft.widgets.length);
  };
  const removeSelected = () => {
    if (selectedIndex === null) return;
    commitWidgets(remove(draft.widgets, selectedIndex));
    setSelected(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target) || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      dispatch({ type: 'undo' });
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      dispatch({ type: 'redo' });
    }
  };

  const Inspector = inspector ?? InspectorSlot;

  return (
    <div className={styles.builder} data-testid="builder" onKeyDown={onKeyDown}>
      <div className={styles.toolbar}>
        <h1>Build page {draft.title ? `${draft.title} (${draft.key})` : draft.key}</h1>
        <span
          className={styles.dirty}
          data-testid="builder-dirty"
          data-dirty={dirty ? 'true' : 'false'}
          role="status"
        >
          {dirty
            ? 'Unsaved changes'
            : draftVersion === null
              ? 'New page, not saved yet'
              : `Draft version ${draftVersion}`}
        </span>
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-undo"
          disabled={!canUndo(history)}
          onClick={() => dispatch({ type: 'undo' })}
          aria-keyshortcuts="Control+Z"
        >
          Undo
        </button>
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-redo"
          disabled={!canRedo(history)}
          onClick={() => dispatch({ type: 'redo' })}
          aria-keyshortcuts="Control+Shift+Z Control+Y"
        >
          Redo
        </button>
        {draftVersion !== null ? (
          <Link href={`/admin/pages/${encodeURIComponent(draft.key)}`}>Page details</Link>
        ) : (
          <Link href="/admin/pages">All pages</Link>
        )}
      </div>
      <Palette types={types} onAdd={addWidget} />
      <Canvas
        widgets={draft.widgets}
        registry={registry}
        selected={selectedIndex}
        onSelect={setSelected}
        onChange={commitWidgets}
      />
      <aside className={styles.panel} aria-label="Inspector" data-testid="builder-inspector">
        {selectedIndex !== null && selectedWidget ? (
          <Inspector
            document={draft}
            selectedIndex={selectedIndex}
            widget={selectedWidget}
            definition={
              registry.has(selectedWidget.type) ? registry.get(selectedWidget.type) : null
            }
            onChangeWidget={(patch) =>
              commitWidgets(updateWidget(draft.widgets, selectedIndex, patch))
            }
            onChangeDocument={commit}
            onRemove={removeSelected}
          />
        ) : (
          <p className={styles.hint}>Select a widget on the canvas to see its settings.</p>
        )}
      </aside>
      <details className={`${styles.panel} ${styles.json}`} data-testid="builder-json">
        <summary>Page document (JSON, read only)</summary>
        <pre data-testid="builder-json-document">{JSON.stringify(draft, null, 2)}</pre>
      </details>
    </div>
  );
}
