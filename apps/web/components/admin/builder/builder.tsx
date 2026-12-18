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
import type { Menu, Page, Widget } from '@tessera/schemas';
import {
  FilterBar,
  type FilterBarOptions,
  type FilterValue,
  type WidgetTypeDefinition,
} from '@tessera/widgets';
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
import {
  checkDocument,
  type DocumentIssue,
  type WidgetTypeLookup,
} from '@/lib/admin/builder-document';
import { fetchSemanticCatalog, type SemanticCatalog } from '@/lib/admin/semantic-catalog';
import {
  applyFilterChange,
  choiceDimensions,
  defaultFilterValues,
  pageFilterControls,
} from '@/lib/portal/filters';
import { useChoiceData } from '@/components/portal/use-choice-data';
import { portalWidgetRegistry } from '@/components/portal/widget-registry';
import { availableWidgetTypes } from '@/lib/portal/widget-types';
import styles from './builder.module.css';
import { Canvas } from './canvas';
import { JsonDialog, MenuDialog } from './dialogs';
import { Inspector } from './inspector';
import { PageSettings } from './page-settings';
import { Palette } from './palette';
import {
  loadMenuDraft,
  publishConfig,
  saveMenuDraft,
  savePageDraft,
  type MenuDraft,
} from './persistence';
import type { CatalogState, InspectorProps } from './types';
import type { PreviewState } from './widget-preview';

/** The tenant menu the portal shows (the portal reads the same key). */
export const DEFAULT_MENU_KEY = 'main';

export const LEAVE_MESSAGE = 'This page has unsaved changes. Leave the builder and lose them?';

/**
 * What the inspector column receives for the selected widget (R4.4). T4.3 mounts its inspector
 * (title, query builder, options form, remove) through the `inspector` prop or by replacing
 * {@link InspectorSlot} as the default; every change goes through these callbacks so it lands in
 * the undo history.
 */
export type { CatalogState, InspectorProps };

export interface BuilderProps {
  /** The draft document, already validated by `pageSchema`, or a blank page for a new one. */
  initialDocument: Page;
  /** The draft version the document came from; null for a page that has never been saved. */
  draftVersion: number | null;
  /** The published version, if any, so publishing knows whether there is anything new. */
  publishedVersion?: number | null | undefined;
  /** The inspector for the selected widget; defaults to {@link Inspector}. */
  inspector?: ComponentType<InspectorProps> | undefined;
  /** Whether the user holds `pages.publish` (publish, and publish the menu). */
  canPublish?: boolean | undefined;
  /** Registered permission keys for page settings; null when the user may not list them. */
  permissions?: readonly string[] | null | undefined;
  /** The menu "add to menu" writes to. */
  menuKey?: string | undefined;
  /** Prefix of portal links (empty on the tenant's own host). */
  portalBase?: string | undefined;
  /** A catalog to use instead of fetching one (tests, or a server-loaded catalog). */
  catalog?: SemanticCatalog | undefined;
}

