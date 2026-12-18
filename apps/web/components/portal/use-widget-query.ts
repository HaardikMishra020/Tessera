'use client';

import { useEffect, useMemo, useState } from 'react';
import type { SemanticQuery } from '@tessera/schemas';
import type { WidgetData } from '@tessera/widgets';
import { runSemanticQuery } from '@/lib/portal/query-client';

export interface WidgetQueryState {
  data: WidgetData | null;
  loading: boolean;
  error: string | null;
}

const IDLE: WidgetQueryState = { data: null, loading: false, error: null };

/**
 * Runs one widget's semantic query and re-runs it whenever the query changes (a filter change
 * produces a new query object, R1.34). The previous result stays on screen while the next one
 * loads; a response that arrives after a newer request started is dropped; an error carries the
 * API's message so the widget can show it.
 */
export function useWidgetQuery(query: SemanticQuery | undefined): WidgetQueryState {
  // Compare by content: the renderer rebuilds the query object on every render.
  const key = useMemo(() => (query ? JSON.stringify(query) : null), [query]);
  const [state, setState] = useState<WidgetQueryState>(() =>
    query ? { ...IDLE, loading: true } : IDLE,
  );

  useEffect(() => {
    if (key === null) {
      setState(IDLE);
      return;
    }
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    runSemanticQuery(JSON.parse(key) as SemanticQuery, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ data, loading: false, error: null });
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : 'The query failed';
        setState({ data: null, loading: false, error: message });
      },
    );
    return () => controller.abort();
  }, [key]);

  return state;
}

export type WidgetQueriesState = Readonly<Record<string, WidgetQueryState>>;

/**
 * Runs a set of named queries, such as a widget type's companion queries, and re-runs them all
 * whenever any of them changes. Each name gets its own state, so one failing query does not hide
 * the others. `undefined` runs nothing and returns `undefined`.
 */
export function useWidgetQueries(
  queries: Readonly<Record<string, SemanticQuery>> | undefined,
): WidgetQueriesState | undefined {
  const key = useMemo(() => (queries ? JSON.stringify(queries) : null), [queries]);
  const [state, setState] = useState<WidgetQueriesState | undefined>(undefined);

  useEffect(() => {
    if (key === null) {
      setState(undefined);
      return;
    }
    const named = JSON.parse(key) as Record<string, SemanticQuery>;
    const controller = new AbortController();
    const set = (name: string, next: WidgetQueryState) => {
      if (!controller.signal.aborted) setState((s) => ({ ...s, [name]: next }));
    };
    setState((s) =>
      Object.fromEntries(
        Object.keys(named).map((name) => [
          name,
          { data: s?.[name]?.data ?? null, loading: true, error: null },
        ]),
      ),
    );
    for (const [name, query] of Object.entries(named)) {
      runSemanticQuery(query, controller.signal).then(
        (data) => set(name, { data, loading: false, error: null }),
        (err: unknown) =>
          set(name, {
            data: null,
            loading: false,
            error: err instanceof Error ? err.message : 'The query failed',
          }),
      );
    }
    return () => controller.abort();
  }, [key]);

  return state;
}
