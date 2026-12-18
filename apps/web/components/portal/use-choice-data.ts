'use client';

import { useEffect, useState } from 'react';
import type { WidgetData } from '@tessera/widgets';
import { runSemanticQuery } from '@/lib/portal/query-client';

export interface ChoiceDataState {
  data: WidgetData | null;
  loading: boolean;
}

const CHOICE_LIMIT = 500;

/**
 * Distinct values of each dimension a page-level select control needs, fetched as one
 * dimension-only semantic query per dimension and combined into the data shape the filter bar
 * reads its choices from. The page filters are not applied, so a selection never hides the other
 * choices. A dimension the caller may not query simply has no choices; the refusal is logged.
 */
export function useChoiceData(dimensions: readonly string[]): ChoiceDataState {
  const key = dimensions.join('\n');
  const [state, setState] = useState<ChoiceDataState>({ data: null, loading: key !== '' });

  useEffect(() => {
    const dims = key === '' ? [] : key.split('\n');
    if (dims.length === 0) {
      setState({ data: null, loading: false });
      return;
    }
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    Promise.all(
      dims.map(async (dimension) => {
        try {
          return await runSemanticQuery(
            { metrics: [], dimensions: [dimension], filters: [], limit: CHOICE_LIMIT },
            controller.signal,
          );
        } catch (err) {
          if (!controller.signal.aborted)
            console.warn(`[portal] no choices for filter dimension "${dimension}"`, err);
          return null;
        }
      }),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const data: WidgetData = { columns: [], rows: [] };
      for (const result of results) {
        if (!result) continue;
        data.columns.push(...result.columns);
        data.rows.push(...result.rows);
      }
      setState({ data, loading: false });
    });
    return () => controller.abort();
  }, [key]);

  return state;
}