/**
 * A minimal inspector: where the selected widget sits, and remove. Kept for callers that want the
 * layout-only builder; the default is {@link Inspector}.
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

/** Loads the tenant's semantic catalog once, unless one was handed in. */
function useCatalog(given: SemanticCatalog | undefined): CatalogState {
  const [state, setState] = useState<CatalogState>(() =>
    given ? { status: 'ready', catalog: given } : { status: 'loading' },
  );
  useEffect(() => {
    if (given) {
      setState({ status: 'ready', catalog: given });
      return;
    }
    const controller = new AbortController();
    fetchSemanticCatalog({ signal: controller.signal }).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        setState(
          outcome.ok
            ? { status: 'ready', catalog: outcome.catalog }
            : {
                status: 'error',
                message: `The metrics and dimensions could not be loaded: ${outcome.message}`,
              },
        );
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [given]);
  return state;
}

/** The page filter bar of the live preview, or a message when the filters cannot render. */
function controlsOf(filters: Page['filters']): {
  controls: FilterBarOptions | null;
  error: string | null;
} {
  try {
    return { controls: pageFilterControls(filters), error: null };
  } catch (e) {
    return {
      controls: null,
      error: `The page filters cannot be shown: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * The live preview's filter state (R4.9): starts from the page filters' defaults and starts over
 * whenever the page filters themselves change; the filter bar changes it in between.
 */
function usePreviewFilters(filters: Page['filters']) {
  const key = JSON.stringify(filters);
  const [state, setState] = useState(() => ({ key, values: defaultFilterValues(filters) }));
  if (state.key !== key) setState({ key, values: defaultFilterValues(filters) });
  const { controls, error } = useMemo(() => controlsOf(filters), [filters]);
  const controlled = useMemo(() => controls?.filters.map((c) => c.dimension) ?? [], [controls]);
  const choices = useChoiceData(
    useMemo(() => (controls ? choiceDimensions(controls) : []), [controls]),
  );
  const onFilterChange = useCallback(
    (emitted: FilterValue[]) =>
      setState((s) => ({ ...s, values: applyFilterChange(s.values, controlled, emitted) })),
    [controlled],
  );
  return { values: state.values, controls, error, choices, onFilterChange };
}

type Notice =
  | { kind: 'ok'; message: string; link?: { href: string; label: string } | undefined }
  | { kind: 'error'; message: string; issues?: readonly DocumentIssue[] | undefined };

function samePreview(a: PreviewState | null | undefined, b: PreviewState | null): boolean {
  if (!a || !b) return (a ?? null) === b;
  return a.error === b.error && a.warnings.join('\n') === b.warnings.join('\n');
}

/**
 * The page builder (Spec 04, R4.1 to R4.12): palette, 12-column canvas with a live preview through
 * the portal's widget components and filter bar, and an inspector (the selected widget's title,
 * query and options) or the page settings, over one page document held in an undo history. Save
 * writes a draft version with optimistic concurrency; publish and "add to menu" go through the
 * configuration API; the JSON view edits the same document.
 */
export function Builder({
  initialDocument,
  draftVersion,
  publishedVersion = null,
  inspector,
  canPublish = false,
  permissions = null,
  menuKey = DEFAULT_MENU_KEY,
  portalBase = '',
  catalog: givenCatalog,
}: BuilderProps) {
  const registry = portalWidgetRegistry();
  const hidden = useHiddenWidgetTypes();
  const types = useMemo(() => availableWidgetTypes(registry.list(), hidden), [registry, hidden]);
  const lookup = useMemo<WidgetTypeLookup>(
    () => (type) => (registry.has(type) ? registry.get(type) : null),
    [registry],
  );
  const [history, dispatch] = useReducer(reducer, initialDocument, createHistory);
  const [selected, setSelected] = useState<number | null>(null);
  // The document last written as a draft decides "unsaved"; save replaces it.
  const [savedDocument, setSavedDocument] = useState<Page>(initialDocument);
  const [version, setVersion] = useState<number | null>(draftVersion);
  const [published, setPublished] = useState<number | null>(publishedVersion);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<'save' | 'publish' | 'menu' | null>(null);
  const [dialog, setDialog] = useState<
    { kind: 'json' } | { kind: 'menu'; draft: MenuDraft } | null
  >(null);
  const [previews, setPreviews] = useState<Record<number, PreviewState | null>>({});
  const catalog = useCatalog(givenCatalog);

  const draft = history.present;
  const dirty = draft !== savedDocument;
  const selectedIndex = selected !== null && selected < draft.widgets.length ? selected : null;
  const selectedWidget = selectedIndex !== null ? draft.widgets[selectedIndex] : undefined;
  const pageFilters = usePreviewFilters(draft.filters);
  useLeaveWarning(dirty);

  const commit = useCallback((next: Page) => dispatch({ type: 'commit', next }), []);
  const commitWidgets = useCallback(
    (widgets: Widget[]) => commit({ ...draft, widgets }),
    [commit, draft],
  );
  const reportPreview = useCallback((index: number, state: PreviewState | null) => {
    setPreviews((current) =>
      samePreview(current[index], state) ? current : { ...current, [index]: state },
    );
  }, []);

  const addWidget = (type: WidgetTypeDefinition) => {
    commitWidgets(place(draft.widgets, type.key, type.defaultSize ?? FALLBACK_SIZE));
    setSelected(draft.widgets.length);
  };
  const removeSelected = () => {
    if (selectedIndex === null) return;
    commitWidgets(remove(draft.widgets, selectedIndex));
    setSelected(null);
  };

  /** Saves the present document as a draft; resolves to whether it was saved. */
  const save = async (): Promise<boolean> => {
    const checked = checkDocument(draft, lookup);
    if (!checked.ok) {
      setNotice({
        kind: 'error',
        message: 'The page has problems to fix before it can be saved:',
        issues: checked.issues,
      });
      return false;
    }
    setBusy('save');
    const result = await savePageDraft(draft, version);
    setBusy(null);
    if (!result.ok) {
      setNotice({
        kind: 'error',
        message:
          result.status === 409
            ? `Someone else saved this page since you opened it: ${result.message}. Your changes are still here; copy them from the JSON view before reloading.`
            : result.message,
        issues: result.issues,
      });
      return false;
    }
    const wasNew = version === null;
    setSavedDocument(draft);
    setVersion(result.body.draftVersion);
    setPublished(result.body.publishedVersion);
    setNotice({ kind: 'ok', message: `Saved draft version ${result.body.draftVersion}.` });
    if (wasNew) {
      // The page now exists under its key: give it its own builder address without a reload.
      window.history.replaceState(
        window.history.state,
        '',
        `/admin/pages/${encodeURIComponent(draft.key)}/build`,
      );
    }
    return true;
  };

  const publish = async () => {
    if (dirty && !(await save())) return;
    const key = draft.key;
    setBusy('publish');
    const result = await publishConfig('pages', key);
    setBusy(null);
    const link = {
      href: `${portalBase}/${encodeURIComponent(key)}`,
      label: 'Open it in the portal',
    };
    if (!result.ok) {
      if (result.status === 409 && !dirty && published !== null && published === version) {
        setNotice({ kind: 'ok', message: 'This version is already published.', link });
        return;
      }
      setNotice({ kind: 'error', message: result.message, issues: result.issues });
      return;
    }
    setPublished(result.body.publishedVersion ?? result.body.version);
    setNotice({ kind: 'ok', message: `Published version ${result.body.version}.`, link });
  };

  const openMenuDialog = async () => {
    setBusy('menu');
    const loaded = await loadMenuDraft(menuKey);
    setBusy(null);
    if (!loaded.ok) {
      setNotice({ kind: 'error', message: loaded.message });
      return;
    }
    setDialog({ kind: 'menu', draft: loaded.draft });
  };

  const confirmMenu = async (menu: Menu, changed: boolean, menuVersion: number) => {
    if (!changed) {
      setDialog(null);
      setNotice({ kind: 'ok', message: 'The menu already has an entry for this page.' });
      return;
    }
    setBusy('menu');
    const saved = await saveMenuDraft(menu, menuVersion);
    if (!saved.ok) {
      setBusy(null);
      setNotice({ kind: 'error', message: saved.message, issues: saved.issues });
      return;
    }
    if (!canPublish) {
      setBusy(null);
      setDialog(null);
      setNotice({
        kind: 'ok',
        message:
          'Added to the menu draft. Someone with the pages.publish permission must publish the menu before people see the entry.',
      });
      return;
    }
    const publishedMenu = await publishConfig('menus', menu.key);
    setBusy(null);
    setDialog(null);
    if (!publishedMenu.ok) {
      setNotice({
        kind: 'error',
        message: `The menu draft was saved but not published: ${publishedMenu.message}`,
      });
      return;
    }
    setNotice({ kind: 'ok', message: 'Added to the menu and published the menu.' });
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

  const ChosenInspector = inspector ?? Inspector;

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
            : version === null
              ? 'New page, not saved yet'
              : `Draft version ${version}${published === version ? ', published' : ''}`}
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
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-page-settings"
          aria-pressed={selectedIndex === null}
          onClick={() => setSelected(null)}
        >
          Page settings
        </button>
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-json-open"
          onClick={() => setDialog({ kind: 'json' })}
        >
          Edit JSON
        </button>
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-save"
          disabled={busy !== null || (!dirty && version !== null)}
          onClick={() => void save()}
        >
          {busy === 'save' ? 'Saving…' : 'Save draft'}
        </button>
        {canPublish ? (
          <button
            type="button"
            className={styles.primaryButton}
            data-testid="builder-publish"
            disabled={busy !== null || (!dirty && version !== null && published === version)}
            onClick={() => void publish()}
          >
            {busy === 'publish' ? 'Publishing…' : dirty ? 'Save and publish' : 'Publish'}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.toolButton}
          data-testid="builder-menu-open"
          disabled={busy !== null || version === null}
          title={version === null ? 'Save the page first' : undefined}
          onClick={() => void openMenuDialog()}
        >
          Add to menu
        </button>
        {version !== null ? (
          <Link href={`/admin/pages/${encodeURIComponent(draft.key)}`}>Page details</Link>
        ) : (
          <Link href="/admin/pages">All pages</Link>
        )}
      </div>
      {notice ? (
        <div
          className={`${styles.notice} ${notice.kind === 'error' ? styles.noticeError : ''}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
          data-testid="builder-notice"
          data-kind={notice.kind}
        >
          <span>{notice.message}</span>
          {notice.kind === 'ok' && notice.link ? (
            <>
              {' '}
              <a href={notice.link.href} data-testid="builder-notice-link">
                {notice.link.label}
              </a>
            </>
          ) : null}
          {notice.kind === 'error' && notice.issues && notice.issues.length > 0 ? (
            <ul>
              {notice.issues.map((i, n) => (
                <li key={`${i.path}-${n}`}>
                  <code>{i.path || '(document)'}</code>: {i.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Palette types={types} onAdd={addWidget} />
      <div className={styles.stage}>
        {pageFilters.error ? (
          <p className={styles.fieldError} role="alert">
            {pageFilters.error}
          </p>
        ) : null}
        {pageFilters.controls ? (
          <div className="tessera-page__filters" data-testid="builder-preview-filters">
            <FilterBar
              options={pageFilters.controls}
              data={pageFilters.choices.data}
              loading={pageFilters.choices.loading}
              error={null}
              filters={pageFilters.values}
              onFilterChange={pageFilters.onFilterChange}
            />
          </div>
        ) : null}
        <Canvas
          widgets={draft.widgets}
          registry={registry}
          selected={selectedIndex}
          onSelect={setSelected}
          onChange={commitWidgets}
          filters={pageFilters.values}
          onPreviewState={reportPreview}
        />
      </div>
      <aside className={styles.panel} aria-label="Inspector" data-testid="builder-inspector">
        {selectedIndex !== null && selectedWidget ? (
          <ChosenInspector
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
            catalog={catalog}
            preview={previews[selectedIndex]}
          />
        ) : (
          <PageSettings
            document={draft}
            onChangeDocument={commit}
            catalog={catalog}
            permissions={permissions}
            keyEditable={version === null}
          />
        )}
      </aside>
      <details className={`${styles.panel} ${styles.json}`} data-testid="builder-json">
        <summary>Page document (JSON, read only; use Edit JSON to change it)</summary>
        <pre data-testid="builder-json-document">{JSON.stringify(draft, null, 2)}</pre>
      </details>
      {dialog?.kind === 'json' ? (
        <JsonDialog
          document={draft}
          lookup={lookup}
          lockedKey={version !== null ? draft.key : null}
          onClose={() => setDialog(null)}
          onApply={(next, widgetIssues) => {
            commit(next);
            setSelected(null);
            setDialog(null);
            setNotice(
              widgetIssues.length > 0
                ? {
                    kind: 'error',
                    message:
                      'The JSON is on the canvas. Before it can be saved, fix these widget problems:',
                    issues: widgetIssues,
                  }
                : {
                    kind: 'ok',
                    message: 'The JSON is on the canvas. Undo brings back the previous document.',
                  },
            );
          }}
        />
      ) : null}
      {dialog?.kind === 'menu' ? (
        <MenuDialog
          menu={dialog.draft.menu}
          menuKey={menuKey}
          page={draft}
          canPublish={canPublish}
          pagePublished={published !== null}
          busy={busy === 'menu'}
          onClose={() => setDialog(null)}
          onConfirm={({ menu, changed }) => void confirmMenu(menu, changed, dialog.draft.version)}
        />
      ) : null}
    </div>
  );
}
